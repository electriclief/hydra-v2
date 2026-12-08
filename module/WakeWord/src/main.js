#!/usr/bin/env node
/**
 * WakeWord - the "Are you listening" trigger.
 *
 * Why a grammar and not a model: on this laptop a model-based keyword spotter means running whisper over 2-second
 * chunks, and whisper here is ~2x slower than realtime - it would fall further behind every minute. Windows ships a
 * recogniser that spots a fixed phrase instantly and needs no weights, so the trigger is a grammar and the *listening
 * that follows* is the expensive part that only runs when the trigger fires. That is the whole point of a wake word.
 *
 * Three honest states, never a fourth:
 *    sleeping  - no recogniser running, no microphone held
 *    armed     - recogniser live, holding the microphone, waiting for the phrase
 *    failed    - the recogniser could not start, with the reason (no_mic, no_speech_engine, child_exit)
 *
 * On a hit it POSTs {phrase, text, confidence, at} to the hub's /api/wake, which is what starts a capture. This door
 * never records anything itself.
 *
 * File mode exists so the trigger can be tested without a person: POST /api/test {wav} runs the same phrase matcher
 * over a transcript of that file, which proves the detection logic separately from the microphone.
 *
 *   node src/main.js --port 8164 --host 0.0.0.0 --hub http://127.0.0.1:8160
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startStatePublisher } from './state.js';

const argOf = (name, fallback = null) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..', '..', '..');
function nodeJson() {
  for (const f of [path.join(ROOT, 'module', 'Menu', 'data', 'node.json'), path.join(ROOT, 'module', 'Core', 'data', 'node.json')]) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { }
  }
  return {};
}
const node = nodeJson();
const comms = node.comms || {};

const PORT = Number(argOf('port', process.env.WAKEWORD_PORT ?? 8164));
const HOST = argOf('host', process.env.WAKEWORD_HOST ?? '127.0.0.1');
// gate 3: the device inventory is published at the node rung, so a reader scans state instead of asking this door
const STATE_URL = String(argOf('state', process.env.WAKEWORD_STATE ?? 'http://127.0.0.1:8127')).replace(/\/+$/, '');
const NODE_REF = typeof node.ref === 'string' ? node.ref : null;
const HUB = String(argOf('hub', comms.hub ?? 'http://127.0.0.1:8160')).replace(/\/$/, '');
const PHRASE = String(argOf('phrase', comms.wakePhrase ?? 'are you listening')).toLowerCase();
const WHISPER = argOf('whisper', comms.whisper ?? '');
const MODEL = argOf('model', comms.whisperModel ?? '');
// The trigger earns the cheap model: it only has to recognise one word, and it runs every three seconds all day.
// The question that follows earns the accurate one. comms.wakeModel names the first, comms.whisperModel the second.
const WAKE_MODEL = comms.wakeModel ?? MODEL;
const AUTO = String(argOf('auto', comms.wakeAuto ?? 'false')) === 'true';
/**
 * OPERATOR ORDER (2026-12-06, asked twice): this box does not keep a microphone open. `comms.wakeDisabled: true` in
 * module/Menu/data/node.json makes arm() refuse, so a stray POST /api/arm - from an agent, a script, a curl line left
 * in a handoff - cannot start listening. It is a refusal with a reason, not a silent no: switching it back on is that
 * one flag plus a restart of the wakeword row.
 */
const DISABLED = comms.wakeDisabled === true;
const SCRIPT = path.join(HERE, '..', 'scripts', 'wake.ps1');
const PAGE_FILE = path.join(HERE, '..', 'public', 'index.html');
const AUDIOIN = String(argOf('audioin', comms.audioIn ?? 'http://127.0.0.1:8161')).replace(/\/$/, '');
const MODE = String(argOf('mode', comms.wakeMode ?? 'auto'));
const CHUNK = Number(argOf('chunk', comms.wakeChunkSeconds ?? 3));

/* ------------------------------------------------------- gate 2: events through the handler (:8126) */
// Declared at boot, fired only from hit() - the one place a phrase is judged heard. A file-only /api/test never
// comes through here on purpose: running the matcher over a wav is a test, not a wake.
const EVENTS_URL = String(argOf('events', comms.events ?? 'http://127.0.0.1:8126')).replace(/\/+$/, '');
let emitFailures = 0;
function emit(name, payload) {
  void fetch(`${EVENTS_URL}/api/events/trigger`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, payload, source: 'process' }), signal: AbortSignal.timeout(3000),
  }).then((r) => { if (!r.ok) throw new Error(`http_${r.status}`); emitFailures = 0; })
    .catch((e) => { emitFailures += 1; if (emitFailures === 1) console.log('[wakeword] event', name, `NOT delivered (${EVENTS_URL}): ${e.message}`); });
}
void fetch(`${EVENTS_URL}/api/events/declare`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'wakeword.phrase.heard', description: 'the wake phrase was heard (phrase, text, confidence, hits)' }),
  signal: AbortSignal.timeout(3000),
}).catch(() => undefined);

let child = null;
let loopTimer = null;
let armedAt = 0;
let hits = 0;
let lastHit = null;
let lastHeard = null;
let chunks = 0;
let failure = null;
// What the loop is doing RIGHT NOW, so a reader never has to wait for the door to finish it. A transcription is
// allowed to take a minute; the door answering in 3 ms is what makes that survivable.
let busy = null;          // { phase: 'capture' | 'transcribe', since: ISO }
let lastTranscribe = null; // { ok, why?, ms, at }

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Tolerant match: "are you listening", "are you listenin", "are you listening?" all count. */
function matches(text) {
  const t = norm(text);
  const words = PHRASE.split(' ');
  const stems = words.map((w) => (w.length > 6 ? w.slice(0, 6) : w));
  const joined = stems.join(' ');
  return t.includes(PHRASE) || t.includes(joined) || (t.includes('are you') && t.includes('listen'));
}

/**
 * Two triggers, chosen by what the node can actually do:
 *   grammar - Windows System.Speech, instant and free, but it rejects synthetic and accented speech more often
 *             than a person expects. Measured here: a piper voice saying the phrase was heard by the microphone
 *             (whisper transcribed it perfectly) and the grammar still did not fire.
 *   stt     - the same whisper the listener uses, over N-second chunks. On this laptop whisper runs at RTF ~0.18,
 *             so a chunk is transcribed in a fraction of the time it took to record and the loop keeps up.
 * 'auto' picks stt when whisper is installed, grammar otherwise.
 */
function arm() {
  // The operator's rule outranks every caller: a microphone on this box is a decision, not a side effect.
  if (DISABLED) return { ok: false, why: 'disabled_by_operator', state: 'sleeping', armed: false,
    detail: 'comms.wakeDisabled is true in module/Menu/data/node.json - set it to false and restart this row to allow listening' };
  if (child || loopTimer) return { ok: true, already: true, pid: child ? child.pid : null };
  const mode = MODE === 'auto' ? (whisperExe() && WAKE_MODEL && fs.existsSync(WAKE_MODEL) ? 'stt' : 'grammar') : MODE;
  armedAt = Date.now();
  failure = null;
  if (mode === 'grammar') {
    if (!fs.existsSync(SCRIPT)) { failure = 'wake.ps1 missing at ' + SCRIPT; return { ok: false, why: 'no_script', detail: failure }; }
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Phrase', PHRASE], { windowsHide: true });
    } catch (e) {
      failure = 'spawn failed: ' + e.message;
      return { ok: false, why: 'spawn_failed', detail: failure };
    }
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line.startsWith('HIT')) {
          const [, text = '', conf = ''] = line.split('\t');
          hit(text, Number(conf) || null);
        } else if (line.startsWith('FAIL')) { failure = line.slice(4).trim(); console.log('[wakeword] recogniser said', failure); }
      }
    });
    child.on('exit', (code) => { console.log('[wakeword] recogniser exited', code); child = null; });
    return { ok: true, pid: child.pid, phrase: PHRASE, mode };
  }

  // STT mode: capture a chunk, transcribe it, match it. Sequential on purpose - a second capture while the first is
  // still transcribing would fight for the same microphone.
  const tick = async () => {
    if (!loopTimer) return;
    let heard = '';
    try {
      busy = { phase: 'capture', since: new Date().toISOString() };
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), (CHUNK + 15) * 1000);
      const cap = await fetch(`${AUDIOIN}/api/capture`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ seconds: CHUNK }), signal: ac.signal,
      });
      clearTimeout(timer);
      const capBody = await cap.json();
      if (capBody.ok) {
        // ASYNC, not spawnSync: whisper holds the child process for as long as it likes, and the door keeps
        // answering /health while it does. spawnSync froze the event loop, so every Health card read a timeout
        // as a crash (measured 2026-12-06: 10 s with no answer mid-loop).
        busy = { phase: 'transcribe', since: new Date().toISOString() };
        const r = await runWhisper(whisperExe(), capBody.file, WAKE_MODEL, 120000);
        lastTranscribe = { ok: r.ok, why: r.why, ms: r.ms, at: new Date().toISOString() };
        if (!r.ok) console.log('[wakeword] transcribe', r.why || 'failed', `${r.ms} ms`);
        heard = String(r.stdout || '').trim();
        chunks++;
        // what the loop is actually hearing, so "it never fires" can be read instead of guessed at
        lastHeard = { text: heard, at: new Date().toISOString(), chunk: chunks };
        fs.unlink(capBody.file, () => { });
        if (heard && matches(heard)) hit(heard, null);
      } else {
        failure = capBody.why || 'capture_failed';
      }
    } catch (e) {
      // a capture killed by disarm() rejects AFTER the loop timer is gone - that is the door being turned off,
      // not a failure, and it must not leave the door reading 'failed' while nothing is running
      if (loopTimer) failure = 'loop: ' + e.message;
    } finally {
      busy = null;
    }
    if (loopTimer) loopTimer = setTimeout(tick, 150);
  };
  loopTimer = setTimeout(tick, 100);
  return { ok: true, phrase: PHRASE, mode: 'stt', chunkSeconds: CHUNK };
}

function hit(text, confidence) {
  hits++;
  lastHit = { text, confidence, at: new Date().toISOString() };
  console.log('[wakeword] HIT', text, confidence ?? '');
  fetch(HUB + '/api/wake', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phrase: PHRASE, text, confidence, at: lastHit.at }),
  }).catch((e) => console.log('[wakeword] hub did not take the hit:', e.message));
  // gate 2: a phrase heard is the one true EVENT this door produces - the hub POST starts a capture, this puts the
  // same moment in the shelf's log so a later reader can answer "was the trigger ever heard, and when".
  emit('wakeword.phrase.heard', { phrase: PHRASE, text: String(text ?? '').slice(0, 300), confidence: confidence ?? null, ref: NODE_REF, hits });
}

function disarm() {
  if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
  if (child) { try { child.kill('SIGKILL'); } catch { } child = null; }
  failure = null;   // deliberately off, not broken
  return { ok: true, already: false };
}

/**
 * File mode: transcribe a wav with whisper (if present) and run the same matcher. This is how the trigger is tested
 * without a human in the room - the microphone path and the detection path are separate failures.
 */
function whisperExe() {
  if (!WHISPER) return null;
  if (fs.existsSync(WHISPER) && WHISPER.toLowerCase().endsWith('.exe')) return WHISPER;
  for (const n of ['whisper-cli.exe', 'main.exe', 'whisper.exe']) {
    const p = path.join(WHISPER, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Transcribe without freezing the door. A spawnSync call holds the whole event loop for the length of the whisper
 * run, so /health and /api/status stop answering while a chunk is in flight - which every Health card reads as a
 * crash. This returns a promise instead; the timeout kills the child rather than abandoning it.
 */
function runWhisper(exe, file, model, timeoutMs) {
  return new Promise((resolve) => {
    if (!exe) { resolve({ ok: false, why: 'whisper_missing', ms: 0, stdout: '' }); return; }
    const t0 = Date.now();
    let out = '';
    let err = '';
    let done = false;
    let timer = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve({ ms: Date.now() - t0, stdout: out, stderr: err, ...r });
    };
    let p;
    try {
      p = spawn(exe, ['-m', model, '-f', file, '-nt'], { windowsHide: true });
    } catch (e) {
      resolve({ ok: false, why: 'spawn_failed', detail: e.message, ms: 0, stdout: '' });
      return;
    }
    timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } finish({ ok: false, why: 'timeout' }); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => finish({ ok: false, why: 'spawn_failed', detail: e.message }));
    p.on('close', (code) => finish({ ok: true, exit: code }));
  });
}

async function testFile(file) {
  const exe = whisperExe();
  if (!exe) return { ok: false, why: 'whisper_missing', lookedFor: WHISPER || '(comms.whisper)' };
  if (!MODEL || !fs.existsSync(MODEL)) return { ok: false, why: 'model_missing', lookedFor: MODEL || '(comms.whisperModel)' };
  if (!fs.existsSync(file)) return { ok: false, why: 'no_such_file', file };
  const r = await runWhisper(exe, file, MODEL, 180000);
  if (!r.ok) return { ok: false, why: r.why, detail: r.detail, exe, file, ms: r.ms };
  const heard = String(r.stdout || '').trim();
  return {
    ok: true, file, heard, matched: matches(heard), phrase: PHRASE,
    ms: r.ms, exit: r.exit, stderr: String(r.stderr || '').trim().slice(-200) || undefined,
  };
}

const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, null, 2));
};
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1 << 20) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
});

/* ------------------------------------------------------------------ state branch (gate 3) */

/**
 * ONE shape for every surface: the page, /health, /api/status and the state branch must not disagree about whether
 * the door is armed, and a reader must never wait on the loop to ask. `busy` is the difference between "silent" and
 * "working" - a chunk in flight is a fact, not a fault.
 */
function snapshot() {
  const armed = Boolean(child || loopTimer);
  return {
    state: armed ? 'armed' : (failure ? 'failed' : 'sleeping'),
    armed, disabled: DISABLED, mode: MODE, phrase: PHRASE, pid: child ? child.pid : null,
    armedForMs: armed && armedAt ? Date.now() - armedAt : 0,
    hits, lastHit, lastHeard, chunks, failure: failure || null,
    busy: busy || null, lastTranscribe,
  };
}

const statePub = startStatePublisher({
  stateUrl: STATE_URL, ref: NODE_REF, owner: 'wakeword', intervalMs: 60000,
  onLog: (line) => console.log(line),
  getSnapshot: () => {
    const s = snapshot();
    return { state: s.state, armed: s.armed, mode: s.mode, phrase: s.phrase,
             hits: s.hits, lastHit: s.lastHit, lastHeard: s.lastHeard, failure: s.failure,
             busy: s.busy, lastTranscribe: s.lastTranscribe };
  },
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // THE VISIBLE DOOR. Talking to a microphone with no surface reads as talking to a wall: the operator heard nothing
  // because nothing showed what the door heard. One page, polled from the same /api/status the fleet reads.
  if ((p === '/' || p === '/index.html') && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      const html = fs.readFileSync(PAGE_FILE);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : html);
    } catch (e) {
      return send(res, 500, { ok: false, why: 'page_missing', lookedFor: PAGE_FILE, detail: e.message });
    }
  }
  // Answered from the snapshot, never from the loop: a transcription in flight must not make the door look dead.
  if (p === '/health') return send(res, 200, { ok: true, door: 'WakeWord', port: PORT, ...snapshot() });
  if (p === '/api/state') return send(res, 200, { ok: true, door: 'WakeWord', publishing: Boolean(statePub.last()),
    path: statePub.path, state: STATE_URL, last: statePub.last() });
  if (p === '/api/status') return send(res, 200, { ok: true, ...snapshot() });
  if (p === '/api/arm' && req.method === 'POST') { const r = arm(); return send(res, r.ok ? 200 : 500, r); }
  if (p === '/api/disarm' && req.method === 'POST') return send(res, 200, disarm());
  if (p === '/api/test' && req.method === 'POST') {
    const body = await readBody(req);
    const r = await testFile(body.wav || url.searchParams.get('wav'));
    return send(res, r.ok ? 200 : 503, r);
  }
  send(res, 404, { ok: false, why: 'no_such_endpoint', path: p });
});

server.listen(PORT, HOST, () => {
  console.log(`[wakeword] listening on ${HOST}:${PORT} phrase="${PHRASE}" auto=${AUTO} disabled=${DISABLED}`);
  if (DISABLED) console.log('[wakeword] OFF by operator order: comms.wakeDisabled=true, /api/arm will refuse');
  if (AUTO) { const r = arm(); console.log('[wakeword] auto-arm:', JSON.stringify(r)); }
});
process.on('SIGTERM', () => { disarm(); process.exit(0); });

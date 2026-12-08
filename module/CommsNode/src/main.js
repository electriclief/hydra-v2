#!/usr/bin/env node
/**
 * CommsNode - one node that can hear, see and speak, made of four doors that can each fail alone.
 *
 *   AudioIn  8161   microphone -> wav, with levels
 *   VideoIn  8162   camera     -> MJPEG / snapshot
 *   AudioOut 8163   text       -> speech -> speakers (piper, SAPI fallback)
 *   WakeWord 8164   "are you listening" -> POST /api/wake here
 *
 * WHY A HUB AND NOT ONE BIG MODULE: the operator asked for a lazy-loaded set. Each capability starts on its own, dies on
 * its own, and a missing camera cannot stop the microphone from working. The hub is the only thing that knows the
 * sequence, and it knows nothing about devices - it asks the doors. If a door is down, the answer says which one.
 *
 * THE LOOP (the point of the node):
 *   wake word  -> POST /api/wake -> capture N seconds -> transcribe -> (optional agent) -> speak the answer
 *
 * Every step is a POST to a door. Nothing is resident: between requests this process is a router.
 *
 *   node src/main.js --port 8160 --host 0.0.0.0 --state http://127.0.0.1:8127 --ref jims
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const argOf = (name, fallback = null) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..');
function nodeJson() {
  for (const f of [path.join(ROOT, 'module', 'Menu', 'data', 'node.json'), path.join(ROOT, 'module', 'Core', 'data', 'node.json')]) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { }
  }
  return {};
}
const nodeFile = nodeJson();
const comms = nodeFile.comms || {};

const PORT = Number(argOf('port', process.env.COMMSNODE_PORT ?? 8160));
const HOST = argOf('host', process.env.COMMSNODE_HOST ?? '127.0.0.1');
const REF = String(argOf('ref', comms.ref ?? nodeFile.ref ?? os.hostname()));
const STATE = String(argOf('state', comms.state ?? 'http://127.0.0.1:8127')).replace(/\/$/, '');
const AUDIOIN = String(argOf('audioin', comms.audioIn ?? 'http://127.0.0.1:8161')).replace(/\/$/, '');
const VIDEOIN = String(argOf('videoin', comms.videoIn ?? 'http://127.0.0.1:8162')).replace(/\/$/, '');
const AUDIOOUT = String(argOf('audioout', comms.audioOut ?? 'http://127.0.0.1:8163')).replace(/\/$/, '');
const WAKEWORD = String(argOf('wakeword', comms.wakeWord ?? 'http://127.0.0.1:8164')).replace(/\/$/, '');
const WHISPER = comms.whisper ?? '';
const MODEL = comms.whisperModel ?? '';
const CAPTURE = Number(comms.listenSeconds ?? 6);
const AGENT = comms.answerUrl ?? '';
const GREETING = comms.greeting ?? 'This is Destiny. Can I help you, or should I pass you to Kate?';
const TELLMOM = comms.tellmom ?? '';
const ECHIDNA = comms.echidna ?? '';
// "pass me to Kate", "get me Kate", "let me talk to the agent" - the words a person actually uses
const PASS_TO_KATE = /\b(pass|kate|echidna|agent|transfer|switch)\b/i;
const PIN_FILE = path.join(ROOT, 'data', 'standby', 'standby.pin');

/**
 * THE RECORD OF THE CONVERSATION. Every turn is appended to a daily JSONL file on this node's own disk - no server, no
 * database - so the thread survives a restart and anyone who comes later (the operator, Kate, another agent) can read
 * the last exchanges and continue instead of starting from nothing. The in-memory ring is the fast path for the page.
 */
const LOG_DIR = path.join(ROOT, 'data', 'comms');
const RING = [];
const RING_MAX = 200;
function logFile(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return path.join(LOG_DIR, `transcript-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`);
}
/* ------------------------------------------------------- gate 2: events through the handler (:8126) */
// A phrase heard and a turn answered are the two facts this node produces that other things watch: the wake is a
// trigger, the answer is a completion. Declared at boot, fired from the paths that write them (appendTurn for a
// finished turn, the /api/wake handler for the trigger), fire-and-forget with a 3 s timeout - a handler that is down
// must never break a conversation in progress.
const EVENTS_URL = (String(argOf('events', comms.events ?? 'http://127.0.0.1:8126'))).replace(/\/+$/, '');
const COMMS_EVENTS = [
  { name: 'comms.wake.heard', description: 'the wake phrase was heard and a turn was started (phrase, text, confidence)' },
  { name: 'comms.message.answered', description: 'a spoken turn finished: what was heard, what answered, and how long it took' },
];
let emitFailures = 0;
function emit(name, payload) {
  void fetch(`${EVENTS_URL}/api/events/trigger`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, payload, source: 'process' }),
    signal: AbortSignal.timeout(3000),
  }).then((r) => { if (!r.ok) throw new Error(`http_${r.status}`); emitFailures = 0; })
    .catch((e) => { emitFailures += 1; if (emitFailures === 1) console.log('[comms] event', name, `NOT delivered (${EVENTS_URL}): ${e.message}`); });
}
for (const ev of COMMS_EVENTS) {
  void fetch(`${EVENTS_URL}/api/events/declare`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ev), signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}

function appendTurn(entry) {
  RING.push(entry);
  while (RING.length > RING_MAX) RING.shift();
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(logFile(), JSON.stringify(entry) + '\n', 'utf8');
  } catch (e) { console.log('[comms] could not write the transcript:', e.message); }
  // one line per finished turn, whichever path produced it (wake, /api/turn, /api/listen, a handoff to Kate)
  const toKate = entry.answer && typeof entry.answer === 'object';
  emit('comms.message.answered', {
    ref: REF,
    heard: String(entry.heard ?? '').slice(0, 300),
    answered: toKate ? 'kate' : String(entry.answer ?? '').slice(0, 300),
    to: toKate ? 'kate' : 'destiny',
    spoke: entry.spoke ?? null,
    ms: entry.ms ?? null,
    seconds: entry.seconds ?? null,
  });
}
function loadRecent() {
  try {
    const lines = fs.readFileSync(logFile(), 'utf8').trim().split('\n').filter(Boolean).slice(-RING_MAX);
    for (const line of lines) { try { RING.push(JSON.parse(line)); } catch { } }
    console.log(`[comms] loaded ${RING.length} earlier turn(s) from ${logFile()}`);
  } catch { }
}

const TMP = path.join(os.tmpdir(), 'hydra-comms');
fs.mkdirSync(TMP, { recursive: true });

/**
 * THE PORTAL'S ONE MICROPHONE. The wake loop captures a chunk every few seconds and a triggered listen captures six
 * more; run those at the same time and the second ffmpeg opens a device that is already busy, which surfaces as a
 * capture failure nobody can explain from the outside. Every listen and every test goes through this queue.
 */
let micQueue = Promise.resolve();
const withMic = (fn) => {
  const next = micQueue.then(fn, fn);
  micQueue = next.catch(() => { });
  return next;
};

/**
 * LAZY LOAD. Only this hub is raised at boot; the four capability doors are started on first use, through
 * ProcessWrapper, so they appear in the app with a close button like everything else. A node that is never asked to
 * listen never spawns ffmpeg, and a door that was closed on purpose comes back the next time something needs it.
 */
const PW = String(argOf('pw', comms.pw ?? 'http://127.0.0.1:8125')).replace(/\/$/, '');
const DOORS = {
  AudioIn: { port: 8161, dir: 'AudioIn', url: AUDIOIN, module: 'AudioIn' },
  VideoIn: { port: 8162, dir: 'VideoIn', url: VIDEOIN, module: 'VideoIn' },
  AudioOut: { port: 8163, dir: 'AudioOut', url: AUDIOOUT, module: 'AudioOut' },
  WakeWord: { port: 8164, dir: 'WakeWord', url: WAKEWORD, module: 'WakeWord' },
};
const NODE_EXE = process.env.HYDRA_NODE || path.join(ROOT, 'tools', 'node', 'node.exe');
const starting = new Map();

async function up(name, waitMs = 25000) {
  const d = DOORS[name];
  if (!d) return { ok: false, why: 'no_such_door', name };
  const h = await j(`${d.url}/health`, {}, 2500);
  if (h.ok) return { ok: true, already: true, url: d.url };
  if (starting.has(name)) return starting.get(name);
  const p = (async () => {
    const body = {
      name: `comms-${name.toLowerCase()}`, tag: 'comms',
      command: fs.existsSync(NODE_EXE) ? NODE_EXE : 'node',
      args: ['src/main.js', '--port', String(d.port), '--host', '0.0.0.0'],
      cwd: path.join(ROOT, 'module', d.dir),
    };
    const r = await j(`${PW}/api/processes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 15000);
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, 700));
      const probe = await j(`${d.url}/health`, {}, 2000);
      if (probe.ok) return { ok: true, started: true, pid: r.body?.process?.pid ?? null, url: d.url };
    }
    return { ok: false, why: 'door_did_not_come_up', name, pwStatus: r.status, detail: r.body };
  })();
  starting.set(name, p);
  const out = await p;
  starting.delete(name);
  return out;
}


let last = { at: null, heard: null, transcript: null, spoke: null, ms: null, error: null };
let hits = 0;

const j = async (url, opts = {}, timeout = 120000) => {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const type = r.headers.get('content-type') || '';
    const body = type.includes('json') ? await r.json() : await r.text();
    return { status: r.status, ok: r.ok, body, headers: Object.fromEntries(r.headers) };
  } catch (e) {
    return { status: 0, ok: false, body: { ok: false, why: 'unreachable', url, detail: e.message } };
  } finally { clearTimeout(t); }
};

/** Resolve whisper-cli.exe / main.exe inside whatever folder the node declared. */
function whisperExe() {
  if (!WHISPER) return null;
  if (fs.existsSync(WHISPER) && WHISPER.toLowerCase().endsWith('.exe')) return WHISPER;
  for (const name of ['whisper-cli.exe', 'main.exe', 'whisper.exe']) {
    const p = path.join(WHISPER, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** STT: local whisper if it is installed, an external URL if the node names one, otherwise a typed absence. */
function transcribe(wav, external) {
  const t0 = Date.now();
  if (external) {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
      `$f='${wav}'; $b=[IO.File]::ReadAllBytes($f); Invoke-RestMethod -Uri '${external}' -Method Post -Body $b -ContentType 'audio/wav' | ConvertTo-Json -Compress`],
      { timeout: 120000, encoding: 'utf8' });
    return { ok: r.status === 0, engine: external, transcript: String(r.stdout || '').trim(), ms: Date.now() - t0, detail: (r.stderr || '').slice(-200) };
  }
  const exe = whisperExe();
  if (!exe) return { ok: false, why: 'stt_missing', lookedFor: WHISPER || '(comms.whisper)', ms: Date.now() - t0 };
  if (!MODEL || !fs.existsSync(MODEL)) return { ok: false, why: 'model_missing', lookedFor: MODEL || '(comms.whisperModel)', ms: Date.now() - t0 };
  const r = spawnSync(exe, ['-m', MODEL, '-f', wav, '-nt', '-np'], { timeout: 300000, encoding: 'utf8' });
  const text = String(r.stdout || '').trim();
  return { ok: r.status === 0, engine: 'whisper.cpp', transcript: text, ms: Date.now() - t0, detail: (r.stderr || '').trim().slice(-200) || undefined };
}

const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, null, 2));
};
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 4 << 20) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
});

let extraLease = null;
function publishExtra(fields) { if (fields && 'lease' in fields) extraLease = fields.lease; publish(); }
async function here() { return { ref: REF, lease: extraLease }; }

/** Publish what this node is, as a link plus a fact block, into its own State. A failed publish is reported, not hidden. */
async function publish() {
  const body = {
    ref: REF, at: new Date().toISOString(),
    doors: { audioIn: AUDIOIN, videoIn: VIDEOIN, audioOut: AUDIOOUT, wakeWord: WAKEWORD },
    listenSeconds: CAPTURE, stt: whisperExe() ? 'whisper.cpp' : (comms.sttUrl || 'none'),
    agent: AGENT || null, lease: extraLease, hits, last, phase, phaseAt,
    // the show is part of what this node is: which beat is on the screen right now, so the Menu can say it too
    show: { phase: SHOW.phase, beat: SHOW.beat, total: SHOW.total, line: SHOW.line?.id ?? null, mic: SHOW.mic },
  };
  return j(`${STATE}/api/state/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `node.${REF}.comms`, content: body }),
  }, 8000);
}

/**
 * THE SHOW: A SPOKEN PRESENTATION THE PORTAL GIVES ITSELF.
 *
 * The operator's rule for a demo is that nothing is generated while somebody is listening: every line is rendered to a
 * wav BEFORE the first word is spoken, and this runner only plays them in order and moves the beat. A line whose wav is
 * missing stops the whole thing at the start (with the path), because a demo that goes quiet in the middle of a
 * sentence teaches the room that the machine is broken.
 *
 * The screen is not on a timer. `/api/show` is the beat as a FACT of this node, polled by the page, so the display can
 * never run ahead of the voice - and if the runner stops, the screen stops with it instead of finishing a story the
 * speaker never told.
 */
const MODULE_DIR = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
const SHOW_FILE = path.join(MODULE_DIR, 'data', 'show.json');
const SHOW_PAGE = path.join(MODULE_DIR, 'public', 'show.html');
const SHOW = { phase: 'idle', beat: -1, total: 0, startedAt: null, at: null, elapsedMs: null, line: null, title: null, guest: null, mic: null, errors: [], device: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readShow() {
  const doc = JSON.parse(fs.readFileSync(SHOW_FILE, 'utf8').replace(/^\uFEFF/, ''));
  doc.lines = (doc.lines || []).map((l) => ({ ...l, wav: l.wav ? String(l.wav).replace(/\//g, path.sep) : null }));
  return doc;
}

/** Everything must be ready before the first word: this returns the reasons it is not, instead of finding out mid-show. */
function showReadiness(doc) {
  const problems = [];
  if (!doc.lines.length) problems.push({ why: 'no_lines', file: SHOW_FILE });
  for (const l of doc.lines) {
    if (!l.wav) problems.push({ why: 'no_wav', line: l.id });
    else if (!fs.existsSync(l.wav)) problems.push({ why: 'wav_missing', line: l.id, wav: l.wav });
    else if (!l.ms) problems.push({ why: 'no_duration', line: l.id, wav: l.wav });
  }
  return problems;
}

async function runShow() {
  let doc;
  try { doc = readShow(); } catch (e) {
    SHOW.phase = 'failed'; SHOW.errors = [{ why: 'show_unreadable', file: SHOW_FILE, detail: e.message }]; publish();
    return;
  }
  const problems = showReadiness(doc);
  if (problems.length) {
    SHOW.phase = 'failed'; SHOW.errors = problems; publish();
    console.log('[comms] show refused, not ready:', JSON.stringify(problems).slice(0, 400));
    return;
  }
  SHOW.title = doc.title ?? null; SHOW.guest = doc.guest ?? null;
  SHOW.total = doc.lines.length; SHOW.beat = -1; SHOW.errors = [];
  SHOW.phase = 'playing'; SHOW.startedAt = new Date().toISOString();
  const out = await up('AudioOut');
  SHOW.device = out.ok ? out.url : null;
  console.log(`[comms] show starting: ${SHOW.total} beats, speaker ${out.ok ? out.url : JSON.stringify(out)}`);
  for (let i = 0; i < doc.lines.length; i++) {
    if (SHOW.phase !== 'playing') return;
    const line = doc.lines[i];
    SHOW.beat = i; SHOW.at = new Date().toISOString();
    SHOW.line = { id: line.id, kicker: line.kicker ?? null, head: line.head ?? null, sub: line.sub ?? null, text: line.text ?? null, ms: line.ms ?? null };
    publish();
    if (out.ok) {
      const r = await j(`${AUDIOOUT}/api/play`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file: line.wav }),
      }, 30000);
      if (!r.ok) { SHOW.errors.push({ line: line.id, why: 'play_failed', detail: r.body }); publish(); }
    }
    // the line's own measured duration plus a breath; the speaker started a moment after the POST, so this is a pause,
    // never an overlap - two lines at once is the one failure a spoken demo cannot survive
    await sleep(Number(line.ms) + Number(doc.gapMs ?? 900));
  }
  SHOW.phase = 'done'; SHOW.at = new Date().toISOString(); SHOW.elapsedMs = Date.now() - Date.parse(SHOW.startedAt); publish();
  appendTurn({ at: SHOW.at, heard: null, answer: null, spoke: 'show', show: { title: SHOW.title, beats: SHOW.total }, ms: SHOW.elapsedMs });
  console.log('[comms] show done in', SHOW.elapsedMs, 'ms');
}

/**
 * THE LAST BEAT'S HONEST MEASUREMENT. A microphone is claimed, never assumed: the door is asked for its inventory, then
 * held open for a bounded capture and the level is measured off the samples. A silent device answers `silent`, and a
 * box with no input at all answers `no_mic` with the list it looked through.
 */
async function probeMic(seconds = 3) {
  const t0 = Date.now();
  const ready = await up('AudioIn');
  if (!ready.ok) { SHOW.mic = { at: new Date().toISOString(), ok: false, why: 'door_did_not_come_up', detail: ready }; publish(); return SHOW.mic; }
  const dev = await j(`${AUDIOIN}/api/devices`, {}, 20000);
  const cap = await withMic(() => j(`${AUDIOIN}/api/capture`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seconds }),
  }, (Number(seconds) + 30) * 1000));
  SHOW.mic = {
    at: new Date().toISOString(), ok: !!(cap.ok && cap.body?.ok), ms: Date.now() - t0, seconds: Number(seconds),
    devices: dev.ok ? (dev.body.mic ?? []) : { down: AUDIOIN, detail: dev.body },
    device: cap.ok ? cap.body.device ?? null : null,
    rms: cap.ok ? cap.body.rms ?? null : null,
    peak: cap.ok ? cap.body.peak ?? null : null,
    silent: cap.ok ? cap.body.silent ?? null : null,
    why: cap.ok ? undefined : (cap.body?.why ?? 'capture_failed'),
    detail: cap.ok ? undefined : cap.body,
  };
  publish();
  return SHOW.mic;
}

/**
 * FOUR STATES, ONE AT A TIME. A person talking to a box has no other way to know where they are in the exchange, so the
 * phase is a first-class fact of the node, not a guess made by the page:
 *   awaiting  the trigger is armed and nobody is talking
 *   listening the microphone is open right now - speak
 *   thinking  the microphone is CLOSED: transcribing, asking the model, speaking the answer
 *   off       the trigger is not armed (no wake door, no microphone) - nothing is being heard
 */
let liveAudioReady = null;
const LIVE = { body: null, at: 0, busy: null };
let phase = 'awaiting';
let phaseAt = new Date().toISOString();
const CUES = comms.cuesDir ?? 'C:\\AI\\comms\\cues';
function cue(kind) {
  const file = path.join(CUES, `cue-${kind}.wav`);
  if (!fs.existsSync(file)) return;
  // fire and forget: a chime must never delay the loop it announces
  up('AudioOut')
    .then(() => j(`${AUDIOOUT}/api/play`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file }) }, 15000))
    .catch(() => { });
}

function setPhase(next, why) {
  if (phase === next) return;
  const prev = phase;
  phase = next; phaseAt = new Date().toISOString();
  if (next === 'listening') cue('listen');
  else if (next === 'thinking' && prev === 'listening') cue('think');
  else if (next === 'awaiting' && (prev === 'listening' || prev === 'thinking')) cue('done');
  console.log('[comms] phase ->', next, why ? `(${why})` : '');
  publish().catch(() => { });
}

/** Speak a line through the node's own voice - piper first, SAPI if piper cannot. */
async function sayText(text) {
  await up('AudioOut');
  const r = await j(`${AUDIOOUT}/api/say`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  }, 180000);
  return r.ok ? r.body : { ok: false, why: 'say_failed', detail: r.body };
}

/**
 * HAND OFF TO KATE, WHO IS ECHIDNA. The rule from the operator: a handoff goes to the agent session that already
 * exists - never a new instance. Tell Mom is the protocol that inserts into a live session, so the portal tells it and
 * then asks Echidna to speak in its own pane; if either is unreachable the answer says so instead of pretending.
 */
async function handoff(text) {
  const out = { text, at: new Date().toISOString(), tellmom: null, echidna: null };
  if (!TELLMOM) { out.why = 'no_tellmom_configured'; return out; }
  const t = await j(`${TELLMOM}/api/tell`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      severity: 'note', subject: 'Kate portal - jims', wants: 'answer',
      body: [text, '', '--- recent exchanges on this node (newest last) ---',
        ...RING.slice(-6).map((r) => `${r.at}  heard: ${r.heard ?? '-'}  |  answered: ${
          typeof r.answer === 'string' ? r.answer : (r.answer?.answer ?? r.answer?.to ?? JSON.stringify(r.answer ?? null))}`),
      ].join('\n'),
      dedupeKey: `kate-${Date.now()}`, channels: ['pane'],
    }),
  }, 20000);
  out.tellmom = t.ok ? 'queued' : { why: 'tellmom_failed', detail: t.body };
  if (ECHIDNA) {
    const e = await j(`${ECHIDNA}/api/say`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, from: 'jims-portal', via: 'kate' }),
    }, 6000);   // Echidna can be mid-session: a slow say must not hold the person standing there
    out.echidna = e.ok ? 'told' : { why: 'echidna_failed', detail: e.body };
  }
  return out;
}

/**
 * ONE TURN. Destiny answers the trigger; if the person wants the agent, the turn is handed to Kate instead of being
 * answered locally - the local model never pretends to be her, and the agent is never started twice.
 */
async function exchange({ seconds = CAPTURE, wav = null } = {}) {
  const t0 = Date.now();
  setPhase('thinking', 'Destiny greeting');
  const greet = wav ? { ok: true, skipped: 'given wav' } : await sayText(GREETING);

  if (wav) {   // a caller handed in the request: no greeting, no microphone
    setPhase('thinking', 'transcribing the given wav');
    const stt = transcribe(wav);
    if (!stt.ok) { setPhase('awaiting', 'stt failed'); return { ok: false, step: 'stt', ...stt }; }
    const heard = stt.transcript || '';
    if (PASS_TO_KATE.test(heard)) {
      const h = await handoff(heard);
      last = { at: new Date().toISOString(), seconds: null, level: null, heard, engine: stt.engine,
        transcript: heard, answer: { to: 'kate', handoff: h }, spoke: null, ms: Date.now() - t0 };
      appendTurn({ at: last.at, heard, answer: { to: 'kate', handoff: h }, spoke: null, ms: last.ms, seconds: null });
      setPhase('awaiting', 'handed to Kate'); publish();
      return { ok: true, handedToKate: true, heard, handoff: h, ms: last.ms };
    }
    return listen({ wav, speak: true, ask: true });
  }

  setPhase('listening', 'awaiting the request');
  const ready = await up('AudioIn');
  if (!ready.ok) { setPhase('off', 'no microphone door'); return { ok: false, step: 'audioin', ...ready }; }
  const cap = await j(`${AUDIOIN}/api/capture`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seconds }),
  }, (Number(seconds) + 30) * 1000);
  if (!cap.ok) { setPhase('awaiting', 'capture failed'); return { ok: false, step: 'capture', ...cap.body }; }

  setPhase('thinking', 'microphone closed');
  const stt = transcribe(cap.body.file);
  if (!stt.ok) { setPhase('awaiting', 'stt failed'); return { ok: false, step: 'stt', ...stt }; }
  const heard = stt.transcript || '';

  if (PASS_TO_KATE.test(heard)) {
    // say it first: the person asked for Kate, so the room hears that the request landed before the handoff is attempted
    const spoke = await sayText('Passing you to Kate.');
    const h = await handoff(heard);
    last = {
      at: new Date().toISOString(), seconds, level: { rms: cap.body.rms, peak: cap.body.peak, silent: cap.body.silent, device: cap.body.device },
      heard, engine: stt.engine, transcript: heard, answer: { to: 'kate', handoff: h }, spoke, ms: Date.now() - t0,
    };
    appendTurn({ at: last.at, heard, answer: { to: 'kate', handoff: h }, spoke: last.spoke?.provider ?? null, ms: last.ms, seconds });
    setPhase('awaiting', 'handed to Kate'); publish();
    return { ok: true, greetedWith: GREETING, handedToKate: true, heard, handoff: h, ms: last.ms };
  }

  const r = await listen({ wav: cap.body.file, speak: true, ask: true });
  return { ...r, greetedWith: GREETING, greeted: greet.ok !== false };
}

/** The full loop. `wav` lets a caller hand in audio instead of using the microphone - that is how it is tested. */
async function listen({ seconds = CAPTURE, wav = null, sttUrl = null, speak = true, ask = true } = {}) {
  const startedPhase = wav ? 'thinking' : 'listening';
  const t0 = Date.now();
  let file = wav;
  let level = null;
  if (!file) {
    setPhase('listening', 'capture open');
    const ready = await up('AudioIn');
    if (!ready.ok) { last = { at: new Date().toISOString(), error: ready }; setPhase('off', 'no microphone door'); return { ok: false, step: 'audioin', ...ready }; }
    const cap = await j(`${AUDIOIN}/api/capture`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seconds }),
    }, (Number(seconds) + 30) * 1000);
    if (!cap.ok) { last = { at: new Date().toISOString(), error: cap.body }; setPhase('awaiting', 'capture failed'); return { ok: false, step: 'capture', ...cap.body }; }
    file = cap.body.file; level = { rms: cap.body.rms, peak: cap.body.peak, silent: cap.body.silent, device: cap.body.device };
  }
  setPhase('thinking', 'microphone closed');
  const stt = transcribe(file, sttUrl || comms.sttUrl || null);
  if (!stt.ok) { last = { at: new Date().toISOString(), error: stt }; setPhase('awaiting', 'stt failed'); return { ok: false, step: 'stt', ...stt }; }

  let answer = null;
  if (ask && AGENT) {
    // Two shapes: an OpenAI-compatible local server (llama-server on this node's GPU), or any endpoint that takes
    // {text} and answers {answer}. The card is the node's own, so the answer never leaves the machine.
    const openai = /\/v1\/(chat\/completions|completions)/.test(AGENT);
    const payload = openai
      ? { model: comms.answerModel ?? 'local', stream: false, max_tokens: Number(comms.answerTokens ?? 120),
          messages: [
            { role: 'system', content: comms.answerPrompt ?? [
              'You are Kate, the voice of this machine on a home network. You are speaking out loud in a room.',
              'Your body: the microphone works (you just heard the question), the speakers work, and there is NO camera.',
              'Answer in at most two short spoken sentences. Plain words, no lists, no markdown, no emoji.',
              'Never claim you cannot hear the person - you transcribed them, that is how you got the question.',
              'If the question is unclear, ask them to say it again in one sentence.',
              'Never invent numbers or facts about other machines; if you do not know, say so in one sentence.',
            ].join(' ') },
            { role: 'user', content: stt.transcript },
          ] }
      : { text: stt.transcript, ref: REF, at: new Date().toISOString() };
    const a = await j(AGENT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }, 180000);
    if (!a.ok) answer = { ok: false, why: 'agent_failed', detail: a.body };
    else if (openai) answer = (a.body.choices?.[0]?.message?.content ?? '').trim() || { ok: false, why: 'agent_empty' };
    else answer = a.body.answer || a.body.text || a.body;
  }

  const spoken = answer && typeof answer === 'string' ? answer : null;
  let said = null;
  if (speak && spoken) {
    await up('AudioOut');
    const s = await j(`${AUDIOOUT}/api/say`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: spoken }),
    }, 240000);
    said = s.ok ? { provider: s.body.provider, ms: s.body.wallMs, player: s.body.player } : s.body;
  }

  last = {
    at: new Date().toISOString(), seconds, level, heard: stt.transcript, engine: stt.engine,
    transcript: stt.transcript, answer, spoke: said, ms: Date.now() - t0,
  };
  appendTurn({ at: last.at, heard: last.transcript, answer: typeof answer === 'string' ? answer : (answer || null),
    spoke: last.spoke?.provider ?? null, ms: last.ms, seconds });
  setPhase('awaiting', 'turn finished');   // the microphone is the trigger's again
  publish();
  return { ok: true, ...last };
}

const VISUAL = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'public', 'portal.html');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  // the visual half of the portal: a full-screen page for the room, so the person talking can read what was heard
  if (p === '/' || p === '/visual') {
    try {
      const html = fs.readFileSync(VISUAL, 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(html);
    } catch (e) {
      return send(res, 500, { ok: false, why: 'no_visual_page', lookedFor: VISUAL, detail: e.message });
    }
  }

  if (p === '/health') return send(res, 200, { ok: true, door: 'CommsNode', ref: REF, port: PORT });

  if (p === '/api/devices') {
    await Promise.all([up('AudioIn'), up('VideoIn'), up('AudioOut')]);
    const [a, v, o] = await Promise.all([j(`${AUDIOIN}/api/devices`, {}, 15000), j(`${VIDEOIN}/api/devices`, {}, 15000), j(`${AUDIOOUT}/api/devices`, {}, 15000)]);
    return send(res, 200, {
      ok: true, ref: REF,
      mic: a.ok ? a.body.mic : { down: AUDIOIN, detail: a.body },
      cameras: v.ok ? v.body.cameras : { down: VIDEOIN, detail: v.body },
      cameraSource: v.ok ? v.body.source : null,
      speakers: o.ok ? o.body.audio : { down: AUDIOOUT, detail: o.body },
      doors: { audioIn: a.status, videoIn: v.status, audioOut: o.status },
    });
  }

  if (p === '/api/listen' && req.method === 'POST') {
    const body = await readBody(req);
    const r = await withMic(() => listen(body));
    return send(res, r.ok ? 200 : 503, r);
  }

  // the wake word's landing point: the trigger is all this needs to be
  if (p === '/api/wake' && req.method === 'POST') {
    const body = await readBody(req);
    hits++;
    console.log('[comms] wake', JSON.stringify(body));
    emit('comms.wake.heard', {
      ref: REF,
      phrase: String(body?.phrase ?? '').slice(0, 200),
      text: String(body?.text ?? '').slice(0, 300),
      confidence: body?.confidence ?? null,
    });
    // answer asynchronously so the recogniser is not blocked while a turn runs
    withMic(() => exchange({ seconds: CAPTURE })).then((r) => console.log('[comms] turn ->', JSON.stringify(r).slice(0, 300))).catch(() => { });
    return send(res, 202, { ok: true, accepted: 'wake', capture: CAPTURE, at: new Date().toISOString() });
  }

  if (p === '/api/turn' && req.method === 'POST') {
    const body = await readBody(req);
    const r = await withMic(() => exchange({ seconds: body.seconds ?? CAPTURE, wav: body.wav ?? null }));
    return send(res, r.ok ? 200 : 503, r);
  }

  if (p === '/api/say' && req.method === 'POST') {
    const body = await readBody(req);
    await up('AudioOut');
    const s = await j(`${AUDIOOUT}/api/say`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 240000);
    return send(res, s.status || 502, s.body);
  }

  // testing the trigger without a person: bring the door up, hand it a wav, hear the matcher's verdict
  if (p === '/api/wake/test' && req.method === 'POST') {
    const body = await readBody(req);
    const ready = await up('WakeWord');
    if (!ready.ok) return send(res, 503, ready);
    const r = await j(`${WAKEWORD}/api/test`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 300000);
    return send(res, r.status || 502, r.body);
  }

  if (p === '/api/wake/arm' && req.method === 'POST') {
    const ready = await up('WakeWord');
    if (!ready.ok) return send(res, 503, ready);
    const r = await j(`${WAKEWORD}/api/arm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }, 30000);
    return send(res, r.status || 502, r.body);
  }

  /**
   * GPU LEASE. A resident model server holds the card even while it is idle - on a 2 GB card a 1.5B model leaves no
   * room for a miner, so "parked, not working" would be a promise the hardware cannot keep. The lease is the guard's
   * own pin file, written with service:true so the guard knows a service (not a person) took the card and resumes
   * the moment it is released.
   */
  if (p === '/api/gpu/lease' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.on === false || body.release === true) {
      try { fs.unlinkSync(PIN_FILE); } catch { }
      // Releasing the card means the CARD IS FREE, not just the paperwork: a resident model server that keeps 1.8 GB
      // of a 2 GB card while the pin is gone is a miner that starts and then cannot allocate. Unless the caller asks
      // to keep the server warm, releasing the lease stops it through ProcessWrapper.
      const stopName = String(body.stop ?? comms.gpuService ?? 'comms-llm');
      let stopped = null;
      if (body.keep !== true && stopName) {
        const rows = await j(`${PW}/api/processes`, {}, 8000);
        const live = (rows.body?.processes ?? []).filter((r) => r.name === stopName && r.life === 'running');
        for (const row of live) await j(`${PW}/api/processes/${row.id}/kill`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"force":true}' }, 15000);
        stopped = live.length;
      }
      publishExtra({ lease: null });
      return send(res, 200, { ok: true, lease: null, pin: PIN_FILE, released: true, stoppedProcesses: stopped });
    }
    const lease = {
      service: true, owner: 'comms', why: String(body.why ?? 'local model resident'),
      at: new Date().toISOString(),
      until: new Date(Date.now() + Math.max(1, Number(body.minutes ?? 60)) * 60000).toISOString(),
    };
    fs.mkdirSync(path.dirname(PIN_FILE), { recursive: true });
    fs.writeFileSync(PIN_FILE, JSON.stringify(lease, null, 2), 'utf8');
    publishExtra({ lease });
    return send(res, 200, { ok: true, lease, pin: PIN_FILE });
  }

  if (p === '/api/gpu/lease') {
    let lease = null;
    try { lease = JSON.parse(fs.readFileSync(PIN_FILE, 'utf8')); } catch { }
    return send(res, 200, { ok: true, lease, pin: PIN_FILE, exists: fs.existsSync(PIN_FILE) });
  }

  /**
   * LIVE. Everything the room needs at ten frames a second: the microphone level right now, and the trigger door's last
   * transcript - which is a real word-for-word reading of the last three seconds, not a sample of it. Polled by the page
   * so the waveform and the running text move while the person is still talking.
   */
  if (p === '/api/log') {
    const n = Math.max(1, Math.min(RING_MAX, Number(url.searchParams.get('n') ?? 30)));
    return send(res, 200, { ok: true, file: logFile(), count: RING.length, turns: RING.slice(-n) });
  }

  if (p === '/api/live') {
    // the door that owns the microphone is lazy; the live view is the one caller that needs it awake
    if (!liveAudioReady) { liveAudioReady = up('AudioIn').then(() => true).catch(() => false); }
    await liveAudioReady;
    const now = Date.now();
    if (LIVE.body && now - LIVE.at < 800) return send(res, 200, { ...LIVE.body, cached: true });
    if (!LIVE.busy) {
      LIVE.busy = (async () => {
        const [lvl, wake] = await Promise.all([
          j(`${AUDIOIN}/api/level?seconds=0.5`, {}, 6000).catch(() => ({ ok: false })),   // the door samples for a moment
          j(`${WAKEWORD}/api/status`, {}, 4000).catch(() => ({ ok: false })),
        ]);
        return {
          ok: true, at: new Date().toISOString(), phase,
          level: lvl.ok ? { rms: lvl.body.rms ?? null, peak: lvl.body.peak ?? null, silent: lvl.body.silent ?? null, device: lvl.body.device ?? null }
            : (LIVE.body && LIVE.body.level && Date.now() - LIVE.at < 4000
                ? { ...LIVE.body.level, stale: true }          // one missed sample must not blank the meter
                : { error: 'audioin_down' }),
          heard: wake.ok ? { text: wake.body.lastHeard?.text ?? null, at: wake.body.lastHeard?.at ?? null, chunks: wake.body.chunks ?? null, state: wake.body.state ?? null } : { error: 'wakeword_down' },
        };
      })().then((b) => { LIVE.body = b; LIVE.at = Date.now(); LIVE.busy = null; return b; })
        .catch((e) => { LIVE.busy = null; return { ok: false, why: 'live_failed', detail: e.message }; });
    }
    const body = await LIVE.busy;
    return send(res, 200, body);
  }

  if (p === '/api/live-old') {
    const [lvl, wake] = await Promise.all([{ ok: false }, { ok: false }]);
    return send(res, 200, {
      ok: true, at: new Date().toISOString(), phase,
      level: lvl.ok ? { rms: lvl.body.rms ?? null, peak: lvl.body.peak ?? null, silent: lvl.body.silent ?? null, device: lvl.body.device ?? null } : { error: 'audioin_down' },
      heard: wake.ok ? { text: wake.body.lastHeard?.text ?? null, at: wake.body.lastHeard?.at ?? null, chunks: wake.body.chunks ?? null, state: wake.body.state ?? null } : { error: 'wakeword_down' },
    });
  }

  if (p === '/api/state') return send(res, 200, {
    ok: true, ref: REF, hits, last, phase, phaseAt, agent: AGENT || null, lease: extraLease,
    doors: { audioIn: AUDIOIN, videoIn: VIDEOIN, audioOut: AUDIOOUT, wakeWord: WAKEWORD },
  });

  /**
   * THE SHOW. `start` refuses to begin unless every line has a wav and a duration, and answers with the reasons instead
   * of going quiet later. The page reads the same record the runner writes, so voice and screen cannot disagree.
   */
  if (p === '/show') {
    try {
      const html = fs.readFileSync(SHOW_PAGE, 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(html);
    } catch (e) { return send(res, 500, { ok: false, why: 'no_show_page', lookedFor: SHOW_PAGE, detail: e.message }); }
  }

  if (p === '/api/show') {
    let lines = null, doc = null;
    try { doc = readShow(); } catch { }
    if (url.searchParams.get('lines') === '1' && doc) {
      lines = doc.lines.map((l) => ({ id: l.id, kicker: l.kicker ?? null, head: l.head ?? null, sub: l.sub ?? null, ms: l.ms ?? null }));
    }
    return send(res, 200, {
      ok: true, ref: REF, phase: SHOW.phase, beat: SHOW.beat,
      // before the first word the screen still says who it is for and how many beats are coming: it is a portal, not a
      // blank screen, and the person walking up should be able to read that it is ready
      total: SHOW.total || (doc ? doc.lines.length : 0),
      line: SHOW.line,
      title: SHOW.title ?? (doc ? doc.title ?? null : null),
      guest: SHOW.guest ?? (doc ? doc.guest ?? null : null),
      startedAt: SHOW.startedAt, at: SHOW.at, mic: SHOW.mic, errors: SHOW.errors,
      // the clock is the hub's, not the page's: a page loaded after the fact must show the presentation's duration, not
      // the time since it ended
      elapsedMs: SHOW.phase === 'playing' && SHOW.startedAt ? Date.now() - Date.parse(SHOW.startedAt) : SHOW.elapsedMs,
      speaker: { url: AUDIOOUT, device: SHOW.device }, lines,
    });
  }

  if (p === '/api/show/start' && req.method === 'POST') {
    if (SHOW.phase === 'playing') return send(res, 409, { ok: false, why: 'already_playing', beat: SHOW.beat });
    let doc;
    try { doc = readShow(); } catch (e) { return send(res, 503, { ok: false, why: 'show_unreadable', file: SHOW_FILE, detail: e.message }); }
    const problems = showReadiness(doc);
    if (problems.length) return send(res, 503, { ok: false, why: 'not_ready', file: SHOW_FILE, problems });
    runShow().catch((e) => { SHOW.phase = 'failed'; SHOW.errors.push({ why: 'runner_failed', detail: e.message }); publish(); });
    return send(res, 202, {
      ok: true, started: true, beats: doc.lines.length,
      totalMs: doc.lines.reduce((a, l) => a + Number(l.ms) + Number(doc.gapMs ?? 900), 0), speaker: AUDIOOUT,
    });
  }

  if (p === '/api/show/stop' && req.method === 'POST') {
    const was = SHOW.phase;
    SHOW.phase = 'stopped'; SHOW.at = new Date().toISOString();
    SHOW.elapsedMs = SHOW.startedAt ? Date.now() - Date.parse(SHOW.startedAt) : null; publish();
    return send(res, 200, { ok: true, was, now: SHOW.phase, beat: SHOW.beat });
  }

  // the last beat's measurement, on demand: the microphone is claimed here, never assumed
  if (p === '/api/show/mic' && req.method === 'POST') {
    const body = await readBody(req);
    const m = await probeMic(Number(body.seconds ?? 3));
    return send(res, m.ok ? 200 : 503, m);
  }

  send(res, 404, { ok: false, why: 'no_such_endpoint', path: p });
});

server.listen(PORT, HOST, () => {
  loadRecent();
  console.log(`[comms] ${REF} on ${HOST}:${PORT} -> mic ${AUDIOIN} cam ${VIDEOIN} say ${AUDIOOUT} wake ${WAKEWORD} stt ${whisperExe() ? 'whisper.cpp' : (comms.sttUrl || 'none')}`);
  publish();
  setInterval(publish, 30000);
  // The trigger is the one door that is not lazy: if nothing is watching for the phrase, nothing ever starts the loop.
  // Everything expensive behind it (capture, whisper) is still started on demand. `--wake-auto false` leaves it unarmed
  // for a session that needs the microphone to itself (a demo with a measured capture, a speaker-mic echo test).
  if (String(argOf('wake-auto', comms.wakeAuto ?? 'true')) === 'true') {
    up('WakeWord').then((r) => console.log('[comms] wake door', JSON.stringify(r))).catch((e) => console.log('[comms] wake door failed', e.message));
  }
});

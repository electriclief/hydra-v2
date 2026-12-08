#!/usr/bin/env node
/**
 * PORTAL — the phone face of this node.
 *
 * One door, one page, one conversation. The page carries a microphone and a text box; the door puts what arrives into
 * THIS box's own Hermes instance — not an instance, the one already running here — and returns the answer as markdown
 * for the page to render as HTML.
 *
 * HOW IT REACHES *THIS* INSTANCE. The instance's conversation is a LOCAL session, and the session authority refuses a
 * second writer by design: the API server's principal is `api` while the session's owner is the Windows user, so an
 * API write into it answers `permission_denied`, and a CLI `--resume` of an API-created session answers
 * `session_read_only`. The one road that writes into the desk's transcript as its actual owner is the CLI the operator
 * himself uses: a `hermes chat --resume <id> --oneshot` child. It costs the process start (~8 s on this box) and it is
 * literally this session — same history, same tools, same memory, same model.
 *
 * FALLBACK: Tell Mom (:8139) is the protocol the operator already trusts. When a turn cannot be run (the desk is
 * paused, the session is gone, the CLI refuses) the door tells Mom with wants:"answer" so the message still lands on
 * the pane and Discord, and says so instead of pretending.
 *
 * NO CREDENTIAL LEAVES THE BOX. The API key is read from the instance's .env per call for the read-only session
 * routes, never sent to the page.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const TMP = path.join(os.tmpdir(), 'hydra-portal');
for (const d of [DATA, TMP]) fs.mkdirSync(d, { recursive: true });

const argOf = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const PORT = Number(argOf('port', process.env.PORT || 8888));
const HOST = argOf('host', '0.0.0.0');

const HERMES_HOME = process.env.HERMES_HOME || 'C:/Users/User/AppData/Local/hermes';
const ENV_FILE = path.join(HERMES_HOME, '.env');
const GATEWAY = String(process.env.PORTAL_GATEWAY || 'http://127.0.0.1:8642').replace(/\/$/, '');
const TELLMOM = String(process.env.PORTAL_TELLMOM || 'http://127.0.0.1:8139').replace(/\/$/, '');
const RESOLVER = String(process.env.PORTAL_RESOLVER || 'http://127.0.0.1:8136').replace(/\/$/, '');
const STATE = String(process.env.PORTAL_STATE || 'http://127.0.0.1:8127').replace(/\/$/, '');
const MIRROR = String(process.env.PORTAL_MIRROR || 'http://127.0.0.1:8137').replace(/\/$/, '');
/* The Menu door's /api/tree is the ONE parse of State that the operator already trusts in the Hydra app: live beats,
   a verdict per node, and each node's services. The portal reads it instead of Mirror's aggregate so both surfaces
   agree about a node the moment it is rebooted, not on Mirror's slower cadence. */
const MENU = String(process.env.PORTAL_MENU || 'http://127.0.0.1:8133').replace(/\/$/, '');
const TOT = String(process.env.PORTAL_TOT || 'http://127.0.0.1:8135').replace(/\/$/, '');
const TTS_PORT = Number(process.env.PORTAL_TTS_PORT || 8144);
/** Which cast voice the phone speaks with. `narrator` is the chronicler — a low male register (am_onyx, 122 Hz).
 *  The portal speaks as `kate` (kokoro af_bella, ~250 Hz), the female voice the operator asked for. Override with
 *  PORTAL_VOICE=<cast name>, or PORTAL_VOICE=af_sky / am_onyx for a raw kokoro id. */
const TTS_VOICE = process.env.PORTAL_VOICE || 'kate';
const BUILD = (() => {
  try {
    const r = spawnSync('git', ['-C', path.join(__dirname, '..', '..'), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
    return (r.stdout || '').trim() || 'unknown';
  } catch { return 'unknown'; }
})();
const HERMES_BIN = process.env.PORTAL_HERMES || path.join(HERMES_HOME, 'hermes-agent/.hermes/bin/hermes.exe');
const WHISPER_BIN = process.env.PORTAL_WHISPER || 'C:/AI/speech/stage/whisper/Release/whisper-cli.exe';
const WHISPER_MODEL = process.env.PORTAL_WHISPER_MODEL || 'C:/AI/speech/models/ggml-tiny.en.bin';
const FFMPEG = process.env.PORTAL_FFMPEG || 'ffmpeg';
const TURN_TIMEOUT_MS = Number(process.env.PORTAL_TURN_TIMEOUT_MS || 20 * 60 * 1000);

/* ------------------------------------------------------- gate 2: events through the handler (:8126) */
// A message in and an answer out are the two facts this door produces that the rest of the shelf watches. Both are
// fired from the TURN, not from the SSE writer: a stream reconnecting must not look like a new question, and a turn
// that is retried behind the door is still one message. Fire-and-forget with a 3 s timeout - the handler being down
// must never fail a conversation.
const EVENTS_URL = String(process.env.PORTAL_EVENTS || 'http://127.0.0.1:8126').replace(/\/+$/, '');
const PORTAL_EVENTS = [
  { name: 'portal.message.in', description: 'a person sent a message to the portal (text, channel, chars)' },
  { name: 'portal.message.answered', description: 'the desk finished a portal message: ok, reason, chars, ms' },
];
let emitFailures = 0;
function emit(name, payload) {
  if (typeof fetch !== 'function') return;
  void fetch(`${EVENTS_URL}/api/events/trigger`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, payload, source: 'process' }),
    signal: AbortSignal.timeout(3000),
  }).then((r) => { if (!r.ok) throw new Error(`http_${r.status}`); emitFailures = 0; })
    .catch((e) => { emitFailures += 1; if (emitFailures === 1) log('event', name, `NOT delivered (${EVENTS_URL}): ${e.message}`); });
}
for (const ev of PORTAL_EVENTS) {
  if (typeof fetch !== 'function') break;
  void fetch(`${EVENTS_URL}/api/events/declare`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ev), signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}
const CFG_FILE = path.join(DATA, 'portal.json');
const MAX_AUDIO_BYTES = 30 * 1024 * 1024;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), '[portal]', ...a);

/* A phone must never see the door vanish because one request threw: log it and keep serving the page. */
process.on('uncaughtException', (e) => {
  try { log('uncaught', (e && (e.stack || e.message)) ? String(e.stack || e.message).split('\n').slice(0, 2).join(' | ') : String(e)); } catch {}
});
process.on('unhandledRejection', (e) => {
  try { log('unhandled', (e && (e.stack || e.message)) ? String(e.stack || e.message).split('\n').slice(0, 2).join(' | ') : String(e)); } catch {}
});

/* ------------------------------------------------------------------ helpers */

const j = async (url, opts = {}, timeout = 30000) => {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const type = r.headers.get('content-type') || '';
    const body = type.includes('json') ? await r.json() : await r.text();
    return { status: r.status, ok: r.ok, body, headers: Object.fromEntries(r.headers) };
  } catch (e) {
    return { status: 0, ok: false, body: { ok: false, why: 'unreachable', url, detail: e.message } };
  } finally {
    clearTimeout(t);
  }
};

/** The key is read per call, never cached in a variable that could be logged, never sent to the page. */
function apiKey() {
  try {
    const line = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/).find((l) => /^API_SERVER_KEY=/.test(l));
    if (!line) return '';
    return line.slice('API_SERVER_KEY='.length).trim().replace(/^["']|["']$/g, '');
  } catch {
    return '';
  }
}

const auth = () => {
  const k = apiKey();
  return k ? { authorization: 'Bearer ' + k } : {};
};

const gw = (p, opts = {}, timeout = 30000) =>
  j(GATEWAY + p, { ...opts, headers: { ...auth(), ...(opts.headers || {}) } }, timeout);

const short = (id) => (id || '').replace(/^local-/, '').slice(0, 10);

/* ------------------------------------------------------------------- config */

function readCfg() {
  try {
    return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
  } catch {
    return { follow: 'newest-cli', sessionId: null, attachedAt: null };
  }
}

function writeCfg(cfg) {
  fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 1) + '\n', 'utf8');
}

/* ----------------------------------------------------------------- instance */

let instCache = { at: 0, value: null };

/**
 * Which instance does this door talk to?
 *  - `newest-cli`: the newest non-archived session whose source is `cli` — the one the operator is sitting in.
 *  - `pin`: the session id recorded in data/portal.json, even if a newer one appears.
 * A pin is honoured first when follow === 'pin'; otherwise the newest CLI session wins and the pin is the fallback (so
 * a box whose CLI has not been used today still answers on the last session it had).
 */
async function resolveInstance(force = false) {
  if (!force && instCache.value && Date.now() - instCache.at < 5000) return instCache.value;
  const cfg = readCfg();
  let out = null;
  if (cfg.follow === 'pin' && cfg.sessionId) {
    const r = await gw(`/api/sessions/${encodeURIComponent(cfg.sessionId)}`, {}, 8000);
    if (r.ok) out = row(r.body.session || r.body, 'pin');
  }
  if (!out) {
    // `source=cli` is a trap: the API filters on the RAW source string and today's interactive sessions are stored as
    // `local` (legacy ones as `cli`), so that filter returned only old sessions and a live desk session was invisible.
    // Read the unfiltered list instead — it is already newest-first by last activity — and keep the sources a person's
    // own chat can have.
    const r = await gw('/api/sessions?limit=25', {}, 8000);
    const rows = (r.ok && (r.body.data || r.body.sessions)) || [];
    const skip = new Set(cfg.skip || []);
    const desk = rows.filter((s) => !s.archived && !s.hidden && !skip.has(s.id)
      && ['local', 'cli'].includes(String(s.source)) && (s.message_count ?? 0) > 0);
    const pick = desk[0];
    if (pick) out = row(pick, 'newest-desk');
  }
  if (!out && cfg.sessionId) out = { sessionId: cfg.sessionId, short: short(cfg.sessionId), source: null, title: null, from: 'stale-pin' };
  if (!out) out = { sessionId: null, short: null, source: null, title: null, from: 'none' };
  out.follow = cfg.follow || 'newest-cli';
  out.attachedAt = cfg.attachedAt || null;
  instCache = { at: Date.now(), value: out };
  return out;
}

function row(s, from) {
  if (!s) return null;
  const id = s.id || s.session_id || null;
  if (!id) return null;
  return {
    sessionId: id,
    short: short(id),
    source: s.source || null,
    title: s.title || null,
    model: s.model || null,
    messageCount: s.message_count ?? s.messageCount ?? null,
    lastActive: s.last_active || s.lastActive || null,
    preview: (s.preview || '').slice(0, 160) || null,
    from,
  };
}

/* ---------------------------------------------------------------- tell mom */

/** Tell Mom — the operator's own protocol, used when the desk will not take a turn. */
async function tellMom(text, why) {
  const body = {
    severity: 'note',
    subject: 'Portal · phone',
    body: `${text}\n\n(the portal could not run this turn on the desk session: ${why})`,
    wants: 'answer',
    dedupeKey: 'portal:' + Date.now().toString(36),
    channels: ['pane', 'discord'],
  };
  const r = await j(`${TELLMOM}/api/tell`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, 20000);
  return { ok: r.ok && r.body && r.body.ok !== false, status: r.status, detail: r.body };
}

/* ---------------------------------------------------------------- the turn */

/**
 * THE TRANSPORT IS THE POINT. See the header: the desk session's owner is the Windows user, so the only writer that may
 * append a turn is a CLI process of that same user. One child per turn; one turn at a time per door, because two
 * children resuming one session would race the transcript.
 */
let activeTurn = null;

function childEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^HERMES_/.test(k) && k !== 'HERMES_HOME' && k !== 'HERMES_REAL_HOME') continue;
    out[k] = v;
  }
  return out;
}

function classify(exitCode, stderr, stdout) {
  const blob = (stderr + '\n' + stdout).toLowerCase();
  if (blob.includes('session_read_only')) return 'session_read_only';
  if (blob.includes('is paused') || blob.includes('paused turn')) return 'desk_paused';
  if (blob.includes('another turn') || blob.includes('turn lease') || blob.includes(' is busy')
      || blob.includes('lease') || blob.includes('in use') || blob.includes('already running')
      || blob.includes('another process')) return 'desk_busy';
  if (blob.includes('not found') || blob.includes('no such session')) return 'no_such_session';
  return exitCode === 0 ? null : 'turn_failed';
}

function runTurn(sessionId, text, onDelta) {
  return new Promise(async (resolve) => {
    const t0 = Date.now();
    const qfile = path.join(TMP, `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.txt`);
    await fsp.writeFile(qfile, text, 'utf8');
    let child;
    try {
      child = spawn(HERMES_BIN, ['chat', '--resume', sessionId, '--oneshot', '--query-file', qfile, '--format', 'stream-json'], {
        env: childEnv(),
        cwd: 'C:/AI/hydra-local',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      await fsp.unlink(qfile).catch(() => {});
      return resolve({ ok: false, reason: 'spawn_failed', detail: e.message, ms: Date.now() - t0 });
    }
    activeTurn = { sessionId, startedAt: t0, child };
    /* A turn on this session can only run when the desk is between turns: it queues behind whatever the desk is
       doing. Say so while it waits instead of leaving a still screen — and do not queue forever. */
    const capMs = Number(process.env.PORTAL_TURN_MS || 300000);
    const cap = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve({ ok: false, reason: 'desk_busy', ms: Date.now() - t0, text: '',
        detail: `the desk did not free up within ${Math.round(capMs / 1000)}s — close the desk's current turn, or ask again` });
    }, capMs);
    let out = '';
    let errOut = '';
    let result = null;
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) > -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        if (!line.startsWith('{')) { out += line + '\n'; continue; }
        let d;
        try { d = JSON.parse(line); } catch { continue; }
        if (d.type === 'text' && typeof d.text === 'string') {
          out += d.text;
          if (onDelta) onDelta(d.text);
        } else if (d.type === 'result') {
          result = d;
        }
      }
    });
    child.stderr.on('data', (c) => {
      errOut += c.toString('utf8');
      if (errOut.length > 8000) errOut = errOut.slice(-8000);
    });
    const killer = setTimeout(() => { try { child.kill(); } catch {} }, TURN_TIMEOUT_MS);
    child.on('error', (e) => { errOut += '\n' + e.message; });
    child.on('close', async (code) => {
      clearTimeout(killer);
      clearTimeout(cap);
      activeTurn = null;
      await fsp.unlink(qfile).catch(() => {});
      const ms = Date.now() - t0;
      const finalText = (result && result.text) || out.trim();
      const reason = code === 0 && finalText
        ? null
        : classify(code, errOut, out + (result && result.error ? '\n' + result.error : ''));
      resolve({
        ok: !reason,
        reason,
        text: finalText,
        exitCode: code,
        usage: result && result.tokens
          ? { input_tokens: result.tokens.input, output_tokens: result.tokens.output }
          : null,
        sessionId: (result && result.session_id) || sessionId,
        detail: reason ? String(errOut || (result && result.error) || out).replace(/^Error:\s*/i, '').slice(-600) : undefined,
        ms,
      });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TRANSIENT = new Set(['desk_busy', 'door_busy']);
const NOT_WORTH_TELLING = new Set(['desk_busy', 'door_busy', 'desk_paused']);

/**
 * The policy in one place, shared by the sync and streamed routes:
 *  - a session whose last turn was interrupted (`desk_paused`) can never be resumed — Hermes refuses on purpose. It is
 *    remembered and skipped, and the next desk session is tried, because a paused probe session otherwise keeps winning
 *    "newest" and becomes a permanent dead end.
 *  - `desk_busy` is a wait, not a failure: the desk is mid-turn, which is the normal case when somebody types on the
 *    phone while the agent is working. Wait up to two minutes, then say so.
 */
async function turnWithPolicy(text, onDelta, note) {
  const t0 = Date.now();
  emit('portal.message.in', { text: String(text || '').slice(0, 300), channel: onDelta ? 'stream' : 'say', chars: String(text || '').length });
  const r = await turnWithPolicyOnce(text, onDelta, note);
  emit('portal.message.answered', {
    ok: Boolean(r && r.ok),
    reason: (r && r.reason) || null,
    chars: String((r && r.text) || '').length,
    ms: (r && r.ms) || (Date.now() - t0),
    sessionId: (r && (r.sessionId || (r.inst && r.inst.sessionId))) || null,
    told: Boolean(r && r.told),
  });
  return r;
}
async function turnWithPolicyOnce(text, onDelta, note) {
  let inst = await resolveInstance(true);
  const deadline = Date.now() + 120000;
  let skipped = 0;
  for (;;) {
    if (!inst.sessionId) return { ok: false, reason: 'no_instance', inst };
    if (activeTurn) {
      if (Date.now() < deadline) { if (note) note('another turn is already running through this door — waiting'); await sleep(1500); continue; }
      return { ok: false, reason: 'door_busy', inst };
    }
    const r = await runTurn(inst.sessionId, text, onDelta && ((d) => onDelta(d, inst)));
    if (r.ok) return { ...r, inst };
    if (r.reason === 'desk_paused' && skipped < 2) {
      skipped++;
      const cfg = readCfg();
      cfg.skip = Array.from(new Set([...(cfg.skip || []), inst.sessionId])).slice(-10);
      writeCfg(cfg);
      log('session paused, skipping:', inst.short, '->', String(r.detail || '').slice(0, 120));
      if (note) note(`session ${inst.short} is paused (a turn was interrupted there) — trying the next desk session`);
      inst = await resolveInstance(true);
      continue;
    }
    if (TRANSIENT.has(r.reason) && Date.now() < deadline) {
      if (note) note('the desk is mid-turn — waiting for it to finish');
      await sleep(4000);
      continue;
    }
    log('turn failed:', r.reason, String(r.detail || '').slice(0, 200));
    return { ...r, inst };
  }
}

async function say(text) {
  const r = await turnWithPolicy(text);
  if (!r.ok) {
    const told = NOT_WORTH_TELLING.has(r.reason) ? null : await tellMom(text, r.reason);
    return {
      ok: false, reason: r.reason, detail: r.detail, exitCode: r.exitCode, text: r.text || '',
      told, ms: r.ms, sessionId: (r.inst && r.inst.sessionId) || null, instance: (r.inst && r.inst.short) || null,
    };
  }
  setDisplay('Session', r.text, 'session');
  return {
    ok: true,
    answer: r.text,
    status: 'completed',
    usage: r.usage,
    sessionId: r.sessionId,
    instance: r.inst.short,
    ms: r.ms,
  };
}
/** The same turn, streamed: the CLI's stream-json deltas become the door's own named frames. */
async function streamSay(res, text) {
  const inst = await resolveInstance();
  const t0 = Date.now();
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const frame = (ev, data) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch {} };
  const hb = setInterval(() => { try { res.write(': keepalive\n\n'); } catch {} }, 10000);
  let noteTimer = null;
  const done = (payload) => {
    clearInterval(hb); clearInterval(noteTimer);
    frame('done', { ...payload, ms: Date.now() - t0 });
    try { res.end(); } catch {}
  };

  frame('turn', { text, sessionId: inst.sessionId, instance: inst.short });
  if (!inst.sessionId) {
    frame('fail', { reason: 'no_instance', detail: 'no CLI session is visible on this box' });
    return done({ text: '', status: 'failed' });
  }
  frame('meta', { phase: 'spawned', note: 'a CLI turn on the desk session; the process start is the slow part' });

  /* The desk answers one turn at a time. While it is busy this turn waits, and a still screen would read as a hang,
     so say what is happening, every dozen seconds, in the same channel a note uses. */
  noteTimer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    frame('note', { text: `waiting on the desk — it is mid-turn (${s}s); this message is queued behind it` });
  }, 12000);

  let r;
  try {
    r = await turnWithPolicy(text,
      (d) => frame('delta', { text: d }),
      (msg) => frame('note', { text: msg }));
  } catch (e) {
    frame('fail', { reason: 'turn_error', detail: e.message });
    return done({ text: '', status: 'failed' });
  }
  if (!r.ok) {
    frame('fail', { reason: r.reason, detail: r.detail });
    const told = NOT_WORTH_TELLING.has(r.reason) ? null : await tellMom(text, r.reason);
    return done({ text: r.text || '', status: 'failed', told });
  }
  setDisplay('Session', r.text, 'session');
  return done({ text: r.text, status: 'completed', usage: r.usage, sessionId: r.sessionId, ok: true });
}

/* --------------------------------------------------------------------- stt */

function sttAvailable() {
  return fs.existsSync(WHISPER_BIN) && fs.existsSync(WHISPER_MODEL);
}

const MIC_FILE = path.join(DATA, 'mic.json');
const DESKKEYS = path.join(__dirname, '..', 'tools', 'deskkeys.exe');
const VOICE_LOG = [];   /* what each device's voice actually did, last 40 */

function micSource() {
  try { return String(JSON.parse(fs.readFileSync(MIC_FILE, 'utf8')).url || ''); } catch { return ''; }
}

/** Cut `secs` of a streaming WAV into a standalone file: read fmt, find data, keep byteRate*secs bytes. */
function cutWav(buf, secs) {
  if (!buf || buf.length < 44) return null;
  let fmt = null, dataStart = -1, off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 24 <= buf.length) {
      fmt = { audioFormat: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10),
              sampleRate: buf.readUInt32LE(off + 12), byteRate: buf.readUInt32LE(off + 16), bits: buf.readUInt16LE(off + 22) };
    } else if (id === 'data') { dataStart = off + 8; break; }
    if (!Number.isFinite(size) || size < 0 || size > 1e7) break;
    off += 8 + size + (size % 2);
  }
  if (!fmt || !fmt.byteRate || dataStart < 0) return null;
  const need = Math.floor(fmt.byteRate * secs);
  if (buf.length - dataStart < need) return null;
  const body = buf.subarray(dataStart, dataStart + need);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + body.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(fmt.audioFormat, 20);
  h.writeUInt16LE(fmt.channels, 22); h.writeUInt32LE(fmt.sampleRate, 24); h.writeUInt32LE(fmt.byteRate, 28);
  h.writeUInt16LE(Math.round(fmt.channels * fmt.bits / 8), 32); h.writeUInt16LE(fmt.bits, 34);
  h.write('data', 36); h.writeUInt32LE(body.length, 40);
  return Buffer.concat([h, body]);
}

/** Pull `secs` of audio off a live stream. The source never ends, so the slice is the terminator. */
function pullMic(url, secs) {
  return new Promise((resolve) => {
    let settled = false, req = null;
    const finish = (v) => { if (settled) return; settled = true; try { req && req.destroy(); } catch {} resolve(v); };
    let u;
    try { u = new URL(url); } catch (e) { return finish({ ok: false, why: 'bad_url', detail: e.message }); }
    const mod = u.protocol === 'https:' ? require('node:https') : require('node:http');
    req = mod.get({ hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
                   path: u.pathname + u.search, timeout: 15000, headers: { 'user-agent': 'hydra-portal' } }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return finish({ ok: false, why: 'source_' + r.statusCode, source: url }); }
      const chunks = []; let total = 0;
      r.on('data', (c) => {
        chunks.push(c); total += c.length;
        if (total > 12 * 1024) {
          const cut = cutWav(Buffer.concat(chunks), secs);
          if (cut) finish({ ok: true, wav: cut, read: total });
        }
        if (total > 6 * 1024 * 1024) finish({ ok: false, why: 'not_a_wav_stream', source: url });
      });
      r.on('end', () => finish({ ok: false, why: 'stream_ended', source: url }));
      r.on('error', (e) => finish({ ok: false, why: 'read_error', detail: e.message }));
    });
    req.on('timeout', () => finish({ ok: false, why: 'source_timeout', source: url }));
    req.on('error', (e) => finish({ ok: false, why: 'source_unreachable', detail: e.message, source: url }));
    setTimeout(() => finish({ ok: false, why: 'pull_deadline', source: url }), (secs + 12) * 1000);
  });
}

/** Whisper-tiny mishears the household's names, and the names are the whole point of the conversation. */
const NAME_FIXES = [
  [/\b(a\.?\s?kidna|a kidney|a\. kidney|eh kidna|echidna|ekidna|i kidna|kidna)\b/gi, 'Echidna'],
  [/\b(hydra|hider|he dra)\b/gi, 'Hydra'],
  [/\b(sophion|sofa on|sophie on|so fee on)\b/gi, 'Sophion'],
  [/\b(kate|katie|cade)\b/gi, 'Kate'],
  [/\b(destiny|destiney|destiny's)\b/gi, 'Destiny'],
  [/\b(xpsw|x p s w|ex p s w)\b/gi, 'XPSW'],
  [/\b(980 ti|980ti|nine eighty ti)\b/gi, 'GTX-980ti'],
];
function fixNames(text) {
  let out = String(text || '');
  for (const [re, good] of NAME_FIXES) out = out.replace(re, good);
  return out;
}

async function transcribe(buf, ext) {
  const t0 = Date.now();
  if (!sttAvailable()) {
    return { ok: false, why: 'stt_missing', lookedFor: { bin: WHISPER_BIN, model: WHISPER_MODEL }, ms: Date.now() - t0 };
  }
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const src = path.join(TMP, `in-${id}.${ext}`);
  const wav = path.join(TMP, `out-${id}.wav`);
  await fsp.writeFile(src, buf);
  const ff = spawnSync(FFMPEG, ['-y', '-v', 'error', '-i', src, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { timeout: 60000, encoding: 'utf8' });
  if (ff.status !== 0 || !fs.existsSync(wav)) {
    await fsp.unlink(src).catch(() => {});
    return { ok: false, why: 'audio_unreadable', detail: String(ff.stderr || '').slice(-300), ms: Date.now() - t0 };
  }
  const r = spawnSync(WHISPER_BIN, ['-m', WHISPER_MODEL, '-f', wav, '-nt', '-np', '-l', 'en', '-t', '8'], { timeout: 180000, encoding: 'utf8' });
  const text = String(r.stdout || '').replace(/\[[\d:.\s\->]+\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  await fsp.unlink(src).catch(() => {});
  await fsp.unlink(wav).catch(() => {});
  return {
    ok: r.status === 0,
    text,
    engine: 'whisper.cpp ' + path.basename(WHISPER_MODEL).replace(/^ggml-|\.bin$/g, ''),
    model: WHISPER_MODEL,
    ms: Date.now() - t0,
    detail: r.status === 0 ? undefined : String(r.stderr || '').slice(-300),
  };
}

/* ------------------------------------------------------------------ payload */

function readBody(req, limit = MAX_AUDIO_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { code: 'too_large' }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req, 2 * 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('invalid json body'), { code: 'bad_json' });
  }
}

const send = (res, code, obj, headers = {}) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...headers,
  });
  res.end(body);
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  // a voice note is a FILE the portal hands out, so it must arrive as audio or a phone will offer to download it
  // instead of playing it (measured: an .mp3 served as application/octet-stream played in Chrome desktop, not on the handset)
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
};

function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { ok: false, why: 'not_found', file: path.basename(file) });
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': path.extname(file) === '.html' ? 'no-store, must-revalidate' : 'no-cache',
    });
    res.end(buf);
  });
}

/* ------------------------------------------------------------------- pages */

/**
 * Page 0 is the disposable display: whatever was said last, kept to a few lines, replaced on every response. The
 * standing pages come after it, and the display carries links to them. Before anything has been said the display is a
 * summary composed from facts — the way a person would open the conversation: "58 active, 5 waiting. Choose one, or
 * start a new task?"
 */
/* One node, many people. Every path is the page, and the first segment is who is holding the phone:
 *   /            the desk session (the operator's own conversation)
 *   /Sophion     Sophion's conversation, its own resident child and its own page
 * There is no permission anywhere in this — everyone is a full user. The name exists so that small talk stays
 * theirs: "how is your daughter" must not be answered with someone else's daughter.
 */
const DISPLAYS = new Map();          /* user key ('' = the desk) -> display */
const displayKey = (u) => String(u || '').trim().toLowerCase().slice(0, 32);

function displayFor(user) { return DISPLAYS.get(displayKey(user)) || null; }

function setDisplay(title, text, voice, extra = {}, user = '') {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).trim().length > 110 && cur) { lines.push(cur.trim()); cur = ''; }
    cur += s + ' ';
    if (lines.length >= 3) break;
  }
  if (cur.trim() && lines.length < 3) lines.push(cur.trim());
  DISPLAYS.set(displayKey(user), { title: title || 'Echidna · tier 3', lines, at: new Date().toISOString(), voice: voice || 'session',
              bite: extra.bite || null, icon: extra.icon || null, audio: extra.audio || null });
}

/* A RECORDING IS AN ANSWER TOO. When an answer hands over an audio file, tier 3 carries it as a thing you can press:
 * the operator asked for "an icon that launches the audio file", because a link in prose is a link he has to hunt for
 * while a reading is playing. Detected from the answer itself so nothing has to be wired per request. */
const AUDIO_URL = /\bhttps?:\/\/[^\s<>"')\]]+\.(?:mp3|wav|m4a|ogg)(?:\?[^\s<>"')\]]*)?/i;
function audioLinkIn(text) {
  const m = String(text || '').match(AUDIO_URL);
  return m ? m[0] : null;
}

function standingDisplay(counts, rows) {
  const active = rows.filter((r) => r.state === 'active').length;
  const waiting = rows.filter((r) => ['blocked', 'open', 'parked'].includes(r.state)).length;
  const lines = [`${active} active, ${waiting} waiting.`];
  if (counts) lines.push(`${counts.alive}/${counts.nodes} nodes answering · ${counts.ready}/${counts.services} services ready.`);
  lines.push('Choose one, or start a new task.');
  /* Even at rest the page is a bite: one emoji and a sentence, the way she would say it. The detail is on page 3. */
  return { title: 'Echidna · tier 3', lines, at: new Date().toISOString(), voice: 'standing',
           bite: `${active} active, ${waiting} waiting — the desk is free, so choose one or start a new task`, icon: '🐍' };
}

/* One node, in the portal's own dress: verdict first, then what it is doing, then its services behind the fold. The
 * ages are absolute times (beatAt / checkedAt) so the page can tick them once a second without asking the door again —
 * a number that only moves when a poll lands reads as a frozen page. */
function treeRow(n) {
  const svc = n.services || {};
  const list = Array.isArray(svc.list) ? svc.list : [];
  const m = n.miner || {};
  const up = n.up === true;
  const verdict = up ? (n.verdict === 'stale' ? 'stalled' : 'alive') : (n.heartbeatAgeS == null ? 'absent' : 'gone');
  const status = [verdict];
  if (m.algo && (m.hashrate || m.rateHuman)) status.push(`${m.algo} ${m.hashrate || m.rateHuman}`);
  else if (n.doing && n.doing.label) status.push(String(n.doing.label));
  if (svc.installed) status.push(`${svc.ready}/${svc.installed} svc`);
  const at = (ageS) => (ageS == null ? null : new Date(Date.now() - Number(ageS) * 1000).toISOString());
  return {
    ref: n.ref,
    name: n.name || n.ref,
    verdict,
    status,
    up,
    beatAt: at(n.heartbeatAgeS),
    checkedAt: up ? null : at(n.seenAgeS),
    misses: n.misses == null ? null : Number(n.misses),
    doing: n.progress && n.progress.label
      ? String(n.progress.label) + (n.progress.detail ? ' — ' + String(n.progress.detail) : '')
      : (n.doing && n.doing.detail ? String(n.doing.detail) : ''),
    services: list.map((s) => ({
      name: s.name || s.slug, provider: s.provider || '', ready: s.ready !== false, what: s.what || '',
    })),
  };
}

async function composePages(user = '') {
  const inst = await resolveInstance();
  const [mir, tot, menu] = await Promise.all([
    j(`${MIRROR}/api/lan.json`, {}, 5000),
    j(`${TOT}/api/thoughts`, {}, 5000),
    j(`${MENU}/api/tree`, {}, 6000),
  ]);
  const pages = [];
  const counts = mir.ok && mir.body && mir.body.counts;
  const nodes = (mir.ok && mir.body && mir.body.nodes) || [];
  const rows = (tot.ok && tot.body && tot.body.rows) || [];

  const head = displayFor(user) || standingDisplay(counts, rows);
  pages.push({
    kind: 'display',
    title: head.title,
    lines: head.lines,
    at: head.at,
    voice: head.voice,
    bite: head.bite || null,
    icon: head.icon || null,
    audio: head.audio || null,
    links: [
      { page: 1, label: 'Nodes' },
      { page: 2, label: 'Next' },
      { page: 3, label: 'Waiting' },
      { page: 4, label: 'This door' },
    ],
  });

  // Page 1 is the fleet as a tree: one collapsible line per node, its services folded behind it. This is the operator's
  // own sketch — a node is a name and the things it is running, not a paragraph.
  // The rows are read from the Menu's own /api/tree — the SAME parse of State the Hydra app's tree draws — so a node
  // that was just rebooted flips here on the next poll, not whenever Mirror's aggregate next refreshes. Mirror stays as
  // the fallback, and the page says which one it is reading.
  const fleet = menu.ok && menu.body && menu.body.ok && Array.isArray(menu.body.nodes) ? menu.body : null;
  if (fleet) {
    const order = { up: 0, stale: 1, down: 2 };
    const tree = fleet.nodes.slice()
      .sort((a, b) => (order[a.verdict] ?? 3) - (order[b.verdict] ?? 3) || String(a.ref).localeCompare(String(b.ref)))
      .map(treeRow);
    pages.push({
      kind: 'nodes',
      title: `Nodes · ${fleet.counts ? `${fleet.counts.up}/${fleet.counts.nodes} up` : tree.length + ' listed'}`,
      tree,
      source: `state · ${MENU}/api/tree`,
    });
  } else if (!nodes.length) {
    pages.push({ kind: 'nodes', title: 'Nodes', lines: [`neither the node tree (${MENU}) nor the fleet view (${MIRROR}) is answering — the node list is unknown, not empty`] });
  } else {
    const order = { self: 0, alive: 0, stalled: 1, gone: 2, absent: 3 };
    const tree = nodes.slice().sort((a, b) => (order[a.verdict] ?? 4) - (order[b.verdict] ?? 4)).map((n) => {
      const m = n.miner || {};
      const sb = n.standby || {};
      const status = [];
      const v = n.verdict || 'unknown';
      status.push(v);
      if (m.rateHuman) status.push(`${m.algo || 'mining'} ${m.rateHuman}`);
      else if (sb.mode) status.push(String(sb.mode));
      if (n.doors) status.push(`${n.doors.up}/${n.doors.count} doors`);
      if (n.unusual) status.push('unusual');
      return {
        ref: n.ref,
        name: n.name || n.ref,
        verdict: v,
        status,
        up: v === 'alive' || v === 'self',
        beatAt: null,
        checkedAt: null,
        misses: null,
        doing: '',
        services: (n.services || []).map((s) => ({
          name: s.name || s.slug,
          provider: s.provider || '',
          ready: s.ready !== false,
        })),
      };
    });
    pages.push({
      kind: 'nodes',
      title: `Nodes · ${counts ? `${counts.alive}/${counts.nodes} up` : tree.length + ' listed'}`,
      tree,
      source: `mirror · ${MIRROR} (the state tree is silent)`,
    });
  }

  if (!tot.ok) {
    pages.push({ kind: 'next', title: 'Next', lines: [`the train of thought is not answering at ${TOT}`] });
    pages.push({ kind: 'waiting', title: 'Waiting', lines: [`the train of thought is not answering at ${TOT}`] });
  } else {
    const active = rows.filter((r) => r.state === 'active');
    const nextLines = active.slice(0, 6).map((r) => {
      const step = (r.next || [])[0];
      return `${r.ref} · ${r.title}${step ? ' → ' + String(step).slice(0, 110) : ''}`;
    });
    pages.push({ kind: 'next', title: `Next · ${active.length} active`, lines: nextLines.length ? nextLines : ['nothing active on the board'] });
    const waiting = rows.filter((r) => ['blocked', 'open', 'parked'].includes(r.state));
    pages.push({
      kind: 'waiting',
      title: `Waiting · ${waiting.length}`,
      lines: waiting.length
        ? waiting.slice(0, 6).map((r) => `${r.state} · ${r.ref} · ${r.title}`)
        : ['nothing is blocked — no decision is waiting on a person'],
    });
  }
  pages.push({
    kind: 'door',
    title: 'This door',
    lines: [
      `page :${PORT} on 192.168.1.123 · ${activeTurn ? 'a turn is running now' : 'ready'}`,
      `instance ${inst.sessionId || '(none)'}`,
      `transport: a CLI turn on the same session (hermes chat --resume)`,
      `tell mom fallback: ${TELLMOM}`,
      `gateway ${GATEWAY}`,
    ],
  });
  return { everyMs: 20000, count: pages.length, pages };
}

/* ------------------------------------------------------------------- source */

/**
 * "Source: deepseek · api.deepseek.com/v1 · deepseek-v4-flash — clickable and switchable."
 *
 * The brain is read from the instance's own config.yaml (the `model:` block), and the model the *session* will use next
 * is the session row's model, which is what a `/model` switch writes. Switching is done the way Hermes itself prescribes
 * for a resumed session: a slash turn (`/model <id>`), because `-m/--model` is refused on `--resume` ("resume retains
 * gateway session policy"). Verified against the `session_model_usage` ledger in state.db: the switch changes the model
 * that actually gets billed, even though the model's own self-report lies about its id.
 */
function readModelConfig() {
  try {
    const text = fs.readFileSync(path.join(HERMES_HOME, 'config.yaml'), 'utf8');
    const lines = text.split(/\r?\n/);
    const i = lines.findIndex((l) => /^model:\s*$/.test(l));
    const out = { default: null, provider: null, baseUrl: null };
    if (i > -1) {
      for (let k = i + 1; k < lines.length && /^\s+\S/.test(lines[k]); k++) {
        const m = lines[k].match(/^\s+(default|provider|base_url):\s*(.+)$/);
        if (!m) continue;
        const v = m[2].trim().replace(/^["']|["']$/g, '');
        if (m[1] === 'default') out.default = v;
        if (m[1] === 'provider') out.provider = v;
        if (m[1] === 'base_url') out.baseUrl = v;
      }
    }
    return out;
  } catch {
    return { default: null, provider: null, baseUrl: null };
  }
}

async function sourceState() {
  const inst = await resolveInstance();
  const cfgModel = readModelConfig();
  let models = [];
  let providerName = cfgModel.provider;
  const mo = await gw('/api/model/options', {}, 8000);
  const provs = (mo.ok && mo.body && mo.body.providers) || [];
  const cur = provs.find((p) => p.is_current) || provs.find((p) => p.slug === cfgModel.provider);
  if (cur) {
    providerName = cur.name || cur.slug;
    models = (cur.models || []).map((m) => (typeof m === 'string' ? m : (m && (m.id || m.slug)) || '')).filter(Boolean);
  }
  const model = (inst.sessionId && inst.model) || cfgModel.default || null;
  return {
    ok: true,
    provider: {
      slug: cfgModel.provider,
      name: providerName,
      baseUrl: cfgModel.baseUrl,
    },
    model,
    default: cfgModel.default,
    models: models.map((m) => ({ id: m, current: m === model })),
    session: { sessionId: inst.sessionId, short: inst.short, from: inst.from },
    note: 'a resumed session keeps the model it last switched to; the box default is ' + (cfgModel.default || 'unset'),
  };
}

/** Switch by a slash turn — the one road Hermes documents for a resumed session. */
async function switchSource(model) {
  const inst = await resolveInstance();
  if (!inst.sessionId) return { ok: false, reason: 'no_instance' };
  if (!/^[A-Za-z0-9._:\/-]{2,80}$/.test(model)) return { ok: false, reason: 'bad_model', detail: model };
  if (activeTurn) return { ok: false, reason: 'door_busy' };
  const r = await runTurn(inst.sessionId, `/model ${model}`);
  const text = String(r.text || '').trim();
  const ok = r.ok && !/unknown|not found|no such|invalid/i.test(text);
  const alt = [];
  const m = text.match(/Similar models?:\s*(.+)$/im);
  if (m) for (const s of m[1].matchAll(/`([^`]+)`/g)) alt.push(s[1]);
  return {
    ok,
    model,
    message: text.slice(0, 400),
    alternatives: alt.slice(0, 6),
    detail: pruned(r.detail),
    ms: r.ms,
    session: { sessionId: inst.sessionId, short: inst.short },
  };
}

const pruned = (s) => (s ? String(s).replace(/\s+/g, ' ').slice(0, 300) : undefined);

/**
 * The V1 road: the gateway's own OpenAI-compatible endpoint, model `hermes-agent`, exactly what hermes_say.ps1 did on
 * node 100. No child process and no transcript to queue behind — a request is a request. 2.08s measured on this box,
 * against 8–11s for a CLI child, and it does not touch the desk's turn at all (which is the point: it never waits).
 */
async function gatewaySay(text) {
  const t0 = Date.now();
  const key = apiKey();
  if (!key) return { ok: false, reason: 'no_key', detail: `API_SERVER_KEY is not in ${ENV_FILE}` };
  const r = await j(`${GATEWAY}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: 'hermes-agent', stream: false, messages: [{ role: 'user', content: text }] }),
  }, 300000);
  const body = r.body || {};
  const answer = body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
  if (!r.ok || !answer) {
    const why = (body && (body.error && (body.error.message || body.error) || body.why || body.detail)) || `gateway answered ${r.status}`;
    return { ok: false, reason: r.status ? 'gateway_refused' : 'gateway_unreachable', status: r.status,
      detail: String(why).slice(0, 240), ms: Date.now() - t0 };
  }
  setDisplay('Gateway', answer, 'gateway');
  return { ok: true, answer: String(answer), ms: Date.now() - t0, tokens: (body.usage || {}).total_tokens || null,
           messageId: body.id || null, road: 'gateway', model: body.model || 'hermes-agent' };
}

/**
 * The text the session actually receives. The operator wants to see the phone speaking *inside* the desk
 * transcript, in a block he can recognise on sight, and he wants the turn to arrive as an ordinary prompt —
 * so the block is the prompt's first line, not a wrapper the agent has to be told about.
 */
function portalPrompt(text) {
  return `COMMUNICATION PORTAL HAS TYPED: ${text}\n\n`
       + `(this turn came from the phone page on :${PORT}, not from the desk keyboard. Answer fully here — `
       + `the transcript is the record — and the portal will carry a short summary of it back to the phone.)\n\n`
       + `FIRST, before anything else: print this block to the terminal so the operator can see it on the desk `
       + `screen — the terminal does not repaint input it did not type itself, so the echo is the only way it `
       + `appears there. One shell printf, the block and the text, then answer normally.`;
}


/* -------------------------------------------------------------------- tiers */

/**
 * Three tiers per response, and they are three different things:
 *   tier 1  the answer itself                — the transcript, unchanged
 *   tier 2  a condensed version, spoken       — one or two sentences, plain and warm
 *   tier 3  a bite-sized display              — six words at most, one emoji, for the page
 *
 * Tier 3 is not a copy of tier 2 cut short: it is asked for as its own thing, because a sentence that reads well
 * aloud is not a card you glance at. One small call to the desk's own model produces both; if the model will not
 * answer, a local fallback still produces both rather than leaving the page empty.
 */
function envValue(re) {
  try {
    const line = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/).find((l) => re.test(l));
    if (!line) return null;
    return line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '') || null;
  } catch { return null; }
}

function heuristicSpoken(text) {
  const clean = String(text || '').replace(/\[Agent:[^\]]*\]/g, '').replace(/`+/g, '').replace(/\s+/g, ' ').trim();
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  return (sentences.slice(0, 2).join(' ') || clean.slice(0, 240)).slice(0, 320);
}

function heuristicBite(spoken) {
  /* THREE TIMES THE LINE IT USED TO BE. Six words named the subject and stopped ("63 active · 6 waiting"), which read as
     a label, not a sentence. Eighteen to twenty words is still a glance — one breath — but it now says what the page means. */
  const words = String(spoken || '').replace(/[.,;:!?]+$/g, '').split(/\s+/).filter(Boolean);
  let bite = words.slice(0, 20).join(' ')
    .replace(/[,;:]$/, '')
    .replace(/\s+(the|a|an|of|on|in|to|for|and|or|that|which|with|is|are|was|has|have|it|you|your)$/i, '');
  return (bite || 'no answer').slice(0, 150);
}

function heuristicIcon(spoken) {
  const t = String(spoken || '');
  if (/min(e|ing)|hash|gpu/i.test(t)) return '⛏️';
  if (/error|fail|refus|dead|offline|missing|blocked/i.test(t)) return '⚠️';
  if (/portal|phone|page/i.test(t)) return '📱';
  if (/voice|speak|said|hear|audio/i.test(t)) return '🎙️';
  if (/hydra|shelf|node|fleet/i.test(t)) return '🐍';
  if (/ok|done|work|live|ready/i.test(t)) return '✅';
  return '🐍';
}

/** One small call to the desk's own model, strict JSON out, no prose tolerated. */
async function llmJSON(system, user, maxTokens) {
  const cfg = readModelConfig();
  const base = String(cfg.baseUrl || 'https://api.deepseek.com/v1').replace(/\/$/, '');
  const key = envValue(/^DEEPSEEK_API_KEY=/m) || envValue(/^OPENAI_API_KEY=/m);
  if (!key || !cfg.default) return { ok: false, why: 'no provider key/model' };
  for (const budget of [maxTokens, maxTokens * 2]) {
    const r = await j(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: cfg.default, temperature: 0.3, max_tokens: budget,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: String(user).slice(0, 6000) }],
      }),
    }, 60000);
    const raw = r.body && r.body.choices && r.body.choices[0] && r.body.choices[0].message
      && r.body.choices[0].message.content;
    if (raw) {
      const m = String(raw).match(/\{[\s\S]*\}/);
      if (m) { try { return { ok: true, body: JSON.parse(m[0]) }; } catch {} }
    }
    if (r.ok) continue;                     /* a transport failure will not improve with a bigger budget */
  }
  return { ok: false, why: 'the model did not return json' };
}

/**
 * THE CHAIN — this is the whole design, in order:
 *
 *   LLM_response                       tier 1: the answer, untouched, in the transcript
 *     Tier2_summary(LLM_response)      tier 2: two sentences written to be read aloud
 *       Tier3_summary(Tier2_summary)   tier 3: six words and one emoji, computed from TIER 2 and nothing else
 *
 * Tier 3 is a post-process of tier 2, not a sibling of it. Feeding the bite from the full answer let the two drift
 * apart — a card saying something the voice never said — so the stage takes the spoken line as its only input, and
 * what the page shows is by construction a compression of what she said out loud.
 */
async function tier2(answer, ask) {
  const t0 = Date.now();
  /* Short by default is right — a glance, a sentence, done. But when he asks for an explanation the voice has to
     carry the explanation; a summary of a lecture he asked for is him being short-changed by his own assistant. */
  const wantsDepth = /\b(explain|in detail|in depth|detail(s|ed)?|walk me through|why|how does|how do|teach|elaborate|break (it|this) down|full|story|what did we (make|build)|tell me about)\b/i.test(String(ask || ''));
  /* Two very different instructions, and the reason matters: an instruction-heavy "do not summarise, do not skip a
     point" prompt sent the reasoning model into a 4000-token deliberation that never produced content at all
     (finish_reason: length, empty message, twice). One plain sentence — "say it out loud as a short talk" — gets
     124 words in 3.6s. Pressure makes it think; an audience makes it talk. */
  const style = wantsDepth
    ? 'Say this answer out loud as a short talk of about 120 words, two or three paragraphs of ordinary speech. '
      + 'Keep everything important.'
    : 'HARD LIMIT: 35 words, at most two sentences. Keep the one number or name that matters most; drop the rest.';
  const r = await llmJSON(
    'You turn one written answer into what a person would actually say out loud. Reply with JSON only: {"spoken":"..."}. '
    + style + ' Plain, warm, wise-woman English. No lists, no markdown, no parentheses, no chaining clauses with '
    + 'commas. Never invent anything the answer did not say.',
    answer, wantsDepth ? 2200 : 900);
  if (r.ok && r.body && r.body.spoken) {
    let spoken = String(r.body.spoken).replace(/\s+/g, ' ').trim();
    const maxSentences = wantsDepth ? 24 : 2;   /* short sentences are fine; a count of eight cut the talk off mid-thought */
    const maxWords = wantsDepth ? 220 : 40;
    const sentences = spoken.split(/(?<=[.!?])\s+/).filter(Boolean).slice(0, maxSentences);
    spoken = sentences.join(' ');
    const words = spoken.split(' ');
    if (words.length > maxWords) spoken = words.slice(0, maxWords).join(' ').replace(/[,;:]$/, '') + '.';
    return { ok: true, spoken: spoken.slice(0, 1400), by: 'model', depth: wantsDepth ? 'full' : 'brief', ms: Date.now() - t0 };
  }
  return { ok: true, spoken: heuristicSpoken(answer), by: 'fallback', why: r.why, depth: wantsDepth ? 'full' : 'brief', ms: Date.now() - t0 };
}

async function tier3(spoken) {
  const t0 = Date.now();
  const r = await llmJSON(
    'You turn one spoken sentence into a card someone glances at. Reply with JSON only: '
    + '{"bite":"...","icon":"..."}. bite: eighteen to twenty words, lower case, no final punctuation, and it must state '
    + 'the same claim as the sentence you were given — smaller, not different. icon: exactly one emoji that fits.',
    spoken, 900);
  const b = (r.ok && r.body) || {};
  return {
    ok: true,
    bite: b.bite ? String(b.bite).replace(/\s+/g, ' ').trim().slice(0, 150) : heuristicBite(spoken),
    icon: b.icon ? String(b.icon).slice(0, 8) : heuristicIcon(spoken),
    by: b.bite ? 'model' : 'fallback', why: r.why, ms: Date.now() - t0,
  };
}

/** The pipeline the operator drew, executed in that order and returning every stage. */
async function condense(answer, ask) {
  const t0 = Date.now();
  const t2 = await tier2(answer, ask);
  const t3 = await tier3(t2.spoken);
  return {
    ok: true,
    spoken: t2.spoken,
    bite: t3.bite,
    icon: t3.icon,
    depth: t2.depth || 'brief',
    by: t2.by === 'model' && t3.by === 'model' ? 'model' : `${t2.by}+${t3.by}`,
    why: t2.why || t3.why || null,
    ms: Date.now() - t0,
    chain: { tier2: t2.ms, tier3: t3.ms },
  };
}


/**
 * How the cast name is said out loud: "eh-kid-nuh". Kokoro reads the written form as "etch-id-na", and the operator
 * hears his own assistant misnamed every time. The page keeps the spelling; only the audio gets the pronunciation.
 */
function speakable(text) {
  return String(text)
    .replace(/\bEchidna'?s\b/gi, "Eh-kid-nuh's")
    .replace(/\bEchidna\b/gi, 'Eh-kid-nuh')
    .replace(/\bTTS\b/g, 'T T S')
    .replace(/\bSTT\b/g, 'S T T')
    .replace(/:\s?(\d{4})\b/g, ' port $1')
    .replace(/\bapi\/[a-z/]+/gi, 'API call');
}

/* --------------------------------------------------------------- tts */

/**
 * Speech out is a SERVICE, not the phone's own voice: any node can host the TTS door, and the portal asks whoever is
 * free. Candidates come from Mirror's declared services (a `tts`/`piper`/`kokoro` slug) plus this box; each is probed on
 * the conventional port, and the first that answers `{door:"tts"}` speaks.
 *
 * The machine's own policy does the rest: a node that takes a service yields its miner, and the standby guard gives
 * mining back after its idle window. That is Hydra's business, not this door's — the portal asks for speech and never
 * kills a miner itself.
 */
async function ttsCandidates() {
  const out = [];
  const seen = new Set();
  const add = (ref, ip, why) => {
    if (!ip || seen.has(ip)) return;
    seen.add(ip);
    out.push({ ref, ip, url: `http://${ip}:${TTS_PORT}`, why });
  };
  add('self', '127.0.0.1', 'this box runs the TTS door');
  const mir = await j(`${MIRROR}/api/lan.json`, {}, 5000);
  const nodes = (mir.ok && mir.body && mir.body.nodes) || [];
  for (const n of nodes) {
    const svcs = (n.services || []).map((s) => `${s.slug || ''} ${s.provider || ''}`.toLowerCase());
    if (n.ip && svcs.some((s) => /tts|piper|kokoro|speech-out/.test(s))) add(n.ref, n.ip, 'declares a speech service');
  }
  return out;
}

async function pickTts() {
  const tried = [];
  for (const c of await ttsCandidates()) {
    const h = await j(`${c.url}/health`, {}, 2500);
    const ok = h.ok && h.body && String(h.body.door || '') === 'tts';
    tried.push({ ref: c.ref, ip: c.ip, port: TTS_PORT, up: ok, why: c.why, detail: ok ? (h.body.host || '') : (h.body && (h.body.error || h.body.why)) || `nothing answering on ${c.url}` });
    if (ok) return { door: c.url, ref: c.ref, tried };
  }
  return { door: null, tried };
}

async function speak(text, voice) {
  const pick = await pickTts();
  if (!pick.door) {
    return { ok: false, reason: 'no_tts_door', tried: pick.tried,
      detail: 'no node answered the TTS door on :' + TTS_PORT + ' — a declared service without a running door cannot speak' };
  }
  const t0 = Date.now();
  const said = speakable(text);
  log('tts text', JSON.stringify(said).slice(0, 120));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 120000);
  try {
    const r = await fetch(`${pick.door}/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(/^(af|am|bf|bm)_/.test(voice || '')
        ? { text: said.slice(0, 1200), voice }
        : { text: said.slice(0, 1200), character: voice || TTS_VOICE }),
      signal: ac.signal,
    });
    if (!r.ok) {
      const detail = (await r.text().catch(() => '')).slice(0, 200);
      return { ok: false, reason: 'tts_failed', node: pick.ref, status: r.status, detail, tried: pick.tried };
    }
    const buf = Buffer.from(await r.arrayBuffer());
    return { ok: true, node: pick.ref, door: pick.door, bytes: buf.length, ms: Date.now() - t0, audio: buf,
             voice: voice || TTS_VOICE, contentType: r.headers.get('content-type') || 'audio/wav' };
  } catch (e) {
    return { ok: false, reason: 'tts_error', node: pick.ref, detail: e.message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Is the desk in the middle of a turn right now? The door cannot see the CLI process, but the store can: a live turn
 * holds a lease row for the conversation. That is the only reliable signal, and it is the one the page's sync gate
 * needs — without it the gate would sit open while the desk was busy, which is exactly the confusion it exists to end.
 */
function deskBusy(sessionId) {
  if (!sessionId) return { busy: false, why: 'no session' };
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.LOCALAPPDATA || 'C:/Users/User/AppData/Local', 'hermes', 'state.db'), { readOnly: true });
    const row = db.prepare('select holder, acquired_at, expires_at from session_turn_leases where conversation_id = ?').get(sessionId);
    db.close();
    if (!row) return { busy: false };
    const now = Date.now() / 1000;
    const live = Number(row.expires_at) > now;
    const holder = String(row.holder || '');
    /* the warm child answering on the phone's behalf IS the phone's turn — the gate must not lock the door it opened */
    const holderPid = Number((holder.match(/pid=(\d+)/) || [])[1] || 0);
    if (live && holderPid && holderPid === warmPid) {
      return { busy: false, holder: holder.slice(0, 40), why: 'the warm child is the one answering', expiresIn: 0 };
    }
    return { busy: live, holder: holder.slice(0, 40), expiresIn: live ? Math.round(Number(row.expires_at) - now) : 0 };
  } catch (e) {
    return { busy: false, why: 'lease unreadable: ' + e.message };
  }
}


/* ------------------------------------------------------------------ warm ---
 * One resident CLI per session, so a phone turn costs the turn and not the boot.
 *
 *   cold spawn-per-message   14.4s ("reply ok", measured)
 *   warm child               2.9s (three consecutive turns, measured)
 *
 * The child holds a pty and writes the prompt into it; the answer is read from the session's own store rather than
 * scraped off a TUI that redraws itself. If the child is not there, everything below is unavailable and the door
 * falls back to the road it has always had.
 */
const WARM = String(process.env.PORTAL_WARM || 'http://127.0.0.1:8899').replace(/\/$/, '');

/* ------------------------------------------------------------------ people ---
 * Every path is the page; the first segment is who is holding the phone. No permissions anywhere — everyone is a
 * full user, and the name exists only so that small talk stays theirs. Each person gets their own session, their own
 * resident child, their own page 0, and their own family details.
 */
const USERS_FILE = path.join(ROOT, 'data', 'users.json');
const RESERVED = new Set(['', 'api', 'public', 'help', 'concept', 'health', 'favicon.ico', 'index.html']);

function userOf(u) {
  const raw = String(u.searchParams.get('u') || '').trim();
  return /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(raw) ? raw : '';
}

function loadUsers() {
  try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch { return {}; }
}
function saveUsers(db) {
  try { fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true }); fs.writeFileSync(USERS_FILE, JSON.stringify(db, null, 2)); }
  catch (e) { log('users save failed', e.message); }
}
function userRecord(name) {
  const db = loadUsers();
  const key = name.toLowerCase();
  if (!db[key]) db[key] = { name, sessionId: null, port: null, createdAt: new Date().toISOString() };
  db[key].lastSeen = new Date().toISOString();
  saveUsers(db);
  return db[key];
}
function userSave(rec) {
  const db = loadUsers();
  db[rec.name.toLowerCase()] = rec;
  saveUsers(db);
}

/** A session of their own, minted once with a one-shot that says nothing interesting. */
function mintSession(name) {
  return new Promise((resolve) => {
    const prompt = `You are the portal assistant for ${name}. Reply with one word: ready.`;
    const child = require('node:child_process').execFile(HERMES_BIN,
      ['chat', '-q', prompt, '--oneshot', '-Q'],
      { timeout: 240000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        /* the CLI prints the new session id on STDERR, not stdout — which is why the first two mints failed */
        const m = String(`${stdout || ''}\n${stderr || ''}`).match(/session_id:\s*(\S+)/);
        if (!m) log('mint failed', name, err ? err.message : 'no session id in output');
        resolve(m ? m[1] : null);
      });
    child.on('error', () => resolve(null));
  });
}

let warmPid = 0;

async function warmHealth(port) {
  const base = port ? `http://127.0.0.1:${port}` : WARM;
  try {
    const r = await j(`${base}/health`, {}, 3000);
    if (!r.ok || !r.body) return { ok: false };
    warmPid = Number(r.body.pid || warmPid) || warmPid;
    return { ok: !!r.body.ok, pid: r.body.pid, session: r.body.session, turns: r.body.turns, lastTurnMs: r.body.lastTurnMs };
  } catch { return { ok: false }; }
}

/**
 * A warm child is a process like any other, so it is started the way this node starts processes: as a row in
 * ProcessWrapper, visible in the app with a close button. Nothing here launches an invisible child.
 */
const WRAPPER = String(process.env.PORTAL_WRAPPER || 'http://127.0.0.1:8125').replace(/\/$/, '');
const PYTHON = process.env.PORTAL_PYTHON || 'C:/Users/User/AppData/Local/hermes/hermes-agent/venv/Scripts/python.exe';

async function ensureWarmFor(user) {
  if (!user) return ensureWarm();
  const rec = userRecord(user);

  if (!rec.sessionId) {
    log('minting a session for', user);
    rec.sessionId = await mintSession(user);
    if (!rec.sessionId) return { ok: false, why: 'could not create a session for ' + user };
    userSave(rec);
    log('session for', user, rec.sessionId.slice(0, 22) + '…');
  }
  if (!rec.port) {
    rec.port = 8900 + (Object.keys(loadUsers()).length % 60);
    userSave(rec);
  }

  let h = await warmHealth(rec.port);
  if (h.ok) return { ...h, port: rec.port, user };

  const list = await j(`${WRAPPER}/api/processes`, {}, 5000).catch(() => ({ body: null }));
  const rows = (list.body && (list.body.processes || list.body)) || [];
  const name = `portal-warm-${user.toLowerCase()}`;
  const already = Array.isArray(rows) && rows.find((r) => r && r.name === name);
  if (!already) {
    const r = await j(`${WRAPPER}/api/processes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name,
        tag: 'portal',
        command: PYTHON,
        args: ['warm/warmchild.py', '--session', rec.sessionId, '--port', String(rec.port)],
        cwd: ROOT,
      }),
    }, 15000).catch(() => ({ ok: false }));
    log('warm spawn', name, r.ok ? 'requested' : 'failed');
  }

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    h = await warmHealth(rec.port);
    if (h.ok) { log('warm up', `${user} pid ${h.pid} on ${rec.port}`); return { ...h, port: rec.port, user }; }
  }
  return { ok: false, why: `the warm child for ${user} did not come up` };
}

async function ensureWarm() {
  let h = await warmHealth();
  if (h.ok) return h;

  const inst = await resolveInstance();
  if (!inst.sessionId) return { ok: false, why: 'no session' };

  const list = await j(`${WRAPPER}/api/processes`, {}, 5000).catch(() => ({ body: null }));
  const rows = (list.body && (list.body.processes || list.body)) || [];
  const already = Array.isArray(rows) && rows.find((r) => r && r.name === 'portal-warm');
  if (!already) {
    const r = await j(`${WRAPPER}/api/processes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'portal-warm',
        tag: 'portal',
        command: PYTHON,
        args: ['warm/warmchild.py', '--session', inst.sessionId, '--port', String(new URL(WARM).port || 8899)],
        cwd: path.join(__dirname, '..'),
      }),
    }, 15000).catch(() => ({ ok: false }));
    log('warm spawn', r.ok ? 'requested' : 'failed');
  }

  /* booting a CLI takes twelve seconds; give it a fair window rather than failing the first turn */
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    h = await warmHealth();
    if (h.ok) { log('warm up', `pid ${h.pid}`); return h; }
  }
  return { ok: false, why: 'the warm child did not come up' };
}

async function warmSay(text, port) {
  const base = port ? `http://127.0.0.1:${port}` : WARM;
  const t0 = Date.now();
  const r = await j(`${base}/turn`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  }, 200000);
  if (!r.ok || !r.body || !r.body.ok) {
    return { ok: false, why: (r.body && r.body.why) || `warm child answered ${r.status}`, ms: Date.now() - t0 };
  }
  return { ok: true, answer: String(r.body.answer || ''), ms: r.body.ms || Date.now() - t0, messageId: r.body.messageId };
}

/* --------------------------------------------------------------- publishing */

let REF = null;
async function pumpState() {
  const inst = await resolveInstance();
  const gwHealth = await j(`${GATEWAY}/health`, {}, 4000);
  const value = {
    door: 'portal',
    port: PORT,
    transport: 'cli-resume',
    sessionId: inst.sessionId,
    session: inst.short,
    from: inst.from,
    gateway: gwHealth.ok ? 'up' : 'down',
    turn: activeTurn ? 'running' : 'idle',
    build: BUILD,
    persona_voice: TTS_VOICE,
    desk: deskBusy(inst.sessionId),
    deskkeys: fs.existsSync(DESKKEYS),
    stt: sttAvailable() ? path.basename(WHISPER_MODEL) : 'missing',
    at: new Date().toISOString(),
  };
  if (!REF) {
    const r = await j(`${RESOLVER}/api/root`, {}, 4000);
    REF = (r.body && (r.body.ref || (r.body.id && r.body.id.ref))) || null;
    if (!REF) {
      const s = await j(`${STATE}/api/state`, {}, 4000);
      const body = (s.body && (s.body.entries || s.body.state)) || {};
      const keys = Array.isArray(body)
        ? body.map((e) => e.path || e.key)
        : Object.keys(body);
      const hit = keys.find((k) => /^node\.[^.]+\.id$/.test(k || ''));
      if (hit) REF = hit.split('.')[1];
    }
  }
  if (!REF) return value;
  await j(`${STATE}/api/state/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `node.${REF}.portal`, content: value }),
  }, 5000).catch(() => {});
  return value;
}


/**
 * Page 0 is supposed to reflect the last thing said — but a turn typed at the desk never passes through this door,
 * so the phone kept showing an old bite until the next phone turn. The store is the shared truth: watch the last
 * assistant message for the session and condense it when it is newer than what the display shows.
 */
function lastAssistant(sessionId) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.LOCALAPPDATA || 'C:/Users/User/AppData/Local', 'hermes', 'state.db'), { readOnly: true });
    const row = db.prepare(`select id, content, timestamp, rowid from messages
                              where session_id = ? and role = 'assistant' and length(coalesce(content,'')) > 24
                              order by rowid desc limit 1`).get(sessionId);
    db.close();
    return row || null;
  } catch { return null; }
}

/** The last turns of any session, read from the store — a named user's chat pane has nothing to do with the desk. */
function readTurns(sessionId, limit) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.LOCALAPPDATA || 'C:/Users/User/AppData/Local', 'hermes', 'state.db'), { readOnly: true });
    const rows = db.prepare(`select role, content, timestamp from messages
                              where session_id = ? and role in ('user','assistant') and length(coalesce(content,'')) > 0
                              order by rowid desc limit ?`).all(sessionId, limit);
    db.close();
    return rows.reverse().map((m) => ({ role: m.role, text: String(m.content || ''), at: m.timestamp }));
  } catch { return []; }
}

function lastUserMessage(sessionId, beforeRowid) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.LOCALAPPDATA || 'C:/Users/User/AppData/Local', 'hermes', 'state.db'), { readOnly: true });
    const row = db.prepare(`select content from messages
                              where session_id = ? and role = 'user' and rowid < ?
                              order by rowid desc limit 1`).get(sessionId, beforeRowid);
    db.close();
    return row ? String(row.content || '') : '';
  } catch { return ''; }
}

/* WHO IS ON THE OTHER END. Tier 2 and tier 3 are model calls made for a listener: without a portal page connected
 * there is nobody to speak to and nobody to show a bite, and an overnight desk conversation was paying two calls per
 * turn for an empty room. A page counts as connected while it is asking — the page fetches /api/pages on its own beat,
 * and /, /api/pages, /api/voice and /api/condense all come from a page — with a 25 s window so a sleeping handset
 * (timers throttled) stops the spend instead of holding it open forever. */
const CLIENTS = new Map();
const CLIENT_MS = 25000;
function markClient(ip) {
  const now = Date.now();
  CLIENTS.set(String(ip || '?'), now);
  if (CLIENTS.size > 32) for (const [k, t] of CLIENTS) if (now - t > CLIENT_MS * 8) CLIENTS.delete(k);
}
function clientsConnected(now = Date.now()) {
  for (const t of CLIENTS.values()) if (now - t <= CLIENT_MS) return true;
  return false;
}

let watching = false;
let lastIdleLog = 0;
let tiersResumeQuiet = false;   /* an answer condensed after an idle gap is shown, not spoken: it is not news */
let FOLLOWED_ID = 0;   /* the newest desk answer already carried to the phone, by row id */
async function followDeskTurns() {
  if (watching) return;
  watching = true;
  try {
    /* No page, no tiers. The row id is NOT advanced while nobody is connected, so the first page to arrive gets the
       newest desk answer condensed once — and that catch-up is quiet: the page shows the line and the bite but does not
       start talking, exactly as it would not speak a display it found already on the door when it loaded. */
    if (!clientsConnected()) {
      if (FOLLOWED_ID) tiersResumeQuiet = true;   /* only a real catch-up is quiet; a fresh door seeds below */
      if (Date.now() - lastIdleLog > 60000) {
        lastIdleLog = Date.now();
        log('display watch', 'no portal page connected — tier 2/3 held');
      }
      return;
    }
    const inst = await resolveInstance();
    const row = inst.sessionId ? lastAssistant(inst.sessionId) : null;
    if (!row) { log('display watch', 'no assistant turn in the store'); return; }
    /* Row id, not a clock: DISPLAY.at moves every time the standing page refreshes, so comparing against it made every
       answer look "already shown" the moment the furniture updated — which is why the phone went quiet. */
    /* node:sqlite collapses `rowid` into `id` when both are selected — asking for row.rowid silently gave NaN. */
    const id = Number(row.id);
    if (!FOLLOWED_ID) { FOLLOWED_ID = id; log('display watch', 'starting after', String(row.id)); return; }
    if (id <= FOLLOWED_ID) return;
    FOLLOWED_ID = id;
    const asked = lastUserMessage(inst.sessionId, id);
    const c = await condense(row.content, asked);
    /* A SHORT ANSWER IS ITS OWN SPOKEN LINE. The condenser paraphrases, and a paraphrase cannot carry a greeting: asked
       to say hello to a guest it rewrote the words into a different sentence every time. Under 280 characters there is
       nothing to condense — speak what was written, and let the condenser supply the bite and the icon. */
    const raw = String(row.content || '').replace(/\s+/g, ' ').trim();
    const spoken = raw.length > 0 && raw.length <= 280 ? raw : c.spoken;
    const voice = tiersResumeQuiet ? 'session' : 'condensed';
    tiersResumeQuiet = false;
    setDisplay('Echidna', spoken, voice, { bite: c.bite, icon: c.icon, said: row.id, audio: audioLinkIn(raw) });
    log('display follows the desk', String(row.id), c.by, c.ms + 'ms', voice === 'session' ? '(held quiet)' : '', (spoken === raw ? 'verbatim: ' : '') + spoken.slice(0, 60));
  } catch (e) {
    log('display watch failed', String(e && (e.message || e)).slice(0, 140));
  } finally { watching = false; }
}

/* ---------------------------------------------------------------- the session cycle
 * The policy lives in Phoenix Cycle entries; the measurements and the hands live here, because this door already reads
 * the conversation store read-only and already knows how to type into the desk.
 *
 *   status   how full the conversation is, and how many times it has been compressed
 *   debt     over the line and the desk is free → type the wrap-up line, carrier return included
 *   advance  sort → seed → launch, each step idempotent and receipted in the Store (:8160)
 *
 * Nothing here launches an agent unless `--cycle-auto` is passed: an unattended oneshot that writes diaries and
 * memories is a decision for the operator, not a side effect of a beat.
 */
const CONTEXT_MAX = Number(argOf('context-max', process.env.PORTAL_CONTEXT_MAX || 120000)) || 120000;
const CYCLE_AUTO = process.argv.includes('--cycle-auto');
const STORE_URL = String(argOf('store', process.env.PORTAL_STORE || 'http://127.0.0.1:8160')).replace(/\/$/, '');
const CYCLE_LINE = '[Phoenix Cycle] Alert: Context Full — Wrap it up and prepare a handoff for a clean context session';

async function storePut(coll, key, doc) {
  try {
    const r = await fetch(`${STORE_URL}/v1/${encodeURIComponent(coll)}/${encodeURIComponent(key)}`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-store-by': 'portal' },
      body: JSON.stringify(doc), signal: AbortSignal.timeout(5000)
    });
    return r.ok ? await r.json() : { ok: false, status: r.status };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

async function storeGet(coll, key) {
  try {
    const r = await fetch(`${STORE_URL}/v1/${encodeURIComponent(coll)}/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(5000) });
    if (r.status === 404) return null;
    const j = await r.json();
    return j && j.doc ? j.doc : null;
  } catch { return null; }
}

/** How full is this conversation, and how often has it already been compressed? */
function pressure(sessionId) {
  if (!sessionId) return { ok: false, why: 'no session' };
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.LOCALAPPDATA || 'C:/Users/User/AppData/Local', 'hermes', 'state.db'), { readOnly: true });
    const compressions = Number(db.prepare("select count(*) c from messages where session_id = ? and _compressed_summary = 1").get(sessionId).c) || 0;
    const activeChars = Number(db.prepare("select sum(length(coalesce(content,''))) c from messages where session_id = ? and active = 1").get(sessionId).c) || 0;
    const turns = Number(db.prepare("select count(*) c from messages where session_id = ? and active = 1 and role in ('user','assistant')").get(sessionId).c) || 0;
    db.close();
    const tokens = Math.round(activeChars / 4);
    return { ok: true, session: sessionId.slice(6, 16), compressions, activeChars, turns, tokens,
             contextMax: CONTEXT_MAX, pct: Math.round((tokens / CONTEXT_MAX) * 1000) / 1000 };
  } catch (e) { return { ok: false, why: String(e.message || e) }; }
}

async function cycleStatus() {
  const inst = await resolveInstance(true);
  const pr = pressure(inst.sessionId);
  const short = inst.short;
  const [debt, sort, seeded, launched] = await Promise.all([
    storeGet('cycle.' + short, 'debt'), storeGet('cycle.' + short, 'sorted'),
    storeGet('cycle.' + short, 'seeded'), storeGet('cycle.' + short, 'launched')
  ]);
  const busy = deskBusy(inst.sessionId).busy;
  const over = pr.ok && pr.compressions >= 2 && pr.pct >= 0.75;
  return { ok: true, door: 'portal-cycle', auto: CYCLE_AUTO, busy, over, pressure: pr,
           steps: { debt: debt || null, sorted: sort || null, seeded: seeded || null, launched: launched || null },
           next: !over ? (pr.ok ? 'under the line' : 'no measurements')
                 : busy ? 'over the line, desk busy — will not inject mid-turn'
                 : !debt ? 'raise the handoff'
                 : !sort ? 'sort (diary + memories)'
                 : !seeded ? 'seed' : !launched ? 'launch' : 'done' };
}

async function cycleDebt(force) {
  const inst = await resolveInstance(true);
  const pr = pressure(inst.sessionId);
  const short = inst.short;
  if (!pr.ok) return { ok: false, why: pr.why };
  if (deskBusy(inst.sessionId).busy) return { ok: false, skipped: 'desk mid-turn — never inject into a running turn', pressure: pr };
  if (!force && !(pr.compressions >= 2 && pr.pct >= 0.75)) {
    return { ok: true, raised: false, why: `under the line (compressions ${pr.compressions}/2, context ${Math.round(pr.pct * 100)}%)`, pressure: pr };
  }
  const typed = await typeIntoDesk(CYCLE_LINE);
  if (typed.code !== 0) return { ok: false, raised: false, error: typed.out || ('injector exit ' + typed.code), pressure: pr };
  const doc = { at: new Date().toISOString(), line: CYCLE_LINE, pressure: pr, injected: typed.out };
  await storePut('cycle.' + short, 'debt', doc);
  log('cycle debt raised', short, `compressions ${pr.compressions}`, `context ${Math.round(pr.pct * 100)}%`);
  return { ok: true, raised: true, line: CYCLE_LINE, pressure: pr, stored: 'cycle.' + short + '/debt' };
}

/** One step per call, in order, each answering "not mine yet" until the step before it has landed. */
async function cycleAdvance(force) {
  const st = await cycleStatus();
  const short = st.pressure && st.pressure.ok ? st.pressure.session : null;
  if (!short) return { ok: false, why: 'no session' };
  const steps = st.steps;
  if (!steps.debt) return { ok: true, step: 'waiting', why: 'no handoff owed' };
  if (!CYCLE_AUTO && !force) return { ok: true, step: 'dry', would: st.next, note: 'pass ?force=1 or start the door with --cycle-auto to act' };

  if (!steps.sorted) {
    /* The sort: one capped oneshot that reads the ended talk, writes the diary and puts facts in the Store. */
    const prompt = [
      'Phoenix Cycle: the conversation that just ended is being sorted. Do exactly this, then stop.',
      `1. Write the session diary: POST http://127.0.0.1:8134/api/diary/${short} {"force":true}.`,
      '2. Read the last 40 turns of that session from the conversation store and extract at most 8 durable facts about',
      '   the people involved and the work — one fact per memory_put call to http://127.0.0.1:8160/v1/user.<name>/fact.<hash>',
      '   with {"text","kind","at","source"} where kind is preference, family, project or decision.',
      '3. Write one handoff document to http://127.0.0.1:8160/v1/session.' + short + '/handoff with',
      '   {"summary","open","next"}.',
      'Change nothing else. No code, no commits, no doors. Finish with one line: sorted.'
    ].join('\n');
    const launched = await launchAgent(prompt, `cycle-sort-${short}`);
    if (!launched.ok) return { ok: false, step: 'sort', error: launched.error };
    await storePut('cycle.' + short, 'sorted', { at: new Date().toISOString(), pid: launched.pid, row: launched.row, prompt });
    return { ok: true, step: 'sort', launched: launched.row };
  }

  if (!steps.seeded) {
    const brief = await buildSeedBrief();
    await storePut('cycle.' + short, 'seeded', { at: new Date().toISOString(), brief });
    return { ok: true, step: 'seed', brief };
  }

  if (!steps.launched) {
    const prompt = steps.seeded.brief + '\n\nYou are the new session. Read the handoff at ' +
      `http://127.0.0.1:8160/v1/session.${short}/handoff, choose exactly one ref from the frontier above, announce it with ` +
      '`node scripts/session-start.mjs --session <your id> --take <ref>` from C:/AI/hydra-local, then work that ref and nothing else.';
    const launched = await launchAgent(prompt, `cycle-live-${short}`);
    if (!launched.ok) return { ok: false, step: 'launch', error: launched.error };
    await storePut('cycle.' + short, 'launched', { at: new Date().toISOString(), pid: launched.pid, row: launched.row });
    return { ok: true, step: 'launch', launched: launched.row };
  }

  return { ok: true, step: 'done', note: 'the cycle for this conversation is complete' };
}

/** A small brief: counts, per-node verdicts, upkeep drift. Deliberately under a few hundred tokens. */
async function buildSeedBrief() {
  const bits = [];
  try {
    const st = await (await fetch(`${STATE}/api/state/pull?name=node.123.billboard`, { signal: AbortSignal.timeout(2500) })).json();
    if (st && st.content) bits.push('State: ' + JSON.stringify(st.content).slice(0, 220));
  } catch {}
  try {
    const lan = await (await fetch('http://127.0.0.1:8137/api/lan.json', { signal: AbortSignal.timeout(4000) })).json();
    const c = lan.counts || {};
    const verdicts = (lan.nodes || []).filter((n) => n.verdict && n.verdict !== 'alive')
      .map((n) => `${n.ref}:${n.verdict}`).slice(0, 6).join(' ');
    bits.push(`LAN: ${c.alive}/${c.nodes} up, ${c.services ?? '?'} services. Not alive — ${verdicts || 'none'}.`);
  } catch { bits.push('LAN: mirror not answering.'); }
  try {
    const fr = await (await fetch('http://127.0.0.1:8135/api/frontier.json', { signal: AbortSignal.timeout(4000) })).json();
    const f = fr.frontier || {};
    const c = f.counts || {};
    const up = (f.takeUp || []).slice(0, 3).map((n) => `${n.ref} ${n.title}`).join(' · ');
    bits.push(`Frontier: ${c.active ?? '?'} active, ${c.parked ?? '?'} waiting, ${c.blocked ?? '?'} blocked, ${c.done ?? '?'} done.` +
      (up ? ` Take up: ${up}.` : '') + ' Full brief: http://127.0.0.1:8135/api/frontier.md');
  } catch { bits.push('Frontier: the train of thought is not answering — work from the board instead.'); }
  try {
    const cy = await (await fetch('http://127.0.0.1:8161/entries', { signal: AbortSignal.timeout(3000) })).json();
    const drift = (cy.rows || []).filter((r) => r.drift && r.drift !== 'in sync').map((r) => r.id);
    bits.push(`Upkeep: ${cy.count ?? '?'} entries${drift.length ? ', drifting: ' + drift.slice(0, 4).join(', ') : ', all in sync'}.`);
  } catch { bits.push('Upkeep: the phoenix cycle is not answering.'); }
  return '[Phoenix Cycle] Clean context. Hydra basics:\n' + bits.join('\n');
}

/** Launches are ProcessWrapper rows — visible in the app with a close button, never a bare detached child. */
async function launchAgent(prompt, name) {
  try {
    const r = await fetch('http://127.0.0.1:8125/api/processes', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, tag: 'phoenix-cycle', command: HERMES_BIN, args: ['chat', '-q', prompt, '--oneshot', '-Q'], cwd: path.join(__dirname, '..') }),
      signal: AbortSignal.timeout(15000)
    });
    const j = await r.json().catch(() => ({}));
    const p = j.process || j;
    if (!r.ok) return { ok: false, error: j.error || ('spawn http ' + r.status) };
    log('cycle launched', name, p.id || '');
    return { ok: true, pid: p.pid, row: p.id };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

/* -------------------------------------------------------------------- router */

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = u.pathname.replace(/\/+$/, '') || '/';

  /* A page-shaped request is a live receiver for the tier gate: the page itself polls /api/pages, and a turn, a voice
     event or a condense only ever comes from an open page (a named path like /Sophion serves the same page). */
  if (p === '/' || p === '/index.html' || p === '/api/pages' || p === '/api/page-version' || p === '/api/voice' || p === '/api/condense' || p === '/api/desk/answer'
      || (req.method === 'GET' && /^\/[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(p) && !RESERVED.has(p.slice(1).toLowerCase()))) {
    markClient(req.socket.remoteAddress);
  }

  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, path.join(PUB, 'index.html'));
    /* /Sophion, /Jim, /Bernie — the page for whoever is holding the phone. Everyone is a user; nothing is guarded. */
    if (req.method === 'GET' && /^\/[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(p) && !RESERVED.has(p.slice(1).toLowerCase())) {
      return serveFile(res, path.join(PUB, 'index.html'));
    }
    if (req.method === 'GET' && p === '/help') return serveFile(res, path.join(ROOT, 'help.html'));
    if (req.method === 'GET' && p === '/concept') return serveFile(res, path.join(PUB, 'concept.html'));
    if (req.method === 'GET' && p.startsWith('/public/')) {
      const f = path.normalize(path.join(PUB, p.slice('/public/'.length)));
      if (!f.startsWith(PUB)) return send(res, 403, { ok: false, why: 'outside_root' });
      return serveFile(res, f);
    }

    if (req.method === 'GET' && p === '/health') {
      const inst = await resolveInstance();
      const g = await j(`${GATEWAY}/health`, {}, 4000);
      return send(res, 200, {
        ok: true,
        door: 'portal',
        port: PORT,
        transport: 'cli-resume',
        warm: await warmHealth(),
        instance: { sessionId: inst.sessionId, short: inst.short, source: inst.source, from: inst.from, follow: inst.follow },
        gateway: { ok: g.ok, detail: g.ok ? `${GATEWAY} (${g.body.version || 'hermes'})` : `${GATEWAY} — ${g.body.detail || g.status}` },
        cli: { bin: HERMES_BIN, exists: fs.existsSync(HERMES_BIN) },
        stt: { ok: sttAvailable(), engine: 'whisper.cpp', model: path.basename(WHISPER_MODEL), bin: WHISPER_BIN },
        turn: activeTurn ? 'running' : 'idle',
        build: BUILD,
        voice: TTS_VOICE,
        desk: deskBusy(inst.sessionId),
        deskkeys: fs.existsSync(DESKKEYS),
        clients: clientsConnected() ? 'connected' : 'none',
        key: apiKey() ? 'present' : 'missing',
        at: new Date().toISOString(),
      });
    }

    if (req.method === 'GET' && p === '/api/instance') {
      const who = userOf(u);
      if (who) {
        const rec = loadUsers()[who.toLowerCase()] || {};
        return send(res, 200, {
          ok: true, user: who, sessionId: rec.sessionId || null,
          short: rec.sessionId ? rec.sessionId.slice(6, 16) : 'new',
          source: 'portal-user', from: 'name in the path', turn: 'idle',
        });
      }
      const inst = await resolveInstance(true);
      return send(res, 200, { ok: true, ...inst, turn: activeTurn ? 'running' : 'idle' });
    }

    if (req.method === 'GET' && p === '/api/source') {
      return send(res, 200, await sourceState());
    }

    if (req.method === 'POST' && p === '/api/source') {
      const body = await readJson(req);
      const model = String(body.model || '').trim();
      if (!model) return send(res, 400, { ok: false, why: 'empty_model' });
      const out = await switchSource(model);
      return send(res, out.ok ? 200 : 502, out);
    }

    if (req.method === 'POST' && p === '/api/say/echidna') {
      return send(res, 410, { ok: false, reason: 'gone',
        detail: 'the operator killed this route: the portal talks to this session, not to Echidna\'s door' });
    }

    if (req.method === 'GET' && p === '/api/tts') {
      const pick = await pickTts();
      return send(res, 200, { ok: !!pick.door, door: pick.door, ref: pick.ref || null, tried: pick.tried });
    }

    if (req.method === 'POST' && p === '/api/tts') {
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, why: 'empty_text' });
      if (body.dry) return send(res, 200, { ok: true, said: speakable(text), voice: body.voice || TTS_VOICE });
      const out = await speak(text, String(body.voice || TTS_VOICE));
      if (!out.ok) {
        return send(res, out.reason === 'no_tts_door' ? 503 : 502,
          { ok: false, reason: out.reason, detail: out.detail, tried: out.tried });
      }
      res.writeHead(200, {
        'content-type': out.contentType,
        'content-length': out.audio.length,
        'cache-control': 'no-store',
        'x-portal-tts': out.node,
        'x-portal-voice': out.voice || TTS_VOICE,
      });
      log('tts', out.node, out.voice, out.bytes, 'bytes', out.ms + 'ms');
      return res.end(out.audio);
    }

    if (req.method === 'GET' && p === '/api/pages') {
      /* THE PAGE ABOVE THE BAR IS THE TIER-3 MONITOR, whoever is chosen. The operator's sketch puts only the display
         there; the agent's terminal words belong BELOW the bar, in the pane, and only when the agent is selected. An
         earlier build mirrored the desk answer onto page 0 for persona=agent, which put AGENT OUT above the bar —
         that is the thing this page must never do again. Persona is read by the page, not by this route. */
      return send(res, 200, await composePages(userOf(u)));
    }

    /* Tier 1 on the desk road. When a page types into the desk the answer lands in the desk's own transcript and the
       display watcher only carries the condensed line — so the reader saw the bite and heard nothing of the answer. This
       hands the page the newest real answer in full (the tool-call rows are empty by design and never match). */
    if (req.method === 'GET' && p === '/api/desk/answer') {
      const inst = await resolveInstance();
      const row = inst && inst.sessionId ? lastAssistant(inst.sessionId) : null;
      if (!row) return send(res, 200, { ok: false, why: 'no assistant turn in the store' });
      const asked = lastUserMessage(inst.sessionId, row.id);
      return send(res, 200, { ok: true, id: Number(row.id), text: String(row.content || ''), asked, at: row.timestamp });
    }

    // The page's own version. The page polls this and reloads itself when the html moves, so a fix written on this
    // box lands on the next beat instead of waiting for somebody to press refresh on a phone.
    if (req.method === 'GET' && p === '/api/page-version') {
      try {
        const st = fs.statSync(path.join(PUB, 'index.html'));
        return send(res, 200, { page: `${st.size}-${Math.round(st.mtimeMs)}` });
      } catch {
        return send(res, 200, { page: null });
      }
    }

    if (req.method === 'GET' && p === '/api/sessions') {
      const r = await gw('/api/sessions?limit=15', {}, 8000);
      const rows = (r.ok && (r.body.data || r.body.sessions)) || [];
      return send(res, 200, {
        ok: r.ok,
        sessions: rows.map((s) => ({
          id: s.id, short: short(s.id), source: s.source, title: s.title,
          messageCount: s.message_count, lastActive: s.last_active,
        })),
      });
    }

    if (req.method === 'POST' && p === '/api/instance/attach') {
      const body = await readJson(req);
      const cfg = readCfg();
      if (body.sessionId) {
        cfg.follow = 'pin';
        cfg.sessionId = String(body.sessionId);
        cfg.attachedAt = new Date().toISOString();
        writeCfg(cfg);
        const inst = await resolveInstance(true);
        return send(res, 200, { ok: true, attached: inst });
      }
      cfg.follow = body.follow === 'pin' ? 'pin' : 'newest-cli';
      if (body.follow === 'pin' && !cfg.sessionId) return send(res, 400, { ok: false, why: 'no_session_to_pin' });
      cfg.skip = [];
      writeCfg(cfg);
      const inst = await resolveInstance(true);
      return send(res, 200, { ok: true, attached: inst });
    }

    if (req.method === 'GET' && p === '/api/conversation') {
      const who = userOf(u);
      if (who) {
        const rec = loadUsers()[who.toLowerCase()];
        if (!rec || !rec.sessionId) return send(res, 200, { ok: false, why: 'no_session_yet', user: who, turns: [] });
        const turns = readTurns(rec.sessionId, Math.min(Number(u.searchParams.get('limit') || 200), 500));
        return send(res, 200, { ok: true, user: who, sessionId: rec.sessionId, short: rec.sessionId.slice(6, 16), turns });
      }
      const inst = await resolveInstance();
      if (!inst.sessionId) return send(res, 200, { ok: false, why: 'no_instance', turns: [] });
      const limit = Math.min(Number(u.searchParams.get('limit') || 200), 500);
      /* the store is the record; the gateway's message feed is a convenience that sometimes is not there at all */
      let turns = readTurns(inst.sessionId, limit);
      if (!turns.length) {
        const r = await gw(`/api/sessions/${encodeURIComponent(inst.sessionId)}/messages?limit=${limit}&order=latest`, {}, 20000);
        const rows = (r.ok && (r.body.data || [])) || [];
        turns = rows.map((m) => ({
          role: m.role || m.type || 'unknown',
          text: typeof m.content === 'string' ? m.content : flatten(m.content),
          at: m.created_at || m.at || m.timestamp || null,
        })).filter((t) => t.text && (t.role === 'user' || t.role === 'assistant'));
      }
      return send(res, 200, { ok: true, sessionId: inst.sessionId, short: inst.short, turns });
    }

    if (req.method === 'POST' && p === '/api/condense') {
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, why: 'empty_text' });
      const c = await condense(text, String((body && body.ask) || ''));
      if (c.ok) setDisplay('Echidna', c.spoken, 'condensed', { bite: c.bite, icon: c.icon, audio: audioLinkIn(text) }, userOf(u));
      return send(res, 200, c);
    }

    if (req.method === 'POST' && p === '/api/say/warm') {
      const body = await readJson(req);
      const text = String((body && body.text) || '').trim();
      if (!text) return send(res, 400, { ok: false, error: 'text required' });
      const who = userOf(u);
      const w = await ensureWarmFor(who);
      if (!w.ok) return send(res, 503, { ok: false, why: w.why || 'warm child unavailable' });
      const r = await warmSay(text, w.port);
      if (r.ok) r.user = who || 'desk';
      return send(res, r.ok ? 200 : 502, r);
    }

    if (req.method === 'POST' && p === '/api/say/gateway') {
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, why: 'empty_text' });
      const out = await gatewaySay(text);
      return send(res, out.ok ? 200 : 502, out);
    }

    if (req.method === 'POST' && p === '/api/say') {
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, why: 'empty_text' });
      const out = await say(portalPrompt(text));
      return send(res, out.ok ? 200 : 502, out);
    }

    if (req.method === 'POST' && p === '/api/say/stream') {
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, why: 'empty_text' });
      return streamSay(res, portalPrompt(text));
    }

    if (req.method === 'POST' && p === '/api/tell') {
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, why: 'empty_text' });
      const told = await tellMom(text, 'asked by hand from the portal');
      return send(res, told.ok ? 200 : 502, told);
    }

    /* ---------------------------------------------------------------- the phone's own microphone ---
     * Chrome will not give a page the mic on a plain http origin, and no wrapper that only embeds the page changes that.
     * So the phone broadcasts instead: IP Webcam (Audio Only mode) serves http://<phone>:8080/audio.wav, and the door
     * pulls a slice of that stream and transcribes it. The browser never asks for a permission it cannot get.
     */
    /* The relay that makes the phone's microphone legal: localhost is a secure origin, so a page served from
     * 127.0.0.1:8765 may use getUserMedia. This hands that relay to the phone as a script — Termux runs it with one line.
     */
    /* One line on the phone: this script installs openssh in Termux, authorises the door's key and keeps sshd across
     * reboots. The key is served from here so the phone never has to carry it around by hand. */
    if (req.method === 'GET' && p === '/api/termux/ready') {
      const rec = { user: String(u.searchParams.get('user') || ''), port: Number(u.searchParams.get('port') || 8022),
                    ip: String(u.searchParams.get('ip') || '') || String(req.socket.remoteAddress || '').replace('::ffff:', ''),
                    at: new Date().toISOString() };
      try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, 'termux.json'), JSON.stringify(rec, null, 2)); } catch {}
      log('termux ready', JSON.stringify(rec));
      return send(res, 200, { ok: true, rec });
    }

    if (req.method === 'GET' && p === '/api/termux') {
      let rec = null;
      try { rec = JSON.parse(fs.readFileSync(path.join(DATA, 'termux.json'), 'utf8')); } catch {}
      return send(res, 200, { ok: true, termux: rec });
    }

    if (req.method === 'GET' && (p === '/termux.sh' || p === '/phone/termux.sh')) {
      const src = Buffer.from(fs.readFileSync(path.join(ROOT, 'phone', 'termux.sh'), 'utf8').replace(/\r\n/g, '\n'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': src.length, 'cache-control': 'no-store' });
      return res.end(src);
    }

    if (req.method === 'GET' && p === '/api/termux/key') {
      const keyFile = path.join(process.env.USERPROFILE || 'C:/Users/User', '.ssh', 'id_ed25519_termux.pub');
      let key = '';
      try { key = String(fs.readFileSync(keyFile, 'utf8')).trim(); } catch (e) { return send(res, 500, { ok: false, why: 'no_key', path: keyFile }); }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(key + '\n');
    }

    if (req.method === 'GET' && (p === '/proxy.py' || p === '/phone/proxy.py')) {
      const src = Buffer.from(fs.readFileSync(path.join(ROOT, 'phone', 'proxy.py'), 'utf8').replace(/\r\n/g, '\n'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/x-python; charset=utf-8', 'content-length': src.length, 'cache-control': 'no-store' });
      return res.end(src);
    }

    /* The session cycle, as the Phoenix Cycle entries drive it. */
    if (req.method === 'GET' && p === '/api/cycle/status') return send(res, 200, await cycleStatus());
    /* What a new session would be handed, verbatim and read-only — so the brief can be judged before it is used. */
    if (req.method === 'GET' && p === '/api/cycle/seed') return send(res, 200, { ok: true, brief: await buildSeedBrief() });
    /* GET is the shape a Phoenix Cycle entry can ask for: action.http is a URL, method defaults GET, and an entry
       cannot send a body. Both refuse to act unless the door was started with --cycle-auto (or ?force=1 is asked for
       by hand), so a beat can measure without ever spending an agent turn. */
    if ((req.method === 'POST' || req.method === 'GET') && p === '/api/cycle/debt') {
      const body = req.method === 'POST' ? await readJson(req) : null;
      const force = Boolean((body && body.force) || u.searchParams.get('force') === '1');
      return send(res, 200, await cycleDebt(force));
    }
    if ((req.method === 'POST' || req.method === 'GET') && p === '/api/cycle/advance') {
      const body = req.method === 'POST' ? await readJson(req) : null;
      const force = Boolean((body && body.force) || u.searchParams.get('force') === '1');
      return send(res, 200, await cycleAdvance(force));
    }

    /* The one road that reaches THIS conversation: type it into the desk terminal, carriage return included. */
    if (req.method === 'POST' && p === '/api/desk') {
      const body = await readJson(req);
      const text = String((body && body.text) || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 2000);
      if (!text) return send(res, 400, { ok: false, error: 'nothing to type' });
      if (!fs.existsSync(DESKKEYS)) return send(res, 503, { ok: false, error: 'deskkeys.exe is not built' });
      const inst = await resolveInstance(true);
      const ip0 = String(req.socket.remoteAddress || '').replace('::ffff:', '');
      if (deskBusy(inst.sessionId).busy) { log('desk', ip0, 'refused: desk mid-turn'); return send(res, 409, { ok: false, busy: true, error: 'the desk is mid-turn' }); }
      /* Nothing is inferred, summarised or answered here. The line is typed, marked, and left for the desk. */
      const line = '[From Portal] ' + text;
      const r = await typeIntoDesk(line);
      const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
      log('desk', ip, r.code === 0 ? 'typed' : ('refused code ' + r.code), JSON.stringify(r.out.slice(0, 90)));
      return send(res, r.code === 0 ? 200 : 503, { ok: r.code === 0, code: r.code, out: r.out, text, line });
    }

    /* Is the desk road available, and is the desk free right now? */
    if (req.method === 'GET' && p === '/api/desk') {
      const inst = await resolveInstance(true);
      return send(res, 200, { ok: true, built: fs.existsSync(DESKKEYS), busy: deskBusy(inst.sessionId).busy, session: inst.short || null });
    }

    

/* What the voice did on the device that asked. A page that says nothing and a page that is broken look identical
     * from here until this exists. */
    if (req.method === 'POST' && p === '/api/voice') {
      const body = await readJson(req);
      /* `what` is what this page sends; `text` is what any other caller sends. Both are marks, neither is a command. */
      const what = String((body && (body.what || body.text || body.kind)) || '').slice(0, 80);
      const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
      VOICE_LOG.push({ at: new Date().toISOString(), what, ip, ua: String((body && body.ua) || '').slice(0, 40) });
      while (VOICE_LOG.length > 40) VOICE_LOG.shift();
      log('voice', ip, what);
      return send(res, 200, { ok: true });
    }

    if (req.method === 'GET' && p === '/api/voice') {
      return send(res, 200, { ok: true, events: VOICE_LOG.slice(-20) });
    }


/* ------------------------------------------------------------------ the desk road
 * The phone's message is not sent to "an instance": it is typed into the terminal that is already running the
 * conversation, then a carriage return. The CLI cannot tell it from the operator's fingers — which is the point, and
 * the reason deskkeys.exe refuses to type into a window it could not verify is in front.
 */
function typeIntoDesk(text) {
  return new Promise((resolve) => {
    const child = spawn(DESKKEYS, [], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve({ code: 124, out: 'timed out' }); }, 15000);
    child.stdout.on('data', (b) => { out += b.toString(); });
    child.stderr.on('data', (b) => { err += b.toString(); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: String(e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: (out || err).trim() }); });
    child.stdin.write(text + '\n');
    child.stdin.end();
  });
}

    if (req.method === 'GET' && p === '/api/mic') {
      return send(res, 200, { ok: true, source: micSource(), listening: false, hint: 'POST /api/mic/source {url}, then POST /api/mic/listen {secs}' });
    }

    if (req.method === 'POST' && p === '/api/mic/source') {
      const body = await readJson(req);
      const url = String((body && body.url) || '').trim();
      if (!/^https?:\/\/[^\s]+$/i.test(url)) return send(res, 400, { ok: false, why: 'need_http_url' });
      try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(MIC_FILE, JSON.stringify({ url, at: new Date().toISOString() }, null, 2)); }
      catch (e) { return send(res, 500, { ok: false, why: 'save_failed', detail: e.message }); }
      log('mic source', url);
      return send(res, 200, { ok: true, source: url });
    }

    if (req.method === 'POST' && p === '/api/mic/listen') {
      const body = await readJson(req);
      const url = String((body && body.url) || micSource() || '').trim();
      const secs = Math.max(2, Math.min(15, Number((body && body.secs) || 4)));
      if (!url) return send(res, 400, { ok: false, why: 'no_source', hint: 'POST /api/mic/source {url} first' });
      const t0 = Date.now();
      const pull = await pullMic(url, secs);
      if (!pull.ok) return send(res, 502, { ...pull, source: url, ms: Date.now() - t0 });
      const out = await transcribe(pull.wav, 'wav');
      if (out && out.text) out.text = fixNames(out.text);
      log('mic listen', url, secs + 's', JSON.stringify(out.text || '').slice(0, 70), (Date.now() - t0) + 'ms');
      return send(res, out.ok ? 200 : 503, { ...out, source: url, secs, bytes: pull.wav.length, ms: Date.now() - t0 });
    }

    if (req.method === 'POST' && p === '/api/stt') {
      const type = String(req.headers['content-type'] || '');
      const ext = type.includes('wav') ? 'wav' : type.includes('ogg') ? 'ogg' : type.includes('mp4') || type.includes('m4a') ? 'm4a' : type.includes('mpeg') ? 'mp3' : 'webm';
      let buf;
      try {
        buf = await readBody(req);
      } catch (e) {
        return send(res, e.code === 'too_large' ? 413 : 400, { ok: false, why: e.code || 'bad_body' });
      }
      if (buf.length < 1200) return send(res, 400, { ok: false, why: 'too_short', bytes: buf.length });
      const out = await transcribe(buf, ext);
      if (out && out.text) out.text = fixNames(out.text);
      log('stt', buf.length, 'bytes ->', JSON.stringify(out.text || '').slice(0, 80), out.ms + 'ms');
      return send(res, out.ok ? 200 : 503, out);
    }

    return send(res, 404, { ok: false, why: 'no_such_route', path: p, method: req.method });
  } catch (e) {
    log('handler error', p, e.stack || e.message);
    if (!res.headersSent) return send(res, 500, { ok: false, why: 'handler_error', detail: e.message });
    try { res.end(); } catch {}
  }
});

function flatten(content) {
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c === 'string' ? c : c && (c.text || c.content) ? (c.text || c.content) : '')).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object') return content.text || content.content || '';
  return '';
}

server.listen(PORT, HOST, async () => {
  log(`listening on http://${HOST}:${PORT}`);
  const inst = await resolveInstance(true);
  log(`talking to instance ${inst.short || '(none)'} (${inst.from}) via ${HERMES_BIN}`);
  if (!fs.existsSync(HERMES_BIN)) log('WARNING: hermes binary not found at ' + HERMES_BIN);
  if (!apiKey()) log('WARNING: no API_SERVER_KEY in ' + ENV_FILE + ' — session reads will 401');
  if (!sttAvailable()) log('WARNING: whisper missing (' + WHISPER_BIN + ' / ' + WHISPER_MODEL + ') — mic uploads will 503');
  pumpState().then((v) => log('state', JSON.stringify(v))).catch(() => {});
  setInterval(() => pumpState().catch(() => {}), 30000).unref();
  setInterval(() => followDeskTurns().catch(() => {}), 6000).unref();
});

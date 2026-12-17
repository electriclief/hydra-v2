#!/usr/bin/env node
/**
 * Phoenix Cycle - the maintenance registry.
 *
 * Phoenix does not know what maintenance is. It runs entries that their owners register, exactly as Event_Handler and
 * the Process Manager do. Two rules make it different from a cron daemon:
 *
 *   1. Every entry declares BOTH surfaces: a port it answers and a tick it exposes. A thread-only entry is an
 *      invisible background process; a port-only entry needs someone to remember it. Neither is allowed.
 *   2. Triggers are declared and validated at registration. An entry with a trigger this build cannot evaluate is
 *      refused at the door, not silently skipped at 3am.
 *
 * The distinction from the Scheduler, deliberately: the Scheduler answers "what should this node be doing with its
 * GPU right now" (work, idle service, leases, AI priority). Phoenix answers "what upkeep is due" (docs drift,
 * receipts, dead leases, session debt). They share a clock and nothing else. Phoenix never starts AI work; at most it
 * asks the Scheduler whether the node is idle before running a heavy entry.
 *
 * Heartbeat is every x minutes (default 10). Each beat re-reads the registry, so a new entry takes effect without a
 * restart, then evaluates each entry's trigger against its last receipt.
 *
 *   node server/main.js --port 8146 --every 10
 */
import os from 'node:os';
import http from 'node:http';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { runJudge, RULES } from './judge.js';

// V2.1 block executor: action.block runs as an AsyncFunction with `require` in scope (this is an ESM module, so
// there is no module-level require — build one once from this file's URL).
const phoenixRequire = createRequire(import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.resolve(HERE, '..');
// a second instance is a different tier, so it must not share this one's registry, clock or receipts
const DATA = process.env.PHOENIX_DATA ? path.resolve(process.env.PHOENIX_DATA) : path.join(MODULE, 'data');
const REGISTRY = path.join(DATA, 'registry.json');
const CLOCK = path.join(DATA, 'clock.json');
const HASHES = path.join(DATA, 'hashes.json');
const RECEIPTS = path.join(DATA, 'receipts');
// WHAT THE CYCLE REMEMBERS ABOUT VERSIONS. The operator's rule: match the number, and if it is out of sync trigger the
// node's own update - but do not ask the same question every ten minutes. A version changes a few times a day at most,
// so a remembered answer is good until the node is asked to update or the memory ages out.
const VERSIONS = path.join(DATA, 'versions.json');
// PAUSE IS AN OPERATOR GATE, NOT AN ENTRY. A paused cycle still boots (boot chunks are the start sequence), but it
// runs no `every` row, no fast-lane timer and therefore emits no tick-failure notifications. Persisted per instance so
// a restart cannot quietly resume a paused book.
const PAUSE = path.join(DATA, 'paused.json');
// WHAT WE LAST TOLD THE OPERATOR ABOUT FAILURES. "Broadcasting errors once is fine ... every ten minutes is insane"
// (operator, 2026-12-14). The signature is the failing entries + outcome + error; it is remembered per book (node vs
// LAN) and a repeat of the SAME failure is not told again until the failure changes or clears and comes back.
const TOLD_FAILURES = path.join(DATA, 'told-failures.json');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(argOf('port', process.env.PHOENIX_PORT ?? 8146));
const HOST = argOf('host', '127.0.0.1');
const EVERY_MIN = Math.max(1, Number(argOf('every', process.env.PHOENIX_EVERY_MIN ?? 10)) || 10);
// Tell Mom is a CLIENT relationship: Phoenix does not own a transport, it calls the one door that does. A cycle that
// fails an entry is a thing that happened, so it is told once (deduped by TellMom's own window) instead of scrolling
// past in a receipt file nobody opens.
const TELLMOM = (argOf('tellmom', process.env.PHOENIX_TELLMOM ?? 'http://127.0.0.1:8139')).replace(/\/$/, '');
// Where this cycle publishes itself, if anywhere. Empty means a plain node cycle; set it and the same code is the
// LAN-tier cycle: lan.cycle plus one lan.entry.<id> per check, so the fleet's heartbeat is a state path, not a page.
const STATE_URL = (argOf('state', process.env.PHOENIX_STATE ?? '')).replace(/\/$/, '');
// V2.1 — EVERY CLICKABLE GOES THROUGH EVENT_HANDLER. A pause toggle or a Run-now click reports here with its source:
// user = a human click in the page, agent = an agent calling the api (or a script), process/system = the doors.
const EVENTS_URL = String(argOf('events', process.env.PHOENIX_EVENTS ?? 'http://127.0.0.1:8126')).replace(/\/$/, '');
const PHX_EVENTS = [
  { name: 'phoenix.cycle.paused', description: 'the cycle was paused by a click — source says who (user = a human click, agent = an agent call)' },
  { name: 'phoenix.cycle.resumed', description: 'the cycle was resumed by a click — source says who' },
  { name: 'phoenix.entry.run', description: 'one entry was run by hand — id, outcome, source says who clicked' },
];
async function declareEvent(def) {
  try {
    const r = await fetch(`${EVENTS_URL}/api/events/declare`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(def), signal: AbortSignal.timeout(3000),
    });
    return r.ok;
  } catch { return false; }
}
async function emitEvent(name, payload, source) {
  if (!EVENTS_URL) return;
  const send = () => fetch(`${EVENTS_URL}/api/events/trigger`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, payload, source }), signal: AbortSignal.timeout(3000),
  });
  try {
    let r = await send();
    if (r.status === 404) {
      // Event_Handler refuses unknown names: declare on first miss, then fire once more.
      const def = PHX_EVENTS.find((e) => e.name === name);
      if (def) await declareEvent(def);
      r = await send();
    }
    if (!r.ok) throw new Error(`http_${r.status}`);
  } catch (e) {
    log(`event ${name} NOT delivered (${EVENTS_URL}): ${e.message}`);
  }
}
// The palette knows these names from the first answer of the handler (retried until it lands — the handler may boot after us).
void (async () => {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let missing = 0;
    for (const def of PHX_EVENTS) if (!(await declareEvent(def))) missing += 1;
    if (missing === 0) return;
    await new Promise((r) => setTimeout(r, 10000));
  }
})();
// SCOPE, NAMED ON EVERY ROW AND EVERY RECEIPT. The same code runs twice on this box - the node book (data/, :8146) and
// the LAN book (data-lan, :8149 with --state) - and both pages used to say only "Phoenix Cycle", so "which cycle ran
// this" was a guess. Scope is a property of the INSTANCE, derived from how it was launched (a set --state is the LAN
// tier), never a per-entry invention; --scope / PHOENIX_SCOPE exists only to make a tier instance say what it is when
// the launch line alone is not enough. The operator's words: "should be noted this is NODE LEVEL ... there sould also
// be a lan level Phoenix cycle".
const SCOPE = (() => {
  const declared = String(argOf('scope', process.env.PHOENIX_SCOPE ?? '')).trim().toLowerCase();
  if (declared === 'lan' || declared === 'node') return declared;
  if (declared) throw new Error(`scope must be 'node' or 'lan', not '${declared}'`);
  return STATE_URL ? 'lan' : 'node';
})();
const SCOPE_LABEL = SCOPE === 'lan' ? 'LAN LEVEL' : 'NODE LEVEL';
// DECLARED GOVERNOR. A node that is launched under a parent's clock says so at launch instead of waiting to be observed:
// it withholds its own startup beat and its timer, and beats only when the parent calls /api/tick. Observed governing
// (the last tick's arrival) still works without the flag - the flag is for the node that should never start its own.
const GOVERNOR = (argOf('governed', process.env.PHOENIX_GOVERNOR ?? '')).trim().replace(/\/$/, '');
const GOVERNOR_ABSENT_MIN = Math.max(3, Number(argOf('governor-absent-after', process.env.PHOENIX_GOVERNOR_ABSENT_MIN ?? 3)) || 3);
// When this process came up: the honest denominator for "how long have I waited for my governor".
const STARTED_AT = Date.now();
// A node cycle has no tier above it, so it publishes nothing - and then the countdown to its next beat exists only in its
// own /health, which a browser on :8133 cannot read (cross-origin). So a node cycle publishes its beat as node.<ref>.upkeep
// into its OWN state: same facts as lan.cycle, one rung down, so the screen can draw both rungs without asking anyone.
// The ordering matters: this is a node fact written to a node state, never a lan.* key.
const NODE_STATE_URL = (argOf('node-state', process.env.PHOENIX_NODE_STATE ?? 'http://127.0.0.1:8127')).replace(/\/$/, '');
// The root governs: each beat it writes every node's beat, so a node never runs a second schedule. Mirror already knows
// where the machines are, so the root asks it instead of carrying a roster of its own.
const MIRROR = (argOf('mirror', process.env.PHOENIX_MIRROR ?? 'http://127.0.0.1:8137')).replace(/\/$/, '');
const NODE_STATE_PORT = Number(argOf('node-state-port', process.env.PHOENIX_NODE_STATE_PORT ?? 8127)) || 8127;
// ONE CLOCK. The LAN cycle governs: it calls each child's /api/tick once per LAN beat, carrying its beat id, instead of
// letting two tables of entries beat on two timelines that Echidna would have to reconcile. The port is a parameter
// because a governed node may answer its cycle anywhere.
const NODE_PHOENIX_PORT = Number(argOf('node-phoenix-port', process.env.PHOENIX_NODE_PHOENIX_PORT ?? 8146)) || 8146;
const TICK_TIMEOUT_MS = Math.max(1000, Number(argOf('tick-timeout', process.env.PHOENIX_TICK_TIMEOUT ?? 6000)) || 6000);
const REF = (argOf('ref', process.env.PHOENIX_REF ?? '')).trim() || readRefFromMenu();

function hostFallback() {
  // A BOX HAS A NAME EVEN WHEN ITS IDENTITY FILE IS MISSING. Publishing as "unknown" made every such node invisible to
  // the fleet version check: the controller asked for node.<roster-name>.build while the node wrote node.unknown.build.
  // The hostname is not the operator's name for the box, but it is a name two machines can agree on, and the controller
  // tries it after the roster name.
  try { return os.hostname().toLowerCase(); } catch { return 'unknown'; }
}

function readRefFromMenu() {
  // same source ResourceManager uses: the node's own identity file. A missing ref is not fatal - the entry is published
  // as node.unknown.upkeep rather than silently skipped, so a nameless box is visible instead of absent.
  try {
    const j = JSON.parse(fs.readFileSync(new URL('../../Menu/data/node.json', import.meta.url), 'utf8'));
    return (j.ref ?? j.name ?? '').toString().trim() || hostFallback();
  } catch { return hostFallback(); }
}

const log = (...parts) => process.stdout.write(`[phoenix] ${parts.join(' ')}\n`);

// WHICH CODE IS THIS? A beat is only worth trusting if you know which build produced it, and the fleet question
// "are the children on the same version as me" needs an answer that does not depend on anybody remembering to ask.

function readVersions() {
  try { return JSON.parse(fs.readFileSync(VERSIONS, 'utf8')); } catch { return { at: null, own: null, nodes: {} }; }
}
function writeVersions(v) {
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(VERSIONS, JSON.stringify(v, null, 2)); } catch { /* a cache that cannot be written must not stop a cycle */ }
}

function buildInfo() {
  const root = (() => { try { return fileURLToPath(new URL('../../..', import.meta.url)); } catch { return null; } })();
  let rev = process.env.PHOENIX_REV || null, dirty = null;
  if (!rev && root) {
    try { rev = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 4000 }).trim(); } catch { rev = null; }
    try { dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8', timeout: 4000 }).trim().length > 0; } catch { dirty = null; }
  }
  return { rev: rev || 'unknown', dirty, root, at: new Date().toISOString(), port: PORT };
}
const BUILD = buildInfo();
const nowIso = () => new Date().toISOString();

// Read once at import, then only through the pause route: a beat and a toggle must never disagree about the gate.
function readPauseFile() {
  const raw = readJson(PAUSE, null);
  return { paused: raw?.paused === true, at: raw?.at || null, by: raw?.by || null };
}
let pauseState = readPauseFile();
let paused = pauseState.paused;

function setPaused(value, by) {
  pauseState = { paused: value === true, at: nowIso(), by: String(by || 'operator').slice(0, 60) };
  paused = pauseState.paused;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(PAUSE, JSON.stringify(pauseState, null, 2));
  } catch (error) {
    log(`pause write failed: ${error.message}`);
  }
  return pauseState;
}

fs.mkdirSync(RECEIPTS, { recursive: true });

// ---------------------------------------------------------------- registry

const TRIGGERS = new Set(['every', 'on', 'boot']);   // v1: boot chunks added - the sequence is data, not a launcher
const DECLARED_ONLY = new Set(['cron', 'after']);   // v0: understood, refused at the door

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function loadRegistry() {
  const raw = readJson(REGISTRY, { version: 1, entries: [] });
  return Array.isArray(raw.entries) ? raw.entries : [];
}

/** Validation is the security boundary of this module: a bad entry must never become a half-run. */
function validate(entry) {
  const bad = (why) => { throw new Error(`${why}`); };
  if (!entry || typeof entry !== 'object') bad('entry must be an object');
  if (!entry.id || !/^[a-z0-9][a-z0-9._-]{2,60}$/.test(entry.id)) bad('id must be a lowercase slug');
  if (!entry.owner) bad('owner is required - Phoenix never guesses who is responsible');
  if (!['code', 'nag'].includes(entry.kind)) bad("kind must be 'code' or 'nag'");
  const trigger = entry.trigger || {};
  const keys = Object.keys(trigger).filter((k) => TRIGGERS.has(k) || DECLARED_ONLY.has(k));
  if (keys.length !== 1) bad('exactly one trigger: every | on | cron | after');
  if (DECLARED_ONLY.has(keys[0])) bad(`trigger '${keys[0]}' is declared but not implemented in this build - refused, not skipped`);
  if (keys[0] === 'every' && !/^\d+[smh]$/.test(String(trigger.every))) bad("every must look like 30m, 6h, 90s");
  if (keys[0] === 'on' && typeof trigger.on !== 'string') bad('on must name an event');
  // A BOOT CHUNK is one labelled step of the start sequence. It runs once, when the door starts, in `order` - so the
  // operator can read the boot as a list of titled chunks instead of a launch table in someone else's file.
  if (keys[0] === 'boot' && trigger.boot !== true) bad('boot must be literally true - a boot chunk runs once, at door start');
  if (keys[0] === 'boot' && entry.kind !== 'code') bad('a boot chunk must be kind "code" - it does something, it is not a reminder');
  if (entry.kind === 'code') {
    const action = entry.action || {};
    // V2.1 — the fifth verb: a BLOCK of code. "The code lives in a sequence of injections to Phoenix Cycle Boot/tic":
    // action.block is a JS function body the engine runs in-process (AsyncFunction; require, fetch, log in scope).
    if (!action.http && !action.func && !action.tell && !action.judge && !action.block) bad('a code entry needs action.http, action.func, action.tell, action.judge or action.block');
    if (action.block !== undefined && (typeof action.block !== 'string' || !action.block.trim())) bad('action.block must be a non-empty string of JavaScript (a function body)');
    if (typeof action.block === 'string' && action.block.length > 500000) bad('action.block is too large (500000 chars max)');
    // V2.1 — the "if true" flag: the entry may declare the condition the beat tests before the action.
    if (entry.if !== undefined && entry.if !== null) {
      const c = entry.if;
      const shapeOk = typeof c === 'boolean' || (typeof c === 'object' && (typeof c.state === 'string' || typeof c.manifest === 'string' || typeof c.file === 'string'));
      if (!shapeOk) bad('if must be a boolean or {state|manifest|file, field?, equals?} — the declared condition the beat tests before the action');
    }
    // The fourth verb: judge DECIDES (http probes, tell says, func would compute). A judgement — "this box is gone" —
    // used to live inside whichever reader happened to notice it. Registered here it is declared, scheduled,
    // clickable and receipted like any other upkeep.
    if (action.judge) {
      const j = action.judge;
      if (typeof j !== 'object') bad('action.judge must be an object');
      const rule = j.rule === undefined ? 'cycle-advance' : String(j.rule);
      if (!RULES.includes(rule)) bad(`action.judge.rule '${rule}' is not implemented in this build - refused, not skipped`);
      for (const key of ['stalledAfterS', 'goneAfterS']) {
        if (j[key] !== undefined && !(Number.isFinite(Number(j[key])) && Number(j[key]) > 0)) bad(`action.judge.${key} must be a positive number of seconds`);
      }
      if (Number(j.goneAfterS ?? 60) < Number(j.stalledAfterS ?? 15)) bad('action.judge.goneAfterS must not be shorter than stalledAfterS');
      for (const key of ['observe', 'publish']) {
        if (j[key] !== undefined && !/^https?:\/\//.test(String(j[key]))) bad(`action.judge.${key} must be an http(s) URL`);
      }
    }
  }
  if (entry.kind === 'nag' && !entry.title) bad('a nag entry needs a title to show a person');
  // a repair is only ever a declared kind: an entry that cannot say HOW is escalated, not improvised at
  if (entry.fix) {
    const fx = entry.fix;
    if (typeof fx !== 'object') bad('fix must be an object');
    if (!fx.http && !fx.pw && !fx.agent && !fx.task) bad('fix must declare http, pw, agent or task');
    if (fx.pw && !fx.pw.processId && !fx.pw.name) bad('fix.pw needs processId or name');
    if (fx.agent && (!fx.agent.node || !fx.agent.cmd)) bad('fix.agent needs node and cmd');
    if (fx.task && !fx.task.name) bad('fix.task needs a task name');
  }
  return { ...entry, lease_s: Math.max(5, Math.min(3600, Number(entry.lease_s) || 120)) };
}

function intervalMs(spec) {
  const m = /^(\d+)([smh])$/.exec(String(spec));
  if (!m) return null;
  const n = Number(m[1]);
  return n * (m[2] === 's' ? 1000 : m[2] === 'm' ? 60000 : 3600000);
}

// ---------------------------------------------------------------- receipts

function receiptPath(id) { return path.join(RECEIPTS, `${id}.jsonl`); }

function appendReceipt(receipt) {
  const file = receiptPath(receipt.id);
  fs.appendFileSync(file, JSON.stringify(receipt) + '\n');
  // A fast entry writes a receipt every few seconds, so the record needs a bound. The tail IS the memory (the next
  // beat reads the last line), so trimming keeps the newest runs and drops history nobody will ask about.
  try {
    if (fs.statSync(file).size > 2 * 1024 * 1024) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      fs.writeFileSync(file, lines.slice(-1000).join('\n') + '\n');
    }
  } catch { /* trimming is housekeeping - failing to trim must never fail a run */ }
}

function lastReceipt(id) {
  try {
    const lines = fs.readFileSync(receiptPath(id), 'utf8').trim().split('\n');
    return lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  } catch { return null; }
}

function readClock() { return readJson(CLOCK, {}); }
function writeClock(clock) { fs.writeFileSync(CLOCK, JSON.stringify(clock, null, 2)); }

// ---------------------------------------------------------------- actions

/** An entry runs under a lease. Overrun is cancelled and recorded as a failure, never left hanging. */
async function withLease(entry, fn) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), entry.lease_s * 1000);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** The one door that owns a transport. Phoenix names the sender; TellMom decides whether a person hears it. */
async function tellMom(payload, signal) {
  const res = await fetch(`${TELLMOM}/api/tell`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return `tellmom ${res.status}`;
}

async function runCode(entry, signal) {
  const action = entry.action || {};
  if (action.judge) {
    // A JUDGEMENT ABOUT THE LAN IS A LAN FACT, so it belongs on the LAN book. Registered on a node book it is refused
    // and told where to go, rather than quietly deciding about nine machines from one node's schedule.
    if (SCOPE !== 'lan') {
      return { outcome: 'refused', detail: { scope: SCOPE, wanted: 'lan' }, error: 'a judge belongs on the LAN book (:8149) - this is a node cycle' };
    }
    return runJudge(entry, lastReceipt(entry.id), { tell: (payload) => tellMom(payload, signal) });
  }
  if (action.tell) {
    // A declared TELL: the entry says what to say, Tell Mom decides whether the operator hears it. Phoenix holds no
    // transport and no token — it sends the sender's name and lets the policy door do the throttling.
    const started = Date.now();
    const payload = {
      severity: action.tell.severity || 'note',
      subject: action.tell.subject || entry.title || entry.id,
      body: action.tell.body || `raised by ${entry.owner} (${entry.id})`,
      wants: action.tell.wants || null,
      dedupeKey: action.tell.dedupeKey || `phoenix:${entry.id}`,
      by: action.tell.by || entry.owner || 'phoenix',
      ...(Array.isArray(action.tell.channels) ? { channels: action.tell.channels } : {}),
    };
    const res = await fetch(`${TELLMOM}/api/tell`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.text();
    const detail = { tell: TELLMOM, status: res.status, ms: Date.now() - started, subject: payload.subject };
    try {
      const parsed = JSON.parse(body);
      detail.deduped = parsed.deduped ?? null;
      if (parsed.record?.delivered) detail.delivered = parsed.record.delivered.map((d) => `${d.channel}:${d.ok ? 'ok' : 'fail'}`);
    } catch { /* a non-JSON answer is still an answer */ }
    // 403 is a policy refusal, which is a SUCCESSFUL cycle outcome: the door did its job. Transport failure is not.
    if (res.status === 403) return { outcome: 'ok', detail: { ...detail, refused: 'sender not permitted' } };
    if (!res.ok) return { outcome: 'failed', detail, error: `tellmom HTTP ${res.status}` };
    return { outcome: 'ok', detail };
  }
  if (action.http) {
    const started = Date.now();
    // The lease is the OUTER bound; a probe needs its own, shorter one. A dead agent that never answers used to eat the
    // whole lease and come back 'cancelled', which reads like a non-event instead of "that door is gone".
    const probeMs = Math.max(1000, Number(action.timeoutMs ?? Math.min(entry.lease_s * 1000, 10000)));
    const probe = new AbortController();
    const onAbort = () => probe.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const probeTimer = setTimeout(() => probe.abort(), probeMs);
    let res;
    try {
      res = await fetch(action.http, {
        signal: probe.signal,
        method: action.method || 'GET',
        // A chunk that STARTS something cannot be a bare GET: ProcessWrapper launches through POST with a JSON body.
        // `body` is what makes "start Scheduler" expressible as an entry instead of a line in a launcher's table.
        ...(action.body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(action.body) } : {}),
      });
    } catch (error) {
      const timedOut = probe.signal.aborted && !(signal && signal.aborted);
      return {
        outcome: 'failed',
        detail: { url: action.http, ms: Date.now() - started, timeoutMs: probeMs },
        error: `${timedOut ? 'NO ANSWER' : 'unreachable'} within ${probeMs} ms: ${error.message}`,
      };
    } finally {
      clearTimeout(probeTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    const body = await res.text();
    const detail = { url: action.http, status: res.status, ms: Date.now() - started, bytes: body.length };
    if (!res.ok) return { outcome: 'failed', detail, error: `HTTP ${res.status}` };

    // 'Does the billboard need updating' is the normal case: the cycle looks, compares, and only moves bytes when
    // the answer changed. Hash in, hash out - no diffing HTML, no rewriting State every ten minutes for nothing.
    if (action.ifChanged) {
      const digest = createHash('sha256').update(body).digest('hex');
      const hashes = readJson(HASHES, {});
      const before = hashes[entry.id];
      detail.changed = before !== digest;
      detail.digest = digest.slice(0, 12);
      if (!detail.changed) return { outcome: 'ok', detail: { ...detail, note: 'unchanged - nothing published' } };
      hashes[entry.id] = digest;
      if (action.publish) {
        const target = await fetch(action.publish, {
          method: 'POST',
          signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: entry.id, at: nowIso(), source: action.http, payload: JSON.parse(body) }),
        });
        detail.published = target.status;
        if (!target.ok) {
          delete hashes[entry.id];            // do not remember a publish that did not happen
          writeJson(HASHES, hashes);
          return { outcome: 'failed', detail, error: `publish HTTP ${target.status}` };
        }
      }
      writeJson(HASHES, hashes);
      return { outcome: 'ok', detail };
    }

    return { outcome: 'ok', detail };
  }
  if (action.block) {
    // V2.1 — A BLOCK OF CODE RUNS IN PROCESS. action.block is a function body; the engine wraps it in an AsyncFunction
    // (require, fetch, log in scope) and awaits what it returns. A block that returns {ok:false} is a failed run like
    // any other, and its error reaches State through the usual receipt path.
    const started = Date.now();
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const fn = new AsyncFunction('require', 'fetch', 'log', `${action.block}\n//# sourceURL=phoenix-block-${entry.id}.js`);
      const result = await fn(phoenixRequire, fetch, (line) => log(`[block ${entry.id}] ${String(line).slice(0, 300)}`));
      const badResult = result && typeof result === 'object' && result.ok === false;
      const detail = { kind: 'block', ms: Date.now() - started, result: result ?? null };
      if (badResult) {
        return { outcome: 'failed', detail, error: result.error || `block reported ok:false (${result.completed ?? '?'}/${result.total ?? '?'} steps)` };
      }
      return { outcome: 'ok', detail };
    } catch (error) {
      return { outcome: 'failed', detail: { kind: 'block', ms: Date.now() - started }, error: `${error.name || 'Error'}: ${error.message}` };
    }
  }
  // action.func is resolved by the owner's module in a later revision; refusing is better than pretending.
  return { outcome: 'skipped', detail: { reason: 'action.func is not loadable in this build - register action.http' } };
}

async function runNag(entry) {
  // A nag is a ToT node, not a message. If the DAG is unreachable the nag is recorded as failed, never as delivered.
  const tot = (entry.totUrl || process.env.PHOENIX_TOT || 'http://127.0.0.1:8135').replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${tot}/api/thoughts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        title: entry.title,
        intent: entry.intent || `Phoenix nag from ${entry.owner}`,
        state: 'open',
        tags: ['nag', entry.owner],
        next: entry.next || [],
      }),
    });
    clearTimeout(timer);
    return { outcome: res.ok ? 'ok' : 'failed', detail: { tot, status: res.status } };
  } catch (error) {
    clearTimeout(timer);
    return { outcome: 'failed', detail: { tot }, error: error.message };
  }
}

// ---------------------------------------------------------------- cycle

let lastBeat = null;
let lastBeatAt = null;
let beatCount = 0;
// ONE ENTRY AT A TIME, whether it was clicked or due. A manual run is a lease on the same door: while it holds, a
// second click and a timer beat are both refused with the reason, so two copies of one check cannot race.
let manualRun = null;
let lastManual = null;
// A child is GOVERNED, not independent. The last tick this node received from a parent is the fact that suppresses its
// own timer: two schedules on one node is two timelines, and the LAN's beat is the one that counts.
let lastGovernedAt = null;
let lastGovernedBy = null;
let lastGovernedBeatId = null;

/** A beat id is what lets two receipts be recognised as the same beat across two processes. */
function newBeatId() { return `${REF}-${beatCount + 1}-${Date.now().toString(36)}`; }

/** Governed recently enough that our own timer would be a second timeline (two intervals is the grace). */
function governedRecently() {
  return Boolean(lastGovernedAt) && Date.now() - lastGovernedAt < 2 * EVERY_MIN * 60000;
}
// A shutdown abort is the ONE cancellation that must not be repaired: the cycle was told to stop, nothing is broken.
let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(sig, () => { shuttingDown = true; setTimeout(() => process.exit(0), 300).unref(); });
}

function due(entry, clock, nowMs) {
  const trigger = entry.trigger || {};
  if (trigger.on) return false;                     // events are pushed, not polled
  if (trigger.boot) return false;                   // boot chunks run at door start, never on the timer
  const every = intervalMs(trigger.every);
  if (!every) return false;
  const last = clock[entry.id] ? Date.parse(clock[entry.id]) : 0;
  return nowMs - last >= every;
}

/**
 * A repair is a DECLARED action, never a guess. An entry that can be fixed says how, and only four kinds are honoured:
 * an HTTP call, a ProcessWrapper restart, a scheduled task, or a command through the Access agent. Anything else is
 * refused - a Phoenix that invents shell commands is a second operator, and that is not what it is for.
 */
async function runFix(entry, failed) {
  const fix = entry.fix || {};
  const why = failed?.error || failed?.outcome || 'unknown';
  if (fix.http) {
    const r = await fetch(fix.http, {
      method: fix.method || 'POST',
      headers: { 'content-type': 'application/json' },
      body: fix.body ? JSON.stringify(fix.body) : undefined,
      signal: AbortSignal.timeout(Math.max(1000, Number(fix.timeoutMs ?? 8000))),
    });
    const text = await r.text().catch(() => '');
    return { kind: 'http', ok: r.ok, status: r.status, body: text.slice(0, 300), because: why };
  }
  if (fix.pw) {
    const base = fix.pw.url || 'http://127.0.0.1:8125';
    let id = fix.pw.processId;
    if (!id && fix.pw.name) {
      const listRes = await fetch(`${base}/api/processes`, { signal: AbortSignal.timeout(4000) });
      const body = await listRes.json().catch(() => ({}));
      const rows = Array.isArray(body) ? body : body.processes || [];
      const row = rows.find((x) => x.name === fix.pw.name && ['running', 'failed'].includes(x.life));
      if (!row) return { kind: 'pw', ok: false, error: `no row named ${fix.pw.name}`, because: why };
      id = row.id;
    }
    if (!id) throw new Error('fix.pw needs processId or name');
    const r = await fetch(`${base}/api/processes/${id}/restart`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: true }),
      signal: AbortSignal.timeout(Math.max(2000, Number(fix.timeoutMs ?? 15000))),
    });
    return { kind: 'pw', ok: r.ok, status: r.status, processId: id, because: why };
  }
  if (fix.agent) {
    const { node, cmd } = fix.agent;
    if (!node || !cmd) throw new Error('fix.agent needs node and cmd');
    const r = await fetch('http://127.0.0.1:8143/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ node, cmd, timeoutSec: Number(fix.timeoutSec ?? 60) }),
      signal: AbortSignal.timeout(Math.max(5000, Number(fix.timeoutMs ?? 90000))),
    });
    const body = await r.json().catch(() => ({}));
    return { kind: 'agent', ok: r.ok && body.ok !== false, node, exitCode: body.exitCode ?? null, because: why };
  }
  if (fix.task) {
    const { name, node } = fix.task;
    if (!name) throw new Error('fix.task needs name');
    if (!node) return { kind: 'task', ok: false, error: 'a task fix must name the node it runs on', because: why };
    const r = await fetch('http://127.0.0.1:8143/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ node, cmd: `schtasks /run /tn "${name}"`, timeoutSec: 60 }),
      signal: AbortSignal.timeout(90000),
    });
    const body = await r.json().catch(() => ({}));
    return { kind: 'task', ok: r.ok && body.ok !== false, node, name, because: why };
  }
  return { kind: 'none', ok: false, error: 'fix declared with no known kind (http|pw|agent|task)', because: why };
}

/**
 * V2.1 — test an entry's declared condition (entry.if) BEFORE its action (train bfcc8f9f: the beat decides WHETHER as
 * well as WHEN). Accepted shapes:
 *   if: true | false                                              a literal flag
 *   if: { manifest: 'node.json', field: 'lan', equals: true }     a manifest beside the data dir (DATA/..)
 *   if: { state: 'node.123.lan', field: 'lan', equals: true }     a State entry pulled from STATE_URL
 * `equals` defaults to true. Unreadable = false (skipped with the reason), never a silent run.
 */
async function testEntryIf(entry) {
  const c = entry.if;
  if (c === undefined || c === null) return { run: true };
  if (typeof c === 'boolean') return { run: c, why: `if: ${c}` };
  if (typeof c !== 'object') return { run: false, why: `if: unusable condition (${typeof c})` };
  let label = '';
  try {
    let content;
    if (typeof c.state === 'string') {
      label = c.state;
      if (!STATE_URL) throw new Error('this engine has no STATE_URL');
      const j = await (await fetch(`${STATE_URL}/api/state/pull?name=${encodeURIComponent(c.state)}`, { signal: AbortSignal.timeout(3000) })).json();
      if (!j || j.ok === false) throw new Error('no such state');
      content = j.content !== undefined ? j.content : j;
    } else if (typeof c.manifest === 'string' || typeof c.file === 'string') {
      label = String(c.manifest || c.file);
      const file = typeof c.file === 'string' ? c.file : path.resolve(DATA, '..', c.manifest);
      content = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else {
      throw new Error('condition names no state or manifest');
    }
    const value = c.field ? (content ? content[c.field] : undefined) : content;
    const expected = c.equals !== undefined ? c.equals : true;
    return { run: value === expected, why: `if: ${label}${c.field ? '.' + c.field : ''} = ${JSON.stringify(value)} (needs ${JSON.stringify(expected)})` };
  } catch (e) {
    return { run: false, why: `if: could not read ${label || 'condition'}: ${e.message}` };
  }
}

async function runEntry(entry) {
  const started = nowIso();
  const t0 = Date.now();
  // V2.1 — THE "IF TRUE" FLAG: a false (or unreadable) condition is a 'skipped' receipt, never a run.
  const gate = await testEntryIf(entry);
  if (!gate.run) {
    const receipt = {
      id: entry.id, owner: entry.owner, kind: entry.kind, scope: SCOPE, runs: runsOf(entry),
      started, ended: nowIso(), ms: Date.now() - t0, outcome: 'skipped',
      detail: { kind: 'if', why: gate.why }, error: null,
    };
    appendReceipt(receipt);
    return receipt;
  }
  let result;
  try {
    result = entry.kind === 'nag'
      ? await runNag(entry)
      : await withLease(entry, (signal) => runCode(entry, signal));
  } catch (error) {
    result = { outcome: error.name === 'AbortError' ? 'cancelled' : 'failed', error: error.message };
  }

  // --- the standard repair rung -------------------------------------------------------------------------------
  // A wrapper that fails publishes WHY (a fixed error code) and WHAT WOULD FIX IT (`fix`). Phoenix may only do what
  // the entry declares: no guessing, no invented commands. One repair attempt per beat, then re-check. A check that
  // comes back healthy after the repair is `repaired` - it happened, it is not a page. A check that fails again keeps
  // its `failed` outcome, and the repair trail travels with it so the alert says what was already tried.
  // 'cancelled' means the check overran its lease - the thing it watches did not answer in time. That is exactly the
  // case a repair is for, so it is repairable like any failure; only a shutdown abort is left alone.
  if (result.outcome !== 'ok' && entry.fix && !shuttingDown) {
    const fixStarted = nowIso();
    let fixResult;
    try {
      fixResult = await runFix(entry, result);
    } catch (error) {
      fixResult = { ok: false, error: error.message };
    }
    const before = result.outcome;
    await new Promise((r) => setTimeout(r, Math.max(0, Number(entry.fix.waitMs ?? 4000))));
    let after;
    try {
      after = entry.kind === 'nag'
        ? await runNag(entry)
        : await withLease(entry, (signal) => runCode(entry, signal));
    } catch (error) {
      after = { outcome: 'failed', error: error.message };
    }
    result = {
      ...(after.outcome === 'ok' ? after : result),
      outcome: after.outcome === 'ok' ? 'repaired' : result.outcome,
      detail: {
        ...(after.detail || result.detail || {}),
        repair: { before, fix: fixResult, after: after.outcome, fixedAt: fixStarted, error: after.error ?? null },
      },
    };
  }

  const receipt = {
    id: entry.id,
    owner: entry.owner,
    kind: entry.kind,
    // which cycle ran this: a receipt read next week must not need the port it was fetched from
    scope: SCOPE,
    runs: runsOf(entry),
    started,
    ended: nowIso(),
    ms: Date.now() - t0,
    outcome: result.outcome,
    detail: result.detail,
    error: result.error,
  };
  appendReceipt(receipt);
  return receipt;
}

/**
 * A cycle that fails an entry is a thing that HAPPENED, so it is told ONCE — through Tell Mom, with Phoenix as the
 * declared sender. Operator rule (2026-12-14): "broadcasting errors once is fine ... every ten minutes is insane."
 * The engine keeps its own memory of the last failure signature (persisted per book) and stays quiet while the same
 * failure repeats; a changed failure or a fresh one after recovery is told again. TellMom's 15-minute window is not
 * the mechanism — its dedupeKey would let a 10-minute beat through every 20 minutes forever. Nothing here may throw:
 * a Tell Mom outage must not turn into a failed beat.
 */
function failureSignature(receipts) {
  return receipts
    .filter((r) => ['failed', 'refused', 'cancelled'].includes(r.outcome))
    .map((r) => `${r.id}=${r.outcome}${r.error ? `:${r.error}` : ''}`)
    .sort()
    .join('|');
}
function readToldFailures() {
  try { return readJson(TOLD_FAILURES, { sig: null, at: null }) || { sig: null, at: null }; } catch { return { sig: null, at: null }; }
}
function writeToldFailures(obj) {
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(TOLD_FAILURES, JSON.stringify(obj, null, 2)); } catch { /* memory is best effort */ }
}

async function tellOnFailure(receipts) {
  const bad = receipts.filter((r) => ['failed', 'refused', 'cancelled'].includes(r.outcome));
  // 'repaired' is deliberately absent: an entry Phoenix fixed this beat already told the story in its receipt.
  if (!bad.length) {
    const prev = readToldFailures();
    if (prev && prev.sig) writeToldFailures({ sig: null, at: nowIso() });   // recovered -> the next failure tells again
    return null;
  }
  const sig = failureSignature(receipts);
  const prev = readToldFailures();
  if (prev && prev.sig === sig) {
    return { ok: true, skipped: 'repeat', deduped: 'same failure already told' };
  }
  const lines = bad.map((r) => `${r.id}=${r.outcome}${r.error ? ` (${r.error})` : ''}`);
  const sigKey = createHash('sha256').update(sig).digest('hex').slice(0, 8);
  const payload = {
    severity: 'warn',
    subject: `Phoenix upkeep failed: ${bad.length} ${bad.length === 1 ? 'entry' : 'entries'}`,
    body: lines.join('\n'),
    wants: 'a look at the receipts on :8146',
    // a CHANGED failure is a new fact and must not be muted by the previous one's 15-minute window
    dedupeKey: `phoenix.upkeep.failed.${sigKey}`,
    by: 'phoenix',
  };
  try {
    const res = await fetch(`${TELLMOM}/api/tell`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    if (res.status < 400) writeToldFailures({ sig, at: nowIso(), key: sigKey });
    return { ok: res.status < 400, status: res.status, deduped: body?.deduped ?? null };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

// ---------------------------------------------------------------- publish to the tier above

async function publishState(beat) {
  // ONE CLOCK. A child does not publish a beat of its own: the parent's cycle is the schedule, and a node that also
  // ticks would give Echidna two timelines to reconcile. The child's receipts stay local; its clock comes from above.
  if (!STATE_URL) return;
  const target = STATE_URL;
  const put = async (name, content) => {
    const r = await fetch(`${target}/api/state/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, content }),
      signal: AbortSignal.timeout(1500),
    });
    if (!r.ok) throw new Error(`${name} -> HTTP ${r.status}`);
  };
  const entries = loadRegistry();
  // V2.1 NAMING RULE (operator 2026-12-17): each module gives its OWN entry name — descriptive, not a generic word.
  // Phoenix node-scope publishes Phoenix.cycle / Phoenix.entry.<id>; the LAN instance publishes PhoenixLan.cycle /
  // PhoenixLan.entry.<id> / PhoenixLan.tick.<ref>; the reflection the LAN writes into a child's state is Phoenix.parent.
  const isLan = SCOPE === 'lan';
  const cycleName = isLan ? 'PhoenixLan.cycle' : 'Phoenix.cycle';
  const facts = {
    tier: isLan ? 'lan' : 'node', role: isLan ? 'root' : 'child', ref: isLan ? 'lan-1' : REF,
    at: beat.at, port: PORT, everyMin: EVERY_MIN, beat: beatCount,
    beatId: beat.beatId ?? null,
    // governed: the beat this node was given, and who gave it - so "one clock" is visible in the state, not inferred
    governor: beat.governor ?? null,
    paused,
    pausedAt: pauseState.at,
    pausedBy: pauseState.by,
    entries: entries.length, ran: beat.ran, reason: beat.reason,
    // repaired is its own outcome: something broke and Phoenix fixed it - that is not a failure, and it is not silence
    failed: (beat.receipts || []).filter((r) => !['ok', 'repaired'].includes(r.outcome)).length,
    repaired: (beat.receipts || []).filter((r) => r.outcome === 'repaired').length,
    nextAt: paused ? null : new Date(Date.now() + Math.max(0, EVERY_MIN * 60000 - (lastBeatAt ? Date.now() - lastBeatAt : 0))).toISOString(),
    source: 'Phoenix',
  };
  // the LAN receipt carries the governed call: which children answered, which were absent, and on which beat they ran
  if (beat.peers) facts.peers = beat.peers;
  const jobs = [put(cycleName, facts)];
  for (const r of beat.receipts || []) {
    jobs.push(put(isLan ? `PhoenixLan.entry.${r.id}` : `Phoenix.entry.${r.id}`, {
      at: r.ended || r.started || beat.at, outcome: r.outcome,
      ms: r.ms ?? null, error: r.error ?? null, http: r.http ?? null,
    }));
  }
  try { await Promise.all(jobs); } catch (e) { log(`state publish failed: ${e.message}`); }
  await publishReflection(facts);
}

/**
 * The root's reflection, written into every node's OWN state: same beat, same nextAt, the parent named.
 * A node that is off the wire is skipped in silence - the point of the write is the beat, not a page about a write.
 */
async function publishReflection(facts) {
  let peers = [];
  try {
    const r = await fetch(`${MIRROR}/api/lan.json`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    peers = (j.nodes || []).filter((n) => n && n.ref && n.ip).map((n) => ({ ref: n.ref, ip: n.ip }));
  } catch (e) {
    return log(`reflection: no peer list (${e.message}) - nodes keep the last beat they were given`);
  }
  const results = await Promise.all(peers.map(async (p) => {
    try {
      const r = await fetch(`http://${p.ip}:${NODE_STATE_PORT}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Phoenix.parent', content: {
          tier: 'node', role: 'child', ref: p.ref, governed: true, parent: STATE_URL, source: 'PhoenixLan',
          beat: facts.beat, everyMin: facts.everyMin, nextAt: facts.nextAt, at: facts.at,
          ran: facts.ran, failed: facts.failed, repaired: facts.repaired,
        } }),
        signal: AbortSignal.timeout(1500),
      });
      return { ref: p.ref, ok: r.ok, status: r.status };
    } catch (e) { return { ref: p.ref, ok: false, error: e.message }; }
  }));
  const bad = results.filter((x) => !x.ok);
  if (bad.length) log(`reflection: ${results.length - bad.length}/${results.length} written, missed ${bad.map((b) => b.ref).join(',')}`);
}

/**
 * THE LAN'S ONE CALL PER CHILD. The root does not just write a beat's facts into a child's state (that is a note about
 * a clock); it calls the child's /api/tick with its own beat id, so the child RUNS on the LAN's schedule and the two
 * receipts can be matched. A child that does not answer is a typed absence with the reason - never a zero, and never
 * silence, because a fleet beat with eleven silent rows reads as eleven healthy nodes.
 */
async function tickPeers(beat) {
  let peers = [];
  try {
    const r = await fetch(`${MIRROR}/api/lan.json`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    // THE HOST NODE IS A CHILD TOO. Both tiers read the same node.json, so filtering by ref would leave this box's own
    // cycle ungoverned. Only a root ever reaches here (STATE_URL is what makes a tier), and its port is not the node
    // door's, so every visible node is a legitimate call target.
    peers = (j.nodes || []).filter((n) => n && n.ref && n.ip).map((n) => ({ ref: n.ref, ip: n.ip }));
  } catch (e) {
    beat.peers = { beatId: beat.beatId, at: beat.at, called: 0, answered: 0, sameBeat: 0, rows: [],
      error: `no peer list from Mirror ${MIRROR}: ${e.message}` };
    log(`tick ${beat.beatId}: no peer list (${e.message}) - the LAN beat ran, the fleet call did not`);
    return;
  }
  const results = await Promise.all(peers.map(async (p) => {
    const t0 = Date.now();
    try {
      const r = await fetch(`http://${p.ip}:${NODE_PHOENIX_PORT}/api/tick`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'lan', beatId: beat.beatId, governor: REF }),
        signal: AbortSignal.timeout(TICK_TIMEOUT_MS),
      });
      const body = await r.json().catch(() => null);
      const row = {
        ref: p.ref, ip: p.ip, ok: r.ok && body?.ok === true, status: r.status,
        beatId: body?.result?.beatId ?? null, beat: body?.result?.beat ?? null,
        ran: (body?.result?.ran || []).length, ms: Date.now() - t0,
      };
      if (!row.ok) { row.error = body?.error || `HTTP ${r.status}`; row.absent = 'refused'; }
      else if (row.beatId !== beat.beatId) { row.ok = false; row.absent = 'answered-a-different-beat'; }
      return row;
    } catch (e) {
      return { ref: p.ref, ip: p.ip, ok: false, ms: Date.now() - t0,
        error: e.name === 'TimeoutError' ? `no answer within ${TICK_TIMEOUT_MS} ms` : e.message, absent: 'unreachable' };
    }
  }));
  const answered = results.filter((x) => x.ok);
  beat.peers = {
    beatId: beat.beatId, at: beat.at,
    called: results.length, answered: answered.length, sameBeat: answered.length,
    absent: results.filter((x) => !x.ok).map((x) => ({ ref: x.ref, why: x.absent || 'failed', error: x.error || null })),
    rows: results,
  };
  log(`tick ${beat.beatId}: ${answered.length}/${results.length} answered`
    + (beat.peers.absent.length ? ` · absent: ${beat.peers.absent.map((a) => a.ref).join(',')}` : ''));
  // one key per node: this node's half of the receipt, readable from the LAN state without opening PhoenixLan.cycle
  for (const row of results) {
    try {
      await fetch(`${STATE_URL}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `PhoenixLan.tick.${row.ref}`, content: { ...row, governor: REF, parentBeatId: beat.beatId } }),
        signal: AbortSignal.timeout(1500),
      });
    } catch { /* the beat receipt in PhoenixLan.cycle already carries every row; this is the per-node copy */ }
  }
}

/**
 * THE FAST LANE. `every: "15s"` used to be a quiet lie: `due()` honoured the interval, but the only caller was the
 * minutely beat, so a sub-minute row ran once a minute and its SECONDS thresholds (stalledAfterS / goneAfterS) meant
 * nothing. A row that declares an interval shorter than the book's own beat now keeps its OWN timer — one per such row,
 * armed from the registry and re-armed when the registry changes. The ceiling is the number of sub-minute rows in the
 * book: a fixed table, not a pool.
 */
const fastIds = new Set();

async function beat(reason = 'timer', opts = {}) {
  // A click and a beat never race: while a manual run holds the door, the beat stands down and says so.
  if (manualRun) {
    log(`beat (${reason}) skipped: manual run of ${manualRun.id} holds the door since ${manualRun.startedAt}`);
    return { skipped: true, because: `manual run of ${manualRun.id} in flight`, ran: 0, receipts: [] };
  }
  // PAUSED MEANS OFF THE CLOCK, NOT OFF THE DOOR. Boot chunks already ran; every tick, fast-lane judge and failure tell
  // stands down until the operator resumes. Manual /api/run stays available as the explicit override.
  if (paused) {
    log(`beat (${reason}) skipped: cycle paused by ${pauseState.by || 'operator'} at ${pauseState.at || 'unknown'}`);
    return { skipped: true, because: 'paused', paused: true, ran: 0, receipts: [] };
  }
  // A governed beat carries the PARENT's id, so the child's receipt and the LAN's receipt name the same beat. Only a
  // self-started beat mints a new one.
  const beatId = opts.beatId || newBeatId();
  const governor = opts.governor || null;
  const entries = loadRegistry().filter((e) => e.enabled !== false);
  const clock = readClock();
  const now = Date.now();
  const ran = [];
  for (const entry of entries) {
    let clean;
    try { clean = validate(entry); } catch (error) {
      const receipt = { id: entry && entry.id ? entry.id : 'unknown', outcome: 'refused', error: error.message, started: nowIso(), ended: nowIso() };
      if (entry && entry.id) appendReceipt(receipt);
      ran.push(receipt);
      continue;
    }
    if (!due(clean, clock, now)) continue;
    // its own timer owns it; running it here too would double-fire every sub-minute row
    if (fastIds.has(clean.id)) continue;
    const receipt = await runEntry(clean);
    clock[clean.id] = receipt.ended;
    writeClock(clock);
    ran.push(receipt);
  }
  lastBeat = { at: nowIso(), reason, beatId, governor, beat: beatCount + 1, entries: entries.length, ran: ran.length, receipts: ran };
  lastBeatAt = Date.now();
  beatCount += 1;
  if (ran.length) log(`beat ${beatCount} ${beatId}: ${ran.map((r) => `${r.id}=${r.outcome}`).join(' ')}`);
  // Only a beat that actually ran something has something to say; an idle beat stays silent. A beat whose rows all
  // PASSED still calls tellOnFailure: that is the recovery edge — it clears the remembered failure signature so a
  // fresh failure later is told again instead of being mistaken for the repeat of an old one.
  if (ran.length) {
    lastBeat.told = await tellOnFailure(ran);
    if (lastBeat.told) log(`beat ${beatCount}: told the operator (${lastBeat.told.ok ? 'sent' : 'not sent'}${lastBeat.told.deduped ? `, ${lastBeat.told.deduped}` : ''})`);
  }
  // THE ROOT GOVERNS THE CHILDREN'S CLOCK: call each visible node once, before publishing, so the LAN receipt carries
  // the answered/absent rows in the same beat it just ran.
  if (STATE_URL) await tickPeers(lastBeat);
  await publishState(lastBeat);
  return lastBeat;
}

/**
 * THE BOOT SEQUENCE, AS DATA. A boot chunk is one labelled step of what a node does when it starts: "start Scheduler",
 * "start the Store", "publish the node's identity". It runs once, at door start, in ascending `order`, before the first
 * beat - so the start sequence can be read, reviewed and one day replaced chunk by chunk instead of living inside a
 * launcher's JavaScript array. A chunk that fails is a receipt like any other, and its declared fix is honoured.
 */
let lastBoot = null;
// The startup beat waits on this, so no check can run before the chunk that starts the thing it checks.
let bootReady = Promise.resolve();

async function bootPass() {
  const chunks = loadRegistry()
    .filter((e) => e.enabled !== false && e.trigger && e.trigger.boot === true)
    .sort((a, b) => (Number(a.order ?? 100) - Number(b.order ?? 100)) || String(a.id).localeCompare(String(b.id)));
  const bootId = `${REF}-boot-${Date.now().toString(36)}`;
  if (!chunks.length) {
    lastBoot = { at: nowIso(), bootId, chunks: 0, ran: 0, receipts: [] };
    return lastBoot;
  }
  const ran = [];
  for (const raw of chunks) {
    let clean;
    try { clean = validate(raw); } catch (error) {
      const receipt = { id: raw && raw.id ? raw.id : 'unknown', outcome: 'refused', error: error.message, started: nowIso(), ended: nowIso() };
      if (raw && raw.id) appendReceipt(receipt);
      ran.push(receipt);
      continue;
    }
    log(`boot chunk ${clean.order ?? 100}: ${clean.id} - ${clean.title || '(no title)'}`);
    ran.push(await runEntry(clean));
  }
  lastBoot = { at: nowIso(), bootId, chunks: chunks.length, ran: ran.length, receipts: ran };
  log(`boot ${bootId}: ${ran.map((r) => `${r.id}=${r.outcome}`).join(' ')}`);
  // Published like a beat, so State carries the boot as lan.entry.* / node.<ref>.entry.* rather than as a log line.
  try {
    await publishState({ at: lastBoot.at, reason: 'boot', beatId: bootId, governor: null, beat: beatCount, entries: chunks.length, ran: ran.length, receipts: ran });
  } catch (e) { log(`boot publish failed: ${e.message}`); }
  if (ran.some((r) => ['failed', 'refused', 'cancelled'].includes(r.outcome))) {
    lastBoot.told = await tellOnFailure(ran);
  }
  return lastBoot;
}

// ---------------------------------------------------------------- door

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, null, 2));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 200000) req.destroy(); });
    req.on('end', () => resolve(raw));
  });
}

/**
 * BOOT or TIC — the operator's two words, and the only two kinds of entry there are.
 *   BOOT  runs ONCE, when the door starts, in `order`. It is a labelled step of the start sequence.
 *   TIC   runs on the beat: when its `every` interval (or `on` event) arrives.
 * The distinction is derived from the trigger, never stored twice, so an entry cannot be a boot chunk and a ticker at
 * the same time. 'never' is its own answer: a declaration with no trigger is a decision nobody can act on, and the page
 * must say that rather than leave a blank column.
 */
function runsOf(entry) {
  const t = entry.trigger || {};
  if (t.boot === true) return 'boot';
  if (t.every || t.on) return 'tic';
  return 'never';
}

/** One line of plain English for WHEN an entry runs — the operator reads this, not the trigger object. */
function humanWhen(entry) {
  const t = entry.trigger || {};
  if (t.boot === true) return `at boot${entry.order != null ? ` (step ${entry.order})` : ''}`;
  if (t.on) return `on ${Array.isArray(t.on) ? t.on.join(' / ') : String(t.on)}`;
  if (t.every) return `every ${t.every}`;
  return 'no trigger — never runs on its own';
}

/** What the entry actually touches, short enough for a row: the URL, the nag, the publish target. */
function actionSummary(entry) {
  const a = entry.action || {};
  if (a.http) return `${a.method || 'GET'} ${a.http}`;
  if (a.nag) return `nag: ${String(a.nag).slice(0, 90)}`;
  if (a.publish) return `publish ${String(a.publish).slice(0, 60)}`;
  if (a.block) {
    const m = /(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/.exec(String(a.block));
    const first = String(a.block).trim().split('\n')[0].slice(0, 80);
    return `block: ${m ? m[1] + '()' : first} · ${String(a.block).length} chars of JavaScript`;
  }
  if (entry.kind === 'nag') return 'nag (no action block)';
  const keys = Object.keys(a);
  return keys.length ? keys.join(', ') : '(no action declared)';
}

/** How a failure is allowed to be repaired — named so a click cannot surprise anyone. */
function fixSummary(entry) {
  const fix = entry.fix || null;
  if (!fix) return null;
  if (fix.http) return 'http';
  if (fix.pw) return `pw${fix.pw.name ? `:${fix.pw.name}` : ''}`;
  if (fix.agent) return `agent:${fix.agent.node ?? '?'}`;
  if (fix.task) return `task:${fix.task.name ?? '?'}`;
  return 'declared';
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const p = url.pathname;
  const method = req.method || 'GET';
  try {
    if (p === '/health') {
      const entries = loadRegistry();
      const nextIn = lastBeatAt ? Math.max(0, EVERY_MIN * 60000 - (Date.now() - lastBeatAt)) : 0;
      sendJson(res, 200, {
        ok: true,
        // WHICH CYCLE THIS IS. Both tiers answer /health on this box, so an unlabelled answer is a guess.
        scope: SCOPE,
        scopeLabel: SCOPE_LABEL,
        book: path.relative(MODULE, DATA).replace(/\\/g, '/'),
        everyMin: EVERY_MIN,
        paused,
        pause: pauseState,
        entries: entries.length,
        enabled: entries.filter((e) => e.enabled !== false).length,
        beats: beatCount,
        nextBeatInMs: paused ? null : (lastBeatAt ? nextIn : EVERY_MIN * 60000),
        beatId: lastBeat?.beatId ?? null,
        // who is running this node's clock, and whether our own timer is standing down because of it
        governed: (GOVERNOR || lastGovernedAt) ? {
          declared: GOVERNOR || null,
          mode: GOVERNOR ? 'declared' : 'observed',
          by: lastGovernedBy, at: lastGovernedAt ? new Date(lastGovernedAt).toISOString() : null, beatId: lastGovernedBeatId,
          secondsAgo: lastGovernedAt ? Math.round((Date.now() - lastGovernedAt) / 1000) : null,
          suppressesOwnBeat: GOVERNOR ? true : governedRecently(),
          fallbackAfterMin: GOVERNOR ? GOVERNOR_ABSENT_MIN * EVERY_MIN : null,
          waitedMin: Math.round((Date.now() - STARTED_AT) / 60000),
        } : null,
        lastBeat,
        lastManual,
        boot: lastBoot,
      });
      return;
    }

    // THE PAGE. One tab, one table: every registered entry as a row you can read, and a button that runs that one
    // entry and prints its receipt underneath. A page load is a receipt that the window raised the tab, so the UA is
    // logged - the door otherwise only ever sees polls.
    if ((p === '/' || p === '/index.html') && method === 'GET') {
      log(`[page] GET ${p} ${String(req.headers['user-agent'] || '').slice(0, 80)}`);
      try {
        const html = fs.readFileSync(path.join(MODULE, 'public', 'index.html'), 'utf8');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
      } catch (error) {
        sendJson(res, 500, { ok: false, error: `the page is missing: ${path.join(MODULE, 'public', 'index.html')}` });
      }
      return;
    }

    if (p === '/api/entries' && method === 'GET') {
      // title · what · when · action all travel: /api/entries used to drop title and action, so a page could only ever
      // show an id and the operator's question ("what does this piece of code do?") had no answer on the wire.
      const rows = loadRegistry().map((entry) => ({
        id: entry.id,
        owner: entry.owner,
        title: entry.title || entry.id,
        what: entry.what || entry.title || entry.id,
        kind: entry.kind,
        // BOOT (once, at door start) or TIC (on the beat) — and the tier this row belongs to, on the row itself
        runs: runsOf(entry),
        scope: SCOPE,
        when: humanWhen(entry),
        trigger: entry.trigger,
        if: entry.if ?? null,
        action: actionSummary(entry),
        fix: fixSummary(entry),
        lease_s: entry.lease_s ?? null,
        enabled: entry.enabled !== false,
        last: lastReceipt(entry.id),
      }));
      sendJson(res, 200, {
        ok: true, scope: SCOPE, scopeLabel: SCOPE_LABEL, book: path.relative(MODULE, DATA).replace(/\\/g, '/'),
        paused, pause: pauseState, everyMin: EVERY_MIN,
        count: rows.length, enabled: rows.filter((r) => r.enabled).length, running: manualRun, rows,
      });
      return;
    }

    if (p === '/api/register' && method === 'POST') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const entry = validate(payload);
      const raw = readJson(REGISTRY, { version: 1, entries: [] });
      raw.entries = Array.isArray(raw.entries) ? raw.entries : [];
      const at = raw.entries.findIndex((e) => e.id === entry.id);
      if (at >= 0) raw.entries[at] = entry; else raw.entries.push(entry);
      fs.writeFileSync(REGISTRY, JSON.stringify(raw, null, 2));
      // a sub-minute row arms its own timer the moment it is registered, not at the next restart
      armFastLane();
      sendJson(res, 200, { ok: true, entry, replaced: at >= 0 });
      return;
    }
    // AN ENTRY YOU CANNOT REMOVE IS A DECISION YOU CANNOT REVERSE. Registering was the only verb, so a superseded check
    // lived in the cycle for ever and its failing receipt had to be explained by hand each time it came round.
    if (p === '/api/unregister' && method === 'POST') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const id = String(payload.id || '').trim();
      const raw = readJson(REGISTRY, { version: 1, entries: [] });
      const before = Array.isArray(raw.entries) ? raw.entries.length : 0;
      raw.entries = (raw.entries || []).filter((e) => e.id !== id);
      if (raw.entries.length === before) { sendJson(res, 404, { ok: false, error: `no such entry: ${id}` }); return; }
      fs.writeFileSync(REGISTRY, JSON.stringify(raw, null, 2));
      try { const clock = readJson(CLOCK, {}); delete clock[id]; fs.writeFileSync(CLOCK, JSON.stringify(clock, null, 2)); } catch { /* the clock line dies with the entry or not at all */ }
      sendJson(res, 200, { ok: true, removed: id, entries: raw.entries.length });
      return;
    }
    // TURNING ONE OFF IS NOT DELETING IT: `enabled:false` keeps the entry and its history, and the beat skips it.
    if (p === '/api/enable' && method === 'POST') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const id = String(payload.id || '').trim();
      const raw = readJson(REGISTRY, { version: 1, entries: [] });
      const entry = (raw.entries || []).find((e) => e.id === id);
      if (!entry) { sendJson(res, 404, { ok: false, error: `no such entry: ${id}` }); return; }
      entry.enabled = payload.enabled !== false;
      fs.writeFileSync(REGISTRY, JSON.stringify(raw, null, 2));
      sendJson(res, 200, { ok: true, entry });
      return;
    }

    // PAUSE / RESUME. One operator gate per instance. Boot chunks are intentionally outside it: a paused cycle still
    // starts the doors its boot sequence names, but no `every` row, fast-lane judge or tick-failure tell runs.
    if (p === '/api/pause' && method === 'POST') {
      const payload = JSON.parse((await readBody(req)) || '{}');
      const want = typeof payload.paused === 'boolean' ? payload.paused : !paused;
      const by = String(payload.by || 'operator').slice(0, 60);
      const source = ['user', 'agent', 'process', 'system'].includes(payload.source) ? payload.source : 'agent';
      setPaused(want, by);
      armFastLane();
      log(`cycle ${paused ? 'PAUSED' : 'resumed'} by ${by}`);
      // EVERY CLICKABLE GOES THROUGH EVENT_HANDLER: source 'user' = the page's checkbox (a human), 'agent' = an api call.
      void emitEvent(paused ? 'phoenix.cycle.paused' : 'phoenix.cycle.resumed', { paused, by, scope: SCOPE, at: nowIso() }, source);
      // A pause is a fact the board should see, not a page-only toggle. This is a State write, never a Tell Mom call.
      try {
        if (STATE_URL) {
          await publishState({
            at: nowIso(), reason: paused ? 'paused' : 'resumed', beatId: null, governor: null,
            beat: beatCount, entries: loadRegistry().length, ran: 0, receipts: [],
          });
        }
      } catch (error) { log(`pause publish failed: ${error.message}`); }
      sendJson(res, 200, {
        ok: true, paused, pause: pauseState,
        nextBeatInMs: paused ? null : (lastBeatAt ? Math.max(0, EVERY_MIN * 60000 - (Date.now() - lastBeatAt)) : EVERY_MIN * 60000),
      });
      return;
    }

    // ── RUN ONE ENTRY ────────────────────────────────────────────────────────────────────────────────────────────
    // The operator's sentence: "there should be a list of injections that I can click, and see in simple text what
    // that piece of code does". A click is ONE entry, under its own lease, with its receipt returned inline - never a
    // beat. /api/tick beats the whole cycle, so before this there was literally nothing to click.
    if ((p === '/api/run' || p.startsWith('/api/run/')) && method === 'POST') {
      const rawRunBody = await readBody(req);
      let body = {};
      try { body = rawRunBody ? JSON.parse(rawRunBody) : {}; } catch { body = {}; }
      const runSource = ['user', 'agent', 'process', 'system'].includes(body.source) ? body.source : 'agent';
      const id = p === '/api/run' ? String(body.id || '').trim() : decodeURIComponent(p.slice('/api/run/'.length));
      if (!id) {
        sendJson(res, 400, { ok: false, error: 'name the entry: POST /api/run/<id> or {"id":"<id>"}' });
        return;
      }
      const raw = loadRegistry().find((e) => e.id === id);
      if (!raw) {
        sendJson(res, 404, { ok: false, error: `no such entry: ${id} — GET /api/entries for the list` });
        return;
      }
      if (manualRun) {
        sendJson(res, 409, { ok: false, error: `already running ${manualRun.id} since ${manualRun.startedAt} — one entry at a time` });
        return;
      }
      let entry;
      try {
        entry = validate(raw);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: `this entry is refused: ${error.message}` });
        return;
      }
      manualRun = { id: entry.id, startedAt: nowIso() };
      try {
        const receipt = await runEntry(entry);
        // it really ran, so the timer must not immediately run it again - the clock moves like a beat would move it
        const clock = readClock();
        clock[entry.id] = receipt.ended;
        writeClock(clock);
        lastManual = { id: entry.id, at: receipt.ended, outcome: receipt.outcome, enabled: entry.enabled !== false };
        log(`manual run ${entry.id}: ${receipt.outcome} (${receipt.ms} ms)`);
        void emitEvent('phoenix.entry.run', { id: entry.id, outcome: receipt.outcome, ms: receipt.ms, by: body.by || null, scope: SCOPE }, runSource);
        sendJson(res, 200, {
          ok: true,
          id: entry.id,
          receipt,
          wasEnabled: entry.enabled !== false,
          note: entry.enabled === false ? 'this entry is switched off on the timer; it ran because you asked' : null,
        });
      } finally {
        manualRun = null;
      }
      return;
    }

    // ARE THE CHILDREN ON MY VERSION? One answer for the whole fleet, because the honest alternative is asking eight
    // boxes by hand and comparing strings. Missing build = not on this version (a node that never reported cannot
    // match), and a dirty tree is called out: "same commit" is not the same code if the files on disk differ.
    // ── SESSION CYCLE: the moment an update is safe ────────────────────────────────────────────────────────────────
    // Echidna's context fills turn by turn. When it is near the end of her window, the cycle tells Mom - one tell, one
    // handoff, then she starts a new session - and a fresh session id is the gap an update has been waiting for. Nothing
    // here kills a conversation: it reports, and the gap is observed rather than created.
    if (p === '/api/session/cycle' && (method === 'GET' || method === 'POST')) {
      // a query override exists so the threshold can be exercised without editing env on a live controller
      const qMax = Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('max'));
      const max = qMax > 0 ? qMax : (Number(argOf('context-max', process.env.PHOENIX_CONTEXT_MAX ?? 120000)) || 120000);
      const tellmom = (process.env.PHOENIX_TELLMOM ?? 'http://127.0.0.1:8139').replace(/\/$/, '');
      const SESSIONS = path.join(DATA, 'session.json');
      let mem = {};
      try { mem = JSON.parse(fs.readFileSync(SESSIONS, 'utf8')); } catch { mem = {}; }
      let fact = null;
      try {
        const r = await fetch(`${NODE_STATE_URL}/api/state/pull?name=node.${REF}.session`, { signal: AbortSignal.timeout(2500) });
        const j = await r.json().catch(() => null);
        fact = j?.content ?? null;
      } catch { fact = null; }
      if (!fact) { sendJson(res, 200, { ok: true, state: 'unknown', why: 'she has not published a session yet', max }); return; }

      const tokens = Number(fact.tokens) || 0;
      const sessionId = fact.sessionId || null;
      let state = 'ok', told = null;

      if (mem.askedFor && sessionId && mem.askedFor !== sessionId) {
        // A NEW SESSION: this is the gap. Record it once, so an update can use it instead of inventing a window.
        mem.window = { state: 'open', from: mem.askedFor, to: sessionId, at: new Date().toISOString() };
      }
      if (tokens >= max && sessionId && mem.askedFor !== sessionId) {
        try {
          const r = await fetch(`${tellmom}/api/tell`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              subject: 'Echidna session cycle',
              body: `Her context is at ${tokens.toLocaleString()} tokens (limit ${max.toLocaleString()}). Write the handoff, log out, and start a new session - that gap is the safe moment for a pending update.`,
              severity: 'note', by: 'phoenix', wants: 'handoff', dedupeKey: `session-${sessionId}`,
            }),
            signal: AbortSignal.timeout(4000),
          });
          const j = await r.json().catch(() => ({}));
          told = { status: r.status, delivered: j?.delivered ?? null, deduped: j?.deduped ?? null };
          mem.askedFor = sessionId;
          mem.askedAt = new Date().toISOString();
          mem.window = { state: 'handoff_requested', sessionId, tokens, at: mem.askedAt };
          state = 'handoff_requested';
        } catch (e) { state = 'could_not_tell_mom'; told = { error: e.message }; }
      } else if (tokens >= max) {
        state = 'handoff_already_asked';
      }
      mem.session = { sessionId, tokens, max, at: new Date().toISOString() };
      try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(SESSIONS, JSON.stringify(mem, null, 2)); } catch { }
      try {
        await fetch(`${NODE_STATE_URL}/api/state/register`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: `node.${REF}.session.window`, content: { ...(mem.window || {}), state, tokens, max, sessionId, at: new Date().toISOString() } }),
          signal: AbortSignal.timeout(2000),
        });
      } catch { }
      sendJson(res, 200, { ok: true, state, tokens, max, sessionId, told, window: mem.window || null });
      return;
    }

    // ── VERSION SYNC: match the number, act on the difference, remember the answer ───────────────────────────────────
    // One entry in the cycle calls this. It is NOT a fetch loop: it compares this instance's build against what each
    // managed node last said, remembers that in data/versions.json, and only asks a node again when the memory has aged
    // out or when it has just told that node to update (because then the answer is known to be stale).
    if ((p === '/api/version/sync' && (method === 'GET' || method === 'POST')) || (p === '/api/version/memory' && method === 'GET')) {
      const ttlMin = Number(argOf('version-ttl-min', process.env.PHOENIX_VERSION_TTL_MIN ?? 720)) || 720;
      const retriggerMin = Number(process.env.PHOENIX_VERSION_RETRIGGER_MIN ?? 30) || 30;
      const mem = readVersions();
      const own = BUILD.rev;
      if (p === '/api/version/memory') { sendJson(res, 200, { ok: true, own, ...mem }); return; }

      let peers = [];
      try {
        const j = await (await fetch(`${MIRROR}/api/lan.json`, { signal: AbortSignal.timeout(6000) })).json();
        peers = (j.nodes || []).filter((n) => n && n.ref && n.ip && n.hydra !== false).map((n) => ({ ref: n.ref, ip: n.ip }));
      } catch (e) { sendJson(res, 503, { ok: false, error: `mirror unreachable: ${e.message}`, own }); return; }

      const noAnswerMin = Number(process.env.PHOENIX_VERSION_NOANSWER_MIN ?? 30) || 30;
      const now = Date.now();
      // "nobody answered" is itself an answer worth remembering - otherwise five machines with no door are re-asked every
      // ten minutes for the rest of the year, and a cycle that talks to the void is a cycle nobody trusts.
      const fresh = (row) => {
        if (!row) return false;
        if (row.rev) return row.at && now - Date.parse(row.at) < ttlMin * 60000;
        return row.askedAt && now - Date.parse(row.askedAt) < noAnswerMin * 60000;
      };
      const asked = [], remembered = [], triggered = [], still = [], notes = [], deferred = [];
      mem.nodes = mem.nodes || {};

      for (const peer of peers) {
        const row = mem.nodes[peer.ref];
        if (fresh(row)) { remembered.push({ ref: peer.ref, rev: row.rev, ageMin: Math.round((now - Date.parse(row.at)) / 60000) }); }
        else {
          // ask the node: its own version fact, then its build stamp - two names because they arrive at different times
          let rev = null, err = null, from = null;
          for (const name of [`node.${peer.ref}.version`, `node.${peer.ref}.build`]) {
            try {
              const r = await fetch(`http://${peer.ip}:${NODE_STATE_PORT}/api/state/pull?name=${name}`, { signal: AbortSignal.timeout(2000) });
              const j = await r.json().catch(() => null);
              const c = j?.content ?? null;
              if (c && (c.remote || c.local || c.rev)) { rev = c.remote || c.local || c.rev; from = name; break; }
            } catch (e) { err = e.message; }
          }
          // A NODE MAY NOT KNOW THE NAME THE LAN CALLS IT. xpsw's own identity file was missing, so its Phoenix published
          // node.<hostname>.build while the roster calls the box xpsw. Rather than guess a mapping, ask the box what build
          // entries it has: there is at most one, and it is the truth about that machine.
          if (!rev) {
            try {
              const r = await fetch(`http://${peer.ip}:${NODE_STATE_PORT}/api/state`, { signal: AbortSignal.timeout(3000) });
              const j = await r.json().catch(() => null);
              const names = (j?.entries || []).map((x) => x.path).filter((n) => /^node\..+\.build$/.test(String(n)));
              if (names.length) {
                const r2 = await fetch(`http://${peer.ip}:${NODE_STATE_PORT}/api/state/pull?name=${names[0]}`, { signal: AbortSignal.timeout(2000) });
                const j2 = await r2.json().catch(() => null);
                const c2 = j2?.content ?? null;
                if (c2 && (c2.rev || c2.local)) { rev = c2.rev || c2.local; from = names[0]; }
              }
            } catch (e) { err = err || e.message; }
          }
          mem.nodes[peer.ref] = { rev, from, at: new Date().toISOString(), askedAt: new Date().toISOString(), error: err };
          asked.push({ ref: peer.ref, rev, from, error: err });
        }
        const rev = mem.nodes[peer.ref]?.rev ?? null;
        if (!rev) { still.push({ ref: peer.ref, why: 'no version reported' }); continue; }
        if (rev === own) continue;

        // THE ROOT IS NOT A NODE IT MAINTAINS. Telling itself to pull mid-beat would rewrite the code it is currently
        // running, so a behind root is REPORTED (`self`) and left to the operator: a cycle must never update the thing
        // that is executing it.
        if (peer.ref === REF) { still.push({ ref: peer.ref, rev, why: 'self is behind - update the controller by hand' }); continue; }

        // out of sync: trigger THAT NODE's own update, which is a logged event on its own door, not a push from here
        const last = mem.nodes[peer.ref]?.triggeredAt ? Date.parse(mem.nodes[peer.ref].triggeredAt) : 0;
        if (now - last < retriggerMin * 60000) { still.push({ ref: peer.ref, rev, why: 'triggered recently, waiting' }); continue; }
        try {
          const r = await fetch(`http://${peer.ip}:8126/api/events/trigger`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'version.pull', source: 'process', payload: { asked_by: `phoenix:${own}`, from: rev, to: own } }),
            signal: AbortSignal.timeout(5000),
          });
          const j = await r.json().catch(() => ({}));
          mem.nodes[peer.ref].triggeredAt = new Date().toISOString();
          // a node that is working says so, and waiting is the correct outcome - not a fault to report
          if (r.status === 409 && j?.deferred) {
            mem.nodes[peer.ref].triggerOutcome = `deferred: ${(j.busy || []).join('; ') || 'work in progress'}`;
            deferred.push({ ref: peer.ref, rev, busy: j.busy || [] });
            continue;
          }
          mem.nodes[peer.ref].triggerOutcome = r.ok ? 'asked' : `refused ${r.status}${j?.error?.code ? ' ' + j.error.code : ''}`;
          if (r.ok) {
            triggered.push({ ref: peer.ref, from: rev, to: own });
            // the node is about to change, so what we remember is now a lie: force a re-read next cycle
            delete mem.nodes[peer.ref].at;
            if (mem.nodes[peer.ref].rev) mem.nodes[peer.ref].rev = rev;
          } else {
            still.push({ ref: peer.ref, rev, why: mem.nodes[peer.ref].triggerOutcome });
          }
        } catch (e) {
          mem.nodes[peer.ref].triggeredAt = new Date().toISOString();
          mem.nodes[peer.ref].triggerOutcome = `no door: ${e.message}`;
          still.push({ ref: peer.ref, rev, why: mem.nodes[peer.ref].triggerOutcome });
        }
      }

      mem.at = new Date().toISOString();
      mem.own = { rev: own, dirty: BUILD.dirty, at: mem.at };
      writeVersions(mem);
      const verdict = (triggered.length
        ? `${triggered.length} node(s) told to update: ${triggered.map((t) => `${t.ref} ${t.from}->${t.to}`).join(', ')}`
        : `in sync with ${own}`)
        + (deferred.length ? `; ${deferred.length} waiting for a gap (${deferred.map((x) => x.ref).join(', ')})` : '')
        + (still.length ? `; ${still.length} unresolved (${still.map((x) => x.ref).join(', ')})` : '');
      sendJson(res, 200, { ok: true, own, asked: asked.length, remembered: remembered.length, triggered, deferred, still, notes, verdict });
      return;
    }
    if (p === '/api/versions' && method === 'GET') {
      let peers = [];
      let sshOnly = [];
      try {
        const r = await fetch(`${MIRROR}/api/lan.json`, { signal: AbortSignal.timeout(2500) });
        const j = await r.json();
        // Three kinds of box, and the check has to tell them apart or it becomes noise:
        //   hydra:false   ssh-monitored, no modules at all (Richard, miner1, Daedalus) - never versioned
        //   hydra:true    must report a build; silence while it is on the wire is a real gap
        //   hydra:null    nobody declared it, so nothing is expected of it either way
        peers = (j.nodes || [])
          .filter((n) => n && n.ref && n.ip && n.hydra !== false)
          .map((n) => ({ ref: n.ref, ip: n.ip, onWire: n.verdict !== 'gone' && n.verdict !== 'unknown', hydra: n.hydra }));
        sshOnly = (j.nodes || []).filter((n) => n && n.ref && n.hydra === false).map((n) => n.ref);
      } catch { peers = []; }
      const rows = await Promise.all(peers.map(async (peer) => {
        try {
          const r = await fetch(`http://${peer.ip}:${NODE_STATE_PORT}/api/state/pull?name=node.${peer.ref}.build`, { signal: AbortSignal.timeout(1500) });
          const j = await r.json();
          const b = j?.content || null;
          return { ref: peer.ref, rev: b?.rev ?? null, at: b?.at ?? null, dirty: b?.dirty ?? null,
                   hydra: peer.hydra, onWire: peer.onWire, match: !!b && b.rev === BUILD.rev };
        } catch (e) { return { ref: peer.ref, rev: null, error: e.message, hydra: peer.hydra, onWire: peer.onWire, match: false }; }
      }));
      // TWO DIFFERENT FACTS, and conflating them makes a check nobody can leave switched on:
      //   SKEW    a node published a build and it is not mine  -> a real fault, this is what the entry fails on
      //   ABSENT  a node never published a build               -> it is not running this line of code at all, which the
      //           Menu already shows as "no state door". Paging every ten minutes about it would be noise, not news.
      // SKEW     reported a build and it is not mine                      -> failure
      // SILENT   declared (or visibly) a Hydra node, reports no build     -> failure: it is not running this code
      // QUIET    nobody declared it and it is not on the wire              -> reported, not a failure
      // SSH-ONLY hydra:false from the roster (Richard, miner1, Daedalus)   -> never versioned, listed for the record
      const skew = rows.filter((x) => x.rev && !x.match);
      const silent = rows.filter((x) => !x.rev && (x.hydra === true || x.onWire === true));
      const quiet = rows.filter((x) => !x.rev && !(x.hydra === true || x.onWire === true));
      const bad = skew.length + silent.length;
      const parts = [];
      if (skew.length) parts.push(`skew: ${skew.map((b) => `${b.ref}@${b.rev}`).join(', ')}`);
      if (silent.length) parts.push(`not reporting: ${silent.map((b) => b.ref).join(', ')}`);
      const verdict = (bad ? `${bad} node(s) off build ${BUILD.rev}` : `no skew - ${rows.length - skew.length - silent.length - quiet.length} of ${rows.length} on ${BUILD.rev}`)
        + (parts.length ? ' · ' + parts.join(' · ') : '')
        + (quiet.length ? ` · undeclared and silent: ${quiet.map((b) => b.ref).join(', ')}` : '')
        + (sshOnly.length ? ` · ssh-only, not versioned: ${sshOnly.join(', ')}` : '');
      sendJson(res, bad ? 503 : 200, {
        ok: bad === 0, own: BUILD, nodes: rows, mismatch: skew.length, silent: silent.length, silentRefs: silent.map((b) => b.ref),
        sshOnly, verdict,
      });
      return;
    }

    // V2.1 — RUN THE BOOT SEQUENCE ON DEMAND. Boot chunks run once at door start; when the boot injection lands AFTER
    // the door is up (boot-startup injects launch_modules), this is the switch that runs the injected boot chunks and
    // answers with lastBoot (chunks, ran, receipts) - the boot list the page shows.
    if (p === '/api/boot' && method === 'POST') {
      bootReady = bootReady.then(() => bootPass()).catch((e) => { log(`boot pass failed: ${e.message}`); return null; });
      await bootReady;
      sendJson(res, 200, { ok: Boolean(lastBoot), scope: SCOPE, boot: lastBoot });
      return;
    }

    if (p === '/api/tick' && method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      // A GOVERNABLE NODE. A parent's tick names the beat, so this receipt and the LAN's are the same beat by id - and
      // the arrival itself stands this node's own timer down, because two schedules on one box is two timelines.
      if (body.governor) {
        lastGovernedAt = Date.now();
        lastGovernedBy = String(body.governor).slice(0, 60);
        lastGovernedBeatId = body.beatId ? String(body.beatId) : null;
      }
      const result = await beat(body.reason || 'manual', { beatId: body.beatId, governor: body.governor });
      sendJson(res, 200, { ok: true, ref: REF, governed: Boolean(body.governor), result });
      return;
    }

    if (p === '/api/receipts' && method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) {
        const limit = Math.min(100, Number(url.searchParams.get('limit') || 20) || 20);
        let lines = [];
        try { lines = fs.readFileSync(receiptPath(id), 'utf8').trim().split('\n').slice(-limit); } catch {}
        sendJson(res, 200, { ok: true, id, receipts: lines.map((l) => JSON.parse(l)) });
        return;
      }
      const ids = loadRegistry().map((e) => e.id);
      sendJson(res, 200, { ok: true, entries: ids, last: Object.fromEntries(ids.map((i) => [i, lastReceipt(i)])) });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'no such path', paths: ['/', '/health', '/api/entries', '/api/run/:id', '/api/register', '/api/unregister', '/api/enable', '/api/pause', '/api/tick', '/api/boot', '/api/receipts', '/api/version/sync', '/api/version/memory'] });
  } catch (error) {
    sendJson(res, 400, { ok: false, error: error.message });
  }
});

async function publishBuild() {
  try {
    await fetch(`${NODE_STATE_URL}/api/state/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `node.${REF}.build`, content: { ...BUILD, role: STATE_URL ? 'root' : 'child', everyMin: EVERY_MIN } }),
      signal: AbortSignal.timeout(1500),
    });
  } catch (e) { log(`build publish failed: ${e.message}`); }
}

/* ── the fast lane: a sub-minute row keeps its own timer ────────────────────────────────────────────────────────
 * Armed at door start and re-armed on every /api/register. A row whose interval is >= the book's beat stays with the
 * beat; a row whose interval is shorter gets a timer of its own at that interval (floor 5 s, so a typo cannot spin).
 */
const FAST_FLOOR_MS = 5000;
const fastTimers = new Map(); // id -> { timer, everyMs }

function fastLaneWant() {
  const want = new Map();
  let entries = [];
  try { entries = loadRegistry(); } catch { entries = []; }
  const beatMs = EVERY_MIN * 60000;
  for (const entry of entries) {
    const trigger = entry.trigger || {};
    if (entry.enabled === false || trigger.boot === true || trigger.on) continue;
    const everyMs = intervalMs(trigger.every);
    if (!everyMs || everyMs >= beatMs) continue;
    want.set(entry.id, Math.max(FAST_FLOOR_MS, everyMs));
  }
  return want;
}

function clearFastLane(why) {
  for (const [id, cur] of [...fastTimers]) {
    clearInterval(cur.timer);
    fastTimers.delete(id);
    fastIds.delete(id);
    log(`fast lane: ${id} disarmed (${why})`);
  }
}

function armFastLane() {
  // A paused book has no sub-minute timers either: the 15 s LAN judge is exactly the kind of tick the operator is
  // pausing. Resume re-arms from the registry without restarting the door.
  if (paused) {
    if (fastTimers.size) clearFastLane('cycle paused');
    return;
  }
  const want = fastLaneWant();
  for (const [id, cur] of [...fastTimers]) {
    if (!want.has(id)) {
      clearInterval(cur.timer);
      fastTimers.delete(id);
      fastIds.delete(id);
      log(`fast lane: ${id} disarmed (no longer sub-minute)`);
    }
  }
  for (const [id, everyMs] of want) {
    const cur = fastTimers.get(id);
    if (cur && cur.everyMs === everyMs) continue;
    if (cur) clearInterval(cur.timer);
    // FIRE JUST AFTER THE DUE POINT. A timer set to exactly the threshold races the clock it compares against:
    // the tick lands at 14 997 ms of a 15 000 ms interval, `due()` says no, and the row runs every SECOND tick — a
    // cadence silently halved (measured: 30 s gaps on a declared 15 s row before this offset).
    const timer = setInterval(async () => {
      if (paused) return;                          // a paused book has no fast lane
      if (manualRun) return;                       // a click holds the door; that run covers this tick
      const entry = loadRegistry().find((e) => e.id === id);
      if (!entry || entry.enabled === false) return;
      let clean;
      try { clean = validate(entry); } catch (error) { return log(`fast lane ${id}: refused - ${error.message}`); }
      if (!due(clean, readClock(), Date.now())) return;
      try {
        const receipt = await runEntry(clean);
        const clock = readClock();
        clock[clean.id] = receipt.ended;
        writeClock(clock);
        if (receipt.outcome !== 'ok') log(`fast lane ${id}: ${receipt.outcome}${receipt.error ? ` - ${receipt.error}` : ''}`);
      } catch (error) {
        log(`fast lane ${id} failed: ${error.message}`);
      }
    }, everyMs + 500);
    timer.unref?.();
    fastTimers.set(id, { timer, everyMs });
    fastIds.add(id);
    log(`fast lane: ${id} every ${everyMs / 1000}s (book beat is ${EVERY_MIN}m)`);
  }
}

server.listen(PORT, HOST, () => {
  const entries = loadRegistry();
  log(`door up: http://${HOST}:${PORT}`);
  log(`registry: ${REGISTRY} (${entries.length} entries)`);
  log(`heartbeat: every ${EVERY_MIN}m`);
  publishBuild();
  // sub-minute rows do not wait for the beat, and they say which ones they are at door start
  armFastLane();
  // THE BOOT SEQUENCE RUNS FIRST: chunks with trigger {boot:true} execute in `order` before any beat, and the startup
  // beat waits for them, so nothing checks a door before the chunk that starts it has had its turn.
  bootReady = bootPass().catch((e) => log(`boot pass failed: ${e.message}`));
  if (GOVERNOR) {
    // Governed, not hostage: the first beat comes from the parent's tick, and if the parent never comes we say so once and
    // run our own book - a node whose governor is dead must not sit idle forever with a clean log.
    log(`governed by ${GOVERNOR}: startup beat withheld, waiting for its /api/tick (fallback to own beat after ${GOVERNOR_ABSENT_MIN} intervals with no tick)`);
  } else {
    setTimeout(() => { bootReady.then(() => beat('startup')).catch((e) => log('startup beat failed:', e.message)); }, 2000);
  }
  setInterval(() => {
    // ONE CLOCK: a node that was governed inside the last two intervals does not also beat on its own. The skip is
    // logged, not silent - a suppressed beat is a fact about the hierarchy, not a missing line.
    if (!STATE_URL && governedRecently()) {
      return log(`timer beat skipped: governed by ${lastGovernedBy} ${Math.round((Date.now() - lastGovernedAt) / 1000)}s ago (beat ${lastGovernedBeatId})`);
    }
    if (!STATE_URL && GOVERNOR && !lastGovernedAt) {
      const waited = (Date.now() - STARTED_AT) / 60000;
      if (waited < GOVERNOR_ABSENT_MIN * EVERY_MIN) {
        return log(`timer beat withheld: declared governor ${GOVERNOR} has not ticked yet (${Math.round(waited)}m of ${GOVERNOR_ABSENT_MIN * EVERY_MIN}m)`);
      }
      log(`governor ${GOVERNOR} silent for ${Math.round(waited)}m - taking my own beat back (declared, not silent)`);
    }
    beat('timer').catch((e) => log('beat failed:', e.message));
  }, EVERY_MIN * 60000);
});
#!/usr/bin/env node
/**
 * Phoenix Cycle — the CONTROLLER.
 *
 * The operator's word for "Phoenix Cycle" is this door and nothing behind it. Whatever executes the beat is "the
 * engine" and stays abstracted away: this module speaks to it over HTTP at :8146 and never exposes its internals as
 * if they were the design.
 *
 * What the controller is:
 *   - the single writer of entries. Desired state lives here (data/entries.json), idempotent and rev-stamped, and is
 *     reconciled onto the engine. Restart it and it re-pushes what it holds; it never "runs" anything itself.
 *   - the reader of what happened. Receipts come from the engine; failures become ONE event,
 *     `phoenix.entry.failed`, carrying the entry's declared fix, and Echidna :8138 subscribes to it.
 *
 * The rule it must not break: it holds no policy. Behaviour changes by writing an entry, never by patching this file.
 *
 *   node src/main.js --port 8161 --engine http://127.0.0.1:8146
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startStatePublisher } = require('./state');

const HERE = __dirname;
const ROOT = path.resolve(HERE, '..');

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

// V2.1: --data names the cycle's book dir (root user data, never the module tree); default keeps V2.0's data/.
const DATA = path.resolve(argOf('--data', process.env.PHOENIX_CYCLE_DATA || path.join(ROOT, 'data')));
fs.mkdirSync(DATA, { recursive: true });
const REG_FILE = path.join(DATA, 'entries.json');
const ERR_FILE = path.join(DATA, 'errors.jsonl');
const CHG_FILE = path.join(DATA, 'changes.jsonl');
const PORT = Number(argOf('--port', process.env.PHOENIX_CYCLE_PORT || 8161));
const HOST = argOf('--host', '0.0.0.0');
const ENGINE = String(argOf('--engine', process.env.PHOENIX_ENGINE || 'http://127.0.0.1:8146')).replace(/\/$/, '');
const ECHIDNA = String(argOf('--echidna', process.env.PHOENIX_ECHIDNA || 'http://127.0.0.1:8138')).replace(/\/$/, '');
let lastSayAt = 0;
const EVENTS = String(argOf('--events', process.env.PHOENIX_EVENTS || 'http://127.0.0.1:8126')).replace(/\/$/, '');
// gate 3: the cycle is published at the node rung so a reader scans state instead of asking this door
const STATE_URL = String(argOf('--state', process.env.PHOENIX_CYCLE_STATE || 'http://127.0.0.1:8127')).replace(/\/$/, '');
const NODE_REF = (() => {
  try {
    const n = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'Menu', 'data', 'node.json'), 'utf8'));
    return n && n.ref ? String(n.ref) : null;
  } catch { return null; }
})();

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const nowIso = () => new Date().toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

/* ------------------------------------ gate 2: the WRITE verbs also go through the handler (:8126) */
// `phoenix.entry.failed` was already routed (see fireFailure). What was missing is a receipt for a behaviour
// CHANGE: entries are the only way this shelf's behaviour is edited, so "who changed the book, and when" has to be
// in the log and not only in data/changes.jsonl. Fired from the verb functions themselves, so HTTP and MCP share
// one path; a missing handler is a typed absence — the write still lands and the failure is logged once.
const CYCLE_EVENTS = [
  { name: 'phoenix.entry.put', description: 'an entry was created or replaced in desired state' },
  { name: 'phoenix.entry.removed', description: 'an entry was removed from desired state and the engine' },
  { name: 'phoenix.entry.enabled', description: 'an entry was enabled or disabled' },
  { name: 'phoenix.reconciled', description: 'desired state was pushed onto the engine' },
];
let emitFailures = 0;
function emitEvent(name, payload) {
  fetch(`${EVENTS}/api/events/trigger`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, payload, source: 'process' }),
    signal: AbortSignal.timeout(3000),
  }).then((r) => { if (!r.ok) throw new Error(`http_${r.status}`); emitFailures = 0; })
    .catch((e) => { emitFailures += 1; if (emitFailures === 1) log('event', name, `NOT delivered (${EVENTS}): ${e.message}`); });
}
for (const ev of CYCLE_EVENTS) {
  fetch(`${EVENTS}/api/events/declare`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ev), signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}

/* ------------------------------------------------------------------ desired state */

function readReg() {
  try {
    const raw = JSON.parse(fs.readFileSync(REG_FILE, 'utf8'));
    return { version: 1, rev: Number(raw.rev) || 0, entries: raw.entries && typeof raw.entries === 'object' ? raw.entries : {} };
  } catch {
    return { version: 1, rev: 0, entries: {} };
  }
}

function writeReg(reg) {
  const tmp = REG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2));
  fs.renameSync(tmp, REG_FILE);
}

function writeChange(change) {
  try { fs.appendFileSync(CHG_FILE, JSON.stringify(change) + '\n'); } catch {}
}

/* ------------------------------------------------------------------ validation
 * The same rules the engine enforces, applied here first so a bad entry is refused with a sentence instead of a
 * ticket number. The engine validates again on registration; a refusal from it is surfaced, never swallowed.
 */

const TRIGGERS = new Set(['every', 'on', 'boot']);
const DECLARED_ONLY = new Set(['cron', 'after']);
const ID_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;

function validate(entry) {
  const bad = (m) => { throw new Error(m); };
  if (!entry || typeof entry !== 'object') bad('an entry must be an object');
  const id = String(entry.id || '').trim();
  if (!ID_RE.test(id)) bad('id must be a lowercase slug (a-z, 0-9, . _ -, 3..61 chars)');
  if (!entry.owner || typeof entry.owner !== 'string') bad('owner is required — the controller never guesses who is responsible');
  if (!['code', 'nag'].includes(entry.kind)) bad("kind must be 'code' or 'nag'");
  const trigger = entry.trigger && typeof entry.trigger === 'object' ? entry.trigger : {};
  const keys = Object.keys(trigger).filter((k) => TRIGGERS.has(k) || DECLARED_ONLY.has(k));
  if (keys.length !== 1) bad('exactly one trigger: every | on | boot  (cron and after are declared, not implemented)');
  if (DECLARED_ONLY.has(keys[0])) bad(`trigger '${keys[0]}' is declared but not implemented in this build — refused, not skipped`);
  if (keys[0] === 'every' && !/^\d+[smh]$/.test(String(trigger.every))) bad("every must look like 30m, 6h, 90s");
  if (keys[0] === 'on' && typeof trigger.on !== 'string') bad('on must name an event');
  // A BOOT CHUNK is one labelled step of the start sequence: it runs once, at door start, in `order`. The engine owns the
  // executor, but the controller must be able to HOLD it — a boot book that desired state cannot describe is the one book
  // that is lost by a re-clone, which is the whole reason this door exists.
  if (keys[0] === 'boot' && trigger.boot !== true) bad('boot must be literally true — a boot chunk runs once, at door start');
  if (keys[0] === 'boot' && entry.kind !== 'code') bad('a boot chunk must be kind "code" — it does something, it is not a reminder');
  if (keys[0] === 'boot' && entry.order !== undefined && !Number.isFinite(Number(entry.order))) bad('order must be a number — the boot runs its chunks in ascending order');
  if (entry.kind === 'code') {
    const a = entry.action && typeof entry.action === 'object' ? entry.action : {};
    if (!a.http && !a.func && !a.tell && !a.block) bad('a code entry needs action.http, action.func, action.tell or action.block');
    if (a.block !== undefined && (typeof a.block !== 'string' || !a.block.trim())) bad('action.block must be a non-empty string of JavaScript (a function body)');
  }
  if (entry.if !== undefined && entry.if !== null) {
    const c = entry.if;
    const shapeOk = typeof c === 'boolean' || (typeof c === 'object' && (typeof c.state === 'string' || typeof c.manifest === 'string' || typeof c.file === 'string'));
    if (!shapeOk) bad('if must be a boolean or {state|manifest|file, field?, equals?} — the declared condition the beat tests before the action');
  }
  if (entry.kind === 'nag' && !entry.title) bad('a nag entry needs a title to show a person');
  if (entry.fix !== undefined && entry.fix !== null) {
    const fx = entry.fix;
    if (typeof fx !== 'object') bad('fix must be an object');
    if (!fx.http && !fx.pw && !fx.agent && !fx.task) bad('fix must declare http, pw, agent or task');
    if (fx.pw && !fx.pw.processId && !fx.pw.name) bad('fix.pw needs processId or name');
    if (fx.agent && (!fx.agent.node || !fx.agent.cmd)) bad('fix.agent needs node and cmd');
    if (fx.task && !fx.task.name) bad('fix.task needs a task name');
  }
  return {
    ...entry,
    id,
    enabled: entry.enabled !== false,
    lease_s: Math.max(5, Math.min(3600, Number(entry.lease_s) || 120))
  };
}

/* ------------------------------------------------------------------ the engine */

async function engine(method, p, body) {
  const t0 = Date.now();
  try {
    const r = await fetch(ENGINE + p, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000)
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok && j.ok !== false, status: r.status, body: j, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, status: 0, error: String(e.message || e), ms: Date.now() - t0 };
  }
}

async function engineRows() {
  const r = await engine('GET', '/api/entries');
  return r.ok && Array.isArray(r.body.rows) ? r.body.rows : [];
}

function driftOf(desired, live) {
  if (!live) return 'missing on the engine';
  if (desired.kind !== live.kind) return 'kind differs';
  if (desired.owner !== live.owner) return 'owner differs';
  if (JSON.stringify(desired.trigger) !== JSON.stringify(live.trigger)) return 'trigger differs';
  if (Boolean(desired.enabled) !== Boolean(live.enabled)) return desired.enabled ? 'disabled on the engine' : 'enabled on the engine';
  return 'in sync';
}

/* ------------------------------------------------------------------ verbs */

async function listEntries() {
  const reg = readReg();
  const live = await engineRows();
  const byId = new Map(live.map((r) => [r.id, r]));
  const rows = Object.values(reg.entries).map((e) => ({
    id: e.id, owner: e.owner, kind: e.kind, trigger: e.trigger, enabled: e.enabled !== false,
    rev: e.rev, updated_at: e.updated_at, by: e.by || null,
    drift: driftOf(e, byId.get(e.id)), last: byId.get(e.id) ? byId.get(e.id).last : null
  })).sort((a, b) => a.id.localeCompare(b.id));
  for (const liveEntry of live) if (!reg.entries[liveEntry.id]) {
    rows.push({ id: liveEntry.id, owner: liveEntry.owner, kind: liveEntry.kind, trigger: liveEntry.trigger,
                enabled: liveEntry.enabled, rev: null, drift: 'on the engine, not in desired state', last: liveEntry.last });
  }
  return { ok: true, door: 'phoenix-cycle', rev: reg.rev, count: rows.length, engine: ENGINE, rows };
}

async function putEntry(id, body, by) {
  const entry = validate({ ...body, id });
  const reg = readReg();
  const prior = reg.entries[entry.id];
  const rec = { ...entry, rev: prior ? Number(prior.rev || 0) + 1 : 1, updated_at: nowIso(), by: String(by || 'unknown').slice(0, 60) };
  reg.entries[entry.id] = rec;
  reg.rev = Number(reg.rev || 0) + 1;
  writeReg(reg);
  const pushed = await engine('POST', '/api/register', entry);
  writeChange({ at: rec.updated_at, by: rec.by, verb: prior ? 'update' : 'create', id: entry.id, rev: rec.rev, engine: pushed.ok ? 'accepted' : pushed.error || pushed.body });
  emitEvent('phoenix.entry.put', { id: entry.id, rev: rec.rev, by: rec.by, engine: pushed.ok ? 'accepted' : 'refused' });
  if (!pushed.ok) {
    return { ok: false, stored: true, id: entry.id, rev: rec.rev, engine: pushed.error || pushed.body,
             note: 'the desired state holds it; the engine refused it — fix the entry, then POST /reconcile' };
  }
  return { ok: true, id: entry.id, rev: rec.rev, entry: rec, engine: { accepted: true, replaced: pushed.body.replaced === true, ms: pushed.ms } };
}

async function removeEntry(id, by, why) {
  const reg = readReg();
  if (!reg.entries[id]) return { ok: false, error: 'no such entry in desired state' };
  delete reg.entries[id];
  reg.rev = Number(reg.rev || 0) + 1;
  writeReg(reg);
  const gone = await engine('POST', '/api/unregister', { id });
  writeChange({ at: nowIso(), by: String(by || 'unknown').slice(0, 60), verb: 'remove', id, why: String(why || '').slice(0, 200), engine: gone.ok ? 'removed' : gone.error || gone.body });
  emitEvent('phoenix.entry.removed', { id, by: String(by || 'unknown').slice(0, 60), why: String(why || '').slice(0, 200), engine: gone.ok ? 'removed' : 'refused' });
  return { ok: true, id, removed_from_engine: gone.ok, engine: gone.ok ? undefined : gone.error || gone.body };
}

async function enableEntry(id, enabled, by) {
  const reg = readReg();
  const rec = reg.entries[id];
  if (!rec) return { ok: false, error: 'no such entry in desired state' };
  rec.enabled = enabled !== false;
  rec.rev = Number(rec.rev || 0) + 1;
  rec.updated_at = nowIso();
  rec.by = String(by || 'unknown').slice(0, 60);
  reg.rev = Number(reg.rev || 0) + 1;
  writeReg(reg);
  const r = await engine('POST', '/api/enable', { id, enabled: rec.enabled });
  writeChange({ at: rec.updated_at, by: rec.by, verb: rec.enabled ? 'enable' : 'disable', id, engine: r.ok ? 'ok' : r.error });
  emitEvent('phoenix.entry.enabled', { id, enabled: rec.enabled, by: rec.by, engine: r.ok ? 'ok' : 'refused' });
  return { ok: r.ok, id, enabled: rec.enabled, engine: r.ok ? undefined : r.error || r.body };
}

async function reconcile(by) {
  const reg = readReg();
  const out = [];
  for (const entry of Object.values(reg.entries)) {
    const { rev, updated_at, by: who, ...payload } = entry;
    const r = await engine('POST', '/api/register', payload);
    out.push({ id: entry.id, ok: r.ok, replaced: r.body && r.body.replaced === true, error: r.ok ? undefined : (r.error || r.body) });
  }
  const landed = out.filter((o) => o.ok).length;
  writeChange({ at: nowIso(), by: String(by || 'unknown').slice(0, 60), verb: 'reconcile', entries: out.length, landed });
  emitEvent('phoenix.reconciled', { entries: out.length, landed, by: String(by || 'unknown').slice(0, 60) });
  log('reconcile', `${landed}/${out.length}`, 'landed');
  return { ok: landed === out.length, door: 'phoenix-cycle', entries: out.length, landed, rows: out };
}

/** Every failure the engine has recorded, each carrying its entry's declared fix. */
async function errors(since) {
  const reg = readReg();
  const live = await engineRows();
  const rows = [];
  for (const l of live) {
    const r = await engine('GET', `/api/receipts?id=${encodeURIComponent(l.id)}&limit=25`);
    const list = (r.body && r.body.receipts) || [];
    for (const rec of list) {
      const outcome = String(rec.outcome || rec.result || '').toLowerCase();
      const failed = rec.ok === false || /fail|error|cancel|timeout/.test(outcome);
      if (!failed) continue;
      const at = rec.at || rec.finishedAt || rec.startedAt || null;
      if (since && at && Date.parse(at) && Date.parse(at) < Date.parse(since)) continue;
      const desired = reg.entries[l.id];
      const rawDetail = rec.detail ?? rec.error ?? rec.why ?? '';
      const detail = (typeof rawDetail === 'string' ? rawDetail : JSON.stringify(rawDetail)).slice(0, 300);
      rows.push({ id: l.id, owner: l.owner, at, outcome: outcome || 'failed', detail,
                  fix: desired && desired.fix ? desired.fix : null,
                  fixable: Boolean(desired && desired.fix) });
    }
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { ok: true, count: rows.length, since: since || null, errors: rows.slice(0, 100) };
}

/** The failure an entry is IN right now: its NEWEST receipt, when that receipt failed. Reconciled or verified → no row.
 *  (The old list-every-failed-receipts view kept an entry "failing" long after it recovered, and its timestamped keys
 *  re-posted the same failure every beat.) */
async function currentFailures() {
  const reg = readReg();
  const live = await engineRows();
  const rows = [];
  for (const l of live) {
    const r = await engine('GET', `/api/receipts?id=${encodeURIComponent(l.id)}&limit=25`);
    const list = (r.body && r.body.receipts) || [];
    if (!list.length) continue;
    const rec = list[list.length - 1];   // the engine appends, so the last line is the newest receipt
    const outcome = String(rec.outcome || rec.result || '').toLowerCase();
    const failed = rec.ok === false || /fail|error|cancel|timeout/.test(outcome);
    if (!failed) continue;
    const at = rec.at || rec.finishedAt || rec.startedAt || null;
    const desired = reg.entries[l.id];
    const rawDetail = rec.detail ?? rec.error ?? rec.why ?? '';
    const detail = (typeof rawDetail === 'string' ? rawDetail : JSON.stringify(rawDetail)).slice(0, 300);
    rows.push({ id: l.id, owner: l.owner, at, outcome: outcome || 'failed', detail,
                fix: desired && desired.fix ? desired.fix : null,
                fixable: Boolean(desired && desired.fix) });
  }
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { ok: true, count: rows.length, errors: rows };
}

/** One event per NEW failure — Echidna subscribes; the entry's declared fix rides along.
 *  "Broadcasting errors once is fine ... every ten minutes is insane" (operator, 2026-12-14): an entry is told once
 *  per failure state, remembered by id -> signature in data/notified.json; a recovery clears the memory so a fresh
 *  failure tells again. */
const NOTIFIED_FILE = path.join(DATA, 'notified.json');
function readNotified() { try { return JSON.parse(fs.readFileSync(NOTIFIED_FILE, 'utf8')) || {}; } catch { return {}; } }
function writeNotified(map) { try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(NOTIFIED_FILE, JSON.stringify(map, null, 2)); } catch {} }

async function notifyFailures() {
  // THE CONTROLLER HAS ITS OWN 60 s POLL. Pausing the engine's beat is not enough: this door reads old receipts and
  // would keep posting cards/events for failures the operator has already paused. Read the engine's gate first.
  const gate = await engine('GET', '/health');
  if (gate.ok && gate.body && gate.body.paused === true) {
    return { ok: true, skipped: 'engine paused', count: 0 };
  }
  const e = await currentFailures();
  const notified = readNotified();
  const currentIds = new Set(e.errors.map((r) => r.id));
  let dirty = false;
  for (const id of Object.keys(notified)) {
    if (!currentIds.has(id)) { delete notified[id]; dirty = true; }   // recovered -> a new failure must tell again
  }
  for (const row of e.errors) {
    const key = sha(`${row.outcome}|${row.detail}`);
    if (notified[row.id] === key) continue;   // already told for THIS failure state; stay quiet
    notified[row.id] = key;
    dirty = true;
    if (Object.keys(notified).length > 500) for (const k of Object.keys(notified).slice(0, 100)) delete notified[k];
    try { fs.appendFileSync(ERR_FILE, JSON.stringify(row) + '\n'); } catch {}

    /* The failure is piped to where a person and an agent will actually see it: a card on Echidna's board, always, and
       one agent turn when the entry declares HOW to repair it. An entry with no declared fix is escalated, never
       improvised — that rule is what keeps the controller generic. */
    const card = await fetch(`${ECHIDNA}/api/monitor`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'error', title: `Phoenix Cycle · ${row.id} failed`,
        text: `${row.owner ? row.owner + ' — ' : ''}${row.detail || row.outcome}` +
              (row.fixable ? ` · declared fix: ${Object.keys(row.fix).join('/')}` : ' · no declared fix: escalate') }),
      signal: AbortSignal.timeout(4000)
    }).then((r) => r.ok).catch(() => false);

    let said = false;
    if (row.fixable && Date.now() - lastSayAt > 10 * 60 * 1000) {
      lastSayAt = Date.now();
      const fix = JSON.stringify(row.fix);
      said = await fetch(`${ECHIDNA}/api/say`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `Phoenix Cycle: entry "${row.id}" (owner ${row.owner}) failed on ${row.at || 'its last run'} — ${row.detail || row.outcome}. It declares a fix: ${fix}. Apply exactly that repair, re-run the entry once through the controller, and say whether it held. If the repair is not in the declared set, escalate to the operator with the receipt instead of improvising.` }),
        signal: AbortSignal.timeout(180000)
      }).then((r) => r.ok).catch(() => false);
    }

    /* The event is fired as well, for anything watching the palette. It costs nothing when the event is not registered. */
    const fired = await fetch(`${EVENTS}/api/events/trigger`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'phoenix.entry.failed', payload: row, source: 'process' }),
      signal: AbortSignal.timeout(4000)
    }).then((r) => r.ok).catch(() => false);

    log('entry failed', row.id, row.outcome, 'card', card ? 'yes' : 'no', 'agent', said ? 'asked' : 'no', 'event', fired ? 'yes' : 'no');
  }
  if (dirty) writeNotified(notified);
}

/* ------------------------------------------------------------------ MCP */

const TOOLS = [
  { name: 'phoenix_list',
    description: 'LIST the Phoenix Cycle entries — desired state, each entry\'s rev, whether the engine has drifted from it, and the last receipt. Start here: an entry you cannot see is an entry you cannot change.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => listEntries() },
  { name: 'phoenix_put',
    description: 'CREATE or REPLACE one entry (validated before it is stored, then pushed to the engine). Behaviour changes by writing entries, never by patching code. Required: id, owner, kind (code|nag), exactly one trigger (every:"10m" | on:"event.name"), and for code an action (http|func|tell). Optional fix {http|pw|agent|task} declares HOW a failure is repaired.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string' }, owner: { type: 'string' }, kind: { type: 'string', enum: ['code', 'nag'] },
      trigger: { type: 'object', description: '{"every":"10m"} or {"on":"event.name"}' },
      action: { type: 'object', description: '{"http":{...}} or {"func":name} or {"tell":{...}}' },
      title: { type: 'string' }, fix: { type: 'object' }, lease_s: { type: 'number' }, enabled: { type: 'boolean' },
      by: { type: 'string' } },
      required: ['id', 'owner', 'kind', 'trigger'] },
    run: async (a) => putEntry(String(a.id), a, a.by || 'mcp') },
  { name: 'phoenix_remove',
    description: 'REMOVE an entry from desired state and from the engine. The change is recorded with who asked and why — an entry you cannot remove is a decision you cannot reverse.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, by: { type: 'string' }, why: { type: 'string' } }, required: ['id'] },
    run: async (a) => removeEntry(String(a.id), a.by || 'mcp', a.why) },
  { name: 'phoenix_dryrun',
    description: 'VALIDATE an entry without storing or running it, and say what it WOULD do: trigger, action, lease, and whether the engine would accept it.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, entry: { type: 'object' } }, required: ['entry'] },
    run: async (a) => { const e = validate({ ...a.entry, id: String(a.id || a.entry.id || '') });
                        return { ok: true, valid: true, would_run: { id: e.id, trigger: e.trigger, action: e.action || null, kind: e.kind, lease_s: e.lease_s, fix: e.fix || null } }; } },
  { name: 'phoenix_errors',
    description: 'READ failed runs from the engine since a cursor (ISO time), each with the entry\'s declared fix attached. fixable:false means the entry declares no repair — escalate, do not improvise.',
    inputSchema: { type: 'object', properties: { since: { type: 'string' } } },
    run: async (a) => errors(a.since || null) },
  { name: 'phoenix_reconcile',
    description: 'PUSH every desired entry onto the engine again (idempotent). Use after an engine restart, or when list says an entry has drifted.',
    inputSchema: { type: 'object', properties: { by: { type: 'string' } } },
    run: async (a) => reconcile(a.by || 'mcp') }
];

const INSTRUCTIONS = [
  'Phoenix Cycle — the controller. Entries are upkeep as data: validate, write, reconcile, and read failures.',
  'phoenix_list first, then phoenix_put with a complete entry. Failures come back through phoenix_errors with their declared fix; if fixable is false, escalate rather than invent a repair.',
  'The executor underneath is an engine you do not address directly.'
].join('\n');

function mcpCall(msg) {
  const id = msg.id ?? null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (msg.method) {
    case 'initialize':
      return Promise.resolve(ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'phoenix-cycle', version: '0.1.0' }, instructions: INSTRUCTIONS }));
    case 'notifications/initialized': return Promise.resolve(null);
    case 'ping': return Promise.resolve(ok({}));
    case 'tools/list':
      return Promise.resolve(ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }));
    case 'tools/call': {
      const t = TOOLS.find((x) => x.name === String(msg.params?.name || ''));
      if (!t) return Promise.resolve(fail(-32602, `unknown tool: ${msg.params?.name} — call tools/list`));
      return Promise.resolve(t.run(msg.params?.arguments || {}))
        .then((out) => ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: out && out.ok === false }))
        .catch((e) => ok({ content: [{ type: 'text', text: 'refused: ' + e.message }], isError: true }));
    }
    default: return Promise.resolve(fail(-32601, `unknown method: ${msg.method}`));
  }
}

/* ------------------------------------------------------------------ http */

function readBody(req, cap = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (b) => { size += b.length; if (size > cap) { reject(new Error('body too large')); req.destroy(); return; } parts.push(b); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(text), 'access-control-allow-origin': '*' });
  res.end(text);
}

/* ------------------------------------------------------------------ state branch (gate 3) */

async function stateSnapshot() {
  const reg = readReg();
  const l = await listEntries();
  const h = await engine('GET', '/health');
  return {
    rev: reg.rev,
    desired: Object.keys(reg.entries).length,
    engine: { url: ENGINE, up: h.ok, entries: h.ok ? h.body.entries : null, beats: h.ok ? h.body.beats : null },
    rows: l.rows.map((r) => ({
      id: r.id, owner: r.owner, kind: r.kind, trigger: r.trigger, enabled: r.enabled, drift: r.drift,
      lastAt: r.last && r.last.at ? r.last.at : null,
    })),
  };
}

const statePub = startStatePublisher({
  stateUrl: STATE_URL, ref: NODE_REF, owner: 'phoenix_cycle', intervalMs: 30000,
  getSnapshot: stateSnapshot, onLog: log,
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  const by = String(req.headers['x-cycle-by'] || 'http');
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PUT,POST,DELETE,OPTIONS', 'access-control-allow-headers': 'content-type,x-cycle-by' });
      return res.end();
    }
    if (p === '/' || p === '/health') {
      const reg = readReg();
      const h = await engine('GET', '/health');
      return send(res, 200, { ok: true, door: 'phoenix-cycle', port: PORT, engine: ENGINE,
        engine_up: h.ok, engine_entries: h.ok ? h.body.entries : null, beats: h.ok ? h.body.beats : null,
        desired: Object.keys(reg.entries).length, rev: reg.rev, at: nowIso() });
    }
    if (p === '/entries' && req.method === 'GET') return send(res, 200, await listEntries());
    if (p === '/api/state' && req.method === 'GET') {
      return send(res, 200, { ok: true, door: 'phoenix-cycle', publishing: Boolean(statePub.last()),
        path: statePub.path, state: STATE_URL, last: statePub.last() });
    }
    if (p === '/errors') return send(res, 200, await errors(q.get('since') || null));
    if (p === '/reconcile' && req.method === 'POST') return send(res, 200, await reconcile(by));

    const m = /^\/entries\/([a-z0-9][a-z0-9._-]{2,60})$/.exec(p);
    if (m) {
      const id = m[1];
      if (req.method === 'GET') {
        const reg = readReg();
        const rec = reg.entries[id];
        if (!rec) return send(res, 404, { ok: false, error: 'no such entry' });
        if (q.get('dry') === '1') {
          try { const e = validate({ ...rec, id }); return send(res, 200, { ok: true, valid: true, entry: e, would_run: { trigger: e.trigger, action: e.action || null, kind: e.kind, lease_s: e.lease_s } }); }
          catch (e) { return send(res, 200, { ok: false, valid: false, error: e.message }); }
        }
        return send(res, 200, { ok: true, entry: rec });
      }
      if (req.method === 'PUT') {
        const body = await readBody(req);
        let payload; try { payload = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: 'body must be json' }); }
        try { return send(res, 200, await putEntry(id, payload, by)); }
        catch (e) { return send(res, 400, { ok: false, error: e.message }); }
      }
      if (req.method === 'DELETE') {
        const r = await removeEntry(id, by, q.get('why') || '');
        return send(res, r.ok ? 200 : 404, r);
      }
    }
    const en = /^\/entries\/([a-z0-9][a-z0-9._-]{2,60})\/enable$/.exec(p);
    if (en && req.method === 'POST') {
      const body = await readBody(req);
      let payload = {}; try { payload = JSON.parse(body || '{}'); } catch {}
      const r = await enableEntry(en[1], payload.enabled !== false, by);
      return send(res, r.ok ? 200 : 404, r);
    }
    const rc = /^\/receipts\/([a-z0-9][a-z0-9._-]{2,60})$/.exec(p);
    if (rc && req.method === 'GET') {
      const r = await engine('GET', `/api/receipts?id=${encodeURIComponent(rc[1])}&limit=${encodeURIComponent(q.get('limit') || '20')}`);
      return send(res, r.ok ? 200 : 503, r.ok ? r.body : { ok: false, error: r.error || r.body });
    }
    if (p === '/mcp' && req.method === 'POST') {
      const body = await readBody(req);
      let msg; try { msg = JSON.parse(body || '{}'); } catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'bad json' } }); }
      const reply = await mcpCall(msg);
      if (!reply) { res.writeHead(202, { 'content-type': 'text/plain' }); return res.end(); }
      return send(res, 200, reply);
    }
    return send(res, 404, { ok: false, error: 'nothing here',
      paths: ['/health', '/entries', '/entries/<id>', '/entries/<id>?dry=1', '/entries/<id>/enable', '/receipts/<id>', '/errors', '/reconcile', '/api/state', '/mcp'] });
  } catch (e) {
    log('error', p, e.message);
    try { send(res, 500, { ok: false, error: e.message }); } catch {}
  }
});

server.listen(PORT, HOST, async () => {
  log(`phoenix cycle up on http://${HOST}:${PORT} — engine ${ENGINE}`);
  const r = await reconcile('boot');
  if (!r.ok) log('boot reconcile incomplete', JSON.stringify(r.rows.filter((x) => !x.ok)).slice(0, 200));
  setInterval(() => { notifyFailures().catch(() => {}); }, 60000).unref();
  setTimeout(() => { notifyFailures().catch(() => {}); }, 5000).unref();
});

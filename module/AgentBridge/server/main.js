#!/usr/bin/env node
/* AgentBridge — the publisher side of the Hydra terminal mirror (Tier 1/2/3).

THE RULE (operator, 2026-12-02): if, and only if, :8888 has a listener, then a completed agent response
fires Tier 2 (what will Echidna say, as a summary -> shown -> spoken) and then Tier 3 (an icon and one
sentence for the top page). While the response is written it streams too.

RECORDS ARE PER SESSION (2026-12-03). The first build kept one `agent` and one `echidna` slot for the whole
box, so any other session's turn overwrote the telephone's view — the page showed "Nothing new." from a
session that was not the one it was talking to, and her line looked like a copy of the desk's. Now every
session has its own record keyed by its short, and /api/live?short=X answers for that session only.

Two windows, two different things, and the door keeps them apart:
    agent    the CONSOLE — the desk's own log lines (commands, tool steps, its words as they stream)
    echidna  her verbal summary of that output — one utterance, spoken once, never a copy of the text

    POST /api/agent/delta     {session,seq,text}                    -> agent.<short>.live      (during)
    POST /api/agent/console   {session,line}                        -> agent.<short>.console   (the log)
    POST /api/agent/complete  {session,turn,user,text,model}         -> agent.<short>.last      (end)
                                                                       echidna.<short>.last     (Tier 2)
                                                                       agent.<short>.page       (Tier 3)
    GET  /api/live?short=X    one session's windows; no short = newest
    GET  /health              gate state and counters

No listener on :8888 -> nothing is published, nothing is spoken, nothing is drawn. The gate is re-checked
every request (cached 1.5 s), never decided once at boot.
*/
'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PORT = Number(argOf('port', process.env.PORT || 8155));
const HOST = String(argOf('host', process.env.HOST || '0.0.0.0'));
const GATE_PORT = Number(argOf('gate', process.env.AGENTBRIDGE_GATE_PORT || 8888));
const STATE = String(process.env.AGENTBRIDGE_STATE || 'http://127.0.0.1:8127').replace(/\/$/, '');
const ECHIDNA = String(process.env.AGENTBRIDGE_ECHIDNA || 'http://127.0.0.1:8138').replace(/\/$/, '');
/* THE LOOP GUARD. Tier 2 asks Echidna a question, and her answer is itself an agent turn — which fires
   post_llm_call, which posts /api/agent/complete, which asks her again. Measured 2026-12-07T18:03Z to
   2026-12-10T06:47Z: 1,401 completes -> 3,798 tier-2 asks -> 1,401 tier-3 pages in ONE day's log, and the
   session Echidna answers in (agent.json) had 33,760 messages, 9,411 OpenRouter calls and 875M cache-read
   tokens. A question the door asked is not news, so a turn from HER OWN session publishes and stops there. */
const ECHIDNA_SESSION_FILE = String(process.env.AGENTBRIDGE_ECHIDNA_SESSION
  || path.join(__dirname, '..', '..', 'Echidna', 'data', 'agent.json'));
let echidnaSessionCache = { at: 0, session: null };
function echidnaSession() {
  const now = Date.now();
  if (now - echidnaSessionCache.at < 5000) return echidnaSessionCache.session;
  let session = null;
  try {
    session = JSON.parse(fs.readFileSync(ECHIDNA_SESSION_FILE, 'utf8')).session || null;
  } catch { /* no Echidna on this box: the guard is inert, not broken */ }
  echidnaSessionCache = { at: now, session };
  return session;
}
const DATA = path.join(__dirname, '..', 'data');
const LOG = path.join(DATA, 'bridge.log');
const CONSOLE_MAX = 400;
/* where the page 0 facts come from: the fleet's own tree, the door's own pager, the process manager's table */
const MENU = String(process.env.AGENTBRIDGE_MENU || 'http://127.0.0.1:8133').replace(/\/$/, '');
const PORTAL = String(process.env.AGENTBRIDGE_PORTAL || 'http://127.0.0.1:8888').replace(/\/$/, '');
const PW = String(process.env.AGENTBRIDGE_PW || 'http://127.0.0.1:8125').replace(/\/$/, '');

fs.mkdirSync(DATA, { recursive: true });
function log(...parts) {
  const line = new Date().toISOString().replace('T', ' ').slice(0, 19) + '  ' + parts.join(' ');
  try { fs.appendFileSync(LOG, line + '\n'); } catch {}
  console.log(line);
}

/* ---------- the gate ---------- */

let gateCache = { at: 0, listener: false };

function checkGate() {
  return new Promise((resolve) => {
    const now = Date.now();
    if (now - gateCache.at < 1500) return resolve(gateCache.listener);
    const sock = net.connect({ port: GATE_PORT, host: '127.0.0.1' });
    let done = false;
    const finish = (listener) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      gateCache = { at: Date.now(), listener };
      resolve(listener);
    };
    sock.setTimeout(400, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

/* ---------- talking to the node ---------- */

function reqJson(url, { method = 'GET', body = null, timeout = 5000 } = {}) {
  return new Promise((resolve) => {
    let payload = null;
    const headers = {};
    if (body !== null) {
      payload = Buffer.from(JSON.stringify(body));
      headers['content-type'] = 'application/json';
      headers['content-length'] = payload.length;
    }
    const r = http.request(url, { method, headers, timeout }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json, raw });
      });
    });
    r.on('timeout', () => { r.destroy(); resolve({ ok: false, status: 0, error: 'timeout' }); });
    r.on('error', (e) => resolve({ ok: false, status: 0, error: String(e && e.message || e) }));
    if (payload) r.write(payload);
    r.end();
  });
}

async function publish(name, content) {
  const r = await reqJson(STATE + '/api/state/register',
    { method: 'POST', body: { name, content }, timeout: 4000 });
  return { ok: r.ok, status: r.status, error: r.json && r.json.error };
}

/* ---------- state the phone polls ---------- */

const live = {
  gate: { listener: false, at: null, port: GATE_PORT },
  records: new Map(),   /* short -> that session's own windows */
  counters: { deltas: 0, consoles: 0, completes: 0, published: 0, dropped_no_listener: 0, tier2: 0, tier3: 0 },
};

function shortOf(session, given) {
  if (given) return String(given);
  const s = String(session || '');
  if (s.startsWith('local-')) return s.slice(6, 14);
  const m = s.match(/(\d{8}_\d{6})/);
  if (m) return m[1].slice(9);
  return s.slice(0, 8) || 'unknown';
}

function rec(short, session) {
  let r = live.records.get(short);
  if (!r) {
    r = {
      short, session: session || null, at: null,
      agent: { text: '', seq: 0, at: null },
      echidna: { text: '', at: null, ms: null },
      page: { title: '', bite: '', icon: '🐍', at: null },
      console: [],
    };
    live.records.set(short, r);
  }
  if (session) r.session = session;
  return r;
}

function newestRecord() {
  let best = null, bestAt = '';
  for (const r of live.records.values()) {
    const at = String((r.agent && r.agent.at) || r.at || '');
    if (!best || at > bestAt) { best = r; bestAt = at; }
  }
  return best;
}

/** The phone's short and this door's short are the same session measured two ways — the chip shows ten characters,
    the key is eight. Exact first, then a prefix either way: one session, one record, no stranger's text. */
function findRecord(want) {
  if (!want) return null;
  const s = String(want);
  const exact = live.records.get(s);
  if (exact) return exact;
  for (const r of live.records.values()) {
    const k = String(r.short || '');
    if (k && (k.startsWith(s) || s.startsWith(k))) return r;
  }
  return null;
}

/* ---------- tiers ---------- */

function oneBreathSummary(text) {
  /* the question Tier 2 asks Echidna. Short on purpose: her answer is spoken, so it must fit a breath. */
  return [
    'The operator is looking at the phone. In ONE breath - two sentences at most, spoken out loud -',
    'say what the desk just finished and why it matters. No preamble, no lists, no code. Here is the turn:',
    '',
    text.slice(0, 2400),
  ].join('\n');
}

function readEchidnaReply(json) {
  const turns = (json && (json.turns || (json.data && json.data.turns))) || [];
  const last = [...turns].reverse().find((t) => t && t.role === 'echidna');
  return last ? String(last.text || '') : '';
}

async function tier2(r, text) {
  live.counters.tier2 += 1;
  /* Echidna answers in her own session, and at the moment a turn ends that session is often STILL settling — the door
     replies 409 "still answering the last one" and a single attempt would file tier 2 as never-spoken. So the question
     waits for her to be free: 10 s, 20 s, 40 s, 80 s. Nothing else in the chain blocks on it. */
  const waits = [10000, 20000, 40000, 80000];
  let said = '', ms = null, lastWhy = '';
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    const t0 = Date.now();
    const res = await reqJson(ECHIDNA + '/api/say',
      { method: 'POST', body: { text: oneBreathSummary(text) }, timeout: 180000 });
    said = readEchidnaReply(res.json) || (res.json && res.json.text) || '';
    ms = Date.now() - t0;
    if (said) break;
    lastWhy = String((res.json && (res.json.error || res.json.why)) || res.error || ('http ' + res.status));
    const busy = res.status === 409 || /busy|answering/i.test(lastWhy);
    if (!busy || attempt === waits.length) break;
    log('tier2', r.short, 'she is busy — waiting', waits[attempt] + 'ms', lastWhy.slice(0, 60));
    await new Promise((ok) => setTimeout(ok, waits[attempt]));
  }
  if (!said) {
    log('tier2', r.short, 'no reply', lastWhy.slice(0, 80));
    return { ok: false, error: 'no_reply', why: lastWhy };
  }
  r.echidna = { text: said, at: new Date().toISOString(), ms };
  live.counters.published += 1;
  await publish(`echidna.${r.short}.last`, { text: said, at: r.echidna.at, ms });
  log('tier2', r.short, 'answered', said.length, 'chars in', ms + 'ms');
  /* her own door speaks when its voice is on; only speak here if it did not, so one answer is one voice */
  const sp = await reqJson(ECHIDNA + '/api/speak',
    { method: 'POST', body: { text: said }, timeout: 30000 });
  log('tier2', r.short, 'speak', sp.ok ? 'ok' : ('skip ' + String(sp.error || sp.status)));
  return { ok: true, text: said, ms };
}

/** Tier 3 is an ICON AND ONE SENTENCE — her spoken line, cut at its first full stop. */
function sentenceOf(text) {
  const src = String(text || '').replace(/\s+/g, ' ').trim();
  const m = src.match(/^.{12,240}?[.!?](?=\s|$)/);
  return (m ? m[0] : src.slice(0, 200)).trim();
}

/** Page 0 is a STATUS LINE, not a summary of the desk's mood: an active error list when anything is failing,
    and the fleet's own numbers when nothing is. "Nothing new." was furniture — it said the page had nothing to
    say, which is never true while the fleet is running. */
async function fleetFacts() {
  const [menu, pages, procs] = await Promise.all([
    reqJson(MENU + '/api/tree', { timeout: 4000 }),
    reqJson(PORTAL + '/api/pages?persona=agent', { timeout: 4000 }),
    reqJson(PW + '/api/processes', { timeout: 4000 }),
  ]);
  const c = (menu.json && menu.json.counts) || {};
  const up = Number.isFinite(c.up) ? c.up : null;
  const nodes = Number.isFinite(c.nodes) ? c.nodes : null;
  const heads = ((pages.json && pages.json.pages) || []);
  const nextT = String(((heads.find((p) => p.kind === 'next') || {}).title) || '');
  const waitT = String(((heads.find((p) => p.kind === 'waiting') || {}).title) || '');
  const active = (nextT.match(/(\d+)\s*active/i) || [])[1];
  const waiting = (waitT.match(/(\d+)/) || [])[1];
  /* an ERROR IS A FAILED PROCESS FROM THE LAST HALF HOUR — old tombstones in the table are history, not news.
     The miner going down on a node is exactly this shape: the process manager says failed, and the page says so. */
  const since = Date.now() - 30 * 60 * 1000;
  const seen = new Set();
  const failed = [];
  for (const x of ((procs.json && procs.json.processes) || [])) {
    if (String(x.life) !== 'failed') continue;
    if (Number(x.endedAt || 0) < since) continue;
    const name = String(x.name || '?');
    if (seen.has(name)) continue;
    seen.add(name);
    failed.push(`${name} — ${String(x.error || ('exit ' + x.exitCode)).slice(0, 70)}`);
  }
  return { up, nodes, active, waiting, failed };
}

async function buildPage(r, text, model) {
  let f = { up: null, nodes: null, active: null, waiting: null, failed: [] };
  try { f = await fleetFacts(); } catch {}
  const errors = f.failed || [];
  const healthy = (f.up != null && f.nodes != null)
    ? `${f.up}/${f.nodes} Nodes Up${f.active != null ? ' · ' + f.active + ' Active' : ''}${f.waiting != null ? ' · ' + f.waiting + ' Waiting' : ''}`
    : '';
  const bite = errors.length ? errors.slice(0, 3).join('\n') : (healthy || sentenceOf((r.echidna && r.echidna.text) || text));
  return {
    title: bite.slice(0, 90) || 'the desk finished a turn',
    bite, icon: errors.length ? '⚠️' : '🐍', err: errors.length,
    model: model || null, at: new Date().toISOString(), short: r.short,
  };
}

async function tier3(r, text, model) {
  live.counters.tier3 += 1;
  const page = await buildPage(r, text, model);
  r.page = page;
  live.counters.published += 1;
  await publish(`agent.${r.short}.page`, page);
  log('tier3', r.short, 'page', JSON.stringify(page.title).slice(0, 70));
  return page;
}

/* ---------- http ---------- */

function sendJson(res, code, body) {
  const raw = Buffer.from(JSON.stringify(body));
  res.writeHead(code, {
    'content-type': 'application/json', 'content-length': raw.length, 'cache-control': 'no-store',
    /* the phone is served from :8888 and reads :8155 — a different origin, so say so out loud */
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(raw);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (d) => { if (chunks.reduce((n, c) => n + c.length, 0) < 4e6) chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function asJson(txt) {
  try { return JSON.parse(txt || '{}'); } catch { return null; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));
  const p = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-max-age': '600',
    });
    return res.end();
  }

  /* the page the operator opens to watch the mirror without the phone */
  if (method === 'GET' && (p === '/' || p === '/index.html')) {
    const file = path.join(__dirname, '..', 'public', 'index.html');
    fs.readFile(file, (err, buf) => {
      if (err) return sendJson(res, 500, { ok: false, error: 'no page' });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(buf);
    });
    return;
  }

  if (method === 'GET' && (p === '/health' || p === '/api/health')) {
    const listener = await checkGate();
    live.gate = { listener, at: new Date().toISOString(), port: GATE_PORT };
    const rows = [...live.records.values()].map((r) => ({
      short: r.short, session: r.session, agentAt: r.agent.at, echidnaAt: r.echidna.at,
      pageAt: r.page.at, console: r.console.length, chars: r.agent.text.length,
    }));
    return sendJson(res, 200, { ok: true, door: 'AgentBridge', port: PORT, host: HOST,
      gate: live.gate, counters: live.counters, sessions: rows });
  }

  if (method === 'GET' && p === '/api/live') {
    const listener = await checkGate();
    live.gate = { listener, at: new Date().toISOString(), port: GATE_PORT };
    const want = url.searchParams.get('short');
    /* a page that names its session gets THAT session or nothing — the newest record belongs to whoever spoke last,
       and handing it to a phone that asked for another session is how "Nothing new." from a stranger's turn ended
       up in the operator's window. Fallback to newest only when the caller did not name one. */
    const r = want ? findRecord(want) : newestRecord();
    if (!r) return sendJson(res, 200, { ok: true, gate: live.gate, short: null, agent: { text: '', at: null },
      echidna: { text: '', at: null }, page: { bite: '', icon: '🐍', at: null }, console: [], counters: live.counters });
    return sendJson(res, 200, {
      ok: true, gate: live.gate, short: r.short, session: r.session,
      agent: r.agent, echidna: r.echidna, page: r.page, console: r.console, counters: live.counters,
    });
  }

  if (method === 'POST' && p === '/api/agent/console') {
    const body = asJson(await readBody(req));
    if (!body) return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
    const listener = await checkGate();
    if (!listener) { live.counters.dropped_no_listener += 1; return sendJson(res, 200, { ok: true, gated: true }); }
    const r = rec(shortOf(body.session, body.short), body.session);
    const line = String(body.line || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (line) {
      r.console.push({ t: new Date().toISOString(), line });
      if (r.console.length > CONSOLE_MAX) r.console.splice(0, r.console.length - CONSOLE_MAX);
      r.at = new Date().toISOString();
      live.counters.consoles += 1;
    }
    return sendJson(res, 200, { ok: true, gated: false, lines: r.console.length });
  }

  if (method === 'POST' && p === '/api/agent/delta') {
    const body = asJson(await readBody(req));
    if (!body) return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
    const listener = await checkGate();
    if (!listener) { live.counters.dropped_no_listener += 1; return sendJson(res, 200, { ok: true, gated: true }); }
    const r = rec(shortOf(body.session, body.short), body.session);
    live.counters.deltas += 1;
    r.agent = { text: String(body.text || '').slice(0, 200000), seq: Number(body.seq || 0), at: new Date().toISOString() };
    r.at = r.agent.at;
    if (live.counters.deltas % 8 === 1) {
      live.counters.published += 1;
      publish(`agent.${r.short}.live`, { seq: r.agent.seq, text: r.agent.text.slice(-4000), at: r.agent.at }).catch(() => {});
    }
    return sendJson(res, 200, { ok: true, gated: false, seq: r.agent.seq });
  }

  if (method === 'POST' && p === '/api/agent/complete') {
    const body = asJson(await readBody(req));
    if (!body) return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
    const listener = await checkGate();
    if (!listener) { live.counters.dropped_no_listener += 1; return sendJson(res, 200, { ok: true, gated: true }); }
    const r = rec(shortOf(body.session, body.short), body.session);
    const text = String(body.text || '');
    live.counters.completes += 1;
    r.agent = { text, seq: r.agent.seq, at: new Date().toISOString() };
    r.at = r.agent.at;
    r.console.push({ t: r.agent.at, line: '> ' + String(body.user || '').replace(/\s+/g, ' ').slice(0, 160) });
    live.counters.published += 1;
    const pub = await publish(`agent.${r.short}.last`, {
      turn: body.turn || null, text, model: body.model || null, at: r.agent.at,
      user: String(body.user || '').slice(0, 2000),
    });
    log('complete', r.short, text.length, 'chars', 'turn', body.turn || '-', pub.ok ? 'published' : ('publish ' + (pub.error || pub.status)));
    /* Tier 2 then Tier 3, in that order, after the completion is a fact. Not awaited: the turn is already over.
       A turn from Echidna's own session is the ANSWER to a tier-2 question, never a new thing to ask her about —
       asking again is the feedback loop this guard exists to break (see ECHIDNA_SESSION_FILE above). */
    const herOwnTurn = Boolean(body.session) && String(body.session) === echidnaSession();
    if (herOwnTurn) {
      log('complete', r.short, 'echidna own turn — tiers held (a question is not news)');
      return sendJson(res, 200, { ok: true, gated: false, short: r.short, tier2: 'held_echidna', tier3: 'held_echidna', published: pub.ok });
    }
    (async () => {
      try { await tier2(r, text); } catch (e) { log('tier2', r.short, 'failed', String(e && e.message || e)); }
      try { await tier3(r, text, body.model); } catch (e) { log('tier3', r.short, 'failed', String(e && e.message || e)); }
    })();
    return sendJson(res, 200, { ok: true, gated: false, short: r.short, tier2: 'running', tier3: 'queued', published: pub.ok });
  }

  if (method === 'POST' && p === '/api/agent/tier3-now') {
    const body = asJson(await readBody(req)) || {};
    const r = rec(shortOf(body.session, body.short), body.session);
    const page = await tier3(r, String(body.text || r.agent.text), body.model);
    return sendJson(res, 200, { ok: true, page });
  }

  sendJson(res, 404, { ok: false, error: 'no such route', path: p,
    paths: ['/health', '/api/live', '/api/agent/delta', '/api/agent/console', '/api/agent/complete', '/api/agent/tier3-now'] });
});

server.listen(PORT, HOST, () => {
  log('agentbridge up on', HOST + ':' + PORT, '| gate port', GATE_PORT, '| state', STATE, '| echidna', ECHIDNA);
});

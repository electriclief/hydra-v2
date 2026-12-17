#!/usr/bin/env node
/**
 * Store — the document store. One SQLite file, addressed by collection and key.
 *
 * You never write SQL here. The surface is documents:
 *
 *   PUT    /v1/<coll>/<key>      the body IS the document (or {doc:{...}})
 *   GET    /v1/<coll>/<key>      the document, plus its rev and timestamps
 *   DELETE /v1/<coll>/<key>      tombstone — kept, marked, never silently lost
 *   LIST   /v1/<coll>?prefix=&limit=&sort=
 *   FIND   /v1/<coll>?where=kind:preference,tag:x
 *   SEARCH /v1/search?q=&coll=   FTS5, ranked, with snippets
 *   EXPORT /v1/export?coll=      JSONL, one document per line (git and `less` can read it)
 *   POST   /mcp                  JSON-RPC: initialize → tools/list → tools/call
 *
 * Under it: three tables and an FTS index. Collections are created by writing to them. A collection is a namespace,
 * not a schema — a fact document and a profile document can live side by side and share nothing.
 *
 *   node src/main.js --port 8160 --host 0.0.0.0
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { startStatePublisher } = require('./state');

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const HERE = __dirname;
const ROOT = path.resolve(HERE, '..');
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
// V2.1: the Store is the LAN database (hydra.db). --db names its file (a root data dir, never the module tree);
// --node-json points the state branch at the root's node manifest. Defaults keep V2.0's store.db behaviour.
const DB_FILE = path.resolve(argOf('--db', process.env.STORE_DB || path.join(DATA, 'store.db')));
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const PORT = Number(argOf('--port', process.env.STORE_PORT || 8160));
const HOST = argOf('--host', '0.0.0.0');
const started = new Date().toISOString();
let puts = 0, gets = 0, searches = 0;
// gate 3: collection counts are published at the node rung, so a reader scans state instead of asking this door
const STATE_URL = String(argOf('--state', process.env.STORE_STATE || 'http://127.0.0.1:8127')).replace(/\/+$/, '');
const NODE_JSON = argOf('--node-json', process.env.STORE_NODE_JSON || path.join(ROOT, '..', 'Menu', 'data', 'node.json'));
const NODE_REF = (() => {
  try {
    const n = JSON.parse(fs.readFileSync(NODE_JSON, 'utf8'));
    return n && n.ref ? String(n.ref) : null;
  } catch { return null; }
})();

const db = new DatabaseSync(DB_FILE);
db.exec(`
  pragma journal_mode = wal;
  pragma synchronous = normal;
  create table if not exists docs (
    coll       text not null,
    key        text not null,
    json       text not null,
    rev        integer not null default 1,
    created_at real not null,
    updated_at real not null,
    deleted    integer not null default 0,
    hash       text,
    by         text,
    primary key (coll, key)
  );
  create table if not exists collections (name text primary key, docs integer not null default 0, updated_at real);
  create index if not exists docs_coll on docs (coll, deleted);
  create virtual table if not exists docs_fts using fts5 (coll, key, body, tokenize = 'unicode61');
`);

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const nowS = () => Date.now() / 1000;

function tidyColl(coll, key) {
  if (!coll || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(coll)) throw new Error('collection must be a dotted slug');
  if (!key || key.length > 200) throw new Error('key is required (200 chars max)');
}

/* ------------------------------------------------------- gate 2: events through the handler (:8126) */
// A document write is durable and other modules read it, so it belongs in the log, not only in this door's
// console. Fired from put()/forget() themselves so HTTP and MCP take the same path; a missing handler is a
// typed absence — the write still lands and the failure is logged once.
const EVENTS_URL = (process.env.STORE_EVENTS ?? 'http://127.0.0.1:8126').replace(/\/+$/, '');
const STORE_EVENTS = [
  { name: 'store.doc.put', description: 'a document was written or replaced (rev incremented)' },
  { name: 'store.doc.forgotten', description: 'a document was tombstoned' },
];
let emitFailures = 0;
function emit(name, payload) {
  void fetch(`${EVENTS_URL}/api/events/trigger`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, payload, source: 'process' }),
    signal: AbortSignal.timeout(3000),
  }).then((r) => { if (!r.ok) throw new Error(`http_${r.status}`); emitFailures = 0; })
    .catch((e) => { emitFailures += 1; if (emitFailures === 1) log('event', name, `NOT delivered (${EVENTS_URL}): ${e.message}`); });
}
for (const ev of STORE_EVENTS) {
  void fetch(`${EVENTS_URL}/api/events/declare`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ev), signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}

function put(coll, key, doc, by) {
  tidyColl(coll, key);
  const at = nowS();
  const json = JSON.stringify(doc === undefined ? null : doc);
  const row = db.prepare('select rowid, created_at, rev from docs where coll = ? and key = ?').get(coll, key);
  const rev = row ? Number(row.rev) + 1 : 1;
  const created = row ? Number(row.created_at) : at;
  db.prepare(`insert into docs (coll, key, json, rev, created_at, updated_at, deleted, hash, by)
              values (?, ?, ?, ?, ?, ?, 0, ?, ?)
              on conflict (coll, key) do update set
                json = excluded.json, rev = excluded.rev, updated_at = excluded.updated_at,
                deleted = 0, hash = excluded.hash, by = excluded.by`)
    .run(coll, key, json, rev, created, at, sha(json), String(by || '').slice(0, 60));
  const rid = db.prepare('select rowid from docs where coll = ? and key = ?').get(coll, key).rowid;
  db.prepare('delete from docs_fts where rowid = ?').run(rid);
  db.prepare('insert into docs_fts (rowid, coll, key, body) values (?, ?, ?, ?)').run(rid, coll, key, json);
  db.prepare(`insert into collections (name, docs, updated_at) values (?, 1, ?)
              on conflict (name) do update set docs = (select count(*) from docs where coll = ? and deleted = 0),
                                               updated_at = excluded.updated_at`).run(coll, at, coll);
  puts += 1;
  emit('store.doc.put', { coll, key, rev, by: String(by || '').slice(0, 60), bytes: Buffer.byteLength(json) });
  return { ok: true, coll, key, rev, created_at: created, updated_at: at, bytes: Buffer.byteLength(json) };
}

function get(coll, key) {
  tidyColl(coll, key);
  gets += 1;
  const row = db.prepare('select json, rev, created_at, updated_at, deleted, hash, by from docs where coll = ? and key = ?').get(coll, key);
  if (!row) return null;
  if (Number(row.deleted) === 1) return { coll, key, deleted: true, rev: Number(row.rev), updated_at: Number(row.updated_at) };
  return { coll, key, doc: JSON.parse(row.json), rev: Number(row.rev), created_at: Number(row.created_at),
           updated_at: Number(row.updated_at), hash: row.hash, by: row.by || null };
}

function forget(coll, key, by) {
  tidyColl(coll, key);
  const row = db.prepare('select rev from docs where coll = ? and key = ?').get(coll, key);
  if (!row) return null;
  db.prepare('update docs set deleted = 1, updated_at = ?, rev = rev + 1, by = ? where coll = ? and key = ?')
    .run(nowS(), String(by || '').slice(0, 60), coll, key);
  db.prepare('delete from docs_fts where rowid = (select rowid from docs where coll = ? and key = ?)').run(coll, key);
  db.prepare('update collections set docs = (select count(*) from docs where coll = ? and deleted = 0) where name = ?').run(coll, coll);
  emit('store.doc.forgotten', { coll, key, by: String(by || '').slice(0, 60) });
  return { ok: true, coll, key, deleted: true };
}

function list(coll, { prefix = '', limit = 50, sort = '-updated', where = '' } = {}) {
  tidyColl(coll, 'list');
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  const order = sort === 'updated' ? 'updated_at asc' : sort === 'key' ? 'key asc' : 'updated_at desc';
  const rows = db.prepare(`select key, json, rev, created_at, updated_at, hash, by from docs
                             where coll = ? and deleted = 0 and key like ? order by ${order} limit ?`)
    .all(coll, prefix ? prefix.replace(/[%_]/g, (m) => '\\' + m) + '%' : '%', lim);
  let out = rows.map((r) => ({ key: r.key, doc: JSON.parse(r.json), rev: Number(r.rev),
                               updated_at: Number(r.updated_at), hash: r.hash, by: r.by || null }));
  if (where) {
    const tests = where.split(',').map((t) => t.split(':')).filter((p) => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]);
    out = out.filter((r) => tests.every(([k, v]) => String(r.doc && r.doc[k]).toLowerCase() === v.toLowerCase()));
  }
  return { ok: true, coll, count: out.length, docs: out };
}

function search(q, coll = '') {
  searches += 1;
  const text = String(q || '').trim();
  if (!text) return { ok: true, count: 0, hits: [] };
  const safe = text.replace(/["*^:()\-]/g, ' ').split(/\s+/).filter(Boolean).map((t) => `"${t}"*`).join(' OR ');
  try {
    const rows = db.prepare(`select coll, key, snippet(docs_fts, 2, '[', ']', '…', 14) as snip, bm25(docs_fts) as score
                               from docs_fts where docs_fts match ? and (? = '' or coll = ?)
                               order by score limit 40`).all(safe, coll, coll);
    return { ok: true, q: text, count: rows.length,
             hits: rows.map((r) => ({ coll: r.coll, key: r.key, score: Math.round(Number(r.score) * 1000) / 1000, snippet: r.snip })) };
  } catch (e) {
    return { ok: false, error: 'search: ' + e.message };
  }
}

function exportJsonl(coll) {
  tidyColl(coll, 'export');
  const rows = db.prepare('select key, json, rev, created_at, updated_at, deleted from docs where coll = ? order by key').all(coll);
  return rows.map((r) => JSON.stringify({ coll, key: r.key, rev: Number(r.rev), created_at: Number(r.created_at),
                                          updated_at: Number(r.updated_at), deleted: Number(r.deleted),
                                          doc: JSON.parse(r.json) })).join('\n') + (rows.length ? '\n' : '');
}

function snapshot() {
  const docs = db.prepare('select count(*) c from docs where deleted = 0').get().c;
  const tombs = db.prepare('select count(*) c from docs where deleted = 1').get().c;
  const colls = db.prepare('select name, docs, updated_at from collections order by name').all();
  let bytes = 0;
  for (const f of [DB_FILE, DB_FILE + '-wal']) { try { bytes += fs.statSync(f).size; } catch {} }
  return { ok: true, door: 'store', port: PORT, db: DB_FILE, bytes, docs: Number(docs), tombstones: Number(tombs),
           collections: colls.map((c) => ({ name: c.name, docs: Number(c.docs), updated_at: Number(c.updated_at) })),
           puts, gets, searches, started, at: new Date().toISOString() };
}

/* ------------------------------------------------------------------ MCP */

const TOOLS = [
  {
    name: 'memory_put',
    description: 'STORE one document — a fact, a profile, a handoff, a receipt — under a collection and key. Collections are namespaces (user.sophion, session.abc123, cycle.run42), not schemas. Putting the same key again bumps rev and replaces the document; created_at is kept.',
    inputSchema: { type: 'object', properties: {
      coll: { type: 'string', description: 'Collection, dotted slug — e.g. user.sophion.' },
      key: { type: 'string', description: 'Key inside the collection — e.g. profile, or fact.9f2c.' },
      doc: { type: 'object', description: 'The document. Any JSON object: {"text": "...", "at": "...", "source": "..."}.' },
      by: { type: 'string', description: 'Who wrote it (optional, recorded).' } },
      required: ['coll', 'key', 'doc'] },
    run: (a) => put(String(a.coll), String(a.key), a.doc, a.by)
  },
  {
    name: 'memory_get',
    description: 'READ one document by collection and key. A tombstoned key comes back marked deleted rather than missing, so a forgotten thing is never confused with a thing that never existed.',
    inputSchema: { type: 'object', properties: { coll: { type: 'string' }, key: { type: 'string' } }, required: ['coll', 'key'] },
    run: (a) => get(String(a.coll), String(a.key)) || { ok: false, error: 'no such document' }
  },
  {
    name: 'memory_list',
    description: 'LIST a collection, newest-updated first by default. Use prefix to walk one family of keys (prefix "fact." gives every fact). sort: -updated (default), updated, key.',
    inputSchema: { type: 'object', properties: {
      coll: { type: 'string' }, prefix: { type: 'string' }, limit: { type: 'number' },
      sort: { type: 'string', enum: ['-updated', 'updated', 'key'] }, where: { type: 'string', description: 'field:value pairs, comma separated' } },
      required: ['coll'] },
    run: (a) => list(String(a.coll), { prefix: a.prefix || '', limit: a.limit, sort: a.sort || '-updated', where: a.where || '' })
  },
  {
    name: 'memory_search',
    description: 'FULL-TEXT search across documents (SQLite FTS5, ranked, with snippets). Use this to answer "what do we know about X" before asking a person. Omit coll to search everything.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' }, coll: { type: 'string' } }, required: ['q'] },
    run: (a) => search(String(a.q), a.coll ? String(a.coll) : '')
  },
  {
    name: 'memory_forget',
    description: 'TOMBSTONE a document — it stops appearing in list/search but stays on disk with its rev, so a deletion is auditable. Nothing is ever hard-deleted by an agent.',
    inputSchema: { type: 'object', properties: { coll: { type: 'string' }, key: { type: 'string' }, by: { type: 'string' } }, required: ['coll', 'key'] },
    run: (a) => forget(String(a.coll), String(a.key), a.by) || { ok: false, error: 'no such document' }
  }
];

const INSTRUCTIONS = [
  'Store — the durable document store. Collections are namespaces, keys are documents.',
  'Write with memory_put, read with memory_get, walk a family with memory_list (prefix), find things you do not know the key of with memory_search, retire with memory_forget (tombstone).',
  'Memories about a person live under user.<name>.profile and user.<name>.fact.<id>. A session handoff lives under session.<short>.handoff.'
].join('\n');

function mcpCall(msg) {
  const id = msg.id ?? null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  const tool = String(msg.params?.name || '');
  const args = msg.params?.arguments || {};
  switch (msg.method) {
    case 'initialize':
      return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} },
                  serverInfo: { name: 'store', version: '0.1.0' }, instructions: INSTRUCTIONS });
    case 'notifications/initialized': return null;
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const t = TOOLS.find((x) => x.name === tool);
      if (!t) return fail(-32602, `unknown tool: ${tool} — call tools/list`);
      try {
        const out = t.run(args);
        return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: 'refused: ' + e.message }], isError: true });
      }
    }
    default:
      return fail(-32601, `unknown method: ${msg.method}`);
  }
}

/* ------------------------------------------------------------------ http */

function readBody(req, cap = 2 * 1024 * 1024) {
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

const statePub = startStatePublisher({
  stateUrl: STATE_URL, ref: NODE_REF, owner: 'store', intervalMs: 30000, port: PORT, host: HOST,
  onLog: log,
  getSnapshot: () => {
    const s = snapshot();
    return {
      db: s.db,
      bytes: s.bytes,
      docs: s.docs,
      tombstones: s.tombstones,
      collections: s.collections.map((c) => ({ name: c.name, docs: c.docs, updatedAt: c.updated_at })),
      ops: { puts: s.puts, gets: s.gets, searches: s.searches },
      started: s.started,
    };
  },
});

/** V2.1 — Store's own viewer: hydra.db in a browser, one plain table per collection, nothing else. No chrome, no footer. */
function viewerHtml() {
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>hydra.db — viewer</title>',
    '<style>html,body{margin:0;background:#0b0d12;color:#dfe4ee;font:13px/1.4 system-ui,sans-serif}',
    'nav{padding:8px 10px;border-bottom:1px solid #1f2735}nav a{color:#7dd3fc;margin-right:12px;text-decoration:none}',
    'nav a.on{color:#fff;font-weight:600}main{padding:10px}#q{margin:0 0 8px;width:320px;background:#151a23;color:#dfe4ee;border:1px solid #232936;border-radius:4px;padding:4px 6px}',
    'table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #1b2230;padding:5px 8px;text-align:left;vertical-align:top}',
    'th{color:#93a1b5;font-weight:500}td.k{white-space:nowrap;color:#fbbf24}pre{margin:0;white-space:pre-wrap;word-break:break-word;font:12px/1.35 Consolas,monospace}',
    '.muted{color:#7d8798}a.d{color:#7dd3fc;text-decoration:none}</style></head><body>',
    '<nav><span id="cols"></span><span id="meta" class="muted"></span></nav>',
    '<main><input id="q" placeholder="search (FTS5)…"><div id="out" class="muted">loading…</div></main>',
    '<script>',
    '(function(){',
    'var coll="", out=document.getElementById("out"), colsEl=document.getElementById("cols"), meta=document.getElementById("meta");',
    'function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}',
    'function drawCols(all){ colsEl.innerHTML=all.map(function(c){return \'<a href="?coll=\'+encodeURIComponent(c.name)+\'"\'+(c.name===coll?\' class="on"\':\'\')+\'>\'+esc(c.name)+\' (\'+c.docs+\')</a>\'}).join("") }',
    'function drawRows(r){ if(!r.ok){out.textContent=r.error||"error";return} meta.textContent=" · "+r.count+" docs";',
    '  var h=\'<table><thead><tr><th>key</th><th>updated</th><th>doc</th></tr></thead><tbody>\';',
    '  r.docs.forEach(function(d){ h+=\'<tr><td class="k">\'+esc(d.key)+\'</td><td>\'+new Date(d.updated_at*1000).toLocaleString()+\'</td><td><pre>\'+esc(JSON.stringify(d.doc,null,1))+\'</pre></td></tr>\' });',
    '  out.innerHTML=h+\'</tbody></table>\' }',
    'function drawSearch(r){ if(!r.ok){out.textContent=r.error||"error";return}',
    '  var h=\'<table><thead><tr><th>collection</th><th>key</th><th>match</th></tr></thead><tbody>\';',
    '  (r.hits||[]).forEach(function(x){ h+=\'<tr><td><a class="d" href="?coll=\'+encodeURIComponent(x.coll)+\'">\'+esc(x.coll)+\'</a></td><td class="k">\'+esc(x.key)+\'</td><td>\'+esc(x.snippet)+\'</td></tr>\' });',
    '  out.innerHTML=h+\'</tbody></table>\' }',
    'function load(){ fetch("/v1/"+(coll?encodeURIComponent(coll):"")).then(function(r){return r.json()}).then(drawRows).catch(function(e){out.textContent=String(e)}) }',
    'fetch("/v1/collections").then(function(r){return r.json()}).then(function(j){ var all=j.collections||[];',
    '  if(!coll){ var hm=location.search.match(/[?&]coll=([^&]+)/); coll=hm?decodeURIComponent(hm[1]):(all[0]?all[0].name:""); }',
    '  drawCols(all); if(coll) load(); else out.textContent="no collections yet"; })',
    'document.getElementById("q").addEventListener("keydown",function(e){ if(e.key!=="Enter")return; var v=e.target.value.trim(); if(!v){load();return}',
    '  fetch("/v1/search?q="+encodeURIComponent(v)+(coll?"&coll="+encodeURIComponent(coll):"")).then(function(r){return r.json()}).then(function(j){ meta.textContent=" · search"; drawSearch(j) }) })',
    '})();',
    '</script></body></html>'
  ].join('\n');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PUT,DELETE,POST,OPTIONS', 'access-control-allow-headers': 'content-type' }); return res.end(); }
    if (p === '/' || p === '/health') return send(res, 200, snapshot());
    if (p === '/api/state') return send(res, 200, { ok: true, door: 'store', publishing: Boolean(statePub.last()),
      path: statePub.path, state: STATE_URL, last: statePub.last() });
    if (p === '/mcp' && req.method === 'POST') {
      const body = await readBody(req);
      let msg; try { msg = JSON.parse(body || '{}'); } catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'bad json' } }); }
      const reply = mcpCall(msg);
      if (!reply) { res.writeHead(202, { 'content-type': 'text/plain' }); return res.end(); }
      return send(res, 200, reply);
    }
    if (p === '/v1/collections') return send(res, 200, { ok: true, collections: snapshot().collections, docs: snapshot().docs });
    if (p === '/view') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(viewerHtml()); }
    if (p === '/v1/search') return send(res, 200, search(q.get('q'), q.get('coll') || ''));
    if (p === '/v1/export') {
      const coll = q.get('coll') || '';
      try { return send(res, 200, exportJsonl(coll), 'application/x-ndjson; charset=utf-8'); }
      catch (e) { return send(res, 400, { ok: false, error: e.message }); }
    }
    const m = /^\/v1\/([^/]+)(?:\/(.+))?$/.exec(p);
    if (m) {
      const coll = decodeURIComponent(m[1]);
      const key = m[2] ? decodeURIComponent(m[2]) : '';
      try {
        if (req.method === 'GET' && !key) return send(res, 200, list(coll, { prefix: q.get('prefix') || '', limit: q.get('limit'), sort: q.get('sort') || '-updated', where: q.get('where') || '' }));
        if (req.method === 'GET' && key) {
          const r = get(coll, key);
          return r ? send(res, 200, r) : send(res, 404, { ok: false, error: 'no such document', coll, key });
        }
        if (req.method === 'PUT' && key) {
          const body = await readBody(req);
          let doc; try { doc = JSON.parse(body || 'null'); } catch { return send(res, 400, { ok: false, error: 'body must be json' }); }
          const by = String(req.headers['x-store-by'] || 'http');
          const payload = doc && typeof doc === 'object' && 'doc' in doc && Object.keys(doc).length === 1 ? doc.doc : doc;
          return send(res, 200, put(coll, key, payload, by));
        }
        if (req.method === 'DELETE' && key) {
          const r = forget(coll, key, String(req.headers['x-store-by'] || 'http'));
          return r ? send(res, 200, r) : send(res, 404, { ok: false, error: 'no such document', coll, key });
        }
      } catch (e) {
        return send(res, 400, { ok: false, error: e.message });
      }
    }
    return send(res, 404, { ok: false, error: 'nothing here',
      paths: ['/', '/health', '/v1/<coll>', '/v1/<coll>/<key>', '/v1/search?q=', '/v1/export?coll=', '/mcp'] });
  } catch (e) {
    log('error', p, e.message);
    try { send(res, 500, { ok: false, error: e.message }); } catch {}
  }
});

server.listen(PORT, HOST, () => log(`store up on http://${HOST}:${PORT} — ${DB_FILE}`));
process.on('SIGINT', () => { try { db.close(); } catch {} process.exit(0); });
process.on('SIGTERM', () => { try { db.close(); } catch {} process.exit(0); });

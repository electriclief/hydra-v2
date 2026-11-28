#!/usr/bin/env node
/**
 * LiteGraph - the shelf, drawn.
 *
 * A DOOR, and a read-only one: it starts nothing, stops nothing and writes nothing back. Every shape on its canvas
 * comes from the shelf's own surfaces (join.json, DOOR_TABLE, State, ProcessWrapper, Mirror, the Services catalog)
 * plus one scan of each module's source for the ports it actually names. If two sources disagree, the pane is
 * allowed to say so - that disagreement is usually the defect.
 *
 *   node server/main.js --port 8150 --host 0.0.0.0
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildMap, discoverModules, jsonOf } from './map.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = path.resolve(HERE, '..');
const PUBLIC_DIR = path.join(MODULE_DIR, 'public');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

export const options = {
  port: Number(argOf('port', process.env.LITEGRAPH_PORT ?? 8150)),
  host: argOf('host', process.env.LITEGRAPH_HOST ?? '127.0.0.1'),
  moduleRoot: path.resolve(argOf('module-root', process.env.LITEGRAPH_MODULE_ROOT ?? path.resolve(MODULE_DIR, '..'))),
  state: (argOf('state', process.env.LITEGRAPH_STATE ?? 'http://127.0.0.1:8127')).replace(/\/$/, ''),
  pw: (argOf('pw', process.env.LITEGRAPH_PW ?? 'http://127.0.0.1:8125')).replace(/\/$/, ''),
  mirror: (argOf('mirror', process.env.LITEGRAPH_MIRROR ?? 'http://127.0.0.1:8137')).replace(/\/$/, ''),
  services: (argOf('services', process.env.LITEGRAPH_SERVICES ?? 'http://127.0.0.1:8128')).replace(/\/$/, ''),
  ttlMs: Number(argOf('ttl', process.env.LITEGRAPH_TTL_MS ?? 2500)),
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

let cache = { at: 0, map: null, building: null };

/* ── the vision map: a blank sheet the operator fills one piece at a time ───────────────────────────────────────
 * Deliberately NOT derived from the shelf. This is the operator's own drawing: pieces are data in
 * data/visionmap.json, added through POST /api/visionmap, so a piece survives a reload and a restart and can be
 * corrected by editing one JSON object. It starts empty and stays empty until someone names a piece.
 */
const VISIONMAP = path.join(MODULE_DIR, 'data', 'visionmap.json');
const EMPTY_VISIONMAP = { version: 1, at: null, nodes: [], edges: [] };

function readVisionMap() {
  try {
    const doc = JSON.parse(fs.readFileSync(VISIONMAP, 'utf8'));
    return {
      version: 1,
      at: doc.at || null,
      nodes: Array.isArray(doc.nodes) ? doc.nodes : [],
      edges: Array.isArray(doc.edges) ? doc.edges : [],
    };
  } catch {
    return { ...EMPTY_VISIONMAP, nodes: [], edges: [] };
  }
}

function writeVisionMap(doc) {
  const next = { version: 1, at: new Date().toISOString(), nodes: doc.nodes || [], edges: doc.edges || [] };
  fs.mkdirSync(path.dirname(VISIONMAP), { recursive: true });
  const tmp = `${VISIONMAP}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, VISIONMAP);
  return next;
}

function slug(text, fallback) {
  const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s || fallback;
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function clampText(value, max) {
  return String(value == null ? '' : value).slice(0, max);
}

/** A piece's spec is a flat bag of facts: strings, finite numbers and booleans. No nesting, no arrays, no code. */
function cleanSpec(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('spec must be an object');
  const out = {};
  let n = 0;
  for (const [key, raw] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(key)) continue;
    if (++n > 60) break;
    if (typeof raw === 'number') { if (Number.isFinite(raw)) out[key] = raw; }
    else if (typeof raw === 'boolean') out[key] = raw;
    else if (raw != null) out[key] = String(raw).slice(0, 300);
  }
  return out;
}

function applyVisionOp(doc, body) {
  const op = String(body.op || '');
  const nodes = doc.nodes.map((n) => ({ ...n }));
  const edges = doc.edges.map((e) => ({ ...e }));
  const at = (id) => nodes.find((n) => n.id === id);

  if (op === 'add') {
    const given = body.node || {};
    const title = clampText(given.title, 120).trim();
    if (!title) throw new Error('add needs node.title');
    let id = clampText(given.id, 64).trim() || slug(title, 'piece');
    if (at(id)) id = `${id}-${nodes.length + 1}`;
    nodes.push({
      id,
      title,
      kind: clampText(given.kind, 24) || 'note',
      note: clampText(given.note, 2000),
      color: clampText(given.color, 24) || null,
      spec: cleanSpec(given.spec),
      x: Number.isFinite(Number(given.x)) ? Number(given.x) : 120 + (nodes.length % 5) * 260,
      y: Number.isFinite(Number(given.y)) ? Number(given.y) : 120 + Math.floor(nodes.length / 5) * 140,
      w: Number(given.w) || 230,
      h: Number(given.h) || 84,
    });
    return { nodes, edges };
  }
  if (op === 'update' || op === 'move') {
    const target = at(String(body.id || ''));
    if (!target) throw new Error(`no piece: ${body.id}`);
    const patch = body.patch || {};
    if (patch.spec !== undefined) target.spec = cleanSpec(patch.spec);
    if (patch.kind !== undefined) target.kind = clampText(patch.kind, 24) || 'note';
    for (const key of ['title', 'note', 'color', 'x', 'y', 'w', 'h']) {
      if (patch[key] !== undefined) target[key] = ['x', 'y', 'w', 'h'].includes(key) ? Number(patch[key]) : clampText(patch[key], key === 'note' ? 2000 : 120);
    }
    return { nodes, edges };
  }
  if (op === 'remove') {
    const id = String(body.id || '');
    return { nodes: nodes.filter((n) => n.id !== id), edges: edges.filter((e) => e.from !== id && e.to !== id) };
  }
  if (op === 'link') {
    const from = String(body.from || '');
    const to = String(body.to || '');
    if (!at(from) || !at(to)) throw new Error('link needs two existing piece ids');
    if (from === to) throw new Error('a piece cannot point at itself');
    const port = Number.isFinite(Number(body.port)) ? Math.max(0, Math.min(9, Math.trunc(Number(body.port)))) : 0;
    const outPort = Number.isFinite(Number(body.outPort)) ? Math.max(0, Math.min(9, Math.trunc(Number(body.outPort)))) : 0;
    const existing = edges.find((e) => e.from === from && e.to === to);
    if (existing) {
      existing.port = port;
      existing.outPort = outPort;
      if (body.label !== undefined) existing.label = clampText(body.label, 120);
    } else {
      edges.push({ from, to, label: clampText(body.label, 120), port, outPort });
    }
    return { nodes, edges };
  }
  if (op === 'unlink') {
    return { nodes, edges: edges.filter((e) => !(e.from === body.from && e.to === body.to)) };
  }
  if (op === 'reset') return { nodes: [], edges: [] };
  if (op === 'replace') {
    const next = body.doc || {};
    return { nodes: Array.isArray(next.nodes) ? next.nodes : [], edges: Array.isArray(next.edges) ? next.edges : [] };
  }
  throw new Error(`unknown op: ${op || '(none)'} - add | update | move | remove | link | unlink | reset | replace`);
}


async function mapNow(force = false) {
  const fresh = cache.map && Date.now() - cache.at < options.ttlMs;
  if (fresh && !force) return cache.map;
  if (cache.building) return cache.building;
  cache.building = buildMap({ ...options, selfPort: options.port })
    .then((map) => {
      cache = { at: Date.now(), map, building: null };
      return map;
    })
    .catch((err) => {
      cache.building = null;
      throw err;
    });
  return cache.building;
}

function sendJson(res, code, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('not found');
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('not found: ' + rel);
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
}

export function createServer(opts = options) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;
    try {
      if (p === '/health') {
        const map = cache.map;
        return sendJson(res, 200, {
          ok: true,
          door: 'LiteGraph',
          port: opts.port,
          moduleRoot: opts.moduleRoot,
          sources: map ? map.sources : null,
          lastBuildMs: map ? map.stats.buildMs : null,
          nodes: map ? map.nodes.length : null,
          edges: map ? map.edges.length : null,
          at: new Date().toISOString(),
        });
      }
      if (p === '/api/map') {
        const map = await mapNow(url.searchParams.get('fresh') === '1');
        return sendJson(res, 200, map);
      }
      if (p === '/api/visionmap') {
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, doc: readVisionMap() });
        if (req.method === 'POST') {
          const raw = await readBody(req);
          let body = null;
          try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'body is not JSON' }); }
          try {
            const next = applyVisionOp(readVisionMap(), body);
            if (next.nodes.length > 500) throw new Error('cap: 500 pieces on one sheet');
            return sendJson(res, 200, { ok: true, doc: writeVisionMap(next) });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: String((err && err.message) || err) });
          }
        }
        return sendJson(res, 405, { ok: false, error: 'GET or POST' });
      }
      if (p === '/api/modules') {
        return sendJson(res, 200, { ok: true, modules: discoverModules(opts.moduleRoot).map((m) => ({ dir: m.dir, port: m.port, what: m.what })) });
      }
      if (p === '/api/branch') {
        const name = url.searchParams.get('name');
        if (!name) return sendJson(res, 400, { ok: false, error: 'name is required' });
        const answer = await jsonOf(`${opts.state}/api/state/pull?name=${encodeURIComponent(name)}`, 2500);
        return sendJson(res, answer.ok ? 200 : 502, answer.body || { ok: false, error: answer.error });
      }
      if (p.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: `no route: ${req.method} ${p}` });
      if (p === '/visionmap' || p === '/visionmap/') return serveStatic(req, res, '/visionmap.html');
      return serveStatic(req, res, p);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
    }
  });
}

export function start() {
  const server = createServer(options);
  server.on('error', (err) => {
    console.error(`[litegraph] cannot bind ${options.host}:${options.port} - ${err.message}`);
    process.exit(1);
  });
  server.listen(options.port, options.host, () => {
    console.log(`[litegraph] :${options.port} on ${options.host} - module root ${options.moduleRoot}`);
    console.log(`[litegraph] sources state=${options.state} pw=${options.pw} mirror=${options.mirror} services=${options.services}`);
    mapNow(true)
      .then((map) => {
        console.log(`[litegraph] first map: ${map.nodes.length} nodes, ${map.edges.length} edges, ${map.stats.filesScanned} files scanned in ${map.stats.buildMs} ms`);
      })
      .catch((err) => console.error('[litegraph] first map failed:', err.message));
  });
  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) start();

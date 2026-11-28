/**
 * The map: what this shelf is made of, read from the shelf itself - never hand-written.
 *
 * Four independent sources are merged, and the disagreements between them are the interesting part:
 *
 *   1. the FILES   - module/<Name>/join.json and package.json: what a module says it is and which port it wants
 *   2. the TABLE   - Basic_App/electron/main.cjs DOOR_TABLE: what the shell promises to raise at boot
 *   3. the STATE   - node.<ref>.doors in State: what the node last published about itself
 *   4. the PROBE   - GET :<port>/health, and ProcessWrapper's process table: what is answering RIGHT NOW
 *
 * A door that answers but appears in none of 1-3 is an orphan - the operator's rule is that nothing runs unseen.
 * A door that is declared but does not answer is drawn red, never omitted.
 *
 * Edges are not guesses: each module's own source is scanned for `host:port` references, so an arrow exists only
 * where some file on this disk actually names that port. The scan is done once per build; it is a reading, not a
 * dependency graph of everything Hydra could do.
 *
 * Nothing here starts, stops or writes anything. The door is a surface.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKIP_DIR = new Set([
  'node_modules', '.git', '.hermes', 'data', 'data-lan', 'site', 'docs', 'logs',
  'dist', 'build', 'coverage', 'receipts', 'streams', 'thoughts', 'backups', 'sessions',
]);

/** The columns are a reading of the shelf, not a fact in it: change this table to change the drawing. */
export const COLUMNS = [
  { id: 'entry',  label: 'entry · the way in',        dirs: ['Menu', 'Basic_App', 'Electron_Wrapper', 'LiteGraph'] },
  { id: 'work',   label: 'work · what runs',          dirs: ['Scheduler', 'ProcessWrapper', 'ResourceManager', 'Services'] },
  { id: 'root',   label: 'root · state and identity', dirs: ['State', 'StateResolver', 'Mirror', 'Join', 'Core'] },
  { id: 'record', label: 'record · what happened',    dirs: ['Event_Handler', 'Phoenix', 'TrainOfThought', 'SessionDiary', 'Monitor'] },
  { id: 'face',   label: 'face · who speaks',         dirs: ['Echidna', 'TellMom', 'TTS', 'Access', 'CommsNode', 'AudioIn', 'AudioOut', 'VideoIn', 'WakeWord'] },
  { id: 'edge',   label: 'edge · plugs and files',    dirs: ['AppPlug', 'FirstRun', 'StateToFile', 'StateFromFile', 'MinerState', 'Contract'] },
];

const NODE_W = 210;
const NODE_H = 80;
const PAD_X = 24;
const HEADER = 16;
const PITCH_Y = 92;
const PITCH_X = NODE_W + PAD_X * 2 + 18;

const now = () => Date.now();

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function statSafe(file) {
  try { return fs.statSync(file); } catch { return null; }
}

function readRef(moduleRoot) {
  const node = readJson(path.join(moduleRoot, 'Menu', 'data', 'node.json'));
  return node && node.ref ? String(node.ref) : null;
}

/** The node's own LAN address, so "127.0.0.1:8127" and "192.168.1.123:8127" mean the same door. */
function ownAddresses() {
  const out = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '::1']);
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.add(a.address);
    }
  } catch { /* a box with no NIC is still a box */ }
  try { out.add(os.hostname().toLowerCase()); } catch { /* fine */ }
  return out;
}

export function discoverModules(moduleRoot) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(moduleRoot, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'module') continue;
    const dir = path.join(moduleRoot, e.name);
    const join = readJson(path.join(dir, 'join.json'));
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!join && !pkg) continue;
    out.push({
      dir: e.name,
      path: dir,
      join: join || {},
      pkg: pkg || {},
      what: (join && join.what) || (pkg && pkg.description) || '',
      port: Number(join && join.port) || null,
    });
  }
  out.sort((a, b) => a.dir.localeCompare(b.dir));
  return out;
}

/** Read DOOR_TABLE out of the shell source. It is the operator's proof of what is allowed to run. */
export function readDoorTable(moduleRoot) {
  const file = path.join(moduleRoot, 'Basic_App', 'electron', 'main.cjs');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const start = text.indexOf('const DOOR_TABLE');
  if (start < 0) return [];
  const end = text.indexOf('];', start);
  const block = text.slice(start, end > start ? end : undefined);
  const rows = [];
  const re = /\{\s*key:\s*'([^']+)'\s*,\s*dir:\s*'([^']+)'\s*,\s*port:\s*(\d+)/g;
  let m;
  while ((m = re.exec(block))) rows.push({ key: m[1], dir: m[2], port: Number(m[3]), declared: true });
  return rows;
}

export async function jsonOf(url, timeoutMs = 1400) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const started = now();
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    const body = await res.json();
    return { ok: res.ok, status: res.status, body, ms: now() - started, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, body: null, ms: now() - started, error: err && err.name === 'AbortError' ? 'timeout' : String(err && err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function probeHealth(port, timeoutMs = 900) {
  const started = now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: ctl.signal });
    let body = null;
    try { body = await res.json(); } catch { /* a door without JSON /health is still answering */ }
    return { up: res.status < 500, status: res.status, ms: now() - started, health: body };
  } catch {
    return { up: false, status: 0, ms: now() - started, health: null };
  } finally {
    clearTimeout(timer);
  }
}

function portOfProcess(row) {
  const args = Array.isArray(row.args) ? row.args.map(String) : [];
  const i = args.lastIndexOf('--port');
  if (i >= 0 && args[i + 1] && /^\d+$/.test(args[i + 1])) return Number(args[i + 1]);
  const named = /-(\d{4,5})\s*$/.exec(row.name || '');
  return named ? Number(named[1]) : null;
}

function dirOfProcess(row, moduleNames) {
  const cwd = String(row.cwd || '').replace(/\\/g, '/');
  const seg = cwd.split('/').filter(Boolean).pop();
  if (seg && moduleNames.has(seg)) return seg;
  const name = String(row.name || '');
  const hit = name.split('-').find((p) => moduleNames.has(p));
  return hit || null;
}

/* ── the source scan: an edge exists only where a file names the port ───────────────────────────────────────── */

function sourceFiles(dir, base) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIR.has(e.name)) continue;
      out.push(...sourceFiles(full, base));
    } else if (/\.(js|ts|mjs|cjs)$/.test(e.name)) {
      const st = statSafe(full);
      if (st && st.size > 0 && st.size < 320 * 1024) out.push(full);
    }
    if (out.length > 500) break;
  }
  return out;
}

function filesForModule(modulePath) {
  const roots = [];
  const ts = path.join(modulePath, 'public', 'ts');
  if (statSafe(ts)) roots.push(ts);
  for (const r of ['src', 'server', 'electron', 'scripts']) {
    const p = path.join(modulePath, r);
    if (statSafe(p)) roots.push(p);
  }
  // public/js is the build OUTPUT of public/ts. Counting both doubles every edge, so only fall back to it.
  if (!statSafe(ts)) {
    const js = path.join(modulePath, 'public', 'js');
    if (statSafe(js)) roots.push(js);
  }
  const files = [];
  for (const r of roots) files.push(...sourceFiles(r, modulePath));
  let top = [];
  try { top = fs.readdirSync(modulePath, { withFileTypes: true }); } catch { /* fine */ }
  for (const e of top) {
    if (e.isFile() && /\.(js|ts|mjs|cjs)$/.test(e.name)) {
      const st = statSafe(path.join(modulePath, e.name));
      if (st && st.size < 320 * 1024) files.push(path.join(modulePath, e.name));
    }
  }
  return [...new Set(files)];
}

const REF_RE = /(127\.0\.0\.1|localhost|\d{1,3}(?:\.\d{1,3}){3}):(\d{4,5})(\/[^\s'"`)\]}]*)?/g;

function scanCalls(modules, filesByDir) {
  const refs = [];
  for (const m of modules) {
    const files = filesByDir.get(m.dir) || filesForModule(m.path);
    for (const file of files) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      REF_RE.lastIndex = 0;
      let hit;
      while ((hit = REF_RE.exec(text))) {
        const host = hit[1];
        const port = Number(hit[2]);
        if (!port || port < 80) continue;
        let p = hit[3] || '/';
        const cut = p.indexOf('${');
        if (cut >= 0) p = p.slice(0, cut) || '/';
        refs.push({ from: m.dir, host, port, path: p });
      }
    }
  }
  return refs;
}

/* ── layout ──────────────────────────────────────────────────────────────────────────────────────────────────── */

function columnOf(dir) {
  for (const col of COLUMNS) if (col.dirs.includes(dir)) return col.id;
  return 'other';
}

function layout(nodes, groups) {
  const byGroup = new Map();
  for (const n of nodes) {
    if (n.layer !== 'doors') continue;
    if (!byGroup.has(n.group)) byGroup.set(n.group, []);
    byGroup.get(n.group).push(n);
  }
  const order = [...COLUMNS.map((c) => c.id), 'other'];
  const extra = [...byGroup.keys()].filter((g) => !order.includes(g));
  let maxBottom = 40;
  let colIndex = 0;

  order.concat(extra).forEach((gid) => {
    const list = byGroup.get(gid) || [];
    if (!list.length) return;
    const col = COLUMNS.find((c) => c.id === gid);
    const label = col ? col.label : 'other · not yet placed';
    const x = 40 + colIndex * PITCH_X;
    const y = 40;
    const w = NODE_W + PAD_X * 2;
    const h = HEADER + list.length * PITCH_Y + 10;
    groups.push({ id: gid, title: label, x, y, w, h, kind: 'column' });
    list.forEach((n, row) => {
      n.x = x + PAD_X;
      n.y = y + HEADER + row * PITCH_Y;
      n.w = NODE_W;
      n.h = NODE_H;
    });
    maxBottom = Math.max(maxBottom, y + h);
    colIndex += 1;
  });

  const band = (layer, title, cols, pitchY, w, h) => {
    const list = nodes.filter((n) => n.layer === layer);
    if (!list.length) return;
    const startY = maxBottom + 64;
    const rows = Math.ceil(list.length / cols);
    const x = 40;
    const bh = HEADER + rows * pitchY + 10;
    groups.push({ id: layer, title, x, y: startY, w: cols * (w + 22) + PAD_X, h: bh, kind: 'band' });
    list.forEach((n, i) => {
      n.x = x + PAD_X + (i % cols) * (w + 22);
      n.y = startY + HEADER + Math.floor(i / cols) * pitchY;
      n.w = w;
      n.h = h;
    });
    maxBottom = startY + bh;
  };

  band('peers', 'lan · the other boxes', 4, 88, NODE_W, NODE_H);
  band('services', 'services · what this shelf can make', 4, 88, NODE_W, NODE_H);
  band('external', 'external · ports that are not doors', 5, 74, 200, 64);
  band('branches', 'state · what this node remembers right now', 6, 62, 200, 52);
}

/* ── build ───────────────────────────────────────────────────────────────────────────────────────────────────── */

export async function buildMap(opts) {
  const t0 = now();
  const timing = {};
  const mark = (name) => { timing[name] = now() - t0; };
  const moduleRoot = opts.moduleRoot;
  const modules = discoverModules(moduleRoot);
  const filesByDir = new Map(modules.map((m) => [m.dir, filesForModule(m.path)]));
  const moduleNames = new Set(modules.map((m) => m.dir));
  const ref = opts.ref || readRef(moduleRoot) || 'unknown';
  const declared = readDoorTable(moduleRoot);
  const addresses = ownAddresses();

  const [pubAnswer, procAnswer, svcAnswer, lanAnswer, stateAnswer] = await Promise.all([
    jsonOf(`${opts.state}/api/state/pull?name=node.${ref}.doors`),
    jsonOf(`${opts.pw}/api/processes`),
    jsonOf(`${opts.services}/api/services`),
    jsonOf(`${opts.mirror}/api/lan.json`),
    jsonOf(`${opts.state}/api/state`),
  ]);

  const sources = {
    state: { ok: stateAnswer.ok, error: stateAnswer.error },
    published: { ok: pubAnswer.ok && !!(pubAnswer.body && pubAnswer.body.ok), error: pubAnswer.error },
    pw: { ok: procAnswer.ok, error: procAnswer.error },
    services: { ok: svcAnswer.ok, error: svcAnswer.error },
    mirror: { ok: lanAnswer.ok, error: lanAnswer.error },
    sourceScan: { ok: true, error: null },
  };

  const pubDoors = (pubAnswer.body && pubAnswer.body.content && Array.isArray(pubAnswer.body.content.doors))
    ? pubAnswer.body.content.doors
    : [];
  mark('sources');
  const procs = (procAnswer.body && Array.isArray(procAnswer.body.processes)) ? procAnswer.body.processes : [];
  const liveProcs = procs.filter((p) => p.life === 'running');
  const services = (svcAnswer.body && Array.isArray(svcAnswer.body.services)) ? svcAnswer.body.services : [];
  const lanNodes = (lanAnswer.body && Array.isArray(lanAnswer.body.nodes)) ? lanAnswer.body.nodes : [];
  const stateEntries = (stateAnswer.body && Array.isArray(stateAnswer.body.entries)) ? stateAnswer.body.entries : [];

  // port -> module dir, from everything that claims a port
  const ownerByPort = new Map();
  for (const m of modules) if (m.port) ownerByPort.set(m.port, m.dir);
  for (const d of declared) if (d.port && !ownerByPort.has(d.port) && moduleNames.has(d.dir)) ownerByPort.set(d.port, d.dir);
  for (const d of pubDoors) if (d.port && !ownerByPort.has(d.port) && moduleNames.has(d.name)) ownerByPort.set(Number(d.port), d.name);

  const procByDir = new Map();
  const procByPort = new Map();
  for (const p of liveProcs) {
    const port = portOfProcess(p);
    const dir = dirOfProcess(p, moduleNames);
    if (port) procByPort.set(port, p);
    if (dir) procByDir.set(dir, p);
  }

  // every port any source knows about gets probed once
  const ports = new Set();
  for (const [port] of ownerByPort) ports.add(port);
  for (const d of declared) if (d.port) ports.add(d.port);
  for (const d of pubDoors) if (d.port) ports.add(Number(d.port));
  for (const [port] of procByPort) ports.add(port);
  const selfPort = Number(opts.selfPort);
  if (selfPort) ports.add(selfPort);

  const health = new Map();
  await Promise.all([...ports].map(async (port) => {
    health.set(port, port === selfPort ? { up: true, status: 200, ms: 0, health: null } : await probeHealth(port));
  }));
  mark('probes');

  const nodes = [];
  const nodeById = new Map();
  const push = (n) => { nodes.push(n); nodeById.set(n.id, n); return n; };

  for (const m of modules) {
    const port = m.port
      || (declared.find((d) => d.dir === m.dir) || {}).port
      || (pubDoors.find((d) => d.name === m.dir) || {}).port
      || (procByDir.get(m.dir) ? portOfProcess(procByDir.get(m.dir)) : null)
      || null;
    const h = port ? health.get(Number(port)) : null;
    const proc = (port && procByPort.get(Number(port))) || procByDir.get(m.dir) || null;
    const pub = pubDoors.find((d) => d.name === m.dir) || null;
    const isDeclared = declared.some((d) => d.dir === m.dir);
    const up = h ? !!h.up : false;
    const tags = [];
    if (port && up && !isDeclared) tags.push('answering, not in DOOR_TABLE');
    if (isDeclared && port && !up) tags.push('declared, not answering');
    if (proc && !isDeclared) tags.push('running, not declared');
    if (pub && port && !pub.up && up) tags.push('published as down');
    if (pub && port && pub.up && !up) tags.push('published as up');
    const n = push({
      id: `door:${m.dir}`,
      layer: 'doors',
      group: columnOf(m.dir),
      title: m.dir,
      kind: port ? 'door' : 'lib',
      port: port ? Number(port) : null,
      up,
      latencyMs: h ? h.ms : null,
      status: h ? (up ? (h.ms < 50 ? 'fast' : h.ms < 400 ? 'ok' : 'slow') : 'down') : 'no port',
      pid: proc ? proc.pid : null,
      since: proc ? proc.spawnedAt : null,
      what: m.what,
      declared: isDeclared,
      published: !!pub,
      running: !!proc,
      wiredAtBoot: m.join.wiredAtBoot === true,
      tags,
      self: m.dir === 'LiteGraph',
    });
    n.statusText = port
      ? `:${port} · ${up ? `up ${h.ms}ms` : 'DOWN'}`
      : 'library · no port';
  }

  // declared in the table but no module folder on disk (a typo or a moved module) - still drawn
  for (const d of declared) {
    if (moduleNames.has(d.dir)) continue;
    const h = health.get(d.port);
    push({
      id: `door:${d.dir}`,
      layer: 'doors',
      group: columnOf(d.dir),
      title: d.dir,
      kind: 'door',
      port: d.port,
      up: !!(h && h.up),
      latencyMs: h ? h.ms : null,
      status: h && h.up ? 'ok' : 'down',
      statusText: `:${d.port} · declared, no module folder`,
      what: 'DOOR_TABLE names this door but no module folder exists',
      declared: true, published: false, running: false, wiredAtBoot: true,
      tags: ['declared, no folder'],
    });
  }

  // a running process whose folder is not a module: an orphan by definition
  for (const p of liveProcs) {
    const dir = dirOfProcess(p, moduleNames);
    if (dir) continue;
    const port = portOfProcess(p);
    if (!port) continue;
    const h = health.get(port);
    push({
      id: `proc:${p.id}`,
      layer: 'doors',
      group: 'other',
      title: p.name || `pid ${p.pid}`,
      kind: 'process',
      port,
      up: !!(h && h.up),
      latencyMs: h ? h.ms : null,
      status: h && h.up ? 'up' : 'down',
      statusText: `:${port} · running, unknown folder`,
      what: `process ${p.id} (tag ${p.tag}) in ${p.cwd || 'no cwd'}`,
      declared: false, published: false, running: true, wiredAtBoot: false,
      tags: ['running, not a module'],
    });
  }

  // services: definitions, not processes
  const selfNode = lanNodes.find((n) => n.ref === ref);
  const readyBySlug = new Map(((selfNode && selfNode.services) || []).map((s) => [s.slug || s.name, s]));
  for (const s of services) {
    const ready = readyBySlug.get(s.name);
    push({
      id: `svc:${s.name}`,
      layer: 'services',
      title: s.name,
      kind: 'service',
      group: 'services',
      port: null,
      up: ready ? !!ready.ready : null,
      latencyMs: null,
      status: ready ? (ready.ready ? 'ready' : 'not ready') : 'published only',
      statusText: ready ? (ready.ready ? 'ready on this node' : 'not ready') : 'no offer published',
      what: s.what || '',
      provider: s.provider || '',
      modes: s.modes || [],
      karma: s.karma,
      declared: true, published: !!ready, running: false, wiredAtBoot: false,
      tags: [],
    });
  }

  // state branches under this node's ref
  const prefix = `node.${ref}.`;
  for (const e of stateEntries) {
    if (!e.path || !e.path.startsWith(prefix)) continue;
    const branch = e.path.slice(prefix.length);
    const ageS = e.updatedAt ? Math.max(0, Math.round((now() - Date.parse(e.updatedAt)) / 1000)) : null;
    push({
      id: `branch:${e.path}`,
      layer: 'branches',
      title: branch,
      kind: 'branch',
      group: 'branches',
      path: e.path,
      up: ageS !== null && ageS < 300,
      latencyMs: null,
      status: ageS === null ? 'unknown' : ageS < 60 ? `${ageS}s` : ageS < 3600 ? `${Math.round(ageS / 60)}m` : `${Math.round(ageS / 3600)}h`,
      statusText: `updated ${ageS === null ? '?' : ageS < 60 ? `${ageS}s` : ageS < 3600 ? `${Math.round(ageS / 60)}m` : `${Math.round(ageS / 3600)}h`} ago`,
      keys: (e.shape || []).slice(0, 8),
      ageS,
      what: (e.shape || []).join(', '),
      serving: e.serving || null,
      declared: true, published: true, running: false, wiredAtBoot: false,
      tags: [],
    });
  }

  // peers, straight from Mirror
  const peerByIp = new Map();
  for (const p of lanNodes) {
    if (p.ref === ref) continue;
    const id = `peer:${p.ref}`;
    if (p.ip) peerByIp.set(p.ip, id);
    push({
      id,
      layer: 'peers',
      title: `${p.ref}`,
      kind: 'peer',
      group: 'lan',
      ref: p.ref,
      ip: p.ip || null,
      port: 8127,
      up: p.verdict === 'alive',
      latencyMs: null,
      status: p.verdict || 'unknown',
      statusText: `${p.ip || '?'} · ${p.verdict || '?'}`,
      what: [p.gpu, p.doors ? `${p.doors.up}/${p.doors.count} doors` : null, Array.isArray(p.services) ? `${p.services.length} services` : (Number.isFinite(p.services) ? `${p.services} services` : null)].filter(Boolean).join(' · '),
      doors: p.doors || null,
      services: Array.isArray(p.services) ? p.services.length : p.services,
      declared: true, published: true, running: false, wiredAtBoot: false,
      tags: p.verdict === 'alive' ? [] : [p.verdict || 'unseen'],
    });
  }

  // the scan itself
  const calls = scanCalls(modules, filesByDir);
  mark('scan');
  // ports named by source but owned by no door (a model server, an app): probe once, in parallel
  const unknownPorts = new Set();
  for (const c of calls) {
    if (addresses.has(c.host) && c.port && !ownerByPort.has(c.port) && !health.has(c.port)) unknownPorts.add(c.port);
  }
  await Promise.all([...unknownPorts].map(async (port) => health.set(port, await probeHealth(port, 500))));

  const edges = new Map();
  const addEdge = (from, to, kind, label, live) => {
    if (!from || !to || from === to) return;
    const key = `${from}>${to}`;
    const prev = edges.get(key);
    if (prev) {
      prev.count += 1;
      if (label && label.length > (prev.label || '').length) prev.label = label;
      return;
    }
    edges.set(key, { from, to, kind, label: label || '/', count: 1, live: live !== false });
  };

  for (const c of calls) {
    const local = addresses.has(c.host);
    let to = null;
    if (local) {
      const dir = ownerByPort.get(c.port);
      if (dir) to = `door:${dir}`;
    } else {
      to = peerByIp.get(c.host) || null;
    }
    if (!to && local) {
      // a port that is not a door: keep it, but as an external node, once
      const id = `ext:${c.port}`;
      if (!nodeById.has(id)) {
        const h = health.get(c.port);
        const up = h ? !!h.up : false;
        push({
          id, layer: 'external', title: `:${c.port}`, kind: 'external', group: 'external',
          port: c.port, up, latencyMs: null, status: up ? 'answering' : 'closed',
          statusText: `127.0.0.1:${c.port} · ${up ? 'answering' : 'closed'}`,
          what: 'a port named by Hydra source that no door owns (a model server, an app)',
          declared: false, published: false, running: false, wiredAtBoot: false, tags: ['not a door'],
        });
      }
      to = `ext:${c.port}`;
    }
    if (!to) continue;
    const target = nodeById.get(to);
    addEdge(`door:${c.from}`, to, 'http', c.path, target ? target.up !== false : true);
  }

  for (const s of services) {
    addEdge('door:Services', `svc:${s.name}`, 'service', 'declares', true);
    addEdge(`svc:${s.name}`, 'door:Basic_App', 'service', 'runs through', true);
  }
  // No State -> branch edges: every branch hangs off one node, so the arrows would be a fan of 30 lines that says
  // only "State holds these" - which the band's own title already says. Branches are grouped, not wired.
  // Same for Mirror -> peer: the LAN band is the statement, and eight dashed lines across the sheet are noise.

  const groups = [];
  layout(nodes, groups);

  const doors = nodes.filter((n) => n.layer === 'doors');
  const stats = {
    doors: doors.length,
    up: doors.filter((n) => n.port && n.up).length,
    down: doors.filter((n) => n.port && !n.up).length,
    noPort: doors.filter((n) => !n.port).length,
    declared: declared.length,
    answeringNotDeclared: doors.filter((n) => n.port && n.up && !n.declared).length,
    services: services.length,
    branches: nodes.filter((n) => n.layer === 'branches').length,
    peers: lanNodes.filter((p) => p.ref !== ref).length,
    peersAlive: lanNodes.filter((p) => p.ref !== ref && p.verdict === 'alive').length,
    external: nodes.filter((n) => n.layer === 'external').length,
    edges: edges.size,
    calls: [...edges.values()].reduce((a, e) => a + e.count, 0),
    filesScanned: modules.reduce((a, m) => a + (filesByDir.get(m.dir) || []).length, 0),
    buildMs: 0,
    timing,
  };

  const answer = {
    ok: true,
    at: new Date().toISOString(),
    ref,
    selfPort: selfPort || null,
    moduleRoot,
    sources,
    stats,
    groups,
    nodes,
    edges: [...edges.values()],
  };
  stats.buildMs = now() - t0;
  return answer;
}

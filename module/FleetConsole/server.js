import http from 'node:http';
import fs from 'node:fs';
import * as pty from 'node-pty';

const HERE = new URL('.', import.meta.url);
const cfg = JSON.parse(fs.readFileSync(new URL('config.json', HERE), 'utf8'));
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const strip = (s) => s.replace(ANSI, '');
const stripCtl = (s) => strip(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

const targets = new Map();
for (const t of cfg.targets) {
  targets.set(t.ref, {
    ...t,
    ring: [],
    clients: new Set(),
    state: { current: null, previous: null, lastPollAt: null, lastPollOk: false, error: null },
    proc: null,
    startedAt: null,
  });
}

function logLine(t, line, stream = 'out') {
  const rec = { t: new Date().toISOString(), line, stream };
  t.ring.push(rec);
  if (t.ring.length > cfg.logRing) t.ring.shift();
  const payload = `data: ${JSON.stringify(rec)}\n\n`;
  for (const res of t.clients) {
    try { res.write(payload); } catch { t.clients.delete(res); }
  }
}

function feed(t, chunk) {
  const text = stripCtl(String(chunk)).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (const line of text.split('\n')) if (line.trim()) logLine(t, line, 'out');
}

function fmtHash(hs) {
  const n = Number(hs) || 0;
  const units = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i += 1; }
  return `${v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

function start(t) {
  if (!t.enabled) return;
  if (t.proc) return;
  logLine(t, `[relay] ssh -tt ${t.user}@${t.ip} -> cmd /c ${t.bat}`, 'svc');
  const term = pty.spawn(cfg.ssh, [
    '-tt',
    '-i', cfg.key,
    '-o', 'IdentitiesOnly=yes',
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'LogLevel=ERROR',
    '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=3',
    `${t.user}@${t.ip}`,
    `cmd /c ${t.bat}`,
  ], { name: 'xterm-color', cols: 140, rows: 40, cwd: cfg.cwd });
  t.proc = term;
  t.startedAt = new Date().toISOString();
  term.onData((d) => feed(t, d));
  term.onExit(({ exitCode, signal }) => {
    logLine(t, `[relay] ssh exited code=${exitCode} signal=${signal}`, 'svc');
    t.proc = null;
  });
}

async function poll(t) {
  if (!t.enabled) return;
  t.state.lastPollAt = new Date().toISOString();
  try {
    const r = await fetch(`http://${t.ip}:${t.apiPort}/summary`, { signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    const alg = (j.algorithms && j.algorithms[0]) || {};
    const pool = alg.pool || {};
    const shares = alg.shares || {};
    const hr = alg.hashrate || {};
    const h1 = Number(hr['1min'] || hr['15min'] || 0);
    const snap = {
      at: new Date().toISOString(),
      algo: alg.name || null,
      pool: pool.pool || null,
      wallet: pool.wallet || null,
      shares_total: Number(shares.accepted ?? 0),
      shares_rejected: Number(shares.rejected ?? 0),
      hashrate_hs: h1,
      hashrate: fmtHash(h1),
      pool_latency_ms: Number(pool.latency || 0),
      miner_uptime_s: Number(j.mining_time || 0),
    };
    t.state.previous = t.state.current;
    t.state.current = snap;
    t.state.lastPollOk = true;
    t.state.error = null;
    publish(t, snap);
  } catch (e) {
    t.state.lastPollOk = false;
    t.state.error = e.message;
  }
}

async function publish(t, snap) {
  const content = {
    at: snap.at,
    algo: snap.algo,
    rate: snap.hashrate_hs,
    rateHuman: snap.hashrate,
    unit: 'H/s',
    accepted: snap.shares_total,
    rejected: snap.shares_rejected,
    pool: snap.pool,
    wallet: snap.wallet,
    uptime: snap.miner_uptime_s,
    latency: snap.pool_latency_ms,
    source: t.stateUrl ? 'miner-console' : 'relay-123',
    via: t.stateUrl ? null : `ssh from 123 (${t.ip})`,
    previous: t.state.previous
      ? { at: t.state.previous.at, accepted: t.state.previous.shares_total, rate: t.state.previous.hashrate_hs }
      : null,
  };
  const url = t.stateUrl || cfg.lanState;
  const name = t.stateName || (t.stateUrl ? `node.${t.ref}.miner` : `lan.node.${t.ref}.miner`);
  try {
    const r = await fetch(`${url}/api/state/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, content }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) logLine(t, `[relay] state ${name} -> HTTP ${r.status}`, 'svc');
  } catch (e) {
    logLine(t, `[relay] state ${name} failed: ${e.message}`, 'svc');
  }
}

const PAGE = (ref) => `<!doctype html>
<html><head><meta charset="utf-8"><title>fleet console</title>
<style>
  :root { --bg:#070b10; --panel:#0d141c; --line:#1b2836; --text:#cfd9e4; --muted:#718395; --accent:#5ad2a0; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:12px ui-monospace,Consolas,monospace; }
  header { position:sticky; top:0; background:var(--panel); border-bottom:1px solid var(--line); padding:10px 14px; display:flex; gap:18px; flex-wrap:wrap; align-items:baseline; }
  header b { font-size:18px; color:var(--accent); }
  header .k { color:var(--muted); font-size:10px; letter-spacing:.08em; text-transform:uppercase; }
  .tabs { display:flex; gap:6px; padding:8px 14px 0; flex-wrap:wrap; }
  .tabs a { color:var(--muted); text-decoration:none; border:1px solid var(--line); border-bottom:none; padding:6px 10px; border-radius:6px 6px 0 0; }
  .tabs a.on { color:var(--accent); background:var(--panel); }
  #log { padding:10px 14px 60px; white-space:pre-wrap; word-break:break-all; line-height:1.45; }
  #log .err { color:#e06c75; } #log .svc { color:#d7a85a; }
  a { color:var(--accent); }
  .dot { display:inline-block; width:8px; height:8px; border-radius:50%; background:#3d5062; margin-right:6px; }
  .dot.ok { background:#5ad2a0; } .dot.bad { background:#e06c75; }
</style></head>
<body>
<header>
  <div><div class="k">fleet</div><b id="fleet">—</b></div>
  <div><div class="k">node</div><b id="node">${ref || 'all'}</b></div>
  <div><div class="k">hashrate</div><b id="hashrate">—</b></div>
  <div><div class="k">accepted</div><b id="accepted">—</b> <span id="permin" style="color:#718395"></span></div>
  <div><div class="k">algo</div><b id="algo" style="font-size:13px">—</b> <span id="pool" style="color:#718395"></span></div>
  <div><a href="/">all consoles</a> · <a href="/api/state">state json</a></div>
</header>
<div class="tabs" id="tabs"></div>
<pre id="log"></pre>
<script>
const REF = ${JSON.stringify(ref || null)};
const logEl = document.getElementById('log');
let pinned = true, es = null;
logEl.addEventListener('scroll', () => { pinned = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 30; });
function add(rec) {
  const d = document.createElement('div');
  d.className = rec.stream || 'out';
  d.textContent = rec.t.slice(11, 19) + '  ' + rec.line;
  logEl.appendChild(d);
  while (logEl.childElementCount > 2500) logEl.removeChild(logEl.firstChild);
  if (pinned) logEl.scrollTop = logEl.scrollHeight;
}
function openTab(ref) {
  if (es) { es.close(); es = null; }
  logEl.innerHTML = '';
  if (!ref) return;
  fetch('/api/log/' + ref + '?tail=400').then(r => r.json()).then(list => list.forEach(add));
  es = new EventSource('/log/' + ref);
  es.onmessage = (e) => { try { add(JSON.parse(e.data)); } catch {} };
}
async function state() {
  try {
    const s = await (await fetch('/api/state')).json();
    const list = Object.values(s.targets || {});
    document.getElementById('fleet').textContent = list.filter(x => x.alive).length + '/' + list.length + ' alive';
    const t = REF ? s.targets[REF] : list[0];
    if (t) {
      const c = t.current || {};
      document.getElementById('node').textContent = t.ref;
      document.getElementById('hashrate').textContent = c.hashrate || '—';
      document.getElementById('accepted').textContent = c.shares_total ?? '—';
      document.getElementById('permin').textContent = c.shares_per_min == null ? '' : ('· ' + c.shares_per_min + '/min');
      document.getElementById('algo').textContent = c.algo || '—';
      document.getElementById('pool').textContent = c.pool || '';
    }
    const tabs = document.getElementById('tabs');
    tabs.innerHTML = '';
    for (const x of list) {
      const a = document.createElement('a');
      a.href = '/node/' + x.ref;
      a.textContent = x.ref;
      if (x.ref === REF) a.className = 'on';
      tabs.appendChild(a);
    }
  } catch {}
}
state(); setInterval(state, 4000);
openTab(REF);
</script></body></html>`;

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj, null, 2));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const mLog = url.pathname.match(/^\/log\/([^/]+)$/);
  const mNode = url.pathname.match(/^\/node\/([^/]+)$/);
  const mApiLog = url.pathname.match(/^\/api\/log\/([^/]+)$/);

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PAGE(null));
  }
  if (mNode) {
    const t = targets.get(decodeURIComponent(mNode[1]));
    if (!t) return json(res, 404, { ok: false, error: 'no such target' });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PAGE(t.ref));
  }
  if (mApiLog) {
    const t = targets.get(decodeURIComponent(mApiLog[1]));
    if (!t) return json(res, 404, { ok: false, error: 'no such target' });
    const tail = Math.max(1, Math.min(2000, Number(url.searchParams.get('tail')) || 200));
    return json(res, 200, t.ring.slice(-tail));
  }
  if (mLog) {
    const t = targets.get(decodeURIComponent(mLog[1]));
    if (!t) return json(res, 404, { ok: false, error: 'no such target' });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': connected\n\n');
    t.clients.add(res);
    req.on('close', () => t.clients.delete(res));
    return;
  }
  const mCtl = url.pathname.match(/^\/api\/(kill|start)\/([^/]+)$/);
  if (mCtl) {
    const t = targets.get(decodeURIComponent(mCtl[2]));
    if (!t) return json(res, 404, { ok: false, error: 'no such target' });
    if (mCtl[1] === 'kill') {
      if (t.proc) { try { t.proc.kill(); } catch {} }
      return json(res, 200, { ok: true, killed: t.ref });
    }
    start(t);
    return json(res, 200, { ok: true, started: t.ref, ssh: !!t.proc });
  }
  if (url.pathname === '/api/state') {
    const out = {};
    for (const [ref, t] of targets) {
      out[ref] = {
        ref, ip: t.ip, enabled: !!t.enabled, ssh: !!t.proc, startedAt: t.startedAt,
        alive: t.state.lastPollOk, lastPollAt: t.state.lastPollAt, error: t.state.error,
        current: t.state.current, previous: t.state.previous,
      };
    }
    return json(res, 200, { ok: true, at: new Date().toISOString(), targets: out });
  }
  if (url.pathname === '/health') {
    const out = {};
    for (const [ref, t] of targets) out[ref] = { ssh: !!t.proc, api: t.state.lastPollOk };
    return json(res, 200, { ok: true, port: cfg.port, targets: out });
  }
  return json(res, 404, { ok: false, error: 'not found' });
});

server.listen(cfg.port, cfg.host, () => {
  console.log(`fleet console  http://${cfg.host}:${cfg.port}/`);
  console.log(`state api      http://${cfg.host}:${cfg.port}/api/state`);
  for (const t of targets.values()) start(t);
  setInterval(() => { for (const t of targets.values()) poll(t); }, cfg.stateIntervalMs);
  for (const t of targets.values()) poll(t);
});

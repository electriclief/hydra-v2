import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import * as pty from 'node-pty';

const HERE = new URL('.', import.meta.url);
const cfg = JSON.parse(fs.readFileSync(new URL('config.json', HERE), 'utf8'));

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const strip = (s) => s.replace(ANSI, '');

const ring = [];
const clients = new Set();
const samples = [];              // { t, accepted } for shares/min
const state = { current: null, previous: null, lastPollAt: null, lastPollOk: false };
let miner = null;
let attached = false;

function logLine(line, stream = 'out') {
  const rec = { t: new Date().toISOString(), line, stream };
  ring.push(rec);
  if (ring.length > cfg.logRing) ring.shift();
  const payload = `data: ${JSON.stringify(rec)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

/** the miner writes through the Windows console, not a pipe — feed it a pty and split its screen into lines */
function feed(chunk, stream = 'out') {
  const text = strip(String(chunk)).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (const line of text.split('\n')) if (line.trim()) logLine(line, stream);
}

function fmtHash(hs) {
  const n = Number(hs) || 0;
  const units = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i += 1; }
  return `${v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

function probeApi(timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: cfg.apiPort, path: '/summary', timeout }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function snapshotFrom(j) {
  const alg = (j.algorithms && j.algorithms[0]) || {};
  const pool = alg.pool || {};
  const shares = alg.shares || {};
  const hr = alg.hashrate || {};
  const h1 = Number(hr['1min'] || hr['15min'] || (hr.gpu && hr.gpu.total) || 0);
  const accepted = Number(shares.accepted ?? shares.total ?? 0);
  const rejected = Number(shares.rejected ?? 0);

  const now = Date.now();
  samples.push({ t: now, accepted });
  while (samples.length && samples[0].t < now - 90000) samples.shift();
  let perMin = null;
  const old = samples.find((s) => s.t <= now - 55000);
  if (old) perMin = Math.max(0, accepted - old.accepted);

  return {
    at: new Date(now).toISOString(),
    algo: alg.name || null,
    pool: pool.pool || null,
    wallet: pool.wallet || null,
    shares_total: accepted,
    shares_rejected: rejected,
    shares_per_min: perMin,
    hashrate_hs: h1,
    hashrate: fmtHash(h1),
    pool_latency_ms: Number(pool.latency || 0),
    pool_uptime_s: Number(pool.uptime || 0),
    miner_uptime_s: Number(j.mining_time || 0),
    source: 'miner-api',
  };
}

async function poll() {
  const j = await probeApi(3000);
  state.lastPollAt = new Date().toISOString();
  state.lastPollOk = !!j;
  if (!j) return;
  const snap = snapshotFrom(j);
  state.previous = state.current;
  state.current = snap;
  publish(snap);
}

/** the tiny object goes into the real State door — Mirror reads node.<ref>.miner from there and republishes it up */
async function publish(snap) {
  if (!cfg.stateUrl || !cfg.stateName) return;
  const content = {
    at: snap.at,
    algo: snap.algo,
    rate: snap.hashrate_hs,
    rateHuman: snap.hashrate,
    unit: 'H/s',
    accepted: snap.shares_total,
    rejected: snap.shares_rejected,
    perMin: snap.shares_per_min,
    pool: snap.pool,
    wallet: snap.wallet,
    uptime: snap.miner_uptime_s,
    latency: snap.pool_latency_ms,
    source: 'miner-console',
    previous: state.previous
      ? {
        at: state.previous.at,
        accepted: state.previous.shares_total,
        rate: state.previous.hashrate_hs,
        rateHuman: state.previous.hashrate,
      }
      : null,
  };
  try {
    const res = await fetch(`${cfg.stateUrl}/api/state/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: cfg.stateName, content }),
    });
    if (!res.ok) logLine(`[service] state register answered ${res.status}`, 'svc');
  } catch (e) {
    logLine(`[service] state register failed: ${e.message}`, 'svc');
  }
}

function killMiner() {
  if (!miner) return;
  try { if (miner.term) miner.term.kill(); } catch {}
  try { spawn('taskkill', ['/PID', String(miner.pid), '/T', '/F'], { windowsHide: true }); } catch {}
}

async function ensureMiner() {
  const existing = await probeApi(800);
  if (existing) {
    attached = true;
    logLine(`[service] miner api already answers on :${cfg.apiPort} — attaching, not spawning a second one`, 'svc');
    return;
  }
  logLine(`[service] launching under a pty: ${cfg.miner.exe}`, 'svc');
  logLine(`[service] ${cfg.miner.args.join(' ')}`, 'svc');
  try {
    const term = pty.spawn(cfg.miner.exe, cfg.miner.args, {
      name: 'xterm-color',
      cols: 140,
      rows: 40,
      cwd: cfg.miner.cwd,
      env: process.env,
    });
    miner = { pid: term.pid, term };
    term.onData((d) => feed(d, 'out'));
    term.onExit(({ exitCode, signal }) => {
      logLine(`[service] miner exited code=${exitCode} signal=${signal}`, 'svc');
      miner = null;
    });
    logLine(`[service] miner pid ${term.pid}`, 'svc');
    return;
  } catch (e) {
    logLine(`[service] pty failed: ${e.message} — falling back to a pipe (the miner may stay silent there)`, 'svc');
  }
  const child = spawn(cfg.miner.exe, cfg.miner.args, {
    cwd: cfg.miner.cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  miner = { pid: child.pid, child };
  child.stdout.on('data', (d) => feed(d, 'out'));
  child.stderr.on('data', (d) => feed(d, 'err'));
  child.on('exit', (code, signal) => {
    logLine(`[service] miner exited code=${code} signal=${signal}`, 'svc');
    miner = null;
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function page(res, html) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

const CONSOLE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>miner console</title>
<style>
  :root { --bg:#070b10; --panel:#0d141c; --line:#1b2836; --text:#cfd9e4; --muted:#718395; --accent:#5ad2a0; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:12px ui-monospace,Consolas,monospace; }
  header { position:sticky; top:0; background:var(--panel); border-bottom:1px solid var(--line); padding:12px 16px; display:flex; gap:26px; flex-wrap:wrap; align-items:baseline; }
  header b { font-size:20px; color:var(--accent); }
  header .k { color:var(--muted); font-size:10px; letter-spacing:.08em; text-transform:uppercase; }
  header .u { color:#3d5062; font-size:11px; }
  #log { padding:12px 16px 60px; white-space:pre-wrap; word-break:break-all; line-height:1.45; }
  #log .err { color:#e06c75; }
  #log .svc { color:#d7a85a; }
  .pill { border:1px solid var(--line); border-radius:99px; padding:3px 10px; color:var(--muted); }
  a { color:var(--accent); }
</style></head>
<body>
<header>
  <div><div class="k">hashrate</div><b id="hashrate">—</b></div>
  <div><div class="k">accepted</div><b id="accepted">—</b></div>
  <div><div class="k">rejected</div><b id="rejected">—</b> <span class="u" id="permin"></span></div>
  <div><div class="k">algo</div><b id="algo" style="font-size:14px">—</b> <span class="u" id="pool"></span></div>
  <div><div class="k">last ping</div><b id="ping" style="font-size:14px">—</b> <span class="u" id="undo"></span></div>
  <div class="pill"><a href="/state">state api</a> · <a href="/api/state">json</a></div>
</header>
<pre id="log"></pre>
<script>
const logEl = document.getElementById('log');
let pinned = true;
logEl.addEventListener('scroll', () => { pinned = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 30; });
function add(rec, cls) {
  const d = document.createElement('div');
  d.className = cls || rec.stream;
  d.textContent = rec.t.slice(11, 19) + '  ' + rec.line;
  logEl.appendChild(d);
  while (logEl.childElementCount > 2000) logEl.removeChild(logEl.firstChild);
  if (pinned) logEl.scrollTop = logEl.scrollHeight;
}
fetch('/api/log?tail=300').then(r => r.json()).then(list => list.forEach(r => add(r)));
const es = new EventSource('/log');
es.onmessage = (e) => { try { add(JSON.parse(e.data)); } catch {} };
es.onerror = () => {};
async function state() {
  try {
    const s = await (await fetch('/api/state')).json();
    const c = s.current || {};
    document.getElementById('hashrate').textContent = c.hashrate || '—';
    document.getElementById('accepted').textContent = c.shares_total ?? '—';
    document.getElementById('rejected').textContent = c.shares_rejected ?? '—';
    document.getElementById('permin').textContent = c.shares_per_min == null ? '' : ('· ' + c.shares_per_min + '/min');
    document.getElementById('algo').textContent = c.algo || '—';
    document.getElementById('pool').textContent = c.pool || '';
    document.getElementById('ping').textContent = s.lastPollAt ? s.lastPollAt.slice(11, 19) : '—';
    document.getElementById('undo').textContent = s.previous ? ('prev ' + (s.previous.shares_total ?? '?') + ' shares') : '';
  } catch {}
}
state(); setInterval(state, 3000);
</script>
</body></html>`;

const STATE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>miner state</title>
<style>
  :root { --bg:#070b10; --panel:#0d141c; --line:#1b2836; --text:#cfd9e4; --muted:#718395; --accent:#5ad2a0; }
  body { margin:0; background:var(--bg); color:var(--text); font:13px ui-monospace,Consolas,monospace; padding:22px; }
  h1 { font-size:15px; font-weight:600; color:var(--accent); letter-spacing:.04em; }
  table { border-collapse:collapse; margin:10px 0 26px; min-width:520px; }
  td { border-top:1px solid var(--line); padding:6px 12px; vertical-align:top; }
  td:first-child { color:var(--muted); width:190px; }
  .muted { color:var(--muted); font-size:11px; }
  a { color:var(--accent); }
</style></head>
<body>
<h1>miner state · current and the one before it</h1>
<table id="cur"></table>
<div class="muted">previous snapshot (undo 1 deep)</div>
<table id="prev"></table>
<div class="muted"><a href="/">console</a> · <a href="/api/state">raw json</a> · every 3 s</div>
<script>
function rows(el, obj) {
  el.innerHTML = '';
  if (!obj) { el.innerHTML = '<tr><td>(none yet)</td><td></td></tr>'; return; }
  for (const [k, v] of Object.entries(obj)) {
    const tr = document.createElement('tr');
    const a = document.createElement('td'); a.textContent = k;
    const b = document.createElement('td'); b.textContent = v == null ? '—' : String(v);
    tr.append(a, b); el.appendChild(tr);
  }
}
async function draw() {
  try {
    const s = await (await fetch('/api/state')).json();
    rows(document.getElementById('cur'), s.current);
    rows(document.getElementById('prev'), s.previous);
  } catch {}
}
draw(); setInterval(draw, 3000);
</script>
</body></html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') return page(res, CONSOLE_HTML);
  if (url.pathname === '/state') return page(res, STATE_HTML);
  if (url.pathname === '/api/state') {
    return json(res, 200, {
      current: state.current,
      previous: state.previous,
      lastPollAt: state.lastPollAt,
      lastPollOk: state.lastPollOk,
      pollIntervalMs: cfg.stateIntervalMs,
      miner: { pid: miner ? miner.pid : null, alive: !!miner, attached },
    });
  }
  if (url.pathname === '/api/log') {
    const tail = Math.max(1, Math.min(2000, Number(url.searchParams.get('tail')) || 200));
    return json(res, 200, ring.slice(-tail));
  }
  if (url.pathname === '/log') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/health') {
    return json(res, 200, {
      ok: true,
      port: cfg.port,
      miner: { pid: miner ? miner.pid : null, attached },
      api: { port: cfg.apiPort, answers: state.lastPollOk },
    });
  }
  return json(res, 404, { ok: false, error: 'not found' });
});

function shutdown() {
  logLine('[service] shutting down', 'svc');
  killMiner();
  setTimeout(() => process.exit(0), 400);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(cfg.port, cfg.host, async () => {
  console.log(`miner console  http://${cfg.host}:${cfg.port}/`);
  console.log(`state api      http://${cfg.host}:${cfg.port}/api/state`);
  console.log(`state page     http://${cfg.host}:${cfg.port}/state`);
  await ensureMiner();
  poll();
  setInterval(poll, cfg.stateIntervalMs);
});

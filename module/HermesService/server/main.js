/**
 * HermesService - the module that makes a node "hermes ready" and says so.
 *
 * One question it answers from State: which nodes have Hermes, at what version, is it running, and is the
 * brain it is pointed at a LOCAL llama.cpp model or a cloud provider? That last one is a variable of the
 * hermes service (module/Services/services/hermes.js) and is read from the node's own config.yaml, never
 * guessed:  provider == "custom" and base_url on 127.0.0.1 / localhost / the LAN means a local model is
 * picked; anything else is a cloud brain and is reported as such.
 *
 *   GET  /health                     this door, no upstream calls
 *   GET  /api/status[?fresh=1]       every configured node, scanned over SSH (20 s cache)
 *   GET  /api/nodes                  the fleet list with ip + online, for a menu or a script
 *   POST /api/install {ref}          git clone/pull the repo on the node, then pip install -e
 *   POST /api/start   {ref}          run the node's hermes-service task (creates it on first use)
 *   POST /api/stop    {ref}          end the task and the hermes processes
 *   POST /mcp                        MCP: hermes_status / hermes_install / hermes_start / hermes_stop
 *
 * Two rules it keeps:
 *   1. No node is assumed reachable. SSH failure is a typed row (online:false, error), not an empty list.
 *   2. Installs are reported by the node, never by this door's optimism: the command output comes back with
 *      the exit code, and a missing git or python is named.
 *
 * It publishes into State every scan: hermes.service (the fleet view) and node.<ref>.hermes (per node), so
 * the Menu, the tree and any small model read the same facts without ssh access of their own.
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CONFIG_FILE = join(ROOT, 'config.json');
const PORT = Number(argOf('--port', process.env.PORT || 8151));
const HOST = argOf('--host', process.env.HOST || '0.0.0.0');

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(name + '='));
  return eq ? eq.split('=').slice(1).join('=') : fallback;
}

const config = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
const STATE = process.env.HYDRA_STATE_URL || config.stateUrl || 'http://127.0.0.1:8127';
const CACHE_MS = Math.max(2000, Number(config.cacheMs || 20000));
const NODES = Array.isArray(config.nodes) ? config.nodes : [];
const KEY = config.sshKey;

const cache = { at: 0, rows: null, scanning: null };

/** Run one PowerShell script on a node over SSH; returns {ok, code, out}. */
function onNode(node, script, timeoutMs = 30000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const args = [
    '-i', KEY,
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'ConnectTimeout=6',
    '-o', 'ServerAliveInterval=5',
    `${node.user}@${node.host}`,
    `powershell -NoProfile -EncodedCommand ${encoded}`,
  ];
  return new Promise((resolve) => {
    const p = spawn('ssh', args, { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      clearTimeout(timer);
      const noise = /WARNING: connection is not using|post-quantum|store now|openssh\.com|may need to be upgraded/;
      const clean = (s) => s.split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !noise.test(l) && !/^#</.test(l) && !/^<(\?xml|Objs|\/Objs|\/)/.test(l) && !/^(CLIXML|Objs|S )/.test(l))
        .join('\n');
      resolve({ ok: code === 0, code, out: clean(out), err: clean(err) });
    });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, code: -1, out: '', err: String(e.message || e) }); });
  });
}

/**
 * One round trip per node: identity, install, running state, and the brain it is pointed at.
 * All of it is facts the node reports about itself.
 */
const PROBE = `
$ErrorActionPreference = 'SilentlyContinue'
$dir = '${(config.installDir || 'C:/AI/hermes/hermes-agent').replace(/\\/g, '/')}'
$h = Join-Path $env:LOCALAPPDATA 'hermes'
$cfg = Join-Path $h 'config.yaml'
$prov = $null; $mod = $null; $url = $null
if (Test-Path $cfg) {
  foreach ($l in (Get-Content $cfg -TotalCount 14)) {
    if (-not $prov -and $l -match '^\\s*provider:\\s*(.+)$') { $prov = $Matches[1].Trim() }
    if (-not $url  -and $l -match '^\\s*base_url:\\s*(.+)$') { $url  = $Matches[1].Trim() }
    if (-not $mod  -and $l -match '^\\s*default:\\s*(.+)$')   { $mod  = $Matches[1].Trim() }
  }
}
$models = @()
foreach ($root in @('C:\\AI\\models', 'C:\\llm', (Join-Path $env:USERPROFILE 'Desktop\\llm'), (Join-Path $env:USERPROFILE 'Desktop\\llms'), 'C:\\Users\\User\\Desktop\\llms')) {
  if (Test-Path $root) {
    $models += Get-ChildItem $root -Recurse -Filter *.gguf -File | Select-Object -First 8 |
      ForEach-Object { [ordered]@{ path = $_.FullName; gb = [math]::Round($_.Length / 1GB, 2) } }
  }
}
$task = $null
$tq = schtasks /query /tn '${config.taskName || 'hermes-service'}' /fo list 2>$null
if ($LASTEXITCODE -eq 0) { $task = (($tq | Select-String 'Status').Line -replace '.*:\\s*', '').Trim() }
[ordered]@{
  host = $env:COMPUTERNAME
  hermesDir = (Test-Path $dir)
  sha = $(try { if (Test-Path (Join-Path $dir '.git')) { [string]((& git -c safe.directory=* -C $dir rev-parse --short HEAD 2>$null) | Select-Object -First 1) } else { $null } } catch { $null })
  dirty = $(try { if (Test-Path (Join-Path $dir '.git')) { @(& git -c safe.directory=* -C $dir status --porcelain 2>$null).Count } else { $null } } catch { $null })
  python = $(try { ((& python --version 2>&1) | Out-String).Trim() } catch { $null })
  git = $(try { ((& git --version 2>&1) | Out-String).Trim() } catch { $null })
  onPath = $(try { (Get-Command hermes -ErrorAction Stop).Source } catch { $null })
  running = @(Get-Process hermes -ErrorAction SilentlyContinue).Count
  llamaRunning = @(Get-Process llama-server -ErrorAction SilentlyContinue).Count
  task = $task
  modelProvider = $prov
  modelDefault = $mod
  modelBaseUrl = $url
  models = @($models)
} | ConvertTo-Json -Depth 6 -Compress
`;

function isLocalBrain(provider, baseUrl) {
  if (!baseUrl) return false;
  // A local brain is an ADDRESS fact, not a provider label: if Hermes is pointed at loopback or the LAN,
  // a llama.cpp on some box is answering. Named custom providers ("1660-gemma") count the same as "custom".
  return /127\.0\.0\.1|localhost|0\.0\.0\.0|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+/i.test(String(baseUrl));
}

async function scanNode(node) {
  const at = new Date().toISOString();
  const r = await onNode(node, PROBE, 25000);
  // A Windows probe can exit non-zero while still having printed the JSON (a cmdlet's $? leaks into the
  // exit code). Parse first; only call the node offline when there is no reading at all.
  let j = null;
  try {
    const line = r.out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
    if (line) j = JSON.parse(line);
  } catch { j = null; }
  if (!j) {
    return {
      ref: node.ref, host: node.host, note: node.note || null, at,
      online: false, error: (r.err || r.out || `ssh exit ${r.code}`).split('\n').slice(-2).join(' ') || `ssh exit ${r.code}`,
      hermes: { installed: false, sha: null, dirty: null, python: null, git: null, onPath: null, running: 0, task: null },
      llama: { running: 0, models: [] },
      model: { provider: null, default: null, baseUrl: null, local: false, pickedModel: null },
    };
  }
  const models = Array.isArray(j.models) ? j.models : j.models ? [j.models] : [];
  const local = isLocalBrain(j.modelProvider, j.modelBaseUrl);
  return {
    ref: node.ref,
    host: node.host,
    note: node.note || null,
    hostname: j.host || null,
    at,
    online: true,
    error: null,
    hermes: {
      // "installed" means Hermes is reachable on this node at all: the managed clone, or an install that was
      // already there (three of the four nodes already had one under %LOCALAPPDATA%\hermes). `managed` keeps
      // the difference visible instead of pretending this door created it.
      installed: j.hermesDir === true || Boolean(j.onPath),
      managed: j.hermesDir === true,
      sha: j.sha ? String(j.sha) : null,
      dirty: typeof j.dirty === 'number' ? j.dirty : null,
      python: j.python || null,
      git: j.git || null,
      onPath: j.onPath || null,
      running: Number(j.running || 0),
      task: j.task || null,
    },
    llama: { running: Number(j.llamaRunning || 0), models },
    model: {
      provider: j.modelProvider || null,
      default: j.modelDefault || null,
      baseUrl: j.modelBaseUrl || null,
      local,
      pickedModel: local ? (j.modelDefault || null) : null,
    },
  };
}

async function status(fresh = false) {
  const now = Date.now();
  if (!fresh && cache.rows && now - cache.at < CACHE_MS) return { at: new Date(cache.at).toISOString(), cached: true, rows: cache.rows };
  if (cache.scanning) return cache.scanning;
  cache.scanning = (async () => {
    const rows = await Promise.all(NODES.map((n) => scanNode(n)));
    cache.rows = rows;
    cache.at = Date.now();
    cache.scanning = null;
    publish(rows).catch(() => {});
    return { at: new Date(cache.at).toISOString(), cached: false, rows };
  })();
  return cache.scanning;
}

async function put(name, content) {
  const res = await fetch(`${STATE}/api/state/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, content }),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`state answered HTTP ${res.status}`);
}

async function publish(rows) {
  const fleet = {
    version: '0.1.0',
    at: new Date().toISOString(),
    nodes: rows.length,
    online: rows.filter((r) => r.online).length,
    installed: rows.filter((r) => r.hermes.installed).length,
    running: rows.filter((r) => r.hermes.running > 0).length,
    localModel: rows.filter((r) => r.model.local).length,
    rows: rows.map((r) => ({
      ref: r.ref, host: r.host, online: r.online,
      installed: r.hermes.installed, managed: r.hermes.managed, sha: r.hermes.sha, running: r.hermes.running,
      provider: r.model.provider, model: r.model.default, local: r.model.local,
    })),
  };
  await put('hermes.service', fleet);
  for (const r of rows) {
    await put(`node.${r.ref}.hermes`, {
      ref: r.ref, host: r.host, at: r.at, online: r.online,
      installed: r.hermes.installed, sha: r.hermes.sha, dirty: r.hermes.dirty,
      running: r.hermes.running, task: r.hermes.task,
      provider: r.model.provider, model: r.model.default, baseUrl: r.model.baseUrl,
      local: r.model.local, models: r.llama.models.length, llamaRunning: r.llama.running,
      error: r.error,
    });
  }
}

/**
 * The install runs ON the node as its own scheduled task, writing a log, because a clone + pip install is
 * minutes of work and an SSH session held open for it times out (measured: gvtx980 dropped at ~3 min with
 * "Connection to 192.168.1.134 port 22 timed out"). The door starts the task, then polls the log for DONE.
 */
const INSTALL_SCRIPT = (cfg, pyPath) => `
$ErrorActionPreference = 'Continue'
$log = 'C:\\AI\\hermes\\install.log'
New-Item -ItemType Directory -Force 'C:\\AI\\hermes' | Out-Null
function W($m) { $l = ('{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $m); $l | Out-File $log -Append -Encoding utf8; Write-Host $l }
'START' | Out-File $log -Encoding utf8
$dir = '${cfg.installDir}'
$repo = '${cfg.repo}'
$py = '__PY__'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { W 'NO_GIT'; 'DONE ok=2' | Out-File $log -Append -Encoding utf8; exit 2 }
if (-not (Test-Path $dir)) {
  W ('clone ' + $repo)
  git clone --depth 1 $repo $dir *>&1 | Tee-Object -FilePath $log -Append
  if ($LASTEXITCODE -ne 0) { W 'CLONE_FAILED'; 'DONE ok=3' | Out-File $log -Append -Encoding utf8; exit 3 }
} else {
  W 'fetch + reset'
  git -c safe.directory=* -C $dir fetch --depth 1 origin main *>&1 | Tee-Object -FilePath $log -Append
  git -c safe.directory=* -C $dir reset --hard origin/main *>&1 | Tee-Object -FilePath $log -Append
  if ($LASTEXITCODE -ne 0) { W 'FETCH_FAILED'; 'DONE ok=4' | Out-File $log -Append -Encoding utf8; exit 4 }
}
if (-not $py -or -not (Test-Path $py)) { W 'NO_PYTHON'; 'DONE ok=5' | Out-File $log -Append -Encoding utf8; exit 5 }
W ('pip install -e via ' + $py)
& $py -m pip install -e $dir --disable-pip-version-check *>&1 | Tee-Object -FilePath $log -Append
if ($LASTEXITCODE -ne 0) { W ('PIP_FAILED ' + $LASTEXITCODE); 'DONE ok=6' | Out-File $log -Append -Encoding utf8; exit 6 }
W ('sha ' + (& git -C $dir rev-parse --short HEAD))
'DONE ok=0' | Out-File $log -Append -Encoding utf8
`;

/**
 * Write the installer to the node and start it as a task; returns immediately.
 * The task runs as SYSTEM, whose PATH has no Python (measured on gvtx980), so the interpreter is resolved in
 * the SSH user's own context first and baked into the script as an absolute path.
 */
const RUN_INSTALL = (cfg, scriptText) => {
  const b64 = Buffer.from(scriptText, 'utf8').toString('base64');
  return `
$ErrorActionPreference = 'Continue'
$py = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $py) { $py = (Get-Command python3 -ErrorAction SilentlyContinue).Source }
New-Item -ItemType Directory -Force 'C:\\AI\\hermes' | Out-Null
$script = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))
$script = $script.Replace('__PY__', $py)
[IO.File]::WriteAllText('C:\\AI\\hermes\\install.ps1', $script)
'PY=' + $py
schtasks /create /tn 'hermes-install' /tr "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\AI\\hermes\\install.ps1" /sc once /st 00:00 /ru SYSTEM /rl HIGHEST /f 2>&1
schtasks /run /tn 'hermes-install' 2>&1
'STARTED'
`;
};

const POLL_INSTALL = `
$log = 'C:\\AI\\hermes\\install.log'
if (-not (Test-Path $log)) { 'NOLOG'; exit 0 }
$tail = Get-Content $log -Tail 60 -ErrorAction SilentlyContinue
$done = ($tail | Select-String '^DONE ok=' | Select-Object -Last 1)
if ($done) { 'DONE ' + $done.Line } else { 'RUNNING' }
($tail | Select-Object -Last 12) -join "\`n"
`;

const START = (cfg) => `
$ErrorActionPreference = 'Continue'
$name = '${cfg.taskName}'
$q = schtasks /query /tn $name /fo list 2>$null
if ($LASTEXITCODE -ne 0) {
  schtasks /create /tn $name /tr "cmd /c hermes" /sc onlogon /it /f 2>&1
}
schtasks /run /tn $name 2>&1
if ($LASTEXITCODE -ne 0) { 'RUN_FAILED'; exit 2 }
'STARTED'
`;

const STOP = (cfg) => `
$ErrorActionPreference = 'Continue'
schtasks /end /tn '${cfg.taskName}' 2>&1
Get-Process hermes -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
'STOPPED'
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(data);
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

function findNode(ref) {
  return NODES.find((n) => n.ref === ref || n.host === ref) || null;
}

const MCP_TOOLS = [
  {
    name: 'hermes_status',
    description: 'Which nodes have Hermes, at what version, running or not, and whether the brain is a local llama.cpp model. One call, every configured node.',
    inputSchema: { type: 'object', properties: { fresh: { type: 'boolean' } } },
  },
  {
    name: 'hermes_install',
    description: 'Install or update Hermes on one node (git clone/reset + pip install -e). Returns the node output and exit code.',
    inputSchema: { type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] },
  },
  {
    name: 'hermes_start',
    description: 'Start Hermes on a node as the hermes-service task (created on first use), or stop it.',
    inputSchema: { type: 'object', properties: { ref: { type: 'string' }, action: { type: 'string', enum: ['start', 'stop'] } }, required: ['ref'] },
  },
];

function statusText(s) {
  const lines = [`HERMES ${s.at} · ${s.rows.filter((r) => r.online).length}/${s.rows.length} nodes answering`];
  for (const r of s.rows) {
    if (!r.online) { lines.push(`${r.ref}  OFFLINE  ${r.host}  ${r.error || ''}`); continue; }
    const h = r.hermes;
    lines.push(`${r.ref}  ${r.host}  ${h.installed ? (h.managed ? `managed ${h.sha || '?'}` : 'installed (pre-existing)') + `${h.dirty ? ` (+${h.dirty} dirty)` : ''}` : 'NOT installed'}  ${h.running > 0 ? 'running' : 'stopped'}  task:${h.task || 'none'}  brain:${r.model.local ? `LOCAL ${r.model.default || ''}` : `${r.model.provider || '?'}/${r.model.default || '?'}`}  llama:${r.llama.running > 0 ? 'up' : 'down'} (${r.llama.models.length} gguf)`);
  }
  return lines.join('\n');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = url.pathname;
  try {
    if (p === '/health') {
      return send(res, 200, { ok: true, door: 'hermes-service', nodes: NODES.length, port: PORT, state: STATE });
    }
    if (p === '/api/status' || p === '/api/nodes') {
      const s = await status(url.searchParams.get('fresh') === '1');
      return send(res, 200, { ok: true, ...s });
    }
    if (p === '/api/status.txt') {
      const s = await status(url.searchParams.get('fresh') === '1');
      return send(res, 200, statusText(s), 'text/plain; charset=utf-8');
    }
    if (p === '/api/install' && req.method === 'POST') {
      const body = await readBody(req);
      const node = findNode(body.ref);
      if (!node) return send(res, 400, { ok: false, error: `no such node: ${body.ref}` });
      const cfg = { installDir: String(config.installDir).replace(/\\/g, '/'), repo: config.repo };
      const started = await onNode(node, RUN_INSTALL(cfg, INSTALL_SCRIPT(cfg)), 45000);
      if (!started.ok) return send(res, 200, { ok: false, ref: node.ref, code: started.code, output: (started.out + '\n' + started.err).trim().slice(-2000) });
      const deadline = Date.now() + 480000;
      let last = '';
      while (Date.now() < deadline) {
        await sleep(6000);
        const poll = await onNode(node, POLL_INSTALL, 20000);
        last = (poll.out + '\n' + poll.err).trim();
        if (/^DONE ok=/m.test(last)) break;
      }
      cache.at = 0;
      const done = /DONE ok=(\d+)/.exec(last);
      return send(res, 200, { ok: done ? done[1] === '0' : false, ref: node.ref, host: node.host, code: done ? Number(done[1]) : null, output: last.slice(-4000) });
    }
    if ((p === '/api/start' || p === '/api/stop') && req.method === 'POST') {
      const body = await readBody(req);
      const node = findNode(body.ref);
      if (!node) return send(res, 400, { ok: false, error: `no such node: ${body.ref}` });
      const cfg = { taskName: config.taskName || 'hermes-service' };
      const r = await onNode(node, p === '/api/start' ? START(cfg) : STOP(cfg), 60000);
      cache.at = 0;
      return send(res, 200, { ok: r.ok, ref: node.ref, code: r.code, output: (r.out + '\n' + r.err).trim().slice(-2000) });
    }
    if (p === '/mcp' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.method === 'initialize') {
        return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'hermes-service', version: '0.1.0' } } });
      }
      if (body.method === 'tools/list') {
        return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { tools: MCP_TOOLS } });
      }
      if (body.method === 'tools/call') {
        const name = body.params?.name;
        const args = body.params?.arguments || {};
        if (name === 'hermes_status') {
          const s = await status(args.fresh === true);
          return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: statusText(s) }] } });
        }
        if (name === 'hermes_install') {
          const node = findNode(args.ref);
          if (!node) return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `no such node: ${args.ref}` }] } });
          const cfg = { installDir: String(config.installDir).replace(/\\/g, '/'), repo: config.repo };
          const started = await onNode(node, RUN_INSTALL(cfg, INSTALL_SCRIPT(cfg)), 45000);
          if (!started.ok) return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `${node.ref} could not start the installer (exit ${started.code})\n${started.out}` }] } });
          const deadline = Date.now() + 480000;
          let last = '';
          while (Date.now() < deadline) {
            await sleep(6000);
            const poll = await onNode(node, POLL_INSTALL, 20000);
            last = (poll.out + '\n' + poll.err).trim();
            if (/^DONE ok=/m.test(last)) break;
          }
          cache.at = 0;
          const done = /DONE ok=(\d+)/.exec(last);
          return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { isError: !(done && done[1] === '0'), content: [{ type: 'text', text: `${node.ref} ${done ? `DONE ok=${done[1]}` : 'still running'}\n${last.slice(-3000)}` }] } });
        }
        if (name === 'hermes_start') {
          const node = findNode(args.ref);
          if (!node) return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `no such node: ${args.ref}` }] } });
          const cfg = { taskName: config.taskName || 'hermes-service' };
          const r = await onNode(node, args.action === 'stop' ? STOP(cfg) : START(cfg), 60000);
          cache.at = 0;
          return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { isError: !r.ok, content: [{ type: 'text', text: `${node.ref} exit ${r.code}\n${(r.out + '\n' + r.err).trim().slice(-2000)}` }] } });
        }
        return send(res, 200, { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `unknown tool: ${name}` }] } });
      }
      return send(res, 200, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'method not found' } });
    }
    if (p === '/' || p === '/index.html') {
      const s = await status(false);
      const rows = s.rows.map((r) => {
        const h = r.hermes;
        const state = !r.online ? '<b class="bad">OFFLINE</b>' : h.managed ? (h.running > 0 ? '<b class="ok">running</b>' : '<b class="ok">installed</b>') : h.installed ? '<span class="warn">on PATH</span>' : '<b class="warn">not installed</b>';
        const brain = r.model.local ? `<b class="ok">LOCAL</b> ${r.model.default || ''}` : `${r.model.provider || '—'}/${r.model.default || '—'}`;
        return `<tr><td>${r.ref}</td><td>${r.host}</td><td>${state}</td><td>${h.sha || '—'}</td><td>${brain}</td><td>${r.llama.running > 0 ? 'up' : 'down'} · ${r.llama.models.length} gguf</td><td>${r.error ? String(r.error).slice(0, 80) : ''}</td></tr>`;
      }).join('');
      return send(res, 200, `<!doctype html><meta charset="utf-8"><title>Hermes</title>
<style>body{font:14px/1.5 ui-sans-serif,system-ui;background:#0f1218;color:#dfe5ee;margin:32px}h1{font-size:20px;font-weight:600}table{border-collapse:collapse;width:100%;margin-top:16px}td,th{padding:7px 10px;border-bottom:1px solid #232936;text-align:left;font-size:13px}th{color:#8b97a8;font-weight:500}.ok{color:#8fd18f}.bad{color:#e08a8a}.warn{color:#e0c27a}p{color:#8b97a8}</style>
<h1>Hermes on the fleet</h1><p>${s.at} · cache ${s.cached ? 'hit' : 'fresh'} · status from each node over SSH; the brain is the node's own config.yaml</p>
<table><tr><th>node</th><th>ip</th><th>hermes</th><th>sha</th><th>brain</th><th>llama.cpp</th><th>note</th></tr>${rows}</table>`, 'text/html; charset=utf-8');
    }
    return send(res, 404, { ok: false, error: 'not found', routes: ['/health', '/api/status', '/api/status.txt', '/api/nodes', '/api/install', '/api/start', '/api/stop', '/mcp', '/'] });
  } catch (e) {
    return send(res, 500, { ok: false, error: String(e.message || e) });
  }
});

// first scan so State has rows before anyone asks
status(true).catch(() => {});

server.listen(PORT, HOST, () => {
  console.log(`HermesService door on http://${HOST}:${PORT} — ${NODES.length} nodes, state ${STATE}`);
});

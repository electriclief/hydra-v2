#!/usr/bin/env node
/**
 * boot-startup — Hydra V2.1's one-shot boot module.
 *
 * V2.1 keeps V2.0's module logic and changes WHERE IT LIVES: this module is the seed. It runs the boot exactly once,
 * writes its receipt, and EXITS — it is never a resident door.
 *
 *   step 1  Process Manager (ProcessWrapper, port 8125) — spawned detached, the one fixed bootstrap number.
 *           From here on THE PROCESS MANAGER ISSUES PORTS: the remembered map is hydra.db (collection hydra.ports),
 *           so a module seen for the first time gets a free port written down and every later boot reuses it.
 *   2..N    Event_Handler (mandatory: every clickable goes through it, source = who clicked),
 *           ResourceManager, PhoenixCycle + Phoenix (the boot/tic books), the Electron wrapper (one generic tab
 *           per api; NO Main/Menu tab), Store = hydra.db (LAN database door), local node State (last, as listed).
 *
 * Every launched thing is a ProcessWrapper row — nothing is hidden. Every step is announced M of N, errors go to
 * State (node.<ref>.boot) and hydra.db (collection boot.receipt), and this file's own row ends 'exited'.
 *
 * Usage: node module/boot-startup/main.mjs [--root C:/AI/hydra-v21] [--modules C:/AI/hydra-local/module]
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import process from 'node:process';

// --- Arguments ---

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i > -1 && argv[i + 1] ? argv[i + 1] : fallback;
};

const ROOT = path.resolve(argOf('--root', process.env.HYDRA_V21_ROOT || 'C:/AI/hydra-v21'));
const MODULES = path.resolve(argOf('--modules', process.env.HYDRA_MODULES || 'C:/AI/hydra-local/module'));
const NODE = argOf('--node', process.execPath);
const ELECTRON = argOf('--electron', process.env.ELECTRON_BIN || 'C:/Users/User/AppData/Local/hermes/node/node_modules/electron/dist/electron.exe');
const PM_PORT = Number(argOf('--pm-port', '8125'));
const DATA = path.join(ROOT, 'data');
const HOST_DIR = path.join(ROOT, 'host');
const NODE_JSON = path.join(DATA, 'node.json');
const HYDRA_DB = path.join(DATA, 'hydra.db');
const LINKS_FILE = path.join(DATA, 'links.json');
const RECEIPT_FILE = path.join(DATA, 'boot-receipt.json');
const PM = `http://127.0.0.1:${PM_PORT}`;
const log = (line) => console.log(`[boot] ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(path.join(DATA, 'streams'), { recursive: true });

const nodeManifest = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(NODE_JSON, 'utf8'));
    return { ref: String(j.ref || 'node'), name: String(j.name || '') };
  } catch {
    return { ref: 'node', name: '' };
  }
})();
const REF = nodeManifest.ref;

// --- Small probes ---

const tcpUp = (port, ms = 1200) =>
  new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = (v) => { try { s.destroy(); } catch { /* gone */ } resolve(v); };
    s.setTimeout(ms);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });

async function waitPort(port, label, ms = 45000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await tcpUp(port)) return true;
    await sleep(250);
  }
  throw new Error(`${label} never bound :${port} in ${Math.round(ms / 1000)} s`);
}

async function call(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(options.timeoutMs ?? 20000) });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { text }; }
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${url} -> ${res.status} ${text.slice(0, 240)}`);
  return body;
}

// --- The receipt: one truth, three homes (file, State, hydra.db) ---

const startedAt = Date.now();
const steps = [];
const total = 8; // PM + Event_Handler + ResourceManager + PhoenixCycle + Phoenix + Electron host + Store + State

function writeReceipt(done, error) {
  const receipt = {
    root: ROOT,
    nodeRef: REF,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    ms: Date.now() - startedAt,
    completed: done,
    total,
    ok: !error,
    error: error ? String(error.message || error) : null,
    steps,
  };
  fs.writeFileSync(RECEIPT_FILE, JSON.stringify(receipt, null, 2));
  return receipt;
}

async function publish(receipt, links) {
  if (!links?.stateUrl) return;
  try {
    await call(`${links.stateUrl}/api/state/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: `node.${REF.toLowerCase()}.boot`,
        tier: 'node',
        parent: `node.${REF.toLowerCase()}`,
        content: {
          at: receipt.finishedAt,
          startedAt: receipt.startedAt,
          ms: receipt.ms,
          completed: receipt.completed,
          total: receipt.total,
          ok: receipt.ok,
          error: receipt.error,
          steps: receipt.steps,
        },
        by: 'boot-startup',
      }),
    });
  } catch (e) {
    log(`state boot report not accepted yet: ${e.message}`);
  }
  if (links.storeUrl) {
    try {
      await call(`${links.storeUrl}/v1/boot.receipts/last`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(receipt),
      });
    } catch (e) {
      log(`hydra.db boot receipt not written yet: ${e.message}`);
    }
  }
}

// --- Step 1: Process Manager, spawned detached (it must outlive this process) ---

log(`Hydra V2.1 boot-startup — root ${ROOT}, modules ${MODULES}, node ${REF}`);
if (!fs.existsSync(NODE_JSON)) {
  log(`no node manifest at ${NODE_JSON} — write {"ref":"<id>","name":"..."} first`);
  process.exit(2);
}

let pmStarted = false;
if (await tcpUp(PM_PORT)) {
  log(`Process Manager already answers on :${PM_PORT} — adopting the running one`);
  pmStarted = true;
} else {
  const pmMain = path.join(MODULES, 'ProcessWrapper', 'public', 'js', 'main.js');
  const pmArgs = [
    pmMain, '--port', String(PM_PORT), '--host', '0.0.0.0',
    '--registry', path.join(DATA, 'processes.yaml'),
    '--stream-dir', path.join(DATA, 'streams'),
    '--hydra-db', HYDRA_DB,
    '--state', 'http://127.0.0.1:8127',
    '--state-ref', REF,
  ];
  const child = spawn(NODE, pmArgs, {
    cwd: path.join(MODULES, 'ProcessWrapper'),
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: { ...process.env, PW_NODE_JSON: NODE_JSON, PW_HYDRA_DB: HYDRA_DB, PW_EVENTS: 'http://127.0.0.1:8126' },
  });
  child.unref();
  log(`Process Manager spawned detached pid ${child.pid} (:${PM_PORT}; port issuer on, map ${HYDRA_DB})`);
  await waitPort(PM_PORT, 'Process Manager');
  pmStarted = true;
}
steps.push({ n: 1, id: 'process-manager', port: PM_PORT, ok: true, ms: Date.now() - startedAt, detail: 'ProcessWrapper — issues every port below; row is a process table, not a row in itself' });

// --- Ports: PM issues each module's number (first run -> remembered; later boots -> same map) ---

const MODULE_ORDER = ['Event_Handler', 'State', 'Store', 'ResourceManager', 'PhoenixCycle', 'Phoenix'];
const ports = {};
for (const moduleName of MODULE_ORDER) {
  const r = await call(`${PM}/api/ports/issue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ module: moduleName }),
  });
  ports[moduleName] = Number(r.port);
  log(`port ${r.fresh ? 'ISSUED' : 'remembered'}: ${moduleName} -> ${r.port}`);
}
if (ports.Event_Handler !== 8126 || ports.State !== 8127) {
  log(`note: Event_Handler is :${ports.Event_Handler}, State is :${ports.State} (not the default 8126/8127) — links use the issued numbers`);
}
const STATE_URL = `http://127.0.0.1:${ports.State}`;
const EH_URL = `http://127.0.0.1:${ports.Event_Handler}`;
const STORE_URL = `http://127.0.0.1:${ports.Store}`;
const RM_URL = `http://127.0.0.1:${ports.ResourceManager}`;
const CYCLE_URL = `http://127.0.0.1:${ports.PhoenixCycle}`;
const PHOENIX_URL = `http://127.0.0.1:${ports.Phoenix}`;
const PW_URL = `http://127.0.0.1:${PM_PORT}`;

// links.json — the one file the Electron host (and any later step) reads for addresses. Written before the host starts.
const links = {
  generatedAt: new Date().toISOString(),
  root: ROOT,
  nodeRef: REF,
  hydraDb: HYDRA_DB,
  eventsUrl: EH_URL,
  stateUrl: STATE_URL,
  ports,
  wrapper: path.join(MODULES, 'Electron_Wrapper', 'Electron_Wrapper_module.js'),
  tabs: [
    { name: 'Event Handler', path: EH_URL },
    { name: 'Process Manager', path: PW_URL },
    { name: 'Resource Manager', path: RM_URL },
    { name: 'Phoenix', path: PHOENIX_URL },
    { name: 'State', path: STATE_URL },
  ],
};
fs.writeFileSync(LINKS_FILE, JSON.stringify(links, null, 2));

// --- Launcher: every launched thing is a ProcessWrapper row ---

let stepNo = 1;
async function step(id, port, fn) {
  stepNo += 1;
  const t0 = Date.now();
  try {
    const detail = await fn();
    const rec = { n: stepNo, id, port: port ?? null, ok: true, ms: Date.now() - t0, detail: detail ?? null };
    steps.push(rec);
    log(`step ${stepNo}/${total} ${id}${port ? ' :' + port : ''} ok (${rec.ms} ms)`);
    return rec;
  } catch (e) {
    const rec = { n: stepNo, id, port: port ?? null, ok: false, ms: Date.now() - t0, error: String(e.message || e) };
    steps.push(rec);
    log(`step ${stepNo}/${total} ${id} FAILED: ${rec.error}`);
    throw e;
  }
}

async function launch(moduleName, { command = NODE, args, env, name, tag = 'v21', hideWindow, issue = true } = {}) {
  const body = {
    name: name || `${moduleName.toLowerCase()}-${ports[moduleName] ?? ''}`.replace(/-$/, ''),
    // issue:true -> PM issues/remembers the module's port (hydra.db hydra.ports). Electron_Wrapper has no port
    // (it is a window, not a listener) so its row is launched with issue:false — no phantom port in the map.
    ...(issue ? { module: moduleName } : {}),
    command,
    args,
    cwd: path.join(MODULES, moduleName),
    env: env || {},
    tag,
    ...(hideWindow === false ? { hideWindow: false } : {}),
  };
  try {
    const j = await call(`${PM}/api/processes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { id: j.process?.id ?? null, pid: j.process?.pid ?? null, port: j.port ?? null };
  } catch (e) {
    // First run: the PM answered 400 because that module's port was issued in the pre-issue step without args.
    // We pass --port ourselves; a duplicate launch is an id already running, which is fine on a re-boot.
    if (/already running/i.test(e.message)) return { id: null, pid: null, port: null };
    throw e;
  }
}

let finalError = null;
try {
  // 2 — Event_Handler (mandatory seed: every clickable goes through it; source records agent vs human)
  await step('event-handler', ports.Event_Handler, async () => {
    const r = await launch('Event_Handler', {
      args: ['public/js/main.js', '--port', String(ports.Event_Handler), '--host', '0.0.0.0', '--log', path.join(DATA, 'events.log')],
    });
    await waitPort(ports.Event_Handler, 'Event_Handler');
    return r;
  });

  // 3 — Resource Manager
  await step('resource-manager', ports.ResourceManager, async () => {
    const r = await launch('ResourceManager', {
      args: [
        'public/js/main.js', '--port', String(ports.ResourceManager), '--host', '0.0.0.0',
        '--data', path.join(DATA, 'resource-manager'), '--node', NODE_JSON, '--state', STATE_URL,
      ],
      env: { RM_NODE: NODE_JSON, RM_STATE: STATE_URL },
    });
    await waitPort(ports.ResourceManager, 'ResourceManager');
    return r;
  });

  // 4 — Phoenix Cycle (controller: holds the boot/tic injections as desired state)
  await step('phoenix-cycle', ports.PhoenixCycle, async () => {
    const r = await launch('PhoenixCycle', {
      args: [
        'src/main.js', '--port', String(ports.PhoenixCycle), '--host', '0.0.0.0',
        '--data', path.join(DATA, 'phoenix-cycle'), '--engine', PHOENIX_URL, '--state', STATE_URL, '--events', EH_URL,
      ],
    });
    await waitPort(ports.PhoenixCycle, 'PhoenixCycle');
    return r;
  });

  // 5 — Phoenix engine (the boot and tic books; its boot sequence is data)
  await step('phoenix', ports.Phoenix, async () => {
    const dataDir = path.join(DATA, 'phoenix');
    fs.mkdirSync(dataDir, { recursive: true });
    const r = await launch('Phoenix', {
      args: ['server/main.js', '--port', String(ports.Phoenix), '--host', '0.0.0.0', '--state', STATE_URL, '--scope', 'node'],
      env: { PHOENIX_DATA: dataDir, PHOENIX_STATE: STATE_URL },
    });
    await waitPort(ports.Phoenix, 'Phoenix');
    return r;
  });

  // 6 — Electron wrapper host: one generic tab per api; NO Main/Menu tab
  await step('electron-wrapper', null, async () => {
    if (!fs.existsSync(ELECTRON)) throw new Error(`Electron binary not found at ${ELECTRON} — pass --electron <path>`);
    const r = await launch('Electron_Wrapper', {
      command: ELECTRON,
      args: [HOST_DIR],
      name: 'electron-wrapper',
      tag: 'window',
      hideWindow: false,
      issue: false,
      env: { HYDRA_V21_LINKS: LINKS_FILE, ELECTRON_ENABLE_LOGGING: '1' },
    });
    await sleep(1500);
    return r;
  });

  // 7 — Store = hydra.db, elevated to LAN + api (the port map's own door too)
  await step('store-hydra-db', ports.Store, async () => {
    const r = await launch('Store', {
      args: [
        'src/main.js', '--port', String(ports.Store), '--host', '0.0.0.0',
        '--db', HYDRA_DB, '--node-json', NODE_JSON, '--state', STATE_URL,
      ],
      env: { STORE_EVENTS: EH_URL, STORE_NODE_JSON: NODE_JSON },
    });
    await waitPort(ports.Store, 'Store');
    return r;
  });

  // 8 — local node State (last, as listed)
  await step('state', ports.State, async () => {
    const r = await launch('State', {
      args: [
        'public/js/main.js', '--port', String(ports.State), '--host', '0.0.0.0',
        '--node', NODE_JSON, '--file', path.join(DATA, 'board.json'), '--replay',
      ],
    });
    await waitPort(ports.State, 'State');
    return r;
  });
} catch (e) {
  finalError = e;
}

const receipt = writeReceipt(steps.filter((s) => s.ok).length, finalError);
await publish(receipt, { stateUrl: STATE_URL, storeUrl: STORE_URL });

log(`boot receipt: ${receipt.completed}/${receipt.total} steps ok, ${receipt.ms} ms — ${RECEIPT_FILE}`);
log(finalError ? `BOOT FAILED: ${finalError.message}` : 'boot complete — boot-startup exits now (not a resident door)');
process.exit(finalError ? 1 : 0);

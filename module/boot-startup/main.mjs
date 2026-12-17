#!/usr/bin/env node
/**
 * boot-startup — Hydra V2.1's one-shot boot module.
 *
 * The seed only. It runs the boot exactly once, writes its receipt, and EXITS — never a resident door.
 * What it raises itself (the two things that cannot be in the boot list, because the list lives in them):
 *   1  Process Manager (ProcessWrapper, :8125) — spawned detached; THE ISSUER of every other port (map: hydra.db).
 *   2  PhoenixCycle (the controller that holds Boot/tic entries)
 *   3  Phoenix (the engine that executes Boot chunks at door start)
 * Then it INJECTS the boot code as a Phoenix Cycle Boot entry and runs the boot:
 *   4  PUT /entries/boot.launch_modules  { trigger:{boot:true}, order:10, action:{ block: "…launch_modules…" } }
 *   5  POST <phoenix>/api/boot  — the injected block (launch_modules) raises the remaining doors through the
 *      Process Manager: Event_Handler, ResourceManager, Store (hydra.db), Electron wrapper, State.
 * So in Phoenix's Boot list you read what the boot launched — chunks of code, not a launcher table in this file.
 *
 * Usage: node module/boot-startup/main.mjs [--root C:/AI/hydra-v21] [--modules C:/AI/hydra-local/module]
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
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
const MODULE_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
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
    return { ref: String(j.ref || 'node'), name: String(j.name || ''), lan: j.lan === true || j.lanNode === true };
  } catch {
    return { ref: 'node', name: '', lan: false };
  }
})();
const REF = nodeManifest.ref;
// "AM I LAN NODE TOO" — the boot check (operator 2026-12-17). node.json `lan: true` says this box also carries the
// LAN rung: the LAN state, the LAN Phoenix cycle, and (already unconditional here) the LAN database door hydra.db.
const IS_LAN = nodeManifest.lan === true;
// V2.1 PORT KEY RULE (operator 2026-12-17): hydra.db is a LAN database, so a node module's key names its node —
// Event_Handler@123, State@123, Store@123, … — and another box can be Event_Handler@Robert, Store@Robert beside it.
// LAN-tier modules keep the @lan suffix (State@lan, Phoenix@lan).
const NK = (m) => `${m}@${REF}`;
log(`Am I LAN Node too? ${IS_LAN ? 'YES — node.json lan:true → LAN db (hydra.db), LAN state and LAN Phoenix cycle will be launched' : 'no — node-level boot only'}`);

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

/**
 * "IS THE LOCAL HERMES WINDOW OPEN?" — a window whose title names hermes (the operator's Command Prompt - hermes).
 * Returns {pid, name, title} or null. Never throws: a missing window is a fact, not a boot failure.
 */
function detectHermesWindow() {
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', "Get-Process | Where-Object { $_.MainWindowTitle -match 'hermes' } | Select-Object -First 1 Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress"],
      { encoding: 'utf8', timeout: 15000 },
    ).trim();
    if (!out) return null;
    const j = JSON.parse(out);
    if (!j || !j.Id) return null;
    return { pid: Number(j.Id), name: String(j.ProcessName || ''), title: String(j.MainWindowTitle || '') };
  } catch {
    return null;
  }
}

// --- The receipt: one truth, three homes (file, State, hydra.db) ---

const startedAt = Date.now();
const steps = [];
const total = 6; // PM, PhoenixCycle, Phoenix, inject, boot-run, hermes-window-stream (launch steps inside are the blocks')

function writeReceipt(done, error, boot) {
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
    lanNode: IS_LAN,
    // the injected launch_modules block's own answer (M of N modules raised through the Process Manager)
    boot: boot ?? null,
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
        owner: 'boot-startup',
        content: {
          at: receipt.finishedAt,
          startedAt: receipt.startedAt,
          ms: receipt.ms,
          completed: receipt.completed,
          total: receipt.total,
          ok: receipt.ok,
          error: receipt.error,
          lanNode: receipt.lanNode,
          steps: receipt.steps,
          boot: receipt.boot,
        },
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

// --- One-time port-key migration: plain V2.1 keys (Event_Handler, State, …) become Event_Handler@123 etc, keeping
// the SAME port number so nothing renumbers. The old plain row is tombstoned; the new row is the live one.

function migrateLegacyPortKeys() {
  if (!fs.existsSync(HYDRA_DB)) return [];
  const db = new DatabaseSync(HYDRA_DB);
  const moved = [];
  try {
    db.exec("create table if not exists docs (coll text not null, key text not null, json text not null, rev integer not null default 1, created_at real not null, updated_at real not null, deleted integer not null default 0, hash text, by text, primary key (coll, key)); create table if not exists collections (name text primary key, docs integer not null default 0, updated_at real);");
    const now = Date.now() / 1000;
    for (const m of ['Event_Handler', 'State', 'Store', 'ResourceManager', 'PhoenixCycle', 'Phoenix']) {
      const newKey = NK(m);
      const oldRow = db.prepare("select json from docs where coll='hydra.ports' and key=? and deleted=0").get(m);
      if (!oldRow) continue;
      const have = db.prepare("select 1 as x from docs where coll='hydra.ports' and key=? and deleted=0").get(newKey);
      if (have) continue;
      let doc = {};
      try { doc = JSON.parse(oldRow.json); } catch { doc = {}; }
      doc.module = newKey;
      doc.node = REF;
      const json = JSON.stringify(doc);
      db.prepare("insert into docs (coll, key, json, rev, created_at, updated_at, deleted, hash, by) values ('hydra.ports', ?, ?, 1, ?, ?, 0, null, 'boot-startup')").run(newKey, json, now, now);
      db.prepare("update docs set deleted=1, rev=rev+1, updated_at=? where coll='hydra.ports' and key=?").run(now, m);
      try {
        const rid = db.prepare("select rowid from docs where coll='hydra.ports' and key=?").get(newKey).rowid;
        db.prepare("insert into docs_fts (rowid, coll, key, body) values (?, 'hydra.ports', ?, ?)").run(rid, newKey, json);
      } catch { /* fts is optional for the map */ }
      moved.push(`${m} -> ${newKey} (:${doc.port})`);
    }
    if (moved.length) {
      const n = Number(db.prepare("select count(*) c from docs where coll='hydra.ports' and deleted=0").get().c);
      db.prepare("insert into collections (name, docs, updated_at) values ('hydra.ports', ?, ?) on conflict(name) do update set docs=excluded.docs, updated_at=excluded.updated_at").run(n, now);
    }
  } finally {
    db.close();
  }
  return moved;
}

const movedPorts = migrateLegacyPortKeys();
if (movedPorts.length) log(`port keys migrated to @${REF}: ${movedPorts.join(', ')}`);

// --- 1. Process Manager, spawned detached (it must outlive this process) ---

log(`Hydra V2.1 boot-startup — root ${ROOT}, modules ${MODULES}, node ${REF}`);
if (!fs.existsSync(NODE_JSON)) {
  log(`no node manifest at ${NODE_JSON} — write {"ref":"<id>","name":"..."} first`);
  process.exit(2);
}

if (await tcpUp(PM_PORT)) {
  log(`Process Manager already answers on :${PM_PORT} — adopting the running one`);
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
}
steps.push({ n: 1, id: 'process-manager', port: PM_PORT, ok: true, ms: Date.now() - startedAt, detail: 'ProcessWrapper — the issuer; a process table, not a row in itself' });

// --- Ports: PM issues each module's number (first run -> remembered in hydra.db; later boots -> same map) ---

const MODULE_ORDER = [NK('Event_Handler'), NK('State'), NK('Store'), NK('ResourceManager'), NK('PhoenixCycle'), NK('Phoenix')];
if (IS_LAN) MODULE_ORDER.push('State@lan', 'Phoenix@lan');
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
const STATE_URL = `http://127.0.0.1:${ports[NK('State')]}`;
const EH_URL = `http://127.0.0.1:${ports[NK('Event_Handler')]}`;
const STORE_URL = `http://127.0.0.1:${ports[NK('Store')]}`;
const RM_URL = `http://127.0.0.1:${ports[NK('ResourceManager')]}`;
const CYCLE_URL = `http://127.0.0.1:${ports[NK('PhoenixCycle')]}`;
const PHOENIX_URL = `http://127.0.0.1:${ports[NK('Phoenix')]}`;
const PW_URL = `http://127.0.0.1:${PM_PORT}`;

// links.json — the addresses the Electron host and the injected block read. Written before anything that uses them.
const links = {
  generatedAt: new Date().toISOString(),
  root: ROOT,
  nodeRef: REF,
  hydraDb: HYDRA_DB,
  nodeJson: NODE_JSON,
  boardFile: path.join(DATA, 'board.json'),
  dataDir: DATA,
  modules: MODULES,
  nodePath: NODE,
  electron: ELECTRON,
  hostDir: HOST_DIR,
  linksFile: LINKS_FILE,
  pmUrl: PW_URL,
  eventsUrl: EH_URL,
  stateUrl: STATE_URL,
  storeUrl: STORE_URL,
  rmUrl: RM_URL,
  cycleUrl: CYCLE_URL,
  phoenixUrl: PHOENIX_URL,
  ports,
  lanNode: IS_LAN,
  stateLanUrl: IS_LAN ? `http://127.0.0.1:${ports['State@lan']}` : null,
  phoenixLanUrl: IS_LAN ? `http://127.0.0.1:${ports['Phoenix@lan']}` : null,
  wrapper: path.join(MODULES, 'Electron_Wrapper', 'Electron_Wrapper_module.js'),
  tabs: [
    { name: 'Event Handler', path: EH_URL },
    { name: 'Process Manager', path: PW_URL },
    { name: 'Resource Manager', path: RM_URL },
    { name: 'Phoenix', path: PHOENIX_URL },
    { name: 'State', path: STATE_URL },
    ...(IS_LAN ? [
      { name: 'Phoenix LAN', path: `http://127.0.0.1:${ports['Phoenix@lan']}` },
      { name: 'State LAN', path: `http://127.0.0.1:${ports['State@lan']}` },
    ] : []),
  ],
};
fs.writeFileSync(LINKS_FILE, JSON.stringify(links, null, 2));

// --- Launcher for the module's own rows (PM + PhoenixCycle + Phoenix); the rest go through the injected block ---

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

async function launchDirect(moduleName, { args, env } = {}) {
  const key = NK(moduleName);
  const body = {
    name: `${moduleName.toLowerCase()}-${ports[key]}`,
    module: key,
    command: NODE,
    args,
    cwd: path.join(MODULES, moduleName),
    env: env || {},
    tag: 'v21',
  };
  const j = await call(`${PM}/api/processes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { id: j.process?.id ?? null, pid: j.process?.pid ?? null, duplicate: j.duplicate === true };
}

let finalError = null;
let boot = null;
try {
  // 2 — PhoenixCycle (the controller that holds the Boot/tic entries; one of the two the boot cannot list itself)
  await step('phoenix-cycle', ports[NK('PhoenixCycle')], async () => {
    const r = await launchDirect('PhoenixCycle', {
      args: [
        'src/main.js', '--port', String(ports[NK('PhoenixCycle')]), '--host', '0.0.0.0',
        '--data', path.join(DATA, 'phoenix-cycle'), '--engine', PHOENIX_URL, '--state', STATE_URL, '--events', EH_URL,
      ],
    });
    await waitPort(ports[NK('PhoenixCycle')], 'PhoenixCycle');
    return r;
  });

  // 3 — Phoenix engine (executes the Boot chunks in order; its book lives in data\phoenix)
  await step('phoenix', ports[NK('Phoenix')], async () => {
    const dataDir = path.join(DATA, 'phoenix');
    fs.mkdirSync(dataDir, { recursive: true });
    const r = await launchDirect('Phoenix', {
      args: ['server/main.js', '--port', String(ports[NK('Phoenix')]), '--host', '0.0.0.0', '--state', STATE_URL, '--scope', 'node', '--events', EH_URL],
      env: { PHOENIX_DATA: dataDir, PHOENIX_STATE: STATE_URL, PHOENIX_EVENTS: EH_URL },
    });
    await waitPort(ports[NK('Phoenix')], 'Phoenix');
    return r;
  });

  // 4 — INJECT the boot code: TWO Boot entries of the Phoenix Cycle, in order.
  //   10 boot.init      — MANDATORY: the init block (Event_Handler, ResourceManager, Store/hydra.db, Electron, State)
  //   20 boot.lan_node  — CONDITIONAL: titled with the words "Am I LAN Node? TRUE/FALSE" and carrying the entry's
  //                       declared flag `if: { manifest:'node.json', field:'lan', equals:true }`; when true it runs
  //                       launch_lan (state-lan + phoenix-lan), when false the beat records outcome 'skipped'.
  await step('inject-boot-block', null, async () => {
    const initSrc = fs.readFileSync(path.join(MODULE_DIR, 'launch_modules.js'), 'utf8');
    const initCode = `${initSrc}\nreturn await launch_modules(${JSON.stringify(links)}, require);`;
    const lanSrc = fs.readFileSync(path.join(MODULE_DIR, 'launch_lan.js'), 'utf8');
    const lanCode = `${lanSrc}\nreturn await launch_lan(${JSON.stringify(links)}, require);`;
    const entries = [
      {
        id: 'boot.init',
        owner: 'boot-startup',
        kind: 'code',
        title: 'init — mandatory',
        what: 'Event_Handler, ResourceManager, Store (hydra.db), Electron wrapper, State — through the Process Manager, each with its issued port',
        trigger: { boot: true },
        order: 10,
        action: { block: initCode },
        lease_s: 300,
        enabled: true,
      },
      {
        id: 'boot.lan_node',
        owner: 'boot-startup',
        kind: 'code',
        title: `Am I LAN Node? ${IS_LAN ? 'TRUE' : 'FALSE'}`,
        what: IS_LAN
          ? `if true → launch state-lan (State, LAN rung :${ports['State@lan']}) and phoenix-lan (Phoenix --scope lan :${ports['Phoenix@lan']}); the LAN db door is hydra.db :${ports[NK('Store')]}`
          : 'if true → launch state-lan and phoenix-lan; this node says lan:false, so the block is skipped',
        trigger: { boot: true },
        order: 20,
        if: { manifest: 'node.json', field: 'lan', equals: true },
        action: { block: lanCode },
        lease_s: 300,
        enabled: true,
      },
    ];
    const injected = [];
    for (const entry of entries) {
      const j = await call(`${CYCLE_URL}/entries/${entry.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(entry),
      });
      if (!j.ok) throw new Error(`PhoenixCycle refused ${entry.id}: ${JSON.stringify(j).slice(0, 300)}`);
      injected.push({ id: entry.id, rev: j.rev ?? null, chars: entry.action.block.length, engine: j.engine ?? null });
    }
    return { injected };
  });

  // 5 — RUN THE BOOT: the injected block runs; Phoenix reports the boot (chunks, ran, receipts)
  await step('phoenix-boot-run', null, async () => {
    const j = await call(`${PHOENIX_URL}/api/boot`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', timeoutMs: 300000 });
    boot = j.boot ?? null;
    const receipts = (boot && Array.isArray(boot.receipts)) ? boot.receipts : [];
    const failed = receipts.filter((r) => r && ['failed', 'refused', 'cancelled'].includes(r.outcome));
    if (!boot || failed.length) {
      const why = failed.map((r) => `${r.id}: ${r.outcome}${r.error ? ' - ' + r.error : ''}`).join('; ') || 'no boot receipt returned';
      throw new Error(`Phoenix boot reported: ${why}`);
    }
    return {
      bootId: boot.bootId ?? null,
      chunks: boot.chunks ?? receipts.length,
      ran: boot.ran ?? receipts.length,
      outcomes: receipts.map((r) => ({ id: r.id, outcome: r.outcome, ms: r.ms ?? null })),
    };
  });

  // 6 — LOCAL HERMES WINDOW → A STREAM. If a Hermes window is open on this box (title naming hermes), launch the
  // clone streamer through PM: it tails the live Hermes session (state.db, read-only) to stdout; the browser clone is
  // http://127.0.0.1:8125/view/<row-id> — just scrolling stdout, no chrome, no footer.
  await step('hermes-window-stream', null, async () => {
    const win = detectHermesWindow();
    if (!win) {
      log('no local Hermes window found — nothing streamed');
      return { detected: false };
    }
    const helper = path.join(MODULE_DIR, 'hermes_window_stream.mjs');
    const body = {
      name: 'hermes-window-stream',
      command: NODE,
      args: [helper, '--db', 'C:/Users/User/AppData/Local/hermes/state.db', '--window-title', win.title, '--window-pid', String(win.pid)],
      cwd: MODULE_DIR,
      env: {},
      tag: 'stream',
    };
    const j = await call(`${PM}/api/processes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const id = j.process?.id ?? null;
    const viewUrl = id ? `${PM}/view/${encodeURIComponent(id)}` : null;
    log(`Hermes window found: ${win.name} pid ${win.pid} "${win.title}" → stream row ${id} · ${viewUrl}`);
    return { detected: true, window: win, id, viewUrl };
  });
} catch (e) {
  finalError = e;
}

const receipt = writeReceipt(steps.filter((s) => s.ok).length, finalError, boot);
await publish(receipt, { stateUrl: STATE_URL, storeUrl: STORE_URL });

log(`boot receipt: ${receipt.completed}/${receipt.total} steps ok, ${receipt.ms} ms — ${RECEIPT_FILE}`);
log(finalError ? `BOOT FAILED: ${finalError.message}` : 'boot complete — boot-startup exits now (not a resident door)');
process.exit(finalError ? 1 : 0);

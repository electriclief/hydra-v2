/**
 * Basic_App — THE ELECTRON SHELL (CJS host).
 *
 * What it stands up, in order:
 *   1) the app's own door (public/js/basicServer.js) — the instance: services · pw · rm · state
 *   2) the Event_Handler, in-process — one log for the shell's clicks AND the runs' events
 *   3) the Electron_Wrapper around the app's own address — one full-window tab named "Basic";
 *      the wrapper also PULLS this tab's visual from the State door, so while a run is live
 *      the tab itself glows (Basic_App registers 'Basic' → highlighted / solid / flashing).
 *
 * Doors are pointed at by config — the shell never starts them (each module keeps its own
 * console on the node). Run:  electron electron/main.cjs   (or npm run shell)
 */

'use strict';

// A closed stdout/stderr must never take the shell down with an Error dialog. The launcher pipes both streams to
// logs\electron.log; when that pipe closes (a terminal that launched electron directly, a log rotation, a parent
// that exits) the next console.log throws EPIPE inside refresh() and the window dies blank behind a modal error.
// Swallow EPIPE only — any other stream error is still a real fault.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    if (err && err.code === 'EPIPE') return;
  });
}

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain } = require('electron');
const ui = require('./ui.cjs');

// CLAIM A PROFILE OF OUR OWN — before anything else touches app state.
// Electron defaults EVERY app to %APPDATA%\Electron. Two wrappers on one box then
// share one profile and one single-instance lock, so the second app hands off to
// the first and never opens a window. Each app must name itself; the lock below is
// then scoped to THIS app, which is what "one client" is supposed to mean.
app.setName('HydraBasicApp');
app.setPath('userData', path.join(app.getPath('appData'), 'HydraBasicApp'));

const HERE = __dirname;                                    // Basic_App/electron
const MODULE_ROOT = path.join(HERE, '..');                 // Basic_App
const SHELF = path.join(MODULE_ROOT, '..');                // module/ — the shelf of six

const PORT = Number(process.env.BASIC_PORT ?? 8130);
// --headless: raise the doors and stop. No window, no console windows — the debug path.
const HEADLESS = process.argv.includes('--headless');
const DOORS = {
  servicesUrl: process.env.BASIC_SERVICES_URL ?? 'http://127.0.0.1:8128',
  pwUrl: process.env.BASIC_PW_URL ?? 'http://127.0.0.1:8125',
  rmUrl: process.env.BASIC_RM_URL ?? 'http://127.0.0.1:8129',
  stateUrl: process.env.BASIC_STATE_URL ?? 'http://127.0.0.1:8127',
  schedulerUrl: process.env.BASIC_SCHEDULER_URL ?? 'http://127.0.0.1:8132',
  // the one book for "what can be clicked" — declared by the shell, read by Echidna, fired by every actor
  eventHandlerUrl: process.env.BASIC_EH_URL ?? 'http://127.0.0.1:8126',
};

const load = (rel) => import(pathToFileURL(path.join(MODULE_ROOT, rel)).href);
const loadShelf = (rel) => import(pathToFileURL(path.join(SHELF, rel)).href);

// ── THE DOORS ARE BORN INSIDE THE SHELL ───────────────────────────────────
// Operator rule: the five doors are NEVER free console windows. The shell starts
// whatever is missing, HIDDEN, and it hands every other door's console to
// ProcessWrapper — so each one lands as a tab inside this window (the Process tab)
// instead of a loose black window on the desktop. This is not a launcher script's
// job any more: start-hydra.cmd is for headless debugging only.
const NODE = process.env.HYDRA_NODE || 'node';
// ONE path for the persistence pair: their own defaults name different files, and a reader pointed at a file nobody
// writes reports "nothing to replay" while the writer's snapshot sits one folder over.
const SNAPSHOT = path.join(SHELF, '..', 'data', 'state-snapshot.json');
const DOOR_TABLE = [
  { key: 'state',     dir: 'State',           port: 8127 },
  // THE LAN RUNG IS A DOOR OF THE SAME CODE, ONE LEVEL UP. It holds no facts of its own: Mirror republishes into it,
  // so it refills in one tick after a restart and needs no file. It was built in November and left out of this table,
  // so every conversation about "LAN level" ended at Mirror — the reader — with no rung to read.
  { key: 'lanstate',  dir: 'State',           port: 8148 },
  // Event_Handler is ALSO loaded in-process below as the shell's event adapter; the door is
  // declared so its four MCP tools exist and the operator can see the process. The two log to
  // different files — reconcile before trusting either log as the whole story.
  { key: 'events',    dir: 'Event_Handler',   port: 8126 },
  { key: 'services',  dir: 'Services',        port: 8128 },
  { key: 'rm',        dir: 'ResourceManager', port: 8129 },
  { key: 'join',      dir: 'Join',            port: 8131 },
  { key: 'scheduler', dir: 'Scheduler',       port: 8132, args: ['--runner', 'local'] },
  { key: 'menu',      dir: 'Menu',            port: 8133 },
  { key: 'sessiondiary', dir: 'SessionDiary', port: 8134, args: ['--scan', '120'] },
  { key: 'thoughts', dir: 'TrainOfThought', port: 8135 },
  // the basic server and its reader: everything above says WHAT this node offers, these two say WHO it is
  // The root claim is OPT-IN and we opt in: with it off the resolver answers /health while publishing nothing, and the
  // node's own branch is whatever the board replayed last time — a frozen cycle that reads as a healthy door.
  { key: 'resolver', dir: 'StateResolver', port: 8136, script: 'src/main.js', args: ['--root-claim'] },
  // THE PERSISTENCE PAIR. The reader replays yesterday's snapshot into a registry that may have come up empty; the
  // writer then snapshots the reconciled board. Neither had a row in either table, and the writer's declared port was
  // HermesService's (:8151) — so on this boot path too the pair was a documented door that is absent at the port.
  // The wave launches both at once, which is safe because the writer refuses an empty registry (it would otherwise
  // stamp a near-empty board over the phone book the reader is about to read).
  { key: 'statefromfile', dir: 'StateFromFile', port: 8167, script: 'src/main.js', args: ['--state', 'http://127.0.0.1:8127', '--file', SNAPSHOT, '--auto'] },
  { key: 'statetofile', dir: 'StateToFile', port: 8169, script: 'src/main.js', args: ['--state', 'http://127.0.0.1:8127', '--file', SNAPSHOT, '--every', '60'] },
  // THE HYDRA STORE — one SQLite file, collections of documents, MCP on the same port. Written on 29 November and
  // absent from both launch tables until now: :8160 was closed on every boot, which is why history had nowhere to go.
  { key: 'store', dir: 'Store', port: 8160, script: 'src/main.js' },
  { key: 'mirror', dir: 'Mirror', port: 8137, script: 'src/main.js' },
  // Echidna is the agent's FACE, not the Menu's child: it is its own door so the Menu (or any node) can display
  // it, and so the talk thread keeps existing when the Menu is closed.
  { key: 'echidna', dir: 'Echidna', port: 8138 },
  // Tell Mom is its own door: a notification must be deliverable whether or not the app, the pane or a diary is up.
  { key: 'tellmom', dir: 'TellMom', port: 8139 },
  // speech is a service any node can host: Kokoro with the cast's voices, Windows SAPI when no GPU is free
  { key: 'tts', dir: 'TTS', port: 8144, script: 'server/main.js' },
  // Phoenix is the upkeep BEAT: a registry of entries their owners raised, run every 10 minutes, and its own door so
  // the beat has an address. It was written in November and left out of this table, so every relaunch quietly left the
  // node with no upkeep and Echidna's board said "phoenix is not answering" forever. A beat is a process like any
  // other: declared here, raised through ProcessWrapper, visible in the Process tab, closed with the window.
  // THE CONTROLLER, ABOVE THE ENGINE. Desired state — the boot book — lived only in the engine's gitignored
  // registry.json, so a re-clone, a fresh node or a repaired box lost the start sequence and nobody could say so.
  // PhoenixCycle holds it in data/entries.json (committed, rev-stamped) and reconciles it onto :8146, so it is declared
  // BEFORE the engine: a controller that starts after the beats have run is a book written about the past.
  { key: 'phoenixcycle', dir: 'PhoenixCycle', port: 8161, script: 'src/main.js' },
  { key: 'phoenix', dir: 'Phoenix', port: 8146, script: 'server/main.js' },
  // THE LAN BEAT, same code as the node beat and a different book. PHOENIX_DATA is the only thing that makes it the
  // LAN one — start it without the env and it looks healthy while running the node book (8 entries becomes 2 and no
  // receipt ever appears). It reads the LAN state door, so it must come after 8148 has an address.
  { key: 'phoenix-lan', dir: 'Phoenix', port: 8149, script: 'server/main.js',
    args: ['--state', 'http://127.0.0.1:8148'], env: { PHOENIX_DATA: 'data-lan' } },
  // Access is the operator's ask made a door: a command line in, console out, from a node that already holds the
  // privilege. It is NOT an elevation path of its own - it talks to the EchidnaAccess agent on :8142 of each node, so
  // the door can never be the thing that silently gains SYSTEM.
  { key: 'access', dir: 'Access', port: 8143, script: 'server/main.js' },
  // MinerState is the mining nodes' adapter into State: a node that runs no Hydra modules still answers "how many
  // shares?" through node.<ref>.miner. Declared here so a relaunch brings it back instead of leaving State stale.
  // 8147, not 8145: TTS raises its own model server on 8145, so two doors on that port meant MinerState lost the
  // bind at boot and the miner rows silently disappeared. Mirror already reads MinerState at 8147.
  { key: 'minerstate', dir: 'MinerState', port: 8147, script: 'server/main.js' },
  // HermesService is the fleet's hermes installer/readout: installs or updates Hermes on a node over SSH,
  // starts its task, and publishes whether the brain is a local llama.cpp or a cloud provider.
  { key: 'hermes', dir: 'HermesService', port: 8151, script: 'server/main.js' },
  // THE SEVEN THE PROBE CALLED DOWN. Six are doors and are tabled here; AppPlug is NOT one of them - it is an ADAPTER
  // (one row per app manifest, `--app apps/<name>.json`) and the only manifest on disk is the foo_bar demo, so a row
  // would launch a demo against nothing. Same failure as Phoenix and Store before them: module present, join.json
  // carrying a port, zero rows in either table, and ResourceManager's probe reporting them DOWN after every boot with
  // nothing saying why. The three with hardware (VideoIn camera, AudioOut speakers, WakeWord microphone) are tabled on
  // purpose: they answer and report the missing device, which is a fact, where absence at the port reads as a crash.
  { key: 'firstrun', dir: 'FirstRun', port: 8166, script: 'public/js/main.js' },
  { key: 'monitor', dir: 'Monitor', port: 8157, script: 'src/main.js' },
  { key: 'agentbridge', dir: 'AgentBridge', port: 8155, script: 'server/main.js' },
  { key: 'videoin', dir: 'VideoIn', port: 8162, script: 'src/main.js' },
  { key: 'audioout', dir: 'AudioOut', port: 8163, script: 'src/main.js' },
  { key: 'wakeword', dir: 'WakeWord', port: 8164, script: 'src/main.js' },
  // AudioIn's declared port was 8161 — PhoenixCycle's port — so the two could never run side by side and the door was
  // on NEITHER table: at 8161 the probe would have been reading the controller and calling it a microphone. 8165 is the
  // port it was proven on by hand (its state branch read two dshow device names), and it is tabled here so a relaunch
  // raises it like any other door.
  { key: 'audioin', dir: 'AudioIn', port: 8165, script: 'src/main.js' },
  // LiteGraph is the operator's view of this whole table: every door as a node, real callers as edges, live health.
  // It is a READER - it starts nothing - but it is a process like any other, so it is declared here rather than
  // opened by hand and forgotten.
  { key: 'litegraph', dir: 'LiteGraph', port: 8150, script: 'server/main.js' },
  // The communication portal is the operator's way IN from a phone, so it is a door like any other and it belongs in
  // this table. It was left out, so every reboot silently took the portal down and nothing brought it back — the phone's
  // relay then proxied faithfully to a dead upstream and the page read as "not responsive, 3800 s and counting".
  { key: 'portal', dir: 'Portal', port: 8888, script: 'src/main.js', args: ['--cycle-auto'] },
  // THE FILE SERVER + /ea HUB (:8140). Every node paste, /x, o.zip and every bench download point at
  // http://192.168.1.123:8140/<file>. It was a hand-started row, so a shell relaunch took it down and the one-paste
  // page the operator was told to open answered 000. Tabled on BOTH launch tables (here and shelf-headless.mjs) so
  // a boot brings it back. dir is the shelf's scripts/ folder one level up from module/.
  { key: 'access-hub', dir: '../scripts', port: 8140, script: 'access-hub.mjs' },
];

// ── THE WATCHDOGS ARE PROCESSES TOO ────────────────────────────────────────────
// Operator rule (2026-11-05), learned the hard way: a watchdog must never be an invisible
// scheduled task or a Startup-folder script. It is declared HERE and raised through
// ProcessWrapper like any door — so it is in the Process tab, killable by id, and it dies
// with the window. Adding a daemon to this box means adding a row to this table.
const POWERSHELL = process.env.HYDRA_POWERSHELL
  || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// SHELF is <shelf>\module, so the shelf's own scripts live one level up.
const SHELF_SCRIPTS = path.resolve(SHELF, '..', 'scripts');
// NO REPAIR BEAT HERE (2026-12-10). Door repair is a Phoenix Cycle ENTRY, not a watchdog of its own: the
// controller's book carries `doors.repair` (every 5m) whose action is POST :8125/api/repair, and the sweep
// lives on ProcessWrapper because that door owns the rows. This table is for daemons that have no cycle row —
// a watchdog added here would be a second scheduler for work Phoenix Cycle already does.
const WATCHDOG_TABLE = [
  {
    name: 'standby-guard',
    tag: 'watch',
    command: POWERSHELL,
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SHELF_SCRIPTS, 'standby-guard.ps1')],
    cwd: SHELF_SCRIPTS,
  },
  {
    // The daily self-update check is a daemon WITH a ProcessWrapper row, never a hand-made POST row: it runs
    // scripts/update-daily.mjs (check at start, then 03:00 local), publishes node.<ref>.update into State, and the
    // Menu's "Check for update" reads the same branch. Tabled here and in shelf-headless.mjs or a relaunch drops it.
    name: 'update-daily',
    tag: 'watch',
    command: NODE,
    args: [path.join(SHELF_SCRIPTS, 'update-daily.mjs')],
    cwd: SHELF_SCRIPTS,
  },
];

/** Raise every declared watchdog through ProcessWrapper, skipping the ones already live. */
async function ensureWatchdogs() {
  let list = [];
  try {
    const r = await fetch(`${DOORS.pwUrl}/api/processes`);
    if (r.ok) list = (await r.json()).processes || [];
  } catch { /* ProcessWrapper unreachable — ensureDoors already reported that */ }
  for (const w of WATCHDOG_TABLE) {
    const live = list.find((p) => p.name === w.name && p.life !== 'exited' && p.life !== 'failed' && p.life !== 'killed');
    if (live) {
      console.log(`[watch] ${w.name} already alive (${live.id})`);
      continue;
    }
    try {
      const r = await fetch(`${DOORS.pwUrl}/api/processes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(w),
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const j = await r.json();
      console.log(`[watch] ${w.name} -> ProcessWrapper (${(j && j.process && j.process.id) || 'launched'})`);
    } catch (e) {
      console.log(`[watch] ${w.name} did not start: ${e.message}`);
    }
  }
}

/** Door argv. Extra flags come from the DOOR_TABLE row, so live-scan is data, not code. */
// 0.0.0.0, not 127.0.0.1: the LAN is the point. Every node's registry must be readable from every other node,
// which is exactly how .127 has always run. Loopback-only made 123 invisible to the rest of the house.
const doorArgs = (port, extra = [], script = 'public/js/main.js') => [script, '--port', String(port), '--host', '0.0.0.0', ...extra];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Is a door answering at all? 404/401 counts — a live door is a live door. */
async function doorUp(port, p = '/') {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: ctl.signal });
    clearTimeout(timer);
    return r.status < 500;
  } catch {
    return false;
  }
}

async function waitDoor(port, p = '/', ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await doorUp(port, p)) return true;
    await sleep(500);
  }
  return false;
}

/** Start a door as a hidden child of the shell — no console window, ever. */
function spawnDoorHidden(dir, port, extra = [], script = 'public/js/main.js') {
  const cwd = path.join(SHELF, dir);
  const child = spawn(NODE, doorArgs(port, extra, script), {
    cwd,
    windowsHide: true,
    stdio: 'ignore',
    detached: false,
  });
  child.on('error', (e) => console.log(`[doors] ${dir} spawn failed: ${e.message}`));
  return child;
}

/** Ask ProcessWrapper to run the door, so its console is a tab in this window. */
async function launchDoorViaPw(dir, port, name, extra = [], script = 'public/js/main.js', env = null) {
  const body = {
    name,
    command: NODE,
    args: doorArgs(port, extra, script),
    cwd: path.join(SHELF, dir),
    tag: 'door',
  };
  // A tier instance is the same code as its sibling and differs only by environment (PHOENIX_DATA=data-lan is what
  // makes the LAN Phoenix the LAN one, not the node one). Dropping env would start a healthy door serving the wrong book.
  if (env && typeof env === 'object') body.env = env;
  const r = await fetch(`${DOORS.pwUrl}/api/processes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST /api/processes -> ${r.status} ${await r.text()}`);
  const j = await r.json();
  return j && j.process;
}

/**
 * THE ONE ENTRY POINT FOR THE STACK: ensure ProcessWrapper is up (hidden), then let it
 * own the other doors' consoles, so nothing is ever a loose window. Idempotent — doors
 * already answering are adopted, not restarted.
 * @returns {import('node:child_process').ChildProcess|null} the PW child, if we started it
 */
async function ensureDoors() {
  let pwChild = null;
  if (await doorUp(8125, '/api/processes')) {
    console.log('[doors] ProcessWrapper already up on 8125 — adopting it');
  } else {
    console.log('[doors] ProcessWrapper down — starting it hidden (no console window)');
    const pwStart = Date.now();
    pwChild = spawnDoorHidden('ProcessWrapper', 8125);
    // 120 s, not 25: measured on a cold boot of a fresh Windows node, Defender's first scan of a 105 MB node.exe
    // plus the module tree can hold the first bind past 25 s, and the old budget threw 'ProcessWrapper never
    // answered on 8125' while the wrapper was still starting — the app then gave up and the node came up with no
    // doors at all, which on screen looks like "Hydra did not start".
    if (!(await waitDoor(8125, '/api/processes', 120000))) {
      throw new Error(`ProcessWrapper never answered on 8125 (waited ${Math.round((Date.now() - pwStart) / 1000)}s)`);
    }
    console.log(`[doors] ProcessWrapper up on 8125 after ${Math.round((Date.now() - pwStart) / 1000)}s`);
  }
  /**
   * THE BOOT IS A WAVE, NOT A LINE.
   *
   * The old loop spawned one door and then BLOCKED on that door's readiness before spawning the next, so the boot cost
   * was the SUM of eighteen waits — and any door that took 20 s to bind held the other seventeen behind it (measured
   * 29 Nov: 24 s burned on one step, 15.5 s on another, 57 s in total).
   *
   * Nothing about launching needs to be serial: every door is a blank node process and its loader runs inside its own
   * child. So wave 0 is the board (State), wave 1 is every other door spawned at once with no wait between them, and
   * only then one readiness pass over the set. Same 19 processes and the same threads — the concurrency is the children
   * that already exist, not a pool. The list is a fixed table, so the ceiling is DOOR_TABLE.length: nothing here
   * retries, loops, or spawns on a timer, and a door that never answers is REPORTED, never respawned.
   */
  const launchOne = async (d) => {
    if (await doorUp(d.port)) {
      console.log(`[doors] ${d.key} already up on ${d.port}`);
      return { d, skipped: true };
    }
    try {
      const rec = await launchDoorViaPw(d.dir, d.port, `${d.key}-${d.port}`, d.args || [], d.script || 'public/js/main.js', d.env || null);
      console.log(`[doors] ${d.key} -> ProcessWrapper tab (${(rec && rec.id) || 'launched'})`);
    } catch (e) {
      console.log(`[doors] ${d.key} via PW failed (${e.message}) — hidden fallback`);
      spawnDoorHidden(d.dir, d.port, d.args || [], d.script || 'public/js/main.js');
    }
    return { d, skipped: false };
  };

  // wave 0 — the board, alone: resolving belongs to State, and everything below may ask it at birth.
  for (const d of DOOR_TABLE.filter((x) => x.port === 8127)) {
    const t = Date.now();
    const r = await launchOne(d);
    if (!r.skipped && !(await waitDoor(d.port, '/', 30000))) {
      console.log(`[doors] LATE ${d.key} is not answering on ${d.port} after ${((Date.now() - t) / 1000).toFixed(1)}s`);
    }
  }

  // wave 1 — every other door at once, then ONE readiness pass over the set.
  const waveStart = Date.now();
  const launched = await Promise.all(DOOR_TABLE.filter((x) => x.port !== 8127).map(launchOne));
  const late = [];
  await Promise.all(
    launched.map(async (r) => {
      if (r.skipped) return;
      if (!(await waitDoor(r.d.port, '/', 30000))) late.push(`${r.d.key}:${r.d.port}`);
    }),
  );
  console.log(
    `[doors] ${DOOR_TABLE.length - late.length}/${DOOR_TABLE.length} answering `
      + `${((Date.now() - waveStart) / 1000).toFixed(1)}s after the wave began`
      + (late.length ? ` — LATE: ${late.join(', ')}` : ''),
  );
  await ensureWatchdogs();
  // A watchdog that is only raised at boot is a watchdog that dies once and stays dead - which is how the guard
  // disappeared for a minute while mining went unmanaged. Re-check on a slow interval; it is one GET per tick.
  setInterval(() => {
    ensureWatchdogs().catch((e) => console.log(`[watch] re-check failed: ${e.message}`));
  }, 30000).unref?.();
  return pwChild;
}


/**
 * Extra tabs the operator declares in electron/tabs.json:
 *   { "tabs": [ { "name": "YuE studio", "path": "localhost:8090" } ] }
 * A service that owns a page gets a tab here — the page lives in THIS window,
 * never in the system browser. Missing or broken file = no extra tabs, no failure.
 */
function extraTabs() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(HERE, 'tabs.json'), 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.tabs) ? raw.tabs : [];
    return list
      .filter((t) => t && typeof t.name === 'string' && typeof t.path === 'string')
      .map((t) => ({ type: 'tab', name: t.name, path: t.path.replace(/^https?:\/\//, '') }));
  } catch {
    return [];
  }
}

async function main() {
  // 0) THE DOORS — hidden, owned, and answering BEFORE any window exists.
  //    ProcessWrapper keeps the other doors' consoles; the shell keeps ProcessWrapper.
  const pwChild = await ensureDoors();

  // 1) the app's own door
  const { createBasicServer } = await load('public/js/basicServer.js');

  // 2) THE EVENT_HANDLER DOOR ON :8126 IS THE ONE BOOK. The shell declares every control it owns there — one
  //    palette entry per tab and per menu action, each saying what a click does — and fires a click THROUGH the
  //    door instead of keeping a private log. The private handler this replaced made two books and one was empty:
  //    the door answered event_list with nothing while the window's own log held 24 tab-clicks, so "what can be
  //    clicked" had no honest answer anywhere. One handler, one palette, one log.
  const EH = DOORS.eventHandlerUrl;
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const declaredHere = new Set();
  const postJson = async (path, body) => {
    try {
      const r = await fetch(`${EH}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const declare = async (name, description) => {
    if (declaredHere.has(name)) return true;
    const answer = await postJson('/api/events/declare', { name, description });
    if (answer && answer.ok) declaredHere.add(name);
    return !!(answer && answer.ok);
  };
  const fire = async (name, payload, source = 'system') => {
    if (!declaredHere.has(name)) await declare(name, '');
    return postJson('/api/events/trigger', { name, payload: payload ?? {}, source });
  };
  const ehAdapter = {
    trigger: (name, payload) => {
      const p = payload ?? {};
      const tab = typeof p.name === 'string' ? p.name : '';
      // a click in the strip IS the user's click — it lands on the palette under the tab's own name, with the
      // source saying who did it, so the record answers "he clicked Thoughts at 02:04" without reading a page.
      if (name === 'tab-click' && tab) void fire(`electron.tab.${slug(tab)}`, { tab }, 'user');
      else if (name === 'tab-close' && tab) void fire(`electron.tab.close.${slug(tab)}`, { tab }, 'user');
      else void fire(name, p, 'system');
      return null;
    },
  };

  /** The shell's own controls, on the palette: every tab it can select or close, every action its menus offer. */
  const shellPalette = async () => {
    let n = 0;
    for (const tab of ui.CATALOG) {
      if (await declare(`electron.tab.${slug(tab.name)}`, `select the ${tab.name} tab (${tab.path})`)) n += 1;
      if (await declare(`electron.tab.close.${slug(tab.name)}`, `close the ${tab.name} tab`)) n += 1;
    }
    for (const [name, what] of [
      ['reload', 'reload every tab in place'],
      ['restart', 'restart the window'],
      ['quit', 'quit Hydra and pop every door'],
      ['open-help', 'open the Help tab for a module'],
      ['set-mode', 'change the user level (basic · advanced · development)'],
      ['show-all', 'show or hide every tab'],
      ['reset-tabs', 'reset the tab list to this level’s defaults'],
    ]) {
      if (await declare(`electron.action.${slug(name)}`, what)) n += 1;
    }
    console.log(`[events] shell palette: ${n} controls declared on ${EH}`);
  };
  void shellPalette();

  // 1) the app's own door — wrap it if it is already answering (its own console),
  //    stand one up only when it is not (standalone shell)
  const basicUrl = `http://127.0.0.1:${PORT}`;
  let basic = null;
  let doorRunning = false;
  try {
    const probe = await fetch(basicUrl + '/api/basic/state');
    doorRunning = probe.ok;
  } catch {
    doorRunning = false;
  }
  if (doorRunning) {
    console.log(`[basic] the door is already answering on ${basicUrl} — wrapping the running one`);
  } else {
    const { createBasicServer } = await load('public/js/basicServer.js');
    basic = await createBasicServer({ doors: DOORS, port: PORT, host: '127.0.0.1', eh: ehAdapter });
    console.log(`[basic] UI + API on ${basic.url} (started by the shell)`);
  }
  console.log(`[basic] doors: services ${DOORS.servicesUrl} · pw ${DOORS.pwUrl} · rm ${DOORS.rmUrl} · state ${DOORS.stateUrl}`);

  if (HEADLESS) {
    // Debug path: the doors are up and owned (hidden); deliberately no window.
    console.log('[basic] headless — doors up, no window. Ctrl+C / kill this process to stop.');
    return;
  }

  // 3) the shell
  //    Renderer diagnostics: a blank white wrapper window means the page threw or a
  //    sub-frame refused to load, and electron swallows both by default. Log them.
  app.on('web-contents-created', (_evt, wc) => {
    wc.on('console-message', (_e, level, message, line, sourceId) => {
      if (level >= 2) console.log(`[renderer:${level}] ${message} (${String(sourceId).split('/').pop()}:${line})`);
    });
    wc.on('did-fail-load', (_e, code, desc, url) => {
      if (code !== -3) console.log(`[renderer] failed ${code} ${desc} ${url}`);
    });
  });
  // THE FACE: what this window shows, at which user level, and the menus that reach the rest.
  const SETTINGS_FILE = path.join(HERE, 'ui.json');
  const settings = ui.readSettings(SETTINGS_FILE);
  // a known address when it is free (8199), an ephemeral one when it is not — the menu always knows the real one
  const help = await ui
    .startHelpServer(SHELF, { port: Number(process.env.BASIC_HELP_PORT ?? 8199) })
    .catch(() => ui.startHelpServer(SHELF));
  console.log(`[ui] level=${settings.mode} tabs=${ui.visibleTabs(settings).map((t) => t.name).join(',')} help=${help.url}`);

  const ewMod = await loadShelf('Electron_Wrapper/Electron_Wrapper_module.js');
  const trayIcon = path.join(SHELF, 'Electron_Wrapper', 'assets', 'tray.png');
  const windowIcon = path.join(SHELF, 'Electron_Wrapper', 'assets', 'icon.png');
  const wrapper = await ewMod.createModule({
    electron: { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain },
    // The window is the face of the app: give it the Hydra mark and its own name, instead of Electron's
    // default diamond and the string "Electron_Wrapper" in the taskbar.
    window: fs.existsSync(windowIcon) ? { title: 'Hydra V2', icon: windowIcon } : { title: 'Hydra V2' },
    template: { spots: [{ id: 'main', title: 'Basic' }], arrangement: 'row' },
    entries: [
      // The catalog decides. Basic mode = the Menu and nothing else; the other levels add
      // Memory, Echidna and the plumbing, and View can tick any single tab on or off.
      ...ui.visibleTabs(settings).map(ui.tabEntry),
      // Anything still declared in tabs.json that the catalog does not know about.
      ...extraTabs().filter((t) => !ui.CATALOG.some((c) => c.name === t.name)),
      // The Process tab used to be listed here by hand; it is catalogue row 'Process' now.
    ],
    tray: fs.existsSync(trayIcon) ? { icon: trayIcon, tooltip: 'Basic — service shelf' } : { enabled: false },
    eventHandler: ehAdapter,
    state: { endpoint: DOORS.stateUrl },
    // The footer: one line, straight from the Scheduler's own book plus the standby guard's report. Nothing is
    // computed here - the shell asks the node what its card is doing and prints the answer verbatim.
    status: { url: `${DOORS.schedulerUrl}/api/statusline`, intervalMs: 2000, label: 'Process' },
  });
  await wrapper.whenBooted;
  // The single-instance handler runs outside main(), so the wrapper is published where it can reach it: without this a
  // refused second launch could only write a log line, and the operator saw a dead button.
  globalThis.__hydraWrapper = wrapper;

  // ── the hands behind the menu bar ──────────────────────────────────────────
  const reloadTabs = () => {
    const wins = BrowserWindow.getAllWindows();
    for (const w of wins) {
      w.webContents
        .executeJavaScript("Array.from(document.querySelectorAll('iframe')).forEach(function (f) { f.src = f.src; });", true)
        .catch(() => { /* a window mid-teardown has nothing to reload */ });
    }
  };

  /** Best effort: bring the window forward and click that tab in the strip, if it is there yet. */
  const focusTab = (name) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (!w) return;
    w.webContents
      .executeJavaScript(
        `(() => { const tabs = Array.from(document.querySelectorAll('.lm_tab, [role="tab"], .tab'));` +
          ` const hit = tabs.find((t) => (t.textContent || '').trim().startsWith(${JSON.stringify(name)}));` +
          ` if (hit) { hit.click(); return true; } return false; })()`,
        true,
      )
      .catch(() => { /* the strip may not be up yet */ });
  };

  const actions = {
    openTab(name) {
      const tab = ui.tabFor(name);
      if (!tab) return;
      wrapper.register(ui.tabEntry(tab));
      wrapper.show();
      focusTab(tab.name);
    },
    openHelp(moduleName) {
      wrapper.register({ type: 'tab', name: 'Help', path: `${help.url}${moduleName ? '/' + moduleName : '/'}` });
      wrapper.show();
      focusTab('Help');
      // gate 2: the control is declared on :8126, so its click has to land there too — a palette entry with no
      // receipt is a promise nothing keeps. Source 'user': a menu click is the operator's hand, not an agent's ask.
      void fire('electron.action.open-help', { module: moduleName ?? null }, 'user');
    },
    setMode(mode) {
      void fire('electron.action.set-mode', { mode }, 'user');
      settings.mode = mode;
      settings.showAll = false; // changing level means "use that level's defaults"
      ui.writeSettings(SETTINGS_FILE, settings);
      scheduleRefresh();
    },
    setShowAll(value) {
      void fire('electron.action.show-all', { value: value === true }, 'user');
      settings.showAll = value === true;
      ui.writeSettings(SETTINGS_FILE, settings);
      scheduleRefresh();
    },
    resetTabs() {
      void fire('electron.action.reset-tabs', {}, 'user');
      settings.tabs = {};
      ui.writeSettings(SETTINGS_FILE, settings);
      scheduleRefresh();
    },
    toggleTab(name) {
      const shown = ui.visibleTabs(settings).some((t) => t.name === name);
      settings.tabs[name] = !shown;
      ui.writeSettings(SETTINGS_FILE, settings);
      scheduleRefresh();
    },
    reload() {
      void fire('electron.action.reload', {}, 'user');
      reloadTabs();
    },
    restart() {
      // let the receipt land before the process that writes it dies; 120 ms is a handler round-trip on this LAN
      void fire('electron.action.restart', {}, 'user');
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 120);
    },
    quit() {
      void fire('electron.action.quit', {}, 'user');
      setTimeout(() => app.quit(), 120);
    },
  };

  /**
   * Rebuilding the menu bar from inside a menu item's own click is how Electron dies on Windows: the menu being
   * handled is destroyed while it is still executing. Every settings change therefore lands on a timer, once the
   * click has returned, and only one rebuild is ever queued.
   */
  let refreshQueued = null;
  function scheduleRefresh() {
    if (refreshQueued) return;
    refreshQueued = setTimeout(() => {
      refreshQueued = null;
      try {
        refresh();
      } catch (err) {
        console.error('[ui] refresh failed (window kept):', err);
      }
    }, 60);
  }

  /** Reconcile the window with the settings: tabs on/off, menu bar rebuilt. */
  function refresh() {
    const keep = new Set(ui.visibleTabs(settings).map((t) => t.name));
    for (const tab of ui.CATALOG) {
      if (keep.has(tab.name)) {
        try {
          wrapper.register(ui.tabEntry(tab));
        } catch (err) {
          console.error(`[ui] could not register tab ${tab.name}:`, err);
        }
      } else {
        try {
          wrapper.unregister('tab', tab.name);
        } catch {
          /* never registered */
        }
      }
    }
    try {
      ui.applyMenus(wrapper, settings, actions);
    } catch (err) {
      console.error('[ui] could not rebuild the menu bar:', err);
    }
    console.log(`[ui] level=${settings.mode} showAll=${settings.showAll} tabs=${[...keep].join(',')}`);
  }
  refresh();

  // THE HANDS: a tab click fired at the door by an AGENT (Echidna, a phone, a script) is a click on this window.
  // The shell subscribes to its own palette and acts only on source 'agent' — a user's click is already on
  // screen, and acting on it again would be one click with two lives. Every action it takes comes back through
  // the same palette as electron.tab.<x> with source 'user', so the log shows both halves: asked, then done.
  const watchPalette = async () => {
    for (;;) {
      try {
        const res = await fetch(`${EH}/api/events/stream`);
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let cut;
          while ((cut = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            const data = frame
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim())
              .join('');
            if (!data) continue;
            let line = null;
            try {
              line = JSON.parse(data);
            } catch {
              continue;
            }
            if (!line || line.source !== 'agent' || typeof line.name !== 'string') continue;
            const m = /^electron\.tab\.([a-z0-9-]+)$/.exec(line.name);
            if (!m) continue;
            const tab = ui.CATALOG.find((t) => slug(t.name) === m[1]);
            if (tab) {
              actions.openTab(tab.name);
              void fire(`electron.tab.${m[1]}`, { tab: tab.name, acted: true }, 'user');
            }
          }
        }
      } catch {
        /* the door restarted or is down — retry in a breath, never throw out of the watcher */
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
  void watchPalette();

  console.log('[basic] shell up — the Menu is the face; View sets the level');

  // THE CLOSE LAW: closing this window pops EVERYTHING — services, providers, every
  // thread and the master tic. Closing is a plain app-quit, so without this the window
  // died and the whole shelf kept running (proven: doors 8125-8131 all survived).
  // The window asks the root to stand down, and the root takes its children with it —
  // including this shell. Nothing is left behind, which is the point of a stop-all.
  let stopFired = false;
  const popEverything = () => {
    if (stopFired) return;
    stopFired = true;
    const url = `${DOORS.pwUrl}/api/stop`;
    console.log('[basic] the window closed — asking the root to pop everything');
    try {
      // fire and do not wait on the reply: we are asking the thing that is about to kill us
      void fetch(url, { method: 'POST' }).catch(() => { /* the root died mid-answer, as designed */ });
    } catch { /* nothing left to say */ }
  };

  // Closing the window ends the app, deliberately. A process that keeps the single-instance lock with no window is the
  // one state a click on the shortcut cannot recover from, so it must not exist: ask the root to pop everything, then
  // quit for real if it has not already happened.
  app.on('window-all-closed', () => {
    popEverything();
    setTimeout(() => {
      try { app.quit(); } catch { /* on the way out already */ }
    }, 2500);
  });
  app.on('before-quit', popEverything);

  // Ctrl+R / F5 reloads every tab's page IN PLACE. The tabs are cross-origin iframes, so a
  // src reassignment is the only reload that works from the shell — and it means a door's
  // page can be edited and picked up without restarting this window.
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = String(input.key || '').toLowerCase();
      const reload = (input.control && key === 'r') || key === 'f5';
      if (!reload) return;
      event.preventDefault();
      win.webContents
        .executeJavaScript(
          "Array.from(document.querySelectorAll('iframe')).forEach(function (f) { f.src = f.src; });",
          true,
        )
        .catch(() => { /* a window mid-teardown has nothing to reload */ });
    });
  });

  app.on('will-quit', () => {
    if (basic) void basic.stop();
    // If the shell started ProcessWrapper, it does not outlive the window either.
    if (pwChild) {
      try {
        pwChild.kill();
      } catch {
        /* already gone */
      }
    }
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // A click on the desktop shortcut, or any second launch, arrives here - and before this was a log line only, so a
    // node whose window had been closed kept refusing every click in silence while its doors stayed up. Bring the
    // window forward, or ask the wrapper to make one if none is left.
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      console.log('[basic] another instance was refused - the open window was brought forward');
      return;
    }
    const wr = globalThis.__hydraWrapper;
    if (wr && typeof wr.show === 'function') {
      console.log('[basic] another instance was refused - no window was open, asking the wrapper to show one');
      try {
        wr.show();
      } catch (err) {
        console.log('[basic] the wrapper could not show a window: ' + (err && err.message));
      }
      return;
    }
    console.log('[basic] another instance was refused - one shelf per node');
  });
  app.whenReady().then(() => {
    main().catch((e) => {
      console.error('[basic] boot failed:', e);
      app.quit();
    });
  });
}

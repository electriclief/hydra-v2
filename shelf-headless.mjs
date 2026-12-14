/**
 * shelf-headless.mjs — the shelf as a SERVICE, with no Electron in the path.
 *
 * Why this exists: main.cjs --headless boots the same stack, but it is an Electron app, and Electron as a
 * scheduled SYSTEM task in session 0 is fragile (a single-instance lock with no window, no desktop for the
 * GPU process, exit code 1 with nothing in the log). The doors and Basic_App are plain Node; only the WINDOW
 * needs Electron. So the service path is Node only, and the window attaches to it as a viewer.
 *
 * Same contract as main.cjs ensureDoors():
 *   1. ProcessWrapper hidden (or adopted if it is already answering)
 *   2. every other door launched THROUGH ProcessWrapper, so its console is a tab in the window
 *   3. Basic_App in-process on :8130 — the run/gui API lives here even though its page is retired
 *
 * Idempotent: a door already answering is adopted, never restarted. Bind comes from HYDRA_HOST (0.0.0.0 here:
 * any device that pings gets welcomed, nothing is private, no auth).
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// "Answering" is not "owned" — see scripts/door-ownership.mjs. A port that answers with no live ProcessWrapper row
// is a stranger (a door typed by hand, a leftover, a model nobody booked) and is ADOPTED into the table, never
// launched: a second launch on a bound port dies EADDRINUSE while the door keeps answering, which reads as a crash.
import { ensureOwned, readListeners } from './scripts/door-ownership.mjs';

const MODULE = process.env.HYDRA_MODULE_ROOT || 'C:/AI/hydra-local/module';
const NODE = process.env.HYDRA_NODE || process.execPath;
const HOST = process.env.HYDRA_HOST || '0.0.0.0';
const PORT = Number(process.env.BASIC_PORT || 8130);

const DOORS = {
  servicesUrl: process.env.BASIC_SERVICES_URL || 'http://127.0.0.1:8128',
  pwUrl: process.env.BASIC_PW_URL || 'http://127.0.0.1:8125',
  rmUrl: process.env.BASIC_RM_URL || 'http://127.0.0.1:8129',
  stateUrl: process.env.BASIC_STATE_URL || 'http://127.0.0.1:8127',
};

// The persistence pair writes and reads ONE file, and their own defaults name different ones (StateToFile names it per
// writer, StateFromFile calls it state-snapshot.json) — two paths read as "the reader has nothing to replay" while the
// writer's snapshot sits in the next folder. Both rows name the same absolute path.
const SNAPSHOT = path.join(path.dirname(MODULE), 'data', 'state-snapshot.json');

// Echidna's two doors are deliberately absent: one Echidna per LAN, and this node is a service node.
const DOOR_TABLE = [
  // The node publishes its own root at boot and keeps one board file per writer, replayed before the port opens: a
  // reader that pulls this box the second it answers gets the tree, not a window where every door is still waking.
  { key: 'state', dir: 'State', port: 8127, args: ['--node', 'data/node.json', '--file', 'data/board.json', '--replay'] },
  // THE LOG, SECOND. Every other door declares its palette entries at boot, and a declare that reaches a closed port
  // is silently lost: measured 2026-12-06 after a cold boot, the handler was launched 41 s after the first doors and
  // the palette held 7 events instead of 61. Launching the handler first is what makes every later declaration land.
  { key: 'events', dir: 'Event_Handler', port: 8126, script: 'public/js/main.js' },
  { key: 'services', dir: 'Services', port: 8128 },
  { key: 'rm', dir: 'ResourceManager', port: 8129 },
  { key: 'join', dir: 'Join', port: 8131 },
  { key: 'resolver', dir: 'StateResolver', port: 8136, args: ['--root-claim'] },
  // THE PERSISTENCE PAIR, in the wave at last. The reader comes first: it replays yesterday's snapshot into a registry
  // that may have come up empty, and only then does the writer snapshot the reconciled board — writer-first would
  // replace the phone book with the near-empty board it is about to hand back. Neither door was on any launch table,
  // and the writer's declared port was HermesService's (:8151), so the pair could not have bound at boot even then:
  // a documented door that is absent at the port, which at a port is indistinguishable from a crash.
  { key: 'statefromfile', dir: 'StateFromFile', port: 8167, args: ['--state', 'http://127.0.0.1:8127', '--file', SNAPSHOT, '--auto'] },
  { key: 'statetofile', dir: 'StateToFile', port: 8169, args: ['--state', 'http://127.0.0.1:8127', '--file', SNAPSHOT, '--every', '60'] },
  // THE HYDRA STORE. The one durable place a fact can live transactionally: one SQLite file, collections of documents,
  // MCP on the same port (memory_put/get/list/search/forget). It was written on 29 November and had NO row on either
  // launch table, so every session that wanted to remember something found :8160 closed and wrote a JSON file instead.
  { key: 'store', dir: 'Store', port: 8160 },
  // The LAN rung: the same State door one level up, memory-only (Mirror republishes into it every tick), plus the LAN
  // beat that runs the data-lan book. Both were built in November and neither was on any boot list.
  { key: 'lanstate', dir: 'State', port: 8148 },
  // THE CONTROLLER. The boot book is desired state, not runtime data: PhoenixCycle holds it in data/entries.json
  // (committed, rev-stamped) and reconciles it onto the engine. It is declared before the LAN beat for the same reason
  // it precedes :8146 on the other table — the rows the beat runs are the rows this door owns.
  { key: 'phoenixcycle', dir: 'PhoenixCycle', port: 8161 },
  // THE NODE BEAT and the LAN beat are BOTH server/main.js. entryFor() guesses public/js then src/, and Phoenix has
  // neither - so until a row could name its own script the LAN row launched a path that does not exist and the node
  // beat had no row at all on this table. A launcher that cannot carry a row's script cannot express a door.
  { key: 'phoenix', dir: 'Phoenix', port: 8146, script: 'server/main.js' },
  { key: 'phoenix-lan', dir: 'Phoenix', port: 8149, script: 'server/main.js', args: ['--state', 'http://127.0.0.1:8148'], env: { PHOENIX_DATA: 'data-lan' } },
  // the scheduler runs the LOCAL runner here: it owns the card, so it is the one that evicts and starts models
  { key: 'scheduler', dir: 'Scheduler', port: 8132, args: ['--runner', 'local'] },
  { key: 'menu', dir: 'Menu', port: 8133 },
  // THE SEVEN THE PROBE CALLED DOWN. Six are doors and are tabled here; AppPlug is NOT one of them and is left out on
  // purpose - it is an ADAPTER (one row per app manifest, `--app apps/<name>.json`), and the only manifest on disk is
  // the foo_bar demo, so a row for it would launch a demo against nothing. Its line on 2aa9e37b records the reason.
  // Scripts are named because entryFor() guessing public/js then src/ is wrong for AgentBridge (server).
  // The three that want hardware (camera, speakers, microphone) are declared on purpose: a door that answers and says
  // "no device" is a fact, and a door that is absent at the port is indistinguishable from a crash.
  { key: 'firstrun', dir: 'FirstRun', port: 8166, script: 'public/js/main.js' },
  { key: 'monitor', dir: 'Monitor', port: 8157, script: 'src/main.js' },
  { key: 'agentbridge', dir: 'AgentBridge', port: 8155, script: 'server/main.js' },
  { key: 'videoin', dir: 'VideoIn', port: 8162, script: 'src/main.js' },
  { key: 'audioout', dir: 'AudioOut', port: 8163, script: 'src/main.js' },
  { key: 'wakeword', dir: 'WakeWord', port: 8164, script: 'src/main.js' },
  // THE FOUR THE SWEEP NEEDED. All four were built and none was on either launch table, so a cold boot answered
  // 19 of 23 doors: the event handler that gate 2 routes every module's events through, the intention store the
  // operator actually reads (its frontier is what "continue ToT" opens), the LAN reader (Mirror, :8137), and the
  // remote-run door (Access, :8143). Measured 2026-12-06 03:02Z. A door absent at its port is indistinguishable
  // from a crash, and "events go through the handler" cannot be proved against a handler that never starts.
  { key: 'tot', dir: 'TrainOfThought', port: 8135, script: 'public/js/main.js' },
  { key: 'mirror', dir: 'Mirror', port: 8137, script: 'src/main.js' },
  { key: 'access', dir: 'Access', port: 8143, script: 'server/main.js' },
  // THE NINE THAT WERE ONLY EVER HAND-STARTED. Each was running on a port with a ProcessWrapper row, so the shelf
  // looked complete — but none was on a launch table, which means a bounce (the only way to load new ProcessWrapper
  // code) leaves them dark, and a door absent at its port is indistinguishable from a crash. Measured 2026-12-06:
  // 8134 8139 8144 8147 8150 8151 8165 8888 all answering with a pw row, none tabled.
  // Echidna :8138 stays OFF this table on purpose — the header of this file says one Echidna per LAN and this node is
  // a service node. It runs here by hand; whether 123 hosts the LAN's Echidna is the operator's call, not a launcher
  // default (filed on 8a98beec).
  { key: 'sessiondiary', dir: 'SessionDiary', port: 8134, args: ['--scan', '120'] },
  { key: 'tellmom', dir: 'TellMom', port: 8139, script: 'public/js/main.js' },
  { key: 'tts', dir: 'TTS', port: 8144, script: 'server/main.js' },
  { key: 'minerstate', dir: 'MinerState', port: 8147, script: 'server/main.js' },
  { key: 'litegraph', dir: 'LiteGraph', port: 8150, script: 'server/main.js' },
  { key: 'hermes', dir: 'HermesService', port: 8151, script: 'server/main.js' },
  { key: 'audioin', dir: 'AudioIn', port: 8165, script: 'src/main.js' },
  { key: 'portal', dir: 'Portal', port: 8888, script: 'src/main.js', args: ['--cycle-auto'] },
  // THE FILE SERVER + /ea HUB (:8140) - see main.cjs's DOOR_TABLE note. Every node bootstrap URL lives here.
  { key: 'access-hub', dir: '../scripts', port: 8140, script: 'access-hub.mjs' },
];

const LOG_FILE = process.env.HYDRA_LOG || 'C:/AI/hydra-local/logs/shelf.log';
try { mkdirSync(path.dirname(LOG_FILE), { recursive: true }); } catch { /* fine */ }

const log = (...a) => {
  const line = `${new Date().toISOString()} ${a.join(' ')}`;
  console.log(line);
  // Task Scheduler discards a task's stdout, so the service log is written here rather than by a shell redirect.
  try { appendFileSync(LOG_FILE, line + '\n'); } catch { /* logging must never kill the shelf */ }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// READY IS A BOUND PORT, NOT AN HTTP 200. `up()` asks GET / with a 1.5 s budget, which is right for "is this door
// serving" and wrong for "has it started": AgentBridge binds in ~1 s and then spends ~35 s loading, and SessionDiary
// binds and then regenerates 4,000 pages (59 s). Measured 2026-12-08T00:48Z: both were reported "not answering after
// 40 s" by the wave while their own streams said "up on :8155"/":8134" a second in and /health answered 200 a minute
// later. A TCP connect is the honest readiness signal - the door has the port - and it cannot be delayed by work the
// door does after binding.
const bound = (port, ms = 1200) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port });
  const done = (v) => { try { s.destroy(); } catch { /* already gone */ } resolve(v); };
  s.setTimeout(ms);
  s.once('connect', () => done(true));
  s.once('timeout', () => done(false));
  s.once('error', () => done(false));
});
// A door's entry file is not one convention: the TypeScript modules build to public/js/main.js, a module written as
// ESM runs src/main.js as it sits. Picking the wrong one is a door that fails at boot with MODULE_NOT_FOUND while
// every other door on the node looks healthy (that is exactly how the resolver went missing on a fresh node).
const entryFor = (dir) => {
  const built = path.join(MODULE, dir, 'public', 'js', 'main.js');
  return existsSync(built) ? 'public/js/main.js' : 'src/main.js';
};
const doorArgs = (dir, port, extra = [], script = null) => [script || entryFor(dir), '--port', String(port), '--host', HOST, ...extra];

async function up(port, p = '/') {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: ctl.signal });
    clearTimeout(t);
    return r.status < 500;
  } catch {
    return false;
  }
}

async function waitDoor(port, p = '/', ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await up(port, p)) return true;
    await sleep(500);
  }
  return false;
}

function spawnHidden(dir, port, extra = [], script = null) {
  return spawn(NODE, doorArgs(dir, port, extra, script), {
    cwd: path.join(MODULE, dir),
    windowsHide: true,
    stdio: 'ignore',
    detached: false,
  });
}

async function pwLaunch(dir, port, name, extra = [], env = null, script = null) {
  const body = { name, command: NODE, args: doorArgs(dir, port, extra, script), cwd: path.join(MODULE, dir), tag: 'door' };
  // e.g. PHOENIX_DATA=data-lan is the only difference between the LAN beat and the node beat; drop it and the door
  // starts cleanly serving the wrong book (the failure reads as "the LAN checks stopped running", not as a bad launch).
  if (env && typeof env === 'object') body.env = env;
  const r = await fetch(`${DOORS.pwUrl}/api/processes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`POST /api/processes -> ${r.status} ${await r.text()}`);
  return (await r.json()).process;
}

/**
 * The monitor is state, so the mining line on it must not be a per-node script deployed by hand.
 * If this node declares a miner API port, the shelf raises ONE publisher row and the board carries it;
 * a node with no miner says so and is not a special case. Same code path on every box.
 */
async function ensureMiningPublisher() {
  const ROOT = process.env.HYDRA_ROOT || 'C:/AI/hydra-local';
  const nodeJson = path.join(ROOT, 'module', 'Menu', 'data', 'node.json');
  let apiPort = 0;
  try {
    const raw = JSON.parse(readFileSync(nodeJson, 'utf8').replace(/^\uFEFF/, ''));
    const args = raw?.standby?.start?.args ?? [];
    const i = args.indexOf('--apiport');
    apiPort = i > -1 ? Number(args[i + 1]) : Number(raw?.miner?.apiPort ?? 0);
  } catch (e) {
    log(`[shelf] node.json unreadable (${e.message}) — not raising a mining publisher`);
    return;
  }
  if (!apiPort) {
    log('[shelf] this node declares no miner api port — no mining publisher');
    return;
  }
  try {
    const rows = await (await fetch(`${DOORS.pwUrl}/api/processes`)).json();
    const running = (rows.processes ?? []).some((r) => r.name === 'monitor-mining' && r.life === 'running');
    if (running) {
      log('[shelf] mining publisher already running');
      return;
    }
    const script = path.join(ROOT, 'scripts', 'monitor-mining.mjs');
    const r = await fetch(`${DOORS.pwUrl}/api/processes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'monitor-mining',
        tag: 'watch',
        command: NODE,
        args: [script, '--root', ROOT, '--echidna', '8138', '--interval', '10'],
        cwd: ROOT,
      }),
    });
    if (!r.ok) throw new Error(`POST /api/processes -> ${r.status}`);
    log(`[shelf] mining publisher raised for api port ${apiPort}`);
  } catch (e) {
    log(`[shelf] mining publisher not raised: ${e.message}`);
  }
}

async function ensureUpdateDaily() {
  // The daily self-update check is a ProcessWrapper row, not a loose background process: one row named update-daily,
  // raised from this table so a headless relaunch keeps it (main.cjs's WATCHDOG_TABLE carries the same row).
  try {
    const rows = await (await fetch(`${DOORS.pwUrl}/api/processes`)).json();
    const running = (rows.processes ?? []).some((r) => r.name === 'update-daily' && !['exited', 'failed', 'killed'].includes(r.life));
    if (running) {
      log('[shelf] update-daily already running');
      return;
    }
    const root = path.resolve(MODULE, '..');
    const r = await fetch(`${DOORS.pwUrl}/api/processes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'update-daily',
        tag: 'watch',
        command: NODE,
        args: [path.join(root, 'scripts', 'update-daily.mjs')],
        cwd: root,
      }),
    });
    if (!r.ok) throw new Error(`POST /api/processes -> ${r.status}`);
    log('[shelf] update-daily raised');
  } catch (e) {
    log(`[shelf] update-daily not raised: ${e.message}`);
  }
}

async function main() {
  // --repair: a shelf is already serving and one or more doors died. Launch only the missing ones through
  // ProcessWrapper, then exit - do NOT hold a second shelf and do NOT bind Basic_App (8130 is taken).
  // Without this, a single dead door was unrepairable by any script: the supervisor's own guard answered
  // "a shelf is already serving" and left the hole (measured 2026-12-06: state :8127 died with no PW row).
  const REPAIR = process.argv.includes('--repair');
  log(`[shelf] host=${HOST} node=${NODE}${REPAIR ? '  (repair)' : ''}`);

  // One shelf per box. A second one would adopt half the doors, rebind the rest, and split the record between
  // two owners - worse than not starting at all. The Menu door is the signature of a shelf that is already serving.
  if (await up(8133, '/api/menu')) {
    if (!REPAIR) {
      log('[shelf] a shelf is already serving on this box - leaving it alone and exiting');
      process.exit(0);
    }
    log('[shelf] a shelf is serving - repairing missing doors only');
  }

  if (await up(8125, '/api/processes')) {
    log('[shelf] ProcessWrapper already up on 8125 — adopting');
  } else {
    log('[shelf] starting ProcessWrapper hidden');
    spawnHidden('ProcessWrapper', 8125);
    if (!(await waitDoor(8125, '/api/processes', 25000))) throw new Error('ProcessWrapper never answered on 8125');
    log('[shelf] ProcessWrapper up on 8125');
  }

  // WHO IS LISTENING, once per pass. One OS read for every port on the box, so the ownership check below costs a
  // lookup instead of a PowerShell per door. Unreadable is a finding, not a crash: the boot still raises doors, it
  // just cannot say whether the ones that answered are owned.
  let listeners = null;
  try {
    listeners = await readListeners();
    log(`[shelf] listener table: ${listeners.size} ports`);
  } catch (e) {
    log(`[shelf] WARNING listener table unreadable (${e.message}) — ownership of answering doors unproven this pass`);
  }

  // TWO PHASES, NOT A TRICKLE. This loop used to launch a door and then WAIT for it (up to 30 s) before starting the
  // next, so ONE slow door serialised the whole wave. Measured 2026-12-08T00:45Z on six doors: 45.4 s wall, of which
  // 30.9 s was AgentBridge's wait while five healthy doors sat unstarted. A reboot is a WAVE — launch every door, then
  // wait ONCE — and the pass records a per-door time (launch stamp -> first answer) so "the boot took N s" can always
  // name the door that took them.
  const waveStart = Date.now();
  const launched = new Map(); // key -> { d, at, how }
  let adoptedCount = 0;
  for (const d of DOOR_TABLE) {
    // ADOPT A BOUND PORT. A door that has the port but is still working (SessionDiary rebuilding its pages) answers no
    // HTTP yet; launching a second copy of it would die EADDRINUSE while the first one keeps serving — a self-inflicted
    // "crash" that reads like the door is broken.
    const answering = await up(d.port);
    const taken = answering || (await bound(d.port));
    if (taken) {
      // Answering is not owned. A door the table launched has a live row; a stranger has none and gets adopted.
      const own = listeners
        ? await ensureOwned({ key: d.key, port: d.port, cwd: path.join(MODULE, d.dir), pwUrl: DOORS.pwUrl, listeners, log })
        : { owned: false, how: 'no-listener-table' };
      if (own.owned && own.how === 'row') log(`[shelf] ${d.key} already up on ${d.port} — row ${own.id}`);
      else if (!own.owned) log(`[shelf] WARNING ${d.key} answers on ${d.port} but NO row owns it (${own.how})`);
      if (!answering) log(`[shelf] ${d.key} holds ${d.port} but does not answer yet — adopted, not relaunched`);
      adoptedCount += 1;
      continue;
    }
    const at = Date.now();
    try {
      const rec = await pwLaunch(d.dir, d.port, `${d.key}-${d.port}`, d.args || [], d.env || null, d.script || null);
      launched.set(d.key, { d, at, how: rec?.id || 'launched' });
      log(`[shelf] ${d.key} -> ProcessWrapper tab (${rec?.id || 'launched'})`);
    } catch (e) {
      log(`[shelf] ${d.key} via PW failed (${e.message}) — hidden fallback`);
      spawnHidden(d.dir, d.port, d.args || [], d.script || null);
      launched.set(d.key, { d, at, how: 'hidden-fallback' });
    }
  }

  // ONE WAIT PASS, every launched door polled in the same tick. The deadline is the pass's, not each door's: a door
  // that needs 35 s no longer costs the other doors their start, and a door that never comes up is named with its time.
  const deadline = Date.now() + 40000;
  const ready = [];
  while (launched.size && Date.now() < deadline) {
    for (const [key, v] of [...launched]) {
      if (await bound(v.d.port)) {
        const ms = Date.now() - v.at;
        ready.push({ key, port: v.d.port, ms, how: v.how });
        launched.delete(key);
        log(`[shelf] ${key} ready in ${ms}ms on ${v.d.port} (${v.how})`);
      }
    }
    if (launched.size) await sleep(250);
  }
  for (const [key, v] of launched) {
    log(`[shelf] WARNING ${key} not answering on ${v.d.port} after ${Date.now() - v.at}ms (${v.how})`);
  }
  const wave = {
    at: new Date().toISOString(), tabled: DOOR_TABLE.length, adopted: adoptedCount,
    launched: ready.length, stillDown: [...launched.keys()], totalMs: Date.now() - waveStart, doors: ready,
  };
  log(`[shelf] wave: ${wave.tabled} tabled, ${wave.adopted} adopted, ${wave.launched} launched+ready, ${wave.stillDown.length} still down in ${wave.totalMs}ms`);
  // THE NUMBER HAS TO SURVIVE THE WINDOW. A boot's per-door times are evidence, not console noise: publish them so the
  // next session reads the last wave from State instead of grepping a log. The name carries the node's own ref.
  try {
    let ref = '123';
    try {
      const nodeRaw = JSON.parse(readFileSync(path.join('C:/AI/hydra-local/module/Menu/data/node.json'), 'utf8').replace(/^\uFEFF/, ''));
      if (nodeRaw?.ref) ref = String(nodeRaw.ref);
    } catch { /* the shelf's own ref is a nicety, not a boot step */ }
    const pr = await fetch(`${DOORS.stateUrl}/api/state/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `node.${ref}.boot.wave`, owner: 'shelf', content: wave }),
    });
    log(`[shelf] wave published as node.${ref}.boot.wave (${pr.status})`);
  } catch (e) {
    log(`[shelf] wave not published: ${e.message}`);
  }

  if (REPAIR) {
    // The repair pass is done once every tabled door has had its chance; do not start Basic_App (8130 is taken).
    const stillDown = [];
    for (const d of DOOR_TABLE) if (!(await up(d.port))) stillDown.push(`${d.key}:${d.port}`);
    log(`[shelf] repair done - ${DOOR_TABLE.length - stillDown.length}/${DOOR_TABLE.length} tabled doors answering`
      + (stillDown.length ? ` (still down: ${stillDown.join(', ')})` : ''));
    process.exit(0);
  }

  // the monitor carries the mining line because the node says it mines — not because someone deployed a script here
  await ensureMiningPublisher();
  // the daily self-update check is a row too: visible in ProcessWrapper, published node.<ref>.update, dies with the shelf
  await ensureUpdateDaily();

  const { createBasicServer } = await import(pathToFileURL(path.join(MODULE, 'Basic_App/public/js/basicServer.js')).href);
  const ehMod = await import(pathToFileURL(path.join(MODULE, 'Event_Handler/Event_Handler_module.js')).href);
  const eh = ehMod.createModule({ logPath: path.join(MODULE, 'Basic_App/data/events.log') });
  const seen = new Set();
  const ensure = (name) => {
    if (seen.has(name)) return;
    try { eh.handler.register(name, () => ({ ok: true })); } catch { /* already registered */ }
    seen.add(name);
  };
  const ehAdapter = {
    trigger: (name, payload) => {
      ensure(name);
      try { return eh.handler.trigger(name, payload ?? {}, { source: 'system' }); } catch { return null; }
    },
  };

  const basic = await createBasicServer({ doors: DOORS, port: PORT, host: HOST, eh: ehAdapter });
  log(`[shelf] Basic_App API on ${basic.url}`);
  log('[shelf] up — doors owned by ProcessWrapper, no window, LAN-open');

  const stop = async (sig) => {
    log(`[shelf] ${sig} — asking ProcessWrapper to stop its children`);
    try { await fetch(`${DOORS.pwUrl}/api/stop`, { method: 'POST' }); } catch { /* it is dying with us */ }
    try { await basic.stop(); } catch { /* already gone */ }
    setTimeout(() => process.exit(0), 1500);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((e) => {
  log(`[shelf] boot failed: ${e && e.stack ? e.stack : String(e)}`);
  process.exit(1);
});

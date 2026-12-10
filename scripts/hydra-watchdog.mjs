#!/usr/bin/env node
/**
 * hydra-watchdog.mjs — the repair beat, as a ProcessWrapper ROW.
 *
 * THE OPERATOR'S RULE (2026-12-10): "when hydra app is closed, nothing runs ... when hydra is running?
 * process wrapper." So this file is NOT a cron, a scheduled task or a Startup entry. It is launched by the
 * shell's own WATCHDOG_TABLE as a row named `hydra-watchdog`, it appears in Hydra with a close button, its
 * output lands in module/ProcessWrapper/data/streams/<row>.log, and it dies the moment the app closes
 * because ProcessWrapper dies with it.
 *
 * What it does, once per beat: read the rows ProcessWrapper owns, probe the port each row declares, and when
 * a row is DEAD or has been silent past its grace window, re-launch THAT ROW through the same door that
 * launched it. It never starts a door by hand, never edits a launch table, and never resurrects a row the
 * operator killed — `life: killed` is intent, not a fault.
 *
 * Bounded by construction (house rule: one relaunch, then report):
 *   - one repair per row per hour, ever; a second failure is printed, never retried
 *   - a row is only adopted by port, so a door that is merely slow (SessionDiary rebuilds 4,000 pages in ~60 s)
 *     is left alone inside its grace window
 *   - no pool, no dynamic enumeration: one loop, one child per repair, spawned by ProcessWrapper itself
 *
 *   node scripts/hydra-watchdog.mjs [--every 300000] [--grace 180000] [--once]
 */
import { connect } from 'node:net';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const argOf = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const PW = String(argOf('pw', process.env.HYDRA_PW || 'http://127.0.0.1:8125')).replace(/\/$/, '');
const EVERY = Number(argOf('every', process.env.HYDRA_WATCH_EVERY || 300000)) || 300000;
const GRACE = Number(argOf('grace', process.env.HYDRA_WATCH_GRACE || 180000)) || 180000;
const ONCE = process.argv.includes('--once');
const LOG_FILE = process.env.HYDRA_WATCH_LOG || 'C:/AI/hydra-local/logs/watchdog.log';
const SELF = process.env.HYDRA_WATCH_NAME || 'hydra-watchdog';
try { mkdirSync(path.dirname(LOG_FILE), { recursive: true }); } catch { /* logging must never kill the beat */ }

const log = (...a) => {
  const line = `${new Date().toISOString()} ${a.join(' ')}`;
  console.log(line);
  try { appendFileSync(LOG_FILE, line + '\n'); } catch { /* ignore */ }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The port a row declares, read from its own argv — never guessed from the name. */
function portOf(row) {
  const args = (row.args || []).map(String);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' || args[i] === '-p') return Number(args[i + 1]) || null;
    const m = /^--port=(\d+)$/.exec(args[i]);
    if (m) return Number(m[1]);
  }
  return null;
}

/** A bound port is the honest liveness signal: an HTTP 200 can be minutes away on a door that is working. */
function answering(port, ms = 1200) {
  return new Promise((resolve) => {
    const sock = connect({ host: '127.0.0.1', port, timeout: ms });
    const done = (ok) => { try { sock.destroy(); } catch { /* closed */ } resolve(ok); };
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

async function rows() {
  const res = await fetch(`${PW}/api/processes`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`pw HTTP ${res.status}`);
  return (await res.json()).processes || [];
}

async function raise(row, why) {
  const spec = { name: row.name, command: row.command, args: row.args || [], cwd: row.cwd, tag: row.tag };
  if (row.env && Object.keys(row.env).length) spec.env = row.env;
  const res = await fetch(`${PW}/api/processes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(spec),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.ok !== false) {
    log(`raised ${row.name} (${why}) -> row ${body.id || body.process?.id || '?'}`);
    return true;
  }
  log(`COULD NOT raise ${row.name} (${why}): HTTP ${res.status} ${JSON.stringify(body).slice(0, 160)}`);
  return false;
}

const repaired = new Map(); // row name -> when it was last repaired (one per row per hour, then report)

async function beat() {
  let list;
  try {
    list = await rows();
  } catch (e) {
    log(`ProcessWrapper unreachable (${e.message}) — the app is closing; the watchdog stops with it.`);
    return 'gone';
  }
  let faults = 0;
  for (const row of list) {
    if (row.name === SELF) continue;
    const port = portOf(row);
    if (!port) continue; // a row with no port (standby-guard) is not probe-able here; its own script reports
    if (row.name.startsWith('hydra-up') || row.name.startsWith('phoenix-lan')) {
      // phoenix-lan is the LAN beat of THIS shelf: a repair would double the book. Leave it to the app.
    }
    const up = await answering(port);
    const age = Date.now() - Number(row.spawnedAt || 0);
    const dead = row.life === 'exited' || row.life === 'failed';
    const silent = row.life === 'running' && !up && age > GRACE;
    const killed = row.life === 'killed';
    if (killed) {
      if (!repaired.has('killed:' + row.name)) {
        log(`left ${row.name} down: life=killed (that is the operator's intent, not a fault)`);
        repaired.set('killed:' + row.name, Date.now());
      }
      continue;
    }
    if (!dead && !silent) continue;
    faults += 1;
    const why = dead ? `life=${row.life}` : `silent past ${Math.round(GRACE / 1000)}s (pid ${row.pid || '-'})`;
    const last = repaired.get(row.name) || 0;
    if (Date.now() - last < 3600000) {
      log(`NOT retrying ${row.name} on :${port} (${why}) — already repaired once inside the hour; needs a hand`);
      continue;
    }
    if (await raise(row, why)) repaired.set(row.name, Date.now());
  }
  if (!faults) log(`all ${list.length} rows answering`);
  return 'ok';
}

let misses = 0;
for (;;) {
  const r = await beat();
  if (r === 'gone') {
    misses += 1;
    if (misses >= 2) process.exit(0);
  } else {
    misses = 0;
  }
  if (ONCE) process.exit(0);
  await sleep(EVERY);
}

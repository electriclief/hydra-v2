#!/usr/bin/env node
/**
 * rex-miner-state.mjs - put ReX's miner INTO Hydra State.
 *
 * ReX (192.168.1.148) is a Windows box running SRBMiner 3.8.7 on an RX 580 8 GB (ellesmere, etchash)
 * with its API on :60160. It has no Hydra app, so nothing in Hydra can read its shares. This wrapper
 * is the adapter: it reads the miner's own API over the LAN and registers `node.rex.miner` in State,
 * where every other node publishes `node.<ref>.*`.
 *
 * Publishing into State (rather than inventing another surface) is what makes "how many shares has
 * ReX taken?" a fleet question: Mirror already reads every node's State, the Menu already reads Mirror.
 *
 *   node rex-miner-state.mjs            poll forever (default)
 *   node rex-miner-state.mjs --once     one publish, exit (manual check)
 *
 * Exit codes: 0 ok, 1 the miner did not answer, 2 could not publish to State.
 *
 * It also serves a tiny read-only door on :8144 (GET /health, GET /state) so a reader that does not
 * want to touch State can resolve the same numbers directly - which matters while State is down,
 * because the miner keeps earning whether or not anything is listening for the news.
 */
import http from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const MINER = process.env.REX_MINER_URL || 'http://192.168.1.148:60160/';
const STATE = process.env.HYDRA_STATE_URL || 'http://127.0.0.1:8127';
const NAME = process.env.REX_STATE_NAME || 'node.rex.miner';
const PORT = Number(process.env.REX_DOOR_PORT || 8144);
const EVERY = Number(process.env.REX_POLL_MS || 20000);
const ONCE = process.argv.includes('--once');
const LOG = path.join(process.env.LOCALAPPDATA || process.cwd(), 'hermes', 'cache', 'rex-miner-state.log');

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try { mkdirSync(path.dirname(LOG), { recursive: true }); appendFileSync(LOG, line + '\n'); } catch {}
}

function fmtRate(h) {
  if (!Number.isFinite(h)) return null;
  if (h >= 1e9) return `${(h / 1e9).toFixed(2)} GH/s`;
  if (h >= 1e6) return `${(h / 1e6).toFixed(2)} MH/s`;
  if (h >= 1e5) return `${(h / 1e3).toFixed(0)} kH/s`;
  return `${Math.round(h)} H/s`;
}

async function pollMiner() {
  const res = await fetch(MINER, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`miner answered HTTP ${res.status}`);
  const j = await res.json();
  const a = j?.algorithms?.[0];
  if (!a) throw new Error('miner answered without algorithms[]');
  // the rate lives at algorithms[0].hashrate['1min'] - the keys are 1min/15min/1hr/6hr/cpu/gpu,
  // there is no '.total' on SRBMiner's payload
  const hs = Number(a?.hashrate?.['1min'] ?? 0);
  return {
    kind: 'miner',
    node: 'ReX',
    host: '192.168.1.148',
    card: j?.gpu_devices?.[0]?.model ?? null,
    algo: a?.name ?? null,
    hashrate_hs: hs,
    hashrate: fmtRate(hs),
    accepted: Number(a?.shares?.accepted ?? 0),
    rejected: Number(a?.shares?.rejected ?? 0),
    avg_find_time_s: a?.shares?.avg_find_time ?? null,
    pool: a?.pool?.pool ?? null,
    wallet: a?.pool?.wallet ?? null,
    pool_uptime_s: a?.pool?.uptime ?? null,
    miner_uptime_s: j?.mining_time ?? null,
    version: j?.miner_version ?? null,
    // no CPU miner runs on ReX; say that instead of publishing a zero that looks like an idle CPU
    cpu: { readable: false, why: 'no cpu miner on ReX' },
    door: `http://192.168.1.123:${PORT}`,
    source: MINER,
    at: new Date().toISOString()
  };
}

async function publish(entry) {
  const res = await fetch(`${STATE}/api/state/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: NAME, content: entry }),
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) throw new Error(`state answered HTTP ${res.status}`);
  return res.json();
}

let latest = null;
let lastError = null;

const door = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, node: 'ReX', last_ok: latest?.at ?? null, last_error: lastError }));
    return;
  }
  if (req.url === '/state' || req.url === '/') {
    res.writeHead(latest ? 200 : 503, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(latest ?? { ok: false, error: lastError }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code: 'no_route', message: req.url } }));
});

async function cycle() {
  try {
    const entry = await pollMiner();
    latest = entry;
    try {
      await publish(entry);
      lastError = null;
      log(`published ${NAME}: ${entry.hashrate} acc ${entry.accepted} rej ${entry.rejected} (${entry.algo})`);
      return 0;
    } catch (e) {
      lastError = `state unreachable: ${e.message}`;
      log(`READ ok, ${NAME} NOT published - ${e.message} (${STATE})`);
      log(`READ ok but State is not up - ${NAME} served on ${entry.door}/state meanwhile`);
      return 2;
    }
  } catch (e) {
    lastError = `miner unreachable: ${e.message}`;
    log(`miner did not answer - ${e.message} (${MINER})`);
    return 1;
  }
}

if (ONCE) {
  const code = await cycle();
  process.exit(code);
}

await new Promise((resolve) => door.listen(PORT, '0.0.0.0', resolve));
log(`door listening on :${PORT} (GET /state, GET /health) - miner ${MINER}, state ${STATE}`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { stopping = true; log(`${sig} - stopping`); door.close(); process.exit(0); });
}

while (!stopping) {
  await cycle();
  const t0 = Date.now();
  while (!stopping && Date.now() - t0 < EVERY) await new Promise((r) => setTimeout(r, 500));
}

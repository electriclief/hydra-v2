#!/usr/bin/env node
/**
 * richard-miner-state.mjs — put a node that has no Hydra shelf INTO Hydra State.
 *
 * RICHARD (192.168.1.137) is a mining-only Windows box running SRBMiner (xelishashv3) with its
 * API on :60130. It has no State door, so nothing in Hydra can read its shares. This wrapper is
 * the adapter: it reads the miner's own API over the LAN and registers it in State as
 * `node.richard.miner`, in the same place every other node publishes `node.<ref>.*`.
 *
 * Publishing into State (rather than inventing another surface) is what makes "how many shares
 * has RICHARD taken?" a fleet question: Mirror already reads every node's State, and the Menu
 * already reads Mirror.
 *
 *   node richard-miner-state.mjs            poll forever (default)
 *   node richard-miner-state.mjs --once     one publish, exit (manual / Echidna trigger)
 *
 * Exit codes: 0 ok, 1 the miner did not answer, 2 could not publish to State.
 *
 * It also serves a tiny read-only door on :8143 (GET /health, GET /state) so a reader that does
 * not want to touch State can resolve the same numbers directly.
 */
import http from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const MINER = process.env.RICHARD_MINER_URL || 'http://192.168.1.137:60130/summary';
const STATE = process.env.HYDRA_STATE_URL || 'http://127.0.0.1:8127';
const NAME = process.env.RICHARD_STATE_NAME || 'node.richard.miner';
const PORT = Number(process.env.RICHARD_DOOR_PORT || 8143);
const EVERY = Number(process.env.RICHARD_POLL_MS || 20000);
const ONCE = process.argv.includes('--once');
const LOG = path.join(process.env.LOCALAPPDATA || process.cwd(), 'hermes', 'cache', 'richard-miner-state.log');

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
  const hs = Number(a?.hashrate?.['1min'] ?? 0);
  return {
    kind: 'miner',
    node: 'RICHARD',
    host: '192.168.1.137',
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
    // the CPU miner's API (61188) is bound to 127.0.0.1 on RICHARD, so it is NOT readable from
    // here. Say that instead of publishing a zero that looks like an idle CPU.
    cpu: { readable: false, why: 'xmrig api is loopback-only on RICHARD (:61188)' },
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
    res.end(JSON.stringify({ ok: true, node: 'RICHARD', last_ok: latest?.at ?? null, last_error: lastError }));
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
      log(`READ ok, ${NAME} NOT published — ${e.message} (${STATE})`);
      log(`READ ok but State is not up — ${NAME} served on ${entry.door}/state meanwhile`);
      return 2;
    }
  } catch (e) {
    lastError = `miner unreachable: ${e.message}`;
    log(`miner did not answer — ${e.message} (${MINER})`);
    return 1;
  }
}

if (ONCE) {
  const code = await cycle();
  process.exit(code);
}

await new Promise((resolve) => door.listen(PORT, '0.0.0.0', resolve));
log(`door listening on :${PORT} (GET /state, GET /health) — miner ${MINER}, state ${STATE}`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { stopping = true; log(`${sig} — stopping`); door.close(); process.exit(0); });
}

while (!stopping) {
  await cycle();
  const t0 = Date.now();
  while (!stopping && Date.now() - t0 < EVERY) await new Promise((r) => setTimeout(r, 500));
}

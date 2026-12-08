#!/usr/bin/env node
/**
 * The peer gate, after the cutover: is the judgement made by the JUDGE, over Mirror's raw facts?
 *
 * What it runs:
 *   fake peer (advances, freezes, dies)  ->  Mirror :8138  ->  /api/observe (raw facts)
 *                                                         ->  judgeCycleAdvance (module/Phoenix/server/judge.js)
 *
 * Two different claims are asserted:
 *   1. Mirror does NOT judge. The peer is named `faux`, so the real LAN board's `lan.verdicts` has no row for it —
 *      and every row Mirror draws for it must say 'unknown'. (The name matters: a ref that collides with a live node
 *      would make this harness read somebody else's verdict.)
 *   2. The real judge code turns the same facts into alive -> stalled -> gone, in that order, using SECONDS.
 *
 *   node test/peer-gate.mjs        ~55s
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeCycleAdvance } from '../../Phoenix/server/judge.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.resolve(HERE, '..');
const PORT = 8197; // 8138 is Echidna's hand-run door on this box, 8139 is taken; the harness picks a free port
const PEER_PORT = 8198; // 8199 is held by an electron app on this box, and the harness must own its peer port
const PEER = 'faux';
const STALLED_AFTER_S = 5;
const GONE_AFTER_S = 8;

const fake = spawn(process.execPath, [path.join(HERE, 'fake-peer.mjs')], {
  env: { ...process.env, FAKE_PORT: String(PEER_PORT), FAKE_REF: PEER, FAKE_ALIVE_S: '6', FAKE_STALL_S: '26' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
fake.stdout.on('data', (d) => process.stdout.write('  ' + d.toString()));

const mirror = spawn(process.execPath, [path.join(MODULE, 'src', 'main.js')], {
  env: {
    ...process.env,
    MIRROR_PORT: String(PORT),
    MIRROR_TICK_MS: '1500',
    MIRROR_TIMEOUT_MS: '600',
    MIRROR_REF: '123',
    MIRROR_PEERS: `${PEER}@http://127.0.0.1:${PEER_PORT}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
mirror.stderr.on('data', (d) => process.stderr.write('  mirror: ' + d.toString()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let prev = {};
const seen = [];
const unjudged = [];

async function sample(label) {
  let facts = null;
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/observe`, { signal: AbortSignal.timeout(1500) });
    const body = await res.json();
    facts = (body.peers || []).find((p) => String(p.ref).toLowerCase() === PEER) || null;
  } catch (error) {
    console.log(`  ${label.padEnd(14)} (mirror not answering: ${error.message})`);
    return null;
  }
  if (!facts) {
    console.log(`  ${label.padEnd(14)} (peer not in /api/observe)`);
    return null;
  }

  // What the LAN VIEW says about this peer: with no judge row on the board it must be 'unknown'.
  try {
    const lan = await (await fetch(`http://127.0.0.1:${PORT}/api/lan.json`, { signal: AbortSignal.timeout(1500) })).json();
    const row = (lan.nodes || []).find((n) => String(n.ref).toLowerCase() === PEER);
    if (row) unjudged.push(row.verdict);
  } catch { /* the door may be mid-refresh; the fact sample above is the one that matters */ }

  const result = judgeCycleAdvance({
    peers: [{ ref: PEER, reachable: facts.reachable, cycle: facts.cycle }],
    prev,
    stalledAfterS: STALLED_AFTER_S,
    goneAfterS: GONE_AFTER_S,
  });
  prev = result.byRef || {};
  const judged = prev[PEER] || {};
  seen.push(judged.verdict || 'none');
  console.log(`  ${label.padEnd(14)} reachable=${String(facts.reachable).padEnd(5)} cycle=${String(facts.cycle ?? '-').padEnd(4)} verdict=${judged.verdict || 'none'}  (${judged.reason || '-'})`);
  return judged.verdict;
}

// 6 s alive, then a frozen counter, then the socket refused: sample every 2.5 s across the whole timeline
const started = Date.now();
for (let i = 0; i < 20; i += 1) {
  await sleep(2500);
  const t = Math.round((Date.now() - started) / 1000);
  const window = seen.includes('gone') ? 'gone-window' : seen.includes('alive') ? 'alive/stall' : 'alive-window';
  await sample(`${window}@${t}s`);
  if (seen.filter((v) => v === 'gone').length >= 2) break;
}

fake.kill();
mirror.kill();
await sleep(300);

// assertions: the judge read alive, then stalled, then gone - in that order - and Mirror drew 'unknown' meanwhile
const firstAlive = seen.indexOf('alive');
const firstStalled = seen.indexOf('stalled');
const firstGone = seen.indexOf('gone');
const ordered = firstAlive >= 0 && firstStalled > firstAlive && firstGone > firstStalled;
const refusedToJudge = unjudged.length > 0 && unjudged.every((v) => v === 'unknown');

console.log('');
console.log(`  judge sequence : ${seen.join(' -> ')}`);
console.log(`  lan.json said  : ${[...new Set(unjudged)].join(',') || '(no row sampled)'}`);
console.log(ordered ? "  PASS  the judge read alive -> stalled -> gone from Mirror's raw facts" : '  FAIL  the three states were not judged in order');
console.log(refusedToJudge ? '  PASS  Mirror refused to judge (every row it drew for an unjudged peer said unknown)' : '  FAIL  Mirror drew a verdict nobody published');
process.exit(ordered && refusedToJudge ? 0 : 1);

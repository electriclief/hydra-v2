#!/usr/bin/env node
/**
 * PHOENIX SELF-TEST — the door proves itself in isolation, on spare ports, with its own book.
 *
 * What it asserts, and why each one is worth a test:
 *   1. SCOPE is derived from the launch line. No --state means the node book (scope node / NODE LEVEL); --state set means
 *      the LAN book (scope lan / LAN LEVEL). This is the fact the operator asked for on 2026-12-04: "should be noted this
 *      is NODE LEVEL ... there sould also be a lan level Phoenix cycle". Two instances answer on this box, so a page that
 *      cannot say which one it is has already lied once.
 *   2. RUNS is derived from the trigger. {boot:true} is a BOOT entry, {every:"10m"} is a TIC entry, and neither reads
 *      blank. Derived, never stored twice, so a row cannot claim to be both.
 *   3. The receipt of a run carries scope and runs, so "which cycle ran this" survives being read off disk later.
 *   4. The page served at / carries the tier element the script fills in, and the empty-state names the scope.
 *   5. THE FAST LANE is real: a sub-minute row keeps its own timer (>= 2 receipts in 12 s against a 10 m beat) and a row
 *      longer than the beat stays with the beat (0 receipts in the same window). Built 2026-12-07, gated 2026-12-08 after
 *      the mechanism was found ungated - deleting armFastLane() used to leave every gate green.
 *
 * Two children, spawn-once, fixed ports, killed in a finally block. No loops, no pools: the ceiling is a constant.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

import { judgeCycleAdvance } from './judge.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, 'main.js');
// 8155/8156 were the old picks; AgentBridge took 8155 and this gate spent that time talking to the wrong door.
const NODE_PORT = 8185;
const LAN_PORT = 8186;
const FAST_PORT = 8187;

let pass = 0; let fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phoenix-selftest-'));
const STUB_PORT = 8175;
// The judge's two doors, stubbed: the raw facts in, the published verdict out. Nothing else in the test touches the
// network, so a failure here is a failure of the judge and not of somebody's laptop.
let stubPeers = [];
let stubLan = null;
let lastRegister = null;
const stubServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${STUB_PORT}`);
  const send = (status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
    res.end(text);
  };
  if (url.pathname === '/api/observe') return send(200, { ok: true, at: new Date().toISOString(), peerCount: stubPeers.length, peers: stubPeers });
  // a fast-lane row needs a target that answers instantly and does nothing: the claim is its CADENCE, not its work
  if (url.pathname === '/api/ping') return send(200, { ok: true, at: new Date().toISOString() });
  if (url.pathname === '/api/lan.json') return send(200, stubLan || { ok: false, error: 'no LAN stub' });
  if (url.pathname === '/api/state/register' && req.method === 'POST') {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => { try { lastRegister = JSON.parse(raw); } catch { lastRegister = { bad: raw }; } send(200, { ok: true }); });
    return;
  }
  return send(404, { ok: false });
});
const book = (name) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify({
    version: 1,
    entries: [
      // one BOOT chunk, one TIC probe, both disabled: the startup beat then has nothing to run, so the test never calls
      // Tell Mom and never touches the network. Disabled is a state, not a deletion - exactly the case the page shows.
      { id: 'selftest.boot', owner: 'selftest', title: 'a boot chunk', kind: 'code', trigger: { boot: true }, order: 10, action: { http: 'http://127.0.0.1:1/' }, enabled: false },
      { id: 'selftest.tic', owner: 'selftest', title: 'a ticker', kind: 'code', trigger: { every: '10m' }, action: { http: 'http://127.0.0.1:1/' }, enabled: false },
      // the judge, pointed at the stub: raw facts in, one published verdict out
      { id: 'selftest.judge', owner: 'selftest', title: 'a judge', kind: 'code', trigger: { every: '10m' }, enabled: false, action: { judge: { rule: 'cycle-advance', observe: `http://127.0.0.1:${STUB_PORT}/api/observe`, publish: `http://127.0.0.1:${STUB_PORT}/api/state/register`, stalledAfterS: 15, goneAfterS: 60 } } },
      // the status rollup: a LAN view in, one "are all services running?" out
      { id: 'selftest.status', owner: 'selftest', title: 'a status rollup', kind: 'code', trigger: { every: '10m' }, enabled: false, action: { judge: { rule: 'scheduler-active', lan: `http://127.0.0.1:${STUB_PORT}/api/lan.json`, publish: `http://127.0.0.1:${STUB_PORT}/api/state/register`, timeoutMs: 1200 } } },
    ],
  }, null, 2));
  return dir;
};

const children = [];
function start(port, dataDir, extra = []) {
  const child = spawn(process.execPath, [MAIN, '--port', String(port), '--host', '127.0.0.1', ...extra], {
    env: { ...process.env, PHOENIX_DATA: dataDir },
    stdio: 'ignore',
  });
  children.push(child);
  return child;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await sleep(150);
  }
  return false;
}

try {
  await new Promise((resolve) => stubServer.listen(STUB_PORT, '127.0.0.1', resolve));
  const NODE_DIR = book('node-book');
  const LAN_DIR = book('lan-book');
  start(NODE_PORT, NODE_DIR);
  // --state points at a closed port on purpose: the tier is decided by the FLAG, and this test must not need a live State.
  start(LAN_PORT, LAN_DIR, ['--state', 'http://127.0.0.1:1', '--tellmom', 'http://127.0.0.1:1']);

  const nodeUp = await waitFor(NODE_PORT);
  const lanUp = await waitFor(LAN_PORT);
  ok(nodeUp, `the node instance answers on ${NODE_PORT}`);
  ok(lanUp, `the lan instance answers on ${LAN_PORT}`);
  if (!nodeUp || !lanUp) throw new Error('a door did not come up; the rest of the assertions would be about nothing');

  const nodeHealth = await (await fetch(`http://127.0.0.1:${NODE_PORT}/health`)).json();
  const lanHealth = await (await fetch(`http://127.0.0.1:${LAN_PORT}/health`)).json();
  ok(nodeHealth.scope === 'node' && nodeHealth.scopeLabel === 'NODE LEVEL', 'no --state is the NODE LEVEL cycle', JSON.stringify({ scope: nodeHealth.scope, label: nodeHealth.scopeLabel }));
  ok(lanHealth.scope === 'lan' && lanHealth.scopeLabel === 'LAN LEVEL', '--state is the LAN LEVEL cycle', JSON.stringify({ scope: lanHealth.scope, label: lanHealth.scopeLabel }));
  ok(nodeHealth.book && lanHealth.book && nodeHealth.book !== lanHealth.book, 'the two instances name different books', `${nodeHealth.book} vs ${lanHealth.book}`);

  const nodeEntries = await (await fetch(`http://127.0.0.1:${NODE_PORT}/api/entries`)).json();
  ok(nodeEntries.scope === 'node', '/api/entries carries the scope');
  const boot = nodeEntries.rows.find((r) => r.id === 'selftest.boot');
  const tic = nodeEntries.rows.find((r) => r.id === 'selftest.tic');
  ok(boot && boot.runs === 'boot', 'a {boot:true} entry reads runs=boot', boot && boot.runs);
  ok(tic && tic.runs === 'tic', 'an {every} entry reads runs=tic', tic && tic.runs);
  ok(nodeEntries.rows.every((r) => r.scope === 'node'), 'every row carries the scope');
  ok(nodeEntries.rows.every((r) => r.runs === 'boot' || r.runs === 'tic'), 'no row reads a blank kind');

  // The receipt of a REAL run: run the tic entry by hand (disabled entries still answer /api/run - the page's
  // "Run anyway" is exactly that). The action targets a closed port, so the outcome is failed; the FIELDS are the claim.
  const ran = await (await fetch(`http://127.0.0.1:${NODE_PORT}/api/run/selftest.tic`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const receipt = ran.receipt || (ran.ok ? null : ran);
  ok(receipt && receipt.scope === 'node' && receipt.runs === 'tic', 'a receipt records which cycle ran it', receipt && JSON.stringify({ scope: receipt.scope, runs: receipt.runs, outcome: receipt.outcome }));

  const page = await (await fetch(`http://127.0.0.1:${NODE_PORT}/`)).text();
  ok(page.includes('id="tier"'), 'the page carries the tier element the script fills from the door');
  ok(page.includes('runs === \'boot\'') && page.includes('pill boot'), 'the page renders the BOOT/TIC pill from the row');

  const help = await (await fetch(`http://127.0.0.1:${NODE_PORT}/`)).text();
  ok(help.length > 1000, 'the page is a real document');

  // ── THE JUDGE, PART 1: THE RULE, PURE AND ON A FIXED CLOCK ─────────────────────────────────────────────────
  // Time is injected, so "stalled after 15 s" is a fact of the test and not a race with the machine's clock.
  const T0 = Date.parse('2026-12-06T12:00:00.000Z');
  const prevOf = (over = {}) => ({
    peer: {
      verdict: 'alive', cycle: 6, misses: 0, reachable: true,
      since: new Date(T0 - 60000).toISOString(),
      lastAdvance: new Date(T0 - 5000).toISOString(),
      lastSeen: new Date(T0 - 5000).toISOString(),
      ...over,
    },
  });
  const first = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 7 }], prev: {}, nowMs: T0 });
  ok(first.byRef.peer.verdict === 'alive' && first.byRef.peer.reason === 'first sight', 'a peer seen for the first time is alive', first.byRef.peer.reason);

  const advanced = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 9 }], prev: prevOf(), nowMs: T0 });
  ok(advanced.byRef.peer.verdict === 'alive' && /advanced/.test(advanced.byRef.peer.reason), 'a counter that moved is alive', advanced.byRef.peer.reason);
  ok(advanced.changed.length === 0, 'no change is reported when nothing moved');

  const stillFresh = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 6 }], prev: prevOf(), nowMs: T0 });
  ok(stillFresh.byRef.peer.verdict === 'alive', 'a static counter inside the window is still alive (5 s of 15 s)', stillFresh.byRef.peer.verdict);

  const late = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 6 }], prev: prevOf({ lastAdvance: new Date(T0 - 20000).toISOString() }), nowMs: T0 });
  ok(late.byRef.peer.verdict === 'stalled', 'a static counter past stalledAfterS is stalled', late.byRef.peer.verdict);

  const dead = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 6 }], prev: prevOf({ lastAdvance: new Date(T0 - 70000).toISOString() }), nowMs: T0 });
  ok(dead.byRef.peer.verdict === 'stalled', 'a static counter past goneAfterS is still stalled, never gone: it is answering', dead.byRef.peer.verdict);

  const unknown = judgeCycleAdvance({ peers: [{ ref: 'ghost', reachable: false, cycle: null }], prev: {}, nowMs: T0 });
  ok(unknown.byRef.ghost.verdict === 'stalled', 'a peer never seen answering is stalled, not gone', unknown.byRef.ghost.verdict);

  const vanished = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: false, cycle: null }], prev: prevOf({ lastAdvance: new Date(T0 - 90000).toISOString(), lastSeen: new Date(T0 - 90000).toISOString() }), nowMs: T0 });
  ok(vanished.byRef.peer.verdict === 'gone' && /no answer/.test(vanished.byRef.peer.reason), 'no answer for 90 s is gone', vanished.byRef.peer.reason);

  const witness = judgeCycleAdvance({ peers: [{ ref: 'rex', reachable: true, cycle: null, witness: 'miner-api' }], prev: {}, nowMs: T0 });
  ok(witness.byRef.rex.verdict === 'alive' && /witness/.test(witness.byRef.rex.reason), 'a witness with no counter is alive, not stalled', witness.byRef.rex.reason);

  // Escalation: a peer that never answered must not say "stalled" for ever, and a peer that answers but never advances
  // must not say "alive" for ever. Both are failures; both have to reach a word with a number behind it.
  const deadSinceWatch = judgeCycleAdvance({
    peers: [{ ref: 'dead', reachable: false, cycle: null }],
    prev: { dead: { verdict: 'stalled', cycle: null, misses: 4, since: new Date(T0 - 70000).toISOString(), firstSeen: new Date(T0 - 70000).toISOString(), lastSeen: null, lastAdvance: null, reachable: false } },
    nowMs: T0,
  });
  ok(deadSinceWatch.byRef.dead.verdict === 'gone' && /no answer/.test(deadSinceWatch.byRef.dead.reason), 'unanswered for a minute becomes gone, not a permanent stalled', deadSinceWatch.byRef.dead.reason);

  const noCycleAged = judgeCycleAdvance({
    peers: [{ ref: 'x', reachable: true, cycle: null }],
    prev: { x: { verdict: 'stalled', cycle: null, misses: 1, since: new Date(T0 - 20000).toISOString(), firstSeen: new Date(T0 - 20000).toISOString(), lastSeen: new Date(T0 - 20000).toISOString(), lastAdvance: null, reachable: true } },
    nowMs: T0,
  });
  ok(noCycleAged.byRef.x.verdict === 'stalled' && /never advanced/.test(noCycleAged.byRef.x.reason), 'answering-without-a-cycle ages into stalled instead of looking alive for ever', noCycleAged.byRef.x.reason);

  const moved = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 9 }], prev: prevOf({ verdict: 'stalled' }), nowMs: T0 });
  ok(moved.changed.length === 1 && moved.changed[0].from === 'stalled' && moved.changed[0].to === 'alive', 'a verdict that MOVES is reported', JSON.stringify(moved.changed));
  const held = judgeCycleAdvance({ peers: [{ ref: 'peer', reachable: true, cycle: 9 }], prev: prevOf(), nowMs: T0 });
  ok(held.byRef.peer.since === prevOf().peer.since, 'since is the moment the verdict last changed, not the last beat');

  const counts = judgeCycleAdvance({
    peers: [{ ref: 'a', reachable: true, cycle: 2 }, { ref: 'b', reachable: true, cycle: null, witness: 'ssh' }, { ref: 'c', reachable: false, cycle: null }],
    prev: {}, nowMs: T0,
  });
  ok(counts.counts.nodes === 3 && counts.counts.alive === 2 && counts.counts.stalled === 1 && counts.counts.gone === 0, 'counts add up', JSON.stringify(counts.counts));
  const gone1 = judgeCycleAdvance({ peers: [{ ref: 'a', reachable: true, cycle: 2 }], prev: { a: prevOf().peer, b: prevOf().peer }, nowMs: T0 });
  ok(gone1.vanished.includes('b'), 'a peer that disappears from the list is named, not silently dropped', JSON.stringify(gone1.vanished));

  // ── THE JUDGE, PART 2: THE WIRING, THROUGH THE REAL DOOR ───────────────────────────────────────────────────
  stubPeers = [
    { ref: 'a', reachable: true, cycle: 10 },
    { ref: 'b', reachable: true, cycle: null, witness: 'miner-api' },
    { ref: 'c', reachable: false, cycle: null },
  ];
  lastRegister = null;
  const ranJudge = await (await fetch(`http://127.0.0.1:${LAN_PORT}/api/run/selftest.judge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const jr = ranJudge.receipt || ranJudge;
  ok(jr.outcome === 'ok', 'a judge entry runs on the LAN book', JSON.stringify({ outcome: jr.outcome, error: jr.error }));
  ok(jr.detail?.counts?.nodes === 3 && jr.detail.counts.alive === 2 && jr.detail.counts.stalled === 1, 'the run judges all three peers', JSON.stringify(jr.detail?.counts));
  ok(jr.scope === 'lan', 'the receipt records that the LAN cycle ran it', jr.scope);
  ok(lastRegister?.name === 'lan.verdicts' && lastRegister?.content?.byRef?.a?.verdict === 'alive', 'the verdict is published as lan.verdicts', JSON.stringify({ name: lastRegister?.name, published: lastRegister?.content?.counts }));
  ok(jr.detail?.verdicts?.a && jr.detail?.verdicts?.c, 'the receipt carries the verdicts - that is the next beat memory');

  // The second beat must read its own previous receipt: same facts, no verdict moved, nothing to say.
  const ranAgain = await (await fetch(`http://127.0.0.1:${LAN_PORT}/api/run/selftest.judge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const jr2 = ranAgain.receipt || ranAgain;
  ok(jr2.outcome === 'ok' && jr2.detail?.changed?.length === 0, 'a second identical beat reports no change', JSON.stringify(jr2.detail?.changed));

  // The scope guard: the same entry on the NODE book is refused and says where it belongs. A judge about the LAN
  // decided on one node's schedule is the failure this refusal exists to prevent.
  const refused = await (await fetch(`http://127.0.0.1:${NODE_PORT}/api/run/selftest.judge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const rr = refused.receipt || refused;
  ok(rr.outcome === 'refused' && /LAN book/.test(String(rr.error)), 'a judge on a node book is refused, not judged', JSON.stringify({ outcome: rr.outcome, error: rr.error }));

  const badRule = await fetch(`http://127.0.0.1:${LAN_PORT}/api/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'selftest.badjudge', owner: 'selftest', kind: 'code', trigger: { every: '15s' }, action: { judge: { rule: 'coin-flip' } } }),
  });
  ok(!badRule.ok, 'an unimplemented judge rule is refused at the door', String(badRule.status));

  // ── THE STATUS ROLLUP: "are all services running?" ─────────────────────────────────────────────────────────
  // A LAN view in, one answer out. Both nodes have no state door on purpose, so this is hermetic: nothing here dials
  // a real box, and the fault path is the one being proven.
  stubLan = {
    at: new Date().toISOString(),
    self: { ref: '123' },
    counts: { nodes: 2, services: 3, ready: 1 },
    nodes: [{ ref: 'ghost1', ip: null, verdict: 'stalled', services: [] }, { ref: 'ghost2', ip: null, verdict: 'stalled', services: [] }],
  };
  lastRegister = null;
  const ranStatus = await (await fetch(`http://127.0.0.1:${LAN_PORT}/api/run/selftest.status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const sr = ranStatus.receipt || ranStatus;
  ok(sr.outcome === 'ok', 'a status rollup runs on the LAN book', JSON.stringify({ outcome: sr.outcome, error: sr.error }));
  ok(sr.detail?.rule === 'scheduler-active' && /^no /.test(String(sr.detail?.answer)), 'the receipt carries the one-line answer', sr.detail?.answer);
  ok(sr.detail?.fleet?.services === 3 && sr.detail.fleet.notReady === 2, 'not-ready is counted from the LAN view', JSON.stringify(sr.detail?.fleet));
  ok(lastRegister?.name === 'lan.status' && Boolean(lastRegister?.content?.answer), 'the answer is published as lan.status', JSON.stringify({ name: lastRegister?.name, answer: lastRegister?.content?.answer }));
  const ghostRow = sr.detail?.status?.ghost1;
  ok(ghostRow && ghostRow.faults.some((f) => f.kind === 'no-state-door'), 'a node with no state door is named, not skipped', JSON.stringify(ghostRow?.faults));

  // ── THE FAST LANE: A SUB-MINUTE ROW KEEPS ITS OWN TIMER ─────────────────────────────────────────────────────
  // Measured 2026-12-07: the fast lane was BUILT and never gated — due() honoured every:'15s' but the only caller was the
  // minutely beat, so a 15 s judge ran once a minute against 15 s / 60 s thresholds (one receipt per ~50 s). Nothing went
  // RED if armFastLane() was deleted, so the mechanism could vanish between two green runs. This block is that gate: two
  // rows, one timer each, measured on the clock the door really uses.
  //
  //   selftest.fast  every:'5s'  -> a timer of its own (floor 5 s, fired at everyMs+500): >= 2 receipts in 12 s
  //   selftest.slow  every:'20m' -> longer than the 10 m book beat, so it must stay WITH the beat: 0 receipts in 12 s
  //
  // The window is short because the point is the difference between a 5 s cadence and a 10 m one; the settle before the
  // first count lets the startup beat (2 s after listen) finish, so a receipt it writes is in the baseline, not the gain.
  const FAST_DIR = book('fast-book');
  const fastReg = JSON.parse(fs.readFileSync(path.join(FAST_DIR, 'registry.json'), 'utf8'));
  fastReg.entries = [
    { id: 'selftest.fast', owner: 'selftest', title: 'a 5 s row', kind: 'code', trigger: { every: '5s' }, enabled: true, action: { http: `http://127.0.0.1:${STUB_PORT}/api/ping` } },
    { id: 'selftest.slow', owner: 'selftest', title: 'a 20 m row', kind: 'code', trigger: { every: '20m' }, enabled: true, action: { http: `http://127.0.0.1:${STUB_PORT}/api/ping` } },
  ];
  fs.writeFileSync(path.join(FAST_DIR, 'registry.json'), JSON.stringify(fastReg, null, 2));
  const receiptLines = (id) => {
    try { return fs.readFileSync(path.join(FAST_DIR, 'receipts', `${id}.jsonl`), 'utf8').split('\n').filter(Boolean).length; }
    catch { return 0; }
  };
  start(FAST_PORT, FAST_DIR);
  const fastUp = await waitFor(FAST_PORT);
  ok(fastUp, `the fast-lane instance answers on ${FAST_PORT}`);
  await sleep(4300);                         // the startup beat (listen + 2 s) lands inside the baseline
  const fastBase = receiptLines('selftest.fast');
  const slowBase = receiptLines('selftest.slow');
  await sleep(12000);
  const fastGain = receiptLines('selftest.fast') - fastBase;
  const slowGain = receiptLines('selftest.slow') - slowBase;
  ok(fastGain >= 2, "a 5 s row fires on its own timer - 2 receipts in 12 s against a 10 m beat", `fast gain ${fastGain} (baseline ${fastBase})`);
  ok(slowGain === 0, 'a row longer than the beat stays with the beat - 0 receipts in 12 s', `slow gain ${slowGain} (baseline ${slowBase})`);
} catch (error) {
  fail++;
  console.log(`  FAIL harness — ${error.message}`);
} finally {
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  try { stubServer.close(); } catch { /* the stub was never up */ }
  await sleep(200);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a locked tmp dir is not a test failure */ }
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

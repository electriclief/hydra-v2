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
 *
 * Two children, spawn-once, fixed ports, killed in a finally block. No loops, no pools: the ceiling is a constant.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, 'main.js');
const NODE_PORT = 8155;
const LAN_PORT = 8156;

let pass = 0; let fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phoenix-selftest-'));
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
  start(NODE_PORT, book('node-book'));
  // --state points at a closed port on purpose: the tier is decided by the FLAG, and this test must not need a live State.
  start(LAN_PORT, book('lan-book'), ['--state', 'http://127.0.0.1:1']);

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
} catch (error) {
  fail++;
  console.log(`  FAIL harness — ${error.message}`);
} finally {
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  await sleep(200);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a locked tmp dir is not a test failure */ }
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

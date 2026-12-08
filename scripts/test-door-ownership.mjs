/**
 * test-door-ownership.mjs — prove "answering is not owned" against a REAL ProcessWrapper.
 *
 * Two-instance harness, per the house rule: a spare wrapper on its own port with its own registry and stream dir, one
 * unowned listener bound in this process, and nothing touched on the live :8125 table. The adopted pid IS this test
 * process, which is why the spare wrapper can be killed at the end without killing the test.
 *
 *   node scripts/test-door-ownership.mjs
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureOwned, parseListenerTable, readListeners, readRows, rowOwnsPid } from './door-ownership.mjs';

const PW_DIR = 'C:/AI/hydra-local/module/ProcessWrapper';
const PW_PORT = 8190;
const DOOR_PORT_CANDIDATES = [8211, 8212, 8213, 8214, 8215, 8216];
const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── unit: the parse and the ownership rule ────────────────────────────────────────────────────────────────────────
const parsed = parseListenerTable('8125|1234\nnot a row\n0|0\n8199|555\n');
ok('parseListenerTable keeps real rows only', parsed.size === 2 && parsed.get(8199) === 555, [...parsed.entries()].join(' '));
ok('rowOwnsPid matches the row pid', rowOwnsPid({ life: 'running', pid: 10 }, 10));
ok('rowOwnsPid matches a CHILD pid (the shim case)', rowOwnsPid({ life: 'running', pid: 10, children: [{ pid: 77, name: 'node.exe' }] }, 77));
ok('rowOwnsPid refuses a dead row', !rowOwnsPid({ life: 'exited', pid: 10 }, 10));
ok('rowOwnsPid refuses a stranger', !rowOwnsPid({ life: 'running', pid: 10, children: [] }, 77));

// ── integration: spare wrapper, unowned listener ─────────────────────────────────────────────────────────────────
const tmp = mkdtempSync(path.join(os.tmpdir(), 'door-own-'));
const pw = spawn(process.execPath, [
  'public/js/main.js',
  '--port', String(PW_PORT),
  '--host', '127.0.0.1',
  '--registry', path.join(tmp, 'data.yaml'),
  '--stream-dir', path.join(tmp, 'streams'),
  '--no-watch',
  '--no-state',
], { cwd: PW_DIR, stdio: 'ignore', windowsHide: true });

let server = null;
try {
  const pwUrl = `http://127.0.0.1:${PW_PORT}`;
  let rows = null;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { rows = await readRows(pwUrl); break; } catch { await sleep(400); }
  }
  ok('spare ProcessWrapper answers on its own port', Array.isArray(rows), `${pwUrl}/api/processes rows=${rows ? rows.length : 'none'}`);
  if (!Array.isArray(rows)) throw new Error('spare ProcessWrapper never answered');

  server = net.createServer(() => {});
  const beforeBind = await readListeners();
  const DOOR_PORT = DOOR_PORT_CANDIDATES.find((p) => !beforeBind.has(p));
  if (!DOOR_PORT) throw new Error(`every probe port is taken: ${DOOR_PORT_CANDIDATES.join(', ')}`);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(DOOR_PORT, '127.0.0.1', resolve); });

  const listeners = await readListeners();
  ok('the OS listener table names the unowned port', listeners.get(DOOR_PORT) === process.pid,
    `port ${DOOR_PORT} -> pid ${listeners.get(DOOR_PORT)} (this process ${process.pid})`);

  const first = await ensureOwned({ key: 'probe', port: DOOR_PORT, cwd: tmp, pwUrl, listeners, log: (l) => console.log(l) });
  ok('an answering port with no row is ADOPTED', first.owned && first.how === 'adopted', JSON.stringify(first));

  const after = await readRows(pwUrl);
  const owned = after.filter((r) => rowOwnsPid(r, process.pid));
  ok('exactly one row now owns the listener', owned.length === 1, `rows owning pid ${process.pid}: ${owned.length} (${owned.map((r) => r.id).join(',')})`);

  const second = await ensureOwned({ key: 'probe', port: DOOR_PORT, cwd: tmp, pwUrl, listeners, rows: after, log: (l) => console.log(l) });
  ok('the second pass adopts nothing (one life, one row)', second.owned && second.how === 'row' && second.id === first.id,
    JSON.stringify(second));
  const afterTwice = await readRows(pwUrl);
  ok('still exactly one row after the second pass', afterTwice.filter((r) => rowOwnsPid(r, process.pid)).length === 1,
    `${afterTwice.length} rows in the spare table`);

  const stranger = await ensureOwned({ key: 'ghost', port: 8198, cwd: tmp, pwUrl, listeners, rows: afterTwice });
  ok('a port nobody listens on is not "owned"', stranger.owned === false && stranger.how === 'no-listener-pid', JSON.stringify(stranger));
} finally {
  if (server) server.close();
  try { spawn('taskkill', ['/pid', String(pw.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
}

const failed = results.filter((r) => !r.pass);
console.log(`\n[door-ownership] ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

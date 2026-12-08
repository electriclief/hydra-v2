/**
 * door-ownership.mjs — "answering" is not "owned".
 *
 * The shelf's boot check used to be one HTTP probe per door: a port that answers is a door that is "already up" and
 * the table launches nothing. That is true for a door the table launched, and a lie for a stranger — a `node
 * public/js/main.js` typed by hand, a leftover from a killed supervisor, or a model server nobody booked. Measured
 * twice on this box (2026-12-06): scheduler :8132 answered with no ProcessWrapper row, and llama-server held 14 GB
 * behind a row that only named its python shim.
 *
 * So the question is asked in two steps:
 *   1. who is LISTENING on the port (the OS's own table, one PowerShell read for every port at once), then
 *   2. does a LIVE ProcessWrapper row own that pid — directly, or as one of its `children` (the shim case).
 *
 * When no row owns it the listener is ADOPTED, never launched: a second launch on a bound port dies EADDRINUSE and
 * leaves the door answering while the row fails, which reads as a broken module. `POST /api/processes/adopt {pid}`
 * is the door's own route for taking responsibility for a process it did not start, and adopting the same pid twice
 * is still ONE row.
 */

import { execFile } from 'node:child_process';

const PS = 'powershell.exe';
const LISTEN_SCRIPT = 'Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { "$($_.LocalPort)|$($_.OwningProcess)" }';

/** `port|pid` lines → Map(port → pid). Lines that do not fit are skipped, never thrown. */
export function parseListenerTable(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split('|');
    if (parts.length < 2) continue;
    const port = Number(parts[0]);
    const pid = Number(parts[1]);
    if (!Number.isFinite(port) || port <= 0 || !Number.isFinite(pid) || pid <= 0) continue;
    map.set(port, pid);
  }
  return map;
}

/** One OS read for every listening port on the box. Rejects rather than answering an empty map on failure. */
export function readListeners({ timeoutMs = 20000, exec = execFile } = {}) {
  return new Promise((resolve, reject) => {
    exec(PS, ['-NoProfile', '-NonInteractive', '-Command', LISTEN_SCRIPT],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 << 20 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(parseListenerTable(stdout));
      });
  });
}

/** The wrapper's own table. Throws when the door does not answer — "no table" must not read as "no rows". */
export async function readRows(pwUrl, fetchImpl = fetch) {
  const r = await fetchImpl(`${pwUrl}/api/processes`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`GET /api/processes -> ${r.status}`);
  const j = await r.json();
  return j.processes ?? [];
}

/** Does this row own that pid — as itself, or as one of the children it really runs? */
export function rowOwnsPid(row, pid) {
  if (!row || row.life !== 'running' || !pid) return false;
  if (Number(row.pid) === Number(pid)) return true;
  return (row.children || []).some((c) => Number(c?.pid) === Number(pid));
}

/** Take responsibility for a listener the shelf did not start. Returns the row. */
export async function adoptPid({ pid, key, port, cwd, pwUrl, fetchImpl = fetch }) {
  const r = await fetchImpl(`${pwUrl}/api/processes/adopt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pid, name: `${key}-${port}`, tag: 'door-adopted', cwd }),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`POST /api/processes/adopt -> ${r.status} ${await r.text()}`);
  return (await r.json()).process;
}

/**
 * Answer, for one door that already answers on its port: is it owned, and if not, make it so.
 * Returns { owned, how: 'row' | 'adopted' | 'unowned' | 'no-listener-pid' | 'no-table', id?, pid? }.
 */
export async function ensureOwned({ key, port, cwd, pwUrl, listeners, rows, log = () => {}, fetchImpl = fetch }) {
  const pid = listeners?.get(Number(port)) ?? null;
  if (!pid) return { owned: false, how: 'no-listener-pid', pid: null };
  let table = rows;
  if (!table) {
    try { table = await readRows(pwUrl, fetchImpl); }
    catch (e) { return { owned: false, how: 'no-table', pid, error: e.message }; }
  }
  const row = table.find((r) => rowOwnsPid(r, pid));
  if (row) return { owned: true, how: 'row', id: row.id, name: row.name, pid };
  try {
    const rec = await adoptPid({ pid, key, port, cwd, pwUrl, fetchImpl });
    log(`[shelf] ${key} answers on ${port} with no live row — adopted pid ${pid} as ${rec?.id || 'row'}`);
    return { owned: true, how: 'adopted', id: rec?.id, pid };
  } catch (e) {
    log(`[shelf] WARNING ${key} answers on ${port} and NO row owns it (pid ${pid}); adopt failed: ${e.message}`);
    return { owned: false, how: 'unowned', pid, error: e.message };
  }
}

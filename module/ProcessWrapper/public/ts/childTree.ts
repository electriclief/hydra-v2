/**
 * @module childTree
 * @description WHAT A ROW IS ACTUALLY RUNNING. A launch spec can name a shim — a python script, a .cmd, a launcher —
 *              and the process that holds the card is its CHILD. The table then shows a healthy row while the model
 *              is invisible, which is exactly the failure the qwen4 bench found: the row was the python wrapper and
 *              llama-server was its grandchild, so "one row per life" told the truth about the shim and a lie about
 *              the GPU. This reads the OS's own parent/child map and answers, per row, the descendants alive under it.
 *
 * Why the OS and not the spawn record: a wrapper spawns its own children through its own call, so the wrapper never
 * sees them. Win32_Process is the only table that knows every process on the box regardless of who started it.
 *
 * Bounded on purpose: one PowerShell read every few seconds, shared by every caller, depth and count capped. A
 * process table that costs a second per row would be a worse lie than a missing column.
 */

import { execFile } from 'node:child_process';

export interface ChildInfo {
  pid: number;
  name: string;
}

export interface ChildTreeOptions {
  /** How old the parent map may be before a read is worth repeating (default 4000 ms). */
  everyMs?: number;
  /** Test seam: how to ask the OS for the process list. Default: powershell -NoProfile CIM query. */
  read?: () => Promise<string>;
  log?: (line: string) => void;
}

export interface ChildTree {
  /** Every live descendant of `pid`, nearest first. Empty when the pid is unknown or has none. */
  descendants(pid: number | null | undefined, maxDepth?: number, maxRows?: number): ChildInfo[];
  /** Force a fresh read; resolves false when the OS did not answer (the last map is kept). */
  refresh(): Promise<boolean>;
  /** How many processes the last read saw (0 before the first). */
  size(): number;
  stop(): void;
}

const SCRIPT = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }';

/** Parse `pid|ppid|name` lines into a parent -> children map. Lines that do not fit are skipped, never thrown. */
export function parseProcessList(text: string): Map<number, ChildInfo[]> {
  const byParent = new Map<number, ChildInfo[]>();
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split('|');
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const name = parts[2].trim();
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !name) continue;
    const list = byParent.get(ppid) ?? [];
    list.push({ pid, name });
    byParent.set(ppid, list);
  }
  return byParent;
}

/** Walk the map from `pid` down, breadth-first, stopping at the first cap that bites. */
export function walkDescendants(byParent: Map<number, ChildInfo[]>, pid: number, maxDepth = 3, maxRows = 12): ChildInfo[] {
  const out: ChildInfo[] = [];
  const seen = new Set<number>([pid]);
  let frontier = [pid];
  for (let depth = 0; depth < maxDepth && frontier.length && out.length < maxRows; depth++) {
    const next: number[] = [];
    for (const parent of frontier) {
      for (const child of byParent.get(parent) ?? []) {
        if (seen.has(child.pid)) continue;
        seen.add(child.pid);
        out.push(child);
        next.push(child.pid);
        if (out.length >= maxRows) break;
      }
      if (out.length >= maxRows) break;
    }
    frontier = next;
  }
  return out;
}

function defaultRead(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, timeout: 15000 },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout || ''))));
  });
}

export function createChildTree(options: ChildTreeOptions = {}): ChildTree {
  const everyMs = options.everyMs ?? 4000;
  const read = options.read ?? defaultRead;
  const log = options.log ?? (() => undefined);
  let byParent: Map<number, ChildInfo[]> = new Map();
  let at = 0;
  let inFlight: Promise<boolean> | null = null;
  let failures = 0;

  async function refresh(): Promise<boolean> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const text = await read();
        byParent = parseProcessList(text);
        at = Date.now();
        failures = 0;
        return true;
      } catch (err) {
        // ONE line per failure episode: a machine without CIM is a fact, not a flood
        failures += 1;
        if (failures === 1) log(`[children] could not read the process list: ${(err as Error).message}`);
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return {
    descendants(pid, maxDepth = 3, maxRows = 12) {
      if (!pid) return [];
      // A stale read is better than a missing column: the page must answer at once and the map is refreshed between
      // requests, not inside one.
      if (Date.now() - at > everyMs) void refresh();
      return walkDescendants(byParent, pid, maxDepth, maxRows);
    },
    async refresh() {
      return refresh();
    },
    size: () => [...byParent.values()].reduce((sum, list) => sum + list.length, 0),
    stop() { /* nothing held */ },
  };
}

// --- Built-in Test Suite ---

export async function runTests(): Promise<void> {
  const results: string[] = [];
  const ok = (label: string, cond: boolean, extra = '') => {
    console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
    results.push(`${cond ? 'pass' : 'FAIL'} ${label}`);
  };

  const sample = ['100|4|node.exe', '200|100|python.exe', '201|200|llama-server.exe', '300|100|cmd.exe',
    'garbage line', '400|x|bad.exe'].join('\r\n');
  const map = parseProcessList(sample);
  ok('children: a shim and its grandchild are both under the row', walkDescendants(map, 100).map((c) => c.pid).join(',') === '200,300,201');
  ok('children: a foreign pid has none', walkDescendants(map, 999).length === 0);
  ok('children: a malformed parent is dropped, not thrown', !map.has(NaN) && walkDescendants(map, NaN).length === 0);
  ok('children: depth is honoured', walkDescendants(map, 100, 1).map((c) => c.pid).join(',') === '200,300');
  ok('children: the row itself is never its own child', walkDescendants(parseProcessList('100|100|self.exe'), 100).length === 0);

  const tree = createChildTree({ read: async () => sample, everyMs: 1_000_000 });
  await tree.refresh();
  ok('children: a fresh read answers for a known pid', tree.descendants(100).length === 3 && tree.size() === 4);
  const dead = createChildTree({ read: async () => { throw new Error('no cim'); } });
  ok('children: an unreadable OS is a false, not a throw', (await dead.refresh()) === false && dead.descendants(100).length === 0);

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`[childTree] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join('\n'));
}

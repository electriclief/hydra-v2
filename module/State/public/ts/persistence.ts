/**
 * @module persistence
 * @description STATE TO FILE, STATE FROM FILE — two doors, each opened by a flag, never by default. The writer snapshots
 *              the board after every change (debounced, atomic rename) so a restart has something to read; the reader
 *              replays that file at boot so the board comes back before any module has re-registered.
 * @intent A registry that boots blank is honest but amnesiac: every door pays for a restart with a window where the tree
 *         is empty, and a reader cannot tell "the node is down" from "the node has not finished waking". Replay closes
 *         that window and writes itself into the record as `restored`, so a replayed claim is never mistaken for a live
 *         one. What CANNOT survive a file is kept out on purpose — liveness checks, pull recipes, render maps and update
 *         contracts are functions, and they belong to the registrant that comes back, not to the file.
 */

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

import type { State, StateSnapshotEntry } from './stateRegistry.js';

// --- Interface Definitions ---

/** What one restored entry carries into the file — the parts of an entry that are data, not behaviour. */
export interface PersistedEntry {
  path: string;
  content: unknown;
  /** The data options; functions (alive/pull/render/update) are not here because they cannot be a file. */
  options: { serving?: Record<string, string>; tier?: string; parent?: string; owner?: string };
  registeredAt: string;
  updatedAt: string;
}

/** The file: one snapshot, enough to rebuild the board's data shape. */
export interface PersistedBoard {
  at: string;
  by: string;
  entries: PersistedEntry[];
}

/** What attaching persistence gives back: the count that came back, the door, and a manual flush for a clean stop. */
export interface Persistence {
  file: string;
  restored: number;
  lastWrite: string | null;
  flush: () => void;
  stop: () => void;
}

// --- Function Definitions ---

/** Reduce one snapshot entry to the part a file can hold. */
export function toPersisted(entry: StateSnapshotEntry): PersistedEntry {
  const o = entry.options ?? ({} as StateSnapshotEntry['options']);
  const options: PersistedEntry['options'] = {};
  if (o.serving && Object.keys(o.serving).length) options.serving = { ...o.serving };
  if (typeof o.tier === 'string') options.tier = o.tier;
  if (typeof o.parent === 'string') options.parent = o.parent;
  if (typeof o.owner === 'string') options.owner = o.owner;
  return { path: entry.path, content: entry.content, options, registeredAt: entry.registeredAt, updatedAt: entry.updatedAt };
}

/** Read the file. Absent, empty or unreadable all answer null — a first boot is not an error. */
export function readBoard(file: string): PersistedBoard | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as PersistedBoard;
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Put a board back into a registry. Each entry is registered under its recorded owner with takeover, because the file is
 * the previous generation of this same writer: the owner is who wrote it, and a replay is that writer speaking again.
 */
export function replayBoard(state: State, board: PersistedBoard): { restored: number; refused: string[] } {
  let restored = 0;
  const refused: string[] = [];
  for (const entry of board.entries) {
    try {
      state.register(entry.path, entry.content, {
        owner: entry.options?.owner ?? 'unknown',
        takeover: true,
        serving: entry.options?.serving,
        tier: entry.options?.tier,
        parent: entry.options?.parent,
      });
      restored += 1;
    } catch (e) {
      refused.push(`${entry.path}: ${String((e as Error).message || e)}`);
    }
  }
  return { restored, refused };
}

/** Write the board atomically: a reader never sees half a file, and a crash leaves the previous generation intact. */
export function writeBoard(file: string, state: State, by = 'state'): { at: string; count: number } {
  const board: PersistedBoard = {
    at: new Date().toISOString(),
    by,
    entries: state.snapshot().map(toPersisted),
  };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(board, null, 1), 'utf8');
  renameSync(tmp, file);
  return { at: board.at, count: board.entries.length };
}

/** Attach both doors. Replay happens once, now; the writer follows every change until stop(). */
export function attachPersistence(state: State, options: { file: string; replay?: boolean; everyMs?: number; by?: string }): Persistence {
  const file = options.file;
  const everyMs = Math.max(50, options.everyMs ?? 250);
  const by = options.by ?? 'state';
  let restored = 0;
  if (options.replay) {
    const board = readBoard(file);
    if (board) restored = replayBoard(state, board).restored;
  }
  let timer: NodeJS.Timeout | null = null;
  let lastWrite: string | null = null;
  let stopped = false;
  const write = (): void => {
    timer = null;
    try {
      const w = writeBoard(file, state, by);
      lastWrite = w.at;
    } catch {
      /* a full disk must not take the door down: the board is the copy of record, the file is the convenience */
    }
  };
  const schedule = (): void => {
    if (stopped || timer) return;
    timer = setTimeout(write, everyMs);
    timer.unref?.();
  };
  const off = state.on(() => schedule());
  return {
    file,
    restored,
    get lastWrite() {
      return lastWrite;
    },
    /* A manual flush means NOW — the debounce is a courtesy to bursts, not a condition for writing. */
    flush: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!stopped) write();
    },
    /* Stop writes the tail first, then closes the door: the last change before a shutdown is the one a cold start needs. */
    stop: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!stopped) write();
      stopped = true;
      off();
    },
  } as Persistence;
}

// --- Self Check ---

/** Proves both doors: a change lands in the file, a fresh registry gets the board back with its owners, and behaviour
 *  that cannot be a file is honestly absent rather than silently faked. */
export async function runTests(): Promise<void> {
  const ok = (label: string, condition: boolean): void => console.assert(condition, label);
  const { createStateRegistry } = await import('./stateRegistry.js');
  const { mkdtempSync, readFileSync: read } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const dir = mkdtempSync(join(tmpdir(), 'state-persist-'));
  const file = join(dir, 'state.json');

  // 1. the writer
  const a = createStateRegistry();
  const p = attachPersistence(a, { file, everyMs: 50 });
  a.register('node.abc', { ref: 'abc' }, { owner: 'state' });
  a.register('node.abc.scheduler', { active: { service: 'llama-chat' } }, { owner: 'scheduler', parent: 'node.abc' });
  a.register('node.abc.services', { ready: 23 }, { owner: 'services', parent: 'node.abc', serving: { ready: 'delta' } });
  ok('the writer starts with nothing restored', p.restored === 0);
  p.flush();
  const board = readBoard(file);
  ok('the file holds the board', board !== null && board.entries.length === 3);
  ok('the file keeps the owner', board!.entries.some((e) => e.path === 'node.abc.scheduler' && e.options.owner === 'scheduler'));
  ok('the file keeps the serving flags', board!.entries.some((e) => e.path === 'node.abc.services' && e.options.serving?.ready === 'delta'));
  ok('the file keeps the parent link', board!.entries.some((e) => e.path === 'node.abc.services' && e.options.parent === 'node.abc'));
  ok('the file is real JSON with a stamp', typeof JSON.parse(read(file, 'utf8')).at === 'string');

  // 2. a function cannot be a file — and is not pretended
  const b = createStateRegistry();
  const fnFile = join(dir, 'behaviour.json');
  b.register('node.abc.live', { x: 1 }, { owner: 'live', alive: () => true });
  attachPersistence(b, { file: fnFile, everyMs: 50 }).flush();
  const withFn = readBoard(fnFile)!;
  const liveEntry = withFn.entries.find((e) => e.path === 'node.abc.live');
  ok('an entry with behaviour still persists its content', liveEntry?.content !== undefined);
  ok('behaviour is not invented on replay', !('alive' in ((liveEntry?.options ?? {}) as Record<string, unknown>)));

  // 3. the reader
  const c = createStateRegistry();
  const r = attachPersistence(c, { file, replay: true });
  ok('replay reports what came back', r.restored === 3);
  const pulled = await c.pull('node.abc.services');
  ok('a replayed entry answers a pull', pulled.ok === true && (pulled as { content: { ready: number } }).content.ready === 23);
  ok('a replayed entry keeps its serving flags', c.discover('node.abc.services').entries[0]?.serving?.ready === 'delta');
  c.register('node.abc.scheduler', { active: null }, { owner: 'scheduler' });
  ok('the recorded owner may write again after replay', (await c.pull('node.abc.scheduler')).ok === true);
  let refused = false;
  try {
    c.register('node.abc.scheduler', { hijacked: true }, { owner: 'someone-else' });
  } catch {
    refused = true;
  }
  ok('a different owner is still refused after replay', refused);

  // 4. a first boot with no file is not an error
  const d = createStateRegistry();
  const empty = attachPersistence(d, { file: join(dir, 'never-written.json'), replay: true });
  ok('no file replays as nothing', empty.restored === 0);

  // 5. the stop writes the last change even if the debounce never fired
  const e = createStateRegistry();
  const q = attachPersistence(e, { file: join(dir, 'last.json'), everyMs: 5000 });
  e.register('node.zzz', { ref: 'zzz' }, { owner: 'state' });
  q.stop();
  ok('stop flushes the tail', existsSync(join(dir, 'last.json')) && readBoard(join(dir, 'last.json'))?.entries.length === 1);
}

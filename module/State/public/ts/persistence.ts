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

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

import type { State, StateSnapshotEntry } from './stateRegistry.js';

/** One file per writer, and three generations of it: enough to survive a torn write, small enough to be a file. */
export const DEFAULT_MAX_BYTES = 1024 * 1024;
export const DEFAULT_GENERATIONS = 3;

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
  /** Bytes in the file as last written — the number the cap is measured against. */
  lastBytes: number;
  /** How many times the file has been rolled since this door attached. */
  rotations: number;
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
 * Read the newest board that still parses: the current file, then its generations, oldest last. A write that was cut
 * off by a power loss leaves a file that is not JSON; the generation before it is a board that was whole, and booting
 * from it costs one tick of staleness instead of every door re-registering into a blank registry.
 */
export function readBoardWithFallback(file: string, generations = DEFAULT_GENERATIONS): { board: PersistedBoard | null; from: string | null } {
  const candidates = [file, ...Array.from({ length: Math.max(0, generations - 1) }, (_, i) => `${file}.${i + 1}`)];
  for (const candidate of candidates) {
    const board = readBoard(candidate);
    if (board) return { board, from: candidate };
  }
  return { board: null, from: null };
}

/** Roll the generations: drop the oldest, shift every one down, so the current write has a predecessor on disk. */
export function rotateBoard(file: string, generations = DEFAULT_GENERATIONS): boolean {
  const keep = Math.max(1, Math.floor(generations));
  if (keep < 2) return false;
  let rolled = false;
  /* From the oldest slot inward: .{keep-1} is dropped, .{keep-2} -> .{keep-1}, and the current file becomes .1. */
  for (let i = keep - 1; i >= 1; i--) {
    const from = i === 1 ? file : `${file}.${i - 1}`;
    const to = `${file}.${i}`;
    try {
      if (existsSync(to)) rmSync(to, { force: true });
      if (existsSync(from)) {
        renameSync(from, to);
        rolled = true;
      }
    } catch {
      /* a generation that cannot move is not a reason to lose the board: the write below still lands */
    }
  }
  return rolled;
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
        // NO INVENTED OWNER. Writing the sentinel `unknown` made every replayed branch belong to a name nobody can
        // write as, so after one restart with --replay the real publisher was refused `not_owner` on every tick and
        // its entry froze while the door stayed healthy. An entry with no declared owner must come back as none.
        owner: entry.options?.owner ?? undefined,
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

/** Write the board atomically: a reader never sees half a file, and a crash leaves the previous generation intact.
 *  `maxBytes` does not truncate anything — it rolls a generation first, so a board that outgrows the cap keeps its
 *  predecessor instead of losing it. An honest cap on a file that only ever grew would be a leak with a number on it. */
export function writeBoard(
  file: string,
  state: State,
  by = 'state',
  options: { maxBytes?: number; generations?: number } = {},
): { at: string; count: number; bytes: number; rolled: boolean } {
  const board: PersistedBoard = {
    at: new Date().toISOString(),
    by,
    entries: state.snapshot().map(toPersisted),
  };
  const json = JSON.stringify(board, null, 1);
  const bytes = Buffer.byteLength(json);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const rolled = bytes > maxBytes ? rotateBoard(file, options.generations ?? DEFAULT_GENERATIONS) : false;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, json, 'utf8');
  renameSync(tmp, file);
  return { at: board.at, count: board.entries.length, bytes, rolled };
}

/** Attach both doors. Replay happens once, now; the writer follows every change until stop(). */
export function attachPersistence(
  state: State,
  options: { file: string; replay?: boolean; everyMs?: number; by?: string; maxBytes?: number; generations?: number },
): Persistence {
  const file = options.file;
  const everyMs = Math.max(50, options.everyMs ?? 250);
  const by = options.by ?? 'state';
  let restored = 0;
  if (options.replay) {
    const { board } = readBoardWithFallback(file, options.generations ?? DEFAULT_GENERATIONS);
    if (board) restored = replayBoard(state, board).restored;
  }
  let timer: NodeJS.Timeout | null = null;
  let lastWrite: string | null = null;
  let lastBytes = 0;
  let rotations = 0;
  let stopped = false;
  const write = (): void => {
    timer = null;
    try {
      const w = writeBoard(file, state, by, { maxBytes: options.maxBytes, generations: options.generations });
      lastWrite = w.at;
      lastBytes = w.bytes;
      if (w.rolled) rotations += 1;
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
    get lastBytes() {
      return lastBytes;
    },
    get rotations() {
      return rotations;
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

  // 6. the cap rolls a generation instead of losing the old board
  const { writeFileSync: put } = await import('node:fs');
  const big = createStateRegistry();
  const rotFile = join(dir, 'rotate.json');
  const bp = attachPersistence(big, { file: rotFile, everyMs: 5000, maxBytes: 400, generations: 3 });
  big.register('node.big.a', { blob: 'x'.repeat(300) }, { owner: 'state' });
  bp.flush();
  ok('a write over the cap is still written in full', existsSync(rotFile) && bp.lastBytes > 400);
  ok('the first write has nothing to roll', bp.rotations === 0);
  big.register('node.big.b', { blob: 'y'.repeat(300) }, { owner: 'state' });
  bp.flush();
  ok('the second write rolls the previous board down a generation', existsSync(`${rotFile}.1`) && bp.rotations === 1);

  // 7. a torn current file falls back to the generation before it
  put(rotFile, '{"at": "truncated by a power cut"');
  const afterTorn = createStateRegistry();
  const tp = attachPersistence(afterTorn, { file: rotFile, replay: true, generations: 3 });
  ok('a torn file does not cost the board', readBoard(rotFile) === null && tp.restored >= 1);

  // 8. the generations are capped: no .2 when one generation is asked for
  const keep = createStateRegistry();
  const capFile = join(dir, 'one-gen.json');
  const kp = attachPersistence(keep, { file: capFile, everyMs: 5000, maxBytes: 200, generations: 2 });
  keep.register('node.c1', { blob: 'a'.repeat(300) }, { owner: 'state' });
  kp.flush();
  keep.register('node.c2', { blob: 'b'.repeat(300) }, { owner: 'state' });
  kp.flush();
  keep.register('node.c3', { blob: 'c'.repeat(300) }, { owner: 'state' });
  kp.flush();
  ok('a two-generation file keeps exactly one predecessor', existsSync(`${capFile}.1`) && !existsSync(`${capFile}.2`));
}

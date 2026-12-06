/**
 * @module state
 * @description SessionDiary's STATE BRANCH — gate 3 of the module sweep (train 8a98beec).
 *
 *              The diary already builds the session index and reads the session -> train links. This publishes the
 *              SHAPE OF THAT INDEX at the node rung, so a reader can tell how many sessions exist, which are newest
 *              and which train the latest session announced, without asking :8134:
 *
 *                node_state.session_diary.index = { ref, sessions, withDiary, archived,
 *                                                   newest:[{ref,title,startedAt}], links, lastLink, at, by }
 *
 * @intent The rung rule (train 6f458e35): the module owns its data and publishes a summary; State relays it.
 *         Publishing must never take the door down — a missing State door is a typed failure logged once and
 *         retried on the next beat, never an exception thrown into a request handler.
 */
import fs from 'node:fs';
import { readLinks } from './links.js';

export const STATE_PATH = 'node_state.session_diary.index';

interface IndexRowLite {
  id: string;
  ref: string;
  title: string;
  startedAt: number | null;
  hasDiary: boolean;
  archived?: boolean;
}

export interface StatePublisherOptions {
  readonly stateUrl: string;
  readonly ref: string | null;
  readonly dataDir: string;
  readonly indexFile: string;
  readonly intervalMs?: number;
  readonly onLog?: (line: string) => void;
}

let lastPublished: Record<string, unknown> | null = null;

/** What GET /api/state reports: whether this door has landed a branch, and what it last said. */
export function stateStatus(): { path: string; publishing: boolean; last: Record<string, unknown> | null } {
  return { path: STATE_PATH, publishing: lastPublished !== null, last: lastPublished };
}

function readIndex(indexFile: string): IndexRowLite[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as { rows?: IndexRowLite[] };
    return Array.isArray(parsed.rows) ? parsed.rows : [];
  } catch {
    return [];
  }
}

export function startStatePublisher(options: StatePublisherOptions): {
  stop: () => void;
  publishNow: () => Promise<boolean>;
} {
  const stateUrl = options.stateUrl.replace(/\/+$/, '');
  const intervalMs = options.intervalMs ?? 30_000;
  const log = options.onLog ?? ((line: string) => process.stdout.write(line + '\n'));
  let failures = 0;

  async function publishNow(): Promise<boolean> {
    let content: Record<string, unknown>;
    try {
      const rows = readIndex(options.indexFile);
      const links = readLinks(options.dataDir);
      const newest = rows.slice(0, 5).map((row) => ({
        ref: row.ref,
        title: String(row.title ?? '').slice(0, 90),
        startedAt: row.startedAt,
        hasDiary: Boolean(row.hasDiary),
      }));
      const last = links.length > 0 ? links[links.length - 1] : null;
      content = {
        ref: options.ref,
        sessions: rows.length,
        withDiary: rows.filter((row) => row.hasDiary).length,
        archived: rows.filter((row) => row.archived).length,
        newest,
        links: links.length,
        lastLink: last ? { at: last.at, sessionId: last.sessionId, refs: last.refs } : null,
        at: new Date().toISOString(),
        by: 'session_diary',
      };
    } catch (error) {
      failures += 1;
      if (failures === 1) log(`[sessiondiary] state snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: STATE_PATH, content, owner: 'session_diary', takeover: true }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
      lastPublished = content;
      failures = 0;
      return true;
    } catch (error) {
      failures += 1;
      const why = error instanceof Error ? error.message : String(error);
      if (failures === 1) log(`[sessiondiary] state branch ${STATE_PATH} NOT published (${stateUrl}): ${why}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return { stop: () => clearInterval(timer), publishNow };
}

/**
 * @module state
 * @description TrainOfThought's STATE BRANCH — gate 3 of the module sweep (train 8a98beec).
 *
 *              The store already knows the DAG. This publishes the NODE COUNTS at the node rung, so a reader can tell
 *              how much is open and what is owed without asking :8135:
 *
 *                node_state.train_of_thought.nodes = { ref, nodes, byState:{...}, ready, claimed, wanted, at, by }
 *
 * @intent The rung rule (train 6f458e35): the module owns its data and publishes a summary; State relays it.
 *         Publishing must never take the door down — a missing State door is a typed failure logged once and
 *         retried on the next beat, never an exception thrown into a request handler.
 */
import type { ThoughtStore } from './store.js';

export const STATE_PATH = 'node_state.train_of_thought.nodes';

export interface StatePublisherOptions {
  readonly stateUrl: string;
  readonly ref: string | null;
  readonly store: ThoughtStore;
  readonly intervalMs?: number;
  readonly onLog?: (line: string) => void;
}

let lastPublished: Record<string, unknown> | null = null;

/** What GET /api/state reports: whether this door has landed a branch, and what it last said. */
export function stateStatus(): { path: string; publishing: boolean; last: Record<string, unknown> | null } {
  return { path: STATE_PATH, publishing: lastPublished !== null, last: lastPublished };
}

export function startStatePublisher(options: StatePublisherOptions): {
  stop: () => void;
  publishNow: () => Promise<boolean>;
} {
  const stateUrl = options.stateUrl.replace(/\/+$/, '');
  const intervalMs = options.intervalMs ?? 30_000;
  const log = options.onLog ?? ((line: string) => process.stdout.write(line + '\n'));
  let failures = 0;

  function snapshot(): Record<string, unknown> {
    const nodes = options.store.nodes;
    const byState: Record<string, number> = {};
    let wanted = 0;
    let claimed = 0;
    const now = Date.now();
    for (const node of nodes) {
      const state = String(node.state ?? 'unknown');
      byState[state] = (byState[state] ?? 0) + 1;
      if (state !== 'done') wanted += (node.next ?? []).filter(Boolean).length;
      const lease = node.claimed as { expiresAt?: unknown } | undefined;
      if (lease && typeof lease.expiresAt === 'number' && lease.expiresAt > now) claimed += 1;
    }
    return {
      ref: options.ref,
      nodes: nodes.length,
      byState,
      ready: options.store.ready().length,
      claimed,
      wanted,
      at: new Date().toISOString(),
      by: 'train_of_thought',
    };
  }

  async function publishNow(): Promise<boolean> {
    let content: Record<string, unknown>;
    try {
      content = snapshot();
    } catch (error) {
      failures += 1;
      if (failures === 1) log(`[trainofthought] state snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: STATE_PATH, content, owner: 'train_of_thought', takeover: true }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
      lastPublished = content;
      failures = 0;
      return true;
    } catch (error) {
      failures += 1;
      const why = error instanceof Error ? error.message : String(error);
      if (failures === 1) log(`[trainofthought] state branch ${STATE_PATH} NOT published (${stateUrl}): ${why}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return { stop: () => clearInterval(timer), publishNow };
}

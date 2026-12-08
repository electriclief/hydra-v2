/**
 * @module joinState
 * @description Join's STATE BRANCH — gate 3 of the module sweep (train 8a98beec). The membership this
 *              door already knows (registered members + the declared roster) is published at the node
 *              rung, so a reader scans state instead of asking :8131.
 * @intent The rung rule (train 6f458e35): the module owns its data and publishes a small object; State
 *              is a relay, not an owner. Publishing must never take the door down — a State door that is
 *              absent is a typed failure this module logs once and retries on the next beat, never an
 *              exception in a request handler.
 */

// --- Interface Definitions ---

/** One member as state carries it: names and where it answers, no traffic forwarded. */
export interface JoinStateMember {
  readonly name: string;
  readonly kind: string;
  readonly port: number | null;
  readonly url: string | null;
  readonly deps: readonly string[];
  readonly tags: readonly string[];
}

export interface JoinSnapshot {
  readonly members: readonly JoinStateMember[];
  readonly declared: number;
  readonly attached: number;
}

export interface JoinStateOptions {
  /** The node's State door. Absent = the module default. */
  readonly stateUrl?: string;
  /** This node's ref, read from the instance layer (module/Menu/data/node.json). */
  readonly ref: string;
  /** How often the branch is re-stamped so a reader can tell fresh from stale. */
  readonly intervalMs?: number;
  /** The module's own data, read at publish time. Join owns it; state only relays it. */
  readonly getSnapshot: () => JoinSnapshot;
  readonly onLog?: (line: string) => void;
}

/** The one path this module owns. Rung first, then the module, then the object. */
export const statePathFor = (): string => 'node_state.join.members';

// --- Function Definitions ---

/**
 * Start publishing. Returns the beat plus what was last published, which the door exposes on
 * GET /api/state so the branch can be read back without guessing.
 */
export function startJoinStatePublisher(options: JoinStateOptions): {
  stop: () => void;
  last: () => Record<string, unknown> | null;
  publishNow: () => Promise<boolean>;
} {
  const stateUrl = (options.stateUrl ?? 'http://127.0.0.1:8127').replace(/\/+$/, '');
  const path = statePathFor();
  const intervalMs = options.intervalMs ?? 30_000;
  const log = options.onLog ?? ((line: string) => console.log(line));
  let last: Record<string, unknown> | null = null;
  let failures = 0;
  let complaint: string | null = null;

  async function publishNow(): Promise<boolean> {
    const snapshot = options.getSnapshot();
    const content = {
      ref: options.ref,
      members: snapshot.members,
      count: snapshot.members.length,
      declared: snapshot.declared,
      attached: snapshot.attached,
      at: new Date().toISOString(),
      by: 'join',
    };
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: path, content, owner: 'join' }),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 160)}`);
      last = content;
      failures = 0;
      complaint = null;
      return true;
    } catch (err) {
      failures += 1;
      complaint = err instanceof Error ? err.message : String(err);
      // once per outage, not once per beat: a door that is down must not become a log flood
      if (failures === 1) log(`[join] state branch ${path} NOT published (${stateUrl}): ${complaint}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  // a publisher must never be the reason a CLI process refuses to exit
  if (typeof timer.unref === 'function') timer.unref();

  return {
    stop: () => clearInterval(timer),
    last: () => last,
    publishNow,
  };
}

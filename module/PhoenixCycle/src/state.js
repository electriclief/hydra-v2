#!/usr/bin/env node
/**
 * PhoenixCycle's STATE BRANCH — gate 3 of the module sweep (train 8a98beec).
 *
 * The controller already holds the cycle as data (data/entries.json) and reads what the engine did. This publishes
 * that as one small object at the node rung so a reader scans state instead of asking :8161:
 *
 *   node_state.phoenix_cycle.entries = { ref, rev, desired, engine:{url,up,entries,beats},
 *                                        rows:[{id,owner,kind,trigger,enabled,drift,lastAt}], at, by }
 *
 * The rung rule (train 6f458e35): the module owns its data and publishes a summary; State is a relay, never an owner.
 * Publishing must never take the door down — a State door that is absent is a typed failure logged once and retried
 * on the next beat, never an exception thrown into a request handler.
 */
'use strict';

const PATH = 'node_state.phoenix_cycle.entries';

/**
 * Start publishing. `getSnapshot` may be sync or async; a throw is a failed beat, not a crash.
 * Returns the beat plus what was last published, which the door exposes on GET /api/state.
 */
function startStatePublisher(options) {
  const stateUrl = String(options.stateUrl || 'http://127.0.0.1:8127').replace(/\/+$/, '');
  const intervalMs = Number(options.intervalMs) || 30000;
  const log = options.onLog || ((line) => console.log(line));
  let last = null;
  let failures = 0;
  let complaint = null;

  async function publishNow() {
    let content;
    try {
      const snap = await options.getSnapshot();
      content = Object.assign({ ref: options.ref || null }, snap, { at: new Date().toISOString(), by: options.owner || 'phoenix_cycle' });
    } catch (err) {
      failures += 1;
      complaint = err instanceof Error ? err.message : String(err);
      if (failures === 1) log(`[phoenix-cycle] snapshot failed: ${complaint}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: PATH, content, owner: options.owner || 'phoenix_cycle', takeover: true }),
        signal: AbortSignal.timeout(8000),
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
      if (failures === 1) log(`[phoenix-cycle] state branch ${PATH} NOT published (${stateUrl}): ${complaint}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    path: PATH,
    stop: () => clearInterval(timer),
    last: () => last,
    publishNow,
  };
}

module.exports = { PATH, startStatePublisher };

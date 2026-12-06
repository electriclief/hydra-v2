#!/usr/bin/env node
/**
 * WakeWord's STATE BRANCH — gate 3 of the module sweep (train 8a98beec).
 *
 * The trigger has three honest states and never a fourth: sleeping, armed, failed. This publishes that state, the
 * phrase and the last hit, so a reader can see whether the node is listening without asking :8164.
 *
 *   node_state.wake_word.trigger = { ref, ...snapshot, at, by }
 *
 * The rung rule (train 6f458e35): the module owns its data and publishes a summary; State relays it. Publishing
 * must never take the door down — a missing State door is a typed failure logged once and retried on the next beat,
 * never an exception thrown into a request handler.
 */

export const STATE_PATH = 'node_state.wake_word.trigger';

export function startStatePublisher(options) {
  const stateUrl = String(options.stateUrl || 'http://127.0.0.1:8127').replace(/\/+$/, '');
  const intervalMs = Number(options.intervalMs) || 60000;
  const log = options.onLog || ((line) => console.log(line));
  let last = null;
  let failures = 0;

  async function publishNow() {
    let content;
    try {
      content = Object.assign({ ref: options.ref || null }, await options.getSnapshot(), { at: new Date().toISOString(), by: options.owner });
    } catch (err) {
      failures += 1;
      if (failures === 1) log(`[wake_word] state snapshot failed: ${err.message || err}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: STATE_PATH, content, owner: options.owner, takeover: true }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
      last = content;
      failures = 0;
      return true;
    } catch (err) {
      failures += 1;
      if (failures === 1) log(`[wake_word] state branch ${STATE_PATH} NOT published (${stateUrl}): ${err.message || err}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return { path: STATE_PATH, stop: () => clearInterval(timer), last: () => last, publishNow };
}

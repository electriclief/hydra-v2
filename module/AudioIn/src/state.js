#!/usr/bin/env node
/**
 * AudioIn's STATE BRANCH — gate 3 of the module sweep (train 8a98beec).
 *
 * A microphone is a fact, not a promise. This publishes the device inventory the door already enumerates, so a reader
 * can see whether this node HAS an input at all, and which name a capture would pick, without asking :8165.
 *
 *   node_state.audio_in.devices = { ref, ...snapshot, at, by }
 *
 * The rung rule (train 6f458e35): the module owns its data and publishes a summary; State relays it. Publishing
 * must never take the door down — a missing State door is a typed failure logged once and retried on the next beat,
 * never an exception thrown into a request handler.
 */

export const STATE_PATH = 'node_state.audio_in.devices';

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
      if (failures === 1) log(`[audio_in] state snapshot failed: ${err.message || err}`);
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
      if (failures === 1) log(`[audio_in] state branch ${STATE_PATH} NOT published (${stateUrl}): ${err.message || err}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return { path: STATE_PATH, stop: () => clearInterval(timer), last: () => last, publishNow };
}

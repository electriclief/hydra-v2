/**
 * Monitor's STATE BRANCH — gate 3 of the module sweep (train 8a98beec).
 *
 * Monitor already holds the board's inputs: the thoughts file and the two doors it clicks through. This publishes
 * the LAST PROBE RESULT as one small object at the node rung, so a reader can tell whether the board is readable
 * and whether its click path is alive without asking :8157:
 *
 *   node_state.monitor.board = { ref, topics, counts, unanswered, thoughts:{ok,why,path}, agent:{alive,why,...}, at, by }
 *
 * The rung rule (train 6f458e35): the module owns its data and publishes a summary; State relays it. Publishing must
 * never take the door down — a missing State door is a typed failure logged once and retried on the next beat.
 */

export const STATE_PATH = 'node_state.monitor.board';

export function startStatePublisher(options) {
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
      content = Object.assign({ ref: options.ref || null }, snap, { at: new Date().toISOString(), by: options.owner || 'monitor' });
    } catch (err) {
      failures += 1;
      complaint = err instanceof Error ? err.message : String(err);
      if (failures === 1) log(`[monitor] snapshot failed: ${complaint}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: STATE_PATH, content, owner: options.owner || 'monitor', takeover: true }),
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
      if (failures === 1) log(`[monitor] state branch ${STATE_PATH} NOT published (${stateUrl}): ${complaint}`);
      return false;
    }
  }

  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    path: STATE_PATH,
    stop: () => clearInterval(timer),
    last: () => last,
    publishNow,
  };
}

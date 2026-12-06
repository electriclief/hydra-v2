const STATE_PATH = "node_state.train_of_thought.nodes";
let lastPublished = null;
function stateStatus() {
  return { path: STATE_PATH, publishing: lastPublished !== null, last: lastPublished };
}
function startStatePublisher(options) {
  const stateUrl = options.stateUrl.replace(/\/+$/, "");
  const intervalMs = options.intervalMs ?? 3e4;
  const log = options.onLog ?? ((line) => process.stdout.write(line + "\n"));
  let failures = 0;
  function snapshot() {
    const nodes = options.store.nodes;
    const byState = {};
    let wanted = 0;
    let claimed = 0;
    const now = Date.now();
    for (const node of nodes) {
      const state = String(node.state ?? "unknown");
      byState[state] = (byState[state] ?? 0) + 1;
      if (state !== "done") wanted += (node.next ?? []).filter(Boolean).length;
      const lease = node.claimed;
      if (lease && typeof lease.expiresAt === "number" && lease.expiresAt > now) claimed += 1;
    }
    return {
      ref: options.ref,
      nodes: nodes.length,
      byState,
      ready: options.store.ready().length,
      claimed,
      wanted,
      at: (/* @__PURE__ */ new Date()).toISOString(),
      by: "train_of_thought"
    };
  }
  async function publishNow() {
    let content;
    try {
      content = snapshot();
    } catch (error) {
      failures += 1;
      if (failures === 1) log(`[trainofthought] state snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: STATE_PATH, content, owner: "train_of_thought", takeover: true }),
        signal: AbortSignal.timeout(8e3)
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
  if (typeof timer.unref === "function") timer.unref();
  return { stop: () => clearInterval(timer), publishNow };
}
export {
  STATE_PATH,
  startStatePublisher,
  stateStatus
};
//# sourceMappingURL=state.js.map

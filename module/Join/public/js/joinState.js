const statePathFor = () => "node_state.join.members";
function startJoinStatePublisher(options) {
  const stateUrl = (options.stateUrl ?? "http://127.0.0.1:8127").replace(/\/+$/, "");
  const path = statePathFor();
  const intervalMs = options.intervalMs ?? 3e4;
  const log = options.onLog ?? ((line) => console.log(line));
  let last = null;
  let failures = 0;
  let complaint = null;
  async function publishNow() {
    const snapshot = options.getSnapshot();
    const content = {
      ref: options.ref,
      members: snapshot.members,
      count: snapshot.members.length,
      declared: snapshot.declared,
      attached: snapshot.attached,
      at: (/* @__PURE__ */ new Date()).toISOString(),
      by: "join"
    };
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: path, content, owner: "join" })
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
      if (failures === 1) log(`[join] state branch ${path} NOT published (${stateUrl}): ${complaint}`);
      return false;
    }
  }
  void publishNow();
  const timer = setInterval(() => void publishNow(), intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return {
    stop: () => clearInterval(timer),
    last: () => last,
    publishNow
  };
}
export {
  startJoinStatePublisher,
  statePathFor
};
//# sourceMappingURL=joinState.js.map

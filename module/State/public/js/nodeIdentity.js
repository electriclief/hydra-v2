import { readFileSync } from "node:fs";
import os from "node:os";
function isNodeRef(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(value);
}
function loadNodeManifest(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || !isNodeRef(parsed.ref)) return null;
    return parsed;
  } catch {
    return null;
  }
}
function registerNodeIdentity(state, manifest, facts) {
  const ref = manifest.ref;
  const root = `node.${ref}`;
  const startedAt = facts.startedAt ?? (/* @__PURE__ */ new Date()).toISOString();
  state.register(
    root,
    {
      ref,
      name: manifest.name ?? ref,
      role: manifest.role ?? "node",
      host: manifest.host ?? os.hostname(),
      ip: manifest.ip ?? null,
      bootAt: startedAt,
      manifest: Object.fromEntries(Object.entries(manifest).filter(([k]) => !["standby"].includes(k)))
    },
    { owner: "state" }
  );
  state.register(
    `${root}.state`,
    { module: "State", port: facts.port, pid: facts.pid ?? process.pid, startedAt, commit: facts.commit ?? null },
    { owner: "state", parent: root }
  );
  return { root, state: `${root}.state` };
}
async function runTests() {
  const ok = (label, condition) => console.assert(condition, label);
  const { createStateRegistry } = await import("./stateRegistry.js");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const st = createStateRegistry();
  const manifest = { ref: "node42", role: "test box", ip: "10.0.0.42" };
  const wrote = registerNodeIdentity(st, manifest, { port: 8127, pid: 4242, commit: "abc123" });
  ok("identity registers the node root", wrote.root === "node.node42");
  const root = await st.pull("node.node42");
  ok("the root answers a pull at N=1", root.ok === true);
  const content = root.content;
  ok("the root carries the ref and the ip", content.ref === "node42" && content.ip === "10.0.0.42");
  const door = await st.pull("node.node42.state");
  ok("the door publishes its own liveness", door.ok === true && door.content.commit === "abc123");
  st.register("node.node42.scheduler", { active: null }, { owner: "scheduler" });
  const child = await st.pull("node.node42.scheduler");
  ok("a module claims its own branch beside the root", child.ok === true);
  const again = registerNodeIdentity(st, manifest, { port: 8127, pid: 4343, commit: "def456" });
  ok("a reboot re-registers the same root", again.root === "node.node42");
  const reborn = await st.pull("node.node42.state");
  ok("the liveness entry follows the new pid", reborn.content.pid === 4343);
  const dir = mkdtempSync(join(tmpdir(), "state-node-"));
  ok("no file reads as null", loadNodeManifest(join(dir, "absent.json")) === null);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, '{"ref":"has space"}');
  ok("a ref with a space is refused", loadNodeManifest(bad) === null);
  const good = join(dir, "good.json");
  writeFileSync(good, JSON.stringify({ ref: "r2d2", role: "salvage" }));
  ok("a legal manifest loads", loadNodeManifest(good)?.ref === "r2d2");
}
export {
  isNodeRef,
  loadNodeManifest,
  registerNodeIdentity,
  runTests
};
//# sourceMappingURL=nodeIdentity.js.map

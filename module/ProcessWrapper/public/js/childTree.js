import { execFile } from "node:child_process";
const SCRIPT = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }';
function parseProcessList(text) {
  const byParent = /* @__PURE__ */ new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const parts = line.trim().split("|");
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const name = parts[2].trim();
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !name) continue;
    const list = byParent.get(ppid) ?? [];
    list.push({ pid, name });
    byParent.set(ppid, list);
  }
  return byParent;
}
function walkDescendants(byParent, pid, maxDepth = 3, maxRows = 12) {
  const out = [];
  const seen = /* @__PURE__ */ new Set([pid]);
  let frontier = [pid];
  for (let depth = 0; depth < maxDepth && frontier.length && out.length < maxRows; depth++) {
    const next = [];
    for (const parent of frontier) {
      for (const child of byParent.get(parent) ?? []) {
        if (seen.has(child.pid)) continue;
        seen.add(child.pid);
        out.push(child);
        next.push(child.pid);
        if (out.length >= maxRows) break;
      }
      if (out.length >= maxRows) break;
    }
    frontier = next;
  }
  return out;
}
function defaultRead() {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { windowsHide: true, timeout: 15e3 },
      (err, stdout) => err ? reject(err) : resolve(String(stdout || ""))
    );
  });
}
function createChildTree(options = {}) {
  const everyMs = options.everyMs ?? 4e3;
  const read = options.read ?? defaultRead;
  const log = options.log ?? (() => void 0);
  let byParent = /* @__PURE__ */ new Map();
  let at = 0;
  let inFlight = null;
  let failures = 0;
  async function refresh() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const text = await read();
        byParent = parseProcessList(text);
        at = Date.now();
        failures = 0;
        return true;
      } catch (err) {
        failures += 1;
        if (failures === 1) log(`[children] could not read the process list: ${err.message}`);
        return false;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }
  return {
    descendants(pid, maxDepth = 3, maxRows = 12) {
      if (!pid) return [];
      if (Date.now() - at > everyMs) void refresh();
      return walkDescendants(byParent, pid, maxDepth, maxRows);
    },
    async refresh() {
      return refresh();
    },
    size: () => [...byParent.values()].reduce((sum, list) => sum + list.length, 0),
    stop() {
    }
  };
}
async function runTests() {
  const results = [];
  const ok = (label, cond, extra = "") => {
    console.assert(cond, `FAIL ${label}${extra ? " :: " + extra : ""}`);
    results.push(`${cond ? "pass" : "FAIL"} ${label}`);
  };
  const sample = [
    "100|4|node.exe",
    "200|100|python.exe",
    "201|200|llama-server.exe",
    "300|100|cmd.exe",
    "garbage line",
    "400|x|bad.exe"
  ].join("\r\n");
  const map = parseProcessList(sample);
  ok("children: a shim and its grandchild are both under the row", walkDescendants(map, 100).map((c) => c.pid).join(",") === "200,300,201");
  ok("children: a foreign pid has none", walkDescendants(map, 999).length === 0);
  ok("children: a malformed parent is dropped, not thrown", !map.has(NaN) && walkDescendants(map, NaN).length === 0);
  ok("children: depth is honoured", walkDescendants(map, 100, 1).map((c) => c.pid).join(",") === "200,300");
  ok("children: the row itself is never its own child", walkDescendants(parseProcessList("100|100|self.exe"), 100).length === 0);
  const tree = createChildTree({ read: async () => sample, everyMs: 1e6 });
  await tree.refresh();
  ok("children: a fresh read answers for a known pid", tree.descendants(100).length === 3 && tree.size() === 4);
  const dead = createChildTree({ read: async () => {
    throw new Error("no cim");
  } });
  ok("children: an unreadable OS is a false, not a throw", await dead.refresh() === false && dead.descendants(100).length === 0);
  const failed = results.filter((r) => r.startsWith("FAIL"));
  console.log(`[childTree] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join("\n"));
}
export {
  createChildTree,
  parseProcessList,
  runTests,
  walkDescendants
};
//# sourceMappingURL=childTree.js.map

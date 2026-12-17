import process from "node:process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
function readNodeRef(start = path.dirname(fileURLToPath(import.meta.url))) {
  const candidates = [
    process.env.PW_NODE_JSON,
    // public/js → module → shelf → Menu/data
    path.resolve(start, "..", "..", "..", "Menu", "data", "node.json"),
    path.resolve(start, "..", "..", "data", "node.json")
  ].filter((p) => typeof p === "string" && p.length > 0);
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (typeof parsed.ref === "string" && parsed.ref.trim()) return parsed.ref.trim().toLowerCase();
    } catch {
    }
  }
  return "node";
}
function segment(raw) {
  return String(raw || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "process";
}
function streamUrlFor(baseUrl, id) {
  const base = String(baseUrl || "").replace(/\/+$/, "").replace("//0.0.0.0", "//127.0.0.1");
  return `${base}/api/processes/${encodeURIComponent(id)}/stream`;
}
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === "IPv4" && !iface.internal) return iface.address;
    }
  }
  return null;
}
function buildRootRegistration(facts, ref) {
  const lan = facts.host === "0.0.0.0" ? lanAddress() : null;
  return {
    name: "pm.root",
    tier: "app",
    parent: `node.${segment(ref)}`,
    content: {
      id: "pm",
      module: "processWrapper",
      pid: process.pid,
      argv: facts.argv,
      cwd: facts.cwd,
      bindHost: facts.host,
      host: facts.host === "0.0.0.0" ? "127.0.0.1" : facts.host,
      port: facts.port,
      url: `http://${facts.host === "0.0.0.0" ? "127.0.0.1" : facts.host}:${facts.port}`,
      lanUrl: lan ? `http://${lan}:${facts.port}` : null,
      startedAt: new Date(facts.startedAt).toISOString(),
      since: new Date(facts.startedAt).toISOString(),
      at: (/* @__PURE__ */ new Date()).toISOString()
    },
    render: {
      kind: "card",
      title: "Process Manager",
      fields: ["pid", "port", "startedAt", "cwd"],
      note: "the root: every process on this node comes from here"
    },
    update: { every: "30s" }
  };
}
function buildCommandsRegistration(registry) {
  return {
    name: "pm.commands",
    tier: "app",
    parent: "pm.root",
    content: {
      count: registry.commands.length,
      updatedAt: registry.lastUpdated ?? null,
      at: (/* @__PURE__ */ new Date()).toISOString(),
      commands: registry.commands.map((c) => ({
        name: c.name,
        command: c.command,
        args: c.args,
        cwd: c.cwd,
        tag: c.tag,
        isolation: c.isolation,
        description: c.description
      }))
    },
    render: {
      kind: "table",
      title: "The Store",
      fields: ["name", "command", "args", "tag", "description"],
      note: "what this root can launch, by name"
    }
  };
}
function portOfArgs(args) {
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    if (a === "--port" && list[i + 1] && /^\d+$/.test(list[i + 1])) return Number(list[i + 1]);
    const m = /^--port=(\d+)$/.exec(a);
    if (m) return Number(m[1]);
  }
  return null;
}
function buildProcessRegistration(record, baseUrl) {
  const port = portOfArgs(record.args);
  const resolve = port ? `http://127.0.0.1:${port}` : null;
  return {
    name: `pm.processes.${segment(record.id)}`,
    tier: "app",
    parent: "pm.root",
    content: {
      id: record.id,
      name: record.name,
      tag: record.tag,
      command: record.command,
      args: record.args,
      cwd: record.cwd,
      pid: record.pid,
      // V2.1 — "I'm live, here is my port and resolve": the row names the port it bound and how to reach it, if any.
      port,
      resolve,
      life: record.life,
      spawnedAt: new Date(record.spawnedAt).toISOString(),
      endedAt: record.endedAt ? new Date(record.endedAt).toISOString() : null,
      exitCode: record.exitCode,
      error: record.error,
      chars: record.chars,
      streamUrl: streamUrlFor(baseUrl, record.id),
      at: (/* @__PURE__ */ new Date()).toISOString()
    },
    render: {
      kind: "console",
      title: record.name,
      stream: streamUrlFor(baseUrl, record.id),
      fields: ["life", "pid", "port", "exitCode", "chars"],
      note: "the console of one life, subscribed over the api"
    },
    update: { every: "2s", stream: streamUrlFor(baseUrl, record.id) }
  };
}
function buildSummaryRegistration(records, startedAt, baseUrl) {
  const live = records.filter((r) => r.life === "running" || r.life === "starting");
  return {
    name: "pm.summary",
    tier: "app",
    parent: "pm.root",
    content: {
      at: (/* @__PURE__ */ new Date()).toISOString(),
      pid: process.pid,
      startedAt: new Date(startedAt).toISOString(),
      uptimeS: Math.round((Date.now() - startedAt) / 1e3),
      counts: {
        lives: records.length,
        running: live.length,
        exited: records.filter((r) => r.life === "exited").length,
        failed: records.filter((r) => r.life === "failed").length,
        killed: records.filter((r) => r.life === "killed").length
      },
      // One row per life, small: a reader that wants the console pulls the streamUrl.
      lives: records.slice().sort((a, b) => b.spawnedAt - a.spawnedAt).map((r) => ({
        id: r.id,
        name: r.name,
        life: r.life,
        pid: r.pid,
        port: portOfArgs(r.args),
        resolve: portOfArgs(r.args) ? `http://127.0.0.1:${portOfArgs(r.args)}` : null,
        startedAt: new Date(r.spawnedAt).toISOString(),
        ageS: Math.max(0, Math.round(((r.endedAt ?? Date.now()) - r.spawnedAt) / 1e3)),
        chars: r.chars.stdout + r.chars.stderr,
        streamUrl: streamUrlFor(baseUrl, r.id)
      }))
    },
    render: {
      kind: "table",
      title: "The table",
      fields: ["name", "life", "pid", "port", "ageS", "chars"],
      note: "what this root is running; one life per row, the console at streamUrl"
    },
    update: { every: "20s" }
  };
}
function buildPortsRegistration(entries) {
  return {
    name: "pm.ports",
    tier: "app",
    parent: "pm.root",
    content: {
      at: (/* @__PURE__ */ new Date()).toISOString(),
      count: entries.length,
      note: "issued by the Process Manager; remembered in hydra.db (collection hydra.ports) so the whole LAN reads the same map",
      ports: entries.map((e) => ({ module: e.module, port: e.port, issuedAt: e.issuedAt, by: e.by, node: e.node }))
    },
    render: {
      kind: "table",
      title: "Ports issued by the Process Manager",
      fields: ["module", "port", "issuedAt", "node"],
      note: "one row per module: the number PM chose and remembers"
    },
    update: { every: "20s" }
  };
}
function createStatePublisher(options) {
  const base = String(options.stateUrl || "").replace(/\/+$/, "");
  const enabled = base.length > 0;
  const timeoutMs = options.timeoutMs ?? 1500;
  const keep = Math.max(1, options.keepProcesses ?? 80);
  const log = options.log ?? ((line) => console.log(line));
  const lastSent = /* @__PURE__ */ new Map();
  const warned = /* @__PURE__ */ new Set();
  const published = /* @__PURE__ */ new Set();
  const current = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  const heartbeatMs = Math.max(2e3, options.heartbeatMs ?? 2e4);
  let tickTimer = null;
  const tick = () => {
    void (async () => {
      for (const registration of Array.from(pending.values())) await post(registration, keyOf(registration));
      for (const registration of Array.from(current.values())) await post(registration, keyOf(registration), true);
    })();
  };
  const post = async (registration, dedupeKey, force = false) => {
    if (!enabled) return;
    if (!force && lastSent.get(registration.name) === dedupeKey) return;
    try {
      const res = await fetch(`${base}/api/state/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(registration),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) throw new Error(`register answered ${res.status}`);
      lastSent.set(registration.name, dedupeKey);
      published.add(registration.name);
      current.set(registration.name, registration);
      warned.delete(registration.name);
      pending.delete(registration.name);
    } catch (err) {
      pending.set(registration.name, registration);
      if (!warned.has(registration.name)) {
        warned.add(registration.name);
        log(`[state] ${registration.name} not published yet: ${err.message}`);
      }
    }
  };
  const drop = async (name) => {
    if (!enabled) return;
    try {
      await fetch(`${base}/api/state/drop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
    }
    lastSent.delete(name);
    published.delete(name);
  };
  const keyOf = (reg) => {
    const { at, ...rest } = reg.content;
    return JSON.stringify({ ...rest, tier: reg.tier, parent: reg.parent });
  };
  if (enabled) {
    tickTimer = setInterval(tick, heartbeatMs);
    tickTimer.unref?.();
  }
  return {
    enabled,
    async root(facts) {
      const reg = buildRootRegistration(facts, options.ref);
      await post(reg, keyOf(reg));
    },
    async commands(registry) {
      const reg = buildCommandsRegistration(registry);
      await post(reg, keyOf(reg));
    },
    async summary(records, startedAt) {
      const reg = buildSummaryRegistration(records, startedAt, options.baseUrl);
      await post(reg, keyOf(reg));
    },
    async ports(entries) {
      const reg = buildPortsRegistration(entries);
      await post(reg, keyOf(reg));
    },
    async process(record, baseUrl = options.baseUrl) {
      const reg = buildProcessRegistration(record, baseUrl);
      await post(reg, keyOf(reg));
      if (published.size > keep + 2) {
        const names = Array.from(published).filter((n) => n.startsWith("pm.processes.")).sort();
        for (const name of names.slice(0, Math.max(0, names.length - keep))) await drop(name);
      }
    },
    async dropProcess(id) {
      await drop(`pm.processes.${segment(id)}`);
    },
    async close() {
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      pending.clear();
      const names = /* @__PURE__ */ new Set([...published, ...current.keys()]);
      current.clear();
      for (const name of names) await drop(name);
    }
  };
}
async function runTests() {
  const results = [];
  const ok = (label, cond, extra = "") => {
    console.assert(cond, `FAIL ${label}${extra ? " :: " + extra : ""}`);
    results.push(`${cond ? "pass" : "FAIL"} ${label}`);
  };
  const http = await import("node:http");
  const ref = readNodeRef();
  ok("readNodeRef answers a clean segment", /^[a-z0-9][a-z0-9._-]*$/.test(ref), ref);
  const rootReg = buildRootRegistration({ port: 8125, host: "127.0.0.1", startedAt: Date.now(), argv: ["x"], cwd: "C:/x" }, "123");
  ok("the root names its parent rung", rootReg.name === "pm.root" && rootReg.tier === "app" && rootReg.parent === "node.123");
  ok("the root carries a render map a template can draw", rootReg.render.kind === "card" && Array.isArray(rootReg.render.fields));
  ok("a 0.0.0.0 bind is published as a dialable stream", streamUrlFor("http://0.0.0.0:8125", "x") === "http://127.0.0.1:8125/api/processes/x/stream");
  const lanRoot = buildRootRegistration({ port: 8125, host: "0.0.0.0", startedAt: Date.now(), argv: [], cwd: "C:/x" }, "123");
  ok("a LAN bind names the address a peer can reach", lanRoot.content.bindHost === "0.0.0.0" && String(lanRoot.content.url).startsWith("http://127.0.0.1:8125") && (lanRoot.content.lanUrl === null || String(lanRoot.content.lanUrl).startsWith("http://")), JSON.stringify({ url: lanRoot.content.url, lanUrl: lanRoot.content.lanUrl }));
  const registry = {
    version: 1,
    lastUpdated: "2026-11-28T00:00:00.000Z",
    commands: [{
      name: "mine",
      command: "srbminer.exe",
      args: ["--algo", "pearl"],
      cwd: "C:/m",
      env: {},
      shell: false,
      isolation: "in-loop",
      description: "the gpu miner",
      tag: "miner",
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z"
    }]
  };
  const cmdReg = buildCommandsRegistration(registry);
  ok("the store publishes its launchables", cmdReg.name === "pm.commands" && cmdReg.parent === "pm.root" && cmdReg.content.count === 1);
  ok("the store does not leak env", JSON.stringify(cmdReg.content).includes('"env"') === false);
  const rec = {
    id: "state-8127-002-219a",
    name: "state-8127",
    tag: "door",
    isolation: "in-loop",
    command: "node",
    args: ["main.js"],
    cwd: "C:/x",
    shell: false,
    pid: 4242,
    life: "running",
    spawnedAt: Date.now(),
    endedAt: null,
    exitCode: null,
    signal: null,
    chars: { stdout: 10, stderr: 0 },
    truncated: false,
    streamFile: "C:/x/streams/s.txt",
    error: null
  };
  const procReg = buildProcessRegistration(rec, "http://127.0.0.1:8125/");
  ok("a life is one entry under the root", procReg.name === "pm.processes.state-8127-002-219a" && procReg.parent === "pm.root");
  const sum = buildSummaryRegistration([rec, { ...rec, id: "b-2", name: "b", life: "exited", endedAt: Date.now() }], Date.now() - 6e4, "http://127.0.0.1:8125");
  const sumCounts = sum.content.counts;
  ok("the summary counts every life", sum.name === "pm.summary" && sumCounts.lives === 2 && sumCounts.running === 1 && sumCounts.exited === 1, JSON.stringify(sumCounts));
  ok("the summary carries one small row per life", Array.isArray(sum.content.lives) && sum.content.lives.length === 2 && sum.content.lives.every((l) => typeof l.streamUrl === "string" && typeof l.ageS === "number"));
  ok("a life names its stream absolutely", procReg.content.streamUrl === "http://127.0.0.1:8125/api/processes/state-8127-002-219a/stream");
  ok("a life carries the console render map", procReg.render.kind === "console" && procReg.render.stream === procReg.content.streamUrl);
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : {};
      if (String(req.url).endsWith("/register")) seen.push({ name: String(parsed.name), content: parsed });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", () => ready()));
  const port = server.address().port;
  const quiet = [];
  const pub = createStatePublisher({ stateUrl: `http://127.0.0.1:${port}`, baseUrl: "http://127.0.0.1:8125", ref: "123", log: (l) => quiet.push(l) });
  await pub.root({ port: 8125, host: "127.0.0.1", startedAt: Date.now(), argv: ["a"], cwd: "C:/x" });
  await pub.commands(registry);
  await pub.process(rec);
  ok("the publisher posts three entries", seen.length === 3 && seen.map((s) => s.name).sort().join(",") === "pm.commands,pm.processes.state-8127-002-219a,pm.root", seen.map((s) => s.name).join(","));
  ok("the wire carries tier, parent and render", seen[0].content.tier === "app" && typeof seen[0].content.parent === "string" && typeof seen[0].content.render === "object");
  await pub.process(rec);
  ok("an identical publish is deduped (no second call)", seen.length === 3, String(seen.length));
  const ended = { ...rec, life: "exited", endedAt: Date.now(), exitCode: 0 };
  await pub.process(ended);
  ok("a change publishes again", seen.length === 4 && seen[3].content.content.life === "exited");
  await pub.dropProcess(rec.id);
  await pub.close();
  await new Promise((done) => server.close(() => done()));
  ok("a broken registry is logged once and never thrown", quiet.length === 0);
  const dead = createStatePublisher({ stateUrl: "http://127.0.0.1:9", baseUrl: "http://127.0.0.1:8125", ref: "123", timeoutMs: 250, log: (l) => quiet.push(l) });
  await dead.root({ port: 8125, host: "127.0.0.1", startedAt: Date.now(), argv: [], cwd: "C:/x" });
  await dead.root({ port: 8125, host: "127.0.0.1", startedAt: Date.now(), argv: [], cwd: "C:/x" });
  ok("a State that is down is said once, and never blocks", quiet.length === 1 && quiet[0].includes("pm.root"), JSON.stringify(quiet));
  const failed = results.filter((r) => r.startsWith("FAIL"));
  console.log(`[statePublisher] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join("\n"));
}
export {
  buildCommandsRegistration,
  buildPortsRegistration,
  buildProcessRegistration,
  buildRootRegistration,
  buildSummaryRegistration,
  createStatePublisher,
  portOfArgs,
  readNodeRef,
  runTests,
  streamUrlFor
};
//# sourceMappingURL=statePublisher.js.map

function refOf(raw, fallback = "node") {
  const text = String(raw ?? "").trim().toLowerCase();
  const clean = text.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean || fallback;
}
function gpuContent(reads, ref, declared = null, at = Date.now()) {
  const gpus = Array.isArray(reads.gpus) ? reads.gpus : [];
  const total = reads.gpuTotal ?? {
    count: gpus.length,
    totalMb: gpus.reduce((sum, gpu) => sum + (typeof gpu.vramMb === "number" && gpu.vramMb > 0 ? gpu.vramMb : 0), 0),
    known: gpus.filter((gpu) => typeof gpu.vramMb === "number" && gpu.vramMb > 0).length
  };
  return {
    at: new Date(at).toISOString(),
    source: "resource-manager",
    ref,
    declared: declared ?? null,
    count: total.count,
    totalMb: total.totalMb,
    known: total.known,
    dies: gpus.map((gpu) => ({
      id: gpu.id ?? null,
      index: typeof gpu.index === "number" ? gpu.index : null,
      name: gpu.name,
      vramMb: gpu.vramMb,
      vramSource: gpu.vramSource,
      memUsedMb: gpu.memUsedMb
    }))
  };
}
function pressureOf(content) {
  const rows = content.dies.filter((die) => typeof die.memUsedMb === "number" && typeof die.vramMb === "number" && (die.vramMb ?? 0) > 0);
  if (!rows.length) return null;
  const worst = rows.reduce((a, b) => (b.memUsedMb ?? 0) / (b.vramMb ?? 1) > (a.memUsedMb ?? 0) / (a.vramMb ?? 1) ? b : a);
  const usedMb = Math.round(worst.memUsedMb ?? 0);
  const vramMb = Math.round(worst.vramMb ?? 0);
  return { usedPct: Math.round(usedMb / vramMb * 1e3) / 10, usedMb, vramMb, freeMb: Math.max(0, vramMb - usedMb), die: worst.name ?? null };
}
async function defaultSend(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`state answered ${res.status}: ${text.slice(0, 200)}`);
  }
}
function createGpuPublisher(options) {
  const owner = options.owner ?? "resource-manager";
  const everyMs = options.everyMs ?? 6e4;
  const send = options.send ?? defaultSend;
  const log = options.log ?? ((line) => console.log(line));
  const ref = refOf(options.ref);
  const name = `node.${ref}.gpus`;
  const eventsUrl = String(options.eventsUrl ?? process.env.RM_EVENTS ?? "http://127.0.0.1:8126").replace(/\/+$/, "");
  const highPct = Number.isFinite(options.highPct) ? options.highPct : Number(process.env.RM_GPU_HIGH ?? 85);
  const clearPct = Number.isFinite(options.clearPct) ? options.clearPct : Number(process.env.RM_GPU_CLEAR ?? 75);
  const fire = options.emit ?? ((event, payload) => {
    if (!eventsUrl || typeof fetch !== "function") return;
    void fetch(`${eventsUrl}/api/events/trigger`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: event, payload, source: "process" }),
      signal: AbortSignal.timeout(3e3)
    }).catch(() => void 0);
  });
  const forced = Boolean(options.emit);
  let high = false;
  let timer = null;
  let healthy = false;
  let failing = false;
  function declareEvents() {
    if (!eventsUrl || forced || typeof fetch !== "function") return;
    for (const ev of [
      { name: "gpu.pressure.high", description: "VRAM on this node crossed the high threshold (usedPct, freeMb)" },
      { name: "gpu.pressure.cleared", description: "VRAM fell back below the clear threshold, so the card has room again" }
    ]) {
      void fetch(`${eventsUrl}/api/events/declare`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ev),
        signal: AbortSignal.timeout(3e3)
      }).catch(() => void 0);
    }
  }
  async function publishOnce() {
    if (!options.stateUrl) return false;
    try {
      const reads = await options.reads();
      const content = gpuContent(reads, ref, options.declared ?? null);
      await send(`${options.stateUrl.replace(/\/+$/, "")}/api/state/register`, { name, content, owner });
      if (failing) {
        failing = false;
        log(`[gpus] ${name} publishing again \u2014 ${content.count} device(s), ${content.totalMb} MB`);
      }
      healthy = true;
      const pressure = pressureOf(content);
      if (pressure) {
        if (!high && pressure.usedPct >= highPct) {
          high = true;
          log(`[gpus] pressure HIGH \u2014 ${pressure.usedMb}/${pressure.vramMb} MB (${pressure.usedPct}%) on ${pressure.die ?? ref}, ${pressure.freeMb} MB free`);
          fire("gpu.pressure.high", { ref, ...pressure, threshold: highPct });
        } else if (high && pressure.usedPct <= clearPct) {
          high = false;
          log(`[gpus] pressure CLEARED \u2014 ${pressure.usedMb}/${pressure.vramMb} MB (${pressure.usedPct}%), ${pressure.freeMb} MB free`);
          fire("gpu.pressure.cleared", { ref, ...pressure, threshold: clearPct });
        }
      }
      return true;
    } catch (err) {
      healthy = false;
      if (!failing) {
        failing = true;
        log(`[gpus] ${name} NOT published \u2014 ${err instanceof Error ? err.message : String(err)} (reads are unaffected)`);
      }
      throw err;
    }
  }
  return {
    name,
    publishOnce,
    start() {
      if (timer) return;
      declareEvents();
      if (!options.stateUrl) {
        log("[gpus] no state URL configured \u2014 the register reads, but publishes no node.<ref>.gpus branch");
        return;
      }
      void publishOnce().catch(() => void 0);
      timer = setInterval(() => void publishOnce().catch(() => void 0), everyMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    healthy: () => healthy
  };
}
async function runTests() {
  const results = [];
  const ok = (label, cond, extra = "") => {
    console.assert(cond, `FAIL ${label}${extra ? " :: " + extra : ""}`);
    results.push(`${cond ? "pass" : "FAIL"} ${label}`);
  };
  const reads = {
    collectedAt: "now",
    node: "box",
    platform: "win32",
    cpu: { model: "x", cores: 8, loadPct: 1 },
    ram: { totalMb: 32e3, freeMb: 2e4 },
    gpus: [
      { id: "00000000:03:00.0", index: 0, name: "Tesla M10", vramMb: 8192, vramSource: "nvidia-smi", memUsedMb: 0 },
      { id: "00000000:04:00.0", index: 1, name: "Tesla M10", vramMb: 8192, vramSource: "nvidia-smi", memUsedMb: 0 },
      { id: "00000000:05:00.0", index: 2, name: "Tesla M10", vramMb: 8192, vramSource: "nvidia-smi", memUsedMb: 0 },
      { id: "00000000:06:00.0", index: 3, name: "Tesla M10", vramMb: 8192, vramSource: "nvidia-smi", memUsedMb: 0 },
      { id: "wmi:1", index: 1, name: "AMD Radeon RX 6800", vramMb: 16384, vramSource: "registry", memUsedMb: null }
    ],
    gpuTotal: { count: 5, totalMb: 49152, known: 5 },
    gpusObserved: [],
    disks: [],
    shares: [],
    notes: []
  };
  const content = gpuContent(reads, refOf("123"), "Radeon RX 6800, 16 GB", Date.parse("2026-12-04T00:00:00Z"));
  ok("publish: the content carries the summed truth", content.count === 5 && content.totalMb === 49152 && content.known === 5 && content.at === "2026-12-04T00:00:00.000Z");
  ok("publish: every die keeps its own id", content.dies.length === 5 && new Set(content.dies.map((d) => d.id)).size === 5);
  ok("publish: the declaration rides beside the measurement", content.declared === "Radeon RX 6800, 16 GB" && content.source === "resource-manager");
  ok("publish: the ref is State-safe", refOf(" 123 ") === "123" && refOf("") === "node" && refOf("D4-C7") === "d4-c7");
  const partial = gpuContent({ ...reads, gpuTotal: void 0, gpus: [{ name: "mystery", vramMb: null, vramSource: "unknown", memUsedMb: null }] }, "x");
  ok("publish: an unknown card is counted, not summed", partial.count === 1 && partial.totalMb === 0 && partial.known === 0);
  const press = gpuContent({ ...reads, gpuTotal: { count: 1, totalMb: 16e3, known: 1 }, gpus: [{ id: "p", index: 0, name: "RX", vramMb: 16e3, vramSource: "registry", memUsedMb: 14e3 }] }, "123");
  const pressure = pressureOf(press);
  ok("pressure: used over total becomes a percentage and a free figure", pressure?.usedPct === 87.5 && pressure?.freeMb === 2e3 && pressure?.die === "RX");
  const noUsed = gpuContent({ ...reads, gpus: [{ id: "q", index: 0, name: "RX", vramMb: 16e3, vramSource: "registry", memUsedMb: null }] }, "123");
  ok("pressure: no used figure is null, never 0%", pressureOf(noUsed) === null);
  const http = await import("node:http");
  const got = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => raw += chunk);
    req.on("end", () => {
      got.push({ url: req.url ?? "", body: JSON.parse(raw || "{}") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const publisher = createGpuPublisher({ stateUrl: `http://127.0.0.1:${port}`, ref: "123", reads: async () => reads, declared: "Radeon RX 6800, 16 GB", log: () => void 0 });
  const landed = await publisher.publishOnce();
  ok("publish: one registration reaches the state door", landed === true && got.length === 1 && got[0].url === "/api/state/register");
  ok("publish: the branch is named node.<ref>.gpus", got[0]?.body?.name === "node.123.gpus" && got[0]?.body?.content?.count === 5);
  ok("publish: the owner is declared, so a foreign write is refused", got[0]?.body?.owner === "resource-manager" && publisher.healthy() === true);
  const off = createGpuPublisher({ stateUrl: "", ref: "123", reads: async () => reads, log: () => void 0 });
  ok("publish: no state URL publishes nothing and throws nothing", await off.publishOnce() === false);
  const dead = createGpuPublisher({ stateUrl: `http://127.0.0.1:${port}`, ref: "123", reads: async () => reads, log: () => void 0, send: async () => {
    throw new Error("state down");
  } });
  let threw = false;
  try {
    await dead.publishOnce();
  } catch {
    threw = true;
  }
  ok("publish: a dead state is reported, not swallowed", threw === true && dead.healthy() === false);
  await new Promise((resolve) => server.close(() => resolve()));
  const failed = results.filter((r) => r.startsWith("FAIL"));
  console.log(`[gpuPublisher] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join("\n"));
}
export {
  createGpuPublisher,
  gpuContent,
  pressureOf,
  refOf,
  runTests
};
//# sourceMappingURL=gpuPublisher.js.map

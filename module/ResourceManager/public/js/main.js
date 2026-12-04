import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createBookingStore } from "./bookingStore.js";
import { collectReads, loadShareList } from "./resourceRead.js";
import { startApiServer } from "./apiServer.js";
import { createGpuPublisher, refOf } from "./gpuPublisher.js";
import { startInventoryLoop, publishState } from "./inventory.js";
import { createBaseline } from "./baseline.js";
const DEFAULTS = {
  port: 8129,
  host: "127.0.0.1",
  token: null,
  dataDir: "./data",
  sharesFile: "",
  stateUrl: "http://127.0.0.1:8127",
  nodeFile: "../Menu/data/node.json",
  intervalMs: 3e4,
  quiet: false
};
function parseArgs(argv, env = process.env) {
  const options = { ...DEFAULTS };
  const envPort = Number.parseInt((env.RM_PORT ?? "").trim(), 10);
  if (Number.isFinite(envPort) && envPort > 0) options.port = envPort;
  options.host = (env.RM_HOST ?? "").trim() || options.host;
  options.token = (env.RM_TOKEN ?? "").trim() || null;
  options.dataDir = (env.RM_DATA ?? "").trim() || options.dataDir;
  options.sharesFile = (env.RM_SHARES ?? "").trim() || options.sharesFile;
  if (env.RM_STATE !== void 0) options.stateUrl = (env.RM_STATE ?? "").trim();
  options.nodeFile = (env.RM_NODE ?? "").trim() || options.nodeFile;
  const envInterval = Number.parseInt((env.RM_INTERVAL_MS ?? "").trim(), 10);
  if (Number.isFinite(envInterval) && envInterval >= 1e3) options.intervalMs = envInterval;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => String(argv[i + 1] ?? "");
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--port") {
      const port = Number.parseInt(next(), 10);
      if (Number.isFinite(port) && port >= 0) options.port = port;
      i++;
    } else if (arg === "--host") {
      options.host = next().trim() || options.host;
      i++;
    } else if (arg === "--token") {
      options.token = next().trim() || null;
      i++;
    } else if (arg === "--data") {
      options.dataDir = next().trim() || options.dataDir;
      i++;
    } else if (arg === "--shares") {
      options.sharesFile = next().trim() || options.sharesFile;
      i++;
    } else if (arg === "--state") {
      options.stateUrl = next().trim();
      i++;
    } else if (arg === "--node") {
      options.nodeFile = next().trim() || options.nodeFile;
      i++;
    } else if (arg === "--interval") {
      const ms = Number.parseInt(next(), 10);
      if (Number.isFinite(ms) && ms >= 1e3) options.intervalMs = ms;
      i++;
    } else if (arg === "--quiet" || arg === "-q") options.quiet = true;
  }
  return { options, help };
}
function printHelp() {
  console.log(
    [
      "resource-manager \u2014 the register of this node (reads resources; keeps bookings; never locks, never enforces)",
      "",
      "Usage: node public/js/main.js [flags]",
      "",
      "  --port <n>     port to serve on              (default 8129, env RM_PORT)",
      "  --host <ip>    interface to bind             (default 127.0.0.1, env RM_HOST)",
      "  --data <path>  folder holding bookings.json  (default ./data, env RM_DATA)",
      "  --shares <f>   declared shared folders file  (default <data>/shares.json, env RM_SHARES)",
      "  --state <url>  State to publish node.<ref>.gpus to (default http://127.0.0.1:8127, env RM_STATE;",
      "                 an empty value means read only \u2014 the register still answers /api/resources)",
      "  --node <f>     instance layer: this box's ref + declared gpu (default ../Menu/data/node.json, env RM_NODE)",
      "  --interval <ms> inventory/anomaly cadence       (default 30000, env RM_INTERVAL_MS)",
      "  --token <s>    shared token for /api/* and /mcp (env RM_TOKEN)",
      "  --quiet        no banner",
      "  --help         this text",
      "",
      "Doors:  / (the page) \xB7 /health \xB7 GET /api/resources \xB7 POST /api/resources/refresh \xB7",
      "        GET /api/bookings[/:id] \xB7 POST /api/book \xB7 POST /api/bookings/:id/pop \xB7 /clear \xB7",
      "        /mcp (rm_resources \xB7 rm_book \xB7 rm_bookings \xB7 rm_pop \xB7 rm_clear)"
    ].join("\n")
  );
}
function loadInstance(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      ref: refOf(parsed.ref ?? process.env.HYDRA_REF ?? os.hostname()),
      declared: typeof parsed.gpu === "string" && parsed.gpu.trim() ? parsed.gpu.trim() : null
    };
  } catch {
    return { ref: refOf(process.env.HYDRA_REF ?? os.hostname()), declared: null };
  }
}
async function startResourceManager(overrides = {}) {
  const options = { ...DEFAULTS, ...overrides };
  const dataDir = path.resolve(options.dataDir);
  const sharesFile = path.resolve(options.sharesFile || path.join(dataDir, "shares.json"));
  const shares = loadShareList(sharesFile);
  const collect = { shares };
  const reads = () => collectReads(collect);
  const refreshReads = () => collectReads({ ...collect, force: true });
  const store = createBookingStore({ dataDir, reads });
  const instance = loadInstance(path.resolve(options.nodeFile));
  const baseline = createBaseline({ file: path.join(dataDir, "baseline.json"), ref: instance.ref, quiet: options.quiet });
  const loop = startInventoryLoop({
    ref: instance.ref,
    stateUrl: options.stateUrl,
    intervalMs: options.intervalMs,
    root: path.resolve("..", ".."),
    quiet: options.quiet,
    onSample: async (sample) => {
      const verdict = baseline.evaluate(sample.inv);
      baseline.record(sample.inv, { skipUnusual: verdict.unusual });
      if (!options.stateUrl) return;
      await publishState({
        stateUrl: options.stateUrl,
        name: `node.${instance.ref}.unusual`,
        content: verdict.unusual ? { ...verdict, source: "ResourceManager", learnedFrom: baseline.summarize().metrics } : { at: verdict.at, unusual: false, learning: verdict.learning, findings: [], source: "ResourceManager" }
      });
      await publishState({ stateUrl: options.stateUrl, name: `node.${instance.ref}.baseline`, content: baseline.summarize() });
    }
  });
  const api = await startApiServer({
    store,
    reads,
    refreshReads,
    port: options.port,
    host: options.host,
    token: options.token,
    publicDir: path.join(process.cwd(), "public"),
    inventory: () => loop.last() ? { inventory: loop.last().inv } : null,
    baseline: () => baseline.summarize(),
    redefine: (body) => baseline.redefine(body ?? {}),
    resetBaseline: () => baseline.reset(),
    apis: () => loop.last() ? { apis: loop.last().apis } : null,
    refreshInventory: async () => {
      await loop.now();
      const latest = loop.last();
      return latest ? { inventory: latest.inv, apis: latest.apis } : {};
    }
  });
  const publisher = createGpuPublisher({
    stateUrl: options.stateUrl,
    ref: instance.ref,
    declared: instance.declared,
    reads
  });
  publisher.start();
  if (!options.quiet) {
    console.log(`resource-manager \u2014 the register \xB7 http://${api.url.replace(/^http:\/\//, "")}`);
    console.log(`  register  ${store.dataFile} \u2014 ${store.active().length} active booking(s)`);
    console.log(`  gpus      ${publisher.name} \u2192 ${options.stateUrl || "(no state \u2014 read only)"} \xB7 declared: ${instance.declared ?? "(none in node.json)"}`);
    console.log(`  shares    ${sharesFile}${shares.length ? ` \u2014 ${shares.length} declared` : " \u2014 none declared (create it to list Hydra shared folders)"}`);
    console.log("  page      /        \u2014 the machine, the register, the book form");
    console.log("  api       GET /api/resources \xB7 POST /api/book \xB7 POST /api/bookings/:id/pop|clear \xB7 GET /api/bookings");
    console.log(`  live      GET /api/inventory \xB7 GET /api/apis  \u2014 published to ${options.stateUrl || "(no state)"} as node.${instance.ref}.inventory / .apis`);
    console.log(`  unusual   GET /api/baseline \xB7 POST /api/baseline/accept|band|reset  \u2014 published as node.${instance.ref}.unusual / .baseline`);
    console.log("  agent     POST /mcp \u2014 rm_resources \xB7 rm_book \xB7 rm_bookings \xB7 rm_pop \xB7 rm_clear");
    console.log("  note      it never locks and never enforces \u2014 it only won't allow double booking (voluntary all the way)");
  }
  return {
    store,
    api,
    options,
    publisher,
    stop: async () => {
      loop.stop();
      baseline.stop();
      publisher.stop();
      await api.stop();
    }
  };
}
async function main() {
  const { options, help } = parseArgs(process.argv.slice(2));
  if (help) {
    printHelp();
    return;
  }
  const running = await startResourceManager(options);
  const shutdown = async () => {
    await running.stop();
    setTimeout(() => process.exit(0), 2e3).unref();
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
const isDirect = (() => {
  try {
    const entry = process.argv[1];
    return Boolean(entry) && import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
})();
if (isDirect) void main();
async function runTests() {
  const fs2 = fs;
  const os2 = os;
  const results = [];
  const ok = (label, cond, extra = "") => {
    console.assert(cond, `FAIL ${label}${extra ? " :: " + extra : ""}`);
    results.push(`${cond ? "pass" : "FAIL"} ${label}`);
  };
  const plain = parseArgs([]);
  ok("defaults: port 8129 \xB7 ./data \xB7 localhost", plain.options.port === 8129 && plain.options.dataDir === "./data" && plain.options.host === "127.0.0.1" && plain.options.token === null);
  const flagged = parseArgs(["--port", "9001", "--data", "C:/tmp/rm", "--token", "sek", "--quiet"]);
  ok("flags carry", flagged.options.port === 9001 && flagged.options.dataDir === "C:/tmp/rm" && flagged.options.token === "sek" && flagged.options.quiet === true);
  const fromEnv = parseArgs([], { RM_PORT: "9100", RM_DATA: "C:/e", RM_TOKEN: "envtok" });
  ok("environment carries", fromEnv.options.port === 9100 && fromEnv.options.dataDir === "C:/e" && fromEnv.options.token === "envtok");
  const override = parseArgs(["--port", "9200"], { RM_PORT: "9100" });
  ok("a flag beats the environment", override.options.port === 9200);
  const junk = parseArgs(["--port", "abc", "--nope"], {});
  ok("junk falls back to defaults", junk.options.port === 8129 && junk.help === false);
  const help = parseArgs(["--help"]);
  ok("--help is recognized", help.help === true);
  const dir = fs2.mkdtempSync(path.join(os2.tmpdir(), "rm-main-"));
  const running = await startResourceManager({ port: 0, dataDir: dir, quiet: true, stateUrl: "" });
  const health = await (await fetch(running.api.url + "/health")).json();
  ok("startResourceManager boots for real", health.ok === true && health.module === "resource-manager", JSON.stringify(health));
  ok("the boot prints where its register lives", running.store.dataFile.startsWith(dir));
  await running.stop();
  let closed = false;
  try {
    await fetch(running.api.url + "/health");
  } catch {
    closed = true;
  }
  ok("stop closes the door", closed);
  const failed = results.filter((r) => r.startsWith("FAIL"));
  console.log(`[main] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join("\n"));
}
export {
  DEFAULTS,
  loadInstance,
  parseArgs,
  printHelp,
  runTests,
  startResourceManager
};
//# sourceMappingURL=main.js.map

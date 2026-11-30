import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
function toPersisted(entry) {
  const o = entry.options ?? {};
  const options = {};
  if (o.serving && Object.keys(o.serving).length) options.serving = { ...o.serving };
  if (typeof o.tier === "string") options.tier = o.tier;
  if (typeof o.parent === "string") options.parent = o.parent;
  if (typeof o.owner === "string") options.owner = o.owner;
  return { path: entry.path, content: entry.content, options, registeredAt: entry.registeredAt, updatedAt: entry.updatedAt };
}
function readBoard(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch {
    return null;
  }
}
function replayBoard(state, board) {
  let restored = 0;
  const refused = [];
  for (const entry of board.entries) {
    try {
      state.register(entry.path, entry.content, {
        owner: entry.options?.owner ?? "unknown",
        takeover: true,
        serving: entry.options?.serving,
        tier: entry.options?.tier,
        parent: entry.options?.parent
      });
      restored += 1;
    } catch (e) {
      refused.push(`${entry.path}: ${String(e.message || e)}`);
    }
  }
  return { restored, refused };
}
function writeBoard(file, state, by = "state") {
  const board = {
    at: (/* @__PURE__ */ new Date()).toISOString(),
    by,
    entries: state.snapshot().map(toPersisted)
  };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(board, null, 1), "utf8");
  renameSync(tmp, file);
  return { at: board.at, count: board.entries.length };
}
function attachPersistence(state, options) {
  const file = options.file;
  const everyMs = Math.max(50, options.everyMs ?? 250);
  const by = options.by ?? "state";
  let restored = 0;
  if (options.replay) {
    const board = readBoard(file);
    if (board) restored = replayBoard(state, board).restored;
  }
  let timer = null;
  let lastWrite = null;
  let stopped = false;
  const write = () => {
    timer = null;
    try {
      const w = writeBoard(file, state, by);
      lastWrite = w.at;
    } catch {
    }
  };
  const schedule = () => {
    if (stopped || timer) return;
    timer = setTimeout(write, everyMs);
    timer.unref?.();
  };
  const off = state.on(() => schedule());
  return {
    file,
    restored,
    get lastWrite() {
      return lastWrite;
    },
    /* A manual flush means NOW — the debounce is a courtesy to bursts, not a condition for writing. */
    flush: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!stopped) write();
    },
    /* Stop writes the tail first, then closes the door: the last change before a shutdown is the one a cold start needs. */
    stop: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!stopped) write();
      stopped = true;
      off();
    }
  };
}
async function runTests() {
  const ok = (label, condition) => console.assert(condition, label);
  const { createStateRegistry } = await import("./stateRegistry.js");
  const { mkdtempSync, readFileSync: read } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "state-persist-"));
  const file = join(dir, "state.json");
  const a = createStateRegistry();
  const p = attachPersistence(a, { file, everyMs: 50 });
  a.register("node.abc", { ref: "abc" }, { owner: "state" });
  a.register("node.abc.scheduler", { active: { service: "llama-chat" } }, { owner: "scheduler", parent: "node.abc" });
  a.register("node.abc.services", { ready: 23 }, { owner: "services", parent: "node.abc", serving: { ready: "delta" } });
  ok("the writer starts with nothing restored", p.restored === 0);
  p.flush();
  const board = readBoard(file);
  ok("the file holds the board", board !== null && board.entries.length === 3);
  ok("the file keeps the owner", board.entries.some((e2) => e2.path === "node.abc.scheduler" && e2.options.owner === "scheduler"));
  ok("the file keeps the serving flags", board.entries.some((e2) => e2.path === "node.abc.services" && e2.options.serving?.ready === "delta"));
  ok("the file keeps the parent link", board.entries.some((e2) => e2.path === "node.abc.services" && e2.options.parent === "node.abc"));
  ok("the file is real JSON with a stamp", typeof JSON.parse(read(file, "utf8")).at === "string");
  const b = createStateRegistry();
  const fnFile = join(dir, "behaviour.json");
  b.register("node.abc.live", { x: 1 }, { owner: "live", alive: () => true });
  attachPersistence(b, { file: fnFile, everyMs: 50 }).flush();
  const withFn = readBoard(fnFile);
  const liveEntry = withFn.entries.find((e2) => e2.path === "node.abc.live");
  ok("an entry with behaviour still persists its content", liveEntry?.content !== void 0);
  ok("behaviour is not invented on replay", !("alive" in (liveEntry?.options ?? {})));
  const c = createStateRegistry();
  const r = attachPersistence(c, { file, replay: true });
  ok("replay reports what came back", r.restored === 3);
  const pulled = await c.pull("node.abc.services");
  ok("a replayed entry answers a pull", pulled.ok === true && pulled.content.ready === 23);
  ok("a replayed entry keeps its serving flags", c.discover("node.abc.services").entries[0]?.serving?.ready === "delta");
  c.register("node.abc.scheduler", { active: null }, { owner: "scheduler" });
  ok("the recorded owner may write again after replay", (await c.pull("node.abc.scheduler")).ok === true);
  let refused = false;
  try {
    c.register("node.abc.scheduler", { hijacked: true }, { owner: "someone-else" });
  } catch {
    refused = true;
  }
  ok("a different owner is still refused after replay", refused);
  const d = createStateRegistry();
  const empty = attachPersistence(d, { file: join(dir, "never-written.json"), replay: true });
  ok("no file replays as nothing", empty.restored === 0);
  const e = createStateRegistry();
  const q = attachPersistence(e, { file: join(dir, "last.json"), everyMs: 5e3 });
  e.register("node.zzz", { ref: "zzz" }, { owner: "state" });
  q.stop();
  ok("stop flushes the tail", existsSync(join(dir, "last.json")) && readBoard(join(dir, "last.json"))?.entries.length === 1);
}
export {
  attachPersistence,
  readBoard,
  replayBoard,
  runTests,
  toPersisted,
  writeBoard
};
//# sourceMappingURL=persistence.js.map

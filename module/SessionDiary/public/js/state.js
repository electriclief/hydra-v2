import fs from "node:fs";
import { readLinks } from "./links.js";
const STATE_PATH = "node_state.session_diary.index";
let lastPublished = null;
function stateStatus() {
  return { path: STATE_PATH, publishing: lastPublished !== null, last: lastPublished };
}
function readIndex(indexFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    return Array.isArray(parsed.rows) ? parsed.rows : [];
  } catch {
    return [];
  }
}
function startStatePublisher(options) {
  const stateUrl = options.stateUrl.replace(/\/+$/, "");
  const intervalMs = options.intervalMs ?? 3e4;
  const log = options.onLog ?? ((line) => process.stdout.write(line + "\n"));
  let failures = 0;
  async function publishNow() {
    let content;
    try {
      const rows = readIndex(options.indexFile);
      const links = readLinks(options.dataDir);
      const newest = rows.slice(0, 5).map((row) => ({
        ref: row.ref,
        title: String(row.title ?? "").slice(0, 90),
        startedAt: row.startedAt,
        hasDiary: Boolean(row.hasDiary)
      }));
      const last = links.length > 0 ? links[links.length - 1] : null;
      content = {
        ref: options.ref,
        sessions: rows.length,
        withDiary: rows.filter((row) => row.hasDiary).length,
        archived: rows.filter((row) => row.archived).length,
        newest,
        links: links.length,
        lastLink: last ? { at: last.at, sessionId: last.sessionId, refs: last.refs } : null,
        at: (/* @__PURE__ */ new Date()).toISOString(),
        by: "session_diary"
      };
    } catch (error) {
      failures += 1;
      if (failures === 1) log(`[sessiondiary] state snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    try {
      const res = await fetch(`${stateUrl}/api/state/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: STATE_PATH, content, owner: "session_diary", takeover: true }),
        signal: AbortSignal.timeout(8e3)
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
      lastPublished = content;
      failures = 0;
      return true;
    } catch (error) {
      failures += 1;
      const why = error instanceof Error ? error.message : String(error);
      if (failures === 1) log(`[sessiondiary] state branch ${STATE_PATH} NOT published (${stateUrl}): ${why}`);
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

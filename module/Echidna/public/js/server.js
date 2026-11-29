import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ask, askStream } from "./agent.js";
import { loadRig } from "./rig.js";
import { ThreadStore, turnId } from "./thread.js";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm"
};
function sendJson(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.length > 1e6) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}
function readEasy(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return { easy: raw && typeof raw === "object" ? raw : {}, error: null };
  } catch (error) {
    const message = error.message;
    if (/ENOENT/.test(message)) return { easy: {}, error: null };
    return { easy: {}, error: `easy.json is not readable: ${message}` };
  }
}
function createServer(options) {
  const thread = new ThreadStore(options.dataDir);
  const easyFile = path.join(options.dataDir, "easy.json");
  const sessionFile = path.join(options.dataDir, "agent.json");
  let busy = false;
  const readSession = () => {
    try {
      const j = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
      return j.session ?? null;
    } catch {
      return null;
    }
  };
  const writeSession = (id) => {
    if (!id) return;
    try {
      fs.writeFileSync(sessionFile, JSON.stringify({ session: id, at: (/* @__PURE__ */ new Date()).toISOString() }, null, 2));
    } catch {
    }
  };
  const ttsFile = path.join(options.dataDir, "tts.json");
  const readTts = () => {
    try {
      const raw = JSON.parse(fs.readFileSync(ttsFile, "utf8"));
      return { enabled: raw.enabled !== false, url: raw.url || options.ttsUrl };
    } catch {
      fs.writeFileSync(ttsFile, JSON.stringify({ enabled: true, url: options.ttsUrl }, null, 2));
      return { enabled: true, url: options.ttsUrl };
    }
  };
  const monitorFile = path.join(options.dataDir, "monitor.json");
  let monitor = { stack: [], index: -1 };
  try {
    const raw = JSON.parse(fs.readFileSync(monitorFile, "utf8"));
    if (Array.isArray(raw.stack) && raw.stack.length) {
      monitor = { stack: raw.stack, index: Math.min(Math.max(0, raw.index ?? raw.stack.length - 1), raw.stack.length - 1) };
    }
  } catch {
  }
  const saveMonitor = () => {
    try {
      fs.writeFileSync(monitorFile, JSON.stringify(monitor, null, 2));
    } catch {
    }
  };
  const monitorCard = () => monitor.index >= 0 && monitor.stack[monitor.index] || monitor.stack[monitor.stack.length - 1] || null;
  const pushCard = (card) => {
    monitor.stack = monitor.stack.slice(0, monitor.index + 1);
    monitor.stack.push(card);
    if (monitor.stack.length > 40) monitor.stack.shift();
    monitor.index = monitor.stack.length - 1;
    saveMonitor();
  };

  /** How much of her window is she holding? Published, so a beat can act on it instead of guessing. */
  const publishSession = async (facts) => {
    if (options.readOnly || !options.stateUrl || !options.nodeRef) return;
    try {
      await fetch(`${options.stateUrl.replace(/\/$/, "")}/api/state/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `node.${options.nodeRef}.session`, content: { ...facts, at: (/* @__PURE__ */ new Date()).toISOString() } }),
        signal: AbortSignal.timeout(2000)
      });
    } catch { /* a session fact that cannot be published must never break the answer someone is waiting for */ }
  };

  const publish = async () => {
    if (options.readOnly) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      await fetch(`${options.stateUrl.replace(/\/$/, "")}/api/state/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: `node.${options.nodeRef}.echidna`,
          owner: "echidna",
          content: {
            at: (/* @__PURE__ */ new Date()).toISOString(),
            host: options.nodeRef,
            owner: "echidna",
            monitor: { card: monitorCard(), index: monitor.index, total: monitor.stack.length },
            thread: thread.read(60)
          }
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
    } catch {
    }
  };
  void publish();
  /* State boots blank, so a publisher that only writes on CHANGE disappears with a State restart and the board
     reads as an empty conversation. The board republishes what it already holds every 60 s — the same heartbeat
     ProcessWrapper keeps for pm.*, for the same reason. It is unref'd so it never holds the door open. */
  setInterval(() => { void publish(); }, 60e3).unref?.();
  return http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      const method = (req.method ?? "GET").toUpperCase();
      const p = url.pathname;
      if (p === "/health") {
        sendJson(res, 200, {
          ok: true,
          door: "echidna",
          agent: options.agent.bin,
          session: readSession(),
          busy
        });
        return;
      }
      if (p === "/api/state" && method === "GET") {
        const { easy, error } = readEasy(easyFile);
        const rig = loadRig(options.rigDir);
        const characters = Object.keys(rig.characters).length ? { source: options.rigDir, error: rig.error, characters: rig.characters } : null;
        sendJson(res, 200, {
          tts: readTts(),
          characters,
          monitor: { card: monitorCard(), index: monitor.index, total: monitor.stack.length },
          thread: thread.read(),
          easy,
          easyError: error,
          busy,
          agent: {
            bin: options.agent.bin,
            session: readSession(),
            // honesty over optimism: the pane shows the binary it will run, so a missing one is visible before asking
            present: fs.existsSync(options.agent.bin),
            timeoutMs: options.agent.timeoutMs
          }
        });
        return;
      }
      if (p === "/api/conversation" && method === "GET") {
        const host = (url.searchParams.get("host") || options.nodeRef).toLowerCase();
        if (host === String(options.nodeRef).toLowerCase()) {
          sendJson(res, 200, {
            ok: true,
            host,
            viewer: false,
            monitor: { card: monitorCard(), index: monitor.index, total: monitor.stack.length },
            thread: thread.read(120),
            agent: { present: fs.existsSync(options.agent.bin), busy }
          });
          return;
        }
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4e3);
          const remote = await fetch(`${options.mirrorUrl.replace(/\/$/, "")}/api/node/${encodeURIComponent(host)}`, {
            signal: controller.signal
          });
          clearTimeout(timer);
          const body = await remote.json().catch(() => ({}));
          const conv = body.node?.conversation ?? body.conversation;
          if (!conv) {
            sendJson(res, 404, { ok: false, error: `node ${host} is not publishing a conversation`, host });
            return;
          }
          const mon = conv.monitor ?? {};
          sendJson(res, 200, {
            ok: true,
            host,
            viewer: true,
            monitor: mon,
            thread: Array.isArray(conv.thread) ? conv.thread : [],
            agent: { present: false, busy: false },
            publishedAt: conv.at ?? null
          });
          return;
        } catch (error) {
          sendJson(res, 502, { ok: false, error: `could not read ${host}'s conversation: ${error.message}`, host });
          return;
        }
      }
      const motherBrief = async () => {
        const lines = [
          "You are Echidna, Mother of Hydra: a plugin on this operator's home LAN, not a dependency of it.",
          "You narrate and judge. You do not execute: doors, the Process Manager and the Scheduler do the work, and",
          "every action you suggest becomes a visible entry with a receipt. One Echidna per LAN. Zero security inside",
          "the LAN is a choice, not an oversight - never pretend otherwise."
        ];
        try {
          const monitorPath = path.join(options.dataDir, "monitor.json");
          const monitor2 = JSON.parse(fs.readFileSync(monitorPath, "utf8"));
          const stack = Array.isArray(monitor2.stack) ? monitor2.stack : Array.isArray(monitor2.cards) ? monitor2.cards : [];
          const card = monitor2.card ?? monitor2.lastCard ?? stack[stack.length - 1];
          if (card) {
            lines.push(`ON THE MONITOR RIGHT NOW: [${card.kind ?? "note"}] ${card.title ?? ""}${card.text ? ` - ${card.text}` : ""}`);
          } else {
            lines.push("ON THE MONITOR RIGHT NOW: nothing - the board is empty, which is a fact, not a blank.");
          }
        } catch {
          lines.push("ON THE MONITOR: unreadable (monitor.json missing) - say so rather than guessing what is on it.");
        }
        try {
          const tot = (process.env.ECHIDNA_TOT ?? "http://127.0.0.1:8135").replace(/\/$/, "");
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 1500);
          const res2 = await fetch(`${tot}/api/brief?limit=12`, { signal: controller.signal });
          clearTimeout(timer);
          if (res2.ok) {
            const brief = await res2.json();
            const bullets = brief.bullets ?? [];
            lines.push(`SHARED STATE (train of thought, ${bullets.length} shown): ` + bullets.map((b) => `${b.ref} ${b.state}: ${b.title}`).join(" | "));
          }
        } catch {
          lines.push("TRAIN OF THOUGHT: unreachable - if asked what is planned, say the DAG is not answering and name the address.");
        }
        lines.push("Answer the operator directly and briefly. If the answer lives in the DAG, the monitor, or a door, say where it lives rather than inventing detail.");
        return lines.join("\n");
      };
      if (p === "/api/billboard" && method === "GET") {
        const tot = (process.env.ECHIDNA_TOT ?? "http://127.0.0.1:8135").replace(/\/$/, "");
        const phoenix = (process.env.ECHIDNA_PHOENIX ?? "http://127.0.0.1:8146").replace(/\/$/, "");
        const cycle = (process.env.ECHIDNA_CYCLE ?? "http://127.0.0.1:8161").replace(/\/$/, "");
        const j = async (url2) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2e3);
          try {
            const r = await fetch(url2, { signal: controller.signal });
            clearTimeout(timer);
            return r.ok ? await r.json() : { ok: false, status: r.status };
          } catch (error) {
            clearTimeout(timer);
            return { ok: false, error: error.message };
          }
        };
        const [brief, health, desired, entries] = await Promise.all([
          j(`${tot}/api/brief`),
          j(`${phoenix}/health`),
          j(`${cycle}/health`),
          j(`${cycle}/entries`)
        ]);
        const pages = [];
        const bullets = Array.isArray(brief?.bullets) ? brief.bullets : [];
        const blocked = bullets.filter((b) => b.state === "blocked");
        const active = bullets.filter((b) => b.state === "active");
        const open = bullets.filter((b) => b.state === "open");
        pages.push({
          kind: "status",
          title: brief?.ok ? "where the work stands" : "the train of thought is not answering",
          lines: [
            brief?.ok ? `${bullets.length} open intentions \xB7 ${active.length} active \xB7 ${blocked.length} blocked` : `checked ${tot} \xB7 ${brief?.error ?? "no answer"}`,
            desired?.ok ? `upkeep: ${desired.desired} entries \xB7 ${(entries?.rows ?? []).filter((r) => r.drift && r.drift !== "in sync").length} drifting \xB7 ${health?.beats ?? "?"} beats` : `the phoenix cycle is not answering at ${cycle}`,
            ...(entries?.rows ?? []).slice(0, 2).map((r) => `${r.id} \u2014 ${r.drift ?? "engine only"} \xB7 last ${r.last?.outcome ?? "never run"}`)
          ],
          buttons: []
        });
        if (active.length) {
          pages.push({
            kind: "next",
            title: "the next thing",
            lines: active.slice(0, 3).map((b) => `${b.ref} \xB7 ${b.title}`),
            buttons: [{ label: "open the train of thought", action: { method: "GET", url: `${tot}/` } }]
          });
        }
        if (blocked.length || open.length) {
          pages.push({
            kind: "waiting",
            title: "waiting on you",
            lines: [...blocked, ...open].slice(0, 3).map((b) => `${b.state} \xB7 ${b.title}`),
            buttons: blocked.slice(0, 1).map((b) => ({
              label: `look at ${b.ref}`,
              action: { method: "GET", url: `${tot}/api/handoff/${b.ref}` }
            }))
          });
        }
        if (pages.length === 1) {
          pages.push({ kind: "idle", title: "nothing is waiting", lines: ["say what you want to do and it becomes a bullet here"], buttons: [] });
        }
        sendJson(res, 200, {
          ok: true,
          everyMs: Number(process.env.ECHIDNA_BILLBOARD_MS ?? 15e3),
          count: pages.length,
          pages
        });
        return;
      }
      if (p === "/api/brief" && method === "GET") {
        const tot = (process.env.ECHIDNA_TOT ?? "http://127.0.0.1:8135").replace(/\/$/, "");
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2500);
          const upstream = await fetch(`${tot}/api/brief`, { signal: controller.signal });
          clearTimeout(timer);
          const data = await upstream.json();
          sendJson(res, upstream.ok ? 200 : 502, {
            ok: upstream.ok,
            source: tot,
            count: data.count ?? 0,
            chars: data.chars ?? 0,
            text: data.text ?? "",
            bullets: data.bullets ?? []
          });
        } catch (error) {
          sendJson(res, 503, { ok: false, source: tot, error: `the train of thought is not answering at ${tot}`, detail: error.message });
        }
        return;
      }
      if (p === "/api/tts" && method === "GET") {
        const cfg = readTts();
        let reachable = false;
        let providers = null;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 1500);
          const res2 = await fetch(`${cfg.url.replace(/\/$/, "")}/health`, { signal: controller.signal });
          clearTimeout(timer);
          const body = await res2.json();
          reachable = res2.ok;
          providers = body.providers ?? null;
        } catch {
          reachable = false;
        }
        sendJson(res, 200, { tts: { ...cfg, reachable, providers } });
        return;
      }
      if (p === "/api/tts" && method === "POST") {
        let body;
        try {
          body = JSON.parse(await readBody(req) || "{}");
        } catch {
          sendJson(res, 400, { ok: false, error: "body must be JSON" });
          return;
        }
        const cfg = readTts();
        if (typeof body.enabled === "boolean") cfg.enabled = body.enabled;
        if (typeof body.url === "string" && body.url.trim()) cfg.url = body.url.trim();
        fs.writeFileSync(ttsFile, JSON.stringify(cfg, null, 2));
        sendJson(res, 200, { ok: true, tts: cfg });
        return;
      }
      if (p === "/api/speak" && method === "POST") {
        const cfg = readTts();
        if (!cfg.enabled) {
          sendJson(res, 409, { ok: false, error: "the voice is switched off" });
          return;
        }
        let body;
        try {
          body = JSON.parse(await readBody(req) || "{}");
        } catch {
          sendJson(res, 400, { ok: false, error: "body must be JSON" });
          return;
        }
        const text = String(body.text ?? "").trim();
        if (!text) {
          sendJson(res, 400, { ok: false, error: "nothing to say" });
          return;
        }
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6e4);
          const upstream = await fetch(`${cfg.url.replace(/\/$/, "")}/say`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text, character: body.character ? String(body.character) : void 0, voice: body.voice }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!upstream.ok) {
            const why = await upstream.json().catch(() => ({ error: `speech door answered ${upstream.status}` }));
            sendJson(res, 502, { ok: false, error: why.error ?? `speech door answered ${upstream.status}` });
            return;
          }
          const wav = Buffer.from(await upstream.arrayBuffer());
          res.writeHead(200, {
            "content-type": "audio/wav",
            "x-tts-provider": upstream.headers.get("x-tts-provider") ?? "unknown",
            "x-tts-voice": upstream.headers.get("x-tts-voice") ?? "",
            "cache-control": "no-store"
          });
          res.end(wav);
          return;
        } catch (error) {
          sendJson(res, 502, { ok: false, error: `no speech door reachable: ${error.message}` });
          return;
        }
      }
      if (p === "/api/monitor" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          monitor: { card: monitorCard(), index: monitor.index, total: monitor.stack.length },
          stack: monitor.stack
        });
        return;
      }
      if (p === "/api/monitor" && method === "POST") {
        let body;
        try {
          body = JSON.parse(await readBody(req) || "{}");
        } catch {
          sendJson(res, 400, { ok: false, error: "body must be JSON" });
          return;
        }
        const title = String(body.title ?? "").trim();
        const text = String(body.text ?? "").trim();
        if (!title && !text) {
          sendJson(res, 400, { ok: false, error: "a card needs a title or a text" });
          return;
        }
        const kind = ["question", "output", "goal", "note", "speaker"].includes(String(body.kind)) ? String(body.kind) : "note";
        let progress;
        const raw = body.progress;
        if (raw != null) {
          let done = NaN;
          let total = NaN;
          if (typeof raw === "number") {
            if (raw > 0 && raw <= 1) { done = raw; total = 1; }
            else if (raw > 1 && raw <= 100) { done = raw; total = 100; }
          } else if (raw && typeof raw === "object") {
            done = Number(raw.done);
            total = Number(raw.total);
          }
          if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
            progress = { done, total, pct: Math.max(0, Math.min(100, Math.round(done / total * 100))) };
          }
        }
        pushCard({
          kind,
          title,
          text,
          at: (/* @__PURE__ */ new Date()).toISOString(),
          ...progress ? { progress } : {},
          ...body.character ? { character: String(body.character) } : {},
          ...body.audio ? { audio: String(body.audio) } : {},
          ...Array.isArray(body.options) ? { options: body.options.map(String) } : {}
        });
        await publish();
        sendJson(res, 201, { ok: true, monitor: { card: monitorCard(), index: monitor.index, total: monitor.stack.length } });
        return;
      }
      if (p === "/api/monitor/back" && method === "POST") {
        if (monitor.index > 0) monitor.index -= 1;
        saveMonitor();
        await publish();
        sendJson(res, 200, { ok: true, monitor: { card: monitorCard(), index: monitor.index, total: monitor.stack.length } });
        return;
      }
      if (p === "/api/note" && method === "POST") {
        let body;
        try {
          body = JSON.parse(await readBody(req) || "{}");
        } catch {
          sendJson(res, 400, { ok: false, error: "body must be JSON" });
          return;
        }
        const from = String(body.from ?? "a door").slice(0, 40);
        const subject = String(body.subject ?? "").trim();
        const text = String(body.text ?? "").trim();
        const severity = String(body.severity ?? "note");
        if (!text && !subject) {
          sendJson(res, 400, { ok: false, error: "a note needs text" });
          return;
        }
        const mark = severity === "alert" ? "ALERT " : severity === "warn" ? "warn  " : "";
        const line = [mark + from, subject, text].filter(Boolean).join(" \xB7 ");
        const turn = thread.append({ id: turnId("n"), at: (/* @__PURE__ */ new Date()).toISOString(), role: "note", text: line });
        sendJson(res, 201, { ok: true, turn });
        return;
      }
      if (p === "/api/say/stream" && method === "POST") {
        let streamText = "";
        try {
          const body = JSON.parse(await readBody(req) || "{}");
          streamText = String(body.text ?? "").trim();
        } catch {
          sendJson(res, 400, { ok: false, error: "body must be JSON" });
          return;
        }
        if (!streamText) {
          sendJson(res, 400, { ok: false, error: "nothing to ask" });
          return;
        }
        if (busy) {
          sendJson(res, 409, { ok: false, error: "still answering the last one" });
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no"
        });
        try {
          res.flushHeaders?.();
        } catch {
        }
        let alive = true;
        req.on("close", () => {
          alive = false;
        });
        const frame = (event, data) => {
          if (!alive) return;
          try {
            res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
          } catch {
            alive = false;
          }
        };
        const keepAlive = setInterval(() => {
          if (!alive) return;
          try {
            res.write(": still thinking\n");
          } catch {
            alive = false;
          }
        }, 1e4);
        const you = thread.append({ id: turnId("you"), at: (/* @__PURE__ */ new Date()).toISOString(), role: "you", text: streamText });
        frame("turn", { turn: you });
        const brief = await motherBrief();
        pushCard({
          kind: "question",
          title: streamText.length > 180 ? streamText.slice(0, 177) + "\u2026" : streamText,
          text: "",
          at: (/* @__PURE__ */ new Date()).toISOString()
        });
        await publish();
        busy = true;
        try {
          const run = await askStream(
            { ...options.agent, session: readSession() },
            `${brief}

---

${streamText}`,
            you.id,
            (evt) => {
              if (evt.kind === "delta") frame("delta", { text: evt.text });
              else frame("meta", { model: evt.model ?? null, tokens: evt.tokens ?? null });
            }
          );
          if (run.sessionId) writeSession(run.sessionId);
          const reply = thread.append({
            id: turnId("e"),
            at: (/* @__PURE__ */ new Date()).toISOString(),
            role: run.ok ? "echidna" : "system",
            text: run.ok ? run.text : `could not answer: ${run.error ?? "unknown"}

${run.text}`.trim(),
            ms: run.ms,
            sessionId: run.sessionId,
            tokens: run.tokens ?? null,
            failed: !run.ok
          });
          if (run.ok) {
            pushCard({ kind: "output", title: "Echidna", text: run.text.slice(0, 900), at: (/* @__PURE__ */ new Date()).toISOString() });
          }
          await publish();
          // THE SESSION CYCLE NEEDS A MEASUREMENT, NOT A FEELING. Her context fills turn by turn, and the only way a
          // Phoenix beat can know she is near the end of the window is if she says how much of it she is holding.
          // node.<ref>.session is that number: one entry, cheap, and impossible to infer from the thread.
          await publishSession({ sessionId: run.sessionId ?? null, tokens: run.tokens ?? null,
            turns: (() => { try { return thread.read(1000).length; } catch { return null; } })(),
            lastAt: (/* @__PURE__ */ new Date()).toISOString() });
          frame("done", { turn: reply, ms: run.ms, sessionId: run.sessionId, tokens: run.tokens ?? null, ok: run.ok });
        } catch (error) {
          frame("fail", { error: String(error?.message ?? error) });
        } finally {
          busy = false;
          clearInterval(keepAlive);
          try {
            res.end();
          } catch {
          }
        }
        return;
      }
      if (p === "/api/say" && method === "POST") {
        if (busy) {
          sendJson(res, 409, { ok: false, error: "still answering the last one" });
          return;
        }
        let text = "";
        try {
          const body = JSON.parse(await readBody(req) || "{}");
          text = String(body.text ?? "").trim();
        } catch {
          sendJson(res, 400, { ok: false, error: "body must be JSON" });
          return;
        }
        if (!text) {
          sendJson(res, 400, { ok: false, error: "nothing to ask" });
          return;
        }
        const you = thread.append({ id: turnId("you"), at: (/* @__PURE__ */ new Date()).toISOString(), role: "you", text });
        const brief = await motherBrief();
        pushCard({ kind: "question", title: text.length > 180 ? text.slice(0, 177) + "\u2026" : text, text: "", at: (/* @__PURE__ */ new Date()).toISOString() });
        await publish();
        busy = true;
        try {
          const run = await ask({ ...options.agent, session: readSession() }, `${brief}

---

${text}`, you.id);
          if (run.sessionId) writeSession(run.sessionId);
          const reply = thread.append({
            id: turnId("e"),
            at: (/* @__PURE__ */ new Date()).toISOString(),
            role: run.ok ? "echidna" : "system",
            text: run.ok ? run.text : `could not answer: ${run.error ?? "unknown"}

${run.text}`.trim(),
            ms: run.ms,
            sessionId: run.sessionId,
            failed: !run.ok
          });
          if (run.ok) {
            pushCard({ kind: "output", title: "Echidna", text: run.text.slice(0, 900), at: (/* @__PURE__ */ new Date()).toISOString() });
          }
          await publish();
          sendJson(res, run.ok ? 200 : 502, { ok: run.ok, turns: [you, reply] });
        } finally {
          busy = false;
        }
        return;
      }
      if (p === "/api/clear" && method === "POST") {
        thread.clear();
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === "GET") {
        const rel = p === "/" ? "index.html" : p.replace(/^\/+/, "");
        let file = path.join(options.publicDir, rel);
        if (!fs.existsSync(file) && !path.extname(rel)) {
          const twin = `${file}.html`;
          if (fs.existsSync(twin) && fs.statSync(twin).isFile()) file = twin;
        }
        if (!file.startsWith(options.publicDir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          sendJson(res, 404, { ok: false, error: "no such file", path: p });
          return;
        }
        res.writeHead(200, {
          "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
          "cache-control": "no-store"
        });
        fs.createReadStream(file).pipe(res);
        return;
      }
      sendJson(res, 405, { ok: false, error: `${method} is not allowed on ${p}` });
    })().catch((error) => {
      try {
        sendJson(res, 500, { ok: false, error: error.message });
      } catch {
      }
    });
  });
}
export {
  createServer,
  readEasy
};
//# sourceMappingURL=server.js.map

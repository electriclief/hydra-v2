import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fetchRows } from "./catalog.js";
import { readModels, readNodeConfig } from "./models.js";
import { renderAdvert, renderInputs, renderNotice } from "./page.js";
import { buildNodeTree, treeText } from "./nodeTree.js";
const PUBLIC_DIR = path.resolve(fileURLToPath(new URL("../..", import.meta.url)), "public");
const SHELF_ROOT = path.resolve(PUBLIC_DIR, "..", "..", "..");
const execFileAsync = promisify(execFile);
function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body, null, 2));
}
function sendHtml(res, status, body) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}
async function upstream(url, init = {}) {
  try {
    const res = await fetch(url, {
      method: init.method ?? "GET",
      headers: init.body ? { "content-type": "application/json" } : void 0,
      body: init.body,
      signal: AbortSignal.timeout(init.timeoutMs ?? 8e3)
    });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } catch (e) {
    return { ok: false, status: 0, text: e instanceof Error ? e.message : String(e) };
  }
}
function relay(res, out, where) {
  if (out.status === 0) {
    sendJson(res, 502, {
      error: { code: "upstream_down", message: `the Scheduler is not answering at ${where} (${out.text})` }
    });
    return;
  }
  res.writeHead(out.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(out.text || "{}");
}
async function startApiServer(options) {
  const servicesUrl = options.servicesUrl.replace(/\/+$/, "");
  const schedulerUrl = options.schedulerUrl.replace(/\/+$/, "");
  const cacheMs = options.cacheMs ?? 2e3;
  let cache = null;
  const nodeFile = options.nodeFile ?? path.resolve("data/node.json");
  const modelsCacheFile = options.cacheFile ?? path.resolve("data/models-cache.json");
  const stateUrl = (options.stateUrl ?? "http://127.0.0.1:8127").replace(/\/+$/, "");
  const nodeTimeoutMs = options.nodeTimeoutMs ?? 1200;
  let treeCache = null;
  const readTree = async (force = false) => {
    if (!force && treeCache && Date.now() - treeCache.at < 2e3) return treeCache;
    const tree = await buildNodeTree({ stateUrl, timeoutMs: nodeTimeoutMs });
    treeCache = { at: Date.now(), tree, text: treeText(tree) };
    return treeCache;
  };
  const readCatalog = async (force = false) => {
    if (!force && cache && Date.now() - cache.at < cacheMs) return cache;
    const out = await fetchRows({ servicesUrl });
    cache = { at: Date.now(), rows: out.rows, error: out.error };
    return cache;
  };
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${options.host}`);
      const p = url.pathname;
      const method = req.method ?? "GET";
      if (method === "GET" && (p === "/" || p === "/index.html")) {
        let page;
        try {
          page = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
        } catch {
          sendHtml(res, 500, renderNotice("the page is missing", `expected ${path.join(PUBLIC_DIR, "index.html")} \u2014 the door is up, but there is nothing on /`));
          return;
        }
        sendHtml(res, 200, page);
        return;
      }
      if (method === "GET" && p === "/health") {
        sendJson(res, 200, {
          ok: true,
          module: "menu",
          servicesUrl,
          schedulerUrl,
          services: cache ? cache.rows.filter((r) => r.ok).length : null,
          refused: cache ? cache.rows.filter((r) => !r.ok).length : null,
          catalog: cache ? { readAt: new Date(cache.at).toISOString(), error: cache.error } : "not read yet"
        });
        return;
      }
      if (method === "GET" && p === "/api/page-version") {
        let stamp = "missing";
        try {
          const st = fs.statSync(path.join(PUBLIC_DIR, "index.html"));
          stamp = `${st.size}-${Math.round(st.mtimeMs)}`;
        } catch {
        }
        sendJson(res, 200, { ok: true, page: stamp });
        return;
      }
      if (method === "GET" && p === "/api/menu") {
        const cat = await readCatalog(url.searchParams.get("fresh") === "1");
        sendJson(res, 200, { ok: true, error: cat.error, services: cat.rows, schedulerUrl });
        return;
      }
      if (method === "GET" && (p === "/api/tree" || p === "/api/tree.txt")) {
        const { tree, text } = await readTree(url.searchParams.get("fresh") === "1");
        if (p === "/api/tree.txt") {
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          res.end(text + "\n");
          return;
        }
        sendJson(res, 200, tree);
        return;
      }
      if (p === "/mcp") {
        if (method !== "POST") {
          sendJson(res, 405, { jsonrpc: "2.0", id: null, error: { code: -32e3, message: "the MCP door is POST only" } });
          return;
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        let msg = null;
        try {
          msg = JSON.parse(Buffer.concat(chunks).toString("utf8").trim() || "null");
        } catch {
          msg = null;
        }
        if (!msg || typeof msg !== "object") {
          sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
          return;
        }
        const id = msg.id ?? null;
        const reply = (result) => sendJson(res, 200, { jsonrpc: "2.0", id, result });
        const refuse = (code, message) => sendJson(res, 200, { jsonrpc: "2.0", id, error: { code, message } });
        switch (msg.method) {
          case "initialize":
            reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "menu", version: "0.1.0" } });
            return;
          case "notifications/initialized":
            res.writeHead(202);
            res.end();
            return;
          case "ping":
            reply({});
            return;
          case "tools/list":
            reply({
              tools: [
                {
                  name: "node_tree",
                  description: 'THE FLEET IN ONE CALL: every node on this LAN \u2014 up or gone, what it is running, what it is waiting as, its progress and how old that progress is, and the services it can switch to. Read from State, not probed. Use format:"text" for a compact human/LLM view, "json" for the same facts as objects.',
                  inputSchema: {
                    type: "object",
                    properties: {
                      format: { type: "string", enum: ["text", "json"], description: "text (default) is the compact tree; json carries every field." },
                      fresh: { type: "boolean", description: "Bypass the 2 s cache." }
                    }
                  }
                }
              ]
            });
            return;
          case "tools/call": {
            if (msg.params?.name !== "node_tree") {
              refuse(-32602, `unknown tool: ${String(msg.params?.name)} \u2014 tools/list names the one this door serves`);
              return;
            }
            const args = msg.params?.arguments ?? {};
            const { tree, text } = await readTree(args.fresh === true);
            reply({ content: [{ type: "text", text: args.format === "json" ? JSON.stringify(tree, null, 2) : text }], isError: false });
            return;
          }
          default:
            refuse(-32601, `method not found: ${String(msg.method)} \u2014 initialize \xB7 tools/list \xB7 tools/call`);
            return;
        }
      }
      if (method === "GET" && (p.startsWith("/advert/") || p.startsWith("/inputs/"))) {
        const isAdvert = p.startsWith("/advert/");
        const name = decodeURIComponent(p.slice(isAdvert ? "/advert/".length : "/inputs/".length));
        if (!name) {
          sendHtml(res, 400, renderNotice("which service?", `the url was ${isAdvert ? "/advert/" : "/inputs/"} with nothing after it \u2014 pick a row from the menu`));
          return;
        }
        const row = (await readCatalog()).rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (!row || !row.ok) {
          sendHtml(res, 404, renderNotice(
            row ? `${row.name} was refused` : `no service called ${name}`,
            row ? `the catalog refused that file, so it has no advert and no inputs: ${row.what}` : "the catalog lists every service this node can make \u2014 the menu shows them"
          ));
          return;
        }
        const page = await upstream(`${servicesUrl}/api/services/${encodeURIComponent(row.name)}/${isAdvert ? "ad" : "inputs"}`);
        if (!page.ok) {
          sendHtml(res, 502, renderNotice(
            `the ${isAdvert ? "advert" : "inputs"} page did not come back`,
            `the Services door could not give the ${isAdvert ? "advert" : "inputs"} page for ${row.name}: ${page.text.slice(0, 160)}`
          ));
          return;
        }
        sendHtml(res, 200, isAdvert ? renderAdvert(row, page.text, { schedulerUrl }, url.searchParams.get("embed") === "1") : renderInputs(row, page.text, { schedulerUrl }, url.searchParams.get("embed") === "1"));
        return;
      }
      if (method === "POST" && p === "/api/run") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString("utf8").trim() || "{}";
        const out = await upstream(`${schedulerUrl}/api/jobs`, { method: "POST", body: raw });
        relay(res, out, schedulerUrl);
        return;
      }
      if (method === "GET" && (p === "/api/jobs" || p.startsWith("/api/jobs/"))) {
        const out = await upstream(schedulerUrl + p + (url.search || ""));
        relay(res, out, schedulerUrl);
        return;
      }
      if (method === "POST" && p.startsWith("/api/jobs/") && p.endsWith("/cancel")) {
        const out = await upstream(schedulerUrl + p, { method: "POST", body: "{}" });
        relay(res, out, schedulerUrl);
        return;
      }
      if (method === "GET" && p.startsWith("/api/models/")) {
        const name = decodeURIComponent(p.slice("/api/models/".length));
        const row = (await readCatalog()).rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (!row || !row.ok) {
          sendJson(res, 404, { error: { code: "no_such_service", message: row ? `${row.name} was refused by the catalog` : `no service called ${name}` } });
          return;
        }
        const out = readModels({
          service: row.name,
          declared: row.models,
          node: readNodeConfig(nodeFile),
          cacheFile: modelsCacheFile,
          verify: url.searchParams.get("verify") === "1"
        });
        sendJson(res, 200, out);
        return;
      }
      if (method === "GET" && p.startsWith("/api/runs/")) {
        const name = decodeURIComponent(p.slice("/api/runs/".length));
        const out = await upstream(`${schedulerUrl}/api/jobs?limit=60`);
        if (!out.ok) {
          relay(res, out, schedulerUrl);
          return;
        }
        let body = {};
        try {
          body = JSON.parse(out.text);
        } catch {
          sendJson(res, 502, { error: { code: "bad_upstream", message: "the Scheduler answered with something that is not JSON" } });
          return;
        }
        const runs = (body.jobs ?? []).filter((j) => String(j.service ?? "").toLowerCase() === name.toLowerCase()).slice(0, 5).map((j) => {
          const started = j.startedAt ? Date.parse(String(j.startedAt)) : null;
          const finished = j.finishedAt ? Date.parse(String(j.finishedAt)) : null;
          const inputs = j.inputs ?? {};
          const result = j.result ?? null;
          return {
            id: j.id,
            status: j.status,
            service: j.service,
            model: typeof inputs.model === "string" ? inputs.model : null,
            at: j.startedAt ?? j.createdAt ?? null,
            ms: started && finished ? finished - started : null,
            runner: j.runner ?? null,
            executed: result ? result.executed === true : null,
            outputs: Array.isArray(result?.outputs) ? result?.outputs : []
          };
        });
        sendJson(res, 200, { ok: true, service: name, runs });
        return;
      }
      if (method === "GET" && p === "/api/gpu") {
        const out = await upstream(`${schedulerUrl}/api/queue`);
        if (!out.ok) {
          sendJson(res, 200, { ok: false, busy: null, running: null, queued: 0, error: out.text.slice(0, 200) });
          return;
        }
        let q = {};
        try {
          q = JSON.parse(out.text);
        } catch {
          sendJson(res, 200, { ok: false, busy: null, running: null, queued: 0, error: "the Scheduler answered with something that is not JSON" });
          return;
        }
        const running = q.running ?? null;
        const queued = q.queued ?? [];
        const inputs = running?.inputs ?? {};
        sendJson(res, 200, {
          ok: true,
          busy: !!running || queued.length > 0,
          running: running ? {
            id: running.id,
            service: running.service,
            model: typeof inputs.model === "string" ? inputs.model : null,
            startedAt: running.startedAt ?? null,
            elapsedMs: running.startedAt ? Date.now() - Date.parse(String(running.startedAt)) : null
          } : null,
          queued: queued.length,
          rule: "one job per GPU"
        });
        return;
      }
      if (method === "POST" && p === "/api/update-check") {
        const script = path.join(SHELF_ROOT, "scripts", "check-update.mjs");
        let report = null;
        let failMsg = null;
        try {
          const { stdout } = await execFileAsync(process.execPath, [script, "--json"], {
            cwd: SHELF_ROOT,
            timeout: 6e4,
            maxBuffer: 1024 * 1024
          });
          report = JSON.parse(stdout);
        } catch (e) {
          const err = e;
          if (err.code === 10 && err.stdout) {
            try {
              report = JSON.parse(err.stdout);
            } catch {
              report = null;
            }
          }
          if (!report) failMsg = String(err.stderr || err.message || "check-update failed").trim().split("\n")[0];
        }
        if (!report) {
          sendJson(res, 502, { ok: false, error: { code: "update_check_failed", message: failMsg || "check-update gave no report" } });
          return;
        }
        let published = false;
        let ref = null;
        try {
          const nodeJson = JSON.parse(fs.readFileSync(nodeFile, "utf8").replace(/^\uFEFF/, ""));
          ref = typeof nodeJson.ref === "string" ? nodeJson.ref : null;
        } catch {
        }
        if (ref) {
          const payload = {
            at: report.at ?? (/* @__PURE__ */ new Date()).toISOString(),
            repo: report.repo ?? null,
            branch: report.branch ?? null,
            local: report.local ?? null,
            remote: report.remote ?? null,
            behind: report.behind ?? null,
            ahead: report.ahead ?? null,
            dirty: report.dirty ?? null,
            dirtyFiles: report.dirtyFiles ?? null,
            updateAvailable: report.updateAvailable ?? null,
            verdict: report.updateAvailable === true ? "update-available" : report.ok === true ? "up-to-date" : "unknown",
            note: report.note ?? null
          };
          try {
            const r = await fetch(`${stateUrl}/api/state/register`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ name: `node.${ref}.update`, owner: "menu", content: payload }),
              signal: AbortSignal.timeout(5e3)
            });
            published = r.ok;
          } catch {
          }
        }
        sendJson(res, 200, { ok: true, report, published });
        return;
      }
      sendJson(res, 404, {
        error: {
          code: "no_route",
          message: `nothing at ${method} ${p} \u2014 the routes are / (the tree), /api/menu, /advert/:name, /inputs/:name, /api/models/:name, /api/runs/:name, /api/gpu, POST /api/run, /api/jobs, POST /api/update-check, /api/jobs/:id, POST /api/jobs/:id/cancel and /health`
        }
      });
    })().catch((err) => {
      try {
        sendJson(res, 500, { error: { code: "internal", message: err instanceof Error ? err.message : String(err) } });
      } catch {
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : options.port;
  return {
    server,
    port,
    url: `http://${options.host}:${port}`,
    stop: () => new Promise((resolve) => {
      server.close(() => resolve());
    })
  };
}
export {
  startApiServer
};
//# sourceMappingURL=apiServer.js.map

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
async function withDeadline(work, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await work(ctl.signal);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
async function pullEntry(stateUrl, name, timeoutMs = 900) {
  return withDeadline(async (signal) => {
    const r = await fetch(`${stateUrl}/api/state/pull?name=${encodeURIComponent(name)}&links=only`, { signal });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.ok ? j : null;
  }, timeoutMs);
}
async function registerEntry(stateUrl, name, content, timeoutMs = 900) {
  const out = await withDeadline(async (signal) => {
    const r = await fetch(`${stateUrl}/api/state/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, content }),
      signal
    });
    return r.ok;
  }, timeoutMs);
  return out === true;
}
async function dropEntry(stateUrl, name, timeoutMs = 900) {
  const out = await withDeadline(async (signal) => {
    const r = await fetch(`${stateUrl}/api/state/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
      signal
    });
    return r.ok;
  }, timeoutMs);
  return out === true;
}
function readNodeLayer(root) {
  for (const rel of [path.join("Menu", "data", "node.json"), path.join("StateResolver", "data", "node.json")]) {
    try {
      const parsed = JSON.parse(readFileSync(path.join(root, rel), "utf8"));
      if (parsed && typeof parsed.ref === "string") {
        return {
          ref: parsed.ref.trim().toLowerCase(),
          switch: parsed.switch && typeof parsed.switch === "object" ? parsed.switch : void 0,
          modelsDirs: parsed.modelsDirs && typeof parsed.modelsDirs === "object" ? parsed.modelsDirs : void 0
        };
      }
    } catch {
    }
  }
  return { ref: null };
}
function launchTokens(def, profile, modelsDirs, intent) {
  const init = Array.isArray(def?.variables?.init) ? def.variables.init : [];
  const initOf = (name) => {
    const row = init.find((v) => v && v.name === name);
    return row && row.default !== void 0 && row.default !== null ? String(row.default) : null;
  };
  const firstModel = Array.isArray(def?.models) ? def.models[0] : null;
  const modelFile = String(intent.model ?? profile.model ?? firstModel?.file ?? "").trim();
  const modelsDir = String(profile.modelsDir ?? modelsDirs?.[String(def?.name ?? "")] ?? "").trim().replace(/\\/g, "/");
  const isAbs = /^[A-Za-z]:\//.test(modelFile) || modelFile.startsWith("/");
  const modelPath = modelFile ? isAbs ? modelFile.replace(/\\/g, "/") : modelsDir ? `${modelsDir.replace(/\/$/, "")}/${modelFile}` : modelFile : "";
  const mmprojFile = String(profile.mmproj ?? "").trim();
  const mmprojPath = mmprojFile ? mmprojFile.includes("/") || mmprojFile.includes("\\") ? mmprojFile.replace(/\\/g, "/") : modelsDir ? `${modelsDir.replace(/\/$/, "")}/${mmprojFile}` : mmprojFile : "";
  const port = String(intent.port ?? profile.port ?? initOf("port") ?? "");
  const ctx = String(intent.ctx ?? profile.ctx ?? initOf("ctx") ?? "");
  return {
    exe: String(profile.exe ?? "").replace(/\\/g, "/"),
    model: modelPath,
    modelFile,
    modelsDir,
    mmproj: mmprojPath,
    mmprojArg: mmprojPath ? `--mmproj "${mmprojPath}"` : "",
    port,
    ctx,
    ngl: String(profile.ngl ?? "99"),
    extra: String(profile.extra ?? "")
  };
}
function fillLaunch(launch, tokens) {
  const missing = [];
  const text = String(launch).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, name) => {
    const v = tokens[name];
    if (v === void 0) {
      if (!missing.includes(name)) missing.push(name);
      return "";
    }
    return v;
  });
  return { text: text.replace(/\s+/g, " ").trim(), missing };
}
function planSwitch(def, profile, modelsDirs, intent) {
  if (!profile.launch && !def?.provider?.launch) {
    return { ok: false, code: "NO_LAUNCH", message: `"${def?.name ?? intent.service}" declares no provider.launch and this node's instance layer sets no switch.services.${intent.service}.launch` };
  }
  const tokens = launchTokens(def, profile, modelsDirs, intent);
  let launch = String(profile.launch ?? def.provider.launch);
  if (!profile.launch && tokens.exe) launch = launch.replace(/^llama-server\b/i, `"${tokens.exe}"`);
  const filled = fillLaunch(launch, tokens);
  if (filled.missing.length) {
    return { ok: false, code: "UNRESOLVED_TOKEN", message: `launch needs {{${filled.missing.join("}} {{")}}} and this node supplies no value` };
  }
  const port = Number(tokens.port);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    return { ok: false, code: "NO_PORT", message: "the service declares no usable port (intent.port, profile.port or variables.init port)" };
  }
  if (def?.noWeights !== true && !tokens.modelFile) {
    return { ok: false, code: "NO_MODEL", message: "no model chosen: intent.model, profile.model or the definition models[0].file" };
  }
  const absModel = tokens.model.includes("/") || /^[A-Za-z]:/.test(tokens.model) ? tokens.model : null;
  if (absModel && !existsSync(absModel)) {
    return { ok: false, code: "MODEL_MISSING", message: `${absModel} is not on disk on this node` };
  }
  if (profile.exe && !existsSync(profile.exe)) {
    return { ok: false, code: "EXE_MISSING", message: `${profile.exe} is not on disk on this node` };
  }
  const health = (profile.health ?? `http://127.0.0.1:${port}/health`).replace(/\{\{\s*port\s*\}\}/g, String(port));
  return {
    ok: true,
    service: String(def?.name ?? intent.service),
    launch: filled.text,
    model: tokens.model || null,
    modelFile: tokens.modelFile || null,
    port,
    health,
    cwd: profile.exe ? path.dirname(profile.exe) : profile.launch ? null : null,
    timeoutMs: Number(profile.timeoutMs ?? 24e4)
  };
}
function requiresOf(def, profile) {
  const out = [];
  const declared = Array.isArray(def?.requires) ? def.requires : [];
  for (const raw of declared) {
    const item = typeof raw === "string" ? { service: raw } : raw ?? {};
    const service = String(item.service ?? "").trim();
    if (!service) continue;
    const when = typeof item.when === "string" ? item.when : null;
    if (when) {
      const idx = when.indexOf(":");
      const key = idx < 0 ? when : when.slice(0, idx);
      const want = idx < 0 ? "true" : when.slice(idx + 1);
      const profVar = profile?.variables?.[key];
      const have = profVar && typeof profVar === "object" && "value" in profVar ? profVar.value : profVar ?? void 0;
      const inputs = Array.isArray(def?.variables?.input) ? def.variables.input : [];
      const declaredDefault = inputs.find((v) => v?.name === key)?.default;
      const actual = have !== void 0 ? have : declaredDefault;
      if (actual === void 0 || String(actual) !== want) continue;
    }
    out.push({ service, why: typeof item.why === "string" ? item.why : null });
  }
  return out;
}
function isIdleService(def, name, idleName) {
  if (name === idleName) return true;
  return String(def?.kind ?? "") === "idle" || def?.dispatch === false;
}
function createSwitchboard(options) {
  const shelf = path.resolve(options.root, "..");
  const leasePath = options.leasePath ?? path.join(shelf, "data", "standby", "standby.pin");
  const statePath = options.statePath ?? path.join(shelf, "data", "switchboard.json");
  const servicesUrl = (options.servicesUrl ?? process.env.SCHEDULER_SERVICES_URL ?? "http://127.0.0.1:8128").replace(/\/$/, "");
  const pwUrl = (options.pwUrl ?? process.env.SCHEDULER_PW_URL ?? "http://127.0.0.1:8125").replace(/\/$/, "");
  const log = options.log ?? (() => {
  });
  const now = options.now ?? (() => /* @__PURE__ */ new Date());
  const isLocal = (url) => url.replace(/\/$/, "") === options.stateUrl.replace(/\/$/, "");
  const pullAt = (url, name) => isLocal(url) && options.pull ? options.pull(name) : pullEntry(url, name);
  const registerAt = (url, name, content) => isLocal(url) && options.register ? options.register(name, content) : registerEntry(url, name, content);
  const dropAt = (url, name) => isLocal(url) && options.drop ? options.drop(name) : dropEntry(url, name);
  const layer = readNodeLayer(options.root);
  const profile = layer.switch ?? {};
  const idleName = String(profile.idle ?? "idle-mining");
  let active = {
    ref: options.ref,
    service: idleName,
    state: "idle",
    model: null,
    port: null,
    pid: null,
    since: null,
    at: now().toISOString(),
    intentAt: null,
    by: null,
    lease: false,
    detail: null,
    error: null
  };
  let appliedAt = null;
  let busy = false;
  let booted = false;
  try {
    const saved = JSON.parse(readFileSync(statePath, "utf8"));
    if (saved && saved.active && typeof saved.active.service === "string") {
      active = { ...active, ...saved.active, at: now().toISOString() };
      appliedAt = typeof saved.appliedAt === "string" ? saved.appliedAt : null;
    }
  } catch {
  }
  function save() {
    try {
      mkdirSync(path.dirname(statePath), { recursive: true });
      writeFileSync(statePath, JSON.stringify({ active, appliedAt }, null, 2), "utf8");
    } catch {
    }
  }
  const definition = options.definition ?? (async (name) => {
    const j = await withDeadline(async (signal) => {
      const r = await fetch(`${servicesUrl}/api/services/${encodeURIComponent(name)}`, { signal });
      return r.ok ? await r.json() : null;
    }, 2500);
    if (!j) return null;
    return j.definition ?? j.service ?? j;
  });
  const processes = options.processes ?? (async () => {
    const j = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes`, { signal });
      return r.ok ? await r.json() : null;
    }, 2e3);
    return Array.isArray(j?.processes) ? j.processes : [];
  });
  const launchRow = options.launch ?? (async (body) => {
    const j = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal
      });
      return r.ok ? await r.json() : null;
    }, 8e3);
    const p = j?.process ?? j ?? null;
    return { id: String(p?.id ?? ""), pid: typeof p?.pid === "number" ? p.pid : null };
  });
  const killRow = options.kill ?? (async (id) => {
    const ok = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes/${encodeURIComponent(id)}/kill`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ force: true }),
        signal
      });
      return r.ok;
    }, 8e3);
    return ok === true;
  });
  const listener = options.listener ?? ((port) => {
    try {
      const out = execFileSync("C:/Windows/System32/netstat.exe", ["-ano"], { encoding: "utf8", timeout: 8e3 });
      for (const line of String(out).split(/\r?\n/)) {
        const m = line.trim().match(/^TCP\s+\S+:([0-9]+)\s+\S+\s+LISTENING\s+([0-9]+)$/i);
        if (m && Number(m[1]) === port) return Number(m[2]);
      }
    } catch {
    }
    return null;
  });
  const killPid = options.killPid ?? ((pid) => {
    try {
      execFileSync("C:/Windows/System32/taskkill.exe", ["/F", "/PID", String(pid)], { timeout: 8e3 });
      return true;
    } catch {
      return false;
    }
  });
  const lastOutput = options.output ?? (async (id) => {
    const text = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes/${encodeURIComponent(id)}/output?limit=40`, { signal });
      return r.ok ? await r.text() : "";
    }, 2500);
    const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length ? lines[lines.length - 1].slice(0, 200) : "";
  });
  const healthy = options.healthy ?? (async (url) => {
    const ok = await withDeadline(async (signal) => {
      const r = await fetch(url, { signal });
      return r.ok;
    }, 2e3);
    return ok === true;
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function writeLease(service, askedBy) {
    try {
      mkdirSync(path.dirname(leasePath), { recursive: true });
      writeFileSync(leasePath, JSON.stringify({ service, by: "switchboard", askedBy: askedBy ?? "mcp", at: now().toISOString(), ref: options.ref }, null, 2), "utf8");
    } catch (e) {
      log(`[switch] could not write the service lease: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  function clearLease() {
    try {
      if (!existsSync(leasePath)) return false;
      const j = JSON.parse(readFileSync(leasePath, "utf8"));
      if (j && j.by && j.by !== "switchboard") return false;
      rmSync(leasePath, { force: true });
      return true;
    } catch {
      return false;
    }
  }
  function leaseMine() {
    try {
      const j = JSON.parse(readFileSync(leasePath, "utf8"));
      return Boolean(j && j.by === "switchboard" && j.service);
    } catch {
      return false;
    }
  }
  async function stopSwitchRows(exceptService) {
    const list = await processes();
    const mine = list.filter((p) => {
      const name = String(p?.name ?? "");
      const tag = String(p?.tag ?? "");
      if (!(tag === "switch" || name.endsWith(":agent"))) return false;
      if (exceptService && name === `${exceptService}:agent`) return false;
      return p?.life === "running" || p?.life === "starting";
    });
    let killed = 0;
    const ports = /* @__PURE__ */ new Set();
    for (const p of mine) {
      const svc = String(p?.name ?? "").replace(/:agent$/, "");
      const port = Number(profile.services?.[svc]?.port ?? 0);
      if (port) ports.add(port);
      if (await killRow(String(p.id))) killed += 1;
    }
    if (active.port && ["serving", "loading"].includes(active.state)) ports.add(Number(active.port));
    for (const port of ports) {
      const pid = listener(port);
      if (pid && killPid(pid)) {
        killed += 1;
        log(`[switch] :${port} was still held by pid ${pid} after its row stopped \u2014 swept`);
      }
    }
    return killed;
  }
  async function requirementChain(name, depth = 0, seen = []) {
    if (depth > 4) return { code: "CHAIN_TOO_DEEP", message: `${name} nests requirements more than four deep` };
    if (seen.includes(name)) return { code: "CHAIN_CYCLE", message: `${name} requires itself through ${seen.join(" -> ")}` };
    const d = await definition(name);
    if (!d) return { code: "NO_DEFINITION", message: `"${name}" is not in this node's Services catalog (:8128)` };
    const next = [...seen, name];
    const links = [];
    for (const r of requiresOf(d, profile.services?.[name] ?? {})) {
      const sub = await requirementChain(r.service, depth + 1, next);
      if (sub.code) return sub;
      links.push(...sub.links ?? []);
    }
    links.push(name);
    return { links: [...new Set(links)] };
  }
  async function closeIdle() {
    const d = await definition(idleName);
    const stop = d?.stop ?? null;
    const match = String(stop?.match ?? "").trim();
    if (!match) return { ok: false, closed: 0, why: `${idleName} declares no stop block, so nothing can close it through ProcessWrapper` };
    let rx;
    try {
      rx = new RegExp(match, "i");
    } catch {
      return { ok: false, closed: 0, why: `${idleName} stop.match is not a usable pattern: ${match}` };
    }
    let closed = 0;
    for (const row of await processes()) {
      const name = String(row?.name ?? "");
      if (!rx.test(name)) continue;
      if (!["running", "starting"].includes(String(row?.life ?? ""))) continue;
      if (await killRow(String(row.id))) closed += 1;
    }
    const port = Number(stop?.port ?? 0);
    if (port) {
      for (let i = 0; i < 6 && listener(port); i++) await sleep(500);
      const pid = listener(port);
      if (pid && killPid(pid)) closed += 1;
    }
    log(`[switch] idle service closed through ProcessWrapper (${closed} row(s)) \u2014 the card is free`);
    return { ok: true, closed, why: null };
  }
  async function bringUpRequirement(name, askedBy) {
    const d = await definition(name);
    if (!d) return { ok: false, port: null, pid: null, message: `"${name}" is not in this node's Services catalog (:8128)` };
    const prof = profile.services?.[name] ?? {};
    const plan = planSwitch(d, prof, layer.modelsDirs, { service: name, at: now().toISOString(), by: askedBy });
    if (!plan.ok) return { ok: false, port: null, pid: null, message: `${plan.code}: ${plan.message}` };
    const rowName = `${name}:agent`;
    const mine = (await processes()).find((p) => String(p?.name ?? "") === rowName && ["running", "starting"].includes(String(p?.life ?? "")));
    if (mine && await healthy(plan.health)) {
      log(`[switch] requirement ${name} already serving on :${plan.port}`);
      return { ok: true, port: plan.port, pid: Number(mine.pid ?? 0) || null };
    }
    const holder = listener(plan.port);
    if (holder && !mine) return { ok: false, port: null, pid: null, message: `:${plan.port} is already held by pid ${holder}` };
    if (mine) await killRow(String(mine.id));
    log(`[switch] requirement ${name} <- ${plan.launch}`);
    const rec = await launchRow({
      name: rowName,
      tag: "switch",
      command: plan.launch,
      shell: true,
      ...plan.cwd ? { cwd: plan.cwd } : {}
    }).catch(() => null);
    if (!rec?.id) return { ok: false, port: null, pid: null, message: "ProcessWrapper refused the row" };
    const deadline = Date.now() + plan.timeoutMs;
    while (Date.now() < deadline) {
      if (await healthy(plan.health)) return { ok: true, port: plan.port, pid: rec.pid ?? null };
      const row = (await processes()).find((p) => String(p?.id ?? "") === rec.id);
      if (row && !["running", "starting"].includes(String(row?.life ?? ""))) {
        const tail = await lastOutput(rec.id);
        return { ok: false, port: null, pid: null, message: `${name} exited (${row?.life ?? "gone"})${tail ? `: ${tail}` : ""}` };
      }
      await sleep(1500);
    }
    await killRow(rec.id);
    const orphan = listener(plan.port);
    if (orphan) killPid(orphan);
    return { ok: false, port: null, pid: null, message: `${name} never answered ${plan.health}` };
  }
  function failure(code, message, intent, service) {
    active = {
      ...active,
      ref: options.ref,
      service,
      state: "failed",
      at: now().toISOString(),
      intentAt: intent.at,
      by: intent.by ?? null,
      lease: false,
      error: { code, message },
      chain: null
    };
    save();
    log(`[switch] ${service} REFUSED ${code}: ${message}`);
    return active;
  }
  async function apply(intent) {
    const wanted = String(intent.service ?? "").trim();
    if (!wanted) return failure("BAD_INTENT", "an intent with no service names nothing to switch to", intent, idleName);
    const def = await definition(wanted);
    if (!def) {
      return failure("NO_DEFINITION", `"${wanted}" is not in this node's Services catalog (:8128)`, intent, wanted);
    }
    if (isIdleService(def, wanted, idleName)) {
      const killed = await stopSwitchRows(null);
      let swept = 0;
      for (const prof of Object.values(profile.services ?? {})) {
        const port = Number(prof?.port ?? 0);
        if (!port) continue;
        const pid = listener(port);
        if (pid && killPid(pid)) {
          swept += 1;
          log(`[switch] :${port} still served pid ${pid} on hand-back \u2014 swept`);
        }
      }
      const cleared = clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      active = {
        ...active,
        ref: options.ref,
        service: wanted,
        state: "idle",
        model: null,
        port: null,
        pid: null,
        since: now().toISOString(),
        at: now().toISOString(),
        intentAt: intent.at,
        by: intent.by ?? null,
        lease: false,
        error: null,
        detail: `${killed} service row(s) stopped${swept ? `, ${swept} orphan server(s) swept` : ""}; the Idle Service may take the card${cleared ? " now" : ""}`,
        chain: []
      };
      save();
      log(`[switch] idle -> ${wanted} (${killed} row(s) stopped, lease ${cleared ? "released" : "not mine"})`);
      return active;
    }
    const svcProfile = profile.services?.[wanted] ?? {};
    const plan = planSwitch(def, svcProfile, layer.modelsDirs, intent);
    if (!plan.ok) return failure(plan.code, plan.message, intent, wanted);
    if (existsSync(leasePath) && !leaseMine()) {
      return failure("LEASE_HELD", "data/standby/standby.pin holds a service lease this loop did not write \u2014 a person pinned the card; remove it to allow a switch", intent, wanted);
    }
    const rowName = `${wanted}:agent`;
    const list = await processes();
    const mine = list.find((p) => String(p?.name ?? "") === rowName && (p?.life === "running" || p?.life === "starting"));
    if (mine && active.service === wanted && active.state === "serving" && active.model === plan.model && active.port === plan.port && await healthy(plan.health)) {
      active = { ...active, at: now().toISOString(), intentAt: intent.at, by: intent.by ?? active.by };
      writeLease(wanted, intent.by ?? "switchboard");
      save();
      log(`[switch] ${wanted} already serving on :${plan.port} \u2014 intent recorded, nothing restarted`);
      return active;
    }
    const foreignHolder = listener(plan.port);
    if (foreignHolder) {
      const ours = (await processes()).find((p) => String(p?.name ?? "") === rowName && ["running", "starting"].includes(String(p?.life ?? "")));
      if (!ours) {
        return failure("PORT_IN_USE", `:${plan.port} is already held by pid ${foreignHolder}, and not by a row this loop started`, intent, wanted);
      }
    }
    writeLease(wanted, intent.by ?? "switchboard");
    active = {
      ...active,
      ref: options.ref,
      service: wanted,
      state: "loading",
      model: plan.model,
      port: plan.port,
      pid: null,
      since: now().toISOString(),
      at: now().toISOString(),
      intentAt: intent.at,
      by: intent.by ?? null,
      lease: true,
      error: null,
      detail: `${plan.modelFile ?? plan.model ?? ""} on :${plan.port}`.trim()
    };
    save();
    await registerAt(options.stateUrl, `node.${options.ref}.progress`, {
      label: `loading ${wanted}`,
      pct: null,
      detail: active.detail,
      at: active.at,
      source: "switchboard"
    });
    await stopSwitchRows(null);
    for (let i = 0; i < 10 && listener(plan.port); i++) await sleep(1e3);
    const stillHeld = listener(plan.port);
    if (stillHeld) {
      clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure("PORT_IN_USE", `:${plan.port} is still held by pid ${stillHeld} after the previous row stopped`, intent, wanted);
    }
    const resolved = await requirementChain(wanted);
    if (resolved.code) {
      clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure(resolved.code, resolved.message ?? `${wanted} has an unresolvable requirement chain`, intent, wanted);
    }
    const deps = (resolved.links ?? []).filter((l) => l !== wanted);
    const chainDefs = [def];
    for (const dep of deps) chainDefs.push(await definition(dep));
    if (chainDefs.some((d) => d?.needs?.gpu === true)) {
      const shut = await closeIdle();
      if (!shut.ok) log(`[switch] idle close: ${shut.why}`);
    }
    const links = [];
    for (const dep of deps) {
      const up = await bringUpRequirement(dep, intent.by ?? "switchboard");
      if (!up.ok) {
        await stopSwitchRows(null);
        clearLease();
        await dropAt(options.stateUrl, `node.${options.ref}.progress`);
        return failure("CHAIN_BROKEN", `${wanted} requires ${dep}, and it would not come up \u2014 ${up.message}`, intent, wanted);
      }
      links.push({ service: dep, state: "serving", port: up.port, pid: up.pid });
    }
    if (links.length) {
      active = {
        ...active,
        chain: [...links],
        detail: `${active.detail ?? ""} \xB7 needs ${links.map((l) => l.service).join(", ")}`.replace(/^ · /, ""),
        at: now().toISOString()
      };
      save();
      await registerAt(options.stateUrl, `node.${options.ref}.active`, active);
    }
    log(`[switch] ${wanted} <- ${plan.launch}`);
    const rec = await launchRow({
      name: rowName,
      tag: "switch",
      command: plan.launch,
      shell: true,
      ...plan.cwd ? { cwd: plan.cwd } : {}
    }).catch(() => ({ id: "", pid: null }));
    if (!rec.id) {
      clearLease();
      active.state = "failed";
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure("CRASHED", "ProcessWrapper refused the row; nothing was started and the Idle Service may return", intent, wanted);
    }
    const deadline = Date.now() + plan.timeoutMs;
    let ready = false;
    let died = null;
    while (Date.now() < deadline) {
      if (await healthy(plan.health)) {
        ready = true;
        break;
      }
      const rowNow = (await processes()).find((p) => String(p?.id ?? "") === rec.id);
      if (rowNow && !["running", "starting"].includes(String(rowNow?.life ?? ""))) {
        const tail = await lastOutput(rec.id);
        died = `${wanted} exited (${rowNow?.life ?? "gone"}${rowNow?.exitCode != null ? `, code ${rowNow.exitCode}` : ""})${tail ? `: ${tail}` : ""}`;
        break;
      }
      await sleep(1500);
      writeLease(wanted, intent.by ?? "switchboard");
      active = { ...active, at: now().toISOString(), detail: active.detail };
      await registerAt(options.stateUrl, `node.${options.ref}.active`, active);
      await registerAt(options.stateUrl, `node.${options.ref}.progress`, {
        label: `loading ${wanted}`,
        pct: null,
        detail: active.detail,
        at: active.at,
        source: "switchboard"
      });
    }
    if (!ready) {
      await killRow(rec.id);
      const orphan = listener(plan.port);
      if (orphan) killPid(orphan);
      await stopSwitchRows(null);
      clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure(
        died ? "CRASHED" : "API_SILENT",
        died ?? `${wanted} never answered ${plan.health} within ${Math.round(plan.timeoutMs / 1e3)}s; the row was stopped`,
        intent,
        wanted
      );
    }
    active = {
      ...active,
      state: "serving",
      pid: rec.pid,
      at: now().toISOString(),
      error: null,
      lease: true,
      detail: `${plan.modelFile ?? plan.model ?? ""} on :${plan.port}`.trim(),
      chain: [...links, { service: wanted, state: "serving", port: plan.port, pid: rec.pid ?? null }]
    };
    save();
    await registerAt(options.stateUrl, `node.${options.ref}.progress`, {
      label: wanted,
      pct: null,
      detail: active.detail,
      at: active.at,
      source: "switchboard"
    });
    log(`[switch] ${wanted} serving on :${plan.port} (pid ${rec.pid ?? "?"}) \u2014 the card is leased`);
    return active;
  }
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      if (!booted) {
        booted = true;
        await bootRepair();
      }
      const entry = await pullAt(options.stateUrl, `node.${options.ref}.intent`);
      const content = entry?.content && typeof entry.content === "object" ? entry.content : null;
      const intent = content && typeof content.service === "string" && typeof content.at === "string" ? content : null;
      if (intent && intent.at !== appliedAt) {
        appliedAt = intent.at;
        save();
        await apply(intent);
      } else if (active.state === "serving") {
        writeLease(active.service, active.by ?? "switchboard");
        if (active.port && !await healthy(`http://127.0.0.1:${active.port}/health`)) {
          active = { ...active, state: "failed", error: { code: "API_SILENT", message: `the service stopped answering on :${active.port}` }, detail: null };
          clearLease();
          await dropAt(options.stateUrl, `node.${options.ref}.progress`);
          save();
          log("[switch] the serving service went silent \u2014 lease released, the Idle Service may return");
        }
      } else if (active.state === "failed" && !leaseMine()) {
      }
      active = { ...active, at: now().toISOString(), lease: leaseMine() };
      await registerAt(options.stateUrl, `node.${options.ref}.active`, active);
    } finally {
      busy = false;
    }
  }
  async function bootRepair() {
    if (!leaseMine()) return;
    const list = await processes();
    const alive = list.filter((p) => (String(p?.tag ?? "") === "switch" || String(p?.name ?? "").endsWith(":agent")) && (p?.life === "running" || p?.life === "starting"));
    if (alive.length === 0) {
      clearLease();
      active = { ...active, state: "failed", lease: false, error: { code: "CRASHED", message: "a service lease was left with no service behind it at boot" }, detail: "lease released" };
      save();
      log("[switch] boot: stale service lease with no row behind it \u2014 released");
    }
  }
  async function peerStateUrl(ref) {
    if (!ref || ref === options.ref) return { ok: true, url: options.stateUrl };
    const entry = await pullAt(options.stateUrl, `node.${ref}`);
    const to = entry?.content?.to;
    if (typeof to === "string" && /^https?:\/\//.test(to)) return { ok: true, url: String(to).replace(/\/$/, "") };
    return { ok: false, code: "NO_PEER", message: `this node's State has no link entry node.${ref} \u2014 is that node joined and up?` };
  }
  async function request(wish) {
    const target = String(wish.node ?? "").trim().toLowerCase() || options.ref;
    const service = String(wish.service ?? "").trim();
    if (!service) return { ok: false, code: "BAD_INTENT", message: "a switch needs a service name" };
    const where = await peerStateUrl(target);
    if (!where.ok) return { ok: false, code: where.code, message: where.message };
    const intent = {
      service,
      at: now().toISOString(),
      by: "mcp",
      ...wish.model ? { model: String(wish.model) } : {},
      ...Number.isFinite(Number(wish.port)) && Number(wish.port) > 0 ? { port: Number(wish.port) } : {},
      ...Number.isFinite(Number(wish.ctx)) && Number(wish.ctx) > 0 ? { ctx: Number(wish.ctx) } : {},
      ...wish.note ? { note: String(wish.note).slice(0, 200) } : {}
    };
    const written = await registerAt(where.url, `node.${target}.intent`, intent);
    if (!written) return { ok: false, code: "STATE_REFUSED", message: `${where.url} refused the intent` };
    const back = await pullAt(where.url, `node.${target}.intent`);
    if (target === options.ref) void tick();
    return {
      ok: true,
      node: target,
      service,
      intentAt: intent.at,
      stateUrl: where.url,
      written: back?.content ?? intent,
      note: target === options.ref ? "this node acts on it now; watch node.<ref>.active" : "the target node picks it up on its next tick (~5 s); watch its node.<ref>.active"
    };
  }
  async function read(node) {
    const target = String(node ?? "").trim().toLowerCase() || options.ref;
    const where = await peerStateUrl(target);
    if (!where.ok) return { ok: false, code: where.code, message: where.message };
    const [act, intent, idle] = await Promise.all([
      pullAt(where.url, `node.${target}.active`),
      pullAt(where.url, `node.${target}.intent`),
      pullAt(where.url, `node.${target}.idle`)
    ]);
    return {
      ok: true,
      node: target,
      stateUrl: where.url,
      active: act?.content ?? null,
      intent: intent?.content ?? null,
      idle: idle?.content ?? null,
      at: now().toISOString()
    };
  }
  return {
    tick,
    status: () => active,
    request,
    read,
    stop: () => {
    }
  };
}
function startSwitchboard(options) {
  const board = createSwitchboard(options);
  void board.tick();
  const timer = setInterval(() => void board.tick(), options.intervalMs ?? 5e3);
  timer.unref?.();
  return { ...board, stop: () => clearInterval(timer) };
}
export {
  createSwitchboard,
  fillLaunch,
  isIdleService,
  launchTokens,
  planSwitch,
  readNodeLayer,
  requiresOf,
  startSwitchboard
};
//# sourceMappingURL=switchboard.js.map

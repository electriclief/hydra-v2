function isDispatchable(def) {
  if (!def || typeof def !== "object") return false;
  if (def.dispatch === false) return false;
  if (String(def.kind ?? "") === "idle") return false;
  return true;
}
function refusalFor(service, def) {
  if (isDispatchable(def)) return null;
  if (String(def?.kind ?? "") === "idle") {
    return `"${service}" is the Idle Service (kind:idle), not a task \u2014 the standby guard owns when it runs, and the Scheduler never books it. Book a task service instead (for example llama-chat, speech-to-text, unlimited-svg).`;
  }
  return `"${service}" declares dispatch:false \u2014 it is a configuration or standing service, not a task the Scheduler may book. Open its page in the Menu to run or configure it, or book a task service instead.`;
}
async function definitionOf(servicesUrl, name, timeoutMs = 2500) {
  try {
    const r = await fetch(`${servicesUrl}/api/services/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 404) return { found: false, def: null, unreachable: false };
    if (!r.ok) return { found: false, def: null, unreachable: true };
    const j = await r.json();
    return { found: true, def: j?.definition ?? j?.service ?? j, unreachable: false };
  } catch {
    return { found: false, def: null, unreachable: true };
  }
}
async function gateServices(servicesUrl, names) {
  let unreachable = false;
  const seen = /* @__PURE__ */ new Set();
  for (const raw of names) {
    const name = String(raw ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const got = await definitionOf(servicesUrl, name);
    if (got.unreachable) {
      unreachable = true;
      continue;
    }
    if (!got.found) continue;
    const why = refusalFor(name, got.def);
    if (why) return { refused: { service: name, reason: why }, unreachable };
  }
  return { refused: null, unreachable };
}
export {
  definitionOf,
  gateServices,
  isDispatchable,
  refusalFor
};
//# sourceMappingURL=gate.js.map

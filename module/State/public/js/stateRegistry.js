import { relayPull } from "./relay.js";
const MAX_LINK_HOPS = 3;
const RELAY_TIMEOUT_MS = 900;
const NAME_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_PATH = 160;
function validateName(name) {
  const path = typeof name === "string" ? name.trim() : "";
  if (!path || path.length > MAX_PATH) {
    throw new Error(`bad entry name: ${JSON.stringify(String(name))} \u2014 a dotted path like "Parent.Name" (max ${MAX_PATH} chars)`);
  }
  for (const segment of path.split(".")) {
    if (!NAME_SEGMENT.test(segment)) {
      throw new Error(`bad entry name: ${JSON.stringify(path)} \u2014 segments are letters/digits/_/- (start alphanumeric), dot-separated`);
    }
  }
  return path;
}
function isLinkValue(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) && value.kind === "link" && typeof value.to === "string" && (value.to.startsWith("http://") || value.to.startsWith("https://"));
}
function softClone(value) {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}
function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (typeof a === "function" || typeof b === "function") return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return false;
    if (!deepEqual(a[ka[i]], b[kb[i]])) return false;
  }
  return true;
}
function isShapedReply(value) {
  return typeof value === "object" && value !== null && value.stateReply === true;
}
function shaped(content, options = {}) {
  const reply = { stateReply: true, content };
  if (options.full !== void 0) reply.full = options.full;
  if (options.marks !== void 0) reply.marks = options.marks;
  return reply;
}
class State {
  entries = /* @__PURE__ */ new Map();
  watchers = /* @__PURE__ */ new Set();
  changes = 0;
  /**
   * Put ANY object under a dotted-path name. The same path re-registered = last hand-in
   * wins (upsert); an identical hand-in is a no-op (v1's spirit kept).
   */
  register(name, content, options = {}) {
    const path = validateName(name);
    const serving = { ...options.serving ?? {} };
    const normalized = { serving, alive: options.alive, pull: options.pull, render: options.render, update: options.update, tier: options.tier, parent: options.parent };
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const owner = typeof options.owner === "string" && options.owner.trim() ? options.owner.trim() : void 0;
    normalized.owner = owner;
    const slot = this.entries.get(path);
    if (slot) {
      const rawHeld = slot.options.owner;
      const held = typeof rawHeld === "string" && rawHeld.trim() && rawHeld.trim() !== "unknown" ? rawHeld : void 0;
      if (held && owner !== held && options.takeover !== true) {
        throw new Error(`not_owner: ${path} belongs to ${held} \u2014 write it as ${held}, or pass takeover:true to take it`);
      }
      if (held && options.takeover === true && owner !== held) {
        this.emit({ t: now, kind: "taken", path });
      }
      if (this.sameHand(slot, content, normalized)) return this.infoOf(slot);
      slot.content = content;
      slot.options = normalized;
      slot.updatedAt = now;
      this.emit({ t: now, kind: "updated", path });
    } else {
      this.entries.set(path, { path, content, options: normalized, registeredAt: now, updatedAt: now });
      this.emit({ t: now, kind: "registered", path });
    }
    const live = this.entries.get(path);
    if (!live) throw new Error(`entry vanished during register: ${path}`);
    return this.infoOf(live);
  }
  /** The explicit death hand — remove an entry (unique suffix resolves like a pull). */
  drop(name, options = {}) {
    this.pruneDead();
    const res = this.resolvePath(typeof name === "string" ? name.trim() : "");
    if (!res.hit) return false;
    const slot = this.entries.get(res.hit);
    const held = slot?.options.owner;
    const by = typeof options.owner === "string" && options.owner.trim() ? options.owner.trim() : void 0;
    if (held && by !== held && options.takeover !== true) {
      throw new Error(`not_owner: ${res.hit} belongs to ${held} \u2014 drop it as ${held}, or pass takeover:true to take it`);
    }
    const existed = this.entries.delete(res.hit);
    if (existed) this.emit({ t: (/* @__PURE__ */ new Date()).toISOString(), kind: "dropped", path: res.hit, reason: "explicit" });
    return existed;
  }
  /**
   * PULL an entry. Resolves by exact path, else the shortest unique suffix. The requester
   * carries its marks; flagged elements come back as the delta past the mark — or whole,
   * when the mark is new / unknown / stale (the self-healing fallback).
   */
  async pull(name, options = {}) {
    this.pruneDead();
    const at = (/* @__PURE__ */ new Date()).toISOString();
    const query = typeof name === "string" ? name.trim() : "";
    if (!query) return { ok: false, code: "no_such_entry", name: query, at };
    const mode = options.links ?? (options.follow === false ? "only" : "follow");
    const res = this.resolvePath(query);
    if (res.ambiguous) return { ok: false, code: "ambiguous", name: query, candidates: res.candidates, at };
    if (!res.hit) {
      if (mode === "follow") {
        const followed = await this.followLinks(query, options);
        if (followed) return followed;
      }
      return { ok: false, code: "no_such_entry", name: query, at };
    }
    const slot = this.entries.get(res.hit);
    if (!slot) return { ok: false, code: "no_such_entry", name: query, at };
    const marksIn = { ...options.marks ?? {} };
    const request = { name: res.hit, marks: marksIn, asked: query };
    const recipe = this.recipeOf(slot);
    let served;
    if (recipe) {
      const raw = await recipe(request);
      if (isShapedReply(raw)) {
        served = { content: softClone(raw.content), full: raw.full ?? true, marks: { ...raw.marks ?? {} } };
      } else {
        served = this.serve(softClone(raw), slot.options.serving, marksIn);
      }
    } else {
      served = this.serve(softClone(slot.content), slot.options.serving, marksIn);
    }
    const rawDepth = Number(options.depth ?? 1);
    const depth = Number.isFinite(rawDepth) ? Math.max(0, Math.min(3, Math.trunc(rawDepth))) : 1;
    const rawLinks = Number(options.maxLinks ?? 8);
    const maxLinks = Number.isFinite(rawLinks) ? Math.max(0, Math.min(64, Math.trunc(rawLinks))) : 8;
    const deref = await this.dereferenceValues(served.content, mode, depth, maxLinks, options.hops ?? 0, options.via ?? []);
    return {
      ok: true,
      name: res.hit,
      at,
      full: served.full,
      content: deref.content,
      marks: served.marks,
      ...deref.report.seen > 0 ? { links: deref.report } : {}
    };
  }
  /**
   * Resolve LINK VALUES — the operator's model: a key's value is usually a link.
   * A link value is `{kind:'link', to, as}`; the annotation lands IN the value (`ok`,
   * `value`, `source`, `hops`, `via`) or the typed absence (`why`), because a hole would
   * read as "nothing there" when the truth is "asked and refused". `links:'only'` counts
   * them and changes nothing. One budget covers the whole pull; a link that would exceed
   * it is left as a pointer marked `why:'budget'`.
   */
  async dereferenceValues(content, mode, depth, maxLinks, hops, via) {
    const report = { mode, depth, seen: 0, resolved: 0, failed: 0, skipped: 0 };
    if (!content || typeof content !== "object") return { content, report };
    if (isLinkValue(content)) return { content, report };
    let budget = maxLinks;
    const visited = /* @__PURE__ */ new WeakSet();
    const annotate = (link, extra) => {
      for (const [key, value] of Object.entries(extra)) if (value !== void 0) link[key] = value;
    };
    const walk = async (value, level) => {
      if (!value || typeof value !== "object") return;
      if (visited.has(value)) return;
      visited.add(value);
      if (isLinkValue(value)) {
        const link = value;
        report.seen += 1;
        if (mode === "only" || level <= 0) {
          report.skipped += 1;
          return;
        }
        const target = typeof link.as === "string" && link.as.trim() ? link.as.trim() : null;
        if (!target) {
          annotate(link, { ok: false, why: "no_name" });
          report.failed += 1;
          return;
        }
        if (budget <= 0) {
          annotate(link, { ok: false, why: "budget" });
          report.skipped += 1;
          return;
        }
        if (hops + 1 > MAX_LINK_HOPS) {
          annotate(link, { ok: false, why: "cycle" });
          report.failed += 1;
          return;
        }
        budget -= 1;
        const relayed = await relayPull(link.to, target, via, RELAY_TIMEOUT_MS, hops + 1);
        if (!relayed.ok) {
          annotate(link, { ok: false, why: relayed.why ?? "unreachable", source: relayed.source ?? null });
          report.failed += 1;
          return;
        }
        annotate(link, { ok: true, value: relayed.value, source: relayed.source, hops: relayed.hops, via: relayed.via, at: relayed.at });
        report.resolved += 1;
        if (level > 1) await walk(link.value, level - 1);
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) await walk(item, level);
        return;
      }
      for (const key of Object.keys(value)) {
        await walk(value[key], level);
      }
    };
    await walk(content, depth);
    return { content, report };
  }
  /**
   * EVERYTHING, IN ONE HAND — read-only. `discover` answers shapes and `pull` answers one entry at a time; a cold start
   * and a persistence writer need the whole board at once, and rebuilding it from a thousand pulls would race the board
   * it is trying to record. Contents are handed over as they are stored, never copied deep: an entry's content is the
   * registrant's object.
   */
  snapshot() {
    this.pruneDead();
    return Array.from(this.entries.values()).map((slot) => ({
      path: slot.path,
      content: slot.content,
      options: { ...slot.options, serving: { ...slot.options.serving ?? {} } },
      registeredAt: slot.registeredAt,
      updatedAt: slot.updatedAt
    }));
  }
  /**
   * THE RUNG — where this entry sits, what is above it, what hangs under it, in one call.
   * Children are both kinds the operator's model allows: a local registration that names
   * this entry as its parent, and a link VALUE keyed in the content (a directory node).
   * Shallow on purpose: one rung answers about one rung, and a reader walks the ladder by
   * asking each child in turn — nothing here fans out on its own.
   */
  tree(name) {
    this.pruneDead();
    const at = (/* @__PURE__ */ new Date()).toISOString();
    const query = typeof name === "string" ? name.trim() : "";
    const res = this.resolvePath(query);
    if (res.ambiguous) return { ok: false, code: "ambiguous", name: query, candidates: res.candidates, at };
    if (!res.hit) return { ok: false, code: "no_such_entry", name: query, at };
    const slot = this.entries.get(res.hit);
    if (!slot) return { ok: false, code: "no_such_entry", name: query, at };
    const info = this.infoOf(slot);
    const ageS = Math.max(0, Math.round((Date.now() - Date.parse(slot.updatedAt)) / 1e3));
    const self = { name: slot.path, tier: info.tier, parent: info.parent, shape: info.shape, hasRecipe: info.hasRecipe, ageS };
    let parent = null;
    if (slot.options.parent) {
      const parentPath = slot.options.parent;
      const here = this.resolvePath(parentPath);
      parent = here.hit ? { name: here.hit, here: true, tier: this.infoOf(this.entries.get(here.hit)).tier } : { name: parentPath, here: false, tier: null };
    }
    const children = [];
    const seen = /* @__PURE__ */ new Set();
    for (const [path, child] of this.entries.entries()) {
      if (child.options.parent !== slot.path) continue;
      const ci = this.infoOf(child);
      children.push({
        name: path,
        key: null,
        kind: "entry",
        tier: ci.tier,
        parent: slot.path,
        url: null,
        ageS: Math.max(0, Math.round((Date.now() - Date.parse(child.updatedAt)) / 1e3)),
        shape: ci.shape
      });
      seen.add(path);
    }
    const content = slot.content;
    if (content && typeof content === "object" && !Array.isArray(content)) {
      for (const [key, value] of Object.entries(content)) {
        if (!isLinkValue(value)) continue;
        const link = value;
        const target = typeof link.as === "string" && link.as.trim() ? link.as.trim() : key;
        if (seen.has(target)) continue;
        seen.add(target);
        children.push({
          name: target,
          key,
          kind: "link",
          tier: typeof link.tier === "string" ? link.tier : null,
          parent: slot.path,
          url: link.to,
          ageS: null,
          shape: null
        });
      }
    }
    return {
      ok: true,
      at,
      self,
      parent,
      children,
      counts: { children: children.length, links: children.filter((c) => c.kind === "link").length, local: children.filter((c) => c.kind === "entry").length }
    };
  }
  /**
   * DISCOVER — walk the active set (the dead are pruned on the way). No query: everything.
   * A query matches exact paths, endings (the leaf), and things under it. The SHAPE is
   * listed; contents are pulled, never embedded.
   */
  discover(query) {
    this.pruneDead();
    const q = typeof query === "string" ? query.trim() : "";
    let paths;
    if (!q) {
      paths = Array.from(this.entries.keys()).sort();
    } else {
      const suffix = "." + q;
      const set = /* @__PURE__ */ new Set();
      for (const p of this.entries.keys()) {
        if (p === q || p.endsWith(suffix) || p.startsWith(q + ".")) set.add(p);
      }
      paths = Array.from(set).sort();
    }
    return { ok: true, query: q || null, entries: paths.map((p) => this.describe(p)).filter((info) => info !== null), summary: this.summary() };
  }
  /** Watch the active set change (registered · updated · dropped · popped). */
  on(watcher) {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }
  summary() {
    return { entries: this.entries.size, changes: this.changes };
  }
  /** Drop every watcher (the registry itself stays; entries are runtime objects). */
  close() {
    this.watchers.clear();
  }
  // ── internals ──────────────────────────────────────────────────────────
  /**
   * Follow the longest prefix that is a link, and ask the registry it points at for the SAME name — or for the
   * name the link overrides with `as`, which is how one node can publish a subtree whose leaves live in other
   * nodes' branches (a transfer is the obvious case: one id, two participants, each owning its own half).
   *
   * Returns null when no prefix is a link, so the caller can refuse with the honest "not here".
   */
  async followLinks(query, options) {
    const via = options.via ?? [];
    const hops = options.hops ?? 0;
    if (hops >= MAX_LINK_HOPS) {
      return { ok: false, code: "no_such_entry", name: query, at: (/* @__PURE__ */ new Date()).toISOString(), why: "cycle", via, hops, source: null };
    }
    const parts = query.split(".");
    for (let i = parts.length - 1; i >= 1; i -= 1) {
      const prefix = parts.slice(0, i).join(".");
      const found = this.resolvePath(prefix);
      if (!found.hit) continue;
      const slot = this.entries.get(found.hit);
      const content = slot?.content;
      if (!content || content.kind !== "link" || typeof content.to !== "string") continue;
      const declared = typeof content.as === "string" && content.as ? content.as : null;
      const remainder = query.slice(prefix.length + 1);
      const attempts = declared ? [declared] : remainder && remainder !== query ? [remainder, query] : [query];
      let relayed = null;
      for (const remote of attempts) {
        relayed = await relayPull(content.to, remote, via, RELAY_TIMEOUT_MS, hops);
        if (relayed.ok) break;
        if (relayed.why !== "absent") break;
      }
      if (relayed && relayed.ok) {
        return {
          ok: true,
          name: relayed.name || query,
          at: relayed.at || (/* @__PURE__ */ new Date()).toISOString(),
          full: relayed.full !== false,
          content: relayed.value,
          marks: relayed.marks ?? {},
          source: relayed.source,
          hops: relayed.hops,
          via: relayed.via
        };
      }
      return { ok: false, code: "no_such_entry", name: query, at: (/* @__PURE__ */ new Date()).toISOString(), why: relayed ? relayed.why : "absent", via: relayed ? relayed.via : via, hops: relayed?.hops ?? hops, source: relayed?.source ?? null };
    }
    return null;
  }
  /**
   * The recipe hand: an explicit pull option, else a DOOR — a registered object with its
   * own `pull(name, options)` hand (e.g. another registry) is asked for the entry's own
   * name (the leaf): the parent relays, and every level answers for its own contents.
   */
  recipeOf(slot) {
    if (slot.options.pull) return slot.options.pull;
    const content = slot.content;
    if (content && typeof content === "object" && typeof content.pull === "function") {
      const door = content;
      return (request) => door.pull(request.name.split(".").pop() ?? request.name, { marks: request.marks });
    }
    return null;
  }
  sameHand(slot, content, options) {
    return deepEqual(slot.content, content) && slot.options.alive === options.alive && slot.options.pull === options.pull && slot.options.tier === options.tier && slot.options.parent === options.parent && deepEqual(slot.options.serving ?? {}, options.serving ?? {}) && deepEqual(slot.options.render, options.render) && deepEqual(slot.options.update, options.update);
  }
  /** The serving pass — flagged elements sliced past the requester's marks; everything else whole. */
  serve(content, serving, marksIn) {
    const outMarks = {};
    if (!content || typeof content !== "object" || Array.isArray(content)) return { content, full: true, marks: outMarks };
    const obj = { ...content };
    let full = true;
    for (const [key, mode] of Object.entries(serving)) {
      if (mode !== "delta") continue;
      const el = obj[key];
      const m = marksIn[key];
      if (typeof el === "string") {
        const lines = el.split("\n");
        if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
        const n = lines.length;
        if (typeof m === "number" && Number.isInteger(m) && m >= 0 && m <= n) {
          obj[key] = lines.slice(m).join("\n");
          outMarks[key] = n;
          full = false;
        } else {
          outMarks[key] = n;
        }
      } else if (Array.isArray(el)) {
        const n = el.length;
        if (typeof m === "number" && Number.isInteger(m) && m >= 0 && m <= n) {
          obj[key] = el.slice(m);
          outMarks[key] = n;
          full = false;
        } else {
          outMarks[key] = n;
        }
      }
    }
    return { content: obj, full, marks: outMarks };
  }
  /** Exact path → the shortest unique suffix (leaf works when unique) → ambiguous. */
  resolvePath(query) {
    if (this.entries.has(query)) return { hit: query };
    const suffix = "." + query;
    const candidates = Array.from(this.entries.keys()).filter((p) => p.endsWith(suffix)).sort();
    if (candidates.length === 1) return { hit: candidates[0] };
    if (candidates.length > 1) return { ambiguous: true, candidates };
    return {};
  }
  /** A registration lives exactly as long as its registrant: a declared liveness that says
   *  gone (false, or a throw) pops the entry here — absence reads as absence. */
  pruneDead() {
    for (const [path, slot] of Array.from(this.entries.entries())) {
      const check = slot.options.alive;
      if (!check) continue;
      let alive = true;
      try {
        alive = check() === true;
      } catch {
        alive = false;
      }
      if (!alive) {
        this.entries.delete(path);
        this.emit({ t: (/* @__PURE__ */ new Date()).toISOString(), kind: "dropped", path, reason: "gone" });
      }
    }
  }
  describe(path) {
    const slot = this.entries.get(path);
    if (!slot) return null;
    return this.infoOf(slot);
  }
  infoOf(slot) {
    const content = slot.content;
    let shape;
    if (Array.isArray(content)) {
      shape = [`[${content.length}]`];
    } else if (content && typeof content === "object") {
      shape = Object.keys(content).sort();
    } else {
      shape = [`[${typeof content}]`];
    }
    return {
      path: slot.path,
      registeredAt: slot.registeredAt,
      updatedAt: slot.updatedAt,
      hasRecipe: this.recipeOf(slot) !== null,
      serving: { ...slot.options.serving },
      owner: typeof slot.options.owner === "string" && slot.options.owner ? slot.options.owner : null,
      tier: typeof slot.options.tier === "string" && slot.options.tier ? slot.options.tier : null,
      parent: typeof slot.options.parent === "string" && slot.options.parent ? slot.options.parent : null,
      shape,
      hasRender: slot.options.render !== void 0,
      hasUpdate: slot.options.update !== void 0
    };
  }
  emit(event) {
    this.changes++;
    for (const watcher of Array.from(this.watchers)) {
      try {
        watcher(event);
      } catch {
      }
    }
  }
}
function createStateRegistry() {
  return new State();
}
async function runTests() {
  const results = [];
  const ok = (label, cond, extra = "") => {
    console.assert(cond, `FAIL ${label}${extra ? " :: " + extra : ""}`);
    results.push(`${cond ? "pass" : "FAIL"} ${label}`);
  };
  const st = createStateRegistry();
  ok("blank at boot", st.discover().entries.length === 0 && st.summary().entries === 0);
  ok(
    "a bad name is refused",
    (() => {
      try {
        st.register("bad name!", {});
        return false;
      } catch {
        return true;
      }
    })()
  );
  ok(
    "empty segments are refused",
    ["", "A..B", ".A", "A."].every((bad) => {
      try {
        st.register(bad, {});
        return false;
      } catch {
        return true;
      }
    })
  );
  const info = st.register("Root.Server.ClientName", { ip: "10.0.0.1", cores: 4 });
  ok("register answers the info", info.path === "Root.Server.ClientName" && info.hasRecipe === false);
  ok("the shape lists the keys", info.shape.join(",") === "cores,ip", info.shape.join(","));
  ok("the info carries no contents", !("content" in info));
  ok("a deep path needs no parents", st.discover().entries.length === 1);
  const before = st.summary().changes;
  const again = st.register("Root.Server.ClientName", { ip: "10.0.0.1", cores: 4 });
  ok("an identical hand-in is a no-op", st.summary().changes === before && again.registeredAt === info.registeredAt);
  const changed = st.register("Root.Server.ClientName", { ip: "10.0.0.2", cores: 4 });
  ok("a changed hand-in updates", st.summary().changes === before + 1 && changed.registeredAt === info.registeredAt && changed.updatedAt >= info.updatedAt);
  const exact = await st.pull("Root.Server.ClientName");
  ok("exact pull answers", exact.ok === true && exact.full === true);
  const leaf = await st.pull("ClientName");
  ok("the leaf alone resolves when unique", leaf.ok === true && leaf.name === "Root.Server.ClientName");
  st.register("Other.ClientName", { ip: "10.0.0.9" });
  const amb = await st.pull("ClientName");
  ok("an ambiguous suffix is refused with candidates", amb.ok === false && amb.code === "ambiguous" && (amb.candidates ?? []).length === 2, JSON.stringify(amb));
  const extended = await st.pull("Server.ClientName");
  ok("extending the suffix disambiguates", extended.ok === true && extended.name === "Root.Server.ClientName");
  const missing = await st.pull("Nope");
  ok("a missing entry is refused with a code", missing.ok === false && missing.code === "no_such_entry");
  st.drop("Other.ClientName");
  st.register("Clone.Check", { a: 1 });
  const first = await st.pull("Clone.Check");
  first.content.a = 999;
  const second = await st.pull("Clone.Check");
  ok("replies are clones", second.content.a === 1);
  st.register("Log.Holder", { a: 5, log: "l1\nl2\nl3\nl4\nl5" }, { serving: { log: "delta" } });
  const full = await st.pull("Log.Holder");
  ok("a new request gets the FULL state + the fresh mark", full.ok === true && full.full === true && full.content.log.split("\n").length === 5 && full.marks.log === 5);
  const delta = await st.pull("Log.Holder", { marks: { log: 3 } });
  ok("a fresh mark gets the delta past it", delta.ok === true && delta.full === false && delta.content.log === "l4\nl5" && delta.marks.log === 5);
  const empty = await st.pull("Log.Holder", { marks: { log: 5 } });
  ok("the same mark = an empty delta (nothing new)", empty.ok === true && empty.full === false && empty.content.log === "");
  const stale = await st.pull("Log.Holder", { marks: { log: 99 } });
  ok("a stale mark self-heals to FULL", stale.ok === true && stale.full === true && stale.content.log.includes("l5"));
  const odd = await st.pull("Log.Holder", { marks: { log: "x" } });
  ok("an unintelligible mark is FULL", odd.ok === true && odd.full === true);
  ok("an unflagged element stays whole", delta.content.a === 5 && !("a" in delta.marks));
  st.register("Log.Holder", { a: 5, log: "l1\nl2\nl3\nl4\nl5\nl6" }, { serving: { log: "delta" } });
  const appended = await st.pull("Log.Holder", { marks: { log: 5 } });
  ok("an appended line lands in the delta", appended.content.log === "l6");
  st.register("Queue.Holder", { queue: [1, 2, 3] }, { serving: { queue: "delta" } });
  const qfull = await st.pull("Queue.Holder");
  ok("an array serves whole with its count", qfull.marks.queue === 3);
  const qdelta = await st.pull("Queue.Holder", { marks: { queue: 1 } });
  ok("an array serves past the mark", JSON.stringify(qdelta.content.queue) === "[2,3]" && qdelta.marks.queue === 3);
  const seen = [];
  st.register("Live.One", {}, { pull: (r) => {
    seen.push(r);
    return { echo: true, log: "a\nb\nc" };
  }, serving: { log: "delta" } });
  const liveFull = await st.pull("Live.One");
  ok("a recipe answers, flags still serve", liveFull.ok === true && liveFull.full === true && liveFull.content.log === "a\nb\nc");
  const liveDelta = await st.pull("Live.One", { marks: { log: 1 } });
  ok("a recipe-fed element deltas too", liveDelta.content.log === "b\nc");
  ok("the recipe saw the resolved name + the ask", seen[1].name === "Live.One" && seen[1].asked === "Live.One" && seen[1].marks.log === 1);
  const child = createStateRegistry();
  child.register("A", { v: 7 });
  st.register("Node.A", child);
  const viaDoor = await st.pull("Node.A");
  const doorEnvelope = viaDoor.content;
  ok("a registered door answers pulls itself (the child registry answers under its own name)", viaDoor.ok === true && doorEnvelope.ok === true && doorEnvelope.content.v === 7);
  st.register("Node.B", {}, { pull: async (r) => {
    const inner = await child.pull("A", { marks: r.marks });
    return inner.ok ? shaped(inner.content, { full: inner.full, marks: inner.marks }) : shaped({ missing: true });
  } });
  const viaRelay = await st.pull("Node.B");
  ok("a shaped relay follows the nesting", viaRelay.ok === true && viaRelay.content.v === 7);
  const kinds = [];
  const off = st.on((e) => kinds.push(e));
  const st2 = { alive: true };
  st.register("Ephemeral.Thing", { x: 1 }, { alive: () => st2.alive });
  ok("a live registrant stays", st.discover("Ephemeral").entries.length === 1);
  st2.alive = false;
  ok("a dead registrant is popped on the walk", st.discover("Ephemeral").entries.length === 0);
  ok("the pop is a dropped event (gone)", kinds.some((e) => e.kind === "dropped" && e.path === "Ephemeral.Thing" && e.reason === "gone"));
  st.register("Throwing.Thing", { x: 1 }, { alive: () => {
    throw new Error("gone");
  } });
  ok("a throwing liveness check is gone too", st.discover("Throwing").entries.length === 0);
  off();
  const countAfterOff = kinds.length;
  st.register("Quiet.Thing", {});
  ok("unsubscribe stops the flow", kinds.length === countAfterOff);
  const off2 = st.on((e) => kinds.push(e));
  ok("drop answers true", st.drop("Quiet.Thing") === true);
  ok("a second drop answers false", st.drop("Quiet.Thing") === false);
  ok("the explicit drop carries its reason", kinds.some((e) => e.kind === "dropped" && e.reason === "explicit"));
  st.register("Deep.Leaf.One", {});
  ok("drop resolves by unique leaf", st.drop("Leaf.One") === true);
  off2();
  const withStanding = st.register("Standing.Entry", { n: 1 }, { render: { as: "table" }, update: { every: "10s" } });
  ok("the render map is flagged, not read", withStanding.hasRender === true && withStanding.hasUpdate === true);
  ok("summary counts what is held", st.summary().entries === st.discover().entries.length && st.summary().changes > 0, JSON.stringify(st.summary()));
  const rung = st.register("Rung.Child", { mounted: true }, { tier: "app", parent: "Rung.Node" });
  ok("the rung rides on the info", rung.tier === "app" && rung.parent === "Rung.Node", JSON.stringify(rung));
  ok("a re-register that only changes the rung is not a no-op", st.register("Rung.Child", { mounted: true }, { tier: "lan", parent: "Rung.Node" }).tier === "lan");
  st.register("Rung.Node", { name: "the node" }, { tier: "node" });
  const tree = st.tree("Rung.Node");
  ok("tree answers self with its rung and age", tree.ok === true && tree.self.tier === "node" && tree.self.ageS >= 0, JSON.stringify(tree));
  ok("tree lists the entry that names it as parent", tree.ok === true && tree.children.some((c) => c.name === "Rung.Child" && c.kind === "entry" && c.tier === "lan"));
  ok("tree counts what it listed", tree.ok === true && tree.counts.children === tree.children.length && tree.counts.local === 1);
  st.register("Rung.Dir", {
    child: { kind: "link", to: "http://127.0.0.1:9", as: "Rung.Node" },
    plain: "not a link"
  }, { tier: "node" });
  const dir = st.tree("Rung.Dir");
  ok("tree lists a link VALUE as a child with its url and key", dir.ok === true && dir.children.some((c) => c.key === "child" && c.kind === "link" && c.url === "http://127.0.0.1:9" && c.name === "Rung.Node"), JSON.stringify(dir));
  ok("tree ignores a plain value", dir.ok === true && !dir.children.some((c) => c.key === "plain"));
  ok("tree refuses an absent name with a code", st.tree("No.Such.Entry").ok === false);
  const childTree = st.tree("Rung.Child");
  ok("tree reads up and says whether the parent is here", childTree.ok === true && childTree.parent?.name === "Rung.Node" && childTree.parent.here === true && childTree.parent.tier === "node");
  st.register("Dir.One", {
    live: { kind: "link", to: "http://127.0.0.1:9", as: "Rung.Node" },
    unnamed: { kind: "link", to: "http://127.0.0.1:9" },
    plain: 42
  });
  const only = await st.pull("Dir.One", { links: "only" });
  const onlyContent = only.content;
  const onlyLinks = only.links;
  ok("links:only leaves every pointer exactly as handed in", only.ok === true && onlyContent.live.ok === void 0 && onlyContent.live.to === "http://127.0.0.1:9");
  ok("links:only still reports what it saw", onlyLinks.mode === "only" && onlyLinks.seen === 2 && onlyLinks.resolved === 0 && onlyLinks.skipped === 2, JSON.stringify(onlyLinks));
  const followed = await st.pull("Dir.One");
  const followedContent = followed.content;
  const followedLinks = followed.links;
  ok("links:follow asks and annotates the refusal, never leaves a hole", followed.ok === true && followedContent.live.ok === false && typeof followedContent.live.why === "string" && followedContent.live.to === "http://127.0.0.1:9", JSON.stringify(followedContent.live));
  ok("links:follow marks a link with no name as no_name", followedContent.unnamed.ok === false && followedContent.unnamed.why === "no_name");
  ok("links:follow leaves plain values alone", followed.content.plain === 42);
  ok("the report counts resolved/failed/skipped", followedLinks.mode === "follow" && followedLinks.seen === 2 && followedLinks.failed === 2 && followedLinks.resolved === 0, JSON.stringify(followedLinks));
  const shallow = await st.pull("Dir.One", { depth: 0 });
  ok("depth 0 counts and dereferences nothing", shallow.links.skipped === 2 && shallow.content.live.ok === void 0);
  const budgeted = await st.pull("Dir.One", { maxLinks: 0 });
  ok("a spent budget is typed, not silent", budgeted.content.live.why === "budget" && budgeted.links.skipped === 1 && budgeted.links.failed === 1);
  st.register("Ptr.Node", { kind: "link", to: "http://127.0.0.1:9" });
  const ptrOnly = await st.pull("Ptr.Node", { links: "only" });
  ok("an entry-level link answers as data under links:only", ptrOnly.ok === true && ptrOnly.content.kind === "link");
  const ptrFollow = await st.pull("Ptr.Node");
  ok(
    "an entry-level link is the pointer, never annotated",
    ptrFollow.ok === true && ptrFollow.content.ok === void 0 && ptrFollow.content.why === void 0 && ptrFollow.links === void 0,
    JSON.stringify(ptrFollow).slice(0, 200)
  );
  const behind = await st.pull("Ptr.Node.something", { links: "only" });
  ok("links:only does not walk a name behind a link", behind.ok === false && behind.code === "no_such_entry", JSON.stringify(behind));
  const failed = results.filter((r) => r.startsWith("FAIL"));
  console.log(`[stateRegistry] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join("\n"));
}
export {
  State,
  createStateRegistry,
  isShapedReply,
  runTests,
  shaped
};
//# sourceMappingURL=stateRegistry.js.map

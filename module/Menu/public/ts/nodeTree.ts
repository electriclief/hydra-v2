/**
 * @module nodeTree
 * @description THE NODE TREE — one parse of State that answers, at a glance, what every node is,
 *              whether it is up, what it is running, what it is waiting as, its progress and when
 *              that progress last moved, plus the services it can switch to. It reads registries,
 *              never files: this node's State, the link each peer publishes for itself, and the
 *              `pm.summary` the root writes. No probe, no join.json, no per-module knowledge.
 * @intent The operator should not have to ask an agent to assemble this by hand. An 8B model with
 *         one MCP call must get the whole picture; a human must get it in the Menu without reading
 *         a log. Everything here is derived from entries whose names are conventions, and every
 *         absence is typed — a missing registry is `gone`, not an empty row.
 */

// --- Interface Definitions ---

/** What one node is doing, in the operator's words: running, waiting, or nothing. */
export interface NodeDoing {
  kind: 'mining' | 'scheduled' | 'running' | 'waiting' | 'idle' | 'unknown';
  label: string;
  detail: string | null;
}

/** Progress is whatever the node last said about itself — never invented, always dated. */
export interface NodeProgress {
  label: string;
  pct: number | null;
  detail: string | null;
  at: string | null;
  ageS: number | null;
  source: string;
}

export interface NodeLifeRow {
  id: string;
  name: string;
  life: string;
  pid: number | null;
  ageS: number | null;
  chars: number | null;
}

export interface NodeServiceRow {
  name: string;
  what: string | null;
  ready: boolean;
  provider: string | null;
  modes: string[];
}

export interface NodeMiner {
  readable: boolean;
  miner: string | null;
  algo: string | null;
  hashrate: string | null;
  accepted: number | null;
  rejected: number | null;
  pool: string | null;
  poolConnected: boolean | null;
  cards: number;
  why: string | null;
  at: string | null;
  /** The address the box itself stated (agents report it every cycle, because DHCP moves). */
  ip: string | null;
  hostname: string | null;
  source: string | null;
}

/** The update verdict this node published as node.<ref>.update (by update-daily.mjs or the Menu's Check for update). */
export interface NodeUpdate {
  at: string | null;
  local: string | null;
  remote: string | null;
  behind: number | null;
  ahead: number | null;
  dirty: boolean | null;
  dirtyFiles: number | null;
  updateAvailable: boolean | null;
  verdict: string | null;
  note: string | null;
}

export interface NodeTreeRow {
  ref: string;
  /** The node's own name (node.<ref>.id.name) — what the operator calls it. */
  name: string | null;
  /** false = known to State only through its miner reading (a box with no Hydra registry). */
  registry: boolean;
  url: string;
  self: boolean;
  up: boolean;
  verdict: 'up' | 'stale' | 'gone' | 'unreachable' | 'unknown' | 'miner';
  reason: string | null;
  /** Seconds since the observer last heard anything (from node.<self>.observed.<peer>). */
  seenAgeS: number | null;
  /** How many observation ticks the LAN has missed (null when nobody observed this node). */
  misses: number | null;
  /** Seconds since this node's own heartbeat (node.<ref>.cycle). */
  heartbeatAgeS: number | null;
  build: { rev: string | null; dirty: boolean | null };
  update: NodeUpdate | null;
  doing: NodeDoing;
  progress: NodeProgress | null;
  miner: NodeMiner | null;
  running: { count: number; lives: NodeLifeRow[] };
  services: { installed: number; ready: number; list: NodeServiceRow[] };
  shelf: { rev: string | null; files: number | null } | null;
  error: string | null;
}

export interface NodeTree {
  ok: true;
  at: string;
  self: string | null;
  counts: { nodes: number; up: number; running: number; services: number; servicesReady: number };
  nodes: NodeTreeRow[];
}

export interface NodeTreeOptions {
  /** This node's State, e.g. http://127.0.0.1:8127. */
  stateUrl: string;
  /** How long one upstream ask may take (default 1200 ms) — a dead peer costs one timeout, not the page. */
  timeoutMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable for tests; defaults to Date.now(). */
  now?: () => number;
}

// --- Function Definitions ---

const cleanBase = (url: string): string => String(url || '').replace(/\/+$/, '');

const ageOf = (iso: unknown, now: number): number | null => {
  const t = typeof iso === 'string' ? Date.parse(iso) : typeof iso === 'number' ? iso : NaN;
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / 1000));
};

const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** One JSON GET with a hard deadline. Failures are typed, never thrown. */
async function ask(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const res = await fetchImpl(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `http ${res.status}` };
    return { ok: true, body: (await res.json()) as unknown };
  } catch (err) {
    const e = err as { name?: string; message?: string };
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : e.message || 'unreachable' };
  }
}

/** A pull of one entry; `links:only` because the tree wants facts, not fan-out. */
async function pull(
  fetchImpl: typeof fetch,
  base: string,
  name: string,
  timeoutMs: number,
): Promise<Record<string, unknown> | null> {
  const answer = await ask(fetchImpl, `${base}/api/state/pull?name=${encodeURIComponent(name)}&links=only`, timeoutMs);
  if (!answer.ok) return null;
  const body = asObject(answer.body);
  if (!body || body.ok !== true) return null;
  return asObject(body.content);
}

/** The registry's own listing: paths, ages and shapes, one call. */
async function listing(
  fetchImpl: typeof fetch,
  base: string,
  timeoutMs: number,
): Promise<{ paths: Set<string>; entries: Array<{ path: string; updatedAt?: string; tier?: string | null }> } | null> {
  const answer = await ask(fetchImpl, `${base}/api/state`, timeoutMs);
  if (!answer.ok) return null;
  const body = asObject(answer.body);
  const entries = Array.isArray(body?.entries) ? (body?.entries as Array<{ path: string; updatedAt?: string }>) : [];
  return { paths: new Set(entries.map((e) => e.path)), entries };
}

function servicesOf(content: Record<string, unknown> | null): NodeServiceRow[] {
  const box = asObject(content?.services) ?? {};
  const rows: NodeServiceRow[] = [];
  for (const [key, value] of Object.entries(box)) {
    const svc = asObject(value);
    if (!svc) continue;
    rows.push({
      name: typeof svc.name === 'string' ? svc.name : key,
      what: typeof svc.what === 'string' ? svc.what : null,
      ready: svc.ready === true,
      provider: typeof svc.provider === 'string' ? svc.provider : null,
      modes: Array.isArray(svc.modes) ? (svc.modes as unknown[]).map(String) : [],
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

function livesOf(summary: Record<string, unknown> | null): { count: number; lives: NodeLifeRow[] } {
  if (!summary) return { count: 0, lives: [] };
  const counts = asObject(summary.counts);
  const raw = Array.isArray(summary.lives) ? (summary.lives as Array<Record<string, unknown>>) : [];
  const lives: NodeLifeRow[] = raw
    .filter((l) => l && typeof l.id === 'string')
    .map((l) => ({
      id: String(l.id),
      name: typeof l.name === 'string' ? l.name : String(l.id),
      life: typeof l.life === 'string' ? l.life : 'unknown',
      pid: typeof l.pid === 'number' ? l.pid : null,
      ageS: typeof l.ageS === 'number' ? l.ageS : null,
      chars: typeof l.chars === 'number' ? l.chars : null,
    }));
  const running = typeof counts?.running === 'number' ? counts.running : lives.filter((l) => l.life === 'running' || l.life === 'starting').length;
  return { count: running, lives };
}

/** A miner reading as the tree shows it — MinerState's `node.<ref>.miner`, normalised. */
function minerOf(content: Record<string, unknown> | null): NodeMiner | null {
  if (!content) return null;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    readable: content.readable === true,
    miner: typeof content.miner === 'string' ? content.miner : null,
    algo: typeof content.algo === 'string' ? content.algo : null,
    hashrate: typeof content.hashrate === 'string' ? content.hashrate : null,
    accepted: num(content.accepted),
    rejected: num(content.rejected),
    pool: typeof content.pool === 'string' ? content.pool : null,
    poolConnected: typeof content.pool_connected === 'boolean' ? content.pool_connected : null,
    cards: Array.isArray(content.cards) ? content.cards.length : 0,
    why: typeof content.why === 'string' ? content.why : null,
    at: typeof content.at === 'string' ? content.at : null,
    ip: typeof content.ip === 'string' ? content.ip : typeof content.host === 'string' ? content.host : null,
    hostname: typeof content.hostname === 'string' ? content.hostname : null,
    source: typeof content.source === 'string' ? content.source : null,
  };
}

/** node.<ref>.update — the git verdict a node publishes about itself, normalised. Never invented. */
function updateOf(content: Record<string, unknown> | null): NodeUpdate | null {
  if (!content) return null;
  const local = asObject(content.local);
  const remote = asObject(content.remote);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    at: typeof content.at === 'string' ? content.at : null,
    local: typeof local?.short === 'string' ? local.short : null,
    remote: typeof remote?.short === 'string' ? remote.short : null,
    behind: num(content.behind),
    ahead: num(content.ahead),
    dirty: typeof content.dirty === 'boolean' ? content.dirty : null,
    dirtyFiles: num(content.dirtyFiles),
    updateAvailable: typeof content.updateAvailable === 'boolean' ? content.updateAvailable : null,
    verdict: typeof content.verdict === 'string' ? content.verdict : null,
    note: typeof content.note === 'string' ? content.note : typeof content.error === 'string' ? content.error : null,
  };
}

function minerDoing(m: NodeMiner): NodeDoing {
  const bits = [m.algo ?? 'mining', m.hashrate, m.accepted !== null ? `${m.accepted} accepted` : null, m.miner].filter(Boolean) as string[];
  return { kind: 'mining', label: bits[0] ?? 'mining', detail: bits.slice(1).join(' · ') || null };
}

function minerProgress(m: NodeMiner, now: number): NodeProgress {
  return {
    label: m.algo ?? 'mining',
    pct: null,
    detail: [m.hashrate, m.accepted !== null ? `${m.accepted} accepted` : null, m.rejected ? `${m.rejected} rejected` : null, m.pool].filter(Boolean).join(' · ') || null,
    at: m.at,
    ageS: ageOf(m.at, now),
    source: 'miner',
  };
}

/** The host part of a registry url, the key miner readings are joined on (a miner's ref differs per box). */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** What a node is doing, from the most specific signal it publishes. */
function doingOf(input: {
  standby: Record<string, unknown> | null;
  idle: Record<string, unknown> | null;
  scheduler: Record<string, unknown> | null;
  running: number;
  lives: NodeLifeRow[];
  up: boolean;
}): NodeDoing {
  if (!input.up) return { kind: 'unknown', label: 'no answer', detail: null };
  const standby = input.standby;
  const mode = typeof standby?.mode === 'string' ? standby.mode : null;
  if (mode === 'mining' || standby?.miner === true) {
    const label = typeof standby?.standby === 'string' ? standby.standby : 'mining';
    return { kind: 'mining', label: 'mining', detail: label };
  }
  const running = typeof input.scheduler?.running === 'number' ? input.scheduler.running : 0;
  const queued = typeof input.scheduler?.queued === 'number' ? input.scheduler.queued : 0;
  if (running > 0) return { kind: 'scheduled', label: 'job running', detail: queued ? `${queued} queued` : null };
  if (queued > 0) return { kind: 'scheduled', label: `${queued} queued`, detail: null };
  // A door is not a job: when the node says what it is waiting to do, that is the answer, even though
  // its own doors are running. The process count rides beside it as a number, not as the headline.
  if (mode === 'idle' || standby) {
    const grace = typeof standby?.grace === 'number' ? standby.grace : typeof standby?.after === 'number' ? standby.after : null;
    const idleSince = typeof standby?.idleSince === 'string' ? standby.idleSince : null;
    const label = typeof standby?.standby === 'string' ? standby.standby : null;
    return {
      kind: 'waiting',
      label: 'idle, waiting',
      detail: [label ? `would run ${label}` : null, grace ? `after ${grace}s idle` : null, idleSince ? `idle since ${idleSince}` : null].filter(Boolean).join(' · ') || null,
    };
  }
  // The Scheduler's own idle-service entry: the second way a node says what it is waiting to do.
  const idleEntry = input.idle;
  if (idleEntry) {
    const label = typeof idleEntry.label === 'string' ? idleEntry.label : null;
    const after = typeof idleEntry.after === 'number' ? idleEntry.after : null;
    const queuedIdle = typeof idleEntry.queued === 'number' ? idleEntry.queued : 0;
    const runningIdle = typeof idleEntry.running === 'number' ? idleEntry.running : 0;
    return {
      kind: 'waiting',
      label: idleEntry.idle === true ? 'idle, waiting' : 'idle service running',
      detail: [
        label ? `would run ${label}` : null,
        after ? `after ${after}s idle` : null,
        runningIdle ? `${runningIdle} running` : null,
        queuedIdle ? `${queuedIdle} queued` : null,
      ].filter(Boolean).join(' · ') || null,
    };
  }
  if (input.running > 0) {
    const names = input.lives.filter((l) => l.life === 'running' || l.life === 'starting').map((l) => l.name);
    return { kind: 'running', label: `${input.running} running`, detail: names.slice(0, 6).join(', ') + (names.length > 6 ? '…' : '') };
  }
  return { kind: 'idle', label: 'nothing running', detail: null };
}

/** Progress: the dated claim the node makes about itself, else the scheduler's own numbers. */
function progressOf(input: {
  progress: Record<string, unknown> | null;
  scheduler: Record<string, unknown> | null;
  standby: Record<string, unknown> | null;
  idle: Record<string, unknown> | null;
  now: number;
  up: boolean;
}): NodeProgress | null {
  if (!input.up) return null;
  const p = input.progress;
  if (p) {
    const pctRaw = p.pct;
    return {
      label: typeof p.label === 'string' ? p.label : 'progress',
      pct: typeof pctRaw === 'number' && Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : null,
      detail: typeof p.detail === 'string' ? p.detail : typeof p.note === 'string' ? p.note : null,
      at: typeof p.at === 'string' ? p.at : null,
      ageS: ageOf(p.at, input.now),
      source: 'node.<ref>.progress',
    };
  }
  const s = input.scheduler;
  const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
  const live = s && (num(s.running) > 0 || num(s.queued) > 0);
  if (s && live) {
    const parts = [
      `${num(s.running)} running`,
      `${num(s.queued)} queued`,
      `${num(s.done)} done`,
      num(s.failed) > 0 ? `${num(s.failed)} failed` : null,
    ].filter(Boolean);
    return { label: 'scheduler', pct: null, detail: parts.join(' · '), at: typeof s.at === 'string' ? s.at : null, ageS: ageOf(s.at, input.now), source: 'scheduler' };
  }
  const standby = input.standby;
  if (standby && typeof standby.at === 'string') {
    return {
      label: typeof standby.standby === 'string' ? standby.standby : 'idle service',
      pct: null,
      detail: typeof standby.mode === 'string' ? `mode ${standby.mode}` : null,
      at: standby.at,
      ageS: ageOf(standby.at, input.now),
      source: 'standby',
    };
  }
  const idle = input.idle;
  if (idle && typeof idle.at === 'string') {
    const label = typeof idle.label === 'string' ? idle.label : 'idle service';
    return {
      label,
      pct: null,
      detail: idle.idle === true ? 'waiting for the grace window' : 'booking in progress',
      at: idle.at,
      ageS: ageOf(idle.at, input.now),
      source: 'idle',
    };
  }
  // Nothing live and no idle service: the scheduler's history is the only dated fact left.
  if (s && (num(s.done) > 0 || num(s.failed) > 0)) {
    return {
      label: 'scheduler (last)',
      pct: null,
      detail: [`${num(s.done)} done`, num(s.failed) > 0 ? `${num(s.failed)} failed` : null].filter(Boolean).join(' · '),
      at: typeof s.at === 'string' ? s.at : null,
      ageS: ageOf(s.at, input.now),
      source: 'scheduler',
    };
  }
  return null;
}

/** One node's row from its own registry — the same code for this box and every peer. */
async function readNode(
  fetchImpl: typeof fetch,
  opts: {
    base: string;
    ref: string;
    self: boolean;
    timeoutMs: number;
    now: number;
    observed: Record<string, unknown> | null;
    /** The miner reading whose host matches this node, when MinerState published one. */
    miner?: Record<string, unknown> | null;
  },
): Promise<NodeTreeRow> {
  const { base, ref, timeoutMs, now } = opts;
  const miner = minerOf(opts.miner ?? null);
  const list = await listing(fetchImpl, base, timeoutMs);
  if (!list) {
    const observed = opts.observed;
    const verdictRaw = typeof observed?.verdict === 'string' ? observed.verdict : null;
    const reads = miner?.readable === true;
    const verdict = (reads ? 'miner' : verdictRaw === 'up' ? 'stale' : verdictRaw === 'stale' ? 'stale' : 'gone') as NodeTreeRow['verdict'];
    return {
      ref,
      name: null,
      registry: false,
      url: base,
      self: opts.self,
      up: reads,
      verdict,
      reason: reads ? 'no registry, but the miner answers' : typeof observed?.reason === 'string' ? observed.reason : 'no answer',
      seenAgeS: ageOf(observed?.seenAt ?? observed?.at, now),
      misses: typeof observed?.misses === 'number' ? observed.misses : null,
      heartbeatAgeS: null,
      build: { rev: null, dirty: null },
      update: null,
      doing: reads && miner ? minerDoing(miner) : miner ? { kind: 'unknown', label: 'no miner answer', detail: miner.why } : { kind: 'unknown', label: 'no answer', detail: null },
      progress: reads && miner ? minerProgress(miner, now) : null,
      miner,
      running: { count: 0, lives: [] },
      services: { installed: 0, ready: 0, list: [] },
      shelf: null,
      error: 'registry did not answer',
    };
  }

  const has = (suffix: string): boolean => list.paths.has(`node.${ref}.${suffix}`);
  const read = async (suffix: string): Promise<Record<string, unknown> | null> =>
    has(suffix) ? pull(fetchImpl, base, `node.${ref}.${suffix}`, timeoutMs) : null;

  const [id, cycle, scheduler, standby, idle, services, shelf, build, update, progress, active, summary] = await Promise.all([
    read('id'),
    read('cycle'),
    read('scheduler'),
    read('standby'),
    read('idle'),
    read('services'),
    read('shelf'),
    read('build'),
    read('update'),
    read('progress'),
    read('active'),
    list.paths.has('pm.summary') ? pull(fetchImpl, base, 'pm.summary', timeoutMs) : null,
  ]);

  const { count, lives } = livesOf(summary);
  const serviceRows = servicesOf(services);
  const ready = serviceRows.filter((s) => s.ready).length;
  const heartbeatAt = typeof cycle?.at === 'number' ? cycle.at : typeof cycle?.at === 'string' ? cycle.at : null;
  const heartbeatAgeS = heartbeatAt === null ? null : ageOf(heartbeatAt, now);
  const observedCycle = opts.observed;
  // Answering the registry IS being up. A heartbeat that exists and is old makes it stale; a node that
  // publishes no heartbeat is still up, and the row says so rather than borrowing a verdict.
  const verdict: NodeTreeRow['verdict'] = heartbeatAgeS === null || heartbeatAgeS <= 120 ? 'up' : 'stale';
  const reason = heartbeatAgeS === null ? 'registry answered, no heartbeat published' : heartbeatAgeS > 120 ? `beat ${heartbeatAgeS}s old` : null;

  // A readable miner is the most specific truth about what a box is doing, ahead of any standby guess.
  const mining = miner?.readable === true;
  const baseDoing = doingOf({ standby, idle, scheduler, running: count, lives, up: true });
  const baseProgress = progressOf({ progress, scheduler, standby, idle, now, up: true });
  // A service the switchboard is serving (or loading) owns the card; the standby branch is then describing what
  // the node would do WITHOUT it, which is not the answer to "what is it doing".
  const switchState = typeof active?.state === 'string' ? active.state : null;
  const switchDoing: NodeDoing | null = active && typeof active.service === 'string'
    && (switchState === 'serving' || switchState === 'loading')
    ? {
        kind: 'running',
        label: switchState === 'loading' ? `loading ${active.service}` : String(active.service),
        detail: [typeof active.model === 'string' ? active.model.split(/[\\/]/).pop() : null,
                 active.port ? `:${active.port}` : null].filter(Boolean).join(' · ') || null,
      }
    : null;
  const doing = switchDoing ?? (mining && miner ? minerDoing(miner) : baseDoing);

  return {
    ref: typeof id?.ref === 'string' ? id.ref : ref,
    name: typeof id?.name === 'string' && id.name.trim() ? id.name.trim() : null,
    registry: true,
    url: base,
    self: opts.self,
    up: true,
    verdict,
    reason,
    seenAgeS: ageOf(observedCycle?.seenAt ?? observedCycle?.at, now),
    misses: typeof observedCycle?.misses === 'number' ? observedCycle.misses : null,
    heartbeatAgeS,
    build: {
      rev: typeof build?.rev === 'string' ? build.rev : null,
      dirty: typeof build?.dirty === 'boolean' ? build.dirty : null,
    },
    update: updateOf(update),
    doing,
    progress: mining && miner ? minerProgress(miner, now) : baseProgress,
    miner,
    running: { count, lives },
    services: { installed: serviceRows.length, ready, list: serviceRows },
    shelf: shelf ? { rev: typeof shelf.rev === 'string' ? shelf.rev : null, files: typeof shelf.files === 'number' ? shelf.files : null } : null,
    error: null,
  };
}

/**
 * Build the tree: this node, every peer it knows by link, and the ladder in one object.
 * Peers are read in parallel; a dead one costs one timeout and becomes a typed row.
 */
export async function buildNodeTree(options: NodeTreeOptions): Promise<NodeTree> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(250, options.timeoutMs ?? 1200);
  const now = (options.now ?? Date.now)();
  const base = cleanBase(options.stateUrl);
  const at = new Date(now).toISOString();

  const selfList = await listing(fetchImpl, base, timeoutMs);
  if (!selfList) {
    return { ok: true, at, self: null, counts: { nodes: 0, up: 0, running: 0, services: 0, servicesReady: 0 }, nodes: [] };
  }

  // Who am I, and who else is there? A peer is a link entry exactly one segment under `node`.
  const selfRefMatch = Array.from(selfList.paths)
    .map((p) => /^node\.([^.]+)\.id$/.exec(p))
    .find((m) => m !== null);
  const selfRef = selfRefMatch ? selfRefMatch[1] : null;

  const peerRefs = selfList.entries
    .map((e) => /^node\.([^.]+)$/.exec(e.path))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m[1]);

  // MinerState publishes node.<ref>.miner for every mining box — including boxes with no Hydra registry,
  // which is how miner1 / ReX / Richard get a row at all. Joined on HOST, because a miner's ref and the
  // node's own ref are not the same string (gtx1660 vs 1660, gvtx980 vs gtx-980ti).
  const minerRefs = Array.from(new Set(
    selfList.entries
      .map((e) => /^node\.([^.]+)\.miner$/.exec(e.path))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => m[1]),
  ));
  const minerReadings = new Map<string, Record<string, unknown>>();
  await Promise.all(
    minerRefs.map(async (ref) => {
      const reading = await pull(fetchImpl, base, `node.${ref}.miner`, timeoutMs);
      if (reading) minerReadings.set(ref, reading);
    }),
  );
  const minerByHost = new Map<string, Record<string, unknown>>();
  const minerByRef = new Map<string, Record<string, unknown>>();
  for (const [ref, reading] of minerReadings) {
    minerByRef.set(ref, reading);
    if (typeof reading.node === 'string') minerByRef.set(reading.node, reading);
    if (typeof reading.host === 'string') minerByHost.set(reading.host, reading);
    if (typeof reading.ip === 'string') minerByHost.set(reading.ip, reading);
  }
  const minerFor = (url: string): Record<string, unknown> | null => {
    const host = url ? hostOf(url) : null;
    return host ? minerByHost.get(host) ?? null : null;
  };
  const minerForRef = (ref: string): Record<string, unknown> | null => minerByRef.get(ref) ?? null;

  const observedEntries = new Map<string, Record<string, unknown>>();
  if (selfRef) {
    await Promise.all(
      peerRefs.map(async (peer) => {
        const observed = await pull(fetchImpl, base, `node.${selfRef}.observed.${peer}`, timeoutMs);
        if (observed) observedEntries.set(peer, observed);
      }),
    );
  }

  const peerRows = await Promise.all(
    peerRefs.map(async (peer) => {
      const link = await pull(fetchImpl, base, `node.${peer}`, timeoutMs);
      const to = typeof link?.to === 'string' ? link.to : null;
      if (!to) {
        return {
          ref: peer, name: null, registry: false, url: '', self: false, up: false, verdict: 'unknown' as const, reason: 'link names no registry',
          seenAgeS: null, misses: null, heartbeatAgeS: null, build: { rev: null, dirty: null }, update: null,
          doing: { kind: 'unknown' as const, label: 'no address', detail: null }, progress: null, miner: null,
          running: { count: 0, lives: [] }, services: { installed: 0, ready: 0, list: [] }, shelf: null, error: 'link names no registry',
        } satisfies NodeTreeRow;
      }
      return readNode(fetchImpl, {
        base: cleanBase(to),
        ref: peer,
        self: false,
        timeoutMs,
        now,
        observed: observedEntries.get(peer) ?? null,
        miner: minerFor(to) ?? minerForRef(peer),
      });
    }),
  );

  const selfRow = selfRef
    ? await readNode(fetchImpl, { base, ref: selfRef, self: true, timeoutMs, now, observed: null, miner: minerFor(base) })
    : null;

  // A mining box with no registry of its own still gets a row: the wrapper's reading is the only truth.
  const matchedHosts = new Set<string>();
  for (const row of [...(selfRow ? [selfRow] : []), ...peerRows]) {
    const host = row.url ? hostOf(row.url) : null;
    if (host) matchedHosts.add(host);
    if (row.miner?.ip) matchedHosts.add(row.miner.ip);
  }
  const minerRows: NodeTreeRow[] = [];
  for (const [ref, reading] of minerReadings) {
    const host = typeof reading.host === 'string' ? reading.host : null;
    if (host && matchedHosts.has(host)) continue;
    const miner = minerOf(reading);
    const readable = miner?.readable === true;
    minerRows.push({
      ref,
      name: null,
      registry: false,
      url: host ? `http://${host}:8127` : '',
      self: false,
      up: readable,
      verdict: readable ? 'miner' : 'gone',
      reason: readable ? 'miner readable · no Hydra registry on this box' : miner?.why ?? 'miner not answering',
      seenAgeS: null,
      misses: null,
      heartbeatAgeS: null,
      build: { rev: null, dirty: null },
      update: null,
      doing: readable && miner ? minerDoing(miner) : { kind: 'unknown', label: 'no miner answer', detail: null },
      progress: readable && miner ? minerProgress(miner, now) : null,
      miner,
      running: { count: 0, lives: [] },
      services: { installed: 0, ready: 0, list: [] },
      shelf: null,
      error: readable ? null : 'no registry and no miner reading',
    });
  }

  const sortRows = (rows: NodeTreeRow[]): NodeTreeRow[] =>
    rows.sort((a, b) => Number(b.self) - Number(a.self) || Number(b.up) - Number(a.up) || (a.name ?? a.ref).localeCompare(b.name ?? b.ref));
  const nodes = [...(selfRow ? [selfRow] : []), ...sortRows([...peerRows, ...minerRows])];
  return {
    ok: true,
    at,
    self: selfRef,
    counts: {
      nodes: nodes.length,
      up: nodes.filter((n) => n.up).length,
      running: nodes.reduce((sum, n) => sum + n.running.count, 0),
      services: nodes.reduce((sum, n) => sum + n.services.installed, 0),
      servicesReady: nodes.reduce((sum, n) => sum + n.services.ready, 0),
    },
    nodes,
  };
}

/** The tree as plain lines — what an 8B model and a terminal both read without a parser. */
export function treeText(tree: NodeTree): string {
  const lines: string[] = [];
  const beat = (row: NodeTreeRow): string => {
    if (!row.up) return row.reason ?? 'no answer';
    const bits = [row.doing.label];
    if (row.doing.detail) bits.push(row.doing.detail);
    if (row.doing.kind !== 'running' && row.running.count) bits.push(`${row.running.count} processes`);
    if (row.services.installed) bits.push(`${row.services.ready}/${row.services.installed} services ready`);
    if (row.miner?.ip && row.miner.readable) bits.push(`at ${row.miner.ip}`);
    if (row.heartbeatAgeS !== null) bits.push(`beat ${row.heartbeatAgeS}s`);
    return bits.join(' · ');
  };
  lines.push(`HYDRA TREE ${tree.at}${tree.self ? ` · self ${tree.self}` : ''}`);
  lines.push(`${tree.counts.up}/${tree.counts.nodes} nodes up · ${tree.counts.running} running · ${tree.counts.servicesReady}/${tree.counts.services} services ready`);
  for (const row of tree.nodes) {
    lines.push('');
    const label = row.name ?? row.ref;
    const alt = row.name && row.name !== row.ref ? ` [${row.ref}]` : '';
    const state = !row.registry && row.up ? 'MINER' : row.up ? 'UP' : 'DOWN';
    lines.push(`${label}${alt}${row.self ? ' (this node)' : ''}  ${state}  ${beat(row)}`);
    if (row.progress) {
      const pct = row.progress.pct === null ? '' : ` ${row.progress.pct}%`;
      const age = row.progress.ageS === null ? '' : ` · updated ${row.progress.ageS}s ago`;
      lines.push(`  progress: ${row.progress.label}${pct}${row.progress.detail ? ` — ${row.progress.detail}` : ''}${age}`);
    }
    if (row.running.lives.length) {
      const names = row.running.lives.filter((l) => l.life === 'running' || l.life === 'starting').map((l) => l.name);
      lines.push(`  running: ${names.length ? names.join(', ') : 'none'}`);
    }
    if (row.services.list.length) {
      lines.push(`  services: ${row.services.list.map((s) => `${s.name}${s.ready ? '*' : ''}`).join(', ')}   (* ready)`);
    }
    if (!row.up && row.seenAgeS !== null) lines.push(`  last checked: ${row.seenAgeS}s ago${row.misses ? ` · ${row.misses} misses` : ''}`);
  }
  return lines.join('\n');
}

// --- Built-in Test Suite ---

export async function runTests(): Promise<{ passed: number; failed: number }> {
  const results: string[] = [];
  const ok = (label: string, cond: boolean, extra = '') => {
    console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
    results.push(`${cond ? 'pass' : 'FAIL'} ${label}`);
  };

  const now = Date.parse('2026-11-28T22:00:00.000Z');
  const at = (s: number): string => new Date(now - s * 1000).toISOString();
  /** A canned registry: path → content; anything else is a typed 404. */
  const registry = (entries: Record<string, unknown>, fail = false) => {
    const seen: string[] = [];
    const impl = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      seen.push(url.pathname + url.search);
      if (fail) throw Object.assign(new Error('ECONNREFUSED'), { name: 'TypeError' });
      if (url.pathname === '/api/state') {
        return new Response(JSON.stringify({ ok: true, entries: Object.keys(entries).map((p) => ({ path: p, updatedAt: at(5) })) }), { status: 200 });
      }
      if (url.pathname === '/api/state/pull') {
        const name = url.searchParams.get('name') ?? '';
        if (!(name in entries)) return new Response(JSON.stringify({ ok: false, error: { code: 'no_such_entry' } }), { status: 404 });
        return new Response(JSON.stringify({ ok: true, name, content: entries[name], full: true, marks: {} }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    return { impl, seen };
  };

  const selfEntries: Record<string, unknown> = {
    'node.123.id': { ref: '123', name: 'this box' },
    'node.123.cycle': { cycle: 900, at: now - 2000, tickMs: 1000 },
    'node.123.scheduler': { at: at(5), queued: 0, running: 0, done: 12, failed: 0 },
    'node.123.standby': { at: at(5), mode: 'idle', standby: 'PearlPow mining', grace: 1800, idleSince: '2026-11-28T17:04:07' },
    'node.123.services': { count: 2, services: {
      'llama-chat': { name: 'llama-chat', ready: true, what: 'a chat', provider: 'llamacpp', modes: ['switchable'] },
      'yue-music': { name: 'yue-music', ready: false, what: 'music', provider: 'yue', modes: [] },
    } },
    'node.123.build': { rev: 'abc1234', dirty: false },
    'pm.summary': { at: at(3), pid: 100, counts: { lives: 3, running: 2 }, lives: [
      { id: 'a-1', name: 'state-8127', life: 'running', pid: 101, ageS: 40, chars: 900 },
      { id: 'b-2', name: 'menu-8133', life: 'running', pid: 102, ageS: 39, chars: 400 },
      { id: 'c-3', name: 'old', life: 'exited', pid: null, ageS: 400, chars: 10 },
    ] },
    'node.1660': { kind: 'link', to: 'http://10.0.0.2:8127' },
    'node.robert': { kind: 'link', to: 'http://robert:8127' },
    'node.123.observed.robert': { verdict: 'gone', reason: 'no answer', at: now - 120000, seenAt: at(120) },
  };
  const self = registry(selfEntries);
  const peer = registry({
    'node.1660.id': { ref: '1660' },
    'node.1660.cycle': { cycle: 5, at: now - 3000 },
    'node.1660.scheduler': { at: at(4), queued: 0, running: 1, done: 3, failed: 0 },
    'pm.summary': { at: at(2), counts: { lives: 1, running: 1 }, lives: [{ id: 'x', name: 'miner', life: 'running', pid: 9, ageS: 500, chars: 10 }] },
  });
  const dead = registry({}, true);

  // one fetch impl that routes by host
  const routed = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host.startsWith('10.0.0.2')) return peer.impl(url);
    if (url.host.startsWith('robert')) return dead.impl(url);
    return self.impl(url);
  }) as unknown as typeof fetch;

  const tree = await buildNodeTree({ stateUrl: 'http://127.0.0.1:8127', fetchImpl: routed, now: () => now, timeoutMs: 500 });
  ok('three nodes are known: self and two peers', tree.nodes.length === 3 && tree.self === '123', JSON.stringify(tree.nodes.map((n) => n.ref)));
  ok('self is up with a fresh beat', tree.nodes[0].self === true && tree.nodes[0].up === true && tree.nodes[0].verdict === 'up', JSON.stringify(tree.nodes[0].verdict));
  ok('a live peer is up and its running count comes from pm.summary', tree.nodes.find((n) => n.ref === '1660')?.up === true && tree.nodes.find((n) => n.ref === '1660')?.running.count === 1);
  const deadRow = tree.nodes.find((n) => n.ref === 'robert');
  ok('a dead peer is typed gone, with the observer\'s last word', deadRow?.up === false && deadRow?.verdict === 'gone' && deadRow?.reason === 'no answer' && deadRow?.seenAgeS === 120, JSON.stringify(deadRow));
  ok('services are listed with readiness', tree.nodes[0].services.installed === 2 && tree.nodes[0].services.ready === 1);
  ok('the doing line is the operator\'s word', tree.nodes[0].doing.kind === 'waiting' && (tree.nodes[0].doing.detail ?? '').includes('1800'), JSON.stringify(tree.nodes[0].doing));
  ok('progress is the live signal, dated and sourced', tree.nodes[0].progress?.source === 'standby' && tree.nodes[0].progress?.ageS === 5, JSON.stringify(tree.nodes[0].progress));
  ok('counts add up', tree.counts.nodes === 3 && tree.counts.up === 2 && tree.counts.running === 3 && tree.counts.services === 2, JSON.stringify(tree.counts));

  // a progress entry wins when a node publishes one
  selfEntries['node.123.progress'] = { at: at(9), label: 'copying a model', pct: 42, detail: '14 of 33 GB' };
  const withProgress = await buildNodeTree({ stateUrl: 'http://127.0.0.1:8127', fetchImpl: routed, now: () => now, timeoutMs: 500 });
  ok('a published progress entry is used, with its age', withProgress.nodes[0].progress?.source === 'node.<ref>.progress' && withProgress.nodes[0].progress?.pct === 42 && withProgress.nodes[0].progress?.ageS === 9, JSON.stringify(withProgress.nodes[0].progress));

  const text = treeText(tree);
  ok('the text names the counts, the nodes and the services', text.includes('HYDRA TREE') && text.includes('2/3 nodes up') && text.includes('robert') && text.includes('llama-chat*'), text.split('\n').slice(0, 4).join(' | '));
  ok('the text carries progress and its age', text.includes('progress: scheduler') && text.includes('updated 5s ago'));
  ok('a dead node\'s line says last checked', text.includes('last checked: 120s ago'));

  const empty = await buildNodeTree({ stateUrl: 'http://127.0.0.1:9', fetchImpl: dead.impl, now: () => now, timeoutMs: 200 });
  ok('a registry that is down yields an empty tree, not a throw', empty.ok === true && empty.nodes.length === 0 && empty.self === null);

  // a node with no standby entry but the Scheduler's idle entry: the second way to say "waiting"
  const idlePeer = registry({
    'node.999.id': { ref: '999' },
    'node.999.cycle': { at: now - 1000 },
    'node.999.idle': { at: at(4), idle: true, after: 600, label: 'night shift', queued: 0 },
  });
  const idleSelf = registry({ 'node.123.id': { ref: '123' }, 'node.999': { kind: 'link', to: 'http://10.0.0.9:8127' } });
  const routedIdle = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host.startsWith('10.0.0.9')) return idlePeer.impl(url);
    return idleSelf.impl(url);
  }) as unknown as typeof fetch;
  const withIdle = await buildNodeTree({ stateUrl: 'http://127.0.0.1:8127', fetchImpl: routedIdle, now: () => now, timeoutMs: 500 });
  const idleRow = withIdle.nodes.find((n) => n.ref === '999');
  ok(
    'the Scheduler idle entry is a waiting line too',
    idleRow?.up === true && idleRow?.doing.kind === 'waiting' && (idleRow?.doing.detail ?? '').includes('night shift') && (idleRow?.doing.detail ?? '').includes('600'),
    JSON.stringify(idleRow?.doing),
  );

  // a mining box with no registry: MinerState's reading is the whole row
  selfEntries['node.miner1.miner'] = { readable: true, node: 'miner1', host: '10.0.0.7', miner: 'SRBMiner', algo: 'pearlhash', hashrate: '110.44 GH/s', accepted: 3, rejected: 0, pool: 'pearlpow.unmineable.com:3333', pool_connected: true, cards: [{}, {}, {}], at: at(6) };
  // a reading for a node that DOES have a registry: joined on host, and it wins the doing line
  selfEntries['node.gtx1660.miner'] = { readable: true, node: 'gtx1660', host: '10.0.0.2', miner: 'SRBMiner', algo: 'pearlhash', hashrate: '159.30 GH/s', accepted: 12, rejected: 1, pool: 'pearlpow.unmineable.com:3333', pool_connected: true, cards: [{}], at: at(4) };
  const withMiners = await buildNodeTree({ stateUrl: 'http://127.0.0.1:8127', fetchImpl: routed, now: () => now, timeoutMs: 500 });
  const minerOnly = withMiners.nodes.find((n) => n.ref === 'miner1');
  ok('a miner-only box gets its own row, marked MINER', minerOnly?.registry === false && minerOnly?.up === true && minerOnly?.verdict === 'miner' && (minerOnly?.miner?.cards ?? 0) === 3, JSON.stringify(minerOnly));
  ok('its doing and progress come from the miner', minerOnly?.doing.kind === 'mining' && (minerOnly?.doing.detail ?? '').includes('110.44 GH/s') && minerOnly?.progress?.source === 'miner' && minerOnly?.progress?.ageS === 6, JSON.stringify(minerOnly?.progress));
  const peerWithMiner = withMiners.nodes.find((n) => n.ref === '1660');
  ok('a miner reading is joined to a registry node by host', peerWithMiner?.miner?.readable === true && peerWithMiner?.doing.kind === 'mining' && (peerWithMiner?.doing.detail ?? '').includes('159.30 GH/s'), JSON.stringify(peerWithMiner?.doing));
  ok('the miner ref differs from the node ref without making a second row', withMiners.nodes.filter((n) => n.ref === 'gtx1660').length === 0);
  ok('counts include miner-only rows', withMiners.counts.nodes === tree.counts.nodes + 1 && withMiners.counts.up === tree.counts.up + 1, JSON.stringify(withMiners.counts));
  const minerText = treeText(withMiners);
  ok('the text calls a miner-only row MINER and dates its reading', minerText.includes('miner1  MINER') && minerText.includes('updated 6s ago'), minerText.split('\n').filter((l) => l.includes('miner1')).join(' | '));

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`[nodeTree] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join('\n'));
  return { passed: results.length - failed.length, failed: failed.length };
}

// runTests();

/**
 * @module switchboard
 * @description The node's active service, chosen through State.
 *
 *              One service holds this node's card at a time. Which one is not a local opinion: it is
 *              `node.<ref>.intent`, written by whoever may ask (an MCP tool, a person, a peer), and this
 *              loop is the only thing that ACTS on it. The idle service (mining) is the absence of a lease,
 *              so the guard that owns the miner keeps owning it — this file never starts or stops a miner.
 *
 *              The order for a switch is deliberate and is the same every time:
 *                1. LOAD the service definition from the Services catalog and refuse a name it does not know.
 *                2. TAKE the service lease (`data/standby/standby.pin`, the guard's own file) BEFORE starting
 *                   anything, so a miner never fights a model for the card while it loads.
 *                3. Stop the previous switch rows (one model at a time), then raise the new one through
 *                   ProcessWrapper as `cmd.exe /c <launch>` — visible, killable, with output.
 *                4. WAIT for /health (a 503 is loading, not a failure), then publish `node.<ref>.active`.
 *                5. A failure releases the lease and says so; a card nobody is using goes back to the Idle
 *                   Service rather than sitting dark behind a broken switch.
 *
 *              The lease carries `at` and is re-written every tick. The guard ignores a service lease older
 *              than two minutes, so a dead switchboard cannot pin a node out of mining forever.
 *
 * @intent WHEN is the asker's; WHETHER is the catalog's; HOW is this node's instance layer
 *         (`module/Menu/data/node.json` -> `switch`), never a file in the source tree.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// --- Interface Definitions ---

/** One switchable service on THIS node: the launch and the weights are instance data. */
export interface SwitchServiceProfile {
  /** full command; `{{exe}}`, `{{model}}`, `{{mmproj}}`, `{{port}}`, `{{ctx}}`, `{{ngl}}`, `{{extra}}`,
   *  `{{modelsDir}}`, `{{modelFile}}` and `{{mmprojArg}}` are filled in. */
  launch?: string;
  /** the provider binary, used to fill `{{exe}}` and to replace a bare `llama-server` in a catalog launch. */
  exe?: string;
  /** where the GGUFs are on this box; falls back to node.json's modelsDirs[service]. */
  modelsDir?: string;
  /** one GGUF filename (or absolute path), the weights this node serves. */
  model?: string;
  /** the projector for a vision model, if the model needs one. */
  mmproj?: string;
  port?: number;
  ctx?: number;
  ngl?: number;
  /** anything else appended verbatim (e.g. "--flash-attn"). */
  extra?: string;
  /** defaults to http://127.0.0.1:<port>/health */
  health?: string;
  /** how long the load may take before the switch is called failed */
  timeoutMs?: number;
  note?: string;
}

export interface SwitchProfile {
  /** the service that owns an idle node (mining). Default: idle-mining. */
  idle?: string;
  services?: Record<string, SwitchServiceProfile>;
}

export interface NodeLayer {
  ref: string | null;
  switch?: SwitchProfile;
  modelsDirs?: Record<string, string>;
}

/** What an asker writes into `node.<ref>.intent`. `at` is what makes a new wish different from the last. */
export interface SwitchIntent {
  service: string;
  model?: string;
  port?: number;
  ctx?: number;
  note?: string;
  by?: string;
  at: string;
}

export type SwitchState = 'idle' | 'loading' | 'serving' | 'failed' | 'stopped';

export interface ChainLink {
  service: string;
  state: string;
  port: number | null;
  pid: number | null;
}

export interface SwitchActive {
  ref: string;
  service: string;
  state: SwitchState;
  model: string | null;
  port: number | null;
  pid: number | null;
  since: string | null;
  at: string;
  intentAt: string | null;
  by: string | null;
  lease: boolean;
  detail: string | null;
  error: { code: string; message: string } | null;
  /** What had to be up, in the order it came up, ending with the service itself. */
  chain?: ChainLink[] | null;
}

export interface SwitchPlan {
  ok: true;
  service: string;
  launch: string;
  model: string | null;
  modelFile: string | null;
  port: number;
  health: string;
  cwd: string | null;
  timeoutMs: number;
}

export type SwitchRefusal = { ok: false; code: string; message: string };

export interface SwitchboardOptions {
  /** the module root: `<shelf>/module` (node.json lives at root/Menu/data/node.json). */
  root: string;
  ref: string;
  stateUrl: string;
  servicesUrl?: string;
  pwUrl?: string;
  /** the guard's lease file; default `<shelf>/data/standby/standby.pin`. */
  leasePath?: string;
  /** where the last applied intent is remembered; default `<shelf>/data/switchboard.json`. */
  statePath?: string;
  /** every N ms. Default 5000. */
  intervalMs?: number;
  log?: (line: string) => void;
  /** injectable for the gate: a service definition by name. */
  definition?: (name: string) => Promise<any | null>;
  /** injectable for the gate: the process table and the two verbs the switch needs. */
  processes?: () => Promise<any[]>;
  launch?: (body: Record<string, unknown>) => Promise<{ id: string; pid: number | null }>;
  kill?: (id: string) => Promise<boolean>;
  /** injectable for the gate: the last line a dead row said (why it died, without a four-minute wait). */
  output?: (id: string) => Promise<string>;
  /** injectable for the gate: who is LISTENING on a port (pid), or null. A foreign server on our port must be
   *  refused, not mistaken for the service this loop just started. */
  listener?: (port: number) => number | null;
  /** injectable for the gate: stop one pid (the server a killed shell row left behind). */
  killPid?: (pid: number) => boolean;
  /** injectable for the gate: HTTP liveness. */
  healthy?: (url: string) => Promise<boolean>;
  /** injectable for the gate: the State three verbs (pull/register/drop). */
  pull?: (name: string) => Promise<any | null>;
  register?: (name: string, content: unknown) => Promise<boolean>;
  drop?: (name: string) => Promise<boolean>;
  now?: () => Date;
}

export interface Switchboard {
  tick: () => Promise<void>;
  status: () => SwitchActive;
  /** the write an asker's MCP call performs; resolves the target through THIS node's State. */
  request: (wish: { node?: string; service: string; model?: string; port?: number; ctx?: number; note?: string }) => Promise<Record<string, unknown>>;
  read: (node?: string) => Promise<Record<string, unknown>>;
  stop: () => void;
}

// --- Small IO with a deadline; every failure is a value, never a throw into the loop ---

async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T | null> {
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

async function pullEntry(stateUrl: string, name: string, timeoutMs = 900): Promise<any | null> {
  return withDeadline(async (signal) => {
    const r = await fetch(`${stateUrl}/api/state/pull?name=${encodeURIComponent(name)}&links=only`, { signal });
    if (!r.ok) return null;
    const j = (await r.json()) as any;
    return j && j.ok ? j : null;
  }, timeoutMs);
}

async function registerEntry(stateUrl: string, name: string, content: unknown, timeoutMs = 900): Promise<boolean> {
  const out = await withDeadline(async (signal) => {
    const r = await fetch(`${stateUrl}/api/state/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, content }),
      signal,
    });
    return r.ok;
  }, timeoutMs);
  return out === true;
}

async function dropEntry(stateUrl: string, name: string, timeoutMs = 900): Promise<boolean> {
  const out = await withDeadline(async (signal) => {
    const r = await fetch(`${stateUrl}/api/state/drop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
      signal,
    });
    return r.ok;
  }, timeoutMs);
  return out === true;
}

// --- Pure-ish helpers (the gate drives these without a process or a clock) ---

export function readNodeLayer(root: string): NodeLayer {
  for (const rel of [path.join('Menu', 'data', 'node.json'), path.join('StateResolver', 'data', 'node.json')]) {
    try {
      const parsed = JSON.parse(readFileSync(path.join(root, rel), 'utf8')) as any;
      if (parsed && typeof parsed.ref === 'string') {
        return {
          ref: parsed.ref.trim().toLowerCase(),
          switch: parsed.switch && typeof parsed.switch === 'object' ? parsed.switch : undefined,
          modelsDirs: parsed.modelsDirs && typeof parsed.modelsDirs === 'object' ? parsed.modelsDirs : undefined,
        };
      }
    } catch {
      /* next */
    }
  }
  return { ref: null };
}

/** The token map a launch is filled from. Missing values become '' so an optional flag can vanish whole. */
export function launchTokens(
  def: any,
  profile: SwitchServiceProfile,
  modelsDirs: Record<string, string> | undefined,
  intent: SwitchIntent,
): Record<string, string> {
  const init = Array.isArray(def?.variables?.init) ? def.variables.init : [];
  const initOf = (name: string): string | null => {
    const row = init.find((v: any) => v && v.name === name);
    return row && row.default !== undefined && row.default !== null ? String(row.default) : null;
  };
  const firstModel = Array.isArray(def?.models) ? def.models[0] : null;
  const modelFile = String(intent.model ?? profile.model ?? firstModel?.file ?? '').trim();
  const modelsDir = String(profile.modelsDir ?? modelsDirs?.[String(def?.name ?? '')] ?? '').trim().replace(/\\/g, '/');
  const isAbs = /^[A-Za-z]:\//.test(modelFile) || modelFile.startsWith('/');
  const modelPath = modelFile ? (isAbs ? modelFile.replace(/\\/g, '/') : (modelsDir ? `${modelsDir.replace(/\/$/, '')}/${modelFile}` : modelFile)) : '';
  const mmprojFile = String(profile.mmproj ?? '').trim();
  const mmprojPath = mmprojFile ? (mmprojFile.includes('/') || mmprojFile.includes('\\') ? mmprojFile.replace(/\\/g, '/') : (modelsDir ? `${modelsDir.replace(/\/$/, '')}/${mmprojFile}` : mmprojFile)) : '';
  const port = String(intent.port ?? profile.port ?? initOf('port') ?? '');
  const ctx = String(intent.ctx ?? profile.ctx ?? initOf('ctx') ?? '');
  return {
    exe: String(profile.exe ?? '').replace(/\\/g, '/'),
    model: modelPath,
    modelFile,
    modelsDir,
    mmproj: mmprojPath,
    mmprojArg: mmprojPath ? `--mmproj "${mmprojPath}"` : '',
    port,
    ctx,
    ngl: String(profile.ngl ?? '99'),
    extra: String(profile.extra ?? ''),
  };
}

export function fillLaunch(launch: string, tokens: Record<string, string>): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = String(launch).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, name: string) => {
    const v = tokens[name];
    if (v === undefined) {
      if (!missing.includes(name)) missing.push(name);
      return '';
    }
    return v;
  });
  return { text: text.replace(/\s+/g, ' ').trim(), missing };
}

/** A plan, or a refusal that names the field — never a launch with an empty token in it. */
export function planSwitch(
  def: any,
  profile: SwitchServiceProfile,
  modelsDirs: Record<string, string> | undefined,
  intent: SwitchIntent,
): SwitchPlan | SwitchRefusal {
  if (!profile.launch && !def?.provider?.launch) {
    return { ok: false, code: 'NO_LAUNCH', message: `"${def?.name ?? intent.service}" declares no provider.launch and this node's instance layer sets no switch.services.${intent.service}.launch` };
  }
  const tokens = launchTokens(def, profile, modelsDirs, intent);
  let launch = String(profile.launch ?? def.provider.launch);
  if (!profile.launch && tokens.exe) launch = launch.replace(/^llama-server\b/i, `"${tokens.exe}"`);
  const filled = fillLaunch(launch, tokens);
  if (filled.missing.length) {
    return { ok: false, code: 'UNRESOLVED_TOKEN', message: `launch needs {{${filled.missing.join('}} {{')}}} and this node supplies no value` };
  }
  const port = Number(tokens.port);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    return { ok: false, code: 'NO_PORT', message: 'the service declares no usable port (intent.port, profile.port or variables.init port)' };
  }
  // A program that POINTS AT a brain instead of being one declares noWeights: its launch names no {{model}}, and
  // demanding weights would refuse hermes for the very reason its requirement chain exists.
  if (def?.noWeights !== true && !tokens.modelFile) {
    return { ok: false, code: 'NO_MODEL', message: 'no model chosen: intent.model, profile.model or the definition models[0].file' };
  }
  const absModel = tokens.model.includes('/') || /^[A-Za-z]:/.test(tokens.model) ? tokens.model : null;
  if (absModel && !existsSync(absModel)) {
    return { ok: false, code: 'MODEL_MISSING', message: `${absModel} is not on disk on this node` };
  }
  if (profile.exe && !existsSync(profile.exe)) {
    return { ok: false, code: 'EXE_MISSING', message: `${profile.exe} is not on disk on this node` };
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
    cwd: profile.exe ? path.dirname(profile.exe) : (profile.launch ? null : null),
    timeoutMs: Number(profile.timeoutMs ?? 240000),
  };
}

/**
 * What a definition says must be up before it can be. An entry is a name, or {service, when, why} where `when` is
 * "variable:value" read against THIS node's profile first and the definition's default second - that is how hermes
 * requires a brain only when the picked model is local.
 */
export function requiresOf(def: any, profile: any): { service: string; why: string | null }[] {
  const out: { service: string; why: string | null }[] = [];
  const declared = Array.isArray(def?.requires) ? def.requires : [];
  for (const raw of declared) {
    const item = typeof raw === 'string' ? { service: raw } : (raw ?? {});
    const service = String(item.service ?? '').trim();
    if (!service) continue;
    const when = typeof item.when === 'string' ? item.when : null;
    if (when) {
      const idx = when.indexOf(':');
      const key = idx < 0 ? when : when.slice(0, idx);
      const want = idx < 0 ? 'true' : when.slice(idx + 1);
      const profVar = profile?.variables?.[key];
      const have = profVar && typeof profVar === 'object' && 'value' in profVar ? profVar.value : (profVar ?? undefined);
      const inputs = Array.isArray(def?.variables?.input) ? def.variables.input : [];
      const declaredDefault = inputs.find((v: any) => v?.name === key)?.default;
      const actual = have !== undefined ? have : declaredDefault;
      if (actual === undefined || String(actual) !== want) continue;
    }
    out.push({ service, why: typeof item.why === 'string' ? item.why : null });
  }
  return out;
}

export function isIdleService(def: any, name: string, idleName: string): boolean {
  if (name === idleName) return true;
  return String(def?.kind ?? '') === 'idle' || def?.dispatch === false;
}

// --- The board ---

export function createSwitchboard(options: SwitchboardOptions): Switchboard {
  const shelf = path.resolve(options.root, '..');
  const leasePath = options.leasePath ?? path.join(shelf, 'data', 'standby', 'standby.pin');
  const statePath = options.statePath ?? path.join(shelf, 'data', 'switchboard.json');
  const servicesUrl = (options.servicesUrl ?? process.env.SCHEDULER_SERVICES_URL ?? 'http://127.0.0.1:8128').replace(/\/$/, '');
  const pwUrl = (options.pwUrl ?? process.env.SCHEDULER_PW_URL ?? 'http://127.0.0.1:8125').replace(/\/$/, '');
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => new Date());

  /* The three State verbs, with the gate's fakes taking over only for THIS node's own URL. A peer's State is
     always the real door: a test may invent itself, never a stranger. */
  const isLocal = (url: string) => url.replace(/\/$/, '') === options.stateUrl.replace(/\/$/, '');
  const pullAt = (url: string, name: string) => (isLocal(url) && options.pull ? options.pull(name) : pullEntry(url, name));
  const registerAt = (url: string, name: string, content: unknown) => (isLocal(url) && options.register ? options.register(name, content) : registerEntry(url, name, content));
  const dropAt = (url: string, name: string) => (isLocal(url) && options.drop ? options.drop(name) : dropEntry(url, name));

  const layer = readNodeLayer(options.root);
  const profile: SwitchProfile = layer.switch ?? {};
  const idleName = String(profile.idle ?? 'idle-mining');

  let active: SwitchActive = {
    ref: options.ref,
    service: idleName,
    state: 'idle',
    model: null,
    port: null,
    pid: null,
    since: null,
    at: now().toISOString(),
    intentAt: null,
    by: null,
    lease: false,
    detail: null,
    error: null,
  };
  let appliedAt: string | null = null;
  let busy = false;
  let booted = false;

  // ---- remembered state: which intent was carried out, and what is supposed to be running ----
  try {
    const saved = JSON.parse(readFileSync(statePath, 'utf8')) as any;
    if (saved && saved.active && typeof saved.active.service === 'string') {
      active = { ...active, ...saved.active, at: now().toISOString() };
      appliedAt = typeof saved.appliedAt === 'string' ? saved.appliedAt : null;
    }
  } catch {
    /* first boot on this node: the catalog and the process table below are the truth */
  }

  function save(): void {
    try {
      mkdirSync(path.dirname(statePath), { recursive: true });
      writeFileSync(statePath, JSON.stringify({ active, appliedAt }, null, 2), 'utf8');
    } catch {
      /* a state file that cannot be written must not stop the switch */
    }
  }

  const definition = options.definition ?? (async (name: string) => {
    const j = await withDeadline(async (signal) => {
      const r = await fetch(`${servicesUrl}/api/services/${encodeURIComponent(name)}`, { signal });
      return r.ok ? ((await r.json()) as any) : null;
    }, 2500);
    if (!j) return null;
    return j.definition ?? j.service ?? j;
  });

  const processes = options.processes ?? (async () => {
    const j = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes`, { signal });
      return r.ok ? ((await r.json()) as any) : null;
    }, 2000);
    return Array.isArray(j?.processes) ? j.processes : [];
  });

  const launchRow = options.launch ?? (async (body: Record<string, unknown>) => {
    const j = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      return r.ok ? ((await r.json()) as any) : null;
    }, 8000);
    const p = j?.process ?? j ?? null;
    return { id: String(p?.id ?? ''), pid: typeof p?.pid === 'number' ? p.pid : null };
  });

  const killRow = options.kill ?? (async (id: string) => {
    const ok = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes/${encodeURIComponent(id)}/kill`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ force: true }),
        signal,
      });
      return r.ok;
    }, 8000);
    return ok === true;
  });

  // Who holds a port. netstat is the same instrument runner-local uses: a server that survived a wrapper restart
  // is an orphan with no record, and only the port itself knows.
  const listener = options.listener ?? ((port: number) => {
    try {
      const out = execFileSync('C:/Windows/System32/netstat.exe', ['-ano'], { encoding: 'utf8', timeout: 8000 });
      for (const line of String(out).split(/\r?\n/)) {
        const m = line.trim().match(/^TCP\s+\S+:([0-9]+)\s+\S+\s+LISTENING\s+([0-9]+)$/i);
        if (m && Number(m[1]) === port) return Number(m[2]);
      }
    } catch {
      /* netstat unavailable: an unknown port holder is not permission to launch onto it */
    }
    return null;
  });

  // A row is the SHELL that started the server; stopping the row stops the shell, and the server it spawned can
  // survive as an orphan with the port still in its hands. This is the sweep that ends it.
  const killPid = options.killPid ?? ((pid: number) => {
    try {
      execFileSync('C:/Windows/System32/taskkill.exe', ['/F', '/PID', String(pid)], { timeout: 8000 });
      return true;
    } catch {
      return false;
    }
  });

  // The last thing a dead row said. A launch that exits on a quoting error must name that error, not time out.
  const lastOutput = options.output ?? (async (id: string) => {
    const text = await withDeadline(async (signal) => {
      const r = await fetch(`${pwUrl}/api/processes/${encodeURIComponent(id)}/output?limit=40`, { signal });
      return r.ok ? await r.text() : '';
    }, 2500);
    const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length ? lines[lines.length - 1].slice(0, 200) : '';
  });

  const healthy = options.healthy ?? (async (url: string) => {
    const ok = await withDeadline(async (signal) => {
      const r = await fetch(url, { signal });
      return r.ok;   // llama.cpp answers 503 while it loads; 200 is the only "ready"
    }, 2000);
    return ok === true;
  });

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // ---- the lease: the guard's own file, written first, renewed every tick ----
  function writeLease(service: string, askedBy: string | null): void {
    try {
      mkdirSync(path.dirname(leasePath), { recursive: true });
      // `by` is what makes this OUR lease (the guard ignores one older than 2 min; we can clear only our own).
      // The asker rides separately so the record still says who asked.
      writeFileSync(leasePath, JSON.stringify({ service, by: 'switchboard', askedBy: askedBy ?? 'mcp', at: now().toISOString(), ref: options.ref }, null, 2), 'utf8');
    } catch (e) {
      log(`[switch] could not write the service lease: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  function clearLease(): boolean {
    try {
      if (!existsSync(leasePath)) return false;
      const j = JSON.parse(readFileSync(leasePath, 'utf8')) as any;
      // never remove a lease this loop did not write: a person's pin is not ours to clear
      if (j && j.by && j.by !== 'switchboard') return false;
      rmSync(leasePath, { force: true });
      return true;
    } catch {
      return false;
    }
  }
  function leaseMine(): boolean {
    try {
      const j = JSON.parse(readFileSync(leasePath, 'utf8')) as any;
      return Boolean(j && j.by === 'switchboard' && j.service);
    } catch {
      return false;
    }
  }

  async function stopSwitchRows(exceptService: string | null): Promise<number> {
    const list = await processes();
    const mine = list.filter((p: any) => {
      const name = String(p?.name ?? '');
      const tag = String(p?.tag ?? '');
      if (!(tag === 'switch' || name.endsWith(':agent'))) return false;
      if (exceptService && name === `${exceptService}:agent`) return false;
      return p?.life === 'running' || p?.life === 'starting';
    });
    let killed = 0;
    // the ports of the rows being stopped, so what they leave behind can be found by the port itself
    const ports = new Set<number>();
    for (const p of mine) {
      const svc = String(p?.name ?? '').replace(/:agent$/, '');
      const port = Number(profile.services?.[svc]?.port ?? 0);
      if (port) ports.add(port);
      if (await killRow(String(p.id))) killed += 1;
    }
    if (active.port && ['serving', 'loading'].includes(active.state)) ports.add(Number(active.port));
    for (const port of ports) {
      const pid = listener(port);
      if (pid && killPid(pid)) {
        killed += 1;
        log(`[switch] :${port} was still held by pid ${pid} after its row stopped — swept`);
      }
    }
    return killed;
  }

  /**
   * The requirement chain, resolved from THIS node's catalog: depth-first, cycle-safe, ending with the service
   * itself. A name that is not in the catalog breaks the chain by name - never a launch with a missing piece.
   */
  async function requirementChain(name: string, depth = 0, seen: string[] = []): Promise<{ links?: string[]; code?: string; message?: string }> {
    if (depth > 4) return { code: 'CHAIN_TOO_DEEP', message: `${name} nests requirements more than four deep` };
    if (seen.includes(name)) return { code: 'CHAIN_CYCLE', message: `${name} requires itself through ${seen.join(' -> ')}` };
    const d = await definition(name);
    if (!d) return { code: 'NO_DEFINITION', message: `"${name}" is not in this node's Services catalog (:8128)` };
    const next = [...seen, name];
    const links: string[] = [];
    for (const r of requiresOf(d, profile.services?.[name] ?? {})) {
      const sub = await requirementChain(r.service, depth + 1, next);
      if (sub.code) return sub;
      links.push(...(sub.links ?? []));
    }
    links.push(name);
    return { links: [...new Set(links)] };
  }

  /**
   * Close the Idle Service through the process manager, by ITS OWN definition's stop block - not by hoping the guard
   * notices a lease. A miner that outlives this call is still fenced off by the lease (the backstop), but the fact of
   * "the card is free" is a stopped row, plus a port with nobody on it.
   */
  async function closeIdle(): Promise<{ ok: boolean; closed: number; why: string | null }> {
    const d = await definition(idleName);
    const stop = d?.stop ?? null;
    const match = String(stop?.match ?? '').trim();
    if (!match) return { ok: false, closed: 0, why: `${idleName} declares no stop block, so nothing can close it through ProcessWrapper` };
    let rx: RegExp;
    try {
      rx = new RegExp(match, 'i');
    } catch {
      return { ok: false, closed: 0, why: `${idleName} stop.match is not a usable pattern: ${match}` };
    }
    let closed = 0;
    for (const row of await processes()) {
      const name = String(row?.name ?? '');
      if (!rx.test(name)) continue;
      if (!['running', 'starting'].includes(String(row?.life ?? ''))) continue;
      if (await killRow(String(row.id))) closed += 1;
    }
    const port = Number(stop?.port ?? 0);
    if (port) {
      for (let i = 0; i < 6 && listener(port); i++) await sleep(500);
      const pid = listener(port);
      if (pid && killPid(pid)) closed += 1;
    }
    log(`[switch] idle service closed through ProcessWrapper (${closed} row(s)) — the card is free`);
    return { ok: true, closed, why: null };
  }

  /**
   * Raise one requirement through the same road as the service itself: its own definition, this node's profile,
   * /health as the only proof. Requirements are NOT leased separately - the switch borrows the card for the chain.
   */
  async function bringUpRequirement(name: string, askedBy: string): Promise<{ ok: boolean; port: number | null; pid: number | null; message?: string }> {
    const d = await definition(name);
    if (!d) return { ok: false, port: null, pid: null, message: `"${name}" is not in this node's Services catalog (:8128)` };
    const prof = profile.services?.[name] ?? {};
    const plan = planSwitch(d, prof, layer.modelsDirs, { service: name, at: now().toISOString(), by: askedBy } as SwitchIntent);
    if (!plan.ok) return { ok: false, port: null, pid: null, message: `${plan.code}: ${plan.message}` };
    const rowName = `${name}:agent`;
    const mine = (await processes()).find((p: any) => String(p?.name ?? '') === rowName
      && ['running', 'starting'].includes(String(p?.life ?? '')));
    if (mine && (await healthy(plan.health))) {
      log(`[switch] requirement ${name} already serving on :${plan.port}`);
      return { ok: true, port: plan.port, pid: Number(mine.pid ?? 0) || null };
    }
    const holder = listener(plan.port);
    if (holder && !mine) return { ok: false, port: null, pid: null, message: `:${plan.port} is already held by pid ${holder}` };
    if (mine) await killRow(String(mine.id));
    log(`[switch] requirement ${name} <- ${plan.launch}`);
    const rec = await launchRow({
      name: rowName,
      tag: 'switch',
      command: plan.launch,
      shell: true,
      ...(plan.cwd ? { cwd: plan.cwd } : {}),
    }).catch(() => null);
    if (!rec?.id) return { ok: false, port: null, pid: null, message: 'ProcessWrapper refused the row' };
    const deadline = Date.now() + plan.timeoutMs;
    while (Date.now() < deadline) {
      if (await healthy(plan.health)) return { ok: true, port: plan.port, pid: rec.pid ?? null };
      const row = (await processes()).find((p: any) => String(p?.id ?? '') === rec.id);
      if (row && !['running', 'starting'].includes(String(row?.life ?? ''))) {
        const tail = await lastOutput(rec.id);
        return { ok: false, port: null, pid: null, message: `${name} exited (${row?.life ?? 'gone'})${tail ? `: ${tail}` : ''}` };
      }
      await sleep(1500);
    }
    await killRow(rec.id);
    const orphan = listener(plan.port);
    if (orphan) killPid(orphan);
    return { ok: false, port: null, pid: null, message: `${name} never answered ${plan.health}` };
  }

  function failure(code: string, message: string, intent: SwitchIntent, service: string): SwitchActive {
    active = {
      ...active,
      ref: options.ref,
      service,
      state: 'failed',
      at: now().toISOString(),
      intentAt: intent.at,
      by: intent.by ?? null,
      lease: false,
      error: { code, message },
      chain: null,
    };
    save();
    log(`[switch] ${service} REFUSED ${code}: ${message}`);
    return active;
  }

  async function apply(intent: SwitchIntent): Promise<SwitchActive> {
    const wanted = String(intent.service ?? '').trim();
    if (!wanted) return failure('BAD_INTENT', 'an intent with no service names nothing to switch to', intent, idleName);

    // 1. LOAD the definition: a name the catalog does not know is refused before anything moves.
    const def = await definition(wanted);
    if (!def) {
      return failure('NO_DEFINITION', `"${wanted}" is not in this node's Services catalog (:8128)`, intent, wanted);
    }

    // 2. THE IDLE SERVICE: the absence of a lease is what activates it. The guard owns the miner.
    if (isIdleService(def, wanted, idleName)) {
      const killed = await stopSwitchRows(null);
      // Nothing this node declares may keep the card when it is handed back: a server whose shell row died is an
      // orphan, and an "idle" node with a model still answering on its service port is a lie on the screen.
      let swept = 0;
      for (const prof of Object.values(profile.services ?? {})) {
        const port = Number((prof as any)?.port ?? 0);
        if (!port) continue;
        const pid = listener(port);
        if (pid && killPid(pid)) {
          swept += 1;
          log(`[switch] :${port} still served pid ${pid} on hand-back — swept`);
        }
      }
      const cleared = clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      active = {
        ...active,
        ref: options.ref,
        service: wanted,
        state: 'idle',
        model: null,
        port: null,
        pid: null,
        since: now().toISOString(),
        at: now().toISOString(),
        intentAt: intent.at,
        by: intent.by ?? null,
        lease: false,
        error: null,
        detail: `${killed} service row(s) stopped${swept ? `, ${swept} orphan server(s) swept` : ''}; the Idle Service may take the card${cleared ? ' now' : ''}`,
        chain: [],
      };
      save();
      log(`[switch] idle -> ${wanted} (${killed} row(s) stopped, lease ${cleared ? 'released' : 'not mine'})`);
      return active;
    }

    // 3. PLAN: tokens, port, model, health — refused by name when a value is missing.
    const svcProfile = profile.services?.[wanted] ?? {};
    const plan = planSwitch(def, svcProfile, layer.modelsDirs, intent);
    if (!plan.ok) return failure(plan.code, plan.message, intent, wanted);

    // A lease this loop did not write is a PERSON's pin: the switch is refused, never negotiated.
    if (existsSync(leasePath) && !leaseMine()) {
      return failure('LEASE_HELD', 'data/standby/standby.pin holds a service lease this loop did not write — a person pinned the card; remove it to allow a switch', intent, wanted);
    }

    const rowName = `${wanted}:agent`;
    // already serving exactly this? then the switch is a no-op with a new intent stamp
    const list = await processes();
    const mine = list.find((p: any) => String(p?.name ?? '') === rowName && (p?.life === 'running' || p?.life === 'starting'));
    if (mine && active.service === wanted && active.state === 'serving' && active.model === plan.model && active.port === plan.port && (await healthy(plan.health))) {
      active = { ...active, at: now().toISOString(), intentAt: intent.at, by: intent.by ?? active.by };
      writeLease(wanted, intent.by ?? 'switchboard');
      save();
      log(`[switch] ${wanted} already serving on :${plan.port} — intent recorded, nothing restarted`);
      return active;
    }

    // A listening port that is NOT our own row is somebody else's server: launching onto it would either fail
    // (port in use) or worse, health-check THEIR server and call it ours. Refuse and name the pid.
    const foreignHolder = listener(plan.port);
    if (foreignHolder) {
      const ours = (await processes()).find((p: any) => String(p?.name ?? '') === rowName
        && ['running', 'starting'].includes(String(p?.life ?? '')));
      if (!ours) {
        return failure('PORT_IN_USE', `:${plan.port} is already held by pid ${foreignHolder}, and not by a row this loop started`, intent, wanted);
      }
    }

    // 4. THE LEASE FIRST. The guard stops the miner and will not start it again while this exists.
    writeLease(wanted, intent.by ?? 'switchboard');
    active = {
      ...active,
      ref: options.ref,
      service: wanted,
      state: 'loading',
      model: plan.model,
      port: plan.port,
      pid: null,
      since: now().toISOString(),
      at: now().toISOString(),
      intentAt: intent.at,
      by: intent.by ?? null,
      lease: true,
      error: null,
      detail: `${plan.modelFile ?? plan.model ?? ''} on :${plan.port}`.trim(),
    };
    save();
    await registerAt(options.stateUrl, `node.${options.ref}.progress`, {
      label: `loading ${wanted}`,
      pct: null,
      detail: active.detail,
      at: active.at,
      source: 'switchboard',
    });

    // 5. one model at a time, then raise this one — visible in ProcessWrapper, with a close button.
    //    `shell:true` hands the filled launch to the platform shell, which is what knows how to quote a path with
    //    spaces; `cmd /c "prog" args` strips the first and last quote and fails with "is not recognized".
    await stopSwitchRows(null);
    // the port must actually be free: a stopped row's listener can outlive the record by a second or two
    for (let i = 0; i < 10 && listener(plan.port); i++) await sleep(1000);
    const stillHeld = listener(plan.port);
    if (stillHeld) {
      clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure('PORT_IN_USE', `:${plan.port} is still held by pid ${stillHeld} after the previous row stopped`, intent, wanted);
    }
    // 4b. THE CHAIN. What this service declares it needs comes up first, in order, through the same road; the Idle
    //     Service is closed through ProcessWrapper before the first thing that wants the card (a closed row is a
    //     fact; a lease is a promise). A broken link is refused by name and releases the card again.
    const resolved = await requirementChain(wanted);
    if (resolved.code) {
      clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure(resolved.code, resolved.message ?? `${wanted} has an unresolvable requirement chain`, intent, wanted);
    }
    const deps = (resolved.links ?? []).filter((l) => l !== wanted);
    const chainDefs: any[] = [def];
    for (const dep of deps) chainDefs.push(await definition(dep));
    if (chainDefs.some((d) => d?.needs?.gpu === true)) {
      const shut = await closeIdle();
      if (!shut.ok) log(`[switch] idle close: ${shut.why}`);
    }
    const links: ChainLink[] = [];
    for (const dep of deps) {
      const up = await bringUpRequirement(dep, intent.by ?? 'switchboard');
      if (!up.ok) {
        // a chain that stops halfway must not leave the earlier links holding the card with no lease
        await stopSwitchRows(null);
        clearLease();
        await dropAt(options.stateUrl, `node.${options.ref}.progress`);
        return failure('CHAIN_BROKEN', `${wanted} requires ${dep}, and it would not come up — ${up.message}`, intent, wanted);
      }
      links.push({ service: dep, state: 'serving', port: up.port, pid: up.pid });
    }

    if (links.length) {
      // what the chain has already put on the card is a fact before the last link proves itself
      active = {
        ...active,
        chain: [...links],
        detail: `${active.detail ?? ''} · needs ${links.map((l) => l.service).join(', ')}`.replace(/^ · /, ''),
        at: now().toISOString(),
      };
      save();
      await registerAt(options.stateUrl, `node.${options.ref}.active`, active);
    }

    log(`[switch] ${wanted} <- ${plan.launch}`);
    const rec = await launchRow({
      name: rowName,
      tag: 'switch',
      command: plan.launch,
      shell: true,
      ...(plan.cwd ? { cwd: plan.cwd } : {}),
    }).catch(() => ({ id: '', pid: null as number | null }));
    if (!rec.id) {
      clearLease();
      active.state = 'failed';
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure('CRASHED', 'ProcessWrapper refused the row; nothing was started and the Idle Service may return', intent, wanted);
    }

    // 6. /health is the only proof the model is up. A 503 while loading is not a failure; a DEAD ROW is, and it is
    //    not worth waiting four minutes for a timeout to say what the exit code already said.
    const deadline = Date.now() + plan.timeoutMs;
    let ready = false;
    let died: string | null = null;
    while (Date.now() < deadline) {
      if (await healthy(plan.health)) { ready = true; break; }
      const rowNow = (await processes()).find((p: any) => String(p?.id ?? '') === rec.id);
      if (rowNow && !['running', 'starting'].includes(String(rowNow?.life ?? ''))) {
        const tail = await lastOutput(rec.id);
        died = `${wanted} exited (${rowNow?.life ?? 'gone'}${rowNow?.exitCode != null ? `, code ${rowNow.exitCode}` : ''})${tail ? `: ${tail}` : ''}`;
        break;
      }
      await sleep(1500);
      // renew the lease and repaint the loading card while a slow model loads: a blind four minutes reads as a hang
      writeLease(wanted, intent.by ?? 'switchboard');
      active = { ...active, at: now().toISOString(), detail: active.detail };
      await registerAt(options.stateUrl, `node.${options.ref}.active`, active);
      await registerAt(options.stateUrl, `node.${options.ref}.progress`, {
        label: `loading ${wanted}`, pct: null, detail: active.detail, at: active.at, source: 'switchboard',
      });
    }
    if (!ready) {
      await killRow(rec.id);
      const orphan = listener(plan.port);
      if (orphan) killPid(orphan);
      await stopSwitchRows(null);   // the requirements came up for THIS intent; they go down with it
      clearLease();
      await dropAt(options.stateUrl, `node.${options.ref}.progress`);
      return failure(died ? 'CRASHED' : 'API_SILENT',
        died ?? `${wanted} never answered ${plan.health} within ${Math.round(plan.timeoutMs / 1000)}s; the row was stopped`,
        intent, wanted);
    }

    active = {
      ...active,
      state: 'serving',
      pid: rec.pid,
      at: now().toISOString(),
      error: null,
      lease: true,
      detail: `${plan.modelFile ?? plan.model ?? ''} on :${plan.port}`.trim(),
      chain: [...links, { service: wanted, state: 'serving', port: plan.port, pid: rec.pid ?? null }],
    };
    save();
    await registerAt(options.stateUrl, `node.${options.ref}.progress`, {
      label: wanted,
      pct: null,
      detail: active.detail,
      at: active.at,
      source: 'switchboard',
    });
    log(`[switch] ${wanted} serving on :${plan.port} (pid ${rec.pid ?? '?'}) — the card is leased`);
    return active;
  }

  // ---- one tick: read the wish, act on a new one, publish what is true ----
  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (!booted) {
        booted = true;
        await bootRepair();
      }
      const entry = await pullAt(options.stateUrl, `node.${options.ref}.intent`);
      const content = entry?.content && typeof entry.content === 'object' ? (entry.content as any) : null;
      const intent: SwitchIntent | null = content && typeof content.service === 'string' && typeof content.at === 'string'
        ? (content as SwitchIntent)
        : null;

      if (intent && intent.at !== appliedAt) {
        // record BEFORE acting: a crash mid-switch must not replay the same wish every 5 s
        appliedAt = intent.at;
        save();
        await apply(intent);
      } else if (active.state === 'serving') {
        // the lease is a heartbeat: a switchboard that stops renewing must not pin the card out of mining
        writeLease(active.service, active.by ?? 'switchboard');
        if (active.port && !(await healthy(`http://127.0.0.1:${active.port}/health`))) {
          active = { ...active, state: 'failed', error: { code: 'API_SILENT', message: `the service stopped answering on :${active.port}` }, detail: null };
          clearLease();
          await dropAt(options.stateUrl, `node.${options.ref}.progress`);
          save();
          log('[switch] the serving service went silent — lease released, the Idle Service may return');
        }
      } else if (active.state === 'failed' && !leaseMine()) {
        // a failed switch leaves no lease; nothing else to do but keep saying so
      }

      active = { ...active, at: now().toISOString(), lease: leaseMine() };
      await registerAt(options.stateUrl, `node.${options.ref}.active`, active);
    } finally {
      busy = false;
    }
  }

  // ---- a boot repair: a lease we wrote with no service behind it is a stuck card ----
  async function bootRepair(): Promise<void> {
    if (!leaseMine()) return;
    const list = await processes();
    const alive = list.filter((p: any) => (String(p?.tag ?? '') === 'switch' || String(p?.name ?? '').endsWith(':agent'))
      && (p?.life === 'running' || p?.life === 'starting'));
    if (alive.length === 0) {
      clearLease();
      active = { ...active, state: 'failed', lease: false, error: { code: 'CRASHED', message: 'a service lease was left with no service behind it at boot' }, detail: 'lease released' };
      save();
      log('[switch] boot: stale service lease with no row behind it — released');
    }
  }

  // ---- the asker's side: write the intent into the target node's own State ----
  async function peerStateUrl(ref: string): Promise<{ ok: true; url: string } | SwitchRefusal> {
    if (!ref || ref === options.ref) return { ok: true, url: options.stateUrl };
    const entry = await pullAt(options.stateUrl, `node.${ref}`);
    const to = entry?.content?.to;
    if (typeof to === 'string' && /^https?:\/\//.test(to)) return { ok: true, url: String(to).replace(/\/$/, '') };
    return { ok: false, code: 'NO_PEER', message: `this node's State has no link entry node.${ref} — is that node joined and up?` };
  }

  async function request(wish: { node?: string; service: string; model?: string; port?: number; ctx?: number; note?: string }): Promise<Record<string, unknown>> {
    const target = String(wish.node ?? '').trim().toLowerCase() || options.ref;
    const service = String(wish.service ?? '').trim();
    if (!service) return { ok: false, code: 'BAD_INTENT', message: 'a switch needs a service name' };
    const where = await peerStateUrl(target);
    if (!where.ok) return { ok: false, code: where.code, message: where.message };

    const intent: SwitchIntent = {
      service,
      at: now().toISOString(),
      by: 'mcp',
      ...(wish.model ? { model: String(wish.model) } : {}),
      ...(Number.isFinite(Number(wish.port)) && Number(wish.port) > 0 ? { port: Number(wish.port) } : {}),
      ...(Number.isFinite(Number(wish.ctx)) && Number(wish.ctx) > 0 ? { ctx: Number(wish.ctx) } : {}),
      ...(wish.note ? { note: String(wish.note).slice(0, 200) } : {}),
    };
    const written = await registerAt(where.url, `node.${target}.intent`, intent);
    if (!written) return { ok: false, code: 'STATE_REFUSED', message: `${where.url} refused the intent` };
    const back = await pullAt(where.url, `node.${target}.intent`);
    // the local node acts now rather than on the next tick: a switch should feel like an answer
    if (target === options.ref) void tick();
    return {
      ok: true,
      node: target,
      service,
      intentAt: intent.at,
      stateUrl: where.url,
      written: back?.content ?? intent,
      note: target === options.ref ? 'this node acts on it now; watch node.<ref>.active' : 'the target node picks it up on its next tick (~5 s); watch its node.<ref>.active',
    };
  }

  async function read(node?: string): Promise<Record<string, unknown>> {
    const target = String(node ?? '').trim().toLowerCase() || options.ref;
    const where = await peerStateUrl(target);
    if (!where.ok) return { ok: false, code: where.code, message: where.message };
    const [act, intent, idle] = await Promise.all([
      pullAt(where.url, `node.${target}.active`),
      pullAt(where.url, `node.${target}.intent`),
      pullAt(where.url, `node.${target}.idle`),
    ]);
    return {
      ok: true,
      node: target,
      stateUrl: where.url,
      active: act?.content ?? null,
      intent: intent?.content ?? null,
      idle: idle?.content ?? null,
      at: now().toISOString(),
    };
  }

  return {
    tick,
    status: () => active,
    request,
    read,
    stop: () => {
      /* the interval belongs to startSwitchboard, which owns the timer */
    },
  };
}

/** Start the loop. The caller wires `stop()` into shutdown; a switchboard never exits on its own. */
export function startSwitchboard(options: SwitchboardOptions): Switchboard {
  const board = createSwitchboard(options);
  void board.tick();
  const timer = setInterval(() => void board.tick(), options.intervalMs ?? 5000);
  timer.unref?.();
  return { ...board, stop: () => clearInterval(timer) };
}

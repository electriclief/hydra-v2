/**
 * @module statePublisher
 * @description The root's own branch in State: who it is, what it can launch (the Store),
 *              and one entry per process life. Publishing is best-effort and one-way — PM
 *              never reads State back, and a State that is down never stops a launch.
 * @intent The operator's ladder starts at the app: `pm.root` names its parent rung, its
 *         children name it, and every process life is an entry a display can follow. The
 *         entry carries a render map, because a door that states what it looks like is a
 *         door a template can draw without knowing the module.
 */

import process from 'node:process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProcessRecord } from './processWrapper.js';
import type { RegistryState } from './registryStore.js';

// --- Interface Definitions ---

export interface StatePublisherOptions {
  /** Registry base, e.g. http://127.0.0.1:8127. Empty = publishing off. */
  stateUrl: string;
  /** Where this root answers, so a process stream has an absolute URL. */
  baseUrl: string;
  /** This node's ref (node.json), used for the parent rung. */
  ref: string;
  /** Most entries kept in pm.processes.<id> (default 80; the oldest are dropped). */
  keepProcesses?: number;
  /** Register timeout (default 1500 ms). */
  timeoutMs?: number;
  /** How often every current entry is re-registered (default 20000 ms) — the heartbeat that keeps ages honest. */
  heartbeatMs?: number;
  /** Where a failure is said out loud (default console.log). */
  log?: (line: string) => void;
}

/** What the root says about itself. */
export interface RootFacts {
  port: number;
  host: string;
  startedAt: number;
  argv: string[];
  cwd: string;
}

/** One registration as it goes on the wire. */
export interface StateRegistration {
  name: string;
  content: Record<string, unknown>;
  tier: string;
  parent: string | null;
  render: Record<string, unknown>;
  update?: Record<string, unknown>;
}

export interface StatePublisher {
  readonly enabled: boolean;
  root(facts: RootFacts): Promise<void>;
  commands(registry: RegistryState): Promise<void>;
  /** The one-entry answer to "what is this node doing": counts + every life, small enough to pull once. */
  summary(records: ProcessRecord[], startedAt: number): Promise<void>;
  /** V2.1 — the map PM issued: one row per module, hydra.db's hydra.ports collection. */
  ports(entries: Array<{ module: string; port: number; issuedAt: string; by: string; node: string | null }>): Promise<void>;
  process(record: ProcessRecord, baseUrl?: string): Promise<void>;
  dropProcess(id: string): Promise<void>;
  /** Drop this root's own entries: a clean stop leaves no ghost in State. */
  close(): Promise<void>;
}

// --- Function Definitions ---

/** Read the node's ref from the instance layer (module/Menu/data/node.json), or 'node'. */
export function readNodeRef(start: string = path.dirname(fileURLToPath(import.meta.url))): string {
  const candidates = [
    process.env.PW_NODE_JSON,
    // public/js → module → shelf → Menu/data
    path.resolve(start, '..', '..', '..', 'Menu', 'data', 'node.json'),
    path.resolve(start, '..', '..', 'data', 'node.json'),
  ].filter((p): p is string => typeof p === 'string' && p.length > 0);
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { ref?: unknown };
      if (typeof parsed.ref === 'string' && parsed.ref.trim()) return parsed.ref.trim().toLowerCase();
    } catch {
      /* the next candidate may exist */
    }
  }
  return 'node';
}

/** A name segment State will accept: letters/digits/_/-, starting alphanumeric. */
function segment(raw: string): string {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'process';
}

/** The stream a display subscribes to — the wrapper's own SSE, addressed absolutely.
 *  A door bound to 0.0.0.0 has no dialable address of its own: 127.0.0.1 is the local reader's. */
export function streamUrlFor(baseUrl: string, id: string): string {
  const base = String(baseUrl || '').replace(/\/+$/, '').replace('//0.0.0.0', '//127.0.0.1');
  return `${base}/api/processes/${encodeURIComponent(id)}/stream`;
}

/** The first non-internal IPv4 this box has, so a LAN reader has somewhere to aim. */
function lanAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return null;
}

export function buildRootRegistration(facts: RootFacts, ref: string): StateRegistration {
  const lan = facts.host === '0.0.0.0' ? lanAddress() : null;
  return {
    name: 'pm.root',
    tier: 'app',
    parent: `node.${segment(ref)}`,
    content: {
      id: 'pm',
      module: 'processWrapper',
      pid: process.pid,
      argv: facts.argv,
      cwd: facts.cwd,
      bindHost: facts.host,
      host: facts.host === '0.0.0.0' ? '127.0.0.1' : facts.host,
      port: facts.port,
      url: `http://${facts.host === '0.0.0.0' ? '127.0.0.1' : facts.host}:${facts.port}`,
      lanUrl: lan ? `http://${lan}:${facts.port}` : null,
      startedAt: new Date(facts.startedAt).toISOString(),
      since: new Date(facts.startedAt).toISOString(),
      at: new Date().toISOString(),
    },
    render: {
      kind: 'card',
      title: 'Process Manager',
      fields: ['pid', 'port', 'startedAt', 'cwd'],
      note: 'the root: every process on this node comes from here',
    },
    update: { every: '30s' },
  };
}

export function buildCommandsRegistration(registry: RegistryState): StateRegistration {
  return {
    name: 'pm.commands',
    tier: 'app',
    parent: 'pm.root',
    content: {
      count: registry.commands.length,
      updatedAt: registry.lastUpdated ?? null,
      at: new Date().toISOString(),
      commands: registry.commands.map((c) => ({
        name: c.name,
        command: c.command,
        args: c.args,
        cwd: c.cwd,
        tag: c.tag,
        isolation: c.isolation,
        description: c.description,
      })),
    },
    render: {
      kind: 'table',
      title: 'The Store',
      fields: ['name', 'command', 'args', 'tag', 'description'],
      note: 'what this root can launch, by name',
    },
  };
}

/** V2.1 — the port a process declares on its own command line (--port N or --port=N), and the resolve url that goes with it. */
export function portOfArgs(args: string[] | null | undefined): number | null {
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    if (a === '--port' && list[i + 1] && /^\d+$/.test(list[i + 1])) return Number(list[i + 1]);
    const m = /^--port=(\d+)$/.exec(a);
    if (m) return Number(m[1]);
  }
  return null;
}

export function buildProcessRegistration(record: ProcessRecord, baseUrl: string): StateRegistration {
  const port = portOfArgs(record.args);
  const resolve = port ? `http://127.0.0.1:${port}` : null;
  return {
    name: `pm.processes.${segment(record.id)}`,
    tier: 'app',
    parent: 'pm.root',
    content: {
      id: record.id,
      name: record.name,
      tag: record.tag,
      command: record.command,
      args: record.args,
      cwd: record.cwd,
      pid: record.pid,
      // V2.1 — "I'm live, here is my port and resolve": the row names the port it bound and how to reach it, if any.
      port,
      resolve,
      life: record.life,
      spawnedAt: new Date(record.spawnedAt).toISOString(),
      endedAt: record.endedAt ? new Date(record.endedAt).toISOString() : null,
      exitCode: record.exitCode,
      error: record.error,
      chars: record.chars,
      streamUrl: streamUrlFor(baseUrl, record.id),
      at: new Date().toISOString(),
    },
    render: {
      kind: 'console',
      title: record.name,
      stream: streamUrlFor(baseUrl, record.id),
      fields: ['life', 'pid', 'port', 'exitCode', 'chars'],
      note: 'the console of one life, subscribed over the api',
    },
    update: { every: '2s', stream: streamUrlFor(baseUrl, record.id) },
  };
}

export function buildSummaryRegistration(records: ProcessRecord[], startedAt: number, baseUrl: string): StateRegistration {
  const live = records.filter((r) => r.life === 'running' || r.life === 'starting');
  return {
    name: 'pm.summary',
    tier: 'app',
    parent: 'pm.root',
    content: {
      at: new Date().toISOString(),
      pid: process.pid,
      startedAt: new Date(startedAt).toISOString(),
      uptimeS: Math.round((Date.now() - startedAt) / 1000),
      counts: {
        lives: records.length,
        running: live.length,
        exited: records.filter((r) => r.life === 'exited').length,
        failed: records.filter((r) => r.life === 'failed').length,
        killed: records.filter((r) => r.life === 'killed').length,
      },
      // One row per life, small: a reader that wants the console pulls the streamUrl.
      lives: records
        .slice()
        .sort((a, b) => b.spawnedAt - a.spawnedAt)
        .map((r) => ({
          id: r.id,
          name: r.name,
          life: r.life,
          pid: r.pid,
          port: portOfArgs(r.args),
          resolve: portOfArgs(r.args) ? `http://127.0.0.1:${portOfArgs(r.args)}` : null,
          startedAt: new Date(r.spawnedAt).toISOString(),
          ageS: Math.max(0, Math.round(((r.endedAt ?? Date.now()) - r.spawnedAt) / 1000)),
          chars: r.chars.stdout + r.chars.stderr,
          streamUrl: streamUrlFor(baseUrl, r.id),
        })),
    },
    render: {
      kind: 'table',
      title: 'The table',
      fields: ['name', 'life', 'pid', 'port', 'ageS', 'chars'],
      note: 'what this root is running; one life per row, the console at streamUrl',
    },
    update: { every: '20s' },
  };
}

/** Build the publisher. Every failure is logged and swallowed: State being down never blocks a launch. */
export function buildPortsRegistration(entries: Array<{ module: string; port: number; issuedAt: string; by: string; node: string | null }>): StateRegistration {
  return {
    name: 'pm.ports',
    tier: 'app',
    parent: 'pm.root',
    content: {
      at: new Date().toISOString(),
      count: entries.length,
      note: 'issued by the Process Manager; remembered in hydra.db (collection hydra.ports) so the whole LAN reads the same map',
      ports: entries.map((e) => ({ module: e.module, port: e.port, issuedAt: e.issuedAt, by: e.by, node: e.node })),
    },
    render: {
      kind: 'table',
      title: 'Ports issued by the Process Manager',
      fields: ['module', 'port', 'issuedAt', 'node'],
      note: 'one row per module: the number PM chose and remembers',
    },
    update: { every: '20s' },
  };
}

/** Build the publisher. Every failure is logged and swallowed: State being down never blocks a launch. */
export function createStatePublisher(options: StatePublisherOptions): StatePublisher {
  const base = String(options.stateUrl || '').replace(/\/+$/, '');
  const enabled = base.length > 0;
  const timeoutMs = options.timeoutMs ?? 1500;
  const keep = Math.max(1, options.keepProcesses ?? 80);
  const log = options.log ?? ((line: string) => console.log(line));
  const lastSent = new Map<string, string>();
  const warned = new Set<string>();
  const published = new Set<string>();
  /** What this root currently holds in State — re-registered on the heartbeat. */
  const current = new Map<string, StateRegistration>();
  /** Registrations that failed (State not up yet) — retried on the same tick. */
  const pending = new Map<string, StateRegistration>();
  const heartbeatMs = Math.max(2000, options.heartbeatMs ?? 20000);
  let tickTimer: ReturnType<typeof setInterval> | null = null;

  const tick = (): void => {
    void (async () => {
      // 1. anything that has not landed yet, retried
      for (const registration of Array.from(pending.values())) await post(registration, keyOf(registration));
      // 2. the heartbeat: everything that has landed, re-registered so `at` stays fresh and a State
      //    that restarted (it boots blank) gets the root's whole branch back without a PM restart.
      for (const registration of Array.from(current.values())) await post(registration, keyOf(registration), true);
    })();
  };

  const post = async (registration: StateRegistration, dedupeKey: string, force = false): Promise<void> => {
    if (!enabled) return;
    if (!force && lastSent.get(registration.name) === dedupeKey) return;
    try {
      const res = await fetch(`${base}/api/state/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(registration),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`register answered ${res.status}`);
      lastSent.set(registration.name, dedupeKey);
      published.add(registration.name);
      current.set(registration.name, registration);
      warned.delete(registration.name);
      pending.delete(registration.name);
    } catch (err) {
      // State comes up after the root on this box: a failed publish is retried, not lost.
      pending.set(registration.name, registration);
      if (!warned.has(registration.name)) {
        warned.add(registration.name);
        log(`[state] ${registration.name} not published yet: ${(err as Error).message}`);
      }
    }
  };

  const drop = async (name: string): Promise<void> => {
    if (!enabled) return;
    try {
      await fetch(`${base}/api/state/drop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      /* best effort: a drop that cannot land is a ghost, not a failure of the launch */
    }
    lastSent.delete(name);
    published.delete(name);
  };

  /** Volatile fields are left out of the dedupe key so a re-publish of the same facts is free. */
  const keyOf = (reg: StateRegistration): string => {
    const { at, ...rest } = reg.content as { at?: unknown; [k: string]: unknown };
    return JSON.stringify({ ...rest, tier: reg.tier, parent: reg.parent });
  };

  if (enabled) {
    tickTimer = setInterval(tick, heartbeatMs);
    // a heartbeat must never be the reason a stopping process stays alive
    (tickTimer as unknown as { unref?: () => void }).unref?.();
  }

  return {
    enabled,
    async root(facts) {
      const reg = buildRootRegistration(facts, options.ref);
      await post(reg, keyOf(reg));
    },
    async commands(registry) {
      const reg = buildCommandsRegistration(registry);
      await post(reg, keyOf(reg));
    },
    async summary(records, startedAt) {
      const reg = buildSummaryRegistration(records, startedAt, options.baseUrl);
      await post(reg, keyOf(reg));
    },
    async ports(entries) {
      const reg = buildPortsRegistration(entries);
      await post(reg, keyOf(reg));
    },
    async process(record, baseUrl = options.baseUrl) {
      const reg = buildProcessRegistration(record, baseUrl);
      await post(reg, keyOf(reg));
      if (published.size > keep + 2) {
        // the oldest entries are the ended ones: drop them so a long-running root does not leak state
        const names = Array.from(published).filter((n) => n.startsWith('pm.processes.')).sort();
        for (const name of names.slice(0, Math.max(0, names.length - keep))) await drop(name);
      }
    },
    async dropProcess(id) {
      await drop(`pm.processes.${segment(id)}`);
    },
    async close() {
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      pending.clear();
      const names = new Set<string>([...published, ...current.keys()]);
      current.clear();
      for (const name of names) await drop(name);
    },
  };
}

// --- Built-in Test Suite ---

export async function runTests(): Promise<void> {
  const results: string[] = [];
  const ok = (label: string, cond: boolean, extra = '') => {
    console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
    results.push(`${cond ? 'pass' : 'FAIL'} ${label}`);
  };

  const http = await import('node:http');
  const ref = readNodeRef();
  ok('readNodeRef answers a clean segment', /^[a-z0-9][a-z0-9._-]*$/.test(ref), ref);

  const rootReg = buildRootRegistration({ port: 8125, host: '127.0.0.1', startedAt: Date.now(), argv: ['x'], cwd: 'C:/x' }, '123');
  ok('the root names its parent rung', rootReg.name === 'pm.root' && rootReg.tier === 'app' && rootReg.parent === 'node.123');
  ok('the root carries a render map a template can draw', rootReg.render.kind === 'card' && Array.isArray(rootReg.render.fields));
  ok('a 0.0.0.0 bind is published as a dialable stream', streamUrlFor('http://0.0.0.0:8125', 'x') === 'http://127.0.0.1:8125/api/processes/x/stream');
  const lanRoot = buildRootRegistration({ port: 8125, host: '0.0.0.0', startedAt: Date.now(), argv: [], cwd: 'C:/x' }, '123');
  ok('a LAN bind names the address a peer can reach', lanRoot.content.bindHost === '0.0.0.0' && String(lanRoot.content.url).startsWith('http://127.0.0.1:8125') && (lanRoot.content.lanUrl === null || String(lanRoot.content.lanUrl).startsWith('http://')), JSON.stringify({ url: lanRoot.content.url, lanUrl: lanRoot.content.lanUrl }));

  const registry: RegistryState = {
    version: 1,
    lastUpdated: '2026-11-28T00:00:00.000Z',
    commands: [{
      name: 'mine', command: 'srbminer.exe', args: ['--algo', 'pearl'], cwd: 'C:/m', env: {}, shell: false,
      isolation: 'in-loop', description: 'the gpu miner', tag: 'miner',
      createdAt: '2026-11-28T00:00:00.000Z', updatedAt: '2026-11-28T00:00:00.000Z',
    }],
  };
  const cmdReg = buildCommandsRegistration(registry);
  ok('the store publishes its launchables', cmdReg.name === 'pm.commands' && cmdReg.parent === 'pm.root' && cmdReg.content.count === 1);
  ok('the store does not leak env', JSON.stringify(cmdReg.content).includes('"env"') === false);

  const rec: ProcessRecord = {
    id: 'state-8127-002-219a', name: 'state-8127', tag: 'door', isolation: 'in-loop',
    command: 'node', args: ['main.js'], cwd: 'C:/x', shell: false, pid: 4242, life: 'running',
    spawnedAt: Date.now(), endedAt: null, exitCode: null, signal: null,
    chars: { stdout: 10, stderr: 0 }, truncated: false, streamFile: 'C:/x/streams/s.txt', error: null,
  };
  const procReg = buildProcessRegistration(rec, 'http://127.0.0.1:8125/');
  ok('a life is one entry under the root', procReg.name === 'pm.processes.state-8127-002-219a' && procReg.parent === 'pm.root');
  const sum = buildSummaryRegistration([rec, { ...rec, id: 'b-2', name: 'b', life: 'exited', endedAt: Date.now() }], Date.now() - 60000, 'http://127.0.0.1:8125');
  const sumCounts = (sum.content as { counts: Record<string, number> }).counts;
  ok('the summary counts every life', sum.name === 'pm.summary' && sumCounts.lives === 2 && sumCounts.running === 1 && sumCounts.exited === 1, JSON.stringify(sumCounts));
  ok('the summary carries one small row per life', Array.isArray(sum.content.lives) && sum.content.lives.length === 2 && sum.content.lives.every((l: { streamUrl?: string; ageS?: number }) => typeof l.streamUrl === 'string' && typeof l.ageS === 'number'));
  ok('a life names its stream absolutely', procReg.content.streamUrl === 'http://127.0.0.1:8125/api/processes/state-8127-002-219a/stream');
  ok('a life carries the console render map', procReg.render.kind === 'console' && procReg.render.stream === procReg.content.streamUrl);

  // a real little registry: the publisher posts, dedupes, and drops
  const seen: Array<{ name: string; content: Record<string, unknown> }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) as Record<string, unknown> : {};
      if (String(req.url).endsWith('/register')) seen.push({ name: String(parsed.name), content: parsed as Record<string, unknown> });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', () => ready()));
  const port = (server.address() as { port: number }).port;
  const quiet: string[] = [];
  const pub = createStatePublisher({ stateUrl: `http://127.0.0.1:${port}`, baseUrl: 'http://127.0.0.1:8125', ref: '123', log: (l) => quiet.push(l) });

  await pub.root({ port: 8125, host: '127.0.0.1', startedAt: Date.now(), argv: ['a'], cwd: 'C:/x' });
  await pub.commands(registry);
  await pub.process(rec);
  ok('the publisher posts three entries', seen.length === 3 && seen.map((s) => s.name).sort().join(',') === 'pm.commands,pm.processes.state-8127-002-219a,pm.root', seen.map((s) => s.name).join(','));
  ok('the wire carries tier, parent and render', seen[0].content.tier === 'app' && typeof seen[0].content.parent === 'string' && typeof seen[0].content.render === 'object');
  await pub.process(rec);
  ok('an identical publish is deduped (no second call)', seen.length === 3, String(seen.length));
  const ended = { ...rec, life: 'exited' as const, endedAt: Date.now(), exitCode: 0 };
  await pub.process(ended);
  ok('a change publishes again', seen.length === 4 && (seen[3].content.content as Record<string, unknown>).life === 'exited');
  await pub.dropProcess(rec.id);
  await pub.close();
  await new Promise<void>((done) => server.close(() => done()));
  ok('a broken registry is logged once and never thrown', quiet.length === 0);

  const dead = createStatePublisher({ stateUrl: 'http://127.0.0.1:9', baseUrl: 'http://127.0.0.1:8125', ref: '123', timeoutMs: 250, log: (l) => quiet.push(l) });
  await dead.root({ port: 8125, host: '127.0.0.1', startedAt: Date.now(), argv: [], cwd: 'C:/x' });
  await dead.root({ port: 8125, host: '127.0.0.1', startedAt: Date.now(), argv: [], cwd: 'C:/x' });
  ok('a State that is down is said once, and never blocks', quiet.length === 1 && quiet[0].includes('pm.root'), JSON.stringify(quiet));

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`[statePublisher] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join('\n'));
}

// runTests();

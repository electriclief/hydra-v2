/**
 * @module gpuPublisher
 * @description WHAT THIS BOX HAS, published per DEVICE: `node.<ref>.gpus` on State — the count, the
 *              summed VRAM, how many of them reported a figure, and one row per die with its own id.
 *              This is the branch a fleet tree reads as "5 GPUs · 48 GB", and the one a device pick
 *              needs when four dies share a single name (Tesla M10).
 * @intent Operator's rule for the Salvage main build: "publish node.main.gpu per die (4 x M10 8 GB +
 *         RX 6800 16 GB) so the fleet tree shows 48 GB and llama.cpp can pick a device per die instead
 *         of one card". The register has the value in hand, so the register publishes it — node.json's
 *         `gpu` string is the DECLARATION and stays beside it as `declared`.
 *
 * The branch needs a heartbeat (State boots empty): republishing every minute is what keeps it there,
 * and `at` is how a reader tells a live row from a dead one. A State that does not answer is logged
 * once and never retried in a loop — the door keeps serving reads regardless.
 */

import type { GpuRead, ResourceReads } from './resourceSchema.js';

// --- Interface Definitions ---

export interface GpuDie {
  id: string | null;
  index: number | null;
  name: string;
  vramMb: number | null;
  vramSource: GpuRead['vramSource'];
  memUsedMb: number | null;
}

export interface GpuPublishContent {
  at: string;
  source: 'resource-manager';
  ref: string;
  /** The node.json `gpu` string — a claim, kept beside the measurement so the two can disagree out loud. */
  declared: string | null;
  count: number;
  totalMb: number;
  known: number;
  dies: GpuDie[];
}

export interface GpuPublisherOptions {
  /** State's base URL, e.g. http://127.0.0.1:8127. Empty = publish nothing (the door still reads). */
  stateUrl: string;
  /** This node's ref, as State names it. */
  ref: string;
  /** The register's read — already force-fresh or cached, the publisher does not care. */
  reads: () => Promise<ResourceReads>;
  /** Heartbeat interval (default 60_000 ms). */
  everyMs?: number;
  /** Owner string so another writer cannot silently take the branch (default 'resource-manager'). */
  owner?: string;
  /** node.json's declared gpu string, carried as a claim beside the measurement. */
  declared?: string | null;
  /** Test seam: how to post a registration. Default: POST <stateUrl>/api/state/register. */
  send?: (url: string, body: unknown) => Promise<void>;
  /** Event_Handler's base URL for a threshold crossing (default http://127.0.0.1:8126, env RM_EVENTS). Empty = no events. */
  eventsUrl?: string;
  /** VRAM pressure thresholds in percent of the card's own total (defaults 85 high / 75 cleared, env RM_GPU_HIGH/CLEAR). */
  highPct?: number;
  clearPct?: number;
  /** Test seam: how to fire an event. Default: POST <eventsUrl>/api/events/trigger. */
  emit?: (name: string, payload: Record<string, unknown>) => void;
  log?: (line: string) => void;
}

/** The one number a scheduler asks before it loads a model: how much of the card is already spoken for. */
export interface GpuPressure {
  usedPct: number;
  usedMb: number;
  vramMb: number;
  freeMb: number;
  die: string | null;
}

export interface GpuPublisher {
  name: string;
  /** One publication; resolves false when no State URL is configured. Throws on a failed post. */
  publishOnce(): Promise<boolean>;
  start(): void;
  stop(): void;
  /** True after the last successful publication. */
  healthy(): boolean;
}

// --- Function Definitions ---

/** State's own ref rule: lowercase, `[a-z0-9._-]`, no leading/trailing separators. */
export function refOf(raw: unknown, fallback = 'node'): string {
  const text = String(raw ?? '').trim().toLowerCase();
  const clean = text.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || fallback;
}

/** The branch content: a measurement with its declaration beside it, never merged into it. */
export function gpuContent(reads: ResourceReads, ref: string, declared: string | null = null, at: number = Date.now()): GpuPublishContent {
  const gpus = Array.isArray(reads.gpus) ? reads.gpus : [];
  const total = reads.gpuTotal ?? {
    count: gpus.length,
    totalMb: gpus.reduce((sum, gpu) => sum + (typeof gpu.vramMb === 'number' && gpu.vramMb > 0 ? gpu.vramMb : 0), 0),
    known: gpus.filter((gpu) => typeof gpu.vramMb === 'number' && gpu.vramMb > 0).length,
  };
  return {
    at: new Date(at).toISOString(),
    source: 'resource-manager',
    ref,
    declared: declared ?? null,
    count: total.count,
    totalMb: total.totalMb,
    known: total.known,
    dies: gpus.map((gpu) => ({
      id: gpu.id ?? null,
      index: typeof gpu.index === 'number' ? gpu.index : null,
      name: gpu.name,
      vramMb: gpu.vramMb,
      vramSource: gpu.vramSource,
      memUsedMb: gpu.memUsedMb,
    })),
  };
}

// --- pressure: the crossing, not the judgement ---
// A CROSSING is an event (something happened at a moment); whether the card *should* be shed is a Phoenix decision
// (train 6f458e35 / sweep STEP 5) and stays out of this module. Hysteresis (high at 85%, cleared at 75%) is what
// stops a card sitting on the line from firing a pair every poll.
export function pressureOf(content: GpuPublishContent): GpuPressure | null {
  const rows = content.dies.filter((die) => typeof die.memUsedMb === 'number' && typeof die.vramMb === 'number' && (die.vramMb ?? 0) > 0);
  if (!rows.length) return null;
  const worst = rows.reduce((a, b) => ((b.memUsedMb ?? 0) / (b.vramMb ?? 1) > (a.memUsedMb ?? 0) / (a.vramMb ?? 1) ? b : a));
  const usedMb = Math.round(worst.memUsedMb ?? 0);
  const vramMb = Math.round(worst.vramMb ?? 0);
  return { usedPct: Math.round((usedMb / vramMb) * 1000) / 10, usedMb, vramMb, freeMb: Math.max(0, vramMb - usedMb), die: worst.name ?? null };
}

async function defaultSend(url: string, body: unknown): Promise<void> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`state answered ${res.status}: ${text.slice(0, 200)}`);
  }
}

export function createGpuPublisher(options: GpuPublisherOptions): GpuPublisher {
  const owner = options.owner ?? 'resource-manager';
  const everyMs = options.everyMs ?? 60_000;
  const send = options.send ?? defaultSend;
  const log = options.log ?? ((line: string) => console.log(line));
  const ref = refOf(options.ref);
  const name = `node.${ref}.gpus`;
  const eventsUrl = String(options.eventsUrl ?? process.env.RM_EVENTS ?? 'http://127.0.0.1:8126').replace(/\/+$/, '');
  const highPct = Number.isFinite(options.highPct) ? (options.highPct as number) : Number(process.env.RM_GPU_HIGH ?? 85);
  const clearPct = Number.isFinite(options.clearPct) ? (options.clearPct as number) : Number(process.env.RM_GPU_CLEAR ?? 75);
  const fire = options.emit ?? ((event: string, payload: Record<string, unknown>) => {
    if (!eventsUrl || typeof fetch !== 'function') return;
    void fetch(`${eventsUrl}/api/events/trigger`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: event, payload, source: 'process' }), signal: AbortSignal.timeout(3000),
    }).catch(() => undefined);
  });
  const forced = Boolean(options.emit);
  let high = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let healthy = false;
  let failing = false;

  function declareEvents(): void {
    if (!eventsUrl || forced || typeof fetch !== 'function') return;
    for (const ev of [
      { name: 'gpu.pressure.high', description: 'VRAM on this node crossed the high threshold (usedPct, freeMb)' },
      { name: 'gpu.pressure.cleared', description: 'VRAM fell back below the clear threshold, so the card has room again' },
    ]) {
      void fetch(`${eventsUrl}/api/events/declare`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ev), signal: AbortSignal.timeout(3000),
      }).catch(() => undefined);
    }
  }

  async function publishOnce(): Promise<boolean> {
    if (!options.stateUrl) return false;
    try {
      const reads = await options.reads();
      const content = gpuContent(reads, ref, options.declared ?? null);
      await send(`${options.stateUrl.replace(/\/+$/, '')}/api/state/register`, { name, content, owner });
      if (failing) {
        failing = false;
        log(`[gpus] ${name} publishing again — ${content.count} device(s), ${content.totalMb} MB`);
      }
      healthy = true;
      // a crossing is a fact about a moment; hysteresis keeps a card sitting on the line from firing every poll
      const pressure = pressureOf(content);
      if (pressure) {
        if (!high && pressure.usedPct >= highPct) {
          high = true;
          log(`[gpus] pressure HIGH — ${pressure.usedMb}/${pressure.vramMb} MB (${pressure.usedPct}%) on ${pressure.die ?? ref}, ${pressure.freeMb} MB free`);
          fire('gpu.pressure.high', { ref, ...pressure, threshold: highPct });
        } else if (high && pressure.usedPct <= clearPct) {
          high = false;
          log(`[gpus] pressure CLEARED — ${pressure.usedMb}/${pressure.vramMb} MB (${pressure.usedPct}%), ${pressure.freeMb} MB free`);
          fire('gpu.pressure.cleared', { ref, ...pressure, threshold: clearPct });
        }
      }
      return true;
    } catch (err) {
      healthy = false;
      // ONE line per failure episode: a State that is down is news once, not a log flood.
      if (!failing) {
        failing = true;
        log(`[gpus] ${name} NOT published — ${err instanceof Error ? err.message : String(err)} (reads are unaffected)`);
      }
      throw err;
    }
  }

  return {
    name,
    publishOnce,
    start(): void {
      if (timer) return;
      declareEvents();
      if (!options.stateUrl) {
        log('[gpus] no state URL configured — the register reads, but publishes no node.<ref>.gpus branch');
        return;
      }
      void publishOnce().catch(() => undefined);
      timer = setInterval(() => void publishOnce().catch(() => undefined), everyMs);
      // a heartbeat must not hold the process open on its own
      (timer as unknown as { unref?: () => void }).unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
    healthy: () => healthy,
  };
}

// --- Built-in Test Suite ---

export async function runTests(): Promise<void> {
  const results: string[] = [];
  const ok = (label: string, cond: boolean, extra = '') => {
    console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
    results.push(`${cond ? 'pass' : 'FAIL'} ${label}`);
  };

  const reads: ResourceReads = {
    collectedAt: 'now',
    node: 'box',
    platform: 'win32',
    cpu: { model: 'x', cores: 8, loadPct: 1 },
    ram: { totalMb: 32000, freeMb: 20000 },
    gpus: [
      { id: '00000000:03:00.0', index: 0, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
      { id: '00000000:04:00.0', index: 1, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
      { id: '00000000:05:00.0', index: 2, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
      { id: '00000000:06:00.0', index: 3, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
      { id: 'wmi:1', index: 1, name: 'AMD Radeon RX 6800', vramMb: 16384, vramSource: 'registry', memUsedMb: null },
    ],
    gpuTotal: { count: 5, totalMb: 49152, known: 5 },
    gpusObserved: [],
    disks: [],
    shares: [],
    notes: [],
  };

  const content = gpuContent(reads, refOf('123'), 'Radeon RX 6800, 16 GB', Date.parse('2026-12-04T00:00:00Z'));
  ok('publish: the content carries the summed truth', content.count === 5 && content.totalMb === 49152 && content.known === 5 && content.at === '2026-12-04T00:00:00.000Z');
  ok('publish: every die keeps its own id', content.dies.length === 5 && new Set(content.dies.map((d) => d.id)).size === 5);
  ok('publish: the declaration rides beside the measurement', content.declared === 'Radeon RX 6800, 16 GB' && content.source === 'resource-manager');
  ok('publish: the ref is State-safe', refOf(' 123 ') === '123' && refOf('') === 'node' && refOf('D4-C7') === 'd4-c7');

  const partial = gpuContent({ ...reads, gpuTotal: undefined, gpus: [{ name: 'mystery', vramMb: null, vramSource: 'unknown', memUsedMb: null }] }, 'x');
  ok('publish: an unknown card is counted, not summed', partial.count === 1 && partial.totalMb === 0 && partial.known === 0);

  const press = gpuContent({ ...reads, gpuTotal: { count: 1, totalMb: 16000, known: 1 }, gpus: [{ id: 'p', index: 0, name: 'RX', vramMb: 16000, vramSource: 'registry', memUsedMb: 14000 }] }, '123');
  const pressure = pressureOf(press);
  ok('pressure: used over total becomes a percentage and a free figure', pressure?.usedPct === 87.5 && pressure?.freeMb === 2000 && pressure?.die === 'RX');
  const noUsed = gpuContent({ ...reads, gpus: [{ id: 'q', index: 0, name: 'RX', vramMb: 16000, vramSource: 'registry', memUsedMb: null }] }, '123');
  ok('pressure: no used figure is null, never 0%', pressureOf(noUsed) === null);

  // a real post against a stub State, so the wire shape is proven rather than assumed
  const http = await import('node:http');
  const got: Array<{ url: string; body: Record<string, unknown> }> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      got.push({ url: req.url ?? '', body: JSON.parse(raw || '{}') as Record<string, unknown> });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const publisher = createGpuPublisher({ stateUrl: `http://127.0.0.1:${port}`, ref: '123', reads: async () => reads, declared: 'Radeon RX 6800, 16 GB', log: () => undefined });
  const landed = await publisher.publishOnce();
  ok('publish: one registration reaches the state door', landed === true && got.length === 1 && got[0].url === '/api/state/register');
  ok('publish: the branch is named node.<ref>.gpus', got[0]?.body?.name === 'node.123.gpus' && (got[0]?.body?.content as GpuPublishContent)?.count === 5);
  ok('publish: the owner is declared, so a foreign write is refused', got[0]?.body?.owner === 'resource-manager' && publisher.healthy() === true);

  const off = createGpuPublisher({ stateUrl: '', ref: '123', reads: async () => reads, log: () => undefined });
  ok('publish: no state URL publishes nothing and throws nothing', (await off.publishOnce()) === false);

  const dead = createGpuPublisher({ stateUrl: `http://127.0.0.1:${port}`, ref: '123', reads: async () => reads, log: () => undefined, send: async () => { throw new Error('state down'); } });
  let threw = false;
  try {
    await dead.publishOnce();
  } catch {
    threw = true;
  }
  ok('publish: a dead state is reported, not swallowed', threw === true && dead.healthy() === false);

  await new Promise<void>((resolve) => server.close(() => resolve()));

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`[gpuPublisher] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join('\n'));
}

// runTests();

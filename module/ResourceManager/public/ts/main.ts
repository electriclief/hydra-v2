/**
 * @module main
 * @description Boot: the register's door on 8129 — the booking store (data/bookings.json),
 *              the machine reader, and the HTTP face (GUI · API · MCP) on one port. Flags >
 *              environment (RM_*) > defaults; `--help` prints what this box is.
 * @intent The module runs the moment it starts — `node public/js/main.js`. The banner names
 *         every door and every file it owns; nothing runs invisibly. Nothing here decides
 *         anything: poll · book · pop · clear — the scheduler (later) does the thinking.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBookingStore, type BookingStore } from './bookingStore.js';
import { collectReads, loadShareList } from './resourceRead.js';
import { startApiServer } from './apiServer.js';
import { createGpuPublisher, refOf, type GpuPublisher } from './gpuPublisher.js';
// The inventory pass and the learned baseline are authored as plain JS on purpose (no build step, no types).
// Their contract is declared here instead: collection, the API probe, and the "unusual" band.
// @ts-ignore — inventory.js is hand-written JS, not a build output
import { startInventoryLoop, publishState } from './inventory.js';
// @ts-ignore — baseline.js is hand-written JS, not a build output
import { createBaseline } from './baseline.js';

// --- Interface Definitions ---

export interface MainOptions {
  port: number;
  host: string;
  token: string | null;
  /** The folder where bookings.json lives (default ./data). */
  dataDir: string;
  /** The declared shared folders file (default <dataDir>/shares.json; '' = follow dataDir). */
  sharesFile: string;
  /** State's base URL — the register publishes node.<ref>.gpus there ('' = read only, publish nothing). */
  stateUrl: string;
  /** This box's ref and declared gpu come from (default ../Menu/data/node.json). */
  nodeFile: string;
  /** The inventory/anomaly cadence in ms (default 30 000, env RM_INTERVAL_MS). */
  intervalMs: number;
  quiet: boolean;
}

export interface RunningResourceManager {
  store: BookingStore;
  api: Awaited<ReturnType<typeof startApiServer>>;
  options: MainOptions;
  /** The node.<ref>.gpus publication — present even when no State URL is configured (it then does nothing). */
  publisher: GpuPublisher;
  stop(): Promise<void>;
}

export const DEFAULTS: MainOptions = {
  port: 8129,
  host: '127.0.0.1',
  token: null,
  dataDir: './data',
  sharesFile: '',
  stateUrl: 'http://127.0.0.1:8127',
  nodeFile: '../Menu/data/node.json',
  intervalMs: 30_000,
  quiet: false,
};

// --- Function Definitions ---

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): { options: MainOptions; help: boolean } {
  const options: MainOptions = { ...DEFAULTS };
  const envPort = Number.parseInt((env.RM_PORT ?? '').trim(), 10);
  if (Number.isFinite(envPort) && envPort > 0) options.port = envPort;
  options.host = (env.RM_HOST ?? '').trim() || options.host;
  options.token = (env.RM_TOKEN ?? '').trim() || null;
  options.dataDir = (env.RM_DATA ?? '').trim() || options.dataDir;
  options.sharesFile = (env.RM_SHARES ?? '').trim() || options.sharesFile;
  if (env.RM_STATE !== undefined) options.stateUrl = (env.RM_STATE ?? '').trim();
  options.nodeFile = (env.RM_NODE ?? '').trim() || options.nodeFile;
  const envInterval = Number.parseInt((env.RM_INTERVAL_MS ?? '').trim(), 10);
  if (Number.isFinite(envInterval) && envInterval >= 1000) options.intervalMs = envInterval;

  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => String(argv[i + 1] ?? '');
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--port') {
      const port = Number.parseInt(next(), 10);
      if (Number.isFinite(port) && port >= 0) options.port = port;
      i++;
    } else if (arg === '--host') {
      options.host = next().trim() || options.host;
      i++;
    } else if (arg === '--token') {
      options.token = next().trim() || null;
      i++;
    } else if (arg === '--data') {
      options.dataDir = next().trim() || options.dataDir;
      i++;
    } else if (arg === '--shares') {
      options.sharesFile = next().trim() || options.sharesFile;
      i++;
    } else if (arg === '--state') {
      options.stateUrl = next().trim();
      i++;
    } else if (arg === '--node') {
      options.nodeFile = next().trim() || options.nodeFile;
      i++;
    } else if (arg === '--interval') {
      const ms = Number.parseInt(next(), 10);
      if (Number.isFinite(ms) && ms >= 1000) options.intervalMs = ms;
      i++;
    } else if (arg === '--quiet' || arg === '-q') options.quiet = true;
  }
  return { options, help };
}

export function printHelp(): void {
  console.log(
    [
      'resource-manager — the register of this node (reads resources; keeps bookings; never locks, never enforces)',
      '',
      'Usage: node public/js/main.js [flags]',
      '',
      '  --port <n>     port to serve on              (default 8129, env RM_PORT)',
      '  --host <ip>    interface to bind             (default 127.0.0.1, env RM_HOST)',
      '  --data <path>  folder holding bookings.json  (default ./data, env RM_DATA)',
      '  --shares <f>   declared shared folders file  (default <data>/shares.json, env RM_SHARES)',
      '  --state <url>  State to publish node.<ref>.gpus to (default http://127.0.0.1:8127, env RM_STATE;',
      '                 an empty value means read only — the register still answers /api/resources)',
      '  --node <f>     instance layer: this box\'s ref + declared gpu (default ../Menu/data/node.json, env RM_NODE)',
      '  --interval <ms> inventory/anomaly cadence       (default 30000, env RM_INTERVAL_MS)',
      '  --token <s>    shared token for /api/* and /mcp (env RM_TOKEN)',
      '  --quiet        no banner',
      '  --help         this text',
      '',
      'Doors:  / (the page) · /health · GET /api/resources · POST /api/resources/refresh ·',
      '        GET /api/bookings[/:id] · POST /api/book · POST /api/bookings/:id/pop · /clear ·',
      '        /mcp (rm_resources · rm_book · rm_bookings · rm_pop · rm_clear)',
    ].join('\n'),
  );
}

/**
 * The instance layer, read tolerantly: `ref` names this box and `gpu` is what the operator DECLARED.
 * A missing file is not an error — the box still reads, it just publishes under its hostname and
 * carries no declaration.
 */
export function loadInstance(file: string): { ref: string; declared: string | null } {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { ref?: unknown; gpu?: unknown };
    return {
      ref: refOf(parsed.ref ?? process.env.HYDRA_REF ?? os.hostname()),
      declared: typeof parsed.gpu === 'string' && parsed.gpu.trim() ? parsed.gpu.trim() : null,
    };
  } catch {
    return { ref: refOf(process.env.HYDRA_REF ?? os.hostname()), declared: null };
  }
}

export async function startResourceManager(overrides: Partial<MainOptions> = {}): Promise<RunningResourceManager> {
  const options: MainOptions = { ...DEFAULTS, ...overrides };
  const dataDir = path.resolve(options.dataDir);
  const sharesFile = path.resolve(options.sharesFile || path.join(dataDir, 'shares.json'));
  const shares = loadShareList(sharesFile);
  const collect = { shares };
  const reads = (): ReturnType<typeof collectReads> => collectReads(collect);
  const refreshReads = (): ReturnType<typeof collectReads> => collectReads({ ...collect, force: true });
  const store = createBookingStore({ dataDir, reads });

  // This node's identity and the State door it reports to: the register answers to a tier, not to a constant.
  const instance = loadInstance(path.resolve(options.nodeFile));
  // The baseline is the half of "unusual" that has to be learned: it folds every pass in, then compares the next
  // one with what this node normally does. A young baseline says "learning" instead of inventing a band.
  const baseline = createBaseline({ file: path.join(dataDir, 'baseline.json'), ref: instance.ref, quiet: options.quiet });

  const loop = startInventoryLoop({
    ref: instance.ref,
    stateUrl: options.stateUrl,
    intervalMs: options.intervalMs,
    root: path.resolve('..', '..'),
    quiet: options.quiet,
    onSample: async (sample: { inv: Record<string, unknown> }) => {
      // evaluate FIRST: the band that judges this sample must be the band that existed before the sample happened
      const verdict = baseline.evaluate(sample.inv);
      baseline.record(sample.inv, { skipUnusual: verdict.unusual });
      if (!options.stateUrl) return;
      // the anomaly entry exists only while something is unusual: a cleared finding disappears instead of going stale
      await publishState({
        stateUrl: options.stateUrl,
        name: `node.${instance.ref}.unusual`,
        content: verdict.unusual
          ? { ...verdict, source: 'ResourceManager', learnedFrom: baseline.summarize().metrics }
          : { at: verdict.at, unusual: false, learning: verdict.learning, findings: [], source: 'ResourceManager' },
      });
      await publishState({ stateUrl: options.stateUrl, name: `node.${instance.ref}.baseline`, content: baseline.summarize() });
    },
  });

  const api = await startApiServer({
    store,
    reads,
    refreshReads,
    port: options.port,
    host: options.host,
    token: options.token,
    publicDir: path.join(process.cwd(), 'public'),
    inventory: () => (loop.last() ? { inventory: loop.last()!.inv } : null),
    baseline: () => baseline.summarize(),
    redefine: (body: unknown) => baseline.redefine(body ?? {}),
    resetBaseline: () => baseline.reset(),
    apis: () => (loop.last() ? { apis: loop.last()!.apis } : null),
    refreshInventory: async () => {
      await loop.now();
      const latest = loop.last();
      return latest ? { inventory: latest.inv, apis: latest.apis } : {};
    },
  });

  // what the box HAS, per device — the operator's requirement for the two-card M10 + RX 6800 build
  const publisher = createGpuPublisher({
    stateUrl: options.stateUrl,
    ref: instance.ref,
    declared: instance.declared,
    reads,
  });
  publisher.start();

  if (!options.quiet) {
    console.log(`resource-manager — the register · http://${api.url.replace(/^http:\/\//, '')}`);
    console.log(`  register  ${store.dataFile} — ${store.active().length} active booking(s)`);
    console.log(`  gpus      ${publisher.name} → ${options.stateUrl || '(no state — read only)'} · declared: ${instance.declared ?? '(none in node.json)'}`);
    console.log(`  shares    ${sharesFile}${shares.length ? ` — ${shares.length} declared` : ' — none declared (create it to list Hydra shared folders)'}`);
    console.log('  page      /        — the machine, the register, the book form');
    console.log('  api       GET /api/resources · POST /api/book · POST /api/bookings/:id/pop|clear · GET /api/bookings');
    console.log(`  live      GET /api/inventory · GET /api/apis  — published to ${options.stateUrl || '(no state)'} as node.${instance.ref}.inventory / .apis`);
    console.log(`  unusual   GET /api/baseline · POST /api/baseline/accept|band|reset  — published as node.${instance.ref}.unusual / .baseline`);
    console.log('  agent     POST /mcp — rm_resources · rm_book · rm_bookings · rm_pop · rm_clear');
    console.log('  note      it never locks and never enforces — it only won\'t allow double booking (voluntary all the way)');
  }
  return {
    store,
    api,
    options,
    publisher,
    stop: async () => {
      loop.stop();
      baseline.stop();
      publisher.stop();
      await api.stop();
    },
  };
}

async function main(): Promise<void> {
  const { options, help } = parseArgs(process.argv.slice(2));
  if (help) {
    printHelp();
    return;
  }
  const running = await startResourceManager(options);
  const shutdown = async () => {
    await running.stop();
    // Never process.exit() while undici sockets are closing (libuv assertion on Windows,
    // intermittent). Let Node drain; this unref'd fallback only fires if something lingers.
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

const isDirect = (() => {
  try {
    const entry = process.argv[1];
    return Boolean(entry) && import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
})();
if (isDirect) void main();

// --- Built-in Test Suite ---

export async function runTests(): Promise<void> {
  // the top-level fs/os imports are in scope here, so the test-local ones carry a suffix
  const fs2 = fs;
  const os2 = os;
  const results: string[] = [];
  const ok = (label: string, cond: boolean, extra = '') => {
    console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
    results.push(`${cond ? 'pass' : 'FAIL'} ${label}`);
  };

  const plain = parseArgs([]);
  ok('defaults: port 8129 · ./data · localhost', plain.options.port === 8129 && plain.options.dataDir === './data' && plain.options.host === '127.0.0.1' && plain.options.token === null);

  const flagged = parseArgs(['--port', '9001', '--data', 'C:/tmp/rm', '--token', 'sek', '--quiet']);
  ok('flags carry', flagged.options.port === 9001 && flagged.options.dataDir === 'C:/tmp/rm' && flagged.options.token === 'sek' && flagged.options.quiet === true);

  const fromEnv = parseArgs([], { RM_PORT: '9100', RM_DATA: 'C:/e', RM_TOKEN: 'envtok' } as NodeJS.ProcessEnv);
  ok('environment carries', fromEnv.options.port === 9100 && fromEnv.options.dataDir === 'C:/e' && fromEnv.options.token === 'envtok');

  const override = parseArgs(['--port', '9200'], { RM_PORT: '9100' } as NodeJS.ProcessEnv);
  ok('a flag beats the environment', override.options.port === 9200);

  const junk = parseArgs(['--port', 'abc', '--nope'], {});
  ok('junk falls back to defaults', junk.options.port === 8129 && junk.help === false);
  const help = parseArgs(['--help']);
  ok('--help is recognized', help.help === true);

  // a real boot on a real port with a real data folder
  const dir = fs2.mkdtempSync(path.join(os2.tmpdir(), 'rm-main-'));
  // stateUrl '' — a gate must not publish into the live board while it proves the door boots
  const running = await startResourceManager({ port: 0, dataDir: dir, quiet: true, stateUrl: '' });
  const health = (await (await fetch(running.api.url + '/health')).json()) as { ok: boolean; module: string };
  ok('startResourceManager boots for real', health.ok === true && health.module === 'resource-manager', JSON.stringify(health));
  ok('the boot prints where its register lives', running.store.dataFile.startsWith(dir));
  await running.stop();
  let closed = false;
  try {
    await fetch(running.api.url + '/health');
  } catch {
    closed = true;
  }
  ok('stop closes the door', closed);

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`[main] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join('\n'));
}

// runTests();

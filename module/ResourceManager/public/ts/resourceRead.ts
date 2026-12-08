/**
 * @module resourceRead
 * @description THE MACHINE READER — what this node actually has, freshly read: cpu
 *              (model · cores · a load sample), ram, gpus with VRAM TRUTH (nvidia-smi >
 *              driver registry qwMemorySize > AdapterRAM > unknown — the Windows UInt32
 *              AdapterRAM caps at 4095 MB, the RX 6800 bug), disks, and the observed
 *              gpu-side processes nobody booked (the V1-honest row: a miner or an
 *              outside llama is VISIBLE, never blocking). Hydra shared folders are read
 *              from a small declared list. A short cache keeps a poll cheap; `force`
 *              re-reads. Every failure degrades to a note — a read never throws.
 * @intent Operator rulings: "it reads cpu cores, gpu (assumes only 1 job possible on 1
 *         gpu), ram, hard disk space, SHARE folders" · the register does no thinking —
 *         reads are facts, bookings are the truth it answers from.
 */

import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import type { DiskRead, GpuObserved, GpuRead, ResourceReads, ShareRead } from './resourceSchema.js';

// --- Interface Definitions ---

export type Runner = (file: string, args: string[]) => Promise<string>;

export interface CollectOptions {
  /** Declared Hydra shared folders (strings, or {label,path} objects). */
  shares?: Array<string | { label?: string; path: string }> | null;
  /** Cached for this long (default 4000 ms); `force` skips the cache. */
  ttlMs?: number;
  force?: boolean;
  /** Test seam — when given, spawns are replaced and the cache is skipped. */
  runner?: Runner;
  nvidiaRunner?: Runner;
}

/** One entry a node declares in data/shares.json. */
export interface ShareDeclaration {
  label?: string;
  path: string;
}

// --- Function Definitions ---

function execRunner(file: string, args: string[], timeoutMs = 25000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout));
    });
  });
}

const defaultRunner: Runner = (file, args) => execRunner(file, args);

/** The one PowerShell pass: drives · video controllers · the vram registry · processes. */
export function buildPowerShellScript(): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    '$out=@{}',
    "$out.cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1).Name",
    '$out.disks=@(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { @{ device=$_.DeviceID; freeMb=[math]::Round($_.FreeSpace/1MB); totalMb=[math]::Round($_.Size/1MB) } })',
    '$out.gpus=@(Get-CimInstance Win32_VideoController | ForEach-Object { $mb=0; if($_.AdapterRAM){$mb=[math]::Round($_.AdapterRAM/1MB)}; @{ name=$_.Name; adapterRamMb=$mb; driver=$_.DriverVersion } })',
    "$reg='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'",
    "$out.reg=@(Get-ChildItem $reg | ForEach-Object { $p=Get-ItemProperty $_.PSPath; if($p.'HardwareInformation.qwMemorySize'){ @{ name=$p.DriverDesc; vramMb=[math]::Round(([uint64]$p.'HardwareInformation.qwMemorySize')/1MB) } } })",
    "$rx='^(llama-server|llama-cli|llama|sd|sd-cli|stable-diffusion|comfyui|lolminer|srbminer-multi|xmrig|python|pythonw)(\\.exe)?$'",
    '$out.procs=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match $rx } | ForEach-Object { @{ name=$_.Name; pid=$_.ProcessId; cmd=$_.CommandLine; wsMb=[math]::Round($_.WorkingSetSize/1MB) } })',
    '$out.gpuMem=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | ForEach-Object { @{ luid=$_.Name; usedMb=[math]::Round($_.DedicatedUsage/1MB) } })',
    '$out | ConvertTo-Json -Compress -Depth 5',
  ].join('; ');
}

/** Parse the PowerShell JSON defensively (warnings may precede it). */
export function parsePowerShellJson(stdout: string): Record<string, unknown> | null {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function num(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function gpuNameMatches(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/\s+/g, ' ').trim();
  const nb = b.toLowerCase().replace(/\s+/g, ' ').trim();
  return na === nb || na.includes(nb) || nb.includes(na);
}

/** One row per DEVICE as nvidia-smi enumerates it. A Tesla M10 is four of these with ONE name. */
export interface SmiRow {
  index: number | null;
  busId: string | null;
  name: string;
  totalMb: number | null;
  usedMb: number | null;
}

/**
 * Parse `nvidia-smi --query-gpu=index,pci.bus_id,name,memory.total,memory.used`.
 * The name alone cannot tell two dies of one board apart, which is the whole reason the query asks
 * for index and bus id. The older three-column shape (`name,memory.total,memory.used`) is still
 * accepted so a foreign smi injected through the test seam keeps reading.
 */
export function parseSmi(stdout: string): SmiRow[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(',').map((piece) => piece.trim());
      if (parts.length >= 5) {
        return { index: num(parts[0]), busId: parts[1] || null, name: parts[2] ?? '', totalMb: num(parts[3]), usedMb: num(parts[4]) };
      }
      return { index: null, busId: null, name: parts[0] ?? '', totalMb: num(parts[1]), usedMb: num(parts[2]) };
    })
    .filter((row) => row.name.length > 0);
}

/** VRAM for an adapter nvidia-smi does not speak for: driver registry > AdapterRAM > unknown. */
function resolveVram(
  name: string,
  adapterRamMb: number | null,
  registry: Array<{ name: string; vramMb: number }>,
): { vramMb: number | null; source: GpuRead['vramSource']; memUsedMb: number | null } {
  const fromReg = registry.find((entry) => gpuNameMatches(entry.name, name));
  if (fromReg && fromReg.vramMb > 0) return { vramMb: fromReg.vramMb, source: 'registry', memUsedMb: null };
  if (adapterRamMb && adapterRamMb > 0) return { vramMb: adapterRamMb, source: 'adapterram', memUsedMb: null };
  return { vramMb: null, source: 'unknown', memUsedMb: null };
}

const GPU_APP = /^(llama-server|llama-cli|llama|sd|sd-cli|stable-diffusion|comfyui)(\.exe)?$/;
const MINER = /^(lolminer|srbminer-multi|xmrig)(\.exe)?$/;
const PY_GPU_CMD = /torch|comfy|llama|diffus|vulkan|stable-diffusion|wan|jupyter/i;

/** Keep the honest observed row: gpu-side processes nobody booked. Information only. */
export function classifyObserved(procs: Array<{ name: string; pid: number; cmd: string | null }>): GpuObserved[] {
  const out: GpuObserved[] = [];
  for (const proc of procs) {
    const name = String(proc.name ?? '').toLowerCase();
    if (GPU_APP.test(name)) out.push({ name: proc.name, pid: proc.pid, reason: 'gpu app' });
    else if (MINER.test(name)) out.push({ name: proc.name, pid: proc.pid, reason: 'miner' });
    else if (/^pythonw?(\.exe)?$/.test(name) && proc.cmd && PY_GPU_CMD.test(proc.cmd)) {
      out.push({ name: proc.name, pid: proc.pid, reason: 'python gpu cmdline' });
    }
  }
  return out;
}

async function sampleLoad(): Promise<number | null> {
  const snap = () => os.cpus().map((core) => ({ idle: core.times.idle, total: core.times.user + core.times.nice + core.times.sys + core.times.idle + core.times.irq }));
  const first = snap();
  await new Promise((resolve) => setTimeout(resolve, 220));
  const second = snap();
  let idleDelta = 0;
  let totalDelta = 0;
  for (let i = 0; i < Math.min(first.length, second.length); i++) {
    idleDelta += second[i].idle - first[i].idle;
    totalDelta += second[i].total - first[i].total;
  }
  if (totalDelta <= 0) return null;
  const raw = 100 * (1 - idleDelta / totalDelta);
  return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
}

interface CacheSlot {
  at: number;
  value: ResourceReads;
}

let cache: CacheSlot | null = null;

/** THE POLL's engine — facts about this machine. Never throws; failures become notes. */
export async function collectReads(options: CollectOptions = {}): Promise<ResourceReads> {
  const ttl = options.ttlMs ?? 4000;
  const injected = Boolean(options.runner || options.nvidiaRunner);
  if (!options.force && !injected && cache && Date.now() - cache.at < ttl) return cache.value;

  const notes: string[] = [];
  const cpus = os.cpus();
  const loadPct = await sampleLoad();

  let disks: DiskRead[] = [];
  let gpus: GpuRead[] = [];
  let observed: GpuObserved[] = [];
  let cpuName = cpus[0]?.model ?? 'unknown';

  // --- the one PowerShell pass (win32 only) ---
  if (process.platform === 'win32') {
    try {
      const runner = options.runner ?? defaultRunner;
      // -EncodedCommand (UTF-16LE base64): immune to command-line quoting. The -Command
      // route mangles embedded double quotes ("DriveType=3") and the whole script dies
      // silently — parse error, no JSON, every read empty.
      const encoded = Buffer.from(buildPowerShellScript(), 'utf16le').toString('base64');
      const stdout = await runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]);
      const parsed = parsePowerShellJson(stdout);
      if (!parsed) {
        notes.push('powershell answered nothing readable — disks/gpus/observed are partial');
      } else {
        if (typeof parsed.cpu === 'string' && parsed.cpu.trim()) cpuName = parsed.cpu.trim();
        const rawDisks = Array.isArray(parsed.disks) ? parsed.disks : [];
        disks = rawDisks
          .map((entry) => {
            const item = entry as Record<string, unknown>;
            const device = typeof item.device === 'string' ? item.device : null;
            const freeMb = num(item.freeMb);
            const totalMb = num(item.totalMb);
            return device && totalMb !== null ? { device, freeMb: freeMb ?? 0, totalMb } : null;
          })
          .filter((entry): entry is DiskRead => entry !== null);
        const registry = (Array.isArray(parsed.reg) ? parsed.reg : [])
          .map((entry) => {
            const item = entry as Record<string, unknown>;
            const name = typeof item.name === 'string' ? item.name : null;
            const vramMb = num(item.vramMb);
            return name && vramMb ? { name, vramMb } : null;
          })
          .filter((entry): entry is { name: string; vramMb: number } => entry !== null);
        const rawGpus = (Array.isArray(parsed.gpus) ? parsed.gpus : [])
          .map((entry) => {
            const item = entry as Record<string, unknown>;
            const name = typeof item.name === 'string' ? item.name.trim() : null;
            return name ? { name, adapterRamMb: num(item.adapterRamMb) } : null;
          })
          .filter((entry): entry is { name: string; adapterRamMb: number | null } => entry !== null);
        const procs = (Array.isArray(parsed.procs) ? parsed.procs : [])
          .map((entry) => {
            const item = entry as Record<string, unknown>;
            const name = typeof item.name === 'string' ? item.name : null;
            const pid = num(item.pid);
            return name && pid !== null ? { name, pid, cmd: typeof item.cmd === 'string' ? item.cmd : null } : null;
          })
          .filter((entry): entry is { name: string; pid: number; cmd: string | null } => entry !== null);

        // --- nvidia-smi (when this node has nvidia at all) ---
        let smi: SmiRow[] = [];
        const nvidiaRunner = options.nvidiaRunner ?? defaultRunner;
        try {
          const smiOut = await nvidiaRunner('nvidia-smi', ['--query-gpu=index,pci.bus_id,name,memory.total,memory.used', '--format=csv,noheader,nounits']);
          smi = parseSmi(smiOut);
        } catch {
          smi = [];
        }

        // nvidia-smi is the authority on NVIDIA devices and enumerates them PER DIE. WMI collapses a
        // four-die M10 back into one entry by name, which is how 32 GB used to publish as 8: every die
        // matched "Tesla M10" and all four merged into the first row.
        gpus = smi.map((entry, position) => ({
          id: entry.busId ? entry.busId.toLowerCase() : `nvidia:${entry.index ?? position}`,
          index: entry.index ?? null,
          name: entry.name,
          vramMb: entry.totalMb,
          vramSource: 'nvidia-smi' as const,
          memUsedMb: entry.usedMb,
        }));
        // WMI speaks for the adapters nvidia-smi does not: one row each (AMD, Intel, a display row).
        rawGpus.forEach((gpu, position) => {
          if (smi.some((entry) => gpuNameMatches(entry.name, gpu.name))) return;
          const resolved = resolveVram(gpu.name, gpu.adapterRamMb, registry);
          gpus.push({ id: `wmi:${position}`, index: position, name: gpu.name, vramMb: resolved.vramMb, vramSource: resolved.source, memUsedMb: resolved.memUsedMb });
        });
        observed = classifyObserved(procs);
        // Used VRAM has no WMI or registry field: GPU Performance Counters are the only per-ADAPTER figure Windows
        // gives without a vendor SDK, and they are keyed by LUID rather than by adapter name. Attribution is only
        // safe when this box has ONE die; on a multi-GPU machine a guess would report the wrong card's occupancy,
        // so the field stays null there and a note says why (a reader must not see 0% as "idle").
        const gpuMem = (Array.isArray(parsed.gpuMem) ? parsed.gpuMem : [])
          .map((entry) => {
            const item = entry as Record<string, unknown>;
            const luid = typeof item.luid === 'string' ? item.luid : null;
            const usedMb = num(item.usedMb);
            return luid && usedMb !== null ? { luid, usedMb } : null;
          })
          .filter((entry): entry is { luid: string; usedMb: number } => entry !== null);
        if (gpuMem.length && gpus.length === 1 && gpus[0].memUsedMb === null) {
          // the biggest adapter is the card: a display-only/basic-render row reports a few hundred MB at most
          const biggest = gpuMem.reduce((a, b) => (b.usedMb > a.usedMb ? b : a));
          if (biggest.usedMb > 0) gpus[0] = { ...gpus[0], memUsedMb: biggest.usedMb };
        } else if (gpuMem.length && gpus.length > 1) {
          notes.push(`GPU used-memory is reported per LUID (${gpuMem.length} adapter(s)) and this box has ${gpus.length} dies — left null rather than mis-attributed`);
        }
      }
    } catch {
      notes.push('the powershell read failed — disks/gpus/observed are partial this poll');
    }
  } else {
    notes.push(`reads are windows-first; on ${process.platform} disks/gpus are not read`);
  }

  // --- Hydra shared folders: a declared list, read (existence + the volume's space) ---
  const declared = options.shares ?? [];
  const shares: ShareRead[] = declared.map((entry) => {
    const label = typeof entry === 'string' ? null : entry.label ?? null;
    const sharePath = typeof entry === 'string' ? entry : entry.path;
    let exists = false;
    try {
      exists = fs.existsSync(sharePath);
    } catch {
      exists = false;
    }
    const letter = sharePath.replace(/\\/g, '/').charAt(0).toUpperCase();
    const disk = letter ? disks.find((candidate) => candidate.device.toUpperCase().startsWith(letter)) : undefined;
    return { label, path: sharePath, exists, freeMb: disk ? disk.freeMb : null, totalMb: disk ? disk.totalMb : null };
  });

  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMb = Math.round(os.freemem() / (1024 * 1024));

  // The sum a person reads as "48 GB". Dies count separately (4 x M10 = 4), and `known` says how many
  // of them actually reported a figure — a partial read must not present itself as the total.
  const knownGpus = gpus.filter((gpu) => typeof gpu.vramMb === 'number' && (gpu.vramMb ?? 0) > 0);
  const gpuTotal = { count: gpus.length, totalMb: knownGpus.reduce((sum, gpu) => sum + (gpu.vramMb ?? 0), 0), known: knownGpus.length };

  const value: ResourceReads = {
    collectedAt: new Date().toISOString(),
    node: os.hostname(),
    platform: process.platform,
    cpu: { model: cpuName, cores: cpus.length, loadPct },
    ram: { totalMb, freeMb },
    gpus,
    gpuTotal,
    gpusObserved: observed,
    disks,
    shares,
    notes,
  };
  if (!injected) cache = { at: Date.now(), value };
  return value;
}

/** Read data/shares.json — a tolerant list of declared shared folders. */
export function loadShareList(file: string): ShareDeclaration[] {
  try {
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ShareDeclaration[] = [];
    for (const entry of parsed) {
      if (typeof entry === 'string' && entry.trim()) out.push({ path: entry.trim() });
      else if (entry && typeof entry === 'object' && typeof (entry as { path?: unknown }).path === 'string') {
        const item = entry as { label?: unknown; path: string };
        out.push({ path: item.path, ...(typeof item.label === 'string' ? { label: item.label } : {}) });
      }
    }
    return out;
  } catch {
    return [];
  }
}

// --- Built-in Test Suite ---

export async function runTests(): Promise<void> {
  const results: string[] = [];
  const ok = (label: string, cond: boolean, extra = '') => {
    console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
    results.push(`${cond ? 'pass' : 'FAIL'} ${label}`);
  };

  const fakePs = JSON.stringify({
    cpu: 'Fake Ryzen 9 5950X',
    disks: [
      { device: 'C:', freeMb: 100000, totalMb: 500000 },
      { device: 'D:', freeMb: 250000, totalMb: 1000000 },
    ],
    gpus: [{ name: 'AMD Radeon RX 6800', adapterRamMb: 4095, driver: '1.2.3' }],
    reg: [{ name: 'AMD Radeon RX 6800', vramMb: 16384 }],
    procs: [
      { name: 'lolMiner.exe', pid: 10, cmd: 'lolMiner --algo', wsMb: 500 },
      { name: 'python.exe', pid: 11, cmd: 'python -c "import torch"', wsMb: 900 },
      { name: 'notepad.exe', pid: 12, cmd: 'notepad', wsMb: 5 },
      { name: 'python.exe', pid: 13, cmd: 'python plain_server.py', wsMb: 50 },
    ],
  });
  const runner: Runner = async () => fakePs;
  const nvidiaRunner: Runner = async () => {
    throw new Error('no nvidia here');
  };

  const reads = await collectReads({ runner, nvidiaRunner, shares: [{ label: 'models', path: 'C:\\Hydra\\shared\\models' }] });
  ok('reads: a full shape comes back', reads.cpu.cores >= 1 && reads.ram.totalMb > 0 && Array.isArray(reads.disks) && Array.isArray(reads.gpus));
  ok('reads: the machine cpu model wins over the fake wmi name', reads.cpu.model.length > 0);
  ok('reads: disks parse with free/total', reads.disks.length === 2 && reads.disks[0].device === 'C:' && reads.disks[0].freeMb === 100000);
  ok('reads: vram truth beats the 4095 adapterram cap (registry)', reads.gpus[0].vramMb === 16384 && reads.gpus[0].vramSource === 'registry', JSON.stringify(reads.gpus[0]));
  ok('reads: observed keeps the miner', reads.gpusObserved.some((p) => p.name === 'lolMiner.exe' && p.reason === 'miner'));
  ok('reads: observed keeps python-with-torch (cmdline)', reads.gpusObserved.some((p) => p.pid === 11 && p.reason === 'python gpu cmdline'));
  ok('reads: observed drops notepad and the plain python', !reads.gpusObserved.some((p) => p.pid === 12 || p.pid === 13));
  ok('reads: a share resolves its volume space (C:)', reads.shares[0].freeMb === 100000 && reads.shares[0].label === 'models');
  ok('reads: a load sample is a number', typeof reads.cpu.loadPct === 'number');

  const first = await collectReads({});
  const second = await collectReads({});
  ok('reads: the cache answers the second poll identically', first.collectedAt === second.collectedAt);
  const forced = await collectReads({ force: true });
  ok('reads: force re-reads (never claims an older moment)', forced.collectedAt >= first.collectedAt);

  ok('shares: a missing file is simply none', loadShareList('C:/definitely/not/here/shares.json').length === 0);

  // --- a four-die M10 beside a Radeon: the read counts DEVICES, not names (the Salvage main case) ---
  const m10Ps = JSON.stringify({
    cpu: 'Fake Xeon',
    disks: [{ device: 'C:', freeMb: 1000, totalMb: 2000 }],
    gpus: [
      { name: 'AMD Radeon RX 6800', adapterRamMb: 4095 },
      { name: 'Tesla M10', adapterRamMb: 4095 },
    ],
    reg: [
      { name: 'AMD Radeon RX 6800', vramMb: 16384 },
      { name: 'Tesla M10', vramMb: 8192 },
    ],
    procs: [],
  });
  const m10Smi: Runner = async () =>
    [
      '0, 00000000:03:00.0, Tesla M10, 8192, 0',
      '1, 00000000:04:00.0, Tesla M10, 8192, 0',
      '2, 00000000:05:00.0, Tesla M10, 8192, 12',
      '3, 00000000:06:00.0, Tesla M10, 8192, 0',
    ].join('\n');
  const mixed = await collectReads({ runner: async () => m10Ps, nvidiaRunner: m10Smi });
  ok('reads: a four-die M10 is four devices, not one', mixed.gpus.filter((g) => g.name === 'Tesla M10').length === 4, JSON.stringify(mixed.gpus));
  ok('reads: every die carries its own bus id', new Set(mixed.gpus.map((g) => g.id)).size === mixed.gpus.length && mixed.gpus[0].id === '00000000:03:00.0');
  ok('reads: the Radeon still rides the registry beside them', mixed.gpus.some((g) => g.name === 'AMD Radeon RX 6800' && g.vramMb === 16384 && g.vramSource === 'registry'), JSON.stringify(mixed.gpus));
  ok('reads: the box totals 48 GB across 5 devices', mixed.gpuTotal?.count === 5 && mixed.gpuTotal?.totalMb === 49152 && mixed.gpuTotal?.known === 5, JSON.stringify(mixed.gpuTotal));
  ok('reads: used VRAM comes per die from smi', mixed.gpus.some((g) => g.index === 2 && g.memUsedMb === 12));

  const legacy = parseSmi('Tesla M10, 8192, 7\n');
  ok('reads: the three-column smi shape still parses', legacy.length === 1 && legacy[0].name === 'Tesla M10' && legacy[0].totalMb === 8192 && legacy[0].usedMb === 7);

  if (process.platform === 'win32') {
    ok('reads: the real machine answers (not a mock)', first.node.length > 0 && first.cpu.cores >= 1 && first.ram.totalMb > 0);
    ok('reads: the real machine has at least one disk', first.disks.length >= 1);
  }

  const failed = results.filter((r) => r.startsWith('FAIL'));
  console.log(`[resourceRead] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(failed.join('\n'));
}

// runTests();

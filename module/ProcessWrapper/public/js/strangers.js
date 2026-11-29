/**
 * STRANGERS — the processes running on this node that Hydra did not start.
 *
 * ProcessWrapper knows exactly what it launched, and nothing else. A Windows scheduled task, a shortcut, an
 * installer, or another agent's WMI call can put a service on this box that Hydra never sees — a llama-server on
 * :8080, a miner, a second portal — and then the process list looks complete while the machine is busy with
 * something nobody chose.
 *
 * This reads the OS process table, subtracts everything descended from a row, and says what is left. It is a
 * REPORT, not a policy: a stranger is a question ("adopt it, or stop it?"), asked with the facts that make the
 * answer obvious — what it is, what it listens on, and who its parent was.
 */
import { execFile } from 'node:child_process';

const PS = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';

/** Process names that are the operating system talking to itself — noise in a report about services. */
const NOISE = new Set([
  'system', 'idle', 'registry', 'memory compression', 'csrss.exe', 'wininit.exe', 'winlogon.exe', 'services.exe',
  'lsass.exe', 'smss.exe', 'svchost.exe', 'fontdrvhost.exe', 'dwm.exe', 'explorer.exe', 'searchhost.exe',
  'shellexperiencehost.exe', 'startmenuexperiencehost.exe', 'textinputhost.exe', 'runtimebroker.exe',
  'msmpeng.exe', 'nissrv.exe', 'securityhealthsystray.exe', 'audiodg.exe', 'spoolsv.exe', 'taskhostw.exe',
  'conhost.exe', 'ctfmon.exe', 'sihost.exe', 'backgroundtaskhost.exe', 'wmiprvse.exe', 'powershell.exe'
]);

/** Hydra's own furniture, when something outside the wrapper started it — named, not hidden. */
const FURNITURE = [
  [/Basic_App[\\/]electron[\\/]main\.cjs/i, 'the Hydra client (started by a shortcut or a task, not by the wrapper)'],
  [/hermes-agent|hermes\.exe|hermes_bootstrap/i, 'this agent (Hermes), running on its own launcher'],
  [/AppData[\\/]Local[\\/]hermes[\\/]/i, "a helper belonging to this agent (tooling, language server)"]
];

/** A command line that looks like it RUNS A SERVICE rather than being a utility someone closed. */
const SERVICEISH = /(llama-server|sd-cli|stable-diffusion|whisper|srbminer|xmrig|python|node|\.cmd|\.bat|\.ps1|\.exe\s+-m|ffmpeg|comfyui|streamlit|gradio|uvicorn|flask)/i;

function psJson(script, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/**
 * @param rows      the process records ProcessWrapper holds (anything with a numeric `pid`)
 * @param options   { timeoutMs }
 * @returns { strangers, managed, scanned, ports }
 */
export async function findStrangers(rows, options = {}) {
  const timeoutMs = options.timeoutMs ?? 20000;
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$procs = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize',
    '$listeners = @{}',
    'Get-NetTCPConnection -State Listen | ForEach-Object { if (-not $listeners[$_.OwningProcess]) { $listeners[$_.OwningProcess] = @() }; $listeners[$_.OwningProcess] += $_.LocalPort }',
    '$out = foreach ($p in $procs) { [pscustomobject]@{ pid = $p.ProcessId; ppid = $p.ParentProcessId; name = $p.Name; cmd = $p.CommandLine; rss = $p.WorkingSetSize; ports = @($listeners[[int]$p.ProcessId]) } }',
    'ConvertTo-Json -InputObject @($out) -Compress -Depth 3'
  ].join('; ');

  const raw = await psJson(script, timeoutMs);
  const all = JSON.parse(raw || '[]');
  const byPid = new Map(all.map((p) => [p.pid, p]));

  /* Everything a row owns — itself, and every process under it. A door's child is not a stranger. */
  const managed = new Set();
  const rowPids = rows.map((r) => Number(r.pid)).filter((n) => Number.isFinite(n) && n > 0);
  for (const pid of rowPids) if (byPid.has(pid)) managed.add(pid);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of all) {
      if (!managed.has(p.pid) && managed.has(p.ppid)) { managed.add(p.pid); grew = true; }
    }
  }

  const strangers = [];
  const furniture = [];
  for (const p of all) {
    if (managed.has(p.pid) || p.pid === process.pid || p.pid === Number(options.ownPid || 0)) continue;
    const nameLc = String(p.name || '').toLowerCase();
    if (NOISE.has(nameLc)) continue;
    /* Chromium's own helpers (--type=gpu-process, --type=renderer …) are one app, not a fleet of services. */
    if (/--type=/.test(String(p.cmd || ''))) continue;
    const ports = Array.isArray(p.ports) ? p.ports.filter((n) => Number.isFinite(n)) : [];
    const looksLikeService = SERVICEISH.test(`${p.name || ''} ${p.cmd || ''}`);
    if (!looksLikeService && ports.length === 0) continue;

    const parent = byPid.get(p.ppid);
    /* A parent of svchost means the shell that started it is gone: a scheduled task, a WMI create, an installer. */
    const viaTask = parent && /svchost/i.test(String(parent.name || '')) ? 'scheduled task or WMI — the launcher is not the parent' : null;

    const cmdText = `${p.cmd || ''}`;
    const furnitureHit = FURNITURE.find(([re]) => re.test(cmdText));
    if (furnitureHit) {
      furniture.push({ pid: p.pid, name: p.name, cmd: cmdText.slice(0, 200), ports, what: furnitureHit[1] });
      continue;
    }

    strangers.push({
      pid: p.pid,
      name: p.name,
      cmd: p.cmd ? String(p.cmd).slice(0, 400) : null,
      ports,
      rssMb: p.rss ? Math.round(Number(p.rss) / 1048576) : null,
      parent: parent ? { pid: parent.pid, name: parent.name, cmd: parent.cmd ? String(parent.cmd).slice(0, 200) : null } : null,
      launchedBy: viaTask,
      suggests: ports.length ? `listening on :${ports.join(', :')} — adopt it, or stop it` : 'running with no port of its own — adopt it, or stop it'
    });
  }

  return {
    scanned: all.length,
    managed: managed.size,
    strangers: strangers.sort((a, b) => b.ports.length - a.ports.length),
    furniture
  };
}

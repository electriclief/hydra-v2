// remote-miner.mjs - owns ONE remote node's miner and stays visible while doing it.
//
// Why this exists: the operator's rule is that nothing runs as an invisible background process. ReX's miner was a hidden
// SYSTEM task, so at the console there was nothing to see and nothing to close - which reads as "it wasn't mining".
// This process is launched through ProcessWrapper, prints a live line every cycle, and is the owner: closing it stops
// the remote miner. The scheduled task on the node is still what survives an ssh disconnect; this wrapper decides when
// that task runs, not the other way round.
//
//   node remote-miner.mjs --ref rex --host 192.168.1.148 --user user --port 60160 --task rex-mine-gpu
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k);
  return i > -1 ? process.argv[i + 1] : d;
};
const REF = arg('ref', 'rex');
const HOST = arg('host', '192.168.1.148');
const USER = arg('user', 'user');
const API = Number(arg('port', 60160));
const TASK = arg('task', 'rex-mine-gpu');
const KEY = arg('key', String.raw`C:\Users\User\.ssh\id_ed25519_echidna`);
const POLL = Number(arg('poll', 20000));
const DEAD_AFTER = Number(arg('dead-after', 3)); // consecutive silent polls before a restart

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(`[${stamp()}] [${REF}]`, ...a);

async function ssh(cmd, timeout = 25000) {
  const { stdout } = await run('ssh', ['-o', 'ConnectTimeout=6', '-o', 'BatchMode=yes', '-i', KEY, `${USER}@${HOST}`, cmd], { timeout, windowsHide: true });
  return stdout.trim();
}
const sshWin = (ps) => ssh(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`);

async function api() {
  const r = await fetch(`http://${HOST}:${API}/`, { signal: AbortSignal.timeout(6000) });
  const j = await r.json();
  const a = j.algorithms[0];
  return { j, a };
}

async function startMiner() {
  log(`starting scheduled task ${TASK} on ${HOST}`);
  try { log('  ' + (await ssh(`schtasks /run /tn ${TASK}`))); } catch (e) { log('  start failed: ' + e.message); }
}

async function stopMiner() {
  log(`stopping ${TASK} and the miner image on ${HOST}`);
  for (const c of [`schtasks /end /tn ${TASK}`, `taskkill /F /IM SRBMiner-MULTI.exe`]) {
    try { log('  ' + (await ssh(c))); } catch { /* task may not be running */ }
  }
}

let silent = 0;
let lastAcc = -1;
let started = Date.now();

log(`wrapper up - node ${REF} at ${HOST}, api :${API}, task ${TASK}`);
log('  this row is the owner: closing it stops the remote miner');

process.on('SIGINT', async () => { log('close requested - stopping remote miner'); await stopMiner(); process.exit(0); });
process.on('SIGTERM', async () => { log('terminate - stopping remote miner'); await stopMiner(); process.exit(0); });

async function cycle() {
  try {
    const { j, a } = await api();
    silent = 0;
    const acc = a.shares.accepted;
    const rate = a.hashrate['1min'];
    const cards = (j.gpu_devices || []).map(d => `${d.device || d.model || 'gpu'} ${d.temperature}C`).join(', ');
    const gained = lastAcc >= 0 ? acc - lastAcc : 0;
    lastAcc = acc;
    log(`HASHING ${a.name} ${(rate / 1e6).toFixed(2)} MH/s  acc ${acc} (+${gained})  rej ${a.shares.rejected}  up ${j.mining_time}s  ${cards}`);
  } catch (e) {
    silent++;
    log(`NO ANSWER (${silent}/${DEAD_AFTER}) - ${e.message}`);
    if (silent >= DEAD_AFTER) {
      log('miner is gone or wedged - restarting it');
      await startMiner();
      silent = 0;
      lastAcc = -1;
      await new Promise(r => setTimeout(r, 45000));
    }
  }
}

await startMiner();
await new Promise(r => setTimeout(r, 90000));
while (true) {
  await cycle();
  await new Promise(r => setTimeout(r, POLL));
}

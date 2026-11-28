// One-shot sweep: which boxes answer the EchidnaAccess /health on 8142 right now.
const hosts = [];
for (let i = 1; i <= 254; i++) hosts.push('192.168.1.' + i);
const hits = [];
let idx = 0;
async function worker() {
  while (idx < hosts.length) {
    const ip = hosts[idx++];
    try {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 1200);
      const r = await fetch(`http://${ip}:8142/health`, { signal: c.signal });
      clearTimeout(t);
      const j = await r.json();
      if (j && j.agent === 'echidna-access') hits.push({ ip, host: j.host, user: j.user, since: j.since, jobs: j.jobs, bind: j.bind });
    } catch { /* closed */ }
  }
}
await Promise.all(Array.from({ length: 96 }, worker));
hits.sort((a, b) => a.ip.localeCompare(b.ip, 'en', { numeric: true }));
console.log('agents answering on 8142:', hits.length);
for (const h of hits) console.log(' ', h.ip.padEnd(15), h.host.padEnd(18), h.user.padEnd(20), 'since', h.since.slice(0, 19), 'jobs', h.jobs, 'bind', h.bind);

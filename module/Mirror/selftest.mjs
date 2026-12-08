#!/usr/bin/env node
/**
 * The gate for Mirror: assembly, the brief, and the one thing that rots silently - the copied verdict rules.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, allNodes, bookedRows, displayName, serviceRows } from './src/assemble.js';
import { applyVerdicts, lanJson, lanMarkdown, SCHEMA_VERSION } from './src/lan.js';
import { candidatesFor, intentFor, loadRoster } from './src/roster.js';
import { createReader, mergeDelta } from './src/reader.js';
import { makeGetJson } from './src/transport.js';

let pass = 0;
let fail = 0;
const asked = [];
const ok = (name, condition, detail = '') => {
  if (condition) {
    pass += 1;
    console.log(`  ok  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`);
  }
};

const entries = [
  { path: 'node.123.id', content: { ref: '123', name: '123 — this box', gpu: 'RX 6800' } },
  { path: 'node.123.doors', content: { count: 12, up: 9, doors: [] } },
  { path: 'node.123.cycle', content: { cycle: 41, uptimeSec: 205 } },
  // the register's per-device measurement: four dies of one M10 beside a Radeon = 5 devices, 48 GB
  { path: 'node.123.gpus', content: {
      at: '1970-01-01T00:00:01.000Z', source: 'resource-manager', ref: '123',
      declared: 'Radeon RX 6800, 16 GB', count: 5, totalMb: 49152, known: 5,
      dies: [
        { id: '00000000:03:00.0', index: 0, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
        { id: '00000000:04:00.0', index: 1, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
        { id: '00000000:05:00.0', index: 2, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
        { id: '00000000:06:00.0', index: 3, name: 'Tesla M10', vramMb: 8192, vramSource: 'nvidia-smi', memUsedMb: 0 },
        { id: 'wmi:1', index: 1, name: 'AMD Radeon RX 6800', vramMb: 16384, vramSource: 'registry', memUsedMb: null },
      ] } },
  { path: 'node.123.services.llama-chat', content: { name: 'llama-chat', provider: 'llama.cpp', karma: 5, ready: true, modes: ['gpu-full'] } },
  { path: 'node.123.services.piper-tts', content: { name: 'piper-tts', provider: 'piper', karma: 1, ready: false } },
  { path: 'node.jims.id', content: { ref: 'jims', name: 'Jims Laptop' } },
  { path: 'node.jims.cycle', content: { cycle: 9 } },
  { path: 'node.jims.services.llama-chat', content: { name: 'llama-chat', ready: true } },
];

console.log('assembly');
const self = assemble(entries, '123');
ok('ref is read from the path', self.ref === '123');
ok('id lands', self.id.gpu === 'RX 6800');
// node.<ref>.gpus is the register's MEASUREMENT; node.<ref>.id.gpu is node.json's declaration. Both must survive
// assembly as separate facts, or the tree shows "Tesla M10" (one die, 8 GB) where the box has 48 GB.
ok('the register measurement lands beside the declaration', self.gpus && self.gpus.count === 5 && self.gpus.totalMb === 49152 && self.id.gpu === 'RX 6800');
ok('the branch keeps the declared string as its own field', self.gpus.declared === 'Radeon RX 6800, 16 GB');
ok('a node that publishes no gpus branch reads null, not zero', assemble(entries.filter((e) => !e.path.endsWith('.gpus')), '123').gpus === null);
ok('cycle lands', self.cycle.cycle === 41);
ok('services nest by slug', Object.keys(self.services).sort().join(',') === 'llama-chat,piper-tts');
ok('display name prefers what the node calls itself', displayName(self).startsWith('123'));
const nodes = allNodes(entries);
ok('both nodes found', nodes.length === 2);
ok('a ref with no entries still assembles empty', assemble([], 'ghost').services && Object.keys(assemble([], 'ghost').services).length === 0);
ok('non-node paths are ignored', Object.keys(assemble([{ path: 'other.thing.x', content: 1 }], 'x').unknown).length === 0);

console.log('\nrows');
ok(
  'the rollup index expands into services',
  assemble([{ path: 'node.r.services', content: { services: { 'a-b': { name: 'a-b', ready: true } } } }], 'r').services['a-b'].ready === true,
);
const rows = serviceRows(self);
ok('ready services sort first', rows[0].ready === true);
ok('a missing ready flag is not ready', rows.find((r) => r.slug === 'piper-tts').ready === false);
ok('karma survives as a number', rows.find((r) => r.slug === 'llama-chat').karma === 5);
const booked = bookedRows({ scheduler: { booked: { 'j-1': { service: 'llama-chat', at: '2026-11-04T09:00:00Z', state: 'booked' } } } });
ok('booked rows carry the id', booked[0].id === 'j-1');

console.log('\nlan view');
const lan = lanJson({ self, peers: [{ node: assemble(entries, 'jims'), verdict: 'alive', cycle: 9 }], at: 1000 });
ok('schema is versioned', lan.schemaVersion === SCHEMA_VERSION);
ok('self is counted among the nodes', lan.counts.nodes === 2);
ok('ready count adds up', lan.counts.ready === 2);
ok('self is marked as self', lan.nodes[0].role === 'self');
// the row a fleet tree draws: 5 devices / 48 GB, with node.json's claim beside it — and null, never 0, for a
// peer that publishes no such branch (0 GPUs is a measurement; silence is not).
ok('the LAN row carries the measured devices', lan.nodes[0].gpus?.count === 5 && lan.nodes[0].gpus?.totalMb === 49152 && lan.nodes[0].gpus?.declared === 'Radeon RX 6800, 16 GB');
ok('a peer without the branch reads null', lan.nodes[1].gpus === null);
const goneLan = lanJson({ self, peers: [{ node: null, verdict: 'gone', cycle: null, misses: 14, reason: 'no answer', ref: 'jims' }], at: 1000 });
ok('a vanished peer still renders', goneLan.nodes.length === 2 && goneLan.nodes[1].verdict === 'gone');
ok('a vanished peer keeps its ref', goneLan.nodes[1].ref === 'jims');
ok('a vanished peer offers no services', goneLan.nodes[1].services.length === 0);
ok('peer carries its verdict', lan.nodes[1].verdict === 'alive');
const md = lanMarkdown(lan);
ok('brief names the machines', md.includes('Jims Laptop') && md.includes('123 — this box'));
ok('brief states the tally', md.includes('2 nodes') && md.includes('3 services'));
const solo = lanMarkdown(lanJson({ self, peers: [], at: 1000 }));
ok('the N=1 case says so out loud', solo.includes('No peers attached'));

console.log('\ndeclared intent (the roster)');
// a temp roster on disk: the reader must be tested against a real file, because "the role is missing" is
// almost always a path that did not resolve, not a parsing rule that was wrong
const rosterFile = path.join(os.tmpdir(), 'mirror-selftest-roster.json');
fs.writeFileSync(
  rosterFile,
  JSON.stringify({
    fleet: 'selftest',
    controller: { name: '123', ip: '192.168.1.123', role: 'controller', ready_for: ['tts', 'doors'] },
    nodes: [
      { name: 'jims', ip: '192.168.1.127', door: 8127, role: 'main', ready_for: ['tts', 'llm-small'], enabled: true },
      { name: 'asleep', ip: '192.168.1.150', role: 'gpu', ready_for: ['tts'], enabled: true },
    ],
  }),
  'utf8',
);
const roster = loadRoster(rosterFile);
ok('a real file loads', roster.ok === true && roster.rows.length === 3);
ok('the controller is a row like any other', roster.rows[0].kind === 'controller');
ok('ready_for survives', roster.rows.find((r) => r.name === 'jims').ready_for.includes('llm-small'));
const missing = loadRoster(path.join(os.tmpdir(), 'nope-roster.json'));
ok('an unreadable roster is a fact, not an exception', missing.ok === false && String(missing.error).length > 0);
ok('an unreadable roster still carries its path', missing.file.includes('nope-roster.json'));

const byIp = intentFor(roster, { ref: 'jims', ip: '192.168.1.127' });
ok('intent joins on ip', byIp && byIp.role === 'main');
ok('intent carries the door it answers on', byIp && byIp.endpoint === 'http://192.168.1.127:8127', String(byIp && byIp.endpoint));
ok('intent joins on the ref when the ip is absent', intentFor(roster, { ref: '123' }).role === 'controller');
ok('a display name still finds its row', intentFor(roster, { name: '123 — this box' }).role === 'controller');
ok('an undeclared node gets null, never a neighbour role', intentFor(roster, { ref: 'stranger', ip: '192.168.1.99' }) === null);

const lanWithIntent = lanJson({
  self,
  peers: [{ ref: 'jims', verdict: 'alive', cycle: 9, node: assemble(entries, 'jims'), ip: '192.168.1.127' }],
  roster,
  selfIp: '192.168.1.123',
  at: 1000,
});
ok('the LAN row carries what the node is for', lanWithIntent.nodes.find((n) => n.ref === 'jims').intent.ready_for.includes('tts'));
ok('the self row joins the controller declaration', lanWithIntent.nodes.find((n) => n.role === 'self').intent.role === 'controller');
ok('counts say how many rows carry intent', lanWithIntent.counts.withIntent === 2);
ok('the fleet summary counts declared vs present', lanWithIntent.fleet.declared === 3 && lanWithIntent.fleet.onLan === 2);
ok('a declared node nobody saw is listed by name', lanWithIntent.fleet.notHereNames.includes('asleep'));
const mdIntent = lanMarkdown(lanWithIntent);
ok('the brief states the roster gap', mdIntent.includes('3 declared') && mdIntent.includes('asleep'));
ok('the brief states intent per node', mdIntent.includes('for: main'));

const ttsCandidates = candidatesFor(roster, lanWithIntent.nodes, 'tts');
ok('picking a node for a job is a filter over ready_for', ttsCandidates.length === 3);
ok('the live node comes before the absent one', ttsCandidates[0].verdict === 'alive' && ttsCandidates[ttsCandidates.length - 1].verdict === 'not-on-lan');
ok('a candidate says what it is doing', ttsCandidates[0].standby !== undefined);
ok('a candidate carries the address to dial', ttsCandidates[0].endpoint === 'http://192.168.1.123:8127', String(ttsCandidates[0].endpoint));
ok('an unknown capability finds nobody', candidatesFor(roster, lanWithIntent.nodes, 'quantum').length === 0);
ok('no capability lists every declared row', candidatesFor(roster, lanWithIntent.nodes, null).length === 3);

console.log('\nno classifier in this module');
{
  const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');
  ok('verdict.js is gone', !fs.existsSync(path.join(srcDir, 'verdict.js')));
  const offenders = fs.readdirSync(srcDir)
    .filter((f) => f.endsWith('.js'))
    .filter((f) => /\bclassify\s*\(/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')));
  ok('no source file calls classify()', offenders.length === 0, offenders.join(', '));

  // what the judge said, laid over what this reader measured — verbatim, including 'unknown'
  const judged = applyVerdicts(
    [
      { ref: 'jims', cycle: 9, reachable: true },
      { ref: 'xpsw', cycle: null, reachable: true },
      { ref: '1660', cycle: null, reachable: false },
    ],
    {
      jims: { verdict: 'alive', cycle: 9, misses: 0, reason: 'advanced 8 -> 9' },
      xpsw: { verdict: 'stalled', cycle: 41, misses: 4, reason: 'counter static for 4' },
      '1660': { verdict: 'gone', cycle: null, misses: 48, reason: 'no answer for 1422s' },
    },
  );
  ok('the judge\'s word is carried through', judged.map((p) => p.verdict).join(',') === 'alive,stalled,gone', judged.map((p) => p.verdict).join(','));
  ok('the judge\'s reason is carried through', /no answer/.test(judged[2].reason || ''), judged[2].reason);
  const unread = applyVerdicts([{ ref: 'newbox', cycle: 1, reachable: true }], {});
  ok('a peer the judge has not read is unknown, not alive', unread[0].verdict === 'unknown', unread[0].verdict);
  ok('unknown says why it is unknown', unread[0].reason === 'no judge reading yet', unread[0].reason);
  ok('a measured cycle survives when the judge has none', applyVerdicts([{ ref: 'newbox', cycle: 7 }], { newbox: { verdict: 'stalled', cycle: null } })[0].cycle === 7);

  // a judge that stopped beating: the word it left is not true any more, and the reader says so instead of repeating it
  const stale = applyVerdicts(
    [{ ref: 'jims', cycle: 9, reachable: true }],
    { jims: { verdict: 'alive', cycle: 9, misses: 0, reason: 'advanced 8 -> 9' } },
    { staleReason: 'judge reading is 900s old (lan.ping.verdict)' },
  );
  ok('a stale judge reading becomes unknown, not alive', stale[0].verdict === 'unknown', stale[0].verdict);
  ok('the stale row says how old the reading is', /900s old/.test(stale[0].reason || ''), stale[0].reason);
  ok('a fresh reading is untouched by the staleness rule', applyVerdicts([{ ref: 'jims', cycle: 9 }], { jims: { verdict: 'alive' } }, { staleReason: null })[0].verdict === 'alive');
}

// ---- the reader: the requester carries the mark, and a peer that never answers cannot stretch the tick
console.log('\nreader');
{
  const door = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/state/pull') {
      asked.push(u.search);
      const name = u.searchParams.get('name');
      if (name === 'node.fake.scheduler') {
        const marks = JSON.parse(u.searchParams.get('marks') || '{}');
        const body = marks.log === 2
          ? { ok: true, name, at: '', full: false, content: { log: [3] }, marks: { log: 3 } }
          : { ok: true, name, at: '', full: true, content: { active: 'x', log: [1, 2] }, marks: { log: 2 } };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
        return;
      }
      res.statusCode = 404;
      res.end('{"ok":false}');
      return;
    }
    if (u.pathname === '/never') return; // a peer that accepts the socket and never answers
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((r) => door.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${door.address().port}`;
  const getJson = makeGetJson(300);
  const reader = createReader({ getJson, names: ['scheduler'] });

  const first = await reader.pullNode(base, 'fake');
  ok('a first pull is full', first.reachable && first.entries.length === 1);
  ok('the first pull carries no mark', !String(asked[0] || '').includes('marks='), String(asked[0]));
  ok('the assembled content is the full one', JSON.stringify(first.entries[0].content) === JSON.stringify({ active: 'x', log: [1, 2] }));

  const second = await reader.pullNode(base, 'fake');
  ok('a familiar pull carries the mark back', String(asked[1] || '').includes('marks='), String(asked[1]));
  ok('the delta is applied to the cache, not handed on raw', JSON.stringify(second.entries[0].content) === JSON.stringify({ active: 'x', log: [1, 2, 3] }));
  ok('the reader keeps the newest mark', reader.held(base, 'node.fake.scheduler').marks?.log === 3);

  // a delta with no cache behind it is not applied
  const cold = createReader({ getJson, names: ['scheduler'] });
  const afterRestart = await cold.pullNode(base, 'fake');
  ok('a reader with no cache gets a full answer, never a half-merged one', afterRestart.entries[0].content?.active === 'x');

  // the cap: an append-only element cannot grow without bound
  const capped = mergeDelta({ log: [1, 2, 3] }, { log: [4, 5] }, 4);
  ok('the append is capped from the head', JSON.stringify(capped.log) === JSON.stringify([2, 3, 4, 5]));

  // a peer that never answers: the tick finishes on the timeout, the healthy peer still lands
  const slow = http.createServer((req, res) => { void req; void res; });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const slowBase = `http://127.0.0.1:${slow.address().port}`;
  const t0 = Date.now();
  const [good, bad] = await Promise.all([reader.pullNode(base, 'fake'), reader.pullNode(slowBase, 'wrong')]);
  const elapsed = Date.now() - t0;
  ok('a silent peer is cut off by the hard timeout', bad.reachable === false && elapsed < 900, `elapsed ${elapsed}ms`);
  ok('the healthy peer is unaffected by the silent one', good.reachable && good.entries.length === 1);
  await new Promise((r) => slow.close(r));

  // the three states, measured at the reader, from real answers
  let cycle = 10;
  let up = true;
  const ticking = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!up) { res.destroy(); return; }
    if (u.searchParams.get('name') === 'node.fake.cycle') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, full: true, content: { cycle }, marks: {} }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((r) => ticking.listen(0, '127.0.0.1', r));
  const tickBase = `http://127.0.0.1:${ticking.address().port}`;
  const r3 = createReader({ getJson, names: ['cycle'] });
  const seen = async () => {
    const got = await r3.pullNode(tickBase, 'fake');
    return { reachable: got.reachable, cycle: got.entries[0]?.content?.cycle ?? null };
  };
  // Mirror's half is the MEASUREMENT; the three words are the judge's and are laid on top (see `applyVerdicts`).
  const raw1 = await seen();
  ok('the reader measures the raw facts: reachable + cycle', raw1.reachable === true && raw1.cycle === 10, JSON.stringify(raw1));
  cycle = 11;
  const advanced = await seen();
  ok('an advance is visible in the measurement, not in a verdict', advanced.cycle === 11);
  up = false;
  const silent = await seen();
  ok('a peer that stops answering measures as unreachable', silent.reachable === false);
  ok('the judge\'s three words pass through unchanged',
    ['alive', 'stalled', 'gone'].map((v) => applyVerdicts([{ ref: 'fake', cycle: null }], { fake: { verdict: v } })[0].verdict).join(',') === 'alive,stalled,gone');
  await new Promise((r) => ticking.close(r));
  await new Promise((r) => door.close(r));
}

console.log(`\nMirror - the gate: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

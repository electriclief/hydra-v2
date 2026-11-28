#!/usr/bin/env node
/**
 * Gate for the map builder. Runs against the LIVE shelf (this is a read-only door, so that is safe) and asserts
 * the invariants the pane relies on: ids unique, every edge names a node, every node placed, sources reachable.
 *
 *   node server/selftest.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMap } from './map.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE_ROOT = path.resolve(HERE, '..', '..');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ok   ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name}${detail ? ' - ' + detail : ''}`); }
};

const map = await buildMap({
  moduleRoot: MODULE_ROOT,
  selfPort: 8150,
  state: 'http://127.0.0.1:8127',
  pw: 'http://127.0.0.1:8125',
  mirror: 'http://127.0.0.1:8137',
  services: 'http://127.0.0.1:8128',
});

console.log(`\nmap: ${map.nodes.length} nodes, ${map.edges.length} edges, built in ${map.stats.buildMs} ms, ${map.stats.filesScanned} files scanned\n`);

ok('answers with ok', map.ok === true);
ok('finds doors', map.nodes.filter((n) => n.layer === 'doors').length >= 10, String(map.stats.doors));
ok('finds the running shelf (some door up)', map.stats.up > 0, String(map.stats.up));
ok('probes found LiteGraph itself up', map.nodes.find((n) => n.title === 'LiteGraph')?.up === true);
ok('ids are unique', new Set(map.nodes.map((n) => n.id)).size === map.nodes.length);
ok('every node has a position', map.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
ok('every edge names two known nodes', map.edges.every((e) => map.nodes.some((n) => n.id === e.from) && map.nodes.some((n) => n.id === e.to)));
ok('every door has a status line', map.nodes.filter((n) => n.layer === 'doors').every((n) => typeof n.statusText === 'string' && n.statusText.length > 0));
ok('edges were read out of source', map.stats.calls > 20, String(map.stats.calls));
ok('no self-edges', map.edges.every((e) => e.from !== e.to));
ok('a service layer exists', map.nodes.filter((n) => n.layer === 'services').length > 0);
ok('state branches belong to this ref', map.nodes.filter((n) => n.layer === 'branches').every((n) => n.path.startsWith(`node.${map.ref}.`)));

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);

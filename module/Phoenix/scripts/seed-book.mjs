#!/usr/bin/env node
/**
 * Seed a running Phoenix from a book kept as CODE.
 *
 * The rule this exists for: **code goes to git, data does not.** A book of checks is a declaration — it belongs in the
 * repo, reviewable and diffable. The book Phoenix *runs* lives in its data dir (data-lan/registry.json), which is
 * runtime state: clock lines, receipts and operator edits, and none of that belongs in a commit.
 *
 * So the two are reconciled instead of shared: this reads the seed, asks the door what it already holds, and registers
 * only what is missing. Run it after a node's first boot, or after editing the seed.
 *
 *   node module/Phoenix/scripts/seed-book.mjs                         # LAN beat on :8149, books/lan.seed.json
 *   node module/Phoenix/scripts/seed-book.mjs --phoenix http://127.0.0.1:8146 --seed books/node.seed.json
 *   node module/Phoenix/scripts/seed-book.mjs --dry                   # say what would be added, write nothing
 *
 * It never overwrites an entry that exists: an operator's edit to a live check outranks the seed every time. To force a
 * seed value over a live entry, unregister that entry first — deliberately, with its id in hand.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.resolve(HERE, '..');

const argOf = (name, fallback = null) => {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
};

const PHOENIX = String(argOf('phoenix', process.env.PHOENIX_URL || 'http://127.0.0.1:8149')).replace(/\/$/, '');
const SEED = path.resolve(MODULE, String(argOf('seed', 'books/lan.seed.json')));
const DRY = process.argv.includes('--dry');
const TIMEOUT = 8000;

const getJson = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error(`GET ${url} -> HTTP ${r.status}`);
  return r.json();
};

const postJson = async (url, body) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const text = await r.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* a door that answers HTML is not a door */ }
  if (!r.ok || !parsed?.ok) throw new Error(`POST ${url} -> HTTP ${r.status} ${text.slice(0, 200)}`);
  return parsed;
};

const seed = JSON.parse(await readFile(SEED, 'utf8'));
const entries = Array.isArray(seed.entries) ? seed.entries : [];
if (!entries.length) {
  console.error(`seed has no entries: ${SEED}`);
  process.exit(2);
}
for (const e of entries) {
  if (!e || !e.id || !e.trigger || !e.action) {
    console.error(`seed entry is not registerable (needs id + trigger + action): ${JSON.stringify(e).slice(0, 120)}`);
    process.exit(2);
  }
}

const health = await getJson(`${PHOENIX}/health`);
const live = await getJson(`${PHOENIX}/api/entries`);
const have = new Set((live.rows || []).map((r) => r.id));

const missing = entries.filter((e) => !have.has(e.id));
console.log(`${seed.lan || 'book'} on ${PHOENIX}: door holds ${have.size}, seed declares ${entries.length}, missing ${missing.length}`);
if (!missing.length) {
  console.log('nothing to do — every seeded check is already in the live book');
  process.exit(0);
}

for (const e of missing) {
  if (DRY) {
    console.log(`  would add ${e.id} (${e.trigger.every}) -> ${e.action.http || JSON.stringify(e.action)}`);
    continue;
  }
  const res = await postJson(`${PHOENIX}/api/register`, e);
  console.log(`  added ${res.entry?.id || e.id} (${e.trigger.every})${res.replaced ? ' [replaced]' : ''}`);
}

// Read the door back: a 200 on register is not a registration (the same trap the State contract warns about).
const after = await getJson(`${PHOENIX}/api/entries`);
const now = new Set((after.rows || []).map((r) => r.id));
const still = entries.filter((e) => !now.has(e.id)).map((e) => e.id);
if (!DRY && still.length) {
  console.error(`registered but absent from the book: ${still.join(', ')}`);
  process.exit(1);
}
console.log(`done — door now holds ${now.size} entries (beats so far: ${health.beats ?? '?'})`);

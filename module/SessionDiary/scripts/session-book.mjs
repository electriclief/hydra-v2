#!/usr/bin/env node
/**
 * session-book — one document per session, in the Hydra Store (:8160).
 *
 * THE RULE (operator, 2026-12-08): the session manager keeps its book in the Store, not in three files. One doc per
 * session under collection `session`, keyed by ref, carrying identity, lifecycle state, and the pointers (diary,
 * seances, links, decorator rev, job, archive). Hermes's state.db stays the live source of a transcript; this is the
 * record ABOUT the session, not a second copy of it.
 *
 * What this replaces, and why it was wrong:
 *   data/diaries.json      ONE dict (39 KB) rewritten whole on every diary — 5-9 MB per write once every session has one
 *   data/session-links.jsonl  a side channel keyed by session id, read by nothing else
 *   site/data/index.json   a DERIVED snapshot that readers treat as truth
 *
 * Idempotent, re-runnable: a doc is PUT only when its content changed (a manifest of hashes lives beside the diaries).
 * Nothing is deleted, ever — a session that leaves state.db keeps its doc.
 *
 *   node scripts/session-book.mjs --backfill          every session (4422 today)
 *   node scripts/session-book.mjs --live              the live session + the one it replaced (state flips)
 *   node scripts/session-book.mjs --one <ref|id>      one session
 *   node scripts/session-book.mjs --backfill --dry    compose and report, write nothing
 *
 *   --store http://127.0.0.1:8160    --db <path to hermes state.db>    --quiet
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../public/js/store.js';
import { buildCard } from '../public/js/card.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATA = path.join(ROOT, 'data');
const VERSION = 1;

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const FLAG = (name) => process.argv.includes(name);
const STORE = String(argOf('--store', process.env.HYDRA_STORE || 'http://127.0.0.1:8160')).replace(/\/+$/, '');
const DB = argOf('--db', path.join(process.env.LOCALAPPDATA || 'C:/Users/User/AppData/Local', 'hermes', 'state.db'));
const MANIFEST = path.join(DATA, 'session-book.json');
const QUIET = FLAG('--quiet');
const log = (...a) => { if (!QUIET) console.log(...a); };

/* ------------------------------------------------------------------ inputs */
function loadDiaries() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(DATA, 'diaries.json'), 'utf8'));
    return { diaries: d.diaries || {}, seances: d.seances || [] };
  } catch { return { diaries: {}, seances: [] }; }
}
function loadLinks() {
  const out = [];
  try {
    for (const line of fs.readFileSync(path.join(DATA, 'session-links.jsonl'), 'utf8').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { out.push(JSON.parse(t)); } catch { /* a torn line is not a failure */ }
    }
  } catch { /* no links file yet */ }
  return out;
}
function loadManifest() {
  try { return JSON.parse(fs.readFileSync(MANIFEST, 'utf8')); } catch { return { version: VERSION, hashes: {} }; }
}

/* ------------------------------------------------------------------- a doc */
const iso = (sec) => (sec ? new Date(Number(sec) * 1e3).toISOString() : null);

/**
 * The doc is the card the pages already render, plus the lifecycle. field names on the left of each comment are the
 * card's own, so a page can read a doc and a card interchangeably.
 */
function toDoc(card, { diaries, seances, links, liveId }) {
  const ref = card.ref;
  const diary = diaries[card.id] || null;
  const mine = seances.filter((s) => s.sessionId === card.id);
  const myLinks = links.filter((l) => l.sessionId === card.id);
  const state = card.archived ? 'closed'
    : card.endedAt ? 'closed'
    : card.id === liveId ? 'live'
    : 'parked';
  return {
    ref,
    id: card.id,
    title: card.displayTitle || '',
    source: card.source || null,
    model: card.model || null,

    /* lifecycle — the one field the toggle writes */
    state,
    parent: card.parentId ? SessionStore.refFor(card.parentId) : null,

    startedAt: iso(card.startedAt),
    endedAt: iso(card.endedAt),
    lastAt: iso(card.lastActivityAt),
    durationSec: card.durationSec ?? null,

    messages: card.messageCount || card.turns?.length || 0,
    userTurns: card.userTurns || 0,
    toolCalls: card.toolCallCount ?? null,
    tools: (card.tools || []).slice(0, 8).map((t) => t.name),
    files: (card.files || []).length,
    commands: (card.commands || []).length,
    tokens: (card.inputTokens || 0) + (card.outputTokens || 0),
    costUsd: card.costUsd ?? null,
    apiCalls: card.apiCallCount ?? null,

    goal: (card.goal || '').slice(0, 260),
    outcome: (card.outcome || '').slice(0, 400),

    diary: diary ? { text: diary.text, model: diary.model || null, at: diary.at || null, ms: diary.ms || null } : null,
    seances: mine.map((s) => ({ at: s.at, question: String(s.question || '').slice(0, 300),
                               answer: String(s.answer || '').slice(0, 1200), ms: s.ms, spawn: s.spawnSessionId || null })),
    links: myLinks.map((l) => ({ at: l.at, refs: l.refs || [], note: l.note || '' })),

    /* written by other doors, never by this script */
    decorator: null,
    job: null,
    archive: null,

    hasDiary: Boolean(diary),
    hasSeance: mine.length > 0,

    book: { version: VERSION, by: 'session-book', source: 'state.db' }
  };
}

/* ------------------------------------------------------------------- write */
async function put(doc) {
  const r = await fetch(`${STORE}/v1/session/${encodeURIComponent(doc.ref)}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(doc)
  });
  if (!r.ok) throw new Error(`store answered ${r.status} for ${doc.ref}: ${(await r.text()).slice(0, 200)}`);
  return r.json().catch(() => ({}));
}
const digest = (doc) => crypto.createHash('sha1').update(JSON.stringify(doc)).digest('hex').slice(0, 16);

/* -------------------------------------------------------------------- main */
async function main() {
  const t0 = Date.now();
  if (!fs.existsSync(DB)) throw new Error(`no hermes state.db at ${DB}`);
  const { diaries, seances } = loadDiaries();
  const links = loadLinks();
  const manifest = loadManifest();
  const store = new SessionStore({ dbPath: DB, readOnly: true });

  const sessions = store.listSessions();
  /* the same rule the portal uses: newest non-archived local|cli session with a message in it is the desk's live one */
  const live = sessions
    .filter((s) => !s.archived && !s.hidden && ['local', 'cli'].includes(String(s.source)) && (s.messageCount || 0) > 0)
    .sort((a, b) => (b.lastActivityAt || b.startedAt || 0) - (a.lastActivityAt || a.startedAt || 0))[0];
  const liveId = live ? live.id : null;

  let targets = sessions;
  if (FLAG('--one')) {
    const needle = String(argOf('--one', ''));
    const one = sessions.find((s) => SessionStore.refFor(s.id) === needle || s.id === needle || String(s.id).includes(needle));
    if (!one) throw new Error(`no session matches ${needle}`);
    targets = [one];
  } else if (FLAG('--live')) {
    /* the live one, plus whoever held the title last run — otherwise the old doc keeps saying live */
    const prev = manifest.liveId;
    targets = sessions.filter((s) => s.id === liveId || s.id === prev);
  } else if (FLAG('--changed')) {
    /* the beat's increment: every session this book has never seen, plus every session that moved since the last
       sweep — the ones a person started and the ones that ended while nobody was looking. Cheap: a hash compare per
       doc, a write only for the ones that differ. */
    const mark = Number(manifest.watermark || 0);
    const prev = manifest.liveId;
    targets = sessions.filter((s) => {
      if (s.id === liveId || s.id === prev) return true;
      if (!manifest.hashes[SessionStore.refFor(s.id)]) return true;
      return Number(s.lastActivityAt || 0) >= mark;
    });
  }

  const bySession = targets.length > 60 ? store.messagesBySession() : null;
  let written = 0, skipped = 0, failed = 0;
  const hashes = { ...manifest.hashes };

  for (const s of targets) {
    try {
      const messages = bySession ? (bySession.get(s.id) || []) : store.messages(s.id);
      const card = buildCard(s, messages);
      const doc = toDoc(card, { diaries, seances, links, liveId });
      const h = digest(doc);
      if (hashes[doc.ref] === h) { skipped++; continue; }
      if (FLAG('--dry')) { written++; continue; }
      await put(doc);
      hashes[doc.ref] = h;
      written++;
      if (written % 500 === 0) log(`  … ${written} written`);
    } catch (e) {
      failed++;
      console.error(`  ${s.ref || s.id}: ${e.message}`);
    }
  }

  if (!FLAG('--dry')) {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(MANIFEST, JSON.stringify({ version: VERSION, at: new Date().toISOString(), store: STORE,
      count: Object.keys(hashes).length, liveId,
      watermark: sessions.reduce((max, s) => Math.max(max, Number(s.lastActivityAt || 0)), 0),
      hashes }, null, 1) + '\n');
  }

  const report = { at: new Date().toISOString(), store: STORE, db: DB, considered: targets.length,
                   written, skipped, failed, liveId, liveRef: live ? live.ref : null, ms: Date.now() - t0,
                   dry: FLAG('--dry') };
  /* the report is the receipt: it prints even under --quiet, which only silences progress lines */
  console.log(JSON.stringify(report, null, 2));
  if (failed) process.exitCode = 1;
  store.close();
}

main().catch((e) => { console.error('session-book:', e.message); process.exit(1); });

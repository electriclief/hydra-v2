#!/usr/bin/env node
/**
 * audit-modules.mjs — Train of Thought 8a98beec, STEP 1
 *
 * Walks module/ and reports, per module, the four gates the operator asked for
 * (2026-12-05):
 *   G1  ProcessWrapper owns whatever it starts (no bare spawn / Start-Process)
 *   G2  events go through Event_Handler (:8126), not a private channel
 *   G3  the module publishes a state entry at its rung (:8127)
 *   G4  judgement lives in a Phoenix cycle entry, not inside the module
 *
 * A grep hit is a LEAD, never the verdict. This script produces the work list;
 * every row still has to be confirmed by reading the module.
 *
 * Output: table to stdout, and the same table to
 *   module/TrainOfThought/data/audit-modules.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHELF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULE_DIR = path.join(SHELF, 'module');
const OUT = path.join(MODULE_DIR, 'TrainOfThought', 'data', 'audit-modules.md');
// The G2 triage is DATA, not table prose: the table is regenerated on every run, so a hand-written note in it
// would vanish with the next scan. One line per module, verdict first: ROUTE / DONE / PARTLY / NONE.
const NOTES_FILE = path.join(MODULE_DIR, 'TrainOfThought', 'data', 'audit-notes.json');
let NOTES = {};
try { NOTES = JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8')); } catch { NOTES = {}; }
delete NOTES._note;
const verdictOf = (name) => {
  const n = NOTES[name];
  if (!n) return null;
  return String(n).split(' ')[0].replace(/[^A-Z]/g, '');
};

const SRC_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.ps1', '.py']);
const SKIP_DIRS = new Set([
  'node_modules', 'data', 'data-lan', 'Docs', 'docs', 'dist', 'out',
  '.git', 'coverage', '.cache', 'receipts', 'receipt', 'logs', 'vendor', 'demo',
]);
// esbuild output: counting it doubles every hit and reports the build, not the source
const SKIP_PATH_RE = /[\\/]public[\\/]js[\\/]|[\\/]public[\\/]vendor[\\/]/;
const SKIP_DIR_RE = /(^|[\\/])(test|tests|__tests__)([\\/]|$)/;

// G1 — a CALL is the evidence; an import is only intent. `spawn(` is a process the app must
// show; the *Sync family is usually a short tool call (taskkill, ffprobe) and is flagged apart.
const G1_PROC = /(?:^|[^.\w])spawn\s*\(|\bpty\.spawn\s*\(|Start-Process|subprocess\.(?:Popen|run|call)\s*\(/;
const G1_TOOL = /\b(?:spawnSync|execSync|execFileSync|execFile)\s*\(|(?<![.\w])exec\s*\(/;
const G1_IMPORT = /child_process/;
const G1_ASK = /ProcessWrapper|:8125|pw\.(spawn|start|launch|startProcess)/i;
const G2_REF = /Event_Handler|:8126|eventHandler/i;
// a private channel is a local emitter / SSE stream that never reaches the handler door
const G2_PRIVATE = /\bnew\s+EventEmitter\b|\.emit\(\s*['"`]|text\/event-stream/i;
const G3_REF = /\/api\/state\/register|StateRelay|:8127|state_register|publishState/i;
const G4_JUDGE = /\b(classify|verdict|decid(?:e|es|ed|ing)|judg(?:e|ed|ing)|should[A-Z]\w+|isIdle|arbitrat\w*|threshold)\b/;
const OUTBOUND = /fetch\(\s*['"`]http:\/\/127\.0\.0\.1|http:\/\/localhost:/i;

function walk(dir, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      if (SKIP_DIR_RE.test(p)) continue;
      walk(p, out);
    } else if (SRC_EXT.has(path.extname(e.name).toLowerCase())) {
      if (e.name.endsWith('.map') || e.name.endsWith('.min.js')) continue;
      if (/selftest/i.test(e.name)) continue; // exercises the module, not its runtime path
      if (SKIP_PATH_RE.test(p)) continue;
      out.push(p);
    }
  }
  return out;
}

const COMMENT_RE = /^\s*(?:\/\/|\/\*|\*|#|<!--)/;
const TEST_ENTER = /\b(?:function\s+)?(?:runTests|runSelfTest|selftest|selfTest)\s*\(/;

// A hit counts only on a live code line: comment prose ("it decides nothing") and inline
// test blocks (a fetch to a throwaway port) are not evidence about the module's runtime.
function scan(file, re, limit = 4) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const lines = text.split(/\r?\n/);
  const hits = [];
  let testDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (testDepth === 0 && TEST_ENTER.test(line)) testDepth = 1;
    if (testDepth > 0) {
      testDepth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      if (testDepth <= 0) testDepth = 0;
      continue;
    }
    if (COMMENT_RE.test(line)) continue;
    if (re.test(line)) {
      hits.push({ line: i + 1, text: line.trim().slice(0, 160) });
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

const hitsIn = scan;

function countIn(file, re) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return 0; }
  const m = text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'));
  return m ? m.length : 0;
}

// ---- Phoenix book rows (G4 evidence: a registered entry with a receipt) ----
function bookRows() {
  const rows = [];
  for (const rel of ['module/Phoenix/data/registry.json', 'module/Phoenix/data-lan/registry.json']) {
    const p = path.join(SHELF, rel);
    if (!fs.existsSync(p)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      const arr = Array.isArray(j) ? j : (j.entries || j.rows || []);
      for (const e of arr) rows.push({ book: rel.includes('lan') ? 'lan' : 'node', id: e.id, owner: e.owner || '', title: e.title || '' });
    } catch { /* a torn book is not this script's finding */ }
  }
  return rows;
}

const book = bookRows();
const modules = fs.readdirSync(MODULE_DIR, { withFileTypes: true })
  .filter(d => d.isDirectory())
  .map(d => d.name)
  .sort();

const rows = [];
const detail = [];
const noSource = [];

for (const name of modules) {
  const files = walk(path.join(MODULE_DIR, name));
  if (!files.length) {
    // a module whose only code is build output cannot be audited at all — that is a finding
    const jsDir = path.join(MODULE_DIR, name, 'public', 'js');
    const built = fs.existsSync(jsDir)
      ? fs.readdirSync(jsDir).filter(f => f.endsWith('.js'))
      : [];
    noSource.push({ name, built });
    continue;
  }

  const r = { name, files: files.length, g1Proc: [], g1Tool: [], g1Imp: [], g1Ask: [], g2: [], priv: [], g3: [], g4: [], outbound: 0 };
  for (const f of files) {
    const rel = path.relative(SHELF, f);
    for (const h of hitsIn(f, G1_PROC, 4)) {
      // a spawn of a known one-shot command is a tool call, not a service the app must show
      if (/\b(taskkill|ffprobe|ffmpeg|nvidia-smi|wmic|reg|where|robocopy)\b/i.test(h.text)) r.g1Tool.push({ file: rel, ...h });
      else r.g1Proc.push({ file: rel, ...h });
    }
    for (const h of hitsIn(f, G1_TOOL, 2)) r.g1Tool.push({ file: rel, ...h });
    for (const h of hitsIn(f, G1_IMPORT, 1)) r.g1Imp.push({ file: rel, ...h });
    const ask = hitsIn(f, G1_ASK, 2);
    for (const h of ask) r.g1Ask.push({ file: rel, ...h });
    const ev = hitsIn(f, G2_REF, 1);
    for (const h of ev) r.g2.push({ file: rel, ...h });
    for (const h of hitsIn(f, G2_PRIVATE, 1)) r.priv.push({ file: rel, ...h });
    const st = hitsIn(f, G3_REF, 1);
    for (const h of st) r.g3.push({ file: rel, ...h });
    const jd = hitsIn(f, G4_JUDGE, 1);
    for (const h of jd) r.g4.push({ file: rel, ...h });
    r.outbound += scan(f, OUTBOUND, 999).length;
  }
  r.bookRows = book.filter(b => b.owner === name || b.title.toLowerCase().includes(name.toLowerCase()));
  rows.push(r);
}

const g1 = (r) => {
  const proc = r.g1Proc.length, tool = r.g1Tool.length, ask = r.g1Ask.length;
  if (!proc && !tool && !ask) return '—';
  if (proc && !ask) return `BARE ${proc}p`;
  if (proc && ask) return `MIX ${proc}p/${ask}`;
  if (ask) return `PW ${ask}`;
  return `TOOL ${tool}`; // short commands only, not a service launch
};
const g2 = (r) => (r.g2.length ? `EH ${r.g2.length}` : (r.priv.length ? `PRIV ${r.priv.length}` : '—'));
const g3 = (r) => (r.g3.length ? `ST ${r.g3.length}` : '—');
const g4 = (r) => {
  const j = r.g4.length, b = r.bookRows.length;
  if (!j && !b) return '—';
  return `J ${j}${b ? ` · book ${b}` : ''}`;
};

const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n);
const MARK = { DONE: '✓', ROUTE: '→', PARTLY: '~', NONE: '·' };
const g2cell = (r) => {
  const v = verdictOf(r.name);
  return g2(r) + (v && MARK[v] ? ` ${MARK[v]}` : '');
};
const cols = [26, 12, 14, 10, 16];
const header = ['module', 'G1', 'G2', 'G3', 'G4']
  .map((h, i) => pad(h, cols[i])).join(' ');
const sep = cols.map(n => '-'.repeat(n)).join(' ');
const table = [header, sep, ...rows.map(r => [r.name, g1(r), g2cell(r), g3(r), g4(r)]
  .map((c, i) => pad(String(c), cols[i])).join(' '))].join('\n');

// ---- counts + worst offender per gate ----
const bareAll = rows.filter(r => r.g1Proc.length && !r.g1Ask.length && r.name !== 'ProcessWrapper').sort((a, b) => b.g1Proc.length - a.g1Proc.length);
const mixAll = rows.filter(r => r.g1Proc.length && r.g1Ask.length).sort((a, b) => b.g1Proc.length - a.g1Proc.length);
const pwAll = rows.filter(r => !r.g1Proc.length && r.g1Ask.length);
const toolOnly = rows.filter(r => !r.g1Proc.length && !r.g1Ask.length && r.g1Tool.length);
// State and Event_Handler are the channels themselves — they cannot be their own offender
const noG2 = rows.filter(r => !r.g2.length && r.name !== 'State' && r.name !== 'Event_Handler').sort((a, b) => b.priv.length - a.priv.length);
const noG3 = rows.filter(r => !r.g3.length);
const judgeNoBook = rows.filter(r => r.g4.length && !r.bookRows.length).sort((a, b) => b.g4.length - a.g4.length);
const greenish = rows.filter(r => (r.g1Ask.length || !r.g1Proc.length) && r.g2.length && r.g3.length && r.bookRows.length);
const triaged = rows.filter(r => verdictOf(r.name));
const vCount = (v) => triaged.filter(r => verdictOf(r.name) === v).length;

const lines = [];
lines.push('# Module audit — four gates (8a98beec STEP 1)');
lines.push('');
lines.push(`generated ${new Date().toISOString()} by \`scripts/audit-modules.mjs\``);
lines.push('');
lines.push(`${rows.length} of ${modules.length} module folders have source, ${rows.reduce((n, r) => n + r.files, 0)} source files scanned. The other ${noSource.length} are listed below — a module with no source cannot be audited.`);
lines.push('');
lines.push('A grep hit is a LEAD, never a verdict — each row below is confirmed by reading the module before it is called green.');
lines.push('');
lines.push('Excluded from the scan: esbuild output (`public/js`, `public/vendor` — counting it reports the build, not the source), `node_modules`, `Docs`, `data/`, `test/` and `*selftest*` (they exercise the module, not its runtime path), and `demo/` launchers. `ProcessWrapper` is exempt from the G1 violation count by definition — spawning is its job.');
lines.push('');
lines.push('| gate | module | question | evidence that counts |');
lines.push('|---|---|---|---|');
lines.push('| G1 | ProcessWrapper | does PW own what it starts? | a `pw` row with an id you can close |');
lines.push('| G2 | Event_Handler | do its events go through the handler? | an event with a receipt at :8126 |');
lines.push('| G3 | State | does it publish at its rung? | a branch on :8127 |');
lines.push('| G4 | Phoenix | is its judgement in a cycle entry? | a book row with a receipt |');
lines.push('');
lines.push('```');
lines.push(table);
lines.push('```');
lines.push('');
lines.push('Column key: `PW n` = asks ProcessWrapper, n hits · `BARE n p` = starts its own process, no PW · `MIX p/a` = both · `TOOL n` = only short one-shot commands (ffprobe, taskkill) · `—` = no evidence either way (for G1 that is a PASS: the module starts nothing). `EH n` = Event_Handler refs · `PRIV n` = only a private emitter/SSE stream, never the handler · `ST n` = state register refs · `J n` = judgement-pattern hits, `book n` = Phoenix registry rows owned by the module. G2 markers: `✓` routed and receipted · `→` emits something real, route owed · `~` partly routed · `·` nothing to route (reason below).');
lines.push('');
lines.push('## G2 triage — one line per module (STEP 3c)');
lines.push('');
lines.push(`Written by reading each module, stored in \`data/audit-notes.json\` so a re-scan cannot erase it: **${triaged.length} of ${rows.length} triaged** — ${vCount('DONE')} done with a receipt, ${vCount('ROUTE')} route owed, ${vCount('PARTLY')} partly routed, ${vCount('NONE')} emit nothing to route.`);
lines.push('');
for (const r of rows) {
  const note = NOTES[r.name];
  if (note) lines.push(`- **${r.name}** — ${note}`);
}
lines.push('');
const untriaged = rows.filter(r => !NOTES[r.name]).map(r => r.name);
if (untriaged.length) {
  lines.push(`Not yet triaged: ${untriaged.join(', ')}.`);
  lines.push('');
}
lines.push('');
lines.push('## Modules with no source in the tree');
lines.push('');
for (const n of noSource) {
  if (n.built.length) {
    const sz = n.built.map(f => {
      try { return `${f} (${(fs.statSync(path.join(MODULE_DIR, n.name, 'public', 'js', f)).size / 1024).toFixed(1)} KB)`; } catch { return f; }
    }).join(', ');
    lines.push(`- **${n.name}** — code exists only as build output: ${sz}. No source to read, so the four gates cannot be audited; this is a gate-0 finding.`);
  } else {
    lines.push(`- **${n.name}** — no code at all (help/join only); nothing to audit.`);
  }
}
lines.push('');
lines.push('## Counts per gate');
lines.push('');
lines.push(`- **G1** — ${pwAll.length} ask ProcessWrapper only · ${mixAll.length} mixed · **${bareAll.length} bare service launches (violation)** · ${toolOnly.length} run only short tool commands (ffprobe/taskkill — not a launch) · ${rows.length - pwAll.length - mixAll.length - bareAll.length - toolOnly.length} start nothing (pass).`);
lines.push(`- **G2** — ${rows.length - noG2.length} reference Event_Handler · **${noG2.length} do not** (${noG2.filter(r => r.priv.length).length} of those emit on a private emitter/SSE stream, so the channel is private). Triage: ${triaged.length}/${rows.length} read — ${vCount('DONE')} routed with a receipt, ${vCount('ROUTE')} route owed, ${vCount('PARTLY')} partly, ${vCount('NONE')} nothing to route.`);
lines.push(`- **G3** — ${rows.length - noG3.length} reference a state registration · **${noG3.length} do not** (some may have a written reason they hold nothing).`);
lines.push(`- **G4** — ${rows.filter(r => r.g4.length).length} contain judgement-pattern hits · **${judgeNoBook.length} of those have no book row** · ${rows.filter(r => r.bookRows.length).length} modules own a registry row.`);
lines.push(`- **All four in one module** (grep-level, not yet confirmed by reading): ${greenish.length} — ${greenish.map(r => r.name).join(', ') || 'none'}.`);
lines.push('');
lines.push('## Worst offender per gate');
lines.push('');
if (bareAll[0]) {
  const w = bareAll[0];
  lines.push(`- **G1** — \`${w.name}\`: ${w.g1Proc.length} bare service launches and zero ProcessWrapper asks. First: \`${w.g1Proc[0].file}:${w.g1Proc[0].line}\` — ${w.g1Proc[0].text}`);
}
if (mixAll[0] && (!bareAll[0] || mixAll[0].g1Proc.length > bareAll[0].g1Proc.length)) {
  const w = mixAll[0];
  lines.push(`- **G1 (mixed)** — \`${w.name}\`: ${w.g1Proc.length} bare launches beside ${w.g1Ask.length} PW asks — the module starts some things behind the manager. First bare: \`${w.g1Proc[0].file}:${w.g1Proc[0].line}\``);
}
if (noG2[0]) {
  const w = noG2[0];
  lines.push(`- **G2** — ${w.priv.length ? `\`${w.name}\`: ${w.priv.length} private emitter hits, no Event_Handler reference — events go into its own stream or log.` : `${noG2.length} modules never touch the handler and none of them emits a private stream either: ${noG2.map(r => r.name).join(', ')} — silent, not private.`}`);
}
if (noG3.length) {
  lines.push(`- **G3** — ${noG3.length} modules hold no state branch at all: ${noG3.map(r => r.name).join(', ')}.`);
}
if (judgeNoBook[0]) {
  const w = judgeNoBook[0];
  lines.push(`- **G4** — \`${w.name}\`: ${w.g4.length} judgement hits, no registry row. First: \`${w.g4[0].file}:${w.g4[0].line}\` — ${w.g4[0].text}`);
}
lines.push('');
lines.push('## Evidence per module (first hits only — the lead, not the verdict)');
lines.push('');
for (const r of rows) {
  const bits = [];
  if (r.g1Proc.length) bits.push(`G1 proc: ${r.g1Proc.map(h => `\`${h.file}:${h.line}\``).slice(0, 3).join(', ')}`);
  if (r.g1Tool.length) bits.push(`G1 tool: ${r.g1Tool.map(h => `\`${h.file}:${h.line}\``).slice(0, 2).join(', ')}`);
  if (r.g1Ask.length) bits.push(`G1 pw: ${r.g1Ask.map(h => `\`${h.file}:${h.line}\``).slice(0, 3).join(', ')}`);
  if (r.g2.length) bits.push(`G2: ${r.g2.map(h => `\`${h.file}:${h.line}\``).slice(0, 3).join(', ')}`);
  if (r.priv.length) bits.push(`G2 private: ${r.priv.map(h => `\`${h.file}:${h.line}\``).slice(0, 2).join(', ')}`);
  if (r.g3.length) bits.push(`G3: ${r.g3.map(h => `\`${h.file}:${h.line}\``).slice(0, 3).join(', ')}`);
  if (r.g4.length) bits.push(`G4: ${r.g4.map(h => `\`${h.file}:${h.line}\``).slice(0, 2).join(', ')}`);
  if (r.bookRows.length) bits.push(`book: ${r.bookRows.map(b => `\`${b.id}\``).join(', ')}`);
  lines.push(`- **${r.name}** — ${bits.join(' · ') || 'no hits'}`);
}
lines.push('');
lines.push('## Next');
lines.push('');
lines.push('STEP 2 is the cheap gate: state entries (G3), ordered by what a screen asks for — services, errors, resource pressure.');
lines.push('A module that genuinely holds nothing gets one line here saying why.');
lines.push('');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, lines.join('\n'), 'utf8');

console.log(table);
console.log('');
console.log(lines.slice(lines.indexOf('## Counts per gate') + 2, lines.indexOf('## Evidence per module')).join('\n'));
console.log(`\nwritten: ${path.relative(SHELF, OUT)}`);
console.log(`modules=${rows.length} files=${rows.reduce((n, r) => n + r.files, 0)} bare=${bareAll.length} mixed=${mixAll.length} toolOnly=${toolOnly.length} noEH=${noG2.length} noState=${noG3.length} judgeNoBook=${judgeNoBook.length}`);

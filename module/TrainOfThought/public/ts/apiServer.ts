/**
 * The HTTP face of Train Of Thought — a Hydra V2 door on 8135.
 *
 * Agent first: every route answers JSON and the error body names its code, so a caller never has to
 * guess. Human second: `/` renders the same data as one HTML page (frontier marked, archive apart).
 *
 * Routes
 *   GET  /health
 *   GET  /api/thoughts?state=&q=&tag=              list (done hidden unless state=done|all)
 *   GET  /api/thoughts/<ref>                       one node + deps resolved + readiness
 *   GET  /api/next                                 THE frontier row, or the wall it hit
 *   GET  /api/archive                              closed nodes with their closing sentence
 *   GET  /api/handoff/<sessionRef>                 packet for a successor session
 *   POST /api/thoughts                             {title,intent?,deps?,next?,tags?}
 *   PATCH /api/thoughts/<ref>                      {title?,intent?,next?,tags?}
 *   POST /api/thoughts/<ref>/link | /unlink        {dep}
 *   POST /api/thoughts/<ref>/trail                 {kind,text,by?,sessionRef?}
 *   POST /api/thoughts/<ref>/state                 {state,parked|blocked|active}
 *   POST /api/thoughts/<ref>/close | /reopen       {summary,sessionRefs?} | {}
 *   POST /api/thoughts/<ref>/claim | /release      {by,minutes?} | {by,force?}
 *   POST /api/cycle/tick                           {cycle,sessions[{ref,fillPct?,tokens?}]}
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import type { ThoughtStore } from './store.js';
import { ThoughtError, toMs } from './store.js';
import { stateStatus } from './state.js';
import { depsSettled, frontier, isReady, layers, whyStuck } from './dag.js';
import { markdown as frontierMarkdown, snapshot as frontierSnapshot } from './frontier.js';
import { handoffPacket, recordTick } from './cycle.js';
import { SessionClient } from './sessionClient.js';
import { attachArtifact, listArtifacts, nodeDir } from './artifacts.js';
import { renderArchive, renderIndex, renderThought } from './render.js';
import type { CycleSession } from './cycle.js';
import type { ThoughtNode, ThoughtState } from './types.js';

export interface ApiOptions {
  store: ThoughtStore;
  host?: string;
  port?: number;
  /** Where the session manager lives, if it is up. Never required. */
  sessionBase?: string;
}

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '600',
};

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function html(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { ...CORS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new ThoughtError('bad_json', 'request body must be a JSON object');
  }
}

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** One node as the API shows it: the record plus what the DAG says about it right now. */
function present(store: ThoughtStore, node: ThoughtNode) {
  const settled = depsSettled(store.nodes, node);
  return {
    ...node,
    folder: nodeDir(store, node),
    ready: isReady(store.nodes, node, store.now),
    depsDone: settled.done,
    depsTotal: settled.total,
    layer: layers(store.nodes).get(node.ref) ?? 0,
    sessions: uniqueSessions(node),
  };
}

function uniqueSessions(node: ThoughtNode): string[] {
  const out: string[] = [];
  for (const entry of node.trail) if (entry.sessionRef && !out.includes(entry.sessionRef)) out.push(entry.sessionRef);
  for (const ref of node.closed?.sessionRefs ?? []) if (!out.includes(ref)) out.push(ref);
  return out;
}

/** The shelf this door lives in: <shelf>/module/TrainOfThought -> <shelf>. Only paths under it can be opened. */
const SHELF = process.env.TOT_SHELF ? path.resolve(process.env.TOT_SHELF) : path.resolve(process.cwd(), '..', '..');

/** What this shelf has actually produced, so the tree can show files rather than claims about files. */
const OUTPUT_ROOTS: Array<{ rel: string; label: string }> = [
  { rel: 'docs', label: 'docs - pages, module map, cast pages' },
  { rel: 'docs/voice-samples', label: 'voice samples' },
  { rel: 'media/ep01', label: 'episode 01' },
  { rel: 'module/SessionDiary/data/files', label: 'diary files (per session)' },
  { rel: 'module/TrainOfThought/data/thoughts', label: 'thought nodes on disk' },
];

export interface OutputRow {
  label: string;
  rel: string;
  path: string;
  exists: boolean;
  files: number;
  bytes: number;
  latestAt: string | null;
}

export function scanOutputs(shelf = SHELF): OutputRow[] {
  const walk = (dir: string): { files: number; bytes: number; latest: number } => {
    let files = 0;
    let bytes = 0;
    let latest = 0;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return { files, bytes, latest };
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = walk(abs);
        files += sub.files;
        bytes += sub.bytes;
        latest = Math.max(latest, sub.latest);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(abs);
          files += 1;
          bytes += st.size;
          latest = Math.max(latest, st.mtimeMs);
        } catch {
          /* a file that vanished mid-walk is not counted */
        }
      }
    }
    return { files, bytes, latest };
  };

  return OUTPUT_ROOTS.map(({ rel, label }) => {
    const abs = path.join(shelf, rel);
    const exists = fs.existsSync(abs);
    const counted = exists ? walk(abs) : { files: 0, bytes: 0, latest: 0 };
    return {
      label,
      rel,
      path: abs,
      exists,
      files: counted.files,
      bytes: counted.bytes,
      latestAt: counted.latest ? new Date(counted.latest).toISOString() : null,
    };
  });
}

/**
 * The tree page. Deliberately plain: three sections and no state of its own - everything it shows comes from
 * /api/tree, so there is nothing here that can drift from the door.
 */
function treePage(): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Tree — what exists, what is planned, what waits</title>
<style>
  :root { color-scheme: dark; --bg:#0f1115; --panel:#151922; --line:#232936; --text:#e6e8ee; --dim:#8b93a5; --accent:#7dd3fc; }
  body { margin:0; padding:28px; background:var(--bg); color:var(--text); font:14px/1.6 system-ui, sans-serif; }
  h1 { font-size:13px; letter-spacing:.16em; text-transform:uppercase; color:var(--dim); margin:0 0 20px; display:flex; flex-wrap:wrap; gap:4px 12px; justify-content:space-between; align-items:baseline; }
  section { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin-bottom:14px; }
  h2 { font-size:15px; margin:0 0 10px; display:flex; gap:10px; align-items:baseline; }
  h2 .n { color:var(--dim); font-size:12px; font-weight:400; }
  ul { list-style:none; margin:0; padding:0; }
  li { display:flex; gap:10px; align-items:baseline; flex-wrap:wrap; padding:5px 0; border-top:1px solid rgba(255,255,255,.04); }
  li:first-child { border-top:none; }
  .name { flex:1; min-width:0; }
  .meta { color:var(--dim); font-size:12px; white-space:normal; overflow-wrap:anywhere; min-width:0; }
  a { color:var(--accent); text-decoration:none; }
  a:hover { text-decoration:underline; }
  button { background:#1d2431; color:var(--text); border:1px solid var(--line); border-radius:6px; padding:2px 9px; font:12px system-ui; cursor:pointer; }
  button:hover { border-color:var(--accent); }
  .empty { color:var(--dim); font-size:13px; }
  .ref { color:var(--dim); font-family:ui-monospace, monospace; font-size:11px; }
  /* the tab is 448 px wide, so the page carries its own summary and caps every list: a 107-node tree
     as one 23,000 px scroll is a wall, not a view. Sticky bar = counts always in front of him. */
  header.bar { position:sticky; top:0; z-index:2; display:flex; gap:6px 12px; align-items:baseline; flex-wrap:wrap;
    padding:8px 4px 10px; margin:-8px 0 12px; background:linear-gradient(var(--bg), rgba(15,17,21,.94));
    border-bottom:1px solid var(--line); }
  header.bar .title { font-size:12px; letter-spacing:.16em; text-transform:uppercase; color:var(--dim); }
  header.bar .counts { margin-left:auto; color:var(--dim); font-size:12px; }
  header.bar a { font-size:11px; letter-spacing:.06em; }
  .sub .name { padding-left:14px; color:var(--dim); }
  .more-li { border-top:none; padding-top:0; }
  button.more { width:100%; padding:6px 9px; }
</style></head><body>
<header class="bar"><span class="title">Thoughts</span> <a href="/trains">trains index →</a><span class="counts" id="counts">…</span></header>
<main id="root" class="empty">loading…</main>
<script>
function esc(v){return String(v==null?'':v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function hb(n){ if(!n) return '0 B'; var u=['B','KB','MB','GB'],i=0; while(n>=1024&&i<u.length-1){n/=1024;i++;} return (i?n.toFixed(1):n)+' '+u[i]; }
function ago(iso){ if(!iso) return 'never'; var s=Math.round((Date.now()-Date.parse(iso))/1000); if(!isFinite(s)) return 'never'; if(s<90) return s+'s ago'; if(s<5400) return Math.round(s/60)+'m ago'; if(s<172800) return Math.round(s/3600)+'h ago'; return Math.round(s/86400)+'d ago'; }
function openPath(p){
  fetch('/api/open',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:p})})
    .then(function(r){return r.json();})
    .then(function(d){ if(!d.ok) alert(d.error||'refused'); })
    .catch(function(e){ alert('open failed: '+e); });
}
var LIMIT = 8;
function section(title, note, rows, empty){
  var n = rows.length;
  var out = '<section><h2>' + esc(title) + ' <span class="n">' + esc(note) + '</span></h2><ul>';
  if (!n) out += '<li class="empty">' + esc(empty) + '</li>';
  else out += rows.slice(0, LIMIT).join('');
  if (n > LIMIT) out += '<li class="more-li"><button class="more" data-more="1">show all ' + n + '</button></li>';
  out += '</ul>';
  if (n > LIMIT) out += '<template>' + rows.slice(LIMIT).join('') + '</template>';
  return out + '</section>';
}
function render(t){
  var total = (t.wanted||[]).length, all = (t.wantedTotal||total);
  document.getElementById('counts').textContent =
    'outputs ' + ((t.outputs||[]).length) + ' · design ' + ((t.design||[]).length) + ' · wanted ' + total + ' of ' + all;
  var outputs = (t.outputs||[]).map(function(o){
    return '<li><span class="name">'+esc(o.label)+'</span>'
      + '<span class="meta ref">'+esc(o.rel)+'</span>'
      + '<span class="meta">'+(o.exists? o.files+' files · '+hb(o.bytes)+' · '+ago(o.latestAt) : 'not present')+'</span>'
      + (o.exists? '<button data-open="' + esc(o.rel) + '">open</button>' : '')
      + '</li>';
  });
  var design = [];
  (t.design||[]).forEach(function(d){
    design.push('<li><span class="name"><a href="/node/'+esc(d.ref)+'">'+esc(d.title)+'</a></span>'
      + '<span class="meta ref">'+esc(d.ref)+' · '+esc(d.state)+'</span></li>');
    (d.next||[]).forEach(function(x){ design.push('<li class="sub"><span class="name">'+esc(x)+'</span></li>'); });
  });
  var wanted = (t.wanted||[]).map(function(w){
    return '<li><span class="name">'+esc(w.line)+'</span>'
      + '<span class="meta"><a href="/node/'+esc(w.ref)+'">'+esc(w.title)+'</a></span></li>';
  });
  var root = document.getElementById('root');
  root.className = '';
  root.innerHTML =
      section('Service outputs', 'what this shelf has actually produced', outputs, 'nothing scanned')
    + section('Hydra V2 design', 'state, progress, open questions', design, 'no design train yet — tag a node with "design"')
    + section('Wanted, not built yet', 'newest train first', wanted, 'nothing waiting — every ask has a node');
  // one delegated listener instead of inline handlers: the inline form needs quote escaping inside a template
  // literal, and the first attempt shipped a broken page because of exactly that.
  root.addEventListener('click', function(ev){
    var b = ev.target.closest ? ev.target.closest('[data-open]') : null;
    if (b) { openPath(b.getAttribute('data-open')); return; }
    var m = ev.target.closest ? ev.target.closest('[data-more]') : null;
    if (!m) return;
    var sec = m.closest('section');
    var tpl = sec && sec.querySelector('template');
    if (!tpl) return;
    sec.querySelector('ul').insertAdjacentHTML('beforeend', tpl.innerHTML);
    m.closest('li').remove();
    tpl.remove();
  });
}
fetch('/api/tree',{cache:'no-store'}).then(function(r){return r.json();}).then(render)
  .catch(function(e){ document.getElementById('root').textContent = 'tree unavailable: '+e; });
</script></body></html>`;
}

export function createServer(options: ApiOptions): http.Server {
  const { store } = options;
  const sessions = new SessionClient({ base: options.sessionBase });

  // ---- gate 2: this door's own events go THROUGH the handler (train 8a98beec, STEP 3) ------------------------
  // Four names, one per state-changing verb, so the palette answers "what does this door do" and the log answers
  // "what did it just do" with a receipt. A missing handler is a typed absence: the filing still lands, and the
  // failure is logged once rather than becoming a per-request error.
  const EVENTS_URL = (process.env.TOT_EVENTS ?? 'http://127.0.0.1:8126').replace(/\/+$/, '');
  const TOT_EVENTS: Array<{ name: string; description: string }> = [
    { name: 'tot.thought.filed', description: 'a new intention node was created' },
    { name: 'tot.thought.trailed', description: 'a trail line was appended to a node' },
    { name: 'tot.thought.state', description: 'a node changed state (active/parked/blocked)' },
    { name: 'tot.thought.closed', description: 'a node was archived with a closing summary' },
  ];
  let emitFailures = 0;
  function emit(name: string, payload: Record<string, unknown>): void {
    void fetch(`${EVENTS_URL}/api/events/trigger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, payload, source: 'process' }),
      signal: AbortSignal.timeout(3000),
    })
      .then((res) => {
        if (!res.ok) throw new Error(`http_${res.status}`);
        emitFailures = 0;
      })
      .catch((error: unknown) => {
        emitFailures += 1;
        if (emitFailures === 1) {
          console.log(`[trainofthought] event ${name} NOT delivered (${EVENTS_URL}): ${error instanceof Error ? error.message : String(error)}`);
        }
      });
  }
  for (const event of TOT_EVENTS) {
    void fetch(`${EVENTS_URL}/api/events/declare`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(3000),
    }).catch(() => undefined);
  }

  return http.createServer((req, res) => {
    void (async () => {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathName = url.pathname.replace(/\/+$/, '') || '/';

      // A page load is the only proof the window actually raised the tab, so it is written down with the
      // actor's user-agent: a door polling /api/* never asks for '/', a browser (an iframe) always does.
      if (method === 'GET' && (pathName === '/' || pathName === '/tree' || pathName === '/trains' || pathName === '/archive')) {
        console.log(`[page] ${pathName} ua=${String(req.headers['user-agent'] ?? '').slice(0, 70)}`);
      }

      if (method === 'OPTIONS') {
        res.writeHead(204, CORS);
        res.end();
        return;
      }

      try {
        if (pathName === '/health') {
          send(res, 200, {
            ok: true,
            door: 'TrainOfThought',
            store: store.file,
            nodes: store.nodes.length,
            active: store.nodes.filter((node) => node.state === 'active').length,
            ready: store.ready().length,
            archived: store.nodes.filter((node) => node.state === 'done').length,
            sessions: { door: sessions.base, up: await sessions.probe() },
            at: store.now,
          });
          return;
        }

        if (pathName === '/api/state' && method === 'GET') {
          const status = stateStatus();
          send(res, 200, { ok: true, door: 'TrainOfThought', publishing: status.publishing, path: status.path, last: status.last });
          return;
        }

        // ---- the tree: outputs on disk, the design train, and the asks that never got their turn ----

        if (pathName === '/api/outputs' && method === 'GET') {
          send(res, 200, { ok: true, shelf: SHELF, rows: scanOutputs() });
          return;
        }

        if (pathName === '/api/tree' && method === 'GET') {
          const nodes = (store.nodes as Array<{ ref: string; title: string; state: string; tags?: string[]; next?: string[]; updatedAt?: string; createdAt?: string }>)
            .filter((n) => n.state !== 'done')
            // newest train first: the freshest asks are the ones still on his mind
            .sort((a, b) => Date.parse(b.updatedAt ?? b.createdAt ?? '') - Date.parse(a.updatedAt ?? a.createdAt ?? ''));
          // "wanted, not built" is not a document - it is the union of every open train's next[] line, which is
          // exactly where an ask goes when it is heard and not yet done. The same ask can sit in two trains;
          // it is one ask, so it is listed once, credited to the freshest train that carries it.
          const seen = new Set<string>();
          const wanted: Array<{ ref: string; title: string; line: string; since: string | null }> = [];
          for (const n of nodes) {
            for (const line of n.next ?? []) {
              const key = line.trim().toLowerCase();
              if (!key || seen.has(key)) continue;
              seen.add(key);
              wanted.push({ ref: n.ref, title: n.title, line, since: n.updatedAt ?? n.createdAt ?? null });
            }
          }
          const design = nodes.filter((n) => (n.tags ?? []).includes('design') || /design/i.test(n.title));
          send(res, 200, {
            ok: true,
            at: new Date().toISOString(),
            outputs: scanOutputs(),
            design: design.map((n) => ({ ref: n.ref, title: n.title, state: n.state, next: n.next ?? [] })),
            wanted: wanted.slice(0, 60),
            wantedTotal: wanted.length,
            counts: { outputs: OUTPUT_ROOTS.length, design: design.length, wanted: wanted.length, active: nodes.length },
          });
          return;
        }

        if (pathName === '/api/open' && method === 'POST') {
          const input = await body(req);
          const asked = typeof input.path === 'string' ? input.path.trim() : '';
          const abs = path.resolve(SHELF, asked); // absolute input passes through unchanged
          const inside = abs === SHELF || abs.startsWith(SHELF + path.sep);
          if (!asked || !inside || !fs.existsSync(abs)) {
            // a door that opens anything a caller names is a shell with a web form
            send(res, 400, { ok: false, error: 'refused: path must exist inside the shelf', shelf: SHELF, asked });
            return;
          }
          try {
            // explorer.exe is the shell's own opener. Detached and ignored: nothing waits on a file manager.
            const child = spawn('explorer.exe', [abs], { detached: true, stdio: 'ignore', windowsHide: true });
            child.unref();
            send(res, 200, { ok: true, opened: abs });
          } catch (err) {
            send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        if (pathName === '/tree' && method === 'GET') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(treePage());
          return;
        }

        // ---- login / logout / seats: a seat is "I am on this train, here is its data" ----

        if (pathName === '/api/seats' && method === 'GET') {
          store.reload();
          const expired = store.reapExpired();
          send(res, 200, { ok: true, seats: store.seats(), expired });
          return;
        }

        if (pathName === '/api/login' && method === 'POST') {
          store.reload();
          store.reapExpired();
          const payload = await body(req);
          const by = str(payload.by, 'agent');
          const minutes = num(payload.minutes) ?? 240;
          const sessionRef = str(payload.sessionRef) || undefined;
          const fresh = payload.new as Record<string, unknown> | undefined;

          let node: ThoughtNode;
          if (fresh && typeof fresh === 'object') {
            node = store.add(
              {
                title: str(fresh.title),
                intent: str(fresh.intent),
                next: Array.isArray(fresh.next) ? (fresh.next as string[]) : [],
                tags: Array.isArray(fresh.tags) ? (fresh.tags as string[]) : [],
              },
              by,
            );
          } else {
            const want = str(payload.thought) || str(payload.ref);
            if (!want) throw new ThoughtError('bad_login', 'login needs { thought } (ref or part of a title) or { new: { title, intent } }');
            const found = store.resolve(want);
            if (!found) throw new ThoughtError('no_such_node', `no train matches "${want}" — pass { new: { title, intent } } to start one`);
            if (found.state === 'done') throw new ThoughtError('archived', `${found.ref} is closed — reopen it before logging in`);
            node = found;
          }

          const live = node.claimed && node.claimed.expiresAt > store.now;
          if (!live) store.claim(node.ref, by, minutes);
          else if (node.claimed?.by !== by) {
            throw new ThoughtError('claimed', `${node.ref} is held by ${node.claimed?.by} until ${new Date(node.claimed?.expiresAt ?? 0).toISOString()}`);
          }

          store.trail(node.ref, {
            kind: 'session',
            text: fresh ? 'logged in — new train' : 'logged in — resuming',
            by,
            ...(sessionRef ? { sessionRef } : {}),
          });
          const files = listArtifacts(store, node);
          send(res, 200, {
            ok: true,
            ref: node.ref,
            node: present(store, node),
            folder: nodeDir(store, node),
            files,
            packet: sessionRef ? handoffPacket(store, sessionRef) : null,
            frontier: store.ready().map((ready) => ({ ref: ready.ref, title: ready.title, action: ready.next[0] ?? null })),
            seats: store.seats(),
          });
          return;
        }

        if (pathName === '/api/logout' && method === 'POST') {
          store.reload();
          const payload = await body(req);
          const by = str(payload.by, 'agent');
          const sessionRef = str(payload.sessionRef) || undefined;
          const want = str(payload.ref) || str(payload.thought);
          const node = want ? store.resolve(want) : store.nodes.find((candidate) => candidate.claimed?.by === by);
          if (!node) throw new ThoughtError('no_seat', `no train is held by ${by} — say which one with { ref }`);

          const note = str(payload.note).trim();
          store.trail(node.ref, {
            kind: note ? 'note' : 'state',
            text: note ? `logged out · ${note}` : 'logged out',
            by,
            ...(sessionRef ? { sessionRef } : {}),
          });
          if (Array.isArray(payload.next)) store.update(node.ref, { next: payload.next as string[] }, by);
          if (payload.state === 'parked' || payload.state === 'blocked') store.setState(node.ref, payload.state, by);
          store.release(node.ref, by, true);
          send(res, 200, { ok: true, ref: node.ref, node: present(store, store.require(node.ref)), seats: store.seats() });
          return;
        }

        if (pathName === '/api/thoughts' && method === 'GET') {
          const state = url.searchParams.get('state');
          const q = (url.searchParams.get('q') ?? '').toLowerCase();
          const tag = url.searchParams.get('tag');
          const rows = store.nodes
            .filter((node) => {
              if (state === 'all') return true;
              if (state) return node.state === state;
              return node.state !== 'done';
            })
            .filter((node) => (tag ? node.tags.includes(tag) : true))
            .filter((node) => (q ? `${node.title} ${node.intent} ${node.next.join(' ')}`.toLowerCase().includes(q) : true))
            .sort((a, b) => toMs(b.touched) - toMs(a.touched))
            .map((node) => present(store, node));
          send(res, 200, { ok: true, count: rows.length, rows });
          return;
        }

        // The DAG as bullets — the human-readable state, one line per node. Deliberately tiny: this is what
        // Echidna loads at boot, not the store. Bullets only (ref, state, title), so the cost stays ~2 KB for
        // a whole fleet's intentions and a person can read it in ten seconds.
        if (pathName === '/api/brief' && method === 'GET') {
          const wanted = (url.searchParams.get('states') ?? 'blocked,active,open')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const order = ['blocked', 'active', 'open', 'done'];
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 60) || 60));
          const rows = store.nodes
            .filter((node) => wanted.includes(node.state))
            .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || toMs(b.touched) - toMs(a.touched))
            .slice(0, limit);
          const bullets = rows.map((node) => ({ ref: node.ref, state: node.state, title: node.title }));
          const text = bullets.map((b) => `${b.ref}  ${b.state.padEnd(7)}  ${b.title}`).join('\n');
          send(res, 200, { ok: true, count: bullets.length, chars: text.length, bullets, text });
          return;
        }

        if (pathName === '/api/next' && method === 'GET') {
          const ready = store.ready();
          if (ready.length === 0) {
            send(res, 200, { ok: true, next: null, why: whyStuck(store.nodes, store.now) });
            return;
          }
          send(res, 200, { ok: true, next: present(store, ready[0]), alsoReady: ready.slice(1).map((node) => node.ref) });
          return;
        }

        if (pathName === '/api/frontier' || pathName === '/api/frontier.md' || pathName === '/api/frontier.json') {
          const snap = frontierSnapshot(store.nodes);
          if (pathName === '/api/frontier' || pathName === '/api/frontier.md') {
            res.writeHead(200, { ...CORS, 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' });
            res.end(frontierMarkdown(snap));
          } else {
            send(res, 200, { ok: true, frontier: snap });
          }
          return;
        }

        if (pathName === '/api/archive' && method === 'GET') {
          const rows = store.nodes
            .filter((node) => node.state === 'done')
            .sort((a, b) => (b.closed?.at ?? 0) - (a.closed?.at ?? 0))
            .map((node) => present(store, node));
          send(res, 200, { ok: true, count: rows.length, rows });
          return;
        }

        if (pathName.startsWith('/api/handoff/') && method === 'GET') {
          const packet = handoffPacket(store, pathName.slice('/api/handoff/'.length));
          const refs: string[] = [];
          for (const entry of packet.trail) if (entry.sessionRef && !refs.includes(entry.sessionRef)) refs.push(entry.sessionRef);
          for (const row of packet.frontier) for (const ref of row.sessions) if (!refs.includes(ref)) refs.push(ref);
          const cards = url.searchParams.get('sessions') === '0' ? [] : await sessions.cards(refs);
          send(res, 200, { ok: true, packet, sessions: cards });
          return;
        }

        if (pathName === '/api/cycle/tick' && method === 'POST') {
          const payload = await body(req);
          const cycle = num(payload.cycle) ?? 0;
          const sessions = Array.isArray(payload.sessions) ? (payload.sessions as CycleSession[]) : [];
          if (cycle <= 0) throw new ThoughtError('bad_cycle', 'cycle must be a positive number');
          store.reload();
          send(res, 200, { ok: true, result: recordTick(store, { cycle, sessions, by: str(payload.by, 'cycle') }) });
          return;
        }

        if (pathName === '/api/thoughts' && method === 'POST') {
          store.reload();
          const payload = await body(req);
          const node = store.add(
            {
              title: str(payload.title),
              intent: str(payload.intent),
              deps: Array.isArray(payload.deps) ? (payload.deps as string[]) : [],
              next: Array.isArray(payload.next) ? (payload.next as string[]) : [],
              tags: Array.isArray(payload.tags) ? (payload.tags as string[]) : [],
            },
            str(payload.by, 'agent'),
          );
          emit('tot.thought.filed', { ref: node.ref, title: node.title, by: str(payload.by, 'agent') });
          send(res, 201, { ok: true, node: present(store, node) });
          return;
        }

        const thoughtRoute = /^\/api\/thoughts\/([^/]+)(?:\/([a-z]+))?$/.exec(pathName);
        if (thoughtRoute) {
          const ref = thoughtRoute[1];
          const action = thoughtRoute[2];

          if (!action && method === 'GET') {
            const node = store.find(ref);
            if (!node) throw new ThoughtError('no_such_node', `no thought with ref ${ref}`);
            const refs = uniqueSessions(node);
            const cards = url.searchParams.get('sessions') === '0' ? [] : await sessions.cards(refs);
            send(res, 200, { ok: true, node: present(store, node), sessions: cards });
            return;
          }

          store.reload();
          const payload = method === 'GET' ? {} : await body(req);
          const by = str(payload.by, 'agent');

          if (!action && method === 'PATCH') {
            const node = store.update(
              ref,
              {
                ...(typeof payload.title === 'string' ? { title: payload.title } : {}),
                ...(typeof payload.intent === 'string' ? { intent: payload.intent } : {}),
                ...(Array.isArray(payload.next) ? { next: payload.next as string[] } : {}),
                ...(Array.isArray(payload.tags) ? { tags: payload.tags as string[] } : {}),
              },
              by,
            );
            send(res, 200, { ok: true, node: present(store, node) });
            return;
          }

          if (action === 'link' && method === 'POST') {
            send(res, 200, { ok: true, node: present(store, store.link(ref, str(payload.dep), by)) });
            return;
          }
          if (action === 'unlink' && method === 'POST') {
            send(res, 200, { ok: true, node: present(store, store.unlink(ref, str(payload.dep), by)) });
            return;
          }
          if (action === 'trail' && method === 'POST') {
            const node = store.trail(ref, {
              kind: (str(payload.kind, 'note') as never),
              text: str(payload.text),
              by,
              ...(typeof payload.sessionRef === 'string' ? { sessionRef: payload.sessionRef } : {}),
            });
            emit('tot.thought.trailed', { ref, kind: str(payload.kind, 'note'), by });
            send(res, 200, { ok: true, node: present(store, node) });
            return;
          }
          if (action === 'state' && method === 'POST') {
            const node = store.setState(ref, str(payload.state, 'active') as ThoughtState, by, str(payload.text) || undefined);
            emit('tot.thought.state', { ref, state: node.state, by });
            send(res, 200, { ok: true, node: present(store, node) });
            return;
          }
          if (action === 'close' && method === 'POST') {
            const node = store.close(
              ref,
              { summary: str(payload.summary), sessionRefs: Array.isArray(payload.sessionRefs) ? (payload.sessionRefs as string[]) : [] },
              by,
            );
            emit('tot.thought.closed', { ref, by });
            send(res, 200, { ok: true, node: present(store, node) });
            return;
          }
          if (action === 'reopen' && method === 'POST') {
            send(res, 200, { ok: true, node: present(store, store.reopen(ref, by, str(payload.text) || undefined)) });
            return;
          }
          if (action === 'claim' && method === 'POST') {
            send(res, 200, { ok: true, node: present(store, store.claim(ref, str(payload.by, 'agent'), num(payload.minutes) ?? 30)) });
            return;
          }
          if (action === 'release' && method === 'POST') {
            send(res, 200, { ok: true, node: present(store, store.release(ref, by, payload.force === true)) });
            return;
          }
          if (action === 'files' && method === 'GET') {
            const node = store.require(ref);
            send(res, 200, { ok: true, folder: nodeDir(store, node), files: listArtifacts(store, node) });
            return;
          }
          if (action === 'attach' && method === 'POST') {
            const node = store.require(ref);
            const source = str(payload.path);
            if (!source) throw new ThoughtError('bad_path', 'attach needs { path } — the file or folder to point at');
            let attached;
            try {
              attached = attachArtifact(store, node, source, str(payload.name) || undefined);
            } catch (error) {
              const message = (error as Error).message;
              if (/ENOENT/.test(message)) throw new ThoughtError('no_such_file', `nothing at ${source}`);
              if (/already attached/.test(message)) throw new ThoughtError('already_attached', message);
              throw new ThoughtError('attach_failed', message);
            }
            store.trail(ref, {
              kind: 'note',
              text: `attached ${attached.name} (${attached.mode}) → ${attached.target}`,
              by,
            });
            send(res, 200, { ok: true, attached, files: listArtifacts(store, store.require(ref)) });
            return;
          }
          throw new ThoughtError('no_route', `${method} ${pathName} is not a route on this door`);
        }

        if ((pathName === '/' || pathName === '/tree') && method === 'GET') {
          // The tab's landing page is the TREE: outputs, the design train, and every ask still waiting. The
          // trains index moved to /trains so both remain one click apart instead of one being hidden.
          html(res, 200, treePage());
          return;
        }

        if (pathName === '/trains' && method === 'GET') {
          html(res, 200, renderIndex(store, frontier(store.nodes, store.now)));
          return;
        }

        if (pathName === '/archive' && method === 'GET') {
          html(res, 200, renderArchive(store));
          return;
        }

        const pageRoute = /^\/t\/([0-9a-f]{8})$/.exec(pathName);
        if (pageRoute && method === 'GET') {
          const node = store.find(pageRoute[1]);
          if (!node) {
            html(res, 404, `<!DOCTYPE html><meta charset="utf-8"><title>no such train</title><body style="background:#0d1117;color:#d8dee9;font:15px system-ui;padding:60px">No train with ref ${pageRoute[1]} — <a href="/" style="color:#8fb3d9">back to trains</a></body>`);
            return;
          }
          store.reload();
          const fresh = store.find(pageRoute[1]) ?? node;
          const cards = await sessions.cards(uniqueSessions(fresh));
          html(res, 200, renderThought(store, fresh, cards, listArtifacts(store, fresh)));
          return;
        }

        throw new ThoughtError('no_route', `${method} ${pathName} is not a route on this door`);
      } catch (error) {
        const code = error instanceof ThoughtError ? error.code : 'internal';
        const status = code === 'no_such_node' || code === 'no_route' ? 404 : code === 'claimed' || code === 'not_holder' ? 409 : 400;
        send(res, status, { ok: false, error: { code, message: (error as Error).message } });
      }
    })();
  });
}

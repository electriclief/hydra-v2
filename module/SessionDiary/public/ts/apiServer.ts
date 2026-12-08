/**
 * @module apiServer
 * @description The door: one port serving the built site (so a page can be read over http too) and
 *              the API the site and an agent call — scan, read, diary, ask, fork, restart.
 * @intent The page must work from file:// with no server; the server exists for the actions. CORS
 *         is wide open on loopback because the page arrives with origin `null` from disk.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SessionStore } from './store.js';
import { buildCard } from './card.js';
import { readLinks, servingFor, servingMap, linksFile } from './links.js';
import { stateStatus } from './state.js';
import type { Actions } from './actions.js';
import type { Site } from './site.js';
import type { IndexRow } from './types.js';

/* ------------------------------------------------------------------ the book
 * The session's record is a document in the Hydra Store (:8160), not three files. This door is still the ONLY writer of
 * that book — it appends an append-only event row and then asks scripts/session-book.mjs to re-compose the doc, because
 * the doc's shape must have exactly one author. Both are fire-and-forget: the Store being down must never fail the diary
 * a human asked for, and a missed refresh is a lag, not a loss (the Phoenix beat sweeps the book).
 */
const MODULE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BOOK = String(process.env.HYDRA_STORE ?? 'http://127.0.0.1:8160').replace(/\/+$/, '');

function bookPut(coll: string, key: string, doc: unknown): void {
  try {
    fetch(`${BOOK}/v1/${coll}/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(doc),
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  } catch {
    /* the store is a lagging copy here; the page has already been told */
  }
}

/** Run the composer and hand back its own report — a receipt is a measurement, not an acknowledgement. */
function runComposer(args: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(MODULE_DIR, 'scripts', 'session-book.mjs'), ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const cap = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } reject(new Error('the composer did not finish within 30 s')); }, 30000);
    child.stdout?.on('data', (b: Buffer) => { out += b.toString(); });
    child.stderr?.on('data', (b: Buffer) => { err += b.toString(); });
    child.on('error', (e: Error) => { clearTimeout(cap); reject(e); });
    child.on('close', (code: number | null) => {
      clearTimeout(cap);
      if (code !== 0) { reject(new Error(`composer exited ${code}: ${(err || out).slice(0, 300)}`)); return; }
      try { resolve(JSON.parse(out.slice(out.indexOf('{')))); } catch { resolve({ stdout: out.slice(-600) }); }
    });
  });
}

function bookRecord(kind: 'diary' | 'seance', id: string, payload: Record<string, unknown>): void {
  const ref = SessionStore.refFor(id);
  const at = Date.now();
  const iso = new Date(at).toISOString();
  bookPut('session.event', `${ref}:${at}`, { kind, ref, sessionId: id, at: iso, by: 'sessiondiary:8134', ...payload });
  if (kind === 'seance') {
    bookPut('session.seance', `${ref}:${at}`, { ref, sessionId: id, at: iso, by: 'sessiondiary:8134', ...payload });
  }
  try {
    spawn(process.execPath, [path.join(MODULE_DIR, 'scripts', 'session-book.mjs'), '--one', ref, '--quiet'], {
      windowsHide: true,
      stdio: 'ignore',
    }).unref();
  } catch {
    /* a missed refresh is a lag: the beat sweeps the book */
  }
}

export interface ApiOptions {
  site: Site;
  actions: Actions;
  dbPath: string;
  port: number;
  host: string;
}

export interface RunningApi {
  server: http.Server;
  url: string;
  port: number;
  stop(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

function cors(res: http.ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-max-age', '600');
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function sendFile(res: http.ServerResponse, file: string): void {
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
}

async function readBody(req: http.IncomingMessage, limit = 256 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limit) throw new Error('body too large (max 256 KB)');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object') throw new Error('body must be a JSON object');
  return parsed as Record<string, unknown>;
}

export interface ApiContext {
  options: ApiOptions;
  resolveId(candidate: string): string | null;
  indexRows(): IndexRow[];
}

export function createContext(options: ApiOptions): ApiContext {
  const indexFile = path.join(options.site.options.siteDir, 'data', 'index.json');
  function indexRows(): IndexRow[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as { rows?: IndexRow[] };
      return parsed.rows ?? [];
    } catch {
      return [];
    }
  }
  function resolveId(candidate: string): string | null {
    const cleaned = candidate.trim();
    if (!cleaned) return null;
    const rows = indexRows();
    const exact = rows.find((row) => row.id === cleaned);
    if (exact) return exact.id;
    const byRef = rows.find((row) => row.ref === cleaned);
    if (byRef) return byRef.id;
    if (/^[0-9a-f]{6,64}$/i.test(cleaned)) {
      const prefixed = rows.find((row) => row.ref.startsWith(cleaned) || row.id.includes(cleaned));
      if (prefixed) return prefixed.id;
    }
    const store = new SessionStore({ dbPath: options.dbPath, readOnly: true });
    try {
      const found = store.findIds(cleaned, 1);
      return found[0] ?? null;
    } finally {
      store.close();
    }
  }
  return { options, resolveId, indexRows };
}

export function startApiServer(options: ApiOptions): Promise<RunningApi> {
  const ctx = createContext(options);
  const server = http.createServer((req, res) => {
    cors(res);
    void handle(req, res, ctx).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: message });
      else res.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(options.port, options.host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : options.port;
      resolve({
        server,
        port,
        url: `http://${options.host}:${port}`,
        stop: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, ctx: ApiContext): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const method = req.method ?? 'GET';
  const parts = url.pathname.split('/').filter(Boolean);

  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      door: 'SessionDiary',
      db: ctx.options.dbPath,
      site: ctx.options.site.options.siteDir,
      index: ctx.options.site.indexFile(),
      sessions: ctx.indexRows().length,
    });
    return;
  }

  if (url.pathname === '/api/state' && method === 'GET') {
    const status = stateStatus();
    sendJson(res, 200, { ok: true, door: 'SessionDiary', publishing: status.publishing, path: status.path, last: status.last });
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(302, { location: '/site/read_dir_indexer.html' });
    res.end();
    return;
  }

  if (parts[0] === 'site') {
    const relative = parts.slice(1).join('/');
    const target = path.resolve(ctx.options.site.options.siteDir, relative || 'read_dir_indexer.html');
    const root = path.resolve(ctx.options.site.options.siteDir);
    if (!target.startsWith(root) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      sendJson(res, 404, { ok: false, error: `no file ${relative}` });
      return;
    }
    sendFile(res, target);
    return;
  }

  if (parts[0] !== 'api') {
    sendJson(res, 404, { ok: false, error: 'no route', routes: routesList() });
    return;
  }

  // --- GET ------------------------------------------------------------------
  if (method === 'GET') {
    if (parts[1] === 'links' && parts.length === 2) {
      // Which session announced which train-of-thought node. Read straight off the file the session start
      // ritual appends to, so the answer survives every door being down.
      const links = readLinks(ctx.options.site.options.dataDir);
      sendJson(res, 200, { ok: true, file: linksFile(ctx.options.site.options.dataDir), count: links.length, links });
      return;
    }

    if (parts[1] === 'sessions' && parts.length === 2) {
      const q = (url.searchParams.get('q') ?? '').toLowerCase().trim();
      const source = url.searchParams.get('source') ?? '';
      const includeQuiet = url.searchParams.get('quiet') === '1';
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 1000);
      const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
      let rows = ctx.indexRows();
      if (!includeQuiet) rows = rows.filter((row) => row.source !== 'cron' && row.source !== 'oneshot');
      if (source) rows = rows.filter((row) => row.source === source);
      if (q) {
        const terms = q.split(/\s+/).filter(Boolean);
        rows = rows.filter((row) => {
          const hay = `${row.title} ${row.goal} ${row.ref} ${row.id} ${row.tools.join(' ')} ${row.source}`.toLowerCase();
          return terms.every((term) => hay.includes(term));
        });
      }
      const smap = servingMap(readLinks(ctx.options.site.options.dataDir));
      const withServing = rows.map((row) => (smap.has(row.id) ? { ...row, serving: smap.get(row.id) } : row));
      sendJson(res, 200, { ok: true, total: withServing.length, offset, limit, rows: withServing.slice(offset, offset + limit) });
      return;
    }

    if (parts[1] === 'sessions' && parts[2]) {
      const id = ctx.resolveId(decodeURIComponent(parts[2]));
      if (!id) {
        sendJson(res, 404, { ok: false, error: `no session matching ${parts[2]}` });
        return;
      }
      const store = new SessionStore({ dbPath: ctx.options.dbPath, readOnly: true });
      try {
        const session = store.session(id);
        if (!session) {
          sendJson(res, 404, { ok: false, error: `no session ${id}` });
          return;
        }
        const card = buildCard(session, store.messages(id));
        sendJson(res, 200, {
          ok: true,
          session: { ...card, serving: servingFor(readLinks(ctx.options.site.options.dataDir), id), turns: card.turns.slice(-40) },
          diary: ctx.options.site.data.diary(id) ?? null,
          seances: ctx.options.site.data.seancesFor(id),
          page: `/site/session_${card.ref}.html`,
        });
      } finally {
        store.close();
      }
      return;
    }

    if (parts[1] === 'index') {
      sendJson(res, 200, { ok: true, derived: true, derivedFrom: 'hydra-store:/v1/session', rows: ctx.indexRows() });
      return;
    }

    /* The record itself: one session's document, read from the Store rather than from the projection above. A reader
       that needs the book (diary, seances, state, decorator rev, job) asks here; a reader that needs 4422 rows at once
       asks /api/index and knows it is getting a projection. */
    if (parts[1] === 'book' && parts[2]) {
      const id = ctx.resolveId(decodeURIComponent(parts[2]));
      const ref = SessionStore.refFor(id ?? decodeURIComponent(parts[2]));
      try {
        const r = await fetch(`${BOOK}/v1/session/${encodeURIComponent(ref)}`, { signal: AbortSignal.timeout(5000) });
        if (r.status === 404) {
          sendJson(res, 404, { ok: false, error: `no session doc for ${ref}`, store: BOOK });
          return;
        }
        const body = await r.json();
        sendJson(res, 200, { ok: true, store: BOOK, ...body });
      } catch (error) {
        sendJson(res, 503, { ok: false, error: `the Store did not answer: ${error instanceof Error ? error.message : String(error)}`, store: BOOK });
      }
      return;
    }

    if (parts[1] === 'seances') {
      const id = parts[2] ? ctx.resolveId(decodeURIComponent(parts[2])) : null;
      const all = ctx.options.site.data.data.seances;
      sendJson(res, 200, { ok: true, seances: id ? all.filter((seance) => seance.sessionId === id) : all });
      return;
    }

    if (parts[1] === 'routes') {
      sendJson(res, 200, { ok: true, routes: routesList() });
      return;
    }
  }

  // --- POST -----------------------------------------------------------------
  if (method === 'POST') {
    if (parts[1] === 'scan') {
      const body = parseJson(await readBody(req));
      const report = ctx.options.site.build();
      let diaries: string[] = [];
      if (body.diary === true) {
        const wanted = Number(body.max ?? 3) || 3;
        const rows = ctx.indexRows()
          .filter((row) => !ctx.options.site.data.diary(row.id) && row.source !== 'oneshot')
          .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
          .slice(0, wanted);
        for (const row of rows) {
          try {
            const result = await ctx.options.actions.diary(row.id);
            ctx.options.site.data.setDiary(row.id, {
              text: result.text,
              model: result.model,
              at: Date.now(),
              ms: result.ms,
            });
            diaries.push(row.id);
            bookRecord('diary', row.id, { diary: { text: result.text, model: result.model, at: Date.now(), ms: result.ms } });
          } catch (error) {
            diaries.push(`${row.id}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (diaries.length) ctx.options.site.rebuildOne(diaries[0]);
      }
      sendJson(res, 200, { ok: true, report, diaries });
      return;
    }

    /* The beat's handle: re-compose the live session's doc (and the one it replaced, so the old one stops saying live).
       Bounded to 30 s and it answers with the composer's own report, so a Phoenix receipt is a measurement. */
    if (parts[1] === 'book' && parts[2] === 'sweep') {
      try {
        const report = await runComposer(['--changed', '--quiet']);
        sendJson(res, 200, { ok: true, report });
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (parts[1] === 'diary' && parts[2]) {
      const id = ctx.resolveId(decodeURIComponent(parts[2]));
      if (!id) {
        sendJson(res, 404, { ok: false, error: `no session matching ${parts[2]}` });
        return;
      }
      const body = parseJson(await readBody(req));
      const existing = ctx.options.site.data.diary(id);
      if (existing && body.force !== true) {
        sendJson(res, 200, { ok: true, cached: true, diary: existing, page: `/site/session_${SessionStore.refFor(id)}.html` });
        return;
      }
      const result = await ctx.options.actions.diary(id);
      const diary = { text: result.text, model: result.model, at: Date.now(), ms: result.ms };
      ctx.options.site.data.setDiary(id, diary);
      ctx.options.site.rebuildOne(id);
      bookRecord('diary', id, { diary });
      sendJson(res, 200, { ok: true, diary, page: `/site/session_${SessionStore.refFor(id)}.html` });
      return;
    }

    if (parts[1] === 'ask') {
      const body = parseJson(await readBody(req));
      const rawId = String(body.session_id ?? body.sessionId ?? '').trim();
      const question = String(body.question ?? '').trim();
      if (!rawId) {
        sendJson(res, 400, { ok: false, error: 'session_id is required' });
        return;
      }
      if (!question) {
        sendJson(res, 400, { ok: false, error: 'question is required' });
        return;
      }
      const id = ctx.resolveId(rawId);
      if (!id) {
        sendJson(res, 404, { ok: false, error: `no session matching ${rawId}` });
        return;
      }
      const result = await ctx.options.actions.ask(id, question);
      const seance = {
        sessionId: id,
        question,
        answer: result.answer,
        at: Date.now(),
        ms: result.ms,
        spawnSessionId: result.spawnSessionId,
      };
      ctx.options.site.data.addSeance(seance);
      ctx.options.site.rebuildOne(id);
      bookRecord('seance', id, { question, answer: result.answer, ms: result.ms, spawn: result.spawnSessionId ?? null });
      sendJson(res, 200, { ok: true, ...result, seance, page: `/site/session_${SessionStore.refFor(id)}.html` });
      return;
    }

    if (parts[1] === 'fork' && parts[2]) {
      const id = ctx.resolveId(decodeURIComponent(parts[2]));
      if (!id) {
        sendJson(res, 404, { ok: false, error: `no session matching ${parts[2]}` });
        return;
      }
      const body = parseJson(await readBody(req));
      const title = typeof body.title === 'string' ? body.title : undefined;
      const result = ctx.options.actions.fork(id, title);
      const report = ctx.options.site.build();
      sendJson(res, 200, { ok: true, ...result, page: `/site/session_${SessionStore.refFor(result.newId)}.html`, report });
      return;
    }

    if (parts[1] === 'restart' && parts[2]) {
      const id = ctx.resolveId(decodeURIComponent(parts[2]));
      if (!id) {
        sendJson(res, 404, { ok: false, error: `no session matching ${parts[2]}` });
        return;
      }
      const result = ctx.options.actions.restart(id);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (parts[1] === 'rebuild') {
      sendJson(res, 200, { ok: true, report: ctx.options.site.build() });
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: 'no route', routes: routesList() });
}

function routesList(): string[] {
  return [
    'GET /health',
    'GET /site/<file>',
    'GET /api/sessions?q=&source=&quiet=1&limit=&offset=',
    'GET /api/sessions/<id|ref>',
    'GET /api/index',
    'GET /api/book/<id|ref>  — the session doc as the Store holds it (the record, not the projection)',
    'GET /api/links',
    'GET /api/seances[/<id>]',
    'POST /api/book/sweep — recompose the docs that moved (the Phoenix beat)',
    'POST /api/scan {"diary":true,"max":3}',
    'POST /api/diary/<id|ref> {"force":true}',
    'POST /api/ask {"session_id":"…","question":"…"}',
    'POST /api/fork/<id|ref> {"title":"…"}',
    'POST /api/restart/<id|ref>',
    'POST /api/rebuild',
  ];
}

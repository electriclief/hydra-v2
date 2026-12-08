/**
 * @module site
 * @description Builds the local static site: one page per session plus the directory index, the
 *              shared stylesheet and script, and a machine-readable index for the agent.
 * @intent Opening a file must be enough. No server, no fetch of data, no external assets — every
 *         page carries its own JSON inline, so file:// and http:// render identically.
 */

import fs from 'node:fs';
import path from 'node:path';
import { SessionStore } from './store.js';
import { buildCard } from './card.js';
import {
  ASSET_CSS,
  ASSET_JS,
  CSS,
  JS,
  PAGE_INDEX,
  renderIndex,
  renderSession,
  sessionFileName,
  toIndexRow,
} from './render.js';
import { readLinks, servingMap } from './links.js';
import type { Card, Diary, DiaryData, IndexRow, Seance, SiteStats } from './types.js';

export interface SiteOptions {
  dbPath: string;
  siteDir: string;
  dataDir: string;
  apiBase: string;
}

export interface BuildReport {
  at: number;
  ms: number;
  sessions: number;
  pages: number;
  withDiary: number;
  seances: number;
  indexBytes: number;
  refCollisions: number;
}

/** The records this module owns. Small, human-editable JSON next to the site. */
export class DiaryStore {
  readonly file: string;
  data: DiaryData;

  constructor(file: string) {
    this.file = file;
    this.data = { diaries: {}, seances: [], spawns: [] };
    this.load();
  }

  load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<DiaryData>;
      this.data = {
        diaries: raw.diaries ?? {},
        seances: Array.isArray(raw.seances) ? raw.seances : [],
        spawns: Array.isArray(raw.spawns) ? raw.spawns : [],
      };
    } catch {
      this.data = { diaries: {}, seances: [], spawns: [] };
    }
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  diary(id: string): Diary | undefined {
    return this.data.diaries[id];
  }

  setDiary(id: string, diary: Diary): void {
    this.data.diaries[id] = diary;
    this.save();
  }

  seancesFor(id: string): Seance[] {
    return this.data.seances.filter((seance) => seance.sessionId === id);
  }

  addSeance(seance: Seance): void {
    this.data.seances.push(seance);
    if (seance.spawnSessionId) this.data.spawns.push(seance.spawnSessionId);
    this.save();
  }
}

export class Site {
  readonly options: SiteOptions;
  readonly data: DiaryStore;

  constructor(options: SiteOptions) {
    this.options = options;
    this.data = new DiaryStore(path.join(options.dataDir, 'diaries.json'));
  }

  /** Bytes already written by this process, keyed by site-relative name. */
  private readonly written = new Map<string, string>();

  /**
   * Write one site file, skipping it when this process already wrote these exact bytes.
   * The site is ~460 files / 17 MB: a scan loop that rewrites all of them every minute is
   * pure disk churn, and the session pages only change when that session does.
   */
  private write(name: string, content: string): number {
    const bytes = Buffer.byteLength(content);
    if (this.written.get(name) === content) return bytes;
    const target = path.join(this.options.siteDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    this.written.set(name, content);
    return bytes;
  }

  /** Build every page. One read of the store, then pure string work. */
  build(): BuildReport {
    const started = Date.now();
    fs.mkdirSync(this.options.siteDir, { recursive: true });
    this.write(ASSET_CSS, CSS);
    this.write(ASSET_JS, JS);

    const store = new SessionStore({ dbPath: this.options.dbPath, readOnly: true });
    let cards: Card[] = [];
    try {
      const sessions = store.listSessions();
      const messages = store.messagesBySession();
      cards = sessions.map((session) => buildCard(session, messages.get(session.id) ?? []));
    } finally {
      store.close();
    }

    // Refs are 8 hex; if two sessions collide, extend both rather than silently overwrite a page.
    const byRef = new Map<string, string[]>();
    for (const card of cards) {
      const list = byRef.get(card.ref) ?? [];
      list.push(card.id);
      byRef.set(card.ref, list);
    }
    let collisions = 0;
    for (const card of cards) {
      const list = byRef.get(card.ref) ?? [];
      if (list.length > 1) {
        collisions += 1;
        const body = card.id.replace(/^[a-z]+-/, '');
        card.ref = body.length >= 10 ? body.slice(0, 10) : card.ref;
      }
    }

    const allRefs = new Map(cards.map((card) => [card.id, card.ref]));
    const rows: IndexRow[] = [];
    let pages = 0;
    let withDiary = 0;

    /* Which intention each session announced it was serving (session-links.jsonl). The API already joins this; the
       built page carried the rows without it, so the badge never appeared on the static index. */
    const serving = servingMap(readLinks(this.options.dataDir));

    for (const card of cards) {
      const diary = this.data.diary(card.id);
      const seances = this.data.seancesFor(card.id);
      if (diary) withDiary += 1;
      const row = toIndexRow(card, diary, seances) as any;
      const serves = serving.get(card.id);
      if (serves && serves.length) row.serving = serves;
      rows.push(row);
      // Per-page stamp = that session's own last movement (startedAt/lastActivityAt are epoch
      // SECONDS, generatedAt is milliseconds). Stable while the session is idle, so an idle
      // page is byte-identical between scans and write() skips it.
      const pageStamp = card.lastActivityAt
        ? card.lastActivityAt * 1000
        : card.startedAt
          ? card.startedAt * 1000
          : Date.now();
      this.write(
        sessionFileName(card.ref),
        renderSession({ card, diary, seances, apiBase: this.options.apiBase, generatedAt: pageStamp, allRefs }),
      );
      pages += 1;

      // The agent's own copy: no HTML, just the facts, one file per session.
      const { turns: _turns, ...lean } = card;
      void _turns;
      this.write(
        path.join('data', 'sessions', `${card.ref}.json`),
        JSON.stringify({ ...lean, diary: diary ?? null, seances }, null, 2),
      );
    }

    const stats: SiteStats = {
      sessions: cards.length,
      messages: cards.reduce((sum, card) => sum + (card.messageCount || card.turns.length), 0),
      tokens: cards.reduce((sum, card) => sum + card.inputTokens + card.outputTokens, 0),
      costUsd: cards.reduce((sum, card) => sum + (card.costUsd ?? 0), 0),
      firstAt: cards.reduce<number | null>((min, card) => (card.startedAt && (min === null || card.startedAt < min) ? card.startedAt : min), null),
      lastAt: cards.reduce<number | null>((max, card) => (card.startedAt && (max === null || card.startedAt > max) ? card.startedAt : max), null),
    };

    const indexHtml = renderIndex({
      rows,
      stats,
      generatedAt: Date.now(),
      dbPath: this.options.dbPath,
      apiBase: this.options.apiBase,
    });
    const indexBytes = this.write(PAGE_INDEX, indexHtml);
    this.write(
      path.join('data', 'index.json'),
      JSON.stringify(
        {
          /* A PROJECTION, not the record. The record is one document per session in the Hydra Store (:8160,
             collection `session`), composed by scripts/session-book.mjs. This file is the same rows rendered for a
             page that must open from file:// — read it, cache it, but never treat it as the book. */
          derived: true,
          derivedFrom: 'hydra-store:/v1/session',
          note: 'a projection for file:// readers; the record is the session doc in the Store',
          composedBy: 'scripts/session-book.mjs',
          generatedAt: Date.now(),
          stats,
          count: rows.length,
          rows,
        },
        null,
        2,
      ),
    );

    const report: BuildReport = {
      at: Date.now(),
      ms: Date.now() - started,
      sessions: cards.length,
      pages,
      withDiary,
      seances: this.data.data.seances.length,
      indexBytes,
      refCollisions: collisions,
    };
    this.write(path.join('data', 'build.json'), JSON.stringify(report, null, 2));
    return report;
  }

  /** Rebuild one session's page after its diary or a seance changed — and its row in the index. */
  rebuildOne(id: string): boolean {
    const store = new SessionStore({ dbPath: this.options.dbPath, readOnly: true });
    try {
      const session = store.session(id);
      if (!session) return false;
      const card = buildCard(session, store.messages(id));
      const others = store.listSessions();
      const allRefs = new Map(others.map((other) => [other.id, SessionStore.refFor(other.id)]));
      const diary = this.data.diary(id);
      const seances = this.data.seancesFor(id);
      this.write(
        sessionFileName(card.ref),
        renderSession({
          card,
          diary,
          seances,
          apiBase: this.options.apiBase,
          generatedAt: Date.now(),
          allRefs,
        }),
      );
      this.refreshIndexRow(toIndexRow(card, diary, seances));
      return true;
    } finally {
      store.close();
    }
  }

  /**
   * Patch one row in the built index instead of re-deriving 449 cards: the badge has to be right
   * the moment the diary lands, or the index lies until the next full scan.
   */
  private refreshIndexRow(row: IndexRow): void {
    const indexFile = path.join(this.options.siteDir, 'data', 'index.json');
    let parsed: { generatedAt?: number; stats?: SiteStats; count?: number; rows?: IndexRow[] };
    try {
      parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    } catch {
      return;
    }
    const rows = parsed.rows ?? [];
    const at = rows.findIndex((existing) => existing.id === row.id);
    if (at === -1) return;
    rows[at] = row;
    this.write(path.join('data', 'index.json'), JSON.stringify({ ...parsed, count: rows.length, rows }, null, 2));
    const stats =
      parsed.stats ??
      ({
        sessions: rows.length,
        messages: 0,
        tokens: 0,
        costUsd: 0,
        firstAt: null,
        lastAt: null,
      } satisfies SiteStats);
    this.write(
      PAGE_INDEX,
      renderIndex({
        rows,
        stats,
        generatedAt: Date.now(),
        dbPath: this.options.dbPath,
        apiBase: this.options.apiBase,
      }),
    );
  }

  indexFile(): string {
    return path.join(this.options.siteDir, PAGE_INDEX);
  }
}

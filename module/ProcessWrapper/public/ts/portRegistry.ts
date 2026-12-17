/**
 * @module portRegistry
 * @description V2.1 — THE PROCESS MANAGER ISSUES PORTS. The map lives in hydra.db (the LAN database, module/Store's
 *              file and schema) under the collection `hydra.ports`, one document per module: {module, port, issuedAt,
 *              by:'process-manager', node}. A module seen for the first time gets a free port written down; every later
 *              boot reuses the remembered number, and the whole LAN reads the same map.
 *
 *              The rows are written straight into the same SQLite file the Store door serves (WAL, identical `docs`
 *              schema + FTS row + collection count), because the map must work before the Store door exists — PM is
 *              the first process up and issues the Store's own port too.
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// --- Interface Definitions ---

export interface PortEntry {
  module: string;
  port: number;
  issuedAt: string;
  by: string;
  node: string | null;
  rev: number;
}

export interface PortRegistryOptions {
  /** First port scanned for a new module (default 8126 — PM keeps its own fixed bootstrap port 8125; first issue is Event_Handler 8126, then State 8127, matching V2.0's defaults). */
  start?: number;
  /** Last port scanned (default 8999). */
  end?: number;
  /** This node's ref, written beside each row. */
  node?: string | null;
  /** Where the registry says a line out loud (default console.log). */
  log?: (line: string) => void;
}

// --- Constants ---

const COLL = 'hydra.ports';
const SCHEMA = `
  pragma journal_mode = wal;
  pragma synchronous = normal;
  create table if not exists docs (
    coll       text not null,
    key        text not null,
    json       text not null,
    rev        integer not null default 1,
    created_at real not null,
    updated_at real not null,
    deleted    integer not null default 0,
    hash       text,
    by         text,
    primary key (coll, key)
  );
  create table if not exists collections (name text primary key, docs integer not null default 0, updated_at real);
  create index if not exists docs_coll on docs (coll, deleted);
  create virtual table if not exists docs_fts using fts5 (coll, key, body, tokenize = 'unicode61');
`;

// --- Function Definitions ---

const sha16 = (text: string): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

/** True when 0.0.0.0:<port> can be bound right now. Used so an issued port is one nothing else holds. */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    try {
      probe.listen({ port, host: '0.0.0.0', exclusive: true });
    } catch {
      resolve(false);
    }
  });
}

export class PortRegistry {
  readonly file: string;
  private readonly db: DatabaseSync;
  private readonly start: number;
  private readonly end: number;
  private readonly node: string | null;
  private readonly log: (line: string) => void;

  constructor(file: string, options: PortRegistryOptions = {}) {
    this.file = path.resolve(file);
    this.start = Number.isFinite(Number(options.start)) ? Number(options.start) : 8126;
    this.end = Number.isFinite(Number(options.end)) ? Number(options.end) : 8999;
    this.node = options.node ?? null;
    this.log = options.log ?? ((line) => console.log(line));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec(SCHEMA);
  }

  /** The remembered row for a module, or null. */
  get(module: string): PortEntry | null {
    const row = this.db.prepare('select json, rev from docs where coll = ? and key = ? and deleted = 0').get(COLL, module) as
      | { json?: string; rev?: number }
      | undefined;
    if (!row || typeof row.json !== 'string') return null;
    try {
      const doc = JSON.parse(row.json) as Partial<PortEntry>;
      if (!doc || !Number.isFinite(Number(doc.port))) return null;
      return {
        module,
        port: Number(doc.port),
        issuedAt: String(doc.issuedAt ?? ''),
        by: String(doc.by ?? 'process-manager'),
        node: doc.node == null ? null : String(doc.node),
        rev: Number(row.rev ?? 1),
      };
    } catch {
      return null;
    }
  }

  /** Every remembered row, module ordered. */
  list(): PortEntry[] {
    const rows = this.db
      .prepare('select key, json, rev from docs where coll = ? and deleted = 0 order by key')
      .all(COLL) as Array<{ key: string; json: string; rev: number }>;
    const out: PortEntry[] = [];
    for (const row of rows) {
      try {
        const doc = JSON.parse(row.json) as Partial<PortEntry>;
        if (!Number.isFinite(Number(doc.port))) continue;
        out.push({
          module: row.key,
          port: Number(doc.port),
          issuedAt: String(doc.issuedAt ?? ''),
          by: String(doc.by ?? 'process-manager'),
          node: doc.node == null ? null : String(doc.node),
          rev: Number(row.rev ?? 1),
        });
      } catch {
        /* a malformed row is skipped, never fatal */
      }
    }
    return out;
  }

  /**
   * The one rule: known module -> its remembered port; new module -> a free port NOT already in the map, written
   * down and returned. `fresh` says which of the two happened.
   */
  async issue(module: string, options: { exclude?: number[] } = {}): Promise<PortEntry & { fresh: boolean }> {
    const name = String(module || '').trim();
    if (!name) throw new Error('a module name is required to issue a port');
    const known = this.get(name);
    if (known) return { ...known, fresh: false };
    const taken = new Set(this.list().map((e) => e.port));
    for (const p of options.exclude ?? []) taken.add(p);
    for (let port = this.start; port <= this.end; port += 1) {
      if (taken.has(port)) continue;
      if (!(await portFree(port))) continue;
      const entry = this.write(name, port);
      this.log(`[ports] issued ${name} -> ${port} (first run; remembered in ${path.basename(this.file)})`);
      return { ...entry, fresh: true };
    }
    throw new Error(`no free port between ${this.start} and ${this.end} for ${name}`);
  }

  /** Insert or update one hydra.ports document (docs + FTS + collection count — the Store's own schema). */
  private write(module: string, port: number): PortEntry {
    const at = Date.now() / 1000;
    const prior = this.db.prepare('select rev, created_at from docs where coll = ? and key = ?').get(COLL, module) as
      | { rev: number; created_at: number }
      | undefined;
    const rev = prior ? Number(prior.rev) + 1 : 1;
    const created = prior ? Number(prior.created_at) : at;
    const doc: PortEntry = {
      module,
      port,
      issuedAt: new Date().toISOString(),
      by: 'process-manager',
      node: this.node,
      rev,
    };
    const json = JSON.stringify(doc);
    this.db
      .prepare(
        `insert into docs (coll, key, json, rev, created_at, updated_at, deleted, hash, by)
         values (?, ?, ?, ?, ?, ?, 0, ?, 'process-manager')
         on conflict (coll, key) do update set
           json = excluded.json, rev = excluded.rev, updated_at = excluded.updated_at, deleted = 0, hash = excluded.hash`,
      )
      .run(COLL, module, json, rev, created, at, sha16(json));
    const rid = (this.db.prepare('select rowid from docs where coll = ? and key = ?').get(COLL, module) as { rowid: number }).rowid;
    this.db.prepare('delete from docs_fts where rowid = ?').run(rid);
    this.db.prepare('insert into docs_fts (rowid, coll, key, body) values (?, ?, ?, ?)').run(rid, COLL, module, json);
    this.db
      .prepare(
        `insert into collections (name, docs, updated_at) values (?, 1, ?)
         on conflict (name) do update set docs = (select count(*) from docs where coll = ? and deleted = 0), updated_at = excluded.updated_at`,
      )
      .run(COLL, at, COLL);
    return doc;
  }
}

import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const COLL = "hydra.ports";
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
const sha16 = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    try {
      probe.listen({ port, host: "0.0.0.0", exclusive: true });
    } catch {
      resolve(false);
    }
  });
}
class PortRegistry {
  file;
  db;
  start;
  end;
  node;
  log;
  constructor(file, options = {}) {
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
  get(module) {
    const row = this.db.prepare("select json, rev from docs where coll = ? and key = ? and deleted = 0").get(COLL, module);
    if (!row || typeof row.json !== "string") return null;
    try {
      const doc = JSON.parse(row.json);
      if (!doc || !Number.isFinite(Number(doc.port))) return null;
      return {
        module,
        port: Number(doc.port),
        issuedAt: String(doc.issuedAt ?? ""),
        by: String(doc.by ?? "process-manager"),
        node: doc.node == null ? null : String(doc.node),
        rev: Number(row.rev ?? 1)
      };
    } catch {
      return null;
    }
  }
  /** Every remembered row, module ordered. */
  list() {
    const rows = this.db.prepare("select key, json, rev from docs where coll = ? and deleted = 0 order by key").all(COLL);
    const out = [];
    for (const row of rows) {
      try {
        const doc = JSON.parse(row.json);
        if (!Number.isFinite(Number(doc.port))) continue;
        out.push({
          module: row.key,
          port: Number(doc.port),
          issuedAt: String(doc.issuedAt ?? ""),
          by: String(doc.by ?? "process-manager"),
          node: doc.node == null ? null : String(doc.node),
          rev: Number(row.rev ?? 1)
        });
      } catch {
      }
    }
    return out;
  }
  /**
   * The one rule: known module -> its remembered port; new module -> a free port NOT already in the map, written
   * down and returned. `fresh` says which of the two happened.
   */
  async issue(module, options = {}) {
    const name = String(module || "").trim();
    if (!name) throw new Error("a module name is required to issue a port");
    const known = this.get(name);
    if (known) return { ...known, fresh: false };
    const taken = new Set(this.list().map((e) => e.port));
    for (const p of options.exclude ?? []) taken.add(p);
    for (let port = this.start; port <= this.end; port += 1) {
      if (taken.has(port)) continue;
      if (!await portFree(port)) continue;
      const entry = this.write(name, port);
      this.log(`[ports] issued ${name} -> ${port} (first run; remembered in ${path.basename(this.file)})`);
      return { ...entry, fresh: true };
    }
    throw new Error(`no free port between ${this.start} and ${this.end} for ${name}`);
  }
  /** Insert or update one hydra.ports document (docs + FTS + collection count — the Store's own schema). */
  write(module, port) {
    const at = Date.now() / 1e3;
    const prior = this.db.prepare("select rev, created_at from docs where coll = ? and key = ?").get(COLL, module);
    const rev = prior ? Number(prior.rev) + 1 : 1;
    const created = prior ? Number(prior.created_at) : at;
    const doc = {
      module,
      port,
      issuedAt: (/* @__PURE__ */ new Date()).toISOString(),
      by: "process-manager",
      node: this.node,
      rev
    };
    const json = JSON.stringify(doc);
    this.db.prepare(
      `insert into docs (coll, key, json, rev, created_at, updated_at, deleted, hash, by)
         values (?, ?, ?, ?, ?, ?, 0, ?, 'process-manager')
         on conflict (coll, key) do update set
           json = excluded.json, rev = excluded.rev, updated_at = excluded.updated_at, deleted = 0, hash = excluded.hash`
    ).run(COLL, module, json, rev, created, at, sha16(json));
    const rid = this.db.prepare("select rowid from docs where coll = ? and key = ?").get(COLL, module).rowid;
    this.db.prepare("delete from docs_fts where rowid = ?").run(rid);
    this.db.prepare("insert into docs_fts (rowid, coll, key, body) values (?, ?, ?, ?)").run(rid, COLL, module, json);
    this.db.prepare(
      `insert into collections (name, docs, updated_at) values (?, 1, ?)
         on conflict (name) do update set docs = (select count(*) from docs where coll = ? and deleted = 0), updated_at = excluded.updated_at`
    ).run(COLL, at, COLL);
    return doc;
  }
}
export {
  PortRegistry,
  portFree
};
//# sourceMappingURL=portRegistry.js.map

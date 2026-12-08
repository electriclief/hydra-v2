/**
 * StateRelay door — the worked example for train 6f458e35.
 *
 *   POST /api/copy    {source, destination}   a real file copy; publishes progress as metadata
 *   POST /api/fold                            THE PHOENIX ENTRY'S ACTION: scans node_state.* and
 *                                             folds it into lan_state.pc_node_<ref>.*
 *   GET  /api/resolve ?path=<dotted>          a reader: pulls a path and resolves `resolver` values
 *   GET  /api/state                           what this module has published
 *   GET  /health
 *
 * Nothing here is a mock: the copy touches the disk, the fold reads and writes real State doors.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};

export const COPY_PATH = 'node_state.copy_via_module.Copy_meta_data_and_progress_resolver_object';
export const DB_PATH = 'node_state.database.pointer_to_huge_db_file_or_resolver';

const nowIso = () => new Date().toISOString();

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

export function startRelayServer(opts = {}) {
  const STATE = opts.state || arg('state', 'http://127.0.0.1:8127');
  const LAN = opts.lan || arg('lan', 'http://127.0.0.1:8148');
  const REF = opts.ref || arg('ref', '123');
  const PORT = Number(opts.port || arg('port', 8159));
  const BY = 'state-relay';

  const published = new Map();

  async function publish(name, content, extra = {}) {
    const body = { name, content: { ...content, at: nowIso(), by: BY }, owner: BY, ...extra };
    const out = await postJson(`${STATE}/api/state/register`, body);
    published.set(name, body.content);
    return out;
  }

  async function copyWithProgress(source, destination) {
    const stat = await fsp.stat(source);
    const total = stat.size;
    let done = 0;
    const startedAt = Date.now();

    await publish(COPY_PATH, {
      source,
      destination,
      progress: 0,
      bytes: 0,
      totalBytes: total,
      state: 'running',
      startedAt: nowIso(),
      resolver: `file:///${destination.replace(/\\/g, '/')}`,
    });

    await new Promise((resolve, reject) => {
      const rd = fs.createReadStream(source, { highWaterMark: 1 << 20 });
      const wr = fs.createWriteStream(destination);
      let lastPublish = 0;

      rd.on('data', (chunk) => {
        done += chunk.length;
        const t = Date.now();
        if (t - lastPublish > 250) {
          lastPublish = t;
          const elapsed = (t - startedAt) / 1000;
          publish(COPY_PATH, {
            source,
            destination,
            progress: total ? Number((done / total).toFixed(4)) : 0,
            bytes: done,
            totalBytes: total,
            bytesPerSecond: elapsed > 0 ? Math.round(done / elapsed) : null,
            state: 'running',
            startedAt: new Date(startedAt).toISOString(),
            resolver: `file:///${destination.replace(/\\/g, '/')}`,
          }).catch(() => {});
        }
      });
      rd.on('error', reject);
      wr.on('error', reject);
      wr.on('finish', resolve);
      rd.pipe(wr);
    });

    const elapsed = (Date.now() - startedAt) / 1000;
    await publish(COPY_PATH, {
      source,
      destination,
      progress: 1,
      bytes: done,
      totalBytes: total,
      bytesPerSecond: elapsed > 0 ? Math.round(done / elapsed) : null,
      state: 'done',
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: nowIso(),
      resolver: `file:///${destination.replace(/\\/g, '/')}`,
    });
    return { source, destination, bytes: done, seconds: Number(elapsed.toFixed(2)) };
  }

  /** The Phoenix entry's action: scan the node rung, fold it into the LAN rung. */
  async function fold() {
    const discovered = await (await fetch(`${STATE}/api/state`)).json();
    const entries = (discovered.entries || []).filter((e) => String(e.path).startsWith('node_state.'));

    const services = [];
    const errors = [];
    for (const e of entries) {
      const pulled = await (await fetch(`${STATE}/api/state/pull?name=${encodeURIComponent(e.path)}`)).json();
      const content = pulled.content || {};
      services.push({
        channel: e.path.split('.').slice(1, 2)[0] || 'unknown',
        object: e.path,
        at: content.at || e.updatedAt,
        by: content.by || e.owner || 'unknown',
        state: content.state || null,
        resolver: content.resolver || null,
      });
      if (content.state === 'failed') {
        errors.push({ object: e.path, at: content.at, by: content.by, message: content.error || 'failed' });
      }
    }

    const verdict = {
      verdict: entries.length ? 'alive' : 'gone',
      reason: entries.length
        ? `folded ${entries.length} object(s) from node_state`
        : 'node_state holds nothing',
      objects: entries.length,
      at: nowIso(),
      by: 'phoenix:relay.fold',
    };

    await postJson(`${LAN}/api/state/register`, {
      name: `lan_state.pc_node_${REF}.services`,
      content: services,
      owner: 'phoenix:relay.fold',
    });
    await postJson(`${LAN}/api/state/register`, {
      name: `lan_state.pc_node_${REF}.verdict`,
      content: verdict,
      owner: 'phoenix:relay.fold',
    });
    await postJson(`${LAN}/api/state/register`, {
      name: 'lan_state.errors',
      content: errors,
      owner: 'phoenix:relay.fold',
    });

    return { folded: entries.length, services, verdict, errors };
  }

  /** A reader: pull a path, then resolve anything that carries a `resolver`. */
  async function resolvePath(dotted, door = STATE) {
    const pulled = await (await fetch(`${door}/api/state/pull?name=${encodeURIComponent(dotted)}`)).json();
    if (!pulled.ok) return pulled;
    const content = { ...(pulled.content || {}) };
    if (typeof content.resolver === 'string') {
      const r = content.resolver;
      if (r.startsWith('file:///')) {
        const p = r.replace('file:///', '').replace(/\//g, path.sep);
        try {
          const st = await fsp.stat(p);
          content.resolved = { exists: true, sizeBytes: st.size, mtime: st.mtime.toISOString(), path: p };
        } catch (err) {
          content.resolved = { exists: false, error: String(err.code || err.message), path: p };
        }
      } else {
        content.resolved = { exists: null, note: 'non-file resolver, reader must fetch it', resolver: r };
      }
    }
    return { ok: true, path: dotted, content, marks: pulled.marks, full: pulled.full };
  }

  const send = (res, code, obj) => {
    const body = JSON.stringify(obj, null, 2);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true, ref: REF, state: STATE, lan: LAN });

      if (url.pathname === '/api/state') {
        return send(res, 200, { ok: true, published: Object.fromEntries(published) });
      }

      if (url.pathname === '/api/resolve') {
        const p = url.searchParams.get('path');
        if (!p) return send(res, 400, { ok: false, error: 'needs ?path=<dotted>' });
        const door = url.searchParams.get('door') === 'lan' ? LAN : STATE;
        return send(res, 200, await resolvePath(p, door));
      }

      if (url.pathname === '/api/fold' && req.method === 'POST') {
        return send(res, 200, { ok: true, ...(await fold()) });
      }

      if (url.pathname === '/api/copy' && req.method === 'POST') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!body.source || !body.destination) {
          return send(res, 400, { ok: false, error: 'needs {source, destination}' });
        }
        const out = await copyWithProgress(body.source, body.destination);
        return send(res, 200, { ok: true, ...out });
      }

      return send(res, 404, { ok: false, error: `no route ${url.pathname}` });
    } catch (err) {
      return send(res, 500, { ok: false, error: String(err.message || err) });
    }
  });

  return new Promise((resolve) => {
    server.listen(PORT, '127.0.0.1', async () => {
      // The second worked example: a big thing held as a resolver, never copied into state.
      const hugeFile = opts.hugeFile || arg('huge', 'E:/llms/qwen4-35b-a3b/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf');
      try {
        const st = await fsp.stat(hugeFile);
        await publish(DB_PATH, {
          what: 'a 12.95 GB model shard, held as a pointer',
          resolver: `file:///${hugeFile.replace(/\\/g, '/')}`,
          sizeBytes: st.size,
        });
      } catch (err) {
        await publish(DB_PATH, {
          what: 'resolver target missing',
          resolver: `file:///${hugeFile.replace(/\\/g, '/')}`,
          state: 'failed',
          error: String(err.code || err.message),
        }).catch(() => {});
      }
      resolve({
        port: PORT,
        url: `http://127.0.0.1:${PORT}`,
        state: STATE,
        lan: LAN,
        ref: REF,
        stop: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const direct = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'main.js'));
if (direct) {
  const s = await startRelayServer();
  console.log(`[StateRelay] ${s.url}  node=${s.state}  lan=${s.lan}  ref=${s.ref}`);
}

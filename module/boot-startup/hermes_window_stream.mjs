#!/usr/bin/env node
/**
 * hermes-window-stream — boot-startup's stream row for the LOCAL HERMES WINDOW.
 *
 * When a Hermes window is detected on this box (e.g. cmd.exe "Command Prompt - hermes"), boot launches this through the
 * Process Manager. It reads the live Hermes session out of Hermes' own state.db and prints it as plain scrolling text
 * on stdout — one Process Manager row, streamed to its append-only stream file, viewable in a browser as a clone:
 *
 *     http://127.0.0.1:8125/view/<row-id>      (just stdout, no chrome, no footer)
 *
 * "Clone" = the same conversation, line by line: [user], [assistant], [assistant → tool], [tool: name]. It follows the
 * newest open session at start (ended_at IS NULL, latest message) and prints new messages as they are appended.
 * Read only: Hermes state.db is opened readOnly; nothing here writes to it.
 *
 * Usage: node hermes_window_stream.mjs [--db C:/Users/User/AppData/Local/hermes/state.db] [--session auto|<id>]
 *                                     [--tail 40] [--poll 1000] [--maxlen 1200] [--window-title ...] [--window-pid ...]
 */
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i > -1 && argv[i + 1] ? argv[i + 1] : fallback;
};
const DB = argOf('--db', 'C:/Users/User/AppData/Local/hermes/state.db');
const WANT = argOf('--session', 'auto');
const TAIL = Math.max(0, Number(argOf('--tail', '40')) || 40);
const POLL = Math.max(200, Number(argOf('--poll', '1000')) || 1000);
const MAXLEN = Math.max(120, Number(argOf('--maxlen', '1200')) || 1200);
const WIN_TITLE = argOf('--window-title', '');
const WIN_PID = argOf('--window-pid', '');

const out = (line) => process.stdout.write(line + '\n');
const stamp = (ts) => {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const clip = (text) => {
  let s = String(text ?? '').replace(/\r\n/g, '\n');
  if (s.length > MAXLEN) s = s.slice(0, MAXLEN) + ` … [${s.length - MAXLEN} more chars]`;
  return s;
};

function openDb() {
  try {
    return new DatabaseSync(DB, { readOnly: true });
  } catch {
    return new DatabaseSync(DB);
  }
}

function pickSession(db) {
  if (WANT && WANT !== 'auto') return WANT;
  try {
    const live = db.prepare(
      `SELECT m.session_id AS sid, MAX(m.id) AS mid FROM messages m JOIN sessions s ON s.id = m.session_id
       WHERE s.ended_at IS NULL GROUP BY m.session_id ORDER BY mid DESC LIMIT 1`,
    ).get();
    if (live && live.sid) return String(live.sid);
  } catch { /* sessions table may be shaped differently; fall through */ }
  const any = db.prepare('SELECT session_id AS sid, MAX(id) AS mid FROM messages GROUP BY session_id ORDER BY mid DESC LIMIT 1').get();
  return any && any.sid ? String(any.sid) : null;
}

function printRow(row) {
  const t = stamp(row.timestamp);
  const head = t ? `[${t}] ` : '';
  if (row.role === 'user') {
    out(`\n${head}[user] ${clip(row.content)}`);
    return;
  }
  if (row.role === 'assistant') {
    const content = String(row.content ?? '').trim();
    if (content) out(`\n${head}[assistant] ${clip(content)}`);
    if (row.tool_calls) {
      try {
        const calls = JSON.parse(row.tool_calls);
        for (const c of Array.isArray(calls) ? calls : []) {
          const name = c?.name || c?.function?.name || 'tool';
          const args = c?.arguments ?? c?.function?.arguments ?? '';
          const s = typeof args === 'string' ? args : JSON.stringify(args);
          out(`${head}[assistant → ${name}] ${clip(s)}`);
        }
      } catch { /* not JSON: print raw */ out(`${head}[assistant → tool] ${clip(row.tool_calls)}`); }
    }
    return;
  }
  if (row.role === 'tool') {
    out(`${head}[tool${row.tool_name ? ':' + row.tool_name : ''}] ${clip(row.content)}`);
    return;
  }
  out(`${head}[${row.role}] ${clip(row.content)}`);
}

const db = openDb();
const sessionId = pickSession(db);
if (!sessionId) {
  out('# hermes-window-stream: no session in ' + DB + ' — nothing to stream');
  process.exit(0);
}

out('# hermes-window-stream — clone of the local Hermes window (stdout, scrolling)');
out(`# session ${sessionId} · db ${DB} · window ${WIN_PID || '?'} "${WIN_TITLE || 'hermes'}" · ${new Date().toISOString()}`);

let lastId = 0;
if (TAIL > 0) {
  const rows = db.prepare('SELECT id, role, content, tool_name, tool_calls, timestamp FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sessionId, TAIL).reverse();
  out(`# the last ${rows.length} messages, then live:`);
  for (const row of rows) { printRow(row); lastId = Math.max(lastId, Number(row.id)); }
} else {
  const m = db.prepare('SELECT MAX(id) AS mid FROM messages WHERE session_id = ?').get(sessionId);
  lastId = Number(m?.mid || 0);
}

const stmt = db.prepare('SELECT id, role, content, tool_name, tool_calls, timestamp FROM messages WHERE session_id = ? AND id > ? ORDER BY id ASC LIMIT 200');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Follow until the process is killed (the Process Manager row is the lifetime; close it to stop the clone).
for (;;) {
  try {
    let n = 0;
    for (const row of stmt.all(sessionId, lastId)) {
      printRow(row);
      lastId = Number(row.id);
      n += 1;
    }
    if (n === 0) process.stdout.write(''); // keep the loop honest; no noise on quiet polls
  } catch (e) {
    out(`# poll error: ${e.message}`);
  }
  await sleep(POLL);
}

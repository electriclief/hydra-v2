/**
 * @module nodeIdentity
 * @description THE NODE KNOWS ITSELF AT BOOT. Before any module publishes a child, State registers `node.<ref>` from the
 *              node manifest, so the object exists at N=1: a reader that pulls a node which has just woken gets a root
 *              with an identity in it, not an absence it has to interpret.
 * @intent Ownership is a property of where the entry lives, so State writes exactly two entries and neither is a
 *         module's branch: the node root (the identity block) and `node.<ref>.state` (this door's own liveness). A
 *         module's `node.<ref>.scheduler`, `node.<ref>.services` and the rest stay theirs to write.
 */

import { readFileSync } from 'node:fs';
import os from 'node:os';

import type { State } from './stateRegistry.js';

// --- Interface Definitions ---

/** The manifest a node carries: the fields State needs, and the rest passed through untouched. */
export interface NodeManifest {
  /** Short ref the LAN addresses the node by — the segment under `node.`. */
  ref: string;
  /** What the box is for, in the fleet's own words. */
  role?: string;
  /** Human name, when the node has one. */
  name?: string;
  /** LAN address, when the node knows it. */
  ip?: string;
  /** Hostname, when the manifest carries it. */
  host?: string;
  [key: string]: unknown;
}

/** What the door contributes to the identity — its own facts, not the manifest's. */
export interface BootFacts {
  port: number;
  pid?: number;
  commit?: string;
  startedAt?: string;
}

// --- Function Definitions ---

/** A ref is one path segment — the same rule the registry applies to every segment. */
export function isNodeRef(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(value);
}

/**
 * Read a node manifest from disk. Answers null — never throws — because a node with no manifest is a legal node: it
 * simply has no name to publish, and the banner says so instead of the door refusing to start.
 */
export function loadNodeManifest(file: string): NodeManifest | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as NodeManifest;
    if (!parsed || typeof parsed !== 'object' || !isNodeRef(parsed.ref)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Register the node's own root and the door's liveness entry. Idempotent: a second call updates the same two entries,
 * which is what a restart inside a live board needs (the root must not vanish while the door is down).
 */
export function registerNodeIdentity(state: State, manifest: NodeManifest, facts: BootFacts): { root: string; state: string } {
  const ref = manifest.ref;
  const root = `node.${ref}`;
  const startedAt = facts.startedAt ?? new Date().toISOString();
  state.register(
    root,
    {
      ref,
      name: manifest.name ?? ref,
      role: manifest.role ?? 'node',
      host: manifest.host ?? os.hostname(),
      ip: manifest.ip ?? null,
      bootAt: startedAt,
      manifest: Object.fromEntries(Object.entries(manifest).filter(([k]) => !['standby'].includes(k))),
    },
    { owner: 'state' },
  );
  state.register(
    `${root}.state`,
    { module: 'State', port: facts.port, pid: facts.pid ?? process.pid, startedAt, commit: facts.commit ?? null },
    { owner: 'state', parent: root },
  );
  return { root, state: `${root}.state` };
}

// --- Self Check ---

/** Proves the root exists before any child, that a module can still claim its own branch beside it, and that a missing
 *  manifest is an absence rather than a refusal. */
export async function runTests(): Promise<void> {
  const ok = (label: string, condition: boolean): void => console.assert(condition, label);
  const { createStateRegistry } = await import('./stateRegistry.js');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const st = createStateRegistry();
  const manifest: NodeManifest = { ref: 'node42', role: 'test box', ip: '10.0.0.42' };
  const wrote = registerNodeIdentity(st, manifest, { port: 8127, pid: 4242, commit: 'abc123' });
  ok('identity registers the node root', wrote.root === 'node.node42');
  const root = await st.pull('node.node42');
  ok('the root answers a pull at N=1', root.ok === true);
  const content = (root as { content: { ref: string; ip: string } }).content;
  ok('the root carries the ref and the ip', content.ref === 'node42' && content.ip === '10.0.0.42');
  const door = await st.pull('node.node42.state');
  ok('the door publishes its own liveness', door.ok === true && (door as { content: { commit: string } }).content.commit === 'abc123');

  // a module's branch still belongs to the module: the root's owner does not reach into a child path
  st.register('node.node42.scheduler', { active: null }, { owner: 'scheduler' });
  const child = await st.pull('node.node42.scheduler');
  ok('a module claims its own branch beside the root', child.ok === true);

  // a second boot updates instead of throwing on ownership
  const again = registerNodeIdentity(st, manifest, { port: 8127, pid: 4343, commit: 'def456' });
  ok('a reboot re-registers the same root', again.root === 'node.node42');
  const reborn = await st.pull('node.node42.state');
  ok('the liveness entry follows the new pid', (reborn as { content: { pid: number } }).content.pid === 4343);

  // a missing manifest is an absence, not an exception
  const dir = mkdtempSync(join(tmpdir(), 'state-node-'));
  ok('no file reads as null', loadNodeManifest(join(dir, 'absent.json')) === null);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{"ref":"has space"}');
  ok('a ref with a space is refused', loadNodeManifest(bad) === null);
  const good = join(dir, 'good.json');
  writeFileSync(good, JSON.stringify({ ref: 'r2d2', role: 'salvage' }));
  ok('a legal manifest loads', loadNodeManifest(good)?.ref === 'r2d2');
}

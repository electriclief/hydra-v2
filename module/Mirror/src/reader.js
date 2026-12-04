/**
 * The reader's half of the state contract.
 *
 * State's third law is that the REQUESTER carries the mark: an entry that says it is `serving` an element as a delta
 * answers a familiar reader with only what came after the mark it holds, and answers a stranger with the whole thing.
 * That law only pays if somebody is actually familiar — a reader that asks for everything every tick makes the whole
 * feature decorative, and puts a full log on the wire on every beat.
 *
 * So the marks live here, per peer and per entry, together with the last full content they describe: a delta has to be
 * applied to something, and the something is what this reader assembled last time. Three rules keep it honest:
 *
 *   1. a full answer REPLACES the cache — a peer that restarted, or a mark it no longer knows, is a peer whose delta
 *      cannot be trusted to continue anything;
 *   2. a delta is applied ONLY on top of a cache this reader built — never on top of nothing;
 *   3. append-only elements are capped, because a conversation that only ever grows is a memory leak with a nice name.
 *
 * Nothing in here knows about HTTP: `getJson` is injected, so the whole reader is testable against a synthetic door.
 */

/** The entries a reader needs by name. A name that is never requested is a fact that can never reach the Menu. */
export const READER_NAMES = ['id', 'doors', 'cycle', 'upkeep', 'services', 'scheduler', 'standby', 'echidna', 'miner', 'unusual', 'personality', 'gpus'];

/**
 * Apply one delta shape onto the previous content. Elements the source serves as deltas arrive as the part past our
 * mark: an array continues the array we hold, an object merges key by key, anything else is simply the new value.
 * Arrays are capped from the head — the tail is the news, and a reader that keeps every word ever spoken is a leak.
 */
export function mergeDelta(prev, delta, cap = 500) {
  const out = { ...(prev && typeof prev === 'object' ? prev : {}) };
  if (!delta || typeof delta !== 'object') return out;
  for (const [key, value] of Object.entries(delta)) {
    const held = out[key];
    if (Array.isArray(held) && Array.isArray(value)) {
      const joined = held.concat(value);
      out[key] = joined.length > cap ? joined.slice(joined.length - cap) : joined;
    } else if (held && typeof held === 'object' && !Array.isArray(held) && value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = { ...held, ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Build a reader over one transport. `getJson(url, timeoutMs?) -> {ok, status, body}`.
 * The marks and the cache are per reader, so two readers never explain each other's deltas.
 */
export function createReader({ getJson, names = READER_NAMES, cap = 500 } = {}) {
  if (typeof getJson !== 'function') throw new Error('createReader needs getJson');
  /** `${url}|${entryName}` -> the marks the peer last handed back. */
  const marks = new Map();
  /** `${url}|${entryName}` -> the full content those marks describe. */
  const seen = new Map();

  const keyOf = (url, name) => `${url}|${name}`;

  /** Pull one entry, carrying our mark. Answers the transport's answer, with `content` already assembled. */
  async function pullEntry(url, name) {
    const key = keyOf(url, name);
    const held = marks.get(key);
    const ask = `name=${encodeURIComponent(name)}` + (held && Object.keys(held).length ? `&marks=${encodeURIComponent(JSON.stringify(held))}` : '');
    const answer = await getJson(`${url}/api/state/pull?${ask}`);
    if (!answer || !answer.ok || !answer.body) return answer;
    const body = answer.body;

    if (body.marks && typeof body.marks === 'object' && Object.keys(body.marks).length) marks.set(key, body.marks);

    const content = body.content;
    if (body.full === false && content && typeof content === 'object') {
      const prev = seen.get(key);
      /* Rule 2: a delta with no cache behind it is not a delta this reader can apply. Hand back what the transport
         said, and let the next full answer heal it — inventing a base would be worse than a thin line on the screen. */
      if (prev && typeof prev === 'object') {
        const merged = mergeDelta(prev, content, cap);
        body.content = merged;
        seen.set(key, merged);
        body.delta = true;
      }
      return answer;
    }

    /* Rule 1: a full answer is the truth, and it replaces whatever we thought we knew. */
    if (content !== undefined && content !== null) seen.set(key, content);
    return answer;
  }

  /**
   * Pull one node's whole branch. Entries go out in parallel; a peer that cannot answer is `reachable: false` and
   * nothing else — the loop must never be stretched by the slowest box on the LAN.
   */
  async function pullNode(url, ref, timeoutMs) {
    const wanted = names.map((suffix) => `node.${ref}.${suffix}`);
    const answers = await Promise.all(wanted.map((name) => pullEntry(url, name, timeoutMs)));
    const entries = [];
    let reachable = false;
    answers.forEach((answer, i) => {
      // 404 means the node answered and does not publish that name: reachable, just empty
      if (answer && answer.status === 404) { reachable = true; return; }
      if (!answer || !answer.ok) return;
      reachable = true;
      const content = answer.body?.content;
      if (content !== undefined && content !== null) entries.push({ path: wanted[i], content });
    });
    return { reachable, entries };
  }

  /** What this reader holds for an entry — for a gate, or for a screen that wants to show the marks. */
  function held(url, name) {
    const key = keyOf(url, name);
    return { marks: marks.get(key) ?? null, hasCache: seen.has(key), bytes: seen.has(key) ? JSON.stringify(seen.get(key)).length : 0 };
  }

  /** Forget a peer: a node that left the LAN must not leave its marks to explain a stranger's deltas. */
  function forget(url) {
    for (const map of [marks, seen]) {
      for (const key of Array.from(map.keys())) if (key.startsWith(`${url}|`)) map.delete(key);
    }
  }

  return { pullEntry, pullNode, held, forget };
}

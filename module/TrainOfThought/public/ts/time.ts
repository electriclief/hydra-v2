/**
 * One time shape for the whole store.
 *
 * Nodes filed by older sessions carry `touched`/`created`/`trail[].at` as ISO STRINGS; everything since carries
 * epoch ms. `b.touched - a.touched` across the two shapes is NaN, and a comparator that returns NaN does not sort —
 * it silently leaves the file order in place. Measured 2026-12-04: the brief's head was a node last touched at 20:38
 * while the node being served (touched 22:22) sat at position 35, so "proceed with the next entry" opened the wrong
 * train and the ordering looked fine to every reader.
 *
 * This lives in its own module because both the store and the DAG need it, and the store already imports the DAG.
 */

/** Any of the shapes a timestamp has been stored in, as epoch milliseconds (0 when it cannot be read). */
export function toMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

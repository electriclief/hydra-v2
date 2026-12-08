/**
 * What a peer says it is doing, and what this resolver reports about it.
 *
 * NEITHER FUNCTION JUDGES. `standbyOf` trims the peer's own words to three facts a LAN row can show; `observationOf`
 * is the raw record this node publishes about a peer it just looked at — {ref, reachable, cycle, standby}. The
 * verdict (alive / stalled / gone) is a Phoenix cycle entry on the LAN book (`lan.ping.verdict`), because a
 * judgement is declared, scheduled, clickable and leaves a receipt — none of which is true of a loop inside a reader.
 */

/**
 * One peer's idle report, trimmed to the three facts a LAN row can show: what mode, what is it doing, and how
 * old the sentence is. Never computed from anything but the peer's own words - a node that publishes nothing
 * gets `null`, which every reader renders as "no report".
 */
export function standbyOf(raw, at = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const miner = raw.miner === true;
  const ai = typeof raw.ai === 'string' ? raw.ai : '';
  const mode = raw.mode === 'ai' || raw.mode === 'mining' || raw.mode === 'idle' ? raw.mode : ai ? 'ai' : miner ? 'mining' : 'idle';
  const reportedAt = typeof raw.at === 'string' ? Date.parse(raw.at) : NaN;
  const ageS = Number.isFinite(reportedAt) ? Math.max(0, Math.round((at - reportedAt) / 1000)) : null;
  const poll = typeof raw.poll === 'number' ? raw.poll : null;
  return {
    mode,
    ai: ai || null,
    miner,
    at: typeof raw.at === 'string' ? raw.at : null,
    ageS,
    // stale once the owner has missed three of its own polls - the same rule Mirror applies, so two screens
    // can never disagree about whether a report is current
    stale: ageS != null && poll != null ? ageS > poll * 3 : ageS != null ? ageS > 60 : false,
  };
}

/**
 * The raw observation this resolver registers under `node.<observer>.observed.<peer>`.
 *
 * It carries WHAT WAS MEASURED and no opinion: no verdict, no miss count, no reason. Those are the judge's words,
 * and a second copy of them here is the two-sources-of-truth failure the module sweep exists to remove.
 */
export function observationOf(record, at = Date.now()) {
  return {
    ref: String(record.ref),
    reachable: record.reachable === true,
    cycle: typeof record.cycle === 'number' ? record.cycle : null,
    standby: record.standby ?? null,
    at,
    seenAt: new Date(at).toISOString(),
  };
}

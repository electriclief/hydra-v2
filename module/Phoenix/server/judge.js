/**
 * judge.js — THE DECISION, OUTSIDE EVERY MODULE.
 *
 * Mirror is a reader: it says what it measured — {ref, reachable, cycle} — and nothing more. StateResolver is a
 * resolver: it reports the same facts at the node tier. Neither of them is allowed to have an opinion any more,
 * because in Hydra a judgement is a Phoenix cycle entry: it is declared, it is scheduled, it is clickable, and it
 * leaves a receipt you can read. This file is that entry's brain.
 *
 * WHY SECONDS AND NOT TICKS
 * The old rule lived in Mirror/src/verdict.js as "stalled after 3 ticks, gone after 12". Three ticks meant 15 s only
 * because Mirror happened to poll every 5 s — change the cadence and the sentence "this node is stalled" silently
 * changes meaning while the code still reads correct. Here the thresholds are seconds; the poll rate is free.
 *
 * WHY THE MEMORY IS THE PREVIOUS RECEIPT
 * A judge that keeps its own store is a second source of truth coming back through the window. Phoenix already writes
 * one receipt per run, so `detail.verdicts` on the last receipt IS the state: restart the door and the judgement
 * resumes from what it last said, in the same file a person reads.
 *
 * WHAT IT IS NOT
 * It does not probe. It does not publish telemetry of its own beyond `lan.verdicts`. It cannot repair a peer — a node
 * that has gone away is a sentence for Echidna to say, not a command for Phoenix to run.
 */

export const RULE = 'cycle-advance';
export const RULES = ['cycle-advance', 'scheduler-active'];

export const DEFAULTS = {
  observe: 'http://127.0.0.1:8137/api/observe',
  publish: 'http://127.0.0.1:8148/api/state/register',
  stalledAfterS: 15,
  goneAfterS: 60,
  timeoutMs: 4000,
};

const iso = (ms) => new Date(ms).toISOString();
const stamp = (value) => {
  const n = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * The rule, pure. Given today's measurements and yesterday's verdicts, say what each peer IS.
 *
 *   alive   — the counter advanced since the last look, or a witness that is not a cycle (miner api, ssh shim) answered
 *   stalled — it answers, but the counter has not moved within `stalledAfterS`
 *   gone    — it stopped answering for at least `goneAfterS` (silence is the only proof of absence)
 *
 * A peer that has never answered is `stalled`, never `gone`: "I have not seen it" and "it has been dead for a minute"
 * are different sentences and only one of them is earned on the first beat.
 */
export function judgeCycleAdvance({ peers, prev = {}, nowMs = Date.now(), stalledAfterS = DEFAULTS.stalledAfterS, goneAfterS = DEFAULTS.goneAfterS }) {
  const stalledMs = Math.max(0, Number(stalledAfterS) || DEFAULTS.stalledAfterS) * 1000;
  const goneMs = Math.max(stalledMs, (Number(goneAfterS) || DEFAULTS.goneAfterS) * 1000);
  const byRef = {};
  const changed = [];
  const appeared = [];
  const counts = { nodes: 0, alive: 0, stalled: 0, gone: 0 };

  for (const peer of Array.isArray(peers) ? peers : []) {
    const ref = String(peer?.ref || '').toLowerCase();
    if (!ref) continue;
    const before = prev && typeof prev[ref] === 'object' ? prev[ref] : null;
    const reachable = peer.reachable === true;
    const cycle = typeof peer.cycle === 'number' ? peer.cycle : null;
    const witness = peer.witness ? String(peer.witness) : null;

    let lastAdvance = before ? stamp(before.lastAdvance) : null;
    const lastSeen = reachable ? nowMs : (before ? stamp(before.lastSeen) : null);
    // When did the watching start? Needed for the two cases with no advance to anchor on: a peer that has never
    // answered, and a peer that answers but has never published a cycle. Without it those two read "stalled" for ever,
    // which is the one sentence this entry exists to stop saying.
    const firstSeen = before && before.firstSeen ? stamp(before.firstSeen) : nowMs;

    let verdict = null;
    let reason = null;
    let misses = 0;

    if (reachable && witness && cycle === null) {
      // A witness that is not a cycle: the miner's own API answered, or an ssh shim measured the box. That is a
      // measurement of a machine that is here, so calling it stalled for having no counter would be a lie about
      // a box that is demonstrably working.
      verdict = 'alive';
      reason = `witness: ${witness}`;
      misses = 0;
    } else if (reachable && cycle !== null && (!before || before.cycle === null || cycle > before.cycle)) {
      verdict = 'alive';
      reason = !before || before.cycle === null ? 'first sight' : `advanced ${before.cycle} -> ${cycle}`;
      lastAdvance = nowMs;
      misses = 0;
    } else if (reachable && cycle !== null) {
      misses = Number(before?.misses || 0) + 1;
      reason = `counter static for ${misses} ${misses === 1 ? 'beat' : 'beats'}`;
    } else if (reachable) {
      misses = Number(before?.misses || 0) + 1;
      reason = 'answers, publishes no cycle';
    } else {
      misses = Number(before?.misses || 0) + 1;
      reason = 'no answer';
    }

    if (verdict === null) {
      if (!before && lastAdvance === null) {
        // FIRST SIGHT WITH NO PROOF YET. Saying "alive" would be charity; saying "gone" would be a claim about a peer
        // nobody has watched for a minute. Stalled is the only earned word, and it names which silence it is.
        verdict = 'stalled';
        reason = reachable ? 'answers, publishes no cycle' : 'never seen answering';
      } else {
        // How long has it been since this peer last PROVED it was working? A moving counter is the proof; failing that,
        // its last answer; failing that, the moment we started watching it. Never advancing and never answering are
        // different failures, and both must eventually reach 'gone' instead of saying 'stalled' for ever.
        const anchor = reachable && cycle === null ? firstSeen : (lastAdvance ?? lastSeen ?? firstSeen);
        const age = Math.max(0, nowMs - anchor);
        const ageS = Math.round(age / 1000);
        // A WORD FOR EACH FAILURE, and never the wrong one: 'gone' means it stopped ANSWERING (that is the only thing
        // silence can prove). A box that answers and does not advance is 'stalled' - a box with no State door is not
        // an absent box, and saying 'gone' about a machine that just replied is the same lie in the other direction.
        if (!reachable) verdict = age >= goneMs ? 'gone' : 'stalled';
        else if (age >= stalledMs || lastAdvance === null) verdict = 'stalled';
        else verdict = 'alive';
        if (!reachable) reason = `no answer for ${ageS}s`;
        else if (cycle === null) reason = `answers, publishes no cycle - ${ageS}s watched, never advanced`;
        else reason = `counter static ${ageS}s of ${Math.round(stalledMs / 1000)}s before stalled`;
      }
    }

    const since = before && before.verdict === verdict && before.since ? before.since : iso(nowMs);
    byRef[ref] = {
      verdict,
      cycle,
      misses,
      since,
      reason,
      reachable,
      lastAdvance: lastAdvance === null ? null : iso(lastAdvance),
      lastSeen: lastSeen === null ? null : iso(lastSeen),
      firstSeen: iso(firstSeen),
      ...(witness ? { witness } : {}),
      ...(peer.self === true ? { self: true } : {}),
    };
    counts.nodes += 1;
    counts[verdict] += 1;
    if (!before) appeared.push(ref);
    else if (before.verdict !== verdict) changed.push({ ref, from: before.verdict, to: verdict, reason });
  }

  const vanished = Object.keys(prev && typeof prev === 'object' ? prev : {}).filter((ref) => !byRef[ref]);

  return { byRef, counts, changed, appeared, vanished };
}

/**
 * One run of the cycle entry: measure (through Mirror's raw endpoint), judge, publish, and — only when a verdict
 * MOVES — say so once. The tell is deduped per ref+verdict by TellMom, so "robert is gone" cannot page every 15 s.
 *
 * Returns the shape Phoenix expects from an action: { outcome, detail } or { outcome, error, detail }.
 */
export async function runJudge(entry, prevReceipt, deps = {}) {
  const judge = entry?.action?.judge || {};
  if (String(judge.rule || 'cycle-advance') === 'scheduler-active') return runSchedulerStatus(entry, prevReceipt, deps);
  const observe = judge.observe || deps.observe || DEFAULTS.observe;
  const publish = judge.publish || deps.publish || DEFAULTS.publish;
  const stalledAfterS = judge.stalledAfterS ?? DEFAULTS.stalledAfterS;
  const goneAfterS = judge.goneAfterS ?? DEFAULTS.goneAfterS;
  const timeoutMs = Math.max(500, Number(judge.timeoutMs) || DEFAULTS.timeoutMs);
  const tell = typeof deps.tell === 'function' ? deps.tell : null;
  const nowMs = Number(deps.nowMs) || Date.now();

  let measured;
  try {
    const res = await fetch(observe, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { outcome: 'failed', detail: { observe, status: res.status }, error: `observe HTTP ${res.status}` };
    measured = await res.json();
  } catch (error) {
    return { outcome: 'failed', detail: { observe, timeoutMs }, error: `no answer from the ground truth: ${error.message}` };
  }

  // A reader that cannot read REFUSES. An empty peer list is not "no nodes on this LAN" — it is Mirror mid-restart or
  // a broken roster, and publishing nine verdicts of nothing would be the worse lie.
  const peers = Array.isArray(measured?.peers) ? measured.peers : null;
  if (!peers) return { outcome: 'failed', detail: { observe, answered: measured }, error: 'observe answered no peer list' };
  if (!peers.length) return { outcome: 'failed', detail: { observe, peers: 0 }, error: 'observe answered an empty peer list - refusing to judge nobody' };

  const prev = prevReceipt?.detail?.verdicts && typeof prevReceipt.detail.verdicts === 'object' ? prevReceipt.detail.verdicts : {};
  const judged = judgeCycleAdvance({ peers, prev, nowMs, stalledAfterS, goneAfterS });
  const at = iso(nowMs);

  const content = {
    at,
    source: 'Phoenix',
    owner: entry?.owner || 'Phoenix',
    entry: entry?.id || null,
    rule: RULE,
    stalledAfterS,
    goneAfterS,
    measuredAt: measured?.at ?? null,
    counts: judged.counts,
    byRef: judged.byRef,
  };

  let published = null;
  try {
    const res = await fetch(publish, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'lan.verdicts', content }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    published = res.status;
    if (!res.ok) {
      return {
        outcome: 'failed',
        detail: { observe, publish, published, counts: judged.counts, changed: judged.changed },
        error: `publish HTTP ${res.status}`,
      };
    }
  } catch (error) {
    return {
      outcome: 'failed',
      detail: { observe, publish, counts: judged.counts, changed: judged.changed },
      error: `publish unreachable: ${error.message}`,
    };
  }

  // ── the one sentence a person needs ───────────────────────────────────────────────────────────────────────────
  // Only a verdict that MOVED is news. A tell is fire-and-forget by design: a TellMom outage must not turn a good
  // judgement into a failed beat, so the publish above is the proof and this is only the narration.
  const tellOn = Array.isArray(judge.tellOn) ? judge.tellOn.map((v) => String(v).toLowerCase()) : [];
  let told = null;
  if (tell && tellOn.length && judged.changed.length) {
    const worth = judged.changed.filter((c) => tellOn.includes(c.to));
    if (worth.length) {
      const lines = worth.map((c) => `${c.ref}: ${c.from || 'unknown'} -> ${c.to} (${c.reason})`);
      try {
        const r = await tell({
          severity: worth.some((c) => c.to === 'gone') ? 'warn' : 'note',
          subject: `LAN ping: ${worth.length} ${worth.length === 1 ? 'node moved' : 'nodes moved'} - ${worth.map((c) => `${c.ref} ${c.to}`).join(', ')}`,
          body: lines.join('\n'),
          wants: 'a look at lan.verdicts on :8148',
          dedupeKey: `phoenix:${entry?.id || 'lan.ping.verdict'}:${worth.map((c) => `${c.ref}.${c.to}`).join('|')}`,
          by: entry?.owner || 'phoenix',
        });
        told = r ?? 'sent';
      } catch (error) {
        told = `not sent: ${error.message}`;
      }
    }
  }

  return {
    outcome: 'ok',
    detail: {
      observe,
      publish,
      published,
      at,
      rule: RULE,
      stalledAfterS,
      goneAfterS,
      counts: judged.counts,
      changed: judged.changed,
      appeared: judged.appeared,
      vanished: judged.vanished,
      told,
      // THE MEMORY: the next beat reads this off the last receipt. No store, no second truth.
      verdicts: judged.byRef,
    },
  };
}

/**
 * ── THE STATUS ROLLUP: "are all services running?" ───────────────────────────────────────────────────────────────
 *
 * The operator's model, and it already exists in State: every node has a running process, and the SCHEDULER is the one
 * that says which. If nothing is booked it runs the Idle process; if none exists the node sits idle. The Scheduler
 * posts "I'm running THIS thing" as `node.<ref>.active`, and THIS thing publishes its own object as
 * `node.<ref>.services.<name>` with its own status (`ready`). So the question a person asks the screen needs no new
 * probe — it is a LOOP over nodes reading two state entries each, joined to Mirror's assembled count.
 *
 * What the person sees, and all they asked for: ALL SERVICES RUNNING? yes / no, plus the rows that say no, plus what
 * each node is running (the GPU rule: one thing holds a card — `active` holds exactly one service by construction, so
 * a second holder would have to displace it; a node that reports more than one is not expressible here, which is a
 * gap in the Scheduler's publish, not a check this entry can fake).
 */
export async function runSchedulerStatus(entry, prevReceipt, deps = {}) {
  const judge = entry?.action?.judge || {};
  const lanUrl = judge.lan || deps.lan || 'http://127.0.0.1:8137/api/lan.json';
  const publish = judge.publish || deps.publish || DEFAULTS.publish;
  const tell = typeof deps.tell === 'function' ? deps.tell : null;
  const timeoutMs = Math.max(500, Number(judge.timeoutMs) || 1500);

  let lan;
  try {
    const res = await fetch(lanUrl, { signal: AbortSignal.timeout(Math.max(timeoutMs, 4000)) });
    if (!res.ok) return { outcome: 'failed', detail: { lan: lanUrl, status: res.status }, error: `lan.json HTTP ${res.status}` };
    lan = await res.json();
  } catch (error) {
    return { outcome: 'failed', detail: { lan: lanUrl }, error: `no LAN view: ${error.message}` };
  }
  const nodes = Array.isArray(lan?.nodes) ? lan.nodes : [];
  if (!nodes.length) return { outcome: 'failed', detail: { lan: lanUrl }, error: 'the LAN view lists no nodes - refusing to report a fleet of nobody' };

  const pull = async (base, name) => {
    try {
      const r = await fetch(`${base}/api/state/pull?name=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return null;
      const j = await r.json();
      return j && j.ok !== false && j.content !== undefined ? j.content : null;
    } catch { return null; }
  };

  const byRef = {};
  const faults = [];
  let answering = 0;

  await Promise.all(nodes.map(async (n) => {
    const ref = String(n.ref || '').toLowerCase();
    const self = ref === String(lan.self?.ref || '').toLowerCase();
    const base = self ? 'http://127.0.0.1:8127' : (n.ip ? `http://${n.ip}:8127` : null);
    const row = { ref: n.ref, reachable: n.verdict ? n.verdict === 'alive' : null, base, service: null, state: null, since: null, lease: null, pid: null, thing: null, idle: null, faults: [] };
    // every exit path commits the same way, or a row's faults exist in the detail and never reach the fleet count
    const commit = () => { byRef[ref] = row; for (const f of row.faults) faults.push({ ref: n.ref, ...f }); };

    if (!base) {
      row.faults.push({ kind: 'no-state-door', why: 'no state door - measured only through its miner' });
      commit();
      return;
    }

    const [active, idle, scheduler] = await Promise.all([
      pull(base, `node.${ref}.active`),
      pull(base, `node.${ref}.idle`),
      pull(base, `node.${ref}.scheduler`),
    ]);
    if (!active) {
      // A box with no Scheduler at all is a fact about that box (miner-only boxes), not a fault. A box whose Scheduler
      // is up but has published no active is a fault: it is the thing that is supposed to know.
      row.faults.push(scheduler
        ? { kind: 'scheduler-silent', why: `the Scheduler is up (${base}) but published no node.${ref}.active` }
        : { kind: 'no-scheduler', why: 'this box runs no Scheduler - nothing to report about its card' });
      commit();
      return;
    }
    answering += 1;

    row.service = active.service ?? null;
    row.state = active.state ?? null;
    row.since = active.since ?? null;
    row.lease = active.lease === true;
    row.pid = active.pid ?? null;
    row.idle = idle ? { idle: idle.idle === true, after: idle.after ?? null, queued: idle.queued ?? 0, running: idle.running ?? 0, label: idle.label ?? null } : null;

    // A node that stamps someone else's name is the failure this entry caught on the first read (robert published
    // ref:"123"). The path it was pulled from is the truth; the content's own ref is the claim, and a mismatch is news.
    if (active.ref && String(active.ref).toLowerCase() !== ref) {
      row.faults.push({ kind: 'wrong-name', why: `asked node.${ref}.active and the content says ref "${active.ref}"` });
    }
    // "I have a lease" with no pid is a scheduler talking about a process it did not start.
    if (row.lease && row.pid === null && row.state !== 'idle') {
      row.faults.push({ kind: 'lease-without-pid', why: `lease true, state "${row.state}", but no pid` });
    }

    if (row.service) {
      const thing = await pull(base, `node.${ref}.services.${row.service}`);
      if (!thing) {
        row.faults.push({ kind: 'active-not-declared', why: `active says "${row.service}" but the node publishes no node.${ref}.services.${row.service}` });
      } else {
        row.thing = { name: thing.name ?? row.service, ready: thing.ready ?? null, provider: thing.provider ?? null, what: thing.what ? String(thing.what).slice(0, 120) : null };
        if (row.thing.ready === false) row.faults.push({ kind: 'service-not-ready', why: `${row.service} reports ready:false` });
      }
    }

    for (const f of row.faults) faults.push({ ref: n.ref, ...f });
    byRef[ref] = row;
  }));
  const services = Number(lan.counts?.services ?? 0);
  const ready = Number(lan.counts?.ready ?? 0);
  // The person's question is about SERVICES, so only a service-level fault can turn the answer to "no". A box with no
  // Scheduler is not a service that is down; it is a box that does not run one, and it is named in the rows instead.
  const real = faults.filter((f) => !['no-scheduler', 'no-state-door'].includes(f.kind));
  const allRunning = services > 0 && ready === services && !real.some((f) => ['service-not-ready', 'active-not-declared'].includes(f.kind));
  const at = new Date().toISOString();

  // ── ALARMS: raised, routed to the owning node, recorded either way, escalated only if the node cannot handle it ──
  // The channel names are ours to make up (6f458e35: "you can make up whatever channel makes sense"): `lan.errors` on
  // this tier, `node.<ref>.errors` on the node's own. State is written whether or not anybody is told - the alarm
  // object is the record, Tell Mom is only the noise.
  const ALARM_KINDS = ['wrong-name', 'scheduler-silent', 'service-not-ready', 'active-not-declared', 'lease-without-pid'];
  const lanBase = publish.replace(/\/api\/state\/register\/?$/, '');
  const prior = await pull(lanBase, 'lan.errors');
  const priorById = (prior && prior.byId) || {};
  const alarms = real.filter((f) => ALARM_KINDS.includes(f.kind)).map((f) => {
    const id = `${String(f.ref).toLowerCase()}:${f.kind}`;
    const before = priorById[id];
    return {
      id,
      ref: f.ref,
      kind: f.kind,
      why: f.why,
      first: before?.first ?? at,
      last: at,
      seen: before && before.state !== 'resolved' ? Number(before.seen || 1) + 1 : 1,
      state: 'open',
    };
  });
  const stillOpen = new Set(alarms.map((a) => a.id));
  const resolvedNow = Object.entries(priorById)
    .filter(([id, a]) => a && a.state !== 'resolved' && !stillOpen.has(id))
    .map(([id, a]) => ({ ...a, state: 'resolved', resolvedAt: at }));
  const alarmBook = {
    ...priorById,
    ...Object.fromEntries(alarms.map((a) => [a.id, a])),
    ...Object.fromEntries(resolvedNow.map((a) => [a.id, a])),
  };

  await fetch(`${lanBase}/api/state/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'lan.errors',
      content: { at, owner: entry?.owner || 'Phoenix', open: alarms.length, resolved: resolvedNow.length, byId: alarmBook },
    }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);

  // ROUTE: the node is told first, in its own State, because its own cycle is the thing allowed to repair it. A peer is
  // never repaired from this tier - the same law as a judge that cannot repair a peer.
  const routed = {};
  const escalations = [];
  await Promise.all(alarms.map(async (a) => {
    const row = byRef[String(a.ref).toLowerCase()];
    const base = row?.base;
    let handed = false;
    if (base) {
      try {
        const r = await fetch(`${base}/api/state/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: `node.${String(a.ref).toLowerCase()}.errors`,
            content: { at, owner: entry?.owner || 'Phoenix', from: 'lan', open: 1, byId: { [a.id]: a } },
          }),
          signal: AbortSignal.timeout(2500),
        });
        handed = r.ok;
      } catch { handed = false; }
    }
    routed[a.id] = handed;
    // ESCALATE: Echidna is the second resolver. A fault the node could not even be handed, or one that has survived a
    // whole beat on its own, is hers - and Tell Mom is the one declared way to reach her from here.
    if (tell && (!handed || a.seen >= 2)) escalations.push(a);
  }));

  let told = null;
  if (tell && escalations.length) {
    const lines = escalations.map((a) => `${a.ref} · ${a.kind} · ${a.why}`);
    try {
      told = await tell({
        severity: 'warn',
        subject: `[Phoenix Cycle - Lan] ${escalations.length} alarm(s): ${escalations.map((a) => `${a.ref} ${a.kind}`).join(', ')}`,
        body: `${lines.join('\n')}\n\nlan.errors on ${lanBase} has the objects; open: ${alarms.length}, resolved this beat: ${resolvedNow.length}`,
        wants: 'Echidna: resolve or edit the entry that raised it',
        dedupeKey: `phoenix:lan.status:${escalations.map((a) => a.id).sort().join('|')}`,
        by: 'phoenix',   // a DECLARED sender in TellMom's policy; the entry id travels in the body
      });
    } catch (error) {
      told = `not sent: ${error.message}`;
    }
  }

  const content = {
    at,
    source: 'Phoenix',
    owner: entry?.owner || 'Phoenix',
    entry: entry?.id || null,
    rule: 'scheduler-active',
    measuredAt: lan.at ?? null,
    // the one line a person reads: are all services running? - and how much of the fleet actually said so
    answer: allRunning
      ? `yes - all ${services} services ready${answering < nodes.length ? ` · ${answering}/${nodes.length} nodes report a Scheduler` : ''}`
      : `no - ${Math.max(0, services - ready)} of ${services} services not ready${real.length ? `, ${real.length} fault(s)` : ''}`,
    fleet: { nodes: nodes.length, answering, services, ready, notReady: Math.max(0, services - ready), allRunning, faults: faults.length, serviceFaults: real.length },
    // the alarm book, so a screen can show "open" without reading two entries
    alarms: { open: alarms.length, resolvedThisBeat: resolvedNow.length, items: alarms.map((a) => ({ id: a.id, ref: a.ref, kind: a.kind, seen: a.seen })) },
    faults,
    byRef,
  };

  let published = null;
  try {
    const res = await fetch(publish, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'lan.status', content }),
      signal: AbortSignal.timeout(Math.max(timeoutMs, 4000)),
    });
    published = res.status;
    if (!res.ok) return { outcome: 'failed', detail: { lan: lanUrl, publish, published, fleet: content.fleet }, error: `publish HTTP ${res.status}` };
  } catch (error) {
    return { outcome: 'failed', detail: { lan: lanUrl, publish, fleet: content.fleet }, error: `publish unreachable: ${error.message}` };
  }

  return {
    outcome: 'ok',
    detail: {
      lan: lanUrl,
      publish,
      published,
      at,
      rule: 'scheduler-active',
      answer: content.answer,
      fleet: content.fleet,
      alarms: content.alarms,
      resolved: resolvedNow.map((a) => ({ id: a.id, ref: a.ref, kind: a.kind, resolvedAt: a.resolvedAt })),
      routed,
      told,
      faults,
      // the memory, same rule as the other judge: the receipt is the store
      status: byRef,
    },
  };
}

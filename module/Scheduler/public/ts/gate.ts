/**
 * @module gate
 * @description The Scheduler's admission check against the Services catalog: a definition that
 *              declares `dispatch: false` (or `kind: 'idle'`) is not a job. The door refuses it
 *              at submit with a sentence naming the fix instead of booking a job that can only
 *              fail in the runner.
 * @intent A booking is a request to spend the single slot on a task. A service that says it is
 *         not a task is refused where the ask arrives, and the message says what to do instead.
 */

// --- Interface Definitions ---

export interface Refusal {
  service: string;
  reason: string;
}

export interface CatalogAnswer {
  /** the catalog has a definition for the name */
  found: boolean;
  def: any | null;
  /** the catalog door did not answer at all — a different fact from "no such definition" */
  unreachable: boolean;
}

// --- Function Definitions ---

/** May the Scheduler book this definition as a job? Only a task service may. */
export function isDispatchable(def: any): boolean {
  if (!def || typeof def !== 'object') return false;
  if (def.dispatch === false) return false;
  if (String(def.kind ?? '') === 'idle') return false;
  return true;
}

/** The sentence a refusal carries, or null when the definition is a bookable task. */
export function refusalFor(service: string, def: any): string | null {
  if (isDispatchable(def)) return null;
  if (String(def?.kind ?? '') === 'idle') {
    return `"${service}" is the Idle Service (kind:idle), not a task — the standby guard owns when it runs, and `
      + 'the Scheduler never books it. Book a task service instead (for example llama-chat, speech-to-text, unlimited-svg).';
  }
  return `"${service}" declares dispatch:false — it is a configuration or standing service, not a task the Scheduler `
    + 'may book. Open its page in the Menu to run or configure it, or book a task service instead.';
}

export async function definitionOf(servicesUrl: string, name: string, timeoutMs = 2500): Promise<CatalogAnswer> {
  try {
    const r = await fetch(`${servicesUrl}/api/services/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 404) return { found: false, def: null, unreachable: false };
    if (!r.ok) return { found: false, def: null, unreachable: true };
    const j: any = await r.json();
    return { found: true, def: j?.definition ?? j?.service ?? j, unreachable: false };
  } catch {
    return { found: false, def: null, unreachable: true };
  }
}

/**
 * Check the service names a booking carries. A definition that is present and not dispatchable
 * refuses the booking; an unreachable catalog does NOT (fail open — the runner will name the
 * missing definition, and a door down is not a reason to stop recording asks).
 */
export async function gateServices(servicesUrl: string, names: string[]): Promise<{ refused: Refusal | null; unreachable: boolean }> {
  let unreachable = false;
  const seen = new Set<string>();
  for (const raw of names) {
    const name = String(raw ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const got = await definitionOf(servicesUrl, name);
    if (got.unreachable) {
      unreachable = true;
      continue;
    }
    if (!got.found) continue;
    const why = refusalFor(name, got.def);
    if (why) return { refused: { service: name, reason: why }, unreachable };
  }
  return { refused: null, unreachable };
}

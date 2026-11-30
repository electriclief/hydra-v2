/**
 * The wire, in one place: `getJson(url, timeoutMs?) -> {ok, status, body}`.
 *
 * Two decisions live here, and both of them are about a peer that lies.
 *
 * 1. **A hard timeout, raced against the fetch.** Aborting is a request, not a guarantee: a socket destroyed mid-flight
 *    can leave `fetch` pending forever, and one dead peer must never freeze the reader's whole refresh loop. So the
 *    timer resolves the race itself instead of waiting for the abort to be honoured.
 * 2. **A body that is not JSON is not a crash.** A captive portal, a proxy error page and a router's login screen all
 *    answer 200 with HTML; a reader that throws on that reports a healthy box as a code fault.
 */

export function makeGetJson(defaultTimeoutMs = 900) {
  return async function getJson(url, timeoutMs = defaultTimeoutMs) {
    const ctl = new AbortController();
    let timer = null;
    const hardStop = new Promise((resolve) => {
      timer = setTimeout(() => {
        ctl.abort();
        resolve({ ok: false, status: 0, error: 'timeout' });
      }, timeoutMs);
    });
    const work = (async () => {
      try {
        const res = await fetch(url, { signal: ctl.signal });
        const text = await res.text();
        if (!res.ok) return { ok: false, status: res.status };
        let body = null;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            return { ok: false, status: res.status, error: 'not_json' };
          }
        }
        return { ok: true, status: res.status, body };
      } catch (error) {
        return { ok: false, status: 0, error: error.name === 'AbortError' ? 'timeout' : String(error.message) };
      }
    })();
    try {
      return await Promise.race([work, hardStop]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/* mirror.js — the phone face of AgentBridge (:8155).
 *
 * The rule lives in the door, not here: nothing is published unless :8888 has a listener. This script only
 * shows what was already published:
 *
 *   road = agent     the bottom div IS the desk's terminal — live text while the turn writes, the finished
 *                    turn when it lands
 *   road = echidna   the same div carries what Echidna said about it, in her register
 *   Tier 3           her page lands at the top of the output pane as a card with the graphic slot
 *
 * The desk's session id is not needed: the door keys everything by its own short ref.
 */
(function () {
  'use strict';
  if (window.__mirror) return;
  window.__mirror = true;

  const BRIDGE = (location.protocol === 'https:' ? 'https://' : 'http://') + location.hostname + ':8155';
  const POLL_MS = 1500;

  const st = { live: null, pageAt: null, lastSig: '' };

  function style() {
    const css = document.createElement('style');
    css.textContent = `
      #mirror{border:1px solid var(--line);border-radius:10px;background:#0b0f10;margin:0 0 6px;
        font:11px/1.45 var(--mono);max-height:34vh;overflow:auto}
      #mirror .mh{display:flex;gap:8px;align-items:center;padding:5px 8px;border-bottom:1px solid var(--line);
        color:var(--muted);letter-spacing:.06em;font-size:9px;text-transform:uppercase;position:sticky;top:0;background:#0b0f10}
      #mirror .mh b{color:#b9d8cf;font-weight:700;text-transform:none;letter-spacing:0;font-size:11px}
      #mirror .mb{padding:7px 9px;white-space:pre-wrap;word-break:break-word;color:#cfe3dd}
      #mirror .mb.ech{color:#e6d9b4}
      #mirror .gate{color:#c2705a}
      #bpCard{border:1px solid var(--line);border-radius:10px;background:var(--panel);margin:8px 0 0;padding:0;overflow:hidden}
      #bpCard .bph{padding:7px 10px;border-bottom:1px solid var(--line);font:600 10px/1 var(--mono);
        letter-spacing:.08em;color:var(--muted);text-transform:uppercase;display:flex;justify-content:space-between}
      #bpCard .bpt{font:600 13px/1.35 var(--serif,Georgia,serif);color:#e8e2cf;padding:9px 10px 4px}
      #bpCard .bpl{padding:0 10px 10px;font:11px/1.5 var(--mono);color:#a8bdb7;white-space:pre-wrap}
      #bpCard .spark{height:54px;margin:0 10px 10px;border:1px solid var(--line);border-radius:6px;
        background:linear-gradient(135deg,#123133,#0f2426 55%,#20302c);position:relative;overflow:hidden}
      #bpCard .spark:after{content:'';position:absolute;inset:0;
        background:radial-gradient(60% 90% at 22% 30%,rgba(220,197,140,.5),transparent 60%),
                   radial-gradient(50% 80% at 78% 70%,rgba(85,121,112,.55),transparent 62%)}
    `;
    document.head.appendChild(css);
  }

  function road() {
    const b = document.querySelector('#road button.sel');
    return b ? b.dataset.r : 'agent';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  }

  function host() {
    /* the bottom div IS this terminal: the mirror sits at the top of the stdout region, above the conversation */
    let el = document.getElementById('mirror');
    if (el) return el;
    const stdout = document.getElementById('hermes') || document.querySelector('.stdout');
    if (!stdout) return null;
    el = document.createElement('div');
    el.id = 'mirror';
    stdout.insertBefore(el, stdout.firstChild);
    return el;
  }

  function paint() {
    const el = host();
    if (!el) return;
    const d = st.live;
    if (!d) return;
    const mode = road();
    const gated = !(d.gate && d.gate.listener);

    if (gated) {
      el.innerHTML = '<div class="mh"><b>mirror</b><span class="gate">gate closed — no listener on :8888</span></div>';
      return;
    }

    if (mode === 'echidna') {
      const t = (d.echidna && d.echidna.text) || '';
      const sig = 'e:' + t.length + ':' + (d.echidna && d.echidna.at);
      el.innerHTML = '<div class="mh"><b>echidna</b><span>' + (d.echidna && d.echidna.at ? 'spoken' : 'waiting') +
        '</span><span>' + (t.length) + ' chars</span></div>' +
        '<div class="mb ech">' + (t ? esc(t) : 'she has not answered yet — the next completed turn asks her') + '</div>';
      if (sig !== st.lastSig) { st.lastSig = sig; el.scrollTop = 0; }
      return;
    }

    const a = d.agent || {};
    const t = a.text || '';
    const sig = 'a:' + (a.short || '') + ':' + (a.seq || 0) + ':' + t.length + ':' + (a.at || '');
    el.innerHTML = '<div class="mh"><b>terminal</b><span>' + esc(a.short || 'no session') + '</span><span>seq ' +
      (a.seq || 0) + '</span><span>' + t.length + ' chars</span><span>' + (a.at ? esc(String(a.at).slice(11, 19)) : '') + '</span></div>' +
      '<div class="mb">' + (t ? esc(t) : 'nothing published yet — talk to the desk') + '</div>';
    if (sig !== st.lastSig) { st.lastSig = sig; el.scrollTop = el.scrollHeight; }
  }

  function paintPage() {
    const d = st.live;
    if (!d || !d.page || !d.page.title) return;
    if (d.page.at === st.pageAt) return;
    st.pageAt = d.page.at;
    const out = document.querySelector('#output');
    if (!out) return;
    let card = document.getElementById('bpCard');
    if (!card) {
      card = document.createElement('div');
      card.id = 'bpCard';
      const body = out.querySelector('#pageBody');
      if (body && body.parentNode === out) out.insertBefore(card, body.nextSibling); else out.appendChild(card);
    }
    card.innerHTML =
      '<div class="bph"><span>tier 3 · the page this turn made</span><span>' + esc(String(d.page.at).slice(11, 19)) + '</span></div>' +
      '<div class="bpt">' + esc(d.page.title) + '</div>' +
      '<div class="bpl">' + esc((d.page.lines || []).slice(1, 5).join('\n')) + '</div>' +
      '<div class="spark" title="graphic slot — the crest service fills this"></div>';
  }

  async function tick() {
    try {
      const r = await fetch(BRIDGE + '/api/live', { cache: 'no-store' });
      st.live = await r.json();
      paint();
      paintPage();
    } catch (e) {
      const el = document.getElementById('mirror');
      if (el) el.innerHTML = '<div class="mh"><b>mirror</b><span class="gate">AgentBridge :8155 is not answering</span></div>';
    } finally {
      setTimeout(tick, POLL_MS);
    }
  }

  style();
  document.addEventListener('toggle', () => setTimeout(paint, 0), true);
  host();  /* the slot exists before anything is published: an empty mirror says "nothing yet", not nothing at all */

  /* TIER 2 SPOKEN, from the bridge, not from the poll. The phone speaks the line Echidna actually said about the turn
     the moment the door publishes it — the same path 🔊 proves, so what is heard equals what is shown. The page's own
     display poll stays as the fallback for turns that arrived while the bridge was down. */
  let spokenAt = null;
  async function speakFromBridge(d) {
    const e = d && d.echidna;
    if (!e || !e.text || !e.at || e.at === spokenAt) return;
    spokenAt = e.at;
    if (typeof window.portalSpeak === 'function') {
      try { await window.portalSpeak(e.text, true); } catch {}
    }
  }
  const _paint = paint;
  paint = function () { _paint(); speakFromBridge(st.live); };
  setTimeout(tick, 400);
})();

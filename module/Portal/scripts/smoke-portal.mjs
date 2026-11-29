#!/usr/bin/env node
/**
 * Smoke test for the portal door — the four things a phone turn actually needs, in the order it needs them.
 *
 * Written because a chain rewrite silently deleted `speakable()` and the only symptom was the operator hearing
 * nothing: a ReferenceError inside /api/tts, three lines deep, in a process nobody watches. Every stage is checked
 * by behaviour here, so a missing function fails this script instead of failing him.
 *
 *   node scripts/smoke-portal.mjs [baseUrl]
 */
const BASE = (process.argv[2] || 'http://127.0.0.1:8888').replace(/\/$/, '');

const results = [];
function ok(name, pass, detail) { results.push({ name, pass, detail }); }

async function get(path) {
  const r = await fetch(BASE + path, { headers: { 'cache-control': 'no-store' } });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function post(path, body) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, type, body: type.startsWith('audio') ? Buffer.from(await r.arrayBuffer()) : await r.json().catch(() => null), headers: r.headers };
}

async function main() {
  // 1. the door is up and knows its session
  const h = await get('/health');
  ok('health', h.status === 200 && h.body && h.body.ok === true, `build ${h.body && h.body.build}, voice ${h.body && h.body.voice}`);

  // 2. the page is served, and it is the page with the personas in it
  const page = await fetch(BASE + '/?smoke=1');
  const html = await page.text();
  ok('page', page.status === 200 && html.includes('echidna') && html.includes('id="repeat"'),
    `${html.length} chars, personas ${/data-r="agent"/.test(html) && /data-r="echidna"/.test(html) ? 'present' : 'MISSING'}`);

  // 3. the chain: tier 2 from the answer, tier 3 from tier 2
  const c = await post('/api/condense', { text: 'The portal answers on two roads. The desk road writes into this conversation and waits its turn; the gateway road answers in about two seconds without touching the desk. Speech comes from the LAN door.' });
  const spokenWords = c.body && c.body.spoken ? String(c.body.spoken).split(/\s+/).length : 0;
  ok('condense', c.status === 200 && c.body.ok && spokenWords > 0 && spokenWords <= 40,
    `tier2 ${spokenWords}w, tier3 "${c.body && c.body.icon} ${c.body && c.body.bite}" (${(c.body && c.body.by) || '?'}, ${(c.body && c.body.ms) || '?'}ms)`);
  ok('condense chain', !!(c.body && c.body.chain && c.body.chain.tier2 >= 0 && c.body.chain.tier3 >= 0),
    c.body && c.body.chain ? `tier2 ${c.body.chain.tier2}ms + tier3 ${c.body.chain.tier3}ms` : 'no chain reported');

  // 4. the voice: dry run tells us the pronunciation path, then a real wav proves the render path
  const dry = await post('/api/tts', { text: 'Echidna can talk.', dry: true });
  ok('tts dry', dry.status === 200 && dry.body && /Eh-kid-nuh/.test(dry.body.said || ''), dry.body && dry.body.said);

  const wav = await post('/api/tts', { text: 'Echidna can talk.' });
  const isWav = wav.type.startsWith('audio') && wav.body && wav.body.length > 8000;
  ok('tts wav', wav.status === 200 && isWav,
    `${wav.body && wav.body.length} bytes, voice ${wav.headers.get('x-portal-voice')}, node ${wav.headers.get('x-portal-tts')}`);

  // 5. page 0 exists and carries a bite, because that is what the phone shows
  const pages = await get('/api/pages');
  const p0 = pages.body && pages.body.pages && pages.body.pages[0];
  ok('page 0', !!p0 && p0.kind === 'display', p0 ? `${p0.icon || '-'} ${p0.bite || (p0.lines || []).join(' / ').slice(0, 60)}` : 'no page 0');

  let bad = 0;
  for (const r of results) {
    if (!r.pass) bad++;
    console.log(`${r.pass ? 'ok  ' : 'FAIL'}  ${r.name.padEnd(16)} ${r.detail || ''}`);
  }
  console.log(bad ? `\n${bad} stage(s) failed` : '\nall stages pass');
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error('smoke crashed:', e.message); process.exit(2); });

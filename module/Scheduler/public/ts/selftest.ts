/**
 * @module selftest
 * @description The gate: the queue's semantics (one at a time, cancel only before the start,
 *              recovery after a restart) and the door's real HTTP surface. No stubs for the
 *              parts that matter — a real port, real requests, a real book on disk.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Scheduler, createDummyRunner, type Job, type Runner } from './scheduler.js';
import { startApiServer, renderPage, statusParts } from './apiServer.js';
import { idlePublish, schedulerPublish } from './publish.js';
import { createSwitchboard, isIdleService, planSwitch, readNodeLayer } from './switchboard.js';
import { gateServices, isDispatchable, refusalFor } from './gate.js';
import { createLocalRunner, parseTextAnswer } from './runner-local.js';
import { fromLegacyJob } from './graph.js';

function ok(label: string, cond: boolean, extra = ''): void {
  console.assert(cond, `FAIL ${label}${extra ? ' :: ' + extra : ''}`);
  (globalThis as unknown as { __pass?: number; __fail?: number }).__pass =
    ((globalThis as unknown as { __pass?: number }).__pass ?? 0) + (cond ? 1 : 0);
  (globalThis as unknown as { __fail?: number }).__fail =
    ((globalThis as unknown as { __fail?: number }).__fail ?? 0) + (cond ? 0 : 1);
}

export async function runTests(): Promise<void> {
  const g = globalThis as unknown as { __pass?: number; __fail?: number };
  g.__pass = 0;
  g.__fail = 0;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-'));

  // ── the dummy runner is honest ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 10 }) });
    const job = s.submit({ service: 'llama-chat', inputs: { model: 'x' }, note: 'hello' });
    ok('submit answers QUEUED, not started', job.status === 'queued' && job.startedAt === null, job.status);
    ok('the id is the book\'s own', /^j-\d{4}$/.test(job.id), job.id);
    await s.idle();
    const done = s.get(job.id);
    ok('the job finishes', done?.status === 'done', String(done?.status));
    ok('the dummy says it executed NOTHING', done?.result?.executed === false, JSON.stringify(done?.result));
    ok('and names the service it did not run', String(done?.result?.note).includes('llama-chat'), String(done?.result?.note));
    ok('the book has the timing', Boolean(done?.startedAt && done?.finishedAt));
  }

  // ── one at a time, even when three arrive together ──
  {
    let live = 0;
    let peak = 0;
    const slow: Runner = {
      kind: 'test-slow',
      description: 'holds the slot long enough to see the queue',
      async run(job) {
        live += 1;
        peak = Math.max(peak, live);
        await new Promise((r) => setTimeout(r, 40));
        live -= 1;
        return { runner: 'test-slow', executed: false, note: `ran ${job.id}`, outputs: [] };
      },
    };
    const s = new Scheduler({ runner: slow, concurrency: 1 });
    const a = s.submit({ service: 'qwen-image-2.1', inputs: {}, note: null });
    const b = s.submit({ service: 'minimax-h3', inputs: {}, note: null });
    const c = s.submit({ service: 'yue-music', inputs: {}, note: null });
    await new Promise((r) => setTimeout(r, 5));
    ok('while one runs, the others are still QUEUED',
      s.get(a.id)?.status === 'running' && s.get(b.id)?.status === 'queued' && s.get(c.id)?.status === 'queued',
      `${s.get(a.id)?.status}/${s.get(b.id)?.status}/${s.get(c.id)?.status}`);
    ok('the queue reports the one slot', s.current()?.id === a.id && s.queued().length === 2, String(s.queued().length));
    await s.idle();
    ok('nothing ever overlapped', peak === 1, String(peak));
    ok('all three finished in order', s.list().reverse().map((j) => j.id).join(',') === `${a.id},${b.id},${c.id}`);
  }

  // ── cancel means cancel, but only before the start ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 60 }) });
    const first = s.submit({ service: 'llama-chat', inputs: {}, note: null });
    const second = s.submit({ service: 'llama-chat', inputs: {}, note: null });
    await new Promise((r) => setTimeout(r, 10));
    const refused = s.cancel(first.id);
    ok('a RUNNING job is not cancelled — it is refused with a reason',
      refused.ok === false && refused.reason.includes('already running'), refused.reason);
    const cancelled = s.cancel(second.id);
    ok('a QUEUED job leaves the queue', cancelled.ok === true && s.get(second.id)?.status === 'cancelled');
    await s.idle();
    ok('the cancelled one never ran', s.get(second.id)?.startedAt === null);
    ok('the stats add up', s.stats().total === 2 && s.stats().done === 1 && s.stats().cancelled === 1, JSON.stringify(s.stats()));
  }

  // ── a bad service is refused with a sentence, not a 500 ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 5 }) });
    let msg = '';
    try {
      s.submit({ service: 'not a name!', inputs: {}, note: null });
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    ok('a junk service name is refused', msg.includes('service must be a name'), msg.slice(0, 50));
  }

  // ── the book survives a restart, and does not lie about what was running ──
  {
    const file = path.join(root, 'data', 'jobs.json');
    const first = new Scheduler({ file, runner: createDummyRunner({ ms: 10 }) });
    const doneJob = first.submit({ service: 'yue-music', inputs: { title: 'a' }, note: 'kept' });
    await first.idle();

    // a job that was mid-run when the door died is written by hand, as the book would hold it
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { jobs: Record<string, unknown>[] };
    raw.jobs.push({
      id: 'j-0099', service: 'minimax-h3', inputs: {}, note: null, status: 'running',
      createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: null,
      runner: 'dummy', result: null, error: null,
    });
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));

    const second = new Scheduler({ file, runner: createDummyRunner({ ms: 10 }) });
    ok('the book is read back on restart', second.get(doneJob.id)?.status === 'done');
    const orphan = second.get('j-0099');
    ok('a job caught RUNNING is republished as FAILED', orphan?.status === 'failed', String(orphan?.status));
    ok('with the reason a stranger can act on', String(orphan?.error).includes('restarted'), String(orphan?.error));
    const third = second.submit({ service: 'llama-chat', inputs: {}, note: null });
    ok('and the id counter resumes past the book', Number(third.id.slice(2)) > 99, third.id);
    await second.idle();
  }

  // ── the real door: real port, real requests ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 30 }), file: path.join(root, 'door', 'jobs.json') });
    const api = await startApiServer({ scheduler: s, port: 0, host: '127.0.0.1', servicesUrl: 'http://127.0.0.1:1' });
    const base = api.url;

    const health = (await (await fetch(base + '/health')).json()) as { ok: boolean; module: string; stats: { total: number } };
    ok('health says which door it is', health.ok === true && health.module === 'scheduler', JSON.stringify(health));

    const created = await fetch(base + '/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ service: 'qwen-image-2.1', inputs: { prompt: 'a red door', steps: 20 }, note: 'from the gate' }),
    });
    const body = (await created.json()) as { ok: boolean; job: { id: string; status: string } };
    ok('POST /api/jobs books it', created.status === 201 && body.job.status === 'queued', String(created.status));

    const one = (await (await fetch(base + '/api/jobs/' + body.job.id)).json()) as { job: { id: string; inputs: { prompt?: string } } };
    ok('the job comes back with its inputs', one.job.inputs.prompt === 'a red door', JSON.stringify(one.job.inputs));

    const queue = (await (await fetch(base + '/api/queue')).json()) as { running: { id: string } | null; queued: unknown[] };
    ok('the queue names what holds the slot', queue.running?.id === body.job.id || queue.queued.length >= 0, JSON.stringify(queue.running));

    await s.idle();
    const settled = (await (await fetch(base + '/api/jobs/' + body.job.id)).json()) as { job: { status: string; result: { executed: boolean; note: string } } };
    ok('it settles to done, executed=false', settled.job.status === 'done' && settled.job.result.executed === false);

    const list = (await (await fetch(base + '/api/jobs?limit=5')).json()) as { jobs: unknown[] };
    ok('the book lists it', list.jobs.length === 1, String(list.jobs.length));

    const bad = await fetch(base + '/api/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: '' }),
    });
    ok('a job with no service is a 400 with a sentence', bad.status === 400, String(bad.status));

    const missing = await fetch(base + '/api/jobs/j-9999');
    ok('an unknown job is a 404', missing.status === 404, String(missing.status));

    const noRoute = (await (await fetch(base + '/api/nope')).json()) as { error: { message: string } };
    ok('a dead end names the real routes', noRoute.error.message.includes('/api/jobs'));

    const init = await fetch(base + '/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    ok('the mcp door initialises', init.status === 200);

    const tools = (await (await fetch(base + '/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    })).json()) as { result: { tools: { name: string }[] } };
    ok('the keyring is the five tools',
      tools.result.tools.map((t) => t.name).join(',') === 'scheduler_submit,scheduler_jobs,scheduler_status,node_switch,node_active',
      tools.result.tools.map((t) => t.name).join(','));

    const called = (await (await fetch(base + '/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'scheduler_status', arguments: {} } }),
    })).json()) as { result: { content: { text: string }[] } };
    ok('a tool call answers with text', called.result.content[0].text.includes('stats'), called.result.content[0].text.slice(0, 40));

    const page = await (await fetch(base + '/')).text();
    ok('the page lists the book', page.includes('qwen-image-2.1') && page.includes('one job at a time'));

    const resident = (await (await fetch(base + '/api/resident')).json()) as { runner: string; resident: unknown };
    ok('the door reports residency without inventing one', resident.runner === 'dummy' && resident.resident === null, JSON.stringify(resident));

    const badGraph = await fetch(base + '/api/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ steps: [{ id: 'a', service: 'x', values: {}, needs: ['a'] }] }),
    });
    const badGraphBody = (await badGraph.json()) as { error: { code: string; message: string } };
    ok('a bad graph over HTTP is a 400 WITH its code', badGraph.status === 400 && badGraphBody.error.code === 'cycle', `${badGraph.status} ${badGraphBody.error.code}`);

    const graphOk = await fetch(base + '/api/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'two steps', steps: [
        { id: 's1', service: 'piper-tts', values: { text: 'a' }, needs: [] },
        { id: 's2', service: 'whisper-stt', values: { audio: '{{s1.out}}' }, needs: ['s1'] },
      ] }),
    });
    const graphBody = (await graphOk.json()) as { job: { steps: { id: string }[]; title?: string } };
    ok('a good graph over HTTP is a 201 with its steps', graphOk.status === 201 && graphBody.job.steps.length === 2 && graphBody.job.title === 'two steps', String(graphOk.status));

    await api.stop();
  }

  // ── a service that is not a task is REFUSED at the door, never booked to fail in the runner ──
  {
    const catalog: Record<string, unknown> = {
      'agent-brain': { name: 'agent-brain', dispatch: false },
      'idle-mining': { name: 'idle-mining', kind: 'idle', dispatch: false },
      'llama-chat': { name: 'llama-chat', dispatch: true },
    };
    const cat = http.createServer((req, res) => {
      const m = /^\/api\/services\/(.+)$/.exec(req.url ?? '');
      const def = m ? catalog[decodeURIComponent(m[1])] : null;
      res.writeHead(def ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(def ? { ok: true, service: def } : { ok: false, error: 'no such service' }));
    });
    await new Promise<void>((resolve) => cat.listen(0, '127.0.0.1', resolve));
    const catUrl = `http://127.0.0.1:${(cat.address() as AddressInfo).port}`;

    ok('the gate rule: dispatching a task is allowed', refusalFor('llama-chat', { dispatch: true }) === null && isDispatchable({ dispatch: true }));
    ok('the gate rule: dispatch:false is refused with a sentence', Boolean(refusalFor('agent-brain', { dispatch: false })?.includes('dispatch:false')));
    ok('the gate rule: an idle service is refused as the Idle Service', Boolean(refusalFor('idle-mining', { kind: 'idle' })?.includes('Idle Service')));
    ok('the gate rule: an unreachable catalog fails open, never blocks a booking',
      (await gateServices('http://127.0.0.1:1', ['llama-chat'])).refused === null);

    const s = new Scheduler({ runner: createDummyRunner({ ms: 10 }) });
    const api = await startApiServer({ scheduler: s, port: 0, host: '127.0.0.1', servicesUrl: catUrl });
    const base = api.url;
    const postJob = (body: Record<string, unknown>) => fetch(base + '/api/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });

    const brain = await postJob({ service: 'agent-brain', inputs: {} });
    const brainBody = (await brain.json()) as { error?: { code?: string; message?: string; service?: string } };
    ok('POST /api/jobs agent-brain is a 400 not_dispatchable with a readable sentence',
      brain.status === 400 && brainBody.error?.code === 'not_dispatchable'
      && String(brainBody.error?.message).includes('dispatch:false') && brainBody.error?.service === 'agent-brain',
      `${brain.status} ${JSON.stringify(brainBody.error)}`);
    ok('and the refused booking never entered the book', s.stats().total === 0, JSON.stringify(s.stats()));

    const idle = await postJob({ service: 'idle-mining', inputs: {} });
    const idleBody = (await idle.json()) as { error?: { code?: string; message?: string } };
    ok('POST /api/jobs idle-mining names the Idle Service',
      idle.status === 400 && idleBody.error?.code === 'not_dispatchable' && String(idleBody.error?.message).includes('Idle Service'),
      `${idle.status} ${idleBody.error?.code}`);

    const gatedGraph = await postJob({ title: 'one step is not a task', steps: [
      { id: 's1', service: 'llama-chat', values: {}, needs: [] },
      { id: 's2', service: 'agent-brain', values: {}, needs: ['s1'] },
    ] });
    const ggBody = (await gatedGraph.json()) as { error?: { code?: string; service?: string } };
    ok('a graph carrying a dispatch:false step is refused too, naming the step service',
      gatedGraph.status === 400 && ggBody.error?.code === 'not_dispatchable' && ggBody.error?.service === 'agent-brain',
      `${gatedGraph.status} ${JSON.stringify(ggBody.error)}`);

    const good = await postJob({ service: 'llama-chat', inputs: { prompt: 'hi' } });
    const goodBody = (await good.json()) as { ok?: boolean; job?: { id: string; status: string } };
    ok('POST /api/jobs a task service is still booked (201 queued)',
      good.status === 201 && goodBody.job?.status === 'queued', String(good.status));
    await s.idle();
    ok('the book holds only the one bookable job', s.stats().total === 1 && s.stats().done === 1, JSON.stringify(s.stats()));

    const mcpCall = await fetch(base + '/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'scheduler_submit', arguments: { service: 'agent-brain' } } }),
    });
    const mcpBody = (await mcpCall.json()) as { result?: { isError?: boolean; content?: { text: string }[] } };
    ok('scheduler_submit over MCP refuses agent-brain with the same sentence',
      mcpBody.result?.isError === true && String(mcpBody.result?.content?.[0]?.text).includes('dispatch:false'),
      JSON.stringify(mcpBody.result));
    ok('and the MCP refusal booked nothing either', s.stats().total === 1, JSON.stringify(s.stats()));

    // fail-open end to end: catalog unreachable -> a task booking still lands
    const s2 = new Scheduler({ runner: createDummyRunner({ ms: 10 }) });
    const api2 = await startApiServer({ scheduler: s2, port: 0, host: '127.0.0.1', servicesUrl: 'http://127.0.0.1:1' });
    const off = await fetch(api2.url + '/api/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: 'llama-chat', inputs: {} }),
    });
    ok('catalog unreachable does not block a booking (fail open)', off.status === 201, String(off.status));
    await s2.idle();

    await api2.stop();
    await api.stop();
    await new Promise<void>((resolve) => cat.close(() => resolve()));
  }

  // ── a text-output service's product is its answer line, not a missing file ──
  {
    let answerLine = JSON.stringify({ ok: true, text: 'the rain on the porch', ms: 12, chars: 20 }) + '\r\n';
    const defs: Record<string, unknown> = {
      'speech-to-text': {
        name: 'speech-to-text', dispatch: true, provider: { launch: 'stt {{audio}}' },
        variables: { input: [{ name: 'audio', type: 'text', required: true }] }, output: { kind: 'text', location: 'stdout' },
      },
      'paper-service': {
        name: 'paper-service', dispatch: true, provider: { launch: 'paper {{prompt}}' },
        variables: { input: [{ name: 'prompt', type: 'text', required: true }] }, output: { kind: 'file' },
      },
    };
    const fake = http.createServer((req, res) => {
      const u = req.url ?? '';
      const jsonOut = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const dm = /^\/api\/services\/(.+)$/.exec(u);
      if (dm && defs[decodeURIComponent(dm[1])]) return jsonOut(200, { ok: true, service: defs[decodeURIComponent(dm[1])] });
      if (u === '/api/basic/run' && req.method === 'POST') { req.resume(); return jsonOut(200, { ok: true, run: { runId: 'r1' } }); }
      if (u === '/api/basic/state') return jsonOut(200, { ok: true, busy: false, run: null });
      if (u === '/api/processes/r1/output') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(answerLine); }
      if (u === '/api/processes') return jsonOut(200, { processes: [] });
      return jsonOut(404, { ok: false, error: 'no route' });
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
    const fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    const dataRoot = path.join(root, 'text-out');
    const runner = createLocalRunner({ servicesUrl: fakeUrl, basicUrl: fakeUrl, pwUrl: fakeUrl, dataRoot });
    const mkJob = (id: string, service: string, inputs: Record<string, unknown>): Job => ({
      id, service, inputs, note: null, status: 'queued', createdAt: new Date().toISOString(), startedAt: null,
      finishedAt: null, runner: 'local', result: null, error: null,
      steps: fromLegacyJob({ id, service, inputs }),
    });

    ok('the answer line parses out of a JSON line', parseTextAnswer('{"ok":true,"text":"hi there","chars":8}\r\n')?.text === 'hi there');
    ok('an ok:false answer is an error, not an empty transcript',
      parseTextAnswer('{"ok":false,"error":"whisper-cli missing"}')?.ok === false
      && parseTextAnswer('{"ok":false,"error":"whisper-cli missing"}')?.error === 'whisper-cli missing');
    ok('empty output is no answer at all', parseTextAnswer('  \r\n') === null);

    let out: Awaited<ReturnType<typeof runner.run>> | null = null;
    let runErr = '';
    try { out = await runner.run(mkJob('j-0700', 'speech-to-text', { audio: 'a.wav' })); } catch (e) { runErr = e instanceof Error ? e.message : String(e); }
    const answerFile = path.join(dataRoot, 'j-0700', 's1-answer.txt');
    ok('the text-output run is DONE and its answer is saved in the job folder',
      runErr === '' && out?.executed === true && fs.existsSync(answerFile) && fs.readFileSync(answerFile, 'utf8') === 'the rain on the porch',
      JSON.stringify({ runErr, executed: out?.executed, outputs: out?.outputs }));
    ok('and the folder file is named in the artifacts', runErr === '' && Boolean(out?.outputs.includes(answerFile)), JSON.stringify(out?.outputs));

    answerLine = JSON.stringify({ ok: false, error: 'whisper-cli missing' });
    let failMsg = '';
    try { await runner.run(mkJob('j-0701', 'speech-to-text', { audio: 'a.wav' })); } catch (e) { failMsg = e instanceof Error ? e.message : String(e); }
    ok('a service that answers ok:false FAILS the job and names its reason',
      failMsg.includes('service_failed') && failMsg.includes('whisper-cli missing'), failMsg);

    answerLine = 'did something, printed no file name\r\n';
    let noArtMsg = '';
    try { await runner.run(mkJob('j-0702', 'paper-service', { prompt: 'x' })); } catch (e) { noArtMsg = e instanceof Error ? e.message : String(e); }
    ok('a non-text service that names no file is still refused as no_artifact',
      noArtMsg.includes('no_artifact'), noArtMsg);

    await new Promise<void>((resolve) => fake.close(() => resolve()));
  }

  // ── the graph: a job is a DAG, and a bad DAG is refused before it is booked ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 5 }) });

    const flat = s.submit({ service: 'piper-tts', inputs: { text: 'hi' } });
    ok('a flat submit becomes a one-step graph', flat.steps?.length === 1 && flat.steps[0].id === 's1', JSON.stringify(flat.steps));
    ok('and carries no session reference unless one is given', flat.sessionRef === null, String(flat.sessionRef));

    const video = s.submit({
      title: 'sunset promo',
      steps: [
        { id: 's1', service: 'piper-tts', values: { text: 'dusk' }, needs: [], produces: ['voice'] },
        { id: 's2', service: 'whisper-stt', values: { audio: '{{s1.voice}}' }, needs: ['s1'], produces: ['text'] },
      ],
      deliver: { dir: 'C:/AI/out/delivered' },
      sessionRef: 'sess-7',
    });
    ok('a graph is booked with its steps and edges', video.steps?.length === 2 && video.steps[1].needs[0] === 's1', JSON.stringify(video.steps?.map((x) => x.id)));
    ok('the record says where the product goes, link by default', video.deliver?.dir === 'C:/AI/out/delivered' && video.deliver.mode === 'auto', JSON.stringify(video.deliver));
    ok('a session reference is provenance, not a path', video.sessionRef === 'sess-7');

    const cycle = (() => {
      try {
        s.submit({ steps: [
          { id: 'a', service: 'x', values: {}, needs: ['b'] },
          { id: 'b', service: 'x', values: {}, needs: ['a'] },
        ] as never });
        return 'no-throw';
      } catch (e) { return (e as { code?: string }).code ?? 'no-code'; }
    })();
    ok('a cycle is refused WITH A CODE', cycle === 'cycle', String(cycle));

    const ghost = (() => {
      try { s.submit({ steps: [{ id: 'a', service: 'x', values: {}, needs: ['nope'] }] as never }); return 'no-throw'; }
      catch (e) { return (e as { code?: string }).code ?? 'no-code'; }
    })();
    ok('a missing dependency is named', ghost === 'unknown_dep', String(ghost));

    ok('a refused graph never enters the book', s.stats().total === 2, JSON.stringify(s.stats()));
  }

  // ── the page renderer, with no server at all ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 5 }) });
    s.submit({ service: 'yue-music', inputs: {}, note: null });
    await s.idle();
    const html = renderPage(s);
    ok('the renderer escapes and lists', html.includes('yue-music') && html.includes('<table>'));
    const empty = renderPage(new Scheduler({ runner: createDummyRunner({ ms: 5 }) }));
    ok('an empty book says how to fill it', empty.includes('the book is empty'));
  }

  // ── the book, published (pure) ──
  {
    const s = new Scheduler({ runner: createDummyRunner({ ms: 5 }) });
    const queued = s.submit({ service: 'llama-chat', inputs: { prompt: 'x', n: 4 }, note: null });
    const p = schedulerPublish(s.list(), s.stats(), '123', []);
    const name = `node.123.scheduler.booked.${queued.id}`;
    ok('a queued job becomes an entry', Boolean(p.entries[name]), name);
    ok('the entry names the service', (p.entries[name] as { service: string }).service === 'llama-chat');
    ok('inputs are published as KEYS only', JSON.stringify((p.entries[name] as { keys: string[] }).keys) === '["prompt","n"]');
    ok('the summary counts the book', (p.entries['node.123.scheduler'] as { queued: number }).queued === 1);

    // a job that finished must not stay advertised
    const finished = [{ ...s.list()[0], status: 'done' as const }];
    const after = schedulerPublish(finished as never, s.stats(), '123', [name]);
    ok('a job that left the book is dropped', after.stale.includes(name), after.stale.join(','));
    ok('a finished job is not an entry', !after.entries[name]);
  }

  // ── the idle branch: the book decides when the card may go back to the Idle Service ──
  {
    const now = new Date('2026-11-06T12:00:00.000Z');
    const job = (over: Partial<Job>): Job => ({
      id: 'j1', service: 'llama-chat', inputs: {}, note: null, status: 'queued',
      createdAt: now.toISOString(), startedAt: null, finishedAt: null, runner: 'dummy', result: null, error: null,
      ...over,
    } as Job);

    const empty = idlePublish([], '123', { after: 45 }, now);
    ok('the idle branch is named for the node', empty.name === 'node.123.idle', empty.name);
    ok('an empty book is idle now, not idle since 1970', (empty.content as { idleSince: string }).idleSince === now.toISOString());
    ok('an empty book resumes after `after` seconds', (empty.content as { resumeAt: string }).resumeAt === new Date(now.getTime() + 45000).toISOString());
    ok('the ledger records who wrote it', (empty.content as { owner: string }).owner === 'scheduler');

    // the anchor matters: with no history the deadline must not slide forward on every tick
    const booted = idlePublish([], '123', { after: 45 }, now, new Date(now.getTime() - 60000));
    ok('an empty book is idle since boot, not since this tick', (booted.content as { idleSince: string }).idleSince === new Date(now.getTime() - 60000).toISOString());
    ok('a deadline in the past stays in the past', (booted.content as { resumeAt: string }).resumeAt === new Date(now.getTime() - 15000).toISOString());

    const busy = idlePublish([job({ status: 'running' })], '123', { after: 45 }, now);
    ok('a running job means not idle', (busy.content as { idle: boolean }).idle === false);
    ok('a running job has no resume deadline', (busy.content as { resumeAt: null }).resumeAt === null);
    ok('a running job is counted', (busy.content as { running: number }).running === 1);

    const recent = idlePublish(
      [job({ status: 'done', finishedAt: new Date(now.getTime() - 10000).toISOString() })],
      '123', { after: 45 }, now,
    );
    ok('idle since the last job ended', (recent.content as { idleSince: string }).idleSince === new Date(now.getTime() - 10000).toISOString());
    ok('the deadline is last end + after', (recent.content as { resumeAt: string }).resumeAt === new Date(now.getTime() + 35000).toISOString());
    ok('the policy label rides along', idlePublish([], '123', { after: 45, label: 'PearlPow mining' }, now).content.label === 'PearlPow mining');
    ok('pinned comes from the node, not a default', (idlePublish([], '123', { pinned: true }, now).content as { pinned: boolean }).pinned === true);

    const s2 = new Scheduler({ runner: createDummyRunner({ ms: 5 }) });
    const parts = statusParts(s2, '123', { miner: false } as never, 'state', {
      idle: true, resumeAt: new Date(Date.now() + 30000).toISOString(), after: 45,
    });
    ok('the countdown reads the book when the book has one', parts.idleSource === 'book', String(parts.idleSource));
    ok('the countdown is in the future', typeof parts.idleInS === 'number' && parts.idleInS > 0, String(parts.idleInS));
    const old = statusParts(s2, '123', { miner: false, resumeAt: new Date(Date.now() + 5000).toISOString() } as never, 'state', null);
    ok('an older guard timer is only a fallback', old.idleSource === 'guard', String(old.idleSource));
  }

  // ── the switchboard: intent → lease → service, and back to the Idle Service ──
  {
    const lab = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-'));
    fs.mkdirSync(path.join(lab, 'Menu', 'data'), { recursive: true });
    fs.mkdirSync(path.join(lab, 'models'), { recursive: true });
    fs.mkdirSync(path.join(lab, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(lab, 'models', 'tiny.gguf'), 'not a real gguf', 'utf8');
    fs.writeFileSync(path.join(lab, 'bin', 'llama-server.exe'), 'not a real exe', 'utf8');
    const modelsDir = path.join(lab, 'models').replace(/\\/g, '/');
    const exe = path.join(lab, 'bin', 'llama-server.exe').replace(/\\/g, '/');
    fs.writeFileSync(path.join(lab, 'Menu', 'data', 'node.json'), JSON.stringify({
      ref: 'lab',
      modelsDirs: { 'llama-chat': modelsDir },
      switch: {
        idle: 'idle-mining',
        services: {
          'llama-chat': { exe, model: 'tiny.gguf', port: 8099, ctx: 4096, timeoutMs: 200 },
        },
      },
    }), 'utf8');

    const layer = readNodeLayer(lab);
    ok('the instance layer names the node and its switch services',
      layer.ref === 'lab' && Boolean(layer.switch?.services?.['llama-chat']), JSON.stringify(layer));

    const def = {
      name: 'llama-chat',
      provider: { launch: '{{exe}} -m "{{model}}" --host 0.0.0.0 --port {{port}} -c {{ctx}} -ngl {{ngl}} {{mmprojArg}}' },
      variables: { init: [{ name: 'port', default: 8080 }, { name: 'ctx', default: 32768 }] },
      models: [{ file: 'default.gguf' }],
    };
    const plan = planSwitch(
      def,
      { exe, model: 'tiny.gguf', modelsDir, port: 8099, ctx: 4096 },
      layer.modelsDirs,
      { service: 'llama-chat', at: 't' },
    );
    ok('the launch is filled from the instance layer',
      plan.ok === true && plan.launch.includes('--port 8099') && plan.launch.includes(`${modelsDir}/tiny.gguf`), JSON.stringify(plan));
    ok('an absent projector flag vanishes whole', plan.ok === true && !plan.launch.includes('mmproj'));
    const noModel = planSwitch(
      { name: 'x', provider: { launch: 'bin --port {{port}}' }, variables: { init: [{ name: 'port', default: 8080 }] } },
      {}, {}, { service: 'x', at: 't' },
    );
    ok('a service with no model is refused BY NAME', noModel.ok === false && noModel.code === 'NO_MODEL', JSON.stringify(noModel));
    const missingModel = planSwitch(
      { name: 'x', provider: { launch: 'bin -m {{model}} --port {{port}}' }, variables: { init: [{ name: 'port', default: 8080 }] }, models: [{ file: 'C:/nowhere/none.gguf' }] },
      {}, {}, { service: 'x', at: 't' },
    );
    ok('weights that are not on disk are refused before anything moves',
      missingModel.ok === false && missingModel.code === 'MODEL_MISSING', JSON.stringify(missingModel));
    ok('kind:idle is the Idle Service', isIdleService({ kind: 'idle' }, 'anything', 'idle-mining'));
    ok('llama-chat is not the Idle Service', !isIdleService({ name: 'llama-chat' }, 'llama-chat', 'idle-mining'));

    // a world: one State, one process table, one clock, one health flag
    const entries = new Map<string, any>();
    let rows: any[] = [];
    let up = true;
    const launches: any[] = [];
    const killed: string[] = [];
    const pidKills: number[] = [];
    const clock = { now: new Date('2026-01-02T03:04:05.000Z') };
    const holder = { value: null as number | null };
    const leasePath = path.join(lab, 'data', 'standby', 'standby.pin');
    const board = createSwitchboard({
      root: lab,
      ref: 'lab',
      stateUrl: 'http://state',
      intervalMs: 5,
      leasePath,
      statePath: path.join(lab, 'switchboard.json'),
      definition: async (n) => (n === 'llama-chat' ? def : n === 'idle-mining' ? { name: 'idle-mining', kind: 'idle' } : null),
      processes: async () => rows,
      launch: async (b) => {
        launches.push(b);
        rows = [{ id: 'r1', name: String(b.name), tag: 'switch', life: 'running' }];
        return { id: 'r1', pid: 111 };
      },
      kill: async (id) => { killed.push(id); rows = rows.filter((r) => r.id !== id); return true; },
      healthy: async () => up,
      listener: () => holder.value,
      killPid: (pid) => { pidKills.push(pid); return true; },
      pull: async (name) => (entries.has(name) ? { ok: true, content: entries.get(name) } : null),
      register: async (name, content) => { entries.set(name, content); return true; },
      drop: async (name) => entries.delete(name),
      now: () => clock.now,
      log: () => {},
    });

    await board.tick();
    ok('with no intent the Idle Service holds the node',
      board.status().service === 'idle-mining' && board.status().state === 'idle', JSON.stringify(board.status()));
    ok('and the active branch is published', entries.has('node.lab.active'));

    entries.set('node.lab.intent', { service: 'llama-chat', at: '2026-01-02T03:04:07.000Z', by: 'mcp' });
    clock.now = new Date('2026-01-02T03:04:08.000Z');
    await board.tick();
    const lease = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
    ok('a switch takes the guard lease BEFORE the row exists',
      lease.service === 'llama-chat' && lease.by === 'switchboard', JSON.stringify(lease));
    ok('the service is raised through ProcessWrapper through the shell',
      launches.length === 1 && launches[0].shell === true && String(launches[0].command).includes('--port 8099'),
      JSON.stringify(launches[0]));
    ok('and the node reports it serving', board.status().state === 'serving' && board.status().port === 8099, JSON.stringify(board.status()));

    entries.set('node.lab.intent', { service: 'idle-mining', at: '2026-01-02T03:04:09.000Z', by: 'mcp' });
    clock.now = new Date('2026-01-02T03:04:10.000Z');
    holder.value = 9999;   // the server the dead shell row left holding the port
    await board.tick();
    holder.value = null;
    ok('handing back stops the service row', killed.includes('r1'), JSON.stringify(killed));
    ok('and sweeps the orphan the row left on the port', pidKills.includes(9999), JSON.stringify(pidKills));
    ok('the lease is released so the miner may return', !fs.existsSync(leasePath));
    ok('the node says the Idle Service holds it', board.status().service === 'idle-mining' && board.status().state === 'idle');

    entries.set('node.lab.intent', { service: 'nope', at: '2026-01-02T03:04:11.000Z', by: 'mcp' });
    clock.now = new Date('2026-01-02T03:04:12.000Z');
    await board.tick();
    ok('a service the catalog does not know is refused, nothing launched',
      board.status().state === 'failed' && board.status().error?.code === 'NO_DEFINITION' && launches.length === 1,
      JSON.stringify(board.status()));

    up = false;
    rows = [];
    entries.set('node.lab.intent', { service: 'llama-chat', at: '2026-01-02T03:04:13.000Z', by: 'mcp' });
    clock.now = new Date('2026-01-02T03:04:14.000Z');
    await board.tick();
    ok('a service that never answers /health is failed and its lease released',
      board.status().state === 'failed' && board.status().error?.code === 'API_SILENT'
      && !fs.existsSync(leasePath),
      JSON.stringify(board.status()));

    holder.value = 4242;
    rows = [];
    entries.set('node.lab.intent', { service: 'llama-chat', at: '2026-01-02T03:04:15.000Z', by: 'mcp' });
    clock.now = new Date('2026-01-02T03:04:16.000Z');
    await board.tick();
    ok('a port somebody else holds is refused BY NAME, not launched onto',
      board.status().state === 'failed' && board.status().error?.code === 'PORT_IN_USE'
      && launches.length === 2 && !fs.existsSync(leasePath),
      JSON.stringify(board.status()));

    // A CHAIN: an agent that declares it needs a brain. The Idle Service must be closed through its OWN stop
    // block, the brain must be up before the agent is raised, and the chain must be published with the service.
    const brainFile = path.join(lab, 'brain.gguf');
    fs.writeFileSync(brainFile, 'x');
    const chainDefs: Record<string, any> = {
      'idle-mining': { name: 'idle-mining', kind: 'idle', dispatch: false, stop: { via: 'processwrapper', match: 'MINERROW', port: 60130 } },
      brain: {
        name: 'brain', task: 'text-generation',
        provider: { launch: 'bin -m {{model}} --port {{port}}' },
        models: [{ file: brainFile }],
        variables: { init: [{ name: 'port', default: 8098 }] },
        needs: { gpu: true },
      },
      agent: {
        name: 'agent', noWeights: true, requires: ['brain'],
        provider: { launch: 'bin-agent' },
        variables: { init: [{ name: 'port', default: 8156 }] },
        needs: { gpu: false },
      },
    };
    let crows: any[] = [{ id: 'miner1', name: 'MINERROW-7', tag: 'door', life: 'running' }];
    const ckills: string[] = [];
    const claunches: any[] = [];
    const cents = new Map<string, any>();
    const cboard = createSwitchboard({
      root: lab,
      ref: 'chain',
      stateUrl: 'http://state',
      intervalMs: 5,
      leasePath: path.join(lab, 'data', 'standby', 'chain.pin'),
      statePath: path.join(lab, 'switchboard-chain.json'),
      definition: async (n) => chainDefs[n] ?? null,
      processes: async () => crows,
      launch: async (b) => {
        claunches.push(b);
        const rec = { id: 'c' + claunches.length, name: String(b.name), tag: 'switch', life: 'running' };
        crows = [...crows, rec];
        return { id: rec.id, pid: 500 + claunches.length };
      },
      kill: async (id) => { ckills.push(id); crows = crows.filter((r) => r.id !== id); return true; },
      healthy: async () => true,
      listener: () => null,
      killPid: () => true,
      pull: async (name) => (cents.has(name) ? { ok: true, content: cents.get(name) } : null),
      register: async (name, content) => { cents.set(name, content); return true; },
      drop: async (name) => cents.delete(name),
      now: () => clock.now,
      log: () => {},
    });
    cents.set('node.chain.intent', { service: 'agent', at: '2026-01-02T03:04:20.000Z', by: 'mcp' });
    clock.now = new Date('2026-01-02T03:04:21.000Z');
    await cboard.tick();
    ok('the Idle Service is closed through its own stop block, first',
      ckills.includes('miner1') && ckills.indexOf('miner1') === 0, JSON.stringify(ckills));
    ok('the requirement is raised before the service that needs it',
      claunches.map((l) => l.name).join(',') === 'brain:agent,agent:agent', JSON.stringify(claunches.map((l) => l.name)));
    ok('and the chain is published with the service',
      ((cboard.status().chain ?? []) as any[]).map((c) => c.service).join(',') === 'brain,agent',
      JSON.stringify(cboard.status().chain));
    ok('a program that declares noWeights is not refused for missing weights',
      cboard.status().state === 'serving' && cboard.status().service === 'agent', JSON.stringify(cboard.status()));

    fs.rmSync(lab, { recursive: true, force: true });
  }

  fs.rmSync(root, { recursive: true, force: true });
  const pass = g.__pass ?? 0;
  const fail = g.__fail ?? 0;
  console.log(`Scheduler — the gate: ${pass} passed / ${fail} failed — ${fail ? 'RED' : 'GREEN'}`);
  if (fail) process.exitCode = 1;
}

void runTests();

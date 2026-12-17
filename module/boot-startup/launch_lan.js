/**
 * launch_lan — THE "AM I LAN NODE?" BOOT BLOCK. boot-startup injects this as Phoenix Cycle Boot entry boot.lan_node,
 * trigger {boot:true}, order 20, with the declared condition flag:
 *
 *     if: { manifest: 'node.json', field: 'lan', equals: true }
 *
 * The Phoenix engine tests that flag BEFORE the action. TRUE -> runs and raises the LAN rung through the Process
 * Manager: state-lan (State on the LAN tier) and phoenix-lan (Phoenix with --scope lan, its own book). FALSE or
 * unreadable -> a 'skipped' receipt showing the words "Am I LAN Node? FALSE", never a run.
 *
 * Runs inside the Phoenix engine's AsyncFunction: `require`, `fetch`, `log` are in scope.
 */
async function launch_lan(links, require) {
  const net = require('node:net');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tcpUp = (port, ms = 800) =>
    new Promise((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port });
      const done = (v) => { try { s.destroy(); } catch (e) { /* gone */ } resolve(v); };
      s.setTimeout(ms);
      s.once('connect', () => done(true));
      s.once('timeout', () => done(false));
      s.on('error', () => done(false));
    });
  const waitPort = async (port, label, ms = 45000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (await tcpUp(port)) return true;
      await sleep(200);
    }
    throw new Error(label + ' never bound :' + port + ' in ' + Math.round(ms / 1000) + ' s');
  };
  const post = async (url, body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { j = { text }; }
    if (!res.ok) throw new Error('POST ' + url + ' -> ' + res.status + ' ' + text.slice(0, 240));
    return j;
  };

  const ports = links.ports || {};
  const DATA = links.dataDir;
  const steps = [];

  const launch = async (moduleName, spec, portKey) => {
    const key = portKey || moduleName;
    const port = ports[key];
    const body = {
      name: spec.name || (moduleName.toLowerCase() + '-' + port),
      ...(port ? { module: key } : {}),
      command: spec.command || links.nodePath,
      args: spec.args,
      cwd: links.modules + '/' + moduleName,
      env: spec.env || {},
      tag: spec.tag || 'v21',
    };
    const j = await post(links.pmUrl + '/api/processes', body);
    return { id: (j.process && j.process.id) || null, pid: (j.process && j.process.pid) || null, duplicate: j.duplicate === true };
  };

  const run = async (id, port, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const s = { id, port: port == null ? null : port, ok: true, ms: Date.now() - t0, detail: detail || null };
      steps.push(s);
      log('step ' + steps.length + ': ' + id + (port ? ' :' + port : '') + ' ok (' + s.ms + ' ms)');
      return s;
    } catch (e) {
      const s = { id, port: port == null ? null : port, ok: false, ms: Date.now() - t0, error: String((e && e.message) || e) };
      steps.push(s);
      log('step ' + steps.length + ': ' + id + ' FAILED: ' + s.error);
      return s;
    }
  };

  // The LAN database door (hydra.db) is the Store raised by the init block; these are the two LAN-tier modules.
  await run('state-lan', ports['State@lan'], async () => {
    const r = await launch('State', {
      name: 'state-lan-' + ports['State@lan'],
      args: ['public/js/main.js', '--port', String(ports['State@lan']), '--host', '0.0.0.0'],
    }, 'State@lan');
    await waitPort(ports['State@lan'], 'State (LAN rung)');
    return r;
  });

  // The LAN state carries node.<ref> as a LINK that resolves (State nesting) to the node-level State: a display pulling
  // node.123.boot from the LAN state is answered by node State :8127 with the remainder (boot).
  await run('state-lan-node-link', ports['State@lan'], async () => {
    const ref = links.nodeRef || 'node';
    const j = await post(links.stateLanUrl + '/api/state/register', {
      name: 'node.' + ref,
      owner: 'boot-startup',
      takeover: true,
      content: {
        kind: 'link',
        to: links.stateUrl,
        at: new Date().toISOString(),
        note: 'this node resolves through State nesting to the node-level State',
      },
    });
    return j;
  });

  await run('phoenix-lan', ports['Phoenix@lan'], async () => {
    const d = DATA + '/phoenix-lan';
    try { require('node:fs').mkdirSync(d, { recursive: true }); } catch (e) { /* exists */ }
    const r = await launch('Phoenix', {
      name: 'phoenix-lan-' + ports['Phoenix@lan'],
      args: [
        'server/main.js', '--port', String(ports['Phoenix@lan']), '--host', '0.0.0.0',
        '--scope', 'lan', '--state', links.stateLanUrl, '--events', links.eventsUrl,
      ],
      env: { PHOENIX_DATA: d, PHOENIX_STATE: links.stateLanUrl, PHOENIX_EVENTS: links.eventsUrl },
    }, 'Phoenix@lan');
    await waitPort(ports['Phoenix@lan'], 'Phoenix (LAN cycle)');
    return r;
  });

  const failed = steps.filter((s) => !s.ok);
  return {
    ok: failed.length === 0,
    block: 'launch_lan',
    completed: steps.filter((s) => s.ok).length,
    total: steps.length,
    error: failed.length ? failed.map((s) => s.id + ': ' + s.error).join('; ') : null,
    steps,
  };
}

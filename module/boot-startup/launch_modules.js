/**
 * launch_modules — THE V2.1 BOOT BLOCK. boot-startup injects this function (plus one call carrying the links) as a
 * Phoenix Cycle Boot entry (id boot.launch_modules, trigger.boot, order 10). It is the launch table, now in Phoenix:
 * an ordered list of modules, each raised through the Process Manager, which issues the port for every new module and
 * remembers it in hydra.db. A failure is a step with ok:false; the block reports M of N and never throws past the end,
 * so every step gets its receipt.
 *
 * Runs inside the Phoenix engine's AsyncFunction: `require`, `fetch` and `log` are in scope (log is the engine's).
 */
async function launch_modules(links, require) {
  const net = require('node:net');
  const fs = require('node:fs');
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
  const NODE = links.nodePath;
  const steps = [];

  const launch = async (moduleName, spec, portKey) => {
    const key = portKey || moduleName;
    const port = ports[key];
    const body = {
      name: spec.name || (moduleName.toLowerCase() + '-' + port),
      // module -> PM issues/remembers the port (hydra.ports). No port (Electron_Wrapper): no module field.
      ...(port ? { module: key } : {}),
      command: spec.command || NODE,
      args: spec.args,
      cwd: links.modules + '/' + moduleName,
      env: spec.env || {},
      tag: spec.tag || 'v21',
      ...(spec.hideWindow === false ? { hideWindow: false } : {}),
    };
    const j = await post(links.pmUrl + '/api/processes', body);
    return {
      id: (j.process && j.process.id) || null,
      pid: (j.process && j.process.pid) || null,
      duplicate: j.duplicate === true,
    };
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

  // ORDER: Event_Handler (every clickable goes through it) -> ResourceManager -> Store (hydra.db, LAN + api) ->
  // Electron wrapper (no Main tab) -> State last, as the operator listed.
  await run('event-handler', ports.Event_Handler, async () => {
    const r = await launch('Event_Handler', {
      args: ['public/js/main.js', '--port', String(ports.Event_Handler), '--host', '0.0.0.0', '--log', DATA + '/events.log'],
    });
    await waitPort(ports.Event_Handler, 'Event_Handler');
    return r;
  });

  await run('resource-manager', ports.ResourceManager, async () => {
    const r = await launch('ResourceManager', {
      args: [
        'public/js/main.js', '--port', String(ports.ResourceManager), '--host', '0.0.0.0',
        '--data', DATA + '/resource-manager', '--node', links.nodeJson, '--state', links.stateUrl,
      ],
      env: { RM_NODE: links.nodeJson, RM_STATE: links.stateUrl },
    });
    await waitPort(ports.ResourceManager, 'ResourceManager');
    return r;
  });

  await run('store-hydra-db', ports.Store, async () => {
    const r = await launch('Store', {
      args: [
        'src/main.js', '--port', String(ports.Store), '--host', '0.0.0.0',
        '--db', links.hydraDb, '--node-json', links.nodeJson, '--state', links.stateUrl,
      ],
      env: { STORE_EVENTS: links.eventsUrl, STORE_NODE_JSON: links.nodeJson },
    });
    await waitPort(ports.Store, 'Store');
    return r;
  });

  await run('electron-wrapper', null, async () => {
    const r = await launch('Electron_Wrapper', {
      command: links.electron,
      args: [links.hostDir],
      name: 'electron-wrapper',
      tag: 'window',
      hideWindow: false,
      env: { HYDRA_V21_LINKS: links.linksFile, ELECTRON_ENABLE_LOGGING: '1' },
    });
    await sleep(1500);
    return r;
  });

  await run('state', ports.State, async () => {
    const r = await launch('State', {
      args: [
        'public/js/main.js', '--port', String(ports.State), '--host', '0.0.0.0',
        '--node', links.nodeJson, '--file', links.boardFile, '--replay',
      ],
    });
    await waitPort(ports.State, 'State');
    return r;
  });

  // "AM I LAN NODE TOO" (operator 2026-12-17): when the boot check answered yes, this node also carries the LAN rung:
  // the LAN state and the LAN Phoenix cycle. The LAN database door (hydra.db) is the Store launched above.
  if (links.lanNode) {
    await run('state-lan', ports['State@lan'], async () => {
      const r = await launch('State', {
        name: 'state-lan-' + ports['State@lan'],
        args: ['public/js/main.js', '--port', String(ports['State@lan']), '--host', '0.0.0.0'],
      }, 'State@lan');
      await waitPort(ports['State@lan'], 'State (LAN rung)');
      return r;
    });

    await run('phoenix-lan', ports['Phoenix@lan'], async () => {
      const d = DATA + '/phoenix-lan';
      try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* exists */ }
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
  }

  const failed = steps.filter((s) => !s.ok);
  return {
    ok: failed.length === 0,
    block: 'launch_modules',
    completed: steps.filter((s) => s.ok).length,
    total: steps.length,
    error: failed.length ? failed.map((s) => s.id + ': ' + s.error).join('; ') : null,
    steps,
  };
}

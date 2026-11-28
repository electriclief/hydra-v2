/**
 * The pane: LiteGraph draws what /api/map read.
 *
 * Deliberately dumb. Every fact on this canvas - which doors exist, which answer, which file names which port -
 * arrives as data from the door's own builder. The pane adds no knowledge of Hydra, only a layout, an inspector and
 * a filter. If the drawing disagrees with the shelf, the bug is in /api/map, not here.
 */
import { LGraph, LGraphCanvas, LGraphNode, LiteGraph } from './vendor/litegraph.es.js';

const $ = (sel) => document.querySelector(sel);
const canvasEl = $('#graph');
const panel = $('#panel');
const statsEl = $('#stats');
const layersEl = $('#layers');
const searchEl = $('#q');

const NODE_DEFAULT = { w: 240, h: 84 };

const state = {
  map: null,
  layers: { services: false, branches: false, peers: true, external: false },
  labels: true,
  q: '',
  selected: null,
  selectedId: null,
  fitted: false,
  polling: null,
};

/* ── colours ─────────────────────────────────────────────────────────────────────────────────────────────────── */

function statusColor(d) {
  if (d.layer === 'services') return d.up ? '#5ad2a0' : d.up === false ? '#d7a85a' : '#3c4f62';
  if (d.layer === 'branches') return d.up ? '#c8a24a' : '#54452a';
  if (d.layer === 'peers') return d.up ? '#5ad2a0' : '#8a4a50';
  if (d.layer === 'external') return d.up ? '#6aa9ff' : '#2f4457';
  if (d.port && d.up) return '#5ad2a0';
  if (d.port && !d.up) return '#e06c75';
  return '#33465a';
}

function bodyColor(d) {
  if (d.layer === 'services') return '#0b1420';
  if (d.layer === 'branches') return '#100e08';
  if (d.layer === 'peers') return '#0a1118';
  if (d.layer === 'external') return '#091019';
  return '#0d141c';
}

const EDGE_COLOR = {
  http: { live: 'rgba(90,210,160,0.38)', dead: 'rgba(224,108,117,0.34)' },
  service: { live: 'rgba(106,169,255,0.26)', dead: 'rgba(106,169,255,0.15)' },
  state: { live: 'rgba(200,162,74,0.24)', dead: 'rgba(200,162,74,0.13)' },
  peer: { live: 'rgba(120,145,165,0.28)', dead: 'rgba(138,74,80,0.28)' },
};

/* ── the graph ──────────────────────────────────────────────────────────────────────────────────────────────── */

// 0.17 exposes LiteGraph as a config OBJECT, not the 0.7 object with .configure() - assign fields.
LiteGraph.NODE_TITLE_HEIGHT = 26;
LiteGraph.NODE_TEXT_SIZE = 12;
LiteGraph.NODE_TITLE_COLOR = '#9fb0c2';
LiteGraph.NODE_SELECTED_TITLE_COLOR = '#e6eef7';
LiteGraph.NODE_TEXT_COLOR = '#cfd9e4';
LiteGraph.NODE_DEFAULT_COLOR = '#131c26';
LiteGraph.NODE_DEFAULT_BGCOLOR = '#0d141c';
LiteGraph.NODE_DEFAULT_BOXCOLOR = '#33465a';
LiteGraph.LINK_COLOR = '#2b3d4f';
LiteGraph.DEFAULT_SHADOW_COLOR = 'rgba(0,0,0,0.45)';
LiteGraph.ROUND_RADIUS = 9;
LiteGraph.CANVAS_GRID_SIZE = 20;
LiteGraph.DEFAULT_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

const graph = new LGraph();
const canvas = new LGraphCanvas(canvasEl, graph, {
  allow_searchbox: false,
  clear_background_color: '#070b10',
  render_canvas_border: false,
  render_shadows: false,
  render_connections_shadows: false,
  render_connections_border: false,
  links_render_mode: 1,
  show_info: false,
});
canvas.background_image = null;
canvas.show_info = false;
canvas.stats = null;
canvas.clear_background_color = null; // the onDrawBackground fill owns the sheet colour
canvas.render_canvas_border = false;
canvas.render_shadows = false;
canvas.render_connections_shadows = false;
canvas.render_connections_border = false;
LiteGraph.NODE_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
LiteGraph.NODE_SUBTEXT_SIZE = 11;

const nodeIndex = new Map();

function visible(d) {
  if (d.layer === 'doors') return true;
  if (d.layer === 'services') return state.layers.services;
  if (d.layer === 'branches') return state.layers.branches;
  if (d.layer === 'peers') return state.layers.peers;
  if (d.layer === 'external') return state.layers.external;
  return false;
}

function drawWrap(ctx, text, x, y, maxW, maxLines, lineH) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let line = '';
  const lines = [];
  for (const word of words) {
    const attempt = line ? `${line} ${word}` : word;
    if (ctx.measureText(attempt).width > maxW && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else {
      line = attempt;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.length) {
    let last = lines[maxLines - 1];
    while (last.length > 2 && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    if (ctx.measureText(`${last}…`).width <= maxW) lines[maxLines - 1] = `${last}…`;
  }
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineH));
  return lines.length;
}

class MapNode extends LGraphNode {
  static title_text_color = '#dce7f2';

  constructor(d) {
    super(d.title, 'hydra');
    this.data = d;
    this.size = [d.w || NODE_DEFAULT.w, d.h || NODE_DEFAULT.h];
    this.pos = [d.x, d.y];
    this.shape = LiteGraph.ROUND_SHAPE;
    this.color = d.layer === 'branches' ? '#171308' : d.layer === 'services' ? '#101c2b' : '#131c26';
    this.bgcolor = bodyColor(d);
    this.boxcolor = statusColor(d);
    this.title_text_color = '#e6eef7';
    this.movable = true;
    this.resizable = false;
    this.properties = {};
    this.flags = {};
  }

  onDrawForeground(ctx) {
    const d = this.data;
    const pad = 12;
    const w = this.size[0];

    // status dot + line
    const col = statusColor(d);
    ctx.beginPath();
    ctx.arc(pad + 2, 13, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();

    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = d.layer === 'doors' && d.port && !d.up ? '#e06c75' : '#7d8ea0';
    ctx.fillText(d.statusText || '', pad + 12, 16.5);

    if (d.self) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#5ad2a0';
      ctx.fillText('this door', w - pad, 16.5);
      ctx.textAlign = 'left';
    }

    // what
    const lines = Math.max(1, Math.floor((this.size[1] - 40) / 14));
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#8fa1b3';
    drawWrap(ctx, d.what, pad, 36, w - pad * 2, lines, 14);

    // a whisper of the edge count for nodes that are wired into a lot
    const inCount = d.__in || 0;
    const outCount = d.__out || 0;
    if (inCount + outCount > 0 && this.size[1] >= 80) {
      ctx.textAlign = 'right';
      ctx.font = '9.5px ui-monospace, Consolas, monospace';
      ctx.fillStyle = '#42566a';
      ctx.fillText(`${inCount}←  →${outCount}`, w - pad, this.size[1] - 8);
      ctx.textAlign = 'left';
    }
  }

  onDblClick(_e, _pos, _canvas) {
    const d = this.data;
    if (d.port) window.open(`http://${location.hostname}:${d.port}/`, '_blank', 'noopener');
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

canvas.onDrawBackground = (ctx) => {
  const map = state.map;
  if (!map) return;
  const scale = canvas.ds.scale;

  // Paint the viewport ourselves in GRAPH coordinates: LiteGraph hands visible_area in canvas pixels while the
  // context is already transformed, so filling by it leaves the sheet half-painted after a pan.
  const vw = canvasEl.clientWidth;
  const vh = canvasEl.clientHeight;
  ctx.fillStyle = '#070b10';
  ctx.fillRect(-canvas.ds.offset[0], -canvas.ds.offset[1], vw / scale, vh / scale);

  // the columns: a quiet frame, labels fixed to screen size
  const bandIds = new Set(['peers', 'services', 'external', 'branches']);
  for (const g of map.groups) {
    if (bandIds.has(g.id) && !state.layers[g.id]) continue;
    roundRect(ctx, g.x, g.y, g.w, g.h, 12);
    ctx.fillStyle = 'rgba(255,255,255,0.018)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,150,170,0.14)';
    ctx.lineWidth = 1 / scale;
    ctx.stroke();
    ctx.font = `600 ${10 / scale}px ui-monospace, Consolas, monospace`;
    ctx.fillStyle = 'rgba(146,171,192,0.85)';
    ctx.fillText(g.title.toUpperCase(), g.x + 2, g.y - 10);
  }

  // edges under the nodes
  const total = map.edges.filter((e) => nodeIndex.has(e.from) && nodeIndex.has(e.to)).length;
  for (const e of map.edges) {
    const a = nodeIndex.get(e.from);
    const b = nodeIndex.get(e.to);
    if (!a || !b) continue;
    const x1 = a.pos[0] + a.size[0];
    const y1 = a.pos[1] + a.size[1] / 2;
    const x2 = b.pos[0];
    const y2 = b.pos[1] + b.size[1] / 2;
    const bow = Math.max(40, Math.min(220, Math.abs(x2 - x1) * 0.45));
    const cp1 = [x1 + bow, y1];
    const cp2 = [x2 - bow, y2];

    const colour = (EDGE_COLOR[e.kind] || EDGE_COLOR.http)[e.live ? 'live' : 'dead'];
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.bezierCurveTo(cp1[0], cp1[1], cp2[0], cp2[1], x2, y2);
    ctx.strokeStyle = colour;
    ctx.lineWidth = (e.kind === 'http' ? 1.25 : 1) / scale;
    if (e.kind !== 'http') ctx.setLineDash([4 / scale, 4 / scale]);
    ctx.stroke();
    ctx.setLineDash([]);

    // arrow
    const dx = x2 - cp2[0];
    const dy = y2 - cp2[1];
    const len = Math.hypot(dx, dy) || 1;
    const size = 5 / scale;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - (dx / len) * size - (dy / len) * size * 0.55, y2 - (dy / len) * size + (dx / len) * size * 0.55);
    ctx.lineTo(x2 - (dx / len) * size + (dy / len) * size * 0.55, y2 - (dy / len) * size - (dx / len) * size * 0.55);
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();

    if (state.labels && total <= 70 && scale > 0.55 && e.kind === 'http' && e.label && e.label !== '/') {
      const mx = 0.125 * x1 + 0.375 * cp1[0] + 0.375 * cp2[0] + 0.125 * x2;
      const my = 0.125 * y1 + 0.375 * cp1[1] + 0.375 * cp2[1] + 0.125 * y2;
      ctx.font = `${9 / scale}px ui-monospace, Consolas, monospace`;
      ctx.fillStyle = e.live ? 'rgba(126,170,150,0.55)' : 'rgba(150,120,124,0.5)';
      ctx.fillText(e.label.length > 28 ? `${e.label.slice(0, 27)}…` : e.label, mx + 4, my - 4);
    }
  }
};

/* ── build / refresh ────────────────────────────────────────────────────────────────────────────────────────── */

function rebuildGraph() {
  const map = state.map;
  if (!map) return;
  const cache = new Map();
  for (const n of graph._nodes) cache.set(n.data.id, [n.pos[0], n.pos[1]]);

  // edge counts for the node's own footer
  const ins = new Map();
  const outs = new Map();
  for (const e of map.edges) {
    outs.set(e.from, (outs.get(e.from) || 0) + 1);
    ins.set(e.to, (ins.get(e.to) || 0) + 1);
  }
  for (const d of map.nodes) {
    d.__in = ins.get(d.id) || 0;
    d.__out = outs.get(d.id) || 0;
  }

  graph.clear();
  nodeIndex.clear();
  for (const d of map.nodes) {
    if (!visible(d)) continue;
    const node = new MapNode(d);
    const saved = cache.get(d.id);
    if (saved) node.pos = saved;
    graph.add(node);
    nodeIndex.set(d.id, node);
  }
  applyFilter(false);
  if (state.selectedId && nodeIndex.has(state.selectedId)) canvas.selectNode(nodeIndex.get(state.selectedId));
  canvas.setDirty(true, true);
}

function applyFilter(centre = false) {
  const q = state.q.trim().toLowerCase();
  let first = null;
  for (const n of graph._nodes) {
    const d = n.data;
    const hay = `${d.title} ${d.port || ''} ${d.path || ''} ${d.ip || ''} ${d.what || ''}`.toLowerCase();
    if (!q) {
      n.boxcolor = statusColor(d);
      n.bgcolor = bodyColor(d);
    } else if (hay.includes(q)) {
      n.boxcolor = '#eaf2f8';
      n.bgcolor = bodyColor(d);
      if (!first) first = n;
    } else {
      n.bgcolor = '#080d13';
      n.boxcolor = '#1d2935';
    }
  }
  canvas.setDirty(true, true);
  if (centre && first) focusNode(first);
}

function fitView(minScale = 0.3) {
  const nodes = graph._nodes;
  if (!nodes.length) return;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.pos[0]);
    minY = Math.min(minY, n.pos[1]);
    maxX = Math.max(maxX, n.pos[0] + n.size[0]);
    maxY = Math.max(maxY, n.pos[1] + n.size[1]);
  }
  const pad = 60;
  const vw = canvasEl.clientWidth;
  const vh = canvasEl.clientHeight;
  const w = maxX - minX + pad * 2;
  const h = maxY - minY + pad * 2;
  const natural = Math.min(vw / w, vh / h, 1.1);
  const scale = Math.max(minScale, natural);
  canvas.ds.scale = scale;
  if (natural < minScale) {
    // clamped: keep the top-left (the way in) in view rather than the empty middle of the whole sheet
    canvas.ds.offset = [24 / scale - minX + 20, 24 / scale - minY + 20];
  } else {
    canvas.ds.offset = [vw / (2 * scale) - (minX + maxX) / 2, vh / (2 * scale) - (minY + maxY) / 2];
  }
  canvas.setDirty(true, true);
}

/** Poll refresh: update in place when the visible set has not changed, so a drag is not interrupted every 8 s. */
function syncGraph() {
  const map = state.map;
  if (!map || !graph._nodes.length) { rebuildGraph(); return; }
  const want = map.nodes.filter(visible);
  const wantIds = new Set(want.map((n) => n.id));
  const structural = want.length !== graph._nodes.length
    || want.some((n) => !nodeIndex.has(n.id))
    || graph._nodes.some((n) => !wantIds.has(n.data.id));
  if (structural) { rebuildGraph(); return; }

  const ins = new Map();
  const outs = new Map();
  for (const e of map.edges) {
    outs.set(e.from, (outs.get(e.from) || 0) + 1);
    ins.set(e.to, (ins.get(e.to) || 0) + 1);
  }
  for (const d of want) {
    d.__in = ins.get(d.id) || 0;
    d.__out = outs.get(d.id) || 0;
    const node = nodeIndex.get(d.id);
    node.data = d;
    node.title = d.title;
  }
  applyFilter(false);
  canvas.setDirty(true, true);
}

/** The opening view: readable, not complete. Fit is one button away. */
function startView() {
  const scale = 0.85;
  canvas.ds.scale = scale;
  canvas.ds.offset = [24 / scale - 40, 24 / scale - 40];
  canvas.setDirty(true, true);
}

/* ── header ─────────────────────────────────────────────────────────────────────────────────────────────────── */

function chip(cls, value, label) {
  return `<span class="chip ${cls}"><b>${value}</b> ${label}</span>`;
}

function renderHeader() {
  const m = state.map;
  if (!m) return;
  const s = m.stats;
  const bits = [
    chip('good', s.up, 'up'),
    chip(s.down ? 'bad' : '', s.down, 'down'),
    chip('', s.declared, 'declared'),
    chip('', s.services, 'services'),
    chip('', s.branches, 'state'),
    chip('', `${s.peersAlive}/${s.peers}`, 'lan'),
    chip(s.answeringNotDeclared ? 'warn' : '', s.edges, 'edges'),
    chip('', s.calls, 'calls'),
    chip('', `${(s.buildMs / 1000).toFixed(1)}s`, 'build'),
  ];
  statsEl.innerHTML = bits.join('');
}

/* ── inspector ──────────────────────────────────────────────────────────────────────────────────────────────── */

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function relative(ms) {
  if (!ms) return '—';
  const s = Math.max(0, Math.round((Date.now() - Number(ms)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function nodeById(id) {
  return state.map && state.map.nodes.find((n) => n.id === id);
}

function edgeRows(list, dir) {
  if (!list.length) return '<div class="note">nothing in the source names this node in that direction</div>';
  return list
    .sort((a, b) => b.count - a.count)
    .map((e) => {
      const other = nodeById(dir === 'out' ? e.to : e.from);
      const title = other ? other.title : (dir === 'out' ? e.to : e.from);
      const port = other && other.port ? `:${other.port}` : '';
      const arrow = dir === 'out' ? '→' : '←';
      return `<div class="row click" data-jump="${esc(other ? other.id : '')}">
        <span class="t">${esc(title)} <span class="n">${esc(port)}</span></span>
        <span class="n">${arrow} ${e.count}× · ${esc(e.label || '/')}</span>
      </div>`;
    })
    .join('');
}

function renderInspector() {
  const d = state.selected;
  const m = state.map;
  if (!m) { panel.innerHTML = ''; return; }
  if (!d) { panel.innerHTML = overviewHtml(m); bindPanel(); return; }

  const out = m.edges.filter((e) => e.from === d.id);
  const inc = m.edges.filter((e) => e.to === d.id);
  const tags = (d.tags || []).map((t) => {
    const bad = /not|down|orphan|unknown/i.test(t);
    return `<span class="tag ${bad ? 'bad' : 'ok'}">${esc(t)}</span>`;
  }).join('');

  const facts = [];
  if (d.port) facts.push(['port', `:${d.port}`]);
  if (d.layer === 'doors') {
    facts.push(['declared', d.declared ? 'DOOR_TABLE' : 'no']);
    facts.push(['published', d.published ? `node.${m.ref}.doors` : 'no']);
    facts.push(['running', d.pid ? `pid ${d.pid}` : 'no process row']);
    if (d.since) facts.push(['since', relative(d.since)]);
    if (d.wiredAtBoot) facts.push(['boot', 'raised by the shell']);
  }
  if (d.ip) facts.push(['address', d.ip]);
  if (d.layer === 'services') {
    facts.push(['provider', d.provider || '—']);
    facts.push(['modes', (d.modes || []).join(', ') || '—']);
    facts.push(['karma', d.karma == null ? '—' : String(d.karma)]);
  }
  if (d.layer === 'branches') {
    facts.push(['path', d.path]);
    facts.push(['keys', (d.keys || []).join(', ') || '—']);
  }
  if (d.layer === 'peers' && d.doors) facts.push(['doors', `${d.doors.up}/${d.doors.count} answering`]);

  const statusCls = d.up ? 'up' : d.port ? 'down' : '';
  const kind = d.layer === 'doors' ? (d.kind === 'lib' ? 'library module' : 'door') : d.layer;

  panel.innerHTML = `
    <div class="kicker">${esc(kind)}${d.self ? ' · you are here' : ''}</div>
    <h2>${esc(d.title)}</h2>
    <div class="statusline ${statusCls}">${esc(d.statusText || '')}${d.latencyMs ? ` · answered in ${d.latencyMs} ms` : ''}</div>
    <p class="what">${esc(d.what || '')}</p>
    ${tags ? `<div class="tags">${tags}</div>` : ''}
    <dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="linkbox">
      ${d.port ? `<a href="http://${esc(location.hostname)}:${d.port}/" target="_blank" rel="noopener">open :${d.port} ↗</a>` : ''}
      ${d.layer === 'branches' ? `<a href="#" data-branch="${esc(d.path)}">read this branch</a>` : ''}
      ${d.layer === 'services' ? `<a href="http://${esc(location.hostname)}:8128/" target="_blank" rel="noopener">catalog ↗</a>` : ''}
    </div>
    <div id="branchout"></div>
    <div class="section">
      <div class="kicker">calls out · ${out.reduce((a, e) => a + e.count, 0)} refs in source</div>
      ${edgeRows(out, 'out')}
    </div>
    <div class="section">
      <div class="kicker">called by · ${inc.reduce((a, e) => a + e.count, 0)} refs in source</div>
      ${edgeRows(inc, 'in')}
    </div>
  `;
  bindPanel();
}

function overviewHtml(m) {
  const faults = m.nodes.filter((n) => n.layer === 'doors' && (n.tags || []).some((t) => /not|orphan|unknown/i.test(t)));
  const src = Object.entries(m.sources || {});
  return `
    <div class="kicker">reading the shelf</div>
    <h2>What is actually here</h2>
    <p class="what">Four sources are merged, and their disagreements are the interesting part: each module's
    <span style="font-family:var(--mono);color:#b9c8d6">join.json</span>, the shell's
    <span style="font-family:var(--mono);color:#b9c8d6">DOOR_TABLE</span>, what the node publishes as
    <span style="font-family:var(--mono);color:#b9c8d6">node.${esc(m.ref)}.doors</span>, and a live /health probe.
    Arrows are read out of each module's own source - a file has to name the port for an edge to exist.</p>
    <div class="section">
      <div class="kicker">sources</div>
      <div class="src">
        ${src.map(([k, v]) => `<span class="s">${esc(k)}</span><span class="v ${v.ok ? '' : 'err'}">${v.ok ? 'ok' : esc(v.error || 'unreachable')}</span>`).join('')}
      </div>
    </div>
    <div class="section">
      <div class="kicker">legend</div>
      <div class="legend">
        <div><span class="dot" style="background:#5ad2a0"></span> answering (green)</div>
        <div><span class="dot" style="background:#e06c75"></span> declared, not answering (red)</div>
        <div><span class="dot" style="background:#33465a"></span> library — no port of its own</div>
        <div><span class="dot" style="background:#c8a24a"></span> state branch — brightness is freshness</div>
        <div><span class="dot" style="background:#6aa9ff"></span> a port that is not a door</div>
      </div>
    </div>
    <div class="section">
      <div class="kicker">it can see ${faults.length} disagreement${faults.length === 1 ? '' : 's'}</div>
      ${faults.length ? faults.map((f) => `<div class="row click" data-jump="${esc(f.id)}"><span class="t">${esc(f.title)}</span><span class="n">${esc((f.tags || [])[0] || '')}</span></div>`).join('')
        : '<div class="note">every door that answers is declared, and every declared door answers.</div>'}
    </div>
    <div class="note">Click a node for its facts, double-click to open the door itself. Toggle services, state
    branches, the LAN and non-door ports from the bar under the canvas.</div>
  `;
}

function bindPanel() {
  panel.querySelectorAll('[data-jump]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.getAttribute('data-jump');
      const node = nodeIndex.get(id);
      if (!node) return;
      state.selected = node.data;
      state.selectedId = id;
      canvas.selectNode(node);
      focusNode(node);
      renderInspector();
    });
  });
  panel.querySelectorAll('[data-branch]').forEach((btn) => {
    btn.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const name = btn.getAttribute('data-branch');
      const out = panel.querySelector('#branchout');
      out.innerHTML = '<pre class="branch">reading…</pre>';
      try {
        const res = await fetch(`/api/branch?name=${encodeURIComponent(name)}`);
        const body = await res.json();
        const content = body && body.content ? body.content : body;
        out.innerHTML = `<pre class="branch">${esc(JSON.stringify(content, null, 2))}</pre>`;
      } catch (err) {
        out.innerHTML = `<pre class="branch">could not read: ${esc(err.message)}</pre>`;
      }
    });
  });
}

/* ── layer buttons ─────────────────────────────────────────────────────────────────────────────────────────── */

const LAYERS = [
  { id: 'doors', label: 'doors', fixed: true },
  { id: 'services', label: 'services' },
  { id: 'branches', label: 'state' },
  { id: 'peers', label: 'lan' },
  { id: 'external', label: 'not-doors' },
  { id: 'labels', label: 'edge labels' },
];

function renderLayers() {
  layersEl.innerHTML = LAYERS.map((l) => {
    const on = l.id === 'labels' ? state.labels : l.id === 'doors' ? true : state.layers[l.id];
    return `<button class="layer ${on ? 'on' : ''}" data-layer="${l.id}">${l.label}${on ? ' <b>·</b>' : ''}</button>`;
  }).join('');
  layersEl.querySelectorAll('[data-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-layer');
      if (id === 'doors') return;
      if (id === 'labels') state.labels = !state.labels;
      else state.layers[id] = !state.layers[id];
      renderLayers();
      rebuildGraph();
      if (id !== 'labels' && state.layers[id]) centerOnGroup(id);
    });
  });
}

/* ── wire ──────────────────────────────────────────────────────────────────────────────────────────────────── */

function focusNode(node) {
  if (canvas.ds.scale < 0.55) canvas.ds.scale = 0.85;
  canvas.centerOnNode(node);
  canvas.setDirty(true, true);
}

/** Bring a band into view when its layer is switched on - a toggle that changes nothing visible reads as broken. */
function centerOnGroup(id) {
  const g = state.map && state.map.groups.find((x) => x.id === id);
  if (!g) return;
  const scale = canvas.ds.scale < 0.5 ? 0.75 : canvas.ds.scale;
  canvas.ds.scale = scale;
  const vw = canvasEl.clientWidth;
  const vh = canvasEl.clientHeight;
  canvas.ds.offset = [vw / (2 * scale) - (g.x + g.w / 2), vh / (2 * scale) - (g.y + g.h / 2)];
  canvas.setDirty(true, true);
}

canvas.onNodeSelected = (node) => {
  state.selected = node.data;
  state.selectedId = node.data.id;
  renderInspector();
};
canvas.onNodeDeselected = () => {
  state.selected = null;
  state.selectedId = null;
  renderInspector();
};

searchEl.addEventListener('input', () => {
  state.q = searchEl.value;
  applyFilter(true);
});
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchEl) {
    e.preventDefault();
    searchEl.focus();
  }
  if (e.key === 'Escape' && document.activeElement === searchEl) {
    searchEl.value = '';
    state.q = '';
    searchEl.blur();
    applyFilter(false);
  }
});
$('#fit').addEventListener('click', () => fitView());

function onResize() {
  canvas.resize(canvasEl.clientWidth, canvasEl.clientHeight);
  canvas.setDirty(true, true);
}
window.addEventListener('resize', onResize);

function placeholder(text) {
  panel.innerHTML = `<div class="kicker">waiting</div><p class="what">${esc(text)}</p>`;
}

async function refresh(force = false) {
  try {
    const res = await fetch(`/api/map${force ? '?fresh=1' : ''}`, { cache: 'no-store' });
    const map = await res.json();
    if (!map.ok) throw new Error(map.error || 'map refused');
    const first = !state.map;
    state.map = map;
    renderHeader();
    if (first) rebuildGraph(); else syncGraph();
    if (first) startView();
    if (state.selectedId) {
      const fresh = map.nodes.find((n) => n.id === state.selectedId);
      if (fresh) { state.selected = fresh; renderInspector(); }
    } else {
      renderInspector();
    }
  } catch (err) {
    placeholder(`could not read the map: ${err.message}`);
  }
}

function schedule() {
  if (state.polling) clearInterval(state.polling);
  state.polling = setInterval(() => { if (!document.hidden) refresh(false); }, 8000);
}

function boot() {
  renderLayers();
  onResize();
  placeholder('reading the shelf…');
  refresh(true).then(schedule);
}
window.__lg = { graph, canvas, state, refresh, fitView };
window.addEventListener('error', (e) => { window.__lgError = String(e.message || e.error); });
window.addEventListener('unhandledrejection', (e) => { window.__lgError = String((e.reason && (e.reason.stack || e.reason.message)) || e.reason); });
boot();

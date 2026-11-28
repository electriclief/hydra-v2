/**
 * The vision map: a blank LiteGraph sheet the operator fills one piece at a time.
 *
 * There is no derivation here and no shelf behind it. Pieces are data in data/visionmap.json, read and written
 * through /api/visionmap; this file draws them and edits their fields. A piece has a kind ('note' | 'gpu'), a title,
 * and a flat spec bag. The editor is schema-less on the server and typed here: the GPU's shape is the one this file
 * declares, so adding a field is a one-line change and an old piece keeps every value it already had.
 */
import { LGraph, LGraphCanvas, LGraphNode, LiteGraph } from './vendor/litegraph.es.js';

const $ = (sel) => document.querySelector(sel);
const canvasEl = $('#graph');
const panel = $('#panel');
const statsEl = $('#stats');
const footEl = $('#foot');
const errEl = $('#err');

const ACCENTS = {
  green: '#5ad2a0', amber: '#d7a85a', blue: '#6aa9ff', red: '#e06c75',
  grey: '#718395', violet: '#a78bfa', cyan: '#4fd1c5', white: '#cfd9e4',
};

/** Ports a piece exposes. A GPU offers one 'gpu' output; a PC offers an ARRAY of five gpu inputs and one output. */
const PORTS = {
  gpu: { in: 0, out: 1, outLabel: 'gpu' },
  pc: { in: 5, inLabel: 'gpu', out: 1, outLabel: 'resource manager' },
  pm: {
    in: 3,
    inLabels: ['MAIN', 'LAZY', 'resources'],
    inTypes: ['text[]', 'text[]', 'pc'],
    out: 3,
    outLabels: ['state', 'resources', 'start'],
  },
  state: {
    in: 7,
    inLabels: ['PARENT', 'in 1', 'in 2', 'in 3', 'in 4', 'in 5', 'in 6'],
    inTypes: ['parent', 'api', 'api', 'api', 'api', 'api', 'api'],
    out: 1,
    outLabel: 'CHILDREN',
    outType: 'text[]',
  },
  module: { in: 1, inLabels: ['poke'], out: 1, outLabel: 'api', outType: 'api' },
  events: { in: 1, inLabels: ['tick'], out: 1, outLabel: 'poke' },
  service: { in: 1, inLabels: ['start'], out: 2, outLabels: ['stream', 'snapshot'] },
  lan: { in: 0, out: 1, outLabel: 'children' },
  view: { in: 1, inLabels: ['stream'], out: 0 },
  launch: { in: 0, out: 2, outLabels: ['instructions', 'modules'], outType: 'text[]' },
  phoenix: {
    in: 3,
    inLabels: ['launch', 'state', 'clock'],
    inTypes: ['launch', 'text[]', 'clock'],
    out: 1,
    outLabel: 'cycle',
  },
  scheduler: {
    in: 3,
    inLabels: ['phoenix', 'resources', 'parent'],
    out: 0,
  },
  echidna: {
    in: 1,
    inLabels: ['parent'],
    out: 1,
    outLabel: 'sessions',
  },
  rm: { in: 1, inLabels: ['pc'], out: 1, outLabel: 'scheduler' },
  note: { in: 0, out: 0 },
};

const SLOT_TOP = 98;      // graph-space y of the first gpu slot row, measured from the node's top
const SLOT_PITCH = 18;
const OUT_INSET = 18;     // the out pin sits this far above the bottom edge on a pc
const PM_MAIN_Y = 46;     // MAIN pin, level with the first socket inside a Process Manager
const PM_LAZY_Y = 108;    // LAZY pin, level with the second socket
const STATE_PARENT_Y = 18;   // the parent in — and the CHILDREN out, on the opposite edge
const STATE_IN_TOP = 64;     // the first of the many plain inputs under the parent
const STATE_IN_PITCH = 20;
const PHX_IN_TOP = 36;       // local phoenix cycle: launch in, then state in
const PHX_IN_PITCH = 22;

/**
 * The fields a piece of each kind carries. `key: true` marks the ONE value that is not a label: for a GPU it is
 * VRAM, because that is the only spec a scheduler can actually act on.
 */
const KINDS = {
  gpu: {
    kicker: 'gpu · piece',
    sections: [
      { id: 'identity', title: 'identity', fields: [
        { key: 'vendor', label: 'vendor', type: 'text' },
        { key: 'arch', label: 'arch', type: 'text', hint: 'RDNA 2 · Navi 21' },
        { key: 'process', label: 'process', type: 'text' },
      ] },
      { id: 'memory', title: 'memory · the one real value', primary: true, fields: [
        { key: 'vramGb', label: 'vram (GB)', type: 'number', primary: true },
        { key: 'memoryType', label: 'type', type: 'text' },
        { key: 'busWidth', label: 'bus', type: 'text' },
        { key: 'bandwidthGbs', label: 'bandwidth (GB/s)', type: 'number' },
        { key: 'infinityCacheMb', label: 'infinity cache (MB)', type: 'number' },
      ] },
      { id: 'compute', title: 'compute', fields: [
        { key: 'computeUnits', label: 'compute units', type: 'number' },
        { key: 'streamProcessors', label: 'stream processors', type: 'number' },
        { key: 'rayAccelerators', label: 'ray accelerators', type: 'number' },
        { key: 'gameClockMhz', label: 'game clock (MHz)', type: 'number' },
        { key: 'boostClockMhz', label: 'boost clock (MHz)', type: 'number' },
        { key: 'fp32Tflops', label: 'fp32 (TFLOPS)', type: 'number' },
        { key: 'fp16Tflops', label: 'fp16 (TFLOPS)', type: 'number' },
      ] },
      { id: 'runtime', title: 'runtime', fields: [
        { key: 'vulkan', label: 'vulkan', type: 'bool' },
        { key: 'cuda', label: 'cuda', type: 'bool' },
        { key: 'rocm', label: 'rocm', type: 'bool' },
        { key: 'fp16', label: 'fp16', type: 'bool' },
        { key: 'driver', label: 'driver', type: 'text' },
        { key: 'pcie', label: 'pcie', type: 'text' },
      ] },
      { id: 'power', title: 'power', fields: [
        { key: 'tdpW', label: 'tdp (W)', type: 'number' },
        { key: 'psuW', label: 'psu (W)', type: 'number' },
        { key: 'powerConnectors', label: 'power', type: 'text' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  pc: {
    kicker: 'pc · piece',
    sections: [
      { id: 'identity', title: 'identity', fields: [
        { key: 'hostname', label: 'hostname', type: 'text' },
        { key: 'role', label: 'role', type: 'text' },
        { key: 'os', label: 'os', type: 'text' },
        { key: 'ip', label: 'ip', type: 'text' },
      ] },
      { id: 'compute', title: 'compute', fields: [
        { key: 'cpu', label: 'cpu', type: 'text' },
        { key: 'cores', label: 'cores', type: 'number' },
        { key: 'threads', label: 'threads', type: 'number' },
        { key: 'baseClockGhz', label: 'base clock (GHz)', type: 'number' },
        { key: 'tdpW', label: 'cpu tdp (W)', type: 'number' },
      ] },
      { id: 'memory', title: 'memory · the real value', primary: true, fields: [
        { key: 'ramGb', label: 'ram (GB)', type: 'number', primary: true },
        { key: 'ramType', label: 'ram type', type: 'text' },
        { key: 'ramSticks', label: 'sticks', type: 'text' },
      ] },
      { id: 'storage', title: 'drives · the other real value', fields: [
        { key: 'storageTb', label: 'total (TB)', type: 'number' },
        { key: 'drive1', label: 'drive 1', type: 'text' },
        { key: 'drive2', label: 'drive 2', type: 'text' },
        { key: 'drive3', label: 'drive 3', type: 'text' },
        { key: 'drive4', label: 'drive 4', type: 'text' },
        { key: 'drive5', label: 'drive 5', type: 'text' },
      ] },
      { id: 'power', title: 'power', fields: [
        { key: 'psuW', label: 'psu (W)', type: 'number' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  pm: {
    kicker: 'process manager · root process',
    sections: [
      { id: 'main', title: 'input · MAIN (loaded on boot)', primary: true, fields: [
        { key: 'main', label: 'MAIN', type: 'lines', hint: 'one module per line · loaded at boot' },
      ] },
      { id: 'lazy', title: 'input · LAZY (loaded on demand)', fields: [
        { key: 'lazy', label: 'LAZY', type: 'lines', hint: 'one module per line · loaded lazily' },
      ] },
      { id: 'runtime', title: 'runtime', fields: [
        { key: 'purpose', label: 'purpose', type: 'text' },
        { key: 'command', label: 'command', type: 'text' },
        { key: 'cwd', label: 'cwd', type: 'text' },
        { key: 'maxParallel', label: 'max parallel', type: 'number' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  state: {
    kicker: 'state · piece',
    sections: [
      { id: 'node', title: 'node · parent and children', fields: [
        { key: 'parent', label: 'parent', type: 'text', hint: 'the node this state belongs to' },
        { key: 'children', label: 'children', type: 'lines', hint: 'one child name per line' },
      ] },
      { id: 'kv', title: 'key / value pairs', primary: true, fields: [
        { key: 'kv', label: 'pairs', type: 'lines', hint: 'key=value, one per line' },
        { key: 'prev', label: 'previous', type: 'lines', hint: 'state keeps one step back — the snapshot before this one' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  module: {
    kicker: 'module · piece',
    sections: [
      { id: 'api', title: 'api · what the output carries', primary: true, fields: [
        { key: 'base', label: 'base url', type: 'text', hint: 'e.g. http://127.0.0.1:8150' },
        { key: 'protocol', label: 'protocol', type: 'text', hint: 'http · ws · stdio' },
        { key: 'port', label: 'port', type: 'number' },
        { key: 'version', label: 'version', type: 'text' },
        { key: 'endpoints', label: 'endpoints', type: 'lines', hint: 'one route per line' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  launch: {
    kicker: 'launch · piece',
    sections: [
      { id: 'lists', title: 'what it carries', primary: true, fields: [
        { key: 'modules', label: 'modules', type: 'lines', hint: 'one module to load on start per line' },
        { key: 'instructions', label: 'instructions', type: 'lines', hint: 'one cron entry for phoenix per line' },
      ] },
      { id: 'run', title: 'how it starts', fields: [
        { key: 'purpose', label: 'purpose', type: 'text' },
        { key: 'script', label: 'script', type: 'text', hint: 'the launcher to run' },
        { key: 'args', label: 'args', type: 'text' },
        { key: 'cwd', label: 'cwd', type: 'text' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  phoenix: {
    kicker: 'local phoenix cycle · piece',
    sections: [
      { id: 'cycle', title: 'cycle', primary: true, fields: [
        { key: 'what', label: 'what', type: 'text' },
        { key: 'version', label: 'version', type: 'text' },
        { key: 'cadence', label: 'cadence', type: 'text', hint: 'e.g. on boot · every 5 min' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  service: {
    kicker: 'service · piece',
    sections: [
      { id: 'run', title: 'what it runs', primary: true, fields: [
        { key: 'provider', label: 'provider', type: 'text', hint: 'e.g. srbminer' },
        { key: 'command', label: 'command', type: 'text' },
        { key: 'stream', label: 'stream', type: 'text', hint: 'the api path other nodes subscribe to' },
        { key: 'interval', label: 'interval', type: 'text', hint: 'how often state gets a snapshot' },
      ] },
      { id: 'snapshot', title: 'the tiny object', fields: [
        { key: 'fields', label: 'fields', type: 'lines', hint: 'one key per line — the only data state keeps' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  lan: {
    kicker: 'lan state · piece',
    sections: [
      { id: 'tree', title: 'the lan tree', primary: true, fields: [
        { key: 'children', label: 'nodes', type: 'lines', hint: 'one node on the lan per line' },
        { key: 'kv', label: 'pairs', type: 'lines', hint: 'lan-level key=value facts' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  view: {
    kicker: 'display · piece',
    sections: [
      { id: 'view', title: 'what it shows', primary: true, fields: [
        { key: 'what', label: 'what', type: 'text' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  events: {
    kicker: 'event handler · piece',
    sections: [
      { id: 'bus', title: 'the bus', primary: true, fields: [
        { key: 'events', label: 'events', type: 'lines', hint: 'one event name per line' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  echidna: {
    kicker: 'echidna · piece',
    sections: [
      { id: 'agent', title: 'the agent', primary: true, fields: [
        { key: 'agent', label: 'agent', type: 'text' },
        { key: 'sessions', label: 'sessions', type: 'number' },
        { key: 'diaries', label: 'diaries', type: 'number' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  rm: {
    kicker: 'resource manager · piece',
    sections: [
      { id: 'what', title: 'what it owns', primary: true, fields: [
        { key: 'policy', label: 'policy', type: 'text', hint: 'how the gpu, ram and drives are handed out' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  scheduler: {
    kicker: 'local scheduler · piece',
    sections: [
      { id: 'what', title: 'what it decides', primary: true, fields: [
        { key: 'what', label: 'what', type: 'text' },
        { key: 'cadence', label: 'cadence', type: 'text', hint: 'e.g. every 5 s · on demand' },
      ] },
      { id: 'notes', title: 'notes', fields: [
        { key: 'notes', label: 'note', type: 'text' },
      ] },
    ],
  },
  note: { kicker: 'piece', sections: [] },
};

const state = { doc: null, signature: '', lastMove: 0, fitted: false, selectedId: null };

LiteGraph.NODE_TITLE_HEIGHT = 26;
LiteGraph.NODE_TEXT_SIZE = 12;
LiteGraph.NODE_TITLE_COLOR = '#9fb0c2';
LiteGraph.NODE_SELECTED_TITLE_COLOR = '#e6eef7';
LiteGraph.NODE_DEFAULT_COLOR = '#131c26';
LiteGraph.NODE_DEFAULT_BGCOLOR = '#0d141c';
LiteGraph.NODE_DEFAULT_BOXCOLOR = '#33465a';
LiteGraph.NODE_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
LiteGraph.NODE_SUBTEXT_SIZE = 11;
LiteGraph.ROUND_RADIUS = 9;
LiteGraph.DEFAULT_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

const graph = new LGraph();
const canvas = new LGraphCanvas(canvasEl, graph, {
  allow_searchbox: false,
  clear_background_color: '#070b10',
  render_canvas_border: false,
  render_shadows: false,
  render_connections_shadows: false,
  render_connections_border: false,
  show_info: false,
});
canvas.background_image = null;
canvas.show_info = false;
canvas.clear_background_color = null; // the onDrawBackground fill owns the sheet colour
// the constructor options are not applied in 0.17 — set them on the instance or LiteGraph strokes a "canvas border"
// rect from graph (0,0) with canvas-pixel dimensions, which draws two stray lines across the sheet
canvas.render_canvas_border = false;
canvas.render_shadows = false;
canvas.render_connections_shadows = false;
canvas.render_connections_border = false;

const nodeIndex = new Map();

function accentOf(piece) {
  if (!piece || !piece.color) return '#41576c';
  if (String(piece.color).startsWith('#')) return piece.color;
  return ACCENTS[piece.color] || '#41576c';
}

const yes = (v) => (v === true ? 'yes' : v === false ? 'no' : '—');
const linesOf = (text) => String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);

function wrap(ctx, text, x, y, maxW, maxLines, lineH) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  let line = '';
  const lines = [];
  for (const word of words) {
    const attempt = line ? `${line} ${word}` : word;
    if (ctx.measureText(attempt).width > maxW && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else line = attempt;
  }
  if (line && lines.length < maxLines) lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineH));
  return lines.length;
}

function portSpec(piece) {
  return PORTS[piece && piece.kind] || { in: 0, out: 0 };
}

function outPin(node, port = 0) {
  const p = node.piece;
  const h = node.size[1];
  let y;
  if (p.kind === 'pc') y = h - OUT_INSET;
  else if (p.kind === 'state') y = STATE_PARENT_Y;
  else if (p.kind === 'pm') y = [50, 110, 170][port] ?? 50;
  else if (p.kind === 'launch' || p.kind === 'service') y = h / 2 + (port === 0 ? -16 : 16);
  else y = h / 2;
  // the lan state feeds the node state below it: its children leave from the bottom-left corner
  if (p.kind === 'lan') return { x: node.pos[0], y: node.pos[1] + h };
  return { x: node.pos[0] + node.size[0], y: node.pos[1] + y };
}

function inPin(node, port) {
  const p = node.piece;
  // the resource feed comes down onto the manager's top-right corner, straight from the pc above it
  if (p.kind === 'pm' && port === 2) return { x: node.pos[0] + node.size[0], y: node.pos[1] };
  // recursion: the level above feeds the level below straight down onto the child's top-right corner
  if ((p.kind === 'phoenix' || p.kind === 'scheduler') && port === 2) {
    return { x: node.pos[0] + node.size[0], y: node.pos[1] };
  }
  if (p.kind === 'echidna' && port === 0) return { x: node.pos[0] + node.size[0], y: node.pos[1] };
  let y;
  if (p.kind === 'pc') y = SLOT_TOP + port * SLOT_PITCH;
  else if (p.kind === 'pm') y = port === 0 ? PM_MAIN_Y : PM_LAZY_Y;
  else if (p.kind === 'state') y = port === 0 ? STATE_PARENT_Y : STATE_IN_TOP + (port - 1) * STATE_IN_PITCH;
  else if (p.kind === 'phoenix' || p.kind === 'scheduler') y = PHX_IN_TOP + port * PHX_IN_PITCH;
  else y = node.size[1] / 2;
  return { x: node.pos[0], y: node.pos[1] + y };
}

/** port -> source piece, for the gpu array of one pc */
function connectionsInto(pieceId) {
  const map = new Map();
  const doc = state.doc;
  if (!doc) return map;
  for (const e of doc.edges) {
    if (e.to !== pieceId) continue;
    map.set(Number(e.port) || 0, doc.nodes.find((n) => n.id === e.from) || null);
  }
  return map;
}

function hasOutgoing(pieceId) {
  return !!(state.doc && state.doc.edges.some((e) => e.from === pieceId));
}

class PieceNode extends LGraphNode {
  static title_text_color = '#e2ebf4';

  constructor(piece) {
    super(piece.title || 'piece', 'vision');
    this.piece = piece;
    this.size = [Number(piece.w) || 230, Number(piece.h) || 84];
    this.pos = [Number(piece.x) || 0, Number(piece.y) || 0];
    this.shape = LiteGraph.ROUND_SHAPE;
    this.color = '#131c26';
    this.bgcolor = '#0d141c';
    this.boxcolor = accentOf(piece);
    this.resizable = false;
    this.properties = {};
    this.flags = {};
  }

  drawPin(ctx, x, y, filled, accent) {
    ctx.beginPath();
    ctx.arc(x, y, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = filled ? accent : '#0d141c';
    ctx.fill();
    ctx.strokeStyle = filled ? accent : '#3a4d60';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  drawPins(ctx) {
    const p = this.piece;
    const spec = portSpec(p);
    const accent = accentOf(p);
    const wired = hasOutgoing(p.id);
    if (p.kind === 'pc') {
      const conn = connectionsInto(p.id);
      for (let i = 0; i < (spec.in || 0); i += 1) {
        this.drawPin(ctx, 0, SLOT_TOP + i * SLOT_PITCH, conn.has(i), accent);
      }
    }
    if (p.kind === 'pm') {
      const main = linesOf((p.spec || {}).main);
      const lazy = linesOf((p.spec || {}).lazy);
      const conn = connectionsInto(p.id);
      this.drawPin(ctx, 0, PM_MAIN_Y, main.length > 0, accent);
      this.drawPin(ctx, 0, PM_LAZY_Y, lazy.length > 0, accent);
      this.drawPin(ctx, this.size[0], 0, conn.has(2), accent);
    }
    if (p.kind === 'state') {
      const conn = connectionsInto(p.id);
      for (let i = 0; i < (spec.in || 0); i += 1) {
        const y = i === 0 ? STATE_PARENT_Y : STATE_IN_TOP + (i - 1) * STATE_IN_PITCH;
        this.drawPin(ctx, 0, y, conn.has(i), accent);
      }
    }
    if (p.kind === 'phoenix' || p.kind === 'scheduler') {
      const conn = connectionsInto(p.id);
      for (let i = 0; i < 2 && i < (spec.in || 0); i += 1) {
        this.drawPin(ctx, 0, PHX_IN_TOP + i * PHX_IN_PITCH, conn.has(i), accent);
      }
      this.drawPin(ctx, this.size[0], 0, conn.has(2), accent);
    }
    if (p.kind === 'echidna') {
      this.drawPin(ctx, this.size[0], 0, connectionsInto(p.id).has(0), accent);
    }
    if (p.kind === 'rm') {
      this.drawPin(ctx, 0, this.size[1] / 2, connectionsInto(p.id).size > 0, accent);
    }
    if (p.kind === 'module') {
      this.drawPin(ctx, 0, this.size[1] / 2, connectionsInto(p.id).size > 0, accent);
    }
    if (p.kind === 'view') {
      this.drawPin(ctx, 0, this.size[1] / 2, connectionsInto(p.id).size > 0, accent);
    }
    if (p.kind === 'lan') {
      this.drawPin(ctx, 0, this.size[1], hasOutgoing(p.id), accent);
    }
    if ((spec.out || 0) > 0 && p.kind !== 'lan') {
      const h = this.size[1];
      const ys = p.kind === 'pc' ? [h - OUT_INSET]
        : p.kind === 'state' ? [STATE_PARENT_Y]
          : p.kind === 'pm' ? [50, 110, 170]
            : p.kind === 'launch' || p.kind === 'service' ? [h / 2 - 16, h / 2 + 16]
              : [h / 2];
      const wiredOut = new Set();
      if (state.doc) {
        for (const e of state.doc.edges) if (e.from === p.id) wiredOut.add(Number(e.outPort) || 0);
      }
      for (let i = 0; i < (spec.out || 0) && i < ys.length; i += 1) {
        this.drawPin(ctx, this.size[0], ys[i], wiredOut.has(i), accent);
      }
    }
  }

  drawPcBody(ctx, s, w, h) {
    const drives = [s.drive1, s.drive2, s.drive3, s.drive4, s.drive5].filter(Boolean);
    ctx.font = '11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.cpu || 'cpu ?'), 12, 18);
    ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#8fa1b3';
    ctx.fillText(`${s.cores != null ? s.cores : '?'}C / ${s.threads != null ? s.threads : '?'}T · ${s.ramGb != null ? s.ramGb : '?'} GB ${s.ramType || ''}`.trim(), 12, 34);
    ctx.fillStyle = '#7d90a3';
    ctx.fillText(`${s.storageTb != null ? `${s.storageTb} TB` : '? TB'} · ${drives.length} drives${s.os ? ` · ${s.os}` : ''}`, 12, 49);
    ctx.fillStyle = '#5d7183';
    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillText('GPU ARRAY · 5 SLOTS', 12, 78);

    const conn = connectionsInto(this.piece.id);
    for (let i = 0; i < 5; i += 1) {
      const y = SLOT_TOP + i * SLOT_PITCH;
      const src = conn.get(i);
      ctx.font = '10px ui-monospace, Consolas, monospace';
      ctx.fillStyle = '#46596b';
      ctx.fillText(`gpu ${i + 1}`, 14, y + 3);
      ctx.fillStyle = src ? '#a9bacb' : '#35465a';
      const label = src ? `${src.title}${src.spec && src.spec.vramGb != null ? ` · ${src.spec.vramGb} GB` : ''}` : 'empty';
      ctx.fillText(label.length > 34 ? `${label.slice(0, 33)}…` : label, 62, y + 3);
    }

    ctx.textAlign = 'left';
  }

  drawSocket(ctx, x, y, w, h, label, count, preview) {
    roundRect(ctx, x, y, w, h, 8);
    ctx.fillStyle = count ? 'rgba(90,210,160,0.05)' : 'rgba(255,255,255,0.012)';
    ctx.fill();
    ctx.strokeStyle = count ? 'rgba(90,210,160,0.32)' : 'rgba(120,150,170,0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5ad2a0';
    ctx.fillText(label, x + 10, y + 16);
    ctx.fillStyle = '#46596b';
    ctx.fillText('text[]', x + 14 + ctx.measureText(label).width, y + 16);
    ctx.textAlign = 'right';
    ctx.fillStyle = count ? '#8fa1b3' : '#46596b';
    ctx.fillText(`${count} line${count === 1 ? '' : 's'}`, x + w - 10, y + 16);
    ctx.textAlign = 'left';

    ctx.font = '10.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = count ? '#8fa1b3' : '#3d5062';
    ctx.fillText(preview, x + 10, y + 36);
  }

  drawPmBody(ctx, s, w, h) {
    const main = linesOf(s.main);
    const lazy = linesOf(s.lazy);
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.purpose || 'root process · loads MAIN at boot, LAZY on demand'), 12, 17);

    const bx = 10;
    const bw = w - 20;
    this.drawSocket(ctx, bx, 30, bw, 56, 'MAIN', main.length,
      main.length ? main.slice(0, 2).join('  ·  ') : 'empty · no modules queued for boot');
    this.drawSocket(ctx, bx, 92, bw, 56, 'LAZY', lazy.length,
      lazy.length ? lazy.slice(0, 2).join('  ·  ') : 'empty · nothing loaded on demand');

    const tracked = main.length + lazy.length;
    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#46596b';
    ctx.fillText(`tracks ${tracked} entr${tracked === 1 ? 'y' : 'ies'} · modules and raw processes (srbminer, …)`, 12, h - 8);
  }

  drawStateBody(ctx, s, w, h) {
    const kids = linesOf(s.children);
    const kv = linesOf(s.kv).map((line) => {
      const i = line.indexOf('=');
      return i === -1 ? { k: line, v: '' } : { k: line.slice(0, i).trim(), v: line.slice(i + 1).trim() };
    });

    // like a directory: the parent sits beside its in, the children array beside its out
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(`parent · ${s.parent || '—'}`, 14, 22);

    ctx.textAlign = 'right';
    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5ad2a0';
    ctx.fillText('CHILDREN', w - 14, 22);
    ctx.textAlign = 'left';

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    ctx.fillText(`children · ${kids.length}`, 14, 44);
    ctx.font = '10.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = kids.length ? '#8fa1b3' : '#3d5062';
    ctx.fillText(kids.length ? kids.slice(0, 3).join('  ·  ') : 'none', 14, 60);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    ctx.fillText(`KEY / VALUE · ${kv.length}`, 14, 90);
    ctx.font = '10.5px ui-monospace, Consolas, monospace';
    if (!kv.length) {
      ctx.fillStyle = '#3d5062';
      ctx.fillText('empty · no pairs yet', 14, 108);
    }
    kv.slice(0, 4).forEach((row, i) => {
      const y = 108 + i * 16;
      ctx.fillStyle = '#5ad2a0';
      ctx.fillText(String(row.k).slice(0, 13), 14, y);
      ctx.fillStyle = '#8fa1b3';
      const v = String(row.v);
      ctx.fillText(v.length > 24 ? `${v.slice(0, 23)}…` : v, 112, y);
    });

    const prev = linesOf(s.prev);
    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#46596b';
    ctx.fillText(prev.length ? 'undo · 1 deep · previous kept' : 'undo · 1 deep · no previous yet', 14, h - 12);
  }

  drawModuleBody(ctx, s, w, h) {
    const eps = linesOf(s.endpoints);
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.base || 'no base url yet'), 12, 18);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    const bits = [];
    if (s.protocol) bits.push(String(s.protocol));
    if (s.port) bits.push(`:${s.port}`);
    if (s.version) bits.push(`v${s.version}`);
    bits.push(`${eps.length} endpoint${eps.length === 1 ? '' : 's'}`);
    ctx.fillText(bits.join(' · '), 12, 36);

    ctx.font = '10px ui-monospace, Consolas, monospace';
    if (!eps.length) {
      ctx.fillStyle = '#3d5062';
      ctx.fillText('no endpoints listed', 12, 56);
      return;
    }
    eps.slice(0, 3).forEach((route, i) => {
      ctx.fillStyle = i === 0 ? '#8fa1b3' : '#5d7183';
      ctx.fillText(route.length > 34 ? `${route.slice(0, 33)}…` : route, 12, 56 + i * 15);
    });

    ctx.textAlign = 'right';
    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#7d6fe0';
    ctx.fillText('api', w - 12, h / 2 - 9);
    ctx.textAlign = 'left';
  }

  drawLaunchBody(ctx, s, w, h) {
    const mods = linesOf(s.modules);
    const instr = linesOf(s.instructions);
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.purpose || 'starts the stack'), 12, 18);

    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = mods.length || instr.length ? '#8fa1b3' : '#3d5062';
    ctx.fillText(`${mods.length} modules · ${instr.length} instructions`, 12, 38);
    ctx.fillStyle = '#5d7183';
    ctx.fillText(String(s.script || 'no script set'), 12, 56);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#46596b';
    ctx.fillText('modules → MAIN · instructions → phoenix', 12, h - 10);
  }

  drawEchidnaBody(ctx, s, w, h) {
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.agent || 'hermes agent'), 12, 18);

    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#8fa1b3';
    ctx.fillText(`${Number(s.sessions) || 0} sessions · ${Number(s.diaries) || 0} diaries`, 12, 38);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    ctx.fillText('session manager · diaries', 12, 56);
  }

  drawLanBody(ctx, s, w, h) {
    const kids = linesOf(s.children);
    const kv = linesOf(s.kv);
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(`lan state · ${kids.length} node${kids.length === 1 ? '' : 's'}`, 14, 22);

    ctx.font = '10.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = kids.length ? '#8fa1b3' : '#3d5062';
    ctx.fillText(kids.length ? kids.slice(0, 4).join('  ·  ') : 'no nodes yet', 14, 44);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    ctx.fillText(`KEY / VALUE · ${kv.length}`, 14, 72);
    ctx.fillText(kv.length ? kv.slice(0, 2).join('  ·  ').slice(0, 48) : 'empty', 14, 88);

    ctx.fillStyle = '#5ad2a0';
    ctx.fillText('children ↓', 14, h - 10);
  }

  drawViewBody(ctx, s, w, h) {
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.what || 'electron display'), 12, 18);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    ctx.fillText('found via the lan state', 12, 40);
    ctx.fillText('subscribes to the wrapper stream', 12, 56);

    const conn = connectionsInto(this.piece.id);
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = conn.has(0) ? '#5ad2a0' : '#46596b';
    ctx.fillText('stream', 14, h / 2 + 6);
  }

  drawServiceBody(ctx, s, w, h) {
    const fields = linesOf(s.fields);
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(`provider · ${s.provider || '—'}`, 12, 18);

    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#8fa1b3';
    ctx.fillText(String(s.command || 'no command set'), 12, 38);
    ctx.fillStyle = '#5ad2a0';
    ctx.fillText(String(s.stream || 'no stream path yet'), 12, 58);

    ctx.font = '9.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = '#5d7183';
    const snap = fields.length ? fields.join(', ') : 'nothing yet';
    ctx.fillText(`snapshot · ${snap.length > 40 ? `${snap.slice(0, 39)}…` : snap}`, 12, 80);
    ctx.fillText(`${s.interval ? `every ${s.interval}` : 'no interval'} · keeps 1 previous`, 12, 98);
  }

  drawEventsBody(ctx, s, w, h) {
    const evs = linesOf(s.events);
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText('pokes every module on the cycle', 12, 18);

    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = evs.length ? '#8fa1b3' : '#3d5062';
    ctx.fillText(evs.length ? evs.slice(0, 2).join('  ·  ') : 'no events registered', 12, 38);

    const conn = connectionsInto(this.piece.id);
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = conn.has(0) ? '#5ad2a0' : '#46596b';
    ctx.fillText('tick', 12, h / 2 + 4);
    ctx.textAlign = 'right';
    ctx.fillStyle = hasOutgoing(this.piece.id) ? '#5ad2a0' : '#46596b';
    ctx.fillText('poke', w - 12, h / 2 - 8);
    ctx.textAlign = 'left';
  }

  drawPhoenixBody(ctx, s, w, h) {
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.what || 'local update cycle'), 12, 18);

    const right = s.cadence ? String(s.cadence) : (s.version ? `v${s.version}` : '');
    if (right) {
      ctx.textAlign = 'right';
      ctx.font = '9.5px ui-monospace, Consolas, monospace';
      ctx.fillStyle = '#5d7183';
      ctx.fillText(right, w - 12, 18);
      ctx.textAlign = 'left';
    }

    const conn = connectionsInto(this.piece.id);
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = conn.has(0) ? '#5ad2a0' : '#46596b';
    ctx.fillText('launch', 14, 40);
    ctx.fillStyle = conn.has(1) ? '#5ad2a0' : '#46596b';
    ctx.fillText('state', 14, 62);

    ctx.textAlign = 'right';
    ctx.fillStyle = hasOutgoing(this.piece.id) ? '#5ad2a0' : '#46596b';
    ctx.fillText('cycle', w - 14, h / 2 - 8);
    ctx.textAlign = 'left';
  }

  drawRmBody(ctx, s, w, h) {
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.policy || 'hands out the gpu, ram and drives'), 12, 18);

    const conn = connectionsInto(this.piece.id);
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = conn.has(0) ? '#5ad2a0' : '#46596b';
    ctx.fillText('pc', 14, h / 2 + 4);
    ctx.textAlign = 'right';
    ctx.fillStyle = hasOutgoing(this.piece.id) ? '#5ad2a0' : '#46596b';
    ctx.fillText('scheduler', w - 14, h / 2 - 8);
    ctx.textAlign = 'left';
  }

  drawSchedulerBody(ctx, s, w, h) {
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#a9bacb';
    ctx.fillText(String(s.what || 'decides what runs next'), 12, 18);

    const conn = connectionsInto(this.piece.id);
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.fillStyle = conn.has(0) ? '#5ad2a0' : '#46596b';
    ctx.fillText('phoenix', 14, 40);
    ctx.fillStyle = conn.has(1) ? '#5ad2a0' : '#46596b';
    ctx.fillText('resources', 14, 62);
  }

  onDrawForeground(ctx) {
    const p = this.piece;
    const s = p.spec || {};
    const w = this.size[0];
    const h = this.size[1];

    ctx.fillStyle = accentOf(p);
    ctx.globalAlpha = 0.85;
    ctx.fillRect(0, 6, 3, h - 12);
    ctx.globalAlpha = 1;

    // every card says which level it belongs to — the same module repeats at every level
    const lvl = String((p.spec || {}).level || 'local');
    ctx.font = '8.5px ui-monospace, Consolas, monospace';
    ctx.fillStyle = lvl === 'lan' ? 'rgba(90,210,160,0.55)' : 'rgba(90,110,130,0.45)';
    ctx.textAlign = 'right';
    ctx.fillText(lvl.toUpperCase(), w - 8, h - 6);
    ctx.textAlign = 'left';

    if (p.kind === 'launch') {
      this.drawLaunchBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'phoenix') {
      this.drawPhoenixBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'events') {
      this.drawEventsBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'service') {
      this.drawServiceBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'lan') {
      this.drawLanBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'view') {
      this.drawViewBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'echidna') {
      this.drawEchidnaBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'rm') {
      this.drawRmBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'scheduler') {
      this.drawSchedulerBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'module') {
      this.drawModuleBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'state') {
      this.drawStateBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'pm') {
      this.drawPmBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'pc') {
      this.drawPcBody(ctx, s, w, h);
      this.drawPins(ctx);
      return;
    }

    if (p.kind === 'gpu') {
      ctx.font = '11px ui-monospace, Consolas, monospace';
      ctx.fillStyle = '#a9bacb';
      const vram = s.vramGb != null ? `${s.vramGb} GB` : '? GB';
      ctx.fillText(`${vram}${s.memoryType ? ` ${s.memoryType}` : ''} · ${s.bandwidthGbs != null ? `${s.bandwidthGbs} GB/s` : '? GB/s'}`, 12, 18);
      ctx.fillStyle = '#7d90a3';
      ctx.fillText(`${s.arch || '?'} · ${s.computeUnits != null ? `${s.computeUnits} CU` : '? CU'} · ${s.tdpW != null ? `${s.tdpW} W` : '? W'}`, 12, 33);
      ctx.fillStyle = '#5d7183';
      ctx.fillText(`vulkan ${yes(s.vulkan)} · cuda ${yes(s.cuda)} · fp16 ${yes(s.fp16)}`, 12, 48);
      if (s.notes) {
        ctx.fillStyle = '#46596b';
        wrap(ctx, s.notes, 12, 64, w - 24, Math.max(0, Math.floor((h - 66) / 13)), 13);
      }
      this.drawPins(ctx);
      return;
    }

    if (!p.note) { this.drawPins(ctx); return; }
    const lines = Math.max(1, Math.floor((h - 16) / 14));
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = '#93a5b7';
    wrap(ctx, p.note, 12, 20, w - 24, lines, 14);
    this.drawPins(ctx);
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

/** draw a polyline with rounded corners — used for the orthogonal wire lanes */
function roundedPath(ctx, pts, r) {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const [px, py] = pts[i - 1];
    const [cx, cy] = pts[i];
    const [nx, ny] = pts[i + 1];
    const d1 = Math.hypot(cx - px, cy - py) || 1;
    const d2 = Math.hypot(nx - cx, ny - cy) || 1;
    const rr = Math.min(r, d1 / 2, d2 / 2);
    const ax = cx - ((cx - px) / d1) * rr;
    const ay = cy - ((cy - py) / d1) * rr;
    const bx = cx + ((nx - cx) / d2) * rr;
    const by = cy + ((ny - cy) / d2) * rr;
    ctx.lineTo(ax, ay);
    ctx.quadraticCurveTo(cx, cy, bx, by);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
}

function segHitsBox(x1, y1, x2, y2, b, pad) {
  const minx = Math.min(x1, x2) - pad;
  const maxx = Math.max(x1, x2) + pad;
  const miny = Math.min(y1, y2) - pad;
  const maxy = Math.max(y1, y2) + pad;
  return !(maxx < b.x1 || minx > b.x2 || maxy < b.y1 || miny > b.y2);
}

function routeHits(pts, boxes) {
  let hits = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    for (const b of boxes) {
      if (segHitsBox(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], b, 4)) hits += 1;
    }
  }
  return hits;
}

canvas.onDrawBackground = (ctx) => {
  const doc = state.doc;
  if (!doc) return;
  const scale = canvas.ds.scale;

  // Paint the viewport ourselves in GRAPH coordinates: LiteGraph hands visible_area in canvas pixels while the
  // context is already transformed, so filling by it leaves the sheet half-painted after a pan.
  const vw = canvasEl.clientWidth;
  const vh = canvasEl.clientHeight;
  ctx.fillStyle = '#070b10';
  ctx.fillRect(-canvas.ds.offset[0], -canvas.ds.offset[1], vw / scale, vh / scale);

  for (const e of doc.edges) {
    const a = nodeIndex.get(e.from);
    const b = nodeIndex.get(e.to);
    if (!a || !b) continue;
    const o = outPin(a, Number(e.outPort) || 0);
    const t = inPin(b, Number(e.port) || 0);
    const x1 = o.x;
    const y1 = o.y;
    const x2 = t.x;
    const y2 = t.y;
    const gx = x2 - 44;
    // A wire that has to travel backwards (or rise over the whole sheet) is routed as an orthogonal run with
    // rounded corners, and the lane is chosen by counting how many other cards it would cross. A curve that
    // vanishes behind a card is a lie; this keeps every wire traceable.
    const leftward = x2 < x1 + 40;
    const bigRise = Math.abs(y2 - y1) > 150;
    const ortho = leftward ? bigRise : (y2 + 120 < y1 && x2 - x1 > 300);
    const bow = Math.max(40, Math.min(200, Math.abs(x2 - x1) * 0.45));
    const midY = (y1 + y2) / 2;
    const back = !ortho && leftward;
    const cp1 = back ? [x1 + 70, midY] : [x1 + bow, y1];
    const cp2 = ortho ? [gx, y2] : back ? [x2 - 70, midY] : [x2 - bow, y2];

    let pts = null;
    if (Math.abs(x2 - x1) < 12 || Math.abs(y2 - y1) < 4) {
      pts = [[x1, y1], [x2, y2]];
    } else if (ortho) {
      const lane = (y) => [[x1, y1], [x1, y], [gx, y], [gx, y2], [x2, y2]];
      const up = lane(Math.min(y1, y2) - 80);
      const down = lane(Math.max(y1, y2) + 80);
      const others = [];
      for (const n of nodeIndex.values()) {
        // the target is included on purpose: a lane that cuts through the card it is feeding is not a lane
        if (n === a) continue;
        others.push({ x1: n.pos[0], y1: n.pos[1], x2: n.pos[0] + n.size[0], y2: n.pos[1] + n.size[1] });
      }
      pts = routeHits(up, others) <= routeHits(down, others) ? up : down;
    }

    ctx.beginPath();
    if (pts) {
      roundedPath(ctx, pts, 14);
    } else {
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(cp1[0], cp1[1], cp2[0], cp2[1], x2, y2);
    }
    ctx.strokeStyle = 'rgba(120,150,170,0.45)';
    ctx.lineWidth = 1.3 / scale;
    ctx.stroke();

    const tip = pts ? pts[pts.length - 2] : cp2;
    const dx = x2 - tip[0];
    const dy = y2 - tip[1];
    const len = Math.hypot(dx, dy) || 1;
    const size = 5 / scale;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - (dx / len) * size - (dy / len) * size * 0.55, y2 - (dy / len) * size + (dx / len) * size * 0.55);
    ctx.lineTo(x2 - (dx / len) * size + (dy / len) * size * 0.55, y2 - (dy / len) * size - (dx / len) * size * 0.55);
    ctx.closePath();
    ctx.fillStyle = 'rgba(120,150,170,0.45)';
    ctx.fill();

    if (e.label && scale > 0.55) {
      const mx = 0.125 * x1 + 0.375 * cp1[0] + 0.375 * cp2[0] + 0.125 * x2;
      const my = 0.125 * y1 + 0.375 * cp1[1] + 0.375 * cp2[1] + 0.125 * y2;
      ctx.font = `${9.5 / scale}px ui-monospace, Consolas, monospace`;
      ctx.fillStyle = 'rgba(146,171,192,0.65)';
      ctx.fillText(e.label, mx + 4, my - 4);
    }
  }

  // a declared output with nothing wired to it is drawn as a stub that names where it is GOING, so the sheet
  // says "resource manager, later" instead of looking broken or pretending the link exists
  for (const [id, node] of nodeIndex) {
    const spec = portSpec(node.piece);
    if (!spec.out || hasOutgoing(id) || node.piece.kind !== 'pc') continue;
    const o = outPin(node);
    const len = 34 / scale;
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(o.x + len, o.y);
    ctx.strokeStyle = 'rgba(120,150,170,0.35)';
    ctx.lineWidth = 1.1 / scale;
    ctx.setLineDash([3 / scale, 3 / scale]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(o.x + len, o.y);
    ctx.lineTo(o.x + len - 5 / scale, o.y - 3 / scale);
    ctx.lineTo(o.x + len - 5 / scale, o.y + 3 / scale);
    ctx.closePath();
    ctx.fillStyle = 'rgba(120,150,170,0.35)';
    ctx.fill();
    ctx.font = `${9 / scale}px ui-monospace, Consolas, monospace`;
    ctx.fillStyle = 'rgba(110,135,158,0.55)';
    ctx.fillText(`${spec.outLabel} · not wired`, o.x + len + 6 / scale, o.y + 3 / scale);
  }

  if (!doc.nodes.length) {
    const vw = canvasEl.clientWidth;
    const vh = canvasEl.clientHeight;
    const gx = vw / 2 / scale - canvas.ds.offset[0];
    const gy = vh / 2 / scale - canvas.ds.offset[1];
    ctx.textAlign = 'center';
    ctx.font = `${16 / scale}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillStyle = 'rgba(120,145,165,0.38)';
    ctx.fillText('blank sheet', gx, gy - 6 / scale);
    ctx.font = `${11 / scale}px ui-monospace, Consolas, monospace`;
    ctx.fillStyle = 'rgba(90,110,130,0.55)';
    ctx.fillText('say the first piece and it appears here', gx, gy + 18 / scale);
    ctx.textAlign = 'left';
  }
};

/* ── data ──────────────────────────────────────────────────────────────────────────────────────────────────── */

async function getDoc() {
  const res = await fetch('/api/visionmap', { cache: 'no-store' });
  const body = await res.json();
  if (!body.ok) throw new Error(body.error || 'refused');
  return body.doc;
}

async function post(body) {
  const res = await fetch('/api/visionmap', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = await res.json();
  if (!answer.ok) throw new Error(answer.error || 'refused');
  state.doc = answer.doc;
  state.signature = signatureOf(answer.doc);
  renderStats();
  return answer.doc;
}

function signatureOf(doc) {
  return JSON.stringify({
    at: doc.at,
    nodes: doc.nodes.map((n) => [n.id, n.title, n.kind, n.note, n.color, n.w, n.h, n.spec || null]),
    edges: doc.edges.map((e) => [e.from, e.to, e.label, e.port]),
  });
}

function render(doc) {
  graph.clear();
  nodeIndex.clear();
  for (const piece of doc.nodes) {
    const node = new PieceNode(piece);
    graph.add(node);
    nodeIndex.set(piece.id, node);
  }
  renderStats();
  canvas.setDirty(true, true);
  if (!state.fitted) { fit(); state.fitted = true; }
  if (state.selectedId) {
    const still = doc.nodes.find((n) => n.id === state.selectedId);
    if (still) renderEditor(still); else closeEditor();
  }
}

function renderStats() {
  const doc = state.doc;
  const n = doc ? doc.nodes.length : 0;
  const e = doc ? doc.edges.length : 0;
  const when = doc && doc.at ? new Date(doc.at).toLocaleTimeString([], { hour12: false }) : '—';
  statsEl.innerHTML = `<span class="chip"><b>${n}</b> pieces</span><span class="chip"><b>${e}</b> links</span><span class="chip">saved <b>${when}</b></span>`;
  footEl.textContent = n
    ? 'click a piece to edit its fields · drag to move · positions save themselves'
    : 'blank · say the first piece and it appears';
}

async function load() {
  try {
    const doc = await getDoc();
    const sig = signatureOf(doc);
    if (sig === state.signature) return;
    state.signature = sig;
    state.doc = doc;
    render(doc);
  } catch (err) {
    errEl.style.display = 'block';
    errEl.textContent = `vision map unavailable: ${err.message}`;
  }
}

/* ── the editor ────────────────────────────────────────────────────────────────────────────────────────────── */

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function fieldRow(field, piece) {
  const spec = piece.spec || {};
  const raw = field.key === '__note' ? piece.note : spec[field.key];
  if (field.type === 'bool') {
    const on = raw === true;
    return `<div class="field" title="${esc(field.hint || '')}">
      <label>${esc(field.label)}</label>
      <button class="toggle ${on ? 'yes' : 'no'}" data-toggle="${esc(field.key)}">${on ? 'yes' : 'no'}</button>
    </div>`;
  }
  const value = raw == null ? '' : String(raw);
  if (field.type === 'lines') {
    return `<div class="field block">
      <label>${esc(field.label)}${field.hint ? ` <span class="hintline">${esc(field.hint)}</span>` : ''}</label>
      <textarea data-key="${esc(field.key)}" data-type="lines" spellcheck="false" placeholder="one line per entry">${esc(value)}</textarea>
    </div>`;
  }
  const type = field.type === 'number' ? 'number' : 'text';
  const step = field.type === 'number' ? ' step="any"' : '';
  return `<div class="field ${field.primary ? 'key' : ''}" title="${esc(field.hint || '')}">
    <label>${esc(field.label)}</label>
    <input type="${type}"${step} data-key="${esc(field.key)}" data-type="${esc(field.type)}" value="${esc(value)}" title="${esc(value)}" spellcheck="false" autocomplete="off">
  </div>`;
}

function renderEditor(piece) {
  state.selectedId = piece.id;
  const kind = KINDS[piece.kind] || KINDS.note;
  const sections = kind.sections.map((section) => `
    <div class="group ${section.primary ? 'key' : ''}">
      <div class="kicker">${esc(section.title)}</div>
      ${section.fields.map((f) => fieldRow(f, piece)).join('')}
    </div>`).join('');

  const saved = state.doc && state.doc.at ? new Date(state.doc.at).toLocaleTimeString([], { hour12: false }) : '—';
  panel.innerHTML = `
    <div class="panelhead">
      <div>
        <div class="kicker">${esc(kind.kicker)}</div>
        <h2>${esc(piece.title)}</h2>
        <div class="pid">id ${esc(piece.id)} · ${esc(String(piece.kind || 'note'))}</div>
      </div>
      <button class="x" data-close title="close">✕</button>
    </div>
    <div class="group">
      <div class="kicker">title</div>
      <div class="field"><label>name</label><input data-title value="${esc(piece.title)}" spellcheck="false" autocomplete="off"></div>
      ${piece.kind === 'note' ? `<div class="field"><label>note</label><input data-note value="${esc(piece.note || '')}" spellcheck="false" autocomplete="off"></div>` : ''}
    </div>
    ${sections}
    <div class="saved">saved <b>${saved}</b> · every change writes the json on the right</div>
  `;

  panel.querySelector('[data-close]').addEventListener('click', closeEditor);
  panel.querySelector('[data-title]').addEventListener('change', (ev) => {
    const value = ev.target.value.trim();
    if (value) savePiece(piece, { title: value });
    else ev.target.value = piece.title;
  });
  const noteEl = panel.querySelector('[data-note]');
  if (noteEl) noteEl.addEventListener('change', (ev) => savePiece(piece, { note: ev.target.value }));

  panel.querySelectorAll('[data-key]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.dataset.key;
      const type = input.dataset.type;
      let value = input.value;
      if (type === 'number') {
        value = Number(input.value);
        if (!Number.isFinite(value)) { input.value = (piece.spec || {})[key] ?? ''; return; }
      }
      saveSpec(piece, key, value);
    });
  });
  panel.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.toggle;
      const current = (piece.spec || {})[key];
      saveSpec(piece, key, current !== true);
    });
  });

  panel.classList.add('open');
  document.body.classList.add('panel-open');
  resizeCanvas();

  // if the editor now covers the piece it belongs to, bring it back into view
  const node = nodeIndex.get(piece.id);
  if (node) {
    const scale = canvas.ds.scale;
    const left = (node.pos[0] + canvas.ds.offset[0]) * scale;
    const right = (node.pos[0] + node.size[0] + canvas.ds.offset[0]) * scale;
    if (right > canvasEl.clientWidth - 20 || left < 20) {
      canvas.centerOnNode(node);
      canvas.setDirty(true, true);
    }
  }
}

function closeEditor() {
  const id = state.selectedId;
  state.selectedId = null;
  panel.classList.remove('open');
  document.body.classList.remove('panel-open');
  const node = id ? nodeIndex.get(id) : null;
  if (node) canvas.deselectNode(node);
  resizeCanvas();
}

function resizeCanvas() {
  canvas.resize(canvasEl.clientWidth, canvasEl.clientHeight);
  canvas.setDirty(true, true);
}

function applyPiece(fresh) {
  const node = nodeIndex.get(fresh.id);
  if (!node) return;
  node.piece = fresh;
  node.title = fresh.title;
  node.boxcolor = accentOf(fresh);
  node.data = fresh;
  canvas.setDirty(true, true);
}

async function savePiece(piece, patch) {
  try {
    const doc = await post({ op: 'update', id: piece.id, patch });
    const fresh = doc.nodes.find((n) => n.id === piece.id);
    if (fresh) { Object.assign(piece, fresh); applyPiece(piece); renderEditor(piece); }
  } catch (err) {
    errEl.style.display = 'block';
    errEl.textContent = `could not save: ${err.message}`;
  }
}

async function saveSpec(piece, key, value) {
  const spec = { ...(piece.spec || {}), [key]: value };
  await savePiece(piece, { spec });
}

/* ── interaction ───────────────────────────────────────────────────────────────────────────────────────────── */

let moveTimer = null;
canvas.onNodeMoved = (node) => {
  state.lastMove = Date.now();
  const p = node.piece;
  clearTimeout(moveTimer);
  moveTimer = setTimeout(async () => {
    try {
      await post({ op: 'move', id: p.id, patch: { x: Math.round(node.pos[0]), y: Math.round(node.pos[1]) } });
      p.x = Math.round(node.pos[0]);
      p.y = Math.round(node.pos[1]);
      state.signature = signatureOf(state.doc);
      renderStats();
    } catch (err) {
      errEl.style.display = 'block';
      errEl.textContent = `could not save that move: ${err.message}`;
    }
  }, 350);
};

canvas.onNodeSelected = (node) => {
  renderEditor(node.piece);
};

canvas.onNodeDeselected = () => {
  if (!state.selectedId) return;
  closeEditor();
};

function fit() {
  const nodes = graph._nodes;
  const vw = canvasEl.clientWidth;
  const vh = canvasEl.clientHeight;
  if (!nodes.length) {
    canvas.ds.scale = 1;
    canvas.ds.offset = [vw / 2, vh / 2];
    canvas.setDirty(true, true);
    return;
  }
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.pos[0]);
    minY = Math.min(minY, n.pos[1]);
    maxX = Math.max(maxX, n.pos[0] + n.size[0]);
    maxY = Math.max(maxY, n.pos[1] + n.size[1]);
  }
  const pad = 90;
  const w = maxX - minX + pad * 2;
  const h = maxY - minY + pad * 2;
  const scale = Math.min(vw / w, vh / h, 1.15);
  canvas.ds.scale = scale;
  canvas.ds.offset = [vw / (2 * scale) - (minX + maxX) / 2, vh / (2 * scale) - (minY + maxY) / 2];
  canvas.setDirty(true, true);
}

$('#fit').addEventListener('click', () => fit());
window.addEventListener('resize', () => resizeCanvas());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.selectedId) closeEditor();
});

setInterval(() => {
  if (document.hidden) return;
  if (Date.now() - state.lastMove < 1200) return; // a drag in flight is the operator's, not ours to overwrite
  load();
}, 4000);

window.__vm = { graph, canvas, state, load, fit, post, saveSpec };
canvas.resize(canvasEl.clientWidth, canvasEl.clientHeight);
load();

# LiteGraph — the shelf, drawn from its own surfaces

A read-only door on **:8150** that renders the Hydra V2 shelf as a live graph.

    node server/main.js --port 8150 --host 0.0.0.0

Open `http://127.0.0.1:8150/`.

## What it draws

- every module in the instance tree: doors with their port and live `/health`, libraries grey with no port
- edges read out of each module's own source (`host:port` references) — an arrow exists only where a file names it
- layers for the Services catalog, State branches (with age), the LAN from Mirror, and non-door ports
- disagreements between the four sources, counted and listed: a door that answers but is not declared, a declared
  door that does not answer, a published row that is stale

## What it does not do

It starts, stops, books, claims and writes **nothing**. It is a surface over `/api/map`, which merges:

| source | read from |
|---|---|
| module identity | `module/<Name>/join.json`, `package.json` |
| the shell's promise | `Basic_App/electron/main.cjs` `DOOR_TABLE` |
| the node's own word | `node.<ref>.doors` in State |
| what is answering | `GET :<port>/health`, ProcessWrapper `/api/processes` |

## Routes

- `GET /health` — `{ok, door, port, sources, lastBuildMs, nodes, edges}`
- `GET /api/map` — the graph document (`?fresh=1` bypasses the 2.5 s cache)
- `GET /api/modules` — what the instance tree says, independent of the live merge
- `GET /api/branch?name=node.<ref>.<branch>` — a branch's live content, proxied so the pane never needs CORS

## The blank sheet — `/visionmap`

A second page, deliberately unrelated to the shelf: **it starts empty and stays empty until a piece is named.** No
columns, no probes, no layers — just a canvas where one idea at a time can be put down as a labelled box and moved.

- pieces live in `data/visionmap.json`, one object each (`id · title · kind · spec · color · x · y · w · h`)
- a piece's `kind` decides its editor and its ports; `note` is a title + text, `gpu` carries the full spec sheet,
  `pc` adds a five-slot **gpu array** input and one output, `pm` (process manager **and resource manager** — one module)
  takes `MAIN`, `LAZY` and the pc's resource feed, and outputs to state, the scheduler and the services it starts,
  `module` carries **api info** (base url, protocol, port, version, endpoints) out to a state node, `launch` carries the
  boot list as **two arrays** — instructions (into the phoenix cycle) and modules (into MAIN) — the `events` piece
  (**Event Handler**) takes phoenix's tick and owns the **poke fan-out** to the modules, `service` is one thing being
  run (provider, command, stream path, interval, the tiny snapshot fields) with a **stream** out and a **snapshot** out
  — state keeps the snapshot and the one before it, `lan` is the **LAN state**: the parent of this node's state, with
  the other nodes as children, its children leaving from the bottom edge straight into the node state below it,
  `view` is the **display** (one input: a wrapper's console stream), `echidna` is the **agent** (session manager +
  diaries) and exists once per level — local, lan — like the cycle and the scheduler, `phoenix` (**LOCAL Phoenix
  Cycle**) takes the launcher, the state branch and the **parent clock** and emits a **cycle**, `scheduler`
  (**Local Scheduler**) takes the cycle, the resources and its **parent**, and `state` is a
  **directory node**: seven inputs (a `PARENT` slot plus six plain `in` slots), a `CHILDREN` `text[]` output, and
  **key=value** pairs. The fields and ports are declared in `KINDS` / `PORTS` at the top of `public/visionmap.js`
- **every module is recursive.** Each card carries its level at the bottom-right — `LOCAL` or `LAN` — and the same
  kind repeats one level up. The only new thing per level is a **governs** edge: parent level → child level, straight
  down onto the child's top-right corner. Phoenix: the LAN clock (10 min default) triggers and may override the local
  cycle, the local syncs up. Scheduler and Echidna follow the same rule — local first, a LAN instance the moment a LAN
  exists.
- a link carries a slot index **on both ends** (`{from, to, port, outPort}`), so a GPU lands in `gpu 1..5` of a PC and a
  service's stream and snapshot leave from two different pins; `POST {op:'link', port:2, outPort:1}` moves either end
- **VRAM is the only value a scheduler can act on**; the rest of a GPU's spec is labels, and the editor says so
- `GET /api/visionmap` reads the sheet; the pane polls it every 4 s, so a piece added from outside appears while you watch
- `POST /api/visionmap` is the only writer: `add · update · move · remove · link · unlink · reset · replace`
- `add` and `update` accept a flat `spec` (strings, finite numbers, booleans; ≤60 keys, no nesting) and clamp every value
- `add` refuses a piece with no title — the door does not invent content to fill the page

Example, exactly what the agent runs when you name a piece:

    curl -s -X POST http://127.0.0.1:8150/api/visionmap \
      -H 'content-type: application/json' \
      -d '{"op":"add","node":{"title":"the shelf needs a door","note":"one per capability, nothing runs unseen"}}'

## Gate

    node server/selftest.mjs

Runs against the live shelf and asserts the invariants the pane relies on (unique ids, placed nodes, edges naming
known nodes, a door that answers, branches under this node's ref). The pane itself is `public/`; LiteGraph is vendored
in `public/vendor/` (MIT, see `LITEGRAPH-LICENSE`) so the door has no build step.

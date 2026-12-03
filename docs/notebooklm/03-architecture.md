# Architecture — how the pieces fit

Hydra is a set of small servers on one machine, plus a way for those machines to describe themselves to each
other. This chapter explains the layers, the ports, the request path, the failure path, the boot path, and the
places where the design is still a seam.

## The three layers

At the bottom is the process layer. ProcessWrapper owns every child process on a node. Nothing else may spawn. It
gives each child a row in one table and an append-only text file of its own, streams the output, accepts stdin,
and kills with escalation. The table is the ground truth for "what is running on this box", and the stream file is
the ground truth for what the child said. The RAM buffer is a convenience; when it sheds text, the record says so
and the file still holds everything.

Above that is the module layer. Each module is a door: a small HTTP server with its own port, its own page, its
own data directory, and usually an MCP endpoint. A door is self-describing. It carries a `join.json` with its name,
kind, port, start command, and whether it is wired at boot. It usually carries a `help.html` that says what it
owns, what it refuses, and how to read it from an agent. It usually carries a self-test that proves it in
isolation.

Above that is the information layer. State is a bulletin board of named branches. A branch is a dotted path, owned
by one registrant, holding whatever that registrant is authoritative about. There is no schema at the board level;
the entry describes its own shape. By default State boots blank and holds entries only as long as their registrant
lives; this node runs it with an optional board file that replays the last board at boot, which is a replay aid and
not the truth.
Readers pull, with marks, and assemble what they need.

The LAN layer is the same code at a higher scope. A LAN State door holds `lan.*` and `scope.*`. A LAN Phoenix cycle
holds the fleet's upkeep book. Mirror is the reader that folds the node registries into one object. The LAN is not
a second product; it is the same pattern one rung up.

## The port map

Ports are hardcoded, and the map is the fastest way to understand the shelf. On this node:

ProcessWrapper is 8125. Event_Handler is 8126. State is 8127. Services is 8128. ResourceManager is 8129. The
app's own shelf API is 8130. Join is 8131. Scheduler is 8132. Menu is 8133. SessionDiary is 8134. Train of Thought
is 8135. StateResolver is 8136. Mirror is 8137. Echidna is 8138. Tell Mom is 8139. Access is 8143. TTS is 8144.
Phoenix is 8146. MinerState is 8147. The LAN State is 8148. The LAN Phoenix is 8149. LiteGraph is 8150.
HermesService is 8151. The phone portal is 8888. The help site is 8199.

Outside the launch table, the optional doors declare: AudioIn 8161, VideoIn 8162, AudioOut 8163, WakeWord 8164,
FirstRun 8166, StateFromFile 8167, AppPlug 8168, CommsNode 8160, Store 8160, PhoenixCycle 8161, StateToFile 8151,
Monitor 8157. The collisions in that list — 8160 twice, 8161 twice, 8151 twice — are real and are discussed in the
chapter on drift.

The app's table has twenty-two rows. Every one answered its health route on the evening of 30 November. The
optional doors did not, because they are not in the table; they are started by hand when needed, or by Join when
something asks for them by name.

## The request path

A person opens the Menu on 8133. The Menu is a page, not a database. It reads the Services catalog on 8128 and
State on 8127 (the node tree's only source), and it draws two things: the node tree, with one row per machine,
and the service rows, with one row per thing this node can make. The words in a row are the words in the service file; the Menu copies no
description and stores nothing.

The person clicks a service. The Menu builds an inputs form from the fields the service declares and books a job
on the Scheduler at 8132. The Scheduler writes the job to its book, returns an id immediately, and admits one job
at a time. The book records the service, the inputs, the steps, the dependencies between steps, the created time,
the started time, the finished time, the runner, and the result. The Scheduler publishes the queued and running
state to State, so a reader can see the node is busy without asking it anything. The status line on 8132 is built
from real facts: the node ref, the GPU, the idle service, the mining rate, the parked AI processes, the count of
queued jobs.

Then the seam. The runner shipping today is a dummy. It records `executed: false` and a note that says, in plain
words, that nothing was executed; in a real run this is where the service would start with its declared inputs.
Sixty-one jobs have gone through that seam. Fifty-nine are marked done, two cancelled, none failed. The book is
real; the execution is not.

When a real runner replaces the dummy, the shape is already decided. It asks the ResourceManager on 8129 for the
resources the service declares: GPU, VRAM, RAM, cores, disk. The ResourceManager reads the node's actual hardware
— CPU, RAM, GPUs with honest VRAM, disks, shared folders, observed GPU processes — and keeps bookings in one JSON
file, written whole or refused whole, with the holder named. It will not accept a double booking; one app per GPU
is the only hard rule. Enforcement is voluntary, and the module says so.

Then the runner asks ProcessWrapper to launch the child. The child gets a row, a stream file, and a stop button.
The runner can follow the stream over SSE, feed stdin, and kill. When the child exits, the exit code is recorded.
The result can carry artefact paths and digests. The service's declared output shape decides what the receipt
looks like.

Events are fired through Event_Handler along the way. A module registers a named event at boot; any hand fires it
by name; the log records the firing, the outcome, and who fired it. The same path serves a person's click and an
agent's call. The palette — the declared list of event names — lives in `data/palette.json`.

## The state path

State is the information spine. Its API is small: register an object under a dotted-path name; pull it back whole
or as a delta past a mark; discover what is held; drop it; follow a link; walk the tree; subscribe to the stream.

The laws are more important than the routes. Entries describe themselves: size, shape, owner, tier, parent, whether
they have a recipe, whether they have a render map, whether they have an update map. A registration lives as long
as its registrant. A pull is two-sided: the source advertises a speed, the requester renders at its own speed. A
delta is applied to what the reader assembled last time. A gap in one field is a warning, not a failed read.

Ownership is the coherence rule. A registration names an owner. A write from a different owner is refused with
`409 not_owner`, and the refusal says who owns the branch and how to take it over. A takeover is declared, not
snuck. This is not authentication; anyone may lie about a name. It is a way to make "who is allowed to change
this" visible in the same place as the value.

The node's own identity is a subtree. StateResolver registers `node.123` with what the box is, what it answers on,
and a heartbeat that never stops. It registers `node.123.cycle` with a monotonic cycle number and a fill
percentage. It registers `node.123.observed.<peer>` with its opinion of each peer: the cycle it last saw, when it
saw it, and a verdict of alive, stalled, or gone. That observation is an opinion, not truth about the peer, and it
is never written into the peer's branch. The three verdicts use hysteresis: a missed pull is not a death.

The root claim is the coordination point. One node holds the root role, and the role is a claim with a lease, not
a server. The root holds only links — `node.<ref>` to a door URL — not values, not history. A cold boot with no
root nominates itself within about two seconds, and two blind claimants settle by lowest ref without losing
anything. When the root dies, a survivor claims and rebuilds the pointer table from Join members. The resolver
answers a path like `root_state.node.123.makesnodifference` with a live value in one hop per link, more hops
allowed, and a typed absence — absent, unreachable, timeout, cycle — instead of a stale value.

The State v2 additions are live: links as values with a `links: only` mode, tier and parent on every registration,
a `/api/state/tree` verb that answers up and down in one call, and ProcessWrapper publishing `pm.root`,
`pm.commands`, and one `pm.processes.<id>` per life into State. That last piece is what makes the process table
visible to a reader that never asks ProcessWrapper directly.

The tree is the next train. The intent is one object addressed by path: `state.nodes.<ref>.<child>`. Each node
registers its own subtree in its own State; a reader takes the member list from Join and pulls each member with
its own marks, assembling the tree locally. Done means a node's subtree exists at boot at N=1, a reader assembles
N peers in parallel without hanging on a dead one, and the Menu shows every head with its Phoenix cycle counter.
No central server, no push, no lease, no TTL. The State v2 tree verb is the foundation; the full recursive tree is
not finished.

## The LAN path

Mirror is the reader. On every tick it pulls a handful of known entry names from this node's State and from the
State of every registry it is allowed to see. It folds each set of answers into one node object, and serves the lot
as a single LAN object: `api/lan.json`, a markdown brief, and one route per node. It holds no truth and has no
writes. Stop it and every node keeps publishing, keeps working, and nothing is diminished except the view.

The LAN State door on 8148 is the same State code with a different data directory and a different scope. It holds
`lan.node.<ref>`, `lan.fleet`, `lan.miners`, `lan.cycle`, `lan.entry.<id>`, `scope.self`, and `scope.children`. It
holds no facts of its own; Mirror and the LAN Phoenix republish into it every refresh, so it refills in one tick after a restart and
needs no file. That is why the LAN State can die without taking anything with it: it is derived, and it says so.

The LAN Phoenix on 8149 is the same Phoenix code with `PHOENIX_DATA=data-lan` and a state URL pointed at 8148. It
runs the fleet book: miner liveness checks, the resource-unusual check, the fleet version sync, the Echidna session
recycle, the agent liveness checks. Every run leaves a receipt. It writes `lan.cycle` and `lan.entry.<id>` into the
LAN State. A node Phoenix on 8146 runs the node book: the Train of Thought brief probe, the session debt check, the
session advance, the scheduler beat, the FirstRun door liveness, and two agent checkups. Both are the same code;
only the data directory and the state URL differ. That is the tier model expressed as a row environment, not as a
second program.

## The upkeep path

Phoenix does not know what maintenance is. It is a registry that runs entries their owners register, the same way
Event_Handler dispatches events and ProcessWrapper owns processes. An entry names its owner, its kind, its trigger,
its action, its port, its lease, its receipt file, and whether it is enabled.

The trigger is declared, never inferred: every, cron, on an event, or after a DAG ref. No trigger means no entry.
A trigger that cannot be evaluated is a refusal at registration time, not a silent no-op at three in the morning.
Every run leaves a receipt: id, cycle, started, ended, outcome, changed, error. A lease bounds the action; an
overrun is cancelled and recorded as a failure. One slow action cannot starve the cycle.

The two surfaces rule is the visibility law applied to upkeep. A registration is not valid until both a `tick()`
and an HTTP port are declared, even if the port does nothing but report `{ok, lastReceipt}`. A thread-only entry
is a background process nobody can see; a port-only entry needs a caller to remember it. Both surfaces, always.

An empty registry is correct on a fresh install. Nothing is pre-registered just in case. The registry reflects real
maintenance or it is empty. Past about twenty inter-dependent entries, the plain list stops being readable and a
node graph is the honest UI; the entry format is already a graph, because `after` is an edge, so the UI can arrive
later without a data migration.

## The boot path

A cold boot is a wave, not a sequence of independent starts. The launcher checks the app's own port. If it answers,
the window adopts the live doors; nothing restarts. If it does not, the window raises ProcessWrapper first, then
walks `DOOR_TABLE`, starting each door through ProcessWrapper and waiting for its port to answer. It raises the
watchdogs the same way. It logs what actually happened, not what was hoped for.

The measured cold boot on this box, recorded in the launcher notes, is twenty-two to twenty-six seconds to the
full door set and the app. Warm is instant. The remaining delay is suspected to be cold file cache and Defender;
the measurement plan is to re-time a warm boot of the same table and compare, because if warm is five seconds and
cold is thirty, the cost is the filesystem and no door tweak touches it.

There is a second launch path: `shelf-headless.mjs`. It raises nine doors — State, Services, ResourceManager, Join,
StateResolver, LAN State, LAN Phoenix, Scheduler, and Menu — without the window. That is enough to have a board, a
catalog, a resolver, a LAN rung, a book, and a way in. It is not enough to have the Event door, the diary, the Train
of Thought, the Mirror, Echidna, Tell Mom, the node Phoenix, Access, MinerState, HermesService, LiteGraph, or the
portal. The house rule says a door belongs in both tables; the code currently disagrees.

## The agent path

Every door is also an MCP server, usually at `POST /mcp`. The Event_Handler exposes nine tools, most of them
zero-argument: list events, trigger an event, read the log, purge the log, and the Hydra boot, doors, monitor,
Phoenix, and Train of Thought reads. ProcessWrapper exposes thirteen tools covering launch, list, output, follow,
stdin, kill, saved commands, and the process lives as resources. The other doors expose their own tools. The point
is that an agent does not need a prose brief to discover the fleet; it calls a tool and reads the answer. A small
local model can do the same, because the tools are shaped as easy buttons, not as a command language.

Hermes is the agent runtime on each node. HermesService answers whether Hermes is installed, at what revision,
whether it is running, and whether the brain it points at is a local llama.cpp model or a cloud provider. It reads
the node's own `%LOCALAPPDATA%\hermes\config.yaml`; a base URL on 127.0.0.1, localhost, or a 192.168 address means
a GGUF is answering on this box or on the LAN, and anything else is a hosted provider. It is read, never guessed,
because "local model picked" is exactly the kind of claim that must be provable.

Echidna is the agent's face. It is its own door because the conversation outlives the Menu window. Its talk pane is
an honest clone of the agent's real session: turns, tool lines, timestamps, which session answered. Easy Mode is
beside it, never instead of it: one big question, tappable answers, a declared list of launch buttons, media, and
the honest state of speech. The thread survives a restart because it is a file, not memory. The agent answers
through a named Hermes session, and the door does not care whether the session is a cold start per message or a
long-lived process.

Train of Thought is the durable intention store. It is not a job log. A scheduler run creates no node; an image
render creates no node. A node is an intention that outlives a session: why it exists, what it waits on, the
ordered actions left, and an append-only trail of who touched it. `/api/next` reads the DAG and hands back the node
that is actually takeable now: active, unclaimed, with every dependency closed and an action written down. The
frontier brief is generated on every save; it is the session's starting point.

## The failure path

A wrapper publishes its state through Contract into `agent.<ref>.<wrapper>` on State. The payload has a state from
a fixed set, an error code from a fixed vocabulary, a fix of one of four kinds or none, and a `needs_human` flag.
An unplanned failure becomes `UNKNOWN` and escalates.

Phoenix reads the entry. If it declares a fix, Phoenix may spend one agent turn on it, at most once every ten
minutes. If it does not, Phoenix tells Tell Mom, whose pane channel appends a note to Echidna's thread. A failed entry is never
improvised into a different fix; the fix is part of the declaration, and an unknown fix kind is refused at publish
time.

A door that does not answer its port is named `LATE`. One relaunch is allowed; after that it is reported, not
looped. The report is supposed to land under the node root, `node.<ref>.errors.<source>.<object>`, and the LAN view
is supposed to resolve those into `nodes[].errors` for the LAN Phoenix to ping. Neither exists yet: no `errors`
branch is on 8127, Mirror's `lan.json` `nodes[]` has no `errors`, and the LAN Phoenix does not call node `/api/tick`.
What is live is a Phoenix receipt, `lan.entry.<id>` on the LAN board, and a Tell Mom alert that posts to Echidna's
pane and to Discord. The State board has no single `error` branch yet — the operator has named that as the missing
piece. The Monitor says "phoenix is not answering" when it is not. The Menu shows a node as gone, stalled, or absent
instead of inventing a last value. The miner adapter returns a typed reason when a miner API is unreadable, never
zero hashes. The State reader returns a typed absence — absent, unreachable, timeout, cycle — instead of a stale
value.

## The security boundary

Inside the LAN, there is no security. No TLS, no credentials, everyone equal. The only gate is visibility: you can
see what is running and who is doing it. The Access agent is the deliberate exception in privilege, not in
authentication: it runs as SYSTEM because it must, it binds openly because the LAN is the trust boundary, and the
door that talks to it holds no privilege itself so that a door cannot silently become a second way into every
machine.

At the edge, INTP/1 puts the authority surface: every door is the perimeter, the interior is never trusted to
check anything, egress caps at the door, and there is no shell structurally. That is the design for talking to
another household's LAN. It is not built.

## The seams, named

The architecture is coherent, and it is unfinished in specific places.

The Scheduler's runner is a dummy. The service install block is declared but not executed. The installer from zero
does not exist. The inter-node relay does not exist. StateToFile and StateFromFile exist but are not in the launch table.
Store exists but is not running. The recursive tier model is design. The display that renders State by template is
design. The headless launch table is incomplete. Three port collisions exist in declared files. The process table
and the listener set disagree about a handful of doors.

None of those seams is hidden. Each one has a name, a place in the repository, and usually a Train of Thought ref.
That is the architecture's most unusual property: it is designed to be honest about what it is not.

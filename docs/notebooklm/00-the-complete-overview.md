# Hydra V2 — the complete overview

Written on the evening of 30 November 2026, on the controller node called 123, from the live system rather than
from memory. The repository is `C:\AI\hydra-local`. The build is roughly day one hundred and twenty-four of a
three-hundred-day project, counting from the old README's own note that 6 November was about day one hundred. That
README is archived at `docs/obsolete/README-2026-11-06.md`; its numbers and module names are historical.

This is the whole thing in one pass: what Hydra is trying to be, the rules it follows, how the pieces fit, every
module in brief, what is actually running tonight, what exists only as intent, and where the thing is honestly
drifting.

---

## 1. The one-sentence version

Hydra is a home-LAN operating layer for spare computers: every machine runs a shelf of small, self-describing
doors, every door publishes what it owns, and any person or agent on the network can see the whole house and ask
it to make something without a cloud account, a central server, or a middle man.

The old README puts the ambition in one line: *any app on this LAN should appear on every node's menu as a service,
one user, zero security, karma instead of money.*

## 2. What Hydra is not

It is not a product yet. There is no installer that turns a fresh machine into a node, no release, no supported
way to run it. The old README opens by saying so: this repository is a construction site. If you clone it expecting an
app, it will not work for you.

It is not a cloud service and it does not want to be one. Nothing leaves the room unless a service explicitly
calls out. There is no account, no subscription, and no vendor in the middle.

It is not a marketplace. Karma is not money. It is a local priority signal, declared on a service advert, and
nothing in the code computes or enforces it yet. There is no payment path anywhere in the design.

It is not secure in the ordinary sense, and that is deliberate. Hydra's interior is one user and zero security: no
TLS, no credentials, everyone on the LAN equal. The only legitimate gate is visibility. The design's answer to
the obvious danger is to put the entire authority surface at the edge, at a door, and to keep the interior
assumed-trusted but unreachable from outside. The old README says plainly: never expose these ports to the internet
as it stands.

It is not a central server. Hydra version one had one; it lived on the machine at 192.168.1.100 and it is gone.
Version two inverted the model: each node keeps its own State registry, publishes its own facts, and readers pull.
A Mirror on any node can assemble the whole LAN, and its death costs nothing because it holds no truth.

## 3. The intent

The premise is written in a design note from 3 November: *generous people offering spare computers.* That is the
economic and social picture. A house, or a few houses, have machines sitting idle: old gaming PCs, laptops with
small cards, a rig with a good GPU, a box with 280 gigabytes of RAM and no useful GPU. Hydra's job is to turn
that pile into one coherent thing that can be asked for work.

The operator's own frustrations are the requirements. He is done being the middle man between his machines: *I am
all done playing middle man every time — I waste hours.* He wants to run a command on any node and read the
console back without walking to it, ssh-ing in, and remembering which box has which address. He wants the machine
to tell him when something is wrong, not the other way around. He wants a normal person to be able to walk up to a
screen, say one word, and get an answer, without reading five pages of agent output. And he wants to sell a spare
980 Ti by having that node make its own advertisement, using only the Hydra app running on it.

There are three concentric ambitions, and it helps to keep them separate.

The first is the node. A single Windows machine becomes a Hydra node when it runs a shelf: a folder of doors, each
with its own port, its own page, its own data directory, its own self-test, and its own MCP endpoint. The node can
describe itself, prove itself, and be driven by a person or an agent.

The second is the LAN. Every node publishes its own state into its own registry. Any reader can pull the members
from Join, pull each member's State, and assemble the whole house. Services are catalogued once and advertised
everywhere. Maintenance is a registry of declared entries, not a pile of cron jobs. The operator sees the fleet
from one window, or from a phone.

The third is the network of LANs. The document `docs/spec/INTP-1.md` describes an Inter-Network Transaction
Protocol: outbound-only, store-and-forward envelopes between home LANs that are both behind double NAT, capability
manifests instead of commands, leases instead of permissions, and karma as a local priority signal. That document
is a proposal. No implementation exists. It matters because it explains the shape of the lower layers: why
authority lives at the door, why nothing is pushed, why a receipt is a claim the sender verifies, and why the
system refuses to have a shell.

## 4. The shape: shelf, door, branch

A *shelf* is the collection of modules on one node. A *door* is one module that answers on a port. The word is
deliberate: a door is an opening into the node, not the node itself. Each door owns one folder under `module/`,
one port, one page, one `/mcp` endpoint, and one `data/` directory. It writes only its own branch of State. It
does not relay another module's facts.

A module folder carries its own `package.json`, its own `join.json` self-description, usually a `help.html` page
that explains what it owns and what it refuses, and usually a self-test. There are thirty-nine module folders
tonight. Twenty-nine declare themselves in `join.json`; thirty-five have help pages; eighteen carry a self-test.
One folder, `Core`, is empty: it is the old name of the door that is now StateResolver.

The window's launch table, `DOOR_TABLE` in `module/Basic_App/electron/main.cjs`, has twenty-two rows. A second
launch path, `shelf-headless.mjs`, has nine. That difference is real and is discussed in the chapter on drift.

## 5. A request's journey

Here is the path a normal request is meant to take, using the code that exists.

A person opens the Menu door on port 8133. The Menu reads two things: the Services catalog on 8128, which is a
folder of JavaScript data files, one per service; and State on 8127, which is the node tree's only source. The
Menu draws the node tree at the top and one row per service below it. The words in the row are
the words the service file already says; the Menu copies no description and stores nothing.

The person clicks a service row. The Menu builds an inputs form from the fields the service declares and books a
job on the Scheduler at 8132. The Scheduler writes the job into its book, returns an id while the job is still
queued, and admits one job at a time. It records what the job asked for, runs it through a runner seam, and
publishes the queued and running state to State so the rest of the LAN can see the node is busy without asking it.

This is the honest gap: the runner shipping today is a dummy. It executes nothing and says so in the result. The
wiring — submit, queue, run, status, the book, the status line — is real; the execution is a declared seam. A real
runner is meant to replace one file, not one route. Until that happens, a booked job is a receipt for a plan, not
a thing that ran.

When a real runner exists, the next steps are already shaped. It asks the ResourceManager on 8129 what the node
has — CPU, RAM, GPUs with honest VRAM, disks, shared folders — and asks it to book what the job needs. The
ResourceManager refuses a double booking; one app per GPU is the only hard rule. Then the runner asks
ProcessWrapper on 8125 to launch the child. ProcessWrapper is the only place on the box where a process may
begin. It gives the child a row in one table and a text file of its own, streams stdout and stderr back through
the same port that launched it, and offers a kill that escalates from graceful to a tree kill. Every child has a
close button, by process, by API, or the whole stack. Nothing runs invisibly.

Along the way, things that happen are fired as named events through Event_Handler on 8126. The event log records
what was fired, by whom, and whether it succeeded or threw. The same path serves a person's click and an agent's
call, so the log is the only place either can be checked against the other. State carries metadata notes, never
payloads: an event says something happened; State says what is true now.

The node's identity is published by StateResolver on 8136. On boot it registers this box's own subtree in its own
State — what it is, what it answers on, and a heartbeat that never stops — and then spends its life comparing that
beat with the same beat arriving from every peer. It is the only thing here that writes about a node, and it
writes only about the node it runs on. It also claims the root role when it is the lowest ref, and holds a table
of pointers.

Mirror on 8137 reads. Every tick it pulls a handful of known entry names from this node's State and from the State
of every registry it is allowed to see, folds each set of answers into one node object, and serves the lot as a
single LAN object: machine JSON, a markdown brief, and one route per node. It holds no truth and has no writes.
Stop it and every node keeps publishing, keeps working, and nothing is diminished except the view.

The LAN State door on 8148 is the same State code one level up. It holds no facts of its own; Mirror and the LAN
Phoenix republish into it, so it refills in one tick after a restart and needs no file. Above it, the LAN Phoenix on
8149 beats every ten minutes over a fleet book and writes `lan.cycle` and `lan.entry.<id>` into 8148. The node
Phoenix on 8146 does the same for this box's own upkeep.

The agent layer sits beside all of this. Train of Thought on 8135 holds the work that outlives a session: one node
per intention, with why it exists, what it waits on, the ordered actions left, and an append-only trail of who
touched it. `/api/next` reads the DAG and hands back the node that is actually takeable now. The frontier brief is
generated from the store on every save, and a new session starts by reading it and saying which refs it serves.
Echidna on 8138 is the agent's face: a talk pane that is an honest clone of the agent's real session, an Easy Mode
pane beside it with one big question and tappable answers, optional speech in and out. It is its own door because
the conversation outlives the Menu window; the Menu displays it, it does not contain it.

Tell Mom on 8139 is the one verb for telling the operator something. A caller names itself, says what it wants to
say, and gets back a verdict: sent to which channels, or muted for which reason. The Echidna pane is always a
channel; Discord is the phone channel, outbound only, one HTTPS POST per message, no gateway, nothing that stays
connected. Discord is a generic relay for now — a workaround until the cluster nodes work as the relay — not the
inter-node transport design. Every tell is recorded whether or not a transport took it. Nothing is silently dropped, because "I told
the operator" and "nothing happened" must be different sentences.

Access on 8143 is the operator's ask made a door: a command line in, the console back, from a node that already
holds the privilege. The door itself holds no privilege. It talks to an EchidnaAccess agent on port 8142 of each
node, which runs as SYSTEM under a Windows task. One install per node, ever; after that no UAC prompt and nobody at
a keyboard. A door that could elevate by itself would be a second, silent way into every machine on the LAN, so it
is deliberately not that.

## 6. The laws

The project's rules are not style advice. Each one exists because its absence already cost a session. The house
rules skill lists them; here are the load-bearing ones in plain language.

*Nothing runs invisibly.* Every long-running thing is a ProcessWrapper row: visible in the app, killable, with
output. A watchdog that cannot be seen is a bug, not a feature. A bare scheduled task or Startup-folder script is
the same violation in another costume. There are two launch tables, the window's and the headless one, and a door
belongs in both or it returns on one boot path and vanishes on the other.

*No bare autostart.* The client's door table is the launcher. A door left out of the table does not come back
after a reboot; it is not slow, it is absent. A launcher that cannot carry a row's environment cannot express a
tier instance at all, which is why the LAN Phoenix is a row with a different data directory rather than a second
program.

*Zero security, by design.* No TLS, no credentials, everyone on the LAN equal. Do not add a gate and call it
safety; a page that needs a secret cannot be opened from a phone in ten seconds. The only legitimate gate is
visibility. The answer to the danger is the edge: the door refuses anything not in a manifest, and there is no
code path from an envelope to a shell.

*Module everything.* One folder, one port, one page, one MCP endpoint, one data directory per door. A module that
cannot prove itself in isolation is unfinished.

*State is a bulletin board with per-owner branches, never a hub.* Each module writes only its own branch, from
facts it alone is authoritative about. Nothing relays another module's facts. A branch that must survive a reboot
needs a heartbeat; publish-on-change is a cache, not a fact. One name has one owner; a foreign write answers 409
not_owner with the sentence that fixes it; takeover is a declared hand-over. Status is read, never written: a green
dot is a heartbeat, grey is silence, and a file may assert neither.

*State boots empty.* It is a board, not a database. Anything durable goes to Train of Thought or to memories. A
gap must never stop a read: a malformed field produces a warning and a usable read; only a missing name or content
is fatal.

*The fleet pulls, never pushes.* A pull is initiated by the node, visible on it, and refuses a hash mismatch. A
push is an invisible mutation on someone else's machine. Shelf sync is pull-only; there is no rollback yet.

*Idle belongs to the Scheduler.* A work definition is not a process name: an idle server holding a model is
parked, not busy. The operator's rule on this box is thirty minutes of no GPU or AI activity before the miner may
resume, because a forty-five second grace stole the card mid-render and Windows reported the failure as a lost
device.

*Receipts, not claims.* Read back what you wrote: the door's health, the controller's revision, the file's bytes.
A 200 is not a result and a successful tool call is not a successful task. Every step carries a verify, and the
verify reads the version or the content, not the fact that a command exited zero. Measure, don't guess, and a
number without its conditions is a rumour with a decimal point.

*A second report of the same symptom means the hypothesis is wrong.* When a symptom survives a fix, change what
you are looking at — which element, which actor, which layer — and say which one the last attempt assumed.

*The controller owns failures.* A failed entry becomes a note in Echidna's thread; an agent turn is spent only when the
entry declares a fix, at most once every ten minutes. An entry with no declared fix is escalated, never
improvised. A door that does not answer is named LATE. One relaunch is allowed — a single crash is not a loop — but
a second failure is reported, not looped. The report is supposed to land under the node root,
`node.<ref>.errors.<source>.<object>` — the operator's `node_object_root_pointer.errors.sourceName.attachedObject` —
and the LAN view resolves it per node as `nodes[].errors`. The LAN Phoenix pings that tree every LAN cycle; the LAN
cycle overrides the node cycle but normally calls the node's `.tic()` from the LAN level. No `errors` branch exists
on 8127 yet. What is live is
the Phoenix receipt in `data/receipts/<id>.jsonl`, the LAN board's `lan.entry.<id>` with the last outcome and error,
and a Tell Mom alert whose pane channel posts into Echidna and whose Discord channel posts to the phone. There is no
single `error` branch in State that Echidna reads. The operator has named that as a requirement, and it is a gap.

*Every refusal names the fix.* An error that does not say what to do next is a dead end, not an error.

*No extra threads or processes unless it IS the service.* Concurrency must be bounded by construction: a fixed
table, one child per row, spawn once. Never a pool, a retry loop, or a dynamic enumeration whose ceiling nobody
can state. `Promise.all` is not a thread; it is one event loop, and the concurrency is the children that already
exist. The convincing sentence for more concurrency is: the ceiling is a constant in the source.

*When is the operator's call.* A service declares how it updates; it never decides when. Same for a reboot, a
mining resume, a task that fires on a schedule. Flag the risk class, not just the fix: when a change touches boot,
say what else stops working before being asked.

*Karma, not money.* No payment path anywhere. Karma is a local ranking of who gets served first when a node is
busy; it is not transferable, convertible, withdrawable, or a ledger asset. Contribution is recorded as facts, and
each network scores locally.

## 7. The modules in brief

This is the whole shelf in groups. The catalogue chapter gives each one more room and states whether it runs.

The shell and the table. **Basic_App** is the Electron shell that turns a shelf of servers into one window. It
starts or adopts every door, mounts the window through Electron_Wrapper, serves the shelf API on 8130, and owns
the settings that decide which tabs a person sees. It is the only process allowed to know the whole door table,
because it is the only one that has to start the rest. **Electron_Wrapper** is the generic window: tab strip,
native menu, tray, and an event channel out. It is content-blind; it maps an address to a pane and a label to a
menu item, and it is also its own demo app. **ProcessWrapper** is the only place a process may begin: one table,
one log file per life, stream copies, stdin, kill, saved commands, and an MCP face with thirteen tools. Its gate
runs four hundred and twenty-three checks. **Contract** is not a server. It is the shared vocabulary every
wrapper publishes: state, error code, the declared fix, and whether a human is needed.

The board. **State** is the generic registry: register any object under a dotted-path name, pull it back whole or
as a delta past a mark, discover what is held, drop it, follow links, walk the tree. By default it boots blank,
writes nothing to disk, runs no clocks, and remembers nobody; this node runs it with an optional board file that
replays the last board at boot, and the board is a replay aid, not the truth. **StateResolver** is the node's identity: it registers this
box's own subtree, heartbeats, observes peers, and claims the root role when it is the lowest ref. It is the door
on 8136; the old folder called Core is empty. **StateToFile** subscribes to the change feed and keeps one atomic
snapshot so a cold node can be handed its phone book back. **StateFromFile** replays that snapshot into an empty
registry, and refuses to overwrite a live owner's values. Both exist and neither is launched. **Store** is the
transactional document store: one file, revisions, tombstones, a full-text index, collections as namespaces. It
exists as a module and is not in the launch table. **Event_Handler** is where a name becomes an action: register,
trigger, log, with the palette declared in `data/palette.json`. It runs in-process inside the shell and also has
its own door on 8126, which is a deliberate duplication with two log files that must be reconciled before either
is trusted as the whole story.

The shelf. **Join** is the self-description and resolver: it reads each module's `join.json`, probes the ports
those files claim, and keeps two columns that never merge — *should*, what the files say, and *is*, what answered
just now. Its one act is resolution: asked for something declared but not answering, it asks ProcessWrapper to
start it and answers *starting*, so a lookup never says "not found" when the truth is "not started yet". It also
carries the offered population, the Services catalog, so "what can this machine do" is one question with one
answer. **Services** is the catalogue: one JavaScript data file per service, loaded as data and validated against
a schema, never executed. Each carries an advert, provider, variables, modes, needs, output, children, install,
and the two pages it produces: the ad that sells it and the inputs that gather what a run needs. It declares; it
never runs. **Menu** is the way in: the node tree parsed from State, one row per service, the advert beside it,
the inputs page on click, and one booking on the Scheduler. It starts nothing, stores nothing, copies no
description. **Scheduler** is the book of jobs: one at a time, queued, recorded, with steps and a runner seam. The
runner is a dummy; the book is real. **ResourceManager** is the register: what this node has, and what is already
taken. It schedules nothing and locks nothing; it refuses a double booking and names the holder. **LiteGraph** is
the shelf drawn as a live graph: doors as nodes, real callers as edges, state branches and services as layers. It
reads, never writes, and is currently parked as a direction rather than developed.

The LAN. **Mirror** reads State from this node and its peers, folds the answers into one LAN object, and serves it
as machine JSON, a markdown brief, and per-node routes. It holds no truth and has no writes. **Phoenix** is the
upkeep registry and beat: entries are registered by their owners, each with a declared trigger, an action, a port,
and a lease; the cycle re-checks the list every ten minutes, runs what is due, and leaves a receipt for every run.
It does not know what maintenance is; it runs what its owners registered. **PhoenixCycle** is the controller
variant that validates entries and holds them as desired state, reconciling onto the engine. It is not launched;
the engine is Phoenix. **MinerState** is the adapter for mining boxes that have no Hydra shelf: it reads each
declared node's miner API every fifteen seconds, normalises the answer, and registers `node.<ref>.miner` in State.
An unreadable miner is a typed reason, never zero hashes. **MinerConsole** runs a miner directly, streams its
console to the browser, and publishes a tiny state object with one step of undo. **FleetConsole** is the same
console wrapper around every remote miner: ssh pty in, console out, tiny state up. **Access** is the command door:
it runs a line on a node through the EchidnaAccess SYSTEM agent on 8142 and reads the console back, with an audit
trail. **HermesService** answers one question per node from facts the node reports: is Hermes installed, at what
revision, is it running, and is the brain a local llama.cpp or a cloud provider? It installs and updates over SSH
and publishes the answer into State.

The agent and the human. **Echidna** is the agent's face: the talk thread, Easy Mode, media, and optional speech.
It is its own door so the conversation outlives the Menu. **TrainOfThought** is the durable intention DAG: one
node per intention, deps, ordered next actions, an append-only trail, the frontier brief, and `/api/next` which
answers "what is next" from the graph, not from a clock. It is not a job log; a scheduler run creates no node.
**SessionDiary** reads Hermes' session store read-only, writes a static site of session pages that opens from
file://, asks dead sessions questions through the agent, and forks or restarts them. **Monitor** turns each Train
of Thought topic into a slide with its open questions and last messages, and one button that tells the operator
through Tell Mom. **TellMom** is the one notification verb with a policy and a receipt. **Portal** is the phone
face: one page on 8888 with a microphone and a text box, talking to this box's own Hermes instance, with three
sizes of the same truth — the answer, a spoken line, a six-word bite. **FirstRun** is what happens the first time
Hydra meets a machine: adopt an existing agent, probe the brain before trusting it, match services to measured
hardware, and refuse to overwrite an existing node file.

The senses. **AudioIn** records the microphone for a requested number of seconds and returns a 16 kHz mono WAV
plus RMS and peak, so a muted device reads silent instead of looking like a working one. **AudioOut** turns text
into speech and plays it in the room: piper when a voice is installed, Windows System.Speech when it is not, with
the answer naming the provider that spoke. **VideoIn** serves the camera as an MJPEG stream and JPEG snapshots,
with one ffmpeg child per viewer that dies with the connection. **WakeWord** watches for "are you listening" with
the Windows speech grammar and posts a hit to the hub. **TTS** is the speech door any node can host: Kokoro with
the cast's voices, Windows SAPI as the always-available fallback. **CommsNode** is the hub that can hear, see and
speak, assembled from the four small doors; it holds the sequence and the state, never the hardware. **AppPlug**
is the plug for programs that only know how to print: a manifest declares the namespace and how to read the
console, the adapter publishes one link into State, and `/api/resolve` answers with the value and the moment it
was seen. A quiet app answers stale, a dead one answers gone, never the last number.

The empty one. **Core** is an empty folder. It was the old name of the heartbeat and resolver; the door on 8136 is
StateResolver now. Its existence is a useful reminder that the docs lag the code.

## 8. What is built and running tonight

The spine is real. At about 8:20 p.m. Eastern on 30 November 2026, every one of the twenty-two doors in the
window's launch table answered its health route, plus the app's own API on 8130 and the help site on 8199.
State held one hundred and twenty-four branches on 8127. The LAN State held twenty-four branches on 8148.
ProcessWrapper had seventy-five process lives in its table, twenty-nine of them live. Mirror saw nine nodes and
counted five alive. MinerState could read eight miners out of nine. The Scheduler had sixty-one jobs in its book,
fifty-nine done and two cancelled, every one of them a dummy run that executed nothing. Phoenix had eight entries
on the node book, seven enabled, and had beaten one hundred and ninety-five times; the LAN Phoenix had ten
entries, all enabled, and had beaten five times. Services offered ten definitions on this node; the live fleet
advertised twenty-three. Access had eight nodes configured and four agents up. HermesService knew four nodes.

The fleet is uneven, and the system says so. The roster declares seventeen machines. Nine appear on the LAN in
some form; five are alive by Mirror's count. Seven are absent. Four are deliberately unmanaged. Eight miners
report readable numbers. This box, 123, was hashing PearlPow at about 24.2 terahashes per second with 114 shares
accepted and zero rejected at the moment of reading. The 980 Ti box answered nothing; its miner API was silent.
That is not hidden; it is a typed absence on the board.

The repository itself is about eighty thousand lines of JavaScript across the modules, one thousand two hundred
and seventy-four tracked files, and a clean working tree. The first commit in this clone is 6 November 2026. The
old README written that day said thirteen doors and forty-three MCP tools across seven of them; both numbers are now
stale, which is exactly why this pack quotes the live system.

The Train of Thought held eighty nodes: sixty active, one blocked, two open with no recorded next
action, three parked on purpose, and fourteen done. The board calls that sixty-one open intentions. The near-term layer
it describes was: the State tree, where each node registers its subtree and readers pull with marks; the memory
rule, three shapes with one rule, code goes to git and data does not; and State to file and State from file, with
persistence as two doors. The operator's review added a fourth: the State error section that Phoenix can point
Echidna at. The one waiting on the operator was *Salvage main*.

## 9. What is only intent

A great deal of the design is not code. The largest piece is INTP/1, the inter-network transaction protocol. It
describes four planes — transport, trust, authority, capability — and a lifecycle from request through validate,
decide, queued, running, receipt, with progress and cancel. It insists that transport is outbound-only and
store-and-forward, because two home LANs behind the same ISP cannot accept inbound connections; that authority is
a lease, expiring and revocable by silence, not a permission set; that a request addresses a capability manifest
entry, not an unbounded operation; and that karma is priority, not money. The v0 profile is deliberately small: one
relay channel, three verbs — say, summarise, ping — one manifest per node, single-use leases of at most three
hundred seconds, progress required over sixty seconds, digests on every artefact. None of it is implemented.

The relay is deliberately not described here. The word *broker* appears in INTP/1 as a protocol actor and in an
earlier Train of Thought node about Discord, but neither is the operator's current model. He has said the broker
concept in this pack missed his point and will discuss it separately, so this document does not try to define it.
What exists is narrower: Tell Mom's Discord channel, an outbound HTTPS POST used as a generic relay and a workaround
until the cluster nodes work as the relay. It is not the inter-node transport design, and it should not be read as
one.

Install-from-zero is intent. There is no bundle that turns a fresh machine into a node. The installer scripts
exist, but the shelf exists on essentially one disk; three other nodes were probed and had nothing. Shelf sync is
pull-only and proven on one node, with no rollback, no Apply button in the GUI, and no menu row showing
revision-versus-revision.

The Scheduler's real runner is intent. The book, the queue, the steps, the status line, and the State publishing
are built. The runner is a dummy that says, in every result, that nothing was executed. Until it is replaced, Hydra
can describe work but cannot do work through its own scheduler.

Service install blocks are intent. The schema declares an `install{}` block with steps and a mechanical verify,
and the intent is that a service definition carries its own installation face. Nothing executes it yet. The
library gate validates definitions; the installer does not exist.

Persistence is partial. StateToFile and StateFromFile exist as modules but are not in the launch table. Store
exists as a transactional document store but is not running, and the receipts, events, and documents that are
supposed to move into it are still files. The memory rule — whole documents as JSON, append-and-query history in
SQLite per node, blobs as files referenced by path, logs rotated — is a decision, not a running system. The
ProcessWrapper stream logs are still large and unrotated.

The recursive tier model is design. The idea that every module kind exists once per level, with a single parent
edge and a parent clock, and that a SERVICE is one card combining a process, a console stream, and a snapshot into
State, is written down as a Train of Thought node. The LAN rung exists for State and Phoenix; a LAN Scheduler was
built and closed as a train once, but it is not in today's launch table. Access has a LAN publishing design; there
is no `lan.access` branch on the LAN board tonight.

The display that renders whatever State holds, one template per kind and a stream subscription, is design. The
render maps ride on every registration; the page does not exist.

Voice is a mix. TTS is real: Kokoro with cast presets, SAPI fallback, live on 8144. The character voices —
Sophion, Destiny, Kate — have sample sets and measured experiments, but locking each timbre to a file and choosing
a serving node is still work. The phone's microphone is real only through a Termux proxy, because Chrome will not
trust a plain HTTP origin for the microphone; the native path is not built.

The hardware projects are real work but not platform code: turning eight old laptops into MAME cabinets, making
the 980 Ti node produce its own sale advertisement, building bootable tiny11 installers from the keeper drives,
snapshotting the ReadyNAS before archiving, and installing the Access agent on every rig node. They are in the same
DAG because the operator runs one workshop, but they are not features of Hydra.

Karma is intent. Service adverts carry a karma number from zero to nine. No code computes it, ranks by it, or
enforces a quota with it. It is a placeholder for a local priority signal, and the design is explicit that it must
never become money.

## 10. Where it is drifting

The honest gaps are as important as the built parts.

The documentation lags the code. The generated HTML pages, now archived under `docs/obsolete/`, are from early
November. The old README, also archived there, still describes Core as the heartbeat and quotes thirteen doors and
forty-three MCP tools. The live system has
twenty-two doors in the launch table, StateResolver on 8136, and a much larger shelf. The user is right that the
Train of Thought is more current than the docs; that is why this pack treats it as the authority.

The two launch tables disagree. The window's table has twenty-two rows; the headless table has nine. The house rule
is explicit that a door belongs in both, or it returns on one boot path and vanishes on the other. This is not a
theoretical violation: the headless path does not raise the Event door on 8126, the session diary, the Train of Thought, the
Mirror, Echidna, Tell Mom, Phoenix on the node, Access, MinerState, HermesService, LiteGraph, or the portal. It
raises State, Services, ResourceManager, Join, StateResolver, LAN State, LAN Phoenix, Scheduler, and Menu. A node
booted headless is a much smaller node than one booted with the window.

The ProcessWrapper table and the listener set disagree. Twenty-two doors answer their ports, but the process table
shows only fifteen as running and marks several core doors — State, Mirror, the Resolver, the portal — as killed.
Some doors were started outside the table, or their rows outlived the process identity. The effect is that the
"what is running" view and the "what answers" view are not the same view. That is exactly the kind of drift the
visibility law exists to prevent, and it is a supervision gap rather than a design flaw.

Ports collide in the declared files. StateToFile declares 8151, which HermesService owns. CommsNode and Store both
declare 8160. AudioIn and PhoenixCycle both declare 8161. None of the colliding optional doors is running, so
nothing is broken tonight, but "one folder, one port" is only true for the doors that are actually in the table.
The colliding declarations are debt.

The "done" state in Train of Thought means delivered and proven at the time, not running now. A closed node can
describe a LAN Scheduler on 8152 or an Access publishing path that is not in today's table. That is not dishonesty;
it is the difference between a work record and a process table. The distinction matters.

Phoenix has one failing entry: the FirstRun door on 8166 is unreachable, and the declared repair cannot find a
ProcessWrapper row named for it. The LAN Phoenix has one failing entry: `resource.unusual`. These are real,
visible failures, not silent ones; the repair mechanism is doing what it was designed to do, which is to fail
loudly and leave a receipt.

Access is only four agents up out of eight configured nodes. The agents that are up run as SYSTEM with an open
bind; that is the design, and it is also the largest concentration of privilege in the system. The agent is the
definition of "joined" for a rig node, and several boxes still need the one-paste install.

The fleet is uneven. Five of nine visible nodes are alive by Mirror's count; robert, 1660 and the 980 Ti are gone
or silent; xpsw is stalled. The old central server at 192.168.1.100 is dead, and the rebuilt Main at .106 has no
Hydra installed. Some notes and scripts still point at the dead address. This is why the daily fleet sweeps have
been writing into 123's own clone instead of a shared server.

The backlog is large and mostly not sequenced. Sixty-one open intentions, with a near-term layer named and many others
carrying long, thoughtful action lists. The DAG is honest about dependency, but it is not a schedule. A project
with sixty-one open fronts and one operator is a project where the risk is attention, not capability.

## 11. The verdict

The spine is on track. The thing that makes Hydra Hydra — the shelf of self-describing doors, the per-owner State
board, the pull-not-push LAN view, the one visible process table, the declared upkeep registry, the durable
intention DAG — is built, running, and proven by live numbers tonight. That is not a demo; it is a working
operating layer for one node and a readable view of a small fleet.

The product is not on track to be finished on the current trajectory unless the execution seam closes. The
Scheduler is a book that does not run; the service definitions describe installs that do not install; the
installer does not exist; the inter-node relay does not exist. These are not small polish items. They are the difference
between a system that can describe work and a system that can do it. The DAG knows this: the real runner, the
install face, and the first-run package are all on the board.

The foundation work the DAG has chosen next — the State tree, the memory rule, and State to file and State from
file — is the right order if the goal is a system that survives a cold boot and does not become a database. It is
not the order that produces a flashy demo. That is a legitimate choice, and it is the operator's to make.

The one decision waiting on him is *Salvage main*: the old .100 box, its data, and the question of whether the
fleet server follows the rebuilt machine to .106 or stays with Jim's laptop. Until that is settled, the fleet has
no central sweep and several notes are unnumbered. That is the only blocked item on the board.

If you remember one sentence: Hydra has built the nervous system — the doors, the board, the heartbeat, the
intentions, the receipts — and it has not yet built the hands. The hands are the real runner, the installer, and
the access agent everywhere. Everything else is either done, declared, or honestly parked.

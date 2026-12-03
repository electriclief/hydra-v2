# The module catalogue — all thirty-nine folders

There are thirty-nine folders under `module/`. Thirty-five have a help page, twenty-nine describe themselves in
`join.json`, and eighteen carry a self-test. Twenty-two doors are in the window's launch table and twenty-two
answered their health routes on 30 November 2026. The rest are libraries, wrappers, optional doors that are
started by hand, or one empty legacy folder.

Each entry below says what the module owns, what it refuses, and whether it runs today. "Running" means the door
answered its health route on the evening of 30 November. "Built, idle" means the code exists and can be started,
but it is not in the window's table. "Library" means it is loaded inside another process rather than serving a
port. "Empty" means exactly that.

The purpose lines are drawn from each module's own help page and entry code; the status labels are from the live
health sweep and the launch tables on 30 November. Where a help page is older than the code, the status line wins.

## The shell and the table

### Basic_App — the window and the door table

Basic_App is the Electron shell that turns a shelf of module servers into one application window. It starts or
adopts every door, mounts the window through Electron_Wrapper, serves the small shelf API on port 8130, and owns
the settings that decide which tabs a person is shown. It is the only process on a node that is allowed to know the
whole door table, because it is the only one that has to start the rest.

It owns `DOOR_TABLE`, `WATCHDOG_TABLE`, the single-instance lock, the relaunch behaviour, and the adoption logic:
if a door's port already answers, the shell adopts it instead of starting a rival. It also owns the decision of
which host a door binds: module doors bind `0.0.0.0` because the LAN is the point, while the shell's own door
binds loopback.

It refuses to be a second controller. It launches doors; it does not book work, decide maintenance, or hold state.
It also refuses to hide a watchdog: every daemon it raises is a ProcessWrapper row, visible and killable.

Status: running, port 8130. This is the process the desktop shortcut starts.

### Electron_Wrapper — the window, content-blind

Electron_Wrapper is not an application. It is a module loaded inside some other Electron main process, and it
gives that process one window with a tab strip, a native menu bar, a tray, and a small event channel out. Tabs and
menus are registered at run time, so the compiled shell never needs updating when a page is added.

It maps an address to a pane and a label to a menu item. It knows nothing about Hydra. That is the point: the same
module is also its own demo app, and it can wrap any project's pages without learning that project's vocabulary.

Status: library, loaded by Basic_App. No port of its own.

### ProcessWrapper — the only place a process may begin

ProcessWrapper launches any command as a child, gives that child a row in one table and an append-only text file
of its own, and copies what the child said back out through the same port that launched it. Its console page gives
each running thing a tab, so watching a process and starting one are the same window.

It owns the process table, the stream hub, the saved-commands registry in `data.yaml`, the system drain watch, and
an MCP face with thirteen tools. Its two laws are one life equals one file, and nothing hidden. Every child is in
the table with an id, pid, life, exit code, and stream file; there is no second place a process can live. Kill
escalates from graceful to a tree kill. A slow stream reader is told when text is shed, and the file still holds
it all.

It refuses to be a scheduler. It does not decide when work happens, and it does not retry a dead child. It is a
launcher and a record.

Status: running, port 8125. Its gate runs four hundred and twenty-three checks.

### Contract — the wrapper vocabulary

Contract is not a server. It is the publisher side of the protocol every wrapper uses to say what it is doing,
what broke, and what would fix it. A wrapper is anything that runs work for Hydra: a ProcessWrapper row, an
EchidnaAccess job, an idle-service guard, a miner launcher, a watchdog.

It defines six states — starting, running, idle, blocked, failed, stopped — thirteen error codes, and four fix
kinds: http, pw, agent, task. An unplanned failure is `UNKNOWN`, which escalates; an unknown fix kind is refused at
publish time. The payload also carries the owner, the pid, the host, the tier, the restart count, the last good
time, and whether a human is needed.

It refuses to execute anything. It publishes an entry into State; Phoenix reads it and decides what may be done.

Status: library, used by wrappers. No port.

## The board

### State — the bulletin board

State is a registry with no opinion about what it holds. Anything — a counter, a rolling log, another module's
whole registry — is registered under a dotted-path name and pulled back later, whole or as the part past the mark
the caller carries. It boots blank, writes nothing to disk by default, runs no clocks, and remembers nobody: an
entry lives exactly as long as the thing that registered it.

It owns registration, ownership, takeover, delta pulls, the change stream, link-following, the tree verb, and the
render/update maps an entry can carry. It refuses to be a database, a message bus, or a hub. It does not relay
another module's facts; it holds what it is handed and says who handed it over.

Status: running, port 8127. One hundred and twenty-four branches at the time of writing.

### StateResolver — the node's identity

StateResolver is the part of a node that says who it is, and the part that reads a root state's pointers. On boot
it registers this box's own subtree in its own State — what it is, what it answers on, and a heartbeat that never
stops — then spends the rest of its life comparing that beat with the same beat arriving from every peer. It is
the only thing here that writes about a node, and it writes only about the node it runs on.

It owns `node.123`, `node.123.cycle`, `node.123.observed.<peer>`, the root claim and its pointer table, and the
three peer verdicts with hysteresis. It refuses to write into a peer's branch: an observation is an opinion filed
under the observer, not truth about the observed.

Status: running, port 8136. Role root, cycle 266, five-second tick, five peers, five links at the time of writing.
The old folder `Core` is empty; this is the door that replaced it.

### StateToFile — the snapshot writer

StateToFile subscribes to the registry's change feed and keeps one file of what the registry said, so a node that
boots into an empty room can be handed its phone book back. It is deliberately a separate door from the reader:
writing and replaying carry different risks, and a node may run one without the other.

It refuses to become the truth. A snapshot is a replay aid; a live owner's values always win over a replayed file.

Status: built, idle. Declares port 8151, which collides with HermesService, and is not in the launch table.

### StateFromFile — the snapshot reader

StateFromFile is the other half. A node that boots with no peers answering, or a registry that has just started,
can be handed one snapshot file, replayed into State as registrations, so the pointer table exists before the
first peer answers.

It refuses to overwrite a live owner, refuses to restore a role from a file, and refuses to turn a torn or missing
snapshot into an empty LAN. A bad file is a typed failure that names the path.

Status: built, idle. Declares port 8167, not in the launch table.

### Store — the transactional document store

Store is the one durable thing that is not a whole-file JSON rewrite. It is one file with transactions, a revision
per document, tombstones instead of deletes, and a full-text index. Collections are namespaces, not schemas:
`user.sophion` and `session.8f270a97` share nothing and need no migration.

It exists because Hydra's other durable things — a module's `data/` JSON, a receipt file, a thought store — have no
locking, no history, and no query. Store is meant to be where receipts, events, and documents eventually live.

It refuses to be a shared database over SMB, and the design says one SQLite file per node per module, never
shared. The LAN tier owns no database at all; it is derived and disposable.

Status: built, idle. Declares port 8160, which collides with CommsNode, and is not in the launch table.

### Event_Handler — where a name becomes an action

Event_Handler is where a named event becomes an action. A host registers events, any hand fires one by name, and
every firing — plus its outcome, success or throw — lands as a line in one rolling log that records who fired it.
The same path serves a person's click and an agent's call, so the log is the only place either can be checked
against the other.

It owns the palette — the declared list of event names in `data/palette.json` — the trigger API, and the log. It
refuses to carry payloads. An event says something happened; State says what is true now.

Status: running as a door on 8126, and also loaded in-process inside the shell as its event adapter. The two log
to different files, which is a deliberate duplication and a reconciliation problem: neither log is the whole story
until they are merged.

## The shelf

### Join — the shelf's self-description and resolver

Join answers one question about this box: what is here, and where does it answer? It reads the `join.json` each
module writes about itself, probes the ports those files claim, and keeps two columns that never merge — *should*,
what the files say, and *is*, what answered just now. It also carries the offered population, the Services
catalog, so "what can this machine do" is one question with one answer.

Its one act is resolution. Asked for something declared but not answering, it asks ProcessWrapper to start it and
answers `is: starting`, so a lookup never says "not found" when the truth is "not started yet". It never forwards
traffic and never decides where a thing is.

Status: running, port 8131.

### Services — the catalogue of what this node could make

Services is the list of things this node could be asked to do, written down instead of executed. It scans one
folder of JavaScript files — each file one service, loaded as data and validated against a schema — and serves the
result as a listing of shapes, a whole definition by name, and the two pages every service carries: the ad that
sells it and the inputs that gather what a run needs.

A definition carries the advert (what, time, karma), the provider, the variables, the modes, the needs (GPU, VRAM,
RAM, cores, disk), the output shape, any child services, the install block, and the update policy. The pages are
generated from the data, not written twice.

It refuses to run anything. The Scheduler's business is later. It also refuses to execute the definition file: the
data is loaded, not imported as code with side effects.

Status: running, port 8128. Ten definitions on this node, zero refused.

### Menu — the way in

Menu is the page a person opens to find out what this box can make, and what every node on the LAN is doing right
now. At the top it draws the node tree, parsed from State and never probed. Then one row per service from the
Services catalog, that service's own advert beside the row, its inputs page on click, and a single booking on the
Scheduler.

It starts nothing, stores nothing, and copies no description. The words a row shows are the words the service file
already says. It refuses to be a dashboard that invents values; an absent node is absent, not a grey placeholder
with a last-known number.

Status: running, port 8133.

### Scheduler — the book of jobs

The Scheduler is the only place on a node that decides when work happens. A caller submits a job — one service
with its inputs, or a graph of steps that waits on its own predecessors — and gets an id back while the job is
still queued. The book admits one job at a time, records what each one asked for, runs it through a runner seam,
and publishes the queued and running jobs to State so the rest of the LAN can see the node is busy without asking.

It owns the book, the queue, the status line, the runner seam, and the job records. It refuses to execute anything
itself: the runner does that.

Status: running, port 8132. The runner is a dummy. Sixty-one jobs have passed through it; every result says
`executed: false`.

### ResourceManager — the register of what this node has and what is taken

ResourceManager answers two questions and refuses to mix them. "What does this node have?" is a read: CPU, RAM,
GPUs with honest VRAM, disks, declared Hydra shared folders, and the GPU-side processes nobody booked, cached for
four seconds and never throwing. "What is already taken?" is a booking: one JSON file, one write, whole or refused
whole, with the holder named so a caller knows what it is waiting for.

It schedules nothing and locks nothing. It will not accept a double booking — one app per GPU — and it says
plainly that enforcement is voluntary, not a security boundary.

Status: running, port 8129.

### LiteGraph — the shelf drawn live

LiteGraph draws the shelf as a live graph: every module as a node, every door with its port and whether it is
answering, and an edge wherever one module's own source names another's port. Services, state branches, and ports
that are not doors are separate layers. Nothing is invented; the map is a surface over sources the shelf already
publishes.

It reads; it never writes. No route starts, stops, books, claims, or repairs anything. A door that changed the
shelf would be a second controller, and the shelf already has one.

Status: running, port 8150. The operator has parked further development: it was the way of explaining the
direction, not the direction itself. The durable model is filed elsewhere in the Train of Thought.

## The LAN

### Mirror — the reader that holds no truth

Mirror reads. On every tick it pulls a handful of known entry names from this node's State and from the State of
every registry it is allowed to see, folds each set of answers into one node object, and serves the lot as a single
LAN object: machine JSON, a markdown brief, and one route per node.

It holds no truth and has no writes. Stop it and every node keeps publishing, keeps working, and nothing anywhere
is diminished by its absence except the view. It refuses to be the LAN's database; it is a reader that happens to
hold everything, replaceable by definition. This is the LAN view; the operator uses "the Mirror" and "the LAN view"
interchangeably, and both names are correct.

Status: running, port 8137. Nine nodes, eight peers at the time of writing.

### Phoenix — the upkeep registry and beat

Phoenix is not a scheduler that knows what maintenance is. It is a registry that runs entries other modules
register, the same way Event_Handler and ProcessWrapper work. An entry declares its owner, its kind, its trigger,
its action, its port, its lease, its receipt file, and whether it is enabled. The cycle re-checks the list every
ten minutes and runs what is due.

It owns the registry, the beat, the leases, the receipts, and the Tell Mom escalation. It refuses to infer a
trigger, to run a thread-only entry, and to pre-register work "just in case". An empty registry is correct on a
fresh install.

Status: running, port 8146. Eight entries, seven enabled, one hundred and ninety-five beats at the time of
writing. One entry is failing: the FirstRun door on 8166 is unreachable.

### PhoenixCycle — the controller variant

PhoenixCycle is the other half of the upkeep design: it validates entries, holds them as idempotent desired state,
and reconciles them onto the engine. It never runs anything itself and holds no policy. Behaviour changes by
writing an entry, never by patching code.

It exists because the operator wanted the upkeep book to be data that a controller can validate and repair, with
the engine abstracted underneath. Its port, registry file, and receipt format are explicitly not the design and
should not be discussed as if they were.

Status: built, idle. Declares port 8161, which collides with AudioIn, and is not in the launch table. The engine
that actually runs is Phoenix on 8146.

### MinerState — the mining nodes' adapter into State

A mining node has no Hydra shelf and does not need one: it runs a miner, and the miner publishes its own JSON on an
API port. MinerState is the adapter between those two facts. It reads each declared node's miner API every fifteen
seconds, normalises the answer, and registers `node.<ref>.miner` in State — the same place every other node
publishes its own `node.<ref>.*`.

An unreadable miner is a typed reason, never zero hashes. It refuses to invent a rate or hide a silent box.

Status: running, port 8147. Nine nodes configured, eight readable at the time of writing.

### MinerConsole — run a miner and watch it

MinerConsole runs a miner directly, streams its console to the browser, and publishes a tiny state object with one
step of undo. It is a wrapper around the process, not a scheduler and not a fleet manager.

Status: built, idle. No port in the launch table; it is a tool the operator starts when working on a box.

### FleetConsole — the same console around every remote miner

FleetConsole is the same console wrapper around every remote miner: an ssh pty in, console out, a tiny state up. It
exists so the fleet's mining boxes can be watched from one place without a Hydra shelf on each of them.

Status: built, idle. A wrapper, not a door in the launch table.

### Access — the command door

Access is the operator's ask made a door: pick a node, type a line, and get stdout, stderr, and the real exit code
back from an agent running on that machine. The door itself holds no privilege. It cannot elevate anything on its
own — it only talks to an EchidnaAccess agent on port 8142 that already has the privilege.

That separation is the whole design. A door that could elevate by itself would be a second, silent way into every
machine on the LAN. Access also records every call and every refusal in an audit trail that outlives the process,
and it publishes the run into the LAN State when that path is available.

Status: running, port 8143. Eight nodes configured, four agents up at the time of writing.

### HermesService — Hermes as a service on every node

HermesService answers one question per node, from facts the node reports about itself: is Hermes installed, at what
revision, is it running, and is the brain it points at a local llama.cpp model or a cloud provider? It installs
and updates over SSH, starts and stops the node's hermes-service task, and publishes the answer into State so the
Menu and any small model read the same rows without ssh access of their own.

The one variable that matters most is the brain. It reads the node's own `%LOCALAPPDATA%\hermes\config.yaml`:
a base URL on 127.0.0.1, localhost, or a 192.168 address means a GGUF is answering on this box or on the LAN;
anything else is a hosted provider. It is read, never guessed.

Status: running, port 8151. Four nodes known at the time of writing.

## The agent and the human

### Echidna — the agent's face

Echidna is a Hydra door on 8138. It is its own module because the conversation outlives the Menu window: the Menu
displays it, it does not contain it.

Its talk pane is the thread, oldest first: what you said, what it answered, how long it took, which agent session
answered. Failed asks are turns too, marked as failures. Easy Mode is one big question with tappable answers, a
declared list of launch buttons, media from what the house made, and the honest state of speech. HTML is
additional, never instead of the transcript.

It refuses to be a second brain. One Echidna per LAN; the fleet's agents are workers, not rival coordinators.

Status: running, port 8138.

### TrainOfThought — the durable intention DAG

Train of Thought holds the work that outlives a session: one node per intention, carrying why it exists, what it
waits on, the ordered actions left, and an append-only trail of who touched it. `/api/next` reads the DAG and hands
back the node that is actually takeable now — active, unclaimed, with every dependency closed and an action
written down. Closing a node archives it with the one sentence that says why.

It is not a job log: a scheduler run or an image render creates no node here. It also owns the frontier brief, the
session-start handshake, and the evidence folders under `data/thoughts/<ref>/`.

Status: running, port 8135. Seventy-eight nodes at the time of writing.

### SessionDiary — sessions as pages you can read and fork

SessionDiary turns Hermes' session store into something a human can read by double-clicking a file: one page per
session saying what was asked, what actually ran, what changed on disk, and where it ended. Reading needs no server.
The door on 8134 exists for the four things a page cannot do by itself: rebuild the site, write a prose diary
through the agent, ask a finished session a question, and fork or restart it.

It reads `state.db` read-only and refuses to write to the session store. The pages are static; the door is for
actions.

Status: running, port 8134.

### Monitor — the board of what the fleet is working on

Monitor is the page that answers "what is the fleet working on, and what is still unanswered" without asking
anyone. It reads the Train of Thought and turns each topic into one slide: state, intent, the questions still open,
and the last key messages. Every topic gets a dot. Every slide carries one button that does not link anywhere — it
tells Mom, whose pane channel inserts the note into Echidna's thread and whose agent answers in its own continuing
session.

Status: built, idle. Declares port 8157, not in the launch table.

### TellMom — one verb for telling the operator

Every module eventually has something to say to the operator, and the worst way to say it is a transport of its
own: five modules, five tokens, five loops that can page a phone at three in the morning. Tell Mom owns the one
verb — tell — the policy that governs it, and the receipt that proves what happened. A caller names itself, says
what it wants to say, and gets back a verdict: sent to which channels, or muted for which reason.

The Echidna pane is always a channel. Discord is the phone channel, outbound only: one HTTPS POST per message, no
gateway, nothing that stays connected. Discord is a generic relay and a workaround for now, until the cluster nodes
work as the relay; it is not the inter-node transport design. There is no Telegram; the operator does not want it and
there is no adapter. Every tell is recorded in `told.jsonl` whether or not a transport took it.

Status: running, port 8139.

### Portal — the phone face

The Portal is the phone face of this node. One page on 8888 with a microphone and a text box; what arrives is put
into this box's own Hermes instance, the one already running here, and the answer comes back as rendered HTML. It
is the Communication Node concept without the hardware half: no camera door, no local speaker door, no wake word —
just a handset at one end and the instance at the other.

It owns the conversation, the person's name, the three sizes of the answer (the answer, a spoken line, a six-word
bite), and the warm-child reuse. It refuses to be a general chat proxy: it talks to this node's instance, not to
an arbitrary model.

Status: running, port 8888. The warm child was not healthy at the time of writing; the door was serving cold
turns.

### FirstRun — the first time Hydra meets a machine

FirstRun reads the box, proposes, and writes. It does not guess and it does not install anything the machine
cannot carry. Four questions, in order: is there already an agent here? If yes it is adopted, and it simply learns
that in Hydra its name is Echidna. Which brain can answer? It is probed with one real call before it is trusted.
Which services fit? The library's declared needs are matched against this machine's measured hardware. Is this
machine already born? An existing node file is refused, not overwritten.

Status: built, idle. Declares port 8166 and is not in the launch table; the node Phoenix currently records its
health check as failing because the door is not running.

## The senses

### AudioIn — the microphone as a measurement

AudioIn records the microphone for a requested number of seconds and returns a 16 kHz mono WAV plus the RMS and
peak measured from the samples, so a muted device reads silent instead of looking like a working one. ffmpeg is
spawned per request and exits; no device is held between calls.

Status: built, idle. Port 8161, colliding with PhoenixCycle.

### AudioOut — speech in the room

AudioOut turns text into speech and plays it in the room: piper when a voice is installed, Windows System.Speech
when it is not, with the answer naming the provider that spoke. It returns the WAV as well, and reports piper's own
real-time factor instead of a stopwatch.

Status: built, idle. Port 8163.

### VideoIn — the camera as a stream

VideoIn serves the camera as an MJPEG stream for browsers and as single JPEG snapshots, from a local DirectShow
webcam or an ipwebcam-style URL. Each viewer gets its own ffmpeg child that dies with the connection, so an
abandoned tab never keeps the camera busy.

Status: built, idle. Port 8162.

### WakeWord — the cheap trigger

WakeWord watches for the phrase "are you listening" with the Windows speech grammar — instant, no model, no
download — and posts a hit to the hub, which owns the expensive listening. It reports sleeping, armed, or failed
with the reason, and can test its matcher against a WAV file.

Status: built, idle. Port 8164.

### TTS — the speech door any node can host

TTS turns text into speech through Kokoro with the cast's voices, and falls back to Windows SAPI when Kokoro is not
available. It reports the provider that actually spoke, returns the WAV, and names its real-time factor. It is a
service any node can host, not a property of the shell.

Status: running, port 8144. Kokoro was up at the time of writing.

### CommsNode — the hear-see-speak hub

CommsNode is one node that can hear, see, and speak, assembled from four small doors. The hub holds the sequence
and the state, never the hardware: it asks AudioIn, VideoIn, AudioOut, and WakeWord what they have, runs
trigger-capture-transcribe-answer-speak, and says which door is down when one is.

Status: built, idle. Port 8160, colliding with Store.

### AppPlug — the plug for console-only programs

AppPlug is the plug for programs that only know how to print. It runs the app, reads its console, turns the lines a
manifest names into paths, and publishes one link into State — `foo_bar` to a door URL. From then on the LAN asks
`foo_bar.progress` and gets the app's own live number, with the moment it was seen, without the app knowing Hydra
exists.

It refuses to let two adapters answer for one namespace. A quiet app answers stale, a dead one answers gone, never
the last number. Killing the adapter takes the app with it.

Status: built, idle. Port 8168.

## The empty one

### Core — the old name

`module/Core` is an empty folder. It was the old name of the heartbeat and resolver; the door on 8136 is
StateResolver now. The old README's layout still describes Core as the heartbeat, which is a good example of why the
Train of Thought is the authority and the docs are historical.

Status: empty.

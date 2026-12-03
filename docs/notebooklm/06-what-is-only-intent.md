# What is only intent

Hydra is unusual in that it writes down the difference between what exists and what is planned, and keeps the
planned parts in the same repository as the code. This chapter is the other side of the ledger: the parts that are
design, proposal, a module that exists but is not wired, or a single Train of Thought node with no code behind it.

A useful distinction first. "Intent" here does not mean "not thought about". Most of these have a written design, a
declared shape, and a test that would prove them. It means the code path does not exist yet, or exists but is not
in the launch table, or exists but is deliberately disabled until a decision is made.

**A note on the word broker.** INTP/1 uses *broker* for an exchange point in its protocol. That is the proposal's
vocabulary, not the operator's relay model. The operator has said the broker concept in this pack missed his point
and will discuss it separately; the relay section below is deliberately empty of a design.

## INTP/1 — the protocol between LANs

The largest piece of pure intent is `docs/spec/INTP-1.md`, the Inter-Network Transaction Protocol. It is a proposal
with no implementation. Its own header says so: status proposal, no implementation exists, names are placeholders,
do not name the baby.

The document starts from a ChatGPT draft and revises it. The draft was right that transport, trust, and authority
are three different questions, and that authority is the one existing architectures leave to administrators. It was
wrong or silent in six places that matter for a home fleet.

First, it assumed TLS/TCP with inbound connections. Two home LANs behind the same ISP are double-NATed and cannot
accept inbound connections at all. INTP/1 makes transport outbound-only and store-and-forward: both sides connect
out to a relay that neither controls, and the relay holds envelopes until they are acked.

Second, it treated karma as a currency-like accounting unit. INTP/1 insists karma is priority, never transferable,
never cash; there is no payment primitive in the protocol.

Third, it assumed both networks authenticate their members. A Hydra LAN is one user and zero security inside.
Authority is enforced only at the edge — the door, and in the proposal's terms the exchange point — and the interior
is assumed and never relied on.

Fourth, it described a "requested operation", which is unbounded and invites command semantics. INTP/1 makes a
request address a capability manifest entry: verb plus schema plus hash. An unknown capability is a refusal.

Fifth, its lifecycle ended at receipt. AI jobs run for hours or days, and the network will ask "when?" fifty times.
INTP/1 carries queued, progress, deferred, and cancel, with intermediate signed receipts.

Sixth, it treated authorization as a permission set. Permissions that live forever are the failure mode. INTP/1
makes authority a lease: expiring, revocable by silence, renewable only while the work is observable.

It adds two things the draft lacks entirely: payload secrecy from the exchange point, which validates an envelope and
never sees a conversation, and resumption, so a five-day render survives a two-hour outage.

The model has four planes, not three: transport (can we exchange bytes?), trust (who signed this envelope?),
authority (may this principal ask for this thing?), and capability (what exactly is being asked?). The draft folded
capability into authority, which turns "may you run inference?" into "may you run this string?" — the first is a
policy question, the second is a shell.

The actors are a principal, a node, a door, a broker, and a directory. A principal is a person, node, agent, or
role, identified by key, not by name or IP. A node is one machine running Hydra. A door is the only process on a
node that speaks to the outside, and all authority checks live there. A broker is an exchange point that
validates, mediates, records, and delivers, but never executes and never routes. A directory is optional and
replaceable, outside the transaction path; it answers "who offers X?" and nothing more.

The objects are capability manifests, requests, offers and counters, leases, progress, receipts, and cancels. A
payload reference is a content address plus a symmetric key sealed to the receiver, so the broker never sees the
payload — only the from, to, verb, meters, transaction id, and digests.

The lifecycle is request, validate, decide, queued, running, receipt, with branches for counter, reject, drop,
deferred, progress, and cancel. Validate checks the signature, replay window, expiry, capability existence and
manifest hash, meters within the principal's remaining quota, and that the verb is in the manifest. Decide is the
receiver's decision, not the broker's. The broker may only refuse to carry. Queued must be explicit and carry a
position and a not-after. Progress is mandatory while running, signed and monotonic, with a partial reference when
artefacts exist mid-flight. A receipt states meters used and artefact digests, and the sender verifies the digests
independently before believing it.

A lease is capability, meters, not-after, heartbeat interval. It expires on the clock, never renews implicitly, and
is revocable by silence: two missed heartbeats and the lease is dead, and the receiver cancels the work. It is
bound to a transaction and a node, not to a principal session. A stolen lease is a bounded loss, not access.

The transport profile is outbound-only relay. The relay is a mailbox, not a participant: it cannot open the
envelope, cannot initiate into either network, and cannot forge a receipt. Store-and-forward means a transaction
survives one side being offline. The envelope, not the channel, is the unit of trust; swapping Discord for a QUIC
relay changes nothing above the transport plane. Batching and rate are visible; a relay that throttles you is a
fact you can measure.

Accounting is declared and measured. Meters are seconds, tokens, bytes, VRAM-minutes, artefacts. Meters offered
before and meters used after are both signed; a ten-times overrun is a protocol violation, not rounding. Karma is
a local ranking of who gets served first when a node is busy. It is not transferable, convertible, withdrawable,
or a counterparty. Contribution is recorded as facts and each network scores locally; two networks may score the
same history differently, and that is correct. Freeloading is handled by quotas and queue position, not charging.

The security posture for a zero-security interior is five rules: every door is the perimeter; the interior is
never trusted to check anything; egress caps at the door; there is no shell structurally; a compromised broker
yields envelopes, not entry.

Governance: no mandatory broker, multi-broker by construction; the directory is replaceable; versioning uses
manifest hashes so a node cannot be silently upgraded into a different verb set; unknown fields are ignored,
unknown verbs are refused; revocation is a signed statement with a not-after; the specification is public and
vendor-neutral, and Hydra is one reference implementation. The document says plainly: if it cannot be implemented
by someone who has never heard of this fleet, it is not a protocol, it is a config file.

The v0 profile is deliberately small: one outbound relay channel, one broker with no federation and an SQLite
receipt log, three verbs — say text to WAV, summarise text to text, ping to version and capabilities — one hashed
manifest per node published in State, single-use leases of at most three hundred seconds with two-miss expiry,
progress required for any verb over sixty seconds, and a digest of every artefact. If v0 cannot carry say across
two NATed LANs with a verifiable receipt and no inbound port, the rest of the document is decoration.

None of it exists. The only piece of the shape that is real is Tell Mom's outbound Discord POST, and that is a
notification, not a transaction.

## The relay, deliberately not described

The word *broker* appears twice in the project's paperwork: as an actor in the INTP/1 proposal, and in a Train of
Thought node originally called *Broker: Discord as the free answer to double NAT, owned by one module*, now retitled
as deferred. Neither is the operator's current model. He has said the broker concept in this pack missed his point
and will discuss it separately, so this chapter does not define it.

What exists is narrower. Tell Mom can post to Discord: one outbound HTTPS POST per message, no gateway, nothing that
stays connected. That is a generic relay and a workaround until the cluster nodes work as the relay. It is not the
inter-node transport design, and it should not be read as one. There is no relay module, and the only fact on the
wire is Tell Mom's own receipt under `node.<ref>.told`. The file map lives on the ToT node `0d6a276c`; this paragraph
may lag it.

## Install-from-zero

There is no bundle that turns a fresh machine into a node. The scripts exist — `scripts/install-hydra.ps1` and
`scripts/update-hydra.ps1` — but the shelf exists on essentially one disk. Three other nodes were probed and had
nothing. The old README says it plainly: no install-from-zero, no bundle, no release artifact.

The intent is a shelf revision: a tar or zip of the code scope, a one-command installer that verifies the archive
hash, and a node that passes its gates before it is trusted. The shelf sync is pull-only and proven on one node.
There is no rollback, no Apply button in the GUI, and no menu row showing revision versus revision. The update
script refuses a dirty tree, a non-main branch, and a fast-forward it cannot do; it warns about running doors
instead of pretending. It writes what happened to `.shelf/git-update.json`, which is a report, not proof.

The missing pieces are specific: a bootstrap bundle, a verified installer, a rollback generation per file, and a
GUI surface that shows the revision. The Train of Thought has them as next actions, not as code.

## The Scheduler's real runner

The book, the queue, the steps, the dependencies, the status line, and the State publishing are built. The runner
is a dummy. Every one of the sixty-one jobs in the book says `executed: false`.

The intent is that a real runner replaces one file, not one route. It asks the ResourceManager for the service's
declared resources, books them, asks ProcessWrapper to launch the child, follows the stream, records the exit and
the artefacts, writes the receipt, and tells the operator. The service's declared output shape decides what the
receipt looks like. A step graph waits on its own predecessors; a failure in one step cancels or escalates the
rest according to the policy.

This is the single biggest gap between Hydra's promise and its behaviour. A catalogue that cannot make anything
through its own scheduler is a menu, not a kitchen. The Train of Thought knows it; the runner is named in several
nodes.

## Service install blocks

The service schema declares an `install{}` block, with steps that each have a mechanical verify, and an
`installer_history` entry that credits a behaviour change. The loader validates the shape. Nothing executes it.

The intent is that a service definition carries its own installation face: the model downloads, the binary
placement, the config write, the probe. A fresh node picks the service, reads the install block, runs the steps,
verifies each one, and records what happened. An install that cannot prove itself is not complete.

The next actions in the Train of Thought are concrete: write the install block and first history entry into
yue-music as the pattern, using the measured audio.cpp numbers; roll the same shape into llama-chat,
qwen-image-2.1, and minimax-h3, marking verified false wherever no run backs the claim; add the TTS services with
install faces and measured real-time factors; run the library gate. That is content work, not architecture, but
it is not done.

## Persistence and memory

StateToFile and StateFromFile exist as modules. Neither is in the launch table. The design is two doors because
writing and replaying carry different risks: a node may run the writer, the reader, both, or neither. A replayed
entry never overwrites a live owner's values. A role is never restored from a file. A torn or missing snapshot is
a typed failure that names the path, never an empty LAN. A snapshot from a dead node cannot resurrect it as alive.

There is an overlap worth naming: State itself now accepts `--file` and `--replay`, and this node runs it with
`data/board.json` and replay on, so the door has a built-in board file as well as the two optional persistence
doors. The ToT's two-door design and the door's own flag are two answers to the same cold-boot problem. That
overlap is not resolved in the documentation; it is visible in the launch arguments.

The memory rule is a decision, not a running system. Whole documents are JSON files; append-and-query history is
SQLite per node per module; blobs are files referenced by path; logs are rotated. The LAN tier owns no database at
all; it is derived and disposable. A LAN rollup, if ever wanted, is a projection written by a beat, not a second
store.

Store exists as a transactional document store: one file, revisions, tombstones, a full-text index, collections
as namespaces. It is not running, and the receipts, events, and documents that are supposed to move into it are
still files. The ProcessWrapper stream logs are still large and unrotated; one file reached seventeen megabytes,
and the total was over a hundred megabytes. That is the opposite of the stated memory rule.

## The recursive tiers and the SERVICE wrapper

The design called *Node level: recursive modules, a SERVICE wrapper, and state you can undo one step* is an
intent, not a running system. The idea is that every module kind — Phoenix, Scheduler, Echidna — exists once per
level, and the only cross-level artifact is one parent edge onto the child. The parent clock, ten minutes by
default, triggers and may override; the lower level syncs up. A SERVICE is one card: a process the Process or
Resource Manager starts, a console stream API, and a tiny snapshot into State every interval. State keeps the
current snapshot and the one before it. A display on any node can walk LAN state to node to active processes to
the wrapper stream.

The LAN rung exists for State and Phoenix. The Scheduler rung was built once and is not in today's table. Access
has a LAN publishing design; the LAN board has no `lan.access` row tonight. The recursive SERVICE wrapper is a
drawing, not code. The Train of Thought says the LiteGraph sheet was the explanation of the model, not the
implementation of it.

## The display that renders State

The page that subscribes to the State stream and renders each entry by the render map its door declared — card,
table, console — is design. The render maps already ride on every registration. The vocabulary and the page do
not exist. The intent is that a door that appears shows up, and a door that dies pops, with no per-module code in
the display and no Join probe.

The next actions are to decide the template vocabulary with the operator, write the page, prove it on the process
manager's entries first, and then let LiteGraph be one more entry the display can draw. None of that is built.

## First run without a ritual

FirstRun is a module, not a fantasy: it exists on 8166 and it knows how to adopt an existing agent, probe a brain,
match services to measured hardware, and refuse to overwrite an existing node file. But it is not in the launch
table, its health check is failing, and the node Phoenix records the failure. So the first-run experience is
designed and partially coded, but not a working path. The Train of Thought calls the target *First run without a
ritual: adopt the agent you already have, or install Hermes; probe the brain before trusting it.*

## Voice, speech, and the phone

TTS is real. The character voices are experiments. The intent is three distinct, repeatable voices — Sophion,
Destiny, Kate — whose timbre comes from a fixed instruction string, so the same text recreates the same voice on
any node. Each character should have a locked voice file, an expressive sample set measured for real-time factor
and pitch, and one engine chosen with numbers. The samples exist; the lock and the serving decision do not.

The phone's microphone is a workaround. Chrome will not grant microphone access on a plain HTTP origin, so the
portal is opened through a Termux proxy on localhost, which Chrome does trust. The native experience — one tap on
the phone, no second app — is not built. The Train of Thought names the path: a Termux install, a Python proxy,
then optionally an APK. That is intent with a working detour.

## Transfers and the torrent layer

Hydra version one had a transfer layer: a torrent engine and a Transfers tab. Version two does not. The Train of
Thought has a node for gaining the v1 transfer layer, but no module, no engine, and no tab. Models currently
travel by peer HTTP when they travel at all; torrent is reserved for when the relay leaves the house.

## Karma

Karma appears as a number in a service advert, from zero to nine. No code computes it, ranks by it, or enforces a
quota with it. The design is explicit that it is local priority, never money. That is intent, and the safest thing
that can be said about it is that it is not implemented, which is also the safest thing for the product.

## The self-update and the fleet version

The intent is that every Hydra node can answer "what commit am I running, and is it the fleet's?" — asked once a
day by itself, on demand from the Menu, and on demand from Echidna. There is an update script, a daily check, and
a State entry, but no GUI control, no fleet-wide answer, and no publish side. The repository is private and the
fleet has no central server, so a pull-only updater means the other nodes can never receive this node's fixes
unless 123 pushes or the nodes pull from 123. That is an open decision, not code.

## The hardware projects

Several Train of Thought nodes are real work but not platform features: turning eight old laptops into MAME
cabinets, making the 980 Ti node produce its own sale advertisement, building bootable tiny11 installers from the
keeper drives, snapshotting the ReadyNAS before archiving, and installing the Access agent on every rig node. They
belong in the same DAG because one operator runs one workshop. They are not evidence that Hydra is a product; they
are evidence that the operator uses his own system.

## What is deliberately not going to be built

The portal will not get TLS and credentials until go-live. The operator's decision is zero security on the LAN by
choice, and nothing about the portal should imply a security posture it does not have.

There will be no Telegram adapter. The operator does not want it.

There will be no central server. Version one had one; it is gone, and the design's whole point is that a reader can
be replaced and a root can be re-claimed.

There will be no payment path. Karma is not money, and the protocol refuses fees, credits, tokens, and settlement.

These refusals are as much a part of the intent as the features. A system that knows what it will not do is easier
to keep coherent.

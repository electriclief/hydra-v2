# Glossary — the nouns Hydra uses

Hydra has its own vocabulary, and the words are load-bearing. This chapter defines them in the order a listener
meets them.

**Hydra.** The project: a home-LAN operating layer made of small self-describing servers on each machine, plus a
way for those machines to describe themselves to each other. Version two is the current design; version one was a
central server with clients and is gone.

**Shelf.** The collection of modules on one node. The repository is a shelf; a node runs a shelf. The word suggests
a set of things laid out side by side, each with its own place, rather than one monolith.

**Door.** One module that answers on a port. A door is an opening into the node, not the node itself. Each door
owns one folder, one port, one page, one MCP endpoint, and one data directory. It writes only its own branch of
State. The word is deliberate: you go through a door to reach something, and a door can be closed.

**Module.** The code and data in one folder under `module/`. A module may be a door, a library, a wrapper, or an
empty legacy folder. Not every module answers a port.

**Wrapper.** A module or process that runs work for Hydra and reports its state through the Contract vocabulary: a
ProcessWrapper row, an Access job, an idle-service guard, a miner launcher, a watchdog. A wrapper is anything that
has a life and a status.

**State.** The bulletin board. A registry of named branches, each owned by one registrant, holding whatever that
registrant is authoritative about. By default it boots blank, runs no clocks, and remembers nobody. It is not a
database; an optional board file can replay a snapshot at boot, but the file is a replay aid, not the truth.

**Branch.** One named entry in State, addressed by a dotted path, for example `node.123.cycle` or `pm.processes.…`.
A branch describes itself: size, shape, owner, tier, parent, render map, update map.

**Registration.** The act of putting a branch into State, with its content and its owner. A registration lives as
long as its registrant.

**Mark.** A cursor a reader carries. A pull with a mark returns only what changed past that mark, so a reader can
follow a branch without re-reading the whole thing.

**Delta.** The part of a branch past the reader's mark. State serves a whole value to a stranger and a delta to a
familiar reader.

**Owner.** The name a registration claims. A foreign write or drop is refused with `409 not_owner`, and the refusal
says who owns the branch and how to take it over. It is not authentication; anyone may lie about a name.

**Takeover.** A declared hand-over of a branch. Not a sneak; the declaration is the point.

**Heartbeat.** A periodic re-registration that proves the owner is alive. A branch that must survive a restart needs
one. A green dot is a heartbeat; grey is silence.

**LAN State.** The State door one level up, on port 8148, holding `lan.*` and `scope.*`. It is derived: Mirror
republishes into it, so it refills in one tick after a restart and needs no file.

**Mirror.** The reader that folds the node registries into one LAN object. It pulls known entries from this node and
its peers, serves `api/lan.json`, a markdown brief, and one route per node. It holds no truth and has no writes. The
operator uses "the Mirror" and "the LAN view" interchangeably; both are correct.

**Resolver.** StateResolver: the part of a node that says who it is and reads a root state's pointers. It
registers the node's own subtree, heartbeats, observes peers, and claims the root role when it is the lowest ref.

**Root claim.** The coordination point. One node holds the root role, and the role is a claim with a lease, not a
server. The root holds only links — node ref to door URL — not values or history. A cold boot with no root
nominates itself; two claimants settle by lowest ref.

**Join.** The shelf's self-description and resolver. It reads each module's `join.json`, probes the ports, and keeps
two columns apart: *should*, what the files say, and *is*, what answered just now. Its one act is resolution: a
declared-but-down door is started through ProcessWrapper and answered as "starting".

**Should and is.** Join's two columns. *Should* is the declaration; *is* is the probe. They never merge, because the
gap between them is the information.

**Door table.** `DOOR_TABLE` in the Electron shell: the authoritative list of doors a window boot raises, with their
directories, ports, scripts, arguments, and environments. The headless launch path has its own, smaller table.

**join.json.** A module's self-description: name, kind, port, start command, whether it is wired at boot, and a
one-line description. Join reads these files.

**help.html.** A module's own page: what it owns, what it refuses, how to read it from an agent. Usually with
sections for summary, concepts, and wiring.

**Self-test.** A module's gate. A command that proves the module in isolation and exits non-zero on failure. A door
that cannot prove itself is unfinished.

**Phoenix.** The upkeep registry and beat. It does not know what maintenance is; it runs entries their owners
register, every ten minutes, with a declared trigger, a lease, and a receipt.

**Entry.** One registered piece of upkeep: id, owner, kind, trigger, action, port, lease, receipt file, enabled.
An entry has two surfaces, a tick and an HTTP port, because a thread-only entry is an invisible process and a
port-only entry needs a caller to remember it.

**Trigger.** How an entry knows it is due: every, cron, on an event, or after a DAG ref. Declared, never inferred.

**Lease.** A bound on an action. The action must finish or be cancelled inside the lease; an overrun is recorded as
a failure. In INTP/1 a lease is also the authority primitive: expiring, revocable by silence, bound to one
capability.

**Receipt.** The record of a run: id, cycle, started, ended, outcome, changed, error. "Did the cycle run" is a fact
read from receipts, not a feeling. A receipt is a claim; the sender verifies artefact digests independently.

**Contract.** The shared vocabulary every wrapper publishes: state, error code, fix, needs_human. It is a library,
not a server. It defines six states, thirteen error codes, and four fix kinds: http, pw, agent, task.

**Fix.** A declared remedy on a failure. One of four kinds or none. An unknown kind is refused at publish time; a
failure with no declared fix is escalated, never improvised.

**Needs human.** A flag on a wrapper's report saying a declared fix did not work and a person must decide. It is
how the system escalates without pretending.

**ProcessWrapper.** The only place on a node where a process may begin. It launches a child, gives it a row and an
append-only stream file, serves the output, accepts stdin, and kills with escalation.

**Life.** One run of one child process, with its own id, pid, start, exit code, and stream file. One life equals one
file. A repeat launch is a new life, not a mutation of the old one.

**Stream.** The text a child produced, served as a copy to each reader with its own cursor. A slow reader is told
when text is shed; the file still holds everything.

**Watchdog.** A long-running helper that must be visible. It is a ProcessWrapper row, not a scheduled task. The
standby guard is a watchdog.

**Services.** The catalogue of what a node could make. One JavaScript data file per service, loaded as data and
validated against a schema, never executed. It declares; it never runs.

**Advert.** A service's sell sheet: what it is, how long it takes, and its karma weight. The words a Menu row shows
are the advert's words.

**Inputs.** The form a service declares so a caller can supply what a run needs. The Menu builds the form from the
declaration.

**Needs.** A service's declared requirements: GPU, VRAM, RAM, cores, disk. The ResourceManager compares them to the
node's actual hardware.

**Karma.** A declared weight on a service advert, from zero to nine. The design says it is a local priority signal,
never money. Nothing computes or enforces it yet.

**Scheduler.** The book of jobs. It admits one job at a time, records what each asked for, runs it through a runner
seam, and publishes the queued and running state to State.

**Book.** The Scheduler's job store. The word is used the way a ledger is a book: a record of what was asked and
what happened.

**Job.** One submission: a service with inputs, or a graph of steps waiting on their predecessors. A job has an id,
a status, timestamps, a runner, a result, and an error.

**Step.** One unit inside a job graph, with its own service, values, and dependencies. A step graph waits on its own
predecessors.

**Runner.** The seam that executes a job. The runner shipping today is a dummy: it executes nothing and says so in
the result, so the wiring is real before anything runs.

**Dummy.** The current runner. Every result carries `executed: false` and a note saying nothing was executed. It is
an honest placeholder, not a broken runner.

**ResourceManager.** The register of what a node has and what is taken. It reads hardware honestly and keeps
bookings in one file, whole or refused whole. It will not accept a double booking; one app per GPU. It schedules
nothing and locks nothing.

**Booking.** A claim on a resource by a holder, for a time. It is voluntary, not enforcement; the holder is named so
a caller knows what it is waiting for.

**Menu.** The way in. The node tree from State, one row per service, the advert beside it, the inputs page on
click, and one booking on the Scheduler. It starts nothing and stores nothing.

**Train of Thought.** The durable intention DAG. One node per intention, with why it exists, dependencies, ordered
next actions, and an append-only trail. It is not a job log.

**Node (ToT).** One intention in the Train of Thought, with a short ref like `64a4cbb3`. Not to be confused with a
machine node; context decides.

**Ref.** The short identifier of a Train of Thought node, used in session briefs and trail lines.

**Intent.** The paragraph on a Train of Thought node that says why the work exists and what "done" means. It is the
most important field; a node without an intent is a title, not an intention.

**Deps.** The dependencies of an intention: other refs that must be closed before it is takeable.

**Next.** The ordered actions left on an intention. A node with no next action is either done or stuck; the frontier
says which.

**Trail.** The append-only record of who touched an intention and what they did. A session that serves a ref writes
a session line.

**Frontier.** The generated brief from the Train of Thought store: what is open, what is ready, what is stuck and
why. It is regenerated on every save and is the starting point for a new session.

**Echidna.** The agent's face on the LAN: a door with a talk pane that clones the real session, an Easy Mode pane
beside it, media, and optional speech. One Echidna per LAN.

**Easy Mode.** The interface beside the transcript: one big question at a time, tappable answers, a declared list of
launch buttons, media, and the honest state of speech. HTML is additional, never instead of the transcript.

**Tell Mom.** The one verb for telling the operator something, with a policy and a receipt. The Echidna pane is
always a channel; Discord is the phone channel, outbound only. It is a generic relay and a workaround for now, until
the cluster nodes work as the relay; it is not the inter-node transport design.

**Access.** The command door: a line in, the console back, from a node that already holds the privilege. The door
holds no privilege itself.

**EchidnaAccess.** The SYSTEM agent on port 8142 of each node that actually runs the command. One install per node,
then no UAC prompt and nobody at a keyboard.

**Portal.** The phone face of a node: one page on 8888 with a microphone and a text box, talking to this box's own
Hermes instance. Three sizes of the same answer: the answer, a spoken line, a six-word bite.

**Hermes.** The agent runtime installed on each node. HermesService reports whether it is installed, at what
revision, running or not, and whether its brain is local or cloud.

**Brain.** The model a Hermes instance points at. A local llama.cpp on this box or on the LAN is a local brain; a
hosted provider is a cloud brain. It is read from the node's own config, never guessed.

**Tier.** A level of the same pattern: node, LAN, and later cluster or site. The LAN State and LAN Phoenix are the
same code one rung up, distinguished by data directory and state URL.

**scope.self, scope.children.** The contract at every tier: what this scope is, and what children it has. They make
a LAN a child of a larger tree without changing what a LAN is.

**MCP.** Model Context Protocol. Every door is usually also an MCP server at `POST /mcp`, so an agent can discover
the fleet by calling tools instead of reading a prose brief.

**INTP/1.** The Inter-Network Transaction Protocol proposal: outbound-only store-and-forward transport, capability
manifests, leases, signed progress, verified receipts, karma as local priority. No implementation exists.

**Capability manifest.** A node's declared offer: capability, verbs, schema, limits, hash, version, expiry. A
request addresses an entry in a manifest; an unknown capability is a refusal.

**Broker.** A word used in the INTP/1 proposal for an exchange point between networks, and in an earlier Train of
Thought sketch about Discord. It is not settled as the operator's model; the relay question is deferred. Discord in
Tell Mom is a temporary generic relay, not the cluster relay.

**Envelope.** The unit of trust between networks: from, to, verb, meters, transaction id, digests, signature. The
carrier can change without changing the trust model.

**Errors tree.** The operator's shape for failures: at node level `node.<ref>.errors.<source>.<object>` — the
`node_object_root_pointer.errors.sourceName.attachedObject` — with each source owning its own branch and attaching
its error object. At LAN level the same errors are resolved into each node's `errors` in the LAN object's `nodes`
array (`lan_object_root_pointer.nodes_array.errors`). The LAN Phoenix pings it every LAN cycle; the LAN cycle
overrides the node cycle and usually calls the node's `.tic()` from LAN level. Not built yet.

**Typed absence.** An answer that says *why* there is no value — absent, unreachable, timeout, cycle — instead of
returning a stale value or zero.

**Pull, not push.** The fleet's transport rule. A node pulls; nothing is pushed into someone else's machine. A push
is an invisible mutation, and a single bad push breaks every node at once.

**Zero security.** The interior posture: no TLS, no credentials, everyone on the LAN equal. The only gate is
visibility. It is a deliberate LAN-only choice, not an oversight.

**Receipts, not claims.** The proof culture: read back what you wrote, verify the version or the content, and do
not call a 200 a result.

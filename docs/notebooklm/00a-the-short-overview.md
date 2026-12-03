# Hydra V2 — the short overview

This is the tight version, written to be listened to in one sitting. The detailed chapters are beside it; this one
keeps the whole shape in view. The numbers were read from the live system on the evening of 30 November 2026.

## What it is

Hydra is a home-LAN operating layer for spare computers. Every machine runs a shelf of small, self-describing
servers called doors. Every door owns one folder, one port, one page, one data directory, and one branch of a shared
bulletin board called State. Any person or agent on the network can see the whole house and ask it to make
something — a picture, a song, an answer, a render — without a cloud account, a central server, or a middle man.

The old README puts it in one line: any app on this LAN should appear on every node's menu as a service, one user, zero
security, karma instead of money. None of that is fully delivered. The project calls itself a construction site,
and it is roughly day one hundred and twenty-four of a three-hundred-day build.

## Why it exists

The premise is generous people offering spare computers. A house already owns a small datacentre — a gaming PC, an
old laptop, a workstation with too much RAM, a shelf of drives — and most of it is idle. The available software is
either cloud-shaped, which wants an account and a card, or admin-shaped, which wants a terminal and a person who
remembers every address. Hydra is the layer between those failures.

The operator's own frustrations are the requirements. He is done being the middle man between his machines. He
wants to type a command in one place and read the console back from any node, with no UAC prompt and nobody at the
keyboard. He wants the machine to tell him when something is wrong, not the other way around. He wants a normal
person to walk up to a screen, say one word, and get an answer without reading five pages of agent output. And he
wants a spare 980 Ti to make its own sale advertisement, using only the Hydra app running on it.

There are three concentric ambitions: the node, the LAN, and the network of LANs. The node is a self-describing
shelf. The LAN is every node publishing its own facts so any reader can assemble the whole house. The network of
LANs is INTP/1, a protocol proposal for outbound-only, store-and-forward transactions between homes behind double
NAT. The first two are code. The third is a document.

## The shape

A door is an opening into the node, not the node itself. It publishes a `join.json` that says its name, kind, port,
and start command. It usually carries a help page and a self-test. It writes only its own branch of State, from
facts it alone is authoritative about. Nothing relays another module's facts.

The window's launch table has twenty-two doors. A second headless launch path has nine. The difference is real and
is one of the live gaps.

State is a bulletin board, not a database. It boots blank by default, holds entries only as long as their
registrant lives, and serves a whole value to a stranger and a delta past a mark to a familiar reader. The live
node also runs it with an optional board file that replays at boot; the file is a replay aid, not the truth.

Join is the shelf's self-description and resolver. It keeps two columns apart: should, what the files say, and is,
what answered just now. Asked for something declared but not running, it starts the door through ProcessWrapper
and answers "starting", so a lookup never says "not found" when the truth is "not started yet".

Mirror is the reader. It pulls known entries from this node and its peers, folds them into one LAN object, and
serves it as machine JSON and a markdown brief. It holds no truth and has no writes. Stop it and every node keeps
working; only the view is diminished.

Phoenix is the upkeep registry and beat. It does not know what maintenance is; it runs entries their owners
register, every ten minutes, each with a declared trigger, a lease, and a receipt. A registration is not valid
until it has both an in-process tick and an HTTP port, because a thread-only entry is an invisible process and a
port-only entry needs a caller to remember it.

ProcessWrapper is the only place a process may begin. Every child gets a row, a stream file, and a stop button.
Nothing runs invisibly. A watchdog that cannot be seen is a bug, not a feature.

Train of Thought is the durable intention DAG. One node per intention, with why it exists, what it waits on, the
ordered actions left, and a trail of who touched it. It is not a job log. A scheduler run creates no node here.

Echidna is the agent's face: a talk pane that clones the real session, an Easy Mode pane beside it with one big
question and tappable answers, and optional speech. Tell Mom is the one notification verb, with a policy and a
receipt. Access is the command door, talking to a SYSTEM agent on each node so the door itself never holds
privilege.

## The laws

Nothing runs invisibly. No bare autostart. Zero security on the LAN by design; the only gate is visibility. Module
everything: one folder, one port, one page, one data directory. Every module proves itself in isolation.

State is a bulletin board with per-owner branches, never a hub. It boots empty; anything durable goes to Train of
Thought or memories. A branch that must survive a restart needs a heartbeat. One name has one owner; a foreign
write is refused with a sentence that says how to fix it. Status is read, never written: a green dot is a
heartbeat, grey is silence.

The fleet pulls, never pushes. A push is an invisible mutation on someone else's machine. Shelf sync is pull-only,
and there is no rollback yet.

Idle belongs to the Scheduler. A work definition is not a process name: an idle server holding a model is parked,
not busy. On this box the operator's rule is thirty minutes with no GPU or AI activity before the miner may resume,
because a forty-five second grace stole the card mid-render.

Receipts, not claims. Read back what you wrote. A 200 is not a result and a successful tool call is not a
successful task. Measure, don't guess; a number without its conditions is a rumour with a decimal point.

The controller owns failures. A failed entry becomes a note in Echidna's thread; an agent turn is spent only when the entry
declares a fix, at most once every ten minutes. A door that does not answer is named LATE; one relaunch is allowed
by policy, and the current launcher does not yet do it. More than one is a loop. There is no single error branch in
State yet; the operator's shape is `node.<ref>.errors.<source>.<object>`, resolved as `nodes[].errors` for the LAN
Phoenix to ping every LAN cycle. The LAN cycle overrides the node cycle but normally calls the node's `.tic()` from
the LAN level. That is the missing piece. Every refusal names the fix.

No extra threads or processes unless it is the service. The ceiling must be a constant in the source. When is the
operator's call, not the service's.

Karma, not money. No payment path anywhere. Karma is local priority, not a ledger asset.

## What is running tonight

The spine is real. All twenty-two doors in the window's launch table answered their health routes. State held one
hundred and twenty-four branches; the LAN State held twenty-four. ProcessWrapper had seventy-five process lives in
its table, twenty-nine live. Mirror saw nine nodes and counted five alive. MinerState read eight miners of nine.
The Scheduler had sixty-one jobs in its book. Phoenix had eight entries on the node and ten on the LAN, with two
failures visible and receipted. Access had eight nodes configured and four agents up. HermesService knew four
nodes. Services offered ten definitions here and twenty-three across the live fleet.

The repository is about eighty thousand lines of JavaScript, one thousand two hundred and seventy-four tracked
files, a clean tree, and thirty-nine module folders. Thirty-five have help pages, twenty-nine declare themselves
in `join.json`, eighteen carry self-tests. The window's table has twenty-two doors; the headless table has nine.

The Train of Thought held eighty nodes: sixty active, one blocked, two open with no next action, three
parked on purpose, fourteen done. The board calls that sixty-one open intentions. The near-term layer was the State tree,
the memory rule, and State to file and State from file. The review added the State error section. The one waiting on
the operator was Salvage main.

The fleet is uneven. The roster declares seventeen machines; nine appear on the LAN, five are alive by Mirror's
count, seven are absent, four are unmanaged. This box was hashing PearlPow at about 24.2 terahashes per second with
114 shares accepted and zero rejected. The 980 Ti was silent; MinerState said so as a typed absence, not as zero
hashes.

## What is built, and what is only intent

Built and running: the shell and its door table, ProcessWrapper, State, Event_Handler, Join, Services, the
Scheduler's book, ResourceManager, Menu, SessionDiary, Train of Thought, StateResolver, Mirror, the LAN State, the
LAN Phoenix, Echidna, Tell Mom, Access, TTS, MinerState, HermesService, LiteGraph, and the portal. Built but idle:
the microphone, camera, speaker, wake word, comms hub, FirstRun, AppPlug, StateToFile, StateFromFile, Store,
PhoenixCycle, and Monitor. Two libraries: Electron_Wrapper and Contract. One empty folder: Core, the old name of
the resolver.

Only intent: INTP/1 and the inter-node relay (the broker question is deferred); the errors tree and the LAN cycle
hierarchy; install-from-zero and shelf rollback; the Scheduler's real runner; service
install blocks; the Store migration; the recursive tier model and the SERVICE wrapper; the display that renders
State by template; the character voices as locked files; the phone's native microphone; the transfer layer; the
karma computation; and the fleet-wide self-update. The largest of these is the runner: sixty-one jobs have gone
through a dummy that says, in every result, that nothing was executed.

## Where it is drifting

The documentation lags the code. The generated HTML pages, now archived under `docs/obsolete/`, are from early
November. The old README, also archived there, still describes Core as the heartbeat and quotes thirteen doors and
forty-three MCP tools. The live system has
twenty-two doors, StateResolver on 8136, and a much larger shelf. The user is right that the Train of Thought is
more current than the docs.

The two launch tables disagree: twenty-two doors versus nine. A headless boot is a much smaller node — no Event
door, no diary, no Train of Thought, no Mirror, no Echidna, no Tell Mom, no node Phoenix, no Access, no MinerState,
no HermesService, no LiteGraph, no portal.

The process table and the listeners disagree. Twenty-two doors answer, but the process table shows fifteen running
and marks several core doors as killed. Some doors were started outside the table, or their rows outlived their
process identity. The "what is running" view and the "what answers" view are not yet the same view.

Three pairs of declared ports collide: StateToFile and HermesService on 8151, CommsNode and Store on 8160, AudioIn
and PhoenixCycle on 8161. Store and PhoenixCycle even declare wired-at-boot true while absent from both tables.
Nothing is broken tonight because the optional doors are not running, but the "one folder, one port" law is not
yet true across the whole shelf.

Phoenix has one failing entry — the FirstRun door on 8166 is unreachable — and the LAN Phoenix has one, the
resource-unusual check. These are visible failures with receipts, which is the failure path working.

Access is only four agents up out of eight configured. The agents that are up run as SYSTEM with an open bind;
that is the design, and it is also the largest concentration of privilege in the system.

The old central server at 192.168.1.100 is dead. The rebuilt Main at .106 has no Hydra installed, and some notes
and scripts still point at the dead address. That is why the daily fleet sweeps write into 123's own clone.

## The verdict

The spine is on track. The thing that makes Hydra Hydra — the shelf of self-describing doors, the per-owner State
board, the pull-not-push LAN view, the one visible process table, the declared upkeep registry, the durable
intention DAG — is built, running, and proven by live numbers. That is not a demo; it is a working operating layer
for one node and a readable view of a small fleet.

The product is not on track to be finished on the current trajectory unless the execution seam closes. The
Scheduler is a book that does not run; the service definitions describe installs that do not install; the
installer does not exist; the inter-node relay does not exist. These are the hands, and the hands are missing.

The foundation work the DAG has chosen next — the State tree, the memory rule, and State to file and State from
file — is the right order if the goal is a system that survives a cold boot and does not become a database. It is
not the order that produces a flashy demo. That is a legitimate choice, and it is the operator's to make.

The one decision waiting on him is Salvage main: the old .100 box, its data, and whether the fleet server follows
the rebuilt machine to .106 or stays with Jim's laptop. Until that is settled, the fleet has no central sweep and
several notes are unnumbered. That is the only blocked item on the board.

If you remember one sentence: Hydra has built the nervous system — the doors, the board, the heartbeat, the
intentions, the receipts — and it has not yet built the hands. The hands are the real runner, the installer, and
the access agent everywhere. Everything else is either done, declared, or honestly parked.

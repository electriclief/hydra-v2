# The backlog and the decisions

The Train of Thought is Hydra's durable memory of what is owed. It is not a job log and not a calendar. It is a DAG
of intentions: each node carries why it exists, what it waits on, the ordered actions left, and an append-only
trail of who touched it. The frontier brief is generated from the store on every save.

On 30 November 2026 the store held eighty nodes. Sixty were active, one was blocked, two were open with
no recorded next action, three were parked on purpose, and fourteen were done. The monitor calls that sixty-one open
intentions.

This chapter groups them by theme, names the ones that matter most, and ends with the decisions that are actually
waiting on the operator rather than on code.

## The board's own next three

The board's near-term layer, in the order it was written up:

*State tree: each node registers its subtree, readers pull with marks.* One object addressed by path:
`state.nodes.<ref>.<child>`. Each node registers its own subtree in its own State. A reader takes the member list
from Join and pulls each member with its own marks, assembling the tree locally. Done means a node's subtree exists
at boot at N=1, a reader assembles N peers in parallel without hanging on a dead one, and the Menu shows every head
with its Phoenix cycle counter. No central server, no push, no lease, no TTL.

*Memory: three shapes, one rule — code goes to git, data does not.* Decide once where Hydra keeps things: whole
documents as JSON files, append-and-query history in SQLite per node, blobs as files referenced by path, logs
rotated. The LAN tier owns no database at all; it is derived and disposable. The next actions include rotating the
large ProcessWrapper stream logs and moving the receipt, event, and document tables into the Store module.

*State to file, state from file — persistence as two doors.* One door keeps an atomic snapshot of what the registry
held; another replays it into an empty registry; neither can turn a file into the truth. A replayed entry never
overwrites a live owner, a role is never restored from a file, and a torn snapshot is a typed failure that names
the path. Done also means the pair is switched on deliberately per node.

These three are foundation work. They do not produce a flashy demo, but they are what makes a cold boot honest and
a restart survivable. The order is a legitimate choice.

## The blocked one

*Salvage main* is the only blocked node. The old .100 box powers off after a few minutes, its sshd service object is
flagged for deletion, and the data on it is not fully backed up. The box was rebuilt on 10 November onto a new
motherboard and moved to 192.168.1.106 over Wi-Fi. It has no Hydra installed, and the old server at .100 is dead.
The daily fleet sweep notes have been written into 123's own clone because the shared server at .100 is
unreachable.

This is the one item the monitor labels as waiting on the operator. The decision is whether the fleet server
follows the rebuilt box to .106 or stays with Jim's laptop, and whether the salvage kits are worth keeping before
the old disk is wiped. Until it is settled, several notes are unnumbered and the central sweep has no home.

## The parked three

*Brokers pool on a root state: today one LAN root, later a child of a tree.* Parked, and the operator has said the
broker concept in this pack missed his point. Do not develop this description; the relay model will be discussed
separately.

*Broker: Discord as a temporary generic relay — DEFERRED.* The operator's correction of 30 November: the broker
concept in this node is not his model and missed his point; it will be discussed later. Discord is a generic relay
for now, a workaround until the cluster nodes work as the relay, not the inter-node transport design. The node is
parked at `0d6a276c`; its file map is in `module/TrainOfThought/data/thoughts/0d6a276c/README.md`.

*LiteGraph: the shelf drawn live, and the registry sheet it unlocks.* The module is built and running on 8150. The
operator's decision on 28 November was to abandon further development for now: LiteGraph was the way of explaining
the direction, not the direction itself. The durable model is filed as *Node level: recursive modules, a SERVICE
wrapper, and state you can undo one step*. The sheet stays as an artifact; no further work on that train.

## The open work, by theme

### 1. Fleet access and agents

This is the largest cluster and the one closest to the operator's daily pain.

*EchidnaAccess: one install per node, then the operator is never the middle man again.* Done means a node with the
agent installed answers /exec as SYSTEM from the controller with no UAC prompt, survives a kill within a minute and
a reboot, and records every call and refusal in an audit trail. The app should show each node's access state with
an install action and the audit stream, so the terminal stops being the product. A box with no admin channel costs
one elevated line, typed once, ever.

*Every rig node must take commands from the Hydra client (agent, not ssh).* The Access door on 8143 POSTs /api/run
to the node's agent on 8142. Today that works on gtx1660 and on 123, but not on xpsw, rex, jims, robert, or
richard. xpsw is the blocker: OpenSSH installs but sshd refuses to start, so the ssh fallback is dead too. The fix
is the one-paste agent install on every node, and the agent becomes the definition of "joined".

*Hermes is a service: installed per node, started, and the brain it points at.* Every node in the roster can have
Hermes installed or updated from this controller with one call, started as its own Windows task, and the fleet can
answer which nodes have Hermes, at what revision, running or not, and whether the brain is a local llama.cpp or a
cloud provider — from State alone, no ssh needed. The install is proven on gvtx980, then 1660, jims, and robert.

*Every node runs Hermes and a llama.cpp model sized to its card, as a service.* Hydra is Hermes-happy: a node
offers a Hermes agent and a llama.cpp server with a model that fits its VRAM. That pair is what makes local
housekeeping possible at all. The model choice should be derived from measured VRAM, not the card's marketing name.
The Process Manager should supervise llama-server through the watchdog table so it is visible and stoppable.

*Richard (.137) and XPSW (.142)* are the two broken rig nodes. Richard's sshd runs but neither fleet key is
authorised, so there is no remote shell; his miner answers, but he is on a dead pool. XPSW moved from .107 to .142
and runs its own Hydra node, but Join and the roster still said .107, so Mirror never saw it.

*Every miner box exposes what it is doing, or it is not on the tree.* Every box in the roster that hashes should be
readable by MinerState, directly or through the Access agent. A box with neither is a blind spot the tree cannot
show; robert and rex were exactly that.

### 2. State, memory, and the LAN tier

*Root state node: one claim, a table of pointers, and a resolver with an address.* Exactly one node holds the root
role at any time, and the role is a claim with a lease, not a server. The root holds only links, no values and no
history. A cold boot with no root nominates itself within about two seconds, and two blind claimants settle by
lowest ref without losing anything. When the root dies, a survivor claims and rebuilds the pointer table from Join
members. The resolver answers a path with a live value in one hop per link, and a typed absence instead of a stale
value. The open work is proving split brain harmless, killing the per-node pointer copy, and running a partition
test: two registries, then heal.

*LAN view: Core publishes, Mirror reads, the Menu shows every node.* Every node publishes its own subtree in its own
State; any node reads them and renders one LAN. The node tree should show up, running, waiting, progress and its
age, and the services a node can switch to, all parsed from State, never probed.

*LAN tier above the node tier: top-level State, Phoenix cycle, Scheduler, Access.* One instance per LAN that sits
above the per-node ones, so a LAN can later be a child of a global tier. The contract at every rung is `scope.self`
and `scope.children`. The LAN State and LAN Phoenix exist; the LAN Scheduler and LAN Access publishing are not in
today's table.

*State is a bulletin board with per-owner branches, never a hub.* The law is written; the open work is the last
mile: a node that reads "no report" while the fleet sees it up and mining because its State door answers nothing.
That is a shelf-rollout problem, not a State problem.

*Events go through Event_Handler; State holds metadata notes, never payloads.* The open work is the palette
ownership question: is the palette owned by the shell for out-of-process producers, or by each module at boot? And
a box that publishes no standby row because its guard predates the shelf pull.

*AppPlug: plugging console apps into the state resolver.* The adapter is built. The open work is to let a manifest
watch more than a console — an HTTP probe, a file tail — and to let one adapter hold several apps. It should be
proven with a real miner console compared to the miner's own API on the same second.

### 3. The human interface

*Talk to Echidna: the Menu's mark becomes the conversation, the interface sits beside it.* Most people will never
read five pages of agent output. The Menu's golden-layout div that holds the SVG logo becomes the conversation;
the right pane is Easy Mode, where the same work is buttons, pictures, and one big question at a time. HTML is
additional, never instead of the transcript. The transcript is an honest clone of a real Hermes session, not a
re-imagining. The thread survives a restart because it is a file, not memory. It must be usable at 1024 by 600 with
big hit targets, because the old GPUs and 1050 laptops are the audience.

*The board and the shared talk: Monitor above, conversation below, identical on every node.* Echidna is two
halves: a board that is replaced, never scrolled, one card at a time, with back walking the stack; and the talk
that stays below. The conversation is published to State as `node.<ref>.echidna`, so every node shows the same one
— single writer, no merging. The board should accept outputs from any module, not just the agent, and a goal card
should show progress as a number when the goal is measurable. Viewer mode must be honest about staleness: show
"published twelve seconds ago" so a dead host is visible.

*The Menu tab shows every node: the node list must scroll.* The app's Menu tab should show node cards with a
visible, draggable scrollbar, and a page fix should reach that tab without restarting the app. The reload control
was written and then reverted when the window was misdiagnosed; it needs to come back as a visible button and
Ctrl+R that reloads the active iframe, not the shell.

*The display renders what State holds: one template per kind, follow the stream.* One page, not a tab per module,
subscribes to the State stream, renders each entry by the render map its door declared, and follows the tree. A
door that appears shows up; a door that dies pops. No per-module code in the display and no Join probe. The render
maps already ride on every registration; the vocabulary and the page are missing.

*Wire the Thoughts tab into the window.* The door answers on 8135; the window still has to raise it and show it as
a tab owned by ProcessWrapper, so no console is ever loose on the desktop. The next actions are to stop the
hand-started doors before launch and relaunch the window.

*A Hydra reboot is a wave: launch every door, then wait once.* A cold boot should bring all doors up in a handful
of seconds, and the number that explains any remaining delay should be a per-door startup time read from
ProcessWrapper, not guessed from a page. The open question is whether the remaining fifteen to thirty seconds is
cold file cache and Defender; the test is to re-time a warm boot of the same table.

### 4. Services, installers, and first run

*Service definitions carry an install face (schema v2).* Every definition should read with schema 2, carry an
install block whose steps each have a mechanical verify, and show a credited installer-history entry for every
behaviour change. The loader is green; the content is the work. yue-music is the pattern; llama-chat,
qwen-image-2.1, and minimax-h3 follow. The same pass should declare minimum requirements on every service and
allow one service name to carry several backends.

*An installer executes a service.json install block.* A node can be handed a service name and a target, and the
install runs from the definition steps with nobody driving: claim, execute, verify, record evidence, close. This is
not built.

*First run without a ritual: adopt the agent you already have, or install Hermes; probe the brain before trusting
it.* Detection order: an agent already on PATH is adopted and told that in Hydra it is Echidna. Otherwise Hydra
installs Hermes as part of the init. The brain is probed with one real call before it is trusted. This is FirstRun's
job, and FirstRun is not in the launch table.

*Init package for a bare PC: inventory truth, anomaly alerting, first run, speech pair, scheduler nesting.* The
operator's model is settled: Hydra either adopts an agent that already exists or installs Hermes; there is no
ritual; Phoenix carries a personality; the speech pair is services; the scheduler nests. This is a package of
several trains, not one.

*Speech pair as services: TTS is real, STT is a capability without a service.* AudioIn captures 16 kHz mono, and
whisper-cli is the recogniser on boxes that already have it. The work is to make STT a library service with needs
and karma, map it in Services, and prove one real transcription.

*Scheduler nesting: node book, LAN book, a third rung — same shape at each rung.* The pattern exists twice: the node
Scheduler on 8132 and the LAN Scheduler that was built once. A third rung is declared and stubbed with refusals,
never faked. The operator's relay model is deferred, so the third book is not described here.

### 5. Portals, voice, and the room

*The communication portal on 123: one conversation, three sizes, a name per person.* A phone on the LAN opens the
portal, holds a real conversation with this session, and gets a spoken answer in a few seconds. The desk keeps the
record, and every person has their own name and their own conversation, with no credentials and no TLS because
everyone on the LAN is a full user. The open work is proving the desk turn and the phone turn in flight at once,
soaking the warm child across a long session, making the portal's State entry persist, and giving the portal its
own help section.

*The phone's microphone: real access without an https origin.* Chrome will not trust a plain HTTP origin for the
microphone. The working path is a Termux proxy on localhost; the native path is an APK. Neither is done.

*The Kate portal: one room on Jim's laptop that hears, answers, and hands over.* A person walks up, says one word,
and the whole exchange is visible and audible on that screen: a chime when the microphone opens, the words as they
are heard, the answer in a female voice, a second chime when it returns to waiting, and a switch to the live
Echidna session when the person asks for Kate. Destiny, the local model, answers; Kate is Echidna, never a new
instance. Every turn is on disk so a later session can continue the thread.

*Character voices from a description (Sophion, Destiny, Kate).* Three distinct, repeatable voices that need nobody
else's recording: the timbre comes from an instruction string, so the same text recreates the same voice on any
node. Each character should have a fixed instruction in a file, an expressive sample set measured for real-time
factor and pitch, and one engine chosen with numbers. The samples exist; the locks and the serving node do not.

*Wrap the voice engine as a Hydra V2 service.* A node can pick "speak this line in Kate voice" from the Menu, the
Scheduler books the GPU, the miner stands down, and the line comes back as a WAV with its real-time factor and the
provider named. This is the service face of the voice work.

### 6. The fleet's own operations

*Hydra learns to update itself, and idle mining becomes a registered service.* Every node can answer what commit it
is running and whether it is the fleet's, asked once a day by itself, from the Menu, and from Echidna. Idle mining
becomes a registered service on every node with a card, so the node's row says "mining" with a measured rate
instead of hiding a standby inside ProcessWrapper. The open decision is the publish side: a pull-only updater means
the other nodes can never receive this node's fixes unless 123 pushes, or the nodes pull from 123 and GitHub is the
backup.

*Offload to local agents: every node has llama.cpp, so Hydra should hand work to its own fleet.* Agents become a
declared Hydra capability that Echidna can call over MCP: keep help pages current, babysit services declared to run
on N nodes, and do any job a local model can do. Offload is a job like any other, not a parallel universe. An agent
gets no shell by default; tools allowed per node are declared, and a call that needs what a node does not offer is
refused at the door. One Echidna per LAN still: the fleet's agents are workers, not a second brain.

*Every miner box exposes what it is doing* overlaps the access cluster, but its fleet meaning is distinct: a box
with no readable miner is a blind spot, and the tree should say so.

### 7. Hardware projects in the same workshop

These are real work, but they are not platform features. They matter to the operator's week, not to Hydra's
architecture.

*The 980 Ti node makes its own sale ad, and Hydra is the studio.* Sell the desktop at .134 for three hundred
Canadian dollars by having that node produce the images, the video, the voice-over, the music bed, and the
assembly, all rendered on that node with the Hydra app running on it. Nothing hired out, nothing rendered
elsewhere. The standing policy for that node is: try every backend that fits, keep what works, uninstall the rest;
knowledge is the prize, and a 980 Ti costs forty dollars.

*MAME machines: the eight old laptops become arcade cabinets.* Linux Mint plus MAME plus operator-supplied ROMs.
From the player seat Linux does not exist: power on, and a game is running. The front end is a full-screen
cabinet-style selector that remembers the last game and boots straight into it unless the player deliberately
re-selects, with keyboard or joystick only, no mouse, no desktop, no window border, no cursor. Success is measured
in boot-to-gameplay seconds on the slowest laptop that still runs at full frame rate.

*Every keeper drive from the pile becomes a bootable tiny11 installer, with Windows on the same disk.* A drive out
of the "is it dead" pile boots tiny11 setup on ReX, setup installs to Disk 0 Partition 2 on that same disk without
a second machine or a USB stick, and the builder refuses any disk it cannot prove by the drive's own serial.

*Snapshot the ReadyNAS NV+ before archiving to it.* Nothing is written to the NAS until its contents are indexed,
so an archive never duplicates what is already there and never overwrites the only copy of anything.

*robert is a working node: Windows 11, Vulkan media, and a Hydra row you can see from 123.* Finish robert as a real
node in another room, with every service runnable on the hardware actually in it, and prove it with measured
numbers. Robert is Polaris: Vulkan works, fp16 does not, OpenCL works, ROCm does not exist on Windows.

*miner1 is a rig: sshd, every PCIe slot counted, llama.cpp Vulkan plus SRBMiner plus lolMiner plus a launcher.*
Done when ssh answers, the PCIe report states how many of the eight slots carry a live controller, and the rig's
services are visible.

*A CUDA build runs on Maxwell-class cards, measured.* Build the audio stack for sm_52, run it on the 980 Ti, and
record the wall-to-audio ratio beside the Vulkan number.

### 8. Design and vocabulary

*Hydra V2 design — what is built, what is open* is the node that asks the three old questions: answer Q3 (node
order) so the LAN rows stop saying "no report"; decide Q2 (Idle Service owner) before more standby logic is
written; decide Q4 (module map in help) — the generator exists, the link does not.

*Hydra V2 IS an ssh tunnel with a terminal window (the target shape)* is a design note, not a build order. The
operator's concept from 7 November is that Hydra should be an ssh tunnel: the agent runs one line at a time, but
the window shows a terminal that behaves like a real shell. It is a statement about the target experience, not a
request to rewrite the transport.

*Deferred questions: ask them when the operator is ready.* No question that was asked and deferred gets lost. Each
is captured at the moment it is deferred, listed under this ref, and answered once into a decision trail line. The
operator triggers the backlog with the sentence "Train of Thought — I am ready for outstanding questions."

### The state error section — new requirement

The operator, listening to the first audio overview on 30 November, named a missing piece: a State **error** section
that the Phoenix cycle can direct Echidna to. What exists is split. A wrapper is supposed to publish
`agent.<ref>.<wrapper>` with `state: failed`, an error code, and `needs_human`. Phoenix writes a receipt per failing
entry and the LAN instance publishes the last receipt as `lan.entry.<id>`. The node instance has no LAN state URL,
so the `node.<ref>.entry.<id>` branch in the code is unreachable. It also calls Tell Mom, whose pane channel posts
into Echidna and whose Discord channel posts to the phone. There is no single branch Echidna reads as "the errors."

The operator's shape, not built: at node level `node_object_root_pointer.errors.sourceName.attachedObject` — in
today's names `node.<ref>.errors.<source>.<object>`, where each source owns its own branch and attaches its error
object. At LAN level `lan_object_root_pointer.nodes_array.errors` (resolved): the LAN object's `nodes` array carries
each node's `errors`, resolved from the node branch, and the LAN Phoenix cycle pings it every beat. The LAN cycle
overrides the node cycle but normally calls the node's `.tic()` from LAN level. Nothing is built: there is no
`errors` branch on 8127, Mirror's `lan.json` `nodes[]` has no `errors` field, and the LAN Phoenix does not call node
`/api/tick` (there is no caller in the repo). The file map and proof plan live on ToT nodes `e5fef84f` and
`d627948f`; this paragraph may lag them.

## What is actually waiting on the operator

The board is careful to separate "waiting on code" from "waiting on a person". The second list is short.

*Salvage main.* The blocked item. The old .100 box, its data, and where the fleet server lives now that Main has
moved to .106. This is the only item the monitor labels as waiting on the operator.

*The three old design questions.* Node order (Q3), the Idle Service owner (Q2), and whether the module map belongs
in help (Q4). They are small decisions with large consequences for how the LAN rows read and who owns idle.

*The publish side of updates.* A pull-only fleet cannot receive this node's fixes. The choice is: 123 pushes, or
nodes pull from 123 and GitHub is the backup.

*The phone's microphone path.* Termux proxy now, or an APK later. The working detour exists; the native path needs
a JDK and the Android SDK, neither on 123.

*The portal's security posture.* Already decided: zero security on the LAN until go-live. It is listed here because
it is a decision that constrains work, not an open question.

## How to take work from this board

A session starts by reading the frontier brief and saying which refs it serves. It records that with a session
trail line, or with `session-start.mjs --session <id> --take <refs>`. It works only the refs it took. It closes a
node with the one sentence that says why, and the archive keeps the trail.

The board's own discipline is the answer to the size of the backlog. Sixty-one open intentions is not a schedule; it
is a map. The next three are named. The blocked one is named. The parked ones are named. Everything else is
available to be taken, but not required to be taken at once.

That is what "on track" means for a project of this shape: not that everything is done, but that nothing is lost
and the next step is written down.

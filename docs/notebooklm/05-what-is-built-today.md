# What is built today — the measured state on 30 November 2026

This chapter is a snapshot, not a promise. Every number below was read from the live system on the evening of
30 November 2026, between about 8:10 and 8:30 p.m. Eastern, on the controller node called 123. Where a number is a
count of files or lines, it came from the repository itself. Where it is a count of entries, it came from the
door's own API. Nothing here is estimated unless the sentence says so.

## The short version

The spine is running. Twenty-two doors answered their health routes. State held one hundred and twenty-four
branches. The LAN State held twenty-four. ProcessWrapper had seventy-five process lives in its table, twenty-nine
live. The Scheduler had sixty-one jobs in its book, all dummy runs. Phoenix had eight entries on the node and ten
on the LAN, with two failures visible and receipted. Mirror saw nine nodes and counted five alive. MinerState read
eight miners. The Train of Thought held eighty nodes, sixty-one of them open. The repository was clean, with one
thousand two hundred and seventy-four tracked files and about eighty thousand lines of JavaScript in the modules.

That is not a demo. It is a working operating layer for one node and a readable view of a small, uneven fleet.

## The doors that answered

Every one of the twenty-two rows in the window's launch table answered its health route. The app's own shelf API
on 8130 was listening too (its routes live under `/api/basic`, so `/health` is a 404 there by design), and the help
site on 8199 answered. The phone portal is one of the twenty-two rows and answered with them.

The core five were first. ProcessWrapper on 8125 reported itself up since 29 November, with seventy-five process
lives total and twenty-nine live. Event_Handler on 8126 reported three registered events and a log file. State on
8127 reported one hundred and twenty-four entries and two thousand five hundred and forty-two changes. Services on
8128 reported ten definitions and zero refused. ResourceManager on 8129 reported zero bookings.

Join on 8131 reported its shelf root, dry false, and its self-description. The Scheduler on 8132 reported runner
dummy, concurrency one, and a book of sixty-one jobs. The Menu on 8133 reported its services URL and scheduler URL.
SessionDiary on 8134 reported its database path and site path. Train of Thought on 8135 reported eighty
nodes. StateResolver on 8136 reported ref 123, cycle 266, a five-second tick, five peers, five links, and the root
role. Mirror on 8137 reported nine nodes, eight peers, and one hundred and seventy-four refreshes without error.

Echidna on 8138 reported its agent path and its session. Tell Mom on 8139 reported its policy: a fifteen-minute
dedupe window, six messages per hour, channels Discord and pane, and a sender policy. TTS on 8144 reported Kokoro
up with the cast presets. Phoenix on 8146 reported eight entries, seven enabled, one hundred and ninety-five beats,
and its next beat in about eight minutes. MinerState on 8147 reported nine nodes and eight readable. The LAN State
on 8148 reported twenty-four entries and four thousand three hundred and twenty-three changes. The LAN Phoenix on
8149 reported ten entries, all enabled, five beats. LiteGraph on 8150 reported its sources healthy. HermesService
on 8151 reported four nodes. Access on 8143 reported eight nodes configured and four agents up. The portal on 8888
reported its transport and its instance.

The one caveat is Access: the first health probe timed out, and the second answered. That is a slow first response,
not a dead door, but it is worth naming because a door that answers on the second try is a door whose first
impression is a timeout.

## State: 124 branches on the node, 24 on the LAN

The node board held one hundred and twenty-four entries. The shape is worth understanding because it explains what
Hydra thinks is worth recording.

The `node.123` subtree held the node's identity, its active work, its APIs, its baseline, its build, its cycle,
its doors, its Echidna thread, its idle state, its inventory, its miner reading, its observations of five peers,
its portal, its scheduler, its ten service rows, its standby state, its state row, its told log, its unusual
reading, and its upkeep row.

The `pm.*` subtree held the process record: `pm.root`, `pm.commands`, `pm.summary`, and one `pm.processes.<id>`
per process life. There were dozens of them, including dead lives. That is why the board has one hundred and
twenty-four entries even though only twenty-nine processes were live. State keeps a dead life's branch until it is
dropped; the row is a record, not a claim that the process is alive.

The board also held `node.1660`, `node.gvtx980`, `node.jims`, `node.robert`, `node.xpsw`, and miner rows for
`node.gtx1660.miner`, `node.gvtx980.miner`, `node.jims.miner`, `node.miner1.miner`, `node.rex.miner`,
`node.richard.miner`, and `node.robert.miner`. Some of those nodes were not answering their own State doors; the
rows were either stale or published by MinerState. That distinction matters: a row in State is a record of what
someone said, not proof that the someone is alive now. Liveness is read from the heartbeat, not from the presence
of a row.

The LAN board held twenty-four entries: `lan.cycle`, ten `lan.entry.<id>` rows, `lan.fleet`, `lan.miners`, nine
`lan.node.<ref>` rows, `scope.self`, and `scope.children`. It held no `lan.access` row, no `lan.scheduler` row, and
no `lan.transfers` row. Those are things the design names but the current board does not hold.

## ProcessWrapper: 75 lives, 29 live

The process table is the most honest view of the box. Seventy-five lives had been recorded since the wrapper
started on 29 November. Twenty-nine were live. The rest were dead, killed, or failed, and their rows remained as
history.

The table included the doors themselves, the standby guard, the standby miner, two llama-servers on 8080 and
8081, a Hermes agent, several ephemeral probe shells, and repeated lives of Menu, Mirror, MinerState, Scheduler,
and the portal. The repeats are the signature of a restart cycle: a door is killed, a new life starts, the old row
stays. That is not a bug in the table; it is the table telling the truth about how many times the door has been
restarted.

The table also exposed a disagreement. The process table's door view showed fifteen running and marked several core doors —
State, Mirror, the Resolver, the portal — as killed, while those doors were answering their ports. Some doors were
started outside the table, or their rows outlived their process identity. The lesson is not that the doors are
fake; it is that the "what is running" view and the "what answers" view are not yet the same view. That is a
supervision gap, and the visibility law exists to catch exactly this.

## The Scheduler: 61 jobs, all dummy

The book held sixty-one jobs. Fifty-nine were marked done, two cancelled, none failed. Every result carried
`executed: false` and a note saying that the dummy runner executed nothing; in a real run, this is where the
service would start with its declared inputs.

The status line was specific and useful: `123 · GPU · Idle Service · PearlPow 24.2 TH/s · 2 parked (AI preempts)`.
It reported the node ref, the GPU role, the idle service, the measured mining rate, and the fact that two AI
processes were parked in memory while the card hashed. The same line reported the standby details: PearlPow on
pearlpow.unmineable.com:3333, 114 accepted shares, zero rejected, a rate of 24.2 terahashes per second, and an idle
grace of one thousand eight hundred seconds.

That is the shape of the product the operator wants: one line that says what the box is doing, with real numbers.
The fact that the jobs behind it are dummy does not make the line false. It makes the line a report on the node,
not on a job.

## Phoenix: the upkeep book

The node Phoenix had eight entries. Seven were enabled; `state.billboard` was disabled and had never run.

`tot.brief.probe` runs every six hours and checks the Train of Thought brief route. It succeeded.
`door.firstrun.alive` runs every five minutes and checks the FirstRun door on 8166. It failed: the door was
unreachable, and the declared repair could not find a ProcessWrapper row named for it.
`session.debt` runs every ten minutes and checks the portal's cycle debt route. It succeeded.
`session.advance` runs every ten minutes. It succeeded.
`scheduler.beat` runs every ten minutes. It succeeded.
`maintain_via_agent_checkup_richard` and `maintain_via_agent_checkup_miner1` run every five minutes. Both
succeeded.

The LAN Phoenix had ten entries, all enabled: miner liveness for rex, robert, jims, gtx1660, miner1, and richard;
agent liveness for xpsw; a resource-unusual check; a fleet version sync; and an Echidna session recycle. Nine
succeeded; `resource.unusual` failed.

The failures matter as much as the successes. They are receipts with an outcome, a time, a duration, and in the
FirstRun case a declared repair attempt that also failed. That is the failure path working: a named failure, a
declared fix, a receipt, and a visible row. The opposite of a silent retry loop.

## Mirror: nine nodes, five alive

Mirror's LAN object reported nine nodes, five alive, twenty-three services, twenty-three ready, zero booked,
seventeen declared in the roster, seven absent, four unmanaged, and nine with intent.

The five alive were 123, jims, ReX, Richard, and miner1. 123 is the self node, with ten services. Jims is a peer
with thirteen services. ReX, Richard, and miner1 are mining nodes with no shelf or no State door; they appear
because their miners publish or because they answer the Access agent.

The gone or stalled were 1660, gvtx980, robert, and xpsw. That does not mean their hardware is dead. It means their
Hydra-facing presence was not answering at that moment. 1660's miner has been readable on other evenings; robert's
shelf answers intermittently; the 980 Ti is parked for power savings; xpsw is stalled.

The roster's seventeen declared machines include the absent seven and the unmanaged four. The distinction between
"absent" and "unmanaged" is deliberate: absent means the machine is in the roster but not on the LAN; unmanaged
means the machine is known but deliberately not a Hydra node. The rebuilt Main at .106 is unmanaged. AndrewJames,
X120e, miner2, and Richard are also in that column at various times.

The Menu's own tree, reading State directly, showed ten nodes and eight up at the same time. Mirror, reading the
peer registries, showed nine and five. The numbers differ because the sources differ: the Menu counts every row it
can parse, including miner-only boxes and link values; Mirror counts the registries it actually pulled. That is
not a contradiction to be reconciled away. It is the "should" and "is" columns of the same house, measured at
different layers.

## The miners: eight readable of nine

MinerState read nine nodes and got an answer from eight. The numbers at the time of reading were:

This box, 123, ran SRBMiner on PearlPow at about 24.2 terahashes per second, with 114 accepted and zero rejected.
The 1660 ran PearlPow at about 113.6 gigahashes per second, zero accepted so far. miner1 ran PearlPow at about
150.8 gigahashes per second, one accepted. Jims ran Quantus at about 23.1 megahashes per second, forty-nine
accepted and one rejected. Robert ran Quantus at about 90.8 megahashes per second, 757 accepted and twelve
rejected. Richard ran Quantus at about 50.3 megahashes per second, 652 accepted and seventeen rejected. xpsw ran
Quantus at about 46.9 megahashes per second, forty-eight accepted and zero rejected. ReX ran Quantus at about
11.4 megahashes per second, twenty-three accepted and one rejected.

The 980 Ti box, gvtx980, was the unreadable one: its miner API returned nothing, even though the box was declared.
MinerState reported a typed absence rather than zero hashes. That is the difference between "not mining" and "not
answering".

The total PearlPow rate across the reporting boxes was roughly 24.5 terahashes per second, dominated by this box's
RX 6800. The Quantus boxes together were a few hundred megahashes per second. The numbers are not the point; the
point is that the fleet's mining is visible from one adapter, with accepted and rejected shares, without a
terminal on each box.

## Access and Hermes: the fleet's admin surface

Access had eight nodes configured and four agents up. The agents that answered reported their host, their user,
their uptime, their job count, and their last command. This box's agent had been up about fifty-eight hours. The
1660's agent had been up about twenty-four hours and had run eight jobs.

HermesService knew four nodes. That is a small number because Hermes is not installed everywhere yet, and because
the service is newer than the fleet. The intent is that every node answers whether Hermes is installed, at what
revision, whether it is running, and whether its brain is local or cloud. Four nodes is the beginning of that
answer, not the end.

## The Train of Thought: 80 nodes, 61 open

The store held eighty nodes. Sixty were active, one was blocked, two were open with no recorded next
action, three were parked on purpose, and fourteen were done.

The fourteen done are a record of delivered work: the module contract, the frontier handoff, the Phoenix beat, the
Phoenix registry, MCP access for agents, the LAN State, the LAN Phoenix, the LAN Scheduler, the Access LAN
publishing, the Menu reading the LAN State, State v2 with links and the tree verb, the Menu reading State instead
of join files, the mining boxes publishing through their own State wrapper, and the portal security decision.

The one blocked node was *Salvage main*: the old .100 box, its data, and the question of whether the fleet server
follows the rebuilt machine to .106 or stays with Jim's laptop. That is the only item the monitor labelled as
waiting on the operator.

The three parked nodes were the broker pool on a root state (deferred; the operator's relay model is not settled),
the Discord/broker sketch (parked on 30 November after the operator's correction), and LiteGraph. All are parked on purpose, not
forgotten.

The two open nodes with no next action were the Idle Service decision and the watch for a small Qwen model that
fits the RX 6800. They are on the board but not sequenced.

The near-term layer named in the board was the State tree, the memory rule, and State to file and State from file.
Those are the foundation trains: how a node's subtree is assembled, where durable things live, and how a cold node
gets its board back.

## The repository: 1,274 files, ~80,000 lines

The repository had one thousand two hundred and seventy-four tracked files and a clean working tree. The module
tree was about eighty thousand lines of JavaScript, plus HTML, CSS, JSON, and data. The first commit in this clone
is 6 November 2026. The old README written that day called the project roughly day one hundred of a three-hundred-day
build; by 30 November it is roughly day one hundred and twenty-four.

Thirty-nine module folders existed. Twenty-nine declared themselves in `join.json`. Thirty-five had help pages.
Eighteen had self-tests. The window's launch table had twenty-two rows; the headless table had nine. That is the
shape of a shelf that has grown by adding modules faster than it has grown by consolidating the launch paths.

The ProcessWrapper gate alone runs four hundred and twenty-three checks. The old README quotes Scheduler fifty-one of
fifty-one, Train of Thought sixty-three of sixty-three, service schema ten of ten, and Services ten of ten. Those
are the project's idea of green: a number, not a mood.

## What is not running, and why

The optional doors — AudioIn, VideoIn, AudioOut, WakeWord, CommsNode, FirstRun, AppPlug, StateToFile,
StateFromFile, Store, PhoenixCycle, Monitor — are built and idle. They are not in the window's table, so a normal
boot does not raise them. That is a deliberate choice for some (a microphone door should not hold a device when
nobody is listening) and debt for others (StateToFile and StateFromFile are part of the cold-boot story and are
not wired). Two of them, Store and PhoenixCycle, declare `wiredAtBoot: true` in their join files while appearing
in neither launch table; the declaration and the launcher disagree, and the launcher is what boots.

The LAN Scheduler is not running. A LAN-tier scheduler was built and closed as a train, but it is not in today's
launch table, and the LAN board has no `lan.scheduler` row. Only the LAN Phoenix runs at the LAN tier tonight.

The inter-node relay is not running. There is no relay module. Tell Mom's Discord channel is a temporary generic
relay — a workaround until the cluster nodes work as the relay — and it is one HTTPS POST per message.

The installer is not running because it does not exist. The scripts exist; the bundle does not. The shelf is on
essentially one disk. That is the largest single gap between the design and the product.

## What the numbers say about track

The numbers say the spine is real. The doors answer, the board holds, the heartbeat beats, the receipts record, the
fleet view assembles, and the intention store is honest about what is next. They also say the product is not
finished: the Scheduler does not execute, the installer does not install, the relay does not relay, the headless
node is a smaller node, and the process table does not fully agree with the listeners.

That is a system that is on track to be a system, and not yet on track to be a product. The difference is the three
hands: a real runner, an installer, and the access agent everywhere.

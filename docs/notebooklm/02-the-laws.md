# The laws Hydra follows

Hydra has a written house style, and it is not aesthetic. Each rule below exists because its absence already cost
a session. Some are the operator's own, stated as laws; the rest are derived from them. This chapter gives the rule,
the mechanism that makes it true, and — where it matters — the place the code does not honour it yet.

A rules list without its current gaps is a slogan, so the gaps are included.

## The operator's four

### Nothing runs invisibly

Every long-running thing is a row in ProcessWrapper: visible in the app, killable, with output. A watchdog that
cannot be seen is a bug, not a feature. A scheduled task or a Startup-folder script that starts something is the
same violation in another costume: the process exists and nobody can see who started it.

The mechanism is the door table. `DOOR_TABLE` in `module/Basic_App/electron/main.cjs` is the launcher; the shell
raises ProcessWrapper first, then each declared door through it. A watchdog is a row in `WATCHDOG_TABLE`, not a
task. The standby guard and the system watch are processes with rows. Every child gets a text file of its own under
`data/streams/`, and the file is the ground truth when the RAM buffer sheds text.

The corollaries matter. A door left out of the table does not come back after a reboot; it is not slow, it is
absent, and whatever proxies to it reports the proxy as broken. To stop something a task started, the order is
stop the task, disable the task, then kill the process; killing the child first while the instance is registered
as running makes restart-on-failure launch it again a minute later. And there are two tables: the window's and
`shelf-headless.mjs`. A door belongs in both, or it returns on one boot path and vanishes on the other.

**Current gap.** The window's table has twenty-two rows; the headless table has nine. A headless boot is a much
smaller node: no Event door on 8126 (the handler is loaded in-process, but its door and MCP tools are absent), no session diary, no Train of Thought, no Mirror, no Echidna, no Tell Mom, no node
Phoenix, no Access, no MinerState, no HermesService, no LiteGraph, no portal. This is the clearest live violation
of the rule in the repository.

### No bare autostart

A scheduled task or Startup-folder script that starts something is a violation. The client's door table is the
launcher. Anything that must come back after a reboot is a row, and the row carries its environment, so a tier
instance can be expressed as data: the LAN Phoenix differs from the node Phoenix only by `PHOENIX_DATA` and the
state URL.

**Current gap.** Some system-level services cannot be ProcessWrapper children by nature — the EchidnaAccess agent
is a SYSTEM task, because it must answer before anyone logs in. The design question is whether the app shows it as
a declared row with a status and a stop button, or leaves it to Task Scheduler. The rule says it must never be
invisible. That question is still open in the Train of Thought.

### Zero security, by design

No TLS, no credentials, everyone on the LAN equal. Do not add a gate and call it safety; a page that needs a secret
cannot be opened from a phone in ten seconds. The only legitimate gate is visibility.

This is not negligence; it is a stated interior posture. INTP/1 puts the entire authority surface at the boundary:
every door is the perimeter, the interior is never trusted to check anything, egress caps at the door, and there is
no shell structurally. A stolen lease is a bounded loss — a declared quantity of one verb until a time you can read
on a clock — not access.

**Current risk.** The portal on 8888 is plain HTTP with no credential, and it can run a turn as the operator. The
Access agent on 8142 binds openly and runs as SYSTEM. The design accepts both on the LAN; the old README says never
expose these ports to the internet as it stands. A TLS-and-credential portal was filed as a train and closed with
the operator's decision: zero security by choice, not to be built until go-live.

### Module everything

One folder, one port, one page, one MCP endpoint, one data directory per door. A module that cannot prove itself
in isolation is unfinished.

The mechanism is the folder contract. Each module has its own `package.json`, its own `join.json` with name, kind,
port, start command, and `wiredAtBoot`, usually a `help.html`, usually a self-test, and a `data/` directory. Join
reads the `join.json` files and probes the ports. The window reads the door table, not the folders, so a module can
exist without being launched.

**Current gap.** Thirty-nine module folders exist; twenty-nine declare themselves in `join.json`; thirty-five have
help pages; eighteen carry a self-test. One folder is empty. Three pairs of declared ports collide: StateToFile and
HermesService both claim 8151, CommsNode and Store both claim 8160, AudioIn and PhoenixCycle both claim 8161. None
of the colliding optional doors is running, so nothing is broken tonight, but "one folder, one port" is not yet
true across the whole shelf.

## State and truth

### State is a bulletin board with per-owner branches, never a hub

Each module writes only its own branch, from facts it alone is authoritative about. Nothing relays another
module's facts. Ownership is a property of where the entry lives, not a rule about who may write.

The mechanism is the State API. A registration names an owner. A foreign write or drop answers `409 not_owner`
with the sentence that fixes it. `takeover: true` is a declared hand-over. It is not authentication; anyone may
lie about a name. The design does not need authentication because the branch lives in the owner's own registry.

### State boots empty

It is a board, not a database. Anything durable goes to Train of Thought or to memories. An entry lives exactly as
long as the thing that registered it; absence reads as absence.

The mechanism is memory-only storage. State has no disk writes by default. The node's board file is a replay aid,
not the truth. StateToFile and StateFromFile exist to give a cold node its phone book back, but the design is
explicit that neither can turn a file into the truth: a replayed entry never overwrites a live owner's values, a
role is never restored from a file, and a torn or missing snapshot is a typed failure that names the path, never
an empty LAN.

### A branch that must survive a reboot needs a heartbeat

Publish-on-change is a cache, not a fact. Six branches vanished on a State restart and the board read as empty.
The fix is a heartbeat: the owner re-registers on a cadence, and the reader treats a stale beat as silence, not as
a value.

### One name, one owner

`register(..., { owner })`. A foreign write or drop answers `409 not_owner` with the sentence that fixes it.
`takeover: true` is a declared hand-over. The rule is about coherence, not security.

### Status is READ, never written

A green dot is a heartbeat, grey is silence; a file may assert neither. The same rule applies to the service
library: definitions are generated and carry a sha256; status lives on the wire.

The mechanism is the Contract publisher. A wrapper publishes `state`, `error.code`, `fix`, and `needs_human` into
an `agent.<ref>.<wrapper>` branch on a cadence. The display reads the beat; it does not write a status field.

### A gap must never stop a read

A malformed field produces a warning and a usable read; only a missing name or content is fatal. A reader that
throws on one bad branch is a reader that cannot see the other ninety-nine.

## Proof

### Receipts, not claims

Read back what you wrote: the door's `/health`, the controller's `rev`, the file's bytes. A 200 is not a result and
a successful tool call is not a successful task. Every step carries a verify, and the verify reads the version or
the content — a restart that lands the same build is a no-op dressed as work.

### "It ran" is not a proof

A command that exits zero has proved that a process exited. It has not proved that the door answers, that the
version changed, or that the operator can see the thing. The verify is part of the step, not an afterthought.

### Measure, don't guess

A number without its conditions is a rumour with a decimal point. Say how it was taken: cold cache? nineteen
simultaneous starts? which host? Before optimising anything, re-time the suspect alone, then time its pieces
separately: load, bind, first answer. A plausible cause read off a page's own copy is not a measurement.

### Verify in the geometry, conditions and medium of the report

A desktop browser at 1900 pixels proves nothing about a page inside a 448-pixel tab iframe. A warm boot says
nothing about a cold one. A solo restart says nothing about a nineteen-way wave. Reproduce where the operator saw
it; his screenshot is the target geometry, so read it first. The medium is part of the condition: a page fix is
unverified while the host app paints nothing, and a control added to a file the shell never loads is worse than no
control at all. Name the layer that is still unproven instead of reporting the change as done.

### The instrument corrects the guess; keep the instrument

A table of per-door startup times named a different door than the prevailing hunch did, and the first reading of
that table invented a cause. Both halves are the lesson: measure, and then distrust the first explanation of the
measurement.

### A second report of the same symptom means the hypothesis is wrong

When a symptom survives a fix, change what you are looking at — which element, which actor, which layer — and say
out loud which of the three the last attempt assumed. Five rounds of "it still has no scrollbar" were five edits
to the same element, and the element was not the one on screen.

## Failure

### The controller owns failures

A failed entry becomes a note in Echidna's thread. An agent turn is spent only when the entry declares a `fix`, at most
once per ten minutes. An entry with no declared fix is escalated, never improvised.

The mechanism is the Contract vocabulary. A wrapper publishes a `state` from a fixed set — starting, running,
idle, blocked, failed, stopped — and an `error.code` from a fixed set: pool unreachable, device missing, exe
missing, config invalid, api silent, resource unusual, auth denied, port in use, crashed, timeout, dependency
down, agent silent, unknown. An unplanned failure is `UNKNOWN`, which escalates, because inventing a code would
hide it behind a retry loop. A `fix` is one of four kinds, or none: an HTTP call, a ProcessWrapper row, an agent
command, or a scheduled task. An unknown kind is refused at publish time rather than executed later.

### One relaunch, then report

A door that does not answer is named `LATE`. One relaunch is allowed by policy — a single crash is not a loop. The
current launcher does not yet perform it: it raises a door once and reports it LATE if it does not answer. The
ceiling is one; after that the failure is reported, not looped. The report is supposed to land under the node root,
`node.<ref>.errors.<source>.<object>` — the operator's `node_object_root_pointer.errors.sourceName.attachedObject` —
and the LAN view is supposed to resolve it per node as `nodes[].errors` for the LAN Phoenix to ping. Neither exists
yet: no `errors` branch is on 8127, Mirror's `lan.json` `nodes[]` has no `errors`, and the LAN Phoenix does not call
node `/api/tick`. What is live is a Phoenix receipt and `lan.entry.<id>` on the LAN board, plus a Tell Mom alert
whose pane channel posts into Echidna and whose Discord channel posts to the phone. There is no single `error`
branch in State that Echidna reads; that is the gap the operator named, and it is written down as a requirement
rather than pretended to exist.

### Every refusal names the fix

An error that does not say what to do next is a dead end, not an error. The `409 not_owner` refusal says who owns
the branch and how to take it over. A port collision names the port and the other door. A missing model names the
path it looked in.

## Concurrency

### No extra threads or processes unless it IS the service

Concurrency must be bounded by construction: a fixed table, one child per row, spawn once. Never a pool, a retry
loop, or a dynamic enumeration whose ceiling nobody can state. `Promise.all` is not a thread; it is one event loop,
and the concurrency is the children that already exist.

When proposing more concurrency, the convincing sentence is: the ceiling is a constant in the source.

## Operator boundary

### When is the operator's call

A service declares how it updates; it never decides when. Same for a reboot, a mining resume, a task that fires on
a schedule. The idle rule on this box is the clearest example: mining may resume only after thirty minutes with no
GPU or AI activity, because a forty-five second grace stole the card mid-render and Windows reported the failure
as a lost device. The guard reads `standby.after` from the node file; it does not keep its own timer. The operator
set the number, and the system obeys it.

### Flag the risk class, not just the fix

When a change touches boot, say what else stops working — publish-on-change branches, doors outside the door
table, the page the operator is using — before being asked. A change that fixes one door and silently removes
another is not a fix.

### One legal road for hardware

Microphone to loopback relay, named in the page. If it cannot work on that origin, say so and link the road
instead of failing silently. This is why the phone's microphone is a Termux proxy rather than a broken button.

## Explaining the architecture

The house rules include a communication discipline, and it is part of the project's operating system.

Show the entry, not the diagram. `pull node.jims.cycle` returning `{ok, via:['http://192.168.1.116:8127'],
cycle: 325458}` teaches the resolver faster than any description of one. Quote the real JSON, the port, the
timestamp, and the file it came from.

Take the operator's model first, then give the numbered delta. He arrives with a design — each wrapper owns its
entry; LAN state auto-resolves down to node state; the judge is a Phoenix Cycle entry. Say which parts of it the
code already is, then list the differences one per line, each with the mechanism that makes it true. Never answer
with a summary of the code instead of an answer to his sentence.

Define his nouns in the same breath: book, clock, receipts, state, tic, link, judge. He renamed them and expects
them back. Correct the label before the concept: when the code disagrees with his vocabulary — Mirror is not a
linker; the judge is not a reader — say so first, or every following sentence is heard against the wrong word.

Close on the decision he owns, with the two named options and their cost. He approves plans in his own words. When
he pulls back to fundamentals — "the main pillars are not up" — drop the fine detail and go build.

## The gap count, honestly

The house rules say to answer "what are the rules" with a count of where the repo does not honour them, measured in
the same breath, never from memory. Tonight's measurement on this shelf: thirty-nine module folders, thirty-five
help pages, eighteen self-test suites, twenty-nine modules that describe themselves in `join.json`, twenty-two
doors in the window's table, nine in the headless table. The most serious gap is the headless table. The next most
serious is the three port collisions in the declared files. The third is the process table disagreeing with the
listeners about which doors are alive.

Those are not reasons to distrust the design. They are the design's own instruments reporting the work that is
left.

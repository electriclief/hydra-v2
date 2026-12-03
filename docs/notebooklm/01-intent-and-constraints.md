# Intent and constraints — why Hydra exists

This chapter is the *why*. It is written to be listened to before the architecture, because the architecture only
makes sense as a set of answers to these constraints.

## The premise

Hydra starts from a plain observation: a house full of ordinary people already owns a small datacentre and does
not use it. There is a gaming PC with a good card, an old laptop with a small one, a workstation with more RAM
than any single job needs, a shelf of drives, and a drawer of spare parts. Most of that capacity is idle most of
the time. The design note from 3 November calls the premise *generous people offering spare computers.* That is
the social picture: not a company selling compute, but neighbours and friends with machines.

The second observation is that the software available for that pile is either cloud-shaped or admin-shaped. A
cloud service wants an account, a card, and a round trip through someone else's datacentre. A home lab wants a
terminal, a config file, and an operator who remembers which machine is on which address. Neither fits the actual
situation: a person who wants to ask the house for a picture, a song, an answer, or a render, and get it without
becoming a system administrator.

Hydra is the layer that tries to sit between those two failures.

## The old README sentence

The repository states the ambition in one sentence: *any app on this LAN should appear on every node's menu as a
service, one user, zero security, karma instead of money.*

Unpack it. *Any app on this LAN* means the unit is not a web app behind a domain; it is a program on a machine.
*Should appear on every node's menu as a service* means discovery is a first-class act: a person on any machine
sees what the house can make, not just what that one box can make. *One user* means the household is the user;
there is no account system. *Zero security* means the LAN is trusted by design, and the only gate is visibility:
you can see what is happening. *Karma instead of money* means contribution is recognised as priority, not priced
as a currency; there is no fee, no credit, no escrow, no token.

That sentence is a direction, not a delivered feature. The old README says so in the next paragraph: none of it is
delivered yet; the menu is a list of what this shelf knows, not a marketplace. The honesty is part of the design
culture.

## The operator's requirements

The project is shaped by one person's actual work, and several requirements are quoted verbatim in the record.
They are worth stating because they explain features that otherwise look eccentric.

*"I am all done playing middle man every time — I waste HOURS."* This is the Access train. The operator does not
want to walk to a machine, open a remote desktop, remember an address, type a password, and read a console. He
wants to type a line in one place and get the console back from any node, with no UAC prompt and nobody at the
keyboard. The design answer is the EchidnaAccess agent: a SYSTEM task on each node, one install ever, and a door
that holds no privilege itself because it only talks to an agent that already has it.

*"There has to be a root state node, which is a giant placeholder of pointers. There has to be a coordination
point, but there is no reason for a huge load to go there."* This is the root State train. The operator does not
want a central server that holds the truth; he wants a phone book. One node holds the table of pointers, not the
values. A reader resolves a path through one hop per link, and a dead root costs nothing because any reader can
rebuild the table from the members it can see.

*"Most people will never read five pages of agent output."* This is Echidna's Easy Mode. The agent's transcript is
honest and complete, but beside it there is one big question at a time, tappable answers, pictures and sounds, and
a declared list of actions. HTML is additional, never instead of the transcript. The normal person gets a
conversation; the operator gets the full record.

The 980 Ti self-advertisement is a requirement too, in the form of a test: a spare machine must be able to make
its own sale ad — stills, motion, voice-over, music, assembly — using only the Hydra app running on that machine.
If the platform cannot produce a real artefact on the worst card in the house, it is not a platform.

The fleet sweep is a requirement in the negative: the operator does not want to discover a dead box by noticing
that something is slow. The system must tell him. Tell Mom exists because every module eventually has something to
say, and the worst way to say it is a transport of its own: five modules, five tokens, five loops that can page a
phone at three in the morning. One verb, one policy, one receipt.

## Three concentric ambitions

It helps to keep the scopes separate, because a conversation about Hydra can otherwise drift between a node, a
house, and a protocol without noticing.

The node is the first scope. A Windows machine becomes a node when it runs a shelf of doors. The node can describe
itself through Join, prove itself through its self-tests, publish its facts through State, and be driven by a
person or an agent through pages and MCP. The node is the unit of installation and the unit of failure. If a node
is wrong, the house should see it as one red row, not as a mystery.

The LAN is the second scope. Every node publishes its own facts into its own State. A reader pulls the member list
from Join, pulls each member with its own marks, and assembles the whole house locally. There is no central
server, no push, no lease, no TTL. The LAN has its own rung: a LAN State door, a LAN Phoenix cycle, a LAN view in
the Menu. The LAN is a real object, not just a folder of nodes.

The network of LANs is the third scope. INTP/1 describes how two homes behind double NAT could transact without
either opening an inbound port: outbound-only relay, store-and-forward envelopes, capability manifests, leases,
signed progress, verified receipts, and karma as a local priority signal. The protocol is deliberately not a
payment network, not a routing layer, not a remote administration protocol, not a model API, and not a promise of
safety. It is a proposal with no implementation, and it is kept in the repository because it disciplines the lower
layers.

## What Hydra refuses to be

The refusals define the product as much as the features.

It refuses to be a cloud. There is no account, no subscription, no vendor, no data leaving the room unless a
service explicitly calls out. The local model is the default brain; the cloud provider is one of four declared
choices, and the system reports which one is in use rather than assuming.

It refuses to be a marketplace. Karma is not money and must never become money. A service advert carries a karma
number; the design says it is a local priority signal, not a transferable asset. There is no payment primitive
anywhere in INTP/1. Freeloading is handled by quotas and queue position, not by charging.

It refuses to be a central server. Version one had one; it is gone. The current model has no server that holds the
truth. A Mirror can hold a complete view, but it is a reader that happens to hold everything, replaceable by
definition. The root is a claim with a lease, not a machine you must keep alive.

It refuses to be secure in the ordinary sense. The interior is one user and zero security. There is no TLS, no
credential, no login. The only legitimate gate is visibility. This is a deliberate LAN-only posture, and the old
README says never expose these ports to the internet as it stands. The protocol work puts the authority surface at
the edge: the door refuses anything not in a manifest, and there is no code path from an envelope to a shell.

It refuses to hide a process. A watchdog that cannot be seen is a bug. A scheduled task that starts something is
the same violation in another costume. Every long-running thing is a row in ProcessWrapper, killable, with
output. This is the operator's hardest rule and the one most likely to be violated by a well-meaning engineer.

## The constraints that shape the code

The implementation constraints are ordinary and brutal. Windows 11 is the host; the shell, the guard, the task
scheduler, and the paths are Windows-shaped. Node 22 or newer is the runtime; the doors are ES modules and some use
the built-in test runner. The path is hardcoded to `C:\AI\hydra-local`; nothing negotiates it yet. Ports are
hardcoded in the range 8125 to 8151 plus 8888 and 8199. The repo is private, so a node needs credentials to clone.
There is no monorepo install: each door has its own `package.json`, deliberately, so a door you never open never
installs anything.

The hardware is a museum, and the museum is the point. The controller, 123, has an AMD Radeon RX 6800 with 16 GB
and no NVIDIA card: Vulkan and ONNX-DirectML work, CUDA does not. Jim's laptop has a 2 GB GTX 1050. The 980 Ti is
Maxwell-class, which needs an old CUDA target. Robert is Polaris: Vulkan works, fp16 does not, ROCm does not exist
on Windows. miner1 has three small NVIDIA cards. The old laptops are for MAME. Hydra is supposed to make that
heterogeneity a feature, not an excuse.

## The history in one paragraph

Version one was a central server with clients. It lived on the machine at 192.168.1.100, and it is dead now: the
box was rebuilt on 10 November, moved to 192.168.1.106, and has no Hydra installed. Version two inverted the
model. Each node runs a shelf, each node publishes its own state, and readers pull. The repository's first commit
is 6 November 2026; the old README written that day called the project roughly day one hundred of a three-hundred-day
build. By the end of November it is roughly day one hundred and twenty-four. The code is younger than the idea:
the idea predates the repository by months, and the repository is a construction site.

## What "done" would mean

There is no single finish line, but the design implies a few tests.

A fresh machine can become a node from zero with one command and a verified archive, and the node passes its gates
before it is trusted. That does not exist yet.

A job booked on the Scheduler actually runs: a real runner asks the ResourceManager for resources, launches
through ProcessWrapper, streams the console, writes a receipt, and tells the operator. That does not exist yet;
the runner is a dummy.

A service definition installs itself from its declared install block, with every step mechanically verified, and
the installer records a credited history entry. That does not exist yet.

Every node in the roster answers the Access agent, so the operator is never the middle man. That is partially
true: eight nodes configured, four agents up.

A node's card in the Menu says what it is doing, with a measured rate and an honest absence when it is not
answering. That is largely true: Mirror, MinerState, and the LAN State give the fleet view.

The house can survive a cold boot without becoming a database: State replays a snapshot, no replayed entry
overwrites a live owner, and a torn snapshot is a typed failure that names the path. That is partially built:
StateToFile and StateFromFile exist, but neither is in the launch table.

The protocol can carry one verb across two NATed LANs with a verifiable receipt and no inbound port. That is
entirely intent. If it cannot, INTP/1 says the rest of the document is decoration.

## The feeling of the project

Hydra is not trying to be impressive. It is trying to be honest. The old README opens by saying it does not work. The
help pages say what each door refuses as well as what it does. The Train of Thought records blocked items and
parked items next to active ones. The Scheduler says, in every result, that the dummy runner executed nothing. The
Phoenix receipts record failures with the declared repair and its outcome. The Monitor says "phoenix is not
answering" when it is not.

That culture is the intent as much as any feature: a system that tells you the truth about itself, even when the
truth is that it is not finished.

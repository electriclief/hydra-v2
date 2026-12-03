# NotebookLM source pack — Hydra V2

Prepared 30 November 2026, about 8:20 p.m. Eastern, on node 123. Revised later that evening after the operator
reviewed the first audio: the door-down policy is one relaunch then report; the missing State `errors` tree is
`node.<ref>.errors.<source>.<object>`, resolved as `lan.json` `nodes[].errors` and pinged by the LAN Phoenix; the LAN
cycle overrides the node cycle but normally calls the node's `.tic()` from LAN level; and the relay/Discord
description is corrected to a temporary generic relay.

This folder is a set of sources written to be listened to, not skimmed. Each file is self-contained prose with the
numbers spelled out, so NotebookLM's audio hosts can talk about them without reading a table aloud.

## The files

| File | What it answers | Length |
|---|---|---|
| `00a-the-short-overview.md` | The whole project in one tight narrative, about ten minutes of audio. Use this for a single short episode. | short |
| `00-the-complete-overview.md` | The whole project in one long narrative: intent, laws, architecture, modules, what is built, what is only intent, what is drifting. Start here for the full treatment. | long |
| `01-intent-and-constraints.md` | Why Hydra exists, what it refuses to be, and the three concentric ambitions (node, LAN, network of LANs). | medium |
| `02-the-laws.md` | The operating rules the project follows, with the mechanism behind each one and where the code currently falls short. | medium |
| `03-architecture.md` | How the pieces fit: doors, shelf, State, Join, Mirror, Resolver, Phoenix, tiers, the request path and the failure path. | long |
| `04-module-catalogue.md` | All thirty-nine module folders, grouped, one entry each: what it owns, what it refuses, and whether it runs today. | long |
| `05-what-is-built-today.md` | The measured state on 30 November 2026: live doors, branches, counts, jobs, entries, fleet, miners, gaps. | medium |
| `06-what-is-only-intent.md` | The parts that are design or proposal rather than code: INTP/1, the relay question (deferred), install-from-zero, the real runner, and more. | medium |
| `07-backlog-and-decisions.md` | The sixty-one open intentions by theme, the near-term layer, the blocked item, the parked items, and what waits on the operator. | medium |
| `08-glossary.md` | The nouns: door, shelf, branch, mark, lease, receipt, tier, karma, frontier, wrapper, and the rest. | short |

## How to use it with NotebookLM

For one short audio overview, select **`00a-the-short-overview.md`** alone. It is about two thousand words and
covers intent, laws, architecture, modules in groups, what runs, what is intent, what is drifting, and the verdict.

For one continuous long overview, select **`00-the-complete-overview.md`** alone. It is the same argument with the
full detail and should produce a longer episode.

For a series, select the chapters in order: intent, laws, architecture, modules, built, intent-only, backlog,
glossary. Each chapter stands on its own, and the facts agree with the others because they were all read from the
same live system on the same evening.

A useful custom instruction for the audio hosts:

> Explain Hydra to the person who is building it. He knows the vocabulary, so do not simplify the nouns away.
> Keep the distinction between what is running, what is built but idle, and what is only a plan. When you give a
> number, say what it measures and when it was taken. End with what is on track, what is not, and the one decision
> that is waiting on him.

## Ground truth, and why the older docs disagree

The live Train of Thought store at `module/TrainOfThought/data/thoughts.json` is the authority for what the work
is. The live doors are the authority for what is running. The generated HTML pages, now archived under
`docs/obsolete/`, are from early November and are historical; the new root `README.md` is a map, not a status
report. Where this pack and an old page disagree, this pack is quoting the live system, and the disagreement is
itself recorded in the chapter on drift.

## Endpoint map, for a quick live check

```
8125 ProcessWrapper    curl http://127.0.0.1:8125/health
8126 Event_Handler     curl http://127.0.0.1:8126/health
8127 State (node)      curl http://127.0.0.1:8127/health
8128 Services          curl http://127.0.0.1:8128/health
8129 ResourceManager   curl http://127.0.0.1:8129/health
8130 Basic_App API     curl http://127.0.0.1:8130/api/basic/state
8131 Join              curl http://127.0.0.1:8131/health
8132 Scheduler         curl http://127.0.0.1:8132/api/statusline
8133 Menu              curl http://127.0.0.1:8133/api/tree
8134 SessionDiary      curl http://127.0.0.1:8134/health
8135 TrainOfThought    curl http://127.0.0.1:8135/api/frontier.md
8136 StateResolver     curl http://127.0.0.1:8136/health
8137 Mirror            curl http://127.0.0.1:8137/api/lan.json
8138 Echidna           curl http://127.0.0.1:8138/health
8139 TellMom           curl http://127.0.0.1:8139/health
8143 Access            curl http://127.0.0.1:8143/health
8144 TTS               curl http://127.0.0.1:8144/health
8146 Phoenix (node)    curl http://127.0.0.1:8146/health
8147 MinerState        curl http://127.0.0.1:8147/health
8148 State (LAN)       curl http://127.0.0.1:8148/health
8149 Phoenix (LAN)     curl http://127.0.0.1:8149/health
8150 LiteGraph         curl http://127.0.0.1:8150/health
8151 HermesService     curl http://127.0.0.1:8151/health
8888 Portal            curl http://127.0.0.1:8888/health
8199 Help site         curl http://127.0.0.1:8199/
```

Optional doors, built but not in the window's table: AudioIn 8161, VideoIn 8162, AudioOut 8163, WakeWord 8164,
FirstRun 8166, StateFromFile 8167, AppPlug 8168, CommsNode 8160, Store 8160, PhoenixCycle 8161, StateToFile 8151,
Monitor 8157. The 8151, 8160 and 8161 collisions are real; see the chapter on drift.

## How the numbers were taken

Every live number in this pack was read on 30 November 2026 between 8:10 and 8:30 p.m. Eastern from the doors on
this node: State on 8127, the LAN State on 8148, Mirror on 8137, Phoenix on 8146 and 8149, the Scheduler on 8132,
ProcessWrapper on 8125, Services on 8128, Train of Thought on 8135, MinerState on 8147, Access on 8143, and the
health routes of every door in the launch table. The filesystem counts came from the repository itself. Nothing
in the built-today chapter is an estimate unless the sentence says so.

To re-check the spine later, from this box:

```
curl http://127.0.0.1:8127/health
curl http://127.0.0.1:8137/api/lan.json
curl http://127.0.0.1:8135/api/frontier.md
curl http://127.0.0.1:8132/api/statusline
```

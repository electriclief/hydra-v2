# Obsolete documentation — archived 30 November 2026

These files are kept for history and for anyone tracing how the documentation drifted. They are **not** current,
and they should not be served, linked as current, or quoted as fact. Their internal relative links may not resolve
from the archive; the paths in this README are the way in.

## What is here

- `index-2026-11-28.html` — the generated help hub from 28 November 2026. It was produced by
  `scripts/build-docs-site.py` from a hardcoded module list that predates the current shelf. The current shelf has
  twenty-two doors in the window's launch table and thirty-nine module folders. The hub's banner also says "one
  node", which was already wrong when the fleet had nine visible machines.
- `module-map-2026-11-05.html` — the hand-generated module map from 5 November 2026. It predates the current
  State v2, the LAN State, the LAN Phoenix, Access, Echidna, TellMom, TTS and the portal.
- `modules-2026-11-05/` — copies of seventeen module help pages from 5 November 2026. The pages inside each
  `module/<Name>/help.html` are the live ones; these are snapshots.
- `README-2026-11-06.md` — the original root README, written on 6 November 2026. It is honest about the project's
  spirit and useful as a historical statement. It is stale about the numbers: "roughly day 100", "13 doors",
  "43 MCP tools", and `Core` as "the heartbeat". The `Core` folder is now empty; the door on 8136 is
  `StateResolver`.

## Why they were moved

The live system moved faster than the generated documentation. On 30 November 2026 the project produced a current
overview pack at `docs/notebooklm/`, sourced from the live doors and the Train of Thought rather than from these
pages. Leaving the old pages at their original paths made them the first thing a reader or a new agent would find,
and they name modules, ports and counts that no longer exist.

## What to use instead

- `docs/notebooklm/00a-the-short-overview.md` — the short current overview.
- `docs/notebooklm/00-the-complete-overview.md` — the full current overview.
- `module/TrainOfThought/data/frontier.md` — the current work, regenerated on every save.
- `module/<Name>/help.html` — each module's own page, served on port 8199.
- The live doors: State on 8127, Mirror on 8137, the Scheduler on 8132, Phoenix on 8146 and 8149.

Do not edit these archived files to "fix" them. If a page is worth keeping current, fix the live source
(`module/<Name>/help.html` or the overview pack) and leave the snapshot alone.

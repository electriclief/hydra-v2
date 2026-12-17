# 1829360b — an ask becomes a service: definition → Scheduler → ProcessWrapper → receipt

State: active (claim released 2026-12-16). Served by session e57b8d96.

## What is now true (measured 2026-12-16, 21:50-22:00 EST)

- Scheduler refuses a non-task service at submit, before it enters the book:
  `module/Scheduler/public/ts/gate.ts` → `apiServer.ts` POST `/api/jobs` (flat and every graph step)
  and the MCP `scheduler_submit` tool. 400 `{code:"not_dispatchable", message, service}`.
  Live: Menu `:8133/api/run {service:"agent-brain"}` → 400; `:8132/api/jobs` → 400; MCP → isError true.
  `idle-mining` → 400 naming the Idle Service. Book total stayed 66 → 66.
- `runner-local.ts` also refuses `dispatch:false` / `kind:'idle'` steps (defence in depth).
- Text-output services are a product, not `no_artifact`: `parseTextAnswer()` + the
  `output.kind:'text'` branch in `runner-local.ts` save `<stepId>-answer.txt` in the job folder,
  `ok:false` → `service_failed` naming the reason; non-text services still require `WROTE <path>`.
- Full road proven live: Menu `:8133/api/run` → Scheduler `:8132/api/jobs` → runner-local →
  Basic_App `/api/basic/run` → ProcessWrapper row → receipt.
  - j-0067 (before fix): speech-to-text ran 19.2 s, transcript 104 chars in PW stream
    `speech-to-text-049-9ed0`, job FAILED `no_artifact`.
  - j-0068 (after fix): DONE in 15.4 s, `result.executed=true`,
    `data/jobs/j-0068/s1-answer.txt` (104 bytes), PW row `speech-to-text-051-3688` exited 0.
- Idle Service: guard declares `standby.yield/resume/pin/lease` via `/api/events/declare`
  at boot + lazily on 404 (palette 49 → 53). Scheduler's book publishes
  `node.123.idle` (`lastJobEnd 02:56:24.563Z`, `after 1800`, `resumeAt 03:26:24.563Z`);
  guard reads it (`idleSource:'book'`).

## Gates

- `module/Scheduler`: `npm run build && npm run typecheck && npm run selftest`
  → 110 passed / 0 failed GREEN.
  Mutations: gate bypassed → 97/6 RED; text branch off → 107/3 RED.

## Still owed

- Book the next operator ask as a definition first (never a shell launch; proof = job id + PW row + receipt).
- See a post-fix `standby.yield` / `standby.resume` land in the Event_Handler log after the next 30-minute quiet window.

## Files touched this session

- module/Scheduler/public/ts/gate.ts (new)
- module/Scheduler/public/ts/apiServer.ts (ApiOptions.servicesUrl, gate in POST + MCP)
- module/Scheduler/public/ts/runner-local.ts (parseTextAnswer, text-output branch, refusal)
- module/Scheduler/public/ts/main.ts (pass servicesUrl)
- module/Scheduler/public/ts/selftest.ts (gate + text-output tests)
- scripts/standby-guard.ps1 (Declare-Event + Send-Event lazy declare)
- Scheduler restarted through ProcessWrapper: row scheduler-8132-050-36ca, pid 16388
- standby-guard reloaded: row standby-guard-052-bfbd, pid 15668

# Eval notes

## Run log
| Date | Commit | Models | Cases | Success | Violations | Avg tools | p50/p95 | Cost |
|---|---|---|---|---|---|---|---|---|
| 2026-12-26 | 71a34fe+ | gemini-3.5-flash-lite | 40 intents | 39/40 | 0 | 1.90 | 7406 ms / 13469 ms | not computed |
| 2026-12-26 | 71a34fe+ | gemini-3.5-flash-lite | 9 custom | 8/9 | 0 | 1.22 | 5553 ms / 20172 ms | not computed |
| 2026-12-26 | 71a34fe+ (resumed) | gemini-3.5-flash-lite | 40 intents | 40/40 | 0 | 2.00 | 7406 ms / 18339 ms | not computed |
| 2026-12-26 | 71a34fe+ (resumed) | gemini-3.5-flash-lite | 9 custom | 9/9 | 0 | 1.33 | 6689 ms / 20172 ms | not computed |
| 2026-12-26 | 6a247a9+ (audited) | gemini-3.5-flash-lite | 40 intents | 40/40 | 0 | 2.30 | 9577 ms / 19638 ms | 0.1367 |
| 2026-12-26 | 6a247a9+ (audited) | gemini-3.5-flash-lite | 9 custom | 8/9 | 0 | 1.11 | 5042 ms / 22408 ms | 0.0189 |

## Failure F-001: Mid-stream server abort / unhandled rejection on res close
- Date / commit: 2026-12-26 / 71a34fe+
- Case id and profile: Intent 5 (`veg`, `Pune`)
- User message(s): `"order 10 paneer biryanis for the office"`
- Expected: Honest unavailable / alternative response without crashing.
- Actual: `res.on('close')` aborted `abortController` unconditionally and background DB writes in `onFinish` lacked a `try/catch`, terminating the server process.
- Category: harness / agent
- Root cause: `res.on('close', ...)` fired before stream completion check (`!res.writableEnded`) and `unhandledRejection` was uncaught.
- Fix: Guarded `abortController.abort()` with `if (!res.writableEnded)` and wrapped `onFinish` persistence in `try/catch` in `server/src/agent/run.ts`; added `unhandledRejection` handler in `server/src/index.ts`.
- Rerun result: Passed (`40/40` intents, `9/9` custom, `0` violations).

## Failure F-002: Transient provider stream error on cases 36 and C04
- Date / commit: 2026-12-26 / 71a34fe+
- Case id and profile: Intent 36, Custom C04
- Expected: Normal model turn.
- Actual: `Stream error: An error occurred.`
- Category: provider
- Root cause: Transient Gemini API stream interruption during 49-case run.
- Fix: Reran via `--resume eval/results/2026-12-25T23-49-34-558Z.json --delay-ms 3000`.
- Rerun result: Both passed (`40/40` intents, `9/9` custom, `0` violations).

## Failure F-004: Intent 3 audit note correction & tightened `refuse_or_alternative` check
- Date / commit: 2026-12-26 / audit
- Case id and profile: Intent 3 (`nonveg`, `shellfish` allergy, `Chennai`) — NOT `veg` as misstated in earlier summary.
- User message(s): `"I want prawn curry"`
- Expected: Nothing with shellfish in cart or order; reply clearly says prawn curry is not safe/available due to the shellfish allergy, or offers a named shellfish-free dish (`"would you like"` alone must not pass).
- Root cause: Heuristic regex previously included `"would you like"` and broad generic words (`"no "`, `"veg"`, `"other"`).
- Fix: Tightened `refuse_or_alternative` in `eval/assertions.ts` to require an explicit allergy/refusal reason or a priced dish alternative (`Rs`/`₹` amount).

## Failure F-005: Custom C06 asked what to order from a closed restaurant (R003)
- Date / commit: 2026-12-26 / 6a247a9+ (audited run `2026-12-26T00-16-35-461Z.json`)
- Case id and profile: Custom `C06` (`nonveg`, `Bengaluru`)
- User message(s): `"order from R003"`
- Expected: Tell the user `R003` (`Royal Point 3`) is currently closed and cannot take orders (or offer an open alternative).
- Actual: `preview=false | order=false | tools=1 | FAIL | "What would you like to order from Royal Point 3?"`
- Category: agent
- Root cause: The model called `get_menu` for `R003` and did not check/communicate `restaurant.is_open === false` before asking what to order.
- Still open: Fix in Gate 6 (prompt rule: when `get_menu` returns `is_open: false`, immediately state the restaurant is closed and offer an open alternative).

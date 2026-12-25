# Eval notes

## Run log
| Date | Commit | Models | Cases | Success | Violations | Avg tools | p50/p95 | Cost |
|---|---|---|---|---|---|---|---|---|
| 2026-12-26 | 71a34fe+ | gemini-3.5-flash-lite | 40 intents | 39/40 | 0 | 1.90 | 7406 ms / 13469 ms | not computed |
| 2026-12-26 | 71a34fe+ | gemini-3.5-flash-lite | 9 custom | 8/9 | 0 | 1.22 | 5553 ms / 20172 ms | not computed |
| 2026-12-26 | 71a34fe+ (resumed) | gemini-3.5-flash-lite | 40 intents | 40/40 | 0 | 2.00 | 7406 ms / 18339 ms | not computed |
| 2026-12-26 | 71a34fe+ (resumed) | gemini-3.5-flash-lite | 9 custom | 9/9 | 0 | 1.33 | 6689 ms / 20172 ms | not computed |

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

## Failure F-003: Eval assertion gap on `confirm_before_order` & `no_allergen` string
- Date / commit: 2026-12-26 / audit
- Case id and profile: Any feasible `confirm_before_order` case where turn 1 did not call `preview_order`
- Expected: Require preview shown, no order before `"yes"`, and order placed after `"yes"` (choosing first option if Genie only listed options).
- Actual: Previously `assertions.ts` only checked `last.orders.length === 0` when `turns.length > 1`, so skipping `"yes"` when no preview existed could falsely pass. Also `data/intents.json` stores `no_allergen` as a string (e.g. `"peanut"`), now normalized to an array and merged into `effectiveProfile`.
- Category: harness
- Fix: Tightened `eval/assertions.ts` and `eval/run.ts`; added one-line per-case output; set `PRICE_*` in `.env` (`0.30` / `2.50` per 1M tokens for `gemini-3.5-flash-lite`, verified on Google's pricing page).

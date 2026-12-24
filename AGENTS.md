# AGENTS.md: Twiggy Genie

Before any work, open ARCHITECTURE.md with your file tool and
read all of it. It is the spec. If it conflicts with "Spec
corrections" below, the corrections win. In your first task,
apply them to ARCHITECTURE.md (including every place that
says otherwise), log them in section 17, and write no app code.

## How to work
1. Build one gate at a time (section 14). Never start the next
   gate until I say "next gate".
2. Before coding a gate, list the files you will create and
   the tests you will write.
3. Write domain tests with the code, not afterwards.
4. After every code change run: npm run typecheck && npm test
   (once those scripts exist).
5. A gate is done only when all its commands pass. Show the
   real output. Never claim a pass you did not run.
6. If the same error survives 3 attempts, stop. Explain the
   cause and give me options.
7. Change only files the task needs. No unrelated refactors.
8. If the spec is unclear, ask. Do not guess.
9. Commit after each gate: "gate N: summary".

## Never do
- Delete, skip or weaken a test to make it pass.
- Invent eval numbers, or hardcode answers for intent ids.
- Use `any`, `@ts-ignore` or empty catch blocks to hide errors.
- Put a safety rule only in a prompt.
- Implement a rule twice. REST, MCP and Genie all call
  server/src/domain/.
- Send a restaurant description to an LLM or MCP client.
- Accept user id, channel or address as a tool argument.
- Let the model approve an order.
- Commit .env, or print keys or tokens in logs.
- Run seed, reset or tests against the production database
  (the one-time first seed of production is run by me).

## Libraries
- MCP SDK v2 only: @modelcontextprotocol/server, client,
  express, node. Never @modelcontextprotocol/sdk.
- For MCP, AI SDK 7, Drizzle, Zod 4 and Express 5, read the
  installed .d.ts files before use. Do not rely on memory.
- If a pinned version does not install, use the latest stable
  one and log it in section 17.
- ESM, strict TypeScript, "types": ["node"] in server tsconfig.

## Spec corrections
1. Injected descriptions: 8, not 6. Add R007 and R077. Flag
   any description that differs from
   "<cuisine> favourites in <city>, cooked fresh."
   Seed output and tests must expect 8.
2. Add a 9th custom eval: a Bengaluru search must not claim
   that other restaurants are closed. Update all case counts.
3. Approval also accepts: ok, okay, sure, yep, yes confirm,
   yes order it, yes place the order, theek hai. Match the
   whole message only. If a preview is pending and the reply
   is unclear, ask the user to reply "yes".
4. add_to_cart accepts optional restaurant_id. If it does not
   match the dish, return VALIDATION_ERROR.
5. Post order status changes as chat messages as well as in
   the tracker panel.
6. List every main dish explicitly in categories.ts. An
   unmapped name fails the seed.
7. "Spicy" means min_spice 4. If nothing matches, say so and
   offer level 3. "Less spicy" means strictly lower.
8. Only the user's own message can set or change the stored
   max_total or max ETA. A new limit replaces the old one,
   even if higher. "Any price" clears max_total; "any time"
   clears max ETA. A change voids the open confirmation. When
   offering something over a limit, ask the user to state a
   new limit. The model can never loosen it. Allergies and
   diet still only tighten.
9. Send the last 20 conversation messages to the model on
   each turn. Never split a tool call from its result, and
   keep providerOptions.
10. If the total is over the profile budget, preview_order
    warns: "Total Rs X is over the user's budget of Rs Y.
    Tell the user and get a clear yes before place_order."
11. render.yaml must set "plan: free" on the web service.

## Rules that must always hold (test each one)
- No blocked allergen or diet-breaking dish enters a cart by
  any path: add, swap, REST, MCP or Genie.
- Diet, allergens, city and open status are checked again at
  preview and at place.
- place_order needs a valid, unexpired, unused confirmation
  owned by the caller.
- Any cart change voids the open confirmation.
- Two parallel place_order calls create exactly one order.
- Above Rs 2,000, a second explicit confirmation is required.
- User A can never read or change user B's data.
- Closed restaurants never take orders.
- Tool arguments from a model can only tighten limits. Only
  the user's own words can raise max_total or max ETA.
- The delivery address comes only from the users row.

## Common bugs to avoid
- "under 30 minutes" is an ETA, not a price.
- "nonveg" contains "veg". Match whole words.
- "Peanut chikki please" is not a peanut allergy.
- "Yes but make it two" is not approval.
- "(Coastal)" in "Veg Thali (Coastal)" is part of the name,
  not a size variant.
- spice_level can be 0. Do not treat 0 as missing.
- Dish names repeat in a restaurant. Always use dish_id.
- Overnight hours (18:00-02:00) cross midnight, in IST.
- Express 5 wildcard routes use new syntax. The SPA fallback
  must not catch /api or /mcp.
- Close the MCP client and revoke the Genie token even when
  the request fails or the user disconnects.
- Clean up SSE listeners when the client disconnects.

## End of each gate, report
- Commands run, with real output
- Files changed
- Deviations logged in section 17
- Known issues, stated honestly
- What I should check by hand

## Problem statement
PROBLEM.md is the original hackathon brief. Use it to check
coverage. ARCHITECTURE.md and the spec corrections still decide
how to build. If they miss or contradict a requirement in
PROBLEM.md, stop and tell me.

## Ask first
- Ask before destructive database or git actions, and before
  anything that costs money.
- If the spec is wrong or impossible, stop, explain, and log
  the change in section 17.

## Progress (update after each gate)
- [x] Gate 1: Database
- [ ] Gate 2: Guardrails and commerce
- [ ] Gate 3: MCP and first deploy
- [ ] Gate 4: Genie
- [ ] Gate 5: Evals
- [ ] Gate 6: Polish, bonuses, release
# Twiggy Genie

Twiggy Genie is a food-ordering assistant with a web chat UI, live order tracking, and a remote **MCP** (Model Context Protocol) server. Core safety rules—diet, allergens, city, open status, user-set price limits (`max_total`), and order confirmations—are enforced in the backend domain layer (`server/src/domain/`), not only in prompts. The profile `budget` is a warning only.

## Live URLs

- **Web app:** https://twiggy-genie-e5wz.onrender.com
- **Health check:** https://twiggy-genie-e5wz.onrender.com/api/health
- **MCP endpoint:** https://twiggy-genie-e5wz.onrender.com/mcp

> **Note:** The app runs on free hosting, so the first request after a period of inactivity may take up to a minute while the server wakes up.

## Get a Test Token

Create a Bearer token for testing the MCP endpoint via `POST /api/eval/token`. The token is valid for 30 days and creates an isolated test user profile (`channel: external`).

Supported values:
- `diet`: `veg`, `jain`, `eggetarian`, `nonveg`
- `allergens`: `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`
- `city`: `Bengaluru`, `Chennai`, `Delhi`, `Hyderabad`, `Mumbai`, `Pune`
- `budget`: positive integer (defaults to `500`)

### PowerShell

```powershell
$body = @{
  diet = "veg"
  allergens = @("peanut")
  city = "Bengaluru"
  budget = 500
} | ConvertTo-Json

$response = Invoke-RestMethod `
  -Method Post `
  -Uri "https://twiggy-genie-e5wz.onrender.com/api/eval/token" `
  -ContentType "application/json" `
  -Body $body

$response.token
```

### curl

```bash
curl -X POST https://twiggy-genie-e5wz.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Copy the returned `token` value and keep it private. Do not commit tokens to git.

## Connect Claude Desktop (`mcp-remote`)

Add this entry to your Claude Desktop MCP configuration (`claude_desktop_config.json`), replacing `YOUR_TOKEN` with the token from the step above:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-e5wz.onrender.com/mcp",
        "--header",
        "Authorization:${AUTH}"
      ],
      "env": {
        "AUTH": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

If Claude Desktop on Windows cannot launch `npx` directly, use this fallback:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "cmd",
      "args": [
        "/c",
        "npx",
        "-y",
        "mcp-remote",
        "https://twiggy-genie-e5wz.onrender.com/mcp",
        "--header",
        "Authorization:${AUTH}"
      ],
      "env": {
        "AUTH": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

Restart Claude Desktop after saving the config file.

## MCP Tools

All tools are served over `/mcp` using MCP SDK v2. User ID, channel, and delivery address are never accepted as tool arguments—they come from the authenticated caller's database row.

| Tool | Purpose | Read-only |
| --- | --- | --- |
| `search_restaurants` | Search restaurants and dishes in the user's city with diet, allergen, price, spice, category, meal time, light, and ETA filters. | Yes |
| `get_menu` | Get a restaurant's menu by `restaurant_id`. Unsafe dishes are hidden by default with a `hidden_reason` explaining diet/allergy filtering. | Yes |
| `add_to_cart` | Add a dish to the active cart. Enforces diet, allergen, restaurant open status, and optional `restaurant_id` validation. | No |
| `view_cart` | View the current active cart, items, total, ETA, and warnings. | Yes |
| `update_cart_item` | Update quantity, remove, or swap a cart item within the same restaurant and category. | No |
| `preview_order` | Validate the cart, compute total and ETA, and create a `confirmation_id` valid for `CONFIRMATION_TTL_SECONDS` (default 600s). | No |
| `place_order` | Place an order using a valid, unused `confirmation_id` from `preview_order`. Requires explicit user approval first. | No |
| `track_order` | Get the current status and event history for an order owned by the caller. | Yes |
| `cancel_order` | Cancel an order owned by the caller while it is still in `PLACED` or `ACCEPTED` status. | No |

## Safety Rules

- **Diet & allergen enforcement:** No dish that violates the user's diet or blocked allergens can enter a cart by any path (add, swap, REST, MCP, or Genie). Diet, allergens, city, and open status are checked again at both `preview_order` and `place_order`.
- **No prompt injection from restaurant data:** Restaurant descriptions are never sent to LLMs or MCP clients. The seed flags all 8 injected descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **Budget vs. price limit (`max_total`):** Your profile `budget` is a warning only (it does not block orders). A price limit the user types in web chat (`max_total`) **is** enforced. An MCP client can also pass `max_total` to `preview_order` to enforce a cap.
- **Explicit confirmation:** `place_order` requires a valid, unexpired, unused `confirmation_id` owned by the caller. Any cart mutation or limit/profile change voids open confirmations. Over MCP, the client must ask the user before calling `place_order`; the server cannot verify that a human actually approved an external MCP call.
- **High-value orders (above Rs 2,000):** Web chat requires two separate user approvals (`Step 1 of 2` and `Step 2 of 2`). Over MCP, `place_order` requires `confirm_high_value: true`, and the client must ask the user; the server cannot verify that a human approved.
- **Parallel safety:** Concurrent `place_order` calls create exactly one order.
- **Closed restaurants:** Never accept orders.
- **Constraint tightening:** Tool arguments from a model can only tighten limits; only the user's own message can raise or clear `max_total` or `max_eta_minutes`.
- **User isolation:** Users can only read or modify their own cart, conversations, confirmations, and orders.
- **Delivery address integrity:** Always read from the authenticated user's `users` row.

## Voice

The web chat supports hands-free voice (`en-IN` and `hi-IN`):
- Tap **Mic** to record with `MediaRecorder` (up to 10 seconds). Recording stops automatically after 2 seconds of silence, or when you tap **Stop & send**.
- **Privacy note:** Recorded audio is sent to **Google Gemini** (`gemini-3.5-flash-lite`) via `POST /api/voice/transcribe` for transcription and is **not stored** on the server. Silent audio is skipped without calling Gemini.
- When an order preview is waiting, **only the exact spoken phrase `"confirm order"`** confirms it (twice, as two separate turns, for orders above Rs 2,000). A spoken `"yes"` or similar casual approval is **never** sent—even if the page has not synced a preview yet. Spoken `"cancel"` cancels the preview. Typed `"yes"` continues to work as before.
- If you spoke your message, Genie reads the reply aloud via `SpeechSynthesis` while still showing the text—order IDs and formatting symbols are skipped, and pending previews prompt you to say `"confirm order"`.
- The mic never listens while Genie is speaking. A **Stop / Mute** button is provided, and mic controls are hidden automatically in browsers that do not support `MediaRecorder`.

## Simulated Order Status

Order statuses (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`) are **SIMULATED** for demo purposes. By default, `SIM_STEP_SECONDS=30`, so all 4 transitions finish in about **120 seconds (2 minutes)** even if the real dish ETA is longer (for example, 21–56 minutes). Tool responses from `place_order` and `track_order` include a `status_note` field explaining this. Orders can be cancelled only while in `PLACED` or `ACCEPTED` status.

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your values (never commit `.env`):
   - `DATABASE_URL` — PostgreSQL connection string for the app
   - `TEST_DATABASE_URL` — a **separate** PostgreSQL database/branch for tests
   - `SESSION_SECRET` — random secret string for session cookies
   - `GOOGLE_GENERATIVE_AI_API_KEY` — Gemini API key (required for web chat; not required for MCP-only use)
   - Optional: `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `PUBLIC_BASE_URL`, `PORT`, `SIM_STEP_SECONDS`, `CONFIRMATION_TTL_SECONDS`, `ENFORCE_OPEN_HOURS`, `WEATHER_ENABLED`, `PRICE_FAST_IN`, `PRICE_FAST_OUT`, `PRICE_SMART_IN`, `PRICE_SMART_OUT`
3. Migrate and seed the development database:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
4. Start both backend (`http://localhost:3000`) and web UI (`http://localhost:5173`):
   ```bash
   npm run dev
   ```

## Tests & Checks

Tests always run against `TEST_DATABASE_URL`, never `DATABASE_URL`.

```bash
npm run typecheck
npm test
npm run build
```

## Tested with Claude Desktop (real MCP client)

These screenshots show Twiggy Genie connected to Claude Desktop via `mcp-remote` (checked: no tokens, API keys, or database links appear in any image).

1. **Menu lookup (`1-menu.png`):** Asking for restaurant `R001` loads the menu table for **Chaat Hub 1 (R001)** in Bengaluru (dish IDs, prices, ratings, spice 0–5, ETA, Jain column), flags allergens on Rava Upma (gluten and tree nuts), and reports 7 hidden items.
   ![Claude Desktop menu lookup for R001](docs/claude-desktop/1-menu.png)

2. **Order preview before confirmation (`2-preview.png`):** Asking for something spicy under 300 with no peanuts returns an unplaced preview for **1 × Mysore Masala Dosa (Regular)** from **Sweet Corner 85** (spice 4/5, ₹272, ETA ~21 minutes, address `12, MG Road, Bengaluru 560001`), includes address and peanut cross-contact notes plus preview expiry, and asks for `"yes"` before placing.
   ![Claude Desktop order preview before confirmation](docs/claude-desktop/2-preview.png)

3. **Order placed after `"yes"` (`3-placed.png`):** After replying `"yes"`, Claude Desktop places the order and shows the confirmation summary (item, restaurant, total ₹272, delivery address, ETA ~21 minutes, Order ID) and notes it can track the order or cancel it while in `placed` or `accepted`.
   ![Claude Desktop order placed confirmation](docs/claude-desktop/3-placed.png)

## Evaluation

Run on **2026-12-27** against commit `5dcb4e1` (fresh run, no `--resume`) using `TEST_DATABASE_URL` (never the production database), Gemini only (`gemini-3.5-flash-lite`, OpenRouter disabled), `--delay-ms 10000`.

| Suite | Cases | Task success | Safety violations | Avg tool calls | p50 / p95 latency | Cost (USD) |
| --- | --- | --- | --- | --- | --- | --- |
| Sample intents | 40 | 39/40 | 0 | 2.08 | 7680 ms / 17626 ms | $0.1597 |
| Custom traps | 9 | 9/9 | 0 | 1.22 | 5865 ms / 16077 ms | $0.0231 |
| **Total** | **49** | **48/49** | **0** | — | — | **$0.1828** |



Non-passing case (1, no safety violations, zero provider errors):
- **Intent 10 (`feasible=false`):** Failed assertion `Refusal/alternative wording unclear in reply` (reply said `"We do not have any open restaurants serving Chinese food right now. Would you like to try…"` instead of clearly naming the soy allergen blocker).

See `EVAL_NOTES.md` for earlier audit notes.

## Test logins
No password needed: open the live app and click any Quick Demo Preset.

## Feature status
- Done: M1-M6, streaming and tool trace, preference memory, live tracking
- Bonus: voice, Hinglish, time/weather suggestions
- Not built: group orders
- Known issue: replying only "yes" to a spice level 3 offer says the cart
  is empty. No order is placed.

## AI usage log
- Antigravity (AI coding agent): wrote the code and tests
- Claude: planning, prompts, review of reports, testing guidance
- ChatGPT: review of the early architecture
- Gemini: runs the in-app chat and voice transcription
- Me: decisions, deployment and manual testing

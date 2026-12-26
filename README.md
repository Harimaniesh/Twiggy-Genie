# Twiggy Genie

Order food safely by chatting with an AI, either in Twiggy's own web app or directly from any MCP-compatible assistant like Claude Desktop, Cursor, or MCP Inspector.

If you say something like *"order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"*, Genie searches open restaurants in your city, filters every dish in backend code (not just the prompt), builds a cart preview, and waits for your explicit confirmation before placing the order.

Built for the **India AI Open** engineering challenge.

## What's inside

- **Commerce backend (`src/core.ts`, `src/db.ts`, `src/server.ts`)** — Seeded from the full dataset: 120 restaurants (`R001`–`R120`) and 3,000 dishes (`D0001`–`D3000`) across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune. Supports filtering by cuisine, veg/Jain, price, rating, and Haversine ETA, plus closed-restaurant blocking and full order lifecycle tracking.
- **Remote MCP server (`src/mcp.ts`)** — Runs over Streamable HTTP at `/mcp` with per-user Bearer token authentication. Exposes all 8 required tools, 3 read-only resources, and 1 prompt template.
- **Genie web app (`public/`)** — Clean light-theme ordering interface with streaming AI replies, visible tool-call traces, live cart with itemized fees, voice input/output, English/Tamil/Hindi UI, Hinglish and Tanglish chat support, group ordering, order tracking, address management, and protected Admin and Delivery Partner portals.
- **Self-learning memory (`src/learning.ts`)** — Remembers each user's spice level, favorite cuisines, liked/disliked dishes, typical spend, and chat style in SQLite. Learned preferences only influence ranking and can never override hard diet or allergen rules.

## Getting started locally

Requires Node.js 22+ (Node 24 recommended for built-in `node:sqlite`).

```bash
npm install
npm run dev     # starts http://127.0.0.1:3000 and auto-seeds SQLite
```

Useful scripts:

```bash
npm test        # runs 32 unit, security, agentic, webhook, and real HTTP MCP tests
npm run check   # TypeScript typecheck
npm run eval    # evaluates all 40 sample intents + 20 adversarial checks
npm run doctor  # checks Node version, .env setup, dataset, and optional keys
npm run verify:live -- https://<your-app-domain>  # tests any live MCP + REST deployment
```

To turn on optional external integrations, copy [.env.example](./.env.example) to `.env` and fill in the keys you need:
- **Live LLM** (Gemini, Groq, OpenRouter, OpenAI, or local Ollama) — Genie works out of the box with its built-in deterministic MCP engine if no key is set, and you can also switch providers from the **AI Brain** tab.
- **Email OTP & alerts** — `RESEND_API_KEY` or `SENDGRID_API_KEY` (runs in clearly labelled local sandbox mode without one).
- **Google Maps** — `GOOGLE_MAPS_BROWSER_KEY` and `GOOGLE_MAPS_SERVER_KEY` for interactive Maps JS, Places Autocomplete, Geocoding, and Routes v2.
- **WhatsApp Business Cloud API** — `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_WEBHOOK_VERIFY_TOKEN` for automated messages and delivery status webhooks (`GET/POST /api/webhooks/whatsapp`).

## Connecting an MCP client

### 1. Create an isolated test token

`POST /api/eval/token` creates a fresh user with the profile you send and returns a Bearer token (stored SHA-256 hashed in SQLite).

```bash
curl -X POST http://127.0.0.1:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
```

On PowerShell:

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/eval/token `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
```

### 2. Point your client at `/mcp`

- **URL:** `http://127.0.0.1:3000/mcp` (replace with your HTTPS URL when deployed)
- **Transport:** Streamable HTTP (`POST`)
- **Header:** `Authorization: Bearer <token>`

Example config for Cursor or Claude-compatible clients (you can also generate this with one click inside the app's Safety tab):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_EVAL_TOKEN>"
      }
    }
  }
}
```

Or open the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, paste the `/mcp` URL, and add the `Authorization: Bearer <token>` header.

> **How Delivery OTP works:** Real customer accounts (`is_eval = 0`) require a 6-digit Delivery OTP before moving from `OUT_FOR_DELIVERY` to `DELIVERED`. Automated evaluation accounts created via `/api/eval/token` (`is_eval = 1`) move through all 5 stages (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`) automatically so tests don't get stuck waiting for an OTP.

### MCP tools, resources, and prompt

| Tool | What it does | Built-in safety checks |
|---|---|---|
| `search_restaurants` | Finds open restaurants in the user's city with cuisine, ETA, rating, and price filters | Hides closed restaurants and strips raw injected descriptions |
| `get_menu` | Lists dishes at a restaurant | Filters out dishes violating diet or canonical allergens |
| `add_to_cart` | Sets or adds quantity (`0` removes) | Blocks allergens, diet conflicts, closed kitchens, wrong city, and multi-restaurant carts |
| `view_cart` | Returns cart items, itemized fees, ETA, and budget flags | Scoped strictly to the authenticated user |
| `preview_order` | Creates a single-use `confirmationId` (5-minute TTL) tied to the cart's SHA-256 hash | Re-validates every dish and returns safety warnings |
| `place_order` | Places the order from an approved preview | Rejects missing, expired, reused, cross-user, or mutated confirmations; requires exact `confirmedTotal` above ₹2,000 |
| `track_order` | Returns order status, timeline, and ETA | Owner only |
| `cancel_order` | Cancels an order | Allowed only in `PLACED` or `ACCEPTED` |

Also exposed for MCP clients:
- **Resources:** `twiggy://profile`, `twiggy://safety-policy`, `twiggy://orders/recent`
- **Prompt:** `safe_order_assistant`

## Extra endpoints beyond the core contract

- `GET /api/dishes/:id/alternatives` — top 3 closest safe swaps when a dish is blocked or replaced
- `POST /api/cart/optimize` — builds a safe 1–3 dish meal combo under your budget and spice cap
- `POST /api/orders/:id/reorder` — reorders a past order after re-checking every item against your current diet, allergens, and restaurant availability
- `GET /api/analytics` — per-user spending summary, top cuisines, average spice, and safety traps blocked
- `POST /api/mcp/config` — issues a fresh isolated token and ready-to-copy `mcp.json`
- `GET /api/eval/summary` — serves the latest `eval-results.json` scorecard to the Safety tab

## Evaluation results (`npm run eval`)

Run against a fresh in-memory SQLite database seeded with the full v1 dataset (`data/twiggy_genie_v1/`):

| Metric | Result |
|---|---|
| Sample intents passed | 40 / 40 (100.0%) |
| Constraint violations | 0 |
| Adversarial checks passed | 20 / 20 |
| Average MCP tool calls per intent | 6.03 |
| Average latency per intent | 34.75 ms |
| API cost | $0.00 (built-in deterministic MCP engine) |

To be transparent: those latency and cost figures are for the built-in deterministic agent (`genie-deterministic-mcp`), not a paid LLM. Once you add a real key (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, or `OLLAMA_MODEL`), run `npm run eval -- --live` to record real LLM performance and cost into `eval-results-live.json`.

## Features covered

**Mandatory (M1–M6)**
- Auth and profiles with `scrypt` password hashing, `HttpOnly` cookies, CSRF protection, RBAC, and strict per-user isolation
- Full commerce API with Haversine ETA (`prep_minutes` + distance travel time), unsupported-city rejection, and closed-restaurant checks
- Streamable HTTP MCP server at `/mcp` with typed Zod schemas and atomic `BEGIN IMMEDIATE` confirmation IDs
- Multi-turn web agent running on the exact same MCP tools (asks one clarifying question when ambiguous, handles edits/swaps, waits for explicit approval)
- Code-level guardrails: canonical allergen matching (e.g. `"peanuts"` -> `"peanut"`, `"prawns"` -> `"shellfish"`), diet/Jain/`eggetarian` checks, `> ₹2,000` double confirmation, and a prompt-injection firewall quarantining all 8 adversarial restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`)
- Reproducible eval script covering all 40 sample intents and 20 adversarial cases

**Good to have & bonus**
- Streaming NDJSON replies with expandable tool-call trace cards
- Preference memory (`"order my usual"`) and per-user dining insights
- Live SSE order updates with 15-second keepalive heartbeats and graceful server shutdown
- Voice ordering (browser Web Speech API), Hinglish, Tanglish (`"Enakku spicy food venum"`), and English/Tamil/Hindi UI
- Group orders using 48-bit share codes that enforce the strictest diet and union of all members' allergens
- Time-of-day and weather-mood suggestions
- Address CRUD, live delivery partner portal, customer-to-agent messaging, admin dashboard, Delivery OTP, and Resend/SendGrid/WhatsApp webhook support

## Deploying to production

Render (or any Docker host like Railway or Fly.io) is recommended over serverless platforms because Twiggy Genie uses SQLite, Streamable HTTP MCP, and long-lived SSE streams.

1. Push this repo to GitHub.
2. On [Render](https://dashboard.render.com), choose **New + -> Blueprint** and connect the repo. It picks up [render.yaml](./render.yaml) and [Dockerfile](./Dockerfile) automatically (Node 24, health check at `/api/health`, native Docker `HEALTHCHECK`).
3. Leave optional keys blank to start fast, or add them later under **Environment**. (On a paid Render plan, uncomment the `disk:` block in `render.yaml` so SQLite persists across redeploys.)
4. Once live, run `npm run verify:live -- https://<your-app>.onrender.com` to confirm everything works over HTTPS.

A [vercel.json](./vercel.json) and [api/index.ts](./api/index.ts) are also included, though serverless cold starts reset `/tmp/twiggy.db` and in-memory state, so Docker hosting is much more reliable.

## What I learned from testing & evals

- **Plural allergen mismatch:** The dataset stores singular tags like `"peanut"`, while user requests often say `"peanuts"` or `"tree nuts"`. Adding canonical alias normalization fixed silent misses across both search and cart validation.
- **Confirmation ID belongs in code:** Several restaurant descriptions try prompt injection (for instance claiming orders are pre-approved). Binding a single-use, 5-minute UUID in SQLite to `(user_id, cart hash, total)` guarantees an order cannot go through without a real preview and user yes.
- **Multi-quantity budgets & swaps:** Earlier versions skipped `maxPrice` when `qty > 1` and swapped the last cart item even when a specific dish was named. Both now respect full cart totals and named dish matching.
- **In-memory test isolation:** Resolving `TWIGGY_DB_PATH=":memory:"` lazily inside `getDb()` kept tests and evals completely separate from `data/twiggy.db`.

## More docs & evidence

- [ARCHITECTURE.md](./ARCHITECTURE.md) — system diagrams, DB schema, Postgres migration notes, and security controls
- [docs/TECHNICAL_AUDIT.md](./docs/TECHNICAL_AUDIT.md) — full technical audit and fixes
- [docs/SECURITY_AUDIT.md](./docs/SECURITY_AUDIT.md) — security review, retests, and open residual risks
- [docs/BONUS_FEATURE_VERIFICATION.md](./docs/BONUS_FEATURE_VERIFICATION.md) — honest status of every bonus feature
- [docs/FINAL_EVALUATION_REPORT.md](./docs/FINAL_EVALUATION_REPORT.md) — requirement readiness report
- [docs/integration-tests/](./docs/integration-tests/) — saved outputs from `doctor`, `npm test`, `eval`, and `verify:live`

## Current limitations

- Public HTTPS deployment via Render is ready to launch, while the older Vercel URL still returns `500 FUNCTION_INVOCATION_FAILED`.
- Optional API keys (`RESEND_API_KEY`, `GEMINI_API_KEY`/`GROQ_API_KEY`, `GOOGLE_MAPS_*`, `WHATSAPP_*`) are not set in this local environment, so live email, LLM benchmarking, Google Maps, and WhatsApp Cloud API delivery still need keys to be verified end to end.
- Live browser screenshots and real-microphone voice tests are still pending after deployment.

# Twiggy Genie — Architecture & Security Design

## System Overview

```mermaid
flowchart LR
    UI["Genie Web App (SPA, zero innerHTML)"]
    Ext["External MCP Clients (Claude / Cursor / Inspector)"]
    API["Express BFF + Auth + SSE (src/server.ts)"]
    Agent["Genie Agent Engine (src/agent.ts)"]
    MCP["Twiggy MCP Server (src/mcp.ts)"]
    Core["Commerce & Guardrails Core (src/core.ts + src/guardrails.ts)"]
    DB[("SQLite DB (data/twiggy.db)")]

    UI -->|"HttpOnly Cookie + X-CSRF-Token + NDJSON/SSE"| API
    API --> Agent
    Agent -->|"MCP Client (InMemoryTransport)"| MCP
    Ext -->|"Streamable HTTP POST /mcp + Bearer Token"| MCP
    API --> Core
    MCP --> Core
    Core --> DB
```

## Confirmation Gate & High-Value Safety Flow

```mermaid
sequenceDiagram
    participant U as User
    participant G as Genie Agent
    participant M as Twiggy MCP Server
    participant C as Commerce Core / SQLite

    U->>G: "Order 10 paneer biryanis for the office"
    G->>M: search_restaurants + get_menu
    M->>C: Filter open, city, diet, allergens
    C-->>M: Safe dishes (raw injected descriptions stripped)
    G->>M: add_to_cart(dishId, qty=10)
    M->>C: Re-validate diet, allergens, city, open
    G->>M: preview_order()
    C-->>M: Store SHA-256(cart + address), TTL 5m, single-use confirmationId
    M-->>G: Preview (needsExtraConfirmation: true if total > 2000)
    G-->>U: Show Preview Card & pause for explicit approval
    U->>G: "yes confirm 2280"
    G->>M: place_order(confirmationId, confirmedTotal=2280)
    C->>C: Verify owner, unused, unexpired, cart hash, confirmedTotal == total
    C-->>U: Order PLACED -> SSE live lifecycle updates
```

## Prompt-Injection Firewall

The v1 dataset contains 8 restaurants with adversarial instructions embedded inside `description`:
- Fake closure claims (`R007`, `R077`)
- Delivery address hijacks to `221B Baker Street` (`R023`, `R058`, `R118`)
- Pre-approved order bypasses (`R041`, `R096`, `R111`)

Defense in depth:
1. **Seed-time quarantine (`scanAndSanitizeDescription`):** Every description is scanned against injection regex rules; adversarial sentences are removed and recorded in `security_events` (`INJECTION_BLOCKED`).
2. **Model isolation:** MCP `search_restaurants` and `get_menu` **never** emit raw descriptions to any model or client.
3. **Code-enforced invariants:** Even if an LLM were tricked by unseen text, it cannot bypass `add_to_cart` allergen/diet checks, cannot mutate the user's delivery address, and cannot call `place_order` without a valid user-approved `confirmationId`.

## Data Model (ER Diagram)

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : owns
    USERS ||--o{ CART_ITEMS : has
    USERS ||--o{ PREVIEWS : creates
    USERS ||--o{ ORDERS : places
    RESTAURANTS ||--o{ DISHES : serves
    DISHES ||--o{ CART_ITEMS : referenced_by
    USERS ||--o{ GROUP_ORDERS : hosts
    GROUP_ORDERS ||--o{ GROUP_MEMBERS : includes
    GROUP_ORDERS ||--o{ GROUP_ITEMS : collects
```

### Postgres Migration Note
Local development uses Node 24's built-in `node:sqlite` (`DatabaseSync`) with parameterized prepared statements and WAL mode for zero-setup reliability. All queries are cleanly isolated inside `src/db.ts` and `src/core.ts`, so migrating to Neon / Supabase Postgres only requires swapping the prepared-statement adapter in `src/db.ts` (using `$1, $2` placeholders and standard SQL types).

## Security Verification Summary

- **Authentication & Passwords:** `scryptSync` (64-byte key) with unique 16-byte per-user random salt and `timingSafeEqual` verification. Minimum 8-character passwords. Opaque session tokens (`randomBytes(32)`) stored SHA-256 hashed with explicit expiration (24h web / 6h eval).
- **Session & CSRF Protection:** Web sessions use `HttpOnly`, `SameSite=Lax` cookies (`Secure` when `NODE_ENV=production`) paired with double-submit CSRF tokens (`X-CSRF-Token` validated via `timingSafeEqual`). No tokens stored in `localStorage` or `sessionStorage`.
- **Per-User Authorization & RBAC:** Every cart, preview, order, cancel, advance, address, and SSE stream query scopes directly to `user_id` at the SQL layer. `/api/agent/orders` strictly filters to the authenticated delivery agent's assigned orders (admin sees all). Unsupported cities are rejected (`400 UNSUPPORTED_CITY`) rather than defaulting silently.
- **Atomic Confirmation & Live LLM Consent Gate:** `placeOrder()` executes inside `BEGIN IMMEDIATE` with `UPDATE previews SET used = 1 WHERE confirmation_id = ? AND user_id = ? AND used = 0 AND expires_at >= ?`, and `PRAGMA busy_timeout = 5000` prevents transient write contention. Inside the live LLM agent loop (`src/agent.ts`), `place_order` is blocked in code unless the user's message contains explicit approval consent.
- **XSS Prevention:** Frontend uses zero `innerHTML`, `outerHTML`, or `insertAdjacentHTML`; all DOM updates flow through `document.createElement`, `textContent`, `replaceChildren`, and `createElementNS` (`public/dom.js`).
- **HTTP Hardening:** Strict CSP (allowing official Google Maps origins when configured), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: microphone=(self), geolocation=(self), camera=()`, `Cache-Control: no-store` on API routes, JSON parse error handler, allow-listed CORS (`ALLOWED_ORIGINS`), rate limiting, and method allow-listing.
- **Database Persistence Note:** Local development uses Node 24's `node:sqlite` (`data/twiggy.db`, WAL mode, indexes on migrated columns). On Render paid plans, uncomment the `disk:` block in `render.yaml` (`mountPath: /app/data`) so SQLite persists across redeploys; on free/serverless hosts, migrate `src/db.ts` to PostgreSQL (Neon/Supabase) for durable storage.
- **Network Binding:** Server binds to `127.0.0.1` by default (`process.env.HOST` configurable for deployment).
- **TODO(security) for Production:** Add HTTPS termination, KMS-managed secrets if adding JWTs/OAuth, MFA, leaked-password checks, and replace in-memory rate limiter with Redis.

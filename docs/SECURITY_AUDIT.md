# Twiggy Genie — Defensive Security Audit

> Passing automated tests does **not** prove the absence of vulnerabilities. This document records confirmed issues found during code review, fixes applied, retest results, and open residual risks.

## Confirmed & Fixed Vulnerabilities

| ID | Vulnerability | Severity | Reproduction / Root Cause | Fix Applied | Retest Result |
|---|---|---|---|---|---|
| SEC-01 | Privileged OTP takeover risk | Critical | Sandbox `demoOtp` returned without excluding `admin`/`delivery_agent` in `sendLoginOtpEmail()` / `loginOrCreateOtpSession()` | Blocked OTP login & `demoOtp` for privileged roles (`403`) | PASS (`npm test` `security audit regressions`) |
| SEC-02 | Delivery-Agent IDOR on `/api/agent/orders` | High | Endpoint called `searchAdminOrders()` returning all orders to any delivery agent | Scoped strictly via `searchAgentOrders(req.user!)` to `delivery_agents.user_id` | PASS (`npm test` `audit regressions`) |
| SEC-03 | Host Header Injection on `POST /api/mcp/config` | High | Trusted raw `X-Forwarded-Host` / `X-Forwarded-Proto`, allowing poisoned `mcp.json` URLs | Enforced validated `PUBLIC_BASE_URL` or strict `http`/`https` + hostname regex | PASS (`npm test` `security audit regressions`) |
| SEC-04 | Uncaught `URIError` DoS in `parseCookies()` | High | Malformed `%`-encoded cookies threw unhandled `URIError` | Wrapped `decodeURIComponent()` in `try/catch` | PASS (`npm test` `security audit regressions`) |
| SEC-05 | Confirmation ID concurrency / missing predicates | Critical | `placeOrder()` used `BEGIN` instead of `BEGIN IMMEDIATE` and omitted `user_id`/`expires_at` in `UPDATE previews` | `BEGIN IMMEDIATE` + atomic SQL predicates (`user_id`, `used = 0`, `expires_at >= ?`) | PASS (`npm test` single-winner test) |
| SEC-06 | OTP lockout race condition | High | `consumeLoginOtp()` checked/updated/deleted outside a transaction | Wrapped inside `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` | PASS (`npm test` 5-attempt lockout test) |
| SEC-07 | Missing rate limits & unbounded limiter Map | High | `/api/chat/stream`, `/api/llm/test`, `/api/groups/*` lacked rate limiting; `rateBuckets` never evicted expired entries | Added `rateLimit` + expired-entry eviction capped at `10,000` buckets | PASS (code verified; multi-node requires Redis) |
| SEC-08 | Unfiltered URL schemes in `public/dom.js` | Medium | `h()` set `href`/`src` without scheme allow-listing | Added `isSafeUrl()` blocking `javascript:` / `data:text/html` | PASS (syntax + zero `innerHTML` scan) |
| SEC-09 | Negation/question consent bypass in live LLM loop | Medium | `explicitConsentRe` matched `"confirm"` / `"go ahead"` inside `"don't order"` or questions | Rejected messages with negation tokens or `?` before allowing `place_order` | PASS (`npm test` `agentic workflow`) |
| SEC-10 | Low-entropy group order codes (24-bit) | Medium | `randomBytes(3)` allowed feasible enumeration | Upgraded to `randomBytes(6)` (48-bit, 12 hex chars) | PASS (`npm test` regex check) |
| SEC-11 | Memory poisoning via untrusted facts | High | Checked `recordMemory()` firewall defense against prompt injection | Verified `scanAndSanitizeDescription` blocks injected text before DB insert | PASS (`npm test` `memory poisoning blocked`) |
| SEC-12 | Raw malformed JSON HTML stack trace | Low | Default Express JSON error returned HTML | Added JSON syntax error handler returning `400 {"error":"Invalid JSON payload"}` | PASS (`npm test` `security audit regressions`) |

## Residual Open Risks (Not Fully Eliminated by Local Tests)
1. **`POST /api/eval/token` is intentionally unauthenticated** per the hiring challenge contract; restrict or disable after grading.
2. **In-memory rate limiting & session LLM keys** reset on restart and do not coordinate across multiple instances (use Redis in multi-node production).
3. **Regex-based prompt-injection filtering** is defense-in-depth only; novel paraphrases can evade regexes (hard enforcement lives in code invariants: diet/allergen checks, `confirmationId`, and consent gates).
4. **Live LLM adversarial red-teaming** has not been run yet (no API key in `.env`).
5. **CSP `style-src 'unsafe-inline'`** remains for inline style attributes in `public/app.js`.
6. **Single-node SQLite concurrency & durability** — use persistent disk on paid Render or migrate to PostgreSQL for horizontal scaling.
7. **Privilege-account email enumeration** — `POST /api/auth/otp/request` returns `403` for privileged accounts (distinguishes them from regular emails).
8. **No third-party penetration test or `npm audit` CVE remediation run in this turn.**

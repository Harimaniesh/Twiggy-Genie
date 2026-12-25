# Twiggy Genie — Bonus Feature Verification

Status legend:
- `PASS — Verified working live`: Tested on public HTTPS deployment with real credentials.
- `PASS — Verified locally only`: Verified via automated tests / local server; not yet tested on public HTTPS.
- `PARTIAL`: Code present and syntax checked; full end-to-end verification incomplete.
- `BLOCKED`: Requires external API credentials not configured in `.env`.
- `FAIL`: Verified broken right now.

| Feature | Status | Backend / DB | Automated Test / Evidence | Notes |
|---|---|---|---|---|
| **A. Hinglish support** | `PASS — Verified locally only` | `src/agent.ts`, `src/learning.ts` | `npm test` + `npm run eval` (`40/40`) | Phrases like `"kam teekha"`, `"do"`, `"haan"`, `"mera usual"` verified locally. |
| **A2. Tamil / Tanglish ordering** | `PASS — Verified locally only` | `src/agent.ts` | `npm test` (`Phase 6 prompts`: `"Enakku spicy food venum"`) | Verified safe spicy veg dish selection + preview gate. |
| **B. Group ordering** | `PASS — Verified locally only` | `group_orders`, `group_members`, `group_items` (48-bit codes) | `npm test` (`group order enforces strictest diet and union of allergens`) | Frontend modal built; multi-user live HTTPS test pending. |
| **C. Weather-aware suggestions** | `PASS — Verified locally only` | `src/core.ts` (`getContextualSuggestions`) | Verified locally via `/api/suggestions` | Uses city-level mood/weather table (no paid weather API dependency). |
| **D. Time-based suggestions** | `PASS — Verified locally only` | `src/core.ts` (IST meal slots) | Verified locally via `/api/suggestions` | Breakfast / Lunch / Chai & Snacks / Dinner / Late Night slots. |
| **E. Self-learning preference memory** | `PASS — Verified locally only` | `learned_preferences`, `learned_memories`, `interaction_feedback` | `npm test` (`auto-learning ...`, `memory poisoning blocked`) | Cannot override hard profile diet/allergens. |
| **F. English, Tamil & Hindi UI translations** | `PASS — Verified locally only` | `users.language` + `public/i18n.js` | `npm test` (`language preference persists`), `node --check public/i18n.js` | Visual Unicode layout check on live browser pending. |
| **G. Delivery OTP (Customer & Eval split)** | `PASS — Verified locally only` | `orders.delivery_otp_hash/salt/verified/attempts` | `npm test` (`delivery OTP`, `audit regressions`) | Real email delivery via Resend is **BLOCKED** (`RESEND_API_KEY` unset). |
| **H. Safe dish swaps** | `PASS — Verified locally only` | `GET /api/dishes/:id/alternatives` | `npm test` (`getSafeAlternatives ...`) + UI button in `public/app.js` | Enforces diet & canonical allergen safety. |
| **I. Safe meal combo optimizer** | `PASS — Verified locally only` | `POST /api/cart/optimize` | `npm test` (`optimizeMealCombo ...`) + empty-bag UI button | Deterministic 1–3 dish optimizer under budget & spice cap. |
| **J. Safe reorder** | `PASS — Verified locally only` | `POST /api/orders/:id/reorder` | `npm test` (`reorderPastOrder ...`) | Re-validates against current diet/allergens/open status. |
| **K. Dining insights & spend analytics** | `PASS — Verified locally only` | `GET /api/analytics` | `npm test` (`getUserAnalytics ...`) | Per-user spend, avg order, spice, cuisines, traps blocked. |
| **L. External MCP config generator** | `PASS — Verified locally only` | `POST /api/mcp/config` | `npm test` (`host-header phishing blocked`) | Issues fresh isolated Bearer token + `mcp.json`. |
| **M. Admin & delivery-agent RBAC** | `PASS — Verified locally only` | `users.role`, `audit_logs`, `/api/admin/*`, `/api/agent/orders` | `npm test` (`agent IDOR blocked`, `admin overview 403`) | Admin account creation requires env vars `TWIGGY_ADMIN_EMAIL`/`PASSWORD`. |
| **N. Google Maps JS / Places / Geocoding / Routes** | `BLOCKED` | `src/maps.ts`, `public/google-maps.js` | `npm test` honestly asserts `configured: false` when keys unset | Requires `GOOGLE_MAPS_BROWSER_KEY` & `GOOGLE_MAPS_SERVER_KEY`. |
| **O. Resend / SendGrid Email OTP & Alerts** | `BLOCKED` | `src/comms.ts` | `npm test` (mocked Resend fetch payload + failure cleanup) | Requires `RESEND_API_KEY` (or `SENDGRID_API_KEY`) & verified `EMAIL_FROM`. |
| **P. WhatsApp Business Cloud API** | `BLOCKED` | `src/comms.ts`, `GET/POST /api/webhooks/whatsapp` | `npm test` (webhook challenge + status callback DB update) | Requires `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. |
| **Q. Voice Ordering (Web Speech In/Out)** | `PARTIAL` | `public/app.js` | `node --check public/app.js` | Requires manual testing with a real microphone on Chrome/Edge/mobile. |
| **R. Live Public HTTPS Deployment** | `FAIL` | Vercel URL returns `500 FUNCTION_INVOCATION_FAILED` | Live HTTP probe confirmed `500` | Deploy `render.yaml` on Render Docker to resolve cleanly. |

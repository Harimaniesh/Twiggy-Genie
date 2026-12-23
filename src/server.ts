import express, { type Request, type Response, type NextFunction } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as core from "./core.js";
import { getDb } from "./db.js";
import { buildMcpServer } from "./mcp.js";
import { clearAgentSession, runGenieTurn } from "./agent.js";
import { deleteMemory, getLearnedProfile, recordFeedback, resetLearnedProfile } from "./learning.js";
import {
  consumeLoginOtp,
  createSupportTicket,
  dispatchNotifications,
  issueLoginOtp,
  listNotifications,
  listSupportTickets,
  markAllNotificationsRead,
} from "./comms.js";
import {
  clearSessionLlmConfig,
  getPublicLlmStatus,
  resolveLlmConfig,
  setSessionLlmConfig,
  testLlmConnection,
} from "./llm.js";
import type { UserRecord } from "./types.js";

// Initialize SQLite schema & seed 120 restaurants + 3,000 dishes at boot.
getDb();

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));

const PUBLIC_DIR = resolve(process.cwd(), "public");
const SESSION_COOKIE = "twiggy_session";
const CSRF_COOKIE = "twiggy_csrf";
const IS_PROD = process.env.NODE_ENV === "production";

// Strict HTTP security headers
app.use((_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'"
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "microphone=(self), camera=(), geolocation=()");
  next();
});

// Simple allow-listed HTTP methods
app.use((req, res, next) => {
  if (!["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS"].includes(req.method)) {
    return void res.status(405).json({ error: "Method not allowed" });
  }
  next();
});

// Lightweight in-memory rate limiter
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMin: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.path}:${req.ip ?? "local"}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      bucket = { count: 0, resetAt: now + 60_000 };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxPerMin) {
      return void res.status(429).json({ error: "Too many requests, please wait a moment." });
    }
    next();
  };
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function setAuthCookies(res: Response, token: string, csrfToken: string) {
  const sec = IS_PROD ? "; Secure" : "";
  res.setHeader("Set-Cookie", [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${sec}`,
    `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; SameSite=Lax; Path=/; Max-Age=86400${sec}`,
  ]);
}

function clearAuthCookies(res: Response) {
  const sec = IS_PROD ? "; Secure" : "";
  res.setHeader("Set-Cookie", [
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${sec}`,
    `${CSRF_COOKIE}=; SameSite=Lax; Path=/; Max-Age=0${sec}`,
  ]);
}

function ensureCsrfCookie(req: Request, res: Response): string {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[CSRF_COOKIE] && cookies[CSRF_COOKIE].length >= 16) {
    return cookies[CSRF_COOKIE];
  }
  const token = randomBytes(24).toString("hex");
  const sec = IS_PROD ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${CSRF_COOKIE}=${encodeURIComponent(token)}; SameSite=Lax; Path=/; Max-Age=86400${sec}`
  );
  return token;
}

function verifyCsrf(req: Request): boolean {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[CSRF_COOKIE] ?? "";
  const headerToken = String(req.headers["x-csrf-token"] ?? "");
  if (!cookieToken || !headerToken) return false;
  const a = Buffer.from(cookieToken);
  const b = Buffer.from(headerToken);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

interface AuthedReq extends Request {
  user?: UserRecord;
  sessionToken?: string;
  authSource?: "bearer" | "cookie";
  csrfToken?: string;
}

function resolveAuth(req: AuthedReq): boolean {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const sess = core.getSession(token);
    if (!sess) return false;
    req.user = sess.user;
    req.sessionToken = token;
    req.authSource = "bearer";
    req.csrfToken = sess.csrfToken;
    return true;
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE];
  if (cookieToken) {
    const sess = core.getSession(cookieToken);
    if (!sess) return false;
    req.user = sess.user;
    req.sessionToken = cookieToken;
    req.authSource = "cookie";
    req.csrfToken = sess.csrfToken;
    return true;
  }
  return false;
}

function requireAuth(req: AuthedReq, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!resolveAuth(req)) {
    return void res.status(401).json({ error: "Authentication required" });
  }
  if (req.authSource === "cookie" && ["POST", "PUT", "DELETE"].includes(req.method)) {
    if (!verifyCsrf(req)) {
      return void res.status(403).json({ error: "Invalid or missing CSRF token" });
    }
  }
  next();
}

function handleError(res: Response, err: unknown) {
  if (err instanceof core.Rejected) {
    return void res.status(err.status).json({ error: err.message, code: err.code });
  }
  console.error("[Twiggy Error]", err instanceof Error ? err.message : "Unknown error");
  return void res.status(500).json({ error: "Internal server error" });
}

// Validation schemas
const evalProfileSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1),
  budget: z.number().positive().optional(),
  address: z.string().optional(),
});

const signupSchema = z.object({
  name: z.string().min(1).max(64),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("veg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).default("Bengaluru"),
  budget: z.number().positive().max(50000).default(500),
  address: z.string().max(180).optional(),
  phone: z.string().max(20).optional(),
  notifyChannels: z.array(z.enum(["sms", "email", "whatsapp"])).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
});

const profileUpdateSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().min(1).optional(),
  budget: z.number().positive().max(50000).optional(),
  address: z.string().min(3).max(180).optional(),
  phone: z.string().max(20).optional(),
  notifyChannels: z.array(z.enum(["sms", "email", "whatsapp"])).optional(),
});

// ---------------- REQUIRED CONTRACT: Eval Token & MCP Endpoint ----------------

app.post("/api/eval/token", rateLimit(200), (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = evalProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.issues });
  }
  try {
    const token = core.createUser(parsed.data);
    return void res.json({ token });
  } catch (err) {
    return handleError(res, err);
  }
});

app.post("/mcp", rateLimit(300), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
  const user = core.userFor(bearer);
  if (!user) {
    return void res.status(401).json({ error: "Invalid or expired bearer token" });
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = buildMcpServer(user);
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    handleError(res, err);
  }
});

app.all("/mcp", (_req, res) => void res.status(405).json({ error: "Use POST for Streamable HTTP MCP requests" }));

// ---------------- Health & Metadata ----------------

app.get("/api/health", (_req, res) => {
  const stats = core.getSecurityStats();
  const llm = getPublicLlmStatus();
  res.json({
    ok: true,
    service: "twiggy-genie",
    version: "1.1.0",
    restaurants: stats.restCount,
    dishes: stats.dishCount,
    closedRestaurants: stats.closedCount,
    injectionsQuarantined: stats.byKind.INJECTION_BLOCKED ?? 0,
    llmEnabled: llm.liveLlmActive,
    llmProvider: llm.provider,
    llmModel: llm.model,
  });
});

// ---------------- Auth & Profile (M1) ----------------

app.get("/api/auth/session", (req: AuthedReq, res) => {
  res.setHeader("Cache-Control", "no-store");
  const csrf = ensureCsrfCookie(req, res);
  if (!resolveAuth(req)) {
    return void res.json({ authenticated: false, csrfToken: csrf });
  }
  return void res.json({
    authenticated: true,
    csrfToken: req.csrfToken ?? csrf,
    user: core.sanitizePublicUser(req.user!),
  });
});

app.post("/api/auth/signup", rateLimit(30), (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!verifyCsrf(req)) {
    return void res.status(403).json({ error: "Invalid or missing CSRF token" });
  }
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid signup input" });
  }
  try {
    const result = core.signupUser(parsed.data);
    setAuthCookies(res, result.token, result.csrfToken);
    return void res.status(201).json({
      user: core.sanitizePublicUser(result.user),
      csrfToken: result.csrfToken,
    });
  } catch (err) {
    return handleError(res, err);
  }
});

app.post("/api/auth/login", rateLimit(30), (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!verifyCsrf(req)) {
    return void res.status(403).json({ error: "Invalid or missing CSRF token" });
  }
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: "Please enter a valid email and password" });
  }
  try {
    const result = core.loginUser(parsed.data.email, parsed.data.password);
    setAuthCookies(res, result.token, result.csrfToken);
    return void res.json({
      user: core.sanitizePublicUser(result.user),
      csrfToken: result.csrfToken,
    });
  } catch (err) {
    return handleError(res, err);
  }
});

// Simple Zomato/Swiggy-style Login OTP flow (sandboxed preview returned explicitly for local demo)
app.post("/api/auth/otp/request", rateLimit(15), (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!verifyCsrf(req)) {
    return void res.status(403).json({ error: "Invalid or missing CSRF token" });
  }
  const schema = z.object({ email: z.string().email() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Please enter a valid email address" });
  const issued = issueLoginOtp(parsed.data.email);
  return void res.json({
    ok: true,
    message: "6-digit login OTP generated (sandbox demo mode).",
    demoOtp: IS_PROD ? undefined : issued.otp,
    expiresAt: new Date(issued.expiresAt).toISOString(),
  });
});

app.post("/api/auth/otp/verify", rateLimit(20), (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!verifyCsrf(req)) {
    return void res.status(403).json({ error: "Invalid or missing CSRF token" });
  }
  const schema = z.object({ email: z.string().email(), otp: z.string().regex(/^\d{6}$/) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Enter a valid email and 6-digit OTP" });
  if (!consumeLoginOtp(parsed.data.email, parsed.data.otp)) {
    return void res.status(401).json({ error: "Invalid or expired OTP" });
  }
  try {
    const result = core.loginOrCreateOtpSession(parsed.data.email);
    setAuthCookies(res, result.token, result.csrfToken);
    return void res.json({
      user: core.sanitizePublicUser(result.user),
      csrfToken: result.csrfToken,
    });
  } catch (err) {
    return handleError(res, err);
  }
});

// One-click demo guest session for effortless judge exploration (still isolated per user!)
app.post("/api/auth/demo", rateLimit(30), (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!verifyCsrf(req)) {
    return void res.status(403).json({ error: "Invalid or missing CSRF token" });
  }
  try {
    const parsed = evalProfileSchema.safeParse(
      req.body && Object.keys(req.body).length
        ? req.body
        : { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }
    );
    if (!parsed.success) {
      return void res.status(400).json({ error: "Invalid profile" });
    }
    const token = core.createUser(parsed.data);
    const sess = core.getSession(token)!;
    const updated = core.updateProfile(sess.user.id, { name: "Demo Explorer" });
    setAuthCookies(res, token, sess.csrfToken);
    return void res.json({
      user: core.sanitizePublicUser(updated),
      csrfToken: sess.csrfToken,
    });
  } catch (err) {
    return handleError(res, err);
  }
});

app.post("/api/auth/logout", requireAuth, (req: AuthedReq, res) => {
  if (req.sessionToken) core.revokeSession(req.sessionToken);
  if (req.user) {
    clearAgentSession(req.user.id);
    clearSessionLlmConfig(req.user.id);
  }
  clearAuthCookies(res);
  res.json({ ok: true });
});

app.get("/api/profile", requireAuth, (req: AuthedReq, res) => {
  res.json({
    user: core.sanitizePublicUser(req.user!),
    memory: core.getPreferenceMemory(req.user!),
  });
});

app.put("/api/profile", requireAuth, (req: AuthedReq, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid profile data" });
  }
  try {
    const updated = core.updateProfile(req.user!.id, parsed.data);
    return void res.json({ user: core.sanitizePublicUser(updated) });
  } catch (err) {
    return handleError(res, err);
  }
});

// ---------------- Commerce API (M2) ----------------

app.get("/api/restaurants", requireAuth, (req: AuthedReq, res) => {
  const q = req.query;
  const list = core.searchRestaurants(req.user!, {
    query: typeof q.q === "string" ? q.q : undefined,
    cuisine: typeof q.cuisine === "string" && q.cuisine !== "All" ? q.cuisine : undefined,
    maxEtaMin: q.maxEta ? Number(q.maxEta) : undefined,
    minRating: q.minRating ? Number(q.minRating) : undefined,
    maxPrice: q.maxPrice ? Number(q.maxPrice) : undefined,
    vegOnly: q.vegOnly === "true",
    jainOnly: q.jainOnly === "true",
    openOnly: q.includeClosed !== "true",
    sort: (["rating", "eta", "price", "distance"].includes(String(q.sort))
      ? String(q.sort)
      : "rating") as "rating" | "eta" | "price" | "distance",
  });
  res.json({
    city: req.user!.profile.city,
    cuisines: core.listCuisines(req.user!.profile.city),
    restaurants: list,
  });
});

app.get("/api/restaurants/:id/menu", requireAuth, (req: AuthedReq, res) => {
  try {
    const rest = core.getRestaurant(req.params.id);
    const dishes = core.getMenu(req.user!, rest.id, {
      query: typeof req.query.q === "string" ? req.query.q : undefined,
      includeBlocked: req.query.includeBlocked !== "false",
    });
    res.json({
      restaurant: {
        id: rest.id,
        name: rest.name,
        city: rest.city,
        cuisine: rest.cuisine,
        rating: rest.rating,
        openHours: rest.openHours,
        isOpen: rest.isOpen,
        priceBand: rest.priceBand,
        safeDescription: rest.safeDescription,
        injectionShielded: rest.injectionFlagged,
      },
      dishes,
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/cart", requireAuth, (req: AuthedReq, res) => {
  res.json(core.viewCart(req.user!));
});

app.post("/api/cart/items", requireAuth, (req: AuthedReq, res) => {
  const schema = z.object({
    dishId: z.string().min(1),
    qty: z.number().int().min(0).max(20),
    mode: z.enum(["set", "add"]).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Invalid cart item" });
  try {
    const cart = core.setItem(req.user!, parsed.data.dishId, parsed.data.qty, parsed.data.mode ?? "set");
    res.json(cart);
  } catch (err) {
    handleError(res, err);
  }
});

app.delete("/api/cart", requireAuth, (req: AuthedReq, res) => {
  res.json(core.clearCart(req.user!));
});

app.post("/api/orders/preview", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.previewOrder(req.user!));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders", requireAuth, (req: AuthedReq, res) => {
  const schema = z.object({
    confirmationId: z.string().min(1),
    confirmedTotal: z.number().optional(),
    paymentMethod: z.enum(["UPI", "CARD", "COD", "WALLET"]).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "confirmationId is required" });
  try {
    res.status(201).json(
      core.placeOrder(
        req.user!,
        parsed.data.confirmationId,
        parsed.data.confirmedTotal,
        parsed.data.paymentMethod ?? "UPI"
      )
    );
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/:id/verify-otp", requireAuth, rateLimit(20), (req: AuthedReq, res) => {
  const schema = z.object({ otp: z.string().regex(/^\d{6}$/, "Enter the 6-digit Delivery OTP") });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Enter the 6-digit Delivery OTP" });
  try {
    res.json(core.verifyDeliveryOtp(req.user!, req.params.id, parsed.data.otp));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/:id/resend-otp", requireAuth, rateLimit(10), (req: AuthedReq, res) => {
  try {
    res.json(core.resendDeliveryOtp(req.user!, req.params.id));
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/orders", requireAuth, (req: AuthedReq, res) => {
  res.json({ orders: core.listOrders(req.user!) });
});

app.get("/api/orders/:id", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.trackOrder(req.user!, req.params.id));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/:id/cancel", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.cancelOrder(req.user!, req.params.id));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/:id/advance", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.advanceOrderStage(req.user!, req.params.id));
  } catch (err) {
    handleError(res, err);
  }
});

// G3: Live order status pushed via Server-Sent Events (SSE)
app.get("/api/orders/:id/stream", requireAuth, (req: AuthedReq, res) => {
  const orderId = req.params.id;
  try {
    core.trackOrder(req.user!, orderId);
  } catch (err) {
    return handleError(res, err);
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  let lastPayload = "";
  const push = () => {
    try {
      const fresh = core.trackOrder(req.user!, orderId);
      const serialized = JSON.stringify(fresh);
      if (serialized !== lastPayload) {
        lastPayload = serialized;
        res.write(`data: ${serialized}\n\n`);
      }
      if (fresh.status === "DELIVERED" || fresh.status === "CANCELLED") {
        clearInterval(timer);
        res.end();
      }
    } catch {
      clearInterval(timer);
      res.end();
    }
  };

  push();
  const timer = setInterval(push, 2000);
  req.on("close", () => clearInterval(timer));
});

// ---------------- Genie Agent Streaming Chat (M4 + G1) ----------------

app.post("/api/chat/stream", requireAuth, async (req: AuthedReq, res) => {
  const schema = z.object({ message: z.string().min(1).max(800) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Message is required" });

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  try {
    await runGenieTurn(req.user!, parsed.data.message, {
      streamDelay: true,
      onEvent: (ev) => {
        res.write(`${JSON.stringify(ev)}\n`);
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Agent error";
    res.write(`${JSON.stringify({ type: "token", text: `Sorry, something went wrong: ${msg}` })}\n`);
  } finally {
    res.end();
  }
});

app.post("/api/chat/reset", requireAuth, (req: AuthedReq, res) => {
  clearAgentSession(req.user!.id);
  res.json({ ok: true });
});

// ---------------- Suggestions (Bonus) & Security Shield ----------------

app.get("/api/suggestions", requireAuth, (req: AuthedReq, res) => {
  res.json(core.getContextualSuggestions(req.user!));
});

app.get("/api/security/events", requireAuth, (req: AuthedReq, res) => {
  res.json({
    stats: core.getSecurityStats(),
    events: core.getSecurityEvents(req.user!.id, 40),
  });
});

// ---------------- SMS / Email / WhatsApp Notifications & Support Tokens ----------------

app.get("/api/notifications", requireAuth, (req: AuthedReq, res) => {
  const notifications = listNotifications(req.user!.id, 40);
  res.json({
    unread: notifications.filter((n) => !n.read).length,
    notifications,
  });
});

app.post("/api/notifications/read", requireAuth, (req: AuthedReq, res) => {
  markAllNotificationsRead(req.user!.id);
  res.json({ ok: true });
});

app.post("/api/notifications/test", requireAuth, rateLimit(10), (req: AuthedReq, res) => {
  const schema = z.object({ channel: z.enum(["sms", "email", "whatsapp"]) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Choose sms, email, or whatsapp" });
  const items = dispatchNotifications({
    userId: req.user!.id,
    email: req.user!.email,
    phone: req.user!.profile.phone ?? "",
    channels: [parsed.data.channel],
    subject: `Twiggy ${parsed.data.channel.toUpperCase()} Alert Active`,
    body: `Test ${parsed.data.channel.toUpperCase()} alert verified! You will receive order updates, Delivery OTPs, and support tokens here.`,
    kind: "TEST",
  });
  res.json({ ok: true, sent: items[0] });
});

app.get("/api/tickets", requireAuth, (req: AuthedReq, res) => {
  res.json({ tickets: listSupportTickets(req.user!.id) });
});

app.post("/api/tickets", requireAuth, rateLimit(20), (req: AuthedReq, res) => {
  const schema = z.object({
    orderId: z.string().max(64).optional().nullable(),
    category: z.string().min(2).max(60),
    rating: z.number().int().min(1).max(5).default(5),
    message: z.string().min(3).max(600),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Please include a category and brief message." });
  const ticket = createSupportTicket({
    userId: req.user!.id,
    email: req.user!.email,
    phone: req.user!.profile.phone ?? "",
    channels: req.user!.profile.notifyChannels ?? ["sms", "email", "whatsapp"],
    orderId: parsed.data.orderId ?? null,
    category: parsed.data.category,
    rating: parsed.data.rating,
    message: parsed.data.message,
  });
  res.status(201).json({ ticket });
});

// ---------------- Self-Learning AI Brain & Multi-Provider LLM ----------------

app.get("/api/learning", requireAuth, (req: AuthedReq, res) => {
  res.json({
    learned: getLearnedProfile(req.user!.id),
    llm: getPublicLlmStatus(req.user!.id),
  });
});

app.post("/api/learning/feedback", requireAuth, (req: AuthedReq, res) => {
  const schema = z.object({
    messageText: z.string().max(400).default(""),
    replyExcerpt: z.string().max(400).default(""),
    rating: z.union([z.literal(1), z.literal(-1)]),
    note: z.string().max(200).optional(),
    dishName: z.string().max(120).optional().nullable(),
    dishId: z.string().max(32).optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Invalid feedback payload" });
  const events = recordFeedback(req.user!.id, parsed.data);
  res.json({
    ok: true,
    events,
    learned: getLearnedProfile(req.user!.id),
  });
});

app.delete("/api/learning/memories/:id", requireAuth, (req: AuthedReq, res) => {
  const deleted = deleteMemory(req.user!.id, req.params.id);
  res.json({ ok: deleted, learned: getLearnedProfile(req.user!.id) });
});

app.post("/api/learning/reset", requireAuth, (req: AuthedReq, res) => {
  resetLearnedProfile(req.user!.id);
  res.json({ ok: true, learned: getLearnedProfile(req.user!.id) });
});

app.get("/api/llm/status", requireAuth, (req: AuthedReq, res) => {
  res.json(getPublicLlmStatus(req.user!.id));
});

app.post("/api/llm/config", requireAuth, (req: AuthedReq, res) => {
  const schema = z.object({
    provider: z.enum(["auto", "gemini", "groq", "openrouter", "openai", "ollama", "deterministic"]),
    model: z.string().max(100).optional(),
    apiKey: z.string().max(240).optional(),
    ollamaUrl: z.string().max(160).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Invalid LLM configuration" });
  setSessionLlmConfig(req.user!.id, parsed.data);
  res.json({ ok: true, llm: getPublicLlmStatus(req.user!.id) });
});

app.post("/api/llm/test", requireAuth, async (req: AuthedReq, res) => {
  const config = resolveLlmConfig(req.user!.id);
  const result = await testLlmConnection(config);
  res.json(result);
});

// ---------------- Group Orders (Bonus) ----------------

app.post("/api/groups", requireAuth, (req: AuthedReq, res) => {
  try {
    res.status(201).json(core.createGroupOrder(req.user!));
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/groups/:code", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.getGroupOrder(req.params.code));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/groups/:code/items", requireAuth, (req: AuthedReq, res) => {
  const schema = z.object({
    memberName: z.string().min(1).max(40),
    diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
    allergens: z.array(z.string()).default([]),
    dishId: z.string().optional(),
    qty: z.number().int().min(1).max(10).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Invalid group item request" });
  try {
    res.json(core.addGroupMemberAndItem(req.params.code, parsed.data));
  } catch (err) {
    handleError(res, err);
  }
});

// ---------------- Static Genie Web App ----------------

app.use(express.static(PUBLIC_DIR, { maxAge: 0 }));
app.get("*", (_req, res) => {
  res.sendFile(resolve(PUBLIC_DIR, "index.html"));
});

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";

app.listen(PORT, HOST, () => {
  const stats = core.getSecurityStats();
  console.log(
    `Twiggy Genie server ready at http://${HOST}:${PORT} (${stats.restCount} restaurants, ${stats.dishCount} dishes, ${stats.byKind.INJECTION_BLOCKED ?? 0} prompt injections quarantined)`
  );
});

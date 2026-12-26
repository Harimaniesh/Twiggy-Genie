import express, { type Request, type Response, type NextFunction } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadLocalEnv } from "./env.js";
loadLocalEnv();
import { z } from "zod";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as core from "./core.js";
import { getDb, closeDbSafely } from "./db.js";
import { buildMcpServer } from "./mcp.js";
import { clearAgentSession, runGenieTurn } from "./agent.js";
import { deleteMemory, getLearnedProfile, recordFeedback, resetLearnedProfile } from "./learning.js";
import {
  consumeLoginOtp,
  createSupportTicket,
  dispatchNotifications,
  getPublicCommsConfig,
  listNotifications,
  listSupportTickets,
  markAllNotificationsRead,
  sendLoginOtpEmail,
  updateNotificationStatusByProviderRef,
} from "./comms.js";
import * as features from "./features.js";
import * as maps from "./maps.js";
import {
  clearSessionLlmConfig,
  getPublicLlmStatus,
  resolveLlmConfig,
  setSessionLlmConfig,
  testLlmConnection,
} from "./llm.js";
import type { UserRecord, UserRole } from "./types.js";

// Initialize SQLite schema, seed dataset/agents, and optional env-configured privileged users.
getDb();
core.bootstrapPrivilegedUsers();

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "256kb" }));

// Clean JSON syntax error handling (never leak Express HTML stack traces)
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err?.type === "entity.parse.failed" || (err instanceof SyntaxError && "body" in err)) {
    return void res.status(400).json({ error: "Invalid JSON payload" });
  }
  next(err);
});

// Strict allow-listed CORS for remote MCP / eval token clients (never wildcard * with credentials)
const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean)
);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.has(origin) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token, Mcp-Session-Id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    if (req.method === "OPTIONS") return void res.status(204).end();
  }
  next();
});

const PUBLIC_DIR = resolve(process.cwd(), "public");
const SESSION_COOKIE = "twiggy_session";
const CSRF_COOKIE = "twiggy_csrf";
const IS_PROD = process.env.NODE_ENV === "production";

// Strict HTTP security headers (allows official Google Maps JS / Places / Tiles origins when key is configured)
app.use((_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https://maps.googleapis.com https://maps.gstatic.com https://*.googleapis.com https://*.gstatic.com; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://maps.googleapis.com https://places.googleapis.com https://routes.googleapis.com; object-src 'none'; frame-ancestors 'none'; base-uri 'self'"
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "microphone=(self), geolocation=(self), camera=()");
  next();
});

// Simple allow-listed HTTP methods
app.use((req, res, next) => {
  if (!["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS"].includes(req.method)) {
    return void res.status(405).json({ error: "Method not allowed" });
  }
  next();
});

// Lightweight in-memory rate limiter with expired-bucket eviction & bounded memory
const MAX_RATE_BUCKETS = 10_000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMin: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (rateBuckets.size > MAX_RATE_BUCKETS) {
      for (const [k, v] of rateBuckets) {
        if (v.resetAt < now) rateBuckets.delete(k);
      }
      if (rateBuckets.size > MAX_RATE_BUCKETS) rateBuckets.clear();
    }
    const key = `${req.path}:${req.ip ?? "local"}`;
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
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      // Ignore malformed percent-encoded cookie values instead of throwing URIError
    }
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

function requireRole(...roles: UserRole[]) {
  return (req: AuthedReq, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return void res.status(403).json({ error: "Insufficient permissions for this resource" });
    }
    next();
  };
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
  budget: z.number().positive().max(100_000).optional(),
  address: z.string().max(240).optional(),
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
  language: z.enum(["en", "ta", "hi"]).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const addressSchema = z.object({
  label: z.enum(["Home", "Office", "Other"]).default("Home"),
  recipientName: z.string().min(1).max(64),
  phone: z.string().min(10).max(15),
  houseNo: z.string().min(1).max(60),
  street: z.string().min(2).max(120),
  landmark: z.string().max(120).optional(),
  city: z.string().min(2).max(40),
  state: z.string().min(2).max(40),
  postalCode: z.string().regex(/^\d{6}$/, "Postal code must be 6 digits"),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  isDefault: z.boolean().optional(),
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
    version: "1.2.0",
    restaurants: stats.restCount,
    dishes: stats.dishCount,
    closedRestaurants: stats.closedCount,
    injectionsQuarantined: stats.byKind.INJECTION_BLOCKED ?? 0,
    mcpTools: 8,
    mcpResources: 3,
    mcpPrompts: 1,
    llmEnabled: llm.liveLlmActive,
    llmProvider: llm.provider,
    llmModel: llm.model,
    runtime: process.env.VERCEL ? "vercel-serverless" : "node-server",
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

// Email Login OTP flow: sends real email via Resend/SendGrid when configured.
// Never pretends an email was sent when no provider is configured or when delivery fails.
app.post("/api/auth/otp/request", rateLimit(15), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!verifyCsrf(req)) {
    return void res.status(403).json({ error: "Invalid or missing CSRF token" });
  }
  const schema = z.object({ email: z.string().email() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Please enter a valid email address" });
  try {
    const result = await sendLoginOtpEmail(parsed.data.email);

    if (result.blockedPrivileged) {
      return void res.status(403).json({
        ok: false,
        sent: false,
        error: "OTP login is not available for this account. Please use password sign-in.",
      });
    }

    if (result.deliveryStatus === "SENT_RESEND" || result.deliveryStatus === "SENT_SENDGRID") {
      return void res.json({
        ok: true,
        sent: true,
        provider: result.provider,
        deliveryStatus: result.deliveryStatus,
        emailMasked: result.emailMasked,
        message: `6-digit OTP sent to ${result.emailMasked}. Check your inbox and spam folder.`,
        expiresAt: new Date(result.expiresAt).toISOString(),
      });
    }

    if (result.deliveryStatus === "FAILED") {
      return void res.status(502).json({
        ok: false,
        sent: false,
        provider: result.provider,
        deliveryStatus: result.deliveryStatus,
        error: `Could not send OTP email (${result.errorDetail || "provider error"}). Check RESEND_API_KEY / SENDGRID_API_KEY and EMAIL_FROM in .env.`,
      });
    }

    // No email provider configured
    if (IS_PROD) {
      return void res.status(503).json({
        ok: false,
        sent: false,
        provider: "sandbox",
        deliveryStatus: "SIMULATED_LOCAL",
        error: "Email OTP provider is not configured on this server (set RESEND_API_KEY or SENDGRID_API_KEY). Use Log In, Sign Up, or Quick Start.",
      });
    }

    return void res.json({
      ok: true,
      sent: false,
      provider: "sandbox",
      deliveryStatus: "SIMULATED_LOCAL",
      emailMasked: result.emailMasked,
      message: "No email provider configured in .env — running in local sandbox mode. Use the demo OTP below or add RESEND_API_KEY / SENDGRID_API_KEY to send real emails.",
      demoOtp: result.otp,
      expiresAt: new Date(result.expiresAt).toISOString(),
    });
  } catch (err) {
    return handleError(res, err);
  }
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
    const demoSchema = evalProfileSchema.extend({
      name: z.string().trim().min(1).max(64).optional(),
    });
    const parsed = demoSchema.safeParse(
      req.body && Object.keys(req.body).length
        ? req.body
        : { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }
    );
    if (!parsed.success) {
      return void res.status(400).json({ error: "Invalid profile" });
    }
    const token = core.createUser(parsed.data);
    const sess = core.getSession(token)!;
    const displayName = parsed.data.name || "Guest";
    const updated = core.updateProfile(sess.user.id, { name: displayName });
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

app.get("/api/dishes/:id/alternatives", requireAuth, (req: AuthedReq, res) => {
  try {
    const limit = Number(req.query.limit ?? 3);
    res.json(core.getSafeAlternatives(req.user!, req.params.id, limit));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/cart/optimize", requireAuth, (req: AuthedReq, res) => {
  const schema = z.object({
    budget: z.number().positive().max(5000).optional(),
    cuisine: z.string().max(60).optional(),
    maxSpice: z.number().min(0).max(5).optional(),
    applyToCart: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) return void res.status(400).json({ error: "Invalid combo optimizer parameters" });
  try {
    res.json(core.optimizeMealCombo(req.user!, parsed.data));
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/eval/summary", requireAuth, (_req, res) => {
  const evalPath = resolve(process.cwd(), "eval-results.json");
  if (!existsSync(evalPath)) {
    return void res.status(404).json({ error: "Run npm run eval to generate eval-results.json" });
  }
  try {
    const data = JSON.parse(readFileSync(evalPath, "utf8"));
    res.json(data);
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/preview", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.previewOrder(req.user!));
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/comms/config", requireAuth, (_req, res) => {
  res.json(getPublicCommsConfig());
});

// ---------------- Google Maps Platform APIs (Geocoding, Places, Routes) ----------------

app.get("/api/maps/config", requireAuth, (_req, res) => {
  res.json(maps.getMapsClientConfig());
});

app.get("/api/maps/geocode", requireAuth, rateLimit(60), async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return void res.status(400).json({ ok: false, error: "Valid lat and lng query parameters are required." });
  }
  try {
    const out = await maps.reverseGeocodeCoords(lat, lng);
    res.status(out.configured ? (out.ok ? 200 : 400) : 503).json(out);
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/maps/search", requireAuth, rateLimit(60), async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  if (q.length < 2) {
    return void res.status(400).json({ ok: false, results: [], error: "Enter at least 2 characters to search." });
  }
  try {
    const out = await maps.searchGooglePlaces(q);
    res.status(out.configured ? (out.ok ? 200 : 400) : 503).json(out);
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/maps/route", requireAuth, rateLimit(60), async (req, res) => {
  const schema = z.object({
    originLat: z.number().min(-90).max(90),
    originLng: z.number().min(-180).max(180),
    destLat: z.number().min(-90).max(90),
    destLng: z.number().min(-180).max(180),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ ok: false, error: "Valid origin and destination GPS required." });
  try {
    const out = await maps.computeGoogleRoute(
      parsed.data.originLat,
      parsed.data.originLng,
      parsed.data.destLat,
      parsed.data.destLng
    );
    res.status(out.configured ? (out.ok ? 200 : 400) : 503).json(out);
  } catch (err) {
    handleError(res, err);
  }
});

// ---------------- Delivery Addresses CRUD ----------------

app.get("/api/addresses", requireAuth, (req: AuthedReq, res) => {
  res.json({ addresses: features.listAddresses(req.user!.id) });
});

app.post("/api/addresses", requireAuth, (req: AuthedReq, res) => {
  const parsed = addressSchema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid address fields" });
  }
  try {
    res.status(201).json({ address: features.createAddress(req.user!.id, parsed.data) });
  } catch (err) {
    handleError(res, err);
  }
});

app.put("/api/addresses/:id", requireAuth, (req: AuthedReq, res) => {
  const parsed = addressSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid address fields" });
  }
  try {
    res.json({ address: features.updateAddress(req.user!.id, req.params.id, parsed.data) });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete("/api/addresses/:id", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(features.deleteAddress(req.user!.id, req.params.id));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/addresses/:id/default", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json({ address: features.setDefaultAddress(req.user!.id, req.params.id) });
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders", requireAuth, (req: AuthedReq, res) => {
  const locSchema = z.object({
    fullAddress: z.string().min(3).max(300),
    houseNo: z.string().max(80).default(""),
    street: z.string().max(140).default(""),
    area: z.string().max(100).default(""),
    city: z.string().min(1).max(60),
    state: z.string().max(60).default("India"),
    postalCode: z.string().max(12).default(""),
    landmark: z.string().max(140).default(""),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().nonnegative().nullable().optional(),
    selectionMethod: z.enum(["GPS", "Manual", "Search"]).default("Manual"),
    confirmed: z.boolean(),
  });
  const schema = z.object({
    confirmationId: z.string().min(1),
    confirmedTotal: z.number().optional(),
    paymentMethod: z.enum(["UPI", "CARD", "COD", "WALLET"]).optional(),
    addressId: z.string().max(64).optional(),
    deliveryLocation: locSchema.optional(),
    requireConfirmedLocation: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid order request" });
  }
  try {
    res.status(201).json(
      core.placeOrder(
        req.user!,
        parsed.data.confirmationId,
        parsed.data.confirmedTotal,
        parsed.data.paymentMethod ?? "UPI",
        parsed.data.addressId,
        parsed.data.deliveryLocation,
        Boolean(parsed.data.requireConfirmedLocation)
      )
    );
  } catch (err) {
    handleError(res, err);
  }
});

// Live Location Tracking APIs
app.get("/api/orders/:id/location", requireAuth, (req: AuthedReq, res) => {
  try {
    const order = core.trackOrder(req.user!, req.params.id);
    const history = features.getOrderLocationHistory(order.orderId, 30);
    res.json({
      orderId: order.orderId,
      status: order.status,
      trackingActive: order.trackingActive,
      etaMin: order.etaMin,
      restLat: order.restLat,
      restLng: order.restLng,
      destLat: order.destLat,
      destLng: order.destLng,
      agentLat: order.agentLat,
      agentLng: order.agentLng,
      agent: order.agent,
      history,
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/:id/location", requireAuth, requireRole("delivery_agent", "admin"), (req: AuthedReq, res) => {
  const schema = z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().nonnegative().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Valid lat/lng required" });
  try {
    const pt = features.recordOrderLocationForUser(
      req.user!,
      req.params.id,
      parsed.data.lat,
      parsed.data.lng,
      parsed.data.accuracyM ?? null
    );
    res.status(201).json({ point: pt });
  } catch (err) {
    handleError(res, err);
  }
});

app.put("/api/orders/:id/stage", requireAuth, requireRole("delivery_agent", "admin"), (req: AuthedReq, res) => {
  const schema = z.object({ detailedStage: z.number().int().min(0).max(7) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "detailedStage must be 0 to 7 (use Delivery OTP for Delivered)" });
  try {
    const row = getDb().prepare("SELECT agent_id, cancelled, delivery_otp_verified FROM orders WHERE order_id = ?").get(req.params.id);
    if (!row) return void res.status(404).json({ error: "Order not found" });
    if (Boolean(row.cancelled) || Boolean(row.delivery_otp_verified)) {
      return void res.status(400).json({ error: "Order is already completed or cancelled." });
    }
    if (req.user!.role !== "admin") {
      const ag = features.getAgentById(row.agent_id ? String(row.agent_id) : null);
      if (!ag || ag.userId !== req.user!.id) {
        return void res.status(403).json({ error: "Only the assigned delivery agent can update this order's status." });
      }
    }
    getDb().prepare("UPDATE orders SET detailed_stage = ?, updated_at = ? WHERE order_id = ?").run(
      parsed.data.detailedStage,
      Date.now(),
      req.params.id
    );
    const updated = getDb().prepare("SELECT * FROM orders WHERE order_id = ?").get(req.params.id)!;
    res.json({ ok: true, orderId: String(updated.order_id), detailedStage: Number(updated.detailed_stage) });
  } catch (err) {
    handleError(res, err);
  }
});

// Customer <-> Delivery Agent In-App Messaging APIs
app.get("/api/orders/:id/messages", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json({ messages: features.listOrderMessages(req.user!, req.params.id) });
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/orders/:id/messages", requireAuth, rateLimit(40), (req: AuthedReq, res) => {
  const schema = z.object({ body: z.string().min(1).max(500) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Message text is required" });
  try {
    features.sendOrderMessage(req.user!, req.params.id, parsed.data.body);
    res.status(201).json({ messages: features.listOrderMessages(req.user!, req.params.id) });
  } catch (err) {
    handleError(res, err);
  }
});

// ---------------- Delivery Agent Portal APIs ----------------

app.get("/api/agent/orders", requireAuth, requireRole("delivery_agent", "admin"), (req: AuthedReq, res) => {
  res.json({ orders: features.searchAgentOrders(req.user!) });
});

// ---------------- Protected Admin / Developer Dashboard APIs ----------------

app.get("/api/admin/overview", requireAuth, requireRole("admin"), (_req, res) => {
  res.json({
    overview: features.getAdminOverview(),
    comms: getPublicCommsConfig(),
    security: core.getSecurityStats(),
  });
});

app.get("/api/admin/users", requireAuth, requireRole("admin"), (req, res) => {
  res.json({
    users: features.searchAdminUsers(String(req.query.q ?? ""), String(req.query.role ?? "")),
  });
});

app.get("/api/admin/orders", requireAuth, requireRole("admin"), (req, res) => {
  res.json({
    orders: features.searchAdminOrders(String(req.query.q ?? ""), String(req.query.status ?? "ALL")),
  });
});

app.put("/api/admin/orders/:id", requireAuth, requireRole("admin"), (req: AuthedReq, res) => {
  const schema = z.object({
    agentId: z.string().max(32).optional(),
    advanceStage: z.boolean().optional(),
    cancel: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Invalid order update" });
  try {
    res.json({ order: features.adminUpdateOrder(req.user!, req.params.id, parsed.data) });
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/admin/agents", requireAuth, requireRole("admin"), (_req, res) => {
  res.json({ agents: features.listAgents() });
});

app.get("/api/admin/tickets", requireAuth, requireRole("admin"), (req, res) => {
  res.json({
    tickets: features.searchAdminTickets(String(req.query.q ?? ""), String(req.query.status ?? "ALL")),
  });
});

app.put("/api/admin/tickets/:tokenId", requireAuth, requireRole("admin"), (req: AuthedReq, res) => {
  const schema = z.object({
    status: z.enum(["OPEN", "IN_REVIEW", "RESOLVED"]),
    adminReply: z.string().min(1).max(600),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "Provide valid status and reply" });
  try {
    res.json({ ticket: features.adminReplyTicket(req.user!, req.params.tokenId, parsed.data) });
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/admin/notifications", requireAuth, requireRole("admin"), (req, res) => {
  res.json({
    notifications: features.searchAdminNotifications(
      String(req.query.channel ?? "all"),
      String(req.query.status ?? "ALL"),
      String(req.query.q ?? "")
    ),
  });
});

app.get("/api/admin/audit", requireAuth, requireRole("admin"), (_req, res) => {
  res.json({ logs: features.listAuditLogs(80) });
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

app.post("/api/orders/:id/reorder", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.reorderPastOrder(req.user!, req.params.id));
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/analytics", requireAuth, (req: AuthedReq, res) => {
  try {
    res.json(core.getUserAnalytics(req.user!));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/mcp/config", requireAuth, rateLimit(20), (req: AuthedReq, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const p = req.user!.profile;
    const token = core.createUser({
      diet: p.diet,
      allergens: p.allergens,
      city: p.city,
      budget: p.budget,
      address: p.address,
    });
    const configuredBase = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
    let mcpUrl = "http://127.0.0.1:3000/mcp";
    if (configuredBase && /^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(configuredBase)) {
      mcpUrl = `${configuredBase}/mcp`;
    } else {
      const rawProto = String(req.protocol || "http").toLowerCase();
      const proto = rawProto === "https" ? "https" : "http";
      const rawHost = String(req.get("host") || "").trim();
      const host = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : `127.0.0.1:${PORT}`;
      mcpUrl = `${proto}://${host}/mcp`;
    }
    const cursorConfig = {
      mcpServers: {
        "twiggy-genie": {
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    };
    return void res.json({
      mcpUrl,
      token,
      cursorConfig,
      inspectorCmd: "npx @modelcontextprotocol/inspector",
      profile: { diet: p.diet, allergens: p.allergens, city: p.city, budget: p.budget },
    });
  } catch (err) {
    return handleError(res, err);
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
      const msgs = features.listOrderMessages(req.user!, orderId);
      // Only stream live coords on every tick while OUT_FOR_DELIVERY to avoid needless DOM repaints.
      const key =
        fresh.status === "OUT_FOR_DELIVERY"
          ? JSON.stringify({ s: fresh.status, a: fresh.agentLat, b: fresh.agentLng, e: fresh.etaMin, m: msgs.length })
          : JSON.stringify({ s: fresh.status, v: fresh.deliveryOtpVerified, c: fresh.cancelled, m: msgs.length });
      if (key !== lastPayload) {
        lastPayload = key;
        const payload = { ...fresh, liveMessages: msgs };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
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
  const timer = setInterval(push, 4000);
  // Keep SSE connection alive through reverse proxies (Render / Nginx)
  const heartbeat = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      cleanup();
    }
  }, 15_000);
  const cleanup = () => {
    clearInterval(timer);
    clearInterval(heartbeat);
  };
  req.on("close", cleanup);
  res.on("error", cleanup);
});

// ---------------- Genie Agent Streaming Chat (M4 + G1) ----------------

app.post("/api/chat/stream", requireAuth, rateLimit(30), async (req: AuthedReq, res) => {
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
    console.error("[Twiggy Chat Error]", err instanceof Error ? err.message : "Unknown error");
    res.write(`${JSON.stringify({ type: "token", text: "Sorry, something went wrong while processing your request. Please try again." })}\n`);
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

// WhatsApp Business Cloud API Webhook (Meta verification + delivery status callbacks)
app.get("/api/webhooks/whatsapp", (req, res) => {
  const mode = String(req.query["hub.mode"] ?? "");
  const token = String(req.query["hub.verify_token"] ?? "");
  const challenge = String(req.query["hub.challenge"] ?? "");
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() || "";
  if (!expected) {
    return void res.status(503).json({ error: "WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured" });
  }
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (mode === "subscribe" && a.length === b.length && timingSafeEqual(a, b)) {
    return void res.status(200).send(challenge);
  }
  return void res.status(403).send("Forbidden");
});

app.post("/api/webhooks/whatsapp", rateLimit(120), (req, res) => {
  const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
  let updated = 0;
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
      for (const st of statuses) {
        const msgId = String(st?.id ?? "");
        const status = String(st?.status ?? "");
        const errTitle = String(st?.errors?.[0]?.title ?? "");
        if (msgId && status) {
          updated += updateNotificationStatusByProviderRef(msgId, status, errTitle);
        }
      }
    }
  }
  res.status(200).json({ ok: true, updated });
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

app.post("/api/llm/test", requireAuth, rateLimit(20), async (req: AuthedReq, res) => {
  const config = resolveLlmConfig(req.user!.id);
  const result = await testLlmConnection(config);
  res.json(result);
});

// ---------------- Group Orders (Bonus) ----------------

app.post("/api/groups", requireAuth, rateLimit(20), (req: AuthedReq, res) => {
  try {
    res.status(201).json(core.createGroupOrder(req.user!));
  } catch (err) {
    handleError(res, err);
  }
});

app.get("/api/groups/:code", requireAuth, rateLimit(60), (req: AuthedReq, res) => {
  try {
    res.json(core.getGroupOrder(req.params.code));
  } catch (err) {
    handleError(res, err);
  }
});

app.post("/api/groups/:code/items", requireAuth, rateLimit(30), (req: AuthedReq, res) => {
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

if (!process.env.VERCEL) {
  const httpServer = app.listen(PORT, HOST, () => {
    const stats = core.getSecurityStats();
    console.log(
      `Twiggy Genie server ready at http://${HOST}:${PORT} (${stats.restCount} restaurants, ${stats.dishCount} dishes, ${stats.byKind.INJECTION_BLOCKED ?? 0} prompt injections quarantined)`
    );
  });
  const shutdown = (signal: string) => {
    console.log(`[Twiggy] Received ${signal}, shutting down gracefully...`);
    httpServer.close(() => {
      closeDbSafely();
      process.exit(0);
    });
    setTimeout(() => {
      closeDbSafely();
      process.exit(1);
    }, 5_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

export { app };
export default app;

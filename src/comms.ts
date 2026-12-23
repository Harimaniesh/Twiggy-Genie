import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "./db.js";
import { sanitizeUserPromptInput } from "./guardrails.js";

export type NotifyChannel = "sms" | "email" | "whatsapp";
export type PaymentMethod = "UPI" | "CARD" | "COD" | "WALLET";

export interface NotificationItem {
  id: string;
  channel: NotifyChannel;
  recipientMasked: string;
  subject: string;
  body: string;
  kind: string;
  orderId: string | null;
  createdAt: number;
  read: boolean;
}

export interface SupportTicket {
  tokenId: string;
  orderId: string | null;
  category: string;
  rating: number;
  message: string;
  status: "OPEN" | "IN_REVIEW" | "RESOLVED";
  createdAt: number;
}

export function maskPhone(phone: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 4) return "******0000";
  return `******${digits.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const [local, domain] = String(email || "").split("@");
  if (!local || !domain) return "***@***";
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

export function generateOtp6(): string {
  return String(randomInt(100000, 1000000));
}

export function hashOtp(otp: string, saltHex?: string): { hash: string; salt: string } {
  const salt = saltHex ?? randomBytes(16).toString("hex");
  const hash = createHash("sha256").update(`${salt}:${otp.trim()}`).digest("hex");
  return { hash, salt };
}

export function verifyOtpHash(otp: string, storedHash: string, storedSalt: string): boolean {
  if (!storedHash || !storedSalt) return false;
  const candidate = createHash("sha256").update(`${storedSalt}:${otp.trim()}`).digest("hex");
  const a = Buffer.from(candidate, "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function buildPaymentRef(method: PaymentMethod): string {
  const prefix = method === "UPI" ? "UPI" : method === "CARD" ? "CRD" : method === "WALLET" ? "WLT" : "COD";
  return `${prefix}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

/**
 * Dispatches notifications to the user's selected SMS, Email, and WhatsApp channels.
 * Stored per-user in SQLite for the sandbox notification inbox.
 * Production note: wire Twilio / SendGrid / WhatsApp Cloud API here via env keys.
 */
export function dispatchNotifications(input: {
  userId: string;
  email: string;
  phone: string;
  channels: NotifyChannel[];
  subject: string;
  body: string;
  kind: string;
  orderId?: string | null;
}): NotificationItem[] {
  const db = getDb();
  const list: NotifyChannel[] = input.channels?.length ? input.channels : ["sms", "email", "whatsapp"];
  const now = Date.now();
  const created: NotificationItem[] = [];

  for (const ch of list) {
    const id = randomUUID();
    const recipientMasked = ch === "email" ? maskEmail(input.email) : maskPhone(input.phone || "9876543210");
    db.prepare(
      `INSERT INTO notifications (id, user_id, channel, recipient_masked, subject, body, kind, order_id, created_at, read_flag)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(id, input.userId, ch, recipientMasked, input.subject, input.body, input.kind, input.orderId ?? null, now);
    created.push({
      id,
      channel: ch,
      recipientMasked,
      subject: input.subject,
      body: input.body,
      kind: input.kind,
      orderId: input.orderId ?? null,
      createdAt: now,
      read: false,
    });
  }
  return created;
}

export function listNotifications(userId: string, limit = 30): NotificationItem[] {
  return getDb()
    .prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
    .all(userId, limit)
    .map((r) => ({
      id: String(r.id),
      channel: r.channel as NotifyChannel,
      recipientMasked: String(r.recipient_masked),
      subject: String(r.subject),
      body: String(r.body),
      kind: String(r.kind),
      orderId: r.order_id ? String(r.order_id) : null,
      createdAt: Number(r.created_at),
      read: Boolean(r.read_flag),
    }));
}

export function markAllNotificationsRead(userId: string) {
  getDb().prepare("UPDATE notifications SET read_flag = 1 WHERE user_id = ?").run(userId);
}

/**
 * Generates a unique readable Support / Feedback Token (e.g. TWG-2026-A7F3).
 */
export function createSupportTicket(input: {
  userId: string;
  email: string;
  phone: string;
  channels: NotifyChannel[];
  orderId?: string | null;
  category: string;
  rating: number;
  message: string;
}): SupportTicket {
  const tokenId = `TWG-${new Date().getFullYear()}-${randomBytes(2).toString("hex").toUpperCase()}`;
  const cleanMsg = sanitizeUserPromptInput(input.message).slice(0, 600);
  const cleanCat = sanitizeUserPromptInput(input.category).slice(0, 60) || "Feedback";
  const safeRating = Math.min(5, Math.max(1, Math.round(input.rating || 5)));
  const now = Date.now();

  getDb()
    .prepare(
      `INSERT INTO support_tickets (token_id, user_id, order_id, category, rating, message, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)`
    )
    .run(tokenId, input.userId, input.orderId ?? null, cleanCat, safeRating, cleanMsg, now);

  dispatchNotifications({
    userId: input.userId,
    email: input.email,
    phone: input.phone,
    channels: input.channels,
    subject: `Support Token ${tokenId} Raised`,
    body: `We received your ${cleanCat} ticket (${tokenId})${input.orderId ? ` for order #${input.orderId.slice(0, 8)}` : ""}. Rating: ${safeRating}/5. Our team is reviewing it now.`,
    kind: "SUPPORT_TOKEN",
    orderId: input.orderId ?? null,
  });

  return {
    tokenId,
    orderId: input.orderId ?? null,
    category: cleanCat,
    rating: safeRating,
    message: cleanMsg,
    status: "OPEN",
    createdAt: now,
  };
}

export function listSupportTickets(userId: string): SupportTicket[] {
  return getDb()
    .prepare("SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 30")
    .all(userId)
    .map((r) => ({
      tokenId: String(r.token_id),
      orderId: r.order_id ? String(r.order_id) : null,
      category: String(r.category),
      rating: Number(r.rating),
      message: String(r.message),
      status: r.status as SupportTicket["status"],
      createdAt: Number(r.created_at),
    }));
}

export function issueLoginOtp(emailRaw: string): { otp: string; expiresAt: number } {
  const email = emailRaw.trim().toLowerCase();
  const otp = generateOtp6();
  const { hash, salt } = hashOtp(otp);
  const now = Date.now();
  const expiresAt = now + 5 * 60_000;
  getDb()
    .prepare(
      `INSERT INTO login_otps (email, otp_hash, otp_salt, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(email) DO UPDATE SET otp_hash = excluded.otp_hash, otp_salt = excluded.otp_salt,
         expires_at = excluded.expires_at, attempts = 0, created_at = excluded.created_at`
    )
    .run(email, hash, salt, expiresAt, now);
  return { otp, expiresAt };
}

export function consumeLoginOtp(emailRaw: string, otp: string): boolean {
  const db = getDb();
  const email = emailRaw.trim().toLowerCase();
  const row = db.prepare("SELECT * FROM login_otps WHERE email = ?").get(email);
  if (!row) return false;
  if (Number(row.expires_at) < Date.now() || Number(row.attempts) >= 5) {
    db.prepare("DELETE FROM login_otps WHERE email = ?").run(email);
    return false;
  }
  const ok = verifyOtpHash(otp, String(row.otp_hash), String(row.otp_salt));
  if (!ok) {
    db.prepare("UPDATE login_otps SET attempts = attempts + 1 WHERE email = ?").run(email);
    return false;
  }
  db.prepare("DELETE FROM login_otps WHERE email = ?").run(email);
  return true;
}

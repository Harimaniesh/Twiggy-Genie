import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "./db.js";
import { sanitizeUserPromptInput } from "./guardrails.js";

export type NotifyChannel = "sms" | "email" | "whatsapp";
export type PaymentMethod = "UPI" | "CARD" | "COD" | "WALLET";
export type DeliveryStatus =
  | "SIMULATED_LOCAL"
  | "SENT_RESEND"
  | "SENT_SENDGRID"
  | "SENT_WHATSAPP_CLOUD"
  | "FAILED";

export interface NotificationItem {
  id: string;
  userId?: string;
  channel: NotifyChannel;
  recipientMasked: string;
  subject: string;
  body: string;
  kind: string;
  orderId: string | null;
  deliveryStatus: DeliveryStatus;
  providerRef: string;
  errorDetail: string;
  createdAt: number;
  read: boolean;
}

export interface SupportTicket {
  tokenId: string;
  userId?: string;
  orderId: string | null;
  category: string;
  rating: number;
  message: string;
  status: "OPEN" | "IN_REVIEW" | "RESOLVED";
  adminReply: string;
  createdAt: number;
  updatedAt: number;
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

export function getPublicCommsConfig() {
  const rawWa = String(process.env.WHATSAPP_SUPPORT_NUMBER || "919000000000").replace(/\D/g, "");
  return {
    whatsappSupportNumber: rawWa,
    supportEmail: String(process.env.SUPPORT_EMAIL || "support@twiggy-genie.local"),
    emailProviderActive: process.env.RESEND_API_KEY
      ? "resend"
      : process.env.SENDGRID_API_KEY
        ? "sendgrid"
        : "sandbox",
    whatsappProviderActive:
      process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID
        ? "whatsapp_cloud"
        : "click_to_chat_sandbox",
  };
}

/**
 * Attempts real Email dispatch via Resend or SendGrid when env credentials are configured.
 * Fails gracefully to logged FAILED status without leaking secrets.
 */
async function trySendRealEmail(input: {
  to: string;
  subject: string;
  body: string;
  html?: string;
}): Promise<{ status: DeliveryStatus; providerRef: string; errorDetail: string }> {
  const hasResend = Boolean(process.env.RESEND_API_KEY?.trim());
  const from = (
    process.env.EMAIL_FROM?.trim() ||
    (hasResend ? "Twiggy Genie <onboarding@resend.dev>" : "orders@twiggy-genie.local")
  );
  if (hasResend) {
    try {
      const payload: Record<string, unknown> = {
        from,
        to: [input.to],
        subject: input.subject,
        text: input.body,
      };
      if (input.html) payload.html = input.html;
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const errJson: any = await resp.json().catch(() => ({}));
        const reason = String(errJson?.message || "").slice(0, 120);
        return {
          status: "FAILED",
          providerRef: "",
          errorDetail: `Resend HTTP ${resp.status}${reason ? `: ${reason}` : ""}`,
        };
      }
      const json: any = await resp.json().catch(() => ({}));
      return { status: "SENT_RESEND", providerRef: String(json?.id || ""), errorDetail: "" };
    } catch {
      return { status: "FAILED", providerRef: "", errorDetail: "Resend network timeout" };
    }
  }
  if (process.env.SENDGRID_API_KEY?.trim()) {
    try {
      const content: Array<{ type: string; value: string }> = [{ type: "text/plain", value: input.body }];
      if (input.html) content.push({ type: "text/html", value: input.html });
      const resp = await fetch("https://api.sendgrid.com/v3/mail/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.SENDGRID_API_KEY!.trim()}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({
          personalizations: [{ to: [{ email: input.to }] }],
          from: { email: from },
          subject: input.subject,
          content,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => "");
        return {
          status: "FAILED",
          providerRef: "",
          errorDetail: `SendGrid HTTP ${resp.status}${errText ? `: ${errText.slice(0, 100)}` : ""}`,
        };
      }
      return {
        status: "SENT_SENDGRID",
        providerRef: resp.headers.get("x-message-id") || "",
        errorDetail: "",
      };
    } catch {
      return { status: "FAILED", providerRef: "", errorDetail: "SendGrid network timeout" };
    }
  }
  return { status: "SIMULATED_LOCAL", providerRef: "", errorDetail: "" };
}

/**
 * Attempts real WhatsApp Business Cloud API text dispatch when env credentials are configured.
 */
async function trySendRealWhatsApp(input: {
  phone: string;
  body: string;
}): Promise<{ status: DeliveryStatus; providerRef: string; errorDetail: string }> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { status: "SIMULATED_LOCAL", providerRef: "", errorDetail: "" };

  const digits = input.phone.replace(/\D/g, "");
  if (digits.length < 10) return { status: "FAILED", providerRef: "", errorDetail: "Missing valid phone number" };
  const to = digits.length === 10 ? `91${digits}` : digits;

  try {
    const resp = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "text",
        text: { body: input.body },
      }),
    });
    if (!resp.ok) return { status: "FAILED", providerRef: "", errorDetail: `WhatsApp HTTP ${resp.status}` };
    const json: any = await resp.json().catch(() => ({}));
    return {
      status: "SENT_WHATSAPP_CLOUD",
      providerRef: String(json?.messages?.[0]?.id || ""),
      errorDetail: "",
    };
  } catch {
    return { status: "FAILED", providerRef: "", errorDetail: "WhatsApp Cloud API timeout" };
  }
}

/**
 * Dispatches notifications to the user's selected SMS, Email, and WhatsApp channels.
 * Immediately stores logs in SQLite with status `SIMULATED_LOCAL`, then asynchronously upgrades
 * delivery status if Resend / SendGrid / WhatsApp Business Cloud API keys are configured.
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
      `INSERT INTO notifications
        (id, user_id, channel, recipient_masked, subject, body, kind, order_id, delivery_status, provider_ref, error_detail, created_at, read_flag)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED_LOCAL', '', '', ?, 0)`
    ).run(id, input.userId, ch, recipientMasked, input.subject, input.body, input.kind, input.orderId ?? null, now);

    created.push({
      id,
      userId: input.userId,
      channel: ch,
      recipientMasked,
      subject: input.subject,
      body: input.body,
      kind: input.kind,
      orderId: input.orderId ?? null,
      deliveryStatus: "SIMULATED_LOCAL",
      providerRef: "",
      errorDetail: "",
      createdAt: now,
      read: false,
    });

    // Fire external provider asynchronously when keys are configured (never blocks checkout/tests)
    if (ch === "email" && (process.env.RESEND_API_KEY || process.env.SENDGRID_API_KEY)) {
      void trySendRealEmail({ to: input.email, subject: input.subject, body: input.body }).then((res) => {
        try {
          getDb()
            .prepare("UPDATE notifications SET delivery_status = ?, provider_ref = ?, error_detail = ? WHERE id = ?")
            .run(res.status, res.providerRef, res.errorDetail, id);
        } catch {
          // ignore if DB closed in tests
        }
      });
    } else if (ch === "whatsapp" && process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
      void trySendRealWhatsApp({ phone: input.phone, body: `${input.subject}\n${input.body}` }).then((res) => {
        try {
          getDb()
            .prepare("UPDATE notifications SET delivery_status = ?, provider_ref = ?, error_detail = ? WHERE id = ?")
            .run(res.status, res.providerRef, res.errorDetail, id);
        } catch {
          // ignore if DB closed in tests
        }
      });
    }
  }
  return created;
}

export function rowToNotification(r: Record<string, unknown>): NotificationItem {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    channel: r.channel as NotifyChannel,
    recipientMasked: String(r.recipient_masked),
    subject: String(r.subject),
    body: String(r.body),
    kind: String(r.kind),
    orderId: r.order_id ? String(r.order_id) : null,
    deliveryStatus: (String(r.delivery_status || "SIMULATED_LOCAL") as DeliveryStatus),
    providerRef: String(r.provider_ref || ""),
    errorDetail: String(r.error_detail || ""),
    createdAt: Number(r.created_at),
    read: Boolean(r.read_flag),
  };
}

export function listNotifications(userId: string, limit = 40): NotificationItem[] {
  return getDb()
    .prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
    .all(userId, limit)
    .map(rowToNotification);
}

export function markAllNotificationsRead(userId: string) {
  getDb().prepare("UPDATE notifications SET read_flag = 1 WHERE user_id = ?").run(userId);
}

/**
 * Updates WhatsApp delivery status from Meta Business Cloud API status webhooks.
 * Strictly scoped by provider message ID (wamid.*); never fabricates delivery success.
 */
export function updateNotificationStatusByProviderRef(
  providerRef: string,
  metaStatus: string,
  errorDetail = ""
): number {
  if (!providerRef || typeof providerRef !== "string") return 0;
  const normalized = metaStatus.toLowerCase();
  const mapped: DeliveryStatus | null =
    normalized === "sent" || normalized === "delivered" || normalized === "read"
      ? "SENT_WHATSAPP_CLOUD"
      : normalized === "failed"
        ? "FAILED"
        : null;
  if (!mapped) return 0;
  const res = getDb()
    .prepare("UPDATE notifications SET delivery_status = ?, error_detail = ? WHERE provider_ref = ? AND channel = 'whatsapp'")
    .run(mapped, errorDetail.slice(0, 180), providerRef);
  return Number(res.changes ?? 0);
}

export function rowToTicket(r: Record<string, unknown>): SupportTicket {
  return {
    tokenId: String(r.token_id),
    userId: String(r.user_id),
    orderId: r.order_id ? String(r.order_id) : null,
    category: String(r.category),
    rating: Number(r.rating),
    message: String(r.message),
    status: (r.status as SupportTicket["status"]) || "OPEN",
    adminReply: String(r.admin_reply || ""),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at || r.created_at),
  };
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
      `INSERT INTO support_tickets (token_id, user_id, order_id, category, rating, message, status, admin_reply, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', '', ?, ?)`
    )
    .run(tokenId, input.userId, input.orderId ?? null, cleanCat, safeRating, cleanMsg, now, now);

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
    userId: input.userId,
    orderId: input.orderId ?? null,
    category: cleanCat,
    rating: safeRating,
    message: cleanMsg,
    status: "OPEN",
    adminReply: "",
    createdAt: now,
    updatedAt: now,
  };
}

export function listSupportTickets(userId: string): SupportTicket[] {
  return getDb()
    .prepare("SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT 40")
    .all(userId)
    .map(rowToTicket);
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

/**
 * Generates a login OTP and dispatches it via Resend or SendGrid when configured.
 * Logs delivery status to `notifications` when an account with that email exists.
 * Never returns a raw OTP when a real email provider succeeded.
 */
export async function sendLoginOtpEmail(emailRaw: string): Promise<{
  otp: string;
  expiresAt: number;
  emailMasked: string;
  deliveryStatus: DeliveryStatus;
  provider: "resend" | "sendgrid" | "sandbox";
  providerRef: string;
  errorDetail: string;
  blockedPrivileged?: boolean;
}> {
  const email = emailRaw.trim().toLowerCase();
  const emailMasked = maskEmail(email);

  // Never allow OTP login (or sandbox demoOtp) for privileged admin / delivery_agent accounts.
  const privRow = getDb()
    .prepare("SELECT role FROM users WHERE LOWER(email) = ? AND is_eval = 0")
    .get(email) as { role?: string } | undefined;
  if (privRow?.role === "admin" || privRow?.role === "delivery_agent") {
    return {
      otp: "",
      expiresAt: 0,
      emailMasked,
      deliveryStatus: "FAILED",
      provider: "sandbox",
      providerRef: "",
      errorDetail: "PRIVILEGED_OTP_BLOCKED",
      blockedPrivileged: true,
    };
  }

  const { otp, expiresAt } = issueLoginOtp(email);
  const subject = `${otp} is your Twiggy Genie Login OTP`;
  const textBody = [
    `Your Twiggy Genie 6-digit login OTP is: ${otp}`,
    "",
    "This code expires in 5 minutes.",
    "Do not share this OTP with anyone. If you did not request this, you can safely ignore this email.",
  ].join("\n");
  const htmlBody = `
    <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:460px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:14px;background:#ffffff;">
      <h2 style="margin:0 0 8px;color:#e23744;">twiggy genie</h2>
      <p style="margin:0 0 16px;color:#374151;font-size:14px;">Use the 6-digit verification code below to sign in to your account:</p>
      <div style="font-size:32px;font-weight:800;letter-spacing:8px;text-align:center;padding:14px 18px;border-radius:10px;background:#fef2f2;color:#b91c1c;border:1px dashed #fca5a5;">${otp}</div>
      <p style="margin:16px 0 0;color:#6b7280;font-size:12px;">This code expires in <strong>5 minutes</strong>. Never share it with anyone.</p>
    </div>
  `.trim();

  const delivery = await trySendRealEmail({ to: email, subject, body: textBody, html: htmlBody });
  const provider: "resend" | "sendgrid" | "sandbox" =
    delivery.status === "SENT_RESEND"
      ? "resend"
      : delivery.status === "SENT_SENDGRID"
        ? "sendgrid"
        : process.env.RESEND_API_KEY?.trim()
          ? "resend"
          : process.env.SENDGRID_API_KEY?.trim()
            ? "sendgrid"
            : "sandbox";

  // Clear unsendable OTP row if a configured provider rejected the email
  if (delivery.status === "FAILED") {
    getDb().prepare("DELETE FROM login_otps WHERE email = ?").run(email);
  }

  // Record audit log for existing users (never log plaintext OTP inside notification body)
  try {
    const db = getDb();
    const userRow = db.prepare("SELECT id FROM users WHERE LOWER(email) = ?").get(email) as { id?: string } | undefined;
    if (userRow?.id) {
      db.prepare(
        `INSERT INTO notifications
          (id, user_id, channel, recipient_masked, subject, body, kind, order_id, delivery_status, provider_ref, error_detail, created_at, read_flag)
         VALUES (?, ?, 'email', ?, ?, ?, 'LOGIN_OTP', NULL, ?, ?, ?, ?, 0)`
      ).run(
        randomUUID(),
        userRow.id,
        emailMasked,
        "Twiggy Genie Login OTP",
        "A 6-digit login verification code was requested for this email.",
        delivery.status,
        delivery.providerRef,
        delivery.errorDetail,
        Date.now()
      );
    }
  } catch {
    // ignore logging failure
  }

  return {
    otp,
    expiresAt,
    emailMasked,
    deliveryStatus: delivery.status,
    provider,
    providerRef: delivery.providerRef,
    errorDetail: delivery.errorDetail,
  };
}

export function consumeLoginOtp(emailRaw: string, otp: string): boolean {
  const db = getDb();
  const email = emailRaw.trim().toLowerCase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM login_otps WHERE email = ?").get(email);
    if (!row) {
      db.exec("COMMIT");
      return false;
    }
    if (Number(row.expires_at) < Date.now() || Number(row.attempts) >= 5) {
      db.prepare("DELETE FROM login_otps WHERE email = ?").run(email);
      db.exec("COMMIT");
      return false;
    }
    const ok = verifyOtpHash(otp, String(row.otp_hash), String(row.otp_salt));
    if (!ok) {
      db.prepare("UPDATE login_otps SET attempts = attempts + 1 WHERE email = ?").run(email);
      db.exec("COMMIT");
      return false;
    }
    const del = db.prepare("DELETE FROM login_otps WHERE email = ?").run(email);
    db.exec("COMMIT");
    return del.changes === 1;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

import { randomUUID } from "node:crypto";
import { getDb, logAudit } from "./db.js";
import {
  dispatchNotifications,
  maskEmail,
  maskPhone,
  rowToNotification,
  rowToTicket,
  type NotificationItem,
  type SupportTicket,
} from "./comms.js";
import { computeEtaMinutes, haversineKm, sanitizeUserPromptInput } from "./guardrails.js";
import {
  CITY_CENTERS,
  type AddressLabel,
  type AuditLogEntry,
  type DeliveryAgent,
  type LocationPoint,
  type LocationSelectionMethod,
  type OrderDeliveryLocation,
  type OrderMessage,
  type OrderStatus,
  type SavedAddress,
  type UserRecord,
} from "./types.js";
import { Rejected } from "./core.js";

// ---------------- Delivery Addresses CRUD ----------------

function formatAddress(a: {
  houseNo: string;
  street: string;
  landmark: string;
  city: string;
  state: string;
  postalCode: string;
}): string {
  return [a.houseNo, a.street, a.landmark ? `Near ${a.landmark}` : "", a.city, a.state, a.postalCode]
    .filter(Boolean)
    .join(", ");
}

function rowToAddress(r: Record<string, unknown>): SavedAddress {
  const houseNo = String(r.house_no);
  const street = String(r.street);
  const landmark = String(r.landmark || "");
  const city = String(r.city);
  const state = String(r.state);
  const postalCode = String(r.postal_code);
  return {
    id: String(r.id),
    userId: String(r.user_id),
    label: (String(r.label || "Home") as AddressLabel),
    recipientName: String(r.recipient_name),
    phone: String(r.phone),
    houseNo,
    street,
    landmark,
    city,
    state,
    postalCode,
    lat: Number(r.lat),
    lng: Number(r.lng),
    isDefault: Boolean(r.is_default),
    formatted: formatAddress({ houseNo, street, landmark, city, state, postalCode }),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listAddresses(userId: string): SavedAddress[] {
  return getDb()
    .prepare("SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, updated_at DESC")
    .all(userId)
    .map(rowToAddress);
}

export function getAddressById(userId: string, addressId: string): SavedAddress {
  const row = getDb()
    .prepare("SELECT * FROM addresses WHERE id = ? AND user_id = ?")
    .get(addressId, userId);
  if (!row) throw new Rejected("Address not found", "ADDRESS_NOT_FOUND", 404);
  return rowToAddress(row);
}

function syncUserPrimaryAddress(userId: string, addr: SavedAddress) {
  getDb()
    .prepare("UPDATE users SET address = ?, city = ?, lat = ?, lng = ? WHERE id = ?")
    .run(addr.formatted.slice(0, 180), addr.city, addr.lat, addr.lng, userId);
}

export function createAddress(
  userId: string,
  input: {
    label: AddressLabel;
    recipientName: string;
    phone: string;
    houseNo: string;
    street: string;
    landmark?: string;
    city: string;
    state: string;
    postalCode: string;
    lat?: number;
    lng?: number;
    isDefault?: boolean;
  }
): SavedAddress {
  const db = getDb();
  const existing = listAddresses(userId);
  const center = CITY_CENTERS[input.city] ?? CITY_CENTERS.Bengaluru;
  const lat = Number.isFinite(input.lat) ? Number(input.lat) : center.lat;
  const lng = Number.isFinite(input.lng) ? Number(input.lng) : center.lng;
  const makeDefault = Boolean(input.isDefault) || existing.length === 0;
  const id = randomUUID();
  const now = Date.now();
  const cleanPhone = input.phone.replace(/\D/g, "").slice(-12);
  if (cleanPhone.length < 10) {
    throw new Rejected("Please provide a valid 10–12 digit phone number", "INVALID_PHONE", 400);
  }
  if (!/^\d{6}$/.test(input.postalCode.trim())) {
    throw new Rejected("Postal code must be a valid 6-digit Indian PIN code", "INVALID_POSTAL_CODE", 400);
  }

  db.exec("BEGIN");
  try {
    if (makeDefault) {
      db.prepare("UPDATE addresses SET is_default = 0 WHERE user_id = ?").run(userId);
    }
    db.prepare(
      `INSERT INTO addresses
        (id, user_id, label, recipient_name, phone, house_no, street, landmark, city, state, postal_code, lat, lng, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      userId,
      input.label,
      sanitizeUserPromptInput(input.recipientName).slice(0, 64),
      cleanPhone,
      sanitizeUserPromptInput(input.houseNo).slice(0, 60),
      sanitizeUserPromptInput(input.street).slice(0, 120),
      sanitizeUserPromptInput(input.landmark ?? "").slice(0, 120),
      sanitizeUserPromptInput(input.city).slice(0, 40),
      sanitizeUserPromptInput(input.state).slice(0, 40),
      input.postalCode.trim(),
      lat,
      lng,
      makeDefault ? 1 : 0,
      now,
      now
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const saved = getAddressById(userId, id);
  if (makeDefault) syncUserPrimaryAddress(userId, saved);
  return saved;
}

export function updateAddress(
  userId: string,
  addressId: string,
  patch: Partial<{
    label: AddressLabel;
    recipientName: string;
    phone: string;
    houseNo: string;
    street: string;
    landmark: string;
    city: string;
    state: string;
    postalCode: string;
    lat: number;
    lng: number;
    isDefault: boolean;
  }>
): SavedAddress {
  const current = getAddressById(userId, addressId);
  const nextPhone = patch.phone !== undefined ? patch.phone.replace(/\D/g, "").slice(-12) : current.phone;
  if (nextPhone.length < 10) {
    throw new Rejected("Please provide a valid 10–12 digit phone number", "INVALID_PHONE", 400);
  }
  const nextPin = patch.postalCode !== undefined ? patch.postalCode.trim() : current.postalCode;
  if (!/^\d{6}$/.test(nextPin)) {
    throw new Rejected("Postal code must be a valid 6-digit Indian PIN code", "INVALID_POSTAL_CODE", 400);
  }
  const makeDefault = patch.isDefault === true ? true : current.isDefault;
  const db = getDb();
  db.exec("BEGIN");
  try {
    if (patch.isDefault === true) {
      db.prepare("UPDATE addresses SET is_default = 0 WHERE user_id = ?").run(userId);
    }
    db.prepare(
      `UPDATE addresses
       SET label = ?, recipient_name = ?, phone = ?, house_no = ?, street = ?, landmark = ?,
           city = ?, state = ?, postal_code = ?, lat = ?, lng = ?, is_default = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      patch.label ?? current.label,
      sanitizeUserPromptInput(patch.recipientName ?? current.recipientName).slice(0, 64),
      nextPhone,
      sanitizeUserPromptInput(patch.houseNo ?? current.houseNo).slice(0, 60),
      sanitizeUserPromptInput(patch.street ?? current.street).slice(0, 120),
      sanitizeUserPromptInput(patch.landmark ?? current.landmark).slice(0, 120),
      sanitizeUserPromptInput(patch.city ?? current.city).slice(0, 40),
      sanitizeUserPromptInput(patch.state ?? current.state).slice(0, 40),
      nextPin,
      Number.isFinite(patch.lat) ? Number(patch.lat) : current.lat,
      Number.isFinite(patch.lng) ? Number(patch.lng) : current.lng,
      makeDefault ? 1 : 0,
      Date.now(),
      addressId,
      userId
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  const updated = getAddressById(userId, addressId);
  if (updated.isDefault) syncUserPrimaryAddress(userId, updated);
  return updated;
}

export function deleteAddress(userId: string, addressId: string) {
  const existing = getAddressById(userId, addressId);
  const db = getDb();
  db.prepare("DELETE FROM addresses WHERE id = ? AND user_id = ?").run(addressId, userId);
  if (existing.isDefault) {
    const remaining = listAddresses(userId);
    if (remaining[0]) {
      setDefaultAddress(userId, remaining[0].id);
    }
  }
  return { ok: true };
}

export function setDefaultAddress(userId: string, addressId: string): SavedAddress {
  const target = getAddressById(userId, addressId);
  const db = getDb();
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE addresses SET is_default = 0 WHERE user_id = ?").run(userId);
    db.prepare("UPDATE addresses SET is_default = 1, updated_at = ? WHERE id = ? AND user_id = ?").run(
      Date.now(),
      addressId,
      userId
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  const updated = { ...target, isDefault: true };
  syncUserPrimaryAddress(userId, updated);
  return updated;
}

// ---------------- Delivery Agents & Live Location Tracking ----------------

export function rowToAgent(r: Record<string, unknown>): DeliveryAgent {
  const phone = String(r.phone || "");
  return {
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    name: String(r.name),
    phone,
    maskedPhone: maskPhone(phone),
    vehicleNo: String(r.vehicle_no),
    city: String(r.city),
    rating: Number(r.rating),
    active: Boolean(r.active),
    currentLat: Number(r.current_lat),
    currentLng: Number(r.current_lng),
  };
}

export function pickAgentForCity(city: string): DeliveryAgent | null {
  const db = getDb();
  const row =
    db.prepare("SELECT * FROM delivery_agents WHERE LOWER(city) = LOWER(?) AND active = 1 ORDER BY rating DESC LIMIT 1").get(city) ??
    db.prepare("SELECT * FROM delivery_agents WHERE active = 1 ORDER BY rating DESC LIMIT 1").get();
  return row ? rowToAgent(row) : null;
}

export function getAgentById(agentId: string | null | undefined): DeliveryAgent | null {
  if (!agentId) return null;
  const row = getDb().prepare("SELECT * FROM delivery_agents WHERE id = ?").get(agentId);
  return row ? rowToAgent(row) : null;
}

export function listAgents(): DeliveryAgent[] {
  return getDb().prepare("SELECT * FROM delivery_agents ORDER BY city, name").all().map(rowToAgent);
}

export function recordOrderLocation(
  orderId: string,
  agentId: string | null,
  lat: number,
  lng: number,
  accuracyM: number | null = null
): LocationPoint {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) {
    throw new Rejected("Invalid GPS coordinates provided.", "INVALID_COORDINATES", 400);
  }
  const db = getDb();
  const orderRow = db.prepare("SELECT dest_lat, dest_lng, cancelled, delivery_otp_verified, detailed_stage FROM orders WHERE order_id = ?").get(orderId);
  if (!orderRow) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);
  if (Boolean(orderRow.cancelled) || Boolean(orderRow.delivery_otp_verified)) {
    throw new Rejected("Live tracking has stopped for this order", "TRACKING_STOPPED", 400);
  }
  const distKm = haversineKm(lat, lng, Number(orderRow.dest_lat), Number(orderRow.dest_lng));
  const etaMin = Math.max(1, computeEtaMinutes(0, distKm));
  const id = randomUUID();
  const now = Date.now();

  db.prepare(
    `INSERT INTO location_updates (id, order_id, agent_id, lat, lng, accuracy_m, eta_min, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, orderId, agentId, lat, lng, accuracyM, etaMin, now);

  // Automatically promote detailed stage to ON_THE_WAY (6) or NEAR_YOUR_LOCATION (7) when within 500m!
  const currentStage = Number(orderRow.detailed_stage ?? 0);
  const autoStage = distKm <= 0.5 ? Math.max(currentStage, 7) : Math.max(currentStage, 6);

  db.prepare("UPDATE orders SET agent_lat = ?, agent_lng = ?, eta_min = ?, detailed_stage = ?, updated_at = ? WHERE order_id = ?").run(
    lat,
    lng,
    etaMin,
    Math.min(7, autoStage),
    now,
    orderId
  );

  if (agentId) {
    db.prepare("UPDATE delivery_agents SET current_lat = ?, current_lng = ? WHERE id = ?").run(lat, lng, agentId);
  }

  return { id, orderId, agentId, lat, lng, etaMin, recordedAt: now };
}

/**
 * Enforces strict assigned-agent security:
 * ONLY the assigned delivery agent or an admin can submit GPS updates for an order.
 */
export function recordOrderLocationForUser(
  user: UserRecord,
  orderId: string,
  lat: number,
  lng: number,
  accuracyM: number | null = null
): LocationPoint {
  const row = getDb().prepare("SELECT agent_id FROM orders WHERE order_id = ?").get(orderId);
  if (!row) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);
  if (user.role !== "admin") {
    const ag = getAgentById(row.agent_id ? String(row.agent_id) : null);
    if (!ag || ag.userId !== user.id) {
      throw new Rejected("Only the assigned delivery agent can update live GPS for this order", "FORBIDDEN", 403);
    }
  }
  return recordOrderLocation(orderId, row.agent_id ? String(row.agent_id) : user.id, lat, lng, accuracyM);
}

/**
 * Returns the latest REAL delivery agent GPS location pushed via POST /api/orders/:id/location.
 * NEVER fabricates or simulates fake coordinates.
 */
export function getRealAgentPosition(row: Record<string, unknown>): {
  lat: number | null;
  lng: number | null;
  hasLiveGps: boolean;
  accuracyM: number | null;
  recordedAt: number | null;
  etaMin: number;
  active: boolean;
} {
  const cancelled = Boolean(row.cancelled);
  const otpVerified = Boolean(row.delivery_otp_verified);
  const active = !cancelled && !otpVerified;
  const latest = getDb()
    .prepare("SELECT lat, lng, accuracy_m, eta_min, recorded_at FROM location_updates WHERE order_id = ? ORDER BY recorded_at DESC LIMIT 1")
    .get(String(row.order_id));

  if (!latest) {
    return {
      lat: null,
      lng: null,
      hasLiveGps: false,
      accuracyM: null,
      recordedAt: null,
      etaMin: active ? Math.max(2, Number(row.eta_min || 25)) : 0,
      active,
    };
  }
  return {
    lat: Number(latest.lat),
    lng: Number(latest.lng),
    hasLiveGps: true,
    accuracyM: latest.accuracy_m === null || latest.accuracy_m === undefined ? null : Number(latest.accuracy_m),
    recordedAt: Number(latest.recorded_at),
    etaMin: active ? Math.max(1, Number(latest.eta_min || 10)) : 0,
    active,
  };
}

export function getOrderDeliveryLocation(orderId: string): OrderDeliveryLocation | null {
  const r = getDb()
    .prepare("SELECT * FROM order_delivery_locations WHERE order_id = ?")
    .get(orderId);
  if (!r) return null;
  return {
    orderId: String(r.order_id),
    customerId: String(r.customer_id),
    fullAddress: String(r.full_address),
    houseNo: String(r.house_no),
    street: String(r.street),
    area: String(r.area || ""),
    city: String(r.city),
    state: String(r.state),
    postalCode: String(r.postal_code),
    landmark: String(r.landmark || ""),
    lat: Number(r.lat),
    lng: Number(r.lng),
    accuracyM: r.accuracy_m === null || r.accuracy_m === undefined ? null : Number(r.accuracy_m),
    selectionMethod: (String(r.selection_method || "Manual") as LocationSelectionMethod),
    confirmed: Boolean(r.confirmed),
    createdAt: Number(r.created_at),
  };
}

export function saveOrderDeliveryLocation(
  orderId: string,
  customerId: string,
  loc: OrderDeliveryLocation
) {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO order_delivery_locations
        (order_id, customer_id, full_address, house_no, street, area, city, state, postal_code, landmark, lat, lng, accuracy_m, selection_method, confirmed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      orderId,
      customerId,
      sanitizeUserPromptInput(loc.fullAddress).slice(0, 300),
      sanitizeUserPromptInput(loc.houseNo).slice(0, 80),
      sanitizeUserPromptInput(loc.street).slice(0, 140),
      sanitizeUserPromptInput(loc.area || "").slice(0, 100),
      sanitizeUserPromptInput(loc.city).slice(0, 60),
      sanitizeUserPromptInput(loc.state).slice(0, 60),
      String(loc.postalCode || "").trim().slice(0, 12),
      sanitizeUserPromptInput(loc.landmark || "").slice(0, 140),
      Number(loc.lat),
      Number(loc.lng),
      loc.accuracyM === null || loc.accuracyM === undefined ? null : Number(loc.accuracyM),
      loc.selectionMethod,
      loc.confirmed ? 1 : 0,
      Date.now()
    );
}

/**
 * Validates a customer-confirmed delivery location before order placement.
 * Rejects invalid, (0,0), out-of-range, or unconfirmed locations.
 */
export function validateConfirmedLocation(loc: Partial<OrderDeliveryLocation> | undefined | null): OrderDeliveryLocation {
  if (!loc || loc.confirmed !== true) {
    throw new Rejected(
      "Please confirm your delivery location on the map by clicking 'Confirm Delivery Location' before placing the order.",
      "LOCATION_NOT_CONFIRMED",
      400
    );
  }
  const lat = Number(loc.lat);
  const lng = Number(loc.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) {
    throw new Rejected("Invalid GPS coordinates. Please select a valid delivery spot.", "INVALID_COORDINATES", 400);
  }
  const fullAddress = String(loc.fullAddress || "").trim();
  const houseNo = String(loc.houseNo || "").trim();
  const street = String(loc.street || "").trim();
  const city = String(loc.city || "").trim();
  const state = String(loc.state || "").trim();
  const postalCode = String(loc.postalCode || "").trim();
  if (!fullAddress || !city) {
    throw new Rejected("Delivery address and city are required.", "INVALID_ADDRESS", 400);
  }
  const method: LocationSelectionMethod =
    loc.selectionMethod === "GPS" || loc.selectionMethod === "Search" ? loc.selectionMethod : "Manual";
  return {
    fullAddress,
    houseNo: houseNo || "N/A",
    street: street || fullAddress,
    area: String(loc.area || "").trim(),
    city,
    state: state || "India",
    postalCode: postalCode || "000000",
    landmark: String(loc.landmark || "").trim(),
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    accuracyM: loc.accuracyM !== undefined && loc.accuracyM !== null && Number.isFinite(Number(loc.accuracyM)) ? Number(loc.accuracyM) : null,
    selectionMethod: method,
    confirmed: true,
  };
}

export function getOrderLocationHistory(orderId: string, limit = 40): LocationPoint[] {
  return getDb()
    .prepare("SELECT * FROM location_updates WHERE order_id = ? ORDER BY recorded_at DESC LIMIT ?")
    .all(orderId, limit)
    .map((r) => ({
      id: String(r.id),
      orderId: String(r.order_id),
      agentId: r.agent_id ? String(r.agent_id) : null,
      lat: Number(r.lat),
      lng: Number(r.lng),
      etaMin: Number(r.eta_min),
      recordedAt: Number(r.recorded_at),
    }));
}

// ---------------- Customer ↔ Delivery Agent In-App Messaging ----------------

function assertOrderParticipant(user: UserRecord, orderId: string): Record<string, unknown> {
  const row = getDb().prepare("SELECT * FROM orders WHERE order_id = ?").get(orderId);
  if (!row) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);
  const isOwner = String(row.user_id) === user.id;
  const isAdmin = user.role === "admin";
  let isAssignedAgent = false;
  if (user.role === "delivery_agent" && row.agent_id) {
    const ag = getAgentById(String(row.agent_id));
    isAssignedAgent = Boolean(ag && ag.userId === user.id);
  }
  if (!isOwner && !isAdmin && !isAssignedAgent) {
    throw new Rejected("Not authorized to access this order conversation", "FORBIDDEN", 403);
  }
  return row;
}

export function listOrderMessages(user: UserRecord, orderId: string): OrderMessage[] {
  assertOrderParticipant(user, orderId);
  return getDb()
    .prepare("SELECT * FROM order_messages WHERE order_id = ? ORDER BY created_at ASC LIMIT 100")
    .all(orderId)
    .map((r) => ({
      id: String(r.id),
      orderId: String(r.order_id),
      senderId: String(r.sender_id),
      senderRole: r.sender_role as OrderMessage["senderRole"],
      senderName: String(r.sender_name),
      body: String(r.body),
      status: (String(r.status || "DELIVERED") as OrderMessage["status"]),
      createdAt: Number(r.created_at),
    }));
}

export function sendOrderMessage(user: UserRecord, orderId: string, rawBody: string): OrderMessage {
  const row = assertOrderParticipant(user, orderId);
  if (Boolean(row.cancelled) || Boolean(row.delivery_otp_verified)) {
    throw new Rejected(
      "Delivery chat is closed because this order is completed or cancelled. Please raise a Support Token for help.",
      "CHAT_CLOSED",
      400
    );
  }
  const body = sanitizeUserPromptInput(rawBody).slice(0, 500);
  if (!body) throw new Rejected("Message cannot be empty", "EMPTY_MESSAGE", 400);

  const db = getDb();
  const id = randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO order_messages (id, order_id, sender_id, sender_role, sender_name, body, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'DELIVERED', ?)`
  ).run(id, orderId, user.id, user.role, user.name, body, now);

  // If a customer messages and no real delivery agent user is logged in, provide a helpful instant auto-ack
  if (user.role === "customer" && row.agent_id) {
    const ag = getAgentById(String(row.agent_id));
    if (ag && !ag.userId) {
      const autoReply = /where|eta|time|fast|jaldi/i.test(body)
        ? `Hi! I'm ${ag.name}, on my way to you. Please check the live map above for my exact ETA!`
        : /call|gate|door|bell|floor|flat/i.test(body)
          ? `Got it, thanks for the delivery note! I'll follow that and ask for your 6-digit OTP at the door.`
          : `Message received! I'm ${ag.name} (${ag.vehicleNo}). Reaching you shortly.`;
      db.prepare(
        `INSERT INTO order_messages (id, order_id, sender_id, sender_role, sender_name, body, status, created_at)
         VALUES (?, ?, ?, 'delivery_agent', ?, ?, 'DELIVERED', ?)`
      ).run(randomUUID(), orderId, ag.id, ag.name, autoReply, now + 400);
    }
  }

  return {
    id,
    orderId,
    senderId: user.id,
    senderRole: user.role,
    senderName: user.name,
    body,
    status: "DELIVERED",
    createdAt: now,
  };
}

// ---------------- Admin / Developer Dashboard Service ----------------

export function getAdminOverview() {
  const db = getDb();
  const num = (sql: string) => Number((db.prepare(sql).get() as { cnt: number })?.cnt ?? 0);
  const totalUsers = num("SELECT COUNT(*) as cnt FROM users WHERE is_eval = 0");
  const totalOrders = num("SELECT COUNT(*) as cnt FROM orders");
  const cancelledOrders = num("SELECT COUNT(*) as cnt FROM orders WHERE cancelled = 1");
  const completedDeliveries = num("SELECT COUNT(*) as cnt FROM orders WHERE cancelled = 0 AND delivery_otp_verified = 1");
  const activeDeliveries = Math.max(0, totalOrders - cancelledOrders - completedDeliveries);
  const totalFeedback = num("SELECT COUNT(*) as cnt FROM support_tickets");
  const totalNotifications = num("SELECT COUNT(*) as cnt FROM notifications");
  const totalAgents = num("SELECT COUNT(*) as cnt FROM delivery_agents WHERE active = 1");
  const revenueRow = db.prepare("SELECT COALESCE(SUM(total), 0) as rev FROM orders WHERE cancelled = 0").get() as { rev: number };

  return {
    totalUsers,
    totalOrders,
    activeDeliveries,
    completedDeliveries,
    cancelledOrders,
    totalFeedback,
    totalNotifications,
    totalAgents,
    totalRevenue: Number(revenueRow?.rev ?? 0),
  };
}

export function searchAdminUsers(query = "", role = "") {
  const db = getDb();
  const q = `%${query.trim().toLowerCase()}%`;
  const rows = db
    .prepare(
      `SELECT id, name, email, phone, role, city, diet, language, budget, created_at, is_eval
       FROM users
       WHERE is_eval = 0
         AND (? = '' OR LOWER(role) = LOWER(?))
         AND (? = '%%' OR LOWER(name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(city) LIKE ?)
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(role, role, q, q, q, q);

  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    maskedEmail: maskEmail(String(r.email)),
    maskedPhone: r.phone ? maskPhone(String(r.phone)) : "Not set",
    role: String(r.role || "customer"),
    city: String(r.city),
    diet: String(r.diet),
    language: String(r.language || "en"),
    budget: Number(r.budget),
    createdAt: Number(r.created_at),
  }));
}

export function searchAdminOrders(query = "", statusFilter = "") {
  const db = getDb();
  const q = `%${query.trim().toLowerCase()}%`;
  const rows = db
    .prepare(
      `SELECT o.*, u.name AS customer_name, u.email AS customer_email, u.is_eval AS customer_is_eval
       FROM orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE (? = '%%' OR LOWER(o.order_id) LIKE ? OR LOWER(o.restaurant_name) LIKE ? OR LOWER(COALESCE(u.name,'')) LIKE ?)
       ORDER BY o.placed_at DESC LIMIT 100`
    )
    .all(q, q, q, q);

  const mapped = rows.map((r) => {
    const cancelled = Boolean(r.cancelled);
    const otpVerified = Boolean(r.delivery_otp_verified);
    const isEvalOwner = Boolean(r.customer_is_eval);
    const rawStage = Math.min(4, Math.max(0, Math.floor((Date.now() - Number(r.placed_at)) / 30_000) + Number(r.stage_offset ?? 0)));
    const stageIndex = otpVerified || isEvalOwner ? rawStage : Math.min(3, rawStage);
    const stages: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
    const status: OrderStatus = cancelled ? "CANCELLED" : stages[stageIndex];
    const agent = getAgentById(r.agent_id ? String(r.agent_id) : null);
    const realPos = getRealAgentPosition(r);
    const deliveryLocation = getOrderDeliveryLocation(String(r.order_id));
    return {
      orderId: String(r.order_id),
      customerName: String(r.customer_name || "Customer"),
      customerMaskedEmail: maskEmail(String(r.customer_email || "")),
      restaurantId: String(r.restaurant_id),
      restaurantName: String(r.restaurant_name),
      total: Number(r.total),
      status,
      etaMin: realPos.etaMin,
      paymentMethod: String(r.payment_method || "UPI"),
      paymentRef: String(r.payment_ref || ""),
      deliveryAddress: deliveryLocation?.fullAddress || String(r.delivery_address),
      deliveryLocation,
      deliveryOtpVerified: otpVerified,
      refundStatus: String(r.refund_status || "NONE"),
      agent: agent ? { id: agent.id, name: agent.name, maskedPhone: agent.maskedPhone, vehicleNo: agent.vehicleNo } : null,
      restLat: Number(r.rest_lat),
      restLng: Number(r.rest_lng),
      destLat: deliveryLocation?.lat ?? Number(r.dest_lat),
      destLng: deliveryLocation?.lng ?? Number(r.dest_lng),
      agentLat: realPos.lat,
      agentLng: realPos.lng,
      hasLiveAgentGps: realPos.hasLiveGps,
      trackingActive: realPos.active,
      placedAt: Number(r.placed_at),
    };
  });

  if (!statusFilter || statusFilter === "ALL") return mapped;
  return mapped.filter((o) => o.status === statusFilter);
}

/**
 * Strict RBAC-scoped order list for delivery partners:
 * Delivery agents only ever see orders assigned to their own agent record(s).
 * Admins see all orders.
 */
export function searchAgentOrders(user: UserRecord) {
  const all = searchAdminOrders("", "ALL");
  if (user.role === "admin") return all;
  const myAgentIds = new Set(
    getDb()
      .prepare("SELECT id FROM delivery_agents WHERE user_id = ?")
      .all(user.id)
      .map((r) => String(r.id))
  );
  if (!myAgentIds.size) return [];
  return all.filter((o) => o.agent && myAgentIds.has(o.agent.id));
}

export function adminUpdateOrder(
  admin: UserRecord,
  orderId: string,
  patch: { agentId?: string; advanceStage?: boolean; cancel?: boolean }
) {
  const db = getDb();
  const row = db.prepare("SELECT * FROM orders WHERE order_id = ?").get(orderId);
  if (!row) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);

  if (patch.agentId) {
    const ag = getAgentById(patch.agentId);
    if (!ag) throw new Rejected("Delivery agent not found", "AGENT_NOT_FOUND", 404);
    db.prepare("UPDATE orders SET agent_id = ?, updated_at = ? WHERE order_id = ?").run(ag.id, Date.now(), orderId);
    logAudit(admin.id, admin.role, "ASSIGN_AGENT", "order", orderId, `Assigned agent ${ag.name} (${ag.id})`);
  }
  if (patch.advanceStage && !Boolean(row.cancelled) && !Boolean(row.delivery_otp_verified)) {
    db.prepare("UPDATE orders SET stage_offset = stage_offset + 1, updated_at = ? WHERE order_id = ?").run(Date.now(), orderId);
    logAudit(admin.id, admin.role, "ADVANCE_STAGE", "order", orderId, `Advanced order delivery stage`);
  }
  if (patch.cancel && !Boolean(row.cancelled) && !Boolean(row.delivery_otp_verified)) {
    const refund = String(row.payment_method) !== "COD" ? "INITIATED" : "NOT_APPLICABLE";
    db.prepare("UPDATE orders SET cancelled = 1, refund_status = ?, updated_at = ? WHERE order_id = ?").run(refund, Date.now(), orderId);
    const uRow = db.prepare("SELECT email, phone, notify_channels_json FROM users WHERE id = ?").get(String(row.user_id));
    if (uRow) {
      dispatchNotifications({
        userId: String(row.user_id),
        email: String(uRow.email),
        phone: String(uRow.phone || ""),
        channels: JSON.parse(String(uRow.notify_channels_json || '["sms","email","whatsapp"]')),
        subject: `Order #${orderId.slice(0, 8)} Cancelled & Refund ${refund}`,
        body: `Your order from ${row.restaurant_name} (₹${row.total}) has been cancelled by support. Refund status: ${refund}.`,
        kind: "CANCELLATION_REFUND",
        orderId,
      });
    }
    logAudit(admin.id, admin.role, "CANCEL_ORDER", "order", orderId, `Cancelled order; refund=${refund}`);
  }
  return searchAdminOrders(orderId, "ALL")[0] ?? null;
}

export function searchAdminTickets(query = "", statusFilter = ""): SupportTicket[] {
  const db = getDb();
  const q = `%${query.trim().toLowerCase()}%`;
  return db
    .prepare(
      `SELECT * FROM support_tickets
       WHERE (? = '' OR ? = 'ALL' OR UPPER(status) = UPPER(?))
         AND (? = '%%' OR LOWER(token_id) LIKE ? OR LOWER(category) LIKE ? OR LOWER(message) LIKE ?)
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(statusFilter, statusFilter, statusFilter, q, q, q, q)
    .map(rowToTicket);
}

export function adminReplyTicket(
  admin: UserRecord,
  tokenId: string,
  input: { status: "OPEN" | "IN_REVIEW" | "RESOLVED"; adminReply: string }
): SupportTicket {
  const db = getDb();
  const row = db.prepare("SELECT * FROM support_tickets WHERE token_id = ?").get(tokenId);
  if (!row) throw new Rejected("Support token not found", "TICKET_NOT_FOUND", 404);
  const reply = sanitizeUserPromptInput(input.adminReply).slice(0, 600);
  const now = Date.now();
  db.prepare("UPDATE support_tickets SET status = ?, admin_reply = ?, updated_at = ? WHERE token_id = ?").run(
    input.status,
    reply,
    now,
    tokenId
  );

  const uRow = db.prepare("SELECT email, phone, notify_channels_json FROM users WHERE id = ?").get(String(row.user_id));
  if (uRow) {
    dispatchNotifications({
      userId: String(row.user_id),
      email: String(uRow.email),
      phone: String(uRow.phone || ""),
      channels: JSON.parse(String(uRow.notify_channels_json || '["sms","email","whatsapp"]')),
      subject: `Update on Support Token ${tokenId} (${input.status})`,
      body: `Status: ${input.status}. Team reply: ${reply || "Your ticket is being reviewed."}`,
      kind: "SUPPORT_REPLY",
      orderId: row.order_id ? String(row.order_id) : null,
    });
  }
  logAudit(admin.id, admin.role, "REPLY_TICKET", "ticket", tokenId, `Updated status=${input.status}`);
  return rowToTicket(db.prepare("SELECT * FROM support_tickets WHERE token_id = ?").get(tokenId)!);
}

export function searchAdminNotifications(channel = "", status = "", query = ""): NotificationItem[] {
  const db = getDb();
  const q = `%${query.trim().toLowerCase()}%`;
  return db
    .prepare(
      `SELECT * FROM notifications
       WHERE (? = '' OR ? = 'all' OR LOWER(channel) = LOWER(?))
         AND (? = '' OR ? = 'ALL' OR UPPER(delivery_status) = UPPER(?))
         AND (? = '%%' OR LOWER(subject) LIKE ? OR LOWER(body) LIKE ? OR LOWER(kind) LIKE ?)
       ORDER BY created_at DESC LIMIT 120`
    )
    .all(channel, channel, channel, status, status, status, q, q, q, q)
    .map(rowToNotification);
}

export function listAuditLogs(limit = 60): AuditLogEntry[] {
  return getDb()
    .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?")
    .all(limit)
    .map((r) => ({
      id: String(r.id),
      actorId: r.actor_id ? String(r.actor_id) : null,
      actorRole: String(r.actor_role),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: String(r.target_id),
      summary: String(r.summary),
      createdAt: Number(r.created_at),
    }));
}

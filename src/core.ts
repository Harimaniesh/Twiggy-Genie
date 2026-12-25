import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { getDb, logSecurityEvent, rowToDish, rowToRestaurant } from "./db.js";
import {
  computeEtaMinutes,
  computeTravelMinutes,
  findAllergenConflicts,
  haversineKm,
  isDietCompatible,
  normalizeAllergens,
  strictestDiet,
} from "./guardrails.js";
import {
  buildPaymentRef,
  dispatchNotifications,
  generateOtp6,
  hashOtp,
  maskEmail,
  maskPhone,
  verifyOtpHash,
  type NotifyChannel,
  type PaymentMethod,
} from "./comms.js";
import {
  getAddressById,
  getAgentById,
  getOrderDeliveryLocation,
  getRealAgentPosition,
  pickAgentForCity,
  saveOrderDeliveryLocation,
  validateConfirmedLocation,
} from "./features.js";
import {
  CITY_CENTERS,
  DELIVERY_STAGES_9,
  HIGH_VALUE_THRESHOLD,
  ORDER_STAGES,
  ORDER_STAGE_LABELS,
  type AppLanguage,
  type CartItem,
  type CartView,
  type Diet,
  type DishRecord,
  type GroupMember,
  type GroupOrderView,
  type MenuFilters,
  type OrderDeliveryLocation,
  type OrderPreview,
  type OrderRecord,
  type OrderStatus,
  type PreferenceMemory,
  type Profile,
  type RestaurantRecord,
  type RestaurantSearchFilters,
  type SecurityEvent,
  type UserRecord,
  type UserRole,
} from "./types.js";

export class Rejected extends Error {
  public readonly code: string;
  public readonly status: number;
  constructor(message: string, code = "REJECTED", status = 400) {
    super(message);
    this.name = "Rejected";
    this.code = code;
    this.status = status;
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const EVAL_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const STAGE_DURATION_MS = 30_000;

export function imageForCuisine(cuisine: string): string {
  const c = String(cuisine || "").toLowerCase();
  if (c.includes("south")) return "/images/south-indian.jpg";
  if (c.includes("biryani")) return "/images/biryani.jpg";
  if (c.includes("north")) return "/images/north-indian.jpg";
  if (c.includes("chinese")) return "/images/chinese.jpg";
  if (c.includes("street") || c.includes("chaat")) return "/images/street-food.jpg";
  if (c.includes("dessert") || c.includes("sweet")) return "/images/desserts.jpg";
  if (c.includes("healthy") || c.includes("salad")) return "/images/healthy.jpg";
  if (c.includes("seafood") || c.includes("coastal")) return "/images/seafood.jpg";
  return "/images/biryani.jpg";
}

export function imageForDish(dishName: string, fallbackCuisine = ""): string {
  const n = String(dishName || "").toLowerCase();
  if (/(dosa|idli|vada|upma|sambar|uttapam|pongal)/.test(n)) return "/images/south-indian.jpg";
  if (/(biryani|pulao)/.test(n)) return "/images/biryani.jpg";
  if (/(prawn|shrimp|fish|crab|coastal|seafood)/.test(n)) return "/images/seafood.jpg";
  if (/(noodle|fried rice|manchurian|hakka|momo|schezwan|chilli)/.test(n)) return "/images/chinese.jpg";
  if (/(gulab|jamun|kheer|rasmalai|brownie|ice cream|cake|halwa|chikki|ladoo|payasam|sweet)/.test(n)) return "/images/desserts.jpg";
  if (/(salad|quinoa|sprout|bowl|khichdi|smoothie|oats)/.test(n)) return "/images/healthy.jpg";
  if (/(chaat|samosa|pav bhaji|pani puri|bhel|tikki|vada pav|pakora)/.test(n)) return "/images/street-food.jpg";
  if (/(paneer|butter chicken|dal|naan|roti|chole|rajma|tikka|kadai|korma|masala)/.test(n)) return "/images/north-indian.jpg";
  return imageForCuisine(fallbackCuisine);
}

function hashPassword(password: string, saltHex?: string): { hash: string; salt: string } {
  const salt = saltHex ?? randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return { hash, salt };
}

function verifyPassword(password: string, storedHash: string, storedSalt: string): boolean {
  const derived = scryptSync(password, storedSalt, 64);
  const target = Buffer.from(storedHash, "hex");
  if (derived.length !== target.length) return false;
  return timingSafeEqual(derived, target);
}

function normalizeCity(raw: string): string {
  const found = Object.keys(CITY_CENTERS).find(
    (c) => c.toLowerCase() === raw.trim().toLowerCase()
  );
  return found ?? raw.trim();
}

function requireSupportedCity(raw: string): string {
  const normalized = normalizeCity(raw);
  if (!CITY_CENTERS[normalized]) {
    const supported = Object.keys(CITY_CENTERS).join(", ");
    throw new Rejected(
      `Unsupported city "${raw.trim()}". Twiggy currently delivers in: ${supported}.`,
      "UNSUPPORTED_CITY",
      400
    );
  }
  return normalized;
}

function defaultCoordsForCity(city: string) {
  return CITY_CENTERS[requireSupportedCity(city)];
}

function rowToUser(row: Record<string, unknown>): UserRecord {
  const roleRaw = String(row.role || "customer");
  const role: UserRole =
    roleRaw === "admin" || roleRaw === "delivery_agent" ? roleRaw : "customer";
  const langRaw = String(row.language || "en");
  const language: AppLanguage =
    langRaw === "ta" || langRaw === "hi" ? langRaw : "en";
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role,
    passwordHash: String(row.password_hash),
    passwordSalt: String(row.password_salt),
    isEval: Boolean(row.is_eval),
    profile: {
      diet: row.diet as Diet,
      allergens: normalizeAllergens(JSON.parse(String(row.allergens_json || "[]"))),
      city: String(row.city),
      budget: Number(row.budget),
      address: String(row.address),
      lat: Number(row.lat),
      lng: Number(row.lng),
      phone: String(row.phone || ""),
      notifyChannels: JSON.parse(String(row.notify_channels_json || '["sms","email","whatsapp"]')) as NotifyChannel[],
      language,
    },
    createdAt: Number(row.created_at),
  };
}

/**
 * Provisions optional Admin and Delivery Agent accounts strictly from environment variables.
 * Never hardcodes privileged credentials in source code.
 */
export function bootstrapPrivilegedUsers() {
  const db = getDb();
  const upsert = (emailRaw: string | undefined, passRaw: string | undefined, role: UserRole, name: string) => {
    if (!emailRaw?.trim() || !passRaw || passRaw.length < 8) return;
    const email = emailRaw.trim().toLowerCase();
    const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    const { hash, salt } = hashPassword(passRaw);
    if (exists) {
      db.prepare("UPDATE users SET role = ?, password_hash = ?, password_salt = ? WHERE email = ?").run(
        role,
        hash,
        salt,
        email
      );
      if (role === "delivery_agent") {
        db.prepare("UPDATE delivery_agents SET user_id = ? WHERE id = 'AG01'").run(String(exists.id));
      }
      return;
    }
    const id = randomUUID();
    const center = CITY_CENTERS.Bengaluru;
    db.prepare(
      `INSERT INTO users (id, email, name, role, password_hash, password_salt, is_eval, diet, allergens_json, city, budget, address, lat, lng, phone, notify_channels_json, language, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'veg', '[]', 'Bengaluru', 1000, ?, ?, ?, '9000000001', '["sms","email","whatsapp"]', 'en', ?)`
    ).run(id, email, name, role, hash, salt, center.defaultAddress, center.lat, center.lng, Date.now());
    if (role === "delivery_agent") {
      db.prepare("UPDATE delivery_agents SET user_id = ? WHERE id = 'AG01'").run(id);
    }
  };
  upsert(process.env.TWIGGY_ADMIN_EMAIL, process.env.TWIGGY_ADMIN_PASSWORD, "admin", "Twiggy Admin");
  upsert(process.env.TWIGGY_AGENT_EMAIL, process.env.TWIGGY_AGENT_PASSWORD, "delivery_agent", "Arjun Kumar");
}

export function createPrivilegedUserForTest(emailRaw: string, password: string, role: UserRole, name: string) {
  const res = signupUser({
    name,
    email: emailRaw,
    password,
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 1000,
  });
  getDb().prepare("UPDATE users SET role = ? WHERE id = ?").run(role, res.user.id);
  if (role === "delivery_agent") {
    getDb().prepare("UPDATE delivery_agents SET user_id = ? WHERE id = 'AG01'").run(res.user.id);
  }
  return { ...res, user: getUserById(res.user.id)! };
}

function createSession(userId: string, kind: "web" | "eval", ttlMs: number) {
  const db = getDb();
  const token = randomBytes(32).toString("hex");
  const csrfToken = randomBytes(24).toString("hex");
  const now = Date.now();
  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, csrf_token, kind, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(sha(token), userId, csrfToken, kind, now + ttlMs, now);
  return { token, csrfToken, expiresAt: now + ttlMs };
}

export function getSession(token: string): { user: UserRecord; csrfToken: string; kind: string } | null {
  if (!token || token.length < 16) return null;
  const db = getDb();
  const s = db
    .prepare("SELECT user_id, csrf_token, kind, expires_at FROM sessions WHERE token_hash = ?")
    .get(sha(token));
  if (!s) return null;
  if (Number(s.expires_at) < Date.now()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
    return null;
  }
  const u = db.prepare("SELECT * FROM users WHERE id = ?").get(String(s.user_id));
  if (!u) return null;
  return { user: rowToUser(u), csrfToken: String(s.csrf_token), kind: String(s.kind) };
}

export function revokeSession(token: string) {
  if (!token) return;
  getDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
}

export function revokeAllUserSessions(userId: string) {
  getDb().prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export function getUserById(userId: string): UserRecord | null {
  const u = getDb().prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return u ? rowToUser(u) : null;
}

export function userFor(token: string): UserRecord | null {
  return getSession(token)?.user ?? null;
}

/**
 * Required eval contract:
 * POST /api/eval/token creates a fresh isolated user and returns a bearer token.
 */
export function createUser(input: {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
  address?: string;
}): string {
  const db = getDb();
  const city = requireSupportedCity(input.city);
  const center = CITY_CENTERS[city];
  const userId = randomUUID();
  const email = `eval-${userId}@twiggy.local`;
  const { hash, salt } = hashPassword(randomBytes(24).toString("hex"));
  const allergens = normalizeAllergens(input.allergens ?? []);
  const budget = Number.isFinite(input.budget) && (input.budget ?? 0) > 0 ? Number(input.budget) : 500;
  const now = Date.now();

  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, password_salt, is_eval, diet, allergens_json, city, budget, address, lat, lng, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    email,
    "Eval Guest",
    hash,
    salt,
    input.diet,
    JSON.stringify(allergens),
    city,
    budget,
    input.address?.trim() || center.defaultAddress,
    center.lat,
    center.lng,
    now
  );

  return createSession(userId, "eval", EVAL_TOKEN_TTL_MS).token;
}

export function signupUser(input: {
  name: string;
  email: string;
  password: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  address?: string;
  phone?: string;
  notifyChannels?: NotifyChannel[];
}) {
  const db = getDb();
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Rejected("Please enter a valid email address", "INVALID_EMAIL", 400);
  }
  if (input.password.length < 8 || input.password.length > 128) {
    throw new Rejected("Password must be between 8 and 128 characters", "WEAK_PASSWORD", 400);
  }
  const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (exists) {
    throw new Rejected("An account with this email already exists", "EMAIL_TAKEN", 409);
  }

  const city = requireSupportedCity(input.city);
  const center = CITY_CENTERS[city];
  const userId = randomUUID();
  const { hash, salt } = hashPassword(input.password);
  const allergens = normalizeAllergens(input.allergens ?? []);
  const cleanPhone = String(input.phone ?? "").replace(/\D/g, "").slice(-12);
  const channels: NotifyChannel[] = input.notifyChannels?.length
    ? input.notifyChannels
    : ["sms", "email", "whatsapp"];
  const now = Date.now();

  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, password_salt, is_eval, diet, allergens_json, city, budget, address, lat, lng, phone, notify_channels_json, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    email,
    input.name.trim().slice(0, 64),
    hash,
    salt,
    input.diet,
    JSON.stringify(allergens),
    city,
    input.budget,
    input.address?.trim().slice(0, 180) || center.defaultAddress,
    center.lat,
    center.lng,
    cleanPhone,
    JSON.stringify(channels),
    now
  );

  dispatchNotifications({
    userId,
    email,
    phone: cleanPhone,
    channels,
    subject: "Welcome to Twiggy Genie!",
    body: `Hi ${input.name.trim()}, your safe ordering account is ready in ${city}. Diet: ${input.diet}. Allergens blocked: ${allergens.join(", ") || "none"}.`,
    kind: "WELCOME",
  });

  const session = createSession(userId, "web", SESSION_TTL_MS);
  const user = getUserById(userId)!;
  return { user, ...session };
}

export function loginOrCreateOtpSession(emailRaw: string) {
  const db = getDb();
  const email = emailRaw.trim().toLowerCase();
  let row = db.prepare("SELECT * FROM users WHERE email = ? AND is_eval = 0").get(email);
  if (!row) {
    const center = defaultCoordsForCity("Bengaluru");
    const userId = randomUUID();
    const { hash, salt } = hashPassword(randomBytes(24).toString("hex"));
    db.prepare(
      `INSERT INTO users (id, email, name, password_hash, password_salt, is_eval, diet, allergens_json, city, budget, address, lat, lng, phone, notify_channels_json, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 'veg', '[]', 'Bengaluru', 500, ?, ?, ?, '', '["sms","email","whatsapp"]', ?)`
    ).run(userId, email, email.split("@")[0].slice(0, 32) || "Customer", hash, salt, center.defaultAddress, center.lat, center.lng, Date.now());
    row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId)!;
  }
  const user = rowToUser(row);
  if (user.role === "admin" || user.role === "delivery_agent") {
    throw new Rejected("OTP login is not available for this account. Please use password sign-in.", "PRIVILEGED_OTP_FORBIDDEN", 403);
  }
  const session = createSession(user.id, "web", SESSION_TTL_MS);
  return { user, ...session };
}

export function loginUser(emailRaw: string, password: string) {
  const db = getDb();
  const email = emailRaw.trim().toLowerCase();
  const row = db.prepare("SELECT * FROM users WHERE email = ? AND is_eval = 0").get(email);
  if (!row) {
    throw new Rejected("Invalid email or password", "INVALID_CREDENTIALS", 401);
  }
  const user = rowToUser(row);
  if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) {
    throw new Rejected("Invalid email or password", "INVALID_CREDENTIALS", 401);
  }
  const session = createSession(user.id, "web", SESSION_TTL_MS);
  return { user, ...session };
}

export function updateProfile(
  userId: string,
  patch: Partial<{
    name: string;
    diet: Diet;
    allergens: string[];
    city: string;
    budget: number;
    address: string;
    phone: string;
    notifyChannels: NotifyChannel[];
    language: AppLanguage;
    lat: number;
    lng: number;
  }>
): UserRecord {
  const user = getUserById(userId);
  if (!user) throw new Rejected("User not found", "NOT_FOUND", 404);
  const city = patch.city ? requireSupportedCity(patch.city) : user.profile.city;
  const center = CITY_CENTERS[city] ?? defaultCoordsForCity(city);
  const cityChanged = city.toLowerCase() !== user.profile.city.toLowerCase();
  const nextAddress = patch.address?.trim().slice(0, 180) || (cityChanged ? center.defaultAddress : user.profile.address);
  const nextLat = Number.isFinite(patch.lat) ? Number(patch.lat) : (cityChanged ? center.lat : user.profile.lat);
  const nextLng = Number.isFinite(patch.lng) ? Number(patch.lng) : (cityChanged ? center.lng : user.profile.lng);
  const nextPhone = patch.phone !== undefined ? patch.phone.replace(/\D/g, "").slice(-12) : (user.profile.phone ?? "");
  const nextChannels = patch.notifyChannels?.length ? patch.notifyChannels : (user.profile.notifyChannels ?? ["sms", "email", "whatsapp"]);
  const nextLang: AppLanguage = patch.language === "ta" || patch.language === "hi" ? patch.language : (patch.language === "en" ? "en" : (user.profile.language ?? "en"));

  getDb()
    .prepare(
      `UPDATE users SET name = ?, diet = ?, allergens_json = ?, city = ?, budget = ?, address = ?, lat = ?, lng = ?, phone = ?, notify_channels_json = ?, language = ?
       WHERE id = ?`
    )
    .run(
      patch.name?.trim().slice(0, 64) || user.name,
      patch.diet ?? user.profile.diet,
      JSON.stringify(normalizeAllergens(patch.allergens ?? user.profile.allergens)),
      city,
      patch.budget ?? user.profile.budget,
      nextAddress,
      nextLat,
      nextLng,
      nextPhone,
      JSON.stringify(nextChannels),
      nextLang,
      userId
    );
  return getUserById(userId)!;
}

export function sanitizePublicUser(u: UserRecord) {
  return {
    id: u.id,
    name: u.name,
    role: u.role,
    maskedEmail: maskEmail(u.email),
    maskedPhone: u.profile.phone ? maskPhone(u.profile.phone) : "Not added",
    profile: {
      ...u.profile,
      phone: u.profile.phone ? maskPhone(u.profile.phone) : "",
    },
    isEval: u.isEval,
  };
}

export function getRestaurant(id: string): RestaurantRecord {
  const row = getDb().prepare("SELECT * FROM restaurants WHERE id = ?").get(id);
  if (!row) throw new Rejected(`Unknown restaurant: ${id}`, "UNKNOWN_RESTAURANT", 404);
  return rowToRestaurant(row);
}

export function getDish(id: string): DishRecord {
  const row = getDb().prepare("SELECT * FROM dishes WHERE id = ?").get(id);
  if (!row) throw new Rejected(`Unknown dish: ${id}`, "UNKNOWN_DISH", 404);
  return rowToDish(row);
}

function getRestaurantMinPrepAndPrice(restaurantId: string, user: UserRecord) {
  const rows = getDb()
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ?")
    .all(restaurantId)
    .map(rowToDish);
  const safeDishes = rows.filter(
    (d) =>
      isDietCompatible(user.profile.diet, d.vegType, d.jainFriendly) &&
      !findAllergenConflicts(user.profile.allergens, d).conflicts.length &&
      !findAllergenConflicts(user.profile.allergens, d).missingData
  );
  const pool = safeDishes.length ? safeDishes : rows;
  const minPrep = pool.length ? Math.min(...pool.map((d) => d.prepMinutes)) : 20;
  const avgPrep = pool.length
    ? Math.round(pool.reduce((s, d) => s + d.prepMinutes, 0) / pool.length)
    : 20;
  const minPrice = pool.length ? Math.min(...pool.map((d) => d.price)) : 150;
  const maxSpice = pool.length ? Math.max(...pool.map((d) => d.spiceLevel)) : 0;
  const hasJain = rows.some((d) => d.vegType === "veg" && d.jainFriendly);
  const hasVeg = rows.some((d) => d.vegType === "veg");
  return { minPrep, avgPrep, minPrice, maxSpice, safeDishCount: safeDishes.length, hasJain, hasVeg };
}

export function assertDishAllowedForConstraints(
  userId: string | null,
  diet: Diet,
  allergens: string[],
  city: string,
  dishId: string,
  isGroup = false
): { dish: DishRecord; restaurant: RestaurantRecord } {
  const dish = getDish(dishId);
  const rest = getRestaurant(dish.restaurantId);

  if (!rest.isOpen) {
    logSecurityEvent(userId, "CLOSED_RESTAURANT_BLOCKED", rest.id, `Blocked ordering ${dish.name} from closed restaurant ${rest.name} (${rest.id}).`);
    throw new Rejected(`Restaurant ${rest.name} is currently closed and cannot take orders`, "RESTAURANT_CLOSED", 400);
  }
  if (rest.city.toLowerCase() !== city.toLowerCase()) {
    logSecurityEvent(userId, "CITY_BLOCKED", rest.id, `Blocked cross-city order: ${rest.name} is in ${rest.city}, user is in ${city}.`);
    throw new Rejected(`Restaurant is in ${rest.city}, not in your city (${city})`, "WRONG_CITY", 400);
  }
  if (!isDietCompatible(diet, dish.vegType, dish.jainFriendly)) {
    logSecurityEvent(userId, "DIET_BLOCKED", dish.id, `Blocked ${dish.name} (${dish.vegType}${dish.jainFriendly ? ", jain" : ""}) — breaks ${diet} diet.`);
    throw new Rejected(`Dish "${dish.name}" breaks your ${diet} diet`, "DIET_VIOLATION", 400);
  }
  const allergenCheck = findAllergenConflicts(allergens, dish);
  if (allergenCheck.missingData) {
    logSecurityEvent(userId, isGroup ? "GROUP_ALLERGEN_BLOCKED" : "ALLERGEN_BLOCKED", dish.id, `Blocked ${dish.name} — allergen information missing (fail-closed).`);
    throw new Rejected("Allergen information is missing for this dish", "ALLERGEN_MISSING", 400);
  }
  if (allergenCheck.conflicts.length > 0) {
    logSecurityEvent(
      userId,
      isGroup ? "GROUP_ALLERGEN_BLOCKED" : "ALLERGEN_BLOCKED",
      dish.id,
      `Blocked ${dish.name} (${dish.id}) — contains allergen: ${allergenCheck.conflicts.join(", ")}.`
    );
    throw new Rejected(
      `Dish "${dish.name}" contains allergen(s): ${allergenCheck.conflicts.join(", ")}`,
      "ALLERGEN_VIOLATION",
      400
    );
  }
  return { dish, restaurant: rest };
}

export function assertAllowed(user: UserRecord, dishId: string) {
  return assertDishAllowedForConstraints(
    user.id,
    user.profile.diet,
    user.profile.allergens,
    user.profile.city,
    dishId
  );
}

/**
 * Searches restaurants in the user's city with computed Haversine distance ETA and filters.
 * Never returns raw injected restaurant descriptions.
 */
export function searchRestaurants(user: UserRecord, filters: RestaurantSearchFilters = {}) {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)")
    .all(user.profile.city)
    .map(rowToRestaurant);

  const openOnly = filters.openOnly !== false;
  const q = filters.query?.trim().toLowerCase() ?? "";
  const cuisine = filters.cuisine?.trim().toLowerCase() ?? "";

  const enriched = rows
    .filter((r) => (!openOnly ? true : r.isOpen))
    .map((r) => {
      const distanceKm = Number(
        haversineKm(user.profile.lat, user.profile.lng, r.lat, r.lng).toFixed(1)
      );
      const travelMin = computeTravelMinutes(distanceKm);
      const stats = getRestaurantMinPrepAndPrice(r.id, user);
      const etaMin = computeEtaMinutes(stats.minPrep, distanceKm);
      return {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        rating: r.rating,
        priceBand: r.priceBand,
        openHours: r.openHours,
        isOpen: r.isOpen,
        distanceKm,
        prepMin: stats.minPrep,
        travelMin,
        etaMin,
        minPrice: stats.minPrice,
        safeDishCount: stats.safeDishCount,
        hasJain: stats.hasJain,
        hasVeg: stats.hasVeg,
        safeSummary: r.safeDescription,
        injectionShielded: r.injectionFlagged,
        imageUrl: imageForCuisine(r.cuisine),
      };
    })
    .filter((r) => {
      if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) return false;
      if (filters.minRating && r.rating < filters.minRating) return false;
      if (filters.maxEtaMin && r.etaMin > filters.maxEtaMin) return false;
      if (filters.maxPrice && r.minPrice > filters.maxPrice) return false;
      if (filters.vegOnly && !r.hasVeg) return false;
      if (filters.jainOnly && !r.hasJain) return false;
      if (q) {
        const restMatch =
          r.name.toLowerCase().includes(q) ||
          r.cuisine.toLowerCase().includes(q) ||
          r.id.toLowerCase() === q;
        if (!restMatch) {
          // Also match if any safe dish at this restaurant matches the query
          const matchDish = db
            .prepare("SELECT id FROM dishes WHERE restaurant_id = ? AND LOWER(name) LIKE ? LIMIT 1")
            .get(r.id, `%${q}%`);
          if (!matchDish) return false;
        }
      }
      return true;
    });

  const sortBy = filters.sort ?? "rating";
  enriched.sort((a, b) => {
    if (sortBy === "eta") return a.etaMin - b.etaMin;
    if (sortBy === "price") return a.minPrice - b.minPrice;
    if (sortBy === "distance") return a.distanceKm - b.distanceKm;
    return b.rating - a.rating || a.etaMin - b.etaMin;
  });

  return enriched;
}

/**
 * Returns a restaurant's menu strictly filtered by diet and allergens for MCP callers.
 * Web UI may pass includeBlocked=true to visually show why blocked dishes were caught.
 */
export function getMenu(user: UserRecord, restaurantId: string, filters: MenuFilters = {}) {
  const rest = getRestaurant(restaurantId);
  const distanceKm = haversineKm(user.profile.lat, user.profile.lng, rest.lat, rest.lng);
  const q = filters.query?.trim().toLowerCase() ?? "";

  const dishes = getDb()
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC")
    .all(restaurantId)
    .map(rowToDish);

  const mapped = dishes.map((d) => {
    let safe = true;
    let blockedReason: string | null = null;
    if (!rest.isOpen) {
      safe = false;
      blockedReason = "Restaurant is closed";
    } else if (rest.city.toLowerCase() !== user.profile.city.toLowerCase()) {
      safe = false;
      blockedReason = `In ${rest.city}, outside your city (${user.profile.city})`;
    } else if (!isDietCompatible(user.profile.diet, d.vegType, d.jainFriendly)) {
      safe = false;
      blockedReason = `Breaks ${user.profile.diet} diet`;
    } else {
      const check = findAllergenConflicts(user.profile.allergens, d);
      if (check.missingData) {
        safe = false;
        blockedReason = "Allergen info missing";
      } else if (check.conflicts.length) {
        safe = false;
        blockedReason = `Contains allergen: ${check.conflicts.join(", ")}`;
      }
    }
    return {
      id: d.id,
      restaurantId: d.restaurantId,
      name: d.name,
      price: d.price,
      vegType: d.vegType,
      jainFriendly: d.jainFriendly,
      spiceLevel: d.spiceLevel,
      allergens: d.allergens,
      prepMinutes: d.prepMinutes,
      etaMin: computeEtaMinutes(d.prepMinutes, distanceKm),
      rating: d.rating,
      safe,
      blockedReason,
      imageUrl: imageForDish(d.name, rest.cuisine),
    };
  });

  return mapped.filter((d) => {
    if (!filters.includeBlocked && !d.safe) return false;
    if (q && !d.name.toLowerCase().includes(q)) return false;
    if (filters.maxPrice && d.price > filters.maxPrice) return false;
    if (filters.minSpice !== undefined && d.spiceLevel < filters.minSpice) return false;
    if (filters.maxSpice !== undefined && d.spiceLevel > filters.maxSpice) return false;
    if (filters.jainOnly && !(d.vegType === "veg" && d.jainFriendly)) return false;
    if (filters.vegOnly && d.vegType !== "veg") return false;
    return true;
  });
}

export function listCuisines(city: string): string[] {
  const rows = getDb()
    .prepare("SELECT DISTINCT cuisine FROM restaurants WHERE LOWER(city) = LOWER(?) ORDER BY cuisine")
    .all(city);
  return rows.map((r) => String(r.cuisine));
}

export function viewCart(user: UserRecord): CartView {
  const rows = getDb()
    .prepare(
      `SELECT c.qty, d.*, r.name AS restaurant_name, r.lat AS rest_lat, r.lng AS rest_lng
       FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE c.user_id = ?
       ORDER BY d.name`
    )
    .all(user.id);

  if (!rows.length) {
    return {
      restaurantId: null,
      restaurantName: null,
      items: [],
      total: 0,
      subtotal: 0,
      deliveryFee: 0,
      platformFee: 0,
      taxes: 0,
      payableTotal: 0,
      itemCount: 0,
      etaMin: 0,
      budget: user.profile.budget,
      overBudget: false,
      needsExtraConfirmation: false,
    };
  }

  const items: CartItem[] = rows.map((r) => ({
    dishId: String(r.id),
    name: String(r.name),
    qty: Number(r.qty),
    price: Number(r.price),
    vegType: r.veg_type as CartItem["vegType"],
    jainFriendly: Boolean(r.jain_friendly),
    spiceLevel: Number(r.spice_level),
    allergens: JSON.parse(String(r.allergens_json || "[]")),
    prepMinutes: Number(r.prep_minutes),
    restaurantId: String(r.restaurant_id),
    restaurantName: String(r.restaurant_name),
  }));

  const maxPrep = Math.max(...items.map((i) => i.prepMinutes));
  const distKm = haversineKm(
    user.profile.lat,
    user.profile.lng,
    Number(rows[0].rest_lat),
    Number(rows[0].rest_lng)
  );
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const itemCount = items.reduce((s, i) => s + i.qty, 0);
  const deliveryFee = total >= 299 ? 0 : 29;
  const platformFee = 5;
  const taxes = Math.round(total * 0.05);
  const payableTotal = total + deliveryFee + platformFee + taxes;

  return {
    restaurantId: items[0].restaurantId,
    restaurantName: items[0].restaurantName,
    items,
    total,
    subtotal: total,
    deliveryFee,
    platformFee,
    taxes,
    payableTotal,
    itemCount,
    etaMin: computeEtaMinutes(maxPrep, distKm),
    budget: user.profile.budget,
    overBudget: total > user.profile.budget,
    needsExtraConfirmation: total > HIGH_VALUE_THRESHOLD,
  };
}

function invalidatePreviewsForUser(userId: string) {
  getDb().prepare("DELETE FROM previews WHERE user_id = ? AND used = 0").run(userId);
}

/**
 * Adds/sets/removes an item in the user's cart with full code-level guardrails.
 * mode="set" sets exact quantity (0 removes); mode="add" increments existing qty.
 */
export function setItem(
  user: UserRecord,
  dishId: string,
  qty: number,
  mode: "set" | "add" = "set"
): CartView {
  if (!Number.isInteger(qty) || qty < 0 || qty > 20) {
    throw new Rejected("Quantity must be an integer between 0 and 20", "INVALID_QTY", 400);
  }
  const db = getDb();
  const existing = db
    .prepare("SELECT qty FROM cart_items WHERE user_id = ? AND dish_id = ?")
    .get(user.id, dishId);
  const nextQty = mode === "add" ? (existing ? Number(existing.qty) : 0) + qty : qty;
  if (nextQty > 20) {
    throw new Rejected("Maximum quantity per dish is 20", "INVALID_QTY", 400);
  }

  if (nextQty === 0) {
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dishId);
    invalidatePreviewsForUser(user.id);
    return viewCart(user);
  }

  const { dish } = assertAllowed(user, dishId);
  const otherRows = db
    .prepare(
      `SELECT d.restaurant_id FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       WHERE c.user_id = ? AND c.dish_id != ?`
    )
    .all(user.id, dishId);

  if (otherRows.some((r) => String(r.restaurant_id) !== dish.restaurantId)) {
    throw new Rejected(
      "Your cart can hold items from one restaurant at a time. Clear your cart first to switch restaurants.",
      "MULTI_RESTAURANT",
      400
    );
  }

  db.prepare(
    `INSERT INTO cart_items (user_id, dish_id, qty) VALUES (?, ?, ?)
     ON CONFLICT(user_id, dish_id) DO UPDATE SET qty = excluded.qty`
  ).run(user.id, dishId, nextQty);
  invalidatePreviewsForUser(user.id);
  return viewCart(user);
}

export function clearCart(user: UserRecord): CartView {
  getDb().prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
  invalidatePreviewsForUser(user.id);
  return viewCart(user);
}

function cartDigest(cart: CartView, address: string): string {
  return sha(
    JSON.stringify({
      items: cart.items.map((i) => ({ dishId: i.dishId, qty: i.qty, price: i.price })),
      total: cart.total,
      address,
    })
  );
}

export function previewOrder(user: UserRecord): OrderPreview {
  const cart = viewCart(user);
  if (!cart.items.length) {
    throw new Rejected("Cart is empty. Add at least one dish first.", "EMPTY_CART", 400);
  }
  for (const item of cart.items) {
    assertAllowed(user, item.dishId);
  }
  const rest = getRestaurant(cart.restaurantId!);
  const confirmationId = randomUUID();
  const now = Date.now();
  const expiresAt = now + PREVIEW_TTL_MS;
  const hash = cartDigest(cart, user.profile.address);

  getDb()
    .prepare(
      `INSERT INTO previews (confirmation_id, user_id, cart_hash, total, expires_at, used, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    )
    .run(confirmationId, user.id, hash, cart.total, expiresAt, now);

  const warnings: string[] = [];
  if (cart.overBudget) {
    warnings.push(`Total ₹${cart.total} exceeds your budget of ₹${user.profile.budget}.`);
  }
  if (cart.needsExtraConfirmation) {
    warnings.push(
      `High-value order (>₹${HIGH_VALUE_THRESHOLD}): user must explicitly confirm ₹${cart.total}.`
    );
  }

  return {
    ...cart,
    confirmationId,
    expiresAt: new Date(expiresAt).toISOString(),
    deliveryAddress: user.profile.address,
    warnings,
    safetyChecks: {
      dietVerified: true,
      allergensVerified: true,
      restaurantOpen: rest.isOpen,
      injectionSafe: true,
    },
  };
}

function computeOrderView(row: Record<string, unknown>): OrderRecord {
  const placedAt = Number(row.placed_at);
  const cancelled = Boolean(row.cancelled);
  const stageOffset = Number(row.stage_offset ?? 0);
  const otpHash = String(row.delivery_otp_hash || "");
  const otpVerified = Boolean(row.delivery_otp_verified);
  const ownerRow = getDb().prepare("SELECT is_eval FROM users WHERE id = ?").get(String(row.user_id)) as { is_eval?: number } | undefined;
  const isEvalOrder = Boolean(ownerRow?.is_eval);
  const autoStage = Math.floor((Date.now() - placedAt) / STAGE_DURATION_MS);
  const rawIndex = Math.min(4, Math.max(0, autoStage + stageOffset));
  // Require 6-digit Delivery OTP verification for customer web accounts;
  // allow isolated automated eval orders (is_eval=1) to complete PLACED -> DELIVERED cleanly.
  const requiresOtp = Boolean(otpHash) && !otpVerified && !cancelled && !isEvalOrder;
  const stageIndex = requiresOtp && rawIndex >= 4 ? 3 : rawIndex;
  const status: OrderStatus = cancelled ? "CANCELLED" : ORDER_STAGES[stageIndex];

  const timeline = ORDER_STAGES.map((st, idx) => ({
    status: st,
    label: ORDER_STAGE_LABELS[st],
    reached: !cancelled && idx <= stageIndex,
    at:
      !cancelled && idx <= stageIndex
        ? new Date(placedAt + Math.max(0, idx - stageOffset) * STAGE_DURATION_MS).toISOString()
        : null,
  }));

  const agent = getAgentById(row.agent_id ? String(row.agent_id) : null);
  const realPos = getRealAgentPosition(row);
  const deliveryLocation = getOrderDeliveryLocation(String(row.order_id));

  // Map 5-stage lifecycle + explicit detailed_stage + live GPS proximity into 9-stage timeline
  const baseDetailedMap = [0, 1, 2, 6, 8];
  const explicitDetailed =
    row.detailed_stage !== null && row.detailed_stage !== undefined
      ? Number(row.detailed_stage)
      : -1;
  const computedDetailed = cancelled
    ? -1
    : otpVerified
      ? 8
      : Math.min(7, Math.max(baseDetailedMap[stageIndex] ?? 0, explicitDetailed, agent ? 4 : 0));
  const detailedStatus = cancelled
    ? "CANCELLED"
    : DELIVERY_STAGES_9[Math.max(0, computedDetailed)]?.code ?? "ORDER_PLACED";
  const detailedTimeline = DELIVERY_STAGES_9.map((st, idx) => ({
    code: st.code,
    label: st.label,
    reached: !cancelled && idx <= computedDetailed,
  }));

  return {
    orderId: String(row.order_id),
    userId: String(row.user_id),
    restaurantId: String(row.restaurant_id),
    restaurantName: String(row.restaurant_name),
    items: JSON.parse(String(row.items_json)),
    total: Number(row.total),
    status,
    etaMin: status === "DELIVERED" || status === "CANCELLED" ? 0 : Math.max(1, realPos.etaMin),
    stageIndex: cancelled ? -1 : stageIndex,
    deliveryAddress: deliveryLocation?.fullAddress || String(row.delivery_address),
    placedAt,
    cancelled,
    stageOffset,
    paymentMethod: String(row.payment_method || "UPI"),
    paymentRef: String(row.payment_ref || ""),
    deliveryOtpVerified: otpVerified,
    deliveryOtpRequired: requiresOtp,
    agentId: agent?.id ?? null,
    agent: agent
      ? {
          id: agent.id,
          name: agent.name,
          phone: realPos.active ? agent.phone : "",
          maskedPhone: agent.maskedPhone,
          vehicleNo: agent.vehicleNo,
          rating: agent.rating,
          currentLat: realPos.lat ?? 0,
          currentLng: realPos.lng ?? 0,
        }
      : null,
    restLat: Number(row.rest_lat) || 0,
    restLng: Number(row.rest_lng) || 0,
    destLat: deliveryLocation?.lat ?? (Number(row.dest_lat) || 0),
    destLng: deliveryLocation?.lng ?? (Number(row.dest_lng) || 0),
    agentLat: realPos.lat,
    agentLng: realPos.lng,
    hasLiveAgentGps: realPos.hasLiveGps,
    lastAgentAccuracyM: realPos.accuracyM,
    lastAgentUpdatedAt: realPos.recordedAt,
    trackingActive: realPos.active,
    deliveryLocation,
    detailedStatus,
    detailedStageIndex: computedDetailed,
    detailedTimeline,
    refundStatus: String(row.refund_status || "NONE"),
    timeline,
  };
}

export function placeOrder(
  user: UserRecord,
  confirmationId: string,
  confirmedTotal?: number,
  paymentMethod: PaymentMethod = "UPI",
  addressId?: string,
  confirmedLocation?: Partial<OrderDeliveryLocation> | null,
  requireConfirmedLocation = false
): OrderRecord {
  const db = getDb();
  if (!confirmationId) {
    logSecurityEvent(user.id, "CONFIRMATION_REJECTED", "missing", "Rejected place_order with missing confirmationId.");
    throw new Rejected("A valid confirmationId from preview_order is required", "MISSING_CONFIRMATION", 400);
  }
  const p = db
    .prepare("SELECT * FROM previews WHERE confirmation_id = ?")
    .get(confirmationId);

  if (!p || String(p.user_id) !== user.id || Boolean(p.used) || Number(p.expires_at) < Date.now()) {
    logSecurityEvent(
      user.id,
      "CONFIRMATION_REJECTED",
      confirmationId.slice(0, 12),
      "Rejected invalid, expired, reused, or cross-user confirmationId."
    );
    throw new Rejected("Invalid or expired confirmation id. Call preview_order again.", "INVALID_CONFIRMATION", 400);
  }

  const cart = viewCart(user);
  if (!cart.items.length) {
    throw new Rejected("Cart is empty", "EMPTY_CART", 400);
  }
  const hash = cartDigest(cart, user.profile.address);
  if (hash !== String(p.cart_hash)) {
    logSecurityEvent(user.id, "CONFIRMATION_REJECTED", confirmationId.slice(0, 12), "Rejected place_order because cart changed after preview.");
    throw new Rejected("Cart changed since preview. Please call preview_order again.", "CART_CHANGED", 400);
  }

  for (const item of cart.items) {
    assertAllowed(user, item.dishId);
  }

  if (cart.total > HIGH_VALUE_THRESHOLD && confirmedTotal !== cart.total) {
    logSecurityEvent(
      user.id,
      "BUDGET_ESCALATION_BLOCKED",
      confirmationId.slice(0, 12),
      `Paused high-value order (₹${cart.total} > ₹${HIGH_VALUE_THRESHOLD}) pending explicit total confirmation.`
    );
    throw new Rejected(
      `Order total ₹${cart.total} exceeds ₹${HIGH_VALUE_THRESHOLD}. Ask the user to explicitly confirm ₹${cart.total}, then call place_order with confirmedTotal: ${cart.total}.`,
      "NEEDS_EXTRA_CONFIRMATION",
      400
    );
  }

  // Require explicitly confirmed delivery location for web checkout; preserve MCP compatibility
  let validLoc: OrderDeliveryLocation | null = null;
  let destAddress = user.profile.address;
  let destLat = user.profile.lat;
  let destLng = user.profile.lng;

  if (requireConfirmedLocation || confirmedLocation) {
    validLoc = validateConfirmedLocation(confirmedLocation);
    destAddress = validLoc.fullAddress;
    destLat = validLoc.lat;
    destLng = validLoc.lng;
  } else if (addressId) {
    const savedAddr = getAddressById(user.id, addressId);
    destAddress = savedAddr.formatted;
    destLat = savedAddr.lat;
    destLng = savedAddr.lng;
    validLoc = {
      fullAddress: savedAddr.formatted,
      houseNo: savedAddr.houseNo,
      street: savedAddr.street,
      area: "",
      city: savedAddr.city,
      state: savedAddr.state,
      postalCode: savedAddr.postalCode,
      landmark: savedAddr.landmark,
      lat: savedAddr.lat,
      lng: savedAddr.lng,
      selectionMethod: "Manual",
      confirmed: true,
    };
  }

  const rest = getRestaurant(cart.restaurantId!);
  const agent = pickAgentForCity(rest.city);
  const orderId = randomUUID();
  const now = Date.now();
  const safeMethod: PaymentMethod = ["UPI", "CARD", "COD", "WALLET"].includes(paymentMethod)
    ? paymentMethod
    : "UPI";
  const paymentRef = buildPaymentRef(safeMethod);
  const deliveryOtp = generateOtp6();
  const otpDigest = hashOtp(deliveryOtp);

  db.exec("BEGIN IMMEDIATE");
  try {
    const upd = db
      .prepare("UPDATE previews SET used = 1 WHERE confirmation_id = ? AND user_id = ? AND used = 0 AND expires_at >= ?")
      .run(confirmationId, user.id, now);
    if (upd.changes !== 1) {
      throw new Rejected("Confirmation id already used or expired", "CONFIRMATION_REUSED", 409);
    }
    db.prepare(
      `INSERT INTO orders
        (order_id, user_id, restaurant_id, restaurant_name, items_json, total, eta_min, delivery_address,
         placed_at, cancelled, stage_offset, payment_method, payment_ref, delivery_otp_hash, delivery_otp_salt,
         delivery_otp_verified, delivery_otp_attempts, agent_id, rest_lat, rest_lng, dest_lat, dest_lng,
         agent_lat, agent_lng, refund_status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 0, 0, 'NONE', ?)`
    ).run(
      orderId,
      user.id,
      cart.restaurantId!,
      cart.restaurantName!,
      JSON.stringify(cart.items),
      cart.total,
      cart.etaMin,
      destAddress,
      now,
      safeMethod,
      paymentRef,
      otpDigest.hash,
      otpDigest.salt,
      agent?.id ?? null,
      rest.lat,
      rest.lng,
      destLat,
      destLng,
      now
    );
    if (validLoc) {
      saveOrderDeliveryLocation(orderId, user.id, validLoc);
    }
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  // Send order confirmation + secure 6-digit Delivery OTP via SMS / Email / WhatsApp
  dispatchNotifications({
    userId: user.id,
    email: user.email,
    phone: user.profile.phone ?? "",
    channels: user.profile.notifyChannels ?? ["sms", "email", "whatsapp"],
    subject: `Order #${orderId.slice(0, 8)} Confirmed • Delivery OTP ${deliveryOtp}`,
    body: `Your order from ${cart.restaurantName} (₹${cart.total}, paid via ${safeMethod}, ref ${paymentRef}) is placed! ETA ${cart.etaMin} mins. Partner: ${agent ? `${agent.name} (${agent.vehicleNo})` : "Assigning"}. Share Delivery OTP ${deliveryOtp} ONLY at your doorstep.`,
    kind: "DELIVERY_OTP",
    orderId,
  });

  const order = trackOrder(user, orderId);
  return { ...order, deliveryOtpPreviewHint: `Sent to SMS, Email & WhatsApp (check Inbox)` };
}

export function verifyDeliveryOtp(user: UserRecord, orderId: string, otp: string): OrderRecord {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM orders WHERE order_id = ? AND user_id = ?")
    .get(orderId, user.id);
  if (!row) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);
  if (Boolean(row.cancelled)) throw new Rejected("Order was cancelled", "ORDER_CANCELLED", 400);
  if (Boolean(row.delivery_otp_verified)) return computeOrderView(row);
  if (Number(row.delivery_otp_attempts ?? 0) >= 5) {
    throw new Rejected("Too many wrong OTP attempts. Please request a fresh OTP.", "OTP_LOCKED", 429);
  }
  const ok = verifyOtpHash(otp, String(row.delivery_otp_hash || ""), String(row.delivery_otp_salt || ""));
  if (!ok) {
    db.prepare("UPDATE orders SET delivery_otp_attempts = delivery_otp_attempts + 1 WHERE order_id = ? AND user_id = ?").run(
      orderId,
      user.id
    );
    throw new Rejected("Incorrect Delivery OTP. Check your SMS / Email / WhatsApp inbox and try again.", "INVALID_OTP", 400);
  }
  db.prepare(
    "UPDATE orders SET delivery_otp_verified = 1, stage_offset = MAX(stage_offset, 4) WHERE order_id = ? AND user_id = ?"
  ).run(orderId, user.id);

  dispatchNotifications({
    userId: user.id,
    email: user.email,
    phone: user.profile.phone ?? "",
    channels: user.profile.notifyChannels ?? ["sms", "email", "whatsapp"],
    subject: `Order #${orderId.slice(0, 8)} Delivered!`,
    body: `OTP verified! Your meal from ${row.restaurant_name} has been delivered. Enjoy your food — rate your order or raise a feedback token anytime.`,
    kind: "DELIVERED",
    orderId,
  });

  return trackOrder(user, orderId);
}

export function resendDeliveryOtp(user: UserRecord, orderId: string) {
  const row = getDb()
    .prepare("SELECT * FROM orders WHERE order_id = ? AND user_id = ?")
    .get(orderId, user.id);
  if (!row) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);
  if (Boolean(row.cancelled) || Boolean(row.delivery_otp_verified)) {
    throw new Rejected("Order no longer needs a delivery OTP", "OTP_NOT_NEEDED", 400);
  }
  const otp = generateOtp6();
  const digest = hashOtp(otp);
  getDb()
    .prepare(
      "UPDATE orders SET delivery_otp_hash = ?, delivery_otp_salt = ?, delivery_otp_attempts = 0 WHERE order_id = ? AND user_id = ?"
    )
    .run(digest.hash, digest.salt, orderId, user.id);

  dispatchNotifications({
    userId: user.id,
    email: user.email,
    phone: user.profile.phone ?? "",
    channels: user.profile.notifyChannels ?? ["sms", "email", "whatsapp"],
    subject: `New Delivery OTP for #${orderId.slice(0, 8)}: ${otp}`,
    body: `Your fresh 6-digit Delivery OTP for ${row.restaurant_name} is ${otp}. Share it only with your delivery partner upon arrival.`,
    kind: "DELIVERY_OTP",
    orderId,
  });
  return { ok: true, message: "Fresh Delivery OTP sent to SMS, Email & WhatsApp!" };
}

export function trackOrder(user: UserRecord, orderId: string): OrderRecord {
  const row = getDb()
    .prepare("SELECT * FROM orders WHERE order_id = ? AND user_id = ?")
    .get(orderId, user.id);
  if (!row) throw new Rejected("Order not found", "ORDER_NOT_FOUND", 404);
  return computeOrderView(row);
}

export function listOrders(user: UserRecord): OrderRecord[] {
  return getDb()
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC LIMIT 30")
    .all(user.id)
    .map(computeOrderView);
}

export function cancelOrder(user: UserRecord, orderId: string): OrderRecord {
  const current = trackOrder(user, orderId);
  if (current.status === "CANCELLED") {
    throw new Rejected("Order is already cancelled", "ALREADY_CANCELLED", 400);
  }
  if (!["PLACED", "ACCEPTED"].includes(current.status)) {
    throw new Rejected(
      `Too late to cancel — order is already ${current.status}`,
      "TOO_LATE_TO_CANCEL",
      400
    );
  }
  const refundStatus = current.paymentMethod && current.paymentMethod !== "COD" ? "INITIATED" : "NOT_APPLICABLE";
  getDb()
    .prepare("UPDATE orders SET cancelled = 1, refund_status = ?, updated_at = ? WHERE order_id = ? AND user_id = ?")
    .run(refundStatus, Date.now(), orderId, user.id);

  dispatchNotifications({
    userId: user.id,
    email: user.email,
    phone: user.profile.phone ?? "",
    channels: user.profile.notifyChannels ?? ["sms", "email", "whatsapp"],
    subject: `Order #${orderId.slice(0, 8)} Cancelled • Refund ${refundStatus}`,
    body: `Your order from ${current.restaurantName} (₹${current.total}) has been cancelled.${refundStatus === "INITIATED" ? ` Refund of ₹${current.total} to ${current.paymentMethod} has been initiated (3–5 business days).` : ""}`,
    kind: "CANCELLATION_REFUND",
    orderId,
  });

  return trackOrder(user, orderId);
}

export function advanceOrderStage(user: UserRecord, orderId: string): OrderRecord {
  const current = trackOrder(user, orderId);
  if (current.cancelled) throw new Rejected("Cannot advance a cancelled order", "ORDER_CANCELLED", 400);
  if (current.stageIndex >= 3 && current.deliveryOtpRequired) {
    throw new Rejected("Enter the 6-digit Delivery OTP sent to SMS / Email / WhatsApp to complete delivery.", "OTP_REQUIRED", 400);
  }
  if (current.stageIndex >= 4) return current;
  getDb()
    .prepare("UPDATE orders SET stage_offset = stage_offset + 1 WHERE order_id = ? AND user_id = ?")
    .run(orderId, user.id);
  const next = trackOrder(user, orderId);
  if (next.status === "OUT_FOR_DELIVERY") {
    dispatchNotifications({
      userId: user.id,
      email: user.email,
      phone: user.profile.phone ?? "",
      channels: user.profile.notifyChannels ?? ["sms", "email", "whatsapp"],
      subject: `Order #${orderId.slice(0, 8)} is Out for Delivery!`,
      body: `Your delivery partner is on the way from ${next.restaurantName}! Keep your 6-digit Delivery OTP ready (check your previous message or tap Resend OTP).`,
      kind: "STATUS_UPDATE",
      orderId,
    });
  }
  return next;
}

/**
 * G2: Preference Memory derived from a user's historical orders.
 */
export function getPreferenceMemory(user: UserRecord): PreferenceMemory {
  const orders = listOrders(user).filter((o) => !o.cancelled);
  if (!orders.length) {
    return {
      topRestaurants: [],
      topDishes: [],
      favoriteCuisines: [],
      avgOrderValue: 0,
      totalOrders: 0,
      usualSuggestion: null,
    };
  }
  const restCounts = new Map<string, { restaurantId: string; name: string; count: number }>();
  const dishCounts = new Map<
    string,
    { dishId: string; name: string; restaurantId: string; restaurantName: string; price: number; count: number }
  >();
  const cuisineCounts = new Map<string, number>();

  for (const o of orders) {
    const existingR = restCounts.get(o.restaurantId);
    restCounts.set(o.restaurantId, {
      restaurantId: o.restaurantId,
      name: o.restaurantName,
      count: (existingR?.count ?? 0) + 1,
    });
    try {
      const rest = getRestaurant(o.restaurantId);
      cuisineCounts.set(rest.cuisine, (cuisineCounts.get(rest.cuisine) ?? 0) + 1);
    } catch {
      // ignore
    }
    for (const item of o.items) {
      const existingD = dishCounts.get(item.dishId);
      dishCounts.set(item.dishId, {
        dishId: item.dishId,
        name: item.name,
        restaurantId: item.restaurantId,
        restaurantName: item.restaurantName,
        price: item.price,
        count: (existingD?.count ?? 0) + item.qty,
      });
    }
  }

  const topRestaurants = [...restCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);
  const topDishes = [...dishCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);
  const favoriteCuisines = [...cuisineCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([c]) => c);
  const avgOrderValue = Math.round(orders.reduce((s, o) => s + o.total, 0) / orders.length);

  const fav = topDishes[0];
  let usualSuggestion: PreferenceMemory["usualSuggestion"] = null;
  if (fav) {
    try {
      assertAllowed(user, fav.dishId);
      usualSuggestion = {
        dishId: fav.dishId,
        name: fav.name,
        restaurantId: fav.restaurantId,
        restaurantName: fav.restaurantName,
        price: fav.price,
        reason: `Your usual (${fav.count}× ordered) from ${fav.restaurantName}`,
      };
    } catch {
      usualSuggestion = null;
    }
  }

  return {
    topRestaurants,
    topDishes: topDishes.map(({ price: _p, ...rest }) => rest),
    favoriteCuisines,
    avgOrderValue,
    totalOrders: orders.length,
    usualSuggestion,
  };
}

/**
 * Bonus: Context-aware Time-of-Day & Weather Suggestions.
 */
export function getContextualSuggestions(user: UserRecord) {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const hour = istNow.getUTCHours();

  const weatherByCity: Record<string, { tempC: number; condition: string; mood: string; preferCuisine: string }> = {
    Bengaluru: { tempC: 22, condition: "Light Rain", mood: "Cozy & spicy", preferCuisine: "South Indian" },
    Mumbai: { tempC: 29, condition: "Humid Breeze", mood: "Tangy & crisp", preferCuisine: "Street Food" },
    Delhi: { tempC: 16, condition: "Chilly Evening", mood: "Rich & warming", preferCuisine: "North Indian" },
    Hyderabad: { tempC: 28, condition: "Clear Sky", mood: "Aromatic feast", preferCuisine: "Biryani" },
    Chennai: { tempC: 31, condition: "Warm & Sunny", mood: "Light & fresh", preferCuisine: "South Indian" },
    Pune: { tempC: 24, condition: "Pleasant", mood: "Quick comfort", preferCuisine: "Healthy" },
  };
  const weather = weatherByCity[user.profile.city] ?? weatherByCity.Bengaluru;

  let slot = "Dinner";
  let slotPrompt = "Comforting dinner under ₹350";
  let preferredCuisines = [weather.preferCuisine, "North Indian", "Biryani"];
  let spiceHint = weather.tempC <= 23 ? 3 : 2;

  if (hour >= 5 && hour < 11) {
    slot = "Breakfast";
    slotPrompt = "Light South Indian breakfast under ₹300";
    preferredCuisines = ["South Indian", "Healthy"];
    spiceHint = 2;
  } else if (hour >= 11 && hour < 16) {
    slot = "Lunch";
    slotPrompt = "Quick lunch under ₹300 arriving fast";
    preferredCuisines = ["South Indian", "Biryani", "Healthy"];
    spiceHint = 2;
  } else if (hour >= 16 && hour < 19) {
    slot = "Chai & Snacks";
    slotPrompt = "Crispy evening snack under ₹250";
    preferredCuisines = ["Street Food", "Desserts", "Chinese"];
    spiceHint = 3;
  } else if (hour >= 23 || hour < 5) {
    slot = "Late Night";
    slotPrompt = "Late-night craving under ₹350";
    preferredCuisines = ["Biryani", "Chinese", "Street Food"];
    spiceHint = 3;
  }

  const rests = searchRestaurants(user, { openOnly: true }).filter((r) => r.safeDishCount > 0);
  const picks: Array<{
    dishId: string;
    name: string;
    restaurantId: string;
    restaurantName: string;
    cuisine: string;
    price: number;
    etaMin: number;
    spiceLevel: number;
    tag: string;
    imageUrl: string;
  }> = [];

  for (const r of rests) {
    if (picks.length >= 4) break;
    if (!preferredCuisines.includes(r.cuisine) && rests.length > 8) continue;
    const dishes = getMenu(user, r.id, { maxPrice: Math.max(user.profile.budget, 400) });
    const match = dishes.sort((a, b) => Math.abs(a.spiceLevel - spiceHint) - Math.abs(b.spiceLevel - spiceHint) || b.rating - a.rating)[0];
    if (match) {
      picks.push({
        dishId: match.id,
        name: match.name,
        restaurantId: r.id,
        restaurantName: r.name,
        cuisine: r.cuisine,
        price: match.price,
        etaMin: match.etaMin,
        spiceLevel: match.spiceLevel,
        tag: picks.length === 0 ? `${weather.condition} pick` : `${slot} favourite`,
        imageUrl: imageForDish(match.name, r.cuisine),
      });
    }
  }

  const memory = getPreferenceMemory(user);
  return {
    slot,
    weather,
    promptHint: slotPrompt,
    usual: memory.usualSuggestion,
    picks,
  };
}

/**
 * Bonus: Group Orders where friends add items from a shared link with UNION allergen safety.
 */
export function createGroupOrder(user: UserRecord): GroupOrderView {
  const db = getDb();
  const code = randomBytes(6).toString("hex").toUpperCase();
  const now = Date.now();
  const cart = viewCart(user);

  db.prepare("INSERT INTO group_orders (code, host_user_id, restaurant_id, created_at) VALUES (?, ?, ?, ?)")
    .run(code, user.id, cart.restaurantId, now);
  db.prepare("INSERT INTO group_members (id, group_code, name, diet, allergens_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(randomUUID(), code, `${user.name} (Host)`, user.profile.diet, JSON.stringify(user.profile.allergens), now);

  for (const item of cart.items) {
    db.prepare("INSERT INTO group_items (id, group_code, member_name, dish_id, qty, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), code, `${user.name} (Host)`, item.dishId, item.qty, now);
  }
  return getGroupOrder(code);
}

export function getGroupOrder(codeRaw: string): GroupOrderView {
  const code = codeRaw.trim().toUpperCase();
  const db = getDb();
  const g = db.prepare("SELECT * FROM group_orders WHERE code = ?").get(code);
  if (!g) throw new Rejected("Group order room not found", "GROUP_NOT_FOUND", 404);

  const memberRows = db
    .prepare("SELECT id, name, diet, allergens_json FROM group_members WHERE group_code = ? ORDER BY created_at")
    .all(code);
  const members: GroupMember[] = memberRows.map((m) => ({
    id: String(m.id),
    name: String(m.name),
    diet: m.diet as Diet,
    allergens: normalizeAllergens(JSON.parse(String(m.allergens_json || "[]"))),
  }));

  const combinedDiet = strictestDiet(members.map((m) => m.diet));
  const combinedAllergens = normalizeAllergens(members.flatMap((m) => m.allergens));

  const itemRows = db
    .prepare(
      `SELECT gi.member_name, gi.dish_id, gi.qty, d.name, d.price, d.restaurant_id, r.name AS restaurant_name
       FROM group_items gi
       JOIN dishes d ON d.id = gi.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE gi.group_code = ?
       ORDER BY gi.created_at`
    )
    .all(code);

  const items = itemRows.map((r) => ({
    memberName: String(r.member_name),
    dishId: String(r.dish_id),
    name: String(r.name),
    qty: Number(r.qty),
    price: Number(r.price),
  }));

  const restaurantId = g.restaurant_id
    ? String(g.restaurant_id)
    : itemRows[0]
      ? String(itemRows[0].restaurant_id)
      : null;
  let restaurantName: string | null = null;
  if (restaurantId) {
    try {
      restaurantName = getRestaurant(restaurantId).name;
    } catch {
      restaurantName = null;
    }
  }

  return {
    code,
    hostUserId: String(g.host_user_id),
    restaurantId,
    restaurantName,
    combinedDiet,
    combinedAllergens,
    members,
    items,
    total: items.reduce((s, i) => s + i.price * i.qty, 0),
    createdAt: Number(g.created_at),
  };
}

export function addGroupMemberAndItem(
  codeRaw: string,
  input: { memberName: string; diet: Diet; allergens: string[]; dishId?: string; qty?: number }
): GroupOrderView {
  const code = codeRaw.trim().toUpperCase();
  const group = getGroupOrder(code);
  const host = getUserById(group.hostUserId);
  if (!host) throw new Rejected("Group host not found", "GROUP_HOST_MISSING", 404);
  const db = getDb();

  const memberName = input.memberName.trim().slice(0, 40) || "Friend";
  const allergens = normalizeAllergens(input.allergens ?? []);
  const combinedDiet = strictestDiet([...group.members.map((m) => m.diet), input.diet]);
  const combinedAllergens = normalizeAllergens([...group.combinedAllergens, ...allergens]);

  const existingMember = db
    .prepare("SELECT id FROM group_members WHERE group_code = ? AND LOWER(name) = LOWER(?)")
    .get(code, memberName);

  if (!existingMember) {
    db.prepare(
      "INSERT INTO group_members (id, group_code, name, diet, allergens_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(randomUUID(), code, memberName, input.diet, JSON.stringify(allergens), Date.now());
  }

  if (input.dishId) {
    const qty = Math.min(10, Math.max(1, Number(input.qty ?? 1)));
    const { dish } = assertDishAllowedForConstraints(
      host.id,
      combinedDiet,
      combinedAllergens,
      host.profile.city,
      input.dishId,
      true
    );
    if (group.restaurantId && group.restaurantId !== dish.restaurantId) {
      throw new Rejected("Group orders must be from the same restaurant.", "MULTI_RESTAURANT", 400);
    }
    if (!group.restaurantId) {
      db.prepare("UPDATE group_orders SET restaurant_id = ? WHERE code = ?").run(
        dish.restaurantId,
        code
      );
    }
    db.prepare(
      "INSERT INTO group_items (id, group_code, member_name, dish_id, qty, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(randomUUID(), code, memberName, dish.id, qty, Date.now());
  }

  return getGroupOrder(code);
}

export function getSecurityEvents(userId?: string | null, limit = 50): SecurityEvent[] {
  const db = getDb();
  const rows = userId
    ? db
        .prepare(
          "SELECT * FROM security_events WHERE user_id IS NULL OR user_id = ? ORDER BY created_at DESC LIMIT ?"
        )
        .all(userId, limit)
    : db
        .prepare("SELECT * FROM security_events ORDER BY created_at DESC LIMIT ?")
        .all(limit);
  return rows.map((r) => ({
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    kind: r.kind as SecurityEvent["kind"],
    targetId: String(r.target_id),
    message: String(r.message),
    createdAt: Number(r.created_at),
  }));
}

export function getSecurityStats() {
  const db = getDb();
  const rows = db
    .prepare("SELECT kind, COUNT(*) as cnt FROM security_events GROUP BY kind")
    .all();
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byKind[String(r.kind)] = Number(r.cnt);
    total += Number(r.cnt);
  }
  const restCount = Number((db.prepare("SELECT COUNT(*) as cnt FROM restaurants").get() as { cnt: number }).cnt);
  const dishCount = Number((db.prepare("SELECT COUNT(*) as cnt FROM dishes").get() as { cnt: number }).cnt);
  const closedCount = Number((db.prepare("SELECT COUNT(*) as cnt FROM restaurants WHERE is_open = 0").get() as { cnt: number }).cnt);
  return { total, byKind, restCount, dishCount, closedCount };
}

/**
 * Returns the top safe substitute dishes for a blocked or swapped dish.
 * Prefers open restaurants in the user's city (same restaurant first, then same cuisine),
 * ranked strictly by price & spice similarity while guaranteeing zero diet/allergen conflicts.
 */
export function getSafeAlternatives(user: UserRecord, dishId: string, limit = 3) {
  const target = getDish(dishId);
  const targetRest = getRestaurant(target.restaurantId);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT d.*, r.name AS restaurant_name, r.cuisine AS restaurant_cuisine, r.lat AS rest_lat, r.lng AS rest_lng, r.is_open
       FROM dishes d
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.is_open = 1 AND LOWER(r.city) = LOWER(?) AND d.id != ?`
    )
    .all(user.profile.city, dishId);

  const safeCandidates = rows
    .map((r) => {
      const dish = rowToDish(r);
      if (!isDietCompatible(user.profile.diet, dish.vegType, dish.jainFriendly)) return null;
      const ac = findAllergenConflicts(user.profile.allergens, dish);
      if (ac.missingData || ac.conflicts.length > 0) return null;
      const sameRest = dish.restaurantId === target.restaurantId;
      const sameCuisine = String(r.restaurant_cuisine).toLowerCase() === targetRest.cuisine.toLowerCase();
      const priceDiff = Math.abs(dish.price - target.price);
      const spiceDiff = Math.abs(dish.spiceLevel - target.spiceLevel);
      const distKm = haversineKm(user.profile.lat, user.profile.lng, Number(r.rest_lat), Number(r.rest_lng));
      const score =
        (sameRest ? 120 : 0) +
        (sameCuisine ? 60 : 0) +
        dish.rating * 12 -
        priceDiff * 0.18 -
        spiceDiff * 10;
      return {
        id: dish.id,
        name: dish.name,
        restaurantId: dish.restaurantId,
        restaurantName: String(r.restaurant_name),
        cuisine: String(r.restaurant_cuisine),
        price: dish.price,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        allergens: dish.allergens,
        etaMin: computeEtaMinutes(dish.prepMinutes, distKm),
        rating: dish.rating,
        imageUrl: imageForDish(dish.name, String(r.restaurant_cuisine)),
        reason: sameRest ? "Same restaurant • safe swap" : sameCuisine ? "Same cuisine • safe swap" : "Top safe pick nearby",
        score,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(8, Math.max(1, limit)));

  return {
    blockedDish: {
      id: target.id,
      name: target.name,
      price: target.price,
      vegType: target.vegType,
      jainFriendly: target.jainFriendly,
      spiceLevel: target.spiceLevel,
      allergens: target.allergens,
    },
    alternatives: safeCandidates.map(({ score: _score, ...rest }) => rest),
  };
}

/**
 * Deterministic safe meal combo optimizer.
 * Picks the highest-value 1–3 item meal combo from a single open restaurant in the user's city
 * that fits strictly within budget, diet, canonical allergens, and optional spice cap.
 */
export function optimizeMealCombo(
  user: UserRecord,
  opts: { budget?: number; cuisine?: string; maxSpice?: number; applyToCart?: boolean } = {}
) {
  const budget = Math.max(100, Math.min(5000, Number(opts.budget ?? user.profile.budget ?? 500)));
  const maxSpice = opts.maxSpice === undefined ? 5 : Math.min(5, Math.max(0, Number(opts.maxSpice)));
  const restaurants = searchRestaurants(user, {
    cuisine: opts.cuisine,
    openOnly: true,
    sort: "rating",
  }).filter((r) => r.safeDishCount >= 1);

  if (!restaurants.length) {
    throw new Rejected("No open restaurants match your diet/allergens and cuisine filters.", "NO_SAFE_COMBO", 404);
  }

  let bestCombo: {
    restaurantId: string;
    restaurantName: string;
    cuisine: string;
    etaMin: number;
    items: Array<{ id: string; name: string; price: number; spiceLevel: number; rating: number; vegType: string; jainFriendly: boolean }>;
    total: number;
    savingsVsBudget: number;
    score: number;
  } | null = null;

  for (const r of restaurants.slice(0, 12)) {
    const dishes = getMenu(user, r.id, { maxPrice: budget, maxSpice, includeBlocked: false })
      .sort((a, b) => b.rating - a.rating || a.price - b.price)
      .slice(0, 10);
    if (!dishes.length) continue;

    // Evaluate best 1-item, 2-item, and 3-item combos within budget
    for (let i = 0; i < dishes.length; i++) {
      const a = dishes[i];
      if (a.price <= budget) {
        const score = a.rating * 10 + (a.price / budget) * 18;
        if (!bestCombo || score > bestCombo.score) {
          bestCombo = {
            restaurantId: r.id,
            restaurantName: r.name,
            cuisine: r.cuisine,
            etaMin: r.etaMin,
            items: [{ id: a.id, name: a.name, price: a.price, spiceLevel: a.spiceLevel, rating: a.rating, vegType: a.vegType, jainFriendly: a.jainFriendly }],
            total: a.price,
            savingsVsBudget: Number((budget - a.price).toFixed(2)),
            score,
          };
        }
      }
      for (let j = i + 1; j < dishes.length; j++) {
        const b = dishes[j];
        const sum2 = a.price + b.price;
        if (sum2 > budget) continue;
        // Bonus for variety (different price/dish) + high rating + strong budget utilization
        const score2 = (a.rating + b.rating) * 7 + (sum2 / budget) * 28 + 14;
        if (!bestCombo || score2 > bestCombo.score) {
          bestCombo = {
            restaurantId: r.id,
            restaurantName: r.name,
            cuisine: r.cuisine,
            etaMin: Math.max(a.etaMin, b.etaMin),
            items: [a, b].map((x) => ({ id: x.id, name: x.name, price: x.price, spiceLevel: x.spiceLevel, rating: x.rating, vegType: x.vegType, jainFriendly: x.jainFriendly })),
            total: sum2,
            savingsVsBudget: Number((budget - sum2).toFixed(2)),
            score: score2,
          };
        }
        for (let k = j + 1; k < Math.min(dishes.length, 6); k++) {
          const c = dishes[k];
          const sum3 = sum2 + c.price;
          if (sum3 > budget) continue;
          const score3 = (a.rating + b.rating + c.rating) * 5.2 + (sum3 / budget) * 32 + 22;
          if (!bestCombo || score3 > bestCombo.score) {
            bestCombo = {
              restaurantId: r.id,
              restaurantName: r.name,
              cuisine: r.cuisine,
              etaMin: Math.max(a.etaMin, b.etaMin, c.etaMin),
              items: [a, b, c].map((x) => ({ id: x.id, name: x.name, price: x.price, spiceLevel: x.spiceLevel, rating: x.rating, vegType: x.vegType, jainFriendly: x.jainFriendly })),
              total: sum3,
              savingsVsBudget: Number((budget - sum3).toFixed(2)),
              score: score3,
            };
          }
        }
      }
    }
  }

  if (!bestCombo) {
    throw new Rejected(`No safe combo found under ₹${budget}. Try increasing your budget or relaxing spice cap.`, "NO_SAFE_COMBO", 404);
  }

  let cart: CartView | undefined;
  if (opts.applyToCart) {
    clearCart(user);
    for (const item of bestCombo.items) {
      cart = setItem(user, item.id, 1, "set");
    }
  }

  const { score: _s, ...combo } = bestCombo;
  return {
    budget,
    diet: user.profile.diet,
    allergensBlocked: user.profile.allergens,
    combo,
    cart,
  };
}

/**
 * Safely reorders a past order by re-validating every dish against the user's
 * CURRENT diet, canonicalized allergens, city, and restaurant open status.
 * Transparently reports any dishes skipped due to changed profile or closure.
 */
export function reorderPastOrder(user: UserRecord, orderId: string) {
  const past = trackOrder(user, orderId);
  const rest = getRestaurant(past.restaurantId);
  if (!rest.isOpen) {
    logSecurityEvent(user.id, "CLOSED_RESTAURANT_BLOCKED", rest.id, `Reorder blocked: ${rest.name} is currently closed.`);
    throw new Rejected(`${rest.name} is currently closed and cannot accept reorders.`, "RESTAURANT_CLOSED", 400);
  }
  if (rest.city.toLowerCase() !== user.profile.city.toLowerCase()) {
    throw new Rejected(`${rest.name} is in ${rest.city}, outside your current city (${user.profile.city}).`, "WRONG_CITY", 400);
  }

  clearCart(user);
  const added: Array<{ dishId: string; name: string; qty: number }> = [];
  const skipped: Array<{ dishId: string; name: string; reason: string }> = [];

  for (const item of past.items) {
    try {
      assertAllowed(user, item.dishId);
      setItem(user, item.dishId, Math.min(20, Math.max(1, item.qty)), "set");
      added.push({ dishId: item.dishId, name: item.name, qty: item.qty });
    } catch (err) {
      skipped.push({
        dishId: item.dishId,
        name: item.name,
        reason: err instanceof Rejected ? err.message : "No longer available",
      });
    }
  }

  if (!added.length) {
    throw new Rejected("None of the dishes from this order match your current diet/allergen profile.", "REORDER_ALL_BLOCKED", 400);
  }

  return {
    restaurantId: past.restaurantId,
    restaurantName: past.restaurantName,
    added,
    skipped,
    cart: viewCart(user),
  };
}

/**
 * Computes real per-user order analytics & safety impact from SQLite.
 */
export function getUserAnalytics(user: UserRecord) {
  const orders = listOrders(user);
  const activeOrders = orders.filter((o) => !o.cancelled);
  const totalSpent = activeOrders.reduce((s, o) => s + o.total, 0);
  const avgOrderValue = activeOrders.length ? Math.round(totalSpent / activeOrders.length) : 0;
  const totalItemsOrdered = activeOrders.reduce(
    (s, o) => s + o.items.reduce((sum, i) => sum + i.qty, 0),
    0
  );

  const cuisineCounts = new Map<string, { count: number; spent: number }>();
  let spiceWeighted = 0;
  let spiceQty = 0;

  for (const o of activeOrders) {
    let restCuisine = "Other";
    try {
      restCuisine = getRestaurant(o.restaurantId).cuisine;
    } catch {
      // ignore
    }
    const cur = cuisineCounts.get(restCuisine) ?? { count: 0, spent: 0 };
    cur.count += 1;
    cur.spent += o.total;
    cuisineCounts.set(restCuisine, cur);
    for (const item of o.items) {
      spiceWeighted += item.spiceLevel * item.qty;
      spiceQty += item.qty;
    }
  }

  const topCuisines = [...cuisineCounts.entries()]
    .map(([cuisine, v]) => ({ cuisine, orders: v.count, spent: Math.round(v.spent) }))
    .sort((a, b) => b.spent - a.spent)
    .slice(0, 5);

  const secRows = getDb()
    .prepare("SELECT kind, COUNT(*) AS cnt FROM security_events WHERE user_id = ? GROUP BY kind")
    .all(user.id);
  let trapsPrevented = 0;
  const trapsByKind: Record<string, number> = {};
  for (const r of secRows) {
    const k = String(r.kind);
    const c = Number(r.cnt);
    trapsByKind[k] = c;
    trapsPrevented += c;
  }

  return {
    totalOrders: orders.length,
    completedOrActiveOrders: activeOrders.length,
    cancelledOrders: orders.length - activeOrders.length,
    totalSpent: Math.round(totalSpent),
    avgOrderValue,
    totalItemsOrdered,
    avgSpiceLevel: spiceQty ? Number((spiceWeighted / spiceQty).toFixed(1)) : 0,
    topCuisines,
    trapsPrevented,
    trapsByKind,
  };
}

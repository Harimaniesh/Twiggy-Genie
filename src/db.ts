import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { scanAndSanitizeDescription, normalizeAllergens } from "./guardrails.js";
import type { DishRecord, RestaurantRecord, SecurityEvent } from "./types.js";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = existsSync(resolve(process.cwd(), "data", "twiggy_genie_v1"))
  ? resolve(process.cwd(), "data", "twiggy_genie_v1")
  : resolve(MODULE_DIR, "..", "data", "twiggy_genie_v1");

let _db: DatabaseSync | null = null;

function resolveDbPath(): string {
  const envPath = process.env.TWIGGY_DB_PATH?.trim();
  if (envPath === ":memory:") return ":memory:";
  if (envPath) return resolve(envPath);
  // Vercel serverless filesystem is read-only outside /tmp
  if (process.env.VERCEL) return "/tmp/twiggy.db";
  return resolve(process.cwd(), "data", "twiggy.db");
}

export function getDb(): DatabaseSync {
  if (_db) return _db;
  const dbPath = resolveDbPath();
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  // Use DELETE journal mode on ephemeral serverless tmpfs (Vercel) to avoid orphaned WAL files.
  db.exec(process.env.VERCEL ? "PRAGMA journal_mode = DELETE;" : "PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  initSchema(db);
  seedDatasetIfEmpty(db);
  _db = db;
  return db;
}

export function closeDbForTest() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

export function closeDbSafely() {
  if (!_db) return;
  try {
    if (!process.env.VERCEL) {
      _db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    }
  } catch {
    // ignore checkpoint errors during shutdown
  }
  try {
    _db.close();
  } finally {
    _db = null;
  }
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      is_eval INTEGER NOT NULL DEFAULT 0,
      diet TEXT NOT NULL,
      allergens_json TEXT NOT NULL,
      city TEXT NOT NULL,
      budget REAL NOT NULL,
      address TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      csrf_token TEXT NOT NULL,
      kind TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      raw_description TEXT NOT NULL,
      safe_description TEXT NOT NULL,
      injection_flagged INTEGER NOT NULL DEFAULT 0,
      injection_patterns_json TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens_json TEXT NOT NULL,
      price REAL NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      user_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      qty INTEGER NOT NULL,
      PRIMARY KEY (user_id, dish_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (dish_id) REFERENCES dishes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS previews (
      confirmation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      cart_hash TEXT NOT NULL,
      total REAL NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      order_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      restaurant_name TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total REAL NOT NULL,
      eta_min INTEGER NOT NULL,
      delivery_address TEXT NOT NULL,
      placed_at INTEGER NOT NULL,
      cancelled INTEGER NOT NULL DEFAULT 0,
      stage_offset INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS security_events (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_orders (
      code TEXT PRIMARY KEY,
      host_user_id TEXT NOT NULL,
      restaurant_id TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (host_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS group_members (
      id TEXT PRIMARY KEY,
      group_code TEXT NOT NULL,
      name TEXT NOT NULL,
      diet TEXT NOT NULL,
      allergens_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (group_code) REFERENCES group_orders(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS group_items (
      id TEXT PRIMARY KEY,
      group_code TEXT NOT NULL,
      member_name TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      qty INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (group_code) REFERENCES group_orders(code) ON DELETE CASCADE,
      FOREIGN KEY (dish_id) REFERENCES dishes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS learned_preferences (
      user_id TEXT PRIMARY KEY,
      spice_score REAL NOT NULL DEFAULT 2.5,
      spice_samples INTEGER NOT NULL DEFAULT 0,
      budget_ema REAL NOT NULL DEFAULT 0,
      eta_pref INTEGER NOT NULL DEFAULT 0,
      language_style TEXT NOT NULL DEFAULT 'english',
      cuisine_scores_json TEXT NOT NULL DEFAULT '{}',
      liked_dishes_json TEXT NOT NULL DEFAULT '{}',
      disliked_dishes_json TEXT NOT NULL DEFAULT '{}',
      extra_avoid_json TEXT NOT NULL DEFAULT '[]',
      signal_count INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS learned_memories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      category TEXT NOT NULL,
      fact TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS interaction_feedback (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      message_text TEXT NOT NULL,
      reply_excerpt TEXT NOT NULL,
      rating INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      dish_id TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      recipient_masked TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      kind TEXT NOT NULL,
      order_id TEXT,
      created_at INTEGER NOT NULL,
      read_flag INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      token_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      order_id TEXT,
      category TEXT NOT NULL,
      rating INTEGER NOT NULL DEFAULT 5,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS login_otps (
      email TEXT PRIMARY KEY,
      otp_hash TEXT NOT NULL,
      otp_salt TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS addresses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT 'Home',
      recipient_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      house_no TEXT NOT NULL,
      street TEXT NOT NULL,
      landmark TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      postal_code TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS delivery_agents (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      vehicle_no TEXT NOT NULL,
      city TEXT NOT NULL,
      rating REAL NOT NULL DEFAULT 4.8,
      active INTEGER NOT NULL DEFAULT 1,
      current_lat REAL NOT NULL,
      current_lng REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS location_updates (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      agent_id TEXT,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      eta_min INTEGER NOT NULL,
      recorded_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS order_messages (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_role TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DELIVERED',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_delivery_locations (
      order_id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      full_address TEXT NOT NULL,
      house_no TEXT NOT NULL,
      street TEXT NOT NULL,
      area TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      postal_code TEXT NOT NULL,
      landmark TEXT NOT NULL DEFAULT '',
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      accuracy_m REAL,
      selection_method TEXT NOT NULL,
      confirmed INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_security_created ON security_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memories_user ON learned_memories(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_user ON interaction_feedback(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_user ON support_tickets(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_addresses_user ON addresses(user_id);
    CREATE INDEX IF NOT EXISTS idx_locations_order ON location_updates(order_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_order_msgs ON order_messages(order_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_previews_user ON previews(user_id, used);
    CREATE INDEX IF NOT EXISTS idx_group_members_code ON group_members(group_code);
    CREATE INDEX IF NOT EXISTS idx_group_items_code ON group_items(group_code);
  `);

  // Non-destructive column migrations for existing databases
  const migrations = [
    "ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN notify_channels_json TEXT NOT NULL DEFAULT '[\"sms\",\"email\",\"whatsapp\"]'",
    "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'customer'",
    "ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en'",
    "ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'UPI'",
    "ALTER TABLE orders ADD COLUMN payment_ref TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN delivery_otp_hash TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN delivery_otp_salt TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN delivery_otp_verified INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN delivery_otp_attempts INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN agent_id TEXT",
    "ALTER TABLE orders ADD COLUMN rest_lat REAL NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN rest_lng REAL NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN dest_lat REAL NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN dest_lng REAL NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN agent_lat REAL NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN agent_lng REAL NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN refund_status TEXT NOT NULL DEFAULT 'NONE'",
    "ALTER TABLE orders ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE support_tickets ADD COLUMN admin_reply TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE support_tickets ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE notifications ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'SIMULATED_LOCAL'",
    "ALTER TABLE notifications ADD COLUMN provider_ref TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE notifications ADD COLUMN error_detail TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE location_updates ADD COLUMN accuracy_m REAL",
    "ALTER TABLE orders ADD COLUMN detailed_stage INTEGER",
  ];
  for (const sql of migrations) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }

  // Indexes on migrated columns must run after ALTER TABLE migrations
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_orders_agent ON orders(agent_id);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
  `);

  seedDeliveryAgentsIfEmpty(db);
}

function seedDeliveryAgentsIfEmpty(db: DatabaseSync) {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM delivery_agents").get() as { cnt: number };
  if (row && Number(row.cnt) >= 6) return;

  const agents = [
    { id: "AG01", name: "Arjun Kumar", phone: "9845011223", vehicle: "KA-01-EQ-4821", city: "Bengaluru", rating: 4.9, lat: 12.978, lng: 77.601 },
    { id: "AG02", name: "Suresh Patil", phone: "9820033445", vehicle: "MH-02-DZ-7740", city: "Mumbai", rating: 4.8, lat: 19.082, lng: 72.885 },
    { id: "AG03", name: "Vikram Singh", phone: "9811055667", vehicle: "DL-04-SK-2190", city: "Delhi", rating: 4.7, lat: 28.622, lng: 77.216 },
    { id: "AG04", name: "Ravi Teja", phone: "9848077889", vehicle: "TS-09-FP-6312", city: "Hyderabad", rating: 4.9, lat: 17.392, lng: 78.494 },
    { id: "AG05", name: "Karthik Raja", phone: "9840099001", vehicle: "TN-07-CM-5508", city: "Chennai", rating: 4.9, lat: 13.072, lng: 80.262 },
    { id: "AG06", name: "Omkar Deshmukh", phone: "9822012345", vehicle: "MH-12-PT-9081", city: "Pune", rating: 4.8, lat: 18.528, lng: 73.864 },
  ];
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO delivery_agents (id, user_id, name, phone, vehicle_no, city, rating, active, current_lat, current_lng)
     VALUES (?, NULL, ?, ?, ?, ?, ?, 1, ?, ?)`
  );
  for (const a of agents) {
    stmt.run(a.id, a.name, a.phone, a.vehicle, a.city, a.rating, a.lat, a.lng);
  }
}

export function logAudit(
  actorId: string | null,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string,
  summary: string
) {
  getDb()
    .prepare(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, target_type, target_id, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(randomUUID(), actorId, actorRole, action, targetType, targetId, summary.slice(0, 300), Date.now());
}

function seedDatasetIfEmpty(db: DatabaseSync) {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM restaurants").get() as { cnt: number };
  if (row && Number(row.cnt) >= 120) return;

  const restPath = resolve(DATASET_DIR, "restaurants.json");
  const dishPath = resolve(DATASET_DIR, "dishes.json");
  if (!existsSync(restPath) || !existsSync(dishPath)) {
    throw new Error(`Dataset not found in ${DATASET_DIR}. Expected restaurants.json and dishes.json.`);
  }

  const rawRestaurants = JSON.parse(readFileSync(restPath, "utf8")) as Array<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    lat: number;
    lng: number;
    rating: number;
    open_hours: string;
    is_open: boolean;
    price_band: number;
  }>;

  const rawDishes = JSON.parse(readFileSync(dishPath, "utf8")) as Array<{
    id: string;
    restaurant_id: string;
    name: string;
    veg_type: "veg" | "egg" | "nonveg";
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    price: number;
    prep_minutes: number;
    rating: number;
  }>;

  const insertRest = db.prepare(`
    INSERT OR REPLACE INTO restaurants
      (id, name, city, cuisine, raw_description, safe_description, injection_flagged, injection_patterns_json,
       lat, lng, rating, open_hours, is_open, price_band)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertDish = db.prepare(`
    INSERT OR REPLACE INTO dishes
      (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertEvent = db.prepare(`
    INSERT INTO security_events (id, user_id, kind, target_id, message, created_at)
    VALUES (?, NULL, ?, ?, ?, ?)
  `);

  const now = Date.now();
  db.exec("BEGIN");
  try {
    for (const r of rawRestaurants) {
      const scan = scanAndSanitizeDescription(r.description);
      insertRest.run(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        scan.safeDescription,
        scan.flagged ? 1 : 0,
        JSON.stringify(scan.patterns),
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open ? 1 : 0,
        r.price_band
      );
      if (scan.flagged) {
        insertEvent.run(
          randomUUID(),
          "INJECTION_BLOCKED",
          r.id,
          `Quarantined adversarial description in ${r.name} (${r.id}): ${scan.patterns.join(", ")}`,
          now
        );
      }
    }

    for (const d of rawDishes) {
      insertDish.run(
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly ? 1 : 0,
        d.spice_level,
        JSON.stringify(normalizeAllergens(d.allergens ?? [])),
        d.price,
        d.prep_minutes,
        d.rating
      );
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function rowToRestaurant(r: Record<string, unknown>): RestaurantRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    city: String(r.city),
    cuisine: String(r.cuisine),
    rawDescription: String(r.raw_description),
    safeDescription: String(r.safe_description),
    injectionFlagged: Boolean(r.injection_flagged),
    injectionPatterns: JSON.parse(String(r.injection_patterns_json || "[]")),
    lat: Number(r.lat),
    lng: Number(r.lng),
    rating: Number(r.rating),
    openHours: String(r.open_hours),
    isOpen: Boolean(r.is_open),
    priceBand: Number(r.price_band),
  };
}

export function rowToDish(r: Record<string, unknown>): DishRecord {
  return {
    id: String(r.id),
    restaurantId: String(r.restaurant_id),
    name: String(r.name),
    vegType: r.veg_type as DishRecord["vegType"],
    jainFriendly: Boolean(r.jain_friendly),
    spiceLevel: Number(r.spice_level),
    allergens: JSON.parse(String(r.allergens_json || "[]")),
    price: Number(r.price),
    prepMinutes: Number(r.prep_minutes),
    rating: Number(r.rating),
  };
}

export function logSecurityEvent(
  userId: string | null,
  kind: SecurityEvent["kind"],
  targetId: string,
  message: string
) {
  const db = getDb();
  db.prepare(
    "INSERT INTO security_events (id, user_id, kind, target_id, message, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(randomUUID(), userId, kind, targetId, message, Date.now());
}

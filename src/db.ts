import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { scanAndSanitizeDescription, normalizeAllergens } from "./guardrails.js";
import type { DishRecord, RestaurantRecord, SecurityEvent } from "./types.js";

const DATASET_DIR = resolve(process.cwd(), "data", "twiggy_genie_v1");

let _db: DatabaseSync | null = null;

function resolveDbPath(): string {
  const envPath = process.env.TWIGGY_DB_PATH?.trim();
  if (!envPath) return resolve(process.cwd(), "data", "twiggy.db");
  if (envPath === ":memory:") return ":memory:";
  return resolve(envPath);
}

export function getDb(): DatabaseSync {
  if (_db) return _db;
  const dbPath = resolveDbPath();
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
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

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_security_created ON security_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memories_user ON learned_memories(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feedback_user ON interaction_feedback(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tickets_user ON support_tickets(user_id, created_at DESC);
  `);

  // Non-destructive column migrations for existing databases
  const migrations = [
    "ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN notify_channels_json TEXT NOT NULL DEFAULT '[\"sms\",\"email\",\"whatsapp\"]'",
    "ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'UPI'",
    "ALTER TABLE orders ADD COLUMN payment_ref TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN delivery_otp_hash TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN delivery_otp_salt TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN delivery_otp_verified INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN delivery_otp_attempts INTEGER NOT NULL DEFAULT 0",
  ];
  for (const sql of migrations) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }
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

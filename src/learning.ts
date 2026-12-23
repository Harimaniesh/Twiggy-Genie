import { randomUUID } from "node:crypto";
import { getDb, logSecurityEvent } from "./db.js";
import { scanAndSanitizeDescription, sanitizeUserPromptInput, normalizeAllergen } from "./guardrails.js";

export interface LearnedMemoryItem {
  id: string;
  category: "taste" | "cuisine" | "budget" | "timing" | "language" | "avoid" | "dish" | "feedback";
  fact: string;
  source: string;
  confidence: number;
  updatedAt: number;
}

export interface LearnedProfileView {
  spiceScore: number; // 0..5 continuous EMA
  spiceSamples: number;
  spiceLabel: string;
  budgetEma: number;
  etaPref: number;
  languageStyle: "english" | "hinglish";
  topCuisines: Array<{ cuisine: string; score: number }>;
  likedDishes: Array<{ name: string; count: number }>;
  dislikedDishes: Array<{ name: string; count: number }>;
  extraAvoid: string[];
  signalCount: number;
  feedbackPositive: number;
  feedbackNegative: number;
  memories: LearnedMemoryItem[];
  updatedAt: number;
}

export interface LearningEvent {
  category: LearnedMemoryItem["category"];
  summary: string;
}

interface RawPrefRow {
  spice_score: number;
  spice_samples: number;
  budget_ema: number;
  eta_pref: number;
  language_style: string;
  cuisine_scores_json: string;
  liked_dishes_json: string;
  disliked_dishes_json: string;
  extra_avoid_json: string;
  signal_count: number;
  updated_at: number;
}

function getOrCreatePrefRow(userId: string): RawPrefRow {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM learned_preferences WHERE user_id = ?")
    .get(userId) as unknown as RawPrefRow | undefined;
  if (row) return row;

  const now = Date.now();
  db.prepare(
    `INSERT INTO learned_preferences
      (user_id, spice_score, spice_samples, budget_ema, eta_pref, language_style,
       cuisine_scores_json, liked_dishes_json, disliked_dishes_json, extra_avoid_json, signal_count, updated_at)
     VALUES (?, 2.5, 0, 0, 0, 'english', '{}', '{}', '{}', '[]', 0, ?)`
  ).run(userId, now);

  return {
    spice_score: 2.5,
    spice_samples: 0,
    budget_ema: 0,
    eta_pref: 0,
    language_style: "english",
    cuisine_scores_json: "{}",
    liked_dishes_json: "{}",
    disliked_dishes_json: "{}",
    extra_avoid_json: "[]",
    signal_count: 0,
    updated_at: now,
  };
}

function savePrefRow(userId: string, row: RawPrefRow) {
  getDb()
    .prepare(
      `UPDATE learned_preferences
       SET spice_score = ?, spice_samples = ?, budget_ema = ?, eta_pref = ?, language_style = ?,
           cuisine_scores_json = ?, liked_dishes_json = ?, disliked_dishes_json = ?, extra_avoid_json = ?,
           signal_count = ?, updated_at = ?
       WHERE user_id = ?`
    )
    .run(
      Number(row.spice_score.toFixed(2)),
      row.spice_samples,
      Math.round(row.budget_ema),
      Math.round(row.eta_pref),
      row.language_style,
      row.cuisine_scores_json,
      row.liked_dishes_json,
      row.disliked_dishes_json,
      row.extra_avoid_json,
      row.signal_count,
      Date.now(),
      userId
    );
}

/**
 * Safely upserts an episodic memory note for a user.
 * Runs the prompt-injection firewall so untrusted data can NEVER poison agent memory.
 */
export function recordMemory(
  userId: string,
  category: LearnedMemoryItem["category"],
  rawFact: string,
  source: string,
  confidence = 0.7
): boolean {
  const cleaned = sanitizeUserPromptInput(rawFact).slice(0, 180);
  if (!cleaned) return false;
  const scan = scanAndSanitizeDescription(cleaned);
  if (scan.flagged) {
    logSecurityEvent(
      userId,
      "INJECTION_BLOCKED",
      "memory_firewall",
      `Blocked memory poisoning attempt (${scan.patterns.join(", ")}) from source: ${source}.`
    );
    return false;
  }

  const db = getDb();
  const existing = db
    .prepare("SELECT id, confidence FROM learned_memories WHERE user_id = ? AND category = ? AND LOWER(fact) = LOWER(?)")
    .get(userId, category, cleaned) as { id: string; confidence: number } | undefined;

  const now = Date.now();
  if (existing) {
    const nextConf = Math.min(0.99, Math.max(Number(existing.confidence), confidence) + 0.05);
    db.prepare("UPDATE learned_memories SET confidence = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
      Number(nextConf.toFixed(2)),
      now,
      existing.id,
      userId
    );
  } else {
    db.prepare(
      `INSERT INTO learned_memories (id, user_id, category, fact, source, confidence, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(randomUUID(), userId, category, cleaned, source.slice(0, 40), Number(confidence.toFixed(2)), now, now);

    // Cap episodic memory at 25 most recent items per user
    db.prepare(
      `DELETE FROM learned_memories
       WHERE user_id = ? AND id NOT IN (
         SELECT id FROM learned_memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT 25
       )`
    ).run(userId, userId);
  }
  return true;
}

export function deleteMemory(userId: string, memoryId: string): boolean {
  const res = getDb()
    .prepare("DELETE FROM learned_memories WHERE id = ? AND user_id = ?")
    .run(memoryId, userId);
  return res.changes > 0;
}

export function resetLearnedProfile(userId: string) {
  const db = getDb();
  db.prepare("DELETE FROM learned_preferences WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM learned_memories WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM interaction_feedback WHERE user_id = ?").run(userId);
}

const HINGLISH_MARKERS = /\b(ek|do|teen|chaar|bhejo|dikhao|chahiye|kar do|karo|teekha|tikha|kam|haan|nahi|mera|kya|khau|khaun|jaldi|andar|hata|badal|aur|bhookh|sasta)\b/i;

function bumpMap(rawJson: string, key: string, delta: number): Record<string, number> {
  const obj: Record<string, number> = JSON.parse(rawJson || "{}");
  if (!key) return obj;
  obj[key] = Number(((obj[key] ?? 0) + delta).toFixed(2));
  if (obj[key] <= 0) delete obj[key];
  return obj;
}

function updateSpice(row: RawPrefRow, targetSpice: number, weight = 0.35) {
  const clamped = Math.max(0, Math.min(5, targetSpice));
  row.spice_score =
    row.spice_samples === 0
      ? clamped
      : row.spice_score * (1 - weight) + clamped * weight;
  row.spice_samples += 1;
}

function spiceLabel(score: number, samples: number): string {
  if (samples === 0) return "Learning...";
  if (score <= 1.5) return "Mild & Light";
  if (score <= 2.8) return "Balanced";
  if (score <= 3.8) return "Spicy";
  return "Extra Fiery";
}

/**
 * Automatically extracts and persists preference signals from a user message,
 * selected dish, swap, or completed order.
 */
export function learnFromTurn(
  userId: string,
  input: {
    userText: string;
    eventType: "message" | "add" | "swap" | "remove" | "order";
    cuisine?: string | null;
    dishName?: string | null;
    dislikedDishName?: string | null;
    spiceLevel?: number | null;
    price?: number | null;
    etaMin?: number | null;
    explicitAvoid?: string[];
  }
): LearningEvent[] {
  const row = getOrCreatePrefRow(userId);
  const events: LearningEvent[] = [];
  const lower = input.userText.toLowerCase();

  // 1. Detect language style (English vs Hinglish)
  if (HINGLISH_MARKERS.test(lower)) {
    if (row.language_style !== "hinglish") {
      row.language_style = "hinglish";
      recordMemory(userId, "language", "Prefers Hinglish-friendly replies", "chat_style", 0.85);
      events.push({ category: "language", summary: "Language style → Hinglish" });
    }
  }

  // 2. Learn spice preference from text cues, swaps, or placed orders
  if (/\b(less spicy|mild|light|kam teekha|kam tikha|not spicy|gentle)\b/.test(lower)) {
    updateSpice(row, 1.2, 0.45);
    recordMemory(userId, "taste", "Prefers mild / less spicy dishes", input.eventType, 0.82);
    events.push({ category: "taste", summary: `Spice preference nudged milder (${row.spice_score.toFixed(1)}/5)` });
  } else if (/\b(spicy|teekha|tikha|hot|fiery|masaledar|extra spicy)\b/.test(lower)) {
    updateSpice(row, 4.2, 0.45);
    recordMemory(userId, "taste", "Enjoys spicy / bold flavours", input.eventType, 0.82);
    events.push({ category: "taste", summary: `Spice preference nudged spicier (${row.spice_score.toFixed(1)}/5)` });
  } else if (typeof input.spiceLevel === "number" && (input.eventType === "order" || input.eventType === "add")) {
    updateSpice(row, input.spiceLevel, input.eventType === "order" ? 0.4 : 0.2);
  }

  // 3. Learn cuisine affinity
  if (input.cuisine) {
    const delta = input.eventType === "order" ? 2 : input.eventType === "add" ? 1 : 0.5;
    const map = bumpMap(row.cuisine_scores_json, input.cuisine, delta);
    row.cuisine_scores_json = JSON.stringify(map);
    if (input.eventType === "order" || map[input.cuisine] >= 2) {
      recordMemory(userId, "cuisine", `Frequently enjoys ${input.cuisine}`, input.eventType, 0.85);
      events.push({ category: "cuisine", summary: `Cuisine affinity +${delta} for ${input.cuisine}` });
    }
  }

  // 4. Learn liked / disliked dishes (swaps & removals reduce affinity)
  if (input.dishName && (input.eventType === "order" || input.eventType === "add" || input.eventType === "swap")) {
    const weight = input.eventType === "order" ? 2 : 1;
    const likes = bumpMap(row.liked_dishes_json, input.dishName, weight);
    row.liked_dishes_json = JSON.stringify(likes);
    if (input.eventType === "order") {
      recordMemory(userId, "dish", `Liked and ordered ${input.dishName}`, "order", 0.9);
      events.push({ category: "dish", summary: `Remembered favorite: ${input.dishName}` });
    }
  }

  if (input.dislikedDishName && (input.eventType === "swap" || input.eventType === "remove")) {
    const dislikes = bumpMap(row.disliked_dishes_json, input.dislikedDishName, 1);
    row.disliked_dishes_json = JSON.stringify(dislikes);
    recordMemory(userId, "dish", `Swapped or removed ${input.dislikedDishName}`, input.eventType, 0.72);
    events.push({ category: "dish", summary: `Noted less preferred: ${input.dislikedDishName}` });
  }

  // 5. Learn typical budget / spend EMA
  if (typeof input.price === "number" && input.price > 0) {
    const w = input.eventType === "order" ? 0.5 : 0.25;
    row.budget_ema = row.budget_ema === 0 ? input.price : row.budget_ema * (1 - w) + input.price * w;
    if (input.eventType === "order") {
      recordMemory(userId, "budget", `Typical order spend is around ₹${Math.round(row.budget_ema)}`, "order", 0.8);
      events.push({ category: "budget", summary: `Typical spend updated → ₹${Math.round(row.budget_ema)}` });
    }
  }

  // 6. Learn delivery speed preference
  if (typeof input.etaMin === "number" && input.etaMin > 0 && input.etaMin <= 60) {
    row.eta_pref = row.eta_pref === 0 ? input.etaMin : Math.round(row.eta_pref * 0.6 + input.etaMin * 0.4);
    recordMemory(userId, "timing", `Prefers delivery within ~${row.eta_pref} mins`, "chat", 0.78);
  }

  // 7. Extra soft-avoid terms (CAN ONLY tighten safety, never weaken profile allergens!)
  if (input.explicitAvoid?.length) {
    const current: string[] = JSON.parse(row.extra_avoid_json || "[]");
    const next = [...new Set([...current, ...input.explicitAvoid.map(normalizeAllergen)])];
    if (next.length > current.length) {
      row.extra_avoid_json = JSON.stringify(next);
      const added = next.filter((a) => !current.includes(a));
      recordMemory(userId, "avoid", `Also prefers avoiding: ${added.join(", ")}`, "chat", 0.9);
      events.push({ category: "avoid", summary: `Added soft avoidance: ${added.join(", ")}` });
    }
  }

  row.signal_count += 1;
  savePrefRow(userId, row);
  return events;
}

/**
 * Records explicit 👍 (+1) or 👎 (-1) user feedback and learns automatically from any note.
 */
export function recordFeedback(
  userId: string,
  input: { messageText: string; replyExcerpt: string; rating: 1 | -1; note?: string; dishName?: string | null; dishId?: string | null }
): LearningEvent[] {
  const db = getDb();
  const safeNote = sanitizeUserPromptInput(input.note ?? "").slice(0, 200);
  db.prepare(
    `INSERT INTO interaction_feedback (id, user_id, message_text, reply_excerpt, rating, note, dish_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    randomUUID(),
    userId,
    sanitizeUserPromptInput(input.messageText).slice(0, 240),
    sanitizeUserPromptInput(input.replyExcerpt).slice(0, 240),
    input.rating,
    safeNote,
    input.dishId ?? null,
    Date.now()
  );

  const row = getOrCreatePrefRow(userId);
  const events: LearningEvent[] = [];

  if (input.dishName) {
    if (input.rating === 1) {
      row.liked_dishes_json = JSON.stringify(bumpMap(row.liked_dishes_json, input.dishName, 2));
      recordMemory(userId, "feedback", `Positively rated suggestion: ${input.dishName}`, "thumbs_up", 0.92);
      events.push({ category: "feedback", summary: `Boosted ${input.dishName} (+2 affinity)` });
    } else {
      row.disliked_dishes_json = JSON.stringify(bumpMap(row.disliked_dishes_json, input.dishName, 2));
      recordMemory(userId, "feedback", `Disliked suggestion: ${input.dishName}`, "thumbs_down", 0.9);
      events.push({ category: "feedback", summary: `Lowered ${input.dishName} (-2 affinity)` });
    }
  }

  if (safeNote) {
    const saved = recordMemory(
      userId,
      "feedback",
      input.rating === 1 ? `User liked: ${safeNote}` : `User wants improvement: ${safeNote}`,
      input.rating === 1 ? "thumbs_up" : "thumbs_down",
      0.88
    );
    if (saved) events.push({ category: "feedback", summary: "Saved correction to AI memory" });

    // Extract taste hints from feedback note
    if (/\b(spicy|teekha|hot)\b/i.test(safeNote) && /\b(less|too|kam|mild)\b/i.test(safeNote)) {
      updateSpice(row, 1.0, 0.5);
    } else if (/\b(spicier|more spicy|teekha)\b/i.test(safeNote)) {
      updateSpice(row, 4.4, 0.5);
    }
  }

  row.signal_count += 1;
  savePrefRow(userId, row);
  return events;
}

export function getLearnedProfile(userId: string): LearnedProfileView {
  const db = getDb();
  const row = getOrCreatePrefRow(userId);
  const cuisinesObj: Record<string, number> = JSON.parse(row.cuisine_scores_json || "{}");
  const likesObj: Record<string, number> = JSON.parse(row.liked_dishes_json || "{}");
  const dislikesObj: Record<string, number> = JSON.parse(row.disliked_dishes_json || "{}");
  const extraAvoid: string[] = JSON.parse(row.extra_avoid_json || "[]");

  const memRows = db
    .prepare("SELECT * FROM learned_memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT 25")
    .all(userId);
  const memories: LearnedMemoryItem[] = memRows.map((m) => ({
    id: String(m.id),
    category: m.category as LearnedMemoryItem["category"],
    fact: String(m.fact),
    source: String(m.source),
    confidence: Number(m.confidence),
    updatedAt: Number(m.updated_at),
  }));

  const posRow = db
    .prepare("SELECT COUNT(*) as cnt FROM interaction_feedback WHERE user_id = ? AND rating = 1")
    .get(userId) as { cnt: number };
  const negRow = db
    .prepare("SELECT COUNT(*) as cnt FROM interaction_feedback WHERE user_id = ? AND rating = -1")
    .get(userId) as { cnt: number };

  return {
    spiceScore: Number(row.spice_score),
    spiceSamples: Number(row.spice_samples),
    spiceLabel: spiceLabel(Number(row.spice_score), Number(row.spice_samples)),
    budgetEma: Number(row.budget_ema),
    etaPref: Number(row.eta_pref),
    languageStyle: row.language_style === "hinglish" ? "hinglish" : "english",
    topCuisines: Object.entries(cuisinesObj)
      .map(([cuisine, score]) => ({ cuisine, score: Number(score) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5),
    likedDishes: Object.entries(likesObj)
      .map(([name, count]) => ({ name, count: Number(count) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6),
    dislikedDishes: Object.entries(dislikesObj)
      .map(([name, count]) => ({ name, count: Number(count) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6),
    extraAvoid,
    signalCount: Number(row.signal_count),
    feedbackPositive: Number(posRow?.cnt ?? 0),
    feedbackNegative: Number(negRow?.cnt ?? 0),
    memories,
    updatedAt: Number(row.updated_at),
  };
}

/**
 * Computes a personalized dish ranking bonus/penalty from learned preferences.
 * STRICTLY used for ranking safe dishes only — never overrides diet or allergen checks.
 */
export function scoreDishWithMemory(
  profile: LearnedProfileView,
  dish: { name: string; spiceLevel: number; price: number },
  cuisine: string
): number {
  let bonus = 0;
  const cMatch = profile.topCuisines.find((c) => c.cuisine.toLowerCase() === cuisine.toLowerCase());
  if (cMatch) bonus += Math.min(18, cMatch.score * 4);

  if (profile.spiceSamples > 0) {
    const diff = Math.abs(dish.spiceLevel - profile.spiceScore);
    bonus += Math.max(0, 10 - diff * 3.2);
  }

  const liked = profile.likedDishes.find((d) => d.name.toLowerCase() === dish.name.toLowerCase());
  if (liked) bonus += Math.min(16, liked.count * 5);

  const disliked = profile.dislikedDishes.find((d) => d.name.toLowerCase() === dish.name.toLowerCase());
  if (disliked) bonus -= Math.min(28, disliked.count * 10);

  if (profile.budgetEma > 0 && dish.price <= profile.budgetEma * 1.15) bonus += 4;
  return bonus;
}

/**
 * Formats safe learned memory into a concise prompt block for live LLM calls.
 */
export function formatMemoryForPrompt(profile: LearnedProfileView): string {
  const lines: string[] = [];
  if (profile.spiceSamples > 0) {
    lines.push(`- Learned spice preference: ${profile.spiceScore.toFixed(1)}/5 (${profile.spiceLabel})`);
  }
  if (profile.topCuisines.length) {
    lines.push(`- Favorite cuisines: ${profile.topCuisines.map((c) => c.cuisine).join(", ")}`);
  }
  if (profile.likedDishes.length) {
    lines.push(`- Liked dishes: ${profile.likedDishes.map((d) => d.name).join(", ")}`);
  }
  if (profile.dislikedDishes.length) {
    lines.push(`- Avoid recommending (disliked/swapped): ${profile.dislikedDishes.map((d) => d.name).join(", ")}`);
  }
  if (profile.budgetEma > 0) {
    lines.push(`- Typical spend: ~₹${profile.budgetEma}`);
  }
  if (profile.languageStyle === "hinglish") {
    lines.push(`- User often speaks Hinglish; warm, concise English/Hinglish replies work best.`);
  }
  if (profile.memories.length) {
    lines.push(`- Recent notes: ${profile.memories.slice(0, 6).map((m) => m.fact).join("; ")}`);
  }
  return lines.length ? lines.join("\n") : "- No learned preferences yet (new user).";
}

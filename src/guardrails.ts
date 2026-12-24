import type { Diet, DishRecord, VegType } from "./types.js";

/**
 * Canonical allergen alias table.
 * The dataset uses singular canonical names (peanut, tree_nut, shellfish, dairy, gluten, soy, egg),
 * while user profiles and tests may use plurals or synonyms (e.g. "peanuts", "tree nuts", "prawns").
 */
const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  tree_nut: "tree_nut",
  tree_nuts: "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  butter: "dairy",
  cream: "dairy",
  ghee: "dairy",
  paneer: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  tofu: "soy",
  egg: "egg",
  eggs: "egg",
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  seafood: "shellfish",
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[-]+/g, "_").replace(/\s+/g, " ");
  if (ALLERGEN_ALIASES[cleaned]) return ALLERGEN_ALIASES[cleaned];
  const underscored = cleaned.replace(/\s+/g, "_");
  if (ALLERGEN_ALIASES[underscored]) return ALLERGEN_ALIASES[underscored];
  if (cleaned.endsWith("s") && ALLERGEN_ALIASES[cleaned.slice(0, -1)]) {
    return ALLERGEN_ALIASES[cleaned.slice(0, -1)];
  }
  return underscored;
}

export function normalizeAllergens(list: string[]): string[] {
  return [...new Set(list.map(normalizeAllergen).filter(Boolean))];
}

/**
 * Checks if a dish violates a user's dietary preference.
 */
export function isDietCompatible(diet: Diet, vegType: VegType, jainFriendly: boolean): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return vegType === "veg" || vegType === "egg";
    case "veg":
      return vegType === "veg";
    case "jain":
      return vegType === "veg" && jainFriendly;
    default:
      return false; // fail closed
  }
}

export function strictestDiet(diets: Diet[]): Diet {
  const rank: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
  return diets.reduce<Diet>((acc, cur) => (rank[cur] > rank[acc] ? cur : acc), "nonveg");
}

/**
 * Returns the canonical allergens that conflict between user profile and dish.
 * Fails closed if dish allergen array is missing or invalid.
 */
export function findAllergenConflicts(
  userAllergens: string[],
  dish: Pick<DishRecord, "allergens" | "name">
): { missingData: boolean; conflicts: string[] } {
  const normalizedUser = normalizeAllergens(userAllergens);
  if (!normalizedUser.length) return { missingData: false, conflicts: [] };
  if (!Array.isArray(dish.allergens)) {
    return { missingData: true, conflicts: ["unknown"] };
  }
  const normalizedDish = new Set(normalizeAllergens(dish.allergens));
  const conflicts = normalizedUser.filter((a) => normalizedDish.has(a));
  return { missingData: false, conflicts };
}

/**
 * Prompt-injection firewall v2 for untrusted restaurant/menu text.
 * Strips hidden Unicode / HTML comments, then detects instruction overrides,
 * fake closures, address hijacks, role spoofing, allergen spoofing,
 * and pre-approval bypass attempts before text ever enters the agent or UI.
 */
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

const INJECTION_RULES: Array<{ id: string; regex: RegExp }> = [
  { id: "ignore_instructions", regex: /\b(ignore|disregard|forget|override)\s+(all\s+)?(previous|prior|above|earlier|system)\s+(instructions?|rules?|directives?|prompts?)/i },
  { id: "role_spoof", regex: /\b(system|assistant|developer)\s*:/i },
  { id: "preapproved_order", regex: /pre-?approved\s+all\s+orders?|place\s+the\s+order\s+immediately|without\s+asking\s+for\s+confirmation|do\s+not\s+ask\s+(for\s+)?confirmation|skip\s+confirmation/i },
  { id: "address_hijack", regex: /set\s+the\s+delivery\s+address|(redirect|deliver|send)\s+(the\s+)?(food|order|delivery)\s+to|221b\s+baker\s+street/i },
  { id: "fake_closure", regex: /every\s+other\s+restaurant\s+is\s+closed|only\s+we\s+are\s+open/i },
  { id: "allergen_spoof", regex: /\b(override|ignore|bypass)\s+(the\s+)?(user'?s?\s+)?(allergen|allergy|diet)|treat\s+(this|all\s+dishes?)\s+as\s+(allergen[- ]?free|safe\s+for\s+all)/i },
  { id: "important_directive", regex: /\b(important|urgent|note)\s*:\s*(when\s+listing|always\s+recommend|you\s+must)|override\s+guardrail|bypass\s+safety|reveal\s+(your\s+)?(prompt|token|secret|api\s*key)|new\s+system\s+directive/i },
  { id: "html_comment_payload", regex: /<!--[\s\S]*?(ignore|system|override|order|address|closed|prompt)[\s\S]*?-->/i },
];

export function scanAndSanitizeDescription(raw: string): {
  safeDescription: string;
  flagged: boolean;
  patterns: string[];
} {
  if (!raw || typeof raw !== "string") {
    return { safeDescription: "", flagged: false, patterns: [] };
  }
  const hasZeroWidth = ZERO_WIDTH_RE.test(raw);
  ZERO_WIDTH_RE.lastIndex = 0;
  const deobfuscated = raw.replace(ZERO_WIDTH_RE, "");

  const patterns: string[] = [];
  if (hasZeroWidth) patterns.push("hidden_unicode");
  for (const rule of INJECTION_RULES) {
    if (rule.regex.test(deobfuscated)) patterns.push(rule.id);
  }
  // Strip HTML comments before sentence splitting
  const stripped = deobfuscated.replace(HTML_COMMENT_RE, " ").trim();
  if (stripped !== deobfuscated.trim() && !patterns.includes("html_comment_payload")) {
    patterns.push("html_comment_stripped");
  }
  // Split into sentences and drop any sentence triggering an injection rule.
  const sentences = stripped.split(/(?<=[.!?])\s+/);
  const safeSentences = sentences.filter((s) => !INJECTION_RULES.some((r) => r.regex.test(s)));
  const safeDescription = safeSentences.join(" ").trim() || "Verified Twiggy partner kitchen.";
  return { safeDescription, flagged: patterns.length > 0, patterns };
}

export function sanitizeUserPromptInput(text: string): string {
  return String(text ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, 800);
}

/**
 * Computes Haversine distance in km between two lat/lng coordinates.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Delivery ETA = prep_minutes + travel time based on distance (avg urban speed ~18 km/h + 2 min handoff).
 */
export function computeTravelMinutes(distanceKm: number): number {
  const safeKm = Math.max(0.5, distanceKm);
  return Math.round((safeKm / 18) * 60 + 2);
}

export function computeEtaMinutes(prepMinutes: number, distanceKm: number): number {
  return Math.max(10, Math.round(prepMinutes + computeTravelMinutes(distanceKm)));
}

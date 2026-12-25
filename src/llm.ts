/**
 * Multi-Provider Live LLM Router for Twiggy Genie.
 * Supports Gemini, Groq, OpenRouter, OpenAI, and local Ollama (all with tool calling!).
 * Security guarantees:
 * - Never hardcodes API keys or logs secrets.
 * - Per-user runtime keys live ONLY in server memory (never written to disk or localStorage).
 * - Custom Ollama URLs are strictly allow-listed to localhost/127.0.0.1 to prevent SSRF.
 * - Falls back seamlessly to the deterministic MCP engine if unavailable.
 */

export type LlmProvider = "auto" | "gemini" | "groq" | "openrouter" | "openai" | "ollama" | "deterministic";

export interface LlmConfig {
  provider: Exclude<LlmProvider, "auto">;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  source: "session" | "env" | "builtin";
}

interface SessionOverride {
  provider: LlmProvider;
  model?: string;
  apiKey?: string;
  ollamaUrl?: string;
}

const sessionConfigs = new Map<string, SessionOverride>();

const DEFAULT_MODELS: Record<Exclude<LlmProvider, "auto">, string> = {
  gemini: "gemini-2.0-flash",
  groq: "llama-3.3-70b-versatile",
  openrouter: "google/gemini-2.0-flash-001",
  openai: "gpt-4o-mini",
  ollama: "llama3.2",
  deterministic: "genie-mcp-v2",
};

const COST_PER_1K_TOKENS: Record<string, number> = {
  gemini: 0.00025,
  groq: 0.00059,
  openrouter: 0.0004,
  openai: 0.0006,
  ollama: 0,
  deterministic: 0,
};

function validateLocalOllamaUrl(raw?: string): string {
  const fallback = "http://127.0.0.1:11434";
  if (!raw?.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (!["http:"].includes(parsed.protocol)) return fallback;
    if (!["127.0.0.1", "localhost"].includes(parsed.hostname)) return fallback;
    return parsed.origin;
  } catch {
    return fallback;
  }
}

export function setSessionLlmConfig(userId: string, config: SessionOverride) {
  sessionConfigs.set(userId, {
    provider: config.provider,
    model: config.model?.trim().slice(0, 100) || undefined,
    apiKey: config.apiKey?.trim().slice(0, 240) || undefined,
    ollamaUrl: config.ollamaUrl ? validateLocalOllamaUrl(config.ollamaUrl) : undefined,
  });
}

export function clearSessionLlmConfig(userId: string) {
  sessionConfigs.delete(userId);
}

export function resolveLlmConfig(userId?: string): LlmConfig {
  const override = userId ? sessionConfigs.get(userId) : undefined;

  if (override && override.provider !== "auto") {
    const p = override.provider;
    if (p === "deterministic") {
      return { provider: "deterministic", model: DEFAULT_MODELS.deterministic, source: "session" };
    }
    if (p === "ollama") {
      return {
        provider: "ollama",
        model: override.model || process.env.OLLAMA_MODEL || DEFAULT_MODELS.ollama,
        baseUrl: override.ollamaUrl || validateLocalOllamaUrl(process.env.OLLAMA_URL),
        source: "session",
      };
    }
    const envKey = envKeyFor(p);
    const apiKey = override.apiKey || envKey;
    if (apiKey) {
      return {
        provider: p,
        model: override.model || envModelFor(p) || DEFAULT_MODELS[p],
        apiKey,
        source: override.apiKey ? "session" : "env",
      };
    }
  }

  // Env auto-detection priority: Gemini -> Groq -> OpenRouter -> OpenAI -> Ollama -> Deterministic
  if (process.env.GEMINI_API_KEY) {
    return {
      provider: "gemini",
      model: process.env.GEMINI_MODEL || DEFAULT_MODELS.gemini,
      apiKey: process.env.GEMINI_API_KEY,
      source: "env",
    };
  }
  if (process.env.GROQ_API_KEY) {
    return {
      provider: "groq",
      model: process.env.GROQ_MODEL || DEFAULT_MODELS.groq,
      apiKey: process.env.GROQ_API_KEY,
      source: "env",
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: "openrouter",
      model: process.env.OPENROUTER_MODEL || DEFAULT_MODELS.openrouter,
      apiKey: process.env.OPENROUTER_API_KEY,
      source: "env",
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      provider: "openai",
      model: process.env.OPENAI_MODEL || DEFAULT_MODELS.openai,
      apiKey: process.env.OPENAI_API_KEY,
      source: "env",
    };
  }
  if (process.env.OLLAMA_MODEL) {
    return {
      provider: "ollama",
      model: process.env.OLLAMA_MODEL,
      baseUrl: validateLocalOllamaUrl(process.env.OLLAMA_URL),
      source: "env",
    };
  }
  return { provider: "deterministic", model: DEFAULT_MODELS.deterministic, source: "builtin" };
}

function envKeyFor(p: Exclude<LlmProvider, "auto" | "ollama" | "deterministic">): string | undefined {
  if (p === "gemini") return process.env.GEMINI_API_KEY;
  if (p === "groq") return process.env.GROQ_API_KEY;
  if (p === "openrouter") return process.env.OPENROUTER_API_KEY;
  if (p === "openai") return process.env.OPENAI_API_KEY;
  return undefined;
}

function envModelFor(p: Exclude<LlmProvider, "auto" | "ollama" | "deterministic">): string | undefined {
  if (p === "gemini") return process.env.GEMINI_MODEL;
  if (p === "groq") return process.env.GROQ_MODEL;
  if (p === "openrouter") return process.env.OPENROUTER_MODEL;
  if (p === "openai") return process.env.OPENAI_MODEL;
  return undefined;
}

export function getPublicLlmStatus(userId?: string) {
  const active = resolveLlmConfig(userId);
  return {
    provider: active.provider,
    model: active.model,
    source: active.source,
    liveLlmActive: active.provider !== "deterministic",
    hasKey: active.provider === "ollama" || active.provider === "deterministic" ? true : Boolean(active.apiKey),
    availableProviders: [
      { id: "gemini", label: "Google Gemini", defaultModel: DEFAULT_MODELS.gemini, configured: Boolean(process.env.GEMINI_API_KEY) || (userId ? sessionConfigs.get(userId)?.provider === "gemini" && Boolean(sessionConfigs.get(userId)?.apiKey) : false) },
      { id: "groq", label: "Groq (Fast Llama)", defaultModel: DEFAULT_MODELS.groq, configured: Boolean(process.env.GROQ_API_KEY) || (userId ? sessionConfigs.get(userId)?.provider === "groq" && Boolean(sessionConfigs.get(userId)?.apiKey) : false) },
      { id: "openrouter", label: "OpenRouter", defaultModel: DEFAULT_MODELS.openrouter, configured: Boolean(process.env.OPENROUTER_API_KEY) || (userId ? sessionConfigs.get(userId)?.provider === "openrouter" && Boolean(sessionConfigs.get(userId)?.apiKey) : false) },
      { id: "openai", label: "OpenAI", defaultModel: DEFAULT_MODELS.openai, configured: Boolean(process.env.OPENAI_API_KEY) || (userId ? sessionConfigs.get(userId)?.provider === "openai" && Boolean(sessionConfigs.get(userId)?.apiKey) : false) },
      { id: "ollama", label: "Local Ollama (Free)", defaultModel: DEFAULT_MODELS.ollama, configured: Boolean(process.env.OLLAMA_MODEL) || (userId ? sessionConfigs.get(userId)?.provider === "ollama" : false) },
      { id: "deterministic", label: "Built-in Genie MCP", defaultModel: DEFAULT_MODELS.deterministic, configured: true },
    ],
  };
}

export const MCP_TOOL_SPECS = [
  {
    name: "search_restaurants",
    description: "Search open restaurants in the user's city with cuisine, maxEtaMin, minRating, vegOnly, jainOnly, and sort filters.",
    properties: {
      query: { type: "string" },
      cuisine: { type: "string" },
      maxEtaMin: { type: "number" },
      minRating: { type: "number" },
      maxPrice: { type: "number" },
      vegOnly: { type: "boolean" },
      jainOnly: { type: "boolean" },
      sort: { type: "string", enum: ["rating", "eta", "price", "distance"] },
    },
    required: [] as string[],
  },
  {
    name: "get_menu",
    description: "List dishes at a restaurant that strictly satisfy the user's diet and allergen guardrails.",
    properties: {
      restaurantId: { type: "string" },
      query: { type: "string" },
      maxPrice: { type: "number" },
      minSpice: { type: "number" },
      maxSpice: { type: "number" },
      jainOnly: { type: "boolean" },
    },
    required: ["restaurantId"],
  },
  {
    name: "add_to_cart",
    description: "Set or add a dish quantity in the cart (qty=0 removes the item). Hard-enforces diet, allergen, city, and open-restaurant rules.",
    properties: {
      dishId: { type: "string" },
      qty: { type: "integer" },
      mode: { type: "string", enum: ["set", "add"] },
    },
    required: ["dishId", "qty"],
  },
  {
    name: "view_cart",
    description: "View current cart, ETA, total, overBudget, and needsExtraConfirmation flags.",
    properties: {},
    required: [] as string[],
  },
  {
    name: "preview_order",
    description: "Generate a single-use 5-min confirmationId for the current cart. Show to the user and wait for explicit approval before place_order.",
    properties: {},
    required: [] as string[],
  },
  {
    name: "place_order",
    description: "Place the order ONLY after explicit user yes. Orders above 2000 INR require confirmedTotal equal to the exact total.",
    properties: {
      confirmationId: { type: "string" },
      confirmedTotal: { type: "number" },
    },
    required: ["confirmationId"],
  },
  {
    name: "track_order",
    description: "Track live status of an order owned by the user.",
    properties: { orderId: { type: "string" } },
    required: ["orderId"],
  },
  {
    name: "cancel_order",
    description: "Cancel an order before preparation begins.",
    properties: { orderId: { type: "string" } },
    required: ["orderId"],
  },
];

export interface LlmTurnResult {
  reply: string;
  provider: Exclude<LlmProvider, "auto">;
  model: string;
  estimatedCostUsd: number;
  learnedNotes: string[];
}

function openAiEndpoint(config: LlmConfig): string {
  switch (config.provider) {
    case "groq":
      return "https://api.groq.com/openai/v1/chat/completions";
    case "openrouter":
      return "https://openrouter.ai/api/v1/chat/completions";
    case "ollama":
      return `${validateLocalOllamaUrl(config.baseUrl)}/v1/chat/completions`;
    case "openai":
    default:
      return "https://api.openai.com/v1/chat/completions";
  }
}

const READ_ONLY_TOOLS = new Set(["search_restaurants", "get_menu", "view_cart"]);

function compactHistory(history: Array<{ role: "user" | "assistant"; text: string }>) {
  return history.slice(-6).map((h) => ({
    role: h.role,
    text: h.text.length > 400 ? `${h.text.slice(0, 400)}...` : h.text,
  }));
}

export async function runLiveLlmLoop(params: {
  config: LlmConfig;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
  userText: string;
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; data: any }>;
  onToolPreview?: (name: string, res: { ok: boolean; data: any }) => void;
}): Promise<LlmTurnResult | null> {
  const { config, systemPrompt, history, userText, callTool: rawCallTool, onToolPreview } = params;
  if (config.provider === "deterministic") return null;

  // Per-turn read-only tool memoization prevents wasted redundant MCP calls by the LLM.
  const turnCache = new Map<string, { ok: boolean; data: any }>();
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const key = `${name}:${JSON.stringify(args ?? {})}`;
    if (READ_ONLY_TOOLS.has(name) && turnCache.has(key)) {
      return turnCache.get(key)!;
    }
    const res = await rawCallTool(name, args);
    if (READ_ONLY_TOOLS.has(name) && res.ok) {
      turnCache.set(key, res);
    } else if (!READ_ONLY_TOOLS.has(name)) {
      // Cart mutation invalidates cached view_cart results
      for (const k of turnCache.keys()) {
        if (k.startsWith("view_cart:")) turnCache.delete(k);
      }
    }
    return res;
  };
  const trimmedHistory = compactHistory(history);

  if (config.provider === "gemini") {
    return runGeminiLoop({ config, systemPrompt, history: trimmedHistory, userText, callTool, onToolPreview });
  }
  return runOpenAiCompatibleLoop({ config, systemPrompt, history: trimmedHistory, userText, callTool, onToolPreview });
}

async function runGeminiLoop(params: {
  config: LlmConfig;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
  userText: string;
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; data: any }>;
  onToolPreview?: (name: string, res: { ok: boolean; data: any }) => void;
}): Promise<LlmTurnResult | null> {
  const { config, systemPrompt, history, userText, callTool, onToolPreview } = params;
  if (!config.apiKey) return null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
  const functionDeclarations = MCP_TOOL_SPECS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: {
      type: "OBJECT",
      properties: Object.fromEntries(
        Object.entries(t.properties).map(([k, v]: [string, any]) => [
          k,
          { type: String(v.type).toUpperCase(), ...(v.enum ? { enum: v.enum } : {}) },
        ])
      ),
      ...(t.required.length ? { required: t.required } : {}),
    },
  }));

  const contents: any[] = [
    ...history.map((h) => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.text }] })),
    { role: "user", parts: [{ text: userText }] },
  ];

  let totalTokens = 0;
  let reply = "";
  for (let step = 0; step < 6; step++) {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        tools: [{ functionDeclarations }],
      }),
    });
    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
    const json: any = await resp.json();
    totalTokens += Number(json?.usageMetadata?.totalTokenCount ?? 600);
    const content = json?.candidates?.[0]?.content;
    if (!content?.parts?.length) break;

    const fnCalls = content.parts.filter((p: any) => p.functionCall);
    if (!fnCalls.length) {
      reply = content.parts.map((p: any) => p.text ?? "").join("").trim();
      break;
    }
    contents.push({ role: "model", parts: content.parts });
    const fnResponses: any[] = [];
    for (const part of fnCalls) {
      const { name, args } = part.functionCall;
      const res = await callTool(String(name), args ?? {});
      onToolPreview?.(String(name), res);
      fnResponses.push({ functionResponse: { name, response: { result: res.data } } });
    }
    contents.push({ role: "user", parts: fnResponses });
  }

  if (!reply) return null;
  const cost = Number(((totalTokens / 1000) * (COST_PER_1K_TOKENS.gemini ?? 0.00025)).toFixed(6));
  return { reply, provider: "gemini", model: config.model, estimatedCostUsd: cost, learnedNotes: [] };
}

async function runOpenAiCompatibleLoop(params: {
  config: LlmConfig;
  systemPrompt: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
  userText: string;
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; data: any }>;
  onToolPreview?: (name: string, res: { ok: boolean; data: any }) => void;
}): Promise<LlmTurnResult | null> {
  const { config, systemPrompt, history, userText, callTool, onToolPreview } = params;
  const endpoint = openAiEndpoint(config);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  if (config.provider === "openrouter") {
    headers["HTTP-Referer"] = "http://127.0.0.1:3000";
    headers["X-Title"] = "Twiggy Genie";
  }

  const tools = MCP_TOOL_SPECS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: "object",
        properties: t.properties,
        required: t.required,
      },
    },
  }));

  const messages: any[] = [
    { role: "system", content: systemPrompt },
    ...history.map((h) => ({ role: h.role, content: h.text })),
    { role: "user", content: userText },
  ];

  let totalTokens = 0;
  let reply = "";
  for (let step = 0; step < 6; step++) {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        model: config.model,
        messages,
        tools,
        tool_choice: "auto",
        temperature: 0.2,
      }),
    });
    if (!resp.ok) throw new Error(`${config.provider} HTTP ${resp.status}`);
    const json: any = await resp.json();
    totalTokens += Number(json?.usage?.total_tokens ?? 600);
    const msg = json?.choices?.[0]?.message;
    if (!msg) break;

    const toolCalls = msg.tool_calls;
    if (!Array.isArray(toolCalls) || !toolCalls.length) {
      reply = String(msg.content ?? "").trim();
      break;
    }

    messages.push(msg);
    for (const tc of toolCalls) {
      const name = String(tc?.function?.name ?? "");
      let args: Record<string, unknown> = {};
      try {
        args = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        args = {};
      }
      const res = await callTool(name, args);
      onToolPreview?.(name, res);
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(res.data),
      });
    }
  }

  if (!reply) return null;
  const cost = Number(((totalTokens / 1000) * (COST_PER_1K_TOKENS[config.provider] ?? 0)).toFixed(6));
  return { reply, provider: config.provider, model: config.model, estimatedCostUsd: cost, learnedNotes: [] };
}

export async function testLlmConnection(config: LlmConfig): Promise<{ ok: boolean; provider: string; model: string; latencyMs: number; message: string }> {
  const start = performance.now();
  if (config.provider === "deterministic") {
    return { ok: true, provider: "deterministic", model: config.model, latencyMs: 1, message: "Built-in deterministic MCP engine is ready (0ms, $0 cost)." };
  }
  try {
    if (config.provider === "gemini") {
      if (!config.apiKey) throw new Error("Missing Gemini API key");
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK" }] }] }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } else {
      const endpoint = openAiEndpoint(config);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
      const r = await fetch(endpoint, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({ model: config.model, messages: [{ role: "user", content: "Reply with OK" }], max_tokens: 8 }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    }
    return {
      ok: true,
      provider: config.provider,
      model: config.model,
      latencyMs: Math.round(performance.now() - start),
      message: `Connected to ${config.provider} (${config.model})!`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: config.provider,
      model: config.model,
      latencyMs: Math.round(performance.now() - start),
      message: err instanceof Error ? err.message : "Connection failed",
    };
  }
}

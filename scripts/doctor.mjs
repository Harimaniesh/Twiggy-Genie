// Diagnostic check for Twiggy Genie local setup & optional external integrations.
// Security: NEVER prints secret API key values — only SET / UNSET status.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const envPath = resolve(process.cwd(), ".env");
if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // ignore
  }
}

const isSet = (name) => Boolean(process.env[name]?.trim());
const row = (label, ok, detail) => {
  console.log(`${ok ? "[OK]  " : "[WARN]"} ${label.padEnd(28)} ${detail}`);
};

console.log("=== Twiggy Genie Doctor ===\n");
row("Node.js runtime", Number(process.versions.node.split(".")[0]) >= 22, `v${process.versions.node}`);
row(".env file", existsSync(envPath), existsSync(envPath) ? "Found (.env)" : "Missing (copy .env.example)");
row("Dataset JSON files", existsSync(resolve(process.cwd(), "data/twiggy_genie_v1/dishes.json")), "120 restaurants, 3,000 dishes");
row("Eval report", existsSync(resolve(process.cwd(), "eval-results.json")), "eval-results.json");
row("Deploy configs", existsSync("Dockerfile") && existsSync("render.yaml") && existsSync("vercel.json"), "Dockerfile, render.yaml, vercel.json");

console.log("\n--- Optional External Integrations ---");
const hasEmail = isSet("RESEND_API_KEY") || isSet("SENDGRID_API_KEY");
row("Email OTP (Resend/SendGrid)", hasEmail, hasEmail ? (isSet("RESEND_API_KEY") ? "RESEND_API_KEY=SET" : "SENDGRID_API_KEY=SET") : "Sandbox mode (no real emails yet)");

const llmKey = ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "OLLAMA_MODEL"].find(isSet);
row("Live LLM Provider", Boolean(llmKey), llmKey ? `${llmKey}=SET` : "Using deterministic genie-mcp-v2");

const hasMaps = isSet("GOOGLE_MAPS_API_KEY") || (isSet("GOOGLE_MAPS_BROWSER_KEY") && isSet("GOOGLE_MAPS_SERVER_KEY"));
row("Google Maps Platform", hasMaps, hasMaps ? "Configured" : "Not configured (reports configured:false)");

const hasWa = isSet("WHATSAPP_ACCESS_TOKEN") && isSet("WHATSAPP_PHONE_NUMBER_ID");
row("WhatsApp Cloud API", hasWa, hasWa ? "Configured" : "Click-to-Chat sandbox");

const hasAdmin = isSet("TWIGGY_ADMIN_EMAIL") && isSet("TWIGGY_ADMIN_PASSWORD");
row("Admin Bootstrap Env", hasAdmin, hasAdmin ? "Configured" : "Not set (optional)");

console.log("\nNext steps:");
if (!hasEmail) console.log("  - Add RESEND_API_KEY=re_... to .env for real Gmail OTP delivery.");
if (!llmKey) console.log("  - Add GEMINI_API_KEY=... or GROQ_API_KEY=... to .env, then run: npm run eval -- --live");
if (!hasMaps) console.log("  - Add GOOGLE_MAPS_API_KEY=... to .env for interactive Google Maps & Routes.");
console.log("  - Test any live host: npm run verify:live -- https://<your-app-domain>");

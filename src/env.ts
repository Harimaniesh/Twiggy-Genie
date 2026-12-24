import { existsSync } from "node:fs";
import { resolve } from "node:path";

let loaded = false;

/**
 * Auto-loads local .env once using Node 24's built-in process.loadEnvFile().
 * Safe no-op if .env does not exist or on older Node runtimes.
 */
export function loadLocalEnv() {
  if (loaded) return;
  loaded = true;
  const envFilePath = resolve(process.cwd(), ".env");
  if (existsSync(envFilePath) && typeof (process as any).loadEnvFile === "function") {
    try {
      (process as any).loadEnvFile(envFilePath);
    } catch {
      // ignore malformed optional .env entries
    }
  }
}

/**
 * Local-development environment loader.
 *
 * Vite copies `.env` into `process.env` when the dev server starts, but that
 * snapshot goes stale the moment the file is edited (or the server started
 * before the file existed) — which is exactly how the "DISCORD_WEBHOOK_URL is
 * empty" error appears while `.env` clearly contains the URL.
 *
 * `loadLocalEnv()` fills only the keys that are still missing, and re-reads the
 * file when its modification time changes. On Vercel every variable is already
 * present, so this is a no-op there.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ENV_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".env");

let cachedMtime = -1;
let cachedValues = {};

const parse = (raw) => {
  const values = {};

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    if (!key) continue;

    let value = trimmed.slice(separator + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"));

    if (quoted && value.length >= 2) value = value.slice(1, -1);
    values[key] = value;
  }

  return values;
};

export function loadLocalEnv() {
  if (process.env.VERCEL) return;

  try {
    if (!existsSync(ENV_FILE)) return;

    const mtime = statSync(ENV_FILE).mtimeMs;
    if (mtime !== cachedMtime) {
      cachedValues = parse(readFileSync(ENV_FILE, "utf8"));
      cachedMtime = mtime;
    }
  } catch {
    return;
  }

  // Локально `.env` — источник истины: перезаписываем даже уже заданные
  // значения, иначе правка файла не подхватывается до перезапуска сервера.
  for (const [key, value] of Object.entries(cachedValues)) {
    process.env[key] = value;
  }
}

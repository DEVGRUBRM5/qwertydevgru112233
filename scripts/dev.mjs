/**
 * Запускает один и тот же Vite dev-сервер сразу на 3000, 5173 и 5174.
 * Панель доступна по всем адресам: http://localhost:3000, :5173, :5174
 * (OAuth генерирует redirect_uri из фактического хоста запроса, поэтому вход
 * работает на любом из портов — все эти корни зарегистрированы в Discord).
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const viteBin = resolve(root, "node_modules", "vite", "bin", "vite.js");

const PORTS = [3000, 5173, 5174];

const children = PORTS.map((port) =>
  spawn(process.execPath, [viteBin, "--port", String(port), "--strictPort"], {
    cwd: root,
    stdio: "inherit",
    env: process.env
  })
);

let stopping = false;
const shutdown = (signal) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill(signal || "SIGTERM");
  }
  process.exit(0);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

for (const child of children) {
  child.on("exit", (code) => {
    if (!stopping) {
      console.error(`[dev] Vite на одном из портов завершился (код ${code}).`);
    }
  });
}

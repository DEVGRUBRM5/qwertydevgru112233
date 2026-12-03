import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createAdminApi } from "./server/router.js";

/**
 * Автономная локальная админ-панель.
 * Публичный сайт живёт отдельно (на Vercel); здесь только панель и её API.
 */
const apiMiddleware = () => async (req, res, next) => {
  await createAdminApi()(req, res, next);
};

export default defineConfig({
  plugins: [
    react(),
    {
      name: "devgru-admin-api",
      configureServer(server) {
        server.middlewares.use(apiMiddleware());
      },
      configurePreviewServer(server) {
        server.middlewares.use(apiMiddleware());
      }
    }
  ],
  server: {
    port: 5174,
    strictPort: true
  },
  preview: {
    port: 4174,
    strictPort: true
  }
});

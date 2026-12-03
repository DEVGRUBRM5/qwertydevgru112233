import { createAdminApi } from "../server/router.js";

const api = createAdminApi();

/**
 * Vercel Node-функция: сюда попадают все /api/* запросы панели.
 * Тот же обработчик использует Vite-сервер локально (см. vite.config.js),
 * поэтому поведение dev и прода идентично.
 */
export default async function handler(req, res) {
  await api(req, res, () => {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "Не найдено." }));
  });
}

import { createAdminApi } from "../server/router.js";

const api = createAdminApi();

export default async function handler(req, res) {
  try {
    const host = req.headers.host || "localhost";
    const u = new URL(req.url || "/", `http://${host}`);
    const p = u.searchParams.get("_p");
    if (p) {
      const reconstructed = "/api/" + String(p).replace(/^\/+/, "");
      u.searchParams.delete("_p");
      const qs = u.searchParams.toString();
      req.url = reconstructed + (qs ? "?" + qs : "");
    }
  } catch {
    // fall through with original req.url
  }

  await api(req, res, () => {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "Не найдено." }));
  });
}

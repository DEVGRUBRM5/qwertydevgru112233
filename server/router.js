import {
  buildAuthorizeUrl,
  checkAccess,
  clearSessionCookie,
  createSessionCookie,
  exchangeCode,
  fetchDiscordUser,
  getSession,
  isOAuthConfigured,
  randomState,
  renderAuthPage,
  resolveRedirectUri,
  sendHtml,
  verifyState
} from "./auth.js";
import { canViewAudit, describeAction, listAudit, logAudit } from "./audit.js";
import {
  handleAdminDelete,
  handleAdminEventAnnounce,
  handleAdminEventCreate,
  handleAdminEventDelete,
  handleAdminEvents,
  handleAdminHealth,
  handleAdminList,
  handleAdminMember,
  handleAdminMemberAction,
  handleAdminMembers,
  handleAdminPoints,
  handleAdminPointsAward,
  handleAdminPointsDelete,
  handleAdminReportCreate,
  handleAdminReportDelete,
  handleAdminReports,
  handleAdminReprimandAction,
  handleAdminReprimandCreate,
  handleAdminReprimands,
  handleAdminStatus,
  handleAdminSummary,
  handleAdminSummaryDigest
} from "./admin.js";
import { revokeSession } from "./store.js";

const send = (res, status, body) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
};

/**
 * Vercel разбирает JSON-тело сам (req.body), Vite-мидлварь — нет.
 * Поддерживаем оба случая.
 */
const parseBody = async (req) => {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return { ok: true, value: req.body };

    const text = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body);
    if (!text) return { ok: true, value: {} };

    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      return { ok: false };
    }
  }

  let raw = "";
  await new Promise((resolve) => {
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", resolve);
    req.on("error", resolve);
  });

  if (!raw) return { ok: true, value: {} };

  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
};

/** Тело разбирается один раз: роутер и обработчик видят один и тот же объект. */
const readBody = async (req) => {
  if (!req.__jsonBody) req.__jsonBody = await parseBody(req);
  return req.__jsonBody;
};

const methodNotAllowed = (res, allowed) => {
  res.setHeader("Allow", allowed.join(", "));
  return send(res, 405, { ok: false, error: "Метод не поддерживается." });
};

const unauthorized = (res) =>
  send(res, 401, {
    ok: false,
    requiresAuth: true,
    error: "Нужен вход через Discord. Обновите страницу и войдите заново."
  });

const redirect = (res, location, cookies = []) => {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  res.end();
};

/** Защита от подделки запроса с чужого Origin (cookie SameSite=Lax — второй слой). */
const crossOriginBlocked = (req) => {
  const origin = req.headers.origin;
  if (!origin) return false;

  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
};

const safeNext = (value) => {
  const raw = String(value || "");
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
};

/* ── /api/auth/* ─────────────────────────────────────────────────────────── */

async function handleAuth(req, res, url) {
  const path = url.pathname;
  const method = req.method || "GET";

  if (path === "/api/auth/login") {
    if (method !== "GET") return methodNotAllowed(res, ["GET"]);

    if (!isOAuthConfigured()) {
      return sendHtml(
        res,
        503,
        renderAuthPage({
          status: 503,
          title: "Вход через Discord не настроен",
          message:
            "На сервере нет DISCORD_CLIENT_ID или DISCORD_CLIENT_SECRET. Добавьте переменные окружения и перезапустите панель.",
          details: "Локально они берутся из .env, на Vercel — из Project → Settings → Environment Variables."
        })
      );
    }

    const state = randomState();
    const target = buildAuthorizeUrl(state, resolveRedirectUri(req));
    return redirect(res, target);
  }

  if (path === "/api/auth/callback" || path === "/api/auth/discord/callback") {
    if (method !== "GET") return methodNotAllowed(res, ["GET"]);

    const code = url.searchParams.get("code") || "";
    const state = url.searchParams.get("state") || "";
    const next = safeNext(url.searchParams.get("next"));

    if (url.searchParams.get("error")) {
      return sendHtml(
        res,
        401,
        renderAuthPage({
          title: "Вход отменён",
          message: "Discord вернул отказ. Попробуйте войти снова и разрешить доступ приложению."
        })
      );
    }

    // Ссылку открыли вручную или без state — просто начинаем вход заново.
    if (code && !state) return redirect(res, "/api/auth/login");

    if (!code || !verifyState(state)) {
      return sendHtml(
        res,
        400,
        renderAuthPage({
          title: "Сессия входа истекла",
          message: "Ссылка входа устарела или была открыта в другом браузере. Нажмите «Войти снова»."
        })
      );
    }

    let user;
    try {
      const accessToken = await exchangeCode(code, resolveRedirectUri(req));
      user = await fetchDiscordUser(accessToken);
    } catch (error) {
      return sendHtml(
        res,
        502,
        renderAuthPage({
          title: "Discord не ответил",
          message: error instanceof Error ? error.message : "Не удалось завершить вход.",
          details: "Проверьте интернет и повторите попытку через минуту."
        })
      );
    }

    const access = await checkAccess(user);
    if (!access.allowed) {
      return sendHtml(
        res,
        403,
        renderAuthPage({
          title: "Доступа нет",
          message: access.hasAllowlist
            ? "Этот Discord-аккаунт не входит в список персонала панели. Передайте ID ниже тому, кто выдаёт доступ."
            : "Список допущенных аккаунтов на сервере ещё пуст. Передайте ваш ID администратору — он добавит его в ADMIN_DISCORD_IDS.",
          discordId: user.id,
          details: `Аккаунт: ${user.globalName || user.username || user.id}`
        })
      );
    }

    const session = await createSessionCookie(req, {
      ...user,
      name: user.globalName || user.username || user.id
    });

    await logAudit({
      actor: { id: user.id, name: session.user.name },
      action: "ВХОД В ПАНЕЛЬ",
      target: user.id,
      details: "Discord OAuth2"
    });

    return redirect(res, next, [session.header]);
  }

  if (path === "/api/auth/session") {
    if (method !== "GET") return methodNotAllowed(res, ["GET"]);

    const user = await getSession(req);
    if (!user) {
      return send(res, 401, {
        ok: false,
        requiresAuth: true,
        configured: isOAuthConfigured(),
        error: "Требуется вход через Discord."
      });
    }

    return send(res, 200, {
      ok: true,
      configured: isOAuthConfigured(),
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        avatar: user.avatar,
        capabilities: { audit: canViewAudit(user) }
      }
    });
  }

  if (path === "/api/auth/logout") {
    if (method !== "POST" && method !== "GET") return methodNotAllowed(res, ["POST"]);

    if (method === "POST" && crossOriginBlocked(req)) {
      return send(res, 403, { ok: false, error: "Запрос с чужого Origin отклонён." });
    }

    const session = await getSession(req);
    if (session) {
      await revokeSession(session.id, session.iat);
      await logAudit({ actor: session, action: "ВЫХОД ИЗ ПАНЕЛИ", target: session.id });
    }

    if (method === "GET") return redirect(res, "/", [clearSessionCookie(req)]);

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Set-Cookie", clearSessionCookie(req));
    res.end(JSON.stringify({ ok: true }));
    return undefined;
  }

  return send(res, 404, { ok: false, error: "Неизвестный маршрут авторизации." });
}

/* ── /api/admin/* ────────────────────────────────────────────────────────── */

async function handleAdmin(req, res, url, session) {
  const path = url.pathname;
  const method = req.method || "GET";

  if (!["GET", "HEAD"].includes(method) && crossOriginBlocked(req)) {
    return send(res, 403, { ok: false, error: "Запрос с чужого Origin отклонён." });
  }

  const applicationMatch = path.match(/^\/api\/admin\/applications\/([^/]+)\/?$/);
  const memberMatch = path.match(/^\/api\/admin\/members\/([^/]+)\/?$/);
  const eventMatch = path.match(/^\/api\/admin\/events\/([^/]+)\/?$/);
  const reportMatch = path.match(/^\/api\/admin\/reports\/([^/]+)\/?$/);
  const reprimandMatch = path.match(/^\/api\/admin\/reprimands\/([^/]+)\/?$/);

  if (path === "/api/admin/health" || path === "/api/admin/health/") {
    if (method !== "GET") return methodNotAllowed(res, ["GET"]);
    const { status, body } = await handleAdminHealth({ session });
    return send(res, status, body);
  }

  if (path === "/api/admin/applications" || path === "/api/admin/applications/") {
    if (method !== "GET") return methodNotAllowed(res, ["GET"]);
    const { status, body } = await handleAdminList({ session });
    return send(res, status, body);
  }

  if (applicationMatch) {
    if (method !== "PATCH" && method !== "DELETE") return methodNotAllowed(res, ["PATCH", "DELETE"]);

    const reference = decodeURIComponent(applicationMatch[1]);

    if (method === "DELETE") {
      const { status, body } = await handleAdminDelete({ session, reference });
      return send(res, status, body);
    }

    const body = await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } = await handleAdminStatus({ session, reference, payload: body.value });
    return send(res, status, payload);
  }

  if (path === "/api/admin/members" || path === "/api/admin/members/") {
    if (method !== "GET") return methodNotAllowed(res, ["GET"]);
    const { status, body } = await handleAdminMembers({ session });
    return send(res, status, body);
  }

  if (memberMatch) {
    const memberId = decodeURIComponent(memberMatch[1]);
    if (method !== "GET" && method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);

    const body = method === "GET" ? { ok: true, value: {} } : await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } =
      method === "GET"
        ? await handleAdminMember({ session, memberId })
        : await handleAdminMemberAction({ session, memberId, payload: body.value });
    return send(res, status, payload);
  }

  if (path === "/api/admin/events" || path === "/api/admin/events/") {
    if (method !== "GET" && method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);

    const body = method === "GET" ? { ok: true, value: {} } : await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } =
      method === "GET"
        ? await handleAdminEvents({ session })
        : await handleAdminEventCreate({ session, payload: body.value });
    return send(res, status, payload);
  }

  if (eventMatch) {
    if (method !== "POST" && method !== "DELETE") return methodNotAllowed(res, ["POST", "DELETE"]);

    const eventId = decodeURIComponent(eventMatch[1]);

    if (method === "DELETE") {
      const { status, body } = await handleAdminEventDelete({ session, eventId });
      return send(res, status, body);
    }

    const body = await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } = await handleAdminEventAnnounce({ session, eventId, payload: body.value });
    return send(res, status, payload);
  }

  if (path === "/api/admin/reports" || path === "/api/admin/reports/") {
    if (method !== "GET" && method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);

    const body = method === "GET" ? { ok: true, value: {} } : await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } =
      method === "GET"
        ? await handleAdminReports({ session })
        : await handleAdminReportCreate({ session, payload: body.value });
    return send(res, status, payload);
  }

  if (reportMatch) {
    if (method !== "DELETE") return methodNotAllowed(res, ["DELETE"]);

    const reportId = decodeURIComponent(reportMatch[1]);
    const { status, body } = await handleAdminReportDelete({ session, reportId });
    return send(res, status, body);
  }

  if (path === "/api/admin/summary" || path === "/api/admin/summary/") {
    if (method !== "GET" && method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);

    const { status, body } =
      method === "GET"
        ? await handleAdminSummary({ session })
        : await handleAdminSummaryDigest({ session });
    return send(res, status, body);
  }

  if (path === "/api/admin/reprimands" || path === "/api/admin/reprimands/") {
    if (method !== "GET" && method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);

    const body = method === "GET" ? { ok: true, value: {} } : await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } =
      method === "GET"
        ? await handleAdminReprimands({ session })
        : await handleAdminReprimandCreate({ session, payload: body.value });
    return send(res, status, payload);
  }

  if (reprimandMatch) {
    if (method !== "POST") return methodNotAllowed(res, ["POST"]);

    const reprimandId = decodeURIComponent(reprimandMatch[1]);
    const body = await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } = await handleAdminReprimandAction({ session, reprimandId, payload: body.value });
    return send(res, status, payload);
  }

  if (path === "/api/admin/points" || path === "/api/admin/points/") {
    if (method !== "GET" && method !== "POST" && method !== "DELETE") {
      return methodNotAllowed(res, ["GET", "POST", "DELETE"]);
    }

    if (method === "DELETE") {
      const { status, body } = await handleAdminPointsDelete({
        session,
        transactionId: url.searchParams.get("id") || ""
      });
      return send(res, status, body);
    }

    const body = method === "GET" ? { ok: true, value: {} } : await readBody(req);
    if (!body.ok) return send(res, 400, { ok: false, error: "Тело запроса не является корректным JSON." });

    const { status, body: payload } =
      method === "GET"
        ? await handleAdminPoints({ session })
        : await handleAdminPointsAward({ session, payload: body.value });
    return send(res, status, payload);
  }

  return send(res, 404, { ok: false, error: "Неизвестный маршрут панели." });
}

/* ── Общая точка входа ───────────────────────────────────────────────────── */

/**
 * Один обработчик для Vite-мидлвари и для Vercel-функции:
 *   API панели  → /api/admin/*
 *   Авторизация → /api/auth/*
 */
export function createAdminApi() {
  return async function adminApi(req, res, next) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const path = url.pathname;

    if (path === "/api/auth" || path.startsWith("/api/auth/")) {
      return handleAuth(req, res, url);
    }

    if (path === "/api/admin" || path.startsWith("/api/admin/")) {
      const session = await getSession(req);
      if (!session) return unauthorized(res);

      // Журнал — отдельный маршрут: он доступен только своим ID.
      if (path === "/api/admin/audit" || path === "/api/admin/audit/") {
        const method = req.method || "GET";
        if (method !== "GET") return methodNotAllowed(res, ["GET"]);

        if (!canViewAudit(session)) {
          return send(res, 403, { ok: false, error: "Журнал доступен только тем, кому он разрешён." });
        }

        try {
          const entries = await listAudit({ limit: 300 });
          return send(res, 200, { ok: true, entries });
        } catch (error) {
          return send(res, 502, {
            ok: false,
            error: `Не удалось прочитать журнал: ${error instanceof Error ? error.message : "ошибка хранилища"}`
          });
        }
      }

      const method = req.method || "GET";
      const mutation = !["GET", "HEAD"].includes(method);
      const body = mutation ? await readBody(req) : null;

      await handleAdmin(req, res, url, session);

      if (mutation && res.statusCode < 400) {
        await logAudit({
          actor: session,
          ...describeAction({ method, path, body: body?.value, url })
        });
      }

      return undefined;
    }

    if (typeof next === "function") return next();

    return send(res, 404, { ok: false, error: "Не найдено." });
  };
}

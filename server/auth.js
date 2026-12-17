/**
 * Discord OAuth2 authentication.
 *
 * Вход в панель — только через Discord. Пароля нет ни в клиентском бандле, ни
 * на сервере. После входа Discord отдаёт ID аккаунта, и сервер сверяет его со
 * списком ADMIN_DISCORD_IDS (или с ролью ADMIN_ROLE_ID на сервере).
 *
 * Сессия — подписанная HMAC-SHA256 cookie (HttpOnly, SameSite=Lax). Никаких
 * токенов Discord в браузер не отдаём: cookie живёт на сервере и проверяется
 * каждым запросом к /api/admin/*.
 *
 * Файл выполняется только на сервере (Vite middleware, Vercel function).
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { loadLocalEnv } from "./env.js";
import { revokedSessionAt } from "./store.js";

export const SESSION_COOKIE = "nswdg_session";
const SESSION_TTL_SECONDS = 60 * 60 * 12;
const STATE_TTL_SECONDS = 60 * 10;

const DISCORD_API = "https://discord.com/api";

const listFromEnv = (value) =>
  String(value || "")
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

/** Все настройки читаются на каждый вызов: правка переменных не требует рестарта. */
export const getAuthConfig = () => {
  loadLocalEnv();

  const clientSecret = (process.env.DISCORD_CLIENT_SECRET || "").trim();

  return {
    clientId: (process.env.DISCORD_CLIENT_ID || "").trim(),
    clientSecret,
    sessionSecret: (process.env.SESSION_SECRET || "").trim() || clientSecret,
    redirectUri: (process.env.DISCORD_REDIRECT_URI || "").trim(),
    publicUrl: (process.env.PUBLIC_SITE_URL || "").trim().replace(/\/+$/, ""),
    allowIds: listFromEnv(process.env.ADMIN_DISCORD_IDS),
    guildId: (process.env.DISCORD_GUILD_ID || "").trim(),
    roleId: (process.env.ADMIN_ROLE_ID || "").trim(),
    botToken: (process.env.DISCORD_BOT_TOKEN || "").trim()
  };
};

export const isOAuthConfigured = () => {
  const config = getAuthConfig();
  return Boolean(config.clientId && config.clientSecret && config.sessionSecret);
};

/* ── Cookie helpers ───────────────────────────────────────────────────────── */

export const parseCookies = (header) => {
  const jar = {};

  for (const chunk of String(header || "").split(";")) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const name = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (!name) continue;
    try {
      jar[name] = decodeURIComponent(value);
    } catch {
      jar[name] = value;
    }
  }

  return jar;
};

const isSecureRequest = (req) => {
  const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  if (forwarded) return forwarded === "https";
  return Boolean(req.socket?.encrypted);
};

const serializeCookie = (name, value, { maxAge, secure, httpOnly = true }) => {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", `Max-Age=${maxAge}`, "SameSite=Lax"];
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

/* ── Подпись сессии ───────────────────────────────────────────────────────── */

const hmac = (value, secret) => createHmac("sha256", secret).update(value).digest("base64url");

const safeEqual = (left, right) => {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};

const signSession = (payload, secret) => {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${hmac(body, secret)}`;
};

const readSessionToken = (token, secret) => {
  const [body, signature] = String(token || "").split(".");
  if (!body || !signature) return null;
  if (!safeEqual(signature, hmac(body, secret))) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload?.id) return null;
    if (Number(payload.exp || 0) * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
};

/* ── OAuth ────────────────────────────────────────────────────────────────── */

/**
 * Адрес возврата. DISCORD_REDIRECT_URI задаётся вручную; иначе собирается из
 * PUBLIC_SITE_URL либо из заголовков запроса (Vercel присылает x-forwarded-*).
 */
export const resolveRedirectUri = (req) => {
  const config = getAuthConfig();

  if (config.redirectUri) {
    // Явно заданный адрес возврата используем как есть — с любым путём:
    // корень сайта, /api/auth/callback или /api/auth/discord/callback.
    try {
      new URL(config.redirectUri);
      return config.redirectUri;
    } catch {
      /* некорректный URL — игнорируем и собираем адрес сами */
    }
  }

  if (config.publicUrl) return `${config.publicUrl}/`;

  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || (isSecureRequest(req) ? "https" : "http");
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:5174").split(",")[0].trim();
  // В Discord у этого приложения зарегистрирован корень сайта (например,
  // http://localhost:5174/). Код приходит на "/", а oauthBounce в клиенте
  // перебрасывает его на /api/auth/callback — поэтому используем корень.
  return `${proto}://${host}/`;
};

export const buildAuthorizeUrl = (state, redirectUri) => {
  const config = getAuthConfig();
  const url = new URL(`${DISCORD_API}/oauth2/authorize`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "identify");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "consent");
  return url.toString();
};

export const exchangeCode = async (code, redirectUri) => {
  const config = getAuthConfig();

  const response = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri
    }),
    signal: AbortSignal.timeout(12_000)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(`Discord отклонил обмен кода (HTTP ${response.status}).`);
  }

  return data.access_token;
};

export const fetchDiscordUser = async (accessToken) => {
  const response = await fetch(`${DISCORD_API}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    throw new Error(`Не удалось получить профиль Discord (HTTP ${response.status}).`);
  }

  return {
    id: String(data.id),
    username: data.username || "",
    globalName: data.global_name || "",
    avatar: data.avatar || "",
    discriminator: data.discriminator || "0"
  };
};

const PERM_ADMINISTRATOR = 8n;
const PERM_MANAGE_GUILD = 32n;

let rolesCache = { guildId: "", at: 0, roles: [] };

const fetchGuildRoles = async (guildId, token) => {
  const fresh = rolesCache.guildId === guildId && Date.now() - rolesCache.at < 5 * 60 * 1000;
  if (fresh) return rolesCache.roles;

  const response = await fetch(`${DISCORD_API}/guilds/${guildId}/roles`, {
    headers: { Authorization: `Bot ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000)
  });

  if (!response.ok) throw new Error(`Список ролей недоступен (HTTP ${response.status}).`);

  const roles = await response.json().catch(() => []);
  rolesCache = { guildId, at: Date.now(), roles: Array.isArray(roles) ? roles : [] };
  return rolesCache.roles;
};

/** Администратор или «Управление сервером» — стартовый доступ, пока список ID пуст. */
const isGuildManager = async (userId) => {
  const config = getAuthConfig();
  if (!config.guildId || !config.botToken) return false;

  try {
    const memberResponse = await fetch(`${DISCORD_API}/guilds/${config.guildId}/members/${userId}`, {
      headers: { Authorization: `Bot ${config.botToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000)
    });

    if (!memberResponse.ok) return false;

    const member = await memberResponse.json().catch(() => ({}));
    // @everyone имеет ID, равный ID сервера.
    const memberRoles = new Set([config.guildId, ...(member.roles || [])]);
    const roles = await fetchGuildRoles(config.guildId, config.botToken);

    return roles.some((role) => {
      if (!memberRoles.has(role.id)) return false;
      try {
        return (BigInt(role.permissions) & (PERM_ADMINISTRATOR | PERM_MANAGE_GUILD)) !== 0n;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
};

/**
 * Кто имеет доступ.
 *   1. ADMIN_DISCORD_IDS — точный список ID.
 *   2. ADMIN_ROLE_ID (+ DISCORD_GUILD_ID и DISCORD_BOT_TOKEN) — роль на сервере.
 *   3. Стартовый доступ: пока ни список, ни роль не заданы, пускаем тех, у кого
 *      на сервере есть «Администратор» или «Управление сервером» — иначе первый
 *      вход после деплоя был бы невозможен. Как только появится ID или роль,
 *      это правило отключается.
 * Всё остальное → доступ закрыт (fail closed).
 */
export const checkAccess = async (user) => {
  const config = getAuthConfig();
  const id = String(user?.id || "");

  if (!id) return { allowed: false, reason: "not-allowed" };
  if (config.allowIds.includes(id)) return { allowed: true, via: "id" };

  if (config.roleId && config.guildId && config.botToken) {
    try {
      const response = await fetch(`${DISCORD_API}/guilds/${config.guildId}/members/${id}`, {
        headers: { Authorization: `Bot ${config.botToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000)
      });

      if (response.ok) {
        const member = await response.json().catch(() => ({}));
        if ((member.roles || []).includes(config.roleId)) return { allowed: true, via: "role" };
      }
    } catch {
      // Discord недоступен — падаем обратно на список ID, он уже не совпал.
    }
  }

  const bootstrap = !config.allowIds.length && !config.roleId;
  if (bootstrap && (await isGuildManager(id))) return { allowed: true, via: "guild-manager" };

  return {
    allowed: false,
    reason: "not-allowed",
    hasAllowlist:
      config.allowIds.length > 0 ||
      Boolean(config.roleId && config.guildId && config.botToken) ||
      Boolean(config.guildId && config.botToken)
  };
};

/* ── Публичные хелперы сессии ─────────────────────────────────────────────── */

export const createSessionCookie = async (req, user) => {
  const config = getAuthConfig();
  // Выход гасит все прошлые токены аккаунта, поэтому новый вход обязан
  // выдавать метку времени строго позже последнего выхода.
  const revokedAt = await revokedSessionAt(user.id).catch(() => 0);
  const issuedAt = Math.max(Math.floor(Date.now() / 1000), Math.floor(revokedAt) + 1);
  const payload = {
    id: user.id,
    name: user.name || user.globalName || user.username || user.id,
    username: user.username || "",
    avatar: user.avatar || "",
    iat: issuedAt,
    exp: issuedAt + SESSION_TTL_SECONDS
  };

  return {
    header: serializeCookie(SESSION_COOKIE, signSession(payload, config.sessionSecret), {
      maxAge: SESSION_TTL_SECONDS,
      secure: isSecureRequest(req)
    }),
    user: payload
  };
};

export const clearSessionCookie = (req) =>
  serializeCookie(SESSION_COOKIE, "", { maxAge: 0, secure: isSecureRequest(req) });

/** Текущий пользователь панели или null. Без входа через Discord сессии нет. */
export const getSession = async (req) => {
  const config = getAuthConfig();
  if (!config.sessionSecret) return null;

  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;

  const session = readSessionToken(token, config.sessionSecret);
  if (!session) return null;

  // После выхода из панели старые токены больше не принимаются:
  // нужен заново войти через Discord, даже если cookie где-то сохранилась.
  const revokedAt = await revokedSessionAt(session.id).catch(() => 0);
  if (revokedAt && Number(session.iat) <= revokedAt) return null;

  return session;
};

export const SESSION_TTL = SESSION_TTL_SECONDS;

/* ── Страницы результата входа ────────────────────────────────────────────── */

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);

export const renderAuthPage = ({ title, message, details = "", discordId = "", status = 200 }) => {
  const idBlock = discordId
    ? `<div class="id-box"><span>Ваш Discord ID</span><code>${escapeHtml(discordId)}</code></div>`
    : "";

  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:28px;
    background:#05070a radial-gradient(900px 500px at 70% -10%, #16c7d022, transparent 65%);
    color:#e4ecf2; font-family:"Inter", system-ui, sans-serif; }
  main { width:min(560px, 100%); border:1px solid #1c2a36; border-radius:6px; padding:34px;
    background:linear-gradient(180deg, #0c1218, #080c11); box-shadow:0 40px 90px -50px #000; }
  h1 { font-size:22px; letter-spacing:.02em; margin:0 0 12px; }
  p { color:#93a4b2; line-height:1.65; font-size:14px; margin:0 0 14px; }
  .id-box { margin:18px 0; padding:14px 16px; border:1px dashed #2b4250; border-radius:4px;
    display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
  .id-box span { font-size:11px; letter-spacing:.16em; text-transform:uppercase; color:#6c8290; }
  .id-box code { font-family:"JetBrains Mono", ui-monospace, monospace; color:#5ce1e6; font-size:15px; }
  .actions { display:flex; gap:10px; flex-wrap:wrap; margin-top:22px; }
  a { text-decoration:none; font-size:12px; letter-spacing:.12em; text-transform:uppercase;
    padding:11px 18px; border-radius:3px; border:1px solid #26343f; color:#cfe0e9; }
  a.primary { background:#5ce1e6; border-color:#5ce1e6; color:#04181a; font-weight:600; }
  small { display:block; color:#5b6b77; font-size:11px; margin-top:18px; }
</style></head>
<body><main>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(message)}</p>
  ${idBlock}
  ${details ? `<p>${escapeHtml(details)}</p>` : ""}
  <div class="actions">
    <a class="primary" href="/api/auth/login">Войти снова</a>
    <a href="/">На главную</a>
  </div>
  <small>NSWDG · панель персонала</small>
</main></body></html>`;
};

export const sendHtml = (res, status, html) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(html);
};

/**
 * state подписан ключом сессии. Проверка не зависит от cookie: вход не ломается,
 * если браузер потерял cookie между Discord и панелью или ссылку открыли заново.
 */
export const randomState = () => {
  const secret = getAuthConfig().sessionSecret;
  const nonce = `${Date.now().toString(36)}.${randomBytes(16).toString("base64url")}`;
  return secret ? `${nonce}.${hmac(nonce, secret)}` : nonce;
};

export const verifyState = (state) => {
  const secret = getAuthConfig().sessionSecret;
  if (!secret) return false;

  const parts = String(state || "").split(".");
  if (parts.length !== 3) return false;

  const nonce = `${parts[0]}.${parts[1]}`;
  if (!safeEqual(parts[2], hmac(nonce, secret))) return false;

  const issued = Number.parseInt(parts[0], 36);
  return Number.isFinite(issued) && Date.now() - issued < STATE_TTL_SECONDS * 1000;
};

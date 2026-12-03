/**
 * Discord guild reads and moderation for the local staff panel.
 *
 * Uses the existing bot (`DISCORD_BOT_TOKEN`) and `DISCORD_GUILD_ID`.
 * Requires Server Members Intent for the member list/search. Role changes need
 * "Manage Roles" and the bot role ABOVE the managed roles; kicks/bans need the
 * matching permissions and a higher role than the target.
 */
import { loadLocalEnv } from "./env.js";

const API_BASE = "https://discord.com/api/v10";

export class DiscordError extends Error {}

const env = (name) => (process.env[name] || "").trim();

const getConfig = () => {
  loadLocalEnv();
  return { token: env("DISCORD_BOT_TOKEN"), guildId: env("DISCORD_GUILD_ID") };
};

export const isDiscordConfigured = () => {
  const { token, guildId } = getConfig();
  return Boolean(token && guildId);
};

const SNOWFLAKE = /^\d{15,25}$/;

export const isSnowflake = (value) => SNOWFLAKE.test(String(value || ""));

const describeHttp = (status, what) => {
  if (status === 401) return `Discord отклонил токен бота (401) при запросе: ${what}.`;
  if (status === 403) {
    return `Discord отказал (403) при запросе: ${what}. Проверьте права бота (Manage Roles / Kick Members / Ban Members) и что его роль выше целевой.`;
  }
  if (status === 404) return `Discord не нашёл ресурс (404) при запросе: ${what}. Проверьте DISCORD_GUILD_ID и ID участника.`;
  return `Discord ответил HTTP ${status} при запросе: ${what}.`;
};

async function api(path, { method = "GET", body, reason } = {}) {
  const { token, guildId } = getConfig();
  if (!token || !guildId) {
    throw new DiscordError(
      "Discord не настроен: заполните DISCORD_BOT_TOKEN и DISCORD_GUILD_ID в .env."
    );
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(reason ? { "X-Audit-Log-Reason": encodeURIComponent(reason.slice(0, 400)) } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000)
    });
  } catch (error) {
    const code = error?.cause?.code || error?.name || "";
    throw new DiscordError(`Нет связи с Discord${code ? ` (${code})` : ""}. Проверьте сеть и повторите попытку.`);
  }

  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const suffix = detail?.message ? ` (${detail.message})` : "";
    const error = new DiscordError(`${describeHttp(response.status, path.split("?")[0])}${suffix}`);
    error.status = response.status;
    error.code = detail?.code;
    error.retryAfter = Number(detail?.retry_after) || Number(response.headers.get("retry-after")) || 0;
    throw error;
  }

  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

/** Все роли гильдии, от высокой к низкой. */
export async function getGuildRoles() {
  const { guildId } = getConfig();
  const roles = await api(`/guilds/${guildId}/roles`);
  if (!Array.isArray(roles)) return [];

  return roles
    .map((role) => ({
      id: role.id,
      name: role.name,
      color: role.color || 0,
      position: Number(role.position) || 0,
      managed: Boolean(role.managed),
      isEveryone: role.id === guildId
    }))
    .sort((a, b) => b.position - a.position);
}

/** Наивысшая позиция среди ролей бота — граница, выше которой он не управляет. */
async function getBotTopPosition() {
  const { guildId } = getConfig();
  try {
    const me = await api("/users/@me");
    if (!me?.id) return null;

    const member = await api(`/guilds/${guildId}/members/${me.id}`);
    const roleIds = Array.isArray(member?.roles) ? member.roles : [];
    const roles = await getGuildRoles();
    const own = roles.filter((role) => roleIds.includes(role.id));
    return {
      botId: me.id,
      topPosition: own.length ? Math.max(...own.map((role) => role.position)) : 0
    };
  } catch {
    return null;
  }
}

const roleName = (role) => role?.name || role?.id || "роль";

/**
 * Список участников + роли + признак, какие роли бот может выдавать.
 * Пагинация по 1000; на серверах больше 1000 участников делает несколько запросов.
 */
export async function listGuildMembers() {
  const { guildId } = getConfig();
  const roles = await getGuildRoles();
  const roleNames = Object.fromEntries(roles.map((role) => [role.id, role.name]));
  const bot = await getBotTopPosition();
  const topPosition = bot?.topPosition ?? null;

  let members = [];
  let warning = "";

  try {
    members = await bulkMembers(guildId, roleNames);
  } catch (error) {
    // Without the Server Members Intent Discord hides the bulk list (403),
    // but the search endpoint still answers. Build the roster from it.
    if (error?.status !== 403) throw error;
    members = await searchRoster(guildId, roleNames);
    warning =
      "Discord не отдал полный список участников: Server Members Intent выключен в Developer Portal → Bot. Список собран через поиск Discord, может быть неполным.";
  }

  return {
    members,
    warning,
    roles: roles
      .filter((role) => !role.isEveryone)
      .map((role) => ({
        ...role,
        assignable:
          topPosition !== null && !role.managed && role.position < topPosition
      })),
    botTopPosition: topPosition,
    roleGrantEnabled: topPosition !== null && topPosition > 0
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const toMember = (member, roleNames) => {
  const user = member.user || {};
  return {
    id: user.id,
    username: user.username || "",
    globalName: user.global_name || "",
    nick: member.nick || "",
    displayName: member.nick || user.global_name || user.username || user.id,
    bot: Boolean(user.bot),
    joinedAt: member.joined_at || "",
    timeoutUntil: member.communication_disabled_until || "",
    roles: (member.roles || []).map((id) => ({ id, name: roleNames[id] || id }))
  };
};

async function bulkMembers(guildId, roleNames) {
  const members = [];
  let after = "0";

  for (let page = 0; page < 10; page += 1) {
    const chunk = await api(`/guilds/${guildId}/members?limit=1000&after=${after}`);
    if (!Array.isArray(chunk) || !chunk.length) break;
    chunk.forEach((member) => members.push(toMember(member, roleNames)));

    after = chunk[chunk.length - 1]?.user?.id || "";
    if (!after || chunk.length < 1000) break;
  }

  return members;
}

/**
 * Поиск по буквам/цифрам: покрывает все Discord-имена. Кешируется в памяти на
 * 10 минут, потому что Discord разрешает только 10 запросов поиска за 10 секунд.
 */
let rosterCache = { at: 0, members: [] };
const ROSTER_TTL = 10 * 60 * 1000;

export const invalidateRosterCache = () => { rosterCache = { at: 0, members: [] }; };

async function searchRoster(guildId, roleNames) {
  if (rosterCache.members.length && Date.now() - rosterCache.at < ROSTER_TTL) {
    return rosterCache.members;
  }

  const queries = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
  const found = new Map();

  for (let index = 0; index < queries.length; index += 10) {
    const batch = queries.slice(index, index + 10);
    const results = await Promise.all(
      batch.map(async (query) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const data = await api(
              `/guilds/${guildId}/members/search?query=${encodeURIComponent(query)}&limit=1000`
            );
            return Array.isArray(data) ? data : [];
          } catch (error) {
            if (error?.status === 429) {
              await sleep(((error.retryAfter || 2) + 0.4) * 1000);
              continue;
            }
            if (error?.status === 403) throw error;
            return [];
          }
        }
        return [];
      })
    );

    results.flat().forEach((member) => found.set(member.user.id, member));
    if (index + 10 < queries.length) await sleep(10_300);
  }

  const members = [...found.values()].map((member) => toMember(member, roleNames));
  rosterCache = { at: Date.now(), members };
  return members;
}

export async function getGuildMember(memberId) {
  if (!isSnowflake(memberId)) {
    throw new DiscordError("Некорректный Discord ID участника.");
  }

  const { guildId } = getConfig();
  const roles = await getGuildRoles();
  const roleNames = Object.fromEntries(roles.map((role) => [role.id, role.name]));

  const member = await api(`/guilds/${guildId}/members/${memberId}`);
  const user = member?.user || {};

  return {
    id: user.id || memberId,
    username: user.username || "",
    globalName: user.global_name || "",
    nick: member?.nick || "",
    displayName: member?.nick || user.global_name || user.username || memberId,
    bot: Boolean(user.bot),
    joinedAt: member?.joined_at || "",
    timeoutUntil: member?.communication_disabled_until || "",
    roles: (member?.roles || []).map((id) => ({ id, name: roleNames[id] || id }))
  };
}

/** Забанен ли участник — отдельный запрос: 404 означает «не забанен». */
export async function isMemberBanned(memberId) {
  if (!isSnowflake(memberId)) return false;
  const { guildId } = getConfig();

  try {
    await api(`/guilds/${guildId}/bans/${memberId}`);
    return true;
  } catch (error) {
    if (error?.status === 404) return false;
    throw error;
  }
}

const ensureCanManageRole = async (roleId) => {
  if (!isSnowflake(roleId)) {
    throw new DiscordError("Некорректный ID роли.");
  }

  const { guildId } = getConfig();
  if (roleId === guildId) {
    throw new DiscordError("Роль @everyone нельзя выдавать или снимать вручную.");
  }

  const [roles, bot] = await Promise.all([getGuildRoles(), getBotTopPosition()]);
  const role = roles.find((entry) => entry.id === roleId);
  if (!role) {
    throw new DiscordError("Роль не найдена на сервере — обновите список ролей.");
  }
  if (role.managed) {
    throw new DiscordError(`Роль «${role.name}» управляется интеграцией, её нельзя менять вручную.`);
  }
  if (!bot || role.position >= bot.topPosition) {
    throw new DiscordError(
      `Роль «${role.name}» стоит выше или на уровне роли бота — Discord не позволит её выдать. Поднимите роль бота в Server Settings → Roles выше управляемых ролей.`
    );
  }

  return role;
};

export async function addRoleToMember(memberId, roleId) {
  if (!isSnowflake(memberId)) throw new DiscordError("Некорректный Discord ID участника.");
  const role = await ensureCanManageRole(roleId);
  const { guildId } = getConfig();

  await api(`/guilds/${guildId}/members/${memberId}/roles/${role.id}`, {
    method: "PUT",
    reason: `Панель NSWDG: выдача роли ${role.name}`
  });

  return { roleId: role.id, roleName: role.name };
}

export async function removeRoleFromMember(memberId, roleId) {
  if (!isSnowflake(memberId)) throw new DiscordError("Некорректный Discord ID участника.");
  const role = await ensureCanManageRole(roleId);
  const { guildId } = getConfig();

  await api(`/guilds/${guildId}/members/${memberId}/roles/${role.id}`, {
    method: "DELETE",
    reason: `Панель NSWDG: снятие роли ${role.name}`
  });

  return { roleId: role.id, roleName: role.name };
}

const ensureTargetBelowBot = async (memberId) => {
  if (!isSnowflake(memberId)) throw new DiscordError("Некорректный Discord ID участника.");
  const bot = await getBotTopPosition();
  if (!bot) {
    throw new DiscordError("Не удалось проверить иерархию ролей бота — действие отменено.");
  }
  if (memberId === bot.botId) {
    throw new DiscordError("Нельзя применить действие к самому боту.");
  }

  const target = await getGuildMember(memberId);
  if (target.roles.length) {
    const roles = await getGuildRoles();
    const positionById = Object.fromEntries(roles.map((role) => [role.id, role.position]));
    const top = Math.max(...target.roles.map((role) => positionById[role.id] || 0));
    if (top >= bot.topPosition) {
      throw new DiscordError(
        "Участник стоит выше или на уровне роли бота — Discord не позволит его исключить. Поднимите роль бота в Server Settings → Roles."
      );
    }
  }

  return target;
};

export async function kickMember(memberId, reason) {
  const target = await ensureTargetBelowBot(memberId);
  const { guildId } = getConfig();

  await api(`/guilds/${guildId}/members/${memberId}`, {
    method: "DELETE",
    reason: reason || "Панель NSWDG: исключение участника"
  });

  return { id: target.id, name: target.displayName };
}

export async function banMember(memberId, reason) {
  const target = await ensureTargetBelowBot(memberId);
  const { guildId } = getConfig();

  await api(`/guilds/${guildId}/bans/${memberId}`, {
    method: "PUT",
    body: { delete_message_seconds: 0 },
    reason: reason || "Панель NSWDG: бан участника"
  });

  return { id: target.id, name: target.displayName };
}

/** Снятие бана: участник не должен быть на сервере, иерархия тут не мешает. */
export async function unbanMember(memberId, reason) {
  if (!isSnowflake(memberId)) throw new DiscordError("Некорректный Discord ID участника.");
  const { guildId } = getConfig();

  await api(`/guilds/${guildId}/bans/${memberId}`, {
    method: "DELETE",
    reason: reason || "Панель NSWDG: снятие бана"
  });

  return { id: memberId, name: memberId };
}

export const TIMEOUT_MAX_MINUTES = 28 * 24 * 60;

/** Таймаут (communication disabled) — мьют без исключения с сервера. */
export async function timeoutMember(memberId, minutes, reason) {
  const amount = Number(minutes);
  if (!Number.isFinite(amount) || amount < 1) {
    throw new DiscordError("Длительность таймаута должна быть не меньше 1 минуты.");
  }
  if (amount > TIMEOUT_MAX_MINUTES) {
    throw new DiscordError("Discord разрешает таймаут максимум на 28 дней.");
  }

  const target = await ensureTargetBelowBot(memberId);
  const { guildId } = getConfig();
  const until = new Date(Date.now() + Math.round(amount * 60_000)).toISOString();

  await api(`/guilds/${guildId}/members/${memberId}`, {
    method: "PATCH",
    body: { communication_disabled_until: until },
    reason: reason || "Панель NSWDG: таймаут участника"
  });

  return {
    id: target.id,
    name: target.displayName,
    until,
    minutes: Math.round(amount)
  };
}

export async function clearTimeoutMember(memberId, reason) {
  const target = await ensureTargetBelowBot(memberId);
  const { guildId } = getConfig();

  await api(`/guilds/${guildId}/members/${memberId}`, {
    method: "PATCH",
    body: { communication_disabled_until: null },
    reason: reason || "Панель NSWDG: снятие таймаута"
  });

  return { id: target.id, name: target.displayName };
}

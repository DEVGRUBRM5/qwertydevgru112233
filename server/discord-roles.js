/**
 * Automatic role grant for accepted applications.
 *
 * A role can only be given to a guild member, and Discord needs the numeric
 * user id — while the form collects a Discord handle. So the member is looked
 * up by that handle (`DISCORD_BOT_TOKEN` must have Server Members Intent on).
 *
 * Configured with:
 *   DISCORD_GUILD_ID            — id of the Discord server
 *   DISCORD_ACCEPTED_ROLE_IDS   — comma-separated role ids granted on ACCEPTED
 *
 * The bot needs "Manage Roles" and its own role must sit ABOVE the granted
 * roles, otherwise Discord answers 403 and the panel shows why.
 */
import { loadLocalEnv } from "./env.js";

const API_BASE = "https://discord.com/api/v10";

export class RoleError extends Error {}

const env = (name) => (process.env[name] || "").trim();

const getConfig = () => {
  loadLocalEnv();

  return {
    token: env("DISCORD_BOT_TOKEN"),
    guildId: env("DISCORD_GUILD_ID"),
    roleIds: env("DISCORD_ACCEPTED_ROLE_IDS")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
  };
};

export const isRoleGrantConfigured = () => {
  const { token, guildId, roleIds } = getConfig();
  return Boolean(token && guildId && roleIds.length);
};

async function api(path, init = {}) {
  const { token } = getConfig();

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bot ${token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {})
      },
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    const code = error?.cause?.code || error?.name || "";
    throw new RoleError(`Нет связи с Discord${code ? ` (${code})` : ""} при выдаче роли.`);
  }

  return response;
}

const handlesFor = (application) => {
  const raw = String(application?.discord || "").trim().replace(/^@/, "");
  if (!raw) return [];

  // "name#1234" (old) → both the full handle and the bare name are tried.
  return [...new Set([raw, raw.split("#")[0]].filter(Boolean).map((value) => value.toLowerCase()))];
};

const memberHandles = (member) =>
  [member?.user?.username, member?.user?.global_name, member?.user?.display_name, member?.nick]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());

async function resolveMember(guildId, application) {
  const handles = handlesFor(application);
  if (!handles.length) {
    return { member: null, reason: "В заявке не указано имя Discord, искать участника не по чему." };
  }

  const query = handles[handles.length - 1];
  const response = await api(`/guilds/${guildId}/members/search?query=${encodeURIComponent(query)}&limit=25`);

  if (response.status === 403) {
    throw new RoleError(
      "Discord запретил поиск участников. Включите Server Members Intent в Discord Developer Portal → Bot."
    );
  }

  if (!response.ok) {
    throw new RoleError(`Поиск участника в Discord не удался (HTTP ${response.status}).`);
  }

  const members = await response.json();
  const found = Array.isArray(members)
    ? members.find((member) => memberHandles(member).some((name) => handles.includes(name)))
    : null;

  return {
    member: found || null,
    reason: `Участник «${application.discord}» не найден на сервере — роль не выдана.`
  };
}

const readRoleNames = async (guildId) => {
  const response = await api(`/guilds/${guildId}/roles`);
  if (!response.ok) return {};

  const roles = await response.json().catch(() => []);
  if (!Array.isArray(roles)) return {};

  return Object.fromEntries(roles.map((role) => [role.id, role.name]));
};

const describeFailure = (status, body) => {
  if (status === 403) {
    return "Discord отказал (403): у бота нет права «Управление ролями» или его роль стоит ниже выдаваемой.";
  }
  if (status === 404) {
    return "Discord не нашёл роль или участника (404) — проверьте DISCORD_ACCEPTED_ROLE_IDS и DISCORD_GUILD_ID.";
  }
  return `Discord ответил HTTP ${status}${body?.message ? ` (${body.message})` : ""} при выдаче роли.`;
};

/**
 * Grants the configured roles to the applicant's Discord member.
 * Never throws: the panel always gets a human-readable outcome to display.
 */
export async function assignAcceptedRoles(application) {
  const { guildId, roleIds } = getConfig();
  const at = new Date().toISOString();

  if (!isRoleGrantConfigured()) {
    return {
      status: "skipped",
      at,
      message:
        "Автовыдача ролей не настроена: заполните DISCORD_BOT_TOKEN, DISCORD_GUILD_ID и DISCORD_ACCEPTED_ROLE_IDS в .env."
    };
  }

  try {
    const { member, reason } = await resolveMember(guildId, application);
    if (!member) return { status: "failed", at, message: reason };

    const names = await readRoleNames(guildId);
    const granted = [];
    const failures = [];

    for (const roleId of roleIds) {
      const response = await api(
        `/guilds/${guildId}/members/${member.user.id}/roles/${encodeURIComponent(roleId)}`,
        { method: "PUT" }
      );

      if (response.ok) {
        granted.push(roleId);
        continue;
      }

      const body = await response.json().catch(() => ({}));
      failures.push(describeFailure(response.status, body));
    }

    const grantedNames = granted.map((roleId) => names[roleId] || roleId);
    const memberName = member.nick || member.user?.global_name || member.user?.username || member.user?.id;

    if (!granted.length) {
      return { status: "failed", at, memberId: member.user?.id, memberName, message: failures[0] };
    }

    return {
      status: failures.length ? "failed" : "granted",
      at,
      memberId: member.user?.id,
      memberName,
      roleIds: granted,
      roleNames: grantedNames,
      message: failures.length
        ? `Выдано не всё: ${grantedNames.join(", ")}. ${failures[0]}`
        : `Роль выдана: ${grantedNames.join(", ")} — участник ${memberName}.`
    };
  } catch (error) {
    return {
      status: "failed",
      at,
      message: error instanceof RoleError ? error.message : "Непредвиденная ошибка при выдаче роли."
    };
  }
}

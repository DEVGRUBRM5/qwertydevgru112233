/**
 * Direct messages from the bot to a guild member.
 *
 * Discord only lets a bot DM someone it shares a guild with, so the recipient
 * is resolved from the guild: either by the numeric id (staff panel) or by the
 * Discord handle typed into an application. A DM is a courtesy notification —
 * it never blocks or rolls back an admin action, so every failure is returned
 * as data instead of being thrown.
 */
import { loadLocalEnv } from "./env.js";

const API_BASE = "https://discord.com/api/v10";
const SNOWFLAKE = /^\d{15,25}$/;

const env = (name) => (process.env[name] || "").trim();

const getConfig = () => {
  loadLocalEnv();
  return { token: env("DISCORD_BOT_TOKEN"), guildId: env("DISCORD_GUILD_ID") };
};

export const isDmConfigured = () => {
  const { token, guildId } = getConfig();
  return Boolean(token && guildId);
};

async function api(path, init = {}) {
  const { token } = getConfig();

  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bot ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {})
    },
    signal: AbortSignal.timeout(12_000)
  });
}

const handlesFor = (username) => {
  const raw = String(username || "").trim().replace(/^@/, "");
  if (!raw) return [];
  return [...new Set([raw, raw.split("#")[0]].filter(Boolean).map((value) => value.toLowerCase()))];
};

const memberHandles = (member) =>
  [member?.user?.username, member?.user?.global_name, member?.user?.display_name, member?.nick]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());

const DM_HINTS = {
  50007: "у участника закрыты личные сообщения от участников сервера.",
  50035: "Discord счёл сообщение некорректным.",
  50278: "у бота нет доступа к этому участнику."
};

const explain = (status, body) => {
  if (body?.code && DM_HINTS[body.code]) return DM_HINTS[body.code];
  if (status === 403) return "Discord запретил отправку ЛС (403).";
  if (status === 404) return "Discord не нашёл участника или канал ЛС (404).";
  return `Discord ответил HTTP ${status}${body?.message ? ` (${body.message})` : ""}.`;
};

async function resolveUserId({ memberId, username }) {
  if (SNOWFLAKE.test(String(memberId || ""))) {
    return { userId: String(memberId) };
  }

  const handles = handlesFor(username);
  if (!handles.length) {
    return { error: "в заявке не указан ник Discord." };
  }

  const { guildId } = getConfig();
  const query = handles[handles.length - 1];
  const response = await api(
    `/guilds/${guildId}/members/search?query=${encodeURIComponent(query)}&limit=25`
  );

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    return { error: `поиск участника не удался: ${explain(response.status, body)}` };
  }

  const members = await response.json().catch(() => []);
  const found = Array.isArray(members)
    ? members.find((member) => memberHandles(member).some((name) => handles.includes(name)))
    : null;

  if (!found?.user?.id) {
    return { error: `участник «${username}» не найден на сервере.` };
  }

  return { userId: found.user.id };
}

/**
 * Sends `content` to one member.
 * @returns {{status: "sent"|"failed"|"skipped", message: string, userId?: string}}
 */
export async function sendDirectMessage({ memberId, username, content }) {
  if (!isDmConfigured()) {
    return { status: "skipped", message: "ЛС не отправлено: заполните DISCORD_BOT_TOKEN и DISCORD_GUILD_ID." };
  }

  if (!String(content || "").trim()) {
    return { status: "skipped", message: "ЛС не отправлено: пустой текст." };
  }

  try {
    const target = await resolveUserId({ memberId, username });
    if (target.error) return { status: "failed", message: `ЛС не отправлено: ${target.error}.` };

    const channelResponse = await api("/users/@me/channels", {
      method: "POST",
      body: JSON.stringify({ recipient_id: target.userId })
    });

    if (!channelResponse.ok) {
      const body = await channelResponse.json().catch(() => ({}));
      return { status: "failed", message: `ЛС не отправлено: ${explain(channelResponse.status, body)}` };
    }

    const channel = await channelResponse.json().catch(() => ({}));
    if (!channel?.id) {
      return { status: "failed", message: "ЛС не отправлено: Discord не вернул канал." };
    }

    const messageResponse = await api(`/channels/${channel.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } })
    });

    if (!messageResponse.ok) {
      const body = await messageResponse.json().catch(() => ({}));
      return { status: "failed", message: `ЛС не отправлено: ${explain(messageResponse.status, body)}` };
    }

    return { status: "sent", userId: target.userId, message: "ЛС отправлено." };
  } catch (error) {
    const code = error?.cause?.code || error?.name || "";
    return {
      status: "failed",
      message: `ЛС не отправлено: нет связи с Discord${code ? ` (${code})` : ""}.`
    };
  }
}

/**
 * Публикация объявлений об ивентах в канале деплойментов.
 *
 * Доступ к объявлениям есть только у инструкторов из EVENT_ANNOUNCERS
 * (по умолчанию shvartz, zarmetik, cagmonstervoid). Панель целиком закрыта
 * паролем, поэтому этот список — дополнительный фильтр по имени объявляющего,
 * а не вход в систему. Discord-токен бота не даёт проверить, кто именно сидит
 * за панелью; для настоящей авторизации нужен OAuth2 Discord.
 */
import { loadLocalEnv } from "./env.js";

const API_BASE = "https://discord.com/api/v10";
const DEFAULT_CHANNEL_ID = "1572888021634654218";
// Инструкторы, которым разрешено объявлять ивенты. userId — точный Discord ID,
// чтобы отмечать автора без поиска по нику (поиск остаётся запасным вариантом).
export const DEFAULT_ANNOUNCERS = [
  { name: "shvartz", label: "Shvartz", userId: "724886723082977290", aliases: [] },
  { name: "zarmetik", label: "ZarMetik", userId: "1559200378657050660", aliases: [] },
  {
    name: "cagmonstervoid",
    label: "Void",
    userId: "1301180638979817484",
    aliases: ["cagmonstrvoid", "void"]
  }
];

// Роль, которую отмечаем в каждом объявлении: DEVGRU Operator.
export const DEPLOYMENT_ROLE_ID = "1548034161984405655";

const env = (name) => (process.env[name] || "").trim();

export const announceChannelId = () => {
  loadLocalEnv();
  return env("DISCORD_DEPLOYMENTS_CHANNEL_ID") || DEFAULT_CHANNEL_ID;
};

const normalizeAnnouncer = (token) => {
  const [rawName, rawId] = String(token).split(":");
  const name = rawName.trim().toLowerCase();
  if (!name) return null;

  const known = DEFAULT_ANNOUNCERS.find(
    (entry) => entry.name === name || entry.aliases.includes(name)
  );

  return {
    id: known?.name || name,
    label: known?.label || name.toUpperCase(),
    userId: (rawId || "").trim() || known?.userId || "",
    aliases: [...new Set([name, ...(known?.aliases || [])])]
  };
};

export const eventAnnouncers = () => {
  loadLocalEnv();
  const configured = env("EVENT_ANNOUNCERS");
  const tokens = configured ? configured.split(",") : DEFAULT_ANNOUNCERS.map((entry) => entry.name);

  const entries = tokens.map(normalizeAnnouncer).filter(Boolean);
  return entries.filter((entry, index) => entries.findIndex((item) => item.id === entry.id) === index);
};

export const isEventAnnouncer = (name) => {
  const needle = String(name || "").trim().toLowerCase();
  return (
    Boolean(needle) &&
    eventAnnouncers().some((entry) => entry.id === needle || entry.aliases.includes(needle))
  );
};

export const isAnnounceConfigured = () => {
  loadLocalEnv();
  return Boolean(env("DISCORD_BOT_TOKEN"));
};

const TYPE_LABELS = {
  TRAINING: "ТРЕНИРОВКА",
  OPERATION: "ОПЕРАЦИЯ",
  MEETING: "СБОР",
  OTHER: "ДРУГОЕ"
};

const clip = (value, limit) => {
  const text = (value || "").trim() || "—";
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

const formatDate = (value) => {
  const raw = String(value || "").slice(0, 10);
  const [year, month, day] = raw.split("-");
  return year && month && day ? `${day}.${month}.${year}` : String(value || "—");
};

const memberHandles = (member) =>
  [member?.user?.username, member?.user?.global_name, member?.user?.display_name, member?.nick]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());

/** Ищет объявляющего на сервере, чтобы отметить его реальным ником. */
async function resolveAnnouncer(name) {
  const known = eventAnnouncers().find(
    (entry) => entry.id === name || entry.aliases.includes(name)
  );
  if (known?.userId) return { id: known.userId, nick: known.label };

  const guildId = env("DISCORD_GUILD_ID");
  const token = env("DISCORD_BOT_TOKEN");
  if (!guildId || !token) return null;

  try {
    const response = await fetch(
      `${API_BASE}/guilds/${guildId}/members/search?query=${encodeURIComponent(name)}&limit=25`,
      { headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(8_000) }
    );
    if (!response.ok) return null;

    const members = await response.json().catch(() => []);
    if (!Array.isArray(members)) return null;

    const found = members.find((member) => memberHandles(member).includes(name));
    if (!found?.user?.id) return null;

    return {
      id: String(found.user.id),
      nick: found.nick || found.user.global_name || found.user.username || name
    };
  } catch {
    return null;
  }
}

export const buildEventAnnouncement = (event, announcer, host) => ({
  content: `<@&${DEPLOYMENT_ROLE_ID}> · НОВЫЙ ИВЕНТ · ${host ? `<@${host.id}>` : `@${announcer}`}`,
  allowed_mentions: {
    parse: [],
    roles: [DEPLOYMENT_ROLE_ID],
    users: host ? [host.id] : []
  },
  embeds: [
    {
      title: `📢 ОБЪЯВЛЕНИЕ · ${TYPE_LABELS[event?.type] || event?.type || "ИВЕНТ"}`,
      description: [
        `**${clip(event?.name, 200)}**`,
        event?.description ? clip(event.description, 900) : ""
      ]
        .filter(Boolean)
        .join("\n\n"),
      color: 0x7f9a86,
      fields: [
        { name: "ДАТА", value: formatDate(event?.date), inline: true },
        { name: "ВРЕМЯ", value: clip(event?.time, 20), inline: true },
        { name: "БАЛЛЫ", value: String(Number(event?.points) || 0), inline: true },
        { name: "ОБЪЯВИЛ", value: clip(host?.nick || announcer, 80), inline: true }
      ],
      footer: { text: `NSWDG · ${event?.id || "EVT"}` },
      timestamp: new Date().toISOString()
    }
  ]
});

const explain = (status, body) => {
  let detail = "";
  try {
    const parsed = JSON.parse(body);
    detail = parsed.message || (parsed.errors ? JSON.stringify(parsed.errors) : "");
  } catch {
    detail = (body || "").slice(0, 160).replace(/\s+/g, " ");
  }

  const hint =
    status === 401 || status === 403
      ? " Проверьте DISCORD_BOT_TOKEN и право бота «Отправка сообщений» в канале deployments."
      : status === 404
        ? " Канал не найден — проверьте DISCORD_DEPLOYMENTS_CHANNEL_ID и доступ бота к каналу."
        : "";

  return `Discord ответил HTTP ${status}${detail ? ` (${detail})` : ""}.${hint}`;
};

// Старт и финиш ивента — два коротких сообщения в тот же канал.
const PHASES = {
  start: { title: "▶️ СТАРТ ИВЕНТА", color: 0x7f9a86, lead: "Ивент начинается — сбор в Discord." },
  finish: { title: "⏹️ ИВЕНТ ЗАВЕРШЁН", color: 0xc9b184, lead: "Ивент завершён. Итоги и рапорт — в канале отчётов." }
};

export const buildEventPhaseAnnouncement = (event, announcer, host, phase) => {
  const info = PHASES[phase] || PHASES.start;
  return {
    content: `<@&${DEPLOYMENT_ROLE_ID}> · ${info.title} · ${host ? `<@${host.id}>` : `@${announcer}`}`,
    allowed_mentions: {
      parse: [],
      roles: [DEPLOYMENT_ROLE_ID],
      users: host ? [host.id] : []
    },
    embeds: [
      {
        title: `${info.title} · ${TYPE_LABELS[event?.type] || event?.type || "ИВЕНТ"}`,
        description: [`**${clip(event?.name, 200)}**`, info.lead].join("\n\n"),
        color: info.color,
        fields: [
          { name: "ДАТА", value: formatDate(event?.date), inline: true },
          { name: "ВРЕМЯ", value: clip(event?.time, 20), inline: true },
          { name: "БАЛЛЫ", value: String(Number(event?.points) || 0), inline: true },
          { name: "ОТМЕТИЛ", value: clip(host?.nick || announcer, 80), inline: true }
        ],
        footer: { text: `NSWDG · ${event?.id || "EVT"}` },
        timestamp: new Date().toISOString()
      }
    ]
  };
};

/** Общая отправка в канал деплойментов. Никогда не бросает. */
async function postAnnouncement(payload) {
  const channelId = announceChannelId();
  const at = new Date().toISOString();

  if (!isAnnounceConfigured()) {
    return {
      status: "failed",
      at,
      channelId,
      error: "Не задан DISCORD_BOT_TOKEN — сообщение не отправлено."
    };
  }

  let response;
  try {
    response = await fetch(`${API_BASE}/channels/${encodeURIComponent(channelId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${env("DISCORD_BOT_TOKEN")}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    const code = error?.cause?.code || error?.name || "";
    return {
      status: "failed",
      at,
      channelId,
      error: `Не удалось связаться с Discord${code ? ` (${code})` : ""}. Проверьте сеть сервера.`
    };
  }

  if (!response.ok) {
    return { status: "failed", at, channelId, error: explain(response.status, await response.text()) };
  }

  const message = await response.json().catch(() => ({}));
  const guildId = env("DISCORD_GUILD_ID");
  const messageId = message?.id ? String(message.id) : "";

  return {
    status: "sent",
    at,
    channelId,
    messageId,
    messageUrl:
      guildId && messageId
        ? `https://discord.com/channels/${guildId}/${channelId}/${messageId}`
        : ""
  };
}

/** Отметка «старт» или «финиш» ивента в канале деплойментов. */
export async function announceEventPhase(event, { announcer, phase } = {}) {
  const name = String(announcer || "").trim().toLowerCase();
  const key = phase === "finish" ? "finish" : "start";

  if (!isEventAnnouncer(name)) {
    return {
      status: "failed",
      at: new Date().toISOString(),
      channelId: announceChannelId(),
      error: `Отмечать старт и финиш могут только: ${eventAnnouncers().map((entry) => entry.label).join(", ")}.`
    };
  }

  const host = await resolveAnnouncer(name);
  return postAnnouncement(buildEventPhaseAnnouncement(event, name, host, key));
}

/**
 * Никогда не бросает: панель получает результат как данные и показывает его.
 * @returns {{status: "sent"|"failed", at: string, channelId: string, messageId?: string, messageUrl?: string, error?: string}}
 */
export async function announceEvent(event, { announcer } = {}) {
  const channelId = announceChannelId();
  const at = new Date().toISOString();
  const name = String(announcer || "").trim().toLowerCase();

  if (!isEventAnnouncer(name)) {
    return {
      status: "failed",
      at,
      channelId,
      error: `Объявлять ивенты могут только: ${eventAnnouncers().map((entry) => entry.label).join(", ")}.`
    };
  }

  const host = await resolveAnnouncer(name);
  return postAnnouncement(buildEventAnnouncement(event, name, host));
}

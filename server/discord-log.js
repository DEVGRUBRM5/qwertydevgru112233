/**
 * Журнал панели в Discord: выговоры и начисления баллов дублируются в каналы
 * постоянными сообщениями. Discord — не источник данных, а лента событий:
 * журнал остаётся в базе, сюда же уходит копия для истории.
 *
 * Никогда не бросает: ошибка отправки возвращается как данные и не отменяет
 * уже сохранённое действие.
 */
import { loadLocalEnv } from "./env.js";
import { DEFAULT_ANNOUNCERS } from "./event-announce.js";

const API_BASE = "https://discord.com/api/v10";
const DEFAULT_REPRIMANDS_CHANNEL_ID = "1573623432195612773";
const DEFAULT_POINTS_CHANNEL_ID = "1573623786367094874";
// Сводка по умолчанию идёт в канал журнала баллов — там уже живут отчёты.
const DEFAULT_SUMMARY_CHANNEL_ID = DEFAULT_POINTS_CHANNEL_ID;

const env = (name) => (process.env[name] || "").trim();

export const reprimandsChannelId = () => {
  loadLocalEnv();
  return env("DISCORD_REPRIMANDS_CHANNEL_ID") || DEFAULT_REPRIMANDS_CHANNEL_ID;
};

export const pointsChannelId = () => {
  loadLocalEnv();
  return env("DISCORD_POINTS_CHANNEL_ID") || DEFAULT_POINTS_CHANNEL_ID;
};

export const summaryChannelId = () => {
  loadLocalEnv();
  return env("DISCORD_SUMMARY_CHANNEL_ID") || pointsChannelId() || DEFAULT_SUMMARY_CHANNEL_ID;
};

// Рапорты по умолчанию идут в канал деплойментов (тот же, куда уходят ивенты).
const DEFAULT_REPORTS_CHANNEL_ID = "1572271780566016050";

export const reportsChannelId = () => {
  loadLocalEnv();
  return env("DISCORD_REPORTS_CHANNEL_ID") || DEFAULT_REPORTS_CHANNEL_ID;
};

const clip = (value, limit) => {
  const text = (value || "").trim() || "—";
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

/** Имя сотрудника панели → упоминание его Discord ID (если он из списка). */
const authorLabel = (author) => {
  const needle = String(author || "").trim().toLowerCase();
  const staff = DEFAULT_ANNOUNCERS.find(
    (entry) =>
      entry.name === needle ||
      entry.label.toLowerCase() === needle ||
      entry.aliases.includes(needle)
  );
  return staff?.userId ? `<@${staff.userId}>` : clip(author, 80);
};

const formatStamp = (value) => {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (part) => String(part).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const formatDay = (value) => {
  const raw = String(value || "").slice(0, 10);
  const [year, month, day] = raw.split("-");
  return year && month && day ? `${day}.${month}.${year}` : "—";
};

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
      ? " Проверьте DISCORD_BOT_TOKEN и право бота «Отправка сообщений» в канале."
      : status === 404
        ? " Канал не найден — проверьте ID канала и доступ бота."
        : "";

  return `Discord ответил HTTP ${status}${detail ? ` (${detail})` : ""}.${hint}`;
};

/**
 * Постит сообщение в канал от имени бота. `files` — вложения
 * `{name, contentType, data: Buffer}`; с ними запрос уходит multipart'ом.
 * @returns {Promise<{status: "sent"|"failed", channelId: string, messageId?: string, error?: string, attachments?: Array}>}
 */
async function postChannelMessage(channelId, payload, files = []) {
  loadLocalEnv();
  const token = env("DISCORD_BOT_TOKEN");

  if (!token) {
    return { status: "failed", channelId, error: "Не задан DISCORD_BOT_TOKEN — запись в журнал не отправлена." };
  }

  let body;
  const headers = { Authorization: `Bot ${token}` };

  if (files.length) {
    const form = new FormData();
    form.append("payload_json", JSON.stringify(payload));
    files.forEach((file, index) => {
      form.append(
        `files[${index}]`,
        new Blob([file.data], { type: file.contentType }),
        file.name
      );
    });
    body = form;
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(payload);
  }

  let response;
  try {
    response = await fetch(`${API_BASE}/channels/${encodeURIComponent(channelId)}/messages`, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(20_000)
    });
  } catch (error) {
    const code = error?.cause?.code || error?.name || "";
    return {
      status: "failed",
      channelId,
      error: `Не удалось связаться с Discord${code ? ` (${code})` : ""}.`
    };
  }

  if (!response.ok) {
    return { status: "failed", channelId, error: explain(response.status, await response.text()) };
  }

  const message = await response.json().catch(() => ({}));
  const attachments = Array.isArray(message?.attachments)
    ? message.attachments.map((attachment) => ({
        name: clip(attachment?.filename, 120),
        url: String(attachment?.url || ""),
        size: Number(attachment?.size) || 0
      }))
    : [];

  // Файл, показанный картинкой в embed, Discord не возвращает в attachments —
  // тогда берём ссылку из самого embed, чтобы её можно было сохранить.
  const embedImage = String(message?.embeds?.[0]?.image?.url || "");
  if (!attachments.length && files.length && embedImage.includes("/attachments/")) {
    attachments.push({ name: clip(files[0].name, 120), url: embedImage, size: files[0].data?.length || 0 });
  }

  return { status: "sent", channelId, messageId: String(message?.id || ""), attachments };
}

export const buildReprimandLog = (reprimand) => ({
  allowed_mentions: { parse: [] },
  embeds: [
    {
      title: `⚠️ ${clip(reprimand?.levelLabel || "ВЫГОВОР", 80)}`,
      description: reprimand?.reason ? clip(reprimand.reason, 900) : "",
      color: 0xb05a4a,
      fields: [
        { name: "УЧАСТНИК", value: reprimand?.memberId ? `<@${reprimand.memberId}>` : "—", inline: true },
        { name: "СРОК", value: reprimand?.expiresAt ? `до ${formatStamp(reprimand.expiresAt)}` : "бессрочно", inline: true },
        { name: "ВЫДАЛ", value: authorLabel(reprimand?.author), inline: true },
        ...(reprimand?.comment ? [{ name: "КОММЕНТАРИЙ", value: clip(reprimand.comment, 500) }] : [])
      ],
      footer: { text: `NSWDG · ${reprimand?.id || "RPR"} · ${formatStamp(reprimand?.at)}` },
      timestamp: reprimand?.at || new Date().toISOString()
    }
  ]
});

export const buildReprimandRevokeLog = (reprimand) => ({
  allowed_mentions: { parse: [] },
  embeds: [
    {
      title: `✅ ВЫГОВОР СНЯТ · ${clip(reprimand?.levelLabel, 60)}`,
      description: clip(reprimand?.revokeReason, 900),
      color: 0x4a8f6a,
      fields: [
        { name: "УЧАСТНИК", value: reprimand?.memberId ? `<@${reprimand.memberId}>` : "—", inline: true },
        { name: "СНЯЛ", value: authorLabel(reprimand?.revokedBy), inline: true },
        { name: "ВРЕМЯ", value: formatStamp(reprimand?.revokedAt), inline: true }
      ],
      footer: { text: `NSWDG · ${reprimand?.id || "RPR"}` },
      timestamp: reprimand?.revokedAt || new Date().toISOString()
    }
  ]
});

export const buildPointsLog = ({ transactions, event, action, author }) => {
  const rows = Array.isArray(transactions) ? transactions : [];
  const total = rows.reduce((sum, row) => sum + (Number(row?.delta) || 0), 0);
  const body = rows
    .slice(0, 20)
    .map((row) => {
      const delta = Number(row.delta) || 0;
      const name = row.memberName || row.memberId || "—";
      return `• ${name} — ${delta > 0 ? "+" : ""}${delta}`;
    })
    .join("\n");

  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: action === "adjust" ? "📈 КОРРЕКТИРОВКА БАЛЛОВ" : `📈 БАЛЛЫ ЗА ИВЕНТ · ${clip(event?.name || "—", 120)}`,
        description: [body, rows.length > 20 ? `…и ещё ${rows.length - 20}` : ""].filter(Boolean).join("\n"),
        color: total >= 0 ? 0x4a8f6a : 0xb05a4a,
        fields: [
          { name: "ИТОГО", value: `${total > 0 ? "+" : ""}${total}`, inline: true },
          { name: "УЧАСТНИКОВ", value: String(rows.length), inline: true },
          ...(event?.date ? [{ name: "ДАТА ИВЕНТА", value: formatDay(event.date), inline: true }] : []),
          { name: "ПРИЧИНА", value: clip(rows[0]?.reason || event?.name || "—", 300), inline: false },
          { name: "АВТОР", value: authorLabel(author || rows[0]?.author || "ПАНЕЛЬ"), inline: true }
        ],
        footer: { text: `NSWDG · ${formatStamp(new Date().toISOString())}` },
        timestamp: new Date().toISOString()
      }
    ]
  };
};

export const buildReportEmbed = (report) => {
  const attendees = Array.isArray(report?.attendees) ? report.attendees : [];
  const photos = Array.isArray(report?.photos) ? report.photos : [];

  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `📝 РАПОРТ · ${clip(report?.kindLabel || "ОТЧЁТ", 60)}`,
        description: clip(report?.body, 3500),
        color: 0x7f9a86,
        fields: [
          { name: "ЗАГОЛОВОК", value: clip(report?.title, 200), inline: false },
          ...(report?.unit ? [{ name: "ПОДРАЗДЕЛЕНИЕ", value: clip(report.unit, 120), inline: true }] : []),
          { name: "ДАТА", value: formatDay(report?.date), inline: true },
          { name: "ПОДПИСЬ", value: authorLabel(report?.author), inline: true },
          {
            name: `БЫЛИ НА ИВЕНТЕ · ${attendees.length}`,
            value: attendees.length
              ? clip(attendees.map((name, index) => `${index + 1}. ${name}`).join("\n"), 1000)
              : "—",
            inline: false
          },
          ...(photos.length
            ? [
                {
                  name: "ФОТОГРАФИИ",
                  value: clip(photos.map((url, index) => `[Фото ${index + 1}](${url})`).join(" · "), 1000),
                  inline: false
                }
              ]
            : [])
        ],
        ...(photos[0] ? { image: { url: photos[0] } } : {}),
        footer: { text: `NSWDG · ${report?.id || "REP"} · ${formatStamp(report?.at)}` },
        timestamp: report?.at || new Date().toISOString()
      }
    ]
  };
};

export const logReport = (report, files = []) => {
  const payload = buildReportEmbed(report);

  if (files.length) {
    payload.embeds[0].image = { url: `attachment://${files[0].name}` };
    payload.embeds[0].fields.push({
      name: `ВЛОЖЕНИЯ · ${files.length}`,
      value: clip(files.map((file) => file.name).join("\n"), 1000),
      inline: false
    });
  }

  return postChannelMessage(reportsChannelId(), payload, files);
};

export const buildSummaryDigest = (summary) => {
  const applications = summary?.applications || {};
  const reprimands = summary?.reprimands || {};
  const events = Array.isArray(summary?.events?.upcoming) ? summary.events.upcoming : [];
  const top = Array.isArray(summary?.points?.top) ? summary.points.top : [];

  const eventLines = events.length
    ? events
        .slice(0, 5)
        .map((event) => `• ${formatDay(event.date)}${event.time ? ` ${event.time}` : ""} — ${clip(event.name, 80)}`)
        .join("\n")
    : "Ближайших ивентов нет.";

  const topLines = top.length
    ? top
        .slice(0, 5)
        .map((entry) => `• ${entry.rank}. ${clip(entry.name, 60)} — ${entry.points}`)
        .join("\n")
    : "Баллов пока нет.";

  const expiringLines = (Array.isArray(reprimands.expiring) ? reprimands.expiring : [])
    .slice(0, 5)
    .map((record) => `• ${clip(record.memberName || record.memberId, 60)} — ${clip(record.levelLabel, 40)} до ${formatStamp(record.expiresAt)}`)
    .join("\n");

  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: "📊 СВОДКА NSWDG",
        color: 0x7f9a86,
        fields: [
          {
            name: "ЗАЯВКИ",
            value: [
              `Всего: ${applications.total ?? 0}`,
              `Новые: ${applications.NEW ?? 0} · На рассмотрении: ${applications.REVIEWING ?? 0}`,
              `Приняты: ${applications.ACCEPTED ?? 0} · Отклонены: ${applications.DECLINED ?? 0}`,
              `За 24 ч: ${applications.last24h ?? 0} · За 7 дней: ${applications.last7d ?? 0}`
            ].join("\n"),
            inline: false
          },
          {
            name: "СОСТАВ",
            value: `Участников в базе: ${summary?.members?.total ?? 0}\nСумма баллов: ${summary?.points?.total ?? 0}`,
            inline: true
          },
          {
            name: "ДИСЦИПЛИНА",
            value: `Активные выговоры: ${reprimands.active ?? 0}\nВес: ${reprimands.weight ?? 0}`,
            inline: true
          },
          { name: "БЛИЖАЙШИЕ ИВЕНТЫ", value: eventLines, inline: false },
          { name: "ТОП ПО БАЛЛАМ", value: topLines, inline: false },
          ...(expiringLines
            ? [{ name: "ИСТЕКАЮТ В 14 ДНЕЙ", value: expiringLines, inline: false }]
            : [])
        ],
        footer: { text: `NSWDG · СВОДКА · ${formatStamp(summary?.at || new Date().toISOString())}` },
        timestamp: summary?.at || new Date().toISOString()
      }
    ]
  };
};

export const logSummary = (summary) =>
  postChannelMessage(summaryChannelId(), buildSummaryDigest(summary));

export const logReprimand = (reprimand) =>
  postChannelMessage(reprimandsChannelId(), buildReprimandLog(reprimand));

export const logReprimandRevoke = (reprimand) =>
  postChannelMessage(reprimandsChannelId(), buildReprimandRevokeLog(reprimand));

export const logPoints = (data) =>
  postChannelMessage(pointsChannelId(), buildPointsLog(data));

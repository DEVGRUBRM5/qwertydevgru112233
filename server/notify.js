/**
 * Russian notification texts sent to candidates and members.
 * Wording is intentionally plain: an applicant must understand what happened
 * without knowing the panel.
 */
import { sendDirectMessage } from "./discord-dm.js";
import { loadLocalEnv } from "./env.js";

const NL = "\n";

// Ссылка на курс Green Team, которая уходит принятому кандидату в ЛС.
// Приоритет: DISCORD_ACADEMY_INVITE_URL → DISCORD_INVITE_URL (ссылка сайта)
// → постоянный инвайт подразделения.
const INVITE_FALLBACK = "https://discord.gg/EEtNYH82y";

const academyUrl = () => {
  loadLocalEnv();
  return (
    (process.env.DISCORD_ACADEMY_INVITE_URL || "").trim() ||
    (process.env.DISCORD_INVITE_URL || "").trim() ||
    INVITE_FALLBACK
  );
};
const clip = (value, limit) => {
  const text = String(value || "").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

const roleLine = (roleGrant) => {
  if (!roleGrant) return "";
  if (roleGrant.status === "granted" && roleGrant.roleNames?.length) {
    return `Роль: ${roleGrant.roleNames.join(", ")}.`;
  }
  return "Роль будет выдана командованием в ближайшее время.";
};

export function buildApplicationMessage({ application, status, roleGrant }) {
  const reference = application?.reference || "—";
  const name = clip(application?.discord || "кандидат", 80);
  const head = `NSWDG · ЗАЯВКА ${reference}`;

  if (status === "DECLINED") {
    return [
      head,
      "",
      `Здравствуйте, ${name}.`,
      "Командование рассмотрело вашу заявку и приняло решение об отказе.",
      "",
      "Вы можете подать новую заявку позже, если изменится ситуация или данные.",
      "",
      "С уважением, командование NSWDG."
    ].join(NL);
  }

  if (status === "ACCEPTED") {
    return [
      head,
      "",
      `Здравствуйте, ${name}.`,
      "Ваша заявка принята. Добро пожаловать в подразделение.",
      ...(roleLine(roleGrant) ? [roleLine(roleGrant)] : []),
      "",
      "Ваш первый шаг — Курс Green Team:",
      academyUrl(),
      "В Green Team вы пройдёте вводный курс, сдадите проверку знаний и получите наставника, который поможет освоиться и подскажет дальнейшие шаги.",
      "Вопросы можно задавать прямо в Академии — командование на связи.",
      "",
      "Дальнейшие шаги и вводные — на сервере Discord.",
      "",
      "С уважением, командование NSWDG."
    ].join(NL);
  }

  if (status === "REVIEWING") {
    return [
      head,
      "",
      `Здравствуйте, ${name}.`,
      "Ваша заявка взята на рассмотрение. Мы свяжемся с вами в Discord после решения.",
      "",
      "С уважением, командование NSWDG."
    ].join(NL);
  }

  return "";
}

// Ответ на самостоятельную проверку статуса на сайте. Отправляется только
// после совпадения номера заявки и ника Discord.
const STATUS_LINES = {
  NEW: "Заявка получена и ждёт рассмотрения командованием.",
  REVIEWING: "Заявка взята на рассмотрение. Мы свяжемся с вами после решения.",
  ACCEPTED: "Заявка принята. Добро пожаловать в подразделение.",
  DECLINED: "По заявке принято решение об отказе. Вы можете подать новую позже."
};

const STATUS_LABELS = {
  NEW: "НОВАЯ",
  REVIEWING: "НА РАССМОТРЕНИИ",
  ACCEPTED: "ПРИНЯТА",
  DECLINED: "ОТКЛОНЕНА"
};

export function buildStatusMessage({ application }) {
  const status = STATUS_LABELS[application?.status] ? application.status : "NEW";
  const reference = application?.reference || "—";
  const name = clip(application?.discord || "кандидат", 80);

  const lines = [
    `NSWDG · СТАТУС ЗАЯВКИ ${reference}`,
    "",
    `Здравствуйте, ${name}.`,
    `Текущий статус: ${STATUS_LABELS[status]}.`,
    STATUS_LINES[status]
  ];

  if (status === "ACCEPTED") {
    lines.push("", "Ваш первый шаг — Курс Green Team:", academyUrl());
  }

  lines.push("", "С уважением, командование NSWDG.");
  return lines.join(NL);
}

export async function notifyApplicationStatus({ application, status, roleGrant }) {
  const content = buildApplicationMessage({ application, status, roleGrant });
  if (!content) {
    return { status: "skipped", message: "Уведомление для этого статуса не предусмотрено." };
  }

  return sendDirectMessage({ username: application.discord, content });
}

// Кому уходят ЛС о новых заявках, если DISCORD_ADMIN_IDS не задан.
const ADMIN_FALLBACK_IDS = "1301180638979817484,1559200378657050660";

const adminIds = () => {
  loadLocalEnv();
  const raw = (process.env.DISCORD_ADMIN_IDS || "").trim() || ADMIN_FALLBACK_IDS;
  return [...new Set(raw.split(/[\s,;]+/).filter((id) => /^\d{15,25}$/.test(id)))];
};

// Панель живёт только на локальной машине, поэтому ссылка из ЛС ведёт на
// локальный адрес (`npm run dev:admin`), а не на домен сайта.
const adminUrl = () => {
  loadLocalEnv();
  const url = String(process.env.ADMIN_PANEL_URL || "").trim();
  return url || "http://localhost:5174/";
};

export function buildNewApplicationMessage({ application, reference, origin, stored = true }) {
  const lines = [
    "NSWDG · НОВАЯ ЗАЯВКА",
    "",
    "С портала кандидатов поступила новая заявка.",
    `Номер: ${reference}`,
    `Ник в Discord: ${clip(application?.discord || "—", 80)}`
  ];

  if (application?.roblox) lines.push(`Профиль Roblox: ${clip(application.roblox, 200)}`);
  if (application?.fullName) lines.push(`Персонаж: ${clip(application.fullName, 80)}`);

  lines.push(`Панель: ${adminUrl()}`);
  if (!stored) lines.push("", "Заявка ушла в канал, но не сохранилась в базе.");

  return lines.join(NL);
}

export async function notifyNewApplication({ application, reference, origin, stored }) {
  const content = buildNewApplicationMessage({ application, reference, origin, stored });
  const ids = adminIds();

  if (!ids.length) {
    return { status: "skipped", message: "ЛС о новой заявке не отправлены: не задан DISCORD_ADMIN_IDS." };
  }

  const results = await Promise.all(ids.map((memberId) => sendDirectMessage({ memberId, content })));
  const sent = results.filter((result) => result.status === "sent").length;

  return {
    status: sent === ids.length ? "sent" : sent ? "partial" : "failed",
    sent,
    total: ids.length,
    message: `ЛС о новой заявке: ${sent} из ${ids.length}.`
  };
}

const ACTION_TEXTS = {
  kick: {
    title: "ИСКЛЮЧЕНИЕ С СЕРВЕРА",
    body: "Вас исключили с сервера NSWDG. Вы можете вернуться по новому приглашению."
  },
  ban: {
    title: "БАН НА СЕРВЕРЕ",
    body: "Вам закрыт доступ на сервер NSWDG. Решение действует, пока бан не снимут."
  },
  timeout: {
    title: "ТАЙМАУТ",
    body: "Вам выдан таймаут: писать и говорить в голосовых каналах пока нельзя."
  },
  "role-add": {
    title: "ВЫДАНА РОЛЬ",
    body: "Командование выдало вам новую роль на сервере NSWDG."
  },
  "role-remove": {
    title: "СНЯТА РОЛЬ",
    body: "С вас снята роль на сервере NSWDG."
  }
};

export function buildMemberActionMessage({ action, memberName, reason, minutes, roleName }) {
  const entry = ACTION_TEXTS[action];
  if (!entry) return "";

  const lines = [`NSWDG · ${entry.title}`, ""];
  if (memberName) lines.push(`${memberName},`, "");
  lines.push(entry.body);

  if (action === "timeout" && Number(minutes) > 0) {
    lines.push(`Длительность: ${Number(minutes)} мин.`);
  }
  if (roleName) {
    lines.push(`Роль: ${roleName}.`);
  }
  if (reason) {
    lines.push("", `Причина: ${clip(reason, 300)}`);
  }

  lines.push("", "С уважением, командование NSWDG.");
  return lines.join(NL);
}

export async function notifyMemberAction({ memberId, memberName, action, reason, minutes, roleName }) {
  const content = buildMemberActionMessage({ action, memberName, reason, minutes, roleName });
  if (!content) {
    return { status: "skipped", message: "Для этого действия уведомление не предусмотрено." };
  }

  return sendDirectMessage({ memberId, content });
}

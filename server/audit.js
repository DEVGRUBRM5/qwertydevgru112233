/**
 * Журнал действий в панели.
 *
 * Каждое изменение (заявки, роли, модерация, баллы, выговоры, ивенты, рапорты,
 * входы) пишется в Upstash Redis (список devgru:audit) или в data/audit.json.
 * Видят журнал только аккаунты из AUDIT_VIEWER_IDS (если список пуст —
 * ADMIN_DISCORD_IDS). Ошибка записи журнала никогда не ломает само действие.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isRedisMode, redisCommand } from "./store.js";

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const FILE = resolve(DATA_DIR, "audit.json");
const KEY = "devgru:audit";
const MAX_ENTRIES = 1000;

const listFromEnv = (value) =>
  String(value || "")
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

/** Кому виден журнал. */
export const auditViewerIds = () => {
  const explicit = listFromEnv(process.env.AUDIT_VIEWER_IDS);
  return explicit.length ? explicit : listFromEnv(process.env.ADMIN_DISCORD_IDS);
};

export const canViewAudit = (user) => {
  const id = String(user?.id || "");
  return Boolean(id) && auditViewerIds().includes(id);
};

const readFile = () => {
  try {
    const parsed = JSON.parse(readFileSync(FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeFile = (entries) => {
  mkdirSync(DATA_DIR, { recursive: true });
  const temp = `${FILE}.tmp`;
  writeFileSync(temp, JSON.stringify(entries, null, 2), "utf8");
  renameSync(temp, FILE);
};

const newId = () => `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

/** Запись в журнал. Молча пропускает сбой хранилища. */
export async function logAudit({ actor, action, target = "", details = "" }) {
  const entry = {
    id: newId(),
    at: new Date().toISOString(),
    actorId: String(actor?.id || ""),
    actorName: String(actor?.name || actor?.username || actor?.id || "—").slice(0, 80),
    action: String(action || "").slice(0, 120),
    target: String(target || "").slice(0, 120),
    details: String(details || "").slice(0, 400)
  };

  try {
    if (isRedisMode()) {
      await redisCommand(["LPUSH", KEY, JSON.stringify(entry)]);
      await redisCommand(["LTRIM", KEY, 0, MAX_ENTRIES - 1]);
    } else {
      writeFile([entry, ...readFile()].slice(0, MAX_ENTRIES));
    }
  } catch {
    // Журнал — вспомогательная вещь: действие уже выполнено.
  }

  return entry;
}

export async function listAudit({ limit = 300 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), MAX_ENTRIES);

  if (isRedisMode()) {
    const flat = await redisCommand(["LRANGE", KEY, 0, safeLimit - 1]);
    if (!Array.isArray(flat)) return [];

    return flat
      .map((raw) => {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  return readFile().slice(0, safeLimit);
}

const ACTION_LABELS = {
  kick: "КИК",
  ban: "БАН",
  unban: "РАЗБАН",
  timeout: "ТАЙМАУТ",
  "timeout-clear": "ТАЙМАУТ СНЯТ",
  "role-add": "РОЛЬ ВЫДАНА",
  "role-remove": "РОЛЬ СНЯТА"
};

const clean = (value, max = 160) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Человеческое описание запроса для журнала. */
export function describeAction({ method, path, body, url }) {
  const payload = body && typeof body === "object" ? body : {};

  const application = path.match(/^\/api\/admin\/applications\/([^/]+)\/?$/);
  if (application) {
    const reference = decodeURIComponent(application[1]);
    return method === "DELETE"
      ? { action: "ЗАЯВКА УДАЛЕНА", target: reference }
      : { action: "СТАТУС ЗАЯВКИ", target: reference, details: `→ ${String(payload.status || "—")}` };
  }

  const member = path.match(/^\/api\/admin\/members\/([^/]+)\/?$/);
  if (member) {
    const memberId = decodeURIComponent(member[1]);
    const details = [
      payload.roleId ? `роль ${payload.roleId}` : "",
      payload.minutes ? `${payload.minutes} мин` : "",
      clean(payload.reason, 140)
    ]
      .filter(Boolean)
      .join(" · ");

    return {
      action: ACTION_LABELS[payload.action] || `ДЕЙСТВИЕ: ${String(payload.action || "—")}`,
      target: memberId,
      details
    };
  }

  const event = path.match(/^\/api\/admin\/events\/([^/]+)\/?$/);
  if (event) {
    const eventId = decodeURIComponent(event[1]);
    return method === "DELETE"
      ? { action: "ИВЕНТ УДАЛЁН", target: eventId }
      : { action: "ИВЕНТ ОБЪЯВЛЕН", target: eventId, details: clean(payload.phase || "", 40) };
  }

  if (/^\/api\/admin\/events\/?$/.test(path)) {
    return {
      action: "ИВЕНТ СОЗДАН",
      target: clean(payload.name, 80),
      details: [payload.type, payload.date, payload.time].filter(Boolean).join(" · ")
    };
  }

  const report = path.match(/^\/api\/admin\/reports\/([^/]+)\/?$/);
  if (report) {
    return { action: "РАПОРТ УДАЛЁН", target: decodeURIComponent(report[1]) };
  }

  if (/^\/api\/admin\/reports\/?$/.test(path)) {
    return {
      action: "РАПОРТ СОЗДАН",
      target: clean(payload.title, 80),
      details: [payload.kind, payload.unit, payload.date].filter(Boolean).join(" · ")
    };
  }

  const reprimand = path.match(/^\/api\/admin\/reprimands\/([^/]+)\/?$/);
  if (reprimand) {
    return {
      action: "ВЫГОВОР: ИЗМЕНЕНИЕ",
      target: decodeURIComponent(reprimand[1]),
      details: [payload.action, clean(payload.reason, 140)].filter(Boolean).join(" · ")
    };
  }

  if (/^\/api\/admin\/reprimands\/?$/.test(path)) {
    return {
      action: "ВЫГОВОР ВЫДАН",
      target: clean(payload.memberName || payload.memberId, 80),
      details: [payload.level, clean(payload.reason, 140)].filter(Boolean).join(" · ")
    };
  }

  if (/^\/api\/admin\/points\/?$/.test(path)) {
    if (method === "DELETE") {
      return { action: "НАЧИСЛЕНИЕ УДАЛЕНО", target: String(url?.searchParams.get("id") || "—") };
    }

    const ids = Array.isArray(payload.memberIds) ? payload.memberIds : [];
    const delta = Number(payload.delta) || 0;
    return {
      action: "БАЛЛЫ НАЧИСЛЕНЫ",
      target: ids.length === 1 ? ids[0] : `${ids.length} участн.`,
      details: [`${delta > 0 ? "+" : ""}${delta}`, clean(payload.reason, 140)].filter(Boolean).join(" · ")
    };
  }

  if (/^\/api\/admin\/summary\/?$/.test(path)) {
    return { action: "СВОДКА В DISCORD", target: "", details: "" };
  }

  return { action: `${method} ${path}`, target: "", details: "" };
}

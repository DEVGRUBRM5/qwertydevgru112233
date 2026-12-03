/**
 * Domain storage: guild members, events, point transactions and scores.
 *
 * Redis layout (Upstash REST):
 *   devgru:schema                       — маркер схемы ("1"), создаётся лениво;
 *   devgru:applications                 — существующие заявки (не трогаем);
 *   devgru:members                      hash  discordId → JSON снимка участника;
 *   devgru:events                       hash  eventId   → JSON ивента;
 *   devgru:transactions                 hash  txnId     → JSON транзакции баллов;
 *   devgru:scores                       hash  discordId → целый баланс;
 *   devgru:events:<eventId>:awarded     set   discordId, защита от двойного начисления.
 *
 * Локальный fallback — data/db.json с теми же секциями. Заявки продолжают
 * жить отдельно в data/applications.json, миграция ничего не удаляет.
 */
import { randomBytes } from "node:crypto";
import {
  StoreError,
  isRedisMode,
  readDbFile,
  redisCommand,
  writeDbFile
} from "./store.js";

const KEYS = {
  schema: "devgru:schema",
  members: "devgru:members",
  events: "devgru:events",
  transactions: "devgru:transactions",
  scores: "devgru:scores",
  reprimands: "devgru:reprimands",
  reports: "devgru:reports",
  awards: (eventId) => `devgru:events:${eventId}:awarded`
};

export const EVENT_TYPES = [
  { id: "TRAINING", label: "ТРЕНИРОВКА", points: 10 },
  { id: "OPERATION", label: "ОПЕРАЦИЯ", points: 25 },
  { id: "MEETING", label: "СБОР", points: 5 },
  { id: "OTHER", label: "ДРУГОЕ", points: 0 }
];

export const REPRIMAND_LEVELS = [
  { id: "NOTICE", label: "ЗАМЕЧАНИЕ", weight: 1, days: 14 },
  { id: "REPRIMAND", label: "ВЫГОВОР", weight: 2, days: 30 },
  { id: "SEVERE", label: "СТРОГИЙ ВЫГОВОР", weight: 3, days: 90 }
];

export class ValidationError extends Error {}
export class DuplicateAwardError extends ValidationError {}

const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const parseJson = (raw) => {
  if (raw === null || raw === undefined || raw === "") return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
};

const newId = (prefix) => `${prefix}-${randomBytes(3).toString("hex").toUpperCase()}`;

/** Создаёт маркер схемы, если его ещё нет. Ничего не перезаписывает. */
export async function ensureSchema() {
  if (isRedisMode()) {
    try {
      await redisCommand(["SET", KEYS.schema, "1", "NX"]);
    } catch {
      // Схема не критична для чтения — ошибку покажет сам запрос данных.
    }
    return;
  }

  const doc = readDbFile();
  if (doc.schema !== 1) writeDbFile({ ...doc, schema: 1 });
}

/* ── Hash helpers ────────────────────────────────────────────────────────── */

async function readHash(key, section) {
  if (isRedisMode()) {
    const flat = await redisCommand(["HGETALL", key]);
    const result = {};
    if (Array.isArray(flat)) {
      for (let index = 0; index < flat.length; index += 2) {
        const value = parseJson(flat[index + 1]);
        if (value) result[flat[index]] = value;
      }
    }
    return result;
  }

  return { ...(readDbFile()[section] || {}) };
}

async function writeHashField(key, section, field, value) {
  if (isRedisMode()) {
    await redisCommand(["HSET", key, field, JSON.stringify(value)]);
    return;
  }

  const doc = readDbFile();
  if (!doc[section] || typeof doc[section] !== "object") doc[section] = {};
  doc[section][field] = value;
  writeDbFile(doc);
}

/** Жёсткое удаление записи журнала. Возвращает true, если запись была. */
async function deleteHashField(key, section, field) {
  if (isRedisMode()) {
    const removed = await redisCommand(["HDEL", key, field]);
    return Number(removed) > 0;
  }

  const doc = readDbFile();
  if (!doc[section]?.[field]) return false;
  delete doc[section][field];
  writeDbFile(doc);
  return true;
}

/* ── Members ─────────────────────────────────────────────────────────────── */

const cleanMember = (raw) => ({
  id: String(raw?.id || ""),
  username: text(raw?.username, 80),
  globalName: text(raw?.globalName, 80),
  nick: text(raw?.nick, 80),
  displayName: text(raw?.displayName || raw?.nick || raw?.globalName || raw?.username, 80),
  roles: Array.isArray(raw?.roles) ? raw.roles.slice(0, 100) : [],
  joinedAt: text(raw?.joinedAt, 40),
  updatedAt: new Date().toISOString()
});

/** Снимок участника нужен, чтобы история баллов переживала выход из гильдии. */
export async function upsertMember(raw) {
  const member = cleanMember(raw);
  if (!/^\d{15,25}$/.test(member.id)) return null;

  const existing = (await readHash(KEYS.members, "members"))[member.id];
  const merged = {
    ...existing,
    ...member,
    roles: member.roles.length ? member.roles : existing?.roles || []
  };

  await writeHashField(KEYS.members, "members", member.id, merged);
  return merged;
}

export async function listMembers() {
  const members = await readHash(KEYS.members, "members");
  return Object.values(members).filter((member) => member?.id);
}

export async function getMember(memberId) {
  const members = await readHash(KEYS.members, "members");
  return members[memberId] || null;
}

/* ── Scores ──────────────────────────────────────────────────────────────── */

export async function listScores() {
  if (isRedisMode()) {
    const flat = await redisCommand(["HGETALL", KEYS.scores]);
    const scores = {};
    if (Array.isArray(flat)) {
      for (let index = 0; index < flat.length; index += 2) {
        const value = Number(flat[index + 1]);
        if (Number.isFinite(value)) scores[flat[index]] = value;
      }
    }
    return scores;
  }

  const scores = readDbFile().scores || {};
  return Object.fromEntries(
    Object.entries(scores).map(([id, value]) => [id, Number(value) || 0])
  );
}

/* ── Events ──────────────────────────────────────────────────────────────── */

const validDate = (value) => {
  if (!value) return new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : value;
};

export async function createEvent({ name, date, type, points, description, author, time, announcer }) {
  const eventName = text(name, 80);
  if (eventName.length < 2) {
    throw new ValidationError("Название ивента должно быть не короче 2 символов.");
  }

  const eventDate = validDate(text(date, 40));
  if (!eventDate) {
    throw new ValidationError("Дата ивента должна быть в формате ГГГГ-ММ-ДД.");
  }

  const amount = Number(points);
  if (!Number.isInteger(amount) || amount < 0 || amount > 10_000) {
    throw new ValidationError("Баллы за ивент должны быть целым числом от 0 до 10000.");
  }

  const eventTime = text(time, 5);
  if (eventTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(eventTime)) {
    throw new ValidationError("Время ивента должно быть в формате ЧЧ:ММ.");
  }

  const event = {
    id: newId("EVT"),
    name: eventName,
    date: eventDate,
    type: text(type, 32).toUpperCase() || "OTHER",
    points: amount,
    description: text(description, 300),
    author: text(author, 60) || "ПАНЕЛЬ",
    time: eventTime,
    announcer: text(announcer, 60).toLowerCase(),
    at: new Date().toISOString()
  };

  await writeHashField(KEYS.events, "events", event.id, event);
  return event;
}

export async function getEvent(eventId) {
  const events = await readHash(KEYS.events, "events");
  return events[eventId] || null;
}

/** Сохраняет результат публикации объявления в Discord рядом с ивентом. */
export async function setEventAnnouncement(eventId, announcement) {
  const events = await readHash(KEYS.events, "events");
  const event = events[eventId];
  if (!event) throw new ValidationError(`Ивент ${eventId} не найден.`);

  const next = {
    ...event,
    announcement: {
      status: announcement?.status === "sent" ? "sent" : "failed",
      at: text(announcement?.at, 40) || new Date().toISOString(),
      channelId: text(announcement?.channelId, 30),
      messageId: text(announcement?.messageId, 30),
      messageUrl: text(announcement?.messageUrl, 300),
      announcer: text(announcement?.announcer || event.announcer, 60).toLowerCase(),
      error: text(announcement?.error, 300)
    }
  };

  await writeHashField(KEYS.events, "events", eventId, next);
  return next;
}

export async function eventAwardedIds(eventId) {
  if (isRedisMode()) {
    const ids = await redisCommand(["SMEMBERS", KEYS.awards(eventId)]);
    return Array.isArray(ids) ? ids : [];
  }

  const transactions = readDbFile().transactions || {};
  return [
    ...new Set(
      Object.values(transactions)
        .filter((transaction) => transaction?.eventId === eventId)
        .map((transaction) => transaction.memberId)
    )
  ];
}

export async function listEvents() {
  const events = Object.values(await readHash(KEYS.events, "events")).filter((event) => event?.id);

  const enriched = await Promise.all(
    events.map(async (event) => {
      const awardedMemberIds = await eventAwardedIds(event.id);
      return { ...event, awardedCount: awardedMemberIds.length, awardedMemberIds };
    })
  );

  return enriched.sort((a, b) => {
    const byDate = String(b.date || "").localeCompare(String(a.date || ""));
    return byDate || String(b.at || "").localeCompare(String(a.at || ""));
  });
}

/* ── Transactions ────────────────────────────────────────────────────────── */

export async function listTransactions({ limit = 200 } = {}) {
  const transactions = Object.values(
    await readHash(KEYS.transactions, "transactions")
  ).filter((transaction) => transaction?.id);

  return transactions
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))
    .slice(0, Math.max(1, Math.min(Number(limit) || 200, 2000)));
}

export async function memberTransactions(memberId) {
  return (await listTransactions({ limit: 2000 }))
    .filter((transaction) => transaction.memberId === memberId)
    .map((transaction) => ({ ...transaction }));
}

export async function leaderboard() {
  const [scores, members] = await Promise.all([listScores(), listMembers()]);
  const byId = Object.fromEntries(members.map((member) => [member.id, member]));

  return Object.entries(scores)
    .map(([memberId, points]) => ({
      memberId,
      points,
      name: byId[memberId]?.displayName || byId[memberId]?.username || memberId
    }))
    .filter((entry) => entry.points !== 0)
    .sort((a, b) => b.points - a.points)
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/* ── Award / adjust ──────────────────────────────────────────────────────── */

const cleanMemberIds = (value) => {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => String(id || "").trim()).filter(Boolean))];
};

const validateAmount = (value, label) => {
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount === 0) {
    throw new ValidationError(`${label} должно быть целым числом и не равно нулю.`);
  }
  if (Math.abs(amount) > 100_000) {
    throw new ValidationError(`${label} не может превышать 100000 по модулю.`);
  }
  return amount;
};

const namesFrom = (names) => (names && typeof names === "object" ? names : {});

/**
 * Начисление за ивент (`eventId`) или ручная корректировка (`delta`).
 * Один участник может получить баллы за конкретный ивент только один раз.
 */
export async function awardPoints({
  memberIds,
  eventId,
  delta,
  reason,
  comment,
  author,
  names
}) {
  const ids = cleanMemberIds(memberIds);
  if (!ids.length) {
    throw new ValidationError("Выберите хотя бы одного участника.");
  }
  if (ids.length > 200) {
    throw new ValidationError("За один раз можно начислить не более 200 участникам.");
  }
  ids.forEach((id) => {
    if (!/^\d{15,25}$/.test(id)) {
      throw new ValidationError(`Некорректный Discord ID участника: ${id}.`);
    }
  });

  let event = null;
  if (eventId) {
    event = await getEvent(String(eventId));
    if (!event) {
      throw new ValidationError(`Ивент ${eventId} не найден.`);
    }
  }

  const baseReason = text(reason, 120) || event?.name || "";
  if (!baseReason) {
    throw new ValidationError("Укажите причину начисления или выберите ивент.");
  }

  const amount =
    delta === undefined || delta === null || delta === ""
      ? Number(event?.points)
      : validateAmount(delta, "Количество баллов");

  if (!Number.isInteger(amount) || amount === 0) {
    if (event && Number(event.points) === 0) {
      throw new ValidationError("У ивента 0 баллов — укажите количество вручную.");
    }
    throw new ValidationError("Количество баллов должно быть целым числом и не равно нулю.");
  }
  if (Math.abs(amount) > 100_000) {
    throw new ValidationError("Количество баллов не может превышать 100000 по модулю.");
  }

  const authorName = text(author, 60) || "ПАНЕЛЬ";
  const commentText = text(comment, 300);
  const nameHints = namesFrom(names);
  const at = new Date().toISOString();
  const transactionFor = (memberId) => ({
    id: newId("TXN"),
    memberId,
    eventId: event?.id || null,
    eventName: event?.name || "",
    delta: amount,
    reason: baseReason,
    comment: commentText,
    author: authorName,
    at
  });

  // Защита от двойного начисления: проверяем всех до любых изменений.
  if (event) {
    const already = await eventAwardedIds(event.id);
    const duplicates = ids.filter((id) => already.includes(id));
    if (duplicates.length) {
      const labels = duplicates.map((id) => nameHints[id] || id);
      throw new DuplicateAwardError(
        `За ивент «${event.name}» баллы уже начислены: ${labels.join(", ")}. Повторное начисление запрещено.`
      );
    }
  }

  const transactions = ids.map(transactionFor);

  if (isRedisMode()) {
    const storedMembers = await readHash(KEYS.members, "members");
    for (const id of ids) {
      const hint = nameHints[id];
      if (!storedMembers[id]) {
        const stub = cleanMember({ id, displayName: hint || "" });
        await redisCommand(["HSET", KEYS.members, id, JSON.stringify(stub)]);
      } else if (hint && !storedMembers[id].displayName) {
        const updated = { ...storedMembers[id], displayName: text(hint, 80) };
        await redisCommand(["HSET", KEYS.members, id, JSON.stringify(updated)]);
      }
    }

    if (event) {
      for (const id of ids) {
        const added = await redisCommand(["SADD", KEYS.awards(event.id), id]);
        if (Number(added) === 0) {
          throw new DuplicateAwardError(
            `Участник ${nameHints[id] || id} уже получил баллы за ивент «${event.name}».`
          );
        }
      }
    }

    for (const transaction of transactions) {
      await redisCommand(["HINCRBY", KEYS.scores, transaction.memberId, amount]);
      await redisCommand([
        "HSET",
        KEYS.transactions,
        transaction.id,
        JSON.stringify(transaction)
      ]);
    }
    return { transactions, event };
  }

  const doc = readDbFile();
  const duplicates = event
    ? Object.values(doc.transactions).filter(
        (transaction) =>
          transaction?.eventId === event.id && ids.includes(transaction.memberId)
      )
    : [];
  if (duplicates.length) {
    throw new DuplicateAwardError(
      `За ивент «${event.name}» баллы уже начислены: ${duplicates
        .map((transaction) => transaction.memberId)
        .join(", ")}. Повторное начисление запрещено.`
    );
  }

  for (const transaction of transactions) {
    doc.transactions[transaction.id] = transaction;
    doc.scores[transaction.memberId] = Number(doc.scores[transaction.memberId] || 0) + amount;

    const hint = nameHints[transaction.memberId];
    if (!doc.members[transaction.memberId]) {
      doc.members[transaction.memberId] = cleanMember({
        id: transaction.memberId,
        displayName: hint || ""
      });
    } else if (hint && !doc.members[transaction.memberId].displayName) {
      doc.members[transaction.memberId] = {
        ...doc.members[transaction.memberId],
        displayName: hint
      };
    }
  }
  writeDbFile(doc);

  return { transactions, event };
}

/* ── Reports (рапорты) ───────────────────────────────────────────────────── */

export const REPORT_KINDS = [
  { id: "TRAINING", label: "ТРЕНИРОВКА" },
  { id: "OPERATION", label: "ОПЕРАЦИЯ" },
  { id: "DISCIPLINE", label: "ДИСЦИПЛИНА" },
  { id: "OTHER", label: "ДРУГОЕ" }
];

const REPORT_KIND_IDS = REPORT_KINDS.map((kind) => kind.id);

const cleanList = (value, limit, maxLength) => {
  const list = Array.isArray(value) ? value : String(value || "").split(/\r?\n/);
  return list
    .map((entry) => text(entry, maxLength))
    .filter(Boolean)
    .slice(0, limit);
};

const cleanPhotos = (value) => {
  const list = Array.isArray(value) ? value : String(value || "").split(/\s+/);
  return list
    .map((entry) => text(entry, 400))
    .filter((entry) => /^https?:\/\//i.test(entry))
    .slice(0, 6);
};

/**
 * Рапорт о проделанной работе: кто провёл, для кого, когда, итоги и фото.
 * Хранится рядом с ивентами и выговорами; в Discord уходит отдельным embed.
 */
export async function createReport({ title, kind, unit, date, body, attendees, photos, author }) {
  const reportTitle = text(title, 120);
  if (reportTitle.length < 3) {
    throw new ValidationError("Заголовок рапорта должен быть не короче 3 символов.");
  }

  const kindId = text(kind, 24).toUpperCase() || "TRAINING";
  if (!REPORT_KIND_IDS.includes(kindId)) {
    throw new ValidationError(`Тип рапорта должен быть одним из: ${REPORT_KIND_IDS.join(", ")}.`);
  }

  const reportBody = text(body, 3000);
  if (reportBody.length < 10) {
    throw new ValidationError("Опишите проделанную работу (минимум 10 символов).");
  }

  const authorName = text(author, 80);
  if (authorName.length < 2) {
    throw new ValidationError("Укажите подпись — кто провёл мероприятие.");
  }

  const reportDate = validDate(text(date, 40));
  if (!reportDate) {
    throw new ValidationError("Дата рапорта должна быть в формате ГГГГ-ММ-ДД.");
  }

  const report = {
    id: newId("REP"),
    title: reportTitle,
    kind: kindId,
    kindLabel: REPORT_KINDS.find((entry) => entry.id === kindId)?.label || kindId,
    unit: text(unit, 80),
    date: reportDate,
    body: reportBody,
    attendees: cleanList(attendees, 60, 80),
    photos: cleanPhotos(photos),
    author: authorName,
    at: new Date().toISOString()
  };

  await writeHashField(KEYS.reports, "reports", report.id, report);
  return report;
}

export async function listReports() {
  const reports = Object.values(await readHash(KEYS.reports, "reports")).filter(
    (record) => record?.id
  );

  return reports.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

export async function deleteReport(reportId) {
  return deleteHashField(KEYS.reports, "reports", String(reportId || ""));
}

/** Ссылки на файлы, которые Discord вернул после загрузки вложений. */
export async function setReportAttachments(reportId, attachments) {
  const reports = await readHash(KEYS.reports, "reports");
  const record = reports[reportId];
  if (!record) return null;

  const next = {
    ...record,
    attachments: (Array.isArray(attachments) ? attachments : [])
      .slice(0, 6)
      .map((attachment) => ({
        name: text(attachment?.name, 120),
        url: text(attachment?.url, 400),
        size: Number(attachment?.size) || 0
      }))
  };

  await writeHashField(KEYS.reports, "reports", reportId, next);
  return next;
}

/* ── Удаление журналов ───────────────────────────────────────────────────── */

/** Удаляет ивент вместе с набором «кто получил баллы»; транзакции остаются. */
export async function deleteEvent(eventId) {
  const id = String(eventId || "");
  const event = await getEvent(id);
  if (!event) return null;

  if (isRedisMode()) {
    await redisCommand(["DEL", KEYS.awards(id)]);
  }
  await deleteHashField(KEYS.events, "events", id);
  return event;
}

/** Удаляет транзакцию и откатывает её вклад в баланс участника. */
export async function deleteTransaction(transactionId) {
  const id = String(transactionId || "");
  const transactions = await readHash(KEYS.transactions, "transactions");
  const transaction = transactions[id];
  if (!transaction) return null;

  if (isRedisMode()) {
    await redisCommand(["HINCRBY", KEYS.scores, transaction.memberId, -Number(transaction.delta || 0)]);
    await deleteHashField(KEYS.transactions, "transactions", id);
    return transaction;
  }

  const doc = readDbFile();
  delete doc.transactions[id];
  doc.scores[transaction.memberId] =
    Number(doc.scores[transaction.memberId] || 0) - Number(transaction.delta || 0);
  writeDbFile(doc);
  return transaction;
}

/** Удаляет выговор из журнала (в отличие от «снять», без следа). */
export async function deleteReprimand(reprimandId) {
  const id = String(reprimandId || "");
  const reprimands = await readHash(KEYS.reprimands, "reprimands");
  const record = reprimands[id];
  if (!record) return null;

  await deleteHashField(KEYS.reprimands, "reprimands", id);
  return withReprimandState(record);
}

/* ── Reprimands (выговоры) ───────────────────────────────────────────────── */

const REPRIMAND_LEVEL_IDS = REPRIMAND_LEVELS.map((level) => level.id);

/** ACTIVE / EXPIRED / REVOKED — срок считается на момент чтения. */
export const reprimandState = (record) => {
  if (!record) return "";
  if (record.status === "REVOKED") return "REVOKED";
  if (record.expiresAt) {
    const until = new Date(record.expiresAt).getTime();
    if (Number.isFinite(until) && until <= Date.now()) return "EXPIRED";
  }
  return "ACTIVE";
};

const withReprimandState = (record) => ({ ...record, state: reprimandState(record) });

export async function createReprimand({
  memberId,
  memberName,
  level,
  reason,
  comment,
  author,
  days
}) {
  const id = String(memberId || "").trim();
  if (!/^\d{15,25}$/.test(id)) {
    throw new ValidationError("Выберите участника: нужен корректный Discord ID.");
  }

  const levelId = text(level, 24).toUpperCase() || "REPRIMAND";
  const levelInfo = REPRIMAND_LEVELS.find((entry) => entry.id === levelId);
  if (!levelInfo) {
    throw new ValidationError(`Уровень должен быть одним из: ${REPRIMAND_LEVEL_IDS.join(", ")}.`);
  }

  const reasonText = text(reason, 300);
  if (reasonText.length < 3) {
    throw new ValidationError("Опишите причину выговора (минимум 3 символа).");
  }

  const durationDays =
    days === undefined || days === null || days === "" ? levelInfo.days : Number(days);
  if (!Number.isInteger(durationDays) || durationDays < 0 || durationDays > 3650) {
    throw new ValidationError("Срок выговора — целое число дней от 0 до 3650 (0 — бессрочно).");
  }

  const at = new Date();
  const reprimand = {
    id: newId("RPR"),
    memberId: id,
    memberName: text(memberName, 80),
    level: levelInfo.id,
    levelLabel: levelInfo.label,
    weight: levelInfo.weight,
    reason: reasonText,
    comment: text(comment, 300),
    author: text(author, 60) || "ПАНЕЛЬ",
    at: at.toISOString(),
    expiresAt:
      durationDays > 0 ? new Date(at.getTime() + durationDays * 86_400_000).toISOString() : "",
    status: "ACTIVE",
    revokedAt: "",
    revokedBy: "",
    revokeReason: ""
  };

  await writeHashField(KEYS.reprimands, "reprimands", reprimand.id, reprimand);
  return withReprimandState(reprimand);
}

export async function listReprimands() {
  const reprimands = Object.values(await readHash(KEYS.reprimands, "reprimands"))
    .filter((record) => record?.id);

  return reprimands
    .map(withReprimandState)
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

export async function memberReprimands(memberId) {
  return (await listReprimands()).filter((record) => record.memberId === memberId);
}

export async function revokeReprimand(reprimandId, { reason, author } = {}) {
  const reprimands = await readHash(KEYS.reprimands, "reprimands");
  const record = reprimands[reprimandId];
  if (!record) {
    throw new ValidationError(`Выговор ${reprimandId} не найден.`);
  }

  const current = reprimandState(record);
  if (current === "REVOKED") {
    throw new ValidationError("Этот выговор уже снят.");
  }
  if (current === "EXPIRED") {
    throw new ValidationError("Срок выговора уже истёк — снимать нечего.");
  }

  const revokeReason = text(reason, 300);
  if (revokeReason.length < 3) {
    throw new ValidationError("Укажите причину снятия выговора (минимум 3 символа).");
  }

  const updated = {
    ...record,
    status: "REVOKED",
    revokedAt: new Date().toISOString(),
    revokedBy: text(author, 60) || "ПАНЕЛЬ",
    revokeReason
  };

  await writeHashField(KEYS.reprimands, "reprimands", reprimandId, updated);
  return withReprimandState(updated);
}

export { StoreError };

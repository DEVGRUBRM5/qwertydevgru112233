import { deleteApplication, getStoreConfig, listApplications, updateApplication, isStoreConfigured, StoreError } from "./store.js";
import { assignAcceptedRoles } from "./discord-roles.js";
import {
  DiscordError,
  addRoleToMember,
  getGuildMember,
  isDiscordConfigured,
  isMemberBanned,
  invalidateRosterCache,
  listGuildMembers,
  removeRoleFromMember
} from "./discord-members.js";
import { notifyApplicationStatus, notifyMemberAction } from "./notify.js";
import {
  DuplicateAwardError,
  EVENT_TYPES,
  REPORT_KINDS,
  REPRIMAND_LEVELS,
  ValidationError,
  awardPoints,
  createEvent,
  createReport,
  createReprimand,
  deleteEvent,
  deleteReport,
  deleteReprimand,
  deleteTransaction,
  ensureSchema,
  getEvent,
  getMember,
  leaderboard,
  listEvents,
  listMembers,
  listReprimands,
  listReports,
  listScores,
  listTransactions,
  memberReprimands,
  memberTransactions,
  revokeReprimand,
  setEventAnnouncement,
  setReportAttachments,
  upsertMember
} from "./db.js";
import { decodeDataUrlFiles } from "./uploads.js";
import {
  announceChannelId,
  announceEvent,
  announceEventPhase,
  eventAnnouncers,
  isAnnounceConfigured,
  isEventAnnouncer
} from "./event-announce.js";
import {
  logPoints,
  logReport,
  logReprimand,
  logReprimandRevoke,
  logSummary,
  reportsChannelId
} from "./discord-log.js";

export const STATUSES = ["NEW", "REVIEWING", "ACCEPTED", "DECLINED"];


const notConfigured = {
  status: 503,
  body: {
    ok: false,
    configured: false,
    error:
      "Хранилище не настроено. Локально данные пишутся в data/*.json, на Vercel нужны UPSTASH_REDIS_REST_URL и UPSTASH_REDIS_REST_TOKEN."
  }
};

const storageIssue = (error) => ({
  status: 503,
  body: {
    ok: false,
    error: error instanceof StoreError ? error.message : "Непредвиденная ошибка хранилища.",
    configured: false
  }
});

const discordIssue = (error) => ({
  status: 502,
  body: {
    ok: false,
    error:
      error instanceof DiscordError ? error.message : "Непредвиденная ошибка при обращении к Discord."
  }
});

const validationIssue = (error) => {
  if (error instanceof DuplicateAwardError) {
    return { status: 409, body: { ok: false, error: error.message } };
  }
  return { status: 400, body: { ok: false, error: error.message } };
};

const prepare = async () => {
  await ensureSchema();
};

/* ── Заявки ──────────────────────────────────────────────────────────────── */

/**
 * Состояние системы для панели: только флаги и счётчики, никаких значений
 * секретов. Помогает сразу увидеть, что забыто на хостинге.
 */
export async function handleAdminHealth({}) {
  const store = getStoreConfig();
  const has = (value) => String(value || "").trim().length > 0;
  const ids = String(process.env.ADMIN_DISCORD_IDS || "")
    .split(/[\s,;]+/)
    .filter(Boolean).length;

  return {
    status: 200,
    body: {
      ok: true,
      health: {
        storage: store.mode || "none",
        serverless: Boolean(process.env.VERCEL),
        node: process.version,
        discordBot: has(process.env.DISCORD_BOT_TOKEN),
        guild: has(process.env.DISCORD_GUILD_ID),
        acceptedRoles: has(process.env.DISCORD_ACCEPTED_ROLE_IDS),
        channels: {
          applications: has(process.env.DISCORD_WEBHOOK_URL) || has(process.env.DISCORD_CHANNEL_ID),
          reprimands: has(process.env.DISCORD_REPRIMANDS_CHANNEL_ID),
          points: has(process.env.DISCORD_POINTS_CHANNEL_ID),
          reports: has(process.env.DISCORD_REPORTS_CHANNEL_ID)
        },
        auth: {
          oauth: has(process.env.DISCORD_CLIENT_ID) && has(process.env.DISCORD_CLIENT_SECRET),
          allowIds: ids,
          role: has(process.env.ADMIN_ROLE_ID)
        }
      }
    }
  };
}

export async function handleAdminList({}) {

  if (!isStoreConfigured()) return notConfigured;

  try {
    const applications = await listApplications();
    return { status: 200, body: { ok: true, configured: true, count: applications.length, applications } };
  } catch (error) {
    return storageIssue(error);
  }
}

export async function handleAdminStatus({ reference, payload }) {

  const status = String(payload?.status || "").trim().toUpperCase();
  if (!STATUSES.includes(status)) {
    return { status: 400, body: { ok: false, error: `Статус должен быть одним из: ${STATUSES.join(", ")}.` } };
  }

  if (!reference) {
    return { status: 400, body: { ok: false, error: "Не указан номер заявки." } };
  }

  try {
    const application = await updateApplication(reference, { status });

    let roleGrant;
    if (status === "ACCEPTED") {
      roleGrant = await assignAcceptedRoles(application);
    }

    const dm = await notifyApplicationStatus({
      application: { ...application, roleGrant },
      status,
      roleGrant
    });

    const updated = await updateApplication(reference, {
      status,
      dm,
      ...(roleGrant ? { roleGrant } : {})
    });

    return {
      status: 200,
      body: {
        ok: true,
        application: updated,
        message:
          dm.status === "sent"
            ? "Решение сохранено, уведомление отправлено в ЛС Discord."
            : dm.status === "failed"
              ? `Решение сохранено. ${dm.message}`
              : "Решение сохранено."
      }
    };
  } catch (error) {
    if (error instanceof StoreError && /не найдена/.test(error.message)) {
      return { status: 404, body: { ok: false, error: error.message } };
    }
    return storageIssue(error);
  }
}

export async function handleAdminDelete({ reference }) {

  if (!reference) {
    return { status: 400, body: { ok: false, error: "Не указан номер заявки." } };
  }

  try {
    const removed = await deleteApplication(reference);
    if (!removed) {
      return { status: 404, body: { ok: false, error: `Заявка с номером ${reference} не найдена.` } };
    }

    return { status: 200, body: { ok: true, reference, message: `Заявка ${reference} удалена.` } };
  } catch (error) {
    return storageIssue(error);
  }
}

/* ── Участники ───────────────────────────────────────────────────────────── */

export async function handleAdminMembers({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();

    let live = { members: [], roles: [], botTopPosition: null, roleGrantEnabled: false };
    let warning = "";

    if (!isDiscordConfigured()) {
      warning = "Discord не настроен: заполните DISCORD_BOT_TOKEN и DISCORD_GUILD_ID в .env. Показаны только сохранённые участники.";
    } else {
      try {
        live = await listGuildMembers();
        if (live.warning) warning = live.warning;
      } catch (error) {
        warning =
          error instanceof DiscordError
            ? `${error.message} Показаны только сохранённые участники.`
            : "Не удалось получить список участников из Discord. Показаны только сохранённые участники.";
      }
    }

    const [stored, scores, reprimands] = await Promise.all([
      listMembers(),
      listScores(),
      listReprimands()
    ]);
    const liveIds = new Set(live.members.map((member) => member.id));

    // Действующие выговоры считаем один раз и раздаём по участникам.
    const activeReprimands = new Map();
    for (const record of reprimands) {
      if (record.state !== "ACTIVE") continue;
      const current = activeReprimands.get(record.memberId) || { count: 0, weight: 0 };
      activeReprimands.set(record.memberId, {
        count: current.count + 1,
        weight: current.weight + Number(record.weight || 1)
      });
    }
    const reprimandInfo = (memberId) => activeReprimands.get(memberId) || { count: 0, weight: 0 };

    const members = live.members.map((member) => ({
      ...member,
      points: Number(scores[member.id] || 0),
      activeReprimands: reprimandInfo(member.id).count,
      reprimandWeight: reprimandInfo(member.id).weight,
      inGuild: true
    }));

    for (const member of stored) {
      if (liveIds.has(member.id)) continue;
      members.push({
        ...member,
        points: Number(scores[member.id] || 0),
        activeReprimands: reprimandInfo(member.id).count,
        reprimandWeight: reprimandInfo(member.id).weight,
        inGuild: false
      });
    }

    members.sort((a, b) => b.points - a.points || a.displayName.localeCompare(b.displayName, "ru"));

    if (!members.length && warning) {
      return { status: 502, body: { ok: false, error: warning, members: [], roles: [] } };
    }

    return {
      status: 200,
      body: {
        ok: true,
        configured: true,
        warning,
        members,
        roles: live.roles,
        botTopPosition: live.botTopPosition,
        roleGrantEnabled: live.roleGrantEnabled
      }
    };
  } catch (error) {
    return error instanceof DiscordError ? discordIssue(error) : storageIssue(error);
  }
}

export async function handleAdminMember({ memberId }) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();

    const [stored, scores, transactions, reprimands] = await Promise.all([
      getMember(memberId),
      listScores(),
      memberTransactions(memberId),
      memberReprimands(memberId)
    ]);

    let member = stored;
    let warning = "";
    let inGuild = false;
    let banned = false;

    if (isDiscordConfigured()) {
      try {
        member = { ...(stored || {}), ...(await getGuildMember(memberId)) };
        inGuild = true;
      } catch (error) {
        warning =
          error instanceof DiscordError
            ? `${error.message} Показаны сохранённые данные.`
            : "Не удалось получить участника из Discord. Показаны сохранённые данные.";
      }

      banned = await isMemberBanned(memberId).catch(() => false);
    } else {
      warning = "Discord не настроен: показаны только сохранённые данные.";
    }

    if (!member) {
      return { status: 404, body: { ok: false, error: "Участник не найден ни на сервере, ни в базе." } };
    }

    if (inGuild) {
      await upsertMember(member).catch(() => null);
    }

    return {
      status: 200,
      body: {
        ok: true,
        member: {
          ...member,
          points: Number(scores[member.id] || scores[memberId] || 0),
          activeReprimands: reprimands.filter((record) => record.state === "ACTIVE").length,
          inGuild,
          banned
        },
        warning,
        transactions,
        reprimands
      }
    };
  } catch (error) {
    return error instanceof DiscordError ? discordIssue(error) : storageIssue(error);
  }
}

const refreshSnapshot = async (memberId) => {
  try {
    const fresh = await getGuildMember(memberId);
    await upsertMember(fresh);
    return fresh;
  } catch {
    return null;
  }
};

const dmNote = (dm) => {
  if (!dm) return "";
  if (dm.status === "sent") return " ЛС отправлено.";
  if (dm.status === "failed")
    return ` ${dm.message.replace(/[.!]+$/, "")}.`;
  return "";
};

export async function handleAdminMemberAction({ memberId, payload }) {
  const action = String(payload?.action || "").trim();

  // Модерация (кик, бан, таймаут) убрана из панели полностью — и из UI, и из API.
  if (["kick", "ban", "unban", "timeout", "timeout-clear"].includes(action)) {
    return { status: 403, body: { ok: false, error: "Модерация участников отключена в панели." } };
  }

  try {
    if (action === "role-add" || action === "role-remove") {
      const roleId = String(payload?.roleId || "").trim();
      const result =
        action === "role-add"
          ? await addRoleToMember(memberId, roleId)
          : await removeRoleFromMember(memberId, roleId);

      const member = await refreshSnapshot(memberId);
      invalidateRosterCache();

      const dm = await notifyMemberAction({
        memberId,
        memberName: member?.name,
        action,
        roleName: result.roleName
      });

      return {
        status: 200,
        body: {
          ok: true,
          member,
          dm,
          message: `${action === "role-add" ? `Роль «${result.roleName}» выдана.` : `Роль «${result.roleName}» снята.`}${dmNote(dm)}`
        }
      };
    }

    return { status: 400, body: { ok: false, error: "Неизвестное действие с участником." } };
  } catch (error) {
    return error instanceof DiscordError ? discordIssue(error) : storageIssue(error);
  }
}

/* ── Выговоры ────────────────────────────────────────────────────────────── */

export async function handleAdminReprimands({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();
    const reprimands = await listReprimands();

    const counts = { total: reprimands.length, active: 0, expired: 0, revoked: 0, byLevel: {} };
    for (const level of REPRIMAND_LEVELS) counts.byLevel[level.id] = 0;

    for (const record of reprimands) {
      if (record.state === "ACTIVE") {
        counts.active += 1;
        if (record.level in counts.byLevel) counts.byLevel[record.level] += 1;
      } else if (record.state === "EXPIRED") {
        counts.expired += 1;
      } else if (record.state === "REVOKED") {
        counts.revoked += 1;
      }
    }

    return {
      status: 200,
      body: { ok: true, configured: true, reprimands, levels: REPRIMAND_LEVELS, counts }
    };
  } catch (error) {
    return storageIssue(error);
  }
}

export async function handleAdminReprimandCreate({ payload }) {

  try {
    await prepare();
    const reprimand = await createReprimand({
      memberId: payload?.memberId,
      memberName: payload?.memberName,
      level: payload?.level,
      reason: payload?.reason,
      comment: payload?.comment,
      author: payload?.author,
      days: payload?.days
    });

    // Копия в дисциплинарный канал Discord. Ошибка отправки не отменяет
    // уже сохранённый выговор — панель просто покажет её текстом.
    const logged = await logReprimand(reprimand);

    const target = reprimand.memberName || reprimand.memberId;
    const logNote =
      logged.status === "sent" ? " Запись добавлена в канал выговоров." : ` В канал не отправлено: ${logged.error}`;
    return {
      status: 201,
      body: {
        ok: true,
        reprimand,
        log: logged,
        message: `${reprimand.levelLabel} для ${target} зафиксирован (${reprimand.id}).${logNote}`
      }
    };
  } catch (error) {
    if (error instanceof ValidationError) return validationIssue(error);
    return storageIssue(error);
  }
}

export async function handleAdminReprimandAction({ reprimandId, payload }) {

  const action = String(payload?.action || "").trim();
  if (!["revoke", "delete"].includes(action)) {
    return { status: 400, body: { ok: false, error: "Неизвестное действие с выговором. Доступно: revoke, delete." } };
  }
  if (!reprimandId) {
    return { status: 400, body: { ok: false, error: "Не указан номер выговора." } };
  }

  if (action === "delete") {
    if (payload?.confirm !== true) {
      return { status: 400, body: { ok: false, error: "Удаление выговора требует подтверждения в панели." } };
    }

    try {
      const removed = await deleteReprimand(reprimandId);
      if (!removed) {
        return { status: 404, body: { ok: false, error: `Выговор ${reprimandId} не найден.` } };
      }
      return {
        status: 200,
        body: { ok: true, reprimandId, message: `Выговор ${reprimandId} удалён из журнала.` }
      };
    } catch (error) {
      return storageIssue(error);
    }
  }

  try {
    const reprimand = await revokeReprimand(reprimandId, {
      reason: payload?.reason,
      author: payload?.author
    });
    const logged = await logReprimandRevoke(reprimand);

    return {
      status: 200,
      body: {
        ok: true,
        reprimand,
        log: logged,
        message: `Выговор ${reprimand.id} снят. Причина: ${reprimand.revokeReason}.${
          logged.status === "sent" ? " Запись добавлена в канал выговоров." : ""
        }`
      }
    };
  } catch (error) {
    if (error instanceof ValidationError) return validationIssue(error);
    return storageIssue(error);
  }
}

/* ── Ивенты ──────────────────────────────────────────────────────────────── */

export async function handleAdminEvents({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();
    const events = await listEvents();
    return {
      status: 200,
      body: {
        ok: true,
        configured: true,
        events,
        types: EVENT_TYPES,
        announcers: eventAnnouncers(),
        announceChannel: { channelId: announceChannelId(), configured: isAnnounceConfigured() }
      }
    };
  } catch (error) {
    return storageIssue(error);
  }
}

export async function handleAdminEventCreate({ payload }) {

  // Объявление — отдельный режим: создание ивента без публикации в Discord
  // (вкладка «БАЛЛЫ») не требует имени инструктора.
  const withAnnouncement = payload?.announce === true;
  const announcer = String(payload?.announcer || "").trim().toLowerCase();

  if (withAnnouncement && !isEventAnnouncer(announcer)) {
    return {
      status: 403,
      body: {
        ok: false,
        error: `Объявлять ивенты могут только: ${eventAnnouncers().map((entry) => entry.label).join(", ")}.`
      }
    };
  }

  try {
    await prepare();
    const event = await createEvent({
      name: payload?.name,
      date: payload?.date,
      type: payload?.type,
      points: payload?.points,
      description: payload?.description,
      author: payload?.author,
      time: payload?.time,
      announcer: withAnnouncement ? announcer : ""
    });

    if (!withAnnouncement) {
      return { status: 201, body: { ok: true, event, message: `Ивент «${event.name}» создан.` } };
    }

    const announcement = await announceEvent(event, { announcer });
    const stored = await setEventAnnouncement(event.id, { ...announcement, announcer });

    if (announcement.status !== "sent") {
      return {
        status: 502,
        body: {
          ok: false,
          event: stored,
          error: `Ивент «${event.name}» создан, но объявление не опубликовано: ${announcement.error}`
        }
      };
    }

    return {
      status: 201,
      body: {
        ok: true,
        event: stored,
        message: `Ивент «${event.name}» объявлен в канале деплойментов.`
      }
    };
  } catch (error) {
    if (error instanceof ValidationError) return validationIssue(error);
    return storageIssue(error);
  }
}

/**
 * POST /api/admin/events/:id
 *   action: "announce" (по умолчанию) — повторная публикация объявления;
 *   action: "start" | "finish" — отметка старта или финиша в канале.
 */
export async function handleAdminEventAnnounce({ eventId, payload }) {

  const announcer = String(payload?.announcer || "").trim().toLowerCase();
  if (!isEventAnnouncer(announcer)) {
    return {
      status: 403,
      body: {
        ok: false,
        error: `Объявлять ивенты могут только: ${eventAnnouncers().map((entry) => entry.label).join(", ")}.`
      }
    };
  }

  if (!eventId) {
    return { status: 400, body: { ok: false, error: "Не указан номер ивента." } };
  }

  const action = String(payload?.action || "announce").trim();
  if (!["announce", "start", "finish"].includes(action)) {
    return { status: 400, body: { ok: false, error: "Неизвестное действие с ивентом. Доступно: announce, start, finish." } };
  }

  try {
    await prepare();
    const event = await getEvent(eventId);
    if (!event) {
      return { status: 404, body: { ok: false, error: `Ивент ${eventId} не найден.` } };
    }

    if (action === "start" || action === "finish") {
      const phase = await announceEventPhase(event, { announcer, phase: action });
      if (phase.status !== "sent") {
        return { status: 502, body: { ok: false, error: `Отметка не опубликована: ${phase.error}` } };
      }
      return {
        status: 200,
        body: {
          ok: true,
          phase: { ...phase, action },
          message:
            action === "start"
              ? `Старт ивента «${event.name}» отправлен в канал.`
              : `Финиш ивента «${event.name}» отправлен в канал.`
        }
      };
    }

    const announcement = await announceEvent(event, { announcer });
    const stored = await setEventAnnouncement(eventId, { ...announcement, announcer });

    if (announcement.status !== "sent") {
      return {
        status: 502,
        body: { ok: false, event: stored, error: `Объявление не опубликовано: ${announcement.error}` }
      };
    }

    return {
      status: 200,
      body: { ok: true, event: stored, message: `Объявление по ивенту «${event.name}» отправлено.` }
    };
  } catch (error) {
    if (error instanceof ValidationError) return validationIssue(error);
    return storageIssue(error);
  }
}

/** DELETE /api/admin/events/:id — удаляет ивент из журнала. */
export async function handleAdminEventDelete({ eventId }) {

  if (!eventId) {
    return { status: 400, body: { ok: false, error: "Не указан номер ивента." } };
  }

  try {
    const removed = await deleteEvent(eventId);
    if (!removed) {
      return { status: 404, body: { ok: false, error: `Ивент ${eventId} не найден.` } };
    }
    return { status: 200, body: { ok: true, eventId, message: `Ивент «${removed.name}» удалён из журнала.` } };
  } catch (error) {
    return storageIssue(error);
  }
}

/* ── Сводка ──────────────────────────────────────────────────────────────── */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Агрегат для первой вкладки панели: только сохранённые данные, без Discord. */
const buildSummary = async () => {
  const [applications, members, ranking, events, reprimands] = await Promise.all([
    listApplications(),
    listMembers(),
    leaderboard(),
    listEvents(),
    listReprimands()
  ]);

  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);

  const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const application of applications) {
    const status = STATUSES.includes(application.status) ? application.status : "NEW";
    byStatus[status] += 1;
  }

  const latest = applications.slice(0, 5).map((application) => ({
    reference: application.reference,
    discord: application.discord,
    status: STATUSES.includes(application.status) ? application.status : "NEW",
    at: application.at || ""
  }));

  const activeReprimands = reprimands.filter((record) => record.state === "ACTIVE");
  const expiring = activeReprimands
    .filter((record) => {
      if (!record.expiresAt) return false;
      const until = new Date(record.expiresAt).getTime();
      return Number.isFinite(until) && until > now && until <= now + 14 * DAY;
    })
    .sort((a, b) => new Date(a.expiresAt) - new Date(b.expiresAt))
    .slice(0, 5)
    .map((record) => ({
      id: record.id,
      memberId: record.memberId,
      memberName: record.memberName,
      levelLabel: record.levelLabel,
      expiresAt: record.expiresAt
    }));

  const upcoming = events
    .filter((event) => String(event.date || "").slice(0, 10) >= today)
    .sort((a, b) =>
      `${a.date || ""}${a.time || ""}`.localeCompare(`${b.date || ""}${b.time || ""}`)
    )
    .slice(0, 5)
    .map((event) => ({
      id: event.id,
      name: event.name,
      date: event.date,
      time: event.time || "",
      type: event.type || "OTHER",
      points: Number(event.points) || 0
    }));

  return {
    at: new Date().toISOString(),
    applications: {
      total: applications.length,
      ...byStatus,
      last24h: applications.filter((entry) => new Date(entry.at || 0).getTime() > now - DAY).length,
      last7d: applications.filter((entry) => new Date(entry.at || 0).getTime() > now - 7 * DAY).length,
      latest
    },
    members: { total: members.length },
    points: {
      total: ranking.reduce((sum, entry) => sum + (Number(entry.points) || 0), 0),
      top: ranking.slice(0, 5)
    },
    events: { upcoming },
    reprimands: {
      active: activeReprimands.length,
      weight: activeReprimands.reduce((sum, record) => sum + (Number(record.weight) || 0), 0),
      expiring
    }
  };
};

export async function handleAdminSummary({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();
    return { status: 200, body: { ok: true, configured: true, summary: await buildSummary() } };
  } catch (error) {
    return storageIssue(error);
  }
}

export async function handleAdminSummaryDigest({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();
    const summary = await buildSummary();
    const logged = await logSummary(summary);

    if (logged.status !== "sent") {
      return {
        status: 502,
        body: { ok: false, error: `Сводка не опубликована: ${logged.error}`, summary, log: logged }
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        summary,
        log: logged,
        message: `Сводка опубликована в канале ${logged.channelId}.`
      }
    };
  } catch (error) {
    return storageIssue(error);
  }
}

/* ── Рапорты ─────────────────────────────────────────────────────────────── */

export async function handleAdminReports({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();
    const reports = await listReports();
    return {
      status: 200,
      body: {
        ok: true,
        configured: true,
        reports,
        kinds: REPORT_KINDS,
        channel: { channelId: reportsChannelId(), configured: isAnnounceConfigured() }
      }
    };
  } catch (error) {
    return storageIssue(error);
  }
}

export async function handleAdminReportCreate({ payload }) {

  try {
    await prepare();

    const { files, skipped } = decodeDataUrlFiles(payload?.files);
    if (skipped) {
      return {
        status: 400,
        body: {
          ok: false,
          error: `Не удалось принять ${skipped} файл(ов): допустимы PNG, JPEG или WebP до 2,5 МБ, не больше 4 за раз.`
        }
      };
    }

    let report = await createReport({
      title: payload?.title,
      kind: payload?.kind,
      unit: payload?.unit,
      date: payload?.date,
      body: payload?.body,
      attendees: payload?.attendees,
      photos: payload?.photos,
      author: payload?.author
    });

    // Рапорт сохраняется даже если Discord недоступен.
    const logged = await logReport(report, files);
    if (logged.status === "sent" && logged.attachments?.length) {
      report = (await setReportAttachments(report.id, logged.attachments)) || report;
    }

    const fileNote = files.length ? ` Вложений: ${files.length}.` : "";
    const logNote =
      logged.status === "sent"
        ? ` Рапорт отправлен в канал Discord.${fileNote}`
        : ` В канал не отправлено: ${logged.error}`;

    return {
      status: 201,
      body: {
        ok: true,
        report,
        log: logged,
        message: `Рапорт ${report.id} сохранён.${logNote}`
      }
    };
  } catch (error) {
    if (error instanceof ValidationError) return validationIssue(error);
    return storageIssue(error);
  }
}

export async function handleAdminReportDelete({ reportId }) {

  if (!reportId) {
    return { status: 400, body: { ok: false, error: "Не указан номер рапорта." } };
  }

  try {
    const removed = await deleteReport(reportId);
    if (!removed) {
      return { status: 404, body: { ok: false, error: `Рапорт ${reportId} не найден.` } };
    }
    return { status: 200, body: { ok: true, reportId, message: `Рапорт ${reportId} удалён.` } };
  } catch (error) {
    return storageIssue(error);
  }
}

/* ── Баллы ───────────────────────────────────────────────────────────────── */

export async function handleAdminPoints({}) {
  if (!isStoreConfigured()) return notConfigured;

  try {
    await prepare();
    const [transactions, ranking] = await Promise.all([listTransactions({ limit: 200 }), leaderboard()]);
    return { status: 200, body: { ok: true, configured: true, transactions, leaderboard: ranking } };
  } catch (error) {
    return storageIssue(error);
  }
}

/** DELETE /api/admin/points?id=TXN-XXXXXX — удалить запись и откатить баланс. */
export async function handleAdminPointsDelete({ transactionId }) {

  if (!transactionId) {
    return { status: 400, body: { ok: false, error: "Не указан номер транзакции." } };
  }

  try {
    const removed = await deleteTransaction(transactionId);
    if (!removed) {
      return { status: 404, body: { ok: false, error: `Транзакция ${transactionId} не найдена.` } };
    }

    return {
      status: 200,
      body: {
        ok: true,
        transaction: removed,
        message: `Начисление ${transactionId} удалено, баланс исправлен на ${-Number(removed.delta || 0)}.`
      }
    };
  } catch (error) {
    return storageIssue(error);
  }
}

const namesFromPayload = (payload) => {
  const names = {};

  if (Array.isArray(payload?.members)) {
    for (const entry of payload.members) {
      const id = String(entry?.id || "").trim();
      const name = String(entry?.name || "").trim();
      if (id && name) names[id] = name;
    }
  }

  if (payload?.names && typeof payload.names === "object") {
    for (const [id, name] of Object.entries(payload.names)) {
      if (id && typeof name === "string" && name.trim()) names[id] = name.trim();
    }
  }

  return names;
};

export async function handleAdminPointsAward({ payload }) {

  const action = String(payload?.action || "award").trim();
  if (!["award", "adjust"].includes(action)) {
    return { status: 400, body: { ok: false, error: "Действие должно быть award или adjust." } };
  }

  if (action === "adjust" && !String(payload?.reason || "").trim()) {
    return { status: 400, body: { ok: false, error: "Для ручной корректировки укажите причину." } };
  }

  try {
    await prepare();
    const names = namesFromPayload(payload);
    const { transactions, event } = await awardPoints({
      memberIds: payload?.memberIds,
      eventId: action === "award" ? payload?.eventId : null,
      delta: payload?.delta,
      reason: payload?.reason,
      comment: payload?.comment,
      author: payload?.author,
      names
    });

    // Журнал баллов в Discord: постоянная запись о каждом начислении.
    const logged = await logPoints({
      action,
      event,
      author: payload?.author,
      transactions: transactions.map((transaction) => ({
        ...transaction,
        memberName: names[transaction.memberId] || transaction.memberId
      }))
    });

    const total = transactions.reduce((sum, transaction) => sum + transaction.delta, 0);
    const logNote =
      logged.status === "sent"
        ? " Запись добавлена в канал журнала баллов."
        : ` В канал журнала не отправлено: ${logged.error}`;
    return {
      status: 201,
      body: {
        ok: true,
        event,
        transactions,
        log: logged,
        message:
          (action === "adjust"
            ? `Баланс скорректирован: ${total > 0 ? "+" : ""}${total} баллов.`
            : `Начислено ${total > 0 ? "+" : ""}${total} баллов за ивент «${event?.name || "—"}» (${transactions.length} уч.).`) +
          logNote
      }
    };
  } catch (error) {
    if (error instanceof ValidationError) return validationIssue(error);
    return storageIssue(error);
  }
}
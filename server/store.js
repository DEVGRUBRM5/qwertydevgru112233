/**
 * Server-side persistence.
 *
 * Two backends:
 *   1. Upstash Redis REST (or Vercel KV names) — used whenever
 *      UPSTASH_REDIS_REST_URL/TOKEN (or KV_REST_API_URL/TOKEN) are present.
 *      Required in production, because serverless hosts have no filesystem.
 *   2. Local JSON files — automatic fallback while you run
 *      `npm run dev`/`npm run preview`, so the staff console works before any
 *      cloud database is created:
 *        data/applications.json — submitted applications (unchanged format);
 *        data/db.json           — members, events, point transactions, scores.
 *
 * Nothing here is imported by the browser bundle.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocalEnv } from "./env.js";

export const APPLICATIONS_KEY = "devgru:applications";

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const APPLICATIONS_FILE = resolve(DATA_DIR, "applications.json");
const DB_FILE = resolve(DATA_DIR, "db.json");

export class StoreError extends Error {}

export const getStoreConfig = () => {
  loadLocalEnv();

  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").trim().replace(/\/$/, "");
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "").trim();

  if (url && token) return { mode: "redis", url, token };

  // Serverless hosts have no writable filesystem — never pretend we can store.
  if (process.env.VERCEL) return { mode: "", url: "", token: "" };

  try {
    mkdirSync(DATA_DIR, { recursive: true });
    return { mode: "file", url: "", token: "" };
  } catch {
    return { mode: "", url: "", token: "" };
  }
};

export const isStoreConfigured = () => Boolean(getStoreConfig().mode);

export const isRedisMode = () => getStoreConfig().mode === "redis";

/**
 * One Upstash REST command. Only valid in Redis mode; callers check first.
 */
export async function redisCommand(args) {
  loadLocalEnv();

  const { url, token } = getStoreConfig();

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new StoreError("Не удалось связаться с хранилищем. Проверьте сеть и повторите попытку.");
  }

  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new StoreError(`Хранилище вернуло ответ не в формате JSON (HTTP ${response.status}).`);
  }

  if (!response.ok || data.error) {
    throw new StoreError(`Ошибка хранилища: ${data.error || `HTTP ${response.status}`}.`);
  }

  return data.result;
}

const parseRecord = (raw) => {
  if (!raw) return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
};

const readJsonFile = (file, fallback) => {
  if (!existsSync(file)) return fallback;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const writeJsonFile = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  renameSync(temp, file);
};

const readFileRecords = () => readJsonFile(APPLICATIONS_FILE, {});

const writeFileRecords = (records) => writeJsonFile(APPLICATIONS_FILE, records);

/* ── Shared local DB document (members, events, transactions, scores) ────── */

export const emptyDb = () => ({
  schema: 1,
  members: {},
  events: {},
  transactions: {},
  scores: {},
  reprimands: {}
});

export const readDbFile = () => {
  const parsed = readJsonFile(DB_FILE, null);
  if (!parsed) return emptyDb();
  return {
    ...emptyDb(),
    ...parsed,
    members: parsed.members && typeof parsed.members === "object" ? parsed.members : {},
    events: parsed.events && typeof parsed.events === "object" ? parsed.events : {},
    transactions: parsed.transactions && typeof parsed.transactions === "object" ? parsed.transactions : {},
    scores: parsed.scores && typeof parsed.scores === "object" ? parsed.scores : {},
    reprimands: parsed.reprimands && typeof parsed.reprimands === "object" ? parsed.reprimands : {}
  };
};

export const writeDbFile = (doc) => writeJsonFile(DB_FILE, doc);

/* ── Отзыв сессий: выход из панели гасит токен на сервере ──────────────── */

const SESSION_REVOCATIONS_KEY = "devgru:session-revocations";
const SESSIONS_FILE = resolve(DATA_DIR, "sessions.json");

const readRevocations = () => readJsonFile(SESSIONS_FILE, {});

/** Метка последнего выхода аккаунта (unix-секунды). 0 — ещё не выходил. */
export async function revokedSessionAt(userId) {
  if (!userId) return 0;

  if (isRedisMode()) {
    return Number(await redisCommand(["HGET", SESSION_REVOCATIONS_KEY, userId])) || 0;
  }

  return Number(readRevocations()[userId]) || 0;
}

/** Гасит все выданные раньше токены аккаунта: после выхода нужен новый вход. */
export async function revokeSession(userId, at) {
  if (!userId) return 0;

  const value = Math.max(Number(at) || 0, Math.floor(Date.now() / 1000));

  if (isRedisMode()) {
    await redisCommand(["HSET", SESSION_REVOCATIONS_KEY, userId, String(value)]);
  } else {
    const records = readRevocations();
    records[userId] = value;
    writeJsonFile(SESSIONS_FILE, records);
  }

  return value;
}

/* ── Applications (unchanged behaviour and key) ──────────────────────────── */

export async function saveApplication(record) {
  if (isRedisMode()) {
    await redisCommand(["HSET", APPLICATIONS_KEY, record.reference, JSON.stringify(record)]);
  } else {
    const records = readFileRecords();
    records[record.reference] = record;
    writeFileRecords(records);
  }

  return record;
}

export async function listApplications() {
  let records = [];

  if (isRedisMode()) {
    const flat = await redisCommand(["HGETALL", APPLICATIONS_KEY]);
    if (Array.isArray(flat)) {
      for (let index = 0; index < flat.length; index += 2) {
        const record = parseRecord(flat[index + 1]);
        if (record?.reference) records.push(record);
      }
    }
  } else {
    records = Object.values(readFileRecords()).filter((record) => record?.reference);
  }

  return records.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

export async function deleteApplication(reference) {
  if (isRedisMode()) {
    const removed = await redisCommand(["HDEL", APPLICATIONS_KEY, reference]);
    return Number(removed) > 0;
  }

  const records = readFileRecords();
  if (!records[reference]) return false;
  delete records[reference];
  writeFileRecords(records);
  return true;
}

export async function updateApplication(reference, patch) {
  let existing;

  if (isRedisMode()) {
    existing = parseRecord(await redisCommand(["HGET", APPLICATIONS_KEY, reference]));
  } else {
    existing = readFileRecords()[reference] || null;
  }

  if (!existing) {
    throw new StoreError(`Заявка с номером ${reference} не найдена.`);
  }

  const updated = { ...existing, ...patch, updatedAt: new Date().toISOString() };

  if (isRedisMode()) {
    await redisCommand(["HSET", APPLICATIONS_KEY, reference, JSON.stringify(updated)]);
  } else {
    const records = readFileRecords();
    records[reference] = updated;
    writeFileRecords(records);
  }

  return updated;
}

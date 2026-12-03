import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import emblemUrl from "./DEVGRU.webp";

const STATUSES = ["NEW", "REVIEWING", "ACCEPTED", "DECLINED"];

const STATUS_LABELS = {
  NEW: "НОВАЯ",
  REVIEWING: "НА РАССМОТРЕНИИ",
  ACCEPTED: "ПРИНЯТА",
  DECLINED: "ОТКЛОНЕНА"
};

const FILTERS = ["ALL", ...STATUSES];
const FILTER_LABELS = { ALL: "ВСЕ", ...STATUS_LABELS };

const AUTO_REFRESH_MS = 30_000;

// Сотрудники с доступом к панели: выговаривает и начисляет конкретный человек,
// а не безличная «ПАНЕЛЬ».
const PANEL_STAFF = [
  { id: "1301180638979817484", name: "Void" },
  { id: "1559200378657050660", name: "ZarMetik" },
  { id: "724886723082977290", name: "Shvartz" }
];

const formatStamp = (iso) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ru-RU", { dateStyle: "long", timeStyle: "short" });
  } catch {
    return iso;
  }
};

const formatDay = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("ru-RU");
};

const statusClass = (status) => `pill pill-${String(status || "new").toLowerCase()}`;

/**
 * Запросы к API панели. Авторизация — HttpOnly cookie сессии Discord,
 * поэтому пароль и токены в браузере не хранятся вовсе.
 */
const request = async (url, init) => {
  let response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers || {})
      }
    });
  } catch {
    throw new Error(
      "Сервер панели недоступен. Проверьте соединение: локально нужен `npm run dev`, на хостинге — рабочие API-функции."
    );
  }

  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    throw new Error("Сессия истекла. Обновите страницу и войдите через Discord заново.");
  }
  if (!response.ok || data?.ok === false) {
    const message =
      typeof data?.error === "string"
        ? data.error
        : data?.error
          ? JSON.stringify(data.error)
          : typeof data?.message === "string"
            ? data.message
            : data?.code
              ? `${data.code}${data?.message ? `: ${data.message}` : ""}`
              : `Панель ответила кодом HTTP ${response.status}.`;
    throw new Error(String(message));
  }
  return data;
};

const copyText = async (value) => {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); } catch { /* clipboard unavailable */ }
    area.remove();
  }
};

const csvCell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

const buildCsv = (applications) => {
  const header = [
    "НОМЕР", "ПОДАНО", "СТАТУС", "ПРОФИЛЬ ROBLOX", "НИК В DISCORD", "ВОЗРАСТ / ИМЯ (OOC)",
    "ЧАСОВОЙ ПОЯС", "ОТКУДА УЗНАЛИ", "ДОСТУПНОСТЬ", "ОПЫТ В МИЛСИМ ФРАКЦИЯХ",
    "ИМЯ И ФАМИЛИЯ (IC)", "ВОЗРАСТ (IC)", "ЗДОРОВЬЕ", "СТРЕЛЬБА", "БИОГРАФИЯ",
    "МАРШРУТ", "РОЛЬ", "ЛС"
  ];

  const rows = applications.map((entry) => [
    entry.reference,
    formatStamp(entry.at),
    STATUS_LABELS[entry.status] || STATUS_LABELS.NEW,
    entry.roblox,
    entry.discord,
    entry.ooc,
    entry.timezone,
    entry.source,
    entry.availability,
    entry.milsim,
    entry.fullName,
    entry.charAge,
    entry.health,
    entry.shooting,
    entry.bio,
    entry.route === "BOT" ? "РЕЛЕЙ БОТА" : "ВЕБХУК КАНАЛА",
    entry.roleGrant?.message || "",
    entry.dm?.message || ""
  ]);

  // BOM + `;` so Excel opens Russian text in the right encoding and columns.
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n")}`;
};

const CopyButton = ({ value, label = "КОПИРОВАТЬ", copied, onCopy, ariaLabel }) => (
  <button
    type="button"
    className={copied ? "copy copy-on" : "copy"}
    onClick={() => onCopy(value)}
    aria-label={ariaLabel}
  >
    {copied ? "СКОПИРОВАНО" : label}
  </button>
);

/* ── Сводка ──────────────────────────────────────────────────────────────── */

function SummaryTab({ onOpenTab }) {
  const [summary, setSummary] = useState(null);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [health, setHealth] = useState(null);

  const load = useCallback(async () => {
    setState("loading");
    setError("");
    setNotice("");

    try {
      const [data, healthData] = await Promise.all([
        request("/api/admin/summary"),
        request("/api/admin/health").catch(() => null)
      ]);
      setSummary(data.summary || null);
      setHealth(healthData?.health || null);
      setState("ready");
    } catch (loadError) {
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const publish = async () => {
    setSending(true);
    setError("");
    setNotice("");

    try {
      const data = await request("/api/admin/summary", {
        method: "POST",
        body: JSON.stringify({})
      });
      if (data.summary) setSummary(data.summary);
      setNotice(data.message || "Сводка отправлена в Discord.");
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setSending(false);
    }
  };

  const applications = summary?.applications;
  const reprimands = summary?.reprimands;
  const upcoming = summary?.events?.upcoming || [];
  const top = summary?.points?.top || [];
  const expiring = reprimands?.expiring || [];

  return (
    <>
      <section className="controls">
        <span className="mono muted">
          {summary?.at ? `СВОДКА НА ${formatStamp(summary.at)}` : "ДАННЫЕ ЕЩЁ НЕ ЗАГРУЖЕНЫ"}
        </span>
        <div className="controls-end">
          <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
            {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={publish}
            disabled={sending || state !== "ready"}
          >
            {sending ? "ОТПРАВКА" : "СВОДКА В DISCORD"}
          </button>
        </div>
      </section>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}
      {notice ? <p className="alert alert-ok" role="status">{String(notice)}</p> : null}

      {health ? (
        <section className="health">
          <div className="health-head">
            <span className="mono label">СОСТОЯНИЕ СИСТЕМЫ</span>
            <span className="mono muted">NODE {health.node}</span>
          </div>
          <div className="health-grid">
            {[
              {
                key: "storage",
                label: "ХРАНИЛИЩЕ",
                value:
                  health.storage === "redis"
                    ? "REDIS"
                    : health.storage === "file"
                      ? "ЛОКАЛЬНЫЕ ФАЙЛЫ"
                      : "НЕ НАСТРОЕНО",
                ok: health.storage !== "none"
              },
              {
                key: "discord",
                label: "DISCORD БОТ",
                value: health.discordBot ? "ПОДКЛЮЧЁН" : "НЕТ ТОКЕНА",
                ok: health.discordBot
              },
              {
                key: "guild",
                label: "СЕРВЕР",
                value: health.guild ? "УКАЗАН" : "НЕ УКАЗАН",
                ok: health.guild
              },
              {
                key: "oauth",
                label: "ВХОД",
                value: health.auth?.oauth ? "OAUTH2" : "НЕ НАСТРОЕН",
                ok: Boolean(health.auth?.oauth)
              },
              {
                key: "access",
                label: "ДОПУСК",
                value: health.auth?.allowIds
                  ? `${health.auth.allowIds} ID`
                  : health.auth?.role
                    ? "ПО РОЛИ"
                    : "СТАРТОВЫЙ",
                ok: Boolean(health.auth?.allowIds || health.auth?.role)
              },
              {
                key: "env",
                label: "СРЕДА",
                value: health.serverless ? "VERCEL" : "ЛОКАЛЬНО",
                ok: true
              }
            ].map((item) => (
              <div className={item.ok ? "health-item" : "health-item health-item-off"} key={item.key}>
                <span className="health-dot" aria-hidden="true" />
                <div>
                  <span className="health-label mono">{item.label}</span>
                  <strong>{item.value}</strong>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {state === "ready" && !summary ? (
        <p className="empty">Сводка пуста. Добавьте заявки или ивенты — цифры появятся здесь.</p>
      ) : null}

      {summary ? (
        <>
          <section className="stats">
            <div className="stat"><span className="mono label">НОВЫЕ ЗАЯВКИ</span><strong>{applications?.NEW ?? 0}</strong></div>
            <div className="stat"><span className="mono label">ЗА 7 ДНЕЙ</span><strong>{applications?.last7d ?? 0}</strong></div>
            <div className="stat"><span className="mono label">УЧАСТНИКИ</span><strong>{summary.members?.total ?? 0}</strong></div>
            <div className="stat"><span className="mono label">ВЫГОВОРЫ</span><strong>{reprimands?.active ?? 0}</strong></div>
            <div className="stat"><span className="mono label">СУММА БАЛЛОВ</span><strong>{summary.points?.total ?? 0}</strong></div>
          </section>

          <div className="summary-grid">
            <article className="summary-block">
              <header>
                <span className="mono label">ПОСЛЕДНИЕ ЗАЯВКИ</span>
                <button type="button" className="chip" onClick={() => onOpenTab("applications")}>ВСЕ</button>
              </header>
              <ul className="summary-list">
                {(applications?.latest || []).length ? (
                  applications.latest.map((entry) => (
                    <li className="summary-item" key={entry.reference}>
                      <div>
                        <span className="mono ref">{entry.reference}</span>
                        <span className="summary-meta">
                          {entry.discord || "—"} · {formatStamp(entry.at)}
                        </span>
                      </div>
                      <span className={statusClass(entry.status)}>
                        {STATUS_LABELS[entry.status] || STATUS_LABELS.NEW}
                      </span>
                    </li>
                  ))
                ) : (
                  <li className="summary-empty">Заявок пока нет.</li>
                )}
              </ul>
            </article>

            <article className="summary-block">
              <header>
                <span className="mono label">БЛИЖАЙШИЕ ИВЕНТЫ</span>
                <button type="button" className="chip" onClick={() => onOpenTab("announcements")}>К ИВЕНТАМ</button>
              </header>
              <ul className="summary-list">
                {upcoming.length ? (
                  upcoming.map((event) => (
                    <li className="summary-item" key={event.id}>
                      <div>
                        <strong className="summary-title">{event.name}</strong>
                        <span className="summary-meta">
                          {formatDay(event.date)}{event.time ? ` · ${event.time}` : ""} · {event.points} баллов
                        </span>
                      </div>
                      <span className="mono muted">{event.type}</span>
                    </li>
                  ))
                ) : (
                  <li className="summary-empty">Ближайших ивентов нет.</li>
                )}
              </ul>
            </article>

            <article className="summary-block">
              <header>
                <span className="mono label">ТОП ПО БАЛЛАМ</span>
                <button type="button" className="chip" onClick={() => onOpenTab("points")}>К БАЛЛАМ</button>
              </header>
              <ul className="summary-list">
                {top.length ? (
                  top.map((entry) => (
                    <li className="summary-item" key={entry.memberId}>
                      <div>
                        <strong className="summary-title">{entry.rank}. {entry.name}</strong>
                        <span className="summary-meta">{entry.points} баллов</span>
                      </div>
                    </li>
                  ))
                ) : (
                  <li className="summary-empty">Баллов пока нет.</li>
                )}
              </ul>
            </article>

            <article className="summary-block">
              <header>
                <span className="mono label">ИСТЕКАЮТ В 14 ДНЕЙ</span>
                <button type="button" className="chip" onClick={() => onOpenTab("reprimands")}>К ВЫГОВОРАМ</button>
              </header>
              <ul className="summary-list">
                {expiring.length ? (
                  expiring.map((record) => (
                    <li className="summary-item" key={record.id}>
                      <div>
                        <strong className="summary-title">{record.memberName || record.memberId}</strong>
                        <span className="summary-meta">до {formatStamp(record.expiresAt)}</span>
                      </div>
                      <span className="mono muted">{record.levelLabel}</span>
                    </li>
                  ))
                ) : (
                  <li className="summary-empty">Скоро истекающих выговоров нет.</li>
                )}
              </ul>
            </article>
          </div>
        </>
      ) : null}
    </>
  );
}

/* ── Заявки ──────────────────────────────────────────────────────────────── */

function Application({ application, onStatus, onDelete, onCopy, copiedKey, busy, deleting }) {
  const { reference, at, status, route, roleGrant, dm, roblox, discord, ooc, timezone, source, availability, milsim, fullName, charAge, health, shooting, bio } = application;
  const [confirmDelete, setConfirmDelete] = useState(false);

  const copyKey = (field) => `${reference}:${field}`;

  const handleDeleteClick = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    onDelete(reference);
  };

  return (
    <article className="card">
      <header className="card-head">
        <div>
          <span className="mono ref">{reference}</span>
          <CopyButton
            value={reference}
            copied={copiedKey === copyKey("ref")}
            onCopy={(value) => onCopy(value, copyKey("ref"))}
            ariaLabel={`Скопировать номер ${reference}`}
          />
          <span className={statusClass(status)}>{STATUS_LABELS[status] || STATUS_LABELS.NEW}</span>
        </div>
        <span className="mono muted">{formatStamp(at)}</span>
      </header>

      <div className="card-grid">
        <div><span className="mono label">ROBLOX</span><p>{roblox || "—"}</p></div>
        <div>
          <span className="mono label">DISCORD</span>
          <p>
            {typeof discord === "string" ? (discord || "—") : discord ? String(discord) : "—"}
            {discord ? (
              <CopyButton
                value={discord}
                label="КОПИРОВАТЬ"
                copied={copiedKey === copyKey("discord")}
                onCopy={(value) => onCopy(value, copyKey("discord"))}
                ariaLabel={`Скопировать Discord ${discord}`}
              />
            ) : null}
          </p>
        </div>
        <div><span className="mono label">ВОЗРАСТ / ИМЯ</span><p>{ooc || "—"}</p></div>
        <div><span className="mono label">ПОЯС</span><p>{timezone || "—"}</p></div>
        <div><span className="mono label">ОТКУДА УЗНАЛИ</span><p>{source || "—"}</p></div>
      </div>

      <div className="block">
        <span className="mono label">ДОСТУПНОСТЬ (OOC)</span>
        <p>{availability || "—"}</p>
      </div>
      <div className="block">
        <span className="mono label">ОПЫТ В МИЛСИМ ФРАКЦИЯХ</span>
        <p>{milsim || "—"}</p>
      </div>

      <div className="card-grid">
        <div><span className="mono label">ИМЯ И ФАМИЛИЯ</span><p>{fullName || "—"}</p></div>
        <div><span className="mono label">ВОЗРАСТ</span><p>{charAge || "—"}</p></div>
        <div><span className="mono label">ЗДОРОВЬЕ</span><p>{health || "—"}</p></div>
        <div><span className="mono label">СТРЕЛЬБА</span><p>{shooting || "—"}</p></div>
      </div>
      <div className="block">
        <span className="mono label">БИОГРАФИЯ</span>
        <p>{bio || "—"}</p>
      </div>

      {roleGrant ? (
        <div className={roleGrant.status === "granted" ? "grant grant-ok" : "grant grant-fail"}>
          <span className="mono label">РОЛЬ В DISCORD</span>
          <p>{String(roleGrant.message ?? "")}</p>
        </div>
      ) : null}

      {dm ? (
        <div className={dm.status === "sent" ? "grant grant-ok" : "grant grant-fail"}>
          <span className="mono label">УВЕДОМЛЕНИЕ В ЛС</span>
          <p>{String(dm.message ?? "")}</p>
        </div>
      ) : null}

      <footer className="card-foot">
        <span className="mono muted">МАРШРУТ · {route === "BOT" ? "РЕЛЕЙ БОТА" : "ВЕБХУК КАНАЛА"}</span>
        <div className="actions">
          {STATUSES.map((option) => {
            const isCurrent = option === status;
            const retryGrant = option === "ACCEPTED" && status === "ACCEPTED";

            return (
              <button
                key={option}
                type="button"
                className={isCurrent ? "chip chip-on" : "chip"}
                disabled={busy === reference || (isCurrent && !retryGrant)}
                onClick={() => onStatus(reference, option)}
              >
                {retryGrant ? "ВЫДАТЬ РОЛЬ" : STATUS_LABELS[option]}
              </button>
            );
          })}
          <button
            type="button"
            className="chip chip-danger chip-trash"
            disabled={deleting === reference}
            onClick={handleDeleteClick}
            aria-label={confirmDelete ? "Подтвердить удаление заявки" : "Удалить заявку"}
            title="Удалить заявку из базы без возможности восстановления"
          >
            <Trash2 aria-hidden="true" />
            {deleting === reference ? "УДАЛЯЕМ" : confirmDelete ? "ТОЧНО?" : null}
          </button>
        </div>
      </footer>
    </article>
  );
}

function ApplicationsTab() {
  const [applications, setApplications] = useState([]);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [order, setOrder] = useState("new");
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState("");
  const [deleting, setDeleting] = useState("");
  const [refreshedAt, setRefreshedAt] = useState("");
  const [copied, setCopied] = useState("");
  const copyTimer = useRef(0);

  const load = useCallback(async (options) => {
    const silent = options?.silent === true;

    if (!silent) {
      setState("loading");
      setError("");
    }

    try {
      const data = await request("/api/admin/applications");
      setApplications(Array.isArray(data.applications) ? data.applications : []);
      setState("ready");
      setRefreshedAt(new Date().toISOString());
    } catch (loadError) {
      // A silent poll must not wipe the list the staff member is reading.
      if (silent) return;
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!auto) return undefined;
    const id = window.setInterval(() => load({ silent: true }), AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [auto, load]);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const copyValue = (value, key) => {
    copyText(value);
    setCopied(key);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(""), 1600);
  };

  const updateStatus = async (reference, status) => {
    setBusy(reference);
    setError("");

    try {
      const data = await request(`/api/admin/applications/${encodeURIComponent(reference)}`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });

      setApplications((current) =>
        current.map((entry) => (entry.reference === reference ? { ...entry, ...data.application } : entry))
      );
    } catch (updateError) {
      setError(updateError.message);
    } finally {
      setBusy("");
    }
  };

  const deleteApplication = async (reference) => {
    setDeleting(reference);
    setError("");

    try {
      await request(`/api/admin/applications/${encodeURIComponent(reference)}`, {
        method: "DELETE"
      });

      setApplications((current) => current.filter((entry) => entry.reference !== reference));
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setDeleting("");
    }
  };

  const counts = useMemo(() => {
    const base = Object.fromEntries(STATUSES.map((status) => [status, 0]));
    applications.forEach((entry) => {
      const status = STATUSES.includes(entry.status) ? entry.status : "NEW";
      base[status] += 1;
    });
    return base;
  }, [applications]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = applications.filter((entry) => {
      const status = STATUSES.includes(entry.status) ? entry.status : "NEW";
      if (filter !== "ALL" && status !== filter) return false;
      if (!needle) return true;
      return [entry.reference, entry.roblox, entry.discord, entry.ooc, entry.fullName]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });

    return [...filtered].sort((a, b) => {
      const left = String(a.at || "");
      const right = String(b.at || "");
      return order === "new" ? right.localeCompare(left) : left.localeCompare(right);
    });
  }, [applications, filter, query, order]);

  const exportCsv = () => {
    if (!visible.length) return;

    const blob = new Blob([buildCsv(visible)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `zayavki-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <section className="stats">
        <div className="stat"><span className="mono label">ВСЕГО</span><strong>{applications.length}</strong></div>
        {STATUSES.map((status) => (
          <div className="stat" key={status}><span className="mono label">{STATUS_LABELS[status]}</span><strong>{counts[status]}</strong></div>
        ))}
      </section>

      <section className="controls">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по номеру, Roblox, Discord или позывному"
          aria-label="Поиск заявок"
        />
        <div className="filters">
          {FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              className={filter === option ? "chip chip-on" : "chip"}
              onClick={() => setFilter(option)}
            >
              {FILTER_LABELS[option]}
            </button>
          ))}
        </div>
        <div className="controls-end">
          <select value={order} onChange={(event) => setOrder(event.target.value)} aria-label="Порядок сортировки">
            <option value="new">СНАЧАЛА НОВЫЕ</option>
            <option value="old">СНАЧАЛА СТАРЫЕ</option>
          </select>
          <button type="button" className="btn" onClick={exportCsv} disabled={!visible.length}>
            ЭКСПОРТ CSV · {visible.length}
          </button>
        </div>
      </section>

      <div className="controls">
        <span className="mono muted">{refreshedAt ? `СИНХР. ${formatStamp(refreshedAt)}` : "НЕТ ДАННЫХ"}</span>
        <div className="controls-end">
          <button
            type="button"
            className={auto ? "chip chip-on" : "chip"}
            onClick={() => setAuto((value) => !value)}
            aria-pressed={auto}
            title={`Автообновление каждые ${AUTO_REFRESH_MS / 1000} секунд`}
          >
            АВТО 30С · {auto ? "ВКЛ" : "ВЫКЛ"}
          </button>
          <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
            {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
          </button>
        </div>
      </div>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}

      {state === "ready" && visible.length === 0 ? (
        <p className="empty">
          {applications.length === 0
            ? "Заявок пока нет. Отправьте одну через портал и нажмите «ОБНОВИТЬ»."
            : "По этому запросу или фильтру ничего не найдено."}
        </p>
      ) : null}

      <div className="list">
        {visible.map((application) => (
          <Application
            key={application.reference}
            application={application}
            onStatus={updateStatus}
            onDelete={deleteApplication}
            onCopy={copyValue}
            copiedKey={copied}
            busy={busy}
            deleting={deleting}
          />
        ))}
      </div>

      <footer className="footnote">
        Доступ к API закрыт сессией Discord: каждый запрос проверяется на сервере,
        пароля и токенов в браузере нет. Заявки хранятся в Redis (Upstash) или,
        если он не настроен локально, в файле data/applications.json.
        Экспорт CSV выгружает текущий отфильтрованный список. Кнопка «УДАЛИТЬ» безвозвратно
        удаляет заявку из базы — подтверждение вторым кликом.
      </footer>
    </>
  );
}

/* ── Участники ───────────────────────────────────────────────────────────── */

const memberSearchText = (member) =>
  [member.displayName, member.username, member.globalName, member.nick, member.id]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

function MembersTab({ roster, state, error, onReload, onPatchMember, initialSelectedId, onOpenReprimands }) {
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailState, setDetailState] = useState("idle");
  const [detailError, setDetailError] = useState("");
  const [busy, setBusy] = useState("");
  const [flash, setFlash] = useState("");
  const [actionError, setActionError] = useState("");
  const [roleId, setRoleId] = useState("");
  const [delta, setDelta] = useState("10");
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [pointsAuthor, setPointsAuthor] = useState(PANEL_STAFF[0].name);
  const [copied, setCopied] = useState("");
  const [confirmTransaction, setConfirmTransaction] = useState("");
  const copyTimer = useRef(0);

  const members = roster?.members || [];
  const roles = roster?.roles || [];

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  useEffect(() => {
    if (roleId) return;
    const first = roles.find((role) => role.assignable);
    if (first) setRoleId(first.id);
  }, [roles, roleId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return members.filter((member) => {
      if (needle && !memberSearchText(member).includes(needle)) return false;
      if (roleFilter && !(member.roles || []).some((role) => role.id === roleFilter)) return false;
      return true;
    });
  }, [members, query, roleFilter]);

  const openMember = async (memberId) => {
    setSelectedId(memberId);
    setDetailState("loading");
    setDetail(null);
    setDetailError("");
    setFlash("");
    setActionError("");

    try {
      const data = await request(`/api/admin/members/${encodeURIComponent(memberId)}`);
      setDetail(data);
      setDetailState("ready");
      if (data.warning) setDetailError(data.warning);
    } catch (loadError) {
      setDetailError(loadError.message);
      setDetailState("error");
    }
  };

  const copyValue = (value) => {
    copyText(value);
    setCopied(value);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(""), 1600);
  };

  // Переход из вкладки «ВЫГОВОРЫ»: сразу открываем нужную карточку.
  useEffect(() => {
    if (!initialSelectedId) return;
    openMember(initialSelectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSelectedId]);

  const applyMemberAction = async (payload, successMessage) => {
    if (!selectedId) return;
    setBusy(payload.action);
    setActionError("");
    setFlash("");

    try {
      const data = await request(`/api/admin/members/${encodeURIComponent(selectedId)}`, {
        method: "POST",
        body: JSON.stringify({ ...payload, action: payload.action })
      });

      if (data.member) {
        setDetail((current) => (current ? { ...current, member: { ...current.member, ...data.member } } : current));
        onPatchMember(selectedId, {
          roles: data.member.roles || [],
          displayName: data.member.displayName,
          nick: data.member.nick
        });
      }
      setFlash(data.message || successMessage);
    } catch (actionFailure) {
      setActionError(actionFailure.message);
    } finally {
      setBusy("");
    }
  };

  const removeTransaction = async (transaction) => {
    if (confirmTransaction !== transaction.id) {
      setConfirmTransaction(transaction.id);
      return;
    }

    setConfirmTransaction("");
    setBusy(`txn:${transaction.id}`);
    setActionError("");
    setFlash("");

    try {
      const data = await request(`/api/admin/points?id=${encodeURIComponent(transaction.id)}`, {
        method: "DELETE"
      });
      await openMember(selectedId);
      setFlash(data.message || "Запись удалена.");
      onReload?.();
    } catch (deleteError) {
      setActionError(deleteError.message);
    } finally {
      setBusy("");
    }
  };

  const awardPoints = async () => {
    if (!selectedId) return;
    const amount = Number(delta);
    if (!Number.isInteger(amount) || amount === 0) {
      setActionError("Баллы должны быть целым числом и не равны нулю.");
      return;
    }
    if (!reason.trim()) {
      setActionError("Укажите, за что начисляются баллы.");
      return;
    }

    setBusy("points");
    setActionError("");
    setFlash("");

    try {
      const data = await request("/api/admin/points", {
        method: "POST",
        body: JSON.stringify({
          action: "adjust",
          memberIds: [selectedId],
          delta: amount,
          reason: reason.trim(),
          comment: comment.trim(),
          author: pointsAuthor,
          names: { [selectedId]: detail?.member?.displayName || selectedId }
        })
      });

      const total = Number(detail?.member?.points || 0) + amount;
      setReason("");
      setComment("");
      await openMember(selectedId);
      setFlash(data.message || "Баллы начислены.");
      onPatchMember(selectedId, { points: total });
    } catch (awardFailure) {
      setActionError(awardFailure.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <div className="section-head">
        <div>
          <span className="mono label">ЛИЧНЫЙ СОСТАВ СЕРВЕРА</span>
          <p className="mono muted">
            {state === "loading"
              ? "ЗАГРУЖАЕМ УЧАСТНИКОВ ИЗ DISCORD…"
              : `УЧАСТНИКОВ: ${members.length} · С БАЛЛАМИ: ${members.filter((member) => member.points).length}`}
          </p>
        </div>
        <div className="controls-end">
          {roster?.roleGrantEnabled === false ? (
            <span className="notice">Роль бота ниже управляемых ролей — выдача недоступна.</span>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={onReload} disabled={state === "loading"}>
            {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
          </button>
        </div>
      </div>

      {roster?.warning ? <p className="notice">{String(roster.warning)}</p> : null}
      {error ? <p className="alert" role="alert">{String(error)}</p> : null}

      <div className="controls">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по Discord-имени, нику или ID"
          aria-label="Поиск участника"
        />
        <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)} aria-label="Фильтр по роли">
          <option value="">ВСЕ РОЛИ</option>
          {roles.map((role) => (
            <option key={role.id} value={role.id}>{role.name}</option>
          ))}
        </select>
        <span className="mono muted">НАЙДЕНО: {filtered.length}</span>
      </div>

      <div className="split">
        <div className="member-list">
          {state === "loading" ? <p className="empty">Читаем список участников. Первый запрос может занять до 40 секунд.</p> : null}
          {state === "ready" && !filtered.length ? <p className="empty">Никого не нашли по этому запросу.</p> : null}

          {filtered.map((member) => (
            <button
              key={member.id}
              type="button"
              className={`member-row${member.id === selectedId ? " element-on" : ""}`}
              onClick={() => openMember(member.id)}
            >
              <span className="member-main">
                <strong>{member.displayName || member.username || member.id}</strong>
                <span className="mono muted">
                  {member.username ? `@${member.username}` : member.id}
                  {member.inGuild === false ? " · НЕ НА СЕРВЕРЕ" : ""}
                </span>
              </span>
              <span className="member-side">
                <span className="member-points">{member.points || 0}</span>
                <span className="mono muted">{member.roles?.length || 0} ролей</span>
                {member.activeReprimands ? (
                  <span className="mono danger-text">ВЫГОВОРОВ: {member.activeReprimands}</span>
                ) : null}
              </span>
            </button>
          ))}
        </div>

        <div className="detail">
          {!selectedId ? (
            <p className="empty">Выберите участника слева, чтобы выдать роль или начислить баллы.</p>
          ) : null}

          {selectedId && detailState === "loading" ? <p className="empty">Загружаем карточку участника…</p> : null}
          {detailError ? <p className="notice">{String(detailError)}</p> : null}

          {detail?.member ? (
            <>
              <div className="detail-head">
                <div>
                  <span className="mono label">УЧАСТНИК</span>
                  <h2>{detail.member.displayName || detail.member.username || detail.member.id}</h2>
                  <p className="mono muted">
                    @{detail.member.username || "—"} · ID {detail.member.id}
                    <CopyButton
                      value={detail.member.id}
                      label="ID"
                      copied={copied === detail.member.id}
                      onCopy={copyValue}
                      ariaLabel="Скопировать Discord ID"
                    />
                  </p>
                </div>
                <div className="badges">
                  <span className={detail.member.inGuild ? "pill pill-accepted" : "pill pill-declined"}>
                    {detail.member.inGuild ? "НА СЕРВЕРЕ" : "НЕ НА СЕРВЕРЕ"}
                  </span>
                  {detail.member.banned ? <span className="pill pill-declined">ЗАБАНЕН</span> : null}
                  {detail.member.activeReprimands ? (
                    <span className="pill pill-declined">ВЫГОВОРОВ: {detail.member.activeReprimands}</span>
                  ) : null}
                </div>
              </div>

              <div className="stat-line">
                <div className="stat"><span className="mono label">БАЛЛЫ</span><strong>{detail.member.points || 0}</strong></div>
                <div className="stat"><span className="mono label">РОЛЕЙ</span><strong>{detail.member.roles?.length || 0}</strong></div>
                <div className="stat"><span className="mono label">ОПЕРАЦИЙ</span><strong>{detail.transactions?.length || 0}</strong></div>
              </div>

              <div className="block">
                <span className="mono label">РОЛИ</span>
                <div className="role-list">
                  {(detail.member.roles || []).length ? (
                    detail.member.roles.map((role) => (
                      <span className="role-chip" key={role.id}>
                        {role.name || role.id}
                        <button
                          type="button"
                          title="Снять роль"
                          disabled={busy === "role-remove"}
                          onClick={() => applyMemberAction({ action: "role-remove", roleId: role.id })}
                        >
                          ×
                        </button>
                      </span>
                    ))
                  ) : (
                    <span className="mono muted">РОЛЕЙ НЕТ</span>
                  )}
                </div>
              </div>

              <div className="block">
                <span className="mono label">ВЫГОВОРЫ</span>
                {(detail.reprimands || []).length ? (
                  <ul className="reprimand-mini">
                    {detail.reprimands.map((record) => (
                      <li key={record.id}>
                        <span className={reprimandPillClass(record)}>{reprimandStateLabel(record)}</span>
                        <span className="reprimand-mini-text">
                          <strong>{reprimandLevel(record)}</strong>
                          <span>{record.reason}</span>
                          <span className="mono muted">
                            {record.id} · {formatStamp(record.at)} ·{" "}
                            {record.expiresAt ? `до ${formatDay(record.expiresAt)}` : "бессрочно"}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="mono muted">ВЫГОВОРОВ НЕТ</span>
                )}
                <div className="inline-form">
                  <button
                    type="button"
                    className="chip chip-warn"
                    onClick={() => onOpenReprimands?.(detail.member.id)}
                  >
                    ВЫДАТЬ ВЫГОВОР
                  </button>
                </div>
              </div>

              <div className="inline-form">
                <select value={roleId} onChange={(event) => setRoleId(event.target.value)} aria-label="Роль для выдачи">
                  {roles.map((role) => (
                    <option key={role.id} value={role.id} disabled={!role.assignable}>
                      {role.name}{role.assignable ? "" : " — недоступна боту"}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!roleId || busy === "role-add" || !roster?.roleGrantEnabled}
                  onClick={() => applyMemberAction({ action: "role-add", roleId })}
                >
                  {busy === "role-add" ? "ВЫДАЁМ" : "ВЫДАТЬ РОЛЬ"}
                </button>
              </div>

              <div className="block">
                <span className="mono label">НАЧИСЛИТЬ БАЛЛЫ ЗА ДЕЛО</span>
                <div className="inline-form">
                  <input
                    type="number"
                    value={delta}
                    onChange={(event) => setDelta(event.target.value)}
                    step="1"
                    aria-label="Количество баллов"
                    style={{ width: "110px" }}
                  />
                  <input
                    type="text"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder="За что: тренировка, отчёт, помощь"
                    aria-label="Причина начисления"
                    style={{ flex: "1 1 200px" }}
                  />
                  <button type="button" className="btn btn-sm" disabled={busy === "points"} onClick={awardPoints}>
                    {busy === "points" ? "НАЧИСЛЯЕМ" : "НАЧИСЛИТЬ"}
                  </button>
                </div>
                <div className="inline-form">
                  <select
                    value={pointsAuthor}
                    onChange={(event) => setPointsAuthor(event.target.value)}
                    aria-label="Кто начислил баллы"
                  >
                    {PANEL_STAFF.map((staff) => (
                      <option key={staff.id} value={staff.name}>{staff.name}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                    placeholder="Комментарий (необязательно)"
                    aria-label="Комментарий"
                    style={{ flex: "1 1 220px" }}
                  />
                </div>
                <p className="mono muted">Отрицательное число спишет баллы. Причина обязательна.</p>
              </div>

              {actionError ? <p className="alert" role="alert">{actionError}</p> : null}
              {flash ? <p className="alert alert-ok">{flash}</p> : null}

              <div className="history">
                <span className="mono label">ИСТОРИЯ БАЛЛОВ</span>
                {(detail.transactions || []).length ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr><th>ДАТА</th><th>БАЛЛЫ</th><th>ПРИЧИНА</th><th>АВТОР</th><th /></tr>
                      </thead>
                      <tbody>
                        {detail.transactions.map((transaction) => (
                          <tr key={transaction.id}>
                            <td>{formatStamp(transaction.at)}</td>
                            <td className={transaction.delta > 0 ? "delta-plus" : "delta-minus"}>
                              {transaction.delta > 0 ? "+" : ""}{transaction.delta}
                            </td>
                            <td>
                              {transaction.reason}
                              {transaction.comment ? <span className="cell-note">{transaction.comment}</span> : null}
                            </td>
                            <td>{transaction.author}</td>
                            <td>
                              <button
                                type="button"
                                className="chip chip-danger chip-trash"
                                onClick={() => removeTransaction(transaction)}
                                disabled={busy === `txn:${transaction.id}`}
                              >
                                <Trash2 size={13} />
                                {busy === `txn:${transaction.id}`
                                  ? "УДАЛЯЕМ"
                                  : confirmTransaction === transaction.id
                                    ? "ТОЧНО?"
                                    : ""}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="empty">Пока без начислений.</p>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>

    </>
  );
}

/* ── Баллы и ивенты ──────────────────────────────────────────────────────── */

function PointsTab({ roster, rosterState, onReloadRoster }) {
  const [board, setBoard] = useState(null);
  const [events, setEvents] = useState(null);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");
  const [busy, setBusy] = useState("");
  const [selected, setSelected] = useState([]);
  const [pickerQuery, setPickerQuery] = useState("");
  const [mode, setMode] = useState("manual");
  const [delta, setDelta] = useState("10");
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [eventId, setEventId] = useState("");
  const [pointsAuthor, setPointsAuthor] = useState(PANEL_STAFF[0].name);
  const [confirmDelete, setConfirmDelete] = useState("");

  const members = roster?.members || [];
  const nameById = useMemo(
    () => Object.fromEntries(members.map((member) => [member.id, member.displayName || member.username || member.id])),
    [members]
  );

  const load = useCallback(async () => {
    setState("loading");
    setError("");
    try {
      const [pointsData, eventsData] = await Promise.all([
        request("/api/admin/points"),
        request("/api/admin/events")
      ]);
      setBoard(pointsData);
      setEvents(eventsData);
      setState("ready");
    } catch (loadError) {
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const pickerMembers = useMemo(() => {
    const needle = pickerQuery.trim().toLowerCase();
    if (!needle) return members.slice(0, 300);
    return members.filter((member) => memberSearchText(member).includes(needle)).slice(0, 300);
  }, [members, pickerQuery]);

  const toggle = (memberId) => {
    setSelected((current) =>
      current.includes(memberId) ? current.filter((id) => id !== memberId) : [...current, memberId]
    );
  };

  const selectedInView = pickerMembers.filter((member) => selected.includes(member.id));

  const toggleAll = () => {
    if (selectedInView.length === pickerMembers.length) {
      setSelected((current) => current.filter((id) => !pickerMembers.some((member) => member.id === id)));
    } else {
      setSelected((current) => [...new Set([...current, ...pickerMembers.map((member) => member.id)])]);
    }
  };

  const names = () => Object.fromEntries(selected.map((id) => [id, nameById[id] || id]));

  const award = async () => {
    if (!selected.length) {
      setError("Выберите хотя бы одного участника.");
      return;
    }

    setBusy("award");
    setError("");
    setFlash("");

    try {
      let body;

      if (mode === "event") {
        if (!eventId) {
          throw new Error("Выберите ивент.");
        }
        body = { action: "award", memberIds: selected, eventId, comment: comment.trim(), author: pointsAuthor, names: names() };
      } else {
        const amount = Number(delta);
        if (!Number.isInteger(amount) || amount === 0) {
          throw new Error("Баллы должны быть целым числом и не равны нулю.");
        }
        if (!reason.trim()) {
          throw new Error("Укажите причину начисления.");
        }
        body = {
          action: "adjust",
          memberIds: selected,
          delta: amount,
          reason: reason.trim(),
          comment: comment.trim(),
          author: pointsAuthor,
          names: names()
        };
      }

      const data = await request("/api/admin/points", { method: "POST", body: JSON.stringify(body) });
      setFlash(data.message || "Баллы начислены.");
      setSelected([]);
      setComment("");
      await load();
      onReloadRoster();
    } catch (awardError) {
      setError(awardError.message);
    } finally {
      setBusy("");
    }
  };

  const removeTransaction = async (transaction) => {
    if (confirmDelete !== transaction.id) {
      setConfirmDelete(transaction.id);
      return;
    }

    setConfirmDelete("");
    setBusy(`txn:${transaction.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/points?id=${encodeURIComponent(transaction.id)}`, {
        method: "DELETE"
      });
      setFlash(payload.message || "Запись удалена.");
      await load();
      onReloadRoster();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setBusy("");
    }
  };

  const removeEvent = async (event) => {
    if (confirmDelete !== event.id) {
      setConfirmDelete(event.id);
      return;
    }

    setConfirmDelete("");
    setBusy(`event:${event.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/events/${encodeURIComponent(event.id)}`, {
        method: "DELETE"
      });
      setFlash(payload.message || "Ивент удалён.");
      await load();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <div className="section-head">
        <div>
          <span className="mono label">БАЛЛОВАЯ СИСТЕМА</span>
          <p className="mono muted">НАЧИСЛЕНИЯ ЗА ДЕЛА И АКТИВНОСТЬ НА ИВЕНТАХ</p>
        </div>
        <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
          {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
        </button>
      </div>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}
      {flash ? <p className="alert alert-ok">{flash}</p> : null}

      {rosterState === "loading" || rosterState === "idle" ? (
        <p className="notice">Список участников загружается из Discord — первый запрос может занять до 40 секунд.</p>
      ) : null}

      <div className="points-grid">
        <div className="card">
          <span className="mono label">1 · КОМУ НАЧИСЛЯЕМ</span>
          <div className="picker">
            <input
              type="search"
              value={pickerQuery}
              onChange={(event) => setPickerQuery(event.target.value)}
              placeholder="Поиск по Discord-имени или ID"
              aria-label="Поиск участника для начисления"
            />
            <div className="picker-actions">
              <button type="button" className="chip" onClick={toggleAll}>
                {selectedInView.length === pickerMembers.length && pickerMembers.length ? "СНЯТЬ ВСЕХ" : "ВЫБРАТЬ ВСЕХ НАЙДЕННЫХ"}
              </button>
              <span className="picker-count">ВЫБРАНО: {selected.length}</span>
            </div>
            <div className="picker-list">
              {pickerMembers.map((member) => (
                <label className="picker-row" key={member.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(member.id)}
                    onChange={() => toggle(member.id)}
                  />
                  <span>{member.displayName || member.username || member.id}</span>
                  <span className="mono muted">{member.points || 0}</span>
                </label>
              ))}
              {!pickerMembers.length ? <p className="empty">Никого не нашли.</p> : null}
            </div>
          </div>

          <div className="inline-form">
            <select value={mode} onChange={(event) => setMode(event.target.value)} aria-label="Тип начисления">
              <option value="manual">ЗА ДЕЛО</option>
              <option value="event">ЗА ИВЕНТ</option>
            </select>

            {mode === "manual" ? (
              <>
                <input
                  type="number"
                  value={delta}
                  onChange={(event) => setDelta(event.target.value)}
                  step="1"
                  aria-label="Количество баллов"
                  style={{ width: "110px" }}
                />
                <input
                  type="text"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Причина: отчёт, тренировка, помощь"
                  aria-label="Причина"
                  style={{ flex: "1 1 220px" }}
                />
              </>
            ) : (
              <select value={eventId} onChange={(event) => setEventId(event.target.value)} aria-label="Ивент">
                <option value="">ВЫБЕРИТЕ ИВЕНТ</option>
                {(events?.events || []).map((event) => (
                  <option key={event.id} value={event.id}>
                    {event.name} · {formatDay(event.date)} · {event.points} б.
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="inline-form">
            <select
              value={pointsAuthor}
              onChange={(event) => setPointsAuthor(event.target.value)}
              aria-label="Кто начислил баллы"
            >
              {PANEL_STAFF.map((staff) => (
                <option key={staff.id} value={staff.name}>{staff.name}</option>
              ))}
            </select>
            <input
              type="text"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Комментарий (необязательно)"
              aria-label="Комментарий"
              style={{ flex: "1 1 220px" }}
            />
          </div>

          <div className="form-actions">
            <button type="button" className="btn" onClick={award} disabled={busy === "award"}>
              {busy === "award" ? "НАЧИСЛЯЕМ" : `НАЧИСЛИТЬ · ${selected.length}`}
            </button>
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <span className="mono label">ЛИДЕРБОРД</span>
            {(board?.leaderboard || []).length ? (
              <ol className="leaderboard">
                {board.leaderboard.slice(0, 12).map((entry) => (
                  <li key={entry.memberId}>
                    <span className="mono rank">#{entry.rank}</span>
                    <span className="leader-name">{entry.name}</span>
                    <strong>{entry.points}</strong>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="empty">Баллов пока ни у кого нет.</p>
            )}
          </div>

        </div>
      </div>

      <section className="history">
        <span className="mono label">ИВЕНТЫ</span>
        {(events?.events || []).length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>ИВЕНТ</th><th>ДАТА</th><th>ТИП</th><th>БАЛЛЫ</th><th>ПОЛУЧИЛИ</th><th /></tr>
              </thead>
              <tbody>
                {events.events.map((event) => (
                  <tr key={event.id}>
                    <td>
                      {event.name}
                      {event.description ? <span className="cell-note">{event.description}</span> : null}
                    </td>
                    <td>{formatDay(event.date)}</td>
                    <td className="mono muted">{event.type}</td>
                    <td>{event.points}</td>
                    <td>{event.awardedCount || 0}</td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="chip"
                          onClick={() => {
                            setMode("event");
                            setEventId(event.id);
                            setSelected([]);
                          }}
                        >
                          ВЫБРАТЬ
                        </button>
                        <button
                          type="button"
                          className="chip chip-danger chip-trash"
                          onClick={() => removeEvent(event)}
                          disabled={busy === `event:${event.id}`}
                        >
                          <Trash2 size={13} />
                          {confirmDelete === event.id ? "ТОЧНО?" : ""}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">Ивентов ещё нет — создайте его во вкладке ОБЪЯВЛЕНИЯ.</p>
        )}
      </section>

      <section className="history">
        <span className="mono label">ПОСЛЕДНИЕ НАЧИСЛЕНИЯ</span>
        {(board?.transactions || []).length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>ДАТА</th><th>УЧАСТНИК</th><th>БАЛЛЫ</th><th>ПРИЧИНА</th><th>АВТОР</th><th /></tr>
              </thead>
              <tbody>
                {board.transactions.map((transaction) => (
                  <tr key={transaction.id}>
                    <td>{formatStamp(transaction.at)}</td>
                    <td>{nameById[transaction.memberId] || transaction.memberId}</td>
                    <td className={transaction.delta > 0 ? "delta-plus" : "delta-minus"}>
                      {transaction.delta > 0 ? "+" : ""}{transaction.delta}
                    </td>
                    <td>
                      {transaction.eventName || transaction.reason}
                      {transaction.comment ? <span className="cell-note">{transaction.comment}</span> : null}
                    </td>
                    <td>{transaction.author}</td>
                    <td>
                      <button
                        type="button"
                        className="chip chip-danger chip-trash"
                        onClick={() => removeTransaction(transaction)}
                        disabled={busy === `txn:${transaction.id}`}
                      >
                        <Trash2 size={13} />
                        {busy === `txn:${transaction.id}`
                          ? "УДАЛЯЕМ"
                          : confirmDelete === transaction.id
                            ? "ТОЧНО?"
                            : ""}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">Начислений пока нет.</p>
        )}
      </section>
    </>
  );
}

/* ── Выговоры ────────────────────────────────────────────────────────────── */

const REPRIMAND_LEVELS = [
  { id: "NOTICE", label: "ЗАМЕЧАНИЕ", weight: 1, days: 14 },
  { id: "REPRIMAND", label: "ВЫГОВОР", weight: 2, days: 30 },
  { id: "SEVERE", label: "СТРОГИЙ ВЫГОВОР", weight: 3, days: 90 }
];

const REPRIMAND_LEVEL_LABELS = Object.fromEntries(
  REPRIMAND_LEVELS.map((level) => [level.id, level.label])
);

const REPRIMAND_STATES = ["ACTIVE", "EXPIRED", "REVOKED"];
const REPRIMAND_STATE_LABELS = { ACTIVE: "ДЕЙСТВУЕТ", EXPIRED: "ИСТЁК", REVOKED: "СНЯТ" };
const REPRIMAND_STATE_FILTERS = { ALL: "ВСЕ", ...REPRIMAND_STATE_LABELS };
const REPRIMAND_STATE_CLASSES = {
  ACTIVE: "pill-declined",
  EXPIRED: "pill-new",
  REVOKED: "pill-accepted"
};
const REPRIMAND_DURATIONS = [7, 14, 30, 60, 90, 180, 365, 0];

const reprimandPillClass = (record) =>
  `pill ${REPRIMAND_STATE_CLASSES[record?.state] || "pill-new"}`;
const reprimandStateLabel = (record) =>
  REPRIMAND_STATE_LABELS[record?.state] || "—";
const reprimandLevel = (record) =>
  record?.levelLabel || REPRIMAND_LEVEL_LABELS[record?.level] || record?.level || "—";
const durationLabel = (days) =>
  Number(days) > 0 ? `${days} ДН.` : "БЕССРОЧНО";

const buildReprimandsCsv = (reprimands) => {
  const header = [
    "НОМЕР", "УЧАСТНИК", "DISCORD ID", "УРОВЕНЬ", "СТАТУС", "ПРИЧИНА",
    "КОММЕНТАРИЙ", "ВЫДАЛ", "ВЫДАН", "ДЕЙСТВУЕТ ДО", "СНЯЛ", "ПРИЧИНА СНЯТИЯ"
  ];

  const rows = reprimands.map((record) => [
    record.id,
    record.memberName,
    record.memberId,
    reprimandLevel(record),
    reprimandStateLabel(record),
    record.reason,
    record.comment,
    record.author,
    formatStamp(record.at),
    record.expiresAt ? formatDay(record.expiresAt) : "БЕССРОЧНО",
    record.revokedBy,
    record.revokeReason
  ]);

  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n")}`;
};

function ReprimandsTab({ roster, rosterState, onReloadRoster, initialMemberId, onOpenMember }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");
  const [busy, setBusy] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("ACTIVE");
  const [levelFilter, setLevelFilter] = useState("");
  const [memberQuery, setMemberQuery] = useState("");
  const [selectedMemberId, setSelectedMemberId] = useState("");
  const [level, setLevel] = useState("REPRIMAND");
  const [days, setDays] = useState("30");
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [author, setAuthor] = useState(PANEL_STAFF[0].name);
  const [pendingRevoke, setPendingRevoke] = useState(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeError, setRevokeError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");

  const members = roster?.members || [];
  const levels = data?.levels?.length ? data.levels : REPRIMAND_LEVELS;
  const memberById = useMemo(
    () => Object.fromEntries(members.map((member) => [member.id, member])),
    [members]
  );
  const selectedMember = memberById[selectedMemberId] || null;

  const daysUntil = (iso) =>
    Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));

  const load = useCallback(async () => {
    setState("loading");
    setError("");
    try {
      const payload = await request("/api/admin/reprimands");
      setData(payload);
      setState("ready");
    } catch (loadError) {
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (initialMemberId) setSelectedMemberId(initialMemberId);
  }, [initialMemberId]);

  const pickerMembers = useMemo(() => {
    const needle = memberQuery.trim().toLowerCase();
    const list = needle
      ? members.filter((member) => memberSearchText(member).includes(needle))
      : members;
    return list.slice(0, 200);
  }, [members, memberQuery]);

  const changeLevel = (value) => {
    setLevel(value);
    const info = levels.find((entry) => entry.id === value);
    if (info && Number.isFinite(Number(info.days))) setDays(String(info.days));
  };

  const reprimands = data?.reprimands || [];
  const counts = data?.counts || { total: 0, active: 0, expired: 0, revoked: 0, byLevel: {} };

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return reprimands.filter((record) => {
      if (filter !== "ALL" && record.state !== filter) return false;
      if (levelFilter && record.level !== levelFilter) return false;
      if (!needle) return true;
      return [record.id, record.memberName, record.memberId, record.reason, record.comment, record.author]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle));
    });
  }, [reprimands, filter, levelFilter, query]);

  const offenders = useMemo(() => {
    const map = new Map();
    reprimands.forEach((record) => {
      if (record.state !== "ACTIVE") return;
      const name = record.memberName || memberById[record.memberId]?.displayName || record.memberId;
      const current = map.get(record.memberId) || {
        memberId: record.memberId,
        name,
        count: 0,
        weight: 0
      };
      current.count += 1;
      current.weight += Number(record.weight || 1);
      map.set(record.memberId, current);
    });
    return [...map.values()].sort((a, b) => b.weight - a.weight || b.count - a.count).slice(0, 8);
  }, [reprimands, memberById]);

  // Действующие взыскания, которые сгорят в ближайшие две недели.
  const expiring = useMemo(() => {
    const soon = Date.now() + 14 * 86400000;
    return reprimands
      .filter(
        (record) =>
          record.state === "ACTIVE" &&
          record.expiresAt &&
          new Date(record.expiresAt).getTime() <= soon
      )
      .sort((a, b) => new Date(a.expiresAt) - new Date(b.expiresAt));
  }, [reprimands]);

  const submit = async () => {
    if (!selectedMemberId) {
      setError("Выберите участника из списка.");
      return;
    }
    if (reason.trim().length < 3) {
      setError("Опишите причину выговора (минимум 3 символа).");
      return;
    }
    if (author.trim().length < 2) {
      setError("Укажите, кто выдал выговор.");
      return;
    }

    const member = memberById[selectedMemberId];
    setBusy("create");
    setError("");
    setFlash("");

    try {
      const payload = await request("/api/admin/reprimands", {
        method: "POST",
        body: JSON.stringify({
          memberId: selectedMemberId,
          memberName: member?.displayName || member?.username || "",
          level,
          days: Number(days),
          reason: reason.trim(),
          comment: comment.trim(),
          author: author.trim()
        })
      });

      setFlash(payload.message || "Выговор сохранён.");
      setReason("");
      setComment("");
      await load();
      onReloadRoster?.();
    } catch (createError) {
      setError(createError.message);
    } finally {
      setBusy("");
    }
  };

  const confirmRevoke = async () => {
    if (!pendingRevoke) return;
    if (revokeReason.trim().length < 3) {
      setRevokeError("Укажите причину снятия (минимум 3 символа).");
      return;
    }

    setBusy(`revoke:${pendingRevoke.id}`);
    setError("");
    setFlash("");
    setRevokeError("");

    try {
      const payload = await request(
        `/api/admin/reprimands/${encodeURIComponent(pendingRevoke.id)}`,
        {
          method: "POST",
          body: JSON.stringify({
            action: "revoke",
            reason: revokeReason.trim(),
            author,
            confirm: true
          })
        }
      );

      setFlash(payload.message || "Выговор снят.");
      setPendingRevoke(null);
      setRevokeReason("");
      await load();
      onReloadRoster?.();
    } catch (revokeFailure) {
      setRevokeError(revokeFailure.message);
    } finally {
      setBusy("");
    }
  };

  const remove = async (record) => {
    if (confirmDelete !== record.id) {
      setConfirmDelete(record.id);
      return;
    }

    setConfirmDelete("");
    setBusy(`delete:${record.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/reprimands/${encodeURIComponent(record.id)}`, {
        method: "POST",
        body: JSON.stringify({ action: "delete", confirm: true, author })
      });
      setFlash(payload.message || "Выговор удалён из журнала.");
      await load();
      onReloadRoster?.();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setBusy("");
    }
  };

  const exportCsv = () => {
    if (!visible.length) return;

    const blob = new Blob([buildReprimandsCsv(visible)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `vygovory-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <section className="stats">
        <div className="stat"><span className="mono label">ВСЕГО</span><strong>{counts.total}</strong></div>
        <div className="stat"><span className="mono label">ДЕЙСТВУЮТ</span><strong>{counts.active}</strong></div>
        <div className="stat"><span className="mono label">ИСТЕКЛИ</span><strong>{counts.expired}</strong></div>
        <div className="stat"><span className="mono label">СНЯТЫ</span><strong>{counts.revoked}</strong></div>
        <div className="stat"><span className="mono label">СТРОГИХ</span><strong>{counts.byLevel?.SEVERE || 0}</strong></div>
      </section>

      <div className="section-head">
        <div>
          <span className="mono label">ДИСЦИПЛИНАРНАЯ ПРАКТИКА</span>
          <p className="mono muted">
            {state === "loading" ? "ЗАГРУЖАЕМ ЖУРНАЛ…" : `ЗАПИСЕЙ: ${reprimands.length} · АКТИВНЫХ: ${counts.active}`}
          </p>
        </div>
        <div className="controls-end">
          <span className="mono muted">{rosterState === "loading" ? "СПИСОК УЧАСТНИКОВ ГРУЗИТСЯ…" : ""}</span>
          <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
            {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
          </button>
        </div>
      </div>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}
      {flash ? <p className="alert alert-ok">{flash}</p> : null}

      <div className="controls">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по номеру, участнику, причине или автору"
          aria-label="Поиск выговоров"
        />
        <div className="filters">
          {["ALL", ...REPRIMAND_STATES].map((option) => (
            <button
              key={option}
              type="button"
              className={filter === option ? "chip chip-on" : "chip"}
              onClick={() => setFilter(option)}
            >
              {REPRIMAND_STATE_FILTERS[option]}
            </button>
          ))}
        </div>
        <div className="controls-end">
          <select value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)} aria-label="Фильтр по уровню">
            <option value="">ВСЕ УРОВНИ</option>
            {levels.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.label}</option>
            ))}
          </select>
          <button type="button" className="btn btn-sm" onClick={exportCsv} disabled={!visible.length}>
            ЭКСПОРТ CSV · {visible.length}
          </button>
        </div>
      </div>

      <div className="points-grid">
        <div className="card">
          <span className="mono label">ВЫДАТЬ ВЫГОВОР</span>

          <div className="picker">
            <input
              type="search"
              value={memberQuery}
              onChange={(event) => setMemberQuery(event.target.value)}
              placeholder="Найти участника по имени или ID"
              aria-label="Поиск участника для выговора"
            />
            <div className="picker-list">
              {pickerMembers.map((member) => (
                <label
                  className={`picker-row${member.id === selectedMemberId ? " picker-row-on" : ""}`}
                  key={member.id}
                >
                  <input
                    type="radio"
                    name="reprimand-member"
                    checked={member.id === selectedMemberId}
                    onChange={() => setSelectedMemberId(member.id)}
                  />
                  <span>{member.displayName || member.username || member.id}</span>
                  <span className={member.activeReprimands ? "mono danger-text" : "mono muted"}>
                    {member.activeReprimands || 0}
                  </span>
                </label>
              ))}
              {!pickerMembers.length ? (
                <p className="empty">
                  {members.length ? "Никого не нашли." : "Список участников ещё не загружен."}
                </p>
              ) : null}
            </div>
          </div>

          {selectedMember && selectedMember.activeReprimands ? (
            <p className="alert alert-warn">
              У участника уже {selectedMember.activeReprimands} действующих взысканий,
              суммарный вес — {selectedMember.reprimandWeight ?? selectedMember.activeReprimands}.
              Проверьте, не пора ли переходить к более высокому уровню.
            </p>
          ) : null}

          <div className="inline-form">
            <select value={level} onChange={(event) => changeLevel(event.target.value)} aria-label="Уровень выговора">
              {levels.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </select>
            <select value={days} onChange={(event) => setDays(event.target.value)} aria-label="Срок выговора">
              {REPRIMAND_DURATIONS.map((value) => (
                <option key={value} value={value}>{durationLabel(value)}</option>
              ))}
            </select>
          </div>

          <div className="inline-form">
            <input
              type="text"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Причина: нарушение устава, неявка на сбор"
              aria-label="Причина выговора"
              style={{ flex: "1 1 100%" }}
            />
          </div>
          <div className="inline-form">
            <input
              type="text"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Комментарий (необязательно)"
              aria-label="Комментарий к выговору"
              style={{ flex: "1 1 100%" }}
            />
          </div>
          <div className="inline-form">
            <select
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
              aria-label="Кто выдал выговор"
            >
              {PANEL_STAFF.map((staff) => (
                <option key={staff.id} value={staff.name}>{staff.name}</option>
              ))}
            </select>
            <button type="button" className="btn btn-sm" onClick={submit} disabled={busy === "create"}>
              {busy === "create" ? "ФИКСИРУЕМ" : "ЗАФИКСИРОВАТЬ"}
            </button>
          </div>
          <p className="mono muted">
            Уровень задаёт вес взыскания и срок по умолчанию. Срок можно изменить или сделать бессрочным.
          </p>
        </div>

        <div className="stack">
          <div className="card">
            <span className="mono label">ПО УРОВНЯМ · ДЕЙСТВУЮЩИЕ</span>
            <ul className="leaderboard">
              {levels.map((entry) => (
                <li key={entry.id}>
                  <span className="leader-name">{entry.label}</span>
                  <strong>{counts.byLevel?.[entry.id] || 0}</strong>
                </li>
              ))}
            </ul>
          </div>

          <div className="card">
            <span className="mono label">НАИБОЛЬШИЙ ВЕС ДИСЦИПЛИНЫ</span>
            {offenders.length ? (
              <ol className="leaderboard">
                {offenders.map((entry, index) => (
                  <li key={entry.memberId}>
                    <span className="mono rank">#{index + 1}</span>
                    <button
                      type="button"
                      className="link-name"
                      title="Открыть карточку участника"
                      onClick={() => onOpenMember?.(entry.memberId)}
                    >
                      {entry.name}
                    </button>
                    <strong title={`${entry.count} действующих взысканий`}>{entry.weight}</strong>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="empty">Действующих выговоров нет.</p>
            )}
          </div>

          <div className="card">
            <span className="mono label">ИСТЕКАЮТ В БЛИЖАЙШИЕ 14 ДНЕЙ</span>
            {expiring.length ? (
              <ul className="leaderboard">
                {expiring.slice(0, 6).map((record) => (
                  <li key={record.id}>
                    <button
                      type="button"
                      className="link-name"
                      title="Открыть карточку участника"
                      onClick={() => onOpenMember?.(record.memberId)}
                    >
                      {record.memberName || memberById[record.memberId]?.displayName || record.memberId}
                    </button>
                    <span className="mono muted">{daysUntil(record.expiresAt)} дн.</span>
                    <strong>{record.id}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">В ближайшие две недели ничего не истекает.</p>
            )}
          </div>
        </div>
      </div>

      <section className="history">
        <span className="mono label">ЖУРНАЛ ВЫГОВОРОВ · {visible.length}</span>
        {visible.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>НОМЕР</th><th>УЧАСТНИК</th><th>УРОВЕНЬ</th><th>ПРИЧИНА</th>
                  <th>ВЫДАЛ</th><th>ВЫДАН</th><th>ДО</th><th>СТАТУС</th><th />
                </tr>
              </thead>
              <tbody>
                {visible.map((record) => (
                  <tr key={record.id}>
                    <td className="mono">{record.id}</td>
                    <td>
                      <button
                        type="button"
                        className="link-name"
                        onClick={() => onOpenMember?.(record.memberId)}
                      >
                        {record.memberName || memberById[record.memberId]?.displayName || record.memberId}
                      </button>
                      <span className="cell-note mono">{record.memberId}</span>
                    </td>
                    <td>{reprimandLevel(record)}</td>
                    <td>
                      {record.reason}
                      {record.comment ? <span className="cell-note">{record.comment}</span> : null}
                      {record.revokeReason ? <span className="cell-note">Снят: {record.revokeReason}</span> : null}
                    </td>
                    <td>
                      {record.author}
                      {record.revokedBy ? <span className="cell-note">Снял: {record.revokedBy}</span> : null}
                    </td>
                    <td>{formatStamp(record.at)}</td>
                    <td>{record.expiresAt ? formatDay(record.expiresAt) : "БЕССРОЧНО"}</td>
                    <td><span className={reprimandPillClass(record)}>{reprimandStateLabel(record)}</span></td>
                    <td>
                      <div className="row-actions">
                        {record.state === "ACTIVE" ? (
                          <button
                            type="button"
                            className="chip chip-warn"
                            onClick={() => {
                              setPendingRevoke(record);
                              setRevokeReason("");
                              setRevokeError("");
                            }}
                          >
                            СНЯТЬ
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="chip chip-danger chip-trash"
                          onClick={() => remove(record)}
                          disabled={busy === `delete:${record.id}`}
                        >
                          <Trash2 size={13} />
                          {busy === `delete:${record.id}`
                            ? "УДАЛЯЕМ"
                            : confirmDelete === record.id
                              ? "ТОЧНО?"
                              : ""}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">
            {reprimands.length
              ? "По этому запросу или фильтру ничего не найдено."
              : "Выговоров пока нет — выдайте первый слева."}
          </p>
        )}
      </section>

      <footer className="footnote">
        Выговоры хранятся рядом с баллами: в Upstash Redis или, если он не настроен,
        в data/db.json. Срок истекает автоматически, снятие требует причины и попадает в журнал.
      </footer>

      {pendingRevoke ? (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Снятие выговора">
          <div className="modal">
            <span className="mono label">СНЯТИЕ ВЫГОВОРА</span>
            <h2>{pendingRevoke.id}</h2>
            <p className="muted">
              {reprimandLevel(pendingRevoke)} · {pendingRevoke.memberName || pendingRevoke.memberId}
            </p>
            <p className="muted">Причина: {pendingRevoke.reason}</p>
            <label className="modal-field">
              <span className="label">ПРИЧИНА СНЯТИЯ</span>
              <input
                type="text"
                value={revokeReason}
                onChange={(event) => setRevokeReason(event.target.value)}
                placeholder="Например: выговор отменён командиром"
                autoFocus
              />
            </label>
            {revokeError ? <p className="alert" role="alert">{revokeError}</p> : null}
            <div className="modal-foot">
              <button type="button" className="chip" onClick={() => setPendingRevoke(null)}>ОТМЕНА</button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={confirmRevoke}
                disabled={busy.startsWith("revoke:")}
              >
                СНЯТЬ ВЫГОВОР
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/* ── Объявления ивентов ──────────────────────────────────────────────────── */

const EVENT_TYPE_LABELS = {
  TRAINING: "ТРЕНИРОВКА",
  OPERATION: "ОПЕРАЦИЯ",
  MEETING: "СБОР",
  OTHER: "ДРУГОЕ"
};

const ANNOUNCER_STORAGE = "nswdg-announcer";
const TIME_HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
const TIME_MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, "0"));

function AnnouncementsTab({ onOpenTab }) {
  const [data, setData] = useState(null);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");
  const [busy, setBusy] = useState("");
  const [announcer, setAnnouncer] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const [form, setForm] = useState({
    name: "",
    date: new Date().toISOString().slice(0, 10),
    time: "20:00",
    type: "OPERATION",
    points: "25",
    description: ""
  });

  const types = data?.types || [];
  const announcers = data?.announcers || [];
  const channel = data?.announceChannel || {};
  const events = data?.events || [];
  const announced = events.filter((event) => event.announcement);

  const load = useCallback(async () => {
    setState("loading");
    setError("");
    try {
      const payload = await request("/api/admin/events");
      setData(payload);
      setState("ready");
    } catch (loadError) {
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!announcers.length) return;

    setAnnouncer((current) => {
      const saved = window.localStorage.getItem(ANNOUNCER_STORAGE) || "";
      const candidate = current || saved;
      return announcers.some((entry) => entry.id === candidate) ? candidate : announcers[0].id;
    });
  }, [announcers]);

  const changeAnnouncer = (value) => {
    setAnnouncer(value);
    window.localStorage.setItem(ANNOUNCER_STORAGE, value);
  };

  const changeType = (value) => {
    const preset = types.find((entry) => entry.id === value);
    setForm((current) => ({
      ...current,
      type: value,
      points: String(preset?.points ?? current.points)
    }));
  };

  const typeLabel = (eventType) =>
    types.find((entry) => entry.id === eventType)?.label ||
    EVENT_TYPE_LABELS[eventType] ||
    eventType ||
    "—";

  const publish = async () => {
    if (form.name.trim().length < 2) {
      setError("Название ивента — минимум 2 символа.");
      return;
    }
    if (!announcer) {
      setError("Выберите, кто объявляет ивент.");
      return;
    }

    setBusy("publish");
    setError("");
    setFlash("");

    try {
      const payload = await request("/api/admin/events", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          name: form.name.trim(),
          description: form.description.trim(),
          points: Number(form.points),
          author: announcer,
          announcer,
          announce: true
        })
      });

      setFlash(payload.message || "Ивент объявлен.");
      setForm((current) => ({ ...current, name: "", description: "" }));
      await load();
    } catch (publishError) {
      setError(publishError.message);
      // Ивент мог создаться, а публикация — упасть: показываем его в журнале.
      await load();
    } finally {
      setBusy("");
    }
  };

  const resend = async (event) => {
    if (!announcer) {
      setError("Выберите, кто объявляет ивент.");
      return;
    }

    setBusy(`resend:${event.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/events/${encodeURIComponent(event.id)}`, {
        method: "POST",
        body: JSON.stringify({ announcer })
      });
      setFlash(payload.message || "Объявление отправлено.");
      await load();
    } catch (resendError) {
      setError(resendError.message);
      await load();
    } finally {
      setBusy("");
    }
  };

  const phase = async (event, action) => {
    if (!announcer) {
      setError("Выберите инструктора — он будет отмечен в сообщении.");
      return;
    }

    setBusy(`${action}:${event.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/events/${encodeURIComponent(event.id)}`, {
        method: "POST",
        body: JSON.stringify({ announcer, action })
      });
      setFlash(payload.message || "Сообщение отправлено.");
    } catch (phaseError) {
      setError(phaseError.message);
    } finally {
      setBusy("");
    }
  };

  const removeEvent = async (event) => {
    if (confirmDelete !== event.id) {
      setConfirmDelete(event.id);
      return;
    }

    setConfirmDelete("");
    setBusy(`delete:${event.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/events/${encodeURIComponent(event.id)}`, {
        method: "DELETE"
      });
      setFlash(payload.message || "Ивент удалён.");
      await load();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <div className="section-head">
        <div>
          <span className="mono label">ДЕПЛОЙМЕНТЫ · ОБЪЯВЛЕНИЯ ИВЕНТОВ</span>
          <p className="mono muted">
            ПУБЛИКАЦИЯ СРАЗУ В #{channel.channelId || "deployments"} ·{" "}
            {channel.configured ? "БОТ ПОДКЛЮЧЁН" : "НЕ ЗАДАН DISCORD_BOT_TOKEN"}
          </p>
        </div>
        <div className="row-actions">
          <button type="button" className="chip chip-warn" onClick={() => onOpenTab?.("reports")}>
            РАПОРТ О ПРОВЕДЕНИИ
          </button>
          <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
            {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
          </button>
        </div>
      </div>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}
      {flash ? <p className="alert alert-ok">{flash}</p> : null}

      <div className="points-grid">
        <div className="card">
          <span className="mono label">1 · ЧТО ОБЪЯВЛЯЕМ</span>

          <div className="inline-form">
            <input
              type="text"
              value={form.name}
              onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              placeholder="Название: ОПЕРАЦИЯ «ТЁМНАЯ ВОДА»"
              aria-label="Название ивента"
              style={{ flex: "1 1 100%" }}
            />
          </div>

          <div className="inline-form">
            <input
              type="date"
              value={form.date}
              onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))}
              aria-label="Дата ивента"
            />
            <span className="time-picker">
              <select
                value={form.time.slice(0, 2)}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    time: `${event.target.value}:${current.time.slice(3, 5) || "00"}`
                  }))
                }
                aria-label="Часы"
              >
                {TIME_HOURS.map((hour) => (
                  <option key={hour} value={hour}>{hour}</option>
                ))}
              </select>
              <span className="mono muted">:</span>
              <select
                value={form.time.slice(3, 5)}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    time: `${current.time.slice(0, 2) || "20"}:${event.target.value}`
                  }))
                }
                aria-label="Минуты"
              >
                {TIME_MINUTES.map((minute) => (
                  <option key={minute} value={minute}>{minute}</option>
                ))}
              </select>
            </span>
            <select value={form.type} onChange={(event) => changeType(event.target.value)} aria-label="Тип ивента">
              {types.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </select>
            <input
              type="number"
              min="0"
              max="10000"
              value={form.points}
              onChange={(event) => setForm((current) => ({ ...current, points: event.target.value }))}
              aria-label="Баллы за ивент"
              style={{ width: "110px" }}
            />
          </div>

          <div className="inline-form">
            <input
              type="text"
              value={form.description}
              onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
              placeholder="Сбор, требования, ссылка на брифинг"
              aria-label="Описание ивента"
              style={{ flex: "1 1 100%" }}
            />
          </div>

          <div className="inline-form">
            <select
              value={announcer}
              onChange={(event) => changeAnnouncer(event.target.value)}
              aria-label="Кто объявляет ивент"
              disabled={!announcers.length}
            >
              {announcers.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </select>
            <button type="button" className="btn btn-sm" onClick={publish} disabled={busy === "publish"}>
              {busy === "publish" ? "ПУБЛИКУЕМ" : "ОБЪЯВИТЬ В КАНАЛ"}
            </button>
          </div>

          <p className="mono muted">
            После публикации ивент попадёт в базу (баллы можно будет начислить во вкладке «БАЛЛЫ»)
            и сразу уйдёт сообщением в канал деплойментов.
          </p>
        </div>

        <div className="stack">
          <div className="card">
            <span className="mono label">ДОСТУП К ОБЪЯВЛЕНИЯМ</span>
            <div className="filters">
              {announcers.map((entry) => (
                <span className="chip" key={entry.id}>{entry.label}</span>
              ))}
              {!announcers.length ? <span className="mono muted">ЗАГРУЖАЕМ…</span> : null}
            </div>
            <p className="mono muted">
              Канал: #{channel.channelId || "—"}. Публиковать может только инструктор из списка —
              сервер отклонит чужое имя.
            </p>
          </div>

          <div className="card">
            <span className="mono label">ПОСЛЕДНИЕ ОБЪЯВЛЕНИЯ</span>
            {announced.length ? (
              <ul className="leaderboard">
                {announced.slice(0, 5).map((event) => (
                  <li key={event.id}>
                    <span className="leader-name">{event.name}</span>
                    <span
                      className={
                        event.announcement.status === "sent" ? "pill pill-accepted" : "pill pill-declined"
                      }
                    >
                      {event.announcement.status === "sent" ? "В КАНАЛЕ" : "ОШИБКА"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Пока ничего не объявлено.</p>
            )}
          </div>
        </div>
      </div>

      <section className="history">
        <span className="mono label">ЖУРНАЛ ИВЕНТОВ · {events.length}</span>
        {events.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>НОМЕР</th><th>ИВЕНТ</th><th>ТИП</th><th>ДАТА</th><th>ВРЕМЯ</th>
                  <th>БАЛЛЫ</th><th>ОБЪЯВИЛ</th><th>СТАТУС</th><th />
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td className="mono">{event.id}</td>
                    <td>
                      {event.name}
                      {event.description ? <span className="cell-note">{event.description}</span> : null}
                    </td>
                    <td>{typeLabel(event.type)}</td>
                    <td>{formatDay(event.date)}</td>
                    <td>{event.time || "—"}</td>
                    <td>{event.points || 0}</td>
                    <td>{event.announcement?.announcer || event.announcer || event.author || "—"}</td>
                    <td>
                      {event.announcement ? (
                        <>
                          <span
                            className={
                              event.announcement.status === "sent" ? "pill pill-accepted" : "pill pill-declined"
                            }
                          >
                            {event.announcement.status === "sent" ? "В КАНАЛЕ" : "ОШИБКА"}
                          </span>
                          {event.announcement.error ? (
                            <span className="cell-note">{String(event.announcement.error)}</span>
                          ) : null}
                        </>
                      ) : (
                        <span className="pill pill-new">НЕ ОБЪЯВЛЕН</span>
                      )}
                    </td>
                    <td>
                      <div className="row-actions">
                        {event.announcement?.messageUrl ? (
                          <a
                            className="chip"
                            href={event.announcement.messageUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            ОТКРЫТЬ
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="chip chip-warn"
                            onClick={() => resend(event)}
                            disabled={busy === `resend:${event.id}`}
                          >
                            {busy === `resend:${event.id}` ? "ОТПРАВКА" : "В КАНАЛ"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="chip chip-warn"
                          onClick={() => phase(event, "start")}
                          disabled={busy === `start:${event.id}`}
                          title="Отметить старт ивента в канале"
                        >
                          {busy === `start:${event.id}` ? "…" : "СТАРТ"}
                        </button>
                        <button
                          type="button"
                          className="chip chip-warn"
                          onClick={() => phase(event, "finish")}
                          disabled={busy === `finish:${event.id}`}
                          title="Отметить финиш ивента в канале"
                        >
                          {busy === `finish:${event.id}` ? "…" : "ФИНИШ"}
                        </button>
                        <button
                          type="button"
                          className="chip chip-danger chip-trash"
                          onClick={() => removeEvent(event)}
                          disabled={busy === `delete:${event.id}`}
                        >
                          <Trash2 size={13} />
                          {busy === `delete:${event.id}`
                            ? "УДАЛЯЕМ"
                            : confirmDelete === event.id
                              ? "ТОЧНО?"
                              : ""}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">Ивентов пока нет — объявите первый слева.</p>
        )}
      </section>
    </>
  );
}

/* ── Рапорты ─────────────────────────────────────────────────────────────── */

const REPORT_KINDS = [
  { id: "TRAINING", label: "ТРЕНИРОВКА" },
  { id: "OPERATION", label: "ОПЕРАЦИЯ" },
  { id: "DISCIPLINE", label: "ДИСЦИПЛИНА" },
  { id: "OTHER", label: "ДРУГОЕ" }
];

const REPORT_KIND_LABELS = Object.fromEntries(REPORT_KINDS.map((kind) => [kind.id, kind.label]));

const MAX_REPORT_FILES = 4;
const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

// Сжимаем фото прямо в браузере: так JSON остаётся небольшим, а Discord
// получает нормальный JPEG вместо много мегабайт с телефона.
const compressImage = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Файл не похож на изображение."));
      image.onload = () => {
        const limit = 1600;
        const scale = Math.min(1, limit / Math.max(image.width || 1, image.height || 1));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round((image.width || 1) * scale));
        canvas.height = Math.max(1, Math.round((image.height || 1) * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      image.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });

const reportDefaults = () => ({
  title: "",
  kind: "TRAINING",
  unit: "",
  date: new Date().toISOString().slice(0, 10),
  body: "",
  attendees: "",
  photos: "",
  author: PANEL_STAFF[0].name
});

function ReportsTab() {
  const [data, setData] = useState(null);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const [form, setForm] = useState(reportDefaults);
  const [files, setFiles] = useState([]);

  const reports = data?.reports || [];
  const channel = data?.channel || {};

  const load = useCallback(async () => {
    setState("loading");
    setError("");
    try {
      const payload = await request("/api/admin/reports");
      setData(payload);
      setState("ready");
    } catch (loadError) {
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const update = (field, value) => setForm((current) => ({ ...current, [field]: value }));

  const attachFiles = async (event) => {
    const picked = [...(event.target.files || [])];
    event.target.value = "";
    if (!picked.length) return;

    if (files.length + picked.length > MAX_REPORT_FILES) {
      setError(`Можно прикрепить не больше ${MAX_REPORT_FILES} фотографий.`);
    }

    const room = MAX_REPORT_FILES - files.length;
    if (room <= 0) {
      setError(`Можно прикрепить не больше ${MAX_REPORT_FILES} фотографий.`);
      return;
    }

    setBusy("files");
    setError("");

    try {
      const next = [];
      for (const [index, file] of picked.slice(0, room).entries()) {
        if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
          throw new Error("Подходят только PNG, JPEG или WebP.");
        }
        const dataUrl = await compressImage(file);
        const base =
          file.name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "-").slice(0, 40) ||
          `photo-${index + 1}`;
        next.push({ name: `${base}.jpg`, dataUrl });
      }

      // Vercel не принимает тело больше ~4,5 МБ, поэтому общий вес держим ниже.
      const bytesOf = (dataUrl) => Math.round((dataUrl.length - dataUrl.indexOf(",") - 1) * 0.75);
      const total = [...files, ...next].reduce((sum, file) => sum + bytesOf(file.dataUrl), 0);
      if (total > 3_400_000) {
        throw new Error("Фото слишком тяжёлые для одной отправки — уберите одно или добавьте ссылки.");
      }

      setFiles((current) => [...current, ...next].slice(0, MAX_REPORT_FILES));
    } catch (fileError) {
      setError(fileError.message);
    } finally {
      setBusy("");
    }
  };

  const insertTemplate = () => {
    const unit = form.unit.trim() || "GOLD SQND";
    update(
      "body",
      `Сегодня была проведена тренировка для ${unit}, где бойцы поработали над CQB и дисциплиной. Дисциплина хромает, но она не мешает командной работе.`
    );
  };

  const submit = async () => {
    if (form.title.trim().length < 3) {
      setError("Заголовок рапорта — минимум 3 символа.");
      return;
    }
    if (form.body.trim().length < 10) {
      setError("Опишите проделанную работу (минимум 10 символов).");
      return;
    }
    if (form.author.trim().length < 2) {
      setError("Укажите подпись — кто провёл мероприятие.");
      return;
    }

    setBusy("create");
    setError("");
    setFlash("");

    try {
      const payload = await request("/api/admin/reports", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          title: form.title.trim(),
          unit: form.unit.trim(),
          body: form.body.trim(),
          author: form.author.trim(),
          attendees: form.attendees.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
          photos: form.photos.split(/\s+/).map((line) => line.trim()).filter(Boolean),
          files: files.map((file) => ({ name: file.name, dataUrl: file.dataUrl }))
        })
      });

      setFlash(payload.message || "Рапорт сохранён.");
      setFiles([]);
      setForm((current) => ({ ...reportDefaults(), kind: current.kind, unit: current.unit, author: current.author }));
      await load();
    } catch (submitError) {
      setError(submitError.message);
      await load();
    } finally {
      setBusy("");
    }
  };

  const remove = async (report) => {
    if (confirmDelete !== report.id) {
      setConfirmDelete(report.id);
      return;
    }

    setConfirmDelete("");
    setBusy(`delete:${report.id}`);
    setError("");
    setFlash("");

    try {
      const payload = await request(`/api/admin/reports/${encodeURIComponent(report.id)}`, {
        method: "DELETE"
      });
      setFlash(payload.message || "Рапорт удалён.");
      await load();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <div className="section-head">
        <div>
          <span className="mono label">ОТЧЁТЫ О ПРОДЕЛАННОЙ РАБОТЕ</span>
          <p className="mono muted">
            ПУБЛИКАЦИЯ В #{channel.channelId || "reports"} ·{" "}
            {channel.configured ? "БОТ ПОДКЛЮЧЁН" : "НЕ ЗАДАН DISCORD_BOT_TOKEN"}
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
          {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
        </button>
      </div>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}
      {flash ? <p className="alert alert-ok" role="status">{flash}</p> : null}

      <div className="reports-grid">
        <div className="card">
          <span className="mono label">НОВЫЙ РАПОРТ</span>

          <div className="inline-form">
            <input
              type="text"
              value={form.title}
              onChange={(event) => update("title", event.target.value)}
              placeholder="Заголовок: ТРЕНИРОВКА GOLD SQND · CQB"
              aria-label="Заголовок рапорта"
              style={{ flex: "1 1 100%" }}
            />
          </div>

          <div className="inline-form">
            <select value={form.kind} onChange={(event) => update("kind", event.target.value)} aria-label="Тип рапорта">
              {REPORT_KINDS.map((kind) => (
                <option key={kind.id} value={kind.id}>{kind.label}</option>
              ))}
            </select>
            <input
              type="date"
              value={form.date}
              onChange={(event) => update("date", event.target.value)}
              aria-label="Дата мероприятия"
            />
            <input
              type="text"
              value={form.unit}
              onChange={(event) => update("unit", event.target.value)}
              placeholder="Подразделение: GOLD SQND"
              aria-label="Подразделение"
              style={{ flex: "1 1 180px" }}
            />
          </div>

          <div className="inline-form">
            <select value={form.author} onChange={(event) => update("author", event.target.value)} aria-label="Подпись">
              {PANEL_STAFF.map((staff) => (
                <option key={staff.id} value={staff.name}>{staff.name}</option>
              ))}
            </select>
            <button type="button" className="chip chip-warn" onClick={insertTemplate}>
              ВСТАВИТЬ ШАБЛОН
            </button>
          </div>

          <label className="reports-field">
            <span className="label">ЧТО СДЕЛАЛИ</span>
            <textarea
              value={form.body}
              onChange={(event) => update("body", event.target.value)}
              rows="5"
              placeholder="Сегодня была проведена тренировка для GOLD SQND, где бойцы поработали над CQB и дисциплиной…"
            />
          </label>

          <label className="reports-field">
            <span className="label">КТО БЫЛ НА ИВЕНТЕ · ПО ОДНОМУ В СТРОКЕ</span>
            <textarea
              value={form.attendees}
              onChange={(event) => update("attendees", event.target.value)}
              rows="4"
              placeholder={"Shvartz\nZarMetik\nVoid"}
            />
          </label>

          <div className="reports-field">
            <span className="label">ФОТОГРАФИИ С ПК</span>
            <label className="file-drop">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                onChange={attachFiles}
                disabled={files.length >= MAX_REPORT_FILES || busy === "files"}
              />
              <span className="file-drop-title">
                {busy === "files" ? "СЖИМАЕМ ФОТО…" : `ВЫБРАТЬ ФАЙЛЫ · ${files.length}/${MAX_REPORT_FILES}`}
              </span>
              <span className="mono muted">PNG, JPEG или WebP — сжимаются до 1600 px и уходят вложениями в Discord</span>
            </label>

            {files.length ? (
              <div className="file-previews">
                {files.map((file, index) => (
                  <figure className="file-preview" key={`${file.name}-${index}`}>
                    <img src={file.dataUrl} alt={file.name} />
                    <button
                      type="button"
                      className="file-remove"
                      onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}
                      aria-label={`Убрать ${file.name}`}
                    >
                      ×
                    </button>
                    <figcaption>{file.name}</figcaption>
                  </figure>
                ))}
              </div>
            ) : null}
          </div>

          <label className="reports-field">
            <span className="label">ИЛИ ССЫЛКИ НА ФОТО · ПО ОДНОЙ В СТРОКЕ</span>
            <textarea
              value={form.photos}
              onChange={(event) => update("photos", event.target.value)}
              rows="3"
              placeholder="https://cdn.discordapp.com/attachments/.../photo.png"
            />
          </label>

          <div className="form-actions">
            <button type="button" className="btn" onClick={submit} disabled={busy === "create"}>
              {busy === "create" ? "ОТПРАВЛЯЕМ" : "СОХРАНИТЬ И ОТПРАВИТЬ В DISCORD"}
            </button>
          </div>
        </div>

        <div className="card reports-side">
          <span className="mono label">КАК ЭТО ВЫГЛЯДИТ</span>
          <div className="report-preview">
            <span className="mono muted">📝 РАПОРТ · {REPORT_KIND_LABELS[form.kind] || "ОТЧЁТ"}</span>
            <strong>{form.title.trim() || "Заголовок рапорта"}</strong>
            <p>{form.body.trim() || "Описание проделанной работы появится здесь."}</p>
            <span className="mono muted">
              {form.unit.trim() || "Подразделение"} · {formatDay(form.date)} · {form.author}
            </span>
            <span className="mono muted">
              БЫЛИ: {form.attendees.split(/\r?\n/).filter((line) => line.trim()).length} · ФОТО:{" "}
              {files.length + form.photos.split(/\s+/).filter((line) => line.trim()).length}
            </span>
          </div>
          <p className="mono muted">
            Рапорт сохраняется в базе панели и сразу уходит embed-сообщением в канал рапортов.
          </p>
        </div>
      </div>

      <section className="history">
        <span className="mono label">ЖУРНАЛ РАПОРТОВ · {reports.length}</span>
        {reports.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>НОМЕР</th><th>ТИП</th><th>РАПОРТ</th><th>ПОДРАЗДЕЛЕНИЕ</th>
                  <th>ДАТА</th><th>ПОДПИСЬ</th><th>БЫЛИ</th><th>ФОТО</th><th />
                </tr>
              </thead>
              <tbody>
                {reports.map((report) => (
                  <tr key={report.id}>
                    <td className="mono">{report.id}</td>
                    <td>{report.kindLabel || REPORT_KIND_LABELS[report.kind] || report.kind}</td>
                    <td>
                      {report.title}
                      <span className="cell-note">{report.body}</span>
                    </td>
                    <td>{report.unit || "—"}</td>
                    <td>{formatDay(report.date)}</td>
                    <td>{report.author}</td>
                    <td>{report.attendees?.length || 0}</td>
                    <td>{(report.photos?.length || 0) + (report.attachments?.length || 0)}</td>
                    <td>
                      <button
                        type="button"
                        className="chip chip-danger chip-trash"
                        onClick={() => remove(report)}
                        disabled={busy === `delete:${report.id}`}
                      >
                        <Trash2 size={14} />
                        {busy === `delete:${report.id}`
                          ? "УДАЛЯЕМ"
                          : confirmDelete === report.id
                            ? "ТОЧНО?"
                            : "УДАЛИТЬ"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">Рапортов пока нет — отправьте первый слева.</p>
        )}
      </section>
    </>
  );
}

/* ── Приложение ──────────────────────────────────────────────────────────── */

/* ── Журнал действий ─────────────────────────────────────────────────────── */

const formatMoment = (iso) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return iso;
  }
};

function AuditTab() {
  const [entries, setEntries] = useState([]);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setState("loading");
    setError("");

    try {
      const data = await request("/api/admin/audit");
      setEntries(Array.isArray(data.entries) ? data.entries : []);
      setState("ready");
    } catch (loadError) {
      setError(loadError.message);
      setState("error");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return entries;

    return entries.filter((entry) =>
      [entry.action, entry.target, entry.details, entry.actorName, entry.actorId]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle))
    );
  }, [entries, query]);

  return (
    <>
      <section className="controls">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по действию, объекту или сотруднику"
          aria-label="Поиск в журнале"
        />
        <div className="controls-end">
          <span className="mono muted">ЗАПИСЕЙ: {visible.length}</span>
          <button type="button" className="btn btn-sm" onClick={load} disabled={state === "loading"}>
            {state === "loading" ? "ЗАГРУЗКА" : "ОБНОВИТЬ"}
          </button>
        </div>
      </section>

      {error ? <p className="alert" role="alert">{String(error)}</p> : null}

      {state === "ready" && !visible.length ? (
        <p className="empty">Журнал пуст — действия начнут записываться сразу после первого изменения.</p>
      ) : null}

      {visible.length ? (
        <section className="history" style={{ marginTop: 0 }}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ВРЕМЯ</th><th>КТО</th><th>ДЕЙСТВИЕ</th><th>ОБЪЕКТ</th><th>ДЕТАЛИ</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((entry) => (
                  <tr key={entry.id}>
                    <td className="mono audit-time">{formatMoment(entry.at)}</td>
                    <td>
                      {entry.actorName || "—"}
                      <span className="cell-note">ID {entry.actorId || "—"}</span>
                    </td>
                    <td><span className="pill pill-reviewing">{entry.action}</span></td>
                    <td className="mono">{entry.target || "—"}</td>
                    <td>{entry?.details != null ? String(entry.details) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <footer className="footnote">
        Журнал видят только аккаунты из AUDIT_VIEWER_IDS (если список пуст — все из
        ADMIN_DISCORD_IDS). Записываются вход и выход, статусы и удаление заявок, роли,
        баллы, выговоры, ивенты, рапорты и сводки в Discord.
        Хранится последние 1000 записей.
      </footer>
    </>
  );
}

const TABS = [
  { id: "summary", label: "СВОДКА", hint: "Общая картина по заявкам и составу" },
  { id: "applications", label: "ЗАЯВКИ", hint: "Анкеты кандидатов и решения" },
  { id: "members", label: "УЧАСТНИКИ", hint: "Состав сервера, роли и баллы" },
  { id: "reprimands", label: "ВЫГОВОРЫ", hint: "Дисциплинарный журнал" },
  { id: "points", label: "БАЛЛЫ", hint: "Лидерборд и начисления" },
  { id: "announcements", label: "ОБЪЯВЛЕНИЯ", hint: "Ивенты, старт и финиш в Discord" },
  { id: "reports", label: "РАПОРТЫ", hint: "Отчёты о проделанной работе" },
  { id: "audit", label: "ЖУРНАЛ", hint: "Кто и что менял в панели" }
];

export default function Admin({ user = null, onLogout }) {
  const [tab, setTab] = useState("summary");
  const canSeeAudit = Boolean(user?.capabilities?.audit);
  const tabs = useMemo(
    () => (canSeeAudit ? TABS : TABS.filter((entry) => entry.id !== "audit")),
    [canSeeAudit]
  );
  const [roster, setRoster] = useState(null);
  const [rosterState, setRosterState] = useState("idle");
  const [rosterError, setRosterError] = useState("");
  const [memberFocus, setMemberFocus] = useState("");
  const [reprimandTarget, setReprimandTarget] = useState("");

  // Явный клик по вкладке сбрасывает переходы из других разделов.
  const switchTab = useCallback((id) => {
    setTab(id);
    setMemberFocus("");
    setReprimandTarget("");
  }, []);

  const openMemberProfile = useCallback((memberId) => {
    setMemberFocus(memberId);
    setTab("members");
  }, []);

  const openReprimandsFor = useCallback((memberId) => {
    setReprimandTarget(memberId);
    setTab("reprimands");
  }, []);

  const loadRoster = useCallback(async () => {
    setRosterState("loading");
    setRosterError("");

    try {
      const data = await request("/api/admin/members");
      setRoster(data);
      setRosterState("ready");
    } catch (error) {
      setRosterError(error.message);
      setRosterState("error");
    }
  }, []);

  useEffect(() => {
    // Ростер нужен только вкладкам, которые его показывают: на «СВОДКЕ»
    // и «ЗАЯВКАХ» его загрузка (в проде до ~35 с) только мешала бы.
    const needsRoster = ["members", "reprimands", "points"].includes(tab);
    if (!needsRoster || rosterState !== "idle") return;
    loadRoster();
  }, [tab, rosterState, loadRoster]);

  const patchMember = useCallback((memberId, patch) => {
    setRoster((current) => {
      if (!current) return current;
      return {
        ...current,
        members: current.members.map((member) => (member.id === memberId ? { ...member, ...patch } : member))
      };
    });
  }, []);

  const silentRosterReload = useCallback(async () => {
    try {
      const data = await request("/api/admin/members");
      setRoster(data);
    } catch {
      // The points screen already reports award errors; a stale roster is not fatal.
    }
  }, []);

  const activeTab = tabs.find((entry) => entry.id === tab) || tabs[0];

  return (
    <div className="console">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-logo" src={emblemUrl} alt="NSWDG" width="34" height="34" />
          <div>
            <strong>NSWDG</strong>
            <small>ПАНЕЛЬ ПЕРСОНАЛА</small>
          </div>
        </div>

        <nav className="tabs" aria-label="Разделы панели">
          {tabs.map((entry, index) => (
            <button
              key={entry.id}
              type="button"
              className={tab === entry.id ? "tab tab-on" : "tab"}
              aria-current={tab === entry.id ? "page" : undefined}
              onClick={() => switchTab(entry.id)}
            >
              <span className="tab-index">{String(index + 1).padStart(2, "0")}</span>
              <span className="tab-label">{entry.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="btn btn-sm" onClick={onLogout}>ВЫЙТИ ИЗ ПАНЕЛИ</button>
        </div>
      </aside>

      <main className="work">
        <header className="work-head">
          <div>
            <span className="mono label">NSWDG · ПАНЕЛЬ ПЕРСОНАЛА</span>
            <h1>{activeTab.label}</h1>
            <p className="work-hint">{activeTab.hint}</p>
          </div>
          <div className="work-user">
            <span className="work-badge mono">DISCORD · OAUTH2</span>

            <div className="user-chip">
              {user?.avatar && user?.id ? (
                <img
                  src={`https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${String(user.avatar).startsWith("a_") ? "gif" : "png"}?size=64`}
                  alt=""
                  width="26"
                  height="26"
                />
              ) : (
                <span className="user-avatar">{(user?.name || "NS").slice(0, 2).toUpperCase()}</span>
              )}
              <div>
                <strong>{user?.name || "Персонал"}</strong>
                <small>{`ID ${user?.id || "—"}`}</small>
              </div>
            </div>

            <button type="button" className="chip" onClick={onLogout}>ВЫЙТИ</button>
          </div>
        </header>

        {tab === "summary" ? <SummaryTab onOpenTab={switchTab} /> : null}

        {tab === "applications" ? <ApplicationsTab /> : null}

        {tab === "members" ? (
          <MembersTab
            roster={roster}
            state={rosterState}
            error={rosterError}
            onReload={loadRoster}
            onPatchMember={patchMember}
            initialSelectedId={memberFocus}
            onOpenReprimands={openReprimandsFor}
          />
        ) : null}

        {tab === "reprimands" ? (
          <ReprimandsTab
            roster={roster}
            rosterState={rosterState}
            onReloadRoster={silentRosterReload}
            initialMemberId={reprimandTarget}
            onOpenMember={openMemberProfile}
          />
        ) : null}

        {tab === "points" ? (
          <PointsTab roster={roster} rosterState={rosterState} onReloadRoster={silentRosterReload} />
        ) : null}

        {tab === "announcements" ? <AnnouncementsTab onOpenTab={switchTab} /> : null}

        {tab === "reports" ? <ReportsTab /> : null}

        {tab === "audit" && canSeeAudit ? <AuditTab /> : null}
      </main>
    </div>
  );
}

import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import Admin from "./Admin.jsx";
import emblemUrl from "./DEVGRU.webp";
import "./admin.css";

const DISCORD_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path
      fill="currentColor"
      d="M20.32 4.57A19.8 19.8 0 0 0 15.4 3.1a13.9 13.9 0 0 0-.63 1.3 18.3 18.3 0 0 0-5.53 0 13.9 13.9 0 0 0-.64-1.3 19.7 19.7 0 0 0-4.92 1.48C.6 9.05-.25 13.42.17 17.73a19.9 19.9 0 0 0 6.03 3.06c.48-.66.9-1.36 1.27-2.1a12.9 12.9 0 0 1-2-.97c.17-.12.33-.25.49-.38a14.2 14.2 0 0 0 12.08 0c.16.13.32.26.49.38-.64.38-1.31.7-2 .97.36.74.79 1.44 1.27 2.1a19.8 19.8 0 0 0 6.03-3.06c.5-4.99-.83-9.32-3.51-13.16ZM8.01 15.15c-1.18 0-2.15-1.09-2.15-2.42 0-1.34.95-2.43 2.15-2.43 1.21 0 2.18 1.1 2.16 2.43 0 1.33-.95 2.42-2.16 2.42Zm7.98 0c-1.18 0-2.15-1.09-2.15-2.42 0-1.34.95-2.43 2.15-2.43 1.21 0 2.18 1.1 2.16 2.43 0 1.33-.95 2.42-2.16 2.42Z"
    />
  </svg>
);

/**
 * Если в Discord зарегистрирован корень сайта, код возврата приходит на "/".
 * Молча перебрасываем его на API-роут, чтобы вход работал с любым из адресов.
 */
const oauthBounce = () => {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("code") || !params.has("state")) return false;
  window.location.replace(`/api/auth/callback${window.location.search}`);
  return true;
};

const fetchSession = async () => {
  let response;
  try {
    response = await fetch("/api/auth/session", {
      credentials: "same-origin",
      headers: { Accept: "application/json" }
    });
  } catch {
    throw new Error("Сервер панели не отвечает. Проверьте соединение и повторите попытку.");
  }

  const data = await response.json().catch(() => ({}));
  if (response.ok && data?.ok && data?.user) return data;

  // Сервер (или хостинг) может ответить иначе, чем ожидает клиент — например,
  // Vercel при отсутствии функции возвращает { code, message }. Никогда не
  // протаскиваем произвольные поля в объект, который потом может попасть в
  // рендер; собираем понятное текстовое сообщение об ошибке.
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
  return { ok: false, configured: data?.configured !== false, error: message };
};

function AuthGate() {
  const [state, setState] = useState("checking");
  const [user, setUser] = useState(null);
  const [error, setError] = useState("");
  const [configured, setConfigured] = useState(true);

  const check = useCallback(async () => {
    setState("checking");
    setError("");

    try {
      const data = await fetchSession();
      setConfigured(data.configured !== false);

      if (data.ok) {
        setUser(data.user);
        setState("in");
        return;
      }

      setUser(null);
      setState("out");
      const errorMessage =
        typeof data.error === "string" ? data.error : data.error ? JSON.stringify(data.error) : "";
      if (errorMessage && errorMessage !== "Требуется вход через Discord.") setError(errorMessage);
    } catch (failure) {
      setState("out");
      setConfigured(true);
      setError(failure.message);
    }
  }, []);

  useEffect(() => { check(); }, [check]);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch {
      /* cookie всё равно истечёт */
    }
    setUser(null);
    setState("out");
  }, []);

  if (state === "in") {
    return <Admin user={user} onLogout={logout} />;
  }

  return (
    <div className="auth-shell">
      <section className="auth-visual">
        <div className="auth-visual-grid" aria-hidden="true" />
        <header className="auth-brand">
          <img src={emblemUrl} alt="Эмблема NSWDG" width="52" height="52" />
          <div>
            <strong>NSWDG</strong>
            <span>NAVAL SPECIAL WARFARE DEVELOPMENT GROUP</span>
          </div>
        </header>

        <div className="auth-visual-body">
          <p className="auth-kicker mono">ЗАКРЫТЫЙ КОНТУР · ПЕРСОНАЛ</p>
          <h1 className="auth-visual-title">Штаб<br />подразделения</h1>
          <p className="auth-visual-lead">
            Заявки, состав, дисциплина, баллы и ивенты — единый пульт управления,
            доступный только подтверждённым аккаунтам Discord.
          </p>
        </div>

        <ul className="auth-marks">
          <li><span className="mono">01</span> Заявки кандидатов</li>
          <li><span className="mono">02</span> Личный состав и роли</li>
          <li><span className="mono">03</span> Выговоры и баллы</li>
          <li><span className="mono">04</span> Ивенты и рапорты</li>
        </ul>
      </section>

      <main className="auth-panel">
        <div className="auth-card">
          <span className="auth-card-tag mono">АВТОРИЗАЦИЯ</span>
          <h2>Вход в панель</h2>
          <p className="auth-card-lead">
            Пароля нет. Панель открывается через Discord — доступ получают только
            аккаунты из списка персонала.
          </p>

          {state === "checking" ? (
            <div className="auth-loading" role="status">
              <span className="auth-spinner" aria-hidden="true" />
              <span className="mono">ПРОВЕРЯЕМ СЕССИЮ…</span>
            </div>
          ) : (
            <>
              {error ? <p className="alert" role="alert">{String(error)}</p> : null}

              {!configured ? (
                <p className="alert alert-warn" role="alert">
                  Вход через Discord ещё не настроен: на сервере нет
                  DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET. Добавьте переменные окружения —
                  и кнопка ниже заработает.
                </p>
              ) : null}

              <a
                className={configured ? "auth-discord" : "auth-discord auth-discord-off"}
                href={configured ? "/api/auth/login" : undefined}
                aria-disabled={configured ? undefined : "true"}
                onClick={configured ? undefined : (event) => event.preventDefault()}
              >
                {DISCORD_ICON}
                <span>ВОЙТИ ЧЕРЕЗ DISCORD</span>
              </a>

              <button type="button" className="auth-retry" onClick={check}>
                ПРОВЕРИТЬ СНОВА
              </button>

              <div className="auth-hint">
                <span className="mono">НЕТ ДОСТУПА?</span>
                <p>
                  Войдите один раз — сервер покажет ваш Discord ID. Передайте его
                  ответственному: он добавит ID в <code>ADMIN_DISCORD_IDS</code>.
                </p>
              </div>
            </>
          )}

          <footer className="auth-footer">
            <span className="mono">NSWDG · {new Date().getFullYear()}</span>
            <span className="mono">SESSION · COOKIE / OAuth2</span>
          </footer>
        </div>
      </main>
    </div>
  );
}

if (!oauthBounce()) {
  createRoot(document.getElementById("admin-root")).render(
    <StrictMode>
      <AuthGate />
    </StrictMode>
  );
}

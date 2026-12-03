# NSWDG — штаб подразделения

Закрытая панель персонала: заявки кандидатов, личный состав, роли, выговоры,
баллы, ивенты и рапорты. Фронтенд — React + Vite, API — `/api/*`
(локально его обслуживает Vite-мидлварь, на хостинге — Vercel-функция).

## Вход

Пароля нет. Панель открывается только через **Discord OAuth2**:

1. Discord отдаёт серверу ID аккаунта.
2. Сервер сверяет ID со списком `ADMIN_DISCORD_IDS` (или с ролью `ADMIN_ROLE_ID`).
3. В браузер ставится подписанная HttpOnly cookie сессии на 12 часов.

Ни пароля, ни токенов Discord в клиентском бандле и в `localStorage` нет —
все секреты живут в переменных окружения сервера.

## Запуск локально

```bash
npm install
npm run dev      # http://localhost:5174
npm test         # тесты вложений и рапортов
```

Локального обхода нет: панель всегда требует вход через Discord.

Права проверяются по порядку:

1. `ADMIN_DISCORD_IDS` — точный список ID.
2. `ADMIN_ROLE_ID` — роль на сервере (нужны `DISCORD_GUILD_ID` + `DISCORD_BOT_TOKEN`).
3. Пока ни список, ни роль не заданы — стартовый доступ для тех, у кого на
   сервере есть «Администратор» или «Управление сервером». Это позволяет войти
   сразу после деплоя; как только добавлен первый ID, правило отключается.

Если доступа нет, страница входа покажет ваш Discord ID — добавьте его в
`ADMIN_DISCORD_IDS` и войдите снова.

## Настройка Discord-приложения

1. <https://discord.com/developers/applications> → **New Application**.
   Если приложение уже есть — сразу к шагу 2.
2. **OAuth2 → Redirects** — добавьте оба адреса:
   - `http://localhost:5174/api/auth/callback`
   - `http://127.0.0.1:5174/api/auth/callback`
   - `https://ваш-домен.vercel.app/api/auth/callback`
3. **OAuth2** → скопируйте **Client ID** и **Client Secret**.
4. **Bot** → **Reset Token** (для состава, ролей и ЛС) и включите
   **Server Members Intent**.

## Переменные окружения

Локально — `.env` (в `.gitignore`), на Vercel — Project → Settings → Environment
Variables. Полный список с комментариями: `.env.example`.

Обязательные для входа:

| Переменная | Зачем |
| --- | --- |
| `DISCORD_CLIENT_ID` | OAuth2-приложение |
| `DISCORD_CLIENT_SECRET` | обмен кода на токен |
| `SESSION_SECRET` | подпись cookie (иначе берётся client secret) |
| `ADMIN_DISCORD_IDS` | ID допущенных аккаунтов через запятую |

Дополнительно:

- `ADMIN_ROLE_ID` — доступ по роли на сервере (нужны `DISCORD_GUILD_ID` и `DISCORD_BOT_TOKEN`).
- `PUBLIC_SITE_URL`, `DISCORD_REDIRECT_URI` — если адрес возврата не выводится из запроса.
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` — база панели. **На Vercel обязательны.**
- `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, каналы журналов — состав, роли, логи.

Найти свой Discord ID: Настройки → Advanced → Developer Mode → правый клик по
профилю → «Копировать ID пользователя». Если доступа нет, страница входа сама
покажет ваш ID.

## Хостинг на Vercel

1. Импортируйте репозиторий; framework определится как Vite (`vercel.json` уже в проекте).
2. Добавьте переменные окружения из таблицы выше.
3. Deploy. Функция `api/[...route].js` обслуживает `/api/auth/*` и `/api/admin/*`,
   статика собирается в `dist`.
4. В Discord Redirects пропишите боевой `https://домен/api/auth/callback`.

Без `UPSTASH_REDIS_REST_URL`/`TOKEN` панель откроется, но разделы с данными
вернут ошибку хранилища: на Vercel нет постоянной файловой системы.

## Журнал действий

Вкладка «ЖУРНАЛ» пишет, кто и что менял: вход и выход, статусы и удаление
заявок, роли, баллы, выговоры, ивенты, рапорты и сводки
в Discord. Хранятся последние 1000 записей (`devgru:audit` в Redis или
`data/audit.json` локально).

Видеть журнал могут только аккаунты из `AUDIT_VIEWER_IDS` (если список пуст —
все из `ADMIN_DISCORD_IDS`); остальным сотрудникам вкладка не показывается,
а `GET /api/admin/audit` отвечает `403`.

Выход из панели гасит сессию на сервере (метка `devgru:session-revocations`
в Redis или `data/sessions.json` локально), поэтому после выхода старые cookie
больше не работают и открыть панель можно только заново войдя через Discord.

## Безопасность

- API без валидной сессии отвечает `401`; чужой `Origin` для изменяющих
  запросов отклоняется (`403`).
- Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` на HTTPS, срок 12 часов.
- Кнопка «Выйти» стирает cookie.
- Секреты читаются только на сервере (`server/*`), в бандл не попадают.
- `data/` и `.env` в `.gitignore` — не коммитьте реальные данные и ключи.

## Структура

```
api/[...route].js   Vercel-функция: /api/*
server/auth.js      Discord OAuth2, сессии, допуск
server/router.js    маршруты API + проверка сессии
server/admin.js     обработчики разделов панели
server/store.js     Upstash Redis или локальные data/*.json
server/db.js        участники, баллы, выговоры, ивенты, рапорты
src/main.jsx        экран входа через Discord
src/Admin.jsx       панель
src/admin.css       оформление
```

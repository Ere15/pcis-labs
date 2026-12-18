# Лабораторная работа № 2 — авторизация средствами Keycloak

Учебное приложение с OAuth 2.0 / OpenID Connect и кластером Keycloak из двух реплик:
**React (Vite) + nginx → Node.js BFF (confidential OIDC-клиент) → PostgreSQL**, аутентификация — через **Keycloak × 2** с общей БД и распределённым кэшем Infinispan.

## Состав

- `docs/report.md`, `docs/report.docx`, `docs/report.pdf` — отчёт на 10 страницах по шаблону ГУАП (титульный лист, содержание, введение, два раздела, заключение, список использованных источников; Times New Roman 12 пт, интервал 1,5, поля 30/15/20/20 мм); раздел 2.4 «Практическая реализация стенда» и рисунок 1 со скриншотами формы входа Keycloak и интерфейса приложения (`docs/images/`).
- `app/frontend/` — React + Vite в nginx; проксирует `/api/` в BFF, а `/realms/`, `/resources/`, `/js/`, `/admin/` — в Keycloak (round-robin между репликами).
- `app/bff/` — Node.js/Express: Authorization Code + PKCE, проверка ID/access-токенов по JWKS, HttpOnly-сессия, заметки и админ-панель.
- `app/keycloak/realm-pcis.json` — realm `pcis`: клиент `pcis-web` (confidential, PKCE S256), роли `app-user`/`app-admin`, тестовые пользователи.
- `app/db/init.sql` — создание БД `keycloak` и `appdb`, таблиц `users` и `notes`.
- `app/docker-compose.yml` — PostgreSQL, `keycloak1`, `keycloak2`, BFF, frontend.

## Быстрый запуск

Требования: Docker Engine и Docker Compose v2. Проверено на Docker 26.1.5 / Compose 2.26.1.

```bash
cd lab2-keycloak/app
docker compose up -d --build
```

Первый запуск Keycloak занимает около минуты. Дождитесь статуса `healthy`:

```bash
docker compose ps
curl -s http://localhost:8080/api/health
curl -s http://localhost:8080/realms/pcis/.well-known/openid-configuration | head -c 400
```

Откройте приложение: <http://localhost:8080>. Консоль администратора Keycloak: <http://localhost:8080/admin/>.

### Тестовые учётные записи

| Где | Логин / пароль | Роли / назначение |
|---|---|---|
| Приложение (realm `pcis`) | `alice` / `alice` | `app-user` — только собственные заметки |
| Приложение (realm `pcis`) | `admin` / `admin` | `app-user`, `app-admin` — все заметки, список пользователей |
| Консоль Keycloak (realm `master`) | `admin` / `admin` | bootstrap-администратор Keycloak |

Пользователь `admin` realm `pcis` и bootstrap-администратор `admin` в `master` — разные учётные записи с одинаковым демо-паролем.

## Как проходит вход (что проверить)

1. Нажмите «Войти через Keycloak» — BFF создаёт `state`, `nonce`, PKCE `code_verifier/challenge` и перенаправляет браузер на `/realms/pcis/protocol/openid-connect/auth` (через nginx, который балансирует реплики).
2. Войдите, например, `alice / alice`. Keycloak возвращает браузер на `http://localhost:8080/api/auth/callback?code=...&state=...`.
3. BFF проверяет `state`, обменивает код на токены **по внутреннему адресу** (`http://frontend/realms/pcis/protocol/openid-connect/token`), проверяет подпись ID-токена и access-токена по JWKS, `iss`, `aud`, `exp`, `nonce`, извлекает роли `realm_access.roles`, сохраняет/обновляет пользователя в таблице `users` и ставит HttpOnly-cookie `session` (собственный JWT BFF). Токены Keycloak браузеру не отдаются.
4. API: `GET /api/me`, `GET/POST /api/notes`, `DELETE /api/notes/:id`, `GET /api/admin/users` (только `app-admin`). Для `alice` админ-эндпоинт возвращает 403; `admin` видит все заметки и список пользователей.
5. Выход: `/api/auth/logout` очищает cookie и перенаправляет на Keycloak logout с `id_token_hint`; Keycloak завершает SSO-сессию и возвращает на главную.

## Проверка двух реплик Keycloak

Обе реплики (`keycloak1`, `keycloak2`) подключены к одной БД PostgreSQL и образуют кластер кэшей Infinispan (`KC_CACHE=ispn`, `KC_CACHE_STACK=jdbc-ping`, обнаружение через общую БД). В логах видно единое представление кластера:

```bash
docker compose logs keycloak1 keycloak2 | grep -i "cluster view\|ISPN000094"
```

Остановите одну реплику и убедитесь, что вход продолжает работать через вторую:

```bash
docker compose stop keycloak1
curl -s http://localhost:8080/realms/pcis/.well-known/openid-configuration >/dev/null && echo "Keycloak доступен"
# В браузере (или в другом окне) войдите под alice / alice — вход проходит через keycloak2
docker compose start keycloak1
```

При остановленной `keycloak1` nginx автоматически пробует следующую реплику (`max_fails=2 fail_timeout=5s`). Проверено: вход под `alice` при остановленной `keycloak1` проходит, данные и роли корректны; после возврата реплика снова становится `healthy`. В production-кластере с балансировщиком полезны sticky sessions (см. реферат), но корректность обеспечивается общей БД и распределённым кэшем.

## Остановка, данные и сброс

- `docker compose down` — сохраняет том `pgdata` (пользователи, заметки, БД Keycloak).
- `docker compose down -v` — полный сброс; при следующем `up` заново выполняются `db/init.sql` и импорт realm `pcis`. Если меняли `realm-pcis.json`, после сброса данные Keycloak пересоздадутся из файла.
- Логи: `docker compose logs -f keycloak1 keycloak2 bff frontend`.

## Безопасность и ограничения демо

- Все пароли, `client_secret` (`pcis-web-secret`) и `SESSION_SECRET` — демонстрационные; для production задайте свои значения и секреты, включите HTTPS (`KC_HOSTNAME=https://...`, `COOKIE_SECURE=true`), уберите bootstrap-администратора после первичной настройки.
- Приложение использует схему BFF: браузер не получает access/refresh-токены, а сессия BFF — подписанный HttpOnly JWT. В production добавьте CSRF-защиту для изменяющих запросов (SameSite=Lax уже используется), ротацию сессий привилегий и аудит.
- В compose нет внешнего балансировщика с sticky sessions и внешнего Infinispan: две реплики работают в одной Docker-сети через `jdbc-ping`. Для нескольких площадок нужна multi-site/внешняя схема (описана в реферате).
- `postgres` в этой лаборатории — одиночная БД для Keycloak и приложения; отказоустойчивость самой БД моделируется в лабораторной работе № 1.

## Реферат

Основной текст: [`docs/report.md`](docs/report.md); для сдачи — [`docs/report.pdf`](docs/report.pdf) и [`docs/report.docx`](docs/report.docx). Страниц в PDF: 10 (≤ 10), оформление по шаблону ГУАП (`shablon_1.dotx`, 2026): титульный лист «Отчет о лабораторной работе», содержание с номерами страниц, введение, разделы 1–2, заключение, список использованных источников. На титульном листе оставлены поля для заполнения: номер кафедры, группа, ФИО студента и преподавателя. Темы: OAuth 2.0 и его устройство, соответствие Keycloak (OIDC, grants, endpoints, токены), интеграция с LDAP/AD и внешними IdP, запуск нескольких реплик (общая БД, Infinispan/jdbc-ping, HAProxy/nginx, health-проверки), расчёт ресурсов от числа пользователей и типа хэш-функции (Argon2/PBKDF2), архитектура лабораторного приложения.

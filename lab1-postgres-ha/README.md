# Лабораторная работа № 1 — отказоустойчивость PostgreSQL

Учебное приложение и моделирование отказоустойчивого кластера PostgreSQL в Docker Compose:
**React (Vite) + nginx → Node.js BFF → HAProxy → Patroni (3 узла PostgreSQL 16) + etcd (3 узла)**.

## Состав

- `docs/report.md`, `docs/report.docx`, `docs/report.pdf` — отчёт на 10 страницах по шаблону ГУАП (титульный лист, содержание, введение, два раздела, заключение, список использованных источников; Times New Roman 12 пт, интервал 1,5, поля 30/15/20/20 мм); раздел 2.4 «Практическая реализация стенда» и рисунки 1–2 со скриншотами работающего стенда (`docs/images/`).
- `app/frontend/` — React + Vite, собирается в nginx-образ; отдаёт интерфейс и проксирует `/api/` в BFF.
- `app/bff/` — Node.js/Express BFF: CRUD заметок и `/api/health` со сведениями о текущем primary.
- `app/patroni/` — образ Patroni 4.0.4 на базе `postgres:16-bookworm`, шаблон `patroni.yml.tpl`, скрипт `post_init.sh`.
- `app/haproxy/haproxy.cfg` — TCP-балансировщик, проверяет Patroni REST `/primary` (порт 8008) и направляет трафик только лидеру; страница статистики на `8404`.
- `app/docker-compose.yml` — 3 × etcd, 3 × Patroni/PostgreSQL, HAProxy, BFF, frontend.

## Быстрый запуск

Требования: Docker Engine и Docker Compose v2 (Linux, macOS, Windows с WSL2). Проверено на Docker 26.1.5 / Compose 2.26.1.

```bash
cd lab1-postgres-ha/app
docker compose up -d --build
```

Первая сборка занимает несколько минут (скачиваются образы и ставится Patroni). Готовность проверьте:

```bash
docker compose ps                        # все сервисы Up, patroni* healthy
curl http://localhost:8080/api/health    # {"status":"ok","db":{...}}
```

Откройте приложение: <http://localhost:8080>. Статистика HAProxy: <http://localhost:8404>.

Пример API:

```bash
curl -s http://localhost:8080/api/health
curl -s -X POST http://localhost:8080/api/items \
  -H 'Content-Type: application/json' \
  -d '{"title":"Проверка","body":"Данные переживут failover"}'
curl -s http://localhost:8080/api/items
```

Поля ответа `/api/health`: `server_addr` — IP контейнера Patroni, к которому HAProxy направил соединение (меняется после переключения), `in_recovery` — признак реплики, `version`, `database`, `item_count`.

## Проверка отказоустойчивости

Посмотреть кластер (выполнять на любом узле Patroni):

```bash
docker compose exec patroni1 /opt/patroni/bin/patronictl -c /tmp/patroni.yml list
```

Должно быть три участника: один `Leader / running`, два `Replica / streaming`.

### Аварийный failover (остановка лидера)

1. Узнайте имя лидера из вывода `patronictl list` (например, `patroni3`).
2. Остановите его: `docker compose stop patroni3`.
3. Подождите 30–40 секунд (в конфигурации `ttl: 30`, `loop_wait: 10`): Patroni выберет нового лидера, HAProxy переключит трафик.
4. Проверьте: `curl -s http://localhost:8080/api/health` — `server_addr` изменился, `status: ok`, созданные записи на месте.
5. Верните узел: `docker compose start patroni3`; через ~15 секунд он догонит кластер как `Replica / streaming` (при необходимости Patroni выполнит `pg_rewind`).

Фактический результат проверки в этой среде: после остановки `patroni3` восстановление заняло ~32 с, новый primary — `patroni2`, запись `id=1` сохранилась; после возврата `patroni3` запускается как реплика.

### Плановое переключение (switchover)

```bash
docker compose exec patroni1 /opt/patroni/bin/patronictl -c /tmp/patroni.yml switchover \
  --leader patroni2 --candidate patroni1 --force
```

После switchover `patroni1` становится лидером, а бывший лидер автоматически перезапускается репликой; `/api/health` показывает новый адрес.

## Остановка, данные и сброс

- `docker compose stop` / `start` — сохраняет тома и состояние кластера.
- `docker compose down` — удаляет контейнеры и сеть, **тома с данными и etcd сохраняются** (повторный `up -d` поднимает существующий кластер).
- `docker compose down -v` — полный сброс: удаляет данные PostgreSQL и etcd, при следующем `up` кластер инициализируется заново (`post_init.sh` создаст роль `app`, БД `appdb` и таблицу `items`).

Если после ручного вмешательства в тома кластер не сходится по консенсусу, выполните `docker compose down -v && docker compose up -d`.

## Эксплуатация и резервное копирование

- Логи: `docker compose logs -f patroni1 haproxy bff`.
- Проверка статуса HAProxy: `curl http://localhost:8404/` (backend `postgres_primary`, состояние `patroni1..3`).
- Ручной логический бэкап через HAProxy (подключение всегда идёт к текущему лидеру):
  ```bash
  docker compose exec -T patroni1 env PGPASSWORD=app pg_dump -h haproxy -U app appdb > backup.sql
  ```
  Восстановление — в отдельную БД/инстанс; для PITR в production используйте `pgBackRest`/`WAL-G` и архив WAL (подробно — в реферате).
- Параметры Patroni заданы в `app/patroni/patroni.yml.tpl`: `synchronous_mode: false` (асинхронная репликация; поменяйте на `true`/`synchronous_mode_strict` для RPO = 0 с учётом риска блокировки записи), `ttl: 30`, `maximum_lag_on_failover: 1048576`. После изменения шаблона требуется пересборка образа Patroni и пересоздание кластера (`docker compose up -d --build --force-recreate`), для существующего кластера параметры DCS меняются через `patronictl edit-config`.
- HAProxy проверяет `GET /primary`: 200 возвращает только лидер, поэтому при отказе реплик и смене лидера приложение не требует изменения строки подключения (`postgres://app:app@haproxy:5432/appdb`).
- Учётные данные (`postgres`, `app`, `replicator`) — демонстрационные; для production замените пароли и включите TLS.

## Ограничения лабораторной модели

- Один etcd-кластер и три Patroni-узла работают на одном Docker-хосте: моделируется логика кворума, выборов и HAProxy, но не реальный отказ физического сервера/ЦОД.
- Backend-репликация идёт в пределах одной Docker-сети; для геораспределённого сценария и CDC смотрите разделы реферата.
- VIP Manager/keepalived в compose не включён: HAProxy — единая точка входа, для production нужен второй HAProxy + VIP/keepalived или `vip-manager`.

## Реферат

Основной текст: [`docs/report.md`](docs/report.md); для сдачи — [`docs/report.pdf`](docs/report.pdf) и [`docs/report.docx`](docs/report.docx). Страниц в PDF: 10 (≤ 10), оформление по шаблону ГУАП (`shablon_1.dotx`, 2026): титульный лист «Отчет о лабораторной работе», содержание с номерами страниц, введение, разделы 1–2, заключение, список использованных источников. На титульном листе оставлены поля для заполнения: номер кафедры, группа, ФИО студента и преподавателя. Темы: одиночная инсталляция с СХД, бэкапы и PITR, master–replica, Patroni + etcd + HAProxy + VIP Manager, геораспределённые primary–standby и CDC, конфликты и действия администраторов, обслуживание и переключение primary, российские дистрибутивы (Postgres Pro/BiHA, Tantor, др.).

# FlashMart Observability

FlashMart is a small flash-sale shop built as the target system for a production-style observability
stack: Prometheus metrics, Grafana dashboards, logs in Loki, traces in Tempo, SLO-based alerting
through Alertmanager, a staging environment on AWS built with Terraform, and game days (simulated
incidents) with blameless postmortems.

## The problem

A flash sale is the hardest hour of a small shop: traffic jumps tenfold for a few minutes, stock is
limited, payments go through a third party, and prices change while pages are cached on a CDN. The
failures that matter are the ones a customer notices: pages that do not load, orders that fail,
payments that are taken but never confirmed, more items sold than exist, an old price on the CDN.
This project builds the shop with those failure modes in mind, measures them as SLIs, alerts on the
SLOs instead of on raw CPU, and rehearses each incident with a runbook and a postmortem.

Version 1 keeps two weaknesses on purpose, for the game days: there is no `CHECK (available >= 0)`
constraint (GD-3, oversell) and the payment call waits up to 10 seconds (GD-2). The fixes are ready
on the `fix/gdN-*` branches and are merged only after the matching game day.

## Architecture

```mermaid
flowchart LR
  user([Browser]) --> cf[CloudFront<br/>staging only]
  cf --> caddy
  user -. local .-> caddy[Caddy gateway]
  caddy -->|/api/*| api[api<br/>Express]
  caddy -->|/pay/*| pay[payment-mock]
  caddy -->|everything else| web[web<br/>Next.js]
  web -->|SSR| api
  api --> pg[(PostgreSQL)]
  api --> redis[(Redis<br/>cache, rate limit, queues)]
  api -->|create session| pay
  pay -->|signed callback| api
  redis --> worker[worker<br/>BullMQ]
  worker --> pg
  worker -->|e-mail| mail[Mailpit / SMTP]
  worker -->|invalidation| cf
  worker -->|revalidate| web

  subgraph obs [Observability]
    prom[Prometheus] --> am[Alertmanager]
    am --> tg([Telegram])
    am -->|Watchdog heartbeat| hc([healthchecks.io])
    alloy[Alloy] --> loki[Loki]
    tempo[Tempo]
    graf[Grafana]
  end
  prom -. scrape .-> api & web & worker & pay & caddy
  alloy -. container logs .-> api & web & worker & pay & caddy
  api & worker & pay -. OTLP traces .-> tempo
  graf --> prom & loki & tempo
```

- **Local** (Docker Compose, `deploy/compose/`): everything on one machine, ports on `127.0.0.1` only.
- **AWS** (`ap-southeast-1`, `deploy/terraform/`): two `t4g.medium` hosts. Staging runs Caddy, the
  apps, PostgreSQL, Redis and the exporters behind CloudFront (origin protected by a secret header);
  the monitoring host runs Prometheus (`ec2_sd_configs`, 30 days), Loki on S3, Tempo, Grafana,
  Alertmanager, the synthetic checkout and the freshness exporter. No admin port is open to the
  Internet: Grafana and Prometheus are reached through SSM port forwarding. Both hosts stop at 23:00
  every day.

Details: [docs/architecture.md](docs/architecture.md) (Vietnamese) and the
[architecture decision records](docs/adr/).

## What is measured

| Signal | What | Where |
|---|---|---|
| RED per service | `http_server_request_duration_seconds` for web, api, payment-mock, and Caddy's own metrics | Dashboard Service overview |
| Business | orders created and paid, revenue, checkout rejections by reason, stock, payment callbacks by result | Dashboard Business |
| Queues | `flashmart_queue_oldest_waiting_seconds` (jobs in `wait` only), job failures, enqueue failures | Dashboard Service overview, alert `QueueBacklog` |
| Payment | sessions completed at the gateway, confirmation time, duplicate and invalid-signature callbacks | Dashboards Business and SLO |
| CDN freshness | `flashmart_cdn_stale_seconds` from `apps/freshness-exporter` (CDN price compared with the origin) | Alert `CdnContentStale` |
| Dependencies | postgres_exporter, redis_exporter, blackbox probes of the main URLs | Dashboard Dependencies |
| Hosts and containers | node_exporter, cAdvisor (only the `flashmart` project's containers are kept) | Dashboard Infrastructure |
| Synthetic checkout | a k6 journey (browse, order, pay) every few minutes | Alerts `SyntheticCheckoutFailing`, `SyntheticCheckoutStale` |
| Logs | one JSON line per business event with an `event` field, redacted twice (pino, then Alloy) | Dashboard Logs (Loki) |
| Traces | OpenTelemetry for api, worker and payment-mock, trace id in the log lines | Tempo |
| Delivery (DORA) | deploys, lead time from commit to deploy, failed deploys, time to restore | Dashboard DORA |
| Telemetry cost | series per job, log bytes per service | Dashboards Meta-monitoring and Telemetry usage |

Six SLOs over 30 days ([docs/slo.md](docs/slo.md)): browse availability 99.5% and latency (95% under
250 ms), checkout availability 99% and latency (95% under 1 s), payment confirmation within 2 minutes
99%, CDN content fresh within 2 minutes 99%. Burn-rate alerts use two windows (14.4 over 1 h and
5 min, 6 over 6 h and 30 min).

In the repository today: 33 alerts in 13 rule files with 70 `promtool` test cases, one runbook per
alert (34 runbooks), 9 provisioned dashboards with 164 queries checked by `npm run check:dashboards`.

## Quick start with Docker (about 10 minutes)

Requirements: Docker Desktop with the WSL 2 backend (or a Linux engine with Compose v2), Node.js 26
(`.nvmrc`), Git, and k6 2.4.0 for steps 3 and 5 (or its pinned image, command in step 3). Pinned
versions: [docs/versions.md](docs/versions.md). Commands are for PowerShell from the repository
root. They call `npm.cmd`: in Windows PowerShell 5.1 the default execution policy blocks `npm`
(`npm.ps1 cannot be loaded because running scripts is disabled`); in PowerShell 7, Linux or macOS
plain `npm` works too. The full guide, ports and troubleshooting are in
[deploy/compose/README.md](deploy/compose/README.md).

1. Install the tools used by the checks, then create `.env` (it is in `.gitignore`; never commit or
   print it):

   ```powershell
   npm.cmd ci
   Copy-Item .env.example .env
   # Run this 4 times and paste one value each after JWT_SECRET=, PAYMENT_HMAC_SECRET=,
   # REVALIDATE_TOKEN= and GRAFANA_ADMIN_PASSWORD= in .env:
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   # Also in .env: change PROMETHEUS_MODE=dev to PROMETHEUS_MODE=full (step 4 runs everything in Docker).
   npm.cmd run check:compose-env   # must end with 0 problem(s)
   ```

   `check:compose-env` compares `deploy/compose/compose.yaml` with `.env.example` and the config of
   each app. It does not read `.env`, so it ends with `0 problem(s)` even while the 4 secrets are
   still empty; a missing secret shows up in step 2, when its service does not start.

   PostgreSQL and Grafana keep the password they were created with in their volume
   (`flashmart_postgres-data`, `flashmart_grafana-data`): a new `.env` with other values does not
   change it, and the old volume then refuses the new password. After changing
   `GRAFANA_ADMIN_PASSWORD`, reset it with
   `docker exec flashmart-grafana-1 sh -c 'grafana cli --homepath /usr/share/grafana admin reset-admin-password $GF_SECURITY_ADMIN_PASSWORD'`,
   or remove only that volume after step 6 with `docker volume rm flashmart_grafana-data` (the
   dashboards come back from Git). After changing `POSTGRES_PASSWORD`, put the old value back, or
   remove only `flashmart_postgres-data` the same way, which deletes the orders (the next start
   migrates and seeds again).

2. Build and start the shop. The first build took about 5 minutes on the team's machine; later runs
   reuse the cached layers.

   ```powershell
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile app up --build -d --wait
   ```

3. Use it: the shop on <http://127.0.0.1:8080> (always through Caddy), confirmation e-mails in Mailpit
   on <http://127.0.0.1:8025>. Check it:

   ```powershell
   npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180   # 0 failed
   k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/smoke.js
   # Without k6 on the host, the pinned image (Docker Desktop; loadtest/README.md):
   $env:BASE_URL = 'http://host.docker.internal:8080'
   docker compose -f deploy/compose/tools.yaml run --rm k6 run smoke.js
   ```

4. Add the observability stack (`PROMETHEUS_MODE=full` from step 1 makes Prometheus scrape the
   containers; with `dev` it scrapes services on the host):

   ```powershell
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability up --build -d --wait
   ```

   Grafana on <http://127.0.0.1:3001> (user `admin`, password `GRAFANA_ADMIN_PASSWORD`), Prometheus on
   <http://127.0.0.1:9090>, Alertmanager on <http://127.0.0.1:9093>. Leaving `TELEGRAM_BOT_TOKEN`,
   `TELEGRAM_CHAT_ID` and `HEALTHCHECKS_PING_URL` empty, as in `.env.example`, is fine: Alertmanager
   logs one warning and sends nothing, and the alerts only show in Grafana (and on
   <http://127.0.0.1:9090/alerts>). To receive them on Telegram, set the three values
   ([docs/setup/alert-channels.md](docs/setup/alert-channels.md)) and run the same command again.

5. Generate traffic and watch the dashboards for 5 minutes (without `-e DURATION` the baseline runs
   30 minutes):

   ```powershell
   k6 run -e BASE_URL=http://127.0.0.1:8080 -e DURATION=5m loadtest/baseline.js
   # or with the image, in the shell of step 3 (BASE_URL set):
   docker compose -f deploy/compose/tools.yaml run --rm k6 run -e DURATION=5m baseline.js
   ```

6. Stop with `docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability down`.
   The data stays in the named volumes. Never add `-v`: it deletes the database volumes.

## Without Docker (native path)

The team built and tested most of the project on Windows without Docker, which also works for
development:

- PostgreSQL 18, Redis 8 and Mailpit as official binaries on `127.0.0.1`, pointed to with the
  `POSTGRES_*`, `REDIS_URL` and `SMTP_*` variables (the defaults match `.env.example`).
- `npm run db:migrate` and `npm run db:seed`, then each app with `npm run dev -w @flashmart/<app>`
  (`api`, `worker`, `payment-mock`, `web`); Caddy as the official binary with `deploy/caddy/Caddyfile`
  ([deploy/caddy/README.md](deploy/caddy/README.md)).
- Prometheus, Grafana, Loki, Alloy and Tempo as native binaries with the same configuration files:
  [observability/README.md](observability/README.md), section "Native run". node_exporter and
  cAdvisor exist for Linux only.
- Checks: `npm run lint`, `npm run typecheck`, `npm test`, `npm run format:check`, and
  `npm run test:integration` against a PostgreSQL and Redis you own (it uses the `flashmart_test`
  database and Redis database 15).

## Repository map

| Path | Contents |
|---|---|
| `apps/api` | Express API: products, orders with conditional stock update, payment callbacks (HMAC, idempotent), admin, rate limits, audit log |
| `apps/web` | Next.js storefront, checkout, order status, admin page; ISR product pages |
| `apps/worker` | BullMQ jobs: order expiry, confirmation e-mail, CDN invalidation, queue gauges |
| `apps/payment-mock` | Fake payment provider: payment page, signed callbacks, chaos switches |
| `apps/freshness-exporter` | Compares CDN and origin prices, exports staleness |
| `packages/telemetry` | Shared logger, request id, HTTP metrics, health checks, graceful shutdown, chaos switches, tracing |
| `packages/jobs` | Queue names, payload schemas and job options shared by api and worker |
| `packages/dev-tools` | Repository checks (`check:*`), GitHub bootstrap, test helpers |
| `deploy/compose` | Docker Compose for local, overrides for the AWS hosts in `hosts/` |
| `deploy/caddy` | Gateway configuration |
| `deploy/terraform` | AWS: state bucket and budgets (`bootstrap`), network, hosts, CloudFront, schedules, backups |
| `deploy/scripts` | Deploy, rollback, secrets, backup and chaos scripts |
| `observability` | Prometheus rules and tests, Alertmanager, Grafana dashboards, Loki, Alloy, Tempo, blackbox |
| `loadtest` | k6 scripts: smoke, baseline, flash sale, capacity, synthetic checkout |
| `docs` | Plan, architecture, ADRs, specs, SLOs, runbooks, game days, postmortems, QA reports (Vietnamese, except where noted) |

## Operations documents

- Runbooks, one per alert: [docs/runbooks/](docs/runbooks/), plus [restore.md](docs/runbooks/restore.md) for backups.
- SLOs and error budget policy: [docs/slo.md](docs/slo.md).
- Game day checklists: [GD-1 flash sale overload](docs/gamedays/GD-1.md),
  [GD-2 slow payment provider](docs/gamedays/GD-2.md), [GD-3 oversell release](docs/gamedays/GD-3.md),
  [GD-4 stale CDN price](docs/gamedays/GD-4.md), [GD-5 cardinality explosion](docs/gamedays/GD-5.md).
- Postmortem template (English): [docs/postmortems/TEMPLATE.md](docs/postmortems/TEMPLATE.md).
- Incident policy: [docs/incident-policy.md](docs/incident-policy.md). Telemetry policy:
  [docs/telemetry-policy.md](docs/telemetry-policy.md).
- Service catalog (English): [docs/service-catalog.md](docs/service-catalog.md).
- Decision log D1-D68: [docs/decisions.md](docs/decisions.md). Project plan: [docs/plan.md](docs/plan.md).
- Demo video script: [docs/demo-script.md](docs/demo-script.md).

## Status

What ran locally (22/12/2026, four QA waves, reports in [docs/qa/reports/](docs/qa/reports/)):

- The full stack on Docker Desktop: 5 images built, every service healthy, `check:gateway` 13 checks
  with 0 failed, k6 smoke 80 of 80 checks, three browser purchases and one failed payment through
  Playwright.
- Metrics, logs and traces end to end: 20 of 20 Prometheus targets up, 9 dashboards provisioned,
  Loki receiving the logs of every container, traces in Tempo.
- Alerting with a fake receiver in place of Telegram: a PostgreSQL outage drill sent exactly one
  notification (`PostgresDown`, 1 min 27 s after the stop) while inhibition held back the alerts it
  caused; `ServiceDown`, `ProbeFailed`, `SyntheticCheckoutFailing`, `AdminLoginFailuresHigh` and
  `ScrapeSampleLimitHit` fired on real faults.
- The game day tooling on the local stack: chaos switches inert when disabled, `chaos.ps1`, the
  oversell image of GD-3.

What still needs AWS or the owner's accounts:

- Staging and the monitoring host (`terraform apply`), CloudFront, image publishing to GHCR, deploy
  and rollback timings, the destroy and rebuild drill, backups and the restore test. The Terraform
  code passes `fmt`, `validate` and the static checks; none of it has run on AWS yet.
- Real alert channels: Telegram group and bot, healthchecks.io heartbeat and escalation.
- The five game days on staging, their postmortems, the capacity report and the weekly ops review.
- The first real CI run on GitHub for the sprint branches, the demo video and the AWS cost report.

## Screenshots

None yet. To capture once staging runs (save under `docs/images/`):

1. Service overview dashboard during the k6 flash-sale script.
2. SLO dashboard with the error budget dropping during a game day.
3. A Telegram alert and its RESOLVED message, with the runbook link.
4. Logs dashboard: one order followed by `request_id` across Caddy, api, payment-mock and worker.
5. A trace in Tempo from api through the worker job.
6. Infrastructure dashboard of the staging host.
7. DORA dashboard after a few deploys.

## License

[MIT](LICENSE)

# Docker Compose

| File | What |
|---|---|
| `compose.yaml` | PostgreSQL, Redis, Mailpit (always); with `--profile app` the whole app: migrate, api, worker, payment-mock, web, Caddy; with `--profile observability` Prometheus, Grafana, node_exporter, cAdvisor, postgres_exporter, redis_exporter |
| `tools.yaml` | One-off tools with pinned versions: gitleaks, actionlint, k6 |

## The observability profile (S2-01, S2-02, S2-04)

Works with both local modes of architecture.md section 13. `PROMETHEUS_MODE` chooses the scrape
targets: `dev` (default) while web, api, worker, payment-mock and Caddy run on the host, `full`
with `--profile app`. Details, the native run without Docker and the checks: `observability/README.md`.

```powershell
# dev mode: the apps run on the host (npm run dev ...), the rest in Docker
docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability up -d --wait
# full mode: everything in Docker
$env:PROMETHEUS_MODE = 'full'
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability up --build -d --wait
```

| Service | Image | Port (127.0.0.1) | Notes |
|---|---|---|---|
| prometheus | `prom/prometheus:v3.17.0` | 9090 | `observability/prometheus` mounted read-only; data in volume `prometheus-data` (7 days, 2 GB) |
| grafana | `grafana/grafana:13.3.3` | 3001 | Datasource and dashboards provisioned from `observability/grafana`; stops if `GRAFANA_ADMIN_PASSWORD` is empty |
| node-exporter | `prom/node-exporter:v1.13.1` | 9100 | Measures Docker Desktop's Linux VM, not Windows |
| cadvisor | `ghcr.io/google/cadvisor:v0.61.1` | 8088 | Privileged, as in cAdvisor's quick start; Prometheus keeps the `flashmart` project's containers only |
| postgres-exporter | `quay.io/prometheuscommunity/postgres-exporter:v0.21.1` | 9187 | Connects as `POSTGRES_USER` |
| redis-exporter | `oliver006/redis_exporter:v1.100.0` | 9121 | No healthcheck: the image has no shell |

Every service has a memory and CPU limit, restarts unless stopped and keeps at most 3 Docker log
files of 10 MB, like the app profile. Deleting the `grafana-data` volume loses no dashboard: they
come back from Git at the next start (S2-04). Never `docker compose down -v` for that: it also
deletes the database volumes; remove only that volume, for example
`docker volume rm flashmart_grafana-data` after `docker compose ... rm -s grafana`.

## The app profile (S1-11, "full" mode of architecture.md section 13)

```powershell
Copy-Item .env.example .env        # once, then fill in the secrets below
$env:GIT_SHA = git rev-parse HEAD   # optional: stamps flashmart_build_info{commit}
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app up --build -d --wait
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app ps
```

- Start order, with `depends_on` conditions: PostgreSQL, Redis, Mailpit healthy → `migrate` (the
  migrations, then the seed; both can run again) finished → api and worker healthy → web healthy →
  Caddy. payment-mock has no dependency: its callbacks retry until the api answers.
- Every image comes from `apps/<service>/Dockerfile`: non-root, `HEALTHCHECK` on `/readyz` of the
  internal port, `VERSION` and `GIT_SHA` as build arguments. Caddy runs the official image as a
  non-root user with `deploy/caddy/Caddyfile` mounted read-only.
- Ports, all on `127.0.0.1` (architecture.md section 3.4): Caddy `CADDY_HTTP_PORT` (8080) and
  `CADDY_METRICS_PORT` (9180); web 3000 and 9401; api 4000 and 9402; worker 9403; payment-mock 4002
  and 9404. The browser and k6 use Caddy; the internal ports are for Prometheus and health checks.
  Do not run the services on the host at the same time (`npm run dev`): same ports.
- Network `app` (`10.89.0.0/24`): Caddy always has `10.89.0.10`, the only address the api trusts for
  `X-Forwarded-For` (`TRUSTED_PROXY_CIDRS`, gateway spec BR-G22). The data services stay on the
  default network; the app services are on both.
- Every container: `stop_grace_period: 30s` (the services drain for 20 s, architecture.md section
  7.6), memory and CPU limits, and Docker logs capped at 3 files of 10 MB (S3-05).
- Stop one service without touching the data services: `docker compose ... --profile app stop api`.
  Never `docker compose down -v`: it deletes the database volumes.

Values the services read from `.env` (an empty value means the service default):

| Variable | Used by | Notes |
|---|---|---|
| `POSTGRES_PASSWORD` | postgres, migrate, api, worker | Required |
| `PAYMENT_HMAC_SECRET` | api, payment-mock | Required, at least 32 characters, the same for both |
| `REVALIDATE_TOKEN` | worker, web | Required by the worker, at least 16 characters (S1-07, D15) |
| `JWT_SECRET`, `ADMIN_PASSWORD_HASH` | api, migrate (seed) | Admin login (S1-08, D16) |
| `CHAOS_ENABLED`, `CHAOS_TOKEN` | every service | Off by default |
| `CADDY_HTTP_PORT`, `CADDY_METRICS_PORT`, `ORIGIN_VERIFY_SECRET` | caddy | `ORIGIN_VERIFY_SECRET` stays empty locally |
| `GRAFANA_ADMIN_PASSWORD`, `PROMETHEUS_MODE` | grafana, prometheus (profile observability) | Grafana stops without a password; `PROMETHEUS_MODE` is `dev` or `full` |
| `APP_ENV`, `LOG_LEVEL`, `PAYMENT_CALLBACK_*`, `EMAIL_*`, `CDN_INVALIDATION_MODE`, `CLOUDFRONT_DISTRIBUTION_ID`, `CLIENT_IP_HEADER` | see `.env.example` | |

Addresses between services (`http://api:4000`, `redis://redis:6379`, `mailpit:1025`...) are set in
`compose.yaml`, not in `.env`: the values in `.env.example` are for services running on the host.

Check the running stack:

```powershell
npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180
$env:BASE_URL = 'http://host.docker.internal:8080'
docker compose -f deploy/compose/tools.yaml run --rm k6 run --summary-export /results/smoke-summary.json smoke.js
```

## What CI checks

The `compose-config` job of `.github/workflows/observability.yml` runs `docker compose config` on
every file in this folder, with no profile and with every profile, and on `compose.yaml` with
`--profile app --profile observability` in both Prometheus modes. Its `prometheus-config` job runs
`promtool` from the `prometheus` service of `compose.yaml`, with the same mounts as at run time
(observability/README.md).

The `images` job of `.github/workflows/ci.yml` runs on pull requests: `docker compose config` of both
files, then `docker build` of every app image without pushing, and a check that each image runs as
non-root, has a `HEALTHCHECK` and sets `VERSION` and `GIT_SHA`. The worker and web images are built
once `apps/worker/package.json` and `apps/web/Dockerfile` are on the branch. `npm test` also checks
the Dockerfiles without Docker (`packages/dev-tools/test/dockerfiles.test.ts`): non-root, healthcheck
on the internal port, version, `npm ci --omit=dev` for exactly the workspaces each service needs.

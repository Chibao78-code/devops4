# Docker Compose

| File | What |
|---|---|
| `compose.yaml` | PostgreSQL, Redis, Mailpit (always); with `--profile app` the whole app: migrate, api, worker, payment-mock, web, Caddy; with `--profile dev` only the gateway (`caddy-dev`) in front of the apps on the host; with `--profile observability` Prometheus, Grafana, Loki, node_exporter, cAdvisor, postgres_exporter, redis_exporter |
| `tools.yaml` | One-off tools with pinned versions: gitleaks, actionlint, k6 |
| `hosts/staging.yaml` | AWS staging host (S5-10), an override of `compose.yaml` with `--profile app`: GHCR images at `IMAGE_TAG`, Caddy on host port 80, scrape ports open to the monitoring host, exporters and Alloy started with the app, Alloy pushing to Loki on the monitoring host. Run by `flashmart-compose` on the host |
| `hosts/monitoring.yaml` | AWS monitoring host (S5-10), an override of `compose.yaml` with `--profile observability`: `prometheus.aws.yml` (ec2_sd_configs, 30 days), Loki on S3, synthetic check and freshness-exporter against CloudFront; no data services. Neither host file is valid alone, so CI checks them on top of `compose.yaml` |

## The dev profile: the gateway in Docker (architecture.md section 13, D39)

In dev mode web, api, worker and payment-mock run on the host (`npm run dev ...`). The gateway can
run as the Caddy binary (deploy/caddy/README.md) or, with `--profile dev`, as the service
`caddy-dev`: the `caddy` service of the app profile (same image, Caddyfile, user, ports, healthcheck
and limits) whose upstreams are `host.docker.internal:4000`, `:4002` and `:3000`, the default app
ports. A test keeps the two services alike (`packages/dev-tools/test/compose-services.test.ts`).

```powershell
docker compose -f deploy/compose/compose.yaml --env-file .env --profile dev up -d --wait
# with Prometheus and Grafana: add --profile observability (PROMETHEUS_MODE=dev scrapes
# host.docker.internal:9180, which is this container's published metrics port)
```

- Same ports as the `caddy` service and the binary (`CADDY_HTTP_PORT`, `CADDY_METRICS_PORT`): never
  with `--profile app` or with a Caddy binary running.
- The apps on the host see Caddy's connections through Docker Desktop's forwarding. When the api
  logs a client address that is not loopback for requests through `caddy-dev`, add that address to
  `TRUSTED_PROXY_CIDRS` in `.env` (default: loopback only), otherwise the rate limit per IP counts
  every request as one client.

## The observability profile (S2-01, S2-02, S2-04)

Works with both local modes of architecture.md section 13. `PROMETHEUS_MODE` chooses the scrape
targets: `dev` (default) while web, api, worker, payment-mock and Caddy run on the host, `full`
with `--profile app`. Set it in `.env`: a `$env:PROMETHEUS_MODE` value is lost in a new shell, and
Prometheus then quietly scrapes the host again. Details, the native run without Docker and the
checks: `observability/README.md`.

```powershell
# dev mode (PROMETHEUS_MODE=dev in .env): the apps run on the host (npm run dev ...), the rest in Docker
docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability up -d --wait
# full mode (PROMETHEUS_MODE=full in .env): everything in Docker
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability up --build -d --wait
```

Alertmanager (port 9093) starts healthy with `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` and
`HEALTHCHECKS_PING_URL` empty, as in `.env.example`: it logs one warning and uses
`observability/alertmanager/alertmanager.null.yml`, so the alerts only show in Grafana, Prometheus
and the Alertmanager UI and are sent nowhere (D71). With the three values set it uses
`alertmanager.yml` and sends to Telegram and healthchecks.io (`docs/setup/alert-channels.md`).

| Service | Image | Port (127.0.0.1) | Notes |
|---|---|---|---|
| prometheus | `prom/prometheus:v3.17.0` | 9090 | `observability/prometheus` mounted read-only; data in volume `prometheus-data` (7 days, 2 GB) |
| grafana | `grafana/grafana:13.3.3` | 3001 | Datasource and dashboards provisioned from `observability/grafana`; stops if `GRAFANA_ADMIN_PASSWORD` is empty |
| node-exporter | `prom/node-exporter:v1.13.1` | 9100 | Measures Docker Desktop's Linux VM, not Windows |
| cadvisor | `ghcr.io/google/cadvisor:v0.61.1` | 8088 | Privileged, as in cAdvisor's quick start; Prometheus keeps the `flashmart` project's containers only |
| postgres-exporter | `quay.io/prometheuscommunity/postgres-exporter:v0.21.1` | 9187 | Connects as `POSTGRES_USER` |
| redis-exporter | `oliver006/redis_exporter:v1.100.0` | 9121 | No healthcheck: the image has no shell |
| loki | `grafana/loki:3.7.11` | 3100 | Monolithic, `observability/loki/loki.yaml`; logs in volume `loki-data`, kept 7 days (S3-01). No healthcheck: the image is distroless; `/ready` answers `ready` |
| freshness-exporter | built from `apps/freshness-exporter` (GHCR on the monitoring host) | 9405 | Profile `freshness` only (S5-11): compares the prices of `/api/public/products` and one product through the CDN (`FRESHNESS_CDN_BASE_URL`, default Caddy of dev mode) with the api (`FRESHNESS_ORIGIN_BASE_URL`). On the monitoring host it starts with `observability` against CloudFront |

Every service has a memory and CPU limit, restarts unless stopped and keeps at most 3 Docker log
files of 10 MB, like the app profile. Deleting the `grafana-data` volume loses no dashboard: they
come back from Git at the next start (S2-04). Never `docker compose down -v` for that: it also
deletes the database volumes; remove only that volume, for example
`docker volume rm flashmart_grafana-data` after `docker compose ... rm -s grafana`.

Grafana sets the `admin` password from `GRAFANA_ADMIN_PASSWORD` only when it creates its database in
`grafana-data`. After changing the value in `.env`, the login fails with `Invalid username or
password` until you remove that volume as above or reset the password:
`docker exec flashmart-grafana-1 sh -c 'grafana cli --homepath /usr/share/grafana admin reset-admin-password $GF_SECURITY_ADMIN_PASSWORD'`.


## Run the whole stack (S1-11, "full" mode of architecture.md section 13)

Every command below runs from the repository root in PowerShell. CI runs the same steps in the job
`stack` of `.github/workflows/ci.yml`.

### Before the first run

1. Install Docker Desktop with the WSL 2 backend (plan U-01, docs/setup/local-environment.md).
   `docker version` must show a `Server` part, and `docker compose version` must answer.
2. Free the ports the stack publishes on `127.0.0.1`: 5432, 6379, 1025, 8025 (data services), 4000
   and 9402 (api), 9403 (worker), 4002 and 9404 (payment-mock), 3000 and 9401 (web), 8080 and 9180
   (Caddy). Stop the services started with `npm run dev` and any PostgreSQL, Redis or Mailpit that
   runs outside Docker. This lists what still listens:

   ```powershell
   Get-NetTCPConnection -State Listen -LocalPort 5432,6379,1025,8025,4000,9402,9403,4002,9404,3000,9401,8080,9180 -ErrorAction SilentlyContinue
   ```

3. Create `.env` once and fill in the secrets. `.env` is in `.gitignore`: never commit it, never
   print it.

   ```powershell
   Copy-Item .env.example .env
   # A random value for each of JWT_SECRET, PAYMENT_HMAC_SECRET and REVALIDATE_TOKEN, plus
   # GRAFANA_ADMIN_PASSWORD for the observability profile: run this once per variable and paste each
   # value after its name in .env. REVALIDATE_TOKEN is read by the worker and by web (one value for
   # both); web does not start without it (D29):
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

   `POSTGRES_PASSWORD` keeps its local value. PostgreSQL stores it in the volume `postgres-data` when
   the volume is created: changing it later in `.env` does not change the database, and the services
   then fail to log in. Put the old value back, or remove only that volume after `down`
   (`docker volume rm flashmart_postgres-data`; it deletes the orders, the next start migrates and
   seeds again). `ADMIN_PASSWORD_HASH` is only needed for `/admin`:
   `Get-Content pw.txt | npm.cmd run admin:hash -w @flashmart/api --silent` prints it for a password
   kept in a file (12 to 128 characters).
4. `npm.cmd ci` once, for the checks below (the images install their own dependencies), then
   `npm.cmd run check:compose-env`: it must end with `0 problem(s)`. It compares `compose.yaml` with
   `.env.example` and the apps, not with `.env`: it also ends with `0 problem(s)` while the secrets
   of step 3 are still empty.

### Start

```powershell
$env:GIT_SHA = git rev-parse HEAD   # optional: stamps flashmart_build_info{commit}
$env:VERSION = '0.1.0-local'        # optional: stamps flashmart_build_info{version}
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app up --build -d --wait
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app ps -a
```

- The first build takes several minutes: four images, one of them a Next.js build. Later runs reuse
  the cached layers and rebuild only the images whose files changed.
- `--wait` returns once every service is healthy and `migrate` has exited with 0. `ps -a` then shows
  `migrate` as `Exited (0)` and the eight other containers as `Up ... (healthy)`. When a container
  stays unhealthy or exits, `--wait` fails: see Troubleshooting.
- Start order, with `depends_on` conditions: PostgreSQL, Redis, Mailpit healthy → `migrate` (the
  migrations, then the seed; both can run again) finished → api and worker healthy → web healthy →
  Caddy. payment-mock has no dependency: its callbacks retry until the api answers.

### Use and check it

- The shop is on http://127.0.0.1:8080 (always through Caddy), the admin page on
  http://127.0.0.1:8080/admin (with `ADMIN_PASSWORD_HASH`), the confirmation e-mails in Mailpit on
  http://127.0.0.1:8025. Metrics and health are on the internal ports, for example
  http://127.0.0.1:9402/metrics.
- The gateway checks (deploy/caddy/README.md) must end with `0 failed`:

  ```powershell
  npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180
  ```

- The k6 smoke (loadtest/README.md) must exit with 0, with the k6 binary or the image:

  ```powershell
  k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/smoke.js
  $env:BASE_URL = 'http://host.docker.internal:8080'
  docker compose -f deploy/compose/tools.yaml run --rm k6 run --summary-export /results/smoke-summary.json smoke.js
  ```

  Docker Desktop resolves `host.docker.internal` to the host. On a Linux engine, as in CI, run the
  image with `docker run --network host` and `BASE_URL=http://127.0.0.1:8080` instead.

### Logs, changes, stop

```powershell
$compose = @('-f', 'deploy/compose/compose.yaml', '--env-file', '.env', '--profile', 'app')
docker compose @compose logs -f api              # one JSON line per event
docker compose @compose logs caddy               # access log: request_id, upstream, status
docker compose @compose up --build -d --wait     # after a code change: rebuilds what changed
docker compose @compose run --rm migrate         # seed again, e.g. after setting ADMIN_PASSWORD_HASH
docker compose @compose stop api                 # one service; the others keep running
docker compose @compose stop migrate api worker payment-mock web caddy   # back to npm run dev
docker compose @compose down                     # everything; the named volumes (the data) stay
```

Never `docker compose down -v`: it deletes the database volumes.

### Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `required variable POSTGRES_PASSWORD is missing a value` | `.env` was not found or lacks it: run from the repository root with `--env-file .env` |
| `--wait` fails, a service restarts again and again | `docker compose @compose ps -a`, then `docker compose @compose logs <service>`. A line with `"event":"config.invalid"` names the missing or wrong variables (never their values): fix `.env` and run `up -d --wait` again |
| `Bind for 127.0.0.1:8080 failed: port is already allocated` | Another process holds the port: stop it, or set `CADDY_HTTP_PORT` and `CADDY_METRICS_PORT` in `.env` (the `BASE_URL` of the checks follows). The other ports are fixed |
| web stays `starting` | web waits for a healthy api: look at `logs api` first |
| The data containers are recreated by the first `npm run infra:up` after Sprint 1 | Their logging options changed (S3-05); the data stays in the named volumes |

## How the stack is built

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

Values the services read from `.env` (an empty value means the service default):

| Variable | Used by | Notes |
|---|---|---|
| `POSTGRES_PASSWORD` | postgres, migrate, api, worker | Required |
| `PAYMENT_HMAC_SECRET` | api, payment-mock | Required, at least 32 characters, the same for both |
| `REVALIDATE_TOKEN` | worker, web | Required by both, at least 16 characters (S1-07, D15, D29) |
| `JWT_SECRET`, `ADMIN_PASSWORD_HASH` | api, migrate (seed) | `JWT_SECRET` required, at least 32 characters; the hash only for the admin login (S1-08, D16) |
| `CHAOS_ENABLED`, `CHAOS_TOKEN` | every service | Off by default |
| `CADDY_HTTP_PORT`, `CADDY_METRICS_PORT`, `ORIGIN_VERIFY_SECRET` | caddy | `ORIGIN_VERIFY_SECRET` stays empty locally |
| `GRAFANA_ADMIN_PASSWORD`, `PROMETHEUS_MODE` | grafana, prometheus (profile observability) | Grafana stops without a password; `PROMETHEUS_MODE` is `dev` or `full` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTHCHECKS_PING_URL` | alertmanager (profile observability) | Empty: a local receiver that sends nothing, alerts only in Grafana (D71) |
| `APP_ENV`, `LOG_LEVEL`, `PAYMENT_CALLBACK_*`, `EMAIL_*`, `CDN_INVALIDATION_MODE`, `CLOUDFRONT_DISTRIBUTION_ID`, `CLIENT_IP_HEADER` | see `.env.example` | |
| `RATE_LIMIT_*` | api | Empty means the default (S1-08 section 2.1); tests that need other limits set them here |
| `API_TIMEOUT_MS` | web | |

Addresses between services (`http://api:4000`, `redis://redis:6379`, `mailpit:1025`...) are set in
`compose.yaml`, not in `.env`: the values in `.env.example` are for services running on the host.
The app secrets are `${VAR:-}` in `compose.yaml`, not `${VAR:?...}`: Compose interpolates the services
of inactive profiles too, so a required variable there would make `npm run infra:up` (data services
only) fail without them. A missing secret stops its service with `config.invalid` instead.

`npm run check:compose-env` (also part of `npm test`, no Docker needed) compares `compose.yaml` with
`.env.example` and with what each service reads (the zod config schema of each app, the Caddyfile):
it fails when a variable an app requires gets no value in its service, when a service gets a
variable its process does not read, when a variable of `.env.example` that an app reads is not
passed to it, or when `compose.yaml` interpolates a variable that `.env.example` does not list.
It never reads `.env`, so empty secrets there are not reported. Rules:
`packages/dev-tools/src/compose-env.ts`.

## What CI checks

Jobs of `.github/workflows/ci.yml`; `images` and `stack` run on pull requests only.

- `images`: `docker compose config` of both files, then `docker build` of the api, payment-mock,
  worker and web images without pushing, and a check that each image runs as non-root, has a
  `HEALTHCHECK` and sets `VERSION` and `GIT_SHA`.
- `stack`: the whole stack as above, on a GitHub runner. Four random secrets (`openssl rand -hex
  32`) go to an env file under `RUNNER_TEMP`, masked in the log and never printed; then
  `up --build --wait`, `check:gateway` and the k6 smoke (`grafana/k6:2.4.0`, host network) through
  Caddy. On failure it prints `ps`, the health check log and the logs of every container; it always
  ends with `docker compose down` (without `-v`). Nothing is uploaded. This job only runs on GitHub.
- `integration`: the integration tests against PostgreSQL, Redis and Mailpit service containers.
- `npm test` (job `test`) checks without Docker: the Dockerfiles
  (`packages/dev-tools/test/dockerfiles.test.ts`: non-root, healthcheck on the internal port,
  version, `npm ci --omit=dev` for exactly the workspaces each service needs), the Compose
  environment (`check:compose-env`) and the structure of the workflow itself
  (`packages/dev-tools/test/ci-workflow.test.ts`).

The `compose-config` job of `.github/workflows/observability.yml` runs `docker compose config` on
every file in this folder, with no profile and with every profile, and on `compose.yaml` with
`--profile app --profile observability` in both Prometheus modes. Its `prometheus-config` job runs
`promtool` from the `prometheus` service of `compose.yaml`, with the same mounts as at run time
(observability/README.md).

# Docker Compose

| File | What |
|---|---|
| `compose.yaml` | PostgreSQL, Redis, Mailpit (always), and with `--profile app` the whole app: migrate, api, worker, payment-mock, web, Caddy |
| `tools.yaml` | One-off tools with pinned versions: gitleaks, actionlint, k6 |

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
| `APP_ENV`, `LOG_LEVEL`, `PAYMENT_CALLBACK_*`, `EMAIL_*`, `CDN_INVALIDATION_MODE`, `CLOUDFRONT_DISTRIBUTION_ID`, `CLIENT_IP_HEADER` | see `.env.example` | |
| `RATE_LIMIT_*` | api | Empty means the default (S1-08 section 2.1); tests that need other limits set them here |
| `API_TIMEOUT_MS` | web | |

Addresses between services (`http://api:4000`, `redis://redis:6379`, `mailpit:1025`...) are set in
`compose.yaml`, not in `.env`: the values in `.env.example` are for services running on the host.

`npm run check:compose-env` (also part of `npm test`, no Docker needed) compares `compose.yaml` with
`.env.example` and with what each service reads (the zod config schema of each app, the Caddyfile):
it fails when a variable an app requires gets no value in its service, when a service gets a
variable its process does not read, when a variable of `.env.example` that an app reads is not
passed to it, or when `compose.yaml` interpolates a variable that `.env.example` does not list.
Rules: `packages/dev-tools/src/compose-env.ts`.

Check the running stack:

```powershell
npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180
$env:BASE_URL = 'http://host.docker.internal:8080'
docker compose -f deploy/compose/tools.yaml run --rm k6 run --summary-export /results/smoke-summary.json smoke.js
```

## What CI checks

The `images` job of `.github/workflows/ci.yml` runs on pull requests: `docker compose config` of both
files, then `docker build` of every app image without pushing, and a check that each image runs as
non-root, has a `HEALTHCHECK` and sets `VERSION` and `GIT_SHA`. The worker and web images are built
once `apps/worker/package.json` and `apps/web/Dockerfile` are on the branch. `npm test` also checks
the Dockerfiles without Docker (`packages/dev-tools/test/dockerfiles.test.ts`): non-root, healthcheck
on the internal port, version, `npm ci --omit=dev` for exactly the workspaces each service needs.

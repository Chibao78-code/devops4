# Caddy gateway (S1-10)

`Caddyfile` is the single entry point of FlashMart: locally on `http://127.0.0.1:8080`, on staging as
the origin behind CloudFront. Rules: docs/specs/S1-10-gateway.md (BR-G codes below), architecture.md
sections 2, 3.4, 7.4 and 9.4, ADR 0005, TL decision D20.

| Path | Goes to | Notes |
|---|---|---|
| `/internal`, `/internal/*`, `/metrics`, `/healthz`, `/readyz` | nobody: `404 Not Found` from Caddy | Internal routes and the internal ports 94xx never pass the gateway (BR-G60) |
| `/api/*` | api | |
| `/pay/*` | payment-mock | `handle`, never `handle_path`: the prefix stays, so `/pay/sessions` can never become `POST /sessions` (payments spec I-12, BR-G04) |
| everything else | web | `/api` and `/pay` without a slash too (BR-G05) |

What every request gets, in this order:

1. `X-Request-Id`: a valid incoming id (`^[A-Za-z0-9._:-]{1,128}$`, the rule of
   `packages/telemetry/src/context.ts`) is kept, otherwise Caddy sets a new UUID (repeated headers
   are replaced too). The upstream and the response get exactly that one id (BR-G10 to BR-G12).
2. `X-Origin-Verify`: only when `ORIGIN_VERIFY_SECRET` is set (staging). A missing or wrong value
   gets `403 Forbidden` before any route. The header is removed before proxying (BR-G30, BR-G31).
3. At most 64 KiB of body, otherwise 413 (BR-G42).
4. The proxy: `X-Forwarded-For` is the address Caddy sees (client values are dropped),
   `X-Forwarded-Proto: http`, `X-Forwarded-Host` the `Host`; every other header passes unchanged,
   `CloudFront-Viewer-Address` included. No retries, dial timeout 2 s, 25 s to the response
   headers, idle upstream connections closed after 4 s (below the 5 s of Node.js) (BR-G06, BR-G20,
   BR-G21, BR-G40, BR-G41).

Answers made by Caddy itself carry `Cache-Control: no-store` and the request id: `Forbidden` and
`Not Found` as text; 413, 502, 504 as `{"error":"<code>","request_id":"<id>"}` under `/api/*`, and as
a Vietnamese page that shows the request id elsewhere (BR-G50). Upstream answers pass unchanged and
carry `Via: 1.1 Caddy`.

The metrics port serves `/metrics` (Prometheus) and `/healthz` (container healthcheck) (BR-G70). The
admin API is off, so the configuration cannot change at runtime: a new file needs a restart.
The access log is one JSON line per request on stdout with `request_id`, `upstream` (`api`,
`payment-mock`, `web` or `caddy`) and, for gateway errors, `error`; it has no headers and no IP
address (BR-G80).

## Environment

| Variable | Default | Compose |
|---|---|---|
| `CADDY_BIND_HOST` | `127.0.0.1` | `0.0.0.0` |
| `CADDY_HTTP_PORT` | `8080` | `8080` |
| `CADDY_METRICS_PORT` | `9180` | `9180` |
| `API_UPSTREAM` | `127.0.0.1:4000` | `api:4000` |
| `PAYMENT_UPSTREAM` | `127.0.0.1:4002` | `payment-mock:4002` |
| `WEB_UPSTREAM` | `127.0.0.1:3000` | `web:3000` |
| `ORIGIN_VERIFY_SECRET` | empty: no origin check | empty locally; staging reads it from SSM |

`ORIGIN_VERIFY_SECRET` is read at request time (`{env.ORIGIN_VERIFY_SECRET}`), so it is not in the
loaded configuration (`caddy adapt` does not show it).

## Validate

With the official binary (version in docs/versions.md):

```powershell
caddy validate --config deploy/caddy/Caddyfile --adapter caddyfile
caddy adapt --config deploy/caddy/Caddyfile --adapter caddyfile --pretty   # the JSON Caddy runs
caddy fmt --diff deploy/caddy/Caddyfile                                    # no -/+ lines: formatted
```

Or with the image: `docker run --rm -v ${PWD}/deploy/caddy:/etc/caddy:ro caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`.

## Run it on a developer machine

Start api and payment-mock (`npm run dev -w ...`), then Caddy in another terminal. With the default
ports nothing needs to be set:

```powershell
caddy run --config deploy/caddy/Caddyfile --adapter caddyfile
```

Other ports, for example the dev-infra row of the team brief:

```powershell
$env:CADDY_HTTP_PORT = '8280'; $env:CADDY_METRICS_PORT = '9380'
$env:API_UPSTREAM = '127.0.0.1:4200'; $env:PAYMENT_UPSTREAM = '127.0.0.1:4202'; $env:WEB_UPSTREAM = '127.0.0.1:3200'
caddy run --config deploy/caddy/Caddyfile --adapter caddyfile
```

## Check it with real requests

`npm run check:gateway` (packages/dev-tools/src/check-gateway.ts) sends requests to a running gateway
and prints one line per check: routes, request ids, I-12, the 404 paths with tricky spellings (case,
`//`, `%69`, `%2F`, `..`), private service paths, the 413 (with a valid, a missing and an invalid
request id: Caddy refuses a large `Content-Length` before reading the body, so the request id step
must run first, BUG-001), the origin check, the metrics port and the admin API. Exit code 0 means
every check passed.

```powershell
npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180
```

- The api and payment-mock must be running behind the gateway; the api needs its database seeded.
- `--stub-web 127.0.0.1:3000` runs a stand-in for web on Caddy's `WEB_UPSTREAM` while apps/web is not
  available. It also checks what an upstream receives: forwarded headers, a spoofed
  `X-Forwarded-For` dropped, `CloudFront-Viewer-Address`, `Authorization`, `Cookie` and the query
  unchanged, the same request id, no `X-Origin-Verify`. Without it, web must answer with HTML.
- With `ORIGIN_VERIFY_SECRET` set in the environment of the check (same value as the gateway), the
  check sends it and also tests the 403 cases. The value is never printed.
- The checks change nothing. The I-12 probe would create a payment session only if the gateway were
  wrong, and the check never completes it, so no callback is sent.

Not covered by the script, checked by hand on 21/12/2026 with Caddy 2.11.9: 502 when an upstream
is closed (JSON under `/api/*`, the page elsewhere), 504 after 25 s from a slow upstream, a client
that never finishes its headers is dropped after 10 s, and six orders 5.5 s apart never get a 502.

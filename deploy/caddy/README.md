# Caddy gateway (S1-10)

`Caddyfile` is the single entry point of FlashMart: locally on `http://localhost:8080`, on staging as
the origin behind CloudFront (architecture.md sections 2, 3.4, 7.4 and 9.4, ADR 0005, TL decision D20).

| Path | Goes to | Notes |
|---|---|---|
| `/internal`, `/internal/*` | nobody, 404 from Caddy | Internal routes of the services (web revalidate, chaos) never pass the gateway (D15) |
| `/api/*` | api | |
| `/pay/*` | payment-mock | `handle`, never `handle_path`: the prefix stays, so `/pay/sessions` can never become `POST /sessions` (payments spec I-12) |
| everything else | web | |

What every request gets, in this order:

1. `X-Request-Id`: a valid incoming id (`^[A-Za-z0-9._:-]{1,128}$`, the rule of
   `packages/telemetry/src/context.ts`) is kept, otherwise Caddy sets a new UUID. The response carries
   the same id.
2. `X-Origin-Verify`: only when `ORIGIN_VERIFY_SECRET` is set (staging). A missing or wrong value gets
   403. The header is removed before proxying and never logged.
3. Forwarded headers from `reverse_proxy`: `X-Forwarded-For` is the address Caddy sees (client values
   are dropped), plus `X-Forwarded-Proto` and `X-Forwarded-Host`. `Host` is passed unchanged.

Errors made by Caddy itself (403, 404, 502, 503, 504) answer JSON `{"error":"<code>","request_id":"<id>"}`
with `Cache-Control: no-store`. Upstream answers pass through unchanged and carry `Via: 1.1 Caddy`.
Prometheus metrics (`caddy_http_*`, servers labelled `gateway` and `metrics`) are on their own port.
The admin API is off, so the configuration cannot change at runtime: a new file needs a restart.
The access log is one JSON line per request on stdout; the request id is `resp_headers.X-Request-Id`.

## Environment

| Variable | Default (Compose) | On a developer machine |
|---|---|---|
| `BIND_HOST` | `127.0.0.1` (containers set `0.0.0.0`) | `127.0.0.1` |
| `CADDY_PORT` | `8080` | your Caddy port |
| `CADDY_METRICS_PORT` | `9180` | your Caddy metrics port |
| `API_UPSTREAM` | `api:4000` | `127.0.0.1:<api port>` |
| `PAYMENT_MOCK_UPSTREAM` | `payment-mock:4002` | `127.0.0.1:<payment-mock port>` |
| `WEB_UPSTREAM` | `web:3000` | `127.0.0.1:<web port>` |
| `ORIGIN_VERIFY_SECRET` | empty: no origin check | empty |

## Validate

With the official binary (version in docs/versions.md):

```powershell
caddy validate --config deploy/caddy/Caddyfile --adapter caddyfile
caddy adapt --config deploy/caddy/Caddyfile --adapter caddyfile --pretty   # the JSON Caddy runs
caddy fmt --diff deploy/caddy/Caddyfile                                    # no -/+ lines: formatted
```

Or with the image: `docker run --rm -v ${PWD}/deploy/caddy:/etc/caddy:ro caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`.

## Run it on a developer machine

Start api and payment-mock (`npm run dev -w ...`), then Caddy in another terminal. PowerShell example
with the default ports:

```powershell
$env:API_UPSTREAM = '127.0.0.1:4000'; $env:PAYMENT_MOCK_UPSTREAM = '127.0.0.1:4002'; $env:WEB_UPSTREAM = '127.0.0.1:3000'
caddy run --config deploy/caddy/Caddyfile --adapter caddyfile
```

## Check it with real requests

`npm run check:gateway` (packages/dev-tools/src/check-gateway.ts) sends requests to a running gateway
and prints one line per check: routes, request ids, I-12, `/internal/*` with tricky spellings (case,
`//`, `%69`, `%2F`, `..`), origin check, metrics port, admin API. Exit code 0 means every check passed.

```powershell
npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180
```

- The api and payment-mock must be running behind the gateway; the api needs its database seeded.
- `--stub-web 127.0.0.1:3000` runs a stand-in for web on Caddy's `WEB_UPSTREAM` while apps/web is not
  available. It also checks what an upstream receives: forwarded headers, a spoofed `X-Forwarded-For`
  dropped, the same request id, no `X-Origin-Verify`. Without it, web must answer with HTML.
- With `ORIGIN_VERIFY_SECRET` set in the environment of the check (same value as the gateway), the
  check sends it and also tests the 403 cases. The value is never printed.
- The checks change nothing. The I-12 probe would create a payment session only if the gateway were
  wrong, and the check never completes it, so no callback is sent.

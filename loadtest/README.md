# k6 scenarios (S1-12)

Load and smoke tests of FlashMart, run against the Caddy gateway like a browser (architecture.md
section 11, TL decision D22). k6 version: `2.4.0` (docs/versions.md), image `grafana/k6:2.4.0`.

| Script | Purpose | Shape | Pass |
|---|---|---|---|
| `smoke.js` | Quick check after every deploy | 1 VU for 1 minute, the whole journey every 8 s: home, product list, product page, product, order, payment page, payment, order `paid`, order page | No failed request (`http_req_failed` rate 0), every check passes, at least one complete journey |
| `baseline.js` | Background traffic while working and in game days | About 5 requests/s: browsing 4/s, orders 0.75/s, payments 0.25/s (every third order is paid, the others expire) | p95 of browsing below 250 ms, errors below 1%, checks above 99% |
| `synthetic-checkout.js` | Synthetic check (S4-11) | 1 VU, 1 journey: product list, product, (web pages), order, payment page, payment, order `paid`. Run every 5 minutes by `synthetic-runner.sh` | The journey completes; any failed step fails the run (exit 99) and counts as a failure in Prometheus |
| `flash-sale.js` | Game day GD-1 | 1 minute at baseline, up to 10 times baseline within 1 minute, 5 minutes there, 2 minutes back down; 70% of browsing and orders on the flash sale product | No threshold: it measures. 409 `out_of_stock` is a normal answer once the 100 units are sold; the teardown prints the stock left |
| `capacity.js` | Capacity report (S6-08) | The baseline mix (80% browsing, 15% orders, 5% orders then payments, no flash sale product) in steps of 2 minutes: `START_RATE` iterations/s, `STEP_RATE` more each step, at most `STEPS` steps; every request is tagged `cstep=<step>` | Each step has the SLO thresholds of `lib/thresholds.js`, judged after 1 minute of the step; the first broken step stops the run (exit 99, the normal end). The summary prints every step and the last good step, and writes `RESULTS_DIR/capacity-<run id>.json` |

`lib/flashmart.js` has the steps and the setup shared by the scripts, `lib/traffic.js` the two kinds of
iterations of baseline, flash-sale and capacity, and `lib/thresholds.js` the SLOs of docs/slo.md as k6
thresholds (browse p95 under 250 ms, browse errors under 0.5%, order errors under 1%), shared by baseline
and capacity.

- Every VU is one fake customer, `customer_ref = k6-<run id>-<VU number>`, so the per-customer rate
  limit of S1-08 (10 orders a minute) is never shared. The arrival-rate scenarios give each iteration
  to the VU that has waited longest, which keeps every customer at about 4.5 orders a minute
  (checked on 21/12/2026 in the database after a baseline run: 10 customers, at most 4 orders each in
  a clock minute).
- `setup()` first checks that `BASE_URL` answers like FlashMart (a JSON product list with SKUs
  `FM-0001` to `FM-0050` and an `x-request-id` header) and stops the run otherwise.
- A failed step logs the `x-request-id` of the response, which finds the request in the gateway and
  service logs.
- Requests carry the tags `name` (route template, never an id), `kind` (`browse`, `order`, `pay`,
  `order_status`) and `step`.
- Payments use `POST /pay/{session_id}/complete` of payment-mock, the endpoint made for k6.

## Variables

| Variable | Default | Meaning |
|---|---|---|
| `BASE_URL` | none, required | Gateway URL, for example `http://127.0.0.1:8080`. Use `127.0.0.1`, not `localhost` (docs/qa/test-strategy.md section 5.3) |
| `WEB_PAGES` | `true` | `false` skips the web pages, while apps/web is not deployed |
| `DURATION` | `30m` | baseline only |
| `BEFORE`, `RAMP`, `HOLD`, `RAMP_DOWN` | `1m`, `1m`, `5m`, `2m` | flash-sale phases |
| `FLASH_SALE_SKU` | `FM-0001` | The seeded flash sale product |
| `RUN_ID` | start time `yyyyMMddHHmmss` (UTC) | Part of every `customer_ref` |
| `START_RATE`, `STEP_RATE`, `STEPS` | `5`, `5`, `10` | capacity only: iterations per second of step 1, added per step, number of steps |
| `STEP_SECONDS`, `MIN_STEP_SECONDS` | `120`, `60` | capacity only: length of a step, and how long a step runs before its thresholds can stop the run |
| `RESULTS_DIR` | `loadtest/results` | capacity only: where the JSON summary goes |

## Run

The database must be migrated and seeded (`npm run db:migrate`, `npm run db:seed`). Results go to
`loadtest/results/`, which git ignores.

With the k6 binary (PowerShell):

```powershell
New-Item -ItemType Directory -Force loadtest/results | Out-Null
k6 run -e BASE_URL=http://127.0.0.1:8080 --summary-export loadtest/results/smoke-summary.json loadtest/smoke.js
k6 run -e BASE_URL=http://127.0.0.1:8080 -e DURATION=5m loadtest/baseline.js
k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/flash-sale.js
k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/capacity.js
```

With Docker, the `k6` service of `deploy/compose/tools.yaml` (Docker Desktop reaches the host as
`host.docker.internal`):

```powershell
$env:BASE_URL = 'http://host.docker.internal:8080'
docker compose -f deploy/compose/tools.yaml run --rm k6 run --summary-export /results/smoke-summary.json smoke.js
```

Exit codes: 0 passed, 99 a threshold failed, 108 the run was stopped (for example by the `BASE_URL`
check in setup).

Capacity: every VU shares the client IP of the machine running k6, so raise `RATE_LIMIT_ORDERS_PER_IP` of
the api for the run (the default 1,200 orders a minute answers 429 at about 100 iterations/s and would
look like the bottleneck). The script keeps 2.4 VUs per iteration/s of the last step, so each
`customer_ref` stays at about 5 orders a minute. A short check run: `-e STEP_SECONDS=20 -e STEPS=3`.

Before each flash-sale run, set the stock of the flash sale product back to 100: the scenario sells it
out. Unpaid orders give their stock back when they expire (worker, S1-07).

## Synthetic checkout and remote write (S4-11)

`synthetic-checkout.js` pushes its results to Prometheus with the remote write output of k6
(Prometheus runs with `--web.enable-remote-write-receiver`). The metric names in Prometheus, with
the `k6_` prefix and `_total` that this output adds, are in architecture.md section 7.2:
`k6_flashmart_synthetic_checkouts_total{result}`, `k6_flashmart_synthetic_step_failures_total{step}`,
`k6_flashmart_synthetic_checkout_consecutive_failures` (alert SyntheticCheckoutFailing at 2) and
the trends of the journey. The `url` tag is off (`systemTags`): it holds ids.

`synthetic-runner.sh` runs it every `SYNTHETIC_INTERVAL_SECONDS` (300) and passes the failed runs in
a row to the next run (`CONSECUTIVE_FAILURES`). Compose runs it as the service `synthetic-checkout`
(profile `observability`, `SYNTHETIC_BASE_URL` in `.env`). One run by hand:

```powershell
$env:K6_PROMETHEUS_RW_SERVER_URL = 'http://127.0.0.1:9090/api/v1/write'
$env:K6_PROMETHEUS_RW_TREND_STATS = 'p(95),max'
k6 run -o experimental-prometheus-rw -e BASE_URL=http://127.0.0.1:8080 -e WEB_PAGES=false loadtest/synthetic-checkout.js
```

k6 metrics of the other scripts follow the same rule when they are pushed:
`flashmart_journeys_completed` becomes `k6_flashmart_journeys_completed_total`, and the client
side payment confirmation is `flashmart_client_payment_confirmation_seconds` (before S4-11
`flashmart_payment_confirmation`, a name without its unit).

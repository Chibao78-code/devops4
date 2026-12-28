# Service catalog (S7-06)

One entry per running component of FlashMart version 1. This is a one-person lab project: the
accountable owner and on-call for every component is the repository owner (`@Chibao78-code`,
`.github/CODEOWNERS`); the "Built by" line names the team role that wrote it (docs/team.md).

Conventions used below:

- **Ports** are `app / internal`. The internal port carries `/metrics`, `/healthz`, `/readyz` and, when
  `CHAOS_ENABLED=true`, `/internal/chaos`. Locally every port binds to `127.0.0.1`
  (`deploy/compose/compose.yaml`); on staging only Caddy's port 80 is reachable from CloudFront, the
  rest only from the monitoring host (architecture.md section 9.1).
- **Dashboards** are in Grafana folder FlashMart, files in `observability/grafana/dashboards/`.
- **Runbooks** are `docs/runbooks/<AlertName>.md`, linked from each alert's `runbook_url`.
- **SLOs** are defined in `docs/slo.md` (30-day window).

## Application services

### web

| Field | Value |
|---|---|
| What | Next.js storefront: home, product pages (ISR, `revalidate = 600`, tag `product:{id}`), checkout, order status, admin page |
| Code | `apps/web` |
| Built by | dev-web |
| Ports | 3000 / 9401 (`/internal/revalidate` on 9401, never routed by Caddy) |
| Depends on | api (server-side rendering through `API_INTERNAL_URL`); Caddy in front |
| Used by | Browsers through Caddy; worker calls its revalidate endpoint |
| SLOs | None of its own in version 1; customer pages count in the gateway probes. Browser-side telemetry and web traces are out of scope (D43, D66) |
| Dashboards | Service overview (`service=web`), Logs |
| Alerts | `ServiceDown`, `ProbeFailed` (web `/healthz` and the gateway URLs), `ContainerMemoryNearLimit`, `ContainerRestarted` |
| Metrics | `http_server_request_duration_seconds`, `flashmart_revalidations_total`, `flashmart_page_render_errors_total`, `flashmart_build_info` |

### api

| Field | Value |
|---|---|
| What | Express API: public products (Redis cache-aside), orders with a conditional stock update in one transaction, payment callbacks (HMAC, idempotent on `provider_txn_id`), admin login (JWT) and changes, rate limits, audit log |
| Code | `apps/api` |
| Built by | dev-backend |
| Ports | 4000 / 9402 |
| Depends on | PostgreSQL (orders, stock, users), Redis (cache, rate limits, BullMQ producer), payment-mock (create session) |
| Used by | web (SSR), browsers through Caddy (`/api/*`), payment-mock (callbacks) |
| SLOs | Browse availability 99.5% and browse latency (95% under 250 ms) on `GET /api/public/*`; checkout availability 99% and checkout latency (95% under 1 s) on `POST /api/orders`; payment confirmation within 2 minutes 99% (with payment-mock) |
| Dashboards | Service overview, Business, SLO, Logs, Tempo traces |
| Alerts | `ServiceDown`, `BrowseErrorBudgetBurnFast`, `BrowseErrorBudgetBurnSlow`, `CheckoutErrorBudgetBurnFast`, `CheckoutErrorBudgetBurnSlow`, `CheckoutLatencyHigh`, `CheckoutSuccessRateLow`, `InventoryOversold`, `OrdersStuckPendingPayment`, `PaymentCallbackDuplicates`, `AdminLoginFailuresHigh`, `PaymentSignatureInvalidSpike` |
| Metrics | `http_server_request_duration_seconds`, `flashmart_orders_created_total`, `flashmart_orders_paid_total`, `flashmart_checkout_rejected_total`, `flashmart_payment_callbacks_total`, `flashmart_revenue_vnd_total`, `flashmart_db_query_duration_seconds`, `flashmart_cache_requests_total`, `flashmart_queue_enqueue_failures_total`, `flashmart_admin_login_attempts_total` |
| Known weaknesses | No `CHECK (available >= 0)` (GD-3) and a 10 s payment timeout (GD-2), kept on purpose until the game days; fixes on `fix/gd3-stock-check-constraint` and `fix/gd2-payment-resilience` |

### worker

| Field | Value |
|---|---|
| What | BullMQ consumer: `order-expiry` (cancel unpaid orders after 15 minutes and return the stock), `order-paid` (confirmation e-mail), `cdn-invalidation` (CloudFront on staging, a log line locally), queue gauges; reconciles `order-expiry` jobs at startup |
| Code | `apps/worker`, shared contract in `packages/jobs` |
| Built by | dev-worker |
| Ports | – / 9403 |
| Depends on | Redis (queues), PostgreSQL, SMTP (Mailpit locally), CloudFront API (staging), web revalidate endpoint |
| Used by | api (enqueues after commit) |
| SLOs | Supports payment confirmation and CDN freshness (99% of the time within 2 minutes of the origin) |
| Dashboards | Service overview (`service=worker`, job panels), Business, Logs |
| Alerts | `ServiceDown`, `QueueBacklog`, `JobsFailing`, `OrdersStuckPendingPayment`, `CdnContentStale` |
| Metrics | `flashmart_queue_oldest_waiting_seconds` (jobs in `wait` only, D32), `flashmart_queue_jobs`, `flashmart_queue_job_duration_seconds`, `flashmart_orders_pending_stuck`, `flashmart_inventory_available_units`, `flashmart_inventory_oversold_units` |

### payment-mock

| Field | Value |
|---|---|
| What | Fake payment provider: creates sessions, serves the payment page (`/pay/*`, Vietnamese), sends signed callbacks with retries; chaos switches for GD-2 |
| Code | `apps/payment-mock` |
| Built by | dev-backend |
| Ports | 4002 / 9404 |
| Depends on | api (callback URL) |
| Used by | api (create session), browsers through Caddy (`/pay/*`) |
| SLOs | Payment confirmation within 2 minutes (denominator: `flashmart_payment_sessions_completed_total`, D3) |
| Dashboards | Business, Dependencies, SLO, Logs |
| Alerts | `ServiceDown`, `PaymentProviderDegraded` |
| Chaos switches | `payment_latency_ms`, `payment_error_rate`, `payment_duplicate_rate`, `payment_drop_rate` (architecture.md section 8) |

### freshness-exporter

| Field | Value |
|---|---|
| What | Compares the prices of `/api/public/products` and one product page through the CDN with the origin and exports how stale the CDN is (S5-11) |
| Code | `apps/freshness-exporter` |
| Built by | dev-ext |
| Ports | – / 9405 |
| Depends on | CloudFront (`FRESHNESS_CDN_BASE_URL`; locally the dev-mode Caddy), api (`FRESHNESS_ORIGIN_BASE_URL`) |
| Runs on | Monitoring host (profile `observability`); locally only with profile `freshness` |
| SLOs | Measures CDN freshness (99% of the time within 2 minutes) |
| Alerts | `CdnContentStale`; `ServiceDown` does not cover it |
| Metrics | `flashmart_cdn_stale_seconds`, `flashmart_cdn_probe_success` |

### Caddy (gateway)

| Field | Value |
|---|---|
| What | Single entry point: `/api/*` to api, `/pay/*` to payment-mock, everything else to web; creates or replaces `x-request-id`; checks `X-Origin-Verify` on staging |
| Code | `deploy/caddy/Caddyfile`, image `caddy:2.11.9-alpine` |
| Built by | dev-infra |
| Ports | 8080 / 9180 (metrics); staging publishes 80 for CloudFront |
| Depends on | web, api, payment-mock |
| Used by | Browsers (local), CloudFront (staging) |
| SLOs | Carries every customer request; probed by blackbox |
| Dashboards | Service overview (Caddy panels), Dependencies, Logs (access log without client IP) |
| Alerts | `ProbeFailed` (gateway URLs), `ContainerRestarted` |

## Data services

| Component | Port | Used by | Dashboards | Alerts |
|---|---|---|---|---|
| PostgreSQL 18.7 | 5432 | api, worker | Dependencies (postgres_exporter 9187) | `PostgresDown` (inhibits app-layer alerts), `PostgresConnectionsNearLimit` |
| Redis 8.8.6 | 6379 | api, worker | Dependencies (redis_exporter 9121) | `RedisDown` (inhibits app-layer alerts, D61) |
| Mailpit 1.35.1 (local only) | 1025 SMTP, 8025 UI | worker | – | – (no SMTP alert in version 1) |

Backups (staging): daily EBS snapshots and a daily `pg_dump` to S3 with a healthchecks.io heartbeat;
restore procedure and RPO/RTO in `docs/runbooks/restore.md`.

## Monitoring components

| Component | Port (local) | Role | Runs on (AWS) | Alerts about it |
|---|---|---|---|---|
| Prometheus 3.17.0 | 9090 | Scrapes every target, evaluates recording and alert rules; `sample_limit` and `label_limit` per job | Monitoring host, `ec2_sd_configs`, 30 days | `PrometheusTooManySeries`, `ScrapeSampleLimitHit`, `TargetDown` (D85), `Watchdog` (via healthchecks.io) |
| Alertmanager 0.35.1 | 9093 | Routes by severity to Telegram, Watchdog to healthchecks.io, inhibition rules | Monitoring host | `AlertmanagerNotificationsFailing` (sent to healthchecks.io `/fail`, to Telegram when the webhook fails, D86), `TargetDown` |
| Grafana 13.3.3 | 3001 | Provisioned datasources (Prometheus, Loki, Tempo) and 9 dashboards; GitHub OAuth on AWS | Monitoring host, SSM port forwarding | `TargetDown` |
| Loki 3.7.11 | 3100 | Logs, 7 days; ingest limits | Monitoring host, storage on S3 | `LogPipelineErrors`, `TargetDown` |
| Alloy | 12345 | Collects container logs, parses JSON, second redaction layer, pushes to Loki | Staging and monitoring hosts | `LogPipelineErrors`, `TargetDown` |
| Tempo | 3200, OTLP 4318 | Traces of api, worker, payment-mock | Monitoring host | – |
| node_exporter 1.13.1 | 9100 | Host CPU, memory, disk, network (pseudo and Windows-host file systems excluded, BUG-010) | Staging host | `NodeExporterDown`, `HostDiskWillFillSoon`, `HostMemoryLow`, `HostCpuHigh` |
| cAdvisor 0.61.1 | 8088 | Container CPU and memory, `flashmart` project only | Staging host | `ContainerMemoryNearLimit`, `ContainerRestarted`, `TargetDown` |
| postgres_exporter, redis_exporter | 9187, 9121 | Dependency metrics | Staging host | `PostgresDown`, `RedisDown`, `PostgresConnectionsNearLimit`, `TargetDown` (the exporter itself down: `PostgresDown` and `RedisDown` cannot fire) |
| blackbox_exporter | 9115 | HTTP probes of the main URLs and the `/healthz` endpoints | Monitoring host | `ProbeFailed`, `TargetDown` |
| synthetic-checkout (k6) | – | Browse, order and pay journey on a schedule, results pushed to Prometheus | Monitoring host, through CloudFront | `SyntheticCheckoutFailing`, `SyntheticCheckoutStale` |
| healthchecks.io (external) | – | Dead man's switch for Alertmanager (Watchdog) and the backup job | SaaS | Sends to Telegram itself |

Dashboards of the monitoring stack: Meta-monitoring (targets, rule evaluation, notification
failures) and Telemetry usage (series per job, log bytes per service). Delivery metrics from the
deploy scripts: dashboard DORA.

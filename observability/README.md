# Observability configuration (Sprint 2 to Sprint 4)

Prometheus, its recording rules and the Grafana dashboards of FlashMart, all in Git (plan S2-01 to
S2-08, architecture.md sections 3.3, 3.4, 7, 9.6, 13), from Sprint 3 Loki and Grafana Alloy for the logs,
and from Sprint 4 the alerts, Alertmanager, blackbox_exporter and the SLO dashboard (section "Alerts").

| Path | What |
|---|---|
| `prometheus/prometheus.yml` | The only Prometheus configuration: scrape jobs, target labels `env` and `service`, `sample_limit` and `label_limit` per job, retention, rule files |
| `loki/loki.yaml` | Loki, monolithic: filesystem storage, 7 days of retention (S3-01) |
| `prometheus/prometheus.aws.yml` | Prometheus on the AWS monitoring host (S5-10): the jobs and limits of `prometheus.yml` with ec2_sd_configs (`Role=app`, `Env=staging`) for staging, CloudFront probes, `env=staging`, 30 days of retention (D50). Keep both files in step |
| `loki/loki.s3.yaml` | Loki on the AWS monitoring host (S5-15): `loki.yaml` with chunks and index in S3 (`LOKI_S3_BUCKET`) |
| `tempo/tempo.yaml` | Tempo, monolithic: OTLP/HTTP on 4318, queries on 3200, local storage, 7 days (plan 13.1) |
| `alloy/modules/flashmart.alloy` | The processing of every log line: masking of e-mail and phone, JSON fields, timestamp, structured metadata, labels `env`, `service`, `container` only (S3-02 to S3-04) |
| `alloy/docker.alloy`, `alloy/files.alloy` | The two collectors in front of that module: containers of the Compose project (Docker socket), or log files on a host without Docker (S3-02) |
| `alloy/test/redaction.alloy` | The module with `loki.echo` as output, for the redaction test (S3-04) |
| `prometheus/file_sd/dev/`, `prometheus/file_sd/full/` | Target addresses per mode, one file per job. dev: the apps on the host (`host.docker.internal`); full: Compose service names |
| `prometheus/targets/` | Ignored by git: the targets of a native run, written by `npm run prometheus:targets` |
| `prometheus/rules/` | Recording rules (`*.rules.yml`): RED, SLI and burn rates (plan section 7), business, dependencies, infrastructure, meta-monitoring; alerts (`*.alerts.yml`, plan section 6) |
| `alertmanager/` | `alertmanager.yml` (routing, grouping, inhibition, receivers), `templates/telegram.tmpl`, `routes.cases` (routing tests) (S4-05) |
| `blackbox/blackbox.yml` | blackbox_exporter module `http_2xx` (S4-08) |
| `prometheus/tests/` | `promtool test rules` unit tests of every rule file |
| `grafana/provisioning/` | Datasources (uid `prometheus`, and `loki` from S3-06) and the dashboard provider |
| `grafana/dashboards/` | Service overview, Business, Dependencies, Infrastructure, Meta-monitoring, Logs (S3-06), Telemetry usage (S3-08), SLO, DORA (plan 13.1) |
| `external-metrics.json` | Metric names of exporters, Prometheus, Grafana, Caddy and the Node.js runtime that the dashboards may use, with where each was seen |

## One configuration, three ways to run it

`prometheus.yml` reads the addresses of job `<job>` from `targets/<job>.json`, relative to itself.
Only what is in `targets/` changes:

| Way | Where `targets/` comes from | Prometheus, Grafana |
|---|---|---|
| Compose, dev mode (architecture.md section 13) | `file_sd/dev` mounted at `/etc/prometheus/targets` (`PROMETHEUS_MODE=dev`, the default) | `http://localhost:9090`, `http://localhost:3001` |
| Compose, full mode | `file_sd/full` (`PROMETHEUS_MODE=full`) | same |
| Binaries on a developer machine without Docker | `npm run prometheus:targets` writes `prometheus/targets/` | your ports |

Prometheus rereads the target files when they change. After editing `prometheus.yml` or a rule
file, reload: `docker compose -f deploy/compose/compose.yaml kill -s SIGHUP prometheus` (a native
Prometheus on Windows has no SIGHUP: restart it).

### Compose

```powershell
# dev mode: web, api, worker, payment-mock and Caddy run on the host (npm run dev ..., caddy run)
docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability up -d --wait
# full mode
$env:PROMETHEUS_MODE = 'full'
docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability up --build -d --wait
```

`.env` needs `GRAFANA_ADMIN_PASSWORD` (Grafana refuses to start without it). Services, ports and
limits: `deploy/compose/README.md`.

### Native run (Windows, no Docker)

The official binaries of the versions in `docs/versions.md`. Render the targets from the dev mode
with the addresses of this machine; jobs that cannot run here get no target (`--skip`). Example with
the dev-obs ports of the team brief (internal ports 9901 to 9904, Caddy metrics 9680, exporters
19121 and 19187, Prometheus 19090, Grafana 13001):

```powershell
npm.cmd run prometheus:targets -- --mode dev `
  --set prometheus=127.0.0.1:19090 --set grafana=127.0.0.1:13001 `
  --set postgres=127.0.0.1:19187 --set redis=127.0.0.1:19121 --set caddy=127.0.0.1:9680 `
  --set api=127.0.0.1:9902 --set worker=127.0.0.1:9903 --set payment-mock=127.0.0.1:9904 `
  --skip web --skip node --skip cadvisor
prometheus --config.file=observability/prometheus/prometheus.yml --storage.tsdb.path=<data dir> `
  --web.listen-address=127.0.0.1:19090 --enable-feature=exemplar-storage
```

- Exporters: `postgres_exporter --web.listen-address=127.0.0.1:19187` with `DATA_SOURCE_URI`,
  `DATA_SOURCE_USER`, `DATA_SOURCE_PASS`; `redis_exporter -web.listen-address=127.0.0.1:19121` with
  `REDIS_ADDR`. node_exporter and cAdvisor exist for Linux only.
- Grafana: `grafana server --homepath <install dir>` with `GF_PATHS_PROVISIONING` set to the full path
  of `observability/grafana/provisioning`, `GRAFANA_DASHBOARDS_PATH` to that of
  `observability/grafana/dashboards`, `PROMETHEUS_URL=http://127.0.0.1:19090`, `LOKI_URL` (Loki,
  `http://127.0.0.1:13100` for dev-obs), `TEMPO_URL` (Tempo, `http://127.0.0.1:19132` for dev-obs), `GF_PATHS_DATA` to an
  empty folder, `GF_SERVER_HTTP_ADDR=127.0.0.1`, `GF_SERVER_HTTP_PORT` and
  `GF_SECURITY_ADMIN_PASSWORD`.
- Tempo (plan 13.1): `tempo '-config.file=observability/tempo/tempo.yaml' '-config.expand-env=true'`
  `'-server.http-listen-port=19132' '-server.grpc-listen-port=19195'` with `TEMPO_DATA_DIR` (a folder,
  forward slashes), `TEMPO_LISTEN_ADDRESS=127.0.0.1` and `TEMPO_OTLP_HTTP_PORT=19118`; then start api,
  worker and payment-mock with `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:19118`. PowerShell splits
  an unquoted `-config.file=...` at the dot: quote each flag.
- Without `--set` and `--skip`, `prometheus:targets` copies the mode as it is, which is how
  `promtool check config observability/prometheus/prometheus.yml` checks a mode on a machine without
  Docker.

## Recording rules

Names follow `level:metric:operations` (https://prometheus.io/docs/practices/rules/), for example
`service:http_requests:rate5m` or `slo:sli:ratio_rate5m`. The dashboards read rates and quantiles
only from these rules (a test in `packages/dev-tools/test/dashboards.test.ts` fails otherwise).

- Prometheus 3 stores the `le` label of classic histograms as a float: `le="1.0"`, `le="120.0"`. A
  query with `le="1"` matches nothing.
- A ratio divides by `(denominator > 0)`: without traffic there is no value instead of `NaN`.
- `promtool test rules` compares exact float64 values; the expected values were produced on amd64,
  the architecture of the CI runner.

```powershell
promtool check rules observability/prometheus/rules/*.yml
promtool test rules observability/prometheus/tests/*.test.yml
```

## Dashboards

Provisioned into the folder FlashMart; deleting Grafana's data (the `grafana-data` volume) loses
nothing, they come back from Git at the next start. They cannot be saved from the UI
(`allowUiUpdates: false`): change a dashboard in Grafana, export it as JSON (not "for sharing
externally"), replace the file, run the check, commit.

Every dashboard has two annotations: **Deploys**, a version of `flashmart_build_info` first seen in
the last 2 minutes (a restart after more than 2 minutes down shows too), and **Chaos faults**, while
`flashmart_chaos_fault_enabled` is 1 (plan section 8.1).

```powershell
npm.cmd run check:dashboards            # static: JSON, datasource uid, panel ids, variables, metrics
$env:GRAFANA_PASSWORD = '<admin password>'
npm.cmd run check:dashboards -- --grafana-url http://127.0.0.1:3001 --var service=api   # live
```

The live check lists, per dashboard, whether it is provisioned, and per query whether it returned
data through Grafana; it fails on a missing dashboard or a query error, not on a query without data
(a metric may not exist on that machine, for example node_exporter on Windows).

A new metric in a panel must exist: defined in `apps/*/src` or `packages/*/src`, recorded by a rule,
or listed in `external-metrics.json` after you saw it on a real scrape of the pinned version.

## Limits (S2-08)

Each job has its own `sample_limit` (2 to 3 times what it exposed during a k6 baseline run, see
`docs/reports/cardinality-sprint-2.md`) and `label_limit`. A target over a limit fails alone:
`up == 0`, its last error says `sample limit exceeded` or `label_limit exceeded`, nothing of that
scrape is stored, and every other target is scraped as usual. The Meta-monitoring dashboard shows
how full each target is (`scrape_samples_post_metric_relabeling / scrape_sample_limit`, from
`extra_scrape_metrics`; the limit counts the samples left after `metric_relabel_configs`).

Rehearse it with a fake target that exposes too many series or too many labels:

```powershell
node packages/dev-tools/src/scrape-limit-target.ts --port 19199 --series 5000
node packages/dev-tools/src/scrape-limit-target.ts --port 19198 --labels 30
# add them to the job api of a native run, next to the real target
npm.cmd run prometheus:targets -- --mode dev ... --set api=127.0.0.1:9902,127.0.0.1:19199,127.0.0.1:19198
```

Then `up{job="api"}` is 1 for the real api and 0 for both fakes, and the targets page shows the
reason. Render the targets again without them to finish.

## Loki (S3-01)

`loki/loki.yaml` runs every Loki component in one process (monolithic mode): chunks and the TSDB
index (schema v13, which carries structured metadata) on the local filesystem, retention 7 days
applied by the compactor (`retention_enabled`, `limits_config.retention_period: 168h`; deleted
chunks go 2 hours after they are marked). Loki 3 would add a label `service_name` copied from
`service`; `discover_service_name: []` keeps the labels to `env`, `service` and `container`.

The same file serves Compose and the Windows binary. Load it with `-config.expand-env=true`:
`LOKI_DATA_DIR` (default `/loki`, the `loki-data` volume) is the data folder, and flags win over the
file, so a native run only moves the ports. With the dev-obs ports (HTTP 13100, gRPC 19095):

```powershell
loki -config.file=observability/loki/loki.yaml -config.expand-env=true -verify-config   # check only
$env:LOKI_DATA_DIR = '<data dir>'
loki '-config.file=observability/loki/loki.yaml' '-config.expand-env=true' `
  '-server.http-listen-address=127.0.0.1' '-server.http-listen-port=13100' `
  '-server.grpc-listen-address=127.0.0.1' '-server.grpc-listen-port=19095'
```

PowerShell splits an unquoted argument like `-config.file=...` at the dot: quote each flag. Loki
answers `ready` on `/ready` about 15 to 30 seconds after the start (the ingester joins its ring
first); `/config` shows the configuration it really runs with.

## Grafana Alloy (S3-02)

Alloy collects the logs and sends them to Loki. Both collectors import `modules/flashmart.alloy`,
so a line gets the same processing whatever reads it:

1. e-mail addresses and phone numbers anywhere in the line become `[EMAIL]` and `[PHONE]` (second
   redaction layer after pino, architecture.md section 7.3);
2. JSON lines (pino, Caddy) are parsed; the entry takes the time the service wrote (`time` of pino,
   `ts` of Caddy);
3. `request_id` and `order_id` become structured metadata, never labels, so the number of streams
   does not grow with traffic: `{service="api"} | request_id="<id>"`;
4. the labels are `env` (from `APP_ENV`), `service` and `container`, and nothing else.

`docker.alloy` (Compose service `alloy`, profile `observability`) lists the containers of the
Compose project `flashmart` through the read-only Docker socket; `service` is the Compose service,
or the Docker label `flashmart.service` (`caddy-dev` is `caddy`). `files.alloy` is for a machine
without Docker: it tails `LOG_DIR/<service>.log` and `LOG_DIR/<service>.<anything>.log`
(`api.log`, `api.stderr.log`), and `container` is the service name. With the dev-obs ports (Loki
13100, Alloy UI 19145):

```powershell
alloy fmt --test observability/alloy/files.alloy      # every .alloy file, exit 0 when formatted
alloy validate observability/alloy/files.alloy
$env:LOG_DIR = '<log dir>'; $env:LOKI_URL = 'http://127.0.0.1:13100'
alloy run observability/alloy/files.alloy --server.http.listen-addr=127.0.0.1:19145 `
  '--storage.path=<data dir>'
```

`http://127.0.0.1:19145/-/ready` answers `Alloy is ready`; the UI on the same address shows each
component and its health. The storage path keeps the read position of each file, so a restart does
not send lines twice.

## Streams stay flat (S3-03)

A Loki stream is one set of labels. With `env`, `service` and `container` only, the number of
streams follows the number of containers, not the traffic; one label per request would open a
stream per request and blow up the index. `packages/dev-tools/src/loki-streams.ts` counts the
streams of a window per service and exits 1 when a stream carries another label:

```powershell
node packages/dev-tools/src/loki-streams.ts --loki http://127.0.0.1:13100 --since 15
```

Run it after a baseline load and again after doubling it: the count must not move. A request is
found by its metadata instead, `{env="local"} | request_id="<id>"`.

## Two layers of redaction (S3-04)

Layer 1 is pino in every service (`REDACT_PATHS` of `packages/telemetry/src/logger.ts`, the fields
of architecture.md section 7.3): they become `[REDACTED]` before the line is written. Layer 2 is the
first stage of `modules/flashmart.alloy`: any e-mail address or Vietnamese phone number left in the
line, such as one inside an error message, becomes `[EMAIL]` or `[PHONE]` before Loki sees it.
That includes the URL-encoded forms a query string carries in Caddy's access log, which pino never
sees: `%40` for `@`, `%2B84` for `+84` and `%20` between the digits (`a.b%40example.com`,
`%2B84%20912%20345%20678`); a `0...` number after an encoded character such as `%20` is masked and
the `%20` stays. Ids, prices, timestamps and order ids, plain or URL-encoded, are left alone.

`packages/dev-tools/src/alloy-redaction.ts` tests both with a fake buyer: the real logger writes
the lines, two Caddy-style access log lines carry the e-mail and phone URL-encoded, the real Alloy
binary runs them through the module (`test/redaction.alloy`, output to `loki.echo` instead of
Loki), and the check fails when the e-mail or the phone reaches the output in any form (URL-encoded
included), when a field pino knows is not `[REDACTED]`, or when a label other than `env`,
`service`, `container` appears. The unit test (`npm test`) applies the same `stage.replace`
expressions in JavaScript, the way Alloy does (only the capture groups are replaced); the script
needs the binary (CI: `.github/workflows/observability.yml`):

```powershell
node packages/dev-tools/src/alloy-redaction.ts --alloy <path to alloy>   # or $env:ALLOY_BIN
```

## Logs dashboard and links from metrics (S3-06)

`FlashMart / Logs` (`grafana/dashboards/logs.json`, datasource uid `loki`) shows log lines per
second and errors per second by service, the lines themselves, and a table of lines by service and
level. Filters: `env`, `service` (stream labels), `level` (`detected_level`, which Loki takes from
the `level` field), `request_id` (structured metadata, prefix match) and a text. Following one
order: paste its `request_id` (from an error page or an api answer) and the lines of api,
payment-mock and worker for that request appear together.

The metric panels of `FlashMart / Service overview` (rates, 5xx, latency, routes, jobs) have data
links: click a point and choose "Logs of <service> in this time range" or "Errors and warnings of
<service> ...", which opens the Logs dashboard with the same env, service and time range.
`check:dashboards` checks LogQL queries (stream selectors on `env`, `service`, `container` only)
and every link between dashboards (the uid and the `var-` names must exist).

## Ingest limits and telemetry usage (S3-08)

`limits_config` of `loki/loki.yaml` refuses what would hurt Loki: 4 MB/s per tenant (bursts of
8 MB), 1 MB/s per stream (bursts of 4 MB), at most 500 streams, 5 label names per stream, label
values up to 256 characters, 16 structured metadata entries, lines older than the retention; a
line over 256 KB is cut to 256 KB. A refused push gets HTTP 400 (labels, age) or 429 (rate,
streams), and Alloy logs the reason. Checked on the native binary (22/12/2026): a stream with 6
labels gets 400 "has 6 label names; limit 5", a line 8 days old 400 "timestamp too old", a
`request_id` label 429 "maximum active stream limit exceeded" at the 500th stream, and a 300 KB
line is stored as 262144 bytes.

`FlashMart / Telemetry usage` (`grafana/dashboards/telemetry-usage.json`) shows what each service
costs: series in Prometheus, samples per second and series per scrape job (from the recording rules
of `meta.rules.yml`), then log bytes and lines in the last 24 hours, bytes per second and streams
per service (LogQL on Loki). The budgets are in `docs/telemetry-policy.md`.

## Alerts (Sprint 4)

Every alert of plan section 6 is in `prometheus/rules/*.alerts.yml` with the labels `severity`
(`critical`, `warning`, `info`, `none`) and, for symptoms of the application, `layer="app"` and
`service`; and the annotations `summary`, `description`, `runbook_url` (always
`docs/runbooks/<alert>.md` on `main`) and `dashboard_url` (Grafana at `localhost:3001`). Burn rates
and the error budget: `docs/slo.md`, dashboard `FlashMart / SLO`.

A scrape target down is `ServiceDown` for the app services, `NodeExporterDown` for node_exporter and
`TargetDown` (warning, 5 minutes, D85) for every other job but Loki and Alloy (`LogPipelineErrors` with
reason `down`): the exporters, Prometheus, Grafana, Alertmanager, Caddy and blackbox_exporter. Without it a dead postgres-exporter or
redis-exporter would take `pg_up` or `redis_up` with it, and `PostgresDown` or `RedisDown` could
never fire. A target refused for its `sample_limit` is `ScrapeSampleLimitHit` instead.

```powershell
promtool check rules --lint=all --lint-fatal observability/prometheus/rules/*.yml
promtool test rules observability/prometheus/tests/*.test.yml
npm.cmd run check:alerts        # severity, annotations, runbook file, dashboard in Git, a firing test
amtool check-config observability/alertmanager/alertmanager.yml observability/alertmanager/alertmanager.null.yml
$env:AMTOOL_BIN = '<path to amtool>'; npm.cmd run check:alertmanager-routes   # routes.cases
npm.cmd run check:telegram-template     # the Telegram message of large groups fits (D84), same AMTOOL_BIN
```

Alertmanager routes `critical` and `warning` to Telegram (repeat 1 hour and 4 hours), keeps
`info` on the dashboards, sends `Watchdog` to healthchecks.io only and
`AlertmanagerNotificationsFailing` to its `/fail` URL, or to Telegram when the failing integration
is the webhook, healthchecks.io itself (D86). Inhibition: `ServiceDown` hides the
`layer="app"` alerts of the same service, `PostgresDown` all `layer="app"` alerts of the env,
`NodeExporterDown` the container alerts and the `TargetDown` of the staging-host jobs (cAdvisor, the two exporters, Caddy). Secrets are files written by the entrypoint of
the Compose service from `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTHCHECKS_PING_URL`
(`docs/setup/alert-channels.md`). When one of them is empty, the entrypoint logs one warning and runs
`alertmanager.null.yml` instead: every alert goes to a local `null` receiver, visible in Grafana and
the Alertmanager UI, sent nowhere (D71).

The Telegram message (`templates/telegram.tmpl`) of a group starts with the header (status, alert
name, severity, env, number firing), then at most 5 alerts, firing before resolved, each with its
summary, its description cut to 400 characters, its start and its links, and ends with
`+ N more in this group, see Alertmanager or Grafana` when the group has more (D84). Alertmanager
0.35.1 would otherwise replace a message over 32 KiB or 4096 visible characters with "message length
exceeds Telegram limits", which happens from about 10 alerts of one name (for example
`ContainerRestarted` after a Docker daemon restart). `check:telegram-template` renders groups of up
to 30 alerts with `amtool template render --template.type=html` and checks the limits, the tags and
the escaping.

Probes (blackbox_exporter): job `blackbox-gateway` (home page and `/api/public/products` through
Caddy) and `blackbox-healthz` (`/healthz` of each service on its internal port, labelled with that
service). Their target files carry the path and the exporter address as group labels. For a native
run, move them with `--set` and `--label` (as many addresses as `/healthz` groups: one each, in the
order web, api, worker, payment-mock):

```powershell
npm.cmd run prometheus:targets -- --mode dev ... `
  --set blackbox-gateway=127.0.0.1:8380 --set blackbox-healthz=127.0.0.1:9701,127.0.0.1:9702,127.0.0.1:9703,127.0.0.1:9704 `
  --label blackbox-gateway:__blackbox_exporter=127.0.0.1:29115 --label blackbox-healthz:__blackbox_exporter=127.0.0.1:29115 `
  --set alertmanager=127.0.0.1:29093 --skip loki --skip alloy
```

## Traces (plan 13.1, D43)

Tracing is opt-in: a service sends spans only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set
(`http://tempo:4318` in full mode, `http://127.0.0.1:4318` for the apps on the host, Parameter
Store `/flashmart/staging/otel_exporter_otlp_endpoint` on staging). Unset, nothing is loaded and
tests and local runs behave as before.

- `node --import @flashmart/telemetry/register-tracing src/main.ts` (package.json, Dockerfiles)
  starts the OpenTelemetry Node SDK before the app: spans of http, express (routers and handlers,
  no middleware spans), pg (statement text, never values), ioredis and undici (`fetch`). The
  internal ports' `/metrics`, `/healthz`, `/readyz` are not traced. Services: api, worker,
  payment-mock; web is not traced in version 1.
- BullMQ: `JobProducer` and the worker's `order-paid` job wrap `add` in a PRODUCER span and store its
  W3C context in the job field `trace_context`; the worker runs each job in a CONSUMER span with
  that parent, so callback -> `order-paid` -> `email` is one trace.
- The span of a request or job has the attribute `request_id`: in Grafana Explore, Tempo, TraceQL
  `{ span.request_id = "<id>" }`.
- Every log line written inside a span has `trace_id`: a JSON field, never a label. The Loki
  datasource turns it into a link to Tempo (derived field `TraceID`); a span links back to its log
  lines (`tracesToLogsV2`, line filter on the trace id).
- `http_server_request_duration_seconds` carries `trace_id` exemplars while tracing is on; /metrics
  then answers in the OpenMetrics format, and Prometheus stores them with
  `--enable-feature=exemplar-storage`. Grafana links an exemplar to Tempo (`exemplarTraceIdDestinations`).

## DORA dashboard (plan 13.1)

`grafana/dashboards/dora.json` (uid `flashmart-dora`) shows the four DORA keys of staging:

| Key | Source |
|---|---|
| Deployment frequency | `flashmart_deploys_total{kind="deploy"}`; cross-check: distinct `flashmart_build_info` versions per service |
| Lead time for changes | `flashmart_deploy_lead_time_seconds_sum / _count` (commit time from the owner's git clone or `COMMIT_TIMESTAMP`) |
| Change failure rate | rollbacks / deploys (`kind="rollback"` from `rollback-staging.sh`); a fix forward is only in the postmortem |
| Time to restore | region annotations with the tag `incident`, added by hand from the postmortem (`docs/postmortems/TEMPLATE.md`, section DORA) |

The deploy metrics come from `deploy/scripts/lib/deploy-metrics.sh`: `deploy-staging.sh` runs it on
the staging host after every service is ready and writes `/var/lib/flashmart/textfile/flashmart_deploy.prom`,
which node_exporter reads with `--collector.textfile.directory` (hosts/staging.yaml), so job `node`
scrapes it. Why a textfile: Pushgateway is not in the stack; remote write would need a path from the
owner's machine to Prometheus on the monitoring host (port forward) and a client, and a failed push
would lose the deploy; the textfile is written by the command that already runs on the host, and the
counters survive restarts of Prometheus and of the host (EBS). Locally there are no deploys: only the
`flashmart_build_info` panel has data.

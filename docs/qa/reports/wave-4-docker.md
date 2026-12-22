# Báo cáo kiểm thử đợt 4: stack Docker Compose

> Người viết: tester, 22/12/2026. Đợt kiểm thử 4 (Docker Desktop đã có): S1-11 chạy thật, profile observability, ảnh chaos, kiểm lại BUG-006 và BUG-007, Sprint 6 và các phần mở rộng. Đợt trước: [sprints-2-4.md](sprints-2-4.md).

## 1. Môi trường

- Branch `qa/sprint-1` @ `2d108fa` (đã gộp `feat/sprint-7`: Sprint 1 đến 6 và phần mở rộng), `npm ci` sạch.
- Docker Desktop, engine 29.10.2, Compose 5.8.1, 8 GB cho Docker. Engine dùng chung với `splitly-*`, `k6-soak`: không đụng tới, chỉ thao tác trên project Compose `flashmart`.
- Trước `up`: không tiến trình nào nghe trên các cổng stack công bố (5432, 6379, 1025, 8025, 4000, 9402, 9403, 4002, 9404, 3000, 9401, 8080, 9180, và 9090, 3001, 3200, 4318, 3100, 12345, 9093, 9115, 9405, 9100, 8088, 9187, 9121 của observability); `splitly-control-plane` giữ 80, 443, 63238, không trùng. Không có container, volume hay network `flashmart` nào từ trước.
- Secret: file env dùng một lần `C:\Users\a\.flashmart-dev\tester-stack.env` (ngoài repo), dựng từ `.env.example`, giá trị ngẫu nhiên 32 byte hex; Telegram và healthchecks là giá trị giả. Không in, không commit, xoá cuối đợt. `npm run check:compose-env`: `0 problem(s)`.
- `GIT_SHA` = HEAD, `VERSION=0.1.0-qa-wave4`. Công cụ: k6 2.4.0, gitleaks 8.30.1 (binary trong `C:\Users\a\.flashmart-dev\tools\`), Playwright 1.66.1 với Chrome cài sẵn (`E2E_BROWSER_CHANNEL=chrome`).

## 2. S1-11: stack đầy đủ (bước 1)

Lệnh: `docker compose -f deploy/compose/compose.yaml --env-file <file> --profile app up --build -d --wait`.

| Kiểm tra | Kết quả thật |
|---|---|
| Build và `--wait` | 5 image (`api`, `migrate` dùng chung Dockerfile của api, `worker`, `payment-mock`, `web`) build xong, `--wait` thoát 0 sau khoảng 5 phút lần đầu. `ps -a`: `migrate` `Exited (0)`, 8 container còn lại `Up (healthy)` |
| Migration và seed | `migrate` (theo README: migration rồi seed trong cùng service) log `db.migrated` rồi `db.seeded` (`products_created: 50`, `flash_sales_created: 1`) |
| `npm run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180` | `13 checks, 0 failed.`, exit 0 |
| k6 smoke `k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/smoke.js` | exit 0; threshold `checks rate==1` 100 %, `http_req_failed rate==0` 0 %; `checks_succeeded 100.00% 80 out of 80` |
| Mua bằng trình duyệt: `npx playwright test --project=stack e2e/buy-order.spec.ts` (`E2E_BASE_URL=http://127.0.0.1:8080`, `E2E_MAILPIT_URL=http://127.0.0.1:8025`) | `4 passed (18.7s)`: 3 lần mua thành công liên tiếp (AC-S1-09-01) và 1 lần thanh toán thất bại (AC-S1-09-02) |
| `flashmart_build_info` trên 9402, 9403, 9404, 9401 | `version="0.1.0-qa-wave4"`, `commit` = HEAD trên cả 4 service |

Non-root và healthcheck (`docker inspect`, `docker exec id -u`, `docker top`, chỉ container `flashmart-*`):

| Container | Image | User | Tiến trình chạy bằng | Healthcheck |
|---|---|---|---|---|
| api, worker, payment-mock, web | `flashmart-*` (Dockerfile 2 stage) | `node` | uid 1000 | `CMD-SHELL` wget `/readyz` cổng nội bộ |
| migrate | `flashmart-migrate` (image của api) | `node` | (job một lần, đã thoát 0) | image có HEALTHCHECK; compose `healthcheck: disable: true` đúng chủ đích cho job một lần |
| caddy | `caddy:2.11.9-alpine` | `65534:65534` | nobody | `CMD-SHELL` wget `/healthz` cổng metrics |
| postgres | `postgres:18.7-alpine` | (entrypoint hạ quyền) | uid 70 `postgres` | `CMD-SHELL` |
| redis | `redis:8.8.6-alpine` | (entrypoint hạ quyền) | uid 999 `redis` | `CMD-SHELL` |
| mailpit | `axllent/mailpit:v1.35.1` | rỗng | root | `CMD` |

Ghi chú: mailpit (image bên thứ ba, chỉ có ở local, không có trên staging) chạy bằng root. S1-11 nói về Dockerfile của các service FlashMart (plan.md dòng 215), nên không tính là lỗi; nếu muốn chặt hơn có thể thêm `user:` cho mailpit trong `compose.yaml` (đề xuất, TL quyết).

S1-11 VERDICT: PASS

## 3. Profile observability ở chế độ full (bước 2) và S3-05

Lệnh: thêm `--profile observability` vào lệnh trên (`PROMETHEUS_MODE=full`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318` cho bước 5, `SYNTHETIC_BASE_URL=http://caddy:8080`). `--wait` thoát 0; 21 container, `migrate` `Exited (0)`, các service có healthcheck đều `healthy`; alloy, loki, tempo, redis-exporter, synthetic-checkout `Up` (không có healthcheck, đúng README). Bộ nhớ thật của project `flashmart`: khoảng 1,4 GB (`sum(container_memory_working_set_bytes{name=~"flashmart-.*"})`).

| Kiểm tra | Kết quả thật |
|---|---|
| `/api/v1/targets` | 20/20 `up`, 16 job: alertmanager, alloy, api, blackbox-gateway (2), blackbox-healthz (4), caddy, cadvisor, grafana, loki, node, payment-mock, postgres, prometheus, redis, web, worker. node_exporter và cAdvisor lần đầu được kiểm thật |
| 12 recording rule cần node_exporter và cAdvisor (đợt 3 không có dữ liệu) | Cả 12 có dữ liệu: `instance:node_cpu_utilisation:rate5m` 1 series, `instance:node_load1_per_cpu:ratio` 1, `instance:node_memory_utilisation:ratio` 1, `instance_mountpoint:node_filesystem_avail_bytes:ratio` 20, `instance:node_network_receive_bytes_excluding_lo:rate5m` 1, `instance:node_network_transmit_bytes_excluding_lo:rate5m` 1, `instance_device:node_disk_io_time_seconds:rate5m` 5, `name:container_cpu_usage_seconds:rate5m` 20, `name:container_memory_working_set_per_limit:ratio` 20, `name:container_network_receive_bytes:rate5m` 20, `name:container_network_transmit_bytes:rate5m` 20, `name:container_start_time_seconds:changes10m` 20 |
| cAdvisor chỉ giữ container của project | `count by (name) (container_cpu_usage_seconds_total)`: 20 tên `flashmart-*` và cgroup gốc `id="/"` (mức máy, `name` rỗng). 0 series có `name` của `splitly-*`, `k6-soak`, `a4-*` |
| Loki qua `docker.alloy` | Label: chỉ `container`, `env`, `service` (`env=local`); `service` 20 giá trị, `container` 20 giá trị đều `flashmart-*`, không có log của project khác. `node packages/dev-tools/src/loki-streams.ts --loki http://127.0.0.1:3100 --since 15`: `20 stream(s)`, exit 0. `request_id` là structured metadata: `count_over_time({env="local"} \| request_id != "" [15m])` có dữ liệu cho api, caddy, web |
| Grafana | 9/9 dashboard của `observability/grafana/dashboards` được provision (folder FlashMart); datasource Loki, Prometheus, Tempo đều health `OK`. `npm run check:dashboards -- --grafana-url http://127.0.0.1:3001 --var env=local` (sau một lượt k6 smoke): `164 queries: 143 with data, 21 without; 0 failure(s).`, exit 0; dashboard Infrastructure có dữ liệu ở mọi panel. Không có dữ liệu: các panel DORA về deploy (local không có deploy, đúng README), annotation chaos, 5xx theo route, panel job của worker khi biến service mặc định |

Ghi chú: dashboard DORA mặc định `env=staging`, nên ở local panel "Versions seen" chỉ có dữ liệu khi chọn `env=local` (README nói panel này có dữ liệu ở local). Không phải lỗi.

S3-05 (`docker inspect` `HostConfig.LogConfig` của 21 container `flashmart-*`): 21/21 `json-file`, `max-size=10m`, `max-file=3`; 21/21 có giới hạn bộ nhớ và CPU, restart `unless-stopped` (riêng `migrate`: `no`).

S2 trên Docker (node_exporter, cAdvisor, Loki qua Docker, Grafana): PASS, ghi trong bảng trên.

S3-05 VERDICT: PASS
## 4. Ảnh chaos và GD-3 trên stack (bước 3)

- Build local, không push (cùng build argument với `.github/workflows/chaos-image.yml`, chỉ api có biến thể): `docker build -f apps/api/Dockerfile --build-arg CHAOS_VARIANT=<v> --build-arg VERSION=0.0.0-sha.2d108fa.<v> --build-arg GIT_SHA=<HEAD> -t flashmart-api:qa-<v> .` cho `oversell` và `cardinality`: cả hai exit 0. `docker image inspect`: `User=node`, có HEALTHCHECK, label `io.flashmart.chaos-variant=<v>`, env `CHAOS_VARIANT=<v>`.
- Chạy `oversell`: file override ngoài repo (`image: flashmart-api:qa-oversell`, `pull_policy: never`, `CHAOS_ENABLED: 'true'` chỉ cho api), `up -d --wait --no-build api`. `/metrics`: `flashmart_build_info{version="0.0.0-sha.2d108fa.oversell"}`, `flashmart_chaos_fault_enabled{fault="oversell"} 1` ngay từ lúc khởi động (biến thể bật công tắc, không cần gọi enable).
- k6 `flash-sale.js` (`BEFORE=15s RAMP=30s HOLD=1m RAMP_DOWN=10s`, tồn kho FM-0001 100/100): `flashmart_db_query_duration_seconds_count{query="read_stock"}` 622 (đường code của biến thể chạy thật), nhưng bán đúng 100 đơn, `available` 0: ở 7,5 đơn/giây hai giao dịch hiếm khi cùng đọc tồn kho trước khi một giao dịch commit, nên lần chạy này không bán vượt.
- Đợt đồng thời: nhập thêm 5 đơn vị cho FM-0001 (`UPDATE inventory SET initial = initial + 5, available = available + 5`, giống nhập kho), rồi 60 `POST /api/orders` cùng lúc qua Caddy (mỗi đơn một `customer_ref`): `{"201":13,"409":47}`, `initial=105`, `available=-8`. Sau khoảng 60 giây: `flashmart_inventory_oversold_units{sku="FM-0001"} 8`, `flashmart_inventory_available_units -8`, `ALERTS{alertname="InventoryOversold",alertstate="firing",severity="critical"}` = 1, Alertmanager nhận alert `active`, `startsAt=2026-12-22T12:29:02Z`.
- Khôi phục: `up -d --wait --no-build api` không có override (12:29:58 UTC): image `flashmart-api`, `flashmart_build_info{version="0.1.0-qa-wave4"}`, `flashmart_chaos_fault_enabled{fault="oversell"} 0`, `GET :9402/internal/chaos` 404. Dữ liệu bán vượt vẫn còn trong database (đúng thiết kế: alert không có `layer="app"`, giữ trạng thái cho tới khi xử lý đơn); các đơn `pending_payment` hết hạn sẽ trả lại tồn kho.
- Biến thể `cardinality` chỉ build (brief không yêu cầu chạy).

Quan sát (không ghi bug, mới thấy 1 lần): trong lượt k6 với image `oversell` và `CHAOS_ENABLED=true`, Caddy trả 16 lần 502 trong 12:25:00.9 đến 12:25:01.6 UTC (`dial tcp 10.89.0.134:4000: i/o timeout`, `dial_timeout 2s` của Caddyfile); cùng lúc `nodejs_eventloop_lag_max_seconds{job="api"}` lên 2,38 s và p99 1,3 s (api giới hạn 1 CPU, có throttle CFS). Cùng kịch bản với image thường ngay sau đó (12:32:06 đến 12:34:02, tồn kho đã hết nên đa số là 409): 0 lần 502, lag max 0,42 s, p99 33 ms, `http_req_duration p(95)=67.72ms`. Hai lượt khác nhau cả về image lẫn lượng đơn thành công, và engine Docker đang chạy cả `k6-soak` và cluster kind của project khác, nên chưa kết luận được nguyên nhân; đề xuất lặp lại trong GD-1 hoặc GD-3 có giám sát CPU của host.

GD-3 trên stack Docker (S6, ảnh chaos `oversell` làm InventoryOversold bắn): PASS.
## 5. Kiểm lại S1-13 (BUG-006) và S4-13 (BUG-007) (bước 4)

S1-13:

| Kiểm tra | Kết quả thật |
|---|---|
| `gitleaks git --no-banner --redact .` (gitleaks 8.30.1, cùng bản image `tools.yaml`; chạy binary vì worktree có `.git` là file trỏ ra ngoài thư mục mount `/repo` của container) | `177 commits scanned`, `no leaks found`, exit 0 |
| `.gitleaksignore` (D57) | Đúng một fingerprint `1a802ea04ef0…:apps/api/test/integration/harness.ts:generic-api-key:11` kèm 3 dòng lý do; không có `.gitleaks.toml`, không allowlist theo đường dẫn. Hằng hiện tại `FIXTURE_JWT_SECRET`, giá trị đọc ra là fixture (không dán ở đây) |
| Nội dung `.github/workflows/ci.yml` | Job `integration`: service `postgres:18.7-alpine`, `redis:8.8.6-alpine`, `axllent/mailpit:v1.35.1` có healthcheck, env `POSTGRES_PORT`, `TEST_REDIS_URL` db 15, `TEST_SMTP_*`, `TEST_MAILPIT_URL`, rồi `npm ci` và `npm run test:integration`. Job `gitleaks`: `fetch-depth: 0`, `persist-credentials: false`, `docker compose -f deploy/compose/tools.yaml run --rm gitleaks`. `actionlint` 1.7.12 (với shellcheck 0.11.0): exit 0. `node --test packages/dev-tools/test/ci-workflow.test.ts packages/dev-tools/test/alert-counters.test.ts`: `tests 13, pass 13, fail 0` |
| Job `integration` mô phỏng bằng container (cùng image với service của CI): database `flashmart_test` tạo trong container `flashmart-postgres-1`, Redis db 15 của `flashmart-redis-1`, Mailpit `flashmart-mailpit-1` | `npm run test:integration`, exit 0: `tests 112 pass 112`, `tests 15 pass 15`, `tests 23 pass 23`, 0 fail, 0 skipped |

Chưa có lượt CI thật trên GitHub (không push được): kết luận dựa trên cùng lệnh và cùng image.

S1-13 VERDICT: PASS

S4-13 (BUG-007, D58), trên stack thật:

- api vừa khởi động lại (12:29:58 UTC, bước 3): `/metrics` đã có `flashmart_payment_callbacks_total{result="processed"} 0`, `{result="duplicate"} 0`, `{result="invalid_signature"} 0`; cũng có sẵn `flashmart_checkout_rejected_total` (3 series), `flashmart_orders_closed_total{reason="payment_failed"} 0` (api) và `{reason="expired"} 0` (worker).
- 12:30:22 UTC: 8 callback chữ ký sai qua Caddy (`POST /api/payments/callback`, `X-Signature: sha256=000…`): 8 lần `401`. Sau 45 giây: `increase(...[5m]) = 8.25`, `min_over_time(...[10m]) = 0` (mẫu đầu là 0, khác đợt 3 là 8), `PaymentSignatureInvalidSpike` `firing`, `activeAt 12:30:50Z`. Đợt đầu tiên sau khi api khởi động đã làm alert bắn.
- promtool 3.17.0: `promtool test rules` 14 file `observability/prometheus/tests/*.test.yml`, 14 `SUCCESS`, exit 0.

S4-13 VERDICT: PASS
## 6. Sprint 6 và phần mở rộng (bước 5)

### 6.1 Công tắc chaos khi tắt (`CHAOS_ENABLED=false`)

- `chaos.ps1 -Service api|payment-mock|web list` (token đúng): exit 1, `chaos: 404: chaos is disabled on this service`. `PUT /internal/chaos` có token đúng trên 9402, 9404, 9401: 404 cả ba.
- `flashmart_chaos_fault_enabled`: 0/5 (api), 0/4 (payment-mock), 0/1 (web) bằng 1.
- Image `flashmart-api:qa-oversell` chạy với `CHAOS_ENABLED=false`: `flashmart_chaos_fault_enabled{fault="oversell"} 0`; FM-0003 đặt còn 5, 60 đơn đồng thời: `{"201":5,"409":55}`, `available` 0, không có query `read_stock` (chỉ `reserve_stock` 60). Biến thể không có tác dụng khi chaos tắt. Sau đó trả lại image thường và tồn kho của FM-0003.

S6 chaos switches inert when disabled VERDICT: PASS

### 6.2 `deploy/scripts/chaos.ps1` trên stack (`CHAOS_ENABLED=true`, token từ `$env:CHAOS_TOKEN`)

| Lệnh | Kết quả thật |
|---|---|
| `-Service payment-mock list` | exit 0, JSON 4 fault (`payment_latency_ms`, `payment_error_rate`, `payment_duplicate_rate`, `payment_drop_rate`), mọi `value` 0 |
| `-Service payment-mock enable payment_latency_ms=8000 payment_error_rate=0.3` | exit 0, `value` 8000 và 0.3; `/metrics`: `flashmart_chaos_fault_enabled{fault="payment_latency_ms"} 1`, `{fault="payment_error_rate"} 1` |
| `-Service payment-mock disable` | exit 0, mọi `value` 0 |
| `-Service api enable oversell=1`, rồi `disable oversell` | exit 0, `oversell` 1 rồi 0; Loki có `event="chaos.toggled"` (`previous`, `value`), không dòng log nào chứa token |
| `-Service web list` | exit 0, `cache_errors` 0 |
| `-Service api enable nonexistent=1` | exit 1, `400 invalid_faults` `unknown fault "nonexistent"` |
| Không có `CHAOS_TOKEN`; `-Url http://10.0.0.5:9402`; token sai (curl) | exit 1 `CHAOS_TOKEN is not set`; exit 1 `only a loopback URL ... is accepted`; 401 |

Sau đó trả `CHAOS_ENABLED=false`: `GET :9402/internal/chaos` 404.

S6 chaos.ps1 VERDICT: PASS

### 6.3 Mẫu tài liệu

`docs/gamedays/GD-1.md` đến `GD-5.md`, `docs/postmortems/TEMPLATE.md` (Summary, Impact, Timeline giờ Việt Nam, Detection, Root cause 5 whys, Resolution, What went well, What went poorly, Action items, thêm DORA và Before and after the fix cho S6-06: đủ các mục plan.md 8.3), `docs/reports/capacity-TEMPLATE.md` (S6-08), `docs/reports/ops-review-TEMPLATE.md` (S6-10). 33 alert, mỗi alert có `docs/runbooks/<TênAlert>.md` (34 file). Lệnh `chaos.ps1` trong các GD khớp với tên fault thật của endpoint.

S6 templates VERDICT: PASS

GD-3, image `oversell` làm InventoryOversold bắn rồi khôi phục: mục 4.

S6-03 GD-3 oversell image VERDICT: PASS

### 6.4 freshness-exporter (S5-11)

- `--profile freshness`, image build từ `apps/freshness-exporter` (`User=node`, healthy, log `json-file` 10m x 3, 128 MB). Prometheus local không có job `freshness` (chỉ có trong `prometheus.aws.yml`, đúng README), nên đọc `:9405/metrics`.
- Caddy local không cache, nên dùng một "CDN" giả trên host (`127.0.0.1:4191`, script Node tạm ngoài repo, proxy tới api `:4000`, khi bật thì trả giá FM-0001 cũ hơn 1000 đồng); `FRESHNESS_CDN_BASE_URL=http://host.docker.internal:4191`, `FRESHNESS_ORIGIN_BASE_URL=http://api:4000`, `FRESHNESS_INTERVAL_SECONDS=10`.
- Khi hai bản giống nhau: `flashmart_cdn_stale_seconds{object="product_list"|"product_flash"} 0`, `flashmart_cdn_probe_success 1`. Bật bản cũ lúc 12:45:30 UTC: log `freshness.stale` cho cả hai object lúc 12:45:35, sau 35 giây `stale_seconds` 20.049 và 20.156. Tắt lúc 12:46:05: về 0 sau 15 giây.
- Ghi chú: lần thử đầu với cổng 4190 cho `freshness.probe_failed` `fetch failed: bad port`: 4190 nằm trong danh sách "bad ports" của chuẩn Fetch (undici chặn). Không phải lỗi của exporter; chỉ cần nhớ khi chọn cổng cho `FRESHNESS_*_BASE_URL`.

S5-11 VERDICT: PASS

### 6.5 Tracing (plan 13.1, D43, D65)

- `OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318` cho api, worker, payment-mock (full mode). Tempo search `{ resource.service.name = "worker" && span:kind = consumer }`: trace `189a28bca340ca5ccda9907f88674f5d`, 25 span (payment-mock 3, api 14, worker 8), một trace duy nhất: payment-mock `POST /pay/:session_id/complete` (SERVER) -> api `POST /api/payments/callback` (SERVER, con của span payment-mock) -> api `order-paid publish` (PRODUCER) -> worker `order-paid process` (CONSUMER, con của span PRODUCER của api) -> worker `email publish` -> worker `email process`. Span SERVER và CONSUMER có attribute `request_id` (cùng `request_id` của callback trên các job).
- Log theo trace: Loki `|= "189a28bc..."` ra `order.paid` (api), `payment.session.completed`, `payment.callback.delivered` (payment-mock), `email.sent`, `job.completed` x2 (worker).
- Exemplar: `query_exemplars` của `http_server_request_duration_seconds_bucket{job="api"}` trong 30 phút: 64 series, 595 exemplar có `trace_id`.
- Datasource Tempo trong Grafana health `OK`. Cảnh báo `DEP0205` của Node 26: 1 dòng mỗi service lúc khởi động (known issue theo D65); không có lỗi export OTLP.

Tracing VERDICT: PASS

### 6.6 DORA (plan 13.1)

- `promtool test rules dora.rules.test.yml`: `SUCCESS` (6 phép kiểm ở 43h và 5h cho `env_kind:flashmart_deploys:increase30d`, `...:increase1d`, `env:flashmart_change_failure:ratio30d`, `env:flashmart_deploy_lead_time_seconds:mean30d`); cả 14 file test cùng pass (mục 5).
- Prometheus của stack đã nạp group `dora`, 4 rule đều `health=ok`. Dashboard `flashmart-dora` được provision; ở local chỉ panel "Versions seen" có dữ liệu (với `env=local`), các panel deploy không có vì local không có deploy (README). `deploy/scripts/lib/deploy-metrics.sh` chỉ chạy trên host staging: chưa kiểm ở đây.

DORA VERDICT: PASS
## 7. Bug và quan sát (bước 6)

| Bug | Severity, priority đề xuất | Tóm tắt |
|---|---|---|
| [BUG-010](../bugs/BUG-010-host-disk-alert-counts-windows-drive.md) | S4, P3 | `HostDiskWillFillSoon` trên Docker Desktop bắn 5 lần cho ổ C: của Windows (5 mount `9p`), trái với README "node_exporter đo Linux VM, không đo Windows" |

Cập nhật bug cũ: BUG-006 và BUG-007 chuyển sang "Đã kiểm" (mục 5).

Quan sát, không ghi bug:

- 502 và event loop của api tới 2,38 s, 1 lần, trong lượt k6 với image `oversell` (mục 4); không lặp lại với image thường.
- Alert đang firing ở cuối đợt: `Watchdog` (luôn bắn, đúng thiết kế), `AlertmanagerNotificationsFailing` (token Telegram giả của đợt kiểm), `HostDiskWillFillSoon` (BUG-010). `InventoryOversold` hết bắn sau khi các đơn `pending_payment` của GD-3 hết hạn (`flashmart_inventory_oversold_units{sku="FM-0001"} 0`, tồn kho 105/72).
- Ổ C: của máy còn khoảng 8 GB trống. Docker Desktop lưu image và volume trên ổ này.
- mailpit chạy bằng root (mục 2), chỉ ở local.
- Dữ liệu đợt kiểm còn trong các volume `flashmart_*` (không `down -v`): database `flashmart` (đơn của k6, tồn kho FM-0001 105) và `flashmart_test`. PostgreSQL trong `flashmart_postgres-data` đã khởi tạo bằng mật khẩu ngẫu nhiên của file env đã xoá, nên lần `up` sau với `.env` khác sẽ không đăng nhập được: cần xoá volume đó (`docker volume rm flashmart_postgres-data` sau `down`) hoặc đổi mật khẩu trong container. Tester không xoá volume vì brief không yêu cầu.

## 8. Tổng kết

| Task | Verdict |
|---|---|
| S1-11 | PASS |
| S3-05 | PASS |
| S1-13 | PASS |
| S4-13 | PASS |
| S6 chaos switches inert when disabled | PASS |
| S6 chaos.ps1 | PASS |
| S6 templates | PASS |
| S6-03 GD-3 oversell image | PASS |
| S5-11 | PASS |
| Tracing | PASS |
| DORA | PASS |

11 PASS, 0 FAIL. Bug mới: BUG-010 (S4).
## 9. Dọn dẹp

- `docker compose -f deploy/compose/compose.yaml --env-file <file> --profile app --profile observability --profile freshness down` (không `-v`): exit 0; không còn container hay network `flashmart`; còn 9 volume `flashmart_*` (mục 7).
- Xoá hai tag image tự build ở bước 3 (`flashmart-api:qa-oversell`, `flashmart-api:qa-cardinality`); các image `flashmart-*:latest` của Compose giữ lại.
- Đã xoá file env `C:\Users\a\.flashmart-dev\tester-stack.env`, hai file override, script CDN giả và log tạm. Không đụng container, volume, network, image nào của `splitly-*`, `k6-*`, `k4-*`, `a4-*` hay project khác.
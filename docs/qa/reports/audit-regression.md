# Hồi quy cuối sau audit (tester)

> Người viết: tester, 28/12/2026. Branch `qa/sprint-1`, gốc `c19e4af`, đã merge `feat/sprint-7` (`5019b0f`, fast-forward;
> có mọi bản sửa audit backend, web, infra, observability, AUD-tl-01, AUD-tl-02, D75 tới D82). Brief:
> `audit-regression.md`, luật chung `audit-common.md`, luật Docker `tester-wave-4.md`.
> Trạng thái: XONG (bước 1 tới 4).

## 0. Môi trường

- Windows 11, PowerShell 5.1, Node.js 26.15.1, Docker Desktop engine 29.10.2. `npm.cmd ci` exit 0.
- Instance portable `tester`: PostgreSQL 55440, Redis 56380 (test dùng db 15), SMTP 56025, Mailpit 58025.
- Docker: chỉ project Compose `flashmart-audit-final` (`--profile app --profile observability`, `PROMETHEUS_MODE=full`,
  `CHAOS_ENABLED=true`, tracing `OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318`), cổng host 127.0.0.1 theo hàng tester
  (api 4100/9502, payment-mock 4102/9504, worker 9503, web 3100/9501, Caddy 8180/9280), observability 29xxx
  (Prometheus 29090, Grafana 23001, Loki 29131, Tempo 29132, Alertmanager 29193, fake webhook 29150), Mailpit UI 28025;
  PostgreSQL và Redis không mở cổng host. Trước `up` không tiến trình nào nghe trên các cổng này; network `app`
  (10.89.0.0/24) không trùng subnet của network nào đang có (`kind` 172.20/16, `splitly-*` 172.19/16, `bridge` 172.17/16).
- Script, override và file sinh ra ở `C:\Users\a\.flashmart-dev\audit-final\` (ngoài repo, chép và sửa từ
  `audit-obs\`): `prepare.ps1`, `dc.ps1`, `override.yaml`, `fake-webhook.mjs`, `loki.mjs`, `q.mjs`, `chaos.ps1`,
  `mut.ps1` (bỏ tạm bản sửa của một commit rồi đặt lại), `mutline.ps1` (đột biến một dòng rồi ghi lại đúng byte gốc).
  Khác cấu hình thật, chỉ để chạy dưới tên project khác và không gửi gì ra ngoài: filter Alloy và rule keep cAdvisor
  đổi `flashmart` thành `flashmart-audit-final`; Alertmanager có `global.telegram_api_url` trỏ fake webhook,
  `HEALTHCHECKS_PING_URL` trỏ fake webhook, `extra_hosts` chặn `api.telegram.org` và `hc-ping.com`; synthetic 60 s.
- Secret: file env dùng một lần `C:\Users\a\.flashmart-dev\tester-stack.env` dựng từ `.env.example`, giá trị ngẫu nhiên,
  Telegram và healthchecks giả; mật khẩu admin ngẫu nhiên trong file tạm cùng thư mục. Không in, không commit, xoá cuối đợt.
- `up --build -d --wait`: 22 container (21 service + `fake-webhook`), `migrate` Exited (0), các service có healthcheck đều
  `healthy`; Prometheus 20/20 target `up`.

## 1. Kiểm lại từng phát hiện audit

Cách kiểm: (a) tái hiện lỗi gốc, thường bằng cách bỏ tạm bản sửa (`mut.ps1`/`mutline.ps1`, sau đó `git status` sạch),
(b) chạy lại với bản sửa, (c) khi được thì kiểm thêm trên stack Docker thật.

| ID | Lỗi gốc tái hiện được (không có bản sửa) | Với bản sửa | Kết quả |
|---|---|---|---|
| AUD-backend-01 | Bỏ `190c57f` (`FOR UPDATE`): `audit-backend.test.ts` "a stock change and a checkout of the same product do not deadlock" not ok (1/2) | 2/2 pass | PASS |
| AUD-backend-02 | Bỏ `8de1e2e`: `chaos.test.ts` "refuses names of Object.prototype as unknown faults" not ok (11/12) | 12/12; stack: `PUT /internal/chaos` với `constructor`, `__proto__`, `toString` → 400 `invalid_faults`, không có series `flashmart_chaos_fault_enabled` lạ | PASS |
| AUD-backend-03 | Bỏ `5e2295a`: `email.test.ts` "never logs the recipient address when the SMTP server refuses it" not ok (3/4) | 4/4 pass | PASS |
| AUD-backend-04 | Bỏ `6cfe7c2`: "refuses a body over 16 KiB with 413 whatever its Content-Type" not ok (1/2) | 2/2; stack qua Caddy 8180: body 17 KiB `text/plain`, `application/octet-stream`, `application/json` → 413 `payload_too_large` có `request_id`; body nhỏ không ký → 401 `invalid_signature` | PASS |
| AUD-web-01 | Bỏ `c648e37` (`isrFlushToDisk`): `web.test.ts` "writes no cache file to disk for any product path" not ok, `expected: 19, actual: 86` | 16/16 pass; stack: 40 path `/products/<uuid lạ hoặc id sai>` qua Caddy (404×40) và 5 sản phẩm thật (200×5): 0 file mới trong container web | PASS |
| AUD-web-02 | Bỏ `e9b6e0a`: `render-errors.test.ts` "logs the checked request id, never raw header text" not ok (4/5) | 5/5 pass (D79) | PASS |
| AUD-infra-01 | `/bin/sh` của `catthehacker/ubuntu:act-24.04` là dash 0.5.12-6ubuntu5: `sh -c 'set -euo pipefail'` → `set: Illegal option -o pipefail`, exit 2. Bỏ `b18029f`: harness `act\harness\run-deploy-tests.sh` (agent SSM giả lập bằng `sh -c _script.sh`) FAIL `deploy_ok`, `rollback_ok`, `deploy_unhealthy_readyz` với đúng lỗi đó | Script SSM sinh từ `deploy-staging.sh` (116 dòng, bắt đầu `set -eu`): `dash -n` OK; `dash -n rollback-staging.sh` OK, `lib/deploy-metrics.sh` OK; harness đủ 20 case trong image act: `passed 20, failed 0` | PASS (xem ghi chú 1) |
| AUD-infra-02 | `act\harness\tag-sha.sh` trong image act: `git rev-parse --short=7 v0.7.0` = `2717805` (đối tượng tag) ≠ commit `ceb6089` | `'v0.7.0^{commit}'` = `ceb6089` = HEAD; `docs/owner-guide.md:101` dùng `^{commit}`, không tài liệu nào còn dạng cũ | PASS |
| AUD-infra-03 | (Trước sửa: mặc định `main`, đọc diff `0608afd`) | Terraform 1.17.3 `plan` trên bản sao khối `image_tag`: `main`, `latest`, `sha-12345`, `v0.7.0`, `sha-ABCDEF1` bị từ chối (`Invalid value for variable`); `sha-1234567`, `sha-1234567-oversell`, `0.7.0`, `0.7` được nhận; không đặt giá trị → `No value for required variable` | PASS |
| AUD-infra-04 | Lock file cũ (`6bfa501^`) của `bootstrap`: 1 dòng `h1:`; `terraform providers lock -platform=linux_amd64` báo "Additional checksums for this platform are now tracked" (lock file đổi) | Lock file hiện tại của `bootstrap` và `envs/lab` (bản sao tạm): "All checksums for this platform were already tracked", "found no need for changes" (aws 6.75.0, random 3.9.1) | PASS |
| AUD-obs-01 | Bỏ `ffca495`: promtool `meta.rules.test.yml` FAILED (grafana mong 0,8, được 1,592), `meta.alerts.test.yml` FAILED (ScrapeSampleLimitHit) | promtool SUCCESS ×2; stack: rule cho grafana 0,3557 (2134 mẫu sau relabel / 6000) trong khi tỉ lệ trước relabel là 0,7498; cAdvisor 0,5856 so với 0,6464 | PASS |
| AUD-obs-02 | (Runbook cũ không nhắc 503 và sự kiện) | `CheckoutErrorBudgetBurnFast.md` dòng 39, 48, 58 có 503 `database_busy` và `db.pool_exhausted`; LogQL bước 5 chạy trên Loki của stack chọn được 8 dòng `db.pool_exhausted` sau drill AUD-tl-02 | PASS |
| AUD-obs-03 | Override tạm tmpfs cũ (không `uid/gid`) cho alertmanager, `docker restart`: `restarting`, 8 lần restart, `can't create /run/alertmanager-secrets/telegram_bot_token: Permission denied` | Cấu hình thật, biến Telegram/healthchecks giả: `compose restart alertmanager` và `docker restart` đều `running`, `healthy`, RestartCount 0; thư mục `0700 65534:65534`, 4 file `0600 65534`. `compose config` với `hosts/monitoring.yaml`: tmpfs prometheus và alertmanager đều `uid=65534,gid=65534,mode=0700` | PASS |
| AUD-obs-04 | Lệnh migrate cũ (`run --rm migrate sh -c 'node src/db/migrate.ts && node src/db/seed.ts'`, 4 s): 0 dòng mới `{service="migrate"}` trong Loki sau 20 s | Sau `up`: `db.migrated` 11:26:46, `db.seeded` 11:26:47 trong Loki; sau `run --rm migrate` (11 s, exit 0): thêm 2 dòng 11:27:48 và 11:27:50 | PASS |
| AUD-tl-01 | Dưới tải CPU (24 tiến trình node quay vòng trên 20 CPU logic, CPU tổng 50-55 % cộng stack Docker), cửa sổ cũ 2 s (đổi tạm 2 hằng số trong test, đã đặt lại): 4/4 lần "answers 429 to the 4th attempt even with the right password, then 200 after the window" not ok | Cùng tải, cả suite tích hợp api 3 lần: 116/116, 116/116, 116/116 (94, 95, 91 s) | PASS |
| AUD-tl-02 | Đột biến `} else if (false && isPoolTimeout(err))`: `orders.test.ts` "answers 503 database_busy with Retry-After, never 500, and the stock stays right" not ok (11/12). (Bỏ cả `http.ts` của `e78648c` thì file unit test không nạp được: đột biến yếu, nên dùng đột biến hành vi) | 12/12; stack, chaos `db_conn_leak=1`: `GET /api/orders/<uuid>` qua Caddy → `503`, `Retry-After: 1`, `{"error":"database_busy","request_id":...}` sau 5,0 s; Loki có dòng warn `"event":"db.pool_exhausted"` cùng `request_id` `e693def7…` và `trace_id`; tắt chaos → 404 sau 6 ms | PASS |
| D75 | Đột biến bỏ `statement_timeout` khỏi `createPool`: `db.test.ts` "limits every statement on api connections to API_STATEMENT_TIMEOUT_MS" not ok (4/5) | 5/5; trong container api của stack, `createPool()` của `/app/apps/api/src/db/client.ts` với env của container: `SHOW statement_timeout` → `30s` | PASS |

Ghi chú bước 1:

1. `dash -n deploy-staging.sh` báo lỗi ở dòng 42 (`[[ "$TAG" =~ ... ]]`). Đây không phải lỗi: script ngoài có shebang
   `#!/usr/bin/env bash` và chạy trong WSL của owner; phần chạy trên EC2 bằng `sh` (dash) là script SSM sinh ra, đã qua
   `dash -n` và chạy thật dưới `sh -c` trong harness. `rollback-staging.sh` gọi `deploy-staging.sh` bằng `exec`.
2. Harness của infra (`act\harness`) vẫn còn, nhưng image `audit-harness:24.04` đã bị xoá: tôi chạy nó trong
   `catthehacker/ubuntu:act-24.04` (Ubuntu 24.04, có bash, jq, curl, git), container `--rm`.

## 2. Hồi quy đầy đủ trên Docker (`flashmart-audit-final`)

Project tạo mới lúc 11:26 UTC (không volume, network hay container nào có trước). Bước 1 chạy các drill của nó trên
cùng project này trước; ở mỗi drill tôi đã đưa stack về trạng thái bình thường (chaos tắt, container chạy lại, healthy).

| Kiểm tra | Lệnh hoặc cách làm | Kết quả |
|---|---|---|
| Profile app + observability | `dc.ps1 up --build -d --wait` | 22 container; `migrate` Exited (0); mọi service có healthcheck `healthy`; Prometheus `count(up)` 20, `count(up == 1)` 20 |
| check:gateway | `npm.cmd run check:gateway -- --url http://127.0.0.1:8180 --metrics-url http://127.0.0.1:9280` | `13 checks, 0 failed.` |
| k6 smoke | `k6 run -e BASE_URL=http://127.0.0.1:8180 loadtest/smoke.js` (k6 2.4.0) | exit 0; `checks_succeeded 100.00% 80 out of 80`; `http_req_failed 0.00% 0 out of 89`; p95 16,41 ms |
| k6 baseline 5 phút | `k6 run -e BASE_URL=http://127.0.0.1:8180 -e DURATION=5m loadtest/baseline.js` (chạy nền) | 3/3 threshold ✓ (`rate>0.99` 100 %, `p(95)<250` 12,18 ms, `rate<0.01` 0 %); `checks_succeeded 1728 out of 1728`; `http_req_failed 0 out of 1503`; p95 17,56 ms; 1426 iteration. Exit code không ghi lại vì chạy nền; k6 chỉ trả khác 0 khi threshold đỏ |
| Playwright E2E, gồm admin | `npx.cmd playwright test --project=stack` trong `apps/web` (`E2E_BASE_URL=http://127.0.0.1:8180`, `E2E_MAILPIT_URL=http://127.0.0.1:28025`, `E2E_ADMIN_PASSWORD` của lần chạy, `E2E_BROWSER_CHANNEL=chrome`) | exit 0, `36 passed (49.1s)`, gồm `admin-api.spec.ts` 3 test với api thật (AC-S1-09-12, -13, -17) và `admin.spec.ts` 5 test |
| Playwright api-down | `dc.ps1 stop api`, `npx.cmd playwright test --project=api-down`, rồi `up -d --wait --no-deps api` | `2 passed (6.7s)` (AC-S1-09-08, -09); api quay lại `healthy` |
| Một đơn qua Loki và Tempo | Đơn của E2E, `request_id` `b6f0ff8c…` (11:54:51) | Loki, cùng `request_id`: api `order.created` → payment-mock `payment.session.created` → api `order.paid` → payment-mock `payment.callback.delivered` → worker `job.completed`, `email.sent` (dòng `payment.session.completed` mang request id của request trình duyệt `3a49faf2…`, đúng D30). Tempo, TraceQL `{ span.request_id = "b6f0ff8c…" }`: 2 trace, `8a1f063a…` gốc `api POST /api/orders` (api, payment-mock, 25 span) và `9e9d6721…` gốc `payment-mock POST /pay/:session_id/complete` (payment-mock, api, worker, 25 span); `trace_id` trong log khớp hai trace |
| ServiceDown + inhibit | `dc.ps1 stop web` lúc 12:06:59 | Alertmanager có `ServiceDown{service="web"}` lúc 12:09:09, fake Telegram nhận FIRING 12:09:19. `ProbeFailed{service="web", layer="app"}` ở trạng thái `suppressed`, `inhibitedBy` = fingerprint của ServiceDown; alert giả `layer="app"` cùng `service="web"` bị chặn, alert giả `service="api"` vẫn `active` và tới Telegram. Không tin Telegram nào cho hai alert bị chặn. Bật lại web 12:11:14 → RESOLVED ServiceDown 12:12:19 |
| PostgresDown + inhibit | `dc.ps1 stop postgres` lúc 12:12:41 | PostgresDown active 12:14:02, Telegram FIRING 12:14:12. Trong Prometheus không có alert `layer="app"` nào pending hay firing (D48 `unless`); alert giả `layer="app"` bị Alertmanager chặn (`inhibitedBy` PostgresDown), alert giả không có `layer` vẫn `active` và tới Telegram. api trả 500 khi DB tắt, không restart (RestartCount 0). Bật lại postgres 12:16:27 → RESOLVED 12:17:12, api qua Caddy 200 |
| InventoryOversold (công tắc chaos `oversell`, GD-3) | Admin API hạ tồn kho FM-0003 về `available` 5 (`initial` 9), `chaos.ps1 api enable oversell=1`, 40 đơn đồng thời (k6), tắt chaos | 201 ×14, 409 ×26; `available = -9` (không có `CHECK`, cố ý theo GD-3); gauge `flashmart_inventory_oversold_units{sku="FM-0003"} 9` (18 đã bán − 9 ban đầu); `InventoryOversold` firing 12:06:02, Telegram giả 12:06:12 "FM-0003 is oversold by 9 unit(s)" |

Không có tin nào tới `api.telegram.org` hay `hc-ping.com` thật: Alertmanager chỉ gửi tới `fake-webhook:8080`, và hai tên
miền đó trỏ về 127.0.0.1 trong container. Watchdog ping `/hc/audit-final-check` mỗi phút tới fake webhook.

## 3. Bộ kiểm tra cục bộ trên worktree

Script `audit-final\checks.ps1`, biến tích hợp của instance `tester` (`POSTGRES_PORT=55440`, `TEST_REDIS_URL=redis://127.0.0.1:56380/15`,
`TEST_SMTP_HOST=127.0.0.1`, `TEST_SMTP_PORT=56025`, `TEST_MAILPIT_URL=http://127.0.0.1:58025`).

Lần chạy đầu: mọi check exit 0 trừ `test:integration`: api 115/116, test
`payments.test.ts:287` "refuses a timestamp 301 s away in either direction, accepts one 290 s old (AC-S1-05-11)" đỏ với
`200 !== 401` (BUG-011, lỗi của test). Sau bản sửa chỉ ở test (`698694e`), chạy lại toàn bộ:

| Lệnh | Kết quả |
|---|---|
| `npm.cmd run lint` | exit 0 (50 s) |
| `npm.cmd run typecheck` | exit 0 |
| `npm.cmd test` | exit 0; api 74, freshness-exporter 19, payment-mock 54, web 75, worker 29, dev-tools 343, jobs 21, telemetry 76; fail 0, skipped 0 |
| `npm.cmd run format:check` | `All matched files use Prettier code style!` |
| `npm.cmd run check:images` | `40 image reference(s), 0 not pinned.` |
| `npm.cmd run check:dashboards` | `9 dashboard(s), 164 queries, 133 rule expressions, 232 known metric names, datasource uid(s) loki, prometheus, tempo: 0 problem(s).` |
| `npm.cmd run check:compose-env` | `0 problem(s) between deploy/compose/compose.yaml, .env.example and the apps.` |
| `npm.cmd run check:alerts` | `33 alert(s) in 13 rule file(s), 71 alert test case(s), 34 runbook(s): 0 problem(s).` |
| `npm.cmd run check:alertmanager-routes` (`AMTOOL_BIN` = amtool 0.35.1) | `11 routing case(s), 0 failed.` |
| `npm.cmd run test:integration` (instance `tester`) | exit 0; api 116/116, web 16/16, worker 23/23, skipped 0 |
| promtool 3.17.0 `check rules --lint=all --lint-fatal` (13 file) | SUCCESS ×13 |
| promtool 3.17.0 `test rules` (14 file) | SUCCESS ×14 |
| promtool `check config --lint=all --lint-fatal` trong image `prom/prometheus:v3.17.0` như job CI (`run --rm --no-deps`): `PROMETHEUS_MODE=dev`, `full`, `hosts/monitoring.yaml` | exit 0 cả ba |
| amtool 0.35.1 `check-config alertmanager.yml alertmanager.null.yml` | SUCCESS ×2 |
| gitleaks 8.30.1 `git --no-banner --redact .` | `223 commits scanned.`, `no leaks found` |

Thêm cho D75: trong container worker, `createPool()` của `apps/worker/src/db.ts`: `SHOW statement_timeout` → `5s` (worker giữ 5 s).

## 4. Bug mới

| ID | Mức | Ở đâu | Tóm tắt | Trạng thái |
|---|---|---|---|---|
| [BUG-011](../bugs/BUG-011-api-test-timestamp-301-ahead-flaky.md) | S4 | `apps/api/test/integration/payments.test.ts:292` (trước khi sửa) | Test ký `X-Timestamp = floor(now) + 301`, api so với `floor(now)` lúc nhận (`apps/api/src/payments.ts:128`); khi giây sang số giữa hai lần đọc thì api thấy 300 s và trả 200. 1 lần đỏ trong khoảng 25 lần; chắc chắn đỏ khi ký ở mili giây cuối của một giây. api đúng BR-P23 | Sửa chỉ ở test, `698694e`: chờ đầu giây kế tiếp rồi mới ký. Ký ở mili giây cuối: trước 20/21, sau 21/21; đột biến `SIGNATURE_WINDOW_SECONDS = 301` làm test đỏ |
| [BUG-012](../bugs/BUG-012-api-test-payments-rerun-rate-limited.md) | S4 | `apps/api/test/integration/payments.test.ts:666` (`customer_ref: 'e2e'`), `apps/api/test/integration/api.ts:112-114` | Khối end to end dùng `customer_ref` cố định, giới hạn 10 đơn/60 s, không xoá Redis: chạy file lần thứ tư trong 60 s thì 2-3 test nhận `429 !== 201` | Đã sửa chỉ ở test (TL, sau báo cáo này): `customer_ref` ngẫu nhiên; 6 lần chạy liền nhau đều 21/21 |

Không có bug mới trong `apps/*/src`, `packages/*/src`, `deploy/` hay `observability/`.

## 5. Ghi nhận, không phải bug

- Container web: `/app/apps/web/.next` thuộc `root:root 0755` (chỉ `.next/server` thuộc `node`), nên Next.js không tạo được
  `.next/cache`; comment `apps/web/Dockerfile:44` nói "node owns apps/web/.next only, where Next.js may write its runtime
  cache". Hiện không ảnh hưởng: ISR chỉ ở bộ nhớ (D78), web không dùng `next/image`, log không có `EACCES`. Kiểm AUD-web-01 trên
  Docker vì thế yếu hơn kiểm bằng test tích hợp (thư mục không ghi được); bằng chứng chính là đột biến ở bước 1.
- cAdvisor chạm `ContainerMemoryNearLimit` (94 % của 256 MiB lúc 12:16, Telegram giả nhận tin), sau đó tự về 34 MiB, không
  OOM, không restart. Engine dùng chung có 29 container (cụm kind của project khác); đã thấy ở nghiệm thu cuối. EC2 chỉ có
  container FlashMart.
- Dòng log truy cập của api (`"msg":"request completed"`, `level` theo status) không có trường `event`; LogQL của runbook bắt
  thêm chúng qua `or level="error"`. Đúng thiết kế log HTTP hiện có.
- Báo cáo infra viết image `catthehacker/ubuntu:act-24.04` "có sẵn trước lần chạy này"; brief và TL nói audit infra đã kéo nó
  và cho phép xoá. Tôi xoá theo TL (mục 6) sau khi kiểm không container nào dùng nó.

## 6. Dọn dẹp

- `dc.ps1 down -v --rmi local --remove-orphans`: xoá 22 container, 9 volume, 2 network, 5 image build cục bộ
  (`flashmart-audit-final-{api,migrate,worker,payment-mock,web}`). Sau đó không còn container, volume, network hay image nào
  tên `flashmart-audit*`.
- `docker ps -a --filter ancestor=catthehacker/ubuntu:act-24.04`: không có container; `docker image rm catthehacker/ubuntu:act-24.04`:
  `Untagged`, `Deleted: sha256:95b885da…`.
- Đã xoá file env `C:\Users\a\.flashmart-dev\tester-stack.env`, mật khẩu admin tạm và các file tạm trong `%TEMP%`. 24 tiến trình
  node đốt CPU của AUD-tl-01 đã dừng (kiểm: 0 còn chạy). Instance `tester` vẫn chạy.
- Không đụng `splitly-*`, `k6-soak`, `a4-*`, `a5-*`, `k5-*`, `rutgon-*` hay project nào khác; không prune; image bên thứ ba
  (prom/*, grafana/*, caddy, postgres, redis...) để nguyên. Script tái hiện còn ở `C:\Users\a\.flashmart-dev\audit-final\`
  (không chứa secret; `prepare.ps1` sinh secret mới mỗi lần).

## 7. Không kiểm được và lý do

- AWS (EC2, agent SSM thật, CloudFront, S3, `terraform plan/apply`): luật cấm gọi AWS. AUD-infra-01 kiểm bằng dash của Ubuntu
  24.04 và agent giả lập `sh -c` của harness; AUD-infra-03/04 bằng Terraform cục bộ không provider AWS thật.
- Runner GitHub thật, GHCR, arm64 native: không có.
- Telegram và healthchecks.io thật: luật cấm; chỉ fake webhook.
- AUD-tl-01 trên runner CI: tải CPU ở đây là 24 tiến trình trên 20 CPU logic của Windows, không phải runner 4 vCPU.

## 8. Kết luận

- 17/17 mục kiểm lại PASS (AUD-backend-01..04, AUD-web-01..02, AUD-infra-01..04, AUD-obs-01..04, AUD-tl-01, AUD-tl-02, D75):
  lỗi gốc tái hiện được khi bỏ bản sửa và mất khi có bản sửa.
- Hồi quy Docker: PASS toàn bộ (profile app + observability, check:gateway, k6 smoke và baseline 5 phút, E2E 36 + 2 gồm
  admin, một đơn qua Loki và Tempo, ServiceDown và PostgresDown với inhibit tới fake webhook, InventoryOversold).
- Bug mới: BUG-011 (S4, test, đã sửa chỉ ở test `698694e`), BUG-012 (S4, test, chưa sửa). Không có bug mới trong code.
- Bộ kiểm cục bộ: mọi lệnh exit 0 sau `698694e`.

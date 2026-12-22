# Báo cáo kiểm thử Sprint 1, đợt 2 (phần còn lại)

> Bản nháp, viết dần theo từng bước của đợt kiểm thử 3 (D41). Bước đã xong: 1, 2.

## 3. Môi trường

- Worktree `.worktrees/tester`, branch `qa/sprint-1`, đã gộp `feat/sprint-5` @ `a177475` (merge fast-forward lên tới Sprint 5), `npm.cmd ci` exit 0.
- Instance portable `tester`: PostgreSQL 18.7 `127.0.0.1:55440`, Redis 8.12 `56380`, SMTP `56025`, Mailpit `58025`; `infra.ps1 status`: cả bốn `up`.
- Công cụ: binary trong `C:\Users\a\.flashmart-dev\tools\` (Caddy 2.11.9, k6 2.4.0, Prometheus/promtool 3.17.0, Alertmanager/amtool 0.35.1, Loki 3.7.11, Alloy 1.23.0, Grafana 13.3.3, blackbox_exporter 0.30.0, actionlint 1.7.12, shellcheck 0.11.0, gitleaks 8.30.1, terraform 1.17.3, docker-compose 5.8.1).

## 4. Kiểm tĩnh và test tự động (bước 1)

| Lệnh | Kết quả thật |
|---|---|
| `npm.cmd run lint` | exit 0 |
| `npm.cmd run typecheck` | exit 0 |
| `npm.cmd run format:check` | exit 0, "All matched files use Prettier code style!" |
| `npm.cmd test` | exit 0. api 59/59; payment-mock 54/54; web 72/72; worker 27/27; dev-tools 314/314; jobs 21/21; telemetry 61/61; 0 todo, 0 skipped |
| `npm.cmd run test:integration` (`POSTGRES_PORT=55440`, `TEST_REDIS_URL=redis://127.0.0.1:56380/15`, `TEST_SMTP_PORT=56025`, `TEST_MAILPIT_URL=http://127.0.0.1:58025`) | exit 0. api 96/96 (53,7 s); web 15/15 (37,4 s); worker 21/21 (32,9 s). Lượt đầu thiếu `TEST_SMTP_PORT`/`TEST_MAILPIT_URL`: worker 2 fail `ECONNREFUSED 127.0.0.1:8025` (lỗi môi trường của tester, không phải bug) |
| `npm.cmd run check:images` | exit 0, "36 image reference(s), 0 not pinned." |
| `npm.cmd run check:compose-env` | exit 0, "0 problem(s)" |
| `npm.cmd run check:dashboards` | exit 0, "8 dashboard(s), 152 queries, 127 rule expressions ... 0 problem(s)." |
| `npm.cmd run check:alerts` | exit 0, "32 alert(s) in 12 rule file(s), 47 alert test case(s), 33 runbook(s): 0 problem(s)." |
| `npm.cmd run check:alertmanager-routes` (amtool trên PATH) | exit 0, "9 routing case(s), 0 failed." |
| `npm.cmd run check:alerting` | không chạy được: cần `.env` với token Telegram thật (chỉ chủ tài khoản) |
| `promtool check config --lint=all --lint-fatal prometheus.yml` (targets `--mode dev`) | exit 0 |
| `promtool check rules --lint=all --lint-fatal rules/*.yml` | exit 0, 12 file SUCCESS |
| `promtool test rules tests/*.test.yml` | exit 0, 12 SUCCESS, 0 FAILED |
| `amtool check-config alertmanager.yml` | SUCCESS: 3 inhibit rules, 4 receivers, 1 template |
| `actionlint` (kèm shellcheck) | exit 0 |
| `shellcheck deploy/scripts/*.sh` (4 file) | exit 0 từng file |
| `gitleaks git --redact .` (cùng lệnh với job CI `gitleaks`) | **exit 1, "leaks found: 1"**: `generic-api-key` ở `apps/api/test/integration/harness.ts:11` (`TEST_JWT_SECRET`, commit `1a802ea`). Xem BUG-006 |
| `terraform fmt -check -recursive deploy/terraform` | exit 0 |
| `terraform init -backend=false -lockfile=readonly` + `validate` cho `bootstrap`, `envs/lab` (TF_DATA_DIR trong %TEMP%) | exit 0, "Success! The configuration is valid." cả hai |
| `docker-compose config --quiet` profile `app`, `observability`, `*`; thêm `hosts/monitoring.yaml`; `tools.yaml` | exit 0 |
| `docker-compose config` thêm `hosts/staging.yaml` | exit 1 khi thiếu `LOKI_PUSH_URL`, `IMAGE_TAG` (biến bắt buộc từ Parameter Store, đúng thiết kế); exit 0 khi đặt giá trị giả |

Không có test nào phải sửa ở bước 1.

## 5. Chạy hộp đen qua Caddyfile của repo (bước 2)

Stack native: payment-mock `4102/9504`, api `4100/9502`, worker `9503`, web standalone (`next build` của lượt test tích hợp, `prepare-standalone.ts`) `3100/9501`, Caddy 2.11.9 với `deploy/caddy/Caddyfile` `8180/9280`. Dữ liệu: database `flashmart_test` và Redis db 15 của instance `tester` (AGENTS.md mục cấm: không sửa dữ liệu trong `flashmart`), đã `db:migrate` và `db:seed` với `ADMIN_PASSWORD_HASH` (in bằng `admin:hash` từ mật khẩu ngẫu nhiên). Secret (`PAYMENT_HMAC_SECRET`, `JWT_SECRET`, `REVALIDATE_TOKEN`, `CHAOS_TOKEN`, mật khẩu admin) sinh bằng `RandomNumberGenerator`, giữ trong một file tạm bị git bỏ qua (`loadtest/results/qa-run/`), xoá khi dừng stack. Log JSON của từng service ghi vào `loadtest/results/qa-run/logs/<service>.log` (Alloy đọc lại ở bước 3).

| Kiểm tra | Kết quả thật |
|---|---|
| `npm.cmd run check:gateway -- --url http://127.0.0.1:8180 --metrics-url http://127.0.0.1:9280` (web thật) | exit 0, "13 checks, 0 failed." |
| k6 2.4.0 `smoke.js`, `BASE_URL=http://127.0.0.1:8180` | exit 0; checks 80/80; `http_req_failed` 0/96; p(95) 33,38 ms; 8 iterations; ngưỡng `rate==1`, `count>=1`, `rate==0` đạt |
| Playwright, project `stack`, Chrome (`E2E_BASE_URL=http://127.0.0.1:8180`, `E2E_MAILPIT_URL=http://127.0.0.1:58025`, `RATE_LIMIT_LOGIN_PER_IP=50` cho lượt này) | exit 0, "31 passed (52.2s)": mua đơn 3 lần từ trình duyệt mới, thanh toán thất bại, 502/504 cổng thanh toán, trang đơn, admin (đăng nhập, đổi giá, tồn kho, flash sale) |
| Playwright, project `api-down` (api đã dừng) | exit 0, "2 passed (3.0s)" |
| Không cookie ở trang công khai | `/`, `/products/:id`, `/api/public/products`, `/api/public/products/:id`, `/checkout`: không có `Set-Cookie`. Cache-Control: `/` `s-maxage=30, stale-while-revalidate=630`; `/products/:id` `s-maxage=600, stale-while-revalidate=60`; api list `public, s-maxage=30`; api chi tiết `public, s-maxage=600`; `/checkout` `private, no-cache, no-store, max-age=0, must-revalidate` (D26). Đăng nhập admin cũng không đặt cookie (token trong body) |
| Đổi giá → xoá cache đầu cuối (AC-S1-08 "Đổi giá tạo job xoá cache", S1-07, S1-09) | `PATCH /api/admin/products/:id` `price_vnd` 490000 → 491111: 200; trang `/products/:id` (ISR, đã nằm trong cache trước đó) hiện `491.111` sau 650 ms; worker: `cdn.invalidation.succeeded` `reason=product_updated`, `mode=log`, `job.completed` hàng đợi `cdn-invalidation`, cùng `request_id=qa3-price-change` |
| D35 flash sale hiện ngay (AC-S1-09-05) | `POST /api/admin/flash-sales` bắt đầu sau 2 giờ: 201; trang sản phẩm hiện giá sale `123.457` sau 605 ms; worker chạy job `cdn-invalidation` `reason=flash_sale` ngay lúc tạo |
| Rate limit đặt hàng 429 + `Retry-After` | 11 đơn cùng `customer_ref` trong 60 s: `201` ×10 rồi `429`, `Retry-After: 60`, `private, no-store`, body `{"error":"rate_limited","limit":"customer","retry_after_seconds":60,"request_id":...}` |
| Rate limit đăng nhập admin (5/IP/60 s) | 1 đăng nhập đúng + 4 sai: `200`, `401` ×4, rồi `429` `Retry-After: 51`, body `{"error":"rate_limited","limit":"ip",...}`, log `admin.login.rate_limited` |
| `request_id` đầu cuối | Đơn gửi `x-request-id: qa3-e2e-65074bed8f1a`: phản hồi trả lại đúng id; cùng id ở Caddy access log (201), api (`order.created`, `order.paid`), payment-mock (`payment.session.created`, `payment.callback.delivered`), worker (`job.completed` `order-paid`, `email.sent`, `job.completed` `email`). Lệnh thanh toán gửi id riêng `...-pay`: Caddy và `payment.session.completed` mang id đó, callback mang id của đơn (theo thiết kế: id gắn với phiên) |
| Audit log (S1-14) | `admin.product.updated`: `actor_id`, `actor_username=admin`, `actor_session_id`, `product_sku`, `changed=["price_vnd"]`, `old_price_vnd`/`new_price_vnd`, `old_/new_initial`, `old_/new_available`, `cdn_invalidation=queued`. `admin.flash_sale.created`: actor, `flash_sale_id`, `price_vnd`, `sale_price_vnd`, `starts_at`, `ends_at`, `per_order_limit`, `cdn_invalidation=scheduled`. Câu LogQL: xem `sprints-2-4.md` (S3) |

## 6. Kiểm lại bug cũ

| Bug | Cách kiểm lại | Kết quả |
|---|---|---|
| BUG-001 (413 mất `x-request-id`) | Lặp lại 4 bước của file bug qua Caddy 8180: body 70 000 byte có `Content-Length`, không id; id sai mẫu `bad id`; `/upload` `text/plain` | Cả ba: `413`, `X-Request-Id` là UUID v4 mới, cùng id trong body JSON (`payload_too_large`) hoặc HTML ("Mã yêu cầu: ..."), access log có `request_id` đúng. **Đã kiểm** |
| BUG-002 (`oldest_waiting` tính từ lúc tạo) | `apps/worker/test/integration/qa-queue-gauges.test.ts` (2 test, không còn `todo`) | pass trong lượt tích hợp worker 21/21. **Đã kiểm** |
| BUG-003 (`CallerReference` theo D33) | `qa-cdn-caller-reference.test.ts` (unit 3, integration 1, không `todo`); code `cdn-invalidation.ts:49` `flashmart-cdn-${product_id}-${requestedAt}` | pass. **Đã kiểm** |
| BUG-004 (JSON hỏng, body quá lớn không đếm) | Qua Caddy: `{bad` → 400, body 20 000 byte → 413 (giới hạn 16 KiB của api); `flashmart_checkout_rejected_total{reason="invalid"}` từ không có thành `2` | **Đã kiểm** |
| BUG-005 (CI không có Mailpit) | Đọc `.github/workflows/ci.yml` job `integration`: service `axllent/mailpit:v1.35.1` cổng 1025/8025, healthcheck `/mailpit readyz`, `TEST_SMTP_HOST`, `TEST_SMTP_PORT=1025`, `TEST_MAILPIT_URL=http://127.0.0.1:8025`; cùng tên biến mà `apps/worker/test/integration/harness.ts` đọc; tương đương chạy local (worker 21/21 với các biến này, 2 fail khi thiếu) | **Đã kiểm** bằng đọc; chưa có lượt CI thật |

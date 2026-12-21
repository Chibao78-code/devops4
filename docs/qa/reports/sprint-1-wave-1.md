# Báo cáo kiểm thử Sprint 1, đợt 1

> Người viết: tester. Ngày 21/12/2026. Branch `qa/sprint-1`, worktree `.worktrees/tester`.
> Code được kiểm: `feat/sprint-1` @ `3771c23` (gộp vào `qa/sprint-1` ở `1fec18e`), gồm S1-01 → S1-07 và S1-10 → S1-13. `feat/sprint-1` đã đi tiếp tới `fa0e29e` (S1-08, S1-09, S1-14, bản sửa D32 và D33) sau lúc gộp; phần đó chưa được kiểm (mục 7).
> Kiểm theo plan.md mục 5, `docs/specs/payments-and-jobs.md` (AC-S1-05, 06, 07), `docs/specs/S1-10-gateway.md`, README trong `deploy/caddy`, `deploy/compose`, `loadtest/`, và quyết định TL D1 → D34. Không dựa vào báo cáo của dev.

## 1. Tóm tắt

| Task | Kết luận | Bug mở trên code đã kiểm | Chưa kiểm được ở máy này |
|---|---|---|---|
| S1-01 telemetry | PASS | | SIGTERM thật (Windows) |
| S1-02 schema, migrate, seed | PASS | | |
| S1-03 xem sản phẩm, cache | PASS | | Dòng web của bảng cache (S1-09) |
| S1-04 đặt hàng | PASS | BUG-004 (S3) | |
| S1-05 payment-mock | PASS | | |
| S1-06 callback idempotent | PASS | | |
| S1-07 worker | FAIL | BUG-002 (S2), BUG-003 (S3) | Đổi giá → xoá cache đầu cuối (S1-08, S1-09); tắt máy trong container |
| S1-10 Caddy | PASS | BUG-001 (S3) | AC-S1-10-01 (cần web và trình duyệt), AC-S1-10-14 (cần Docker), nửa rate limit của AC-S1-10-05 (S1-08) |
| S1-11 Dockerfile, Compose | PASS (phần kiểm tĩnh) | | Build image, `compose up`, container (không có Docker) |
| S1-12 k6 | PASS | | Trang web trong smoke (`WEB_PAGES=false`) |
| S1-13 CI | FAIL | BUG-005 (S2) | Một lượt CI thật (branch chưa publish) |

Quy tắc kết luận: test-strategy.md mục 6. Task FAIL khi còn bug S1 hoặc S2 mở; bug S3 không chặn; AC không kiểm được ở máy này được liệt kê, không tính là pass.

## 2. Đã làm

| Commit | Nội dung |
|---|---|
| `686d9a0` | `test(api): add the QA suite for checkout and stock reservation (S1-04)`: hai file của tester trước, commit nguyên trạng |
| `1fec18e` | `Merge branch 'feat/sprint-1' into qa/sprint-1` (TL cho phép), mang S1-05 → S1-07, S1-10 → S1-13 |
| `29b3bb9` | `test(api): run the QA checkout suite against the api of S1-07 (S1-04)` |
| `42ffa1f` | `test(worker): reproduce the queue gauge and CallerReference defects (S1-07)` |
| `5e51428` | `docs(qa): finalize the test strategy and bug template, file BUG-001 to BUG-005` |
| `6ba3321` | `docs(qa): add a status column to the Sprint 1 test cases` |
| commit chứa báo cáo này | `docs(qa): report Sprint 1 wave 1 ...` |

File chính:
- `apps/api/test/integration/qa-support.ts`, `qa-orders.test.ts`: bộ test của tester trước, sửa cho code mới (mục 2.1), thêm TC-S1-01-15.
- `apps/worker/test/integration/qa-queue-gauges.test.ts` (TC-S1-07-08, BUG-002), `apps/worker/test/unit/qa-cdn-caller-reference.test.ts` (TC-S1-07-07, BUG-003).
- `docs/qa/test-strategy.md`, `docs/qa/bug-template.md` (bản chính thức), `docs/qa/test-cases-sprint-1.md` (cột "Trạng thái"), `docs/qa/bugs/BUG-001` → `BUG-005`.

### 2.1 Phần việc của tester trước

- `qa-support.ts` khởi tạo `Orders` và `Payments` không có `jobs`, nên typecheck lỗi (`Property 'jobs' is missing`) sau khi gộp S1-07. Đã thêm một `JobProducer` thật trên Redis DB 15, giống `apps/api/test/integration/api.ts` và `src/main.ts`, đóng trước Redis.
- Mọi test của `qa-orders.test.ts` vẫn đúng với code mới: không xoá test nào. 13/14 pass ngay sau khi sửa phần khởi tạo.
- Test `todo` cuối file ghi "BUG-003" nhưng tester trước chưa viết file bug. Đã kiểm lại (vẫn đúng: `8 !== 10`), ghi thành BUG-004, đổi tên trong test. Số BUG-003 dùng cho lỗi `CallerReference`.
- Hai helper `labelProblems`, `seriesCount` chưa được dùng: nay dùng cho TC-S1-01-15, kèm một ca âm để helper không pass rỗng.
- Áp Prettier (hai file chưa đúng format).

## 3. Môi trường

- Instance portable `tester`: PostgreSQL 18.7 `127.0.0.1:55440`, Redis 8.12 `56380` (test dùng DB 15, stack dùng DB 0), SMTP `56025`, Mailpit API `58025`. Database `flashmart` cho stack, `flashmart_test` cho test.
- Node.js 26.15.1, npm 11.21.3. `npm.cmd ci`: exit 0, "added 266 packages, and audited 273 packages in 13s".
- Caddy 2.11.9 và k6 2.4.0, binary chính thức có sẵn trong `C:\Users\a\.flashmart-dev\tools\`. Đã kiểm lại: SHA-512 của `caddy_2.11.9_windows_amd64.zip` khớp `caddy_2.11.9_checksums.txt` (release chỉ công bố SHA-512); SHA256 của `k6-v2.4.0-windows-amd64.zip` khớp `k6-v2.4.0-checksums.txt`; file `.exe` đã giải nén trùng hash với bản trong zip. `caddy version`: `v2.11.9`; `k6 version`: `v2.4.0`.
- Stack hộp đen: api `4100/9502`, payment-mock `4102/9504`, worker `9503`, Caddy `8180/9280` với `deploy/caddy/Caddyfile`; `WEB_UPSTREAM=127.0.0.1:3100` (web chưa có; khi cần thì một stub). Khởi động bằng `Start-Process node src/main.ts` với biến môi trường của lần chạy; `VERSION=0.0.0-qa`, `GIT_SHA=29b3bb9`. Secret (`PAYMENT_HMAC_SECRET` 64 hex, `CHAOS_TOKEN`, `REVALIDATE_TOKEN`) sinh bằng `RandomNumberGenerator` trong lệnh khởi động, không ghi file, không in. Các ca cần secret chạy trong cùng lệnh, nên api được khởi động 7 lần và payment-mock 6 lần, mỗi lượt một secret mới.
- Log của service ghi vào `loadtest/results/qa-run/` (git bỏ qua). Kết thúc: đã dừng mọi tiến trình đã chạy (api, payment-mock, worker, Caddy), không còn gì nghe trên 4100, 9502, 4102, 9504, 9503, 8180, 9280, 3100, 9501. Một Caddy khác trên máy (PID 31520) chạy Caddyfile của worktree `dev-obs`, không phải của tester, nên không đụng tới.

## 4. Kiểm tĩnh và test tự động

| Lệnh (worktree tester) | Kết quả thật |
|---|---|
| `npm.cmd run lint` | exit 0 |
| `npm.cmd run typecheck` | exit 0 (trước khi sửa `qa-support.ts`: exit 2, `TS2345 Property 'jobs' is missing`) |
| `npm.cmd run format:check` | exit 0, "All matched files use Prettier code style!" |
| `npm.cmd test` | exit 0. api 18/18; payment-mock 54/54; worker 23 (20 pass, 3 todo: BUG-003); dev-tools 73/73; jobs 21/21; telemetry 59/59 |
| `npm.cmd run test:integration` (biến môi trường của instance tester), lượt 1, trước khi thêm test worker | exit 0. api 61 (60 pass, 1 todo); worker 16/16 |
| `npm.cmd run test:integration`, lượt 2, sau khi thêm test QA | exit 0. api 61 (60 pass, 1 todo: BUG-004), 16,4 s; worker 18 (16 pass, 2 todo: BUG-002), 21,9 s |
| `npm.cmd run check:images` | exit 0, "15 image reference(s), 0 not pinned." |
| `actionlint 1.7.12` (kèm shellcheck 0.11.0) trên `.github/workflows/ci.yml` | exit 0, không có lỗi |
| `caddy validate --config deploy/caddy/Caddyfile --adapter caddyfile` | "Valid configuration", với biến của tester và với biến của Compose (`0.0.0.0`, `api:4000`...) |
| `caddy fmt --diff deploy/caddy/Caddyfile` | exit 0, 0 dòng thay đổi |
| `npx.cmd --yes @redocly/cli@2.94.0 lint docs/specs/payment-mock-openapi.yaml docs/specs/api-openapi.yaml` | exit 0, "Your API descriptions are valid", 2 cảnh báo (`operation-2xx-response`, `operation-4xx-response`) |

Test `todo` là test tái hiện bug đã biết: chạy mỗi lần, không làm fail lượt chạy, dev bỏ `todo` khi sửa (test-strategy.md mục 3). Không có test nào bị `skip`.

## 5. Kết quả theo task

Ký hiệu cột "Cách kiểm": HĐ = hộp đen qua Caddy `127.0.0.1:8180` trên stack của tester; IT = test integration trên instance tester; UT = unit test; ĐỌC = đọc code hoặc cấu hình.

### S1-01 · packages/telemetry

AC của plan: "Có unit test; mọi service dùng chung". Không có đặc tả BA cho task này.

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| Có unit test | TC-S1-01-01 → 12 | UT | telemetry 59/59 pass. TC-S1-01-12 (log khi crash, P3) chưa chạy |
| Mọi service dùng chung | TC-S1-01-13 | ĐỌC, HĐ | api, payment-mock, worker phụ thuộc `@flashmart/telemetry`. Log của cả ba là JSON một dòng với `level` chữ, `time`, `service`, `env`, `version`, `request_id`; `flashmart_build_info{version="0.0.0-qa",commit="29b3bb9"} 1` ở 9502, 9503, 9504; `/healthz`, `/readyz` trên cổng nội bộ (api, worker có check `postgres`, `redis`) |
| | TC-S1-01-14 log không lộ dữ liệu | HĐ, IT | Quét 8 file log của stack (api 4 lần chạy, payment-mock 3, worker 1, Caddy): 0 dòng có `sha256=`, chuỗi hex dài từ 32 ký tự (ngoài `txn_`), địa chỉ người nhận, tiêu đề hay nội dung email, `authorization`, `cookie`, trường IP, body callback; 0 giá trị `customer_ref` (7 kết quả khớp mẫu là `request_id` tester tự đặt, ví dụ `qa-expiry-probe-1`); `customer_ref` chỉ xuất hiện như tên trường trong thông báo lỗi zod. Test `TC-S1-01-14` của bộ QA pass |
| | TC-S1-01-15 label | HĐ, IT | Quét `/metrics` của api, payment-mock, worker: 0 label tên bị cấm, 0 giá trị dạng UUID, email, URL hay có `?`. Test tự động mới pass (có ca âm) |
| | TC-S1-01-02 che log | UT | Đúng danh sách của architecture.md mục 7.3. Trường lồng cấp 2 và header `x-signature` không bị che (pino `*.x` chỉ một cấp); chưa service nào log dữ liệu như vậy. Chờ TL trả lời Q-26 (mục 8) |
| | TC-S1-01-08 tắt máy | UT | Unit test pass. SIGTERM thật không kiểm được trên Windows |

Đánh giá: đạt. Không có bug.

### S1-02 · Schema, migration, seed

AC của plan: "Chạy lại migrate và seed nhiều lần không lỗi".

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| Chạy lại migrate và seed | TC-S1-02-01 → 03 | IT, HĐ | `db.test.ts` 4/4 pass. Trên `flashmart` của instance: lượt 1 `db.migrated` rồi `db.seeded` với `products_created 50, inventory_created 50, flash_sales_created 1`; lượt 2 `0, 0, 0`; cả 4 lệnh exit 0. Sau đó: 50 sản phẩm, 1 flash sale, FM-0001 `100/100`, 49 sản phẩm 5.000 cái |
| | TC-S1-02-04 seed khi đã có đơn | HĐ | Chạy lại migrate và seed khi có 129 đơn, 18 payment: số đơn, payment, tồn kho và giá của FM-0001, FM-0004, FM-0010 không đổi |
| | TC-S1-02-05 ràng buộc | IT | Không có `CHECK (available >= 0)` (test của dev pass; ca âm TC-S1-04-02 làm `available` âm được) |
| | TC-S1-02-06 migration chỉ thêm | ĐỌC | Một file `0000_init.sql`: `CREATE TYPE` ×1, `CREATE TABLE` ×7, `ALTER TABLE` ×5 (khoá ngoại), `CREATE INDEX` ×4 |

Đánh giá: đạt.

### S1-03 · Xem sản phẩm, cache-aside, Cache-Control

AC của plan: "Test kiểm tra đúng header cho từng route".

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| Đúng header cho từng route | TC-S1-03-01, 02, 04, 05 | IT, HĐ | `products.test.ts` pass (gồm 500 khi PostgreSQL lỗi có `no-store`). Gọi thẳng 4100 và qua Caddy cho cùng kết quả: `/api/public/products` 200 `public, s-maxage=30`; `/api/public/products/:id` 200 `public, s-maxage=600`; id không có và id sai định dạng 404 `no-store`; `/api/orders/:id` 200 và 404 `private, no-store`; `POST /api/orders` 400 và `POST /api/payments/callback` 401 `private, no-store`; route không có 404 `no-store`; không phản hồi nào có `Set-Cookie` |
| | TC-S1-03-03 cache-aside | HĐ, IT | Sau một lần GET, key `product:{id}` có TTL 59 giây; lần GET sau tăng `flashmart_cache_requests_total{cache="product",result="hit"}` 1 → 2 |
| | TC-S1-03-06 Redis lỗi | IT | Test của dev pass |
| | TC-S1-03-08 `cache_errors` | | Công tắc chưa có (P3) |

Đánh giá: đạt. Dòng web của bảng cache chờ S1-09.

### S1-04 · Đặt hàng, giữ tồn kho

AC của plan: "Test 200 request đồng thời không làm tồn kho âm".

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| 200 request đồng thời | TC-S1-04-01 | IT (3 vòng), HĐ | IT: mỗi vòng `{201: 100, 409: 100}`, `initial 100, available 0`, đã bán 100. HĐ qua Caddy: 200 request trong 855 ms, 100 × 201 và 100 × 409 `out_of_stock`, `available` 100 → 0, đã bán 100, `flashmart_orders_created_total` +100, `flashmart_checkout_rejected_total{reason="out_of_stock"}` +100, mọi phản hồi `private, no-store`, đơn giá sale 4.990.000 |
| | TC-S1-04-02 ca âm | IT | Cách trừ kho đọc rồi ghi, cùng độ đồng thời: bán quá 100 và `available` âm, nên TC-S1-04-01 đủ nhạy |
| | TC-S1-04-05 hai sản phẩm, thứ tự ngược | IT | 120 đơn: 30 × 201, 90 × 409, không deadlock, mỗi đơn đủ 2 dòng |
| | TC-S1-04-03, 09 | IT, HĐ | `request_id` từ request tới đơn, phiên thanh toán, log; `GET /api/orders/:id` `private, no-store` |
| | TC-S1-04-06 kiểm input | IT | 8 body bị từ chối đúng mã và `private, no-store`, không gọi cổng thanh toán. JSON hỏng và body quá 16 KiB không được đếm vào `flashmart_checkout_rejected_total{reason="invalid"}`: BUG-004 |
| | TC-S1-04-07 flash sale | IT | Giá sale cho đúng giới hạn, `quantity_over_limit` cho giới hạn + 1, giá thường ngoài thời gian sale |
| | TC-S1-04-08 cổng thanh toán lỗi (D10) | HĐ | Chaos `payment_error_rate=1`: 502 `payment_provider_error` có `order_id`, đơn vẫn `pending_payment`. Chaos `payment_latency_ms=11000`: 504 `payment_provider_timeout` có `order_id` sau 11,2 giây (đo phía client), `flashmart_http_client_request_duration_seconds_count{target="payment-mock",operation="create_session",outcome="timeout"} 1` |
| Job hết hạn sau commit (D12) | | HĐ | Job `bull:order-expiry:<order_id>`: `delay 899988`, `attempts 10`, backoff exponential 5000, payload có `request_id`; `ZSCORE` của `bull:order-expiry:delayed` cho hạn `1797863547332` ms, `expires_at` là `1797863547331` ms |

Đánh giá: đạt. BUG-004 là S3.

### S1-05 · payment-mock

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| AC-S1-05-01 tạo phiên | TC-S1-05-01 | UT, HĐ | Unit pass. HĐ: log `payment.session.created` có `reused=false` và `request_id` của request đặt hàng; `pay_url` dạng `/pay/<uuid>` |
| AC-S1-05-02, 03 | TC-S1-05-01 | UT | Pass (`app.test.ts`) |
| AC-S1-05-04 trang thanh toán | TC-S1-05-02 | HĐ, UT | Phiên mở: 200 `text/html`, `private, no-store`, không cookie, không `<script>`, 1 form, 2 nút; chữ "FlashMart Pay (giả lập, không trừ tiền thật)", số tiền `1.990.000 ₫`, hạn theo giờ Việt Nam. Sau khi thanh toán: 409 HTML có mã yêu cầu. Phiên không có: 404 HTML `private, no-store`. 410 (phiên hết hạn): unit test |
| AC-S1-05-05 form | TC-S1-05-02 | HĐ | `303`, `Location: /orders/<order_id>`, `private, no-store`; gửi lại: 409 HTML; đơn `paid` sau khoảng 1 giây |
| AC-S1-05-06 hoàn tất cho k6, callback ký | TC-S1-05-02 | HĐ, UT | 200 với `session_id`, `order_id`, `status`, `provider_txn_id` (`txn_` + 32 hex), `completed_at`; `flashmart_payment_sessions_completed_total{status}` đếm (D3); `payment.callback.delivered` attempt 1, `x-request-id` của đơn. Kiểm chữ ký từng byte: unit test |
| AC-S1-05-07 | TC-S1-05-02 | UT, HĐ | Pass (HĐ: 409 qua form) |
| AC-S1-05-08 retry | TC-S1-05-02 | HĐ, UT | Dừng api rồi thanh toán: attempt 1, 2, 3 lỗi `reason=network` với `next_attempt_in_ms` 2000, 4000, 8000; api chạy lại; attempt 4 `delivered` 200; đơn `paid`. Khoảng cách chính xác: unit test |
| AC-S1-05-09 bỏ cuộc | | UT | Pass |
| AC-S1-05-10 sai chữ ký (AC chính của plan) | TC-S1-05-03 | HĐ, IT | Qua Caddy, 8 biến thể: khoá khác, sửa 1 byte sau khi ký, thiếu `X-Signature`, thiếu mọi header, HMAC chỉ trên body, ký 301 giây trước, ký 301 giây sau, hex chữ hoa. Cả 8: 401 `{"error":"invalid_signature"}`, `private, no-store`; `invalid_signature` +8; không dòng `payments`; đơn vẫn `pending_payment`. Log ghi `reason` lần lượt `signature_mismatch`, `signature_mismatch`, `missing_header`, `missing_header`, `signature_mismatch`, `timestamp_out_of_window` ×2, `malformed_header`, kèm `body_bytes=243`, không có chữ ký |
| AC-S1-05-11 cửa sổ thời gian | TC-S1-05-03 | HĐ | −301 giây: 401; +301 giây: 401; −290 giây: 200 `processed`, đơn `paid` |
| AC-S1-05-12 test vector | TC-S1-05-04 | UT | Pass ở cả phía ký và phía kiểm |
| AC-S1-05-13 chaos có token | TC-S1-05-06 | HĐ, UT | Cổng 9504: không có `Authorization` và token sai: 401 cho GET, PUT, DELETE; `payment_error_rate: 1.5` và fault lạ: 400 `invalid_faults`. api, worker (`CHAOS_ENABLED=false`): `/internal/chaos` 404 |
| AC-S1-05-14 chaos khi tạo phiên | TC-S1-05-06 | HĐ, UT | Lỗi + trễ 1.500 ms: đặt hàng trả 502 sau 1.525 ms; `flashmart_chaos_fault_enabled{fault}` 1 khi bật, 0 sau `DELETE` |
| AC-S1-05-15 chaos khi gửi callback | | UT | Pass |
| AC-S1-05-16 callback trùng, bỏ callback | TC-S1-05-06, TC-S1-06-06 | HĐ, UT | `payment_duplicate_rate=1`: `processed` +1, `duplicate` +1 (log `attempt=2`), `flashmart_orders_paid_total` +1, 1 dòng `payments`, 1 email. Bỏ callback: unit test |
| D4 | | HĐ | payment-mock có `flashmart_http_client_request_duration_seconds_count{target="api",operation="payment_callback",outcome="success"}` |

Đánh giá: đạt. Ghi chú: trong script hộp đen, ca "PUT without token" lỡ gửi token đúng (tham số mặc định của JavaScript nhận `undefined`), nên kết quả 401 lấy từ lượt kiểm riêng bằng `curl.exe`.

### S1-06 · Callback idempotent

AC của plan: "Gửi cùng callback 2 lần chỉ xử lý 1 lần, metric duplicate tăng".

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| AC-S1-06-01 thành công | TC-S1-06-01 | HĐ | `processed` +1, `flashmart_orders_paid_total` +1, `flashmart_revenue_vnd_total` +490.000, `flashmart_payment_confirmation_seconds_count` +1; đơn `paid`; job `order-paid` chạy (`job.completed queue=order-paid result=email_queued`) |
| AC-S1-06-02 gửi lại (AC chính) | TC-S1-06-01 | HĐ, IT | Cùng body, ký lại, gửi qua Caddy (`X-Callback-Attempt: 9`) và thẳng api: 2 × 200 `{"result":"duplicate"}`; `duplicate` +2; `processed`, `paid`, `revenue`, histogram không đổi; vẫn 1 dòng `payments`; `paid_at` không đổi; log `payment.callback.duplicate` có `attempt=9`; 1 email |
| AC-S1-06-03 10 bản cùng lúc | TC-S1-06-02 | HĐ, IT | Qua Caddy: 1 × `processed`, 9 × `duplicate`; `processed` +1, `duplicate` +9, `paid` +1 |
| AC-S1-06-04 thất bại trả tồn kho | TC-S1-05-05 | HĐ | Đơn 2 cái: `payment_failed`, `close_reason=payment_failed`, có `closed_at`; `available` 4.998 → 5.000; `flashmart_orders_closed_total{reason="payment_failed"}` +1; log `order.payment_failed units_released=2`; không email |
| AC-S1-06-05 sai số tiền | TC-S1-06-04 | HĐ | 200 `processed`; dòng `payments` `amount_vnd=1000`; đơn vẫn `pending_payment`; `paid` +0; log `payment.callback.amount_mismatch` mức `error`, `expected_vnd=1290000`, `received_vnd=1000`; không email |
| AC-S1-06-06 tới sau khi hết hạn | TC-S1-06-03 | HĐ | Với đơn đã hết hạn thật (mục S1-07): 200 `processed`, thêm 1 dòng `payments`, đơn vẫn `expired`, tồn kho không đổi, `paid` và histogram không tăng; log `payment.callback.order_not_pending` mức `warn`, `order_status=expired`, `payment_status=succeeded` |
| AC-S1-06-07 hết hạn và callback cùng lúc | TC-S1-07-04 | IT | Test của dev (50 đơn) và test của worker pass |
| AC-S1-06-08 body sai, đơn không có | TC-S1-06-04 | HĐ | 400 `validation_failed` có `problems`; 404 `order_not_found`; không metric callback nào tăng; log `payment.callback.rejected` `reason=invalid_body` và `order_not_found` |
| AC-S1-06-09 thời gian xác nhận | TC-S1-06-05 | HĐ | `completed_at` sớm 3 giây: bucket `le="5"` +1, `le="2"` +0; `order.paid confirmation_ms=3004` |
| AC-S1-06-10 PostgreSQL lỗi | | IT | Test của dev pass |

Đánh giá: đạt.

### S1-07 · worker

AC của plan: "Đơn không thanh toán tự huỷ sau 15 phút và trả lại tồn kho".

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| AC-S1-07-01 tự huỷ sau 15 phút (AC chính) | TC-S1-07-01 → 03 | HĐ, đợi thật | Đơn 2 cái FM-0010, tạo 14:17:27Z, `expires_at` 14:32:27.331Z. Lúc 14:32:27.597Z: `order.expired`, `units_released=2`, `lateness_ms=266`, `request_id` của request đặt hàng; đơn `expired`, `close_reason=expired`, `closed_at` 14:32:27.573Z; `available` 4.998 → 5.000; `flashmart_orders_closed_total{reason="expired"} 1`. Trong 5 giây sau `expires_at` |
| AC-S1-07-02, 03 | TC-S1-07-05 | IT | Pass |
| AC-S1-07-04 đối soát khi khởi động (D7) | | HĐ, IT | Dừng worker, xoá 2 job `order-expiry` của đơn còn chờ (delayed 110 → 108), chạy lại worker: `order.expiry.reconciled pending_orders=101`, 2 job có lại (delayed 110), chạy lúc `expires_at` (+41 ms), mang `request_id` gốc. Khởi động lại lần nữa: vẫn 110, không thêm job |
| AC-S1-07-05 email | TC-S1-07-06 | HĐ, IT | Mailpit của instance: đúng 1 thư cho mỗi đơn `paid` (4 đơn kiểm, kể cả đơn nhận 2 callback trùng và đơn qua chaos trùng); 0 thư cho đơn sai số tiền và đơn thất bại. Người nhận `customer@flashmart.test`, người gửi `FlashMart <no-reply@flashmart.test>`, `Message-Id: <order-confirmation-<id>@flashmart.test>`, `text/plain; charset=utf-8`; tiêu đề "FlashMart: đơn hàng <id> đã thanh toán"; thân có mã đơn, dòng hàng `Wireless Earbuds Lite × 1: 490.000 ₫`, tổng tiền, giờ Việt Nam, "Email giả lập, không có giao dịch thật." (đọc bằng Node để chắc là UTF-8). Log `email.sent` có `message_id`, không địa chỉ, tiêu đề hay nội dung |
| AC-S1-07-06 Mailpit lỗi | TC-S1-07-09 | IT | Test của dev pass khi có Mailpit. Không có Mailpit (điều kiện của CI): xem BUG-005 |
| AC-S1-07-07 thứ tự xoá cache | TC-S1-07-07 | UT, IT | Test của dev pass. Đầu cuối chưa kiểm được: chưa có bên tạo job (S1-08) và web (S1-09) |
| AC-S1-07-08 CloudFront từ chối | TC-S1-07-07 | IT, UT | Test của dev pass; `CallerReference` chưa theo D33: BUG-003 |
| AC-S1-07-09 metric nghiệp vụ | TC-S1-07-08 | HĐ, IT | `flashmart_inventory_available_units{sku="FM-0010"} 4998` khớp database; `flashmart_inventory_oversold_units{sku="FM-0001"} 0`; `flashmart_orders_pending_stuck 0`; test 103/100 của dev pass |
| AC-S1-07-10 metric hàng đợi | TC-S1-07-08 | HĐ, IT | `flashmart_queue_jobs{queue="order-expiry",state="delayed"}` 17, rồi 116 sau đợt 200 đơn; oldest waiting 0 khi job còn delayed. Job đã đến hạn hoặc vừa hết backoff mà phải chờ thì bị đo từ lúc tạo: báo 5,0 giây và 4,0 giây cho job đến hạn 1 giây trước (3/3 lần). Trái D32 và mục 6.7: BUG-002 |
| AC-S1-07-11 trạng thái histogram | | IT | Test của dev pass |

Đánh giá: không đạt vì BUG-002 (S2) mở trên code đã kiểm. Bản sửa có trên `feat/sprint-1` (`2f31c7d`), cần kiểm lại.

### S1-10 · Caddy làm cổng vào

AC của plan: "Trình duyệt chỉ gọi một origin, không cần CORS". `npm.cmd run check:gateway -- --url http://127.0.0.1:8180 --metrics-url http://127.0.0.1:9280 --stub-web 127.0.0.1:3100`: "14 checks, 0 failed", exit 0, cả khi không có và khi có `ORIGIN_VERIFY_SECRET`. Bảng dưới là kiểm riêng của tester.

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| AC-S1-10-01 một origin (AC chính) | TC-S1-10-01 | | Chưa kiểm được: cần web (S1-09) và Playwright. Bằng chứng một phần: `pay_url` tương đối `/pay/<uuid>`, `Location` của 303 tương đối `/orders/<id>`, api và payment-mock cùng `127.0.0.1:8180`, không phản hồi nào có `Access-Control-Allow-Origin` (kể cả GET có `Origin` và `OPTIONS` preflight) |
| AC-S1-10-02 định tuyến | TC-S1-10-02 | HĐ | `/api/public/products` JSON của api; `/pay/<id>` HTML của payment-mock; `/`, `/products/<id>`, `/khong-ton-tai`, `/api`, `/pay`, `/sessions` tới web (stub); `/api/khong-ton-tai` 404 JSON `not_found` của api, metric `route="unmatched"`; `/API/public/products` tới api |
| AC-S1-10-03 không cắt tiền tố | TC-S1-10-02 | HĐ | `POST /pay/sessions` 404 HTML của payment-mock, không tạo phiên; `/pay/x/y?z=1` tới payment-mock (JSON 404 của nó) |
| AC-S1-10-04 `x-request-id` | TC-S1-10-03 | HĐ | (a) không có: UUID v4, upstream nhận đúng 1 header cùng giá trị, header `x-request-id` của upstream bị thay; (b) `abc-123` giữ; (c) 129 ký tự: UUID mới, 128 ký tự: giữ; (d) `a b` (TCP thô): UUID mới; (e) hai header (TCP thô): phản hồi 1 header UUID, upstream 1 header; (f) `/internal/x` với `abc-456`: 404 giữ `abc-456`. 413 khi `Content-Length` quá 64 KiB: id rỗng hoặc giữ giá trị sai mẫu: BUG-001 |
| AC-S1-10-05 header chuyển tiếp | TC-S1-10-02 | HĐ | Upstream nhận `X-Forwarded-For: 127.0.0.1` (một địa chỉ, giá trị giả bị bỏ), `X-Forwarded-Proto: http`, `X-Forwarded-Host` = `Host`; `CloudFront-Viewer-Address`, `Authorization`, `Cookie` nguyên vẹn; `X-Origin-Verify` bị xoá. Nửa rate limit: chưa kiểm được (S1-08) |
| AC-S1-10-06 `X-Origin-Verify` | TC-S1-10-05 | HĐ | Caddy chạy với bí mật 45 ký tự: `/`, `/api/public/products`, `/internal/x`, `/pay/x` không có header và header sai đều 403 `Forbidden`, `no-store`, có `x-request-id`, upstream không nhận; header đúng thì đi như thường (`/internal/x` 404 của Caddy), upstream không thấy header; `9280/metrics` 200; 14/14 dòng access log của 403 có `upstream=caddy`; log không chứa bí mật; chạy lại không có bí mật thì request đi qua |
| AC-S1-10-07 path phải 404 | TC-S1-10-05 | HĐ | `/internal`, `/internal/revalidate`, `/INTERNAL/revalidate`, `/Metrics`, `//internal/revalidate`, `/internal%2Frevalidate`, `/x/../internal/revalidate` (TCP thô), `/metrics`, `/healthz`, `/readyz`, `POST /internal/revalidate`: 404 `Not Found` `no-store` của Caddy, stub không nhận gì. `/api/healthz`, `/api/readyz`, `/api/metrics`, `/api/internal/chaos` 404 của api; `/pay/healthz`, `/pay/metrics`, `/pay/internal/chaos` 404 của payment-mock; `PUT` chaos qua `/api/` và `/pay/` 404; không body nào có `# HELP`. Cổng app 4100, 4102 cũng 404 cho `/metrics`, `/healthz`, `/readyz`, `/internal/chaos` |
| AC-S1-10-08 lỗi do Caddy sinh | TC-S1-10-04 | HĐ | api dừng: 502 `{"error":"bad_gateway","request_id":"qa-502-api"}` `no-store`; web dừng: 502 HTML "Mã yêu cầu: <id>"; upstream chậm 30 giây: 504 sau 25,005 giây, HTML có mã; header viết dở: Caddy đóng kết nối sau 10,004 giây; 413 JSON `payload_too_large` `no-store`, nhưng id rỗng khi client không gửi: BUG-001 |
| AC-S1-10-09 không gửi lại | | HĐ | Upstream đóng kết nối không trả lời: `POST` nhận 502, upstream nhận đúng 1 request (GET cũng 1) |
| AC-S1-10-10 keep-alive | | HĐ | 6 lần `POST /api/orders` body sai, cách nhau 5,5 giây: 6 × 400 `invalid_order`, không 502 |
| AC-S1-10-11 metrics, health, API quản trị | TC-S1-10-06 | ĐỌC, HĐ | `validate` và `fmt` ở mục 4; `caddy adapt`: `admin.disabled true`, server `gateway` (h1, `read_header 10s`, `idle 2m`) và `metrics`, `grace_period 20s`; `9280/metrics` có `caddy_http_request_duration_seconds` với label `code`, `handler`, `method`, `server`, không có `host`; `9280/healthz` 200 `ok`; `8180/metrics` 404; cổng 2019 từ chối kết nối; Caddy chỉ nghe `127.0.0.1:8180` và `127.0.0.1:9280` |
| AC-S1-10-12 access log | | HĐ | Đúng 1 dòng cho `log-check-1`: `request_id`, `upstream=api`, `status`, `duration`, `request.uri`; `request` chỉ có `proto`, `method`, `host`, `uri`; không có `remote_ip`, `client_ip`; cả file log không chứa token, cookie, giá trị `X-Origin-Verify` đã gửi |
| AC-S1-10-13 không đổi `Cache-Control` | TC-S1-10-04 | HĐ | 9 route của api và `/pay/<id>` giống hệt khi gọi thẳng và qua Caddy (mục S1-03); `public, s-maxage=30` của stub đi nguyên. Dòng của web chờ S1-09 |
| AC-S1-10-14 proxy tin cậy trong Compose | | | Chưa kiểm được: cần Docker và S1-08 |

Đánh giá: đạt cho phần kiểm được; BUG-001 là S3.

### S1-11 · Dockerfile, Compose (chỉ kiểm không cần Docker)

AC của plan: "`docker compose --profile app up --build` chạy đủ": chưa kiểm được ở máy này.

| Điểm kiểm | TC | Kết quả thật |
|---|---|---|
| D21 cho api, payment-mock, worker | TC-S1-11-02, 03, 06 | ĐỌC: multi-stage (`deps` rồi runtime), `FROM ${NODE_IMAGE}` với `node:26.15.0-alpine`, `USER node`, `HEALTHCHECK` `wget` tới `/readyz` trên `INTERNAL_PORT` (9402, 9404, 9403), `ARG VERSION`, `ARG GIT_SHA` thành `ENV` và label OCI, `CMD ["node", "src/main.ts"]` dạng exec |
| Bước `npm ci` của image | | Mô phỏng trong thư mục tạm với đúng các manifest Dockerfile copy và lệnh `npm ci --omit=dev --workspace=<ws> --ignore-scripts`: api 119 gói, payment-mock 85, worker 76, mỗi lần exit 0; vòng kiểm link của Dockerfile đều đạt (api: `api`, `jobs`, `telemetry`; payment-mock: `payment-mock`, `telemetry`; worker: `jobs`, `telemetry`, `worker`); không có `drizzle-kit`, `typescript`; 9 module chính (`app.ts`, `config.ts`, `migrate.ts`, `seed.ts`...) import được chỉ với dependency production |
| Không có secret trong image | TC-S1-11-04 | ĐỌC: `.dockerignore` loại `**/.env`, `**/.env.*`, `.git`, `.worktrees`, `node_modules`, test, docs; Dockerfile chỉ copy `src`, `drizzle` và manifest |
| Compose | TC-S1-11-07 | ĐỌC: profile `app` có `migrate`, `api`, `worker`, `payment-mock`, `web`, `caddy`; mọi cổng publish trên `127.0.0.1`; `stop_grace_period: 30s`, giới hạn CPU và RAM ở mọi service; mạng `app` `10.89.0.0/24`, Caddy `10.89.0.10`, api `TRUSTED_PROXY_CIDRS=10.89.0.10/32`; tên biến của api, payment-mock, worker, migrate khớp schema cấu hình; Caddy chạy user `65534:65534`, Caddyfile chỉ đọc, healthcheck `9180/healthz` |
| Phiên bản ghim | TC-S1-11-06 | `check:images` 15/15 |

Điểm cần biết: ở commit đã kiểm chưa có `apps/web/Dockerfile`, mà `caddy` phụ thuộc `web` healthy, nên `up --build` chưa thể chạy đủ (đã có trên `feat/sprint-1` mới, chưa kiểm). `JWT_SECRET`, `TRUSTED_PROXY_CIDRS`, `CLIENT_IP_HEADER`, `ADMIN_PASSWORD_HASH` được đặt nhưng api ở commit này chưa đọc (S1-08).

Chưa kiểm được: build image, user và healthcheck lúc chạy, tắt máy trong container (TC-S1-11-01, 05), `compose up`.

Đánh giá: đạt cho phần kiểm tĩnh.

### S1-12 · k6

AC của plan: "Smoke pass trên local".

| AC | TC | Cách kiểm | Kết quả thật |
|---|---|---|---|
| Smoke pass | TC-S1-12-01 | HĐ | `k6 run -e BASE_URL=http://127.0.0.1:8180 -e WEB_PAGES=false loadtest/smoke.js`: exit 0; `checks` 100% (56/56); `http_req_failed` 0% (0/68); `flashmart_journeys_completed` 8; `http_req_duration` p95 82,28 ms; `flashmart_payment_confirmation` trung bình 1,24 giây |
| Ca âm | TC-S1-12-02 | HĐ | Chaos `payment_error_rate=1`: exit 99, `checks` 75%, `http_req_failed` 32%, 0 lượt mua trọn; api dừng: exit 108, "test aborted: ... is not the FlashMart api (status 502)" |
| Quy ước | TC-S1-12-05 | ĐỌC | `BASE_URL` bắt buộc, không có mặc định `localhost:8080`; `customer_ref = k6-<run>-<vu>`; tag `name`, `kind`, `step` không chứa id; ngưỡng đúng architecture.md mục 11 (smoke không lỗi; baseline p95 xem hàng < 250 ms, lỗi < 1%; flash-sale không ngưỡng) |
| | TC-S1-12-03, 04 | | Chưa chạy (ngoài danh sách đợt này; flash-sale làm hết tồn kho) |

Đánh giá: đạt. Các bước trang web của smoke chờ S1-09.

### S1-13 · CI

AC của plan: "CI pass".

| Điểm kiểm | TC | Kết quả thật |
|---|---|---|
| Job `integration` với service container (D23) | TC-S1-13-01 | ĐỌC: `postgres:18.7-alpine`, `redis:8.8.6-alpine`, có healthcheck, `TEST_REDIS_URL=redis://127.0.0.1:6379/15`. Không có Mailpit: mô phỏng điều kiện của runner (SMTP và API Mailpit trỏ vào cổng đóng) làm 2 test của worker fail, exit 1: BUG-005 |
| Job `images` | | ĐỌC: build từng Dockerfile không push, kiểm non-root, `HEALTHCHECK`, `VERSION`, `GIT_SHA`; build web khi có `apps/web/Dockerfile` |
| Cú pháp workflow | TC-S1-13-05 | actionlint 1.7.12 kèm shellcheck: exit 0 |
| Chạy lại ổn định | TC-S1-13-03 | `test:integration` pass 2 lượt liên tiếp trên instance tester |
| Lint OpenAPI | TC-S1-13-04 | Pass ở máy này; chưa có bước này trong CI |
| CI chạy thật | TC-S1-13-01, 02 | Chưa kiểm được: branch chưa publish, chưa có lượt chạy GitHub Actions |

Đánh giá: không đạt vì BUG-005 (S2): job `integration` sẽ đỏ.

## 6. Bug

| Mã | Tiêu đề | Severity | Priority đề xuất | Task | Trạng thái |
|---|---|---|---|---|---|
| [BUG-001](../bugs/BUG-001-caddy-413-request-id.md) | caddy: 413 có `x-request-id` rỗng hoặc giữ giá trị sai mẫu khi `Content-Length` quá 64 KiB | S3 | P2 | S1-10 | Mới; chưa có bản sửa trên `feat/sprint-1` @ `fa0e29e` (Caddyfile không đổi) |
| [BUG-002](../bugs/BUG-002-worker-oldest-waiting-from-creation.md) | worker: `flashmart_queue_oldest_waiting_seconds` đếm từ lúc tạo job | S2 | P1 | S1-07 | Đã sửa trên `feat/sprint-1` (`2f31c7d`), chưa kiểm lại |
| [BUG-003](../bugs/BUG-003-worker-cloudfront-caller-reference.md) | worker: `CallerReference` không theo D33 | S3 | P2 | S1-07 | Đã sửa trên `feat/sprint-1` (`8aeb294`), chưa kiểm lại |
| [BUG-004](../bugs/BUG-004-api-checkout-rejected-misses-body-errors.md) | api: JSON hỏng và body quá lớn không được đếm vào `flashmart_checkout_rejected_total` | S3 | P3 | S1-04 | Mới; chưa có bản sửa trên `fa0e29e` |
| [BUG-005](../bugs/BUG-005-ci-integration-without-mailpit.md) | ci: job `integration` không có Mailpit | S2 | P1 | S1-13 | Mới; `ci.yml` không đổi trên `fa0e29e` |

## 7. Chưa kiểm chứng và lý do

- Toàn bộ phần cần Docker: build image, `docker compose --profile app up --build`, user và healthcheck lúc chạy, tắt máy an toàn trong container (TC-S1-11-01, 05, TC-S1-07-10), proxy tin cậy trong Compose (AC-S1-10-14). Máy chưa có Docker (U-01).
- Một lượt CI thật (TC-S1-13-01, 02): branch chưa được publish (U-03).
- Phần cần web và trình duyệt: AC-S1-10-01, dòng web của bảng cache (TC-S1-10-04), trang web trong smoke, trang trạng thái đơn sau khi hết hạn. Ở commit đã kiểm chưa có S1-09.
- S1-08, S1-09, S1-14 và bản sửa D32, D33: được gộp vào `feat/sprint-1` (tới `fa0e29e`) sau khi tester gộp `3771c23`. Lời giao việc chỉ cho phép một lần gộp, nên tester không gộp lại; chỉ đọc diff (không chạy) để ghi trạng thái bug.
- k6 `baseline`, `flash-sale` (TC-S1-12-03, 04): ngoài danh sách đợt này.
- Phiên 410 trên trang thanh toán qua Caddy: phiên nằm trong bộ nhớ và mất khi payment-mock khởi động lại (A-01); chỉ có unit test.
- PostgreSQL lỗi lúc nhận callback (AC-S1-06-10) và Mailpit dừng (AC-S1-07-06): không dừng thành phần của instance giữa chừng; dựa vào test integration của dev, đã chạy trên instance tester.
- Dữ liệu còn lại: database `flashmart` của instance tester còn 101 đơn `pending_payment` và job `order-expiry` trong Redis DB 0; worker lần sau sẽ cho chúng hết hạn. Không ảnh hưởng instance khác.

## 8. Giả định và câu hỏi

Giả định:
- AC không kiểm được ở máy này không làm task fail, nhưng được liệt kê (test-strategy.md mục 6).
- Runner `ubuntu-24.04` không có gì nghe ở `127.0.0.1:1025` và `8025` (BUG-005). Chỉ một lượt CI thật mới xác nhận được.
- Dùng database `flashmart` và Redis DB 0 của instance tester cho stack hộp đen; không reset.
- Test tái hiện bug đánh dấu `todo` (không `skip`) được coi là đúng quy tắc "không bỏ qua test".

Câu hỏi cho TL (kỹ thuật):
1. Cho tester gộp `feat/sprint-1` @ `fa0e29e` (S1-08, S1-09, S1-14, bản sửa D32, D33) để kiểm lại BUG-002, BUG-003 và kiểm S1-08, S1-09, S1-14 ở đợt 2? Khi gộp, `qa-queue-gauges.test.ts` và `qa-cdn-caller-reference.test.ts` cần bỏ `todo`.
2. BUG-004: đếm JSON hỏng và body quá lớn là `reason="invalid"`, hay giữ như hiện tại và sửa help text của metric?
3. Q-26: có che trường lồng cấp 2 và header `x-signature` trong logger không (TC-S1-01-02)?
4. Cho thêm một biến chỉ dùng khi test để rút ngắn thời gian sống của đơn (hiện `ORDER_TTL_MINUTES` cố định 15 phút)? Kiểm hộp đen hết hạn hiện phải đợi 15 phút thật.
5. Thêm Redocly lint OpenAPI vào job `lint` (TC-S1-13-04), và một ca 413 không có `x-request-id` vào `check:gateway` (BUG-001)?

Câu hỏi cho PO (nghiệp vụ): không có câu hỏi mới. Hành vi quan sát được khớp các phương án đang dùng PO-06, PO-07 (callback tới sau khi đơn hết hạn chỉ được ghi nhận và ghi log).

## 9. Vấn đề phát hiện ở plan, architecture, đặc tả, code

- `docs/specs/payments-and-jobs.md` mục 6.7 tính `oldest_waiting` bằng `timestamp + delay`, nhưng BullMQ đặt `delay` về 0 khi chuyển job sang `wait` (BUG-002). BR-P85 vẫn ghi `CallerReference = flashmart-cdn-{job.id}`, trái D33 (BUG-003).
- `docs/team.md` mục 6 còn mô tả container Docker tạm cho tester và biến `CALLBACK_URL` (nay là `API_CALLBACK_URL`); thực tế dùng instance portable (test-strategy.md mục 5).
- architecture.md mục 7.2 chưa có `flashmart_payment_sessions_completed_total` (D3) và `flashmart_queue_enqueue_failures_total` (đã ghi trong D34, TL sửa sau).
- AC của S1-11 phụ thuộc S1-09 (`compose.yaml` build `apps/web/Dockerfile`, `caddy` chờ `web` healthy), plan chưa ghi phụ thuộc này.
- Phiên bản ở local khác CI: Redis portable 8.12, Compose và CI dùng 8.8.6; Node local 26.15.1, `.nvmrc` và image dùng 26.15.0.
- `deploy/caddy/Caddyfile`: `request_body` nằm ngoài khối `route`, nên 413 không qua bước gắn id (BUG-001).
- `loadtest/README.md` và `loadtest/flash-sale.js` trỏ tới mục 5.3 và 4.3 của chiến lược test; bản chính thức giữ đúng hai số mục đó.

## 10. Kết luận

S1-01 VERDICT: PASS
S1-02 VERDICT: PASS
S1-03 VERDICT: PASS
S1-04 VERDICT: PASS
S1-05 VERDICT: PASS
S1-06 VERDICT: PASS
S1-07 VERDICT: FAIL
S1-10 VERDICT: PASS
S1-11 VERDICT: PASS
S1-12 VERDICT: PASS
S1-13 VERDICT: FAIL

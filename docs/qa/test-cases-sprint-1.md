# Test case Sprint 1

> Người viết: QA-1 (bản nháp 17/12/2026); tester thêm cột "Trạng thái" và cập nhật phần cách đọc ngày 21/12/2026.
> Chiến lược: [test-strategy.md](test-strategy.md). Mẫu báo bug: [bug-template.md](bug-template.md). Bug: [bugs/](bugs/). Kết quả chi tiết và bảng AC → TC của đặc tả: [reports/sprint-1-wave-1.md](reports/sprint-1-wave-1.md).
> AC nguồn: plan.md mục 5, Sprint 1. Ánh xạ mã AC của đặc tả (`AC-S1-<task>-<nn>`) sang TC nằm trong báo cáo của từng đợt kiểm; cột "AC liên quan" dưới đây chưa điền.

## 1. Cách đọc

- **Mã:** `TC-S1-<task>-<nn>`. Không dùng lại mã đã xoá.
- **Loại:** `unit`; `integration` (PostgreSQL, Redis thật); `contract` (đối chiếu OpenAPI); `e2e` (trình duyệt, k6, hoặc cả stack); `manual`.
- **Priority:** P1 chạy trong mọi lần regression và chặn release; P2 chạy trong regression cuối sprint; P3 chạy khi có thời gian (test-strategy.md mục 7.3).
- **Phụ trách:** người viết hoặc chạy test, đề xuất theo team.md (QA-2: integration và contract; QA-3: E2E, k6, manual trên chế độ full; Dev: unit test của package mình). Từ 18/12/2026 tester làm cả ba phần QA.
- **Cần đặc tả / quyết định:** điểm phải chốt trước khi case thành bản chính thức. Mã `Q-nn` tra ở mục 5. Dấu `—` nghĩa là không phụ thuộc.
- **Hiện trạng** (chỉ có ở S1-01, viết ngày 17/12): test tự động đã có trong `packages/telemetry/test/`.
- **Trạng thái:** kết quả của lần kiểm gần nhất, ghi kèm ngày ở tiêu đề cột.
  - `Pass`: đã chạy, đạt. Ghi chú trong ngoặc nói cách kiểm khi không phải hộp đen qua Caddy, ví dụ `(integration)`, `(unit)`, `(đọc Dockerfile)`.
  - `Fail: BUG-nnn (Sx)`: đã chạy, không đạt; xem file bug. `Fail một phần`: phần lớn đạt, một kết quả mong đợi không đạt.
  - `Chưa kiểm được: <lý do>`: máy này thiếu công cụ (Docker, CI) hoặc thiếu task phụ thuộc (web S1-09).
  - `Chưa chạy: <lý do>`: task chưa gộp vào branch đang kiểm, hoặc case P3 chưa tới lượt.
- **`API_URL`:** api gọi thẳng trong test integration. **`BASE_URL`:** cổng vào Caddy (test-strategy.md mục 5.3).
- **ĐK chung** (điều kiện trước của mọi case integration): database `flashmart_test` và Redis DB 15 của instance portable của người chạy, đã migrate và seed (test-strategy.md mục 4); mọi công tắc chaos tắt; secret của test có trong biến môi trường; api, worker, payment-mock chạy với cấu hình mặc định.

## 2. Truy vết AC của plan → test case

| Task | AC trong plan | Test case phủ AC |
|---|---|---|
| S1-01 | Có unit test; mọi service dùng chung | TC-S1-01-01 → TC-S1-01-12 (unit); TC-S1-01-13 → TC-S1-01-15 (mọi service) |
| S1-02 | Chạy lại migrate và seed nhiều lần không lỗi | TC-S1-02-02, TC-S1-02-03 (chính); TC-S1-02-01, TC-S1-02-04 → TC-S1-02-07 |
| S1-03 | Test kiểm tra đúng header cho từng route | TC-S1-03-01, TC-S1-03-02, TC-S1-03-04, TC-S1-03-05 (api); TC-S1-10-04 (mọi route qua Caddy) |
| S1-04 | Test 200 request đồng thời không làm tồn kho âm | TC-S1-04-01 (chính), TC-S1-04-02 (ca âm); TC-S1-04-03 → TC-S1-04-09 |
| S1-05 | Callback sai chữ ký bị từ chối | TC-S1-05-03, TC-S1-05-04 (chính); TC-S1-05-01, TC-S1-05-02, TC-S1-05-05, TC-S1-05-06 |
| S1-06 | Gửi cùng callback 2 lần chỉ xử lý 1 lần, metric duplicate tăng | TC-S1-06-01, TC-S1-06-02 (chính); TC-S1-06-03 → TC-S1-06-06 |
| S1-07 | Đơn không thanh toán tự huỷ sau 15 phút và trả lại tồn kho | TC-S1-07-01, TC-S1-07-02, TC-S1-07-03 (chính); TC-S1-07-04 → TC-S1-07-10 |
| S1-08 | Đổi giá tạo job xoá cache; vượt rate limit trả 429 | TC-S1-08-03, TC-S1-08-06, TC-S1-08-07 (chính); TC-S1-08-01, TC-S1-08-02, TC-S1-08-04, TC-S1-08-05, TC-S1-08-08, TC-S1-08-09 |
| S1-09 | Mua được một đơn bằng trình duyệt | TC-S1-09-01 (chính); TC-S1-09-02 → TC-S1-09-07 |
| S1-10 | Trình duyệt chỉ gọi một origin, không cần CORS | TC-S1-10-01 (chính); TC-S1-10-02 → TC-S1-10-06 |
| S1-11 | `docker compose --profile app up --build` chạy đủ | TC-S1-11-01 (chính); TC-S1-11-02 → TC-S1-11-07 |
| S1-12 | Smoke pass trên local | TC-S1-12-01 (chính), TC-S1-12-02 (ca âm); TC-S1-12-03 → TC-S1-12-05 |
| S1-13 | CI pass | TC-S1-13-01 (chính), TC-S1-13-02 (ca âm); TC-S1-13-03 → TC-S1-13-05 |
| S1-14 | Tra được ai đổi giá lúc nào bằng một câu LogQL | TC-S1-14-05 (chính); TC-S1-14-01 → TC-S1-14-04 |

## 3. Yêu cầu phi chức năng bắt buộc

| Yêu cầu | Test case |
|---|---|
| 200 request đặt hàng đồng thời không làm tồn kho âm | TC-S1-04-01; ca âm TC-S1-04-02; sau tải TC-S1-12-04 |
| Callback trùng chỉ xử lý một lần | TC-S1-06-01 (tuần tự), TC-S1-06-02 (đồng thời), TC-S1-06-06 (qua chaos) |
| Callback sai chữ ký bị từ chối | TC-S1-05-03, TC-S1-05-04 |
| Vượt rate limit trả 429 | TC-S1-08-06 (theo `customer_ref`), TC-S1-08-07 (theo IP), TC-S1-08-02 (đăng nhập admin) |
| `Cache-Control` đúng theo route; 5xx là `no-store` | TC-S1-03-01, TC-S1-03-02, TC-S1-03-05, TC-S1-04-09, TC-S1-06-05, TC-S1-08-09, TC-S1-10-04 |
| Log che dữ liệu nhạy cảm | TC-S1-01-02 (logger), TC-S1-01-14 (mọi service) |
| Metric không có label bị cấm | TC-S1-01-05 (helper), TC-S1-01-15 (mọi service) |
| Health check và chaos chỉ ở cổng nội bộ 94xx | TC-S1-10-05; TC-S1-01-11; TC-S1-05-06 |
| Tắt máy an toàn: request đang chạy không bị rơi khi nhận SIGTERM | TC-S1-01-08 (unit), TC-S1-11-05 (container), TC-S1-07-10 (worker) |

## 4. Test case theo task

### S1-01 · `packages/telemetry`

AC trong plan: "Có unit test; mọi service dùng chung".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Hiện trạng | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|---|
| TC-S1-01-01 | Log JSON đúng các trường của architecture.md mục 7.3 | unit | P1 | DEV-1 | Có | — | | Pass |
| TC-S1-01-02 | Log che dữ liệu nhạy cảm | unit | P1 | DEV-1 | Một phần | TL, DEV-1: Q-26 | | Pass theo danh sách của architecture.md 7.3; cấp lồng 2 và `x-signature` không bị che, chờ Q-26 |
| TC-S1-01-03 | `request_id` qua AsyncLocalStorage | unit | P1 | DEV-1 | Có | — | | Pass |
| TC-S1-01-04 | Metrics HTTP theo route mẫu và access log | unit | P1 | DEV-1 | Có | — | | Pass |
| TC-S1-01-05 | Helper kiểm label bị cấm | unit | P1 | DEV-1 | Một phần | TL, DEV-1: Q-30 | | Pass |
| TC-S1-01-06 | `flashmart_build_info` và `flashmart_chaos_fault_enabled` | unit | P2 | DEV-1 | Có | — | | Pass |
| TC-S1-01-07 | `/readyz` theo kiểm tra phụ thuộc | unit | P1 | DEV-1 | Có | — | | Pass |
| TC-S1-01-08 | Tắt máy an toàn (unit) | unit | P1 | DEV-1 | Có | — | | Pass (unit); SIGTERM thật chưa kiểm được trên Windows |
| TC-S1-01-09 | Đọc cấu hình bằng zod | unit | P2 | DEV-1 | Có | — | | Pass |
| TC-S1-01-10 | Khoá an toàn của chaos | unit | P1 | DEV-1 | Có | — | | Pass |
| TC-S1-01-11 | Endpoint của cổng nội bộ | unit | P1 | DEV-1 | Gần đủ | — | | Pass |
| TC-S1-01-12 | Ghi log khi process crash | unit | P3 | DEV-1 | Chưa | — | | Chưa chạy (P3) |
| TC-S1-01-13 | Mọi service dùng chung `packages/telemetry` | integration | P1 | QA-2 | Chưa (đợt 2) | — | | Pass |
| TC-S1-01-14 | Log của các service không lộ dữ liệu nhạy cảm | integration | P1 | QA-2 | Chưa (đợt 2) | TL, DEV-1: Q-26 | | Pass |
| TC-S1-01-15 | Metrics của các service không có label bị cấm | integration | P1 | QA-2 | Chưa (đợt 2) | — | | Pass |

#### TC-S1-01-01 · Log JSON đúng các trường của architecture.md mục 7.3
- **Điều kiện trước:** logger tạo bằng `createLogger` với `service`, `env`, `version`, ghi vào stream trong bộ nhớ.
- **Các bước:**
  1. Ghi `info` ngoài request context, rồi trong `runWithRequestContext`.
  2. Ghi `error` kèm một `Error`.
- **Kết quả mong đợi:** mỗi lần ghi là đúng một dòng JSON; `level` dạng chữ (`info`, `error`); `time` theo ISO 8601; có `service`, `env`, `version`, `msg`; trong context có `request_id`; lỗi có `err.type`, `err.message`, `err.stack`.
- **Hiện trạng:** `logger.test.ts` (fields, request_id, explicit request_id, errors, level).

#### TC-S1-01-02 · Log che dữ liệu nhạy cảm
- **Điều kiện trước:** như TC-S1-01-01.
- **Các bước:**
  1. Ghi một object có `req.headers.authorization`, `req.headers.cookie`, `req.headers['x-signature']`, và các trường `password`, `token`, `email`, `phone`, `signature` ở cấp 0, cấp 1 (`customer.email`) và cấp 2 (`order.customer.email`, `payload.card.token`).
  2. Tìm từng giá trị gốc trong output.
- **Kết quả mong đợi:** không giá trị gốc nào xuất hiện; chỗ của chúng là `[REDACTED]` (architecture.md mục 7.3).
- **Hiện trạng:** `logger.test.ts` 'redacts credentials and personal data' chỉ kiểm cấp 0 và 1. Kiểm thêm ngày 17/12/2026: cấp 2 và `req.headers['x-signature']` không bị che (ví dụ ở bug-template.md mục 5). Case giữ nguyên kết quả mong đợi theo architecture.md cho tới khi TL quyết định (Q-26).

#### TC-S1-01-03 · `request_id` qua AsyncLocalStorage
- **Điều kiện trước:** middleware `requestContext()` gắn vào một server thử.
- **Các bước:**
  1. Gửi request có `x-request-id` là UUID.
  2. Gửi request không có header.
  3. Gửi header không an toàn: có ký tự xuống dòng, dài 129 ký tự, chứa `<script>`.
  4. Cho hai request chạy xen kẽ, mỗi request ghi log sau một `await`.
  5. Trong request, gọi `instrumentedFetch` tới một server giả.
- **Kết quả mong đợi:** (1) phản hồi trả lại đúng id đó; (2), (3) phản hồi mang một UUID mới, giá trị lạ không vào log; (4) mỗi dòng log mang đúng id của request mình; (5) request đi ra có header `x-request-id` của request hiện tại.
- **Hiện trạng:** `context.test.ts`, `http.test.ts` (requestContext), `http-client.test.ts`.

#### TC-S1-01-04 · Metrics HTTP theo route mẫu và access log
- **Điều kiện trước:** `httpTelemetry()` gắn vào server thử có route `/api/orders/:id`.
- **Các bước:**
  1. Gọi `/api/orders/:id` với 3 id khác nhau.
  2. Gọi một path không có route.
  3. Gọi một route trả 500.
  4. Gọi bằng method lạ.
  5. Đọc registry.
- **Kết quả mong đợi:** `http_server_request_duration_seconds` có label `method`, `route` (giá trị là route mẫu `/api/orders/:id`, không phải URL thật), `status_code`; path không khớp có `route="unmatched"`; bucket đúng `0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10`; method lạ thành `OTHER`; `http_server_active_requests` về 0; mỗi request đúng một dòng `request completed`, 5xx ghi ở `level=error`.
- **Hiện trạng:** `http.test.ts`, `metrics.test.ts`.

#### TC-S1-01-05 · Helper kiểm label bị cấm
- **Điều kiện trước:** registry có metrics của TC-S1-01-04.
- **Các bước:**
  1. Viết helper đọc mọi series của registry, lấy tên label và giá trị.
  2. Chạy helper sau khi gửi request có id ngẫu nhiên, query string, email giả trong path.
  3. Ca âm: đăng ký một metric thử có label `user_id`, chạy lại helper.
- **Kết quả mong đợi:** không có label tên `user_id`, `customer_ref`, `order_id`, `request_id`, `email`, `phone`, `url`, `error`, `message` (architecture.md mục 7.1); không giá trị nào có dạng UUID, email, URL đầy đủ, hoặc chứa `?`; ở bước 3 helper báo lỗi. Helper này được dùng lại ở TC-S1-01-15 và chính là action item của GD-5 (plan.md mục 8.2).
- **Hiện trạng:** `http.test.ts` 'records duration by route template, never by real URL' kiểm một phần; chưa có helper dùng chung.

#### TC-S1-01-06 · `flashmart_build_info` và `flashmart_chaos_fault_enabled`
- **Điều kiện trước:** `createMetrics({ version: '1.2.3', commit: 'abc1234' })`; một `Chaos` có 2 fault, `CHAOS_ENABLED=true`, `APP_ENV=local`.
- **Các bước:** đọc registry; bật một fault; đọc lại.
- **Kết quả mong đợi:** `flashmart_build_info{version="1.2.3",commit="abc1234"} 1`; mỗi fault có một series `flashmart_chaos_fault_enabled{fault="..."}`, 0 khi tắt và 1 khi bật; có metrics mặc định của Node.js.
- **Hiện trạng:** `metrics.test.ts`, `chaos.test.ts`.

#### TC-S1-01-07 · `/readyz` theo kiểm tra phụ thuộc
- **Điều kiện trước:** `Health` với 2 check giả.
- **Các bước:**
  1. Cả hai check thành công.
  2. Một check throw.
  3. Một check chậm 600 ms.
  4. Gọi `startShutdown()`.
- **Kết quả mong đợi:** (1) ready, HTTP 200; (2) not ready, HTTP 503, `checks` ghi `error: <message>`; (3) not ready với `timeout` (ngưỡng 500 ms, architecture.md mục 7.5); (4) not ready, `shuttingDown: true`. `/healthz` luôn 200 khi process còn chạy.
- **Hiện trạng:** `health.test.ts`, `internal-server.test.ts`.

#### TC-S1-01-08 · Tắt máy an toàn (unit)
- **Điều kiện trước:** `GracefulShutdown` với một server thử, hàm `exit` giả.
- **Các bước:**
  1. Khi có một request đang chạy 300 ms, gọi `run('SIGTERM')`.
  2. Cho một request chạy lâu hơn `drainTimeoutMs`.
  3. Đăng ký 3 cleanup, cái thứ hai throw.
  4. Gọi `run` hai lần.
- **Kết quả mong đợi:** (1) `/readyz` trả 503 ngay; request đang chạy hoàn tất với 200; cleanup chạy sau khi drain, đúng thứ tự đăng ký; `exit(0)`; log `shutdown.started`, `shutdown.completed`; (2) kết nối bị cắt sau timeout, log `shutdown.drain_timeout`; (3) cleanup thứ ba vẫn chạy, `exit(1)`, log `shutdown.cleanup_failed`; (4) chỉ chạy một lần.
- **Hiện trạng:** `shutdown.test.ts`. Tín hiệu SIGTERM thật được kiểm ở TC-S1-11-05 (Windows không có SIGTERM).

#### TC-S1-01-09 · Đọc cấu hình bằng zod
- **Điều kiện trước:** `loadConfig(baseEnv.extend(...), env)` với `env` do test truyền vào.
- **Các bước:**
  1. `env` rỗng.
  2. `KEY=` (giá trị rỗng).
  3. Giá trị sai: `APP_ENV=prod`, `LOG_LEVEL=loud`, `CHAOS_ENABLED=maybe`.
  4. Thiếu biến bắt buộc của service.
- **Kết quả mong đợi:** (1) dùng giá trị mặc định (`APP_ENV=local`, `CHAOS_ENABLED=false`...); (2) coi như chưa đặt; (3), (4) `ConfigError` liệt kê mọi biến sai, không in giá trị (có thể là secret).
- **Hiện trạng:** `config.test.ts`.

#### TC-S1-01-10 · Khoá an toàn của chaos
- **Điều kiện trước:** `Chaos` với 2 fault có `min`, `max`.
- **Các bước:**
  1. `CHAOS_ENABLED=true`, `APP_ENV=production`.
  2. Không đặt `CHAOS_ENABLED`.
  3. `CHAOS_ENABLED=true` với token 15 ký tự.
  4. Cập nhật 2 fault, một giá trị nằm ngoài `[min, max]`.
  5. Gọi `authorize` với token sai, rồi token đúng.
- **Kết quả mong đợi:** (1), (2) mọi fault trả giá trị `off`, `update` bị từ chối; (3) không khởi tạo được, lỗi nêu độ dài tối thiểu 16; (4) không fault nào đổi; (5) chỉ token đúng được chấp nhận. Mỗi thay đổi ghi `chaos.toggled` ở mức `warn`.
- **Hiện trạng:** `chaos.test.ts`.

#### TC-S1-01-11 · Endpoint của cổng nội bộ
- **Điều kiện trước:** `createInternalServer` chạy trên cổng ngẫu nhiên, chaos bật với token.
- **Các bước:** gọi `GET /metrics`, `GET /healthz`, `GET /readyz`; gọi `/internal/chaos` bằng `GET`, `PUT`, `DELETE`, `POST` với: không token, token sai, token đúng, JSON sai, body lớn hơn 16 KB; gọi `GET /khac`; tạo lại server với chaos tắt và gọi `/internal/chaos`.
- **Kết quả mong đợi:** `/metrics` đúng định dạng Prometheus; `/internal/chaos` trả 401 khi thiếu hoặc sai token, 405 với `POST`, 400 với JSON sai và body quá lớn, 200 với `GET`, `PUT` hợp lệ, `DELETE`; khi chaos tắt và với path khác thì 404; mọi phản hồi có `cache-control: no-store`.
- **Hiện trạng:** `internal-server.test.ts`; chưa có ca body lớn hơn 16 KB.

#### TC-S1-01-12 · Ghi log khi process crash
- **Điều kiện trước:** `exitOnFatalErrors(logger, exitGiả)`.
- **Các bước:** phát sự kiện `uncaughtException` với một `Error`; phát `unhandledRejection`.
- **Kết quả mong đợi:** mỗi lần có một dòng log `level=fatal`, `event=process.crashed`, có `err`; `exitGiả(1)` được gọi.
- **Hiện trạng:** chưa có test cho `src/process.ts`.

#### TC-S1-01-13 · Mọi service dùng chung `packages/telemetry`
- **Điều kiện trước:** web, api, worker, payment-mock đã merge (đợt 2) và chạy ở chế độ dev hoặc full.
- **Các bước:**
  1. `git grep -n -e "from 'pino'" -e "@prometheus-io/client" -- apps/` để tìm chỗ dùng thẳng pino hoặc client Prometheus.
  2. Với từng service, gọi `/metrics`, `/healthz`, `/readyz` trên cổng nội bộ: 9401 web, 9402 api, 9403 worker, 9404 payment-mock.
  3. Gửi một request vào mỗi service có cổng app, đọc dòng log tương ứng.
- **Kết quả mong đợi:** (1) không có kết quả; (2) mọi service trả `flashmart_build_info`, `flashmart_chaos_fault_enabled` và metrics mặc định của Node.js; web, api, payment-mock có `http_server_request_duration_seconds`; health trả 200; (3) log đúng định dạng của TC-S1-01-01, `service` đúng tên service.

#### TC-S1-01-14 · Log của các service không lộ dữ liệu nhạy cảm
- **Điều kiện trước:** ĐK chung; stdout của các service được ghi ra file (chế độ dev: chuyển hướng output; chế độ full: `docker compose logs`). Danh sách giá trị đánh dấu: mật khẩu admin, JWT nhận được, `PAYMENT_HMAC_SECRET`, chữ ký callback, `CHAOS_TOKEN`, email giả `qa+<runId>@example.com`, số điện thoại giả, chuỗi `qa-body-marker-<runId>`.
- **Các bước:**
  1. Đăng nhập admin, đổi giá một sản phẩm.
  2. Đặt hàng; body có thêm một trường thừa chứa email giả và chuỗi đánh dấu.
  3. Gửi một callback đúng chữ ký và một callback sai chữ ký.
  4. Bật rồi tắt một công tắc chaos bằng token.
  5. Gây một lỗi 5xx (cách ở TC-S1-03-05).
  6. Tìm từng giá trị đánh dấu trong toàn bộ log.
- **Kết quả mong đợi:** không tìm thấy giá trị nào; không có body request trong log (architecture.md mục 7.3); log lỗi chỉ có `err.type`, `err.message`, `err.stack`, và message không chứa secret.

#### TC-S1-01-15 · Metrics của các service không có label bị cấm
- **Điều kiện trước:** như TC-S1-01-13.
- **Các bước:**
  1. Chạy luồng mua hàng một lần để các series cơ bản xuất hiện.
  2. Đếm số series ở `/metrics` của từng service.
  3. Gửi 200 request với id sản phẩm ngẫu nhiên (UUID chưa có), path rác `/api/x/<uuid>`, query string ngẫu nhiên, `customer_ref` ngẫu nhiên.
  4. Đếm lại, chạy helper của TC-S1-01-05 trên output.
  5. Lặp lại bước 3 với giá trị ngẫu nhiên mới, đếm lần nữa.
- **Kết quả mong đợi:** helper không báo lỗi; ở bước 4 số series chỉ tăng theo tổ hợp `(method, route, status_code)` mới, không theo id; ở bước 5 số series không đổi so với bước 4.

### S1-02 · Schema, migration, seed

AC trong plan: "Chạy lại migrate và seed nhiều lần không lỗi".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-02-01 | Migrate trên database trống tạo đúng schema | integration | P1 | DEV-2, QA-2 | — | | Pass |
| TC-S1-02-02 | Chạy migrate lặp lại | integration | P1 | DEV-2, QA-2 | — | | Pass |
| TC-S1-02-03 | Chạy seed lặp lại | integration | P1 | DEV-2, QA-2 | BA-1, DEV-2: Q-02 | | Pass |
| TC-S1-02-04 | Seed khi đã có đơn hàng | integration | P2 | QA-2 | BA-1, DEV-2: Q-02 | | Pass |
| TC-S1-02-05 | Ràng buộc, và chỗ cố ý chưa có ràng buộc | integration | P2 | QA-2 | — | | Pass |
| TC-S1-02-06 | Migration chỉ thêm, không xoá hay đổi tên | manual | P2 | QA-2 | — | | Pass (đọc migration) |
| TC-S1-02-07 | Dữ liệu seed an toàn | integration | P2 | QA-2 | — | | Pass |

#### TC-S1-02-01 · Migrate trên database trống tạo đúng schema
- **Điều kiện trước:** database `flashmart_test_<chủ>` vừa tạo, trống.
- **Các bước:**
  1. Chạy lệnh migrate của DEV-2.
  2. Truy vấn `information_schema.columns`, `pg_constraint`, `pg_enum`.
- **Kết quả mong đợi:** exit 0; có đủ bảng `products`, `inventory`, `flash_sales`, `orders`, `order_items`, `payments`, `admin_users`, cột và kiểu như architecture.md mục 4; enum `order_status` có đúng 4 giá trị `pending_payment`, `paid`, `expired`, `payment_failed`; `UNIQUE` trên `products.sku`, `payments.provider_txn_id`, `admin_users.username`; khoá ngoại đúng.

#### TC-S1-02-02 · Chạy migrate lặp lại
- **Điều kiện trước:** như TC-S1-02-01.
- **Các bước:**
  1. Migrate lần 1, rồi dump schema: `docker exec flashmart-postgres-1 pg_dump --schema-only -U flashmart flashmart_test_<chủ>`.
  2. Migrate lần 2, lần 3; dump lại sau mỗi lần.
  3. So các bản dump.
- **Kết quả mong đợi:** mọi lần exit 0, không có lỗi kiểu "already exists"; ba bản dump giống nhau.

#### TC-S1-02-03 · Chạy seed lặp lại
- **Điều kiện trước:** schema đã migrate.
- **Các bước:**
  1. Seed 3 lần liên tiếp.
  2. Đếm dòng của `products`, `inventory`, `flash_sales`, `admin_users`; đọc sản phẩm flash sale.
- **Kết quả mong đợi:** mọi lần exit 0; số dòng không đổi ở lần 2 và 3 (không nhân đôi); đúng 50 sản phẩm (hoặc theo Q-02); đúng 1 sản phẩm có flash sale với `initial = available = 100`; flash sale còn hiệu lực ở thời điểm chạy test; SKU giữ nguyên giữa các lần seed.

#### TC-S1-02-04 · Seed khi đã có đơn hàng
- **Điều kiện trước:** đã có đơn `pending_payment` và `paid` cho sản phẩm flash sale.
- **Các bước:** chạy lại seed; đọc `orders`, `inventory`.
- **Kết quả mong đợi:** exit 0; đơn không bị xoá hay sửa, không vi phạm khoá ngoại; tồn kho theo quy tắc chốt ở Q-02 (giữ nguyên hay đặt lại). Nếu seed đặt lại tồn kho thì bất biến "đã bán không vượt `initial`" có thể sai sau khi seed; tài liệu phải nêu rõ.

#### TC-S1-02-05 · Ràng buộc, và chỗ cố ý chưa có ràng buộc
- **Điều kiện trước:** schema đã migrate.
- **Các bước:**
  1. Insert 2 sản phẩm cùng `sku`; 2 dòng `payments` cùng `provider_txn_id`; 2 admin cùng `username`.
  2. Gán `orders.status` một giá trị ngoài enum.
  3. Đọc `pg_constraint` của bảng `inventory`.
- **Kết quả mong đợi:** (1) lỗi vi phạm unique (SQLSTATE `23505`); (2) lỗi giá trị enum (`22P02`); (3) không có `CHECK (available >= 0)`. architecture.md mục 4 cố ý chưa có ràng buộc này để GD-3 tái hiện được lỗi bán vượt; thêm nó trước GD-3 là sai kế hoạch.

#### TC-S1-02-06 · Migration chỉ thêm, không xoá hay đổi tên
- **Điều kiện trước:** PR có file migration.
- **Các bước:** review từng file migration.
- **Kết quả mong đợi:** không có `DROP`, không có `RENAME`; cột mới có giá trị mặc định hoặc cho phép null (architecture.md mục 10.2), để rollback image không làm hỏng database.

#### TC-S1-02-07 · Dữ liệu seed an toàn
- **Điều kiện trước:** schema đã seed.
- **Các bước:** đọc dữ liệu seed và mã seed.
- **Kết quả mong đợi:** không có email, số điện thoại, tên người thật; `admin_users.password_hash` lấy từ `ADMIN_PASSWORD_HASH`, repo không có mật khẩu dạng rõ; giá lớn hơn 0; `image_path` trỏ tới file có thật hoặc ảnh mặc định.

### S1-03 · api: xem sản phẩm, cache-aside, `Cache-Control`

AC trong plan: "Test kiểm tra đúng header cho từng route".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-03-01 | `GET /api/public/products`: hợp đồng và header | integration, contract | P1 | QA-2 | BA-1: Q-01, Q-31 | | Pass |
| TC-S1-03-02 | `GET /api/public/products/:id`: hợp đồng và header | integration, contract | P1 | QA-2 | BA-1: Q-01 | | Pass |
| TC-S1-03-03 | Cache-aside bằng Redis | integration | P1 | QA-2 | — | | Pass |
| TC-S1-03-04 | Sản phẩm không tồn tại, id sai định dạng | integration | P2 | QA-2 | BA-1: Q-09 | | Pass |
| TC-S1-03-05 | Phản hồi 5xx của api có `no-store` | integration | P1 | QA-2 | — | | Pass (integration) |
| TC-S1-03-06 | Redis lỗi khi xem sản phẩm | integration | P2 | QA-2 | BA-1: Q-06 | | Pass (integration) |
| TC-S1-03-07 | Sản phẩm đang flash sale | integration | P2 | QA-2 | BA-1: Q-10 | | Pass |
| TC-S1-03-08 | Công tắc `cache_errors` | integration | P3 | QA-2 | — | | Chưa chạy: công tắc `cache_errors` chưa có (P3) |

#### TC-S1-03-01 · `GET /api/public/products`: hợp đồng và header
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gọi `GET {API_URL}/api/public/products`.
- **Kết quả mong đợi:** 200; body khớp schema trong `api-openapi.yaml`; `Cache-Control: public, s-maxage=30`; không có `Set-Cookie`; có `x-request-id`; danh sách gồm các sản phẩm seed theo quy tắc phân trang và thứ tự của đặc tả.

#### TC-S1-03-02 · `GET /api/public/products/:id`: hợp đồng và header
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gọi `GET {API_URL}/api/public/products/<id của một sản phẩm seed>`.
- **Kết quả mong đợi:** 200; body khớp schema; `Cache-Control: public, s-maxage=600`; không có `Set-Cookie`; giá và tồn kho khớp database.

#### TC-S1-03-03 · Cache-aside bằng Redis
- **Điều kiện trước:** ĐK chung; key `product:{id}` chưa có.
- **Các bước:**
  1. Gọi `GET /api/public/products/:id`.
  2. Đọc `EXISTS product:{id}` và `TTL product:{id}` trong Redis DB của test.
  3. Gọi lại.
  4. Sửa giá trực tiếp trong database (không qua admin), gọi lại trong vòng 60 giây.
  5. Xoá key, gọi lại.
- **Kết quả mong đợi:** (1) cache miss, `flashmart_cache_requests_total{result="miss"}` tăng 1 (giá trị label `cache` do DEV-3 đặt); (2) key tồn tại, `0 < TTL ≤ 60`; (3) cache hit, `{result="hit"}` tăng 1, nội dung giống lần 1; (4) vẫn trả giá cũ, đúng thiết kế cache-aside vì chỉ thao tác admin mới xoá key; (5) trả giá mới.

#### TC-S1-03-04 · Sản phẩm không tồn tại, id sai định dạng
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gọi `GET /api/public/products/:id` với (1) một UUID hợp lệ nhưng không có trong database; (2) `abc`; (3) chuỗi 1 KB.
- **Kết quả mong đợi:** (1) 404; (2), (3) 400 hoặc theo đặc tả; body lỗi theo schema, không có stack trace; label `route` vẫn là `/api/public/products/:id`; `Cache-Control` theo Q-09 (architecture.md mục 6 chưa nói về 4xx).

#### TC-S1-03-05 · Phản hồi 5xx của api có `no-store`
- **Điều kiện trước:** một instance api riêng của test với `DATABASE_URL` trỏ tới cổng không có PostgreSQL (ví dụ `127.0.0.1:1`); Redis DB của test không có key sản phẩm. Không dừng PostgreSQL dùng chung.
- **Các bước:** gọi `GET /api/public/products/:id`, `GET /api/public/products`, `POST /api/orders`.
- **Kết quả mong đợi:** 5xx (500 hoặc 503 theo đặc tả); `Cache-Control: no-store`, không có `public` hay `s-maxage`; log `level=error` có `request_id`; `/readyz` trên cổng nội bộ trả 503.

#### TC-S1-03-06 · Redis lỗi khi xem sản phẩm
- **Điều kiện trước:** một instance api riêng với `REDIS_URL` trỏ tới cổng không có Redis.
- **Các bước:** gọi `GET /api/public/products/:id`.
- **Kết quả mong đợi:** theo Q-06: đọc thẳng PostgreSQL và trả 200, hoặc trả 503; nếu là 5xx thì `no-store`; thời gian phản hồi không vượt timeout trong đặc tả.

#### TC-S1-03-07 · Sản phẩm đang flash sale
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gọi chi tiết sản phẩm flash sale khi đang trong cửa sổ sale; chỉnh `starts_at`, `ends_at` trong database test để sale đã kết thúc, gọi lại (xoá key Redis trước).
- **Kết quả mong đợi:** trong cửa sổ có giá sale, `per_order_limit` và thời điểm kết thúc (tên trường theo đặc tả); ngoài cửa sổ là giá thường.

#### TC-S1-03-08 · Công tắc `cache_errors`
- **Điều kiện trước:** instance api như TC-S1-03-05, `CHAOS_ENABLED=true`.
- **Các bước:** bật `cache_errors` bằng `PUT /internal/chaos` trên cổng nội bộ của api; gọi một route gây 5xx; tắt công tắc; gọi lại.
- **Kết quả mong đợi:** khi bật, phản hồi 5xx mang header cho phép cache (cố ý, cho kịch bản "lỗi 5xx bị cache"); khi tắt, trở lại `no-store`; có log `chaos.toggled`; `flashmart_chaos_fault_enabled{fault="cache_errors"}` lên 1 rồi về 0.

### S1-04 · api: đặt hàng, giữ tồn kho trong transaction

AC trong plan: "Test 200 request đồng thời không làm tồn kho âm".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-04-01 | 200 request đặt hàng đồng thời không làm tồn kho âm | integration | P1 | QA-2 | BA-1: Q-03, Q-05, Q-07 | | Pass |
| TC-S1-04-02 | Ca âm: bản bán vượt phải bị phát hiện | integration | P2 | QA-2 | — | | Pass |
| TC-S1-04-03 | Đặt hàng thành công | integration, contract | P1 | QA-2 | BA-1: Q-03 | | Pass |
| TC-S1-04-04 | Hết hàng: 409 và rollback | integration | P1 | QA-2 | BA-1: Q-03 | | Pass |
| TC-S1-04-05 | Đơn nhiều sản phẩm: một sản phẩm hết thì rollback cả đơn | integration | P1 | QA-2 | BA-1: Q-03 | | Pass |
| TC-S1-04-06 | Kiểm tra input | integration | P2 | QA-2 | BA-1: Q-03, Q-04 | | Fail một phần: BUG-004 (S3) |
| TC-S1-04-07 | Giá và giới hạn của flash sale | integration | P2 | QA-2 | BA-1: Q-10 | | Pass |
| TC-S1-04-08 | Cổng thanh toán lỗi hoặc chậm khi tạo phiên | integration | P2 | QA-2 | BA-1, BA-2: Q-07 | | Pass |
| TC-S1-04-09 | Xem trạng thái đơn; header của `/api/orders*` | integration, contract | P1 | QA-2 | BA-1: Q-08 | | Pass |

#### TC-S1-04-01 · 200 request đặt hàng đồng thời không làm tồn kho âm
- **Điều kiện trước:** ĐK chung; sản phẩm flash sale có `initial = available = 100`; 200 `customer_ref` khác nhau (`qa-<runId>-1` đến `qa-<runId>-200`); rate limit không chặn test (ngưỡng theo IP cho phép 200 request trong một cửa sổ, hoặc có cấu hình riêng cho test, Q-05); payment-mock chạy, hoặc `POST /sessions` được thay bằng stub, để bước tạo phiên không làm request lỗi; pool kết nối của api theo cấu hình thật.
- **Các bước:**
  1. Chuẩn bị 200 request `POST /api/orders`, mỗi request 1 cái sản phẩm flash sale.
  2. Phát cả 200 request cùng lúc (`Promise.all`, không `await` từng cái), chờ tất cả xong.
  3. Đọc `inventory` của sản phẩm; cộng `quantity` trong `order_items` theo trạng thái đơn.
  4. Reset tồn kho về 100, lặp lại bước 1–3 thêm 2 lần.
- **Kết quả mong đợi:**
  - Mỗi lần: đúng 100 phản hồi thành công (201) và 100 phản hồi hết hàng (409, mã lỗi theo đặc tả); không có 5xx.
  - `available = 0`, không âm; `initial − available = 100` = tổng `quantity` của các đơn `pending_payment` và `paid`.
  - `flashmart_orders_created_total` tăng 100; `flashmart_checkout_rejected_total{reason="out_of_stock"}` tăng 100.
  - Cả 3 lần đều đạt.

#### TC-S1-04-02 · Ca âm: bản bán vượt phải bị phát hiện
- **Điều kiện trước:** như TC-S1-04-01, api chạy với `CHAOS_ENABLED=true` và công tắc `oversell` bật (qua `/internal/chaos`, hoặc image `CHAOS_VARIANT=oversell`; architecture.md mục 8).
- **Các bước:** chạy TC-S1-04-01 một lần.
- **Kết quả mong đợi:** TC-S1-04-01 fail: số đơn thành công lớn hơn 100, hoặc `available < 0`. Nếu vẫn pass thì công tắc oversell không hoạt động, hoặc request chưa đủ đồng thời; ghi bug cho bên sai. Sau đó tắt công tắc `oversell`.

#### TC-S1-04-03 · Đặt hàng thành công
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gửi `POST /api/orders` cho 2 cái của một sản phẩm thường, kèm `x-request-id: qa-<runId>-order`.
- **Kết quả mong đợi:**
  - 201; body khớp schema, có id đơn, trạng thái `pending_payment`, `pay_url` (đường dẫn `/pay/...` cùng origin), `expires_at`; `Cache-Control: private, no-store`.
  - Database: đơn `pending_payment` có đúng `customer_ref` và `request_id`; `expires_at − created_at` = 15 phút (±1 giây); `order_items` có `unit_price_vnd` đúng; `total_vnd` bằng tổng; tồn kho giảm 2.
  - Có delayed job `order-expiry` (delay khoảng 900000 ms), dữ liệu job có `request_id`.
  - `flashmart_orders_created_total` tăng 1; log `order.created` có id đơn và `request_id`.

#### TC-S1-04-04 · Hết hàng: 409 và rollback
- **Điều kiện trước:** ĐK chung; một sản phẩm có `available = 1`.
- **Các bước:** đặt 2 cái sản phẩm đó.
- **Kết quả mong đợi:** 409, mã lỗi theo đặc tả; không có đơn hay `order_items` mới; `available` vẫn là 1; `flashmart_checkout_rejected_total{reason="out_of_stock"}` tăng 1; api không gọi payment-mock; phản hồi là 4xx nên không tính vào lỗi SLO (plan.md mục 7).

#### TC-S1-04-05 · Đơn nhiều sản phẩm: một sản phẩm hết thì rollback cả đơn
- **Điều kiện trước:** ĐK chung; sản phẩm A còn 10, B còn 0. Chỉ áp dụng nếu đặc tả cho phép một đơn có nhiều sản phẩm (Q-03).
- **Các bước:** đặt một đơn gồm A×1 và B×1.
- **Kết quả mong đợi:** 409; A vẫn còn 10 (lệnh trừ kho của A đã rollback); không có đơn nào được tạo.

#### TC-S1-04-06 · Kiểm tra input
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gửi lần lượt từng request sai: thiếu `customer_ref`; `customer_ref` rỗng, dài 10 KB, có ký tự điều khiển, có dạng email; `quantity` là 0, -1, 1.5, `"2"`, 1000000000, vượt `per_order_limit`; `product_id` không phải UUID, hoặc UUID không tồn tại; body không phải JSON; `Content-Type` sai; `customer_ref` là `' OR 1=1 --`.
- **Kết quả mong đợi:** 400 (hoặc 422 theo đặc tả), body lỗi theo schema; chuỗi kiểu SQL được xử lý như dữ liệu thường, không gây 500, không đổi dữ liệu khác; `flashmart_checkout_rejected_total{reason="invalid"}` tăng; api không gọi payment-mock; không có 5xx.

#### TC-S1-04-07 · Giá và giới hạn của flash sale
- **Điều kiện trước:** ĐK chung.
- **Các bước:**
  1. Đặt sản phẩm flash sale trong cửa sổ sale.
  2. Đặt vượt `per_order_limit`.
  3. Chỉnh `starts_at`, `ends_at` trong database test để sale chưa mở, rồi đã đóng; đặt lại ở mỗi trường hợp.
- **Kết quả mong đợi:** (1) `unit_price_vnd = sale_price_vnd`; (2) bị từ chối với mã theo đặc tả; (3) theo đặc tả: giá thường hoặc từ chối.

#### TC-S1-04-08 · Cổng thanh toán lỗi hoặc chậm khi tạo phiên
- **Điều kiện trước:** ĐK chung; `CHAOS_ENABLED=true` trên payment-mock.
- **Các bước:**
  1. Bật `payment_error_rate=1`, đặt hàng.
  2. Bật `payment_latency_ms=11000` (quá timeout 10 giây của api), đặt hàng.
  3. Tắt chaos.
- **Kết quả mong đợi:** mã phản hồi cho trình duyệt và cách xử lý đơn, tồn kho theo Q-07; request không kéo dài quá khoảng 10 giây (architecture.md mục 5.2); `flashmart_http_client_request_duration_seconds{target="payment-mock"}` ghi `outcome="error"` ở bước 1 và `outcome="timeout"` ở bước 2; nếu phản hồi là 5xx thì có `no-store`; nếu đơn vẫn giữ tồn kho thì đơn hết hạn và trả kho đúng hạn (TC-S1-07-01).

#### TC-S1-04-09 · Xem trạng thái đơn; header của `/api/orders*`
- **Điều kiện trước:** ĐK chung; có một đơn vừa tạo.
- **Các bước:**
  1. `GET /api/orders/:id` của đơn đó.
  2. `GET /api/orders/:id` với một UUID không tồn tại.
  3. Nếu đặc tả yêu cầu: gọi với `customer_ref` khác chủ đơn.
  4. Gom header của mọi phản hồi `/api/orders*` trong các case S1-04 (201, 400, 409, 429, 5xx).
- **Kết quả mong đợi:** (1) 200, body khớp schema, trạng thái đúng; (2) 404; (3) theo Q-08; (4) mọi phản hồi có `Cache-Control: private, no-store`.

### S1-05 · payment-mock: phiên, trang thanh toán, callback HMAC, chaos

AC trong plan: "Callback sai chữ ký bị từ chối".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-05-01 | Tạo phiên thanh toán đúng hợp đồng | contract | P1 | QA-2 | BA-2: Q-01, Q-22 | | Pass |
| TC-S1-05-02 | Trang thanh toán và callback thành công | e2e | P1 | QA-3 | BA-2: Q-22 | | Pass (qua Caddy, không trình duyệt) |
| TC-S1-05-03 | Callback sai chữ ký bị từ chối | integration | P1 | QA-2 | BA-2: Q-16 | | Pass |
| TC-S1-05-04 | Test vector HMAC chung cho phía ký và phía kiểm | unit | P1 | DEV-4, DEV-3 | BA-2: Q-16 | | Pass (unit) |
| TC-S1-05-05 | Thanh toán thất bại | integration | P2 | QA-2 | BA-2: Q-18 | | Pass |
| TC-S1-05-06 | Công tắc chaos của payment-mock | integration | P2 | QA-2 | BA-2: Q-23 | | Pass |

#### TC-S1-05-01 · Tạo phiên thanh toán đúng hợp đồng
- **Điều kiện trước:** payment-mock chạy; api có thể thay đích gọi bằng stub ghi lại request.
- **Các bước:**
  1. Gọi `POST /sessions` của payment-mock với body hợp lệ.
  2. Gọi với body thiếu trường bắt buộc.
  3. Đặt một đơn qua api khi đích payment-mock là stub; đọc request stub nhận được.
- **Kết quả mong đợi:** (1) status, body (id phiên, `pay_url` dạng `/pay/...`, số tiền) khớp `payment-mock-openapi.yaml`; (2) 400 theo spec; (3) request api gửi đi khớp spec của payment-mock (kiểm phía consumer) và mang `x-request-id`.

#### TC-S1-05-02 · Trang thanh toán và callback thành công
- **Điều kiện trước:** chế độ full, hoặc dev có Caddy; một đơn `pending_payment` và `pay_url` của nó.
- **Các bước:** mở `{BASE_URL}{pay_url}` bằng Playwright; chọn thanh toán thành công; theo dõi đơn trong database.
- **Kết quả mong đợi:** trang tải qua Caddy với `Cache-Control: private, no-store`; payment-mock gửi `POST /api/payments/callback` có header `X-Signature`; đơn chuyển `paid`, `paid_at` có giá trị; `flashmart_payment_callbacks_total{result="processed"}` tăng 1; `flashmart_orders_paid_total` tăng 1; `flashmart_revenue_vnd_total` tăng đúng `total_vnd`; có job `order-paid`.

#### TC-S1-05-03 · Callback sai chữ ký bị từ chối
- **Điều kiện trước:** ĐK chung; một đơn `pending_payment`; body callback hợp lệ `B` và chữ ký đúng `S = HMAC-SHA256(B, PAYMENT_HMAC_SECRET)` theo định dạng của đặc tả.
- **Các bước:** gửi `POST {API_URL}/api/payments/callback` lần lượt:
  1. `B`, không có `X-Signature`.
  2. `B`, chữ ký tính bằng secret khác.
  3. `B'` (đổi số tiền hoặc trạng thái sau khi ký), kèm `S`.
  4. `B`, kèm `S` bị đổi 1 ký tự.
  5. `B`, kèm `S` đúng giá trị nhưng sai định dạng (ví dụ base64 thay cho hex, hoặc thiếu tiền tố nếu đặc tả có).
  6. Đối chứng: `B` kèm `S`.
- **Kết quả mong đợi:** (1)–(5) đều 401; không có dòng `payments` mới; đơn vẫn `pending_payment`; `flashmart_payment_callbacks_total{result="invalid_signature"}` tăng đúng 5; log cảnh báo không chứa chữ ký hay secret; (6) 200 và xử lý bình thường. Review code: so sánh chữ ký bằng hàm so sánh thời gian hằng (`timingSafeEqual`).

#### TC-S1-05-04 · Test vector HMAC chung cho phía ký và phía kiểm
- **Điều kiện trước:** đặc tả có test vector: body mẫu (chuỗi byte chính xác), secret mẫu, chữ ký mong đợi tính bằng công cụ ngoài (ví dụ `openssl dgst -sha256 -hmac <secret>`).
- **Các bước:**
  1. Hàm ký của payment-mock ký body mẫu.
  2. Hàm kiểm của api kiểm body mẫu với chữ ký mẫu.
  3. Đổi thứ tự key hoặc khoảng trắng của JSON (nội dung không đổi), giữ chữ ký mẫu, kiểm lại.
- **Kết quả mong đợi:** (1) ra đúng chữ ký mẫu; (2) hợp lệ; (3) không hợp lệ, vì chữ ký tính trên raw body, không tính trên JSON đã parse rồi tạo lại.

#### TC-S1-05-05 · Thanh toán thất bại
- **Điều kiện trước:** ĐK chung; một đơn `pending_payment`.
- **Các bước:** chọn thất bại trên trang thanh toán, hoặc gửi callback trạng thái thất bại có chữ ký đúng.
- **Kết quả mong đợi:** đơn `payment_failed`, `closed_at` và `close_reason` theo đặc tả; `flashmart_orders_closed_total{reason="payment_failed"}` tăng 1; tồn kho theo Q-18 (architecture.md mục 5.4 chỉ nói việc trả tồn kho khi hết hạn); không gửi email xác nhận.

#### TC-S1-05-06 · Công tắc chaos của payment-mock
- **Điều kiện trước:** `CHAOS_ENABLED=true`, `CHAOS_TOKEN` từ 16 ký tự.
- **Các bước:** gọi `PUT http://127.0.0.1:9404/internal/chaos` với `Authorization: Bearer <token>` để bật lần lượt từng cấu hình, mỗi cấu hình tạo 20 đến 100 phiên hoặc thanh toán:
  1. `payment_latency_ms=2000`.
  2. `payment_error_rate=0.3` (100 lần tạo phiên).
  3. `payment_duplicate_rate=1`.
  4. `payment_drop_rate=1`.
  5. `DELETE /internal/chaos`.
  6. Gọi `/internal/chaos` qua cổng app 4002 và qua Caddy (`{BASE_URL}/pay/internal/chaos`).
- **Kết quả mong đợi:** (1) tạo phiên và callback chậm khoảng 2 giây; (2) tỉ lệ lỗi trong khoảng 15–45% (khoảng rộng để test không chập chờn); (3) mỗi thanh toán gửi 2 callback, api đếm `duplicate`; (4) không có callback, đơn ở `pending_payment` tới khi hết hạn; mỗi lần đổi có log `chaos.toggled` và `flashmart_chaos_fault_enabled` đúng; (5) mọi fault về 0; (6) 404.

### S1-06 · api: callback idempotent

AC trong plan: "Gửi cùng callback 2 lần chỉ xử lý 1 lần, metric duplicate tăng".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-06-01 | Gửi cùng callback 2 lần liên tiếp | integration | P1 | QA-2 | BA-2: Q-16 | | Pass |
| TC-S1-06-02 | Callback trùng đến đồng thời | integration | P1 | QA-2 | BA-2: Q-16 | | Pass |
| TC-S1-06-03 | Callback thành công đến sau khi đơn đã hết hạn | integration | P2 | QA-2 | BA-2: Q-15, Q-17 | | Pass |
| TC-S1-06-04 | Callback bất thường | integration | P2 | QA-2 | BA-2: Q-17 | | Pass |
| TC-S1-06-05 | Metric và header của callback | integration | P2 | QA-2 | — | | Pass |
| TC-S1-06-06 | Callback trùng từ đầu đến cuối bằng chaos | e2e | P2 | QA-3 | — | | Pass (qua API, chưa có web) |

#### TC-S1-06-01 · Gửi cùng callback 2 lần liên tiếp
- **Điều kiện trước:** ĐK chung; một đơn `pending_payment`; callback hợp lệ `C` có một `provider_txn_id`.
- **Các bước:**
  1. Gửi `C`.
  2. Gửi lại đúng `C`.
  3. Kiểm database, metrics, hàng đợi BullMQ, Mailpit.
- **Kết quả mong đợi:** cả hai lần 200; đúng 1 dòng `payments` với `provider_txn_id` đó; đơn `paid`, `paid_at` không đổi sau lần 2; `flashmart_payment_callbacks_total{result="processed"}` tăng 1 và `{result="duplicate"}` tăng 1; `flashmart_orders_paid_total` tăng 1; `flashmart_revenue_vnd_total` chỉ cộng một lần; đúng 1 job `order-paid` và 1 email xác nhận.

#### TC-S1-06-02 · Callback trùng đến đồng thời
- **Điều kiện trước:** như TC-S1-06-01, chuẩn bị 5 đơn, mỗi đơn một callback.
- **Các bước:** với mỗi đơn, gửi callback của nó 10 lần cùng lúc.
- **Kết quả mong đợi:** mọi phản hồi 200, không có 500 khi hai transaction cùng chèn một `provider_txn_id` (lỗi unique phải được xử lý thành "trùng"); mỗi đơn có 1 dòng `payments`, `processed` tăng 1, `duplicate` tăng 9, 1 email.

#### TC-S1-06-03 · Callback thành công đến sau khi đơn đã hết hạn
- **Điều kiện trước:** ĐK chung; thời gian sống của đơn rút ngắn (Q-15); một đơn đã `expired` và tồn kho đã trả.
- **Các bước:** gửi callback thành công có chữ ký đúng cho đơn đó.
- **Kết quả mong đợi:** đơn không quay lại `paid` (câu `UPDATE` có điều kiện trạng thái, architecture.md mục 4); tồn kho không bị trừ lại; mã phản hồi, việc lưu `payments`, log và metric theo Q-17 (ví dụ ghi nhận để hoàn tiền).

#### TC-S1-06-04 · Callback bất thường
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gửi callback có chữ ký đúng nhưng: (1) đơn không tồn tại; (2) số tiền khác `total_vnd`; (3) cùng `provider_txn_id` với một callback trước nhưng nội dung khác (lần đầu thất bại, lần sau thành công); (4) thiếu trường bắt buộc.
- **Kết quả mong đợi:** theo Q-17; không có 5xx; không đơn nào đổi trạng thái sai; mỗi trường hợp có log cảnh báo kèm `request_id`.

#### TC-S1-06-05 · Metric và header của callback
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gửi một callback hợp lệ, một callback trùng, một callback sai chữ ký.
- **Kết quả mong đợi:** `flashmart_payment_confirmation_seconds` có đúng 1 mẫu mới (chỉ ghi cho lần xử lý thật); `http_server_request_duration_seconds{route="/api/payments/callback"}` có cả ba request; mọi phản hồi có `Cache-Control: private, no-store`.

#### TC-S1-06-06 · Callback trùng từ đầu đến cuối bằng chaos
- **Điều kiện trước:** chế độ full; `payment_duplicate_rate=1` trên payment-mock.
- **Các bước:** mua một đơn bằng trình duyệt như TC-S1-09-01; tắt chaos sau khi xong.
- **Kết quả mong đợi:** đơn `paid` một lần, 1 email; `flashmart_payment_callbacks_total{result="duplicate"}` tăng ít nhất 1, đây là điều kiện của alert `PaymentCallbackDuplicates` (plan.md mục 6).

### S1-07 · worker: huỷ đơn hết hạn, email, xoá cache CDN, metric nghiệp vụ

AC trong plan: "Đơn không thanh toán tự huỷ sau 15 phút và trả lại tồn kho".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-07-01 | Đơn không thanh toán tự huỷ và trả tồn kho | integration | P1 | QA-2 | BA-2, DEV-3, DEV-4: Q-15 | | Pass (đợi 15 phút thật) |
| TC-S1-07-02 | Cấu hình mặc định là 15 phút | integration | P1 | QA-2 | — | | Pass |
| TC-S1-07-03 | Đợi 15 phút thật | manual | P2 | QA-3 | — | | Pass (không có trang trạng thái đơn: S1-09) |
| TC-S1-07-04 | Thanh toán và hết hạn xảy ra cùng lúc | integration | P1 | QA-2 | BA-2: Q-15, Q-17 | | Pass (integration) |
| TC-S1-07-05 | Job hết hạn chạy lặp, hoặc gặp đơn đã thanh toán | integration | P1 | QA-2 | — | | Pass (integration) |
| TC-S1-07-06 | Email xác nhận | integration | P1 | QA-2 | BA-2: Q-19 | | Pass |
| TC-S1-07-07 | Job xoá cache khi đổi giá | integration | P2 | QA-2 | BA-2: Q-20 | | Fail: BUG-003 (S3); đổi giá và revalidate của web chưa kiểm được (S1-08, S1-09) |
| TC-S1-07-08 | Job metric nghiệp vụ | integration | P2 | QA-2 | BA-2: Q-21 | | Gauge nghiệp vụ: Pass; `flashmart_queue_oldest_waiting_seconds`: Fail, BUG-002 (S2) |
| TC-S1-07-09 | Gửi email lỗi | integration | P3 | QA-2 | BA-2: Q-20 | | Pass (integration) |
| TC-S1-07-10 | Worker tắt máy an toàn khi đang xử lý job | e2e | P2 | QA-3 | DEV-4: Q-29 | | Chưa kiểm được: cần container Linux |

#### TC-S1-07-01 · Đơn không thanh toán tự huỷ và trả tồn kho
- **Điều kiện trước:** ĐK chung; api và worker chạy với thời gian sống của đơn rút ngắn cho test, ví dụ 3 giây (tên biến theo Q-15).
- **Các bước:**
  1. Ghi tồn kho N của sản phẩm X; đặt 3 cái X.
  2. Không thanh toán.
  3. Hỏi trạng thái đơn mỗi 200 ms, tối đa thời gian sống cộng 10 giây.
- **Kết quả mong đợi:** đơn `expired`, `closed_at` có giá trị, `close_reason` theo đặc tả; tồn kho X trở về N; việc đổi trạng thái và cộng tồn kho nằm trong một transaction (architecture.md mục 5.4); `flashmart_orders_closed_total{reason="expired"}` tăng 1; log của worker có `request_id` của lần đặt hàng (lấy từ dữ liệu job).

#### TC-S1-07-02 · Cấu hình mặc định là 15 phút
- **Điều kiện trước:** ĐK chung; api với cấu hình mặc định.
- **Các bước:** đặt một đơn; đọc `created_at`, `expires_at`; đọc job `order-expiry` trong Redis (BullMQ lưu `delay` và `timestamp` của job).
- **Kết quả mong đợi:** `expires_at − created_at` = 900 giây (±1); job có delay 900000 ms (±1000), tức là chạy đúng lúc `expires_at`.

#### TC-S1-07-03 · Đợi 15 phút thật
- **Điều kiện trước:** chế độ full, cấu hình mặc định.
- **Các bước:** đặt một đơn qua web, không thanh toán, ghi giờ; kiểm lại sau 15 phút 30 giây.
- **Kết quả mong đợi:** đơn `expired`, tồn kho đã trả; trang trạng thái đơn hiển thị đơn đã hết hạn.

#### TC-S1-07-04 · Thanh toán và hết hạn xảy ra cùng lúc
- **Điều kiện trước:** như TC-S1-07-01.
- **Các bước:** lặp 20 lần: tạo đơn, gửi callback thành công đúng lúc job hết hạn chạy (canh theo `expires_at`, hoặc gọi song song hàm xử lý hết hạn và callback).
- **Kết quả mong đợi:** mỗi đơn kết thúc ở đúng một trạng thái: `paid` (tồn kho không được trả) hoặc `expired` (tồn kho được trả đúng một lần); không đơn nào vừa `paid` vừa được trả tồn kho; tổng tồn kho khớp `initial` trừ số đã bán.

#### TC-S1-07-05 · Job hết hạn chạy lặp, hoặc gặp đơn đã thanh toán
- **Điều kiện trước:** ĐK chung.
- **Các bước:** (1) chạy job `order-expiry` cho một đơn đã `paid`; (2) chạy job `order-expiry` hai lần cho một đơn `pending_payment` (giả lập BullMQ chạy lại job).
- **Kết quả mong đợi:** (1) không có thay đổi; (2) tồn kho chỉ được cộng một lần, lần chạy thứ hai không đổi gì.

#### TC-S1-07-06 · Email xác nhận
- **Điều kiện trước:** ĐK chung; worker chạy với Redis DB của test.
- **Các bước:** thanh toán một đơn bằng callback hợp lệ; tìm email bằng `GET http://127.0.0.1:8025/api/v1/search?query=<điều kiện của lượt chạy>`.
- **Kết quả mong đợi:** đúng 1 email, có mã đơn (nội dung theo đặc tả); người nhận là địa chỉ giả theo Q-19; log của worker có `request_id`.

#### TC-S1-07-07 · Job xoá cache khi đổi giá
- **Điều kiện trước:** chế độ local (CloudFront chỉ ghi log); web chạy bản build production.
- **Các bước:** admin đổi giá sản phẩm X (như TC-S1-08-03); đọc log của job `cdn-invalidation`; gọi `{BASE_URL}/products/X`.
- **Kết quả mong đợi:** job gọi endpoint revalidate của web cho tag `product:{id}` trước, rồi mới ghi log invalidation CloudFront cho `/products/{id}`, `/api/public/products/{id}`, `/`, `/api/public/products` (architecture.md mục 5.5); thứ tự thấy được qua thời gian trong log; sau job, trang sản phẩm hiển thị giá mới, header `x-nextjs-cache` cho thấy trang đã được tạo lại (`MISS` hoặc `REVALIDATED`, không phải bản cũ).

#### TC-S1-07-08 · Job metric nghiệp vụ
- **Điều kiện trước:** ĐK chung; worker chạy.
- **Các bước:** tạo vài đơn; chờ một chu kỳ của job (Q-21); đọc `/metrics` của worker (9403).
- **Kết quả mong đợi:** `flashmart_inventory_available_units{sku}` khớp database; `flashmart_inventory_oversold_units{sku}` bằng 0 (và lớn hơn 0 khi chạy ca âm TC-S1-04-02); `flashmart_orders_pending_stuck` bằng 0 khi không có đơn chờ quá 20 phút; có `flashmart_queue_jobs{queue,state}` và `flashmart_queue_oldest_waiting_seconds{queue}` cho mọi queue.

#### TC-S1-07-09 · Gửi email lỗi
- **Điều kiện trước:** một instance worker riêng với SMTP trỏ tới cổng không có Mailpit. Không dừng Mailpit dùng chung.
- **Các bước:** thanh toán một đơn.
- **Kết quả mong đợi:** job email chạy lại theo Q-20 rồi thất bại; worker không crash; `flashmart_queue_job_duration_seconds{status="failed"}` tăng; log `level=error` có `request_id`; đơn vẫn `paid`.

#### TC-S1-07-10 · Worker tắt máy an toàn khi đang xử lý job
- **Điều kiện trước:** chế độ full (container Linux); có một job đang chạy lâu (cách tạo theo Q-29).
- **Các bước:** chạy `docker compose stop worker` khi job đang chạy; đo thời gian lệnh; đọc mã thoát bằng `docker inspect --format "{{.State.ExitCode}}" <container worker>`; đọc log; `docker compose up -d worker`.
- **Kết quả mong đợi:** job đang chạy hoàn tất, hoặc được trả lại hàng đợi và chạy lại khi worker lên, không bị mất; worker thoát mã 0 trước 30 giây; log có `shutdown.started`, `shutdown.completed`.

### S1-08 · api: admin, flash sale, rate limit đặt hàng

AC trong plan: "Đổi giá tạo job xoá cache; vượt rate limit trả 429".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-08-01 | Đăng nhập admin và kiểm JWT | integration | P1 | QA-2 | BA-1: Q-11 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-02 | Giới hạn đăng nhập admin sai | integration | P2 | QA-2 | BA-1: Q-11 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-03 | Đổi giá tạo job xoá cache | integration | P1 | QA-2 | — | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-04 | Đổi tồn kho | integration | P1 | QA-2 | BA-1: Q-12 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-05 | Tạo flash sale | integration | P2 | QA-2 | BA-1: Q-10 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-06 | Vượt rate limit theo `customer_ref` trả 429 | integration | P1 | QA-2 | BA-1: Q-05 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-07 | Giới hạn theo IP và header IP giả | integration | P1 | QA-2 | BA-1: Q-05 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-08 | Rate limiter khi Redis lỗi | integration | P2 | QA-2 | BA-1: Q-06 | | Chưa chạy: S1-08 chưa gộp |
| TC-S1-08-09 | Route admin cần xác thực và không cache | integration, contract | P1 | QA-2 | — | | Chưa chạy: S1-08 chưa gộp |

#### TC-S1-08-01 · Đăng nhập admin và kiểm JWT
- **Điều kiện trước:** ĐK chung; tài khoản admin của seed, mật khẩu trong `.env` của người chạy test.
- **Các bước:**
  1. Đăng nhập đúng.
  2. Đăng nhập sai mật khẩu; đăng nhập bằng username không tồn tại.
  3. Gọi `PATCH /api/admin/products/:id` với: token hợp lệ; không có token; token hết hạn; token ký bằng secret khác; token `alg: none`; token bị sửa payload.
- **Kết quả mong đợi:** (1) 200, JWT có `exp` ngắn theo đặc tả; (2) 401 với cùng một thông báo cho cả hai trường hợp, không lộ username có tồn tại hay không; (3) chỉ token hợp lệ được chấp nhận, còn lại 401; header `Authorization` và mật khẩu không xuất hiện trong log.

#### TC-S1-08-02 · Giới hạn đăng nhập admin sai
- **Điều kiện trước:** ĐK chung; ngưỡng và cửa sổ theo Q-11.
- **Các bước:** đăng nhập sai liên tục vượt ngưỡng; đăng nhập đúng khi vẫn trong cửa sổ; chờ hết cửa sổ rồi đăng nhập đúng.
- **Kết quả mong đợi:** vượt ngưỡng thì 429 (kể cả khi mật khẩu đúng, nếu đặc tả quy định); hết cửa sổ thì đăng nhập được; có metric đếm đăng nhập sai để alert `AdminLoginFailuresHigh` (S4-13) dùng. architecture.md mục 7.2 chưa có metric này (Q-11).

#### TC-S1-08-03 · Đổi giá tạo job xoá cache
- **Điều kiện trước:** ĐK chung; đã gọi `GET /api/public/products/:id` để key `product:{id}` có trong Redis.
- **Các bước:** gửi `PATCH /api/admin/products/:id` đổi `price_vnd`, kèm `x-request-id` biết trước; kiểm database, Redis, hàng đợi; gọi lại `GET /api/public/products/:id`.
- **Kết quả mong đợi:** 200 theo schema, `Cache-Control: private, no-store`; `products.price_vnd` và `updated_at` đã đổi; key `product:{id}` bị xoá; có đúng 1 job `cdn-invalidation` cho sản phẩm đó, dữ liệu job có `request_id`; lần gọi sau là cache miss và trả giá mới; có sự kiện audit (TC-S1-14-01).

#### TC-S1-08-04 · Đổi tồn kho
- **Điều kiện trước:** ĐK chung; sản phẩm X đang có một đơn `pending_payment`.
- **Các bước:** đổi tồn kho X qua admin; gửi thêm các giá trị sai: số âm, số thập phân, chuỗi.
- **Kết quả mong đợi:** `inventory` đổi theo Q-12 (đổi `available`, `initial` hay cả hai) và không âm; key Redis bị xoá và có job `cdn-invalidation` (architecture.md mục 6: invalidation khi đổi giá hoặc tồn kho); có sự kiện audit với giá trị cũ và mới; giá trị sai bị 400, database không đổi.

#### TC-S1-08-05 · Tạo flash sale
- **Điều kiện trước:** ĐK chung.
- **Các bước:** tạo một flash sale hợp lệ; rồi gửi các ca sai: `starts_at` không trước `ends_at`; giá sale không dương hoặc không thấp hơn giá thường; `per_order_limit` nhỏ hơn 1; sản phẩm không tồn tại; trùng thời gian với một sale khác của cùng sản phẩm.
- **Kết quả mong đợi:** ca hợp lệ: 201, dòng `flash_sales` đúng, sự kiện `admin.flash_sale.created`; các ca sai: 400 theo đặc tả, database không đổi.

#### TC-S1-08-06 · Vượt rate limit theo `customer_ref` trả 429
- **Điều kiện trước:** ĐK chung; ngưỡng `N` request mỗi cửa sổ `W` theo Q-05.
- **Các bước:**
  1. Với cùng một `customer_ref`, gửi `N` request hợp lệ trong một cửa sổ.
  2. Gửi request thứ `N+1`.
  3. Gửi 1 request với `customer_ref` khác.
  4. Chờ hết cửa sổ, gửi lại với `customer_ref` ban đầu.
- **Kết quả mong đợi:** (1) không có 429; (2) 429, body và `Retry-After` theo đặc tả, `Cache-Control: private, no-store`; không tạo đơn, không trừ tồn kho, không gọi payment-mock; `flashmart_checkout_rejected_total{reason="rate_limited"}` tăng 1; `http_server_request_duration_seconds` ghi `status_code="429"` (4xx, không tính lỗi SLO); key `ratelimit:orders:{customer_ref}` có TTL không quá `W`; (3) không bị ảnh hưởng; (4) được chấp nhận.

#### TC-S1-08-07 · Giới hạn theo IP và header IP giả
- **Điều kiện trước:** ĐK chung; ngưỡng theo IP và danh sách proxy tin cậy theo Q-05.
- **Các bước:**
  1. Gọi thẳng api từ một máy, mỗi request một `customer_ref` khác nhau, vượt ngưỡng theo IP.
  2. Lặp bước 1, mỗi request thêm một `X-Forwarded-For` ngẫu nhiên.
  3. Gọi qua Caddy (`BASE_URL`); đọc key `ratelimit:orders-ip:{ip}` trong Redis và log của api.
- **Kết quả mong đợi:** (1) 429 khi vượt ngưỡng IP, dù mỗi `customer_ref` chưa vượt ngưỡng riêng; có key `ratelimit:orders-ip:{ip}`; (2) header giả bị bỏ qua vì request không đến từ Caddy: vẫn tính theo địa chỉ kết nối, vẫn 429 sau ngưỡng; (3) IP được lấy từ `X-Forwarded-For` do Caddy đặt, chỉ khi request đến từ Caddy (architecture.md mục 5.2).

#### TC-S1-08-08 · Rate limiter khi Redis lỗi
- **Điều kiện trước:** một instance api riêng không kết nối được Redis, hoặc bật chaos `redis_quota_after=0`.
- **Các bước:** đặt hàng.
- **Kết quả mong đợi:** theo lựa chọn ở Q-06: fail-open (cho qua, có log cảnh báo và metric) hoặc fail-closed (503, `no-store`); không treo; không có 500 không kiểm soát.

#### TC-S1-08-09 · Route admin cần xác thực và không cache
- **Điều kiện trước:** ĐK chung.
- **Các bước:** gọi mọi route `/api/admin/*` có trong spec, không có token rồi có token hợp lệ.
- **Kết quả mong đợi:** không có token thì 401 (trừ route đăng nhập); mọi phản hồi có `Cache-Control: private, no-store`; mật khẩu gửi tới route đăng nhập không xuất hiện trong log.

### S1-09 · web: trang chủ, sản phẩm, checkout, trạng thái đơn, admin

AC trong plan: "Mua được một đơn bằng trình duyệt".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-09-01 | Mua một đơn bằng trình duyệt | e2e | P1 | QA-3 | BA-1: Q-04, Q-24 | | Chưa chạy: S1-09 chưa có |
| TC-S1-09-02 | Trang chủ và trang sản phẩm | e2e | P2 | QA-3 | BA-1: Q-24 | | Chưa chạy: S1-09 chưa có |
| TC-S1-09-03 | Hết hàng trên giao diện | e2e | P2 | QA-3 | BA-1: Q-24 | | Chưa chạy: S1-09 chưa có |
| TC-S1-09-04 | Thanh toán thất bại trên giao diện | e2e | P3 | QA-3 | BA-2: Q-18 | | Chưa chạy: S1-09 chưa có |
| TC-S1-09-05 | Trang lỗi hiển thị `request_id` | e2e | P2 | QA-3 | BA-1: Q-24 | | Chưa chạy: S1-09 chưa có |
| TC-S1-09-06 | Admin tối thiểu | e2e | P2 | QA-3 | BA-1: Q-24 | | Chưa chạy: S1-09 chưa có |
| TC-S1-09-07 | SSR chuyển tiếp `x-request-id` sang api | integration | P2 | QA-3 | — | | Chưa chạy: S1-09 chưa có |

#### TC-S1-09-01 · Mua một đơn bằng trình duyệt
- **Điều kiện trước:** chế độ full (hoặc dev với web chạy bản build production); `BASE_URL` đã qua bước kiểm "đúng app"; Chromium của Playwright 1.66.0; chaos tắt.
- **Các bước:**
  1. Mở `/`.
  2. Chọn một sản phẩm thường, mở `/products/:id`.
  3. Bấm mua, tới `/checkout`, nhập thông tin theo đặc tả (dùng `customer_ref` của lượt chạy), xác nhận.
  4. Ở trang thanh toán `/pay/...`, chọn thanh toán thành công.
  5. Quay về trang trạng thái đơn `/orders/:id`.
- **Kết quả mong đợi:** không trang nào có lỗi console; trạng thái đơn chuyển từ chờ thanh toán sang đã thanh toán trong 2 phút (SLO xác nhận thanh toán, plan.md mục 7); tồn kho trong database giảm; có 1 email trong Mailpit; chạy 3 lần liên tiếp đều pass, không cần retry.

#### TC-S1-09-02 · Trang chủ và trang sản phẩm
- **Điều kiện trước:** như TC-S1-09-01.
- **Các bước:** mở `/`, đếm sản phẩm hiển thị; mở trang một sản phẩm thường và trang sản phẩm flash sale.
- **Kết quả mong đợi:** hiển thị theo đặc tả (tên, giá định dạng VND, ảnh, tồn kho); sản phẩm flash sale có giá sale và thời điểm kết thúc; không ảnh nào lỗi 404.

#### TC-S1-09-03 · Hết hàng trên giao diện
- **Điều kiện trước:** như TC-S1-09-01; một sản phẩm có `available = 0` trong database.
- **Các bước:** cố mua sản phẩm đó.
- **Kết quả mong đợi:** thông báo hết hàng dễ hiểu (api trả 409); không có trang lỗi trắng; không có đơn được tạo.

#### TC-S1-09-04 · Thanh toán thất bại trên giao diện
- **Điều kiện trước:** như TC-S1-09-01.
- **Các bước:** như TC-S1-09-01 nhưng chọn thất bại ở trang thanh toán.
- **Kết quả mong đợi:** trang trạng thái hiển thị thanh toán thất bại theo đặc tả.

#### TC-S1-09-05 · Trang lỗi hiển thị `request_id`
- **Điều kiện trước:** chế độ full.
- **Các bước:** dừng api (`docker compose stop api`); mở một trang chưa được cache cần gọi api (ví dụ trang trạng thái một đơn); đọc mã trên trang lỗi; tìm mã đó trong log của web và Caddy; bật lại api (`docker compose up -d api`).
- **Kết quả mong đợi:** trang lỗi hiển thị `request_id` (architecture.md mục 7.4); mã đó có trong log; phản hồi lỗi có `no-store`.

#### TC-S1-09-06 · Admin tối thiểu
- **Điều kiện trước:** như TC-S1-09-01; tài khoản admin.
- **Các bước:** đăng nhập trang admin bằng mật khẩu sai, rồi đúng; đổi giá sản phẩm X; mở `/products/X` sau khi job `cdn-invalidation` chạy xong.
- **Kết quả mong đợi:** mật khẩu sai có thông báo lỗi; đổi giá thành công; trang sản phẩm hiển thị giá mới trong thời gian đặc tả quy định, không phải đợi hết `revalidate = 600`; trang admin có `private, no-store`.

#### TC-S1-09-07 · SSR chuyển tiếp `x-request-id` sang api
- **Điều kiện trước:** như TC-S1-09-01; trang sản phẩm X chưa có trong cache của Next.js.
- **Các bước:** gọi `GET {BASE_URL}/products/X`, đọc `x-request-id` trong phản hồi; tìm id đó trong log của web và api.
- **Kết quả mong đợi:** log của api cho `GET /api/public/products/:id` có cùng `request_id` với log của web cho request trang (architecture.md mục 7.4).

### S1-10 · Caddy làm cổng vào

AC trong plan: "Trình duyệt chỉ gọi một origin, không cần CORS".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-10-01 | Trình duyệt chỉ gọi một origin, không cần CORS | e2e | P1 | QA-3 | TL, DEV-5: Q-25 | | Chưa kiểm được: cần web (S1-09) và Playwright |
| TC-S1-10-02 | Định tuyến theo path | integration | P1 | QA-3 | — | | Pass |
| TC-S1-10-03 | Caddy sinh `x-request-id` | integration | P1 | QA-3 | BA-1: Q-14 | | Fail: BUG-001 (S3) |
| TC-S1-10-04 | `Cache-Control` theo bảng cache, gọi qua Caddy | integration | P1 | QA-3 | BA-1, TL: Q-09 | | Pass cho api và `/pay/*`; dòng của web chờ S1-09 |
| TC-S1-10-05 | Health, metrics, chaos chỉ ở cổng nội bộ 94xx | integration | P1 | QA-3 | — | | Pass |
| TC-S1-10-06 | API quản trị của Caddy đóng; metrics ở 9180 | integration | P2 | QA-3 | — | | Pass |

#### TC-S1-10-01 · Trình duyệt chỉ gọi một origin, không cần CORS
- **Điều kiện trước:** như TC-S1-09-01.
- **Các bước:** chạy luồng của TC-S1-09-01 với `page.on('request')` ghi mọi request (trang, fetch, ảnh, script), kể cả trang thanh toán và các lần chuyển hướng.
- **Kết quả mong đợi:** mọi request cùng origin với `BASE_URL`; không có request tới cổng 3000, 4000, 4002; không có request `OPTIONS` (preflight); không phản hồi nào cần `Access-Control-Allow-Origin`; `pay_url` là đường dẫn tương đối hoặc cùng origin, đúng cả khi `BASE_URL` không dùng cổng 8080.

#### TC-S1-10-02 · Định tuyến theo path
- **Điều kiện trước:** chế độ full hoặc dev có Caddy.
- **Các bước:** gọi qua `BASE_URL`: `/api/public/products`, `/pay/<id phiên>`, `/`, `/products/<id>`, `/khong-ton-tai`, `/api/khong-ton-tai`.
- **Kết quả mong đợi:** `/api/*` do api trả (JSON, có log trong api); `/pay/*` do payment-mock trả; còn lại do web trả (HTML); `/khong-ton-tai` là 404 của web; `/api/khong-ton-tai` là 404 của api với `route="unmatched"`.

#### TC-S1-10-03 · Caddy sinh `x-request-id`
- **Điều kiện trước:** như TC-S1-10-02.
- **Các bước:** gửi qua `BASE_URL` (1) request không có `x-request-id`; (2) request có UUID hợp lệ; (3) request có giá trị không an toàn (xuống dòng, 200 ký tự).
- **Kết quả mong đợi:** (1) phản hồi có UUID mới, cùng id đó trong log của api hoặc web; (2) giữ nguyên hoặc thay mới theo Q-14; (3) bị thay bằng id mới (ở Caddy, hoặc ở `requestIdFrom` của telemetry).

#### TC-S1-10-04 · `Cache-Control` theo bảng cache, gọi qua Caddy
- **Điều kiện trước:** web chạy bản build production (`next build` rồi `next start`, hoặc chế độ full); dữ liệu seed.
- **Các bước:** với mỗi dòng của bảng dưới, gửi request qua `BASE_URL`, đọc `Cache-Control` và `Set-Cookie`, so từng directive.

  | Path | Mong đợi (architecture.md mục 6) |
  |---|---|
  | `/` | `public, s-maxage=30, stale-while-revalidate=60` |
  | `/products/:id` | `public, s-maxage=600, stale-while-revalidate=60` |
  | `/api/public/products` | `public, s-maxage=30` |
  | `/api/public/products/:id` | `public, s-maxage=600` |
  | `/_next/static/<file>` (lấy đường dẫn từ HTML trang chủ) | `public, max-age=31536000, immutable` |
  | `/checkout`, `/orders/:id`, `/admin`, `/pay/:id`, `POST /api/orders`, `GET /api/orders/:id`, `/api/admin/*`, `POST /api/payments/callback` | `private, no-store` |
  | 5xx của api và web (cách gây ở TC-S1-03-05, TC-S1-09-05), và 502, 504 do Caddy sinh khi upstream dừng | `no-store` |

- **Kết quả mong đợi:** header khớp từng dòng; các route public không có `Set-Cookie`. Với trang ISR, Next.js tự sinh header: `stale-while-revalidate` bằng `expireTime` trừ `revalidate` (`expireTime` mặc định 1 năm) và có thể không có `public`. Lệch bảng thì ghi bug S2 cho DEV-5, hoặc TL cập nhật architecture.md mục 6 nếu chấp nhận giá trị thực tế (Q-09). Caddy phải tự gắn `no-store` cho lỗi do chính nó sinh.

#### TC-S1-10-05 · Health, metrics, chaos chỉ ở cổng nội bộ 94xx
- **Điều kiện trước:** mọi service chạy; `CHAOS_ENABLED=true`; có `CHAOS_TOKEN`.
- **Các bước:**
  1. Qua `BASE_URL`: `GET /healthz`, `/readyz`, `/metrics`, `/internal/chaos`, `/api/healthz`, `/api/readyz`, `/api/metrics`, `/api/internal/chaos`, `/pay/healthz`, `/pay/metrics`, `/pay/internal/chaos`; thêm `PUT /api/internal/chaos` với Bearer token đúng.
  2. Trên cổng app: `http://127.0.0.1:3000`, `:4000`, `:4002` với `/healthz`, `/readyz`, `/metrics`, `/internal/chaos`.
  3. Trên cổng nội bộ 9401–9404: `/healthz`, `/readyz`, `/metrics`; `/internal/chaos` không có token, rồi có token.
- **Kết quả mong đợi:** (1), (2) đều 404 (không phải 200, 401 hay 503), body không chứa định dạng metrics (`# HELP`) hay JSON của health; không fault nào bị đổi; (3) `/healthz`, `/readyz`, `/metrics` trả 200; chaos trả 401 khi thiếu token, 200 khi có token. Ở chế độ full, cổng 94xx chỉ publish trên `127.0.0.1` (TC-S1-11-07).

#### TC-S1-10-06 · API quản trị của Caddy đóng; metrics ở 9180
- **Điều kiện trước:** Caddy chạy.
- **Các bước:** từ máy host gọi `http://127.0.0.1:2019/config/` (cổng mặc định của API quản trị Caddy); gọi `http://127.0.0.1:9180/metrics`; gọi `{BASE_URL}/metrics`.
- **Kết quả mong đợi:** cổng 2019 không kết nối được từ host (ADR 0005: API quản trị không ra ngoài container); 9180 trả metrics của Caddy; `{BASE_URL}/metrics` là 404 của web.

### S1-11 · Dockerfile multi-stage cho mọi service

AC trong plan: "`docker compose --profile app up --build` chạy đủ".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-11-01 | Toàn bộ app chạy bằng Compose | e2e | P1 | QA-3 | TL, DEV-5: Q-25 | | Chưa kiểm được: không có Docker; web chưa có Dockerfile |
| TC-S1-11-02 | Container không chạy bằng root | integration | P1 | QA-3 | — | | Pass (đọc Dockerfile); chưa chạy container |
| TC-S1-11-03 | Image có HEALTHCHECK dùng cổng nội bộ | integration | P2 | QA-3 | — | | Pass (đọc Dockerfile); chưa chạy container |
| TC-S1-11-04 | Không có secret trong image | integration | P1 | QA-3 | — | | Pass (đọc `.dockerignore`); chưa build |
| TC-S1-11-05 | Tắt máy an toàn trong container: request đang chạy không bị rơi | e2e | P1 | QA-3 | — | | Chưa kiểm được: cần Docker |
| TC-S1-11-06 | Phiên bản build vào image | integration | P2 | QA-3 | — | | Pass (đọc Dockerfile, `check:images`) |
| TC-S1-11-07 | Cổng chỉ bind `127.0.0.1`; có giới hạn tài nguyên | integration | P2 | QA-3 | — | | Pass (đọc `compose.yaml`) |

#### TC-S1-11-01 · Toàn bộ app chạy bằng Compose
- **Điều kiện trước:** cổng Caddy không trùng Splitly (test-strategy.md mục 5.3); PostgreSQL, Redis, Mailpit `healthy`; chế độ dev đã tắt.
- **Các bước:** `docker compose -f deploy/compose/compose.yaml --env-file .env --profile app up --build -d --wait`; rồi `docker compose -f deploy/compose/compose.yaml --env-file .env --profile app ps`.
- **Kết quả mong đợi:** exit 0; web, api, worker, payment-mock, caddy đều `healthy` (đề xuất trong vòng 5 phút sau khi build xong); bước kiểm "đúng app" pass; không container nào khởi động lại (`RestartCount` bằng 0).

#### TC-S1-11-02 · Container không chạy bằng root
- **Điều kiện trước:** như TC-S1-11-01.
- **Các bước:** với mỗi service app: `docker compose ... exec <service> id -u`; `docker inspect --format "{{.Config.User}}" <image>`.
- **Kết quả mong đợi:** `id -u` khác 0; `Config.User` không rỗng, không phải `root` hay `0`.

#### TC-S1-11-03 · Image có HEALTHCHECK dùng cổng nội bộ
- **Điều kiện trước:** như TC-S1-11-01.
- **Các bước:** `docker inspect --format "{{json .Config.Healthcheck}}" <image>`; đọc `docker compose ... config`.
- **Kết quả mong đợi:** mỗi service có healthcheck gọi `/healthz` hoặc `/readyz` trên cổng 94xx của nó, không gọi cổng app; lệnh của healthcheck có trong image (image alpine không có `curl`; dùng `wget` của busybox hoặc một script `node`).

#### TC-S1-11-04 · Không có secret trong image
- **Điều kiện trước:** đã build image.
- **Các bước:** `docker history --no-trunc <image>`; `docker run --rm --entrypoint sh <image> -c "find / -name '.env*' -not -path '/proc/*' 2>/dev/null"`; đọc `.dockerignore`.
- **Kết quả mong đợi:** không có `.env`, `.git`, khoá hay token trong layer hoặc trong biến `ENV`; `.dockerignore` loại `.env*`, `.git`, `node_modules`, `.worktrees` (thư mục chính của repo chứa các worktree, và mỗi worktree có thể có `.env` riêng); secret chỉ vào container lúc chạy qua biến môi trường.

#### TC-S1-11-05 · Tắt máy an toàn trong container: request đang chạy không bị rơi
- **Điều kiện trước:** chế độ full; `CHAOS_ENABLED=true` cho payment-mock; Node là tiến trình chính của container (`CMD` dạng exec, không bọc bằng `npm start` hay `sh -c`, vì khi đó SIGTERM có thể không tới được Node).
- **Các bước:**
  1. Bật `payment_latency_ms=5000` trên payment-mock (cổng 9404).
  2. Gửi `POST /api/orders` qua `BASE_URL`; request mất khoảng 5 giây vì api chờ tạo phiên thanh toán.
  3. Sau 1 giây, chạy `docker compose ... stop api` (Docker gửi SIGTERM, đợi `stop_grace_period: 30s` rồi mới SIGKILL); đo thời gian lệnh.
  4. Trong lúc api đang dừng: gọi `/readyz` trên 9402; gửi thêm một request mới qua `BASE_URL`.
  5. Đọc mã thoát `docker inspect --format "{{.State.ExitCode}}" <container api>`; đọc log của api.
  6. Lặp lại cho payment-mock (với một `POST /sessions` đang chạy).
  7. Tắt chaos; `docker compose ... up -d api payment-mock`.
- **Kết quả mong đợi:** request ở bước 2 hoàn tất với 201, không bị 502 hay mất kết nối; `/readyz` trả 503 trong lúc drain; request mới không được nhận (kết nối bị từ chối, qua Caddy là 502), không có request nào bị xử lý dở; lệnh stop xong ngay sau khi request còn lại kết thúc, dưới 30 giây; mã thoát 0 (không phải 137, tức bị SIGKILL); log có `shutdown.started` và `shutdown.completed` với `exit_code: 0`.

#### TC-S1-11-06 · Phiên bản build vào image
- **Điều kiện trước:** build với `VERSION=0.1.0-qa`, `GIT_SHA=<commit>`.
- **Các bước:** đọc `/metrics` trên cổng nội bộ của mỗi service; chạy `npm.cmd run check:images`.
- **Kết quả mong đợi:** `flashmart_build_info{version="0.1.0-qa",commit="<commit>"} 1` ở mọi service (architecture.md mục 7.7); mọi `FROM` trong Dockerfile ghim phiên bản (`node:26.15.0-alpine`, `caddy:2.11.9-alpine`), `check:images` báo 0 lỗi.

#### TC-S1-11-07 · Cổng chỉ bind `127.0.0.1`; có giới hạn tài nguyên
- **Điều kiện trước:** như TC-S1-11-01.
- **Các bước:** đọc `docker compose ... config`; chạy `docker ps --format "{{.Names}} {{.Ports}}"`.
- **Kết quả mong đợi:** mọi cổng publish của FlashMart có host IP `127.0.0.1` (architecture.md mục 3.4); cổng 94xx không publish ra ngoài `127.0.0.1`; mọi service app có giới hạn RAM và CPU (architecture.md mục 12); có `stop_grace_period: 30s` (architecture.md mục 7.6).

### S1-12 · k6: `smoke`, `baseline`, `flash-sale`

AC trong plan: "Smoke pass trên local".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-12-01 | Smoke pass trên local | e2e | P1 | QA-3 | BA-2: Q-22 | | Pass (`WEB_PAGES=false`) |
| TC-S1-12-02 | Ca âm của smoke | e2e | P1 | QA-3 | — | | Pass |
| TC-S1-12-03 | Baseline | e2e | P2 | QA-3 | BA-1: Q-02, Q-05 | | Chưa chạy |
| TC-S1-12-04 | Flash-sale và bất biến tồn kho sau tải | e2e | P2 | QA-3 | — | | Chưa chạy |
| TC-S1-12-05 | Kịch bản k6 đúng quy ước | manual | P2 | QA-3 | — | | Pass |

#### TC-S1-12-01 · Smoke pass trên local
- **Điều kiện trước:** chế độ full; `BASE_URL` qua bước kiểm "đúng app"; dữ liệu seed; chaos tắt.
- **Các bước:** chạy kịch bản `smoke` bằng `grafana/k6:2.4.0`, đích `http://host.docker.internal:<cổng Caddy>` (đề xuất chạy qua service `k6` trong `deploy/compose/tools.yaml`; khi chưa có Docker dùng binary k6 2.4.0, test-strategy.md mục 3).
- **Kết quả mong đợi:** 1 VU trong 1 phút; mọi bước (trang chủ, sản phẩm, đặt hàng, thanh toán, kiểm đơn đã thanh toán) có check pass; `http_req_failed` bằng 0; `checks` đạt 100%; k6 thoát mã 0.

#### TC-S1-12-02 · Ca âm của smoke
- **Điều kiện trước:** như TC-S1-12-01.
- **Các bước:** (1) `docker compose ... stop api`, chạy smoke, rồi `docker compose ... up -d api`; (2) bật `payment_error_rate=1` trên payment-mock, chạy smoke, tắt chaos.
- **Kết quả mong đợi:** cả hai lần k6 thoát mã khác 0 (99 khi ngưỡng bị vượt); báo cáo của k6 chỉ ra bước fail.

#### TC-S1-12-03 · Baseline
- **Điều kiện trước:** như TC-S1-12-01.
- **Các bước:** chạy `baseline` ít nhất 5 phút.
- **Kết quả mong đợi:** khoảng 5 request/giây theo tỉ lệ 80% xem hàng, 15% đặt hàng, 5% thanh toán; p95 xem hàng dưới 250 ms và lỗi dưới 1% (ở local chỉ ghi nhận); không có 429 (có 429 nghĩa là ngưỡng rate limit không hợp với k6, Q-05); tồn kho sản phẩm thường không về 0 (Q-02).

#### TC-S1-12-04 · Flash-sale và bất biến tồn kho sau tải
- **Điều kiện trước:** như TC-S1-12-01; tồn kho flash sale bằng 100.
- **Các bước:** chạy `flash-sale`; sau đó truy vấn database.
- **Kết quả mong đợi:** k6 chạy hết kịch bản; `available` không âm; số đã bán (đơn `pending_payment` và `paid`) không quá 100; các lần bị từ chối là 409 hoặc 429. Số 5xx (nếu có) được ghi lại làm dữ liệu cho GD-1, không làm case fail.

#### TC-S1-12-05 · Kịch bản k6 đúng quy ước
- **Điều kiện trước:** PR có kịch bản k6.
- **Các bước:** review `loadtest/`.
- **Kết quả mong đợi:** image `grafana/k6:2.4.0`; `BASE_URL` đọc từ biến môi trường, không có `localhost:8080`; mỗi VU một `customer_ref` riêng, không chứa email hay số điện thoại; ngưỡng của từng kịch bản đúng architecture.md mục 11; smoke có ngưỡng `checks`; request có tag `tc` hoặc tên bước; `loadtest/results/` không bị commit (đã có trong `.gitignore`).

### S1-13 · Test tích hợp trong CI với PostgreSQL và Redis thật

AC trong plan: "CI pass".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-13-01 | Job integration xanh trong CI | manual | P1 | QA-3, TL | TL: Q-27 | | Fail (mô phỏng): BUG-005 (S2); CI chưa chạy được |
| TC-S1-13-02 | Ca âm: CI bắt được lỗi cố ý | manual | P1 | QA-3 | — | | Chưa kiểm được: cần CI |
| TC-S1-13-03 | Ổn định khi chạy lại và đổi thứ tự | integration | P2 | QA-2 | — | | Pass (2 lượt liên tiếp trên instance tester) |
| TC-S1-13-04 | Lint OpenAPI và kiểm hợp đồng trong CI | contract | P1 | QA-2 | BA-1, BA-2: Q-01 | | Một phần: lint OpenAPI pass ở máy này, chưa có trong CI |
| TC-S1-13-05 | Vệ sinh test trong CI | manual | P2 | QA-1 | — | | Pass (đọc `ci.yml`, actionlint) |

#### TC-S1-13-01 · Job integration xanh trong CI
- **Điều kiện trước:** `ci.yml` có job integration với service container `postgres:18.7-alpine` và `redis:8.8.6-alpine` (có healthcheck), biến môi trường của test. Nếu repo chưa lên GitHub (S0-01), chạy đúng các lệnh của job ở local với database test riêng.
- **Các bước:** mở PR hoặc push lên branch có workflow; xem job.
- **Kết quả mong đợi:** job chạy migrate, seed, `test:integration` và pass trong `timeout-minutes`; `npm run check:images` chấp nhận image của service container; khi fail có artifact junit.

#### TC-S1-13-02 · Ca âm: CI bắt được lỗi cố ý
- **Điều kiện trước:** như TC-S1-13-01.
- **Các bước:** trên một thay đổi tạm, không commit, bỏ điều kiện `AND available >= $qty` khỏi câu trừ kho; chạy `npm.cmd run test:integration` ở local; hoàn tác thay đổi. Khi PO cho phép push: mở draft PR chứa lỗi để thấy CI đỏ, rồi đóng PR, không merge.
- **Kết quả mong đợi:** TC-S1-04-01 fail ở local; job integration đỏ trên PR; check bắt buộc chặn merge.

#### TC-S1-13-03 · Ổn định khi chạy lại và đổi thứ tự
- **Điều kiện trước:** database test đã migrate và seed.
- **Các bước:** chạy suite integration 2 lần liên tiếp, không reset tay; chạy thêm 3 lần với `--test-randomize`, ghi seed được in ra.
- **Kết quả mong đợi:** mọi lần pass. Nếu một seed làm fail thì tái hiện được bằng `--test-random-seed=<seed>`; ghi bug cho test đó.

#### TC-S1-13-04 · Lint OpenAPI và kiểm hợp đồng trong CI
- **Điều kiện trước:** hai file OpenAPI đã merge.
- **Các bước:** chạy `redocly lint` cho hai file; chạy integration với helper kiểm hợp đồng bật; ca âm: sửa tạm để một phản hồi thiếu một trường bắt buộc, chạy lại.
- **Kết quả mong đợi:** lint 0 lỗi; mọi phản hồi trong test integration khớp spec; ca âm fail và chỉ rõ operation, trường bị thiếu.

#### TC-S1-13-05 · Vệ sinh test trong CI
- **Điều kiện trước:** workflow và script test đã có.
- **Các bước:** review workflow, script `test`, `test:integration`.
- **Kết quả mong đợi:** có `--test-forbid-only`; có timeout cho test và cho job; secret của test sinh ngẫu nhiên, không dùng secret thật, không in ra log; không image hay action nào dùng `latest`; gitleaks pass.

### S1-14 · Audit log cho thao tác admin

AC trong plan: "Tra được ai đổi giá lúc nào bằng một câu LogQL".

| ID | Tiêu đề | Loại | Priority | Phụ trách | Cần đặc tả / quyết định | AC liên quan | Trạng thái (21/12/2026) |
|---|---|---|---|---|---|---|---|
| TC-S1-14-01 | Đổi giá ghi một sự kiện `admin.product.updated` | integration | P1 | QA-2 | BA-1: Q-13 | | Chưa chạy: S1-14 chưa gộp |
| TC-S1-14-02 | Đổi tồn kho ghi sự kiện audit | integration | P1 | QA-2 | BA-1: Q-12, Q-13 | | Chưa chạy: S1-14 chưa gộp |
| TC-S1-14-03 | Tạo flash sale ghi `admin.flash_sale.created` | integration | P2 | QA-2 | BA-1: Q-13 | | Chưa chạy: S1-14 chưa gộp |
| TC-S1-14-04 | Thao tác bị từ chối không ghi audit; cập nhật không đổi giá trị | integration | P2 | QA-2 | BA-1: Q-13 | | Chưa chạy: S1-14 chưa gộp |
| TC-S1-14-05 | Tra ai đổi giá lúc nào bằng một câu LogQL | manual | P1 | QA-3 | TL: Q-28; BA-1: Q-13 | | Chưa chạy: S1-14 chưa gộp |

#### TC-S1-14-01 · Đổi giá ghi một sự kiện `admin.product.updated`
- **Điều kiện trước:** ĐK chung; admin đã đăng nhập; stdout của api được thu lại.
- **Các bước:** đổi giá sản phẩm X từ A sang B, kèm `x-request-id` biết trước; đọc log.
- **Kết quả mong đợi:** đúng một dòng có `event: "admin.product.updated"` (architecture.md mục 7.3) gồm người thực hiện, sản phẩm (id và `sku`), giá cũ A, giá mới B, `request_id`, `time`, mức `info`; không chứa JWT, mật khẩu, header `Authorization`; tên trường theo đặc tả.

#### TC-S1-14-02 · Đổi tồn kho ghi sự kiện audit
- **Điều kiện trước:** như TC-S1-14-01.
- **Các bước:** đổi tồn kho X; đổi cả giá và tồn kho trong một request (nếu API cho phép).
- **Kết quả mong đợi:** sự kiện có giá trị tồn kho cũ và mới (trường nào theo Q-12); request đổi cả hai có đủ cặp cũ, mới của cả hai trường, trong một sự kiện hoặc theo cách đặc tả quy định.

#### TC-S1-14-03 · Tạo flash sale ghi `admin.flash_sale.created`
- **Điều kiện trước:** như TC-S1-14-01.
- **Các bước:** tạo một flash sale hợp lệ.
- **Kết quả mong đợi:** một dòng `event: "admin.flash_sale.created"` có người thực hiện, sản phẩm, giá sale, `starts_at`, `ends_at`, `per_order_limit`, `request_id`.

#### TC-S1-14-04 · Thao tác bị từ chối không ghi audit; cập nhật không đổi giá trị
- **Điều kiện trước:** như TC-S1-14-01.
- **Các bước:** đổi giá không có token; đổi giá với giá trị sai (400); đổi giá thành đúng giá hiện tại.
- **Kết quả mong đợi:** hai thao tác bị từ chối không sinh `admin.product.updated` (có thể có sự kiện từ chối riêng nếu đặc tả yêu cầu); cập nhật không đổi giá trị xử lý theo Q-13.

#### TC-S1-14-05 · Tra ai đổi giá lúc nào bằng một câu LogQL
- **Điều kiện trước:** ở Sprint 1 chưa có Loki (S3-01, S3-02 mới dựng Loki và Alloy), nên làm phần tương đương trên log JSON ở stdout. Từ Sprint 3: Loki, Alloy chạy, log của api có label `service`.
- **Các bước:**
  1. Đổi giá sản phẩm X hai lần, từ hai phiên đăng nhập (hai admin nếu seed có).
  2. Sprint 1: lọc log bằng một lệnh PowerShell, ví dụ `Get-Content api.log | ConvertFrom-Json | Where-Object { $_.event -eq 'admin.product.updated' }`, rồi lọc theo sản phẩm X (tên trường theo đặc tả).
  3. Sprint 3: chạy một câu LogQL, ví dụ `{service="api"} | json | event="admin.product.updated" | product_sku="<sku>"` (tên trường theo đặc tả).
- **Kết quả mong đợi:** một câu truy vấn trả đủ hai lần đổi, mỗi dòng cho biết ai đổi, giá cũ, giá mới và thời điểm. AC của plan chỉ được đánh dấu đạt khi bước 3 chạy được (Q-28).

## 5. Câu hỏi chờ đặc tả hoặc quyết định

| Mã | Gửi | Câu hỏi | Test case bị ảnh hưởng |
|---|---|---|---|
| Q-01 | BA-1, BA-2 | Dùng OpenAPI phiên bản nào (3.0, 3.1)? Spec có khai báo header phản hồi (`Cache-Control`, `x-request-id`, `Retry-After`) để contract test kiểm được không? | TC-S1-03-01, TC-S1-03-02, TC-S1-05-01, TC-S1-13-04 |
| Q-02 | BA-1, DEV-2 | Seed: 50 sản phẩm đã gồm sản phẩm flash sale chưa? SKU của sản phẩm flash sale, `per_order_limit`? Cửa sổ sale tính theo lúc seed hay là ngày cố định? Tồn kho sản phẩm thường bao nhiêu (đủ cho k6 baseline nhiều giờ)? Chạy lại seed có đặt lại tồn kho không? | TC-S1-02-03, TC-S1-02-04, TC-S1-12-03 |
| Q-03 | BA-1 | `POST /api/orders`: một đơn có nhiều sản phẩm không? Khoảng hợp lệ của `quantity`? Mã trạng thái (400 hay 422) và mã lỗi máy đọc được cho từng trường hợp 400, 409, 429? | TC-S1-04-01, TC-S1-04-03 → TC-S1-04-06 |
| Q-04 | BA-1 | `customer_ref`: độ dài, ký tự cho phép? Trang checkout lấy giá trị này từ đâu (người dùng nhập hay web tự sinh)? | TC-S1-04-06, TC-S1-09-01 |
| Q-05 | BA-1 | Rate limit: ngưỡng và cửa sổ theo `customer_ref` và theo IP; cửa sổ cố định hay trượt; có `Retry-After` không. Proxy nào được tin khi đọc `X-Forwarded-For`, nhất là ở chế độ dev khi Caddy chạy trong Docker còn api chạy trên Windows? Ngưỡng theo IP có cho phép 200 request từ một máy (TC-S1-04-01) và k6 (mọi VU chung IP) không, hay cần cấu hình riêng cho test? | TC-S1-04-01, TC-S1-08-06, TC-S1-08-07, TC-S1-12-03 |
| Q-06 | BA-1 | Khi Redis lỗi: rate limiter fail-open hay fail-closed (plan.md mục 8.2 nêu là lựa chọn phải làm)? Xem sản phẩm đọc thẳng PostgreSQL hay trả 503? | TC-S1-03-06, TC-S1-08-08 |
| Q-07 | BA-1, BA-2 | Tạo phiên thanh toán lỗi hoặc quá 10 giây thì api trả gì cho trình duyệt? Đơn và tồn kho xử lý thế nào? | TC-S1-04-01, TC-S1-04-08 |
| Q-08 | BA-1 | Ai được xem `GET /api/orders/:id`: ai có UUID cũng xem được, hay phải khớp `customer_ref`? Trả những trường nào? | TC-S1-04-09 |
| Q-09 | BA-1, TL | `Cache-Control` cho 4xx ở route public (404, 400) là gì? Với trang ISR, chấp nhận header Next.js tự sinh (`stale-while-revalidate` theo `expireTime`, có thể thiếu `public`) hay web phải cấu hình cho khớp đúng bảng ở architecture.md mục 6? | TC-S1-03-04, TC-S1-10-04 |
| Q-10 | BA-1 | Flash sale: giá áp dụng khi nào; giới hạn mỗi đơn và mỗi khách; hành vi trước giờ mở, sau giờ đóng; có cho hai sale chồng thời gian không? | TC-S1-03-07, TC-S1-04-07, TC-S1-08-05 |
| Q-11 | BA-1 | Admin: endpoint đăng nhập, thời hạn JWT, thông báo lỗi; ngưỡng và cửa sổ khoá đăng nhập sai; tên metric đếm đăng nhập sai (architecture.md mục 7.2 chưa có, alert `AdminLoginFailuresHigh` cần)? | TC-S1-08-01, TC-S1-08-02 |
| Q-12 | BA-1 | Đổi tồn kho là đổi `available`, `initial` hay cả hai? Xử lý thế nào khi đang có đơn chờ thanh toán? | TC-S1-08-04, TC-S1-14-02 |
| Q-13 | BA-1 | Audit: tên các trường (người thực hiện, sản phẩm, giá trị cũ, mới)? Có ghi sự kiện khi cập nhật không đổi giá trị, hoặc khi thao tác bị từ chối không? | TC-S1-14-01 → TC-S1-14-05 |
| Q-14 | BA-1 | Caddy giữ `x-request-id` do client gửi (nếu hợp lệ) hay luôn sinh mới? | TC-S1-10-03 |
| Q-15 | BA-2, DEV-3, DEV-4 | Thời gian sống của đơn cấu hình bằng biến nào (mặc định 15 phút), để test không phải đợi 15 phút? | TC-S1-06-03, TC-S1-07-01, TC-S1-07-04 |
| Q-16 | BA-2 | Callback: các trường; định dạng `X-Signature` (hex hay base64, có tiền tố không); ký trên raw body; có timestamp chống replay không? Đặc tả có kèm test vector không? | TC-S1-05-03, TC-S1-05-04, TC-S1-06-01, TC-S1-06-02 |
| Q-17 | BA-2 | Callback bất thường: đơn đã `expired` hoặc `payment_failed`; đơn không tồn tại; số tiền lệch; cùng `provider_txn_id` nhưng khác nội dung. Mỗi trường hợp trả mã gì, lưu gì, có cần ghi nhận để hoàn tiền không? | TC-S1-06-03, TC-S1-06-04, TC-S1-07-04 |
| Q-18 | BA-2 | Thanh toán thất bại có trả tồn kho ngay không? architecture.md mục 5.4 chỉ nói trường hợp hết hạn. | TC-S1-05-05, TC-S1-09-04 |
| Q-19 | BA-2 | Email xác nhận gửi tới địa chỉ nào, khi `customer_ref` không có email (architecture.md mục 4)? Nội dung tối thiểu? | TC-S1-07-06 |
| Q-20 | BA-2 | Số lần chạy lại và backoff của job email và `cdn-invalidation`; payment-mock có gửi lại callback khi api lỗi không; tên endpoint revalidate nội bộ của web? | TC-S1-07-07, TC-S1-07-09 |
| Q-21 | BA-2 | Job metric nghiệp vụ chạy mỗi bao lâu? | TC-S1-07-08 |
| Q-22 | BA-2 | Schema của `POST /sessions`; trang thanh toán có những nút nào; k6 (không có trình duyệt) hoàn tất thanh toán bằng request nào? | TC-S1-05-01, TC-S1-05-02, TC-S1-12-01 |
| Q-23 | BA-2 | Đơn vị và khoảng `min`, `max` của từng công tắc chaos của payment-mock? | TC-S1-05-06 |
| Q-24 | BA-1 | Giao diện: trường của form checkout; trang trạng thái đơn tự cập nhật thế nào (poll, bao lâu); nội dung trang lỗi; quy ước `data-testid`? | TC-S1-09-01 → TC-S1-09-03, TC-S1-09-05, TC-S1-09-06 |
| Q-25 | TL, DEV-5 | Cổng Caddy ở local là bao nhiêu, vì 8080 đang bị Splitly dùng? `pay_url` là đường dẫn tương đối hay dùng origin cấu hình được? | TC-S1-10-01, TC-S1-11-01, mọi case dùng `BASE_URL` |
| Q-26 | TL, DEV-1 | Redact hiện chỉ che cấp 0 và 1, không che `req.headers['x-signature']` (bug-template.md mục 5). Mở rộng đường dẫn redact, hay giữ nguyên và đặt quy tắc không log object lồng chứa dữ liệu nhạy cảm? | TC-S1-01-02, TC-S1-01-14 |
| Q-27 | TL | Job CI mới (đề xuất tên `integration`) chỉ thành check bắt buộc sau khi chạy lại bước protection của bootstrap. Đặt job riêng hay gộp vào job `test` (thêm service container)? | TC-S1-13-01 |
| Q-28 | TL | AC của S1-14 cần LogQL nhưng Loki và Alloy có ở Sprint 3. Chấp nhận kiểm tương đương trên stdout ở Sprint 1 và đánh dấu đạt ở Sprint 3? | TC-S1-14-05 |
| Q-29 | DEV-4 | Tạo một job chạy lâu bằng cách nào để test worker tắt máy an toàn? | TC-S1-07-10 |
| Q-30 | TL, DEV-1 | Helper kiểm label bị cấm đặt trong `packages/telemetry` (xuất ra cho các service dùng trong test) hay chỉ nằm trong code test? | TC-S1-01-05 |
| Q-31 | BA-1 | `GET /api/public/products` có phân trang không; thứ tự sắp xếp; trả những trường nào? | TC-S1-03-01 |

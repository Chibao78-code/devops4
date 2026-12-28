# Nhật ký quyết định (D1-D81)

Các quyết định của TL trong lúc làm bản 1 (21-22/12/2026). Mỗi dòng: số, ngày, quyết định tóm tắt, nơi nó hiện ra
trong repo. Quyết định lớn về kiến trúc nằm ở `docs/adr/`; danh sách này ghi các quyết định nhỏ hơn đã chốt câu hỏi
mở của spec, của QA và của từng đợt review. Từ D40, product owner giao toàn bộ quyết định hướng đi cho TL; việc chỉ
owner làm được nằm ở `docs/plan.md` mục 14.

Ghi chú về cách đọc: "câu hỏi Q-xx" là câu hỏi trong spec tương ứng ở `docs/specs/`, "I-xx" là vấn đề BA ghi trong
spec, "BUG-xxx" là bug ở `docs/qa/bugs/`.

## Sprint 1: thanh toán, hàng đợi, admin, web, gateway (21/12/2026)

| Số | Ngày | Quyết định | Thể hiện ở |
|---|---|---|---|
| D1 | 21/12 | Chữ ký callback theo spec: HMAC-SHA256 trên `X-Timestamp` + "." + body thô, header `X-Signature: sha256=<hex>`, api từ chối lệch giờ quá 300 s (BR-P20..BR-P23). | `apps/payment-mock/src/callbacks.ts`, `apps/api/src/payments.ts`, architecture 5.3 |
| D2 | 21/12 | Q-01: callback cho đơn không còn `pending_payment` chỉ được ghi lại và log (A-08), không đổi trạng thái đơn. | `apps/api/src/payments.ts`, `docs/specs/payments-and-jobs.md` |
| D3 | 21/12 | Q-02: thêm `flashmart_payment_sessions_completed_total{status}` ở payment-mock, làm mẫu số của SLI thanh toán. | `apps/payment-mock/src/metrics.ts`, `docs/slo.md`, architecture 7.2 |
| D4 | 21/12 | Q-03: payment-mock là một nguồn của `flashmart_http_client_request_duration_seconds{target="api",operation="payment_callback"}` (qua `instrumentedFetch`). | `apps/payment-mock/src/callbacks.ts`, `packages/telemetry` |
| D5 | 21/12 | Q-04: tạo flash sale thì xếp hai job `cdn-invalidation` (`reason=flash_sale`) hẹn giờ ở `starts_at` và `ends_at`. | `apps/api/src/admin-products.ts`, spec S1-08 |
| D6 | 21/12 | Q-05: trang thanh toán và nội dung e-mail bằng tiếng Việt. | `apps/payment-mock/src/page.ts`, `apps/worker/src/jobs/order-paid.ts` |
| D7 | 21/12 | Q-06: giữ bước đối soát job `order-expiry` khi worker khởi động (A-16). | `apps/worker/src/main.ts`, `apps/worker/src/jobs/order-expiry.ts` |
| D8 | 21/12 | Q-07: giữ số lần retry và backoff của spec cho bản 1. | `packages/jobs`, spec payments-and-jobs mục 6 |
| D9 | 21/12 | I-03: đơn `payment_failed` trả lại hàng vào kho (đã có sẵn). | `apps/api/src/payments.ts` |
| D10 | 21/12 | I-13: không tạo được phiên thanh toán sau khi đơn đã commit thì trả 502 `payment_provider_error` hoặc 504 `payment_provider_timeout` kèm `order_id`; đơn giữ hàng tới khi hết hạn. | `apps/api/src/orders.ts`, `apps/web/src/lib/checkout.ts` |
| D11 | 21/12 | Tên queue, payload, jobId, attempts, backoff, concurrency đúng spec 6.1-6.7; hợp đồng chung nằm trong package `@flashmart/jobs` (tên queue, schema zod, option mặc định, producer). | `packages/jobs`, `apps/api`, `apps/worker` |
| D12 | 21/12 | api xếp job sau khi transaction commit (`order-expiry`, `order-paid`, `cdn-invalidation`, hai job flash sale); xếp job lỗi thì log và đếm, không làm hỏng request đã commit. | `apps/api/src/orders.ts`, `flashmart_queue_enqueue_failures_total` |
| D13 | 21/12 | E-mail gửi bằng nodemailer tới Mailpit (`SMTP_HOST`, `SMTP_PORT`), người nhận cố định `EMAIL_TO`, người gửi `EMAIL_FROM` (I-04). | `apps/worker/src/config.ts`, `.env.example` |
| D14 | 21/12 | Xoá cache CDN: `CDN_INVALIDATION_MODE=log` ở local, `cloudfront` ở staging với `@aws-sdk/client-cloudfront` và `CLOUDFRONT_DISTRIBUTION_ID`. | `apps/worker/src/jobs/cdn-invalidation.ts`, `.env.example` |
| D15 | 21/12 | Hợp đồng revalidate của web: `POST /internal/revalidate` trên cổng nội bộ 9401, `Authorization: Bearer <REVALIDATE_TOKEN>`, body 1-10 tag; Caddy không bao giờ route đường này (I-06). | `apps/web/src/app/internal/revalidate/route.ts`, `deploy/caddy/Caddyfile` |
| D16 | 21/12 | Đăng nhập admin: mật khẩu băm scrypt (dạng `scrypt$N$r$p$salt$hash`), user `admin` seed từ `ADMIN_PASSWORD_HASH`, JWT HS256 sống 15 phút bằng `jose`, giới hạn đăng nhập theo IP. | `apps/api/src/passwords.ts`, `apps/api/src/db/seed.ts` |
| D17 | 21/12 | Rate limit đặt hàng bằng cửa sổ cố định trên Redis, theo `customer_ref` và theo IP thật (chỉ tin header khi request đến từ `TRUSTED_PROXY_CIDRS`); vượt thì 429 kèm `Retry-After`; Redis lỗi thì cho qua (fail open). | `apps/api/src/client-ip.ts`, `apps/api/src/config.ts`, architecture 5.2 |
| D18 | 21/12 | Admin đổi tồn kho thì `initial` và `available` cùng đổi một lượng (I-05); mọi thay đổi của admin ghi audit log (`admin.product.updated`, `admin.flash_sale.created`). | `apps/api/src/admin-products.ts` |
| D19 | 21/12 | web dùng Next.js App Router, TypeScript, CSS thường, `output: 'standalone'`; trang sản phẩm ISR `revalidate = 600`, tag `product:{id}`; metrics và health ở cổng nội bộ 9401. | `apps/web`, spec S1-09 |
| D20 | 21/12 | Caddy: `handle /api/*`, `handle /pay/*` (không dùng `handle_path`, I-12), còn lại về web; tự sinh `x-request-id`; metrics ở 9180; kiểm `X-Origin-Verify` chỉ khi có `ORIGIN_VERIFY_SECRET` (staging). | `deploy/caddy/Caddyfile`, `deploy/caddy/README.md` |
| D21 | 21/12 | Dockerfile nhiều stage, base `node:26.15.0-alpine`, user không phải root, `HEALTHCHECK` ở cổng nội bộ, build arg `VERSION` và `GIT_SHA`; profile Compose `app`. | `apps/*/Dockerfile`, `deploy/compose/compose.yaml` |
| D22 | 21/12 | Script k6 `smoke`, `baseline`, `flash-sale` trong `loadtest/`, image `grafana/k6:2.4.0`, mỗi VU một `customer_ref` riêng. | `loadtest/` |
| D23 | 21/12 | CI chạy `npm run test:integration` với service container PostgreSQL và Redis, và build mọi Dockerfile (không push). | `.github/workflows/ci.yml` |
| D24 | 21/12 | S1-08 Q-03..Q-06: `AdminLoginFailuresHigh` đếm cả `rate_limited`; phần LogQL của AC-S1-14-05 kiểm ở Sprint 3; script `admin:hash` và upsert user admin trong seed; biến mới `CLIENT_IP_HEADER`. | `apps/api/src/admin-hash.ts`, `apps/api/src/db/seed.ts`, `.env.example` |
| D25 | 21/12 | S1-09 Q-04: trang chủ tải danh sách sản phẩm trong trình duyệt từ `/api/public/products`. | `apps/web`, spec S1-09 |
| D26 | 21/12 | S1-09 Q-05: chấp nhận Cache-Control mà Next.js thật sự gửi cho trang ISR và trang động; architecture mục 6 sửa theo. | architecture 6, `docs/qa/test-strategy.md` |
| D27 | 21/12 | S1-09 Q-06: bọc sự kiện `request` của server Next.js từ `instrumentation.ts` để có metrics HTTP, access log và request id; dự phòng `diagnostics_channel`. | `apps/web/src/instrumentation.ts`, spec S1-09 |
| D28 | 21/12 | S1-09 Q-07: thêm `flashmart_revalidations_total` và `flashmart_page_render_errors_total`. | `apps/web/src/server/metrics.ts` |
| D29 | 21/12 | S1-09 Q-08: `REVALIDATE_TOKEN` bắt buộc ở mọi môi trường, kể cả local. | `apps/web/src/server/config.ts`, `.env.example` |
| D30 | 21/12 | S1-10 Q-01..Q-05: lỗi của Caddy trên `/api/*` dùng dạng lỗi JSON của api; Caddy thay `x-request-id` sai dạng; api chỉ tin địa chỉ của Caddy; access log Caddy không có IP khách; `keepalive 4s` tới upstream. | `deploy/caddy/Caddyfile`, spec S1-10 |
| D31 | 21/12 | Câu hỏi sản phẩm cho owner (số rate limit, trần giá và tồn kho, một sản phẩm mỗi đơn, khi không mở được trang thanh toán, phiên admin theo tab) dùng đề xuất của BA làm mặc định. | plan 14.2 (PO-01..PO-07) |
| D32 | 21/12 | `flashmart_queue_oldest_waiting_seconds` chỉ đo job ở trạng thái `wait` (tính từ lúc job sẵn sàng), để `QueueBacklog` không bắn vì backoff của retry (BUG-002). | `apps/worker/src/queue-metrics.ts` |
| D33 | 21/12 | `CallerReference` của CloudFront = `flashmart-cdn-{product_id}-{requested_at epoch ms}`: khác nhau cho mỗi thay đổi, giữ nguyên qua các lần retry (BUG-003). | `apps/worker/src/jobs/cdn-invalidation.ts` |
| D34 | 21/12 | Metrics mới của Sprint 1 (`flashmart_queue_enqueue_failures_total`, D3, D28, S1-08) được thêm vào architecture 7.2. | architecture 7.2 |
| D35 | 21/12 | Tạo flash sale xếp thêm một job `cdn-invalidation` chạy ngay (`reason=flash_sale`), ngoài hai job hẹn giờ của D5, để trang sản phẩm hiện đợt sale sắp tới ngay (AC-S1-09-05). | `apps/api/src/admin-products.ts` |
| D36 | 21/12 | Next.js 16.5 đánh dấu mọi lần render ISR là `stale`; `render_type` (BR-W54) tính theo status của response; không dùng lại data cache của fetch vì `x-request-id` nằm trong key. | `apps/web/src/server/metrics.ts`, spec S1-09 |
| D37 | 21/12 | Prometheus 3 hiển thị nhãn `le` của histogram cổ điển dạng số thực (`le="120.0"`); rule và dashboard dùng đúng giá trị đó. | `observability/prometheus/rules/slo.rules.yml`, `docs/slo.md` |
| D38 | 21/12 | cAdvisor trên Docker Desktop thấy container của cả máy; Prometheus chỉ giữ container của project `flashmart` (metric relabeling drop). | `observability/prometheus/prometheus.yml` |
| D39 | 21/12 | Chế độ dev (architecture 13): thêm service Compose cho gateway (Caddy trong Docker, upstream qua `host.docker.internal`). | `deploy/compose/compose.yaml`, `deploy/compose/README.md` |

## Tự chủ hoàn toàn và Sprint 2-4 (22/12/2026)

| Số | Ngày | Quyết định | Thể hiện ở |
|---|---|---|---|
| D40 | 22/12 | Product owner giao mọi quyết định hướng đi cho TL; thành viên không hỏi owner mà báo TL; việc chỉ owner làm được (tài khoản, tiền, máy, publish) ghi ở plan mục 14. | plan 14, `AGENTS.md`, `docs/team.md` |
| D41 | 22/12 | Khởi động lại máy giết agent đang chạy; mỗi bước qua kiểm tra thì commit ngay, và bắt đầu bằng việc đọc log branch và báo cáo của mình để làm tiếp. | `AGENTS.md`, `docs/team.md` |
| D42 | 22/12 | Check bắt buộc của `main` khi bật branch protection: `lint`, `typecheck`, `test`, `integration`, `gitleaks`, `images` và các job observability; `stack` bắt buộc sau lần xanh đầu; `terraform` không. | `packages/dev-tools/src/github-bootstrap.ts`, plan 14 |
| D43 | 22/12 | Mở rộng của plan 13.1: tracing (OpenTelemetry + Tempo) làm thành Sprint 3b, dashboard DORA ở Sprint 7; Grafana Faro ngoài phạm vi bản 1. | architecture 7.8, plan 1 và 13.1, `observability/tempo` |
| D44 | 22/12 | Action item của game day (plan 8.2) chuẩn bị sẵn thành code trên các branch `fix/gdN-*`, chỉ merge sau game day tương ứng, để điểm yếu cố ý còn nguyên tới lúc diễn tập. | `docs/gamedays/GD-*.md`, plan 14 |
| D45 | 22/12 | Câu hỏi sản phẩm PO-01..PO-07 (plan 14.2): mặc định team đang dùng là chốt, trừ khi owner đổi. | plan 14.2 |
| D46 | 22/12 | Job scrape self-metrics của Loki và Alloy vào `prometheus.yml` ở Sprint 4, cùng alert `LogPipelineErrors`. | `observability/prometheus/prometheus.yml`, `docs/runbooks/LogPipelineErrors.md` |
| D47 | 22/12 | `docs/telemetry-policy.md` được TL duyệt (nghiệm thu S3-09); owner vẫn có thể đổi. | `docs/telemetry-policy.md` |
| D48 | 22/12 | Alert vọng sau khi nguyên nhân gốc hết (BUG-009): alert tầng ứng dụng và burn SLO thêm `unless ... ALERTS{alertname=~"PostgresDown\|RedisDown"}`, im lặng một khoảng sau khi dependency hồi phục. | `observability/prometheus/rules/services.alerts.yml`, `slo.alerts.yml` |
| D49 | 22/12 | `alertmanager-config` và mọi job CI observability vào danh sách check bắt buộc của D42. | `packages/dev-tools/src/github-bootstrap.ts` |
| D50 | 22/12 | Cửa sổ SLO giữ 30 ngày; Prometheus trên monitoring host giữ dữ liệu 30 ngày; local giữ 7 ngày. | `deploy/compose/hosts/monitoring.yaml`, `docs/slo.md`, architecture 9.6 |
| D51 | 22/12 | Thêm `SyntheticCheckoutStale` (`absent_over_time` 15 phút); chuyển lên monitoring host cùng Sprint 5. | `services.alerts.yml`, `docs/runbooks/SyntheticCheckoutStale.md` |
| D52 | 22/12 | Route critical có `group_interval: 1m` để RESOLVED tới Telegram nhanh; kênh leo thang sau 15 phút là chính nhóm Telegram sự cố, có @mention owner (U-08). | `observability/alertmanager/alertmanager.yml`, `docs/incident-policy.md` |

## Sprint 5-6, đợt kiểm thử 3-4 và phần mở rộng (22/12/2026)

| Số | Ngày | Quyết định | Thể hiện ở |
|---|---|---|---|
| D53 | 22/12 | Chấp nhận các tham số SSM mới do dev-cloud liệt kê; architecture 9.5 cập nhật theo. | architecture 9.5, `deploy/scripts/put-secrets.sh` |
| D54 | 22/12 | File override Compose theo máy nằm ở `deploy/compose/hosts/`. | `deploy/compose/hosts/staging.yaml`, `monitoring.yaml` |
| D55 | 22/12 | `prometheus.aws.yml` không được lệch khỏi `prometheus.yml`: một check của dev-tools so các job, giới hạn và file rule dùng chung. | `packages/dev-tools`, `.github/workflows/observability.yml`, architecture 9.6 |
| D56 | 22/12 | Behaviour có cache của CloudFront cố ý bỏ query string (9.4); route public của web và api không dùng query string. | architecture 9.4, `deploy/terraform` |
| D57 | 22/12 | BUG-006: giá trị chỉ dùng trong test không phải bí mật; thêm `.gitleaksignore` với đúng fingerprint kèm chú thích, đổi tên hằng cho rõ là fixture; không allowlist cả đường dẫn. | `.gitleaksignore`, `docs/qa/bugs/BUG-006-*.md` |
| D58 | 22/12 | BUG-007: khởi tạo `flashmart_payment_callbacks_total` cho mọi giá trị `result` khi api khởi động; test kiểm mọi counter mà alert dùng đều được khởi tạo. | `apps/api/src/metrics.ts`, `packages/dev-tools/test/alert-counters.test.ts` |
| D59 | 22/12 | BUG-008: `CheckoutSuccessRateLow` chỉ tính đơn có phiên thanh toán đã xong hoặc hết hạn, để mix baseline của k6 (cố ý 1/3 đơn được trả) không gọi người trực; promtool test cho baseline và sụt thật. | `observability/prometheus/rules/services.alerts.yml`, `business.rules.yml` |
| D60 | 22/12 | Cửa sổ của D48: 30 phút cho alert slow burn và `CheckoutSuccessRateLow`, 10 phút cho phần còn lại. | `slo.alerts.yml`, `services.alerts.yml`, `docs/reports/drill-s4-10.md` |
| D61 | 22/12 | `RedisDown` chặn (inhibit) alert tầng ứng dụng cùng env trong Alertmanager, như `PostgresDown` (luật inhibit thứ tư), có test route amtool. | `observability/alertmanager/alertmanager.yml`, `routes.cases` |
| D62 | 22/12 | plan mục 6: điều kiện của `CheckoutSuccessRateLow` sửa thành "paid / phiên thanh toán đã hoàn tất ở cổng". | plan 6 (đợt rà tài liệu cuối, Sprint 7) |
| D63 | 22/12 | Chaos ở staging: `CHAOS_ENABLED` lấy từ tham số SSM `/flashmart/staging/chaos_enabled` (mặc định `false`); owner bật cho game day bằng một lệnh `aws ssm put-parameter` và deploy lại. | `deploy/scripts/deploy-staging.sh`, `put-secrets.sh`, architecture 9.5 |
| D64 | 22/12 | architecture mục 8 dùng đúng tên công tắc thật (`oversell`, `CHAOS_VARIANT`). | architecture 8, `apps/api/src/chaos-variant.ts` |
| D65 | 22/12 | Loader OpenTelemetry: giữ hook ESM như tài liệu; cảnh báo DEP0205 của Node 26 được chấp nhận, ghi là vấn đề đã biết. | architecture 7.8, `docs/versions.md` |
| D66 | 22/12 | Tracing cho web ngoài phạm vi bản 1; trace phía server bắt đầu ở api. | architecture 7.8, plan 1 |
| D67 | 22/12 | BUG-010: alert disk và memory của host và dashboard Infrastructure bỏ qua file system ảo và ổ Windows (tmpfs, overlay, 9p, drvfs, fuse.\*, mountpoint dưới `/mnt/host`, `/run/desktop`). | `deploy/compose/compose.yaml` (cờ node-exporter), `infrastructure.rules.yml`, `infrastructure.alerts.yml` |
| D68 | 22/12 | Dọn đĩa: TL xoá worktree của branch đã merge hết và sạch (giữ branch); không đụng image và volume Docker của project khác. | Không có trong repo (việc của TL trên máy dev) |

## Nghiệm thu cuối và bàn giao (22/12/2026)

| Số | Ngày | Quyết định | Ở đâu |
|---|---|---|---|
| D69 | 22/12 | Các branch sprint xếp chồng: mỗi sprint một PR, merge theo thứ tự bằng "Create a merge commit" (squash làm PR sau lặp lại commit của PR trước). Merge xong mới bật branch protection, từ đó chỉ squash. | `docs/owner-guide.md` phần 2 và 3 |
| D70 | 22/12 | Test promtool chạy lúc pass lúc fail (burn rate 1 giờ ra 45 hoặc 46) kiểm một khoảng giá trị thay cho số làm tròn. | `observability/prometheus/tests/slo.alerts.test.yml` |
| D71 | 22/12 | Thiếu kênh alert ở local: Alertmanager chạy với receiver rỗng (`alertmanager.null.yml`) và ghi một cảnh báo, thay vì khởi động lại liên tục. | `deploy/compose/compose.yaml`, `observability/alertmanager/alertmanager.null.yml` |
| D72 | 22/12 | Alert ổ đĩa của host gom theo `(env, instance, device)`: một ổ gắn ở nhiều đường dẫn chỉ báo một lần. | `infrastructure.alerts.yml` |
| D73 | 22/12 | Receiver rỗng chỉ dùng khi `APP_ENV=local`; trên staging và monitoring, thiếu kênh thì Alertmanager dừng, để lỗi deploy lộ ra ngay. | `deploy/compose/compose.yaml`, `repo-compose-env.ts` |
| D74 | 22/12 | `github:bootstrap` trỏ tới repo thật `devops4` (trước đây là `flashmart-observability`, nên bước `protection` sẽ báo 404), và check bắt buộc gồm mọi job của `ci.yml` và `observability.yml` (D42, D49). | `.github/backlog.json`, `packages/dev-tools/src/github-bootstrap.ts` |

## Đợt kiểm tra lại toàn bộ code (22/12/2026)

| Số | Ngày | Quyết định | Ở đâu |
|---|---|---|---|
| D75 | 22/12 | Kết nối PostgreSQL của api có `statement_timeout` 30 giây: lưới an toàn cho câu truy vấn bị treo, cao hơn nhiều so với SLO đặt hàng và độ trễ khoá mà GD-1 cần thấy. Worker giữ 5 giây (BR-P66). | `apps/api/src/db/client.ts` |
| D76 | 22/12 | Admin đổi giá và tồn kho khoá dòng bằng `FOR NO KEY UPDATE` (AUD-backend-01: `FOR UPDATE` làm deadlock với checkout cùng sản phẩm). | `docs/specs/S1-08-admin-rate-limit-audit.md` BR-A31 |
| D77 | 22/12 | Callback thanh toán có chữ ký đúng được xử lý bất kể `Content-Type`; chữ ký mới là điều kiện tin cậy (AUD-backend-04). | `apps/api/src/routes/payments.ts` |
| D78 | 22/12 | Cache trang ISR của web chỉ nằm trong bộ nhớ (`isrFlushToDisk: false`, 50 MB), mất khi process khởi động lại; CloudFront vẫn cache phía trước. Tránh việc người lạ ghi đầy đĩa bằng đường dẫn tuỳ ý (AUD-web-01). | `apps/web/next.config.ts`, architecture 6 |
| D79 | 22/12 | Log `page.render_failed` của web ghi request id đã kiểm (`requestIdFrom`), không ghi nguyên header (AUD-web-02, D30). | `apps/web/src/server/render-errors.ts` |
| D80 | 28/12 | Khi mọi kết nối PostgreSQL bận quá 5 giây (pool đầy, ví dụ lúc flash sale), api trả **503 `database_busy`** kèm `Retry-After: 1` và ghi sự kiện `db.pool_exhausted` mức warn, thay vì 500 kèm stack trace cho từng request. Vẫn là 5xx nên SLO và alert burn rate của GD-1 không đổi. Test tích hợp dùng thời gian chờ kết nối 60 giây để kiểm đúng sai của tồn kho mà không phụ thuộc tốc độ máy (AUD-tl-02). | `apps/api/src/http.ts`, `apps/api/src/db/client.ts`, `api-openapi.yaml` |
| D81 | 28/12 | `image_tag` của Terraform là biến bắt buộc, có kiểm định dạng `sha-xxxxxxx` hoặc version; không còn mặc định `main` (tag này `images.yml` không bao giờ đẩy, nên máy boot lần đầu sẽ lỗi, AUD-infra-03). | `deploy/terraform/envs/lab/variables.tf` |
| D82 | 28/12 | Container `migrate` chờ 6 giây trước khi thoát (vẫn giữ mã thoát của migrate và seed) để Alloy, vốn quét container đang chạy mỗi 5 giây, kịp gom log `db.migrated`, `db.seeded`, `db.migrate_failed` vào Loki. Mỗi lần khởi động stack và mỗi lần deploy chậm thêm 6 giây. Không chọn giảm `refresh_interval` của Alloy (vẫn có thể lỡ, tốn CPU hơn) hay cho script deploy tự ghi log (log lúc khởi động stack vẫn mất) (AUD-obs-04). | `deploy/compose/compose.yaml` |
| D83 | 29/12 | BR-P18 viết lại theo hành vi của payment-mock: trong 20 giây drain, request đang chạy xong và có thể lên lịch callback, nên người mua trả tiền lúc deploy vẫn có đơn được thanh toán; khi server HTTP đã đóng, lần gửi đang chạy xong, callback còn chờ bị bỏ và đếm trong `payment.callback.abandoned`. Không chọn sửa code cho đúng câu chữ cũ (đơn đã trả tiền sẽ hết hạn) (REM-06, N-02 của audit backend). | `docs/specs/payments-and-jobs.md`, `packages/telemetry/test/shutdown.test.ts` |
| D84 | 29/12 | Tin Telegram hiện tối đa 5 alert (firing trước), mô tả cắt ở 400 ký tự, cuối tin có dòng `+ N more in this group`. Alertmanager 0.35.1 thay cả tin quá 4096 ký tự hoặc 32 KiB bằng câu "could not be sent", nên nhóm lớn mất hết chi tiết. `npm run check:telegram-template` render trường hợp xấu nhất bằng amtool, chạy trong CI (REM-01). | `observability/alertmanager/templates/telegram.tmpl`, `packages/dev-tools/src/telegram-template.ts` |
| D85 | 29/12 | Alert `TargetDown` (warning, 5 phút) cho mọi scrape target ngoài app (`ServiceDown`), node (`NodeExporterDown`), Loki và Alloy (`LogPipelineErrors` reason `down`), trừ target bị bỏ vì `sample_limit`. Không có nó, exporter chết làm mất `pg_up`, `redis_up` và `PostgresDown`, `RedisDown` không bao giờ bắn. `NodeExporterDown` chỉ che `TargetDown` của job trên máy staging (cadvisor, postgres, redis, caddy) (REM-03). | `observability/prometheus/rules/meta.alerts.yml`, `observability/alertmanager/alertmanager.yml`, `docs/runbooks/TargetDown.md` |
| D86 | 29/12 | `AlertmanagerNotificationsFailing{integration="webhook"}` (healthchecks.io hỏng) gửi Telegram; Telegram và integration khác vẫn gửi `/fail` của healthchecks.io. Kênh báo lỗi không là chính kênh đang hỏng (REM-02). | `observability/alertmanager/alertmanager.yml`, `routes.cases` |
| D87 | 29/12 | Chấp nhận, không sửa (ghi nhận của các vòng audit): request 499 tính là tốt trong SLI availability (plan mục 7); cảnh báo trivy cho lab (log CloudFront và S3, WAF, versioning, KMS) vì chi phí; Alloy chỉ gom project Compose `flashmart`; subnet cố định `10.89.0.0/24`; bộ nhớ cAdvisor trên engine Docker dùng chung; access log của api không có `event`; đường dẫn sản phẩm lạ có thể đẩy trang ra khỏi LRU ISR (chỉ thêm lần render, CloudFront ở trước). GD-2 và GD-3 giữ cho game day. | `docs/qa/reports/remaining-retest.md` |

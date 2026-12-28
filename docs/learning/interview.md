# Luyện phỏng vấn và CV (S7-04)

Câu trả lời cho 16 câu hỏi ở [plan.md](../plan.md) mục 12.3, dựa trên code và số đo thật của repo này. Số đo ở
local lấy từ các báo cáo kiểm thử trong `docs/qa/reports/` (ngày 21-22/12/2026). Chỗ `[...]` là số chỉ có sau khi
chạy trên AWS: điền khi có.

Cách dùng: đọc to từng câu trả lời, rồi tự nói lại không nhìn. Mỗi câu nên trả lời trong khoảng 1-2 phút: định
nghĩa ngắn, ví dụ trong FlashMart, đánh đổi.

## 1. Pull và push metrics khác nhau thế nào? Khi nào dùng remote_write?

- **Pull:** Prometheus tự gọi `/metrics` của từng target theo chu kỳ. Ưu điểm: biết ngay target chết (`up == 0`,
  alert `ServiceDown`), target không cần biết Prometheus ở đâu, dễ chạy thử bằng trình duyệt. Trong FlashMart mọi
  service mở `/metrics` trên cổng nội bộ (api 9402, worker 9403, payment-mock 9404, web 9401).
- **Push:** tiến trình tự gửi số liệu đi. Hợp với job ngắn hạn hoặc nằm sau NAT, không có cổng để scrape.
- **remote_write** là push theo chuẩn của Prometheus. Repo dùng nó cho synthetic checkout: k6 chạy xong một lượt là
  hết tiến trình, nên đẩy kết quả bằng `-o experimental-prometheus-rw` vào Prometheus bật
  `--web.enable-remote-write-receiver` (`loadtest/README.md`). Metrics DORA của script deploy dùng cách khác: ghi
  file cho textfile collector của node_exporter, vẫn là pull.
- Các trường hợp khác của remote_write: gửi về một kho lưu lâu dài (Mimir, Thanos, dịch vụ managed), hoặc gom nhiều
  Prometheus về một chỗ.

## 2. Counter, gauge, histogram, summary khác nhau ra sao? Vì sao dùng histogram cho latency?

- **Counter** chỉ tăng (reset về 0 khi tiến trình khởi động lại): `flashmart_orders_created_total`,
  `flashmart_payment_callbacks_total{result}`. Luôn đọc qua `rate` hoặc `increase`.
- **Gauge** lên xuống tự do: `flashmart_queue_oldest_waiting_seconds`, `flashmart_inventory_available_units`.
- **Histogram** đếm quan sát vào các bucket cố định (`_bucket{le}`, `_sum`, `_count`):
  `http_server_request_duration_seconds`.
- **Summary** tính quantile ngay trong tiến trình; không cộng được giữa nhiều instance.
- Latency dùng histogram vì cộng được qua mọi instance rồi mới tính `histogram_quantile`, và vì SLI latency là tỉ
  lệ request dưới một ngưỡng: ngưỡng 250 ms và 1 giây của SLO được đặt trùng bucket (plan mục 7), nên SLI chính xác,
  không phải nội suy. Bài học thật: Prometheus 3 hiển thị `le` dạng số thực (`le="1.0"`), rule phải viết đúng như
  vậy (D37).

## 3. `rate`, `irate`, `increase` khác nhau thế nào?

- `rate(x[5m])`: tốc độ tăng trung bình mỗi giây trong 5 phút, có xử lý counter reset. Dùng cho alert và recording
  rule vì mượt.
- `irate(x[5m])`: chỉ dùng hai mẫu cuối, nhạy với đỉnh ngắn; hợp với đồ thị zoom gần, không hợp với alert.
- `increase(x[30m])`: bằng `rate × số giây`, ra "bao nhiêu lần trong cửa sổ". Ví dụ thật trong
  `services.alerts.yml`: `CheckoutSuccessRateLow` chỉ xét khi
  `sum by (env) (increase(flashmart_payment_sessions_completed_total[30m])) >= 20`, để vài đơn lẻ không gọi người.
- Bẫy: counter chưa từng được tăng thì không có series, `increase` của lần đầu bằng 0. Đó là BUG-007: alert
  `PaymentSignatureInvalidSpike` không bắn ở đợt tấn công đầu; sửa bằng cách khởi tạo counter cho mọi giá trị label
  khi api khởi động, kèm test kiểm mọi counter mà alert dùng (D58).

## 4. Cardinality là gì? Cho ví dụ label nguy hiểm.

- Cardinality là số series khác nhau = tích số giá trị của các label. Mỗi series tốn RAM trong head block của
  Prometheus.
- Label nguy hiểm: id người dùng, id đơn, email, URL đầy đủ, `request_id`. Repo cấm chúng (AGENTS.md mục 7), route
  được chuẩn hoá thành mẫu (`/api/public/products/:id`).
- Số thật: stack local có khoảng 17 000 series (đợt 3); metric nhiều series nhất là
  `redis_commands_latencies_usec_bucket` (487).
- Phòng thủ nhiều lớp: `sample_limit` và `label_limit` cho từng job (S2-08: target giả 5 000 series bị bỏ, api thật
  vẫn `up`), alert `PrometheusTooManySeries` và `ScrapeSampleLimitHit`, và GD-5 dùng image `...-cardinality` thêm
  label `user_id` để diễn tập.

## 5. Vì sao Loki không index nội dung log? Chọn label thế nào?

- Loki chỉ index label; nội dung nén thành chunk, khi truy vấn thì lọc bằng grep song song. Nhờ vậy lưu rẻ (S3 trên
  AWS), đổi lại truy vấn rộng thì chậm hơn Elasticsearch.
- Label phải ít giá trị và ổn định. FlashMart chỉ có `env`, `service`, `container`; `request_id` là structured
  metadata, không phải label. Kiểm chứng: gấp đôi traffic, số stream vẫn là 5 (S3-03).
- Tra một đơn: `{env="local"} | request_id="..."` trả 11 dòng từ caddy, api, payment-mock và worker.

## 6. SLI, SLO, SLA, error budget, burn rate là gì?

- **SLI:** tỉ lệ sự kiện tốt trên sự kiện hợp lệ, ví dụ tỉ lệ `POST /api/orders` không lỗi 5xx (hết hàng và rate
  limit là 4xx, không tính lỗi).
- **SLO:** mục tiêu cho SLI trong một cửa sổ: đặt hàng khả dụng 99% trong 30 ngày.
- **SLA:** cam kết có hậu quả (bồi thường) với khách; lab không có SLA.
- **Error budget:** phần được phép hỏng, 1% với SLO 99%. Hết budget thì ưu tiên độ ổn định hơn tính năng
  (`docs/slo.md`).
- **Burn rate:** tốc độ tiêu budget so với tốc độ "vừa hết đúng 30 ngày". Burn rate 14,4 trong 1 giờ tiêu 2% budget.
  Repo dùng hai cặp cửa sổ: > 14,4 ở cả 1 giờ và 5 phút (critical), > 6 ở cả 6 giờ và 30 phút (warning).
- Giới hạn lab: chỉ có traffic khi chạy k6, nên budget 30 ngày mang tính minh hoạ; ở drill S4-09 budget local xuống
  âm vì Prometheus mới có 25 phút dữ liệu.

## 7. Vì sao nên alert theo triệu chứng thay vì theo nguyên nhân?

- Khách chỉ thấy triệu chứng (đặt hàng lỗi, chậm). Một nguyên nhân có thể không gây hại (CPU 90% mà vẫn nhanh), và
  nhiều nguyên nhân khác nhau cùng ra một triệu chứng. Alert theo triệu chứng ít báo nhầm, không sót nguyên nhân lạ.
- Trong repo: alert gọi người là burn rate SLO, `CheckoutSuccessRateLow`, `SyntheticCheckoutFailing`; alert nguyên
  nhân (`HostCpuHigh`, `PostgresConnectionsNearLimit`) chỉ là warning để điều tra.
- Bài học thật: bản đầu của `CheckoutSuccessRateLow` đo "đơn được trả / đơn tạo" và bắn với traffic baseline bình
  thường, vì k6 cố ý bỏ dở 2/3 số đơn (BUG-008). Sửa lại đúng triệu chứng: đơn được trả trên số phiên đã hoàn tất ở
  cổng thanh toán, kèm điều kiện ít nhất 20 phiên (D59, D62).

## 8. Grouping, inhibition, silence trong Alertmanager dùng để làm gì?

- **Grouping:** gộp nhiều alert thành một tin (repo gộp theo `alertname, env`), tránh 20 tin cho 20 instance.
- **Inhibition:** khi alert gốc đang bắn thì chặn alert hệ quả. Repo có 4 luật (`observability/alertmanager/alertmanager.yml`): `ServiceDown`
  chặn alert tầng app (`layer="app"`) của chính service đó; `PostgresDown` và `RedisDown` chặn alert tầng app cùng
  env; `NodeExporterDown` chặn alert container cùng env (máy staging không trả lời). Drill tắt PostgreSQL (S4-10): chỉ 1 tin FIRING `PostgresDown` tới receiver, các alert
  hệ quả bị giữ `suppressed`.
- **Silence:** tắt tạm theo matcher, có hạn, có người tạo; dùng khi bảo trì hoặc trong game day đã báo trước.
- Bài học: inhibition hết tác dụng khi alert gốc resolve, nên sau drill có 3 tin "dư âm" (BUG-009). Sửa bằng
  `unless on (env) max_over_time(ALERTS{alertname=~"PostgresDown|RedisDown",alertstate="firing"}[30m])` cho alert
  slow burn và `CheckoutSuccessRateLow`, 10 phút cho phần còn lại (D48, D60).

## 9. Ai giám sát hệ thống giám sát?

- Alert `Watchdog` luôn firing; Alertmanager gửi nó mỗi phút tới healthchecks.io. Mất heartbeat (Prometheus,
  Alertmanager hoặc mạng hỏng) thì healthchecks.io, một hệ thống bên ngoài, báo Telegram. Kiểm ở local: dừng
  Alertmanager thì 0 ping trong 3 phút 35 giây (S4-06).
- `AlertmanagerNotificationsFailing` gửi tới đường `/fail` của healthchecks.io thay vì Telegram, vì lúc đó chính
  Telegram có thể đang hỏng; riêng khi webhook (healthchecks.io) hỏng thì gửi Telegram, không tự báo vào chính nó (D86).
- Job backup cũng gửi heartbeat; thiếu một lần backup thì healthchecks.io báo.
- Meta-monitoring: dashboard Meta-monitoring, alert `LogPipelineErrors` cho Loki và Alloy.

## 10. Làm sao để không bán vượt tồn kho khi nhiều người mua cùng lúc?

- Trừ kho bằng một câu `UPDATE` có điều kiện trong transaction (`apps/api/src/orders.ts`):
  `UPDATE inventory SET available = available - $qty WHERE product_id = $id AND available >= $qty`. PostgreSQL khoá
  dòng khi cập nhật, nên kiểm tra và trừ là một bước nguyên tử; 0 dòng bị ảnh hưởng nghĩa là hết hàng (409).
- Số thật: 200 request đồng thời cho 100 sản phẩm qua Caddy trong 855 ms: đúng 100 × 201 và 100 × 409, `available`
  100 → 0 (TC-S1-04-01). Ca âm TC-S1-04-02 dùng cách "đọc rồi ghi" ở cùng độ đồng thời và bán quá 100, chứng minh
  test đủ nhạy.
- Lớp phòng thủ thứ hai, cố ý chưa có trong bản 1 để diễn tập GD-3: `CHECK (available >= 0)` (branch
  `fix/gd3-stock-check-constraint`). Alert `InventoryOversold` bắt được khi bán vượt.

## 11. Làm callback thanh toán idempotent thế nào?

- Cổng thanh toán có thể gửi một callback nhiều lần (retry, mạng). api ghi payment với
  `ON CONFLICT (provider_txn_id) DO NOTHING` trên cột unique `provider_txn_id` (`apps/api/src/payments.ts`,
  `schema.ts`); không chèn được dòng nào nghĩa là callback trùng, api trả 200 và đếm
  `flashmart_payment_callbacks_total{result="duplicate"}` (alert info `PaymentCallbackDuplicates`).
- Chữ ký: HMAC-SHA256 trên `X-Timestamp` + "." + body thô, từ chối lệch giờ quá 300 giây để chống gửi lại (D1).
- Callback tới khi đơn không còn chờ thanh toán (đã hết hạn) chỉ được ghi lại và log, không mở lại đơn (D2, PO-07).

## 12. Cache stampede là gì và chống ra sao?

- Khi một key nóng hết hạn, hàng trăm request cùng lúc thấy cache trống và cùng đổ vào database.
- FlashMart giảm rủi ro ở nhiều tầng: CDN giữ trang sản phẩm `s-maxage=600, stale-while-revalidate=60` nên CloudFront
  trả bản cũ trong lúc làm mới; trang Next.js là ISR (một lần render cho nhiều người); api cache-aside Redis với TTL
  60 giây (`PRODUCT_CACHE_TTL_SECONDS`).
- Thành thật: api chưa có khoá chống stampede (single-flight). Cách thêm: `SET key:lock NX EX 5` để chỉ một request
  đọc database, các request khác chờ ngắn hoặc trả bản cũ; hoặc thêm jitter cho TTL; hoặc làm mới trước khi hết hạn.
  GD-1 (flash sale gấp 10 lần) là chỗ đo xem có cần không.

## 13. Invalidate cache CDN thế nào? Rủi ro là gì?

- Admin đổi giá hoặc tồn kho, api xếp job `cdn-invalidation` sau khi commit; worker gọi CloudFront
  `CreateInvalidation` cho các path liên quan và gọi revalidate của web cho tag `product:{id}`. Tạo flash sale xếp
  thêm job lúc bắt đầu và kết thúc (D5, D35). `CallerReference` = `flashmart-cdn-{product_id}-{requested_at}`: giống
  nhau qua các lần retry, khác nhau cho mỗi thay đổi (D33).
- Rủi ro: invalidation chậm hoặc lỗi quyền làm khách thấy giá cũ (GD-4 tắt quyền bằng
  `allow_cdn_invalidation=false`); tốn tiền khi vượt 1.000 path miễn phí mỗi tháng; xoá quá rộng làm origin bị dồn
  tải.
- Đo: freshness-exporter so giá qua CDN với origin, alert `CdnContentStale`, SLO độ mới 99% trong 2 phút.

## 14. Vì sao không mở cổng SSH? SSM hoạt động ra sao?

- Cổng 22 mở ra Internet là mục tiêu dò mật khẩu và khoá; còn phải quản lý key. ADR 0010: không SG nào mở cổng quản
  trị.
- SSM Agent trên EC2 tự kết nối ra endpoint của Systems Manager bằng IAM role của máy; người vận hành mở phiên bằng
  `aws ssm start-session` với quyền IAM của mình, có log. Grafana, Prometheus, Alertmanager mở bằng port forwarding
  qua SSM. Script deploy và rollback chạy bằng `aws ssm send-command`.
- Secret nằm trong SSM Parameter Store (SecureString); mỗi máy chỉ đọc được path của mình.

## 15. Terraform state là gì? Vì sao cần khoá state?

- State là bản ghi Terraform giữ để ánh xạ code với tài nguyên thật (id, thuộc tính). Mất state thì Terraform không
  biết tài nguyên nào là của mình.
- FlashMart để state trong S3 có versioning, mã hoá, chặn public; bucket đó tạo bằng một root module nhỏ riêng
  (`deploy/terraform/bootstrap`), vì bucket không thể nằm trong chính state nó lưu (ADR 0008).
- Khoá: hai lần `apply` cùng lúc sẽ ghi đè state của nhau. Repo dùng `use_lockfile` (file khoá trong S3), không cần
  bảng DynamoDB.
- State có thể chứa giá trị nhạy cảm: ở đây chỉ có header bí mật của CloudFront (architecture mục 9.4).

## 16. Kể một sự cố bạn đã xử lý theo cấu trúc STAR

Dùng drill tắt PostgreSQL (S4-10, `docs/reports/drill-s4-10.md`) cho tới khi có game day thật trên staging:

- **Situation:** stack local đang chạy k6 baseline khoảng 5 request/giây và synthetic checkout mỗi 2 phút; tôi dừng
  PostgreSQL để kiểm alerting.
- **Task:** người trực phải nhận đúng một tin chỉ ra nguyên nhân gốc, không bị ngập bởi alert hệ quả.
- **Action:** `PostgresDown` tới receiver sau 1 phút 27 giây (lượt của tester; lượt drill đầu 1 phút 38 giây);
  `JobsFailing`, `ProbeFailed`, `SyntheticCheckoutFailing`, `CheckoutSuccessRateLow` bị inhibition giữ lại. Sau khi
  PostgreSQL chạy lại, 3 alert hệ quả vẫn tới (BUG-009), vì inhibition hết hiệu lực khi alert gốc resolve. Tôi thêm
  điều kiện `unless ... max_over_time(ALERTS{...}[30m])` và test promtool cho cả hai trường hợp.
- **Result:** trong sự cố chỉ có một tin; sau bản sửa, test promtool cho thấy alert hệ quả im lặng trong cửa sổ 10
  hoặc 30 phút sau khi PostgreSQL hồi phục. MTTD [điền MTTD của game day thật], MTTR [điền].

Khi đã chạy game day trên staging, thay bằng GD-3 (bán vượt tồn kho, xử lý bằng rollback) vì có người dùng bị ảnh
hưởng và có số trước, sau.

## CV bullet (plan 12.2)

Số đã đo ở local được điền sẵn; `[...]` là số chỉ có sau AWS và game day.

- Built FlashMart, a flash-sale e-commerce system (Next.js, Express, BullMQ, PostgreSQL, Redis) with Prometheus
  metrics, structured JSON logs and OpenTelemetry traces; a conditional stock update kept 200 concurrent orders for
  100 items at exactly 100 sold.
- Provisioned staging and monitoring on AWS (EC2 Graviton, CloudFront, SSM, IAM) with Terraform; the full environment
  can be recreated in [X] minutes at about [Y] USD/month.
- Implemented SLO-based alerting (multi-window burn rate) with Alertmanager and Telegram: 33 alerts, each with a
  runbook and a `promtool` unit test (70 test cases) run in CI; a database outage drill produced exactly one page,
  1.5 minutes after the failure, with dependent alerts inhibited.
- Ran [N] game days (flash-sale overload, payment gateway degradation, oversell bug, stale CDN cache, cardinality
  explosion) with blameless postmortems; median MTTD [X] min; a Redis-based stock gate cut checkout p95 from [A] ms to
  [B] ms.

## Bài học rút ra (đến hết phần chạy ở local)

- Alert phải được thử với traffic bình thường, không chỉ với sự cố: `CheckoutSuccessRateLow` bắn ngay với baseline
  (BUG-008).
- Inhibition không đủ sau khi nguyên nhân gốc hết: cần cửa sổ "im lặng" cho alert hệ quả (BUG-009, D48, D60).
- Counter phải có series 0 từ lúc khởi động, nếu không `increase` bỏ sót đợt đầu (BUG-007).
- Môi trường đo ảnh hưởng tới số đo: trên Docker Desktop node_exporter thấy cả ổ C: của Windows qua 9p và alert disk
  bắn 5 lần cho một ổ (BUG-010).
- Chi tiết phiên bản quan trọng: Prometheus 3 đổi cách hiển thị `le` (D37); Next.js 16.5 đánh dấu mọi render ISR là
  `stale` (D36).

# Báo cáo kiểm thử Sprint 2, 3, 4

> Người viết: tester, 22/12/2026. Đợt kiểm thử 3, bước 3: Sprint 2 (S2-01..S2-08), Sprint 3 (S3-01..S3-09), Sprint 4 (S4-01..S4-13), đối chiếu acceptance criteria của `docs/plan.md`. Sprint 1 còn lại: [sprint-1-wave-2.md](sprint-1-wave-2.md).

## 1. Môi trường

- Branch `qa/sprint-1` @ `af4f8a1` (đã gộp `feat/sprint-5` @ `a177475`). Kiểm tĩnh và test tự động: `sprint-1-wave-2.md` mục 4.
- App native như `sprint-1-wave-2.md` mục 5 (api 4100/9502, payment-mock 4102/9504, worker 9503, web 3100/9501, Caddy 8180/9280), dữ liệu `flashmart_test` và Redis db 15 của instance `tester`.
- Giám sát native, binary chính thức trong `C:\Users\a\.flashmart-dev\tools\`, cấu hình của repo không sửa:

| Thành phần | Địa chỉ | Cấu hình |
|---|---|---|
| Prometheus 3.17.0 | 127.0.0.1:39090 | `observability/prometheus/prometheus.yml` và mọi rule; target từ `npm run prometheus:targets -- --mode dev --set ... --label ... --skip node --skip cadvisor`; `--web.enable-remote-write-receiver` (synthetic) |
| Alertmanager 0.35.1 | 127.0.0.1:39093 | bản sao `alertmanager.yml` chỉ đổi đường dẫn file secret (secret giả) và thêm `api_url: http://127.0.0.1:39999` cho Telegram (cách của `docs/reports/drill-s4-10.md`); route, grouping, inhibition, template giữ nguyên |
| Receiver giả | 127.0.0.1:39999 | `packages/dev-tools/src/alert-receiver.ts` (giả Telegram Bot API và healthchecks.io), ghi JSON lines |
| Loki 3.7.11 | 127.0.0.1:33100 (gRPC 39096, giả định) | `observability/loki/loki.yaml`, `-config.expand-env=true` |
| Alloy 1.23.0 | 127.0.0.1:39145 (giả định) | `observability/alloy/files.alloy`, `LOG_DIR` = thư mục log của app |
| Grafana 13.3.3 | 127.0.0.1:33001 | provisioning và dashboard của repo (`GF_PATHS_PROVISIONING`, `GRAFANA_DASHBOARDS_PATH`), mật khẩu admin ngẫu nhiên |
| blackbox_exporter 0.30.0 | 127.0.0.1:39115 | `observability/blackbox/blackbox.yml` |
| postgres_exporter 0.21.1, redis_exporter 1.100.0 | 127.0.0.1:39187, 39121 (giả định, brief không ghi) | `DATA_SOURCE_URI` tới 55440 `flashmart_test`, `REDIS_ADDR` tới 56380 |

- Traffic: k6 `baseline.js` 40 phút từ 06:56:28 UTC qua Caddy 8180; synthetic `synthetic-checkout.js` mỗi 120 giây (vòng lặp PowerShell giống `loadtest/synthetic-runner.sh`, remote write vào 39090).

## 2. Sprint 2

| Task | Kiểm tra | Kết quả thật |
|---|---|---|
| S2-01 | `/api/v1/targets` | 18/18 target `up` (16 job; node, cAdvisor không có target vì chỉ chạy trên Linux/Docker), mỗi target có `env=local` và `service=<job>`; probe mang `service` của service được probe |
| S2-02 | Truy vấn exporter | postgres, redis, caddy có dữ liệu (`check:dashboards` Dependencies đủ panel). node_exporter, cAdvisor: không kiểm được ở đây (chỉ có bản Linux, cần Docker) |
| S2-03 | 83 tên recording rule, `count({__name__="<rule>"})` | 71 có dữ liệu; 12 không có đều là rule của node_exporter và cAdvisor (`instance:node_*`, `name:container_*`). Dashboard dùng recording rule: `check:dashboards` tĩnh pass |
| S2-04 | Dừng Grafana, xoá hẳn thư mục data (`GF_PATHS_DATA`), khởi động lại | Trước: 8 dashboard trong thư mục FlashMart, datasource `prometheus` và `loki` `readOnly=true`, `meta.provisioned=true`. Sau khi xoá data: lại đủ 8 dashboard và 2 datasource. Xoá volume Docker thật: không kiểm được (không Docker), thư mục data là tương đương |
| S2-05 | `check:dashboards -- --grafana-url http://127.0.0.1:33001 --from now-15m` (k6 baseline đang chạy) | exit 0, "152 queries: 122 with data, 30 without; 0 failure(s)". 30 không dữ liệu: 18 panel node/cAdvisor, 8 annotation "Chaos faults" (không bật chaos), "5xx per second by route" và "Errors per second by service" (không có lỗi), 3 panel job của worker vì biến mặc định `service=api`; lượt `--var service=worker`: 3 panel job có dữ liệu |
| S2-06 | `prometheus_tsdb_head_series`, `topk(5, count by (__name__) (...))` | 17 017 series (stack có thêm Loki, Alloy, Alertmanager so với báo cáo `docs/reports/cardinality-sprint-2.md`). Top 5: `redis_commands_latencies_usec_bucket` 487, `service_query_le:flashmart_db_query_duration_seconds_bucket:rate5m` 364, `flashmart_db_query_duration_seconds_bucket` 364, `loki_response_message_bytes_bucket` 320, `loki_request_message_bytes_bucket` 320. Mẫu mỗi scrape lớn nhất: loki 2 867, grafana 2 270, prometheus 1 633 |
| S2-07 | `docs/learning/promql.md` có | Tiêu chí "bạn tự viết được" là việc học của owner: không kiểm được bởi tester |
| S2-08 | Hai target giả trong job `api` (`scrape-limit-target.ts --series 5000` port 39199, `--labels 30` port 39198) | 39199 `down` "sample limit exceeded"; 39198 `down` "label_limit exceeded (... number of labels: 35, limit: 20)"; api thật 9502 vẫn `up`; vẫn 18 target `up`, `/-/ready` 200. `ScrapeSampleLimitHit` firing sau 12 giây và tới receiver giả (mục 4). Gỡ target giả trước khi `ServiceDown` (2 phút) bắn |

## 3. Sprint 3

| Task | Kiểm tra | Kết quả thật |
|---|---|---|
| S3-01 | `/ready`, `/config` | `ready` sau khoảng 20 giây; `retention_enabled: true`, `retention_period: 1w`, filesystem |
| S3-02 | `/loki/api/v1/labels`, giá trị `service` | Label chỉ có `container`, `env`, `service`; `service` = api, caddy, payment-mock, web, worker (mọi service chạy ở đây). Thu log qua Docker socket (`docker.alloy`): không kiểm được (không Docker), chỉ `alloy validate` exit 0 |
| S3-03 | `loki-streams.ts`, trước và khi traffic gấp đôi | `--since 10` với 1 baseline (Caddy 5,2 request/giây): 5 stream, mỗi service 1, exit 0. Thêm baseline thứ hai từ 07:08:11 (10,2 request/giây), `--since 3`: vẫn 5 stream, exit 0 |
| S3-04 | `alloy-redaction.ts --alloy <alloy.exe>` và một dòng thật qua Alloy đang chạy | Script: exit 0, "3 line(s) through pino and Alloy: no e-mail or phone of the fake buyer left" (lớp 1 pino `[REDACTED]`, lớp 2 Alloy `[EMAIL]`, `[PHONE]`). Dòng thật ghi vào `LOG_DIR/qaredact.log` có `buyer.fake@example.com` và `0912345678`: Loki lưu `mail to [EMAIL] phone [PHONE] failed`, `request_id` là structured metadata, không phải label |
| S3-05 | `max-size`, `max-file` của Docker | Không kiểm được ở đây (cần Docker): chỉ đọc `compose.yaml` và `tools.yaml` có `x-logging` `json-file` `max-size: 10m`, `max-file: '3'`; `docker-compose config` exit 0 |
| S3-06 | Dashboard Logs, link từ metrics | `check:dashboards` kiểm mọi link giữa dashboard (uid, `var-`) và LogQL chỉ chọn stream theo `env`, `service`, `container`: 0 problem. Dashboard Logs có dữ liệu khi chạy live. Bấm link trong trình duyệt: không làm (chỉ kiểm bằng API) |
| S3-07 | `docs/learning/logql.md` có | Như S2-07, việc học của owner |
| S3-08 | `/config` của Loki, dashboard Telemetry usage | `ingestion_rate_mb: 4`, burst 8, `per_stream_rate_limit: 1MB`, `max_global_streams_per_user: 500`, `max_label_names_per_series: 5`, `max_line_size: 256KB`, `max_structured_metadata_entries_count: 16`. Telemetry usage: 11/11 truy vấn có dữ liệu (series, mẫu mỗi giây, byte và dòng log theo service) |
| S3-09 | `docs/telemetry-policy.md` | Có; TL đã review và chấp nhận (D47) |

Một đơn theo `request_id` (LogQL `{env="local"} | request_id="qa3-e2e-65074bed8f1a"`): 11 dòng từ api (`order.created`, `order.paid`), caddy, payment-mock (`payment.session.created`, `payment.callback.delivered`), worker (`job.completed`, `email.sent`).

Câu LogQL của AC S1-14 ("tra được ai đổi giá lúc nào"): `{env="local", service="api"} | json | event="admin.product.updated" | line_format "{{.time}} {{.actor_username}} {{.product_sku}} {{.old_price_vnd}} -> {{.new_price_vnd}}"` trả `2026-12-22T06:52:37.171Z admin FM-0002 490000 -> 491111`.

## 4. Sprint 4

Thời gian theo UTC, ngày 22/12/2026. Receiver giả ghi mọi tin vào `received.jsonl`; không có request nào tới Telegram hay healthchecks.io thật.

| Task | Kiểm tra | Kết quả thật |
|---|---|---|
| S4-01 | `docs/slo.md` | Có SLI, bảng SLO, recording rule, burn rate, chính sách error budget, giới hạn lab (khớp plan mục 7); TL đã dùng nó trong D50 |
| S4-02 | `promtool test rules` (12 file), dashboard SLO | 12 SUCCESS (`sprint-1-wave-2.md` mục 4). Burn rate nhiều cửa sổ: 1 giờ và 5 phút (14,4), 6 giờ và 30 phút (6) |
| S4-03 | `promtool check rules --lint=all --lint-fatal`; danh sách alert plan mục 6 so với rule | exit 0; 32 alert trong rule, đủ mọi alert của plan mục 6 (thêm `NodeExporterDown`, dùng cho inhibition); mỗi alert có `severity`, `runbook_url`, `dashboard_url` (`check:alerts` 0 problem). `CheckoutSuccessRateLow` bắn với traffic baseline bình thường: BUG-008 |
| S4-04 | Đột biến: bản sao rule ở `%TEMP%`, `PostgresDown` `pg_up == 0` → `== 2` | `promtool test rules dependencies.alerts.test.yml` exit 1, "FAILED: alertname: PostgresDown"; rule thật không đổi. `observability.yml` chạy `check rules` và `test rules`; lượt CI thật trên GitHub: không kiểm được |
| S4-05 | Tin tới receiver giả qua tích hợp Telegram của Alertmanager | `chat_id`, `parse_mode=HTML`, `disable_web_page_preview`; nội dung: FIRING/RESOLVED, tên alert, severity, env, summary, description, "since ... UTC", link Runbook (`.../docs/runbooks/<alert>.md`) và Dashboard (`http://localhost:3001/d/<uid>?var-env=local`). Grouping theo `alertname, env`; inhibition: xem S4-10 và S4-08. Tin thật tới Telegram: không kiểm được (tài khoản của owner) |
| S4-06 | Watchdog, rồi dừng Alertmanager | Watchdog chỉ tới `/hc/<uuid>` (route `healthchecks-heartbeat`), mỗi phút một ping, 0 tin Telegram nào có Watchdog. Dừng Alertmanager 07:27:10: 0 ping trong 3 phút 35 giây, `up{job="alertmanager"} = 0`; chạy lại: ping đầu 07:30:45. Bước "healthchecks.io báo Telegram khi mất heartbeat": không kiểm được (tài khoản healthchecks.io và Telegram của owner) |
| S4-07 | Runbook | 32/32 alert có `docs/runbooks/<alert>.md` (`check:alerts`). Link trỏ tới `github.com/Chibao78-code/devops4/blob/main/...`: mở trên GitHub chưa kiểm được (chưa publish) |
| S4-08 | Dừng web 07:11:10 | `ProbeFailed` của `http://127.0.0.1:8180/` (qua Caddy) và của `/healthz` web firing sau 3 phút; `ServiceDown` web firing sau 2 phút; receiver nhận FIRING ServiceDown và FIRING ProbeFailed (gateway); ProbeFailed của `/healthz` web bị `ServiceDown` chặn (`suppressed`, cùng `service`) |
| S4-09 | Dashboard SLO, `slo:error_budget_remaining:ratio_rate30d` | Dashboard SLO 14/14 truy vấn có dữ liệu. Budget lúc 07:15:00 là 1 cho cả 5 SLO; sau khi tắt PostgreSQL: browse_availability -9,61, checkout_availability -4,15, payment_confirmation 0,70 (âm vì Prometheus local mới có 25 phút dữ liệu trong cửa sổ 30 ngày, slo.md mục 6) |
| S4-10 | `pg_ctl stop` instance `tester` 07:15:38, chạy lại 07:21:47 | Trong lúc tắt: 1 tin duy nhất, FIRING PostgresDown lúc 07:17:05 (MTTD 1 phút 27 giây). Prometheus có thêm JobsFailing, ProbeFailed, SyntheticCheckoutFailing, CheckoutSuccessRateLow, burn rate pending; Alertmanager giữ chúng `suppressed` (inhibition `PostgresDown` → `layer="app"`). RESOLVED PostgresDown 07:22:05. Sau đó 3 tin "dư âm": BrowseErrorBudgetBurnFast 07:22:42, JobsFailing 07:23:37, CheckoutErrorBudgetBurnFast 07:25:12 (D48 chưa có trong code: BUG-009) |
| S4-11 | Synthetic mỗi 120 giây; web dừng 07:11:10 | Lượt 07:11:56 và 07:13:56 exit 99 (thất bại 1, 2 lần liền); `SyntheticCheckoutFailing` firing 07:14:13, tới receiver. Trước đó mọi lượt exit 0. Chạy trên monitoring host qua CloudFront: không kiểm được (Sprint 5, AWS) |
| S4-12 | `docs/incident-policy.md` | Có SEV1 đến SEV3, vai trò (incident commander, ops, comms), leo thang sau 15 phút, kênh Telegram sự cố, mẫu thông báo nội bộ và cho khách hàng, bước sau game day |
| S4-13 | 15 lần đăng nhập sai; 2 đợt 8 callback chữ ký sai | `AdminLoginFailuresHigh` firing 07:08:48 ngay đợt đầu, tới receiver. `PaymentSignatureInvalidSpike` không bắn ở đợt đầu (counter chưa được khởi tạo, `increase = 0`), chỉ bắn ở đợt hai (07:10:18): BUG-007 (S2). Unit test promtool và runbook có cho cả hai |

Alert đã thấy tới receiver giả (có `runbook_url` và `dashboard_url`): ScrapeSampleLimitHit, CheckoutSuccessRateLow, AdminLoginFailuresHigh, PaymentSignatureInvalidSpike, ServiceDown, SyntheticCheckoutFailing, ProbeFailed, PostgresDown, BrowseErrorBudgetBurnFast, JobsFailing, CheckoutErrorBudgetBurnFast, cùng các tin RESOLVED.

## 5. Bug

| Bug | Tóm tắt | Severity | Task | Trạng thái |
|---|---|---|---|---|
| [BUG-007](../bugs/BUG-007-api-callback-counter-not-initialised.md) | `flashmart_payment_callbacks_total` không khởi tạo label, đợt chữ ký sai đầu tiên không làm alert bắn | S2 | S4-13 | Mới |
| [BUG-008](../bugs/BUG-008-checkout-success-alert-fires-on-baseline.md) | `CheckoutSuccessRateLow` bắn với k6 baseline bình thường (baseline trả 1/3 đơn) | S3 | S4-03 | Mới |
| [BUG-009](../bugs/BUG-009-alerting-echo-alerts-after-recovery.md) | 3 tin "dư âm" sau khi PostgreSQL chạy lại; D48, D51, D52 chưa có trong code | S3 | S4-10 | Mới |

BUG-006 (gitleaks) thuộc S1-13: [sprint-1-wave-2.md](sprint-1-wave-2.md) mục 8.

## 6. Không kiểm được ở đây và lý do

- Cần Docker: node_exporter, cAdvisor (S2-02 và 12 recording rule, 18 panel Infrastructure), xoá volume Grafana thật (S2-04), Alloy qua Docker socket (S3-02), `max-size`/`max-file` của Docker (S3-05), entrypoint ghi secret của Alertmanager.
- Cần tài khoản của owner: tin thật tới Telegram (S4-05), healthchecks.io báo mất heartbeat (S4-06), mở link runbook trên GitHub (S4-07), lượt CI thật (S4-04), synthetic qua CloudFront (S4-11).
- Việc học của owner: S2-07, S3-07 ("bạn tự viết được"); tôi chỉ kiểm file có mặt.
- `LogPipelineErrors` không được kích hoạt (cần làm hỏng Loki trong lúc Alloy gửi); có unit test promtool.

## 7. Giả định

- Cổng không có trong brief: postgres_exporter 39187, redis_exporter 39121, Loki gRPC 39096, Alloy UI 39145, target giả 39198/39199 (cùng dải 39xxx của tester).
- Synthetic chạy mỗi 120 giây thay vì 300 giây để rút ngắn diễn tập; alert dựa trên số lần thất bại liên tiếp, không dựa trên khoảng thời gian.
- Alertmanager chạy bản sao config chỉ đổi đường dẫn secret và `api_url` (như `docs/reports/drill-s4-10.md`); secret giả, không phải token thật.

## 8. Câu hỏi cho TL

1. BUG-009: D48, D51, D52 có nằm trên một branch follow-up chưa gộp vào `feat/sprint-5` không? Nếu có, gộp rồi giao tester diễn tập lại.
2. BUG-008: đổi alert, đổi tỉ lệ thanh toán của baseline, hay đổi ngưỡng?

Câu hỏi cho product owner: không có.

## 9. Vấn đề ở plan, architecture, đặc tả, code

- Plan mục 6 (`CheckoutSuccessRateLow` < 80%) mâu thuẫn với architecture mục 11 (baseline 15% đơn, 5% thanh toán): BUG-008.
- architecture.md mục 7.2 nên ghi quy tắc "mọi counter có label cố định được khởi tạo bằng 0 lúc khởi động" và một test cho quy tắc đó; hiện chỉ một phần counter của api làm vậy (BUG-007).
- `promtool test rules` không bắt được BUG-007 vì chuỗi test luôn bắt đầu từ 0; một test tích hợp đọc `/metrics` ngay khi api khởi động sẽ bắt được.

## 10. Kết luận

S2-01 VERDICT: PASS
S2-02 VERDICT: PASS
S2-03 VERDICT: PASS
S2-04 VERDICT: PASS
S2-05 VERDICT: PASS
S2-06 VERDICT: PASS
S2-07 VERDICT: PASS
S2-08 VERDICT: PASS
S3-01 VERDICT: PASS
S3-02 VERDICT: PASS
S3-03 VERDICT: PASS
S3-04 VERDICT: PASS
S3-05 VERDICT: NOT VERIFIABLE HERE (cần Docker)
S3-06 VERDICT: PASS
S3-07 VERDICT: PASS
S3-08 VERDICT: PASS
S3-09 VERDICT: PASS
S4-01 VERDICT: PASS
S4-02 VERDICT: PASS
S4-03 VERDICT: PASS
S4-04 VERDICT: PASS
S4-05 VERDICT: PASS
S4-06 VERDICT: PASS
S4-07 VERDICT: PASS
S4-08 VERDICT: PASS
S4-09 VERDICT: PASS
S4-10 VERDICT: PASS
S4-11 VERDICT: PASS
S4-12 VERDICT: PASS
S4-13 VERDICT: FAIL

PASS ở S2-02, S2-04, S3-02, S4-04 đến S4-07, S4-11 là cho phần kiểm được ở đây; phần cần Docker hoặc tài khoản ghi ở mục 6. S4-03 và S4-10 đạt AC của plan nhưng còn BUG-008, BUG-009 (S3). S4-13 không đạt vì BUG-007 (S2).
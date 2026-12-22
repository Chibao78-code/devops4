# Báo cáo kiểm thử Sprint 2, 3, 4

> Bản nháp, viết dần theo bước 3 của đợt kiểm thử 3 (D41). Phần đã xong: stack giám sát native, S2, S3. Chưa xong: diễn tập S4.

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
| S3-03 | `loki-streams.ts --since 10` | 5 stream, mỗi service 1, exit 0 (không label lạ). Lượt traffic gấp đôi: mục 3.1 |
| S3-04 | `alloy-redaction.ts --alloy <alloy.exe>` và một dòng thật qua Alloy đang chạy | Script: exit 0, "3 line(s) through pino and Alloy: no e-mail or phone of the fake buyer left" (lớp 1 pino `[REDACTED]`, lớp 2 Alloy `[EMAIL]`, `[PHONE]`). Dòng thật ghi vào `LOG_DIR/qaredact.log` có `buyer.fake@example.com` và `0912345678`: Loki lưu `mail to [EMAIL] phone [PHONE] failed`, `request_id` là structured metadata, không phải label |
| S3-05 | `max-size`, `max-file` của Docker | Không kiểm được ở đây (cần Docker): chỉ đọc `compose.yaml` và `tools.yaml` có `x-logging` `json-file` `max-size: 10m`, `max-file: '3'`; `docker-compose config` exit 0 |
| S3-06 | Dashboard Logs, link từ metrics | `check:dashboards` kiểm mọi link giữa dashboard (uid, `var-`) và LogQL chỉ chọn stream theo `env`, `service`, `container`: 0 problem. Dashboard Logs có dữ liệu khi chạy live. Bấm link trong trình duyệt: không làm (chỉ kiểm bằng API) |
| S3-07 | `docs/learning/logql.md` có | Như S2-07, việc học của owner |
| S3-08 | `/config` của Loki, dashboard Telemetry usage | `ingestion_rate_mb: 4`, burst 8, `per_stream_rate_limit: 1MB`, `max_global_streams_per_user: 500`, `max_label_names_per_series: 5`, `max_line_size: 256KB`, `max_structured_metadata_entries_count: 16`. Telemetry usage: 11/11 truy vấn có dữ liệu (series, mẫu mỗi giây, byte và dòng log theo service) |
| S3-09 | `docs/telemetry-policy.md` | Có; TL đã review và chấp nhận (D47) |

Một đơn theo `request_id` (LogQL `{env="local"} | request_id="qa3-e2e-65074bed8f1a"`): 11 dòng từ api (`order.created`, `order.paid`), caddy, payment-mock (`payment.session.created`, `payment.callback.delivered`), worker (`job.completed`, `email.sent`).

Câu LogQL của AC S1-14 ("tra được ai đổi giá lúc nào"): `{env="local", service="api"} | json | event="admin.product.updated" | line_format "{{.time}} {{.actor_username}} {{.product_sku}} {{.old_price_vnd}} -> {{.new_price_vnd}}"` trả `2026-12-22T06:52:37.171Z admin FM-0002 490000 -> 491111`.

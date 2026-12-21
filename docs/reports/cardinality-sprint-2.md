# Rà soát cardinality, Sprint 2 (S2-06)

> Đo ngày 21/12/2026 trên máy local của dev-obs (Windows 11, không có Docker), bằng cấu hình trong Git (`observability/prometheus/prometheus.yml`, chạy native theo `observability/README.md`).
> Người đo: agent `dev-obs`, branch `obs/sprint-2`.

## 1. Điều kiện đo

| Mục | Giá trị |
|---|---|
| Prometheus | 3.17.0 (binary Windows chính thức), scrape 15 giây, rule 30 giây |
| Target đang chạy | api, worker, payment-mock (Node.js, code của `feat/sprint-1`, branch này không sửa `apps/*/src`), Caddy 2.11.9, postgres_exporter 0.21.1 (PostgreSQL 18.7), redis_exporter 1.100.0 (Redis 8.12), Prometheus, Grafana 13.3.3 |
| Không đo được | web (S1-09 chưa có trên branch), node_exporter và cAdvisor (chỉ chạy trên Linux). Ba job này sẽ thêm series khi chạy bằng Docker |
| Tải | k6 baseline 3 phút qua Caddy (22:40:08 tới 22:43:08), `WEB_PAGES=false`: 904 request (5,0 request/giây), 0% lỗi, p95 xem hàng 12,87 ms |

Cách đo (PromQL, chạy ở `http://127.0.0.1:19090`):

```promql
prometheus_tsdb_head_series                              # số series trong head block
count({__name__=~".+"})                                  # số series có mẫu trong 5 phút gần nhất
count by (job) ({__name__=~".+", job!=""})               # theo job
topk(10, count by (__name__) ({__name__=~".+"}))         # 10 metric nhiều series nhất
max by (job) (max_over_time(scrape_samples_post_metric_relabeling[15m]))   # mẫu mỗi lần scrape
count(count by (cmd) (redis_commands_latencies_usec_bucket))               # số giá trị của một label
```

`{__name__=~".+"}` chạm vào mọi series, nên chỉ dùng khi điều tra như ở đây, không đặt vào dashboard hay rule. Dashboard Meta-monitoring dùng `scrape_samples_post_metric_relabeling` (rẻ, có sẵn mỗi target) để xem số series từng job.

## 2. Tổng số series

| Thời điểm | `prometheus_tsdb_head_series` | Series truy vấn được | Trong đó do recording rule |
|---|---|---|---|
| Lúc chưa có tải (21:54) | 7 984 | 7 984 | 0 (rule chưa có) |
| Ngay sau k6 baseline (22:43) | 10 367 | 10 311 | 644 |
| Sau khi bỏ metric nội bộ của Grafana (22:57) | 13 630 (*) | 7 920 | 646 |

(*) Head block vẫn giữ các series đã ngừng nhận mẫu (series Grafana vừa bỏ, 3 000 series rỗng của bài thử S2-08) tới lần dọn head kế tiếp (tối đa 2 giờ). Chúng không có mẫu mới nên không truy vấn được và không tốn thêm. Con số cần theo dõi lâu dài là cột "truy vấn được".

Series theo job (sau k6, trước và sau khi bỏ metric nội bộ Grafana):

| Job | Trước | Sau | Ghi chú |
|---|---|---|---|
| grafana | 4 929 | 2 349 | Grafana 13 tự sinh rất nhiều metric, xem mục 3 |
| prometheus | 1 231 | 1 277 | Metric của chính Prometheus (TSDB, scrape, rule, engine) |
| redis | 1 178 | 1 198 | Tăng theo số lệnh Redis đã dùng |
| postgres | 872 | 870 | 284 series là `pg_settings_*` (mỗi tham số cấu hình một series) |
| worker | 544 | 589 | Phần lớn được tạo sẵn với giá trị 0 lúc khởi động |
| api | 451 | 465 | Tăng theo số tổ hợp route × status code và số tên truy vấn |
| caddy | 302 | 366 | Tăng theo số status code trả về |
| payment-mock | 176 | 176 | |

Mỗi service Node.js có khoảng 116 series mặc định của runtime (`nodejs_*`, `process_*`); mỗi chương trình Go (Caddy, exporter, Prometheus, Grafana) có thêm `go_*` và `process_*`.

## 3. Năm metric có nhiều series nhất (ngay sau k6)

Số series của một metric = tích số giá trị khác nhau của các label của nó (chỉ tính những tổ hợp đã thật sự xuất hiện).

| # | Metric | Series | Giải thích |
|---|---|---|---|
| 1 | `grafana_apiserver_request_duration_seconds_bucket` | 480 | Grafana 13 có một API server kiểu Kubernetes bên trong. Mỗi lời gọi được đo theo `group` (6), `resource` (11), `verb` (5), `scope` (3), `version` (4)... và mỗi tổ hợp có 24 bucket `le`. Không dashboard hay rule nào dùng |
| 2 | `grafana_feature_toggles_info` | 396 | Metric dạng "info": mỗi feature toggle của Grafana một series (label `name`), giá trị 1 cho 63 toggle đang bật, 0 cho phần còn lại. Không đổi theo thời gian, không ai dùng |
| 3 | `redis_commands_latencies_usec_bucket` | 353 | Histogram độ trễ theo lệnh Redis: label `cmd` có 52 giá trị (các lệnh BullMQ, cache, rate limit dùng: `evalsha`, `zadd`, `hmget`, `xadd`, `bzpopmin`...) × tối đa 17 bucket, redis_exporter chỉ xuất bucket có dữ liệu. Có giới hạn tự nhiên: tập lệnh của Redis, và app chỉ dùng vài chục lệnh |
| 4 | `grafana_apiserver_request_sli_duration_seconds_bucket` | 330 | Cùng nguồn với số 1: `resource` (8) × `verb` (4) × 22 bucket |
| 5 | `grafana_storage_server_grpc_request_duration_seconds_bucket` | 255 | Kho lưu trữ nội bộ của Grafana: 14 tổ hợp (`group`, `resource`, `method`, `list_path`) × `status_code` × 15 bucket |

Metric nhiều series nhất của chính FlashMart:

| Metric | Series | Giải thích |
|---|---|---|
| `flashmart_db_query_duration_seconds_bucket` | 221 (sau đó 260) | `query` là tên truy vấn cố định: api 12 tên, worker 5 rồi 8 tên (sau khi các job xác nhận đơn chạy) × 13 bucket (12 ngưỡng và `+Inf`). Chỉ tăng khi code có truy vấn mới |
| `service_query_le:flashmart_db_query_duration_seconds_bucket:rate5m` | 221 (sau đó 260) | Recording rule cộng bucket trên theo `env, service, query, le`. Ở local mỗi service có một instance nên rule không giảm được series nào; trên staging cũng vậy. Xem đề xuất ở mục 4 |
| `flashmart_queue_job_duration_seconds_bucket` | 180 | 5 queue × 3 `status` × 12 bucket. Worker tạo sẵn mọi tổ hợp với giá trị 0 lúc khởi động (để `increase()` thấy được lần lỗi đầu tiên), nên con số cố định |
| `http_server_request_duration_seconds_bucket` | 72 (sau đó 84) | api có 4 rồi 5 tổ hợp (`method`, `route`, `status_code`) × 12 bucket; payment-mock 2 tổ hợp. Baseline chỉ sinh 200/201; 404, 409, 429, 5xx và route admin sẽ thêm tổ hợp. Trường hợp xấu nhất của api: khoảng 12 route × 6 status × 12 bucket ≈ 860 series |
| `flashmart_inventory_available_units`, `flashmart_inventory_oversold_units` | 50 + 50 | Label `sku`: 50 sản phẩm seed, bản 1 không tạo thêm sản phẩm được |

Không có label nào chứa id, email, URL hay request id: route là route mẫu (`/api/orders/:id`), truy vấn là tên cố định, `sku` có giới hạn (architecture.md mục 7.1). Bài thử GD-5 ở mục 5 cho thấy điều gì xảy ra khi quy tắc này bị vi phạm.

## 4. Quyết định và đề xuất

| Việc | Quyết định |
|---|---|
| Metric nội bộ của Grafana (`grafana_apiserver_*`, `grafana_storage_server_*`, `grafana_feature_toggles_info`) | **Bỏ** bằng `metric_relabel_configs` (action `drop`) trong job `grafana`: mỗi lần scrape từ 4 925 còn 2 415 mẫu; số series truy vấn được giảm từ 10 311 xuống 7 920 (23%). Bước này chạy trước khi `sample_limit` đếm. Muốn xem lại thì bỏ dòng regex đó |
| `pg_settings_*` (284 series, giá trị cấu hình không đổi) | Giữ. Series không đổi giá trị nén rất tốt (khoảng 1 byte/mẫu), và `pg_settings_max_connections` cần cho alert PostgresConnectionsNearLimit. Nếu cần tiết kiệm (S3-09) thì giữ lại danh sách vài tham số bằng `keep` |
| `redis_latency_percentiles_usec` (156 series: 3 phân vị × 52 lệnh) | Giữ ở Sprint 2. Trùng thông tin với histogram `redis_commands_latencies_usec_bucket`; có thể bỏ khi lập ngân sách series (S3-09) |
| Recording rule dạng bucket (`*_le:*_bucket:rate5m`, 485 trong 646 series của rule) | Giữ: một rule bucket dùng chung cho nhiều phân vị (p50, p95, p99) và cho dashboard. Rule bucket của truy vấn database (260 series) chỉ phục vụ p95; nếu cần tiết kiệm thì viết p95 thẳng từ metric gốc và bỏ rule bucket |
| Giới hạn mỗi job (S2-08) | `sample_limit` gấp 2 đến 3 lần số mẫu lớn nhất mỗi job có thể có khi dùng bình thường (bảng dưới); `label_limit` 20 cho service, 25 đến 30 cho exporter |

| Job | Mẫu mỗi lần scrape (lớn nhất, sau k6) | `sample_limit` | Đã dùng |
|---|---|---|---|
| grafana | 2 423 (sau khi bỏ) | 6 000 | 40% |
| prometheus | 1 267 | 3 000 | 42% |
| redis | 1 188 | 3 000 | 40% |
| postgres | 860 | 2 500 | 34% |
| worker | 579 | 1 500 | 39% |
| api | 443 | 3 000 | 15% (để dành cho route admin, 4xx, 5xx: tối đa khoảng 1 500) |
| caddy | 356 | 2 000 | 18% |
| payment-mock | 166 | 1 000 | 17% |
| web, node, cadvisor | chưa đo | 3 000, 5 000, 5 000 | Ước lượng, đo lại khi có Docker |

## 5. Bài thử bùng nổ cardinality (S2-08, tập dượt GD-5)

Target giả `packages/dev-tools/src/scrape-limit-target.ts` mô phỏng bản release gắn `user_id` vào metric HTTP: 5 000 series `flashmart_cardinality_probe_total{route="/api/orders/:id", user_id="u0001"...}`. Nó được thêm vào job `api` cạnh api thật (22:48:44), cùng một target giả thứ hai có một series 30 label.

| Kết quả | Giá trị |
|---|---|
| api thật `127.0.0.1:9902` | `up` = 1, 440 mẫu |
| Target 5 000 series `127.0.0.1:19199` | `up` = 0, lỗi `sample limit exceeded`, `scrape_samples_scraped` = 5 001 trên giới hạn 3 000 |
| Target 30 label `127.0.0.1:19198` | `up` = 0, lỗi `label_limit exceeded (metric: flashmart_cardinality_probe_wide, number of labels: 35, limit: 20)`: 30 label của nó, `__name__` và 4 label target |
| Series của hai target giả truy vấn được | 0 |
| Các target khác | Vẫn `up`, số mẫu không đổi; Prometheus `/-/healthy` và `/-/ready` trả 200 |
| Head block | Tăng 3 000 series một lần lúc 22:49 (các mẫu Prometheus đã nhận trước khi chạm giới hạn, sau đó bị huỷ), rồi đứng yên |

Bài học: `sample_limit` không ngăn hoàn toàn chi phí, nhưng **chặn trên** chi phí ở mức giới hạn: target lỗi chỉ tốn tối đa `sample_limit` series rỗng trong bộ nhớ, thay vì toàn bộ số series nó phơi ra (5 000 ở đây, có thể là hàng trăm nghìn với `user_id` thật). Và nó chỉ làm hỏng chính target đó: dashboard thấy `up == 0` của đúng instance, các service khác vẫn được đo.

## 6. Việc còn lại

- Đo lại khi có Docker: node_exporter, cAdvisor (sau bộ lọc chỉ giữ project `flashmart`) và web; chỉnh `sample_limit` của ba job này theo số thật.
- S3-08, S3-09: dashboard mức dùng telemetry theo service và ngân sách series mỗi service, dựa trên các con số ở đây.
- Alert PrometheusTooManySeries (tăng hơn 50% trong 1 giờ) và ScrapeSampleLimitHit (S4-03) dùng `prometheus_tsdb_head_series` và `env:prometheus_target_scrapes_exceeded_sample_limit:rate5m` đã có.

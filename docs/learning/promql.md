# Bài tập PromQL trên metric của FlashMart (S2-07)

> Dành cho bạn (PO) tự luyện. Mỗi bài có đề, gợi ý, đáp án và **kết quả thật** đo ngày 21/12/2026 lúc 22:43, ngay sau một lần chạy k6 baseline 3 phút (khoảng 5 request/giây qua Caddy, chưa có web). Số của bạn sẽ khác, nhưng hình dạng kết quả giống.
> Làm bài trước, rồi mới mở đáp án. Viết lại từng truy vấn bằng tay, đừng copy.

## 0. Chạy truy vấn ở đâu

- Prometheus: `http://localhost:9090/query` (Compose) hoặc cổng bạn chạy binary. Tab **Table** cho kết quả tại một thời điểm, tab **Graph** cho khoảng thời gian.
- Grafana: **Explore**, chọn datasource Prometheus.
- Đang không có tải thì các `rate(...[5m])` gần như bằng 0. Chạy k6 trước (`loadtest/README.md`) hoặc chọn thời điểm có tải.

Vài khái niệm cần nhớ trước khi làm:

| Khái niệm | Nghĩa |
|---|---|
| Series | Một tên metric cộng một bộ label cụ thể, ví dụ `up{job="api", instance="api:9402"}`. Mỗi series là một dãy (thời điểm, giá trị) |
| Counter | Chỉ tăng (hoặc về 0 khi process khởi động lại). Tên kết thúc bằng `_total`. Giá trị tuyệt đối ít ý nghĩa; thứ cần xem là tốc độ tăng |
| Gauge | Lên xuống tự do: tồn kho, số job đang chờ, RAM |
| Histogram | Đếm quan sát theo "bucket" `le` (nhỏ hơn hoặc bằng). Gồm `_bucket{le=...}`, `_sum`, `_count` |
| Instant vector | Mỗi series một giá trị tại một thời điểm: `up` |
| Range vector | Mỗi series nhiều giá trị trong một khoảng: `up[5m]`. Chỉ dùng làm đầu vào cho hàm như `rate()` |

## Phần 1: chọn series

### Bài 1. Target nào đang sống?

Đề: liệt kê mọi target Prometheus đang scrape và trạng thái của chúng; rồi chỉ những target đang chết.

<details><summary>Đáp án</summary>

```promql
up
up == 0
```

Kết quả thật: `up` có 8 series (api, worker, payment-mock, caddy, postgres, redis, prometheus, grafana), tất cả bằng 1; `up == 0` không trả series nào. Toán tử so sánh không có `bool` là **bộ lọc**: giữ series thoả điều kiện, bỏ phần còn lại. `up` do Prometheus tự tạo mỗi lần scrape (1 = scrape được, 0 = không), không phải do app phát. Alert ServiceDown (plan mục 6) chính là `up == 0` kéo dài 2 phút.
</details>

### Bài 2. Instant vector và range vector

Đề: xem tổng số đơn đã tạo của api, rồi xem các mẫu của nó trong 1 phút gần nhất.

<details><summary>Đáp án</summary>

```promql
flashmart_orders_created_total
flashmart_orders_created_total[1m]
```

Kết quả thật: 121 đơn; 4 mẫu trong 1 phút (scrape 15 giây một lần). Range vector không vẽ được lên Graph; nó là nguyên liệu cho `rate()`, `increase()`, `max_over_time()`... Con số 121 tự nó không nói gì: api khởi động lại thì nó về 0. Vì vậy bài sau dùng `rate()`.
</details>

## Phần 2: rate, irate, increase

### Bài 3. Bao nhiêu đơn mỗi phút?

Đề: tốc độ tạo đơn trung bình trong 5 phút gần nhất, theo giây rồi theo phút.

Gợi ý: `rate()` trả đơn vị "mỗi giây".

<details><summary>Đáp án</summary>

```promql
rate(flashmart_orders_created_total[5m])
rate(flashmart_orders_created_total[5m]) * 60
```

Kết quả thật: 0,417 đơn/giây, tức 25,0 đơn/phút. Khớp với k6 baseline: 3 đơn mỗi 4 giây = 0,75 đơn/giây trong lúc chạy, nhưng cửa sổ 5 phút còn chứa gần 2 phút chưa có tải, nên trung bình thấp hơn. Bài học: `rate(x[5m])` là **trung bình của cả 5 phút**, nên nó phản ứng chậm với thay đổi và mượt.
</details>

### Bài 4. Bao nhiêu đơn trong 3 phút chạy k6?

Đề: số đơn tăng thêm trong 3 phút gần nhất.

<details><summary>Đáp án</summary>

```promql
increase(flashmart_orders_created_total[3m])
```

Kết quả thật: 128,26. Không phải số nguyên vì `increase()` = `rate()` × số giây của cửa sổ, và Prometheus **ngoại suy** tới hai mép cửa sổ (mẫu đầu và cuối không nằm đúng mép). Muốn số chính xác từng đơn thì đếm trong database hoặc log; metric dành cho xu hướng.
</details>

### Bài 5. rate hay irate?

Đề: so sánh số request mỗi giây của api tính bằng `rate` và bằng `irate` trên cùng cửa sổ 5 phút. Khi nào dùng cái nào?

<details><summary>Đáp án</summary>

```promql
sum(rate(http_server_request_duration_seconds_count{service="api"}[5m]))
sum(irate(http_server_request_duration_seconds_count{service="api"}[5m]))
```

Kết quả thật: `rate` 2,81 request/giây, `irate` 4,93. `irate` chỉ dùng **hai mẫu cuối** trong cửa sổ (tốc độ tức thời, ở đây 15 giây cuối lúc k6 còn chạy đủ tải), còn `rate` lấy trung bình cả 5 phút. `irate` hợp với biểu đồ zoom ngắn cần thấy gai nhọn; **không** dùng cho alert hay recording rule, vì một lần scrape trễ hay một gai ngắn sẽ làm nó nhảy.
</details>

### Bài 6. Counter bị reset

Đề: lúc 22:41:52 worker được "deploy" lại (khởi động với version `0.2.1-obs`). Counter `flashmart_queue_job_duration_seconds_count{queue="business-metrics", status="completed"}` (số lần chạy job tính metric nghiệp vụ, 2 lần mỗi phút) về 0. Tính số lần chạy trong 10 phút quanh lúc đó bằng `delta()` và bằng `increase()`. Cái nào đúng?

<details><summary>Đáp án</summary>

```promql
resets(flashmart_queue_job_duration_seconds_count{queue="business-metrics", status="completed"}[10m])
delta(flashmart_queue_job_duration_seconds_count{queue="business-metrics", status="completed"}[10m])
increase(flashmart_queue_job_duration_seconds_count{queue="business-metrics", status="completed"}[10m])
```

Kết quả thật lúc 22:45: `resets` = 1 (giá trị thô: 125 lúc 22:42:00, 0 lúc 22:42:15); `delta` = −107,7, vô nghĩa; `increase` = 20,5, đúng (khoảng 2 lần/phút × 10 phút). `rate()` và `increase()` hiểu rằng counter giảm nghĩa là process đã khởi động lại, nên cộng nối tiếp. `delta()` chỉ dành cho gauge.
</details>

## Phần 3: gộp bằng sum by

### Bài 7. Request mỗi giây theo service

Đề: số request HTTP mỗi giây của từng service (không quan tâm route, method, status).

Gợi ý: `rate` trước, `sum` sau.

<details><summary>Đáp án</summary>

```promql
sum by (service) (rate(http_server_request_duration_seconds_count[5m]))
```

Kết quả thật: api 2,81, payment-mock 0,56. Luôn `sum(rate(...))`, không bao giờ `rate(sum(...))`: `rate()` phải chạy trên từng counter để nhận ra lúc một counter bị reset; cộng các counter trước thì một lần reset trông như tổng bị tụt và kết quả sai. `by (service)` giữ lại label `service`, bỏ các label khác (`route`, `status_code`, `instance`...). Ngược lại là `without (...)`.
</details>

### Bài 8. Tỉ lệ lỗi 5xx của api

Đề: tỉ lệ request của api trả status 5xx trong 5 phút. Nếu kết quả rỗng thì vì sao, và sửa thế nào để ra 0?

<details><summary>Đáp án</summary>

```promql
sum(rate(http_server_request_duration_seconds_count{service="api", status_code=~"5.."}[5m]))
/
sum(rate(http_server_request_duration_seconds_count{service="api"}[5m]))
```

Kết quả thật: **rỗng**, vì trong lần chạy không có request 5xx nào, nên không có series nào khớp `status_code=~"5.."`; `sum()` của tập rỗng là rỗng, chia cho gì cũng rỗng. Sửa:

```promql
(sum(rate(http_server_request_duration_seconds_count{service="api", status_code=~"5.."}[5m])) or vector(0))
/
sum(rate(http_server_request_duration_seconds_count{service="api"}[5m]))
```

ra 0. Recording rule `service:http_errors:rate5m` dùng cùng ý tưởng (`or 0 * ...`). `=~` là so khớp regex, luôn khớp **toàn bộ** giá trị label: `5..` là ba ký tự bắt đầu bằng 5.
</details>

### Bài 9. Ba route bận nhất

Đề: ba (method, route) của api có nhiều request nhất.

<details><summary>Đáp án</summary>

```promql
topk(3, sum by (method, route) (rate(http_server_request_duration_seconds_count{service="api"}[5m])))
```

Kết quả thật: `GET /api/public/products/:id` 1,69/giây, `GET /api/public/products` 0,57, `POST /api/orders` 0,42. Đúng tỉ lệ của k6 (3/4 lượt xem là trang sản phẩm). Label `route` là route **mẫu** (`:id`), không phải URL thật: nếu là URL thật thì mỗi sản phẩm một series (xem Phần 6).
</details>

## Phần 4: histogram_quantile

### Bài 10. p95 độ trễ của api

Đề: 95% request của api nhanh hơn bao nhiêu giây (trong 5 phút)? Rồi theo từng route. Thử bỏ `le` khỏi `by (...)` và giải thích kết quả.

<details><summary>Đáp án</summary>

```promql
histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{service="api"}[5m])))
histogram_quantile(0.95, sum by (route, le) (rate(http_server_request_duration_seconds_bucket{service="api"}[5m])))
```

Kết quả thật: p95 của cả api 0,258 giây; theo route: sản phẩm 0,005 giây, danh sách 0,008, callback thanh toán 0,010, **đặt hàng 0,464** (mỗi đơn gọi payment-mock tạo phiên; trong lần chạy có bật chaos thêm 300 ms vào payment-mock). Bỏ `le` thì kết quả rỗng: `histogram_quantile` cần các bucket `le` của cùng một nhóm để nội suy. Luôn giữ `le` trong `by (...)`.

`histogram_quantile` nội suy tuyến tính bên trong bucket, nên kết quả là ước lượng; độ chính xác phụ thuộc vào ranh giới bucket (architecture.md mục 7.1: 0,005 ... 10 giây).
</details>

### Bài 11. SLI "xem hàng nhanh"

Đề: tỉ lệ request `GET /api/public/products/:id` xử lý dưới 250 ms (SLO 95%, plan mục 7). Thử thêm `le="1"` và `le="1.0"`: cái nào có series?

<details><summary>Đáp án</summary>

```promql
sum(rate(http_server_request_duration_seconds_bucket{service="api", route="/api/public/products/:id", le="0.25"}[5m]))
/
sum(rate(http_server_request_duration_seconds_count{service="api", route="/api/public/products/:id"}[5m]))
```

Kết quả thật: 1 (100% dưới 250 ms). Bucket `le="0.25"` đếm số request ≤ 0,25 giây, `_count` đếm tất cả, nên tỉ lệ là chính xác, không phải ước lượng như `histogram_quantile`. Đây là lý do plan chọn ngưỡng SLO trùng ranh giới bucket.

`count(http_server_request_duration_seconds_bucket{le="1"})` rỗng, `{le="1.0"}` có 6 series: **Prometheus 3 lưu `le` dạng số thực** (`1.0`, `120.0`) dù app ghi `le="1"`. Recording rule của dự án dùng `le="1.0"` và `le="120.0"`.
</details>

### Bài 12. Cổng thanh toán có chậm không?

Đề: p95 thời gian api gọi payment-mock để tạo phiên thanh toán (đo ở phía api).

Gợi ý: metric `flashmart_http_client_request_duration_seconds`, label `target`, `operation`.

<details><summary>Đáp án</summary>

```promql
histogram_quantile(0.95, sum by (le) (rate(flashmart_http_client_request_duration_seconds_bucket{target="payment-mock", operation="create_session"}[5m])))
```

Kết quả thật: 0,464 giây, gần bằng p95 của `POST /api/orders` ở bài 10: thời gian đặt hàng chủ yếu là chờ cổng thanh toán. Alert PaymentProviderDegraded (plan mục 6) dùng đúng số này (> 3 giây). Trong GD-2, bạn sẽ thấy nó tiến tới 10 giây (timeout của api).
</details>

## Phần 5: recording rule

### Bài 13. Rule thay cho truy vấn thô

Đề: tìm recording rule cho "request mỗi giây theo service" trong `observability/prometheus/rules/red.rules.yml`, truy vấn nó cho api và so với bài 7. Giải thích tên `service:http_requests:rate5m`.

<details><summary>Đáp án</summary>

```promql
service:http_requests:rate5m{service="api"}
```

Kết quả thật: 2,34 (bài 7 ra 2,81 với cùng thời điểm). Khác nhau vì rule được tính 30 giây một lần và lưu lại: giá trị đọc ra là lần tính gần nhất (có thể trước đó tới 30 giây), lúc tải đang đổi nhanh. Tên theo quy ước `level:metric:operations`: giữ label `service` (level), đếm request HTTP (metric), là `rate` trên 5 phút (operation). Lợi ích: dashboard và alert đọc một series đã tính sẵn thay vì mỗi lần quét mọi bucket; mọi nơi dùng cùng một định nghĩa.
</details>

### Bài 14. Viết một rule và test nó

Đề: viết recording rule "số đơn được thanh toán mỗi giây" và một test `promtool` cho nó: counter tăng 1 mỗi 15 giây thì rule phải ra khoảng 0,0667.

<details><summary>Đáp án</summary>

Rule (đã có trong `business.rules.yml`):

```yaml
- record: env:flashmart_orders_paid:rate5m
  expr: sum by (env) (rate(flashmart_orders_paid_total[5m]))
```

Test (trích `tests/business.rules.test.yml`):

```yaml
- interval: 15s
  input_series:
    - series: 'flashmart_orders_paid_total{env="local",service="api",job="api",instance="api:9402"}'
      values: '0+1x160'
  promql_expr_test:
    - expr: env:flashmart_orders_paid:rate5m
      eval_time: 30m
      exp_samples:
        - labels: 'env:flashmart_orders_paid:rate5m{env="local"}'
          value: 0.06666666666666667
```

Chạy: `promtool test rules observability/prometheus/tests/business.rules.test.yml`. `0+1x160` nghĩa là bắt đầu từ 0, mỗi bước cộng 1, 160 bước. Kết quả thật trên dữ liệu k6: `env:flashmart_orders_paid:rate5m * 60` = 8,25 đơn được trả tiền mỗi phút (k6 trả tiền 1 trong 3 đơn, khoảng 25 đơn/phút).
</details>

## Phần 6: cardinality

### Bài 15. Prometheus đang giữ bao nhiêu series?

Đề: tổng số series, rồi số series theo job, rồi 5 metric nhiều series nhất.

<details><summary>Đáp án</summary>

```promql
prometheus_tsdb_head_series
count by (job) ({__name__=~".+"})
topk(5, count by (__name__) ({__name__=~".+"}))
```

Kết quả thật (22:43): 10 365 series; Grafana một mình gần 5 000. Phân tích đầy đủ ở `docs/reports/cardinality-sprint-2.md`. Hai truy vấn sau chạm vào mọi series nên chỉ dùng khi điều tra, không đặt vào dashboard.
</details>

### Bài 16. Vì sao histogram tốn series?

Đề: `http_server_request_duration_seconds_bucket` của api có bao nhiêu series? Tách ra: bao nhiêu tổ hợp (method, route, status_code), bao nhiêu giá trị `le`?

<details><summary>Đáp án</summary>

```promql
count(http_server_request_duration_seconds_bucket{service="api"})
count(count by (method, route, status_code) (http_server_request_duration_seconds_bucket{service="api"}))
count(count by (le) (http_server_request_duration_seconds_bucket{service="api"}))
```

Kết quả thật: 48 = 4 tổ hợp × 12 giá trị `le` (11 ranh giới và `+Inf`). Số series của một metric là **tích** số giá trị của các label. Thêm một status mới (ví dụ 409 hết hàng) cho một route là thêm 12 series bucket, cộng `_sum` và `_count`.
</details>

### Bài 17. Nếu ai đó thêm label user_id

Đề: một bản release gắn `user_id` vào metric HTTP (game day GD-5). Với 10 000 người dùng, 4 tổ hợp route × status như bài 16, metric bucket sẽ có bao nhiêu series? Prometheus làm gì?

<details><summary>Đáp án</summary>

10 000 × 4 × 12 = 480 000 series chỉ riêng `_bucket`, so với 48 hôm nay. Mỗi series tốn bộ nhớ trong head block và chỉ mục, nên Prometheus có thể hết RAM. Bảo vệ của dự án là `sample_limit` mỗi job (S2-08): api được tối đa 3 000 mẫu mỗi lần scrape; vượt thì **cả lần scrape đó bị bỏ**, `up` của đúng target đó về 0, các target khác vẫn được scrape. Bài thử với target giả 5 000 series `user_id` có trong báo cáo cardinality mục 5. Truy vấn để nhận ra:

```promql
up == 0
scrape_samples_post_metric_relabeling / scrape_sample_limit > 1
```

`sample_limit` đếm số mẫu còn lại sau `metric_relabel_configs`, nên chia `scrape_samples_post_metric_relabeling` chứ không chia `scrape_samples_scraped` (đếm trước khi drop): job grafana và cadvisor có luật drop, số trước khi drop có thể vượt giới hạn trong khi Prometheus vẫn nhận lần scrape (AUD-obs-01).

Quy tắc của dự án (architecture.md mục 7.1): không dùng id, email, URL, request id làm label; những thứ đó vào log (Sprint 3).
</details>

## Phần 7: ghép hai metric (bài thêm)

### Bài 18. Mỗi service đang chạy version nào?

Đề: hiện `up` của mỗi target kèm version và commit lấy từ `flashmart_build_info`.

<details><summary>Đáp án</summary>

```promql
up * on (instance) group_left (version, commit) flashmart_build_info
```

Kết quả thật: worker `0.2.1-obs` (`d29ec2d`, vừa deploy lại), api và payment-mock `0.2.0-obs` (`7c5b411`). `on (instance)` ghép hai bên theo label `instance`; `group_left (version, commit)` chép hai label đó từ bên phải sang kết quả. Chỉ ra 3 series: các target khác không phát `flashmart_build_info`. Annotation "Deploys" trên dashboard dựa vào chính metric này.
</details>

### Bài 19. SLI còn cách mục tiêu bao xa?

Đề: lấy SLI 5 phút trừ mục tiêu của từng SLO (recording rule `slo:sli:ratio_rate5m` và `slo:objective:ratio`).

<details><summary>Đáp án</summary>

```promql
slo:sli:ratio_rate5m - on (slo) group_left () slo:objective:ratio
```

Kết quả thật: mọi SLO dương, ví dụ `browse_availability` +0,005 (SLI 100% so với mục tiêu 99,5%), `payment_confirmation` +0,0066 (SLI 99,66% so với 99%). Âm nghĩa là 5 phút vừa qua dưới mục tiêu. `slo:objective:ratio` không có label `env`, nên phải ghép theo `slo` và dùng `group_left`. Error budget và burn rate (mức tiêu budget) là Sprint 4.
</details>

## Tự kiểm tra

Bạn đã nắm Sprint 2 nếu tự viết được, không nhìn đáp án:

1. Số đơn đã thanh toán mỗi phút trong 10 phút gần nhất.
2. p99 thời gian một job `email` chạy.
3. Tỉ lệ lỗi của lời gọi `create_session`, kể cả timeout, ra 0 khi không có lỗi.
4. Số series của metric `flashmart_queue_jobs` và vì sao là con số đó (gợi ý: 5 queue × 4 state).

# Bài tập LogQL trên log của FlashMart (S3-07)

> Dành cho bạn (PO) tự luyện, tiếp theo `promql.md`. Mỗi bài có đề, gợi ý, đáp án và **kết quả thật** đo ngày 22/12/2026 trên lần chạy thật của Sprint 3 (bước 11): api, payment-mock, worker, Caddy chạy bằng binary trên Windows, ghi log ra file; Alloy (`observability/alloy/files.alloy`) đọc file và đẩy vào Loki; k6 `baseline.js` 4 phút (khoảng 5 request/giây), rồi hai `baseline.js` cùng lúc 4 phút (khoảng 10 request/giây). Khoảng thời gian của các kết quả: 03:25 đến 03:34 UTC. Số của bạn sẽ khác, nhưng hình dạng kết quả giống.
> Làm bài trước, rồi mới mở đáp án. Viết lại từng truy vấn bằng tay, đừng copy.

## 0. Chạy truy vấn ở đâu

- Grafana: **Explore**, chọn datasource **Loki**. Nút **Label browser** liệt kê label và giá trị. Chế độ **Code** để gõ LogQL.
- Dashboard `FlashMart / Logs` dùng chính các truy vấn kiểu này; bấm vào tiêu đề panel, **Explore**, để xem truy vấn của nó.
- API của Loki (không cần Grafana): `http://127.0.0.1:3100/loki/api/v1/query_range?query=...` (Compose) hoặc cổng bạn chạy binary (dev-obs dùng 13100).

Vài khái niệm cần nhớ trước khi làm:

| Khái niệm | Nghĩa |
|---|---|
| Stream | Một bộ label cụ thể, ví dụ `{env="local", service="api", container="api"}`. Loki lưu và đánh index theo stream; nội dung dòng log **không** được đánh index |
| Label | Chỉ có `env`, `service`, `container` (S3-02). Mỗi giá trị mới của label tạo stream mới |
| Structured metadata | Cặp khoá, giá trị đi kèm từng dòng nhưng không tạo stream: `request_id`, `order_id` (Alloy gắn, S3-03) và `detected_level` (Loki tự tính từ trường `level`) |
| Stream selector | Phần `{...}` đầu truy vấn, bắt buộc. Chỉ chọn theo label |
| Pipeline | Các bước sau selector, nối bằng `|`: lọc chữ (`|=`, `!=`, `|~`), parse (`| json`), lọc theo trường (`| status >= 400`), định dạng (`| line_format`) |
| Log query và metric query | Log query trả dòng log. Bọc nó trong `count_over_time(...[5m])`, `rate(...)`, `sum by (...)` thì thành metric query, trả số như PromQL |

Quy tắc vàng: selector càng hẹp, truy vấn càng nhanh. Loki đọc mọi dòng của các stream đã chọn rồi mới lọc.

## Phần 1: chọn stream

### Bài 1. Có những label và stream nào?

Đề: liệt kê các label của log, các giá trị của `service`, rồi các stream của môi trường `local`.

<details><summary>Đáp án</summary>

Trong Explore: **Label browser**. Bằng API:

```text
/loki/api/v1/labels
/loki/api/v1/label/service/values
/loki/api/v1/series?match[]={env="local"}
```

Kết quả thật: label `container`, `env`, `service`, không có gì khác; `service` có `api`, `caddy`, `payment-mock`, `worker` (và `redaction-probe`, một file thử che dữ liệu của bước 11); 5 stream, mỗi service một stream. Không có `request_id` trong danh sách label: nó là structured metadata. Bốn service ứng dụng có 4 stream khi chạy một k6 (5 request/giây) và vẫn 4 stream khi chạy hai k6 (10 request/giây), dù số dòng tăng từ 3042 lên 6690 mỗi 4 phút (S3-03).
</details>

### Bài 2. Log của một service

Đề: xem log của api.

<details><summary>Đáp án</summary>

```logql
{service="api"}
```

Kết quả thật: mỗi dòng là JSON của pino, ví dụ `{"level":"info","time":"2026-12-22T03:34:13.142Z","service":"api",...,"request_id":"53f13ab3-...","http":{"method":"POST","route":"/api/payments/callback",...},"msg":"request completed"}`. Grafana hiện thêm `request_id`, `order_id`, `detected_level` ở phần chi tiết của dòng (structured metadata). Một selector như `{request_id="53f13ab3-..."}` sẽ không trả dòng nào, vì `request_id` không phải label (bài 6 chỉ cách đúng).
</details>

## Phần 2: lọc dòng

### Bài 3. Lọc theo chữ

Đề: đếm số dòng của api có chữ `order.created` trong 9 phút của lần chạy.

Gợi ý: `|=` giữ dòng có chuỗi; bọc trong `count_over_time` để đếm.

<details><summary>Đáp án</summary>

```logql
sum(count_over_time({service="api"} |= "order.created" [9m]))
```

Kết quả thật: 523. Lọc chữ là bước rẻ nhất, nên đặt nó ngay sau selector. `!=` loại dòng có chuỗi, `|~` và `!~` dùng regex (RE2).
</details>

### Bài 4. Parse JSON rồi lọc theo trường

Đề: cùng câu hỏi, nhưng lọc đúng trường `event`, không phải chữ ở bất kỳ đâu trong dòng.

<details><summary>Đáp án</summary>

```logql
sum(count_over_time({service="api"} | json | event="order.created" [9m]))
```

Kết quả thật: 523, trùng bài 3 ở đây. Khác nhau khi chữ xuất hiện ở chỗ khác (một `msg` nhắc tới `order.created` chẳng hạn): `| json` chính xác hơn nhưng tốn CPU hơn vì phải parse mọi dòng. Cách tốt: `|= "order.created" | json | event="order.created"`, lọc chữ trước để parse ít dòng. Trường lồng nhau được làm phẳng bằng dấu gạch dưới: `http.route` thành `http_route`.
</details>

### Bài 5. Lọc theo số

Đề: Caddy có trả 4xx hay 5xx nào không? Rồi đếm request của Caddy theo `status`.

<details><summary>Đáp án</summary>

```logql
sum by (status) (count_over_time({service="caddy"} | json | status >= 400 [9m]))
sum by (status) (count_over_time({service="caddy"} | json [9m]))
```

Kết quả thật: truy vấn đầu không trả gì (không có lỗi nào); truy vấn sau: `200` 2964, `201` 523 (201 là `POST /api/orders`). So sánh `>=` chạy trên số vì Loki đoán kiểu khi giá trị là số. Access log của Caddy ghi `status`, của api ghi `http.status_code` (sau `| json` là `http_status_code`).
</details>

## Phần 3: theo dấu một đơn hàng

### Bài 6. Một request qua mọi service

Đề: đơn `f629d1e9-0890-4956-9dc6-4417ed3cb15b` được tạo với `request_id` `552c6f98-b3a4-4694-a8ff-d178b2f44571`. Bằng **một** truy vấn, lấy mọi dòng của request đó ở mọi service, theo thứ tự thời gian.

Gợi ý: structured metadata được lọc như một trường, sau selector. Chọn **Oldest first** trong Explore.

<details><summary>Đáp án</summary>

```logql
{env="local"} | request_id="552c6f98-b3a4-4694-a8ff-d178b2f44571"
```

Kết quả thật, 11 dòng (rút gọn bằng `| json | line_format "{{.service}} {{.msg}}"`, xem bài 10):

```text
api           order.created
payment-mock  payment.session.created
payment-mock  request completed            POST /sessions 201
caddy         handled request              POST /api/orders
api           request completed            POST /api/orders 201
api           order.paid
api           request completed            POST /api/payments/callback 200
payment-mock  payment.callback.delivered
worker        job.completed                (queue order-paid)
worker        email.sent
worker        job.completed                (queue email)
```

Đây là chuỗi của architecture.md mục 7.4: Caddy giữ hoặc sinh id, api gửi id cho payment-mock, payment-mock gửi lại trong callback, api đưa id vào job, worker chạy job trong context của id. Từ đặt hàng tới gửi e-mail mất khoảng 2,2 giây. Selector `{env="local"}` chọn mọi stream, chấp nhận được ở local; ở staging nên thu hẹp khoảng thời gian.
</details>

### Bài 7. Theo `order_id` thay vì `request_id`

Đề: tìm mọi dòng có `order_id` của đơn trên. Vì sao kết quả khác bài 6?

<details><summary>Đáp án</summary>

```logql
{env="local"} | order_id="f629d1e9-0890-4956-9dc6-4417ed3cb15b"
```

Kết quả thật: 6 dòng, trong đó một dòng của payment-mock có `request_id` **khác** (`edb3bd9b-...`): đó là request người mua bấm thanh toán trên trang `/pay/*`, có id riêng (architecture.md 7.4, "sự kiện của request này mang `order_id` để nối lại"). Ngược lại, các dòng `request completed` không có `order_id` nên không hiện ở đây. Hai cách bổ sung cho nhau: `request_id` theo một request, `order_id` theo một đơn qua nhiều request.
</details>

## Phần 4: log thành metric

### Bài 8. Mỗi service ghi bao nhiêu dòng?

Đề: số dòng log theo service trong 9 phút, rồi theo service và level.

<details><summary>Đáp án</summary>

```logql
sum by (service) (count_over_time({env="local"} [9m]))
sum by (service, detected_level) (count_over_time({env="local"} [9m]))
```

Kết quả thật: api 4185, caddy 3487, payment-mock 1571, worker 525; mọi dòng của bốn service là `info`, chỉ file thử có một dòng `error`. `detected_level` là structured metadata nên `sum by` dùng được như label mà không tạo stream. Đây là nguồn của panel "Lines by service and level" (dashboard Logs) và "Log lines in the last 24 hours" (dashboard Telemetry usage).
</details>

### Bài 9. Bao nhiêu đơn mỗi phút?

Đề: số đơn tạo mỗi phút, từ log (không dùng metric của Prometheus).

<details><summary>Đáp án</summary>

```logql
sum(count_over_time({service="api"} | json | event="order.created" [1m]))
```

Kết quả thật (bước 1 phút, giờ UTC): `03:27` đến `03:29` là 45 đơn mỗi phút (một k6, 0,75 đơn/giây), `03:32` đến `03:34` là 90 (hai k6), các phút chuyển tiếp nằm giữa (37, 72), và 19 ở `03:35` khi k6 dừng giữa phút. So với `rate(flashmart_orders_created_total[1m])` của `promql.md`: metric rẻ và giữ lâu hơn (15 ngày ở staging), log cho thêm chi tiết từng đơn nhưng tính lại mỗi lần truy vấn. Cái gì cần xem thường xuyên thì làm metric.
</details>

### Bài 10. Định dạng lại dòng

Đề: trình bày các dòng của bài 6 thành `service msg`, bỏ JSON.

<details><summary>Đáp án</summary>

```logql
{env="local"} | request_id="552c6f98-b3a4-4694-a8ff-d178b2f44571" | json | line_format "{{.service}} {{.msg}}"
```

Kết quả thật: 11 dòng như bảng của bài 6 (`api order.created`, `payment-mock payment.session.created`, ...). `line_format` dùng template của Go; trường nào `| json` tách ra thì dùng được. Chỉ đổi cách hiển thị, dữ liệu trong Loki không đổi.
</details>

### Bài 11. p95 thời gian xử lý theo route

Đề: p95 của `http.duration_ms` trong access log của api, theo route.

Gợi ý: `| unwrap <trường>` biến một trường số thành giá trị để tính; nhớ `by (...)`.

<details><summary>Đáp án</summary>

```logql
quantile_over_time(0.95, {service="api"} | json | http_route=~".+" | unwrap http_duration_ms [9m]) by (http_route)
```

Kết quả thật (ms): `/api/orders` 32,9; `/api/payments/callback` 10; `/api/public/products` 5; `/api/public/products/:id` 4. Thiếu `by (http_route)` thì Loki giữ **mọi** trường đã tách làm nhãn của kết quả (`request_id`, `http_duration_ms`...), mỗi request thành một series riêng, và báo lỗi "maximum number of series (500) reached" (thử với `{service="caddy"} | json | unwrap duration`). Với `quantile_over_time(0.95, {service="caddy"} | json | __error__="" | unwrap duration [9m]) by (service)` thì trả đúng một số: p95 của Caddy là 0,0128 giây.
</details>

## Phần 5: vì sao id không làm label

### Bài 12. Đếm số request khác nhau

Đề: trong 9 phút api đã thấy bao nhiêu `request_id` khác nhau? Thử với khoảng 9 phút, rồi 30 giây.

<details><summary>Đáp án</summary>

```logql
count(sum by (request_id) (count_over_time({service="api"} | request_id!="" [9m])))
count(sum by (request_id) (count_over_time({service="api"} | request_id!="" [30s])))
```

Kết quả thật: với 9 phút, Loki từ chối: "maximum number of series (500) reached for a single query". Với 30 giây: 284 request khác nhau. Mỗi `request_id` là một series trong kết quả: vài nghìn request là vài nghìn series. Nếu `request_id` là **label**, mỗi request sẽ là một **stream** lưu mãi trong index; Loki của FlashMart từ chối stream thứ 500 (`max_global_streams_per_user`, S3-08, đã thử: 499 stream được nhận rồi HTTP 429). Đó là lý do id là structured metadata: tìm được (bài 6) mà không làm phình index.
</details>

### Bài 13. Tự kiểm tra hiểu biết

Đề (không cần chạy): một bạn đề nghị thêm label `level` để lọc lỗi nhanh hơn. Tính số stream mới và nói có nên không.

<details><summary>Đáp án</summary>

Mỗi container có tối đa khoảng 4 level thật dùng (`error`, `warn`, `info`, `debug`), nên số stream nhân tối đa 4: 5 thành khoảng 20. Không nguy hiểm như id (có giới hạn), nhưng không cần: `detected_level` đã có sẵn dưới dạng structured metadata, `{service="api"} | detected_level="error"` lọc được ngay (dashboard Logs dùng cách này). Thêm label chỉ khi số giá trị nhỏ, cố định, và hầu như truy vấn nào cũng chọn theo nó.
</details>

## Tóm tắt cú pháp

| Muốn | Viết |
|---|---|
| Chọn stream | `{env="local", service=~"api|worker"}` |
| Dòng có chữ, không có chữ, khớp regex | `|= "x"`, `!= "x"`, `|~ "a|b"` |
| Parse JSON, lọc trường | `| json | event="order.paid"`, `| status >= 400` |
| Lọc structured metadata | `| request_id="..."`, `| detected_level="error"` |
| Đếm dòng, tốc độ | `count_over_time(...[5m])`, `rate(...[5m])` |
| Gộp | `sum by (service) (...)`, `topk(5, ...)` |
| Số trong dòng | `| unwrap http_duration_ms`, rồi `quantile_over_time(0.95, ...) by (...)` |
| Định dạng | `| line_format "{{.service}} {{.msg}}"` |

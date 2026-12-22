# Chính sách telemetry của FlashMart (S3-09)

> Áp dụng cho metric, log và (từ Sprint 3b) trace của mọi service. Nguồn: `docs/architecture.md` mục 7, 9.6, 9.7; cấu hình thật trong `observability/`. Khi tài liệu này và cấu hình lệch nhau, sửa một trong hai trong cùng một PR.
> Trạng thái: bản đầu, chờ TL review (plan S3-09).

## 1. Vì sao cần chính sách

Telemetry có chi phí: disk, RAM của Prometheus và Loki, thời gian truy vấn, và rủi ro lộ dữ liệu cá nhân. Không có giới hạn thì một bản release ghi log trong vòng lặp hoặc gắn `user_id` vào metric có thể làm sập chính hệ thống giám sát, đúng lúc cần nó nhất (game day GD-5). Chính sách này nói: giữ bao lâu, ghi ở mức nào, mỗi service được dùng bao nhiêu, và làm gì khi vượt.

## 2. Thời gian lưu theo tín hiệu và môi trường

| Tín hiệu | Nơi lưu | Local (Compose hoặc binary) | Staging | Cấu hình |
|---|---|---|---|---|
| Metric | Prometheus TSDB | 7 ngày, tối đa 2 GB (cái nào tới trước) | 30 ngày, tối đa 20 GB trên disk monitoring host (D50), snapshot EBS hằng ngày giữ 3 bản | `observability/prometheus/prometheus.yml` (`storage.tsdb.retention`); architecture.md 9.6, 9.7 |
| Log | Loki | 7 ngày trên filesystem (volume `loki-data`) | 7 ngày trên S3, lifecycle của bucket tự xoá (S5-15) | `observability/loki/loki.yaml` (`retention_period: 168h`, compactor) |
| Log thô của Docker | File json của Docker | Tối đa 3 x 10 MB mỗi container, xoay vòng | Như local | `x-logging` trong `deploy/compose/compose.yaml`, `tools.yaml` (S3-05) |
| Vị trí đọc file của Alloy | Volume `alloy-data` | Đến khi xoá volume | Như local | `--storage.path` của service `alloy` |
| Trace | Tempo (Sprint 3b, D43) | Đề xuất 3 ngày | Đề xuất 3 ngày | Chưa có |
| Kết quả k6 | `loadtest/results/` | Bỏ qua trong git, xoá tay | Không lưu | `loadtest/README.md` |
| Dashboard, rule, alert | Git | Vĩnh viễn | Vĩnh viễn | `observability/` |

Lý do chọn:

- Metric giữ lâu hơn log (15 so với 7 ngày ở staging) vì metric rẻ (vài byte mỗi mẫu) và cần để so sánh tuần này với tuần trước; log đắt hơn nhiều mà thường chỉ cần cho sự cố vài ngày gần đây.
- Local giữ ít hơn staging: máy dev có disk nhỏ, dữ liệu local chỉ phục vụ học và thử.
- Log thô của Docker không phải nơi lưu trữ: nó là bộ đệm để Alloy đọc. Nếu Alloy ngừng quá lâu (hơn 30 MB log của một container) thì phần cũ nhất mất, chấp nhận được cho lab.
- Không lưu log lâu hơn mức cần thiết là một phần của việc bảo vệ dữ liệu cá nhân (plan mục 6, dòng "Dữ liệu cá nhân").

## 3. Quy tắc dùng log level

Mọi service dùng logger của `packages/telemetry` (pino, JSON một dòng, `level` dạng chữ). Mức mặc định là `info` ở mọi môi trường (`LOG_LEVEL`).

| Level | Khi nào dùng | Ví dụ FlashMart | Ai phải xem |
|---|---|---|---|
| `fatal` | Process không chạy tiếp được và sắp thoát | Cấu hình sai lúc khởi động, mất kết nối database không phục hồi | Alert ngay |
| `error` | Một yêu cầu hay một job thất bại và người dùng hoặc dữ liệu bị ảnh hưởng | Trả 5xx, job `email` hết số lần thử, callback thanh toán không xử lý được | Dashboard, alert theo tỉ lệ |
| `warn` | Bất thường nhưng hệ thống tự xử lý được | Thử lại lần 2 của job, payment timeout rồi huỷ đơn, rate limit chặn một IP, chaos bật | Xem khi điều tra |
| `info` | Mỗi request kết thúc (đúng một dòng) và mỗi sự kiện nghiệp vụ | `request completed`, `order.created`, `order.paid`, `admin.product.updated` | Truy vết theo `request_id` |
| `debug` | Chi tiết để gỡ lỗi một chỗ cụ thể | Nội dung payload job đã che, các bước của một transaction | Chỉ bật tạm thời |
| `trace` | Không dùng | | |

Quy tắc:

1. Một request ghi đúng một dòng `info` khi kết thúc; không ghi thêm dòng "bắt đầu request".
2. Sự kiện nghiệp vụ có trường `event` (ví dụ `order.created`) và các id liên quan (`order_id`), để đếm bằng LogQL.
3. Không ghi `error` cho lỗi của người dùng (400, 401, 404, 409 hết hàng): đó là `info` của request với `status_code`. `error` dành cho lỗi phía hệ thống, nếu không dashboard lỗi sẽ đầy nhiễu.
4. Một lỗi chỉ ghi một lần, ở nơi xử lý nó (không log rồi ném lại rồi log tiếp).
5. Lỗi ghi `err.type`, `err.message`, `err.stack` bằng serializer `err`, không ghép vào `msg`.
6. `debug` chỉ bật cho một service, trong thời gian ngắn, và trả lại `info` sau khi xong. Ở staging bật `debug` phải ghi vào kênh của team.
7. Không ghi body request, mật khẩu, token, chữ ký. Hai lớp che: pino `redact` (các trường của architecture.md 7.3) và Alloy (mẫu e-mail, số điện thoại). Lớp 2 là lưới an toàn, không phải lý do để bỏ lớp 1. Kiểm bằng `packages/dev-tools/src/alloy-redaction.ts`.

## 4. Label: thứ quyết định chi phí

- Metric: label chỉ nhận giá trị có giới hạn nhỏ (`service`, `route` dạng mẫu `/api/orders/:id`, `status_code`, `queue`). Không bao giờ dùng id, e-mail, URL đầy đủ làm label (AGENTS.md mục 7).
- Log: stream label chỉ là `env`, `service`, `container` (S3-02). `request_id`, `order_id` là structured metadata; level là `detected_level` do Loki tự tính, cũng là structured metadata. Số stream vì vậy bằng số container, không tăng theo traffic (S3-03, kiểm bằng `packages/dev-tools/src/loki-streams.ts`).
- Muốn thêm một label mới: ước lượng số giá trị khác nhau nhân với số series hiện có, ghi vào PR, và cập nhật bảng ngân sách dưới đây.

## 5. Ngân sách series cho mỗi service (Prometheus)

Ngân sách là mức dùng bình thường được phép. `sample_limit` trong `prometheus.yml` là giới hạn cứng: vượt nó thì Prometheus bỏ cả lần scrape của target đó (`up` = 0), chỉ service đó mất metric, các service khác không bị ảnh hưởng. `sample_limit` được đặt khoảng 2 đến 3 lần mức dùng thật (S2-08), nên ngân sách nằm giữa mức đo thật và một nửa `sample_limit`.

Cột "Đo thật" là `env_job:scrape_samples_post_metric_relabeling:sum` ngày 22/12/2026 lúc 03:34 UTC, cuối lần chạy thật của Sprint 3 (hai k6 baseline cùng lúc, khoảng 10 request/giây; web, node và cAdvisor không chạy trên máy đó).

| Job (service) | Đo thật | Ngân sách series | `sample_limit` | `label_limit` |
|---|---|---|---|---|
| api | 440 | 1 200 | 3 000 | 20 |
| web | chưa đo | 1 200 | 3 000 | 20 |
| worker | 534 | 800 | 1 500 | 20 |
| payment-mock | 166 | 400 | 1 000 | 20 |
| caddy | 255 | 800 | 2 000 | 20 |
| prometheus | 1 198 | 1 500 | 3 000 | 25 |
| grafana | 2 411 | 3 000 | 6 000 | 25 |
| node | chưa đo | 2 000 | 5 000 | 30 |
| cadvisor | chưa đo | 2 000 | 5 000 | 25 |
| postgres | 858 | 1 000 | 2 500 | 25 |
| redis | 1 165 | 1 500 | 3 000 | 25 |

Tổng ngân sách khoảng 15 400 series; lần đo trên Prometheus giữ 7 741 series trong head. Prometheus local chạy thoải mái trong giới hạn RAM 512 MB của service `prometheus`. Số đo mỗi job: panel "Series per job (service)" của dashboard `FlashMart / Telemetry usage`, và panel giới hạn scrape của `FlashMart / Meta-monitoring`.

## 6. Ngân sách log

Giới hạn cứng nằm trong `limits_config` của `observability/loki/loki.yaml` (S3-08):

| Giới hạn | Giá trị | Vượt thì |
|---|---|---|
| Tốc độ ghi cả tenant | 4 MB/s, burst 8 MB | 429, Alloy thử lại rồi bỏ |
| Tốc độ ghi một stream (một container) | 1 MB/s, burst 4 MB | 429 cho stream đó |
| Số stream đang hoạt động | 500 | 429 cho stream mới |
| Số label mỗi stream | 5 | 400 |
| Độ dài một dòng | 256 KB, phần thừa bị cắt | Dòng bị cắt |
| Structured metadata mỗi dòng | 16 mục | 400 |
| Dòng cũ hơn | 7 ngày | 400 |

Ngân sách dùng bình thường (local, khi chạy k6 baseline): mỗi service ứng dụng dưới 200 MB log mỗi ngày và dưới 100 KB/s; mỗi container đúng một stream. Đo thật ngày 22/12/2026, 15 phút có hai k6 baseline (khoảng 10 request/giây): Caddy 1,47 MB, api 1,20 MB, payment-mock 0,58 MB, worker 0,18 MB, tức khoảng 1,6 KB/s và 140 MB/ngày cho Caddy nếu tải đó chạy cả ngày. Số đo: panel "Log bytes in the last 24 hours by service" và "Log bytes per second by service" của `FlashMart / Telemetry usage`.

## 7. Khi một service vượt ngân sách

1. Xem dashboard `FlashMart / Telemetry usage`: service nào, từ lúc nào, trùng với deploy nào (annotation Deploys).
2. Metric: tìm metric có nhiều series nhất của job đó, `topk(10, count by (__name__) ({job="<job>"}))`, rồi tìm label đang phình.
3. Log: tìm loại dòng nhiều nhất, `topk(10, sum by (event) (count_over_time({service="<service>"} | json [1h])))`, rồi xem có vòng lặp, retry dày, hay log ở mức quá chi tiết.
4. Sửa ở nguồn (bỏ label, gộp dòng, hạ level). Chỉ nâng ngân sách khi mức dùng mới là bình thường và có lý do, ghi trong PR, cập nhật bảng ở mục 5 hoặc 6 cùng với `prometheus.yml` hay `loki.yaml`.

## 8. Câu hỏi còn mở (cho TL)

- Thời gian lưu trace khi có Tempo (Sprint 3b): đề xuất 3 ngày ở cả hai môi trường.
- Staging có cần Loki giữ lâu hơn 7 ngày cho log audit admin (`admin.*`) không? Hiện tại không: audit của bản 1 là log, giữ 7 ngày như mọi log khác.

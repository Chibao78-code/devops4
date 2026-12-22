# SLO của FlashMart (S4-01)

> Nguồn: `docs/plan.md` mục 7 (SLO ban đầu) và mục 6 (alert burn-rate), `docs/architecture.md` mục 7.
> Recording rule: `observability/prometheus/rules/slo.rules.yml`. Alert: `observability/prometheus/rules/slo.alerts.yml`.
> Dashboard: `FlashMart / SLO` (`observability/grafana/dashboards/slo.json`).

## 1. Ba khái niệm

- **SLI** (service level indicator): tỉ lệ sự kiện tốt trên sự kiện hợp lệ, đo từ metric có thật. Ví dụ: số `POST /api/orders` không trả 5xx chia cho tổng số `POST /api/orders`.
- **SLO** (service level objective): mục tiêu cho SLI trong một cửa sổ. FlashMart dùng cửa sổ trượt **30 ngày**.
- **Error budget**: phần được phép hỏng, bằng `1 - SLO`. SLO 99% thì budget là 1% số sự kiện hợp lệ trong 30 ngày. Còn budget thì được thử nghiệm, deploy; hết budget thì ưu tiên độ ổn định (mục 5).

Mọi SLI ở đây tính theo **sự kiện** (request, thanh toán), không theo thời gian: một phút có 1 000 request nặng hơn một phút có 10 request.

## 2. Bảng SLO

| SLO (`slo=`) | Sự kiện hợp lệ | Sự kiện tốt | Mục tiêu 30 ngày | Error budget |
|---|---|---|---|---|
| Xem hàng: khả dụng (`browse_availability`) | `GET /api/public/*` của api | Không trả 5xx | 99,5% | 0,5% request |
| Xem hàng: tốc độ (`browse_latency`) | `GET /api/public/products/:id` của api | Xử lý dưới 250 ms (bucket `le="0.25"`) | 95% | 5% request |
| Đặt hàng: khả dụng (`checkout_availability`) | `POST /api/orders` | Không trả 5xx; 409 hết hàng, 429 rate limit, 400 sai dữ liệu là câu trả lời đúng, không phải lỗi | 99% | 1% request |
| Đặt hàng: tốc độ (`checkout_latency`) | `POST /api/orders` | Xử lý dưới 1 giây (bucket `le="1.0"`) | 95% | 5% request |
| Xác nhận thanh toán (`payment_confirmation`) | Phiên thanh toán thành công (`flashmart_payment_sessions_completed_total{status="succeeded"}` của payment-mock, D3) | Đơn chuyển sang `paid` trong 2 phút (`flashmart_payment_confirmation_seconds_bucket{le="120.0"}` của api) | 99% | 1% thanh toán |
| Độ mới nội dung CDN | Thời gian | CloudFront khớp origin, trễ tối đa 2 phút | 99% | Chưa đo: cần `flashmart_cdn_stale_seconds` của freshness-exporter (S5-11) |

- Ngưỡng latency trùng biên bucket của histogram HTTP (architecture.md mục 7.1), nên SLI latency là số đếm chính xác, không phải ước lượng như `histogram_quantile`.
- Prometheus 3 lưu `le` dạng số thực: `le="0.25"`, `le="1.0"`, `le="120.0"` (TL quyết định D37).
- Đo ở api (cổng app), sau Caddy. Lỗi do Caddy hay CloudFront tự sinh không vào SLI này; synthetic checkout (S4-11) và blackbox probe (S4-08) đo từ phía người dùng.

## 3. Recording rule

Mỗi SLO có hai series cơ bản, cửa sổ 5 phút, label `env` và `slo`:

```promql
slo:valid_events:rate5m{slo="checkout_availability"}   # sự kiện hợp lệ mỗi giây
slo:good_events:rate5m{slo="checkout_availability"}    # sự kiện tốt mỗi giây
slo:sli:ratio_rate5m{slo="checkout_availability"}      # tốt / hợp lệ, chỉ khi có sự kiện
slo:objective:ratio{slo="checkout_availability"}       # 0.99
```

Các cửa sổ dài hơn (30 phút, 1 giờ, 6 giờ, 30 ngày) cộng dồn hai series 5 phút đó, nên định nghĩa SLI chỉ nằm ở một chỗ:

```promql
# tỉ lệ lỗi trong 1 giờ
1 - sum_over_time(slo:good_events:rate5m[1h]) / sum_over_time(slo:valid_events:rate5m[1h])
```

| Rule | Ý nghĩa |
|---|---|
| `slo:sli_error:ratio_rate5m`, `_rate30m`, `_rate1h`, `_rate6h`, `_rate30d` | Tỉ lệ sự kiện lỗi trong cửa sổ |
| `slo:burn_rate:ratio_rate5m`, `_rate30m`, `_rate1h`, `_rate6h`, `_rate30d` | Tỉ lệ lỗi chia cho error budget (`1 - objective`) |
| `slo:error_budget_remaining:ratio_rate30d` | Phần budget 30 ngày còn lại: 1 là còn nguyên, 0 là hết, âm là đã tiêu quá |

Cộng các rate 5 phút lấy mẫu mỗi 30 giây cho kết quả gần đúng với rate trên cả cửa sổ (sai lệch nằm ở 5 phút đầu cửa sổ). Đổi lại, thêm một SLO chỉ cần hai rule mới. Rule 30 ngày đánh giá mỗi 5 phút (group riêng) để không quét 30 ngày dữ liệu mỗi 30 giây.

## 4. Burn rate và alert

**Burn rate** là tốc độ tiêu budget so với tốc độ "vừa đủ hết trong 30 ngày". Burn rate 1 tiêu hết budget đúng 30 ngày; burn rate 14,4 tiêu 2% budget mỗi giờ và hết sau khoảng 50 giờ.

Alert theo Google SRE Workbook, chương "Alerting on SLOs", cách 6 (nhiều cửa sổ, nhiều burn rate). Mỗi alert cần **cả hai** cửa sổ vượt ngưỡng: cửa sổ dài chứng tỏ lỗi đủ nhiều, cửa sổ ngắn chứng tỏ lỗi **vẫn đang** xảy ra, nên alert tắt nhanh sau khi sửa xong.

| Alert | Mức | Điều kiện | Budget đã tiêu khi alert bắn |
|---|---|---|---|
| `BrowseErrorBudgetBurnFast`, `CheckoutErrorBudgetBurnFast` | critical | burn rate > 14,4 trong 1 giờ **và** trong 5 phút | 2% trong 1 giờ |
| `BrowseErrorBudgetBurnSlow`, `CheckoutErrorBudgetBurnSlow` | warning | burn rate > 6 trong 6 giờ **và** trong 30 phút | 5% trong 6 giờ |

Browse gồm `browse_availability` và `browse_latency`, checkout gồm `checkout_availability` và `checkout_latency`; alert mang label `slo` cho biết SLO nào. Ngưỡng đổi ra tỉ lệ lỗi:

| SLO | Budget | Nhanh (×14,4) | Chậm (×6) |
|---|---|---|---|
| `browse_availability` | 0,5% | 7,2% request lỗi 5xx | 3% |
| `browse_latency` | 5% | 72% request chậm hơn 250 ms | 30% |
| `checkout_availability` | 1% | 14,4% đơn lỗi 5xx | 6% |
| `checkout_latency` | 5% | 72% đơn chậm hơn 1 giây | 30% |

`payment_confirmation` không có alert burn-rate trong bản 1 (plan mục 6 không có); budget của nó hiện trên dashboard SLO, và các alert PaymentProviderDegraded, OrdersStuckPendingPayment, CheckoutSuccessRateLow phủ các lỗi thanh toán.

## 5. Chính sách error budget

- Budget 30 ngày còn trên 25%: làm việc bình thường, game day được phép.
- Còn dưới 25%: mỗi deploy cần một người thứ hai xem dashboard SLO trong 30 phút sau deploy.
- Hết budget (`slo:error_budget_remaining:ratio_rate30d <= 0`): dừng thay đổi tính năng của luồng bị ảnh hưởng, chỉ deploy bản sửa độ ổn định cho tới khi budget dương lại; mở postmortem nếu chưa có.
- Game day tiêu budget có chủ đích: ghi vào timeline của game day, không tính là vi phạm chính sách.

## 6. Giới hạn của lab

- Lab chỉ có traffic khi chạy k6 (`baseline`, `flash-sale`) và synthetic checkout (S4-11, một lượt mỗi 5 phút). Ngoài lúc đó không có sự kiện hợp lệ: các SLI không có giá trị (chia cho `valid > 0`), không phải 100%.
- Vì vậy **error budget 30 ngày chỉ mang tính minh hoạ**: vài giờ k6 trong tháng là toàn bộ mẫu số, một game day 30 phút có thể tiêu hết budget của cả tháng. Không dùng số này để đánh giá chất lượng dịch vụ thật.
- Alert burn-rate cửa sổ ngắn (5 phút và 1 giờ, 30 phút và 6 giờ) vẫn đúng trong từng game day, vì chúng chỉ so tỉ lệ lỗi trong cửa sổ với budget.
- Synthetic checkout chạy một lượt mỗi 5 phút: quá ít để SLI có ý nghĩa thống kê, nhưng giữ cho dashboard có dữ liệu giữa các lần chạy k6.
- Retention của Prometheus (TL quyết định D50): monitoring host giữ **30 ngày** (`observability/prometheus/prometheus.aws.yml`, tối đa 20 GB), nên trên staging rule 30 ngày đúng nghĩa khi host đã chạy đủ 30 ngày. Prometheus local chỉ giữ **7 ngày** (`observability/prometheus/prometheus.yml`, tối đa 2 GB), nên trên máy local rule 30 ngày thực chất là "từ khi có dữ liệu, tối đa 7 ngày".
- SLO độ mới CDN chờ freshness-exporter (S5-11).

## 7. Kiểm chứng

```powershell
promtool check rules observability/prometheus/rules/*.yml
promtool test rules observability/prometheus/tests/*.test.yml   # slo.rules.test.yml, slo.alerts.test.yml
```

Truy vấn nhanh trên Prometheus:

```promql
slo:sli:ratio_rate5m                              # SLI 5 phút của mọi SLO
slo:burn_rate:ratio_rate1h                        # burn rate 1 giờ
slo:error_budget_remaining:ratio_rate30d          # budget còn lại
```

# BUG-008: alerting: `CheckoutSuccessRateLow` bắn liên tục khi chỉ có traffic k6 `baseline` bình thường

| Trường | Giá trị |
|---|---|
| Trạng thái | Mới |
| Severity | S3: một alert warning giả gửi Telegram mỗi 4 giờ trong mọi buổi làm việc và mọi game day có baseline; làm mất tin cậy vào alert |
| Priority đề xuất | P2 (trước Sprint 6, vì game day chạy baseline làm nền) |
| Task, AC | S4-03 (plan mục 6 `CheckoutSuccessRateLow`), S1-12 (`loadtest/baseline.js`), architecture.md mục 11 |
| Test case phát hiện | Bước 3 đợt 3, chạy stack giám sát với baseline (`docs/qa/reports/sprints-2-4.md` mục 4) |
| Test tái hiện tự động | Không có: cần chạy baseline ít nhất 10 phút |
| Người báo, ngày | tester, 22/12/2026 |

## Tóm tắt

`loadtest/baseline.js` cố ý chỉ thanh toán 1 trong 3 đơn (dòng 52: "Every third order is paid... The rest expire after 15 minutes"; architecture mục 11: 15% đơn, 5% thanh toán). Alert `CheckoutSuccessRateLow` là `env:flashmart_orders_paid_per_created:ratio_rate30m < 0.8` khi có từ 20 đơn trong 30 phút, `for: 10m`. Với baseline, tỉ lệ khoảng 0,33, nên alert pending sau khoảng 1 phút và firing sau 10 phút, dù hệ thống hoàn toàn khoẻ. Hai tài liệu nguồn mâu thuẫn: plan mục 6 (đơn được thanh toán / đơn tạo < 80% là bất thường) và mô hình traffic của architecture mục 11 (đa số đơn bị bỏ).

## Môi trường

- Branch và commit: `qa/sprint-1` @ `4a26338`
- Stack native trên instance `tester` sau Caddy 8180; Prometheus 39090 với rule của repo; Alertmanager 39093 (bản sao config, Telegram tới receiver giả 39999)
- Khác mặc định: không bật chaos

## Bước tái hiện

```powershell
k6 run -e BASE_URL=http://127.0.0.1:8180 -e DURATION=30m loadtest/baseline.js
# sau 11 phút: Prometheus /api/v1/alerts, Alertmanager, receiver
```

## Kết quả thực tế

k6 baseline từ 06:56:28 UTC. `CheckoutSuccessRateLow` pending từ 06:57:13, firing từ 07:07:13, giá trị 0,349; receiver giả nhận "FIRING CheckoutSuccessRateLow, severity warning, env local". Không có lỗi nào trong app: `flashmart_checkout_rejected_total` 0, mọi check k6 pass.

## Kết quả mong đợi

Traffic nền đúng thiết kế không làm alert nào bắn (architecture mục 11: baseline là "background traffic while working and during game days"). Cần TL chọn một: đổi cách tính của alert (ví dụ chỉ tính đơn đã mở trang thanh toán, hoặc tỉ lệ thanh toán thất bại / thanh toán), hoặc đổi tỉ lệ thanh toán của baseline, hoặc đổi ngưỡng, rồi thêm một test promtool với tỉ lệ của baseline.

## Ghi chú

Synthetic check (mỗi đơn đều thanh toán) không đủ để kéo tỉ lệ lên 0,8 khi baseline chạy.

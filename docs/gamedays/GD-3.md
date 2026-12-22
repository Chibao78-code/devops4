# GD-3: Bản release bán vượt tồn kho, xử lý bằng rollback (S6-03)

Quy trình chung: plan mục 8.1. Postmortem: `docs/postmortems/TEMPLATE.md`. Mọi giờ ghi theo giờ Việt Nam.

## 1. Giả thuyết

"Nếu deploy image `...-oversell` (đọc tồn kho, kiểm tra trong code, rồi trừ kho không kèm điều kiện) trong lúc flash
sale đông khách, thì CPU và latency vẫn bình thường nhưng `InventoryOversold` sẽ bắn trong 3 phút, và dashboard
Business cho thấy `flashmart_inventory_oversold_units` > 0 trùng thời điểm annotation deploy."

## 2. Chuẩn bị

- [ ] Image game day đã có trên GHCR: owner tạo nhánh `chaos/gd3-oversell` từ `main`, rồi
      `gh workflow run chaos-image.yml --ref chaos/gd3-oversell -f variant=oversell` (đợi job xanh, ghi tag
      `sha-xxxxxxx-oversell`).
- [ ] Ghi tag đang chạy (`/flashmart/staging/deployed_tag`): đây là tag rollback.
- [ ] Staging chạy với `CHAOS_ENABLED=true` (biến thể chỉ có tác dụng khi chaos bật và không phải production):
      `/flashmart/staging/chaos_enabled` = `true`, xem [GD-2 mục "Bật chaos trên staging"](GD-2.md#bật-chaos-trên-staging-tl-quyết-định-d63).
      Lần deploy image game day ở mục 3 đọc giá trị này, nên đặt tham số trước khi deploy.
- [ ] Tồn kho flash sale về 100; k6 `baseline` đang chạy; không alert nào đang bắn.
- [ ] Mở sẵn: `flashmart-business`, `flashmart-service-overview` (annotation deploy và chaos).

## 3. Gây sự cố (T0 = lúc container api mới sẵn sàng)

Staging (Ubuntu WSL):

```bash
deploy/scripts/deploy-staging.sh sha-xxxxxxx-oversell
k6 run -e BASE_URL=https://<cloudfront domain> -e HOLD=3m loadtest/flash-sale.js
```

Local (không cần image: cùng code, bật bằng công tắc; token trong `$env:CHAOS_TOKEN`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/scripts/chaos.ps1 -Service api enable oversell=1
k6 run -e BASE_URL=http://127.0.0.1:8080 -e HOLD=3m loadtest/flash-sale.js
```

## 4. Khôi phục (T2)

```bash
deploy/scripts/rollback-staging.sh
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/scripts/chaos.ps1 -Service api disable oversell
```

- Xử lý đơn bán vượt: liệt kê các đơn `pending_payment` mới nhất của SKU vượt và huỷ phần vượt (ghi lại số đơn và số
  tiền vào postmortem), rồi đặt lại tồn kho:
  `SELECT o.id, o.status, o.created_at FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN products p ON p.id = oi.product_id WHERE p.sku = 'FM-0001' ORDER BY o.created_at DESC;`
- T3: `flashmart_inventory_oversold_units` = 0 và alert RESOLVED.

## 5. Theo dõi gì

| Câu hỏi | Nơi xem |
|---|---|
| Bán vượt bao nhiêu | `flashmart_inventory_oversold_units{sku="FM-0001"}`, `flashmart_inventory_available_units` (âm) |
| Trùng deploy nào | `flashmart_build_info` (version `0.0.0-sha.xxxxxxx.oversell`), `flashmart_chaos_fault_enabled{fault="oversell"}` |
| Truy vấn mới | `flashmart_db_query_duration_seconds_count{query="read_stock"}` chỉ có ở bản lỗi |
| Log | LogQL `{service="api"} \| json \| event="chaos.toggled"` và `\| event="order.created"` của SKU hot |
| Không đổi | CPU, p95 latency: game day này dạy rằng metric hạ tầng "xanh" không có nghĩa là đúng |

## 6. Alert dự kiến

| Alert | Khi nào |
|---|---|
| `InventoryOversold` (critical) | `flashmart_inventory_oversold_units > 0` trong 1 phút (gauge cập nhật mỗi 30 s) |
| Không có | `CheckoutLatencyHigh`, burn-rate: bản lỗi nhanh và không trả 5xx |

## 7. Timeline

| Mốc | Giờ (hh:mm:ss) | Việc / bằng chứng |
|---|---|---|
| T0 gây sự cố | | deploy xong / lệnh enable |
| T1 alert tới Telegram | | `InventoryOversold` |
| Bước điều tra 1 | | |
| Bước điều tra 2 | | |
| T2 khắc phục | | rollback |
| T3 ổn định | | |

- MTTD = T1 − T0 = ...
- MTTR = T3 − T0 = ...

## 8. Sau game day

- Postmortem trong 24 giờ (`docs/postmortems/YYYY-MM-DD-gd3-oversell.md`).
- Action item đã chuẩn bị: nhánh `fix/gd3-stock-check-constraint` (migration `CHECK (available >= 0)` và xử lý lỗi
  constraint thành 409). Chạy lại GD-3 sau khi merge: bản lỗi phải nhận 409 thay vì bán vượt (S6-06).

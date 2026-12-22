# BUG-004: api: `POST /api/orders` với JSON hỏng hoặc body quá 16 KiB không được đếm vào `flashmart_checkout_rejected_total` và không có log `checkout.rejected`

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã kiểm (22/12/2026, đợt 3: JSON hỏng và body 20 000 byte được đếm `reason="invalid"`) |
| Severity | S3: metric nghiệp vụ đếm thiếu một loại đơn bị từ chối; chưa alert nào dựa vào nó; không ảnh hưởng tiền hay dữ liệu |
| Priority đề xuất | P3 (TL có thể coi đây là đúng thiết kế) |
| Task, AC | S1-04; architecture.md mục 7.2 (`flashmart_checkout_rejected_total{reason}`: out_of_stock, rate_limited, invalid); help text của metric trong `apps/api/src/metrics.ts`: "Checkouts refused with a 4xx, by reason" |
| Test case phát hiện | TC-S1-04-06 |
| Test tái hiện tự động | `apps/api/test/integration/qa-orders.test.ts`: "counts malformed and oversized checkout bodies as rejected checkouts (reason invalid)" (đánh dấu `todo` với mã bug này; tester trước đặt tên tạm là BUG-003 nhưng chưa ghi file) |
| Người báo, ngày | tester, 21/12/2026 |

## Tóm tắt

Body sai schema (`400 invalid_order`), sản phẩm không có (`400 unknown_product`) và vượt giới hạn flash sale (`400 quantity_over_limit`) đi qua `Orders.reject`, nên được đếm `reason="invalid"` và có log `checkout.rejected`. JSON hỏng (`400 invalid_json`) và body quá 16 KiB (`413 payload_too_large`) bị `express.json` từ chối trước handler (`apps/api/src/routes/orders.ts:11`), rồi `errorHandler` trả lỗi (`apps/api/src/http.ts:41-49`), nên không được đếm và không có dòng log nghiệp vụ. Đây vẫn là đơn bị từ chối với mã 4xx.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `42ffa1f` (code api từ `feat/sprint-1` @ `3771c23`)
- Chạy ở: instance portable `tester`, database `flashmart_test`, Redis DB 15; api khởi động trong test (`startQaApi`)
- Công cụ: Node.js 26.15.1

## Điều kiện trước

Instance `tester` đang chạy.

## Bước tái hiện

```powershell
$env:POSTGRES_PORT='55440'; $env:POSTGRES_PASSWORD='flashmart-local-only'; $env:TEST_REDIS_URL='redis://127.0.0.1:56380/15'
cd apps/api
node --test --test-concurrency=1 --test-name-pattern="malformed and oversized" test/integration/qa-orders.test.ts
```

Test gửi `{"customer_ref":` (JSON hỏng) và một body 17 KB, rồi đọc `flashmart_checkout_rejected_total{reason="invalid"}`.

## Kết quả mong đợi

Bộ đếm tăng 2 và có 2 dòng `checkout.rejected` (`reason=invalid`, `code=invalid_json` và `code=payload_too_large`), như các đơn `invalid_order`.

## Kết quả thực tế

Hai phản hồi đúng (400 `invalid_json`, 413 `payload_too_large`, `Cache-Control: private, no-store`), nhưng bộ đếm không tăng:

```
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  8 !== 10
```

## Tỉ lệ tái hiện

4/4 lần chạy file test.

## Bằng chứng

Như trên. Một lượt chạy riêng với cùng api trong test (logger ghi vào bộ nhớ), ngày 21/12/2026:

```json
{"results":[{"label":"invalid_json","status":400,"error":"invalid_json","counted":0},
            {"label":"payload_too_large","status":413,"error":"payload_too_large","counted":0},
            {"label":"invalid_order (control)","status":400,"error":"invalid_order","counted":1}],
 "checkoutRejectedLogCodes":["invalid_order"]}
```

Chỉ ca đối chứng `invalid_order` được đếm và có dòng `checkout.rejected`.

## Nguyên nhân nghi ngờ và cách sửa đề xuất

Lỗi của `express.json` không đi qua `Orders.reject`. Có thể bắt lỗi body parser riêng cho route `POST /api/orders` rồi gọi `orders.reject('invalid', ...)`. Nếu TL quyết định giữ như hiện tại, chỉ cần sửa help text của metric và đánh dấu bug "Không phải bug"; khi đó bỏ test `todo` này.

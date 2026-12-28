# BUG-011: api (test): test "301 s ahead" của chữ ký callback đôi khi đỏ khi giây đồng hồ sang số giữa lúc ký và lúc kiểm

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã sửa trong test (sửa chỉ ở test, được phép theo brief), commit `698694e` trên `qa/sprint-1`; TL xem và gộp |
| Severity | S4: lỗi của test, không phải của api. api đúng BR-P23 (`|now - X-Timestamp| <= 300` theo giây của chính nó); test đỏ ngẫu nhiên làm `test:integration` đỏ và che lỗi thật |
| Priority đề xuất | P3 (TL chốt) |
| Task, AC | S1-05, AC-S1-05-11, BR-P23 bước 3 |
| Test case phát hiện | Hồi quy cuối sau audit, bước 3 (`docs/qa/reports/audit-regression.md` mục 3) |
| Test tái hiện tự động | `apps/api/test/integration/payments.test.ts` "refuses a timestamp 301 s away in either direction, accepts one 290 s old (AC-S1-05-11)", tái hiện chắc chắn bằng cách ký ở mili giây cuối của một giây (bước 2 dưới) |
| Người báo, ngày | tester, 28/12/2026 |

## Tóm tắt

Test ký callback với `X-Timestamp = floor(Date.now()/1000) + 301` rồi chờ 401. api so với `Math.floor(Date.now() / 1000)` lúc
nhận request (`apps/api/src/payments.ts:128`). Nếu giây đồng hồ sang số giữa hai lần đọc, api thấy chênh 300 s, đúng
giới hạn, nên nhận callback và trả 200. Phía "301 s trước" không bị: thời gian trôi chỉ làm chênh lệch lớn thêm.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `dac9d08` (gộp `feat/sprint-7` `5019b0f`)
- Chạy ở: instance portable `tester` (PostgreSQL 55440, Redis 56380/15, SMTP 56025, Mailpit 58025), Windows 11, Node.js 26.15.1
- Khác mặc định: stack Docker `flashmart-audit-final` chạy cùng lúc (máy bận hơn bình thường)

## Bước tái hiện

1. `npm.cmd run test:integration` (biến `POSTGRES_PORT`, `POSTGRES_PASSWORD`, `TEST_REDIS_URL`, `TEST_SMTP_*`, `TEST_MAILPIT_URL` của instance).
   Lỗi ngẫu nhiên: 1 lần đỏ trong khoảng 25 lần chạy file này hôm nay (không tính các lần đỏ vì 429 của BUG-012).
2. Chắc chắn: thêm tạm sau dòng `const ahead = callbackBody(await placeOrder(), 'succeeded');` vòng chờ
   `while (Date.now() % 1000 < 999) {}` rồi chạy `node --test test/integration/payments.test.ts` trong `apps/api`.

## Kết quả mong đợi

Timestamp lệch 301 s về phía trước bị từ chối 401 `timestamp_out_of_window` ở mọi lần chạy (AC-S1-05-11).

## Kết quả thực tế

```
test at test\integration\payments.test.ts:287:3
✖ refuses a timestamp 301 s away in either direction, accepts one 290 s old (AC-S1-05-11)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  200 !== 401
      at ... payments.test.ts:292:12
```

Bước 2: `not ok 3 - refuses a timestamp 301 s away ...`, 20/21.

## Nguyên nhân và cách sửa

`apps/api/test/integration/payments.test.ts:292` (trước khi sửa): cả test và api làm tròn xuống theo giây, nên biên 1 s của
"301" có thể mất hết. Sửa trong test: chờ tới đầu giây kế tiếp (`startOfNextSecond()`, khoảng 5 ms sau khi sang giây) rồi
mới ký và gửi; api phải kiểm trong cùng giây đó (còn gần 1 s). Giữ nguyên giá trị 301 của AC.

Kiểm sau khi sửa: với vòng chờ của bước 2, 21/21 pass; đột biến `SIGNATURE_WINDOW_SECONDS = 301` trong
`apps/api/src/payments.ts` làm test này đỏ (`not ok 3`), đặt lại thì 21/21.

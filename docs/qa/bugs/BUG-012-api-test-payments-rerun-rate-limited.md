# BUG-012: api (test): chạy `payments.test.ts` lần thứ tư trong 60 giây thì các test end to end nhận 429

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã sửa chỉ ở test (TL, 28/12): `placeOrderThrough` dùng `customer_ref` ngẫu nhiên như `placeOrder()`; 6 lần chạy file liền nhau trong 31 s đều 21/21, trước khi sửa lần thứ 4 nhận 429 |
| Severity | S4: lỗi cách ly của test. Một lần `npm run test:integration` không gặp; chạy lại file nhiều lần liền nhau (khi dò lỗi, khi kiểm flaky) thì đỏ vì trạng thái còn lại trong Redis, không vì code |
| Priority đề xuất | P3 (TL chốt) |
| Task, AC | S1-05, S1-06 (test end to end và AC-S1-06-10), BR-A22 (giới hạn đơn theo `customer_ref`) |
| Test case phát hiện | Hồi quy cuối sau audit, bước 3 (`docs/qa/reports/audit-regression.md` mục 3) |
| Test tái hiện tự động | `apps/api/test/integration/payments.test.ts` các test ở dòng 684, 708, 778 (sau bản sửa BUG-011; trước đó 676, 700, 770), chạy 4 lần liền nhau |
| Người báo, ngày | tester, 28/12/2026 |

## Tóm tắt

Hàm đặt hàng của khối end to end dùng `customer_ref: 'e2e'` cố định (`payments.test.ts:666`), api của test giới hạn
10 đơn mỗi `customer_ref` trong 60 s (`apps/api/test/integration/api.ts:112-114`), và file này không gọi `clearTestRedis`.
Bộ đếm trong Redis db 15 sống qua các lần chạy, nên lần chạy thứ tư trong cùng cửa sổ 60 s vượt 10 đơn và nhận 429.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `dac9d08`
- Chạy ở: instance portable `tester` (PostgreSQL 55440, Redis 56380/15, SMTP 56025, Mailpit 58025), Node.js 26.15.1

## Bước tái hiện

1. Đợi 60 s không chạy test nào của api.
2. Trong `apps/api`, chạy liền nhau 4 lần: `node --test --test-concurrency=1 test/integration/payments.test.ts`.

## Kết quả mong đợi

Mỗi lần chạy độc lập với lần trước: 21/21 cả 4 lần.

## Kết quả thực tế

Lần 1 (+6 s), 2 (+12 s), 3 (+19 s): 21/21. Lần 4 (+26 s): 19/21, "chaos payment_duplicate_rate = 1: the order is paid once
and one duplicate is counted" và "answers 500 without counting anything, and the gateway retry is processed once
PostgreSQL is back" đỏ với `429 !== 201`. Ở lần thử trước đó còn có "order -> payment page -> pay -> signed callback ->
order paid, under one request id" (3 test đỏ).

## Nguyên nhân nghi ngờ và cách sửa đề xuất

`apps/api/test/integration/payments.test.ts:666` (`customer_ref: 'e2e'`) cùng giới hạn mặc định của `api.ts:112-114`.
Hướng sửa (dev quyết định): `customer_ref` ngẫu nhiên như `placeOrder()` ở dòng 52, hoặc `clearTestRedis` trong `before` của
khối end to end. Tôi không sửa vì không làm đỏ một lần chạy bình thường.

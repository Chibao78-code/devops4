# BUG-002: worker: `flashmart_queue_oldest_waiting_seconds` đếm từ lúc job được tạo, không từ lúc job đến hạn

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã sửa trên `feat/sprint-1` (commit `2f31c7d`, gộp ở `62910b3`, sau thời điểm tester gộp `3771c23`); tester chưa kiểm lại. Kiểm lại: gộp bản sửa vào branch QA, bỏ `todo` ở hai test dưới đây, chạy lại |
| Severity | S2: metric mà alert `QueueBacklog` (job chờ lâu nhất > 5 phút, plan.md mục 6) dựa vào đo sai, nên alert có thể bắn giả |
| Priority đề xuất | P1 (TL decision D32 yêu cầu sửa trong worker) |
| Task, AC | S1-07; TL D32; đặc tả payments-and-jobs.md mục 6.7; AC-S1-07-10 |
| Test case phát hiện | TC-S1-07-08 |
| Test tái hiện tự động | `apps/worker/test/integration/qa-queue-gauges.test.ts`: "reports an order-expiry job that became due 1 s ago as about 1 s old" và "reports an e-mail job back from its retry backoff from when the retry became due" (đánh dấu `todo` với mã bug này) |
| Người báo, ngày | tester, 21/12/2026 |

## Tóm tắt

Gauge tính `now − (job.timestamp + job.delay)` cho job cũ nhất ở trạng thái `waiting` (`apps/worker/src/queue-metrics.ts:81`). BullMQ 6.9.0 đặt lại trường `delay` của job về 0 khi chuyển job từ `delayed` sang `wait`. Vì vậy, với mọi job từng bị hoãn (job `order-expiry` hoãn 15 phút, hoặc job đang chờ retry), giá trị đo được là thời gian kể từ khi job được tạo. Đặc tả mục 6.7 muốn "tính từ lúc job đến hạn, nên job `order-expiry` không bị coi là đã chờ 15 phút"; D32 muốn "thời gian kể từ khi job sẵn sàng, không tính job delayed hay retry, để `QueueBacklog` không bắn vì backoff".

Ảnh hưởng: khi nhiều đơn hết hạn cùng một giây (flash sale: 100 đơn chờ thanh toán, concurrency của `order-expiry` là 5), mỗi job phải chờ trong `wait` vài mili giây tới vài giây; nếu Prometheus scrape đúng lúc đó, gauge báo khoảng 900 giây, vượt ngưỡng 5 phút của `QueueBacklog`. Email retry tới 640 giây giữa hai lần thử, nên một email vừa hết backoff cũng có thể bị báo chờ hơn 5 phút.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `42ffa1f` (code worker từ `feat/sprint-1` @ `3771c23`)
- Chạy ở: instance portable `tester`, Redis 8.12 DB 15 (cổng 56380); BullMQ 6.9.0 (`package-lock.json`)
- Công cụ: Node.js 26.15.1

## Điều kiện trước

Instance `tester` đang chạy.

## Bước tái hiện

```powershell
$env:POSTGRES_PORT='55440'; $env:POSTGRES_PASSWORD='flashmart-local-only'; $env:TEST_REDIS_URL='redis://127.0.0.1:56380/15'
cd apps/worker
node --test --test-concurrency=1 test/integration/qa-queue-gauges.test.ts
```

Test 1: thêm hai job `order-expiry` cùng hạn (sau 4 giây); một BullMQ Worker concurrency 1 giữ job đầu, job thứ hai nằm ở `wait`; 1 giây sau khi đến hạn, đọc gauge bằng chính `registerQueueMetrics` của worker.
Test 2: hai job `email` lỗi lần đầu, chờ backoff 3 giây; một job khác giữ chỗ duy nhất; khi chỗ trống, worker chuyển cả hai retry sang `wait` và lấy một; 1 giây sau khi retry đến hạn, đọc gauge.

## Kết quả mong đợi

Gauge bằng thời gian job đã chờ từ khi đến hạn: khoảng 1 giây ở cả hai test (test dùng ngưỡng < 2,5 giây).

## Kết quả thực tế

```
AssertionError: the waiting job is reported 5.009 s old; it became due 1 s ago and was created 5.009 s ago
AssertionError: the retried job is reported 4.017 s old; its retry became due 1.015 s ago
```

Sai số đúng bằng thời gian hoãn (4 giây) và thời gian backoff (3 giây). Ở cấu hình thật, sai số là 900 giây cho `order-expiry` và 10 → 640 giây cho `email`.

## Tỉ lệ tái hiện

3/3 lần chạy file test.

## Bằng chứng

- `node_modules/bullmq/dist/esm/commands/includes/promoteDelayedJobs.lua`: sau khi đưa job vào `wait`, script chạy `rcall("HSET", jobKey, "delay", 0)`. `promote-9.lua` (lệnh `job.promote()`) cũng vậy.
- Job thật trong Redis của stack hộp đen (`HGETALL bull:order-expiry:<id>`) khi còn `delayed`: `delay 899988`, `timestamp 1797862647344` (lúc tạo). Script ở trên đặt `delay` về 0 khi chuyển job sang `wait`, còn `timestamp` không đổi; hai test ở trên cho thấy hậu quả trên gauge.
- Test của dev (`apps/worker/test/integration/worker.test.ts`, "counts delayed and waiting jobs ...") chỉ thêm job thẳng vào `wait` với `timestamp` lùi 60 giây và một job còn `delayed`, nên không đi qua bước chuyển trạng thái này.

## Nguyên nhân nghi ngờ và cách sửa đề xuất

Nguyên nhân: `job.delay` không còn là độ trễ ban đầu khi job đã ở `wait` (xem bằng chứng). Hướng sửa, dev chọn và kiểm bằng hai test ở trên (bỏ `todo`): lấy mốc đến hạn từ dữ liệu không bị BullMQ xoá, ví dụ `job.opts.delay` cho lần chạy đầu và thời điểm lần thử trước kết thúc cộng backoff cho job retry; hoặc ghi mốc đến hạn khi job được chuyển sang `wait`. Đặc tả mục 6.7 nên ghi rõ cách tính sau khi sửa.

Cập nhật 21/12/2026: đọc (không chạy) `feat/sprint-1` @ `fa0e29e`, commit `2f31c7d` thêm `readyAt(job)`: `timestamp + opts.delay` cho job chưa chạy lần nào, `processedOn + backoff` cho job retry. Cách này khớp hai test ở trên; cần một lượt kiểm lại có bỏ `todo`.

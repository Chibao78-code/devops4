# BUG-003: worker: `CallerReference` của CloudFront là `flashmart-cdn-{job id}`, không theo TL decision D33

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã sửa trên `feat/sprint-1` (commit `8aeb294`, gộp ở `62910b3`, sau thời điểm tester gộp `3771c23`); tester chưa kiểm lại. Kiểm lại: gộp bản sửa vào branch QA, bỏ `todo` ở ba test dưới đây, chạy lại |
| Severity | S3: chỉ ảnh hưởng chế độ `CDN_INVALIDATION_MODE=cloudfront` (staging) và chỉ sau khi Redis mất dữ liệu; hậu quả là trang trên CDN cũ thêm tối đa theo `s-maxage` |
| Priority đề xuất | P2 (phải xong trước khi dùng CloudFront ở Sprint 5) |
| Task, AC | S1-07; TL D33; BR-P85, BR-P86; AC-S1-07-08 |
| Test case phát hiện | TC-S1-07-07 |
| Test tái hiện tự động | `apps/worker/test/unit/qa-cdn-caller-reference.test.ts`: ba test trong "CloudFront CallerReference (TC-S1-07-07, BR-P86, D33)" (đánh dấu `todo` với mã bug này) |
| Người báo, ngày | tester, 21/12/2026 |

## Tóm tắt

D33 chốt `CallerReference = flashmart-cdn-{product_id}-{requested_at tính bằng epoch ms}`: duy nhất cho mỗi thay đổi và giữ nguyên giữa các lần retry của cùng một job, kể cả sau khi Redis mất dữ liệu. Code dùng `flashmart-cdn-{job.id}` (`apps/worker/src/jobs/cdn-invalidation.ts:39`, dùng ở dòng 98). Job `cdn-invalidation` có id do BullMQ tự sinh, là số đếm trong Redis. Redis mất dữ liệu thì bộ đếm bắt đầu lại từ 1, nên một thay đổi mới có thể mang đúng `CallerReference` của một invalidation cũ.

Theo tài liệu API của CloudFront ([InvalidationBatch](https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_InvalidationBatch.html), tra ngày 21/12/2026): gửi lại một `CallerReference` đã dùng với path khác thì CloudFront trả lỗi `InvalidationBatchAlreadyExists`; nếu path giống hệt thì CloudFront trả lại invalidation cũ và không xoá cache lần nữa. Trường hợp thứ nhất làm job lỗi đủ 5 lần rồi `failed`; trường hợp thứ hai làm giá mới không được xoá khỏi CDN. Cả hai đều để trang cũ trên CDN tới khi hết `s-maxage` (600 giây với trang sản phẩm) và có thể làm alert `CdnContentStale` bắn.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `42ffa1f` (code worker từ `feat/sprint-1` @ `3771c23`)
- Chạy ở: máy dev, unit test không cần mạng: CloudFront giả và web giả của `apps/worker/test/fake-web.ts`
- Công cụ: Node.js 26.15.1

## Điều kiện trước

`npm.cmd ci` đã chạy.

## Bước tái hiện

```powershell
cd apps/worker
node --test test/unit/qa-cdn-caller-reference.test.ts
```

Test chạy `invalidateProduct` ở chế độ `cloudfront` với job id khác nhau cho cùng một thay đổi, và với cùng job id cho hai thay đổi khác nhau, rồi đọc `CallerReference` mà CloudFront giả nhận.

## Kết quả mong đợi

- Một thay đổi (`product_id` P, `requested_at` T) luôn cho `flashmart-cdn-P-<T tính bằng ms>`, bất kể job id (D33).
- Hai thay đổi khác nhau cho hai giá trị khác nhau, kể cả khi trùng job id.

## Kết quả thực tế

```
+ 'flashmart-cdn-17'
- 'flashmart-cdn-6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77-1799141412345'
+ 'flashmart-cdn-1'          (cùng thay đổi, job id 1 sau khi Redis mất dữ liệu)
- 'flashmart-cdn-17'         (cùng thay đổi, job id 17 trước đó)
actual: 'flashmart-cdn-1', expected khác 'flashmart-cdn-1'   (hai thay đổi khác nhau cùng job id 1)
```

## Tỉ lệ tái hiện

2/2 lần chạy file test.

## Bằng chứng

Như mục "Kết quả thực tế"; unit test của dev (`apps/worker/test/unit/cdn-invalidation.test.ts`, "creates one invalidation of the four paths with CallerReference flashmart-cdn-<job id>") khẳng định đúng hành vi cũ.

## Nguyên nhân nghi ngờ và cách sửa đề xuất

D33 được chốt sau khi S1-07 xong; ở commit tester kiểm (`3771c23`), code và đặc tả (BR-P85 vẫn ghi `flashmart-cdn-{job.id}`) chưa theo D33. Sửa `callerReference` để dựng từ `product_id` và `requested_at` của payload, cập nhật unit test của dev, bỏ `todo` ở ba test trên. BA hoặc TL sửa BR-P85 theo D33.

Cập nhật 21/12/2026: đọc (không chạy) `feat/sprint-1` @ `fa0e29e`, commit `8aeb294` đã đổi `callerReference(change)` thành `flashmart-cdn-{product_id}-{requested_at ms}`. Cần một lượt kiểm lại có bỏ `todo`.

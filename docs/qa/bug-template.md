# Mẫu báo bug

> Người viết: tester. Bản chính thức đợt 1, cập nhật 21/12/2026 (thay bản nháp ngày 17/12/2026 của QA-1).
> Severity, priority, vòng đời: [test-strategy.md](test-strategy.md) mục 7. Ví dụ đã điền: [bugs/](bugs/).

## 1. Quy tắc

- Mỗi bug một file `docs/qa/bugs/BUG-<nnn>-<tên-ngắn>.md`, `nnn` tăng dần, không dùng lại. Tìm bug trùng trước khi viết.
- Tái hiện ít nhất 2 lần trước khi ghi. Bug chập chờn thì ghi tỉ lệ (ví dụ 3/10) và điều kiện đã thử.
- Bước tái hiện phải chạy lại được: lệnh copy được, cổng và dữ liệu cụ thể, không viết "làm như bình thường".
- Kết quả mong đợi có nguồn: mã AC, `BR-...` của đặc tả, quyết định `D..` của TL, mục trong plan.md hoặc architecture.md.
- Không dán secret, token, chữ ký, mật khẩu hay dữ liệu cá nhân. Chỉ dùng dữ liệu giả. Log dán ngắn, quanh một `request_id`.
- Lỗi do công tắc chaos cố ý gây ra không phải bug; ghi rõ công tắc nào đang bật khi báo.
- Khi được, kèm một test tự động tái hiện bug, đánh dấu `{ todo: 'BUG-nnn: ...' }` (test-strategy.md mục 3).

## 2. Mẫu

````markdown
# BUG-<nnn>: <service>: <triệu chứng ngắn, kèm điều kiện>

| Trường | Giá trị |
|---|---|
| Trạng thái | Mới (xem test-strategy.md mục 7.1) |
| Severity | S1, S2, S3 hoặc S4 (tester đề xuất), kèm một câu lý do |
| Priority đề xuất | P1, P2 hoặc P3 (TL chốt) |
| Task, AC | S1-xx; AC-S1-xx-yy, BR-..., D.. |
| Test case phát hiện | TC-S1-xx-yy |
| Test tái hiện tự động | `<đường dẫn file test>` "<tên test>", hoặc "Không có" và lý do |
| Người báo, ngày | tester, dd/mm/yyyy |

## Tóm tắt
<1–3 câu: chuyện gì xảy ra, ảnh hưởng tới người mua, dữ liệu hoặc vận hành>

## Môi trường
- Branch và commit: <branch> @ <git rev-parse --short HEAD>
- Chạy ở: instance portable `<tên>` (PostgreSQL <cổng>, Redis <cổng>, SMTP <cổng>, Mailpit <cổng>) | CI | staging
- Service: <api 4100/9502, payment-mock 4102/9504, worker 9503, Caddy 8180/9280...>, khởi động bằng `node src/main.ts`
- Công cụ: Node.js <bản>, Caddy <bản>, k6 <bản>
- Khác mặc định: <biến môi trường đã đổi, công tắc chaos đang bật>

## Điều kiện trước
<dữ liệu và trạng thái cần có trước bước 1>

## Bước tái hiện
1. ...
2. ...

## Kết quả mong đợi
<kèm nguồn>

## Kết quả thực tế
<status code, header, body, giá trị trong database, metric>

## Tỉ lệ tái hiện
<ví dụ 4/4>

## Bằng chứng
<output của lệnh, dòng log JSON quanh request_id, metric; đã che secret>

## Nguyên nhân nghi ngờ và cách sửa đề xuất
<file:dòng, cơ chế; cách vòng nếu có. Dev quyết định cách sửa>
````

## 3. Lấy thông tin trên máy này

Lệnh PowerShell 5.1, chạy trong worktree, `$git` là git của GitHub Desktop (team-brief):

| Cần | Lệnh |
|---|---|
| Branch và commit | `& $git branch --show-current`, `& $git rev-parse --short HEAD` |
| Instance đang chạy | `powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\a\.flashmart-dev\infra.ps1 status -Instance tester` |
| Phiên bản service | `(curl.exe -s http://127.0.0.1:9502/metrics) \| Select-String flashmart_build_info` (9502 api, 9503 worker, 9504 payment-mock của tester) |
| Header và body của một request | `curl.exe -s -i -H "x-request-id: qa-bug-1" http://127.0.0.1:8180/api/public/products` |
| Log theo `request_id` | Service chạy bằng `Start-Process -RedirectStandardOutput <file>`; `Select-String -Path <file> -Pattern qa-bug-1` |
| Dữ liệu trong database | `$env:PGPASSWORD='flashmart-local-only'; & C:\Users\a\.flashmart-dev\pgsql\bin\psql.exe -w -h 127.0.0.1 -p 55440 -U flashmart -d flashmart -c "<SQL chỉ đọc>"` |
| Job của BullMQ | `C:\Users\a\.flashmart-dev\redis\Redis-8.12.2-Windows-x64-msys2\redis-cli.exe -p 56380 -n 0 HGETALL bull:order-expiry:<order_id>` |
| Email | `Invoke-RestMethod "http://127.0.0.1:58025/api/v1/search?query=..."`. Tiếng Việt trong JSON của Mailpit hiện sai trong PowerShell 5.1; đọc bằng `fetch` của Node |

## 4. Form GitHub

`.github/ISSUE_TEMPLATE/bug.yml` chưa có các trường severity, test case, test tái hiện, commit. Khi TL chuyển bug lên GitHub issue: dán nội dung file bug vào issue và ghi số issue vào file. Việc sửa form và thêm label `severity:s1` đến `severity:s4`, `prio:p3` chờ TL quyết định.

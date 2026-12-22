# Chiến lược test FlashMart

> Người viết: tester. Bản chính thức đợt 1, cập nhật 21/12/2026. Thay cho bản nháp ngày 17/12/2026 của QA-1 (viết khi còn định dùng Docker và hạ tầng chung).
> Đầu vào: [plan.md](../plan.md), [architecture.md](../architecture.md), [team.md](../team.md) mục 5.3 và 7, [versions.md](../versions.md), đặc tả trong [docs/specs/](../specs/).
> Test case: [test-cases-sprint-1.md](test-cases-sprint-1.md). Mẫu bug: [bug-template.md](bug-template.md). Bug: [bugs/](bugs/). Báo cáo: [reports/](reports/).

## 1. Mục tiêu

- Mỗi acceptance criteria (AC) của plan và của đặc tả có ít nhất một test case (TC) đã chạy thật, kết quả ghi trong báo cáo (Definition of Done của tester, team.md mục 7).
- Bắt sớm các lỗi đắt nhất của shop flash sale: bán vượt tồn kho, xử lý một thanh toán hai lần, nhận callback giả, cache nhầm trang riêng hoặc lỗi 5xx, lộ secret hay dữ liệu cá nhân trong log.
- Kiểm các quy ước vận hành mà Sprint 2 đến 6 dựa vào: tên và label của metric, log JSON có `request_id`, health và metrics chỉ ở cổng nội bộ, tắt máy an toàn, công tắc chaos.

## 2. Phạm vi Sprint 1

| Nhóm | Task | Trọng tâm |
|---|---|---|
| Nền tảng | S1-01, S1-02 | Unit test của `packages/telemetry`; migrate và seed chạy lại nhiều lần |
| api | S1-03, S1-04, S1-06, S1-08, S1-14 | `Cache-Control` theo route, cache-aside; 200 đơn đồng thời; callback idempotent; admin, rate limit, audit log |
| payment-mock, worker | S1-05, S1-07 | Chữ ký HMAC và cửa sổ thời gian, chaos; đơn hết hạn trả tồn kho, email, xoá cache CDN, metric nghiệp vụ và hàng đợi |
| web, gateway | S1-09, S1-10 | Mua hàng bằng trình duyệt; một origin, định tuyến theo path, `x-request-id` |
| Đóng gói, tải, CI | S1-11, S1-12, S1-13 | Dockerfile và Compose; k6 smoke; test tích hợp trong CI |

Ngoài phạm vi: thanh toán và dữ liệu người dùng thật (plan.md mục 1.4); ngưỡng latency ở local (máy dùng chung, số đo chỉ để tham khảo); trình duyệt ngoài Chromium; accessibility.

## 3. Các tầng test và công cụ

| Tầng | Công cụ | Chạy ở đâu | Chặn merge |
|---|---|---|---|
| Unit | `node --test` của Node.js 26 (`npm.cmd test`), `node:assert/strict`, `mock` | Máy dev, CI job `test` | Có |
| Integration | `node --test --test-concurrency=1` (`npm.cmd run test:integration`) với PostgreSQL, Redis, Mailpit thật | Instance portable của mỗi người (mục 5.1); CI job `integration` với service container | Có |
| Hộp đen qua gateway | Caddy 2.11.9 (binary chính thức) chạy `deploy/caddy/Caddyfile`; `curl.exe`; script `node`; `npm.cmd run check:gateway` | Instance của tester, cổng riêng (mục 5.2) | Không; điều kiện để tester ra `VERDICT: PASS` |
| Smoke, tải | k6 2.4.0 (binary chính thức), kịch bản trong `loadtest/` | Như trên; staging từ Sprint 5 | Không; smoke là điều kiện release |
| E2E web | `@playwright/test` (TL cho phép), Chromium | Khi có S1-09 | Chưa |
| Hợp đồng | Redocly CLI lint OpenAPI trong `docs/specs/`; kiểm schema phản hồi trong test integration | Máy dev, CI | Lint: đề xuất thêm vào job `lint` |
| Cấu hình và đóng gói | Đọc Dockerfile, Compose; `npm.cmd run check:images`; `caddy validate`, `caddy fmt --diff`; actionlint 1.7.12 kèm shellcheck 0.11.0 | Máy dev (binary trong `C:\Users\a\.flashmart-dev\tools\`); build image thật ở CI job `images` | `check:images`, actionlint: có (job `lint`) |
| Bảo mật | gitleaks 8.30.1; các TC chữ ký, cổng nội bộ, che log, cache nhầm | CI job `gitleaks`; các tầng trên | gitleaks: có |

Quy ước khi viết test:
- Tên test bắt đầu bằng mã TC, ví dụ `it('TC-S1-04-01 ...')`; chạy một nhóm bằng `--test-name-pattern="TC-S1-04-"`. File test do tester viết có tiền tố `qa-` (`apps/api/test/integration/qa-orders.test.ts`).
- Test của script `test` không cần mạng, database hay Redis. Test cần chúng nằm trong `test/integration` và script `test:integration`.
- Chờ việc bất đồng bộ (job, email, callback) bằng vòng hỏi có giới hạn (`waitFor`), không `sleep` cố định. App trong test nghe cổng ngẫu nhiên (`listen(0)`).
- Bug đã biết có test tái hiện đánh dấu `{ todo: 'BUG-nnn: ...' }`: test vẫn chạy mỗi lần, báo `todo`, không làm fail lượt chạy. Dev bỏ `todo` trong commit sửa bug và test phải pass. Không dùng `skip`.

## 4. Dữ liệu test

### 4.1 Database và Redis của từng loại test

| Loại | Database, Redis | Dữ liệu |
|---|---|---|
| Integration | `flashmart_test` (và `flashmart_test_*`), Redis DB 15 của instance mình | Seed của S1-02: 50 sản phẩm, FM-0001 flash sale 100 cái, sản phẩm thường 5.000 cái |
| Hộp đen, k6 | `flashmart` và Redis DB 0 của instance tester | Như trên, cộng đơn do test tạo |
| Email | Mailpit của instance mình | Người nhận cố định `customer@flashmart.test` (BR-P79) |

### 4.2 Dữ liệu sinh trong test

- `customer_ref` giả: `qa-<ca>-<n>` cho test tay và integration, `k6-<run>-<vu>` cho k6. `x-request-id` của test tay bắt đầu bằng `qa-` để tìm lại trong log.
- Chỉ dùng dữ liệu giả (`*.example.com`, `*.flashmart.test`). Không ghi secret vào log, bug hay báo cáo.

### 4.3 Reset

- Integration: harness tự `TRUNCATE` rồi seed lại ở đầu mỗi file; từ chối database không tên `flashmart_test*` và Redis DB khác 15; không `FLUSHALL`.
- Hộp đen: không cần reset. Trước mỗi lần chạy k6 `flash-sale`, đặt lại tồn kho FM-0001 về 100.
- Email: tìm theo `message-id:"order-confirmation-<order_id>@flashmart.test"`; không xoá toàn bộ hộp thư.

## 5. Môi trường

### 5.1 Instance portable cho từng thành viên

Máy chưa có Docker (plan.md mục 14.1, U-01). PostgreSQL 18.7, Redis 8.12 và Mailpit chạy từ binary portable, mỗi thành viên một instance riêng, chỉ nghe trên `127.0.0.1`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\a\.flashmart-dev\infra.ps1 start -Instance tester   # status, stop
```

| Instance | PostgreSQL | Redis | SMTP | Mailpit (UI, API) | Cổng service của người dùng instance |
|---|---|---|---|---|---|
| tester | 55440 | 56380 | 56025 | 58025 | api 4100/9502, payment-mock 4102/9504, worker 9503, web 3100/9501, Caddy 8180/9280 |

Bảng đủ cho mọi instance nằm trong `C:\Users\a\.flashmart-dev\team-brief.md`. Quy tắc:
- Chỉ dùng instance và cổng của mình. Không start, stop hay reset instance của người khác.
- Test trỏ tới instance bằng biến môi trường, không bằng file `.env`:

```powershell
$env:POSTGRES_PORT='55440'; $env:POSTGRES_PASSWORD='flashmart-local-only'; $env:TEST_REDIS_URL='redis://127.0.0.1:56380/15'
$env:TEST_SMTP_HOST='127.0.0.1'; $env:TEST_SMTP_PORT='56025'; $env:TEST_MAILPIT_URL='http://127.0.0.1:58025'
npm.cmd run test:integration
```

### 5.2 Chạy cả stack để test hộp đen

1. `npm.cmd run db:migrate`, `npm.cmd run db:seed` trên database `flashmart` của instance mình (biến `POSTGRES_*`).
2. Chạy api, payment-mock, worker bằng `node src/main.ts` trong thư mục của từng app, cổng theo bảng ở mục 5.1, `REDIS_URL` trỏ Redis DB 0 của instance; Caddy chạy `caddy run --config deploy/caddy/Caddyfile --adapter caddyfile` với `CADDY_HTTP_PORT`, `CADDY_METRICS_PORT`, `*_UPSTREAM` của mình. Dùng `Start-Process ... -PassThru -RedirectStandardOutput`, ghi PID để dừng đúng tiến trình đã chạy. Log ghi vào `loadtest/results/` (git bỏ qua).
3. Secret (`PAYMENT_HMAC_SECRET`, `CHAOS_TOKEN`, `REVALIDATE_TOKEN`) sinh ngẫu nhiên trong biến môi trường của lần chạy, không ghi file, không in ra. Ca nào cần secret (callback ký đúng, chaos) chạy trong cùng lệnh shell đã khởi động service.
4. Khi web (S1-09) chưa có: k6 chạy với `-e WEB_PAGES=false`, `check:gateway` chạy với `--stub-web <cổng web của mình>`.
5. Không có cách đặt thời gian sống của đơn bằng biến môi trường (`ORDER_TTL_MINUTES = 15` cố định trong code): kiểm job `order-expiry` trong Redis (`delay`, `ZSCORE bull:order-expiry:delayed`) và đợi 15 phút thật cho một đơn.
6. Xong việc: dừng mọi tiến trình đã chạy và kiểm không còn gì nghe trên cổng của mình.

Giới hạn của Windows và PowerShell 5.1:
- Không có tín hiệu POSIX: `Stop-Process` giết process ngay, handler SIGTERM không chạy. Tắt máy an toàn chỉ kiểm được bằng unit test hoặc trong container Linux.
- `Invoke-RestMethod` đọc JSON không khai báo charset (API của Mailpit) theo ISO-8859-1, nên tiếng Việt hiện sai. Kiểm nội dung UTF-8 bằng `fetch` của Node.
- Tên biến không phân biệt hoa thường (`$m` và `$M` là một); chuỗi `"\n"` không phải xuống dòng (dùng `` `n ``); chuỗi có dấu nháy kép truyền vào lệnh ngoài (`node -e`) dễ hỏng, nên đưa script vào `node --input-type=module` qua stdin.

### 5.3 Cổng gateway và `BASE_URL`

- Mọi test qua gateway đọc `BASE_URL`, là `CADDY_HTTP_PORT` của người chạy (tester: `http://127.0.0.1:8180`). Cổng 8080 mặc định có thể đang bị chương trình khác giữ.
- Gọi `127.0.0.1`, không gọi `localhost`: trên Windows `localhost` có thể ra `::1`, nơi một chương trình khác có thể đang nghe.
- Trước khi chạy, kiểm "đúng app": `GET {BASE_URL}/api/public/products` trả danh sách SKU `FM-0001` → `FM-0050` và có header `x-request-id` (k6 `setup()` đã làm việc này).

### 5.4 CI

GitHub Actions trên `ubuntu-24.04` (`.github/workflows/ci.yml`): `lint` (ESLint, Prettier, `check:images`, actionlint), `typecheck`, `test`, `integration` (service container `postgres:18.7-alpine` và `redis:8.8.6-alpine`, TL D23), `images` (build mọi Dockerfile, không push, chỉ trên pull request), `gitleaks`. Job `integration` chưa có Mailpit nên test cần Mailpit sẽ fail ở đó (BUG-005).

Phiên bản ở local khác CI: Redis portable là 8.12, Compose và CI dùng 8.8.6. Kết quả của CI là chuẩn.

### 5.5 Chưa có

- Docker Desktop (U-01): `docker compose --profile app up --build`, build và chạy image, tắt máy trong container, k6 bằng image. Tới khi có Docker: đọc Dockerfile và Compose, mô phỏng bước `npm ci` của image bằng npm, và dựa vào job `images` của CI.
- web (S1-09): E2E Playwright, các dòng web của bảng cache, AC "một origin".
- Staging (Sprint 5).

## 6. Tiêu chí bắt đầu và kết thúc

| Mốc | Điều kiện |
|---|---|
| Bắt đầu kiểm một task | Code của task đã gộp vào branch tester được giao; lint, typecheck, unit test pass trên worktree của tester; instance của tester `up` |
| Task đạt (`VERDICT: PASS`) | Mọi AC kiểm được ở máy này đều có TC đã chạy với kết quả thật và pass, trừ chỗ chỉ lệch vì một bug S3 hoặc S4 đã ghi; không còn bug S1 hoặc S2 mở trên task |
| Task không đạt (`VERDICT: FAIL`) | Có bug S1 hoặc S2 mở trên task, hoặc một AC kiểm được bị fail |
| AC không kiểm được ở máy này | Do thiếu công cụ (Docker) hoặc task phụ thuộc chưa có (web S1-09, admin S1-08): ghi "chưa kiểm được" kèm lý do, không tính là pass, không làm task fail; báo cáo liệt kê để kiểm lại ở đợt sau |
| Kết thúc Sprint 1 | Mọi task S1-01 → S1-14 `PASS` và không còn AC "chưa kiểm được"; CI xanh trên branch (gồm `integration`, `images`); smoke pass và ca âm của smoke fail đúng cách; TC-S1-04-01 pass 3 vòng liên tiếp; E2E mua hàng (TC-S1-09-01) pass 3 lần |

## 7. Quản lý bug

### 7.1 Vòng đời

Mỗi bug là một file `docs/qa/bugs/BUG-<nnn>-<tên>.md` theo [bug-template.md](bug-template.md). Trường "Trạng thái" trong file:

```
Mới ──TL phân loại──> Đã nhận ──dev sửa, commit ghi mã bug, có test tái hiện──> Đã sửa ──tester chạy lại──> Đã kiểm ──> Đóng
          ├──> Không phải bug (đúng thiết kế, hoặc do công tắc chaos đang bật)
          ├──> Trùng (ghi mã bug gốc)
          └──> Hoãn (P3, vào backlog)
Chạy lại không đạt, hoặc bug quay lại ──> Mở lại
```

Khi có GitHub issue cho bug, ghi số issue vào file bug.

### 7.2 Severity (mức ảnh hưởng, tester đề xuất)

| Severity | Định nghĩa | Ví dụ |
|---|---|---|
| S1 Critical | Sai hoặc mất tiền, hàng; lỗ hổng bảo mật; luồng mua hỏng hoàn toàn; service không khởi động | Bán vượt tồn kho; một thanh toán xử lý hai lần; callback sai chữ ký được nhận; health hoặc chaos gọi được qua gateway; secret trong log |
| S2 Major | Chức năng chính sai một phần, có cách vòng; hoặc tín hiệu mà alert, SLO dựa vào bị sai | Đơn không tự huỷ; rate limit không chặn; 5xx thiếu `no-store`; metric của alert đo sai; label bị cấm |
| S3 Minor | Chức năng phụ sai, không ảnh hưởng tiền, dữ liệu hay tín hiệu cảnh báo | Thiếu `request_id` ở một loại phản hồi lỗi; metric nghiệp vụ không có alert đếm thiếu |
| S4 Trivial | Hình thức | Chính tả, tài liệu sai nhỏ |

Lỗi do công tắc chaos cố ý gây ra không phải bug. Công tắc chaos bật được khi `APP_ENV=production` là S1.

### 7.3 Priority (mức gấp, TL chốt)

| Priority | Ý nghĩa | Mặc định cho |
|---|---|---|
| P1 | Sửa trong đợt đang chạy; chặn merge vào `main` | S1; S2 trên luồng mua hoặc trên alert critical |
| P2 | Sửa trong sprint | S2 còn lại; S3 |
| P3 | Backlog | S3 ít ảnh hưởng; S4 |

## 8. Truy vết

- Mã TC `TC-S1-<task>-<nn>`, không dùng lại mã đã xoá. Mã AC của đặc tả `AC-S1-<task>-<nn>`. Quan hệ nhiều-nhiều.
- [test-cases-sprint-1.md](test-cases-sprint-1.md) có cột "Trạng thái" cho từng TC, cập nhật sau mỗi đợt kiểm.
- Báo cáo của mỗi đợt (`docs/qa/reports/`) có bảng AC → TC → kết quả thật cho từng task và một dòng `VERDICT` cho từng task.
- Kiểm hộp đen không tự động hoá được thì ghi lệnh và output quan trọng vào báo cáo.

## 9. Regression

| Mức | Khi nào | Chạy gì |
|---|---|---|
| R1 | Mỗi PR | Các job của CI (mục 5.4) |
| R2 | Mỗi đợt kiểm của tester | R1 trên worktree của tester, `test:integration` trên instance của tester, hộp đen qua Caddy, k6 smoke và ca âm của smoke |
| R3 | Trước PR vào `main` | R2, cộng E2E Chromium, `docker compose --profile app up --build` (khi có Docker), đợi một đơn hết hạn 15 phút thật |

- Mỗi bug được sửa có test tái hiện: fail trước bản sửa, pass sau bản sửa.
- Giữ các ca âm: chiến lược trừ kho đọc rồi ghi phải bán vượt (TC-S1-04-02); smoke phải fail khi api dừng hoặc payment-mock lỗi (TC-S1-12-02). Ca âm không fail nghĩa là chính test hỏng.
- Test chập chờn: ghi bug, không thêm retry để che.

## 10. Rủi ro khi test

| Rủi ro | Cách giảm |
|---|---|
| Máy dùng chung với agent khác và dự án khác | Instance và cổng riêng; dừng đúng PID mình chạy; không đụng tiến trình của worktree khác |
| Chập chờn vì thời gian và đồng thời | Vòng hỏi có giới hạn; phát 200 request cùng lúc và kiểm bất biến (không âm, đã bán không quá tồn kho đầu) thay vì thứ tự; chạy 3 vòng |
| Windows khác Linux | Tắt máy an toàn, image, healthcheck kiểm ở container hoặc CI; ghi rõ "không kiểm được ở đây" |
| Công cụ portable | Chỉ lấy từ GitHub release chính thức, kiểm SHA256 (Caddy chỉ công bố SHA-512) với file checksums của release |
| Secret lộ qua test | Secret chỉ trong biến môi trường của lần chạy; quét log sau mỗi lần chạy hộp đen (TC-S1-01-14) |
| Local khác CI | Phiên bản Redis khác (8.12 và 8.8.6); CI không có Mailpit (BUG-005) |

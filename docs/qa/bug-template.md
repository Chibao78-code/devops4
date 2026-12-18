# Mẫu báo bug

> Người viết: QA-1. Cập nhật 17/12/2026.
> Định nghĩa severity, priority và vòng đời bug: [test-strategy.md](test-strategy.md) mục 7.
> Form GitHub hiện có (`.github/ISSUE_TEMPLATE/bug.yml`) mới có một phần các trường dưới đây. Đề xuất cập nhật form ở mục 4.

## 1. Quy tắc

- Mỗi issue một bug. Tìm issue trùng trước khi tạo.
- Tái hiện ít nhất 2 lần trước khi báo. Bug chập chờn thì ghi tỉ lệ (ví dụ 3/10 lần) và các điều kiện đã thử.
- Người khác phải làm lại được các bước tái hiện: lệnh copy chạy được, dữ liệu cụ thể. Không viết "làm như bình thường".
- Kết quả mong đợi phải có nguồn: mã AC, mục trong plan.md, architecture.md hoặc đặc tả.
- Che secret, token, mật khẩu, chữ ký và dữ liệu cá nhân trước khi dán log hay ảnh. Chỉ dùng dữ liệu giả (`qa-<runId>-<n>`, `qa+<runId>@example.com`).
- Dán đoạn log ngắn quanh `request_id` (khoảng 50 dòng trở xuống), không dán cả file.
- Lỗi do công tắc chaos hoặc image game day cố ý gây ra không phải bug (test-strategy.md mục 7.2). Ghi rõ công tắc nào đang bật khi báo.

## 2. Mẫu

Tiêu đề: `bug: <service>: <triệu chứng ngắn, kèm điều kiện>`.
Ví dụ: `bug: api: POST /api/payments/callback trả 500 khi hai callback trùng đến cùng lúc`.

```markdown
## Tóm tắt
<1–2 câu: chuyện gì xảy ra, ảnh hưởng tới người dùng, dữ liệu hoặc vận hành>

## Môi trường
- Môi trường: local dev | local full | CI | staging | monitoring
- Máy: Windows <bản>, Docker Desktop <bản>, Node.js <bản> (nếu liên quan)
- Trình duyệt: <tên, bản> (bug giao diện)
- BASE_URL: <ví dụ http://127.0.0.1:8081>
- Cấu hình khác mặc định: <CHAOS_ENABLED, công tắc đang bật, biến môi trường đã đổi>

## Phiên bản
- Branch và commit: <branch> @ <git rev-parse --short HEAD>
- Image (chế độ full, staging): <sha-xxxxxxx hoặc version>
- flashmart_build_info: <version, commit>

## Điều kiện trước
<dữ liệu và trạng thái cần có trước bước 1>

## Bước tái hiện
1.
2.
3.

## Kết quả mong đợi
<kèm nguồn: AC-S1-xx-yy, plan.md, architecture.md mục ...>

## Kết quả thực tế
<status code, body, giá trị trong database, metric, ảnh>

## Tỉ lệ tái hiện
<ví dụ 5/5, hoặc 3/10 kèm điều kiện>

## request_id
<header x-request-id của request lỗi, hoặc mã hiện trên trang lỗi>

## Log, ảnh, bằng chứng
<đoạn log JSON quanh request_id, câu PromQL hoặc LogQL đã chạy, ảnh chụp; đã che secret>

## Phân loại
- Severity: S1 | S2 | S3 | S4 (người báo đề xuất, QA-1 xác nhận)
- Priority: P1 | P2 | P3 (TL hoặc PO chốt khi triage)
- AC liên quan: AC-S1-xx-yy
- Test case phát hiện: TC-S1-xx-yy

## Ghi chú
<cách vòng nếu có, nghi ngờ nguyên nhân, link liên quan>
```

Tóm tắt severity và priority (chi tiết ở test-strategy.md mục 7.2 đến 7.4):

| Severity | Khi nào | Priority mặc định |
|---|---|---|
| S1 Critical | Sai hoặc mất dữ liệu tiền, hàng; lỗ hổng bảo mật; luồng mua hàng hỏng hoàn toàn; không có cách vòng | P1 |
| S2 Major | Chức năng chính sai một phần, có cách vòng; tín hiệu mà alert, SLO dựa vào bị sai | P1 hoặc P2 |
| S3 Minor | Chức năng phụ sai, không ảnh hưởng tiền, dữ liệu, cảnh báo | P2 hoặc P3 |
| S4 Trivial | Lỗi hình thức | P3 |

## 3. Cách lấy thông tin

Lệnh PowerShell, chạy ở gốc repo:

- Branch và commit: `git branch --show-current`, `git rev-parse --short HEAD`.
- Phiên bản service đang chạy: `(Invoke-WebRequest http://127.0.0.1:9402/metrics).Content -split '\n' | Select-String flashmart_build_info`. Cổng nội bộ: 9401 web, 9402 api, 9403 worker, 9404 payment-mock.
- `request_id` của một request: `(Invoke-WebRequest <url>).Headers['x-request-id']`, hoặc `curl.exe -si <url>` rồi đọc header `x-request-id`.
- Log theo `request_id`, chế độ dev: log của app ở terminal; nếu đã chuyển hướng ra file thì `Select-String -Path <file> -Pattern <request_id>`.
- Log theo `request_id`, chế độ full: `docker compose -f deploy/compose/compose.yaml --env-file .env logs api worker | Select-String <request_id>`.
- Log theo `request_id`, từ Sprint 3: LogQL `{env="local"} | json | request_id="<id>"` (`request_id` không phải label, S3-03).
- Image và mã thoát của container: `docker inspect --format "{{.Config.Image}} {{.State.ExitCode}}" <container>`.
- Email đã gửi: `Invoke-RestMethod "http://127.0.0.1:8025/api/v1/search?query=to:<địa chỉ>"`.

## 4. Đề xuất cập nhật form GitHub `bug.yml`

Form hiện có các trường: chuyện gì xảy ra, cách tái hiện, kết quả mong đợi, môi trường (`local`, `staging`, `monitoring`), `request_id`, log, ưu tiên (`prio:p1`, `prio:p2`).

So với mẫu ở mục 2, form còn thiếu: kết quả thực tế, phiên bản và commit, điều kiện trước, tỉ lệ tái hiện, severity, priority P3, AC liên quan, test case phát hiện, lựa chọn môi trường `local full` và `CI`. Muốn thêm severity và P3 thì cần thêm label `severity:s1` đến `severity:s4` và `prio:p3` vào `.github/backlog.json`. Việc sửa form và label chờ TL quyết định; QA-1 không sửa trong đợt này.

## 5. Ví dụ đã điền

Ví dụ này dựa trên một kết quả kiểm thật ngày 17/12/2026. Chưa mở issue: TL cần quyết định đây là bug hay giới hạn chấp nhận được (câu hỏi Q-26 trong [test-cases-sprint-1.md](test-cases-sprint-1.md)).

**Tiêu đề:** `bug: telemetry: logger không che email, token lồng từ cấp 2 trở xuống và header x-signature`

**Tóm tắt.** `createLogger` chỉ che trường nhạy cảm ở cấp 0 và cấp 1. Email và token nằm sâu hơn một cấp, và header `x-signature` dưới `req.headers`, được ghi nguyên văn ra log. Hiện chưa service nào log dữ liệu như vậy, nhưng ở đợt 2 api sẽ log đơn hàng và callback.

**Môi trường.** local dev; Windows; Node.js 26.15.0.

**Phiên bản.** Branch `docs/s1-qa-strategy` @ `4a25099` (gồm `packages/telemetry` từ commit `cb3e911`, pino 10.4.0).

**Điều kiện trước.** Đã chạy `npm.cmd ci` ở gốc repo.

**Bước tái hiện.**
1. Mở PowerShell tại `packages/telemetry`.
2. Chạy:

```powershell
$script = @'
import { Writable } from 'node:stream';
import { createLogger } from './src/logger.ts';
const lines = [];
const destination = new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } });
const log = createLogger({ service: 'qa', env: 'local', version: '0', destination });
log.info({
  customer: { email: 'one-level@example.com' },
  order: { customer: { email: 'two-levels@example.com' } },
  payload: { card: { token: 'tok_nested' } },
  req: { headers: { authorization: 'Bearer x', 'x-signature': 'sig-value' } },
}, 'probe');
console.log(lines.join(''));
'@
node --input-type=module -e $script
```

**Kết quả mong đợi.** Mọi giá trị email, token, chữ ký được thay bằng `[REDACTED]` (architecture.md mục 7.3 liệt kê `*.email`, `*.token`, `*.signature`; S3-04).

**Kết quả thực tế.** `one-level@example.com` và `Bearer x` bị che. `two-levels@example.com`, `tok_nested`, `sig-value` xuất hiện nguyên văn.

**Tỉ lệ tái hiện.** 2/2.

**request_id.** Không áp dụng (gọi logger trực tiếp, ngoài request).

**Log.**

```json
{"level":"info","time":"2026-12-17T07:51:40.487Z","service":"qa","env":"local","version":"0","customer":{"email":"[REDACTED]"},"order":{"customer":{"email":"two-levels@example.com"}},"payload":{"card":{"token":"tok_nested"}},"req":{"headers":{"authorization":"[REDACTED]","x-signature":"sig-value"}},"msg":"probe"}
```

**Phân loại.**
- Severity: S2. Lớp che thứ nhất không phủ hết những gì architecture.md mô tả; chưa có dữ liệu thật bị lộ. Alloy (S3-04) chỉ che thêm email và số điện thoại, không che token.
- Priority đề xuất: P2. Sửa trước khi các service ở đợt 2 log dữ liệu nghiệp vụ.
- AC liên quan: chờ đặc tả (plan S1-01, S3-04).
- Test case phát hiện: TC-S1-01-02.

**Ghi chú.** Trong pino, `*.email` chỉ khớp đúng một cấp lồng. Đã thử với pino 10.4.0: các đường dẫn `*.*.email`, `*.*.token` và `req.headers["x-signature"]` được chấp nhận và che đúng. Cách khác là giữ nguyên danh sách và đặt quy tắc không log object lồng chứa dữ liệu cá nhân, kèm review.

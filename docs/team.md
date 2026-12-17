# Nhóm dự án FlashMart: quy tắc làm việc

> Áp dụng từ 17/12/2026. Vai trò tổng quát ở [plan.md](plan.md) mục 2.1.

## 1. Thành viên

| Vai trò | Mã | Phạm vi |
|---|---|---|
| Product owner | PO (bạn) | Chốt phạm vi, quyết định, merge vào `main` |
| Tech lead | TL (Kiro, phiên chính) | Chia việc, review, tích hợp vào branch `sprint-N`, báo cáo |
| BA Storefront & Checkout | BA-1 | Xem hàng, đặt hàng, flash sale, admin, toàn bộ hợp đồng API của `api`, trang web |
| BA Payments & Jobs | BA-2 | Cổng thanh toán giả lập, callback, các job của worker, sự kiện audit |
| Dev Platform | DEV-1 | `packages/telemetry` |
| Dev Data | DEV-2 | `packages/db`: schema, migration, seed |
| Dev API | DEV-3 | `apps/api` |
| Dev Payments & Worker | DEV-4 | `apps/payment-mock`, `apps/worker` |
| Dev Web & Gateway | DEV-5 | `apps/web`, Caddy |
| QA lead | QA-1 | Chiến lược test, test case, bug template |
| QA API | QA-2 | Test tích hợp và test hợp đồng API |
| QA E2E & tải | QA-3 | Test end-to-end, k6 |

Agent chỉ được tạo khi tới lượt việc của mình (theo đợt ở mục 3).

## 2. Quy tắc chung cho mọi agent

1. **Chỗ làm việc:** mỗi agent làm trong git worktree riêng `C:\Devops\Devop4\.worktrees\<tên>`, trên branch riêng tách từ `sprint-N`. Không sửa file ngoài worktree của mình, không checkout branch khác trong thư mục chính.
2. **Git:** commit theo Conventional Commits, ghi mã task trong message (ví dụ `feat(db): add orders schema (S1-02)`). Không push, không merge, không đổi `git config`, không rewrite lịch sử.
3. **Hạ tầng local:** dùng PostgreSQL, Redis, Mailpit đang chạy (project Compose `flashmart`). Cần database riêng thì tạo database có tên riêng, không xoá database `flashmart`. Không dừng hay xoá container nào mình không tạo, nhất là các container `splitly-*` của dự án khác.
4. **Secret:** copy `C:\Devops\Devop4\.env` vào worktree nếu cần. Không commit `.env`, không in secret ra log hay báo cáo.
5. **Môi trường:** Windows, PowerShell. Gọi `npm.cmd` thay cho `npm` (execution policy chặn `npm.ps1`). Node.js 26, chạy TypeScript trực tiếp bằng `node`, test bằng `node --test`.
6. **Phiên bản:** dependency mới phải ghim phiên bản chính xác và ghi vào `docs/versions.md`, có nguồn kiểm chứng.
7. **Nguồn sự thật:** `docs/plan.md`, `docs/architecture.md`, các ADR và đặc tả trong `docs/specs/`. Thấy mâu thuẫn hoặc thiếu thông tin thì ghi vào báo cáo, không tự ý sửa plan hay architecture.
8. **Không đoán quy tắc nghiệp vụ:** nếu đặc tả chưa nói, chọn phương án đơn giản nhất phù hợp với plan và ghi rõ là giả định.

## 3. Quy trình theo đợt

| Đợt | Agent | Đầu ra |
|---|---|---|
| 1 | BA-1, BA-2, DEV-1, DEV-2, QA-1 | Đặc tả và hợp đồng API; `packages/telemetry`; `packages/db`; chiến lược test và test case nháp |
| 2 | DEV-3, DEV-4, DEV-5, QA-2 | `apps/api`, `apps/payment-mock`, `apps/worker`, `apps/web`, Caddy; test tích hợp API |
| 3 | QA-3 và Dev sửa lỗi | Dockerfile, k6, test tích hợp trong CI, kiểm chứng toàn bộ acceptance criteria của Sprint 1 |

Sau mỗi đợt, TL review từng branch, merge vào `sprint-N` (`--no-ff`), chạy lại lint, typecheck, test, rồi mới mở đợt sau. Khi GitHub sẵn sàng (Sprint 0), `sprint-N` được đẩy lên và mở PR vào `main` để PO merge.

## 4. Definition of Done theo vai trò

| Vai trò | Xong khi |
|---|---|
| BA | Mỗi task được giao có quy tắc nghiệp vụ, hợp đồng dữ liệu, tình huống lỗi và tiêu chí chấp nhận dạng Given/When/Then; có danh sách giả định và câu hỏi mở |
| Dev | Code chạy được; có test; `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run format:check` đều exit 0; có mục "Giải thích cho người học" trong báo cáo |
| QA | Mỗi acceptance criteria có ít nhất một test case truy vết được; bug ghi theo mẫu, có bước tái hiện |

## 5. Mẫu báo cáo bàn giao

Mỗi agent kết thúc bằng một báo cáo gồm:
1. Đã làm gì: danh sách commit (hash và message).
2. Kiểm chứng: lệnh đã chạy và kết quả thật.
3. Giả định đã đặt và câu hỏi mở cho TL hoặc PO.
4. Vấn đề phát hiện ở plan, architecture hoặc phần việc của agent khác.
5. Giải thích cho người học (Dev): khái niệm chính, vì sao chọn cách làm này, câu hỏi phỏng vấn liên quan.

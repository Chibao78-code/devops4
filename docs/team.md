# Nhóm dự án FlashMart: quy tắc làm việc

> Áp dụng từ 17/12/2026. Cập nhật cùng ngày: phần code do Dev team (workflow wf-coder) đảm nhận, các agent của TL làm việc khác. Vai trò tổng quát ở [plan.md](plan.md) mục 2.1.

## 1. Thành viên

| Vai trò | Mã | Phạm vi |
|---|---|---|
| Product owner | PO (bạn) | Chốt phạm vi, quyết định, merge vào `main`, chuyển bug và yêu cầu sửa cho Dev team |
| Tech lead | TL (Kiro, phiên chính) | Chia việc cho các agent bên dưới, review đầu ra, đưa tài liệu của nhóm vào branch của Dev team, báo cáo |
| Dev team | DEV (workflow wf-coder, một phiên Kiro khác) | Toàn bộ code: mọi app, package, Dockerfile, Compose, CI. Làm thẳng trong thư mục chính `C:\Devops\Devop4`, commit vào branch `chore/sprint-0-foundation` |
| BA Storefront & Checkout | BA-1 | Xem hàng, đặt hàng, flash sale, admin, audit log, trang web; hợp đồng API của `api` (trừ callback thanh toán) |
| BA Payments & Jobs | BA-2 | Cổng thanh toán giả lập, callback, các job của worker, sự kiện audit |
| Code reviewer | REV-1 | Review từng commit của Dev team theo plan, architecture và ADR |
| QA lead | QA-1 | Chiến lược test, test case, bug template |
| QA kiểm chứng | QA-2 | Chạy lại test và kiểm chứng acceptance criteria trên môi trường riêng, ghi bug |
| QA E2E & tải | QA-3 | Test end-to-end, kiểm chứng kết quả k6 (khi Dev team làm xong web và k6) |
| SRE | SRE-1 | Bản nháp tài liệu vận hành: chính sách sự cố, chính sách telemetry, SLO, mẫu runbook và postmortem |
| Mentor | MENTOR-1 | Ghi chú học cho PO về từng task Dev team đã làm xong (plan mục 2.2) |

Agent chỉ được tạo khi tới lượt việc của mình (theo đợt ở mục 3). TL không nhắn được cho Dev team và không dừng được workflow đó, nên bug và yêu cầu sửa do PO chuyển cho Dev team.

## 2. Quy tắc chung cho các agent của TL

1. **Chỗ làm việc:** mỗi agent làm trong git worktree riêng `C:\Devops\Devop4\.worktrees\<tên>`, trên branch riêng do TL tạo từ commit mới nhất của Dev team. Thư mục chính là chỗ làm của Dev team: chỉ được đọc, không sửa file, không chạy lệnh git làm đổi trạng thái ở đó (`checkout`, `add`, `commit`, `stash`, `reset`, `merge`). Không sửa file ngoài worktree của mình.
2. **Git:** commit theo Conventional Commits, ghi mã task trong message (ví dụ `docs(qa): verify stock reservation (S1-04)`). Không push, không merge, không đổi `git config`, không rewrite lịch sử.
3. **Hạ tầng local:** PostgreSQL, Redis, Mailpit của project Compose `flashmart` thuộc Dev team. Được đọc; không xoá hay sửa dữ liệu database `flashmart`; không dùng database `flashmart_test` vì test tích hợp của Dev team chạy trên đó. Cần chạy test tích hợp thì tạo container tạm riêng, tên bắt đầu bằng mã agent (ví dụ `qa2-postgres`), map vào cổng còn trống của `127.0.0.1`, xoá khi xong. Không dừng hay xoá container nào mình không tạo, nhất là `flashmart-*`, `splitly-*`, `rutgon-*`.
4. **Secret:** copy `C:\Devops\Devop4\.env` vào worktree nếu cần. Không commit `.env`, không in secret ra log hay báo cáo.
5. **Môi trường:** Windows, PowerShell. Gọi `npm.cmd`, `npx.cmd` thay cho `npm`, `npx` (execution policy chặn file `.ps1`). Node.js 26, chạy TypeScript trực tiếp bằng `node`, test bằng `node --test`.
6. **Phiên bản:** dependency mới phải ghim phiên bản chính xác và ghi vào `docs/versions.md`, có nguồn kiểm chứng.
7. **Nguồn sự thật:** `docs/plan.md`, `docs/architecture.md`, các ADR và đặc tả trong `docs/specs/`. Code đã commit của Dev team là hiện trạng; thấy code lệch tài liệu, hoặc tài liệu mâu thuẫn, thiếu thông tin thì ghi vào báo cáo, không tự ý sửa plan, architecture hay code.
8. **Không đoán quy tắc nghiệp vụ:** nếu đặc tả chưa nói, chọn phương án đơn giản nhất phù hợp với plan và ghi rõ là giả định.

## 3. Quy trình theo đợt

| Đợt | Agent | Đầu ra |
|---|---|---|
| 1 | BA-1, BA-2, QA-1 | Đặc tả và hợp đồng API của Sprint 1; chiến lược test, bug template, test case nháp |
| 2 | REV-1, QA-2, SRE-1, MENTOR-1 | Review và kiểm chứng S1-01 đến S1-04; bản nháp tài liệu vận hành; ghi chú học Sprint 1 |
| Lặp lại | REV-1, QA-2, MENTOR-1 | Mỗi khi Dev team commit xong một task: review, kiểm chứng, ghi chú học |
| Khi có web và k6 | QA-3 | Test end-to-end, kiểm chứng S1-09 đến S1-12 |

Sau mỗi đợt, TL review đầu ra rồi đưa vào branch của Dev team bằng một commit chỉ chứa file tài liệu mới, chọn lúc Dev team vừa commit xong để không đụng phần code đang làm dở. Bug ghi ở `docs/qa/bugs/`; TL tổng hợp và báo PO để chuyển cho Dev team. Khi GitHub sẵn sàng, PO đẩy branch của Dev team lên và mở PR vào `main`; branch đã chứa cả Sprint 0 và Sprint 1 nên TL sẽ đề xuất cách tách PR theo sprint trước khi đẩy.

## 4. Definition of Done theo vai trò

| Vai trò | Xong khi |
|---|---|
| BA | Mỗi task được giao có quy tắc nghiệp vụ, hợp đồng dữ liệu, tình huống lỗi và tiêu chí chấp nhận dạng Given/When/Then; có danh sách giả định và câu hỏi mở |
| Dev team | Theo plan mục 2.5: code có test; `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run format:check` đều exit 0. TL không giao việc trực tiếp cho Dev team nên REV-1 và QA-2 kiểm lại |
| Reviewer | Mỗi commit có kết luận (đạt, đạt kèm góp ý, cần sửa); mỗi góp ý có mức độ, vị trí file và dòng, lý do, cách sửa đề xuất |
| QA | Mỗi acceptance criteria có ít nhất một test case truy vết được; kết quả kiểm chứng ghi rõ lệnh, môi trường và kết quả thật; bug ghi theo mẫu, có bước tái hiện |
| SRE | Tài liệu khớp plan mục 6 đến 8 và code hiện có; ghi rõ là bản nháp chờ PO review |
| Mentor | Mỗi task có khái niệm chính, chỉ tới đúng file và dòng code, cách tự chạy để thấy kết quả, câu hỏi phỏng vấn kèm gợi ý trả lời, một bài tập nhỏ |

## 5. Mẫu báo cáo bàn giao

Mỗi agent của TL kết thúc bằng một báo cáo gồm:
1. Đã làm gì: danh sách commit (hash và message).
2. Kiểm chứng: lệnh đã chạy và kết quả thật.
3. Giả định đã đặt và câu hỏi mở cho TL hoặc PO.
4. Vấn đề phát hiện ở plan, architecture, code của Dev team hoặc phần việc của agent khác.
5. Giải thích cho người học (bắt buộc với MENTOR-1): khái niệm chính, vì sao chọn cách làm này, câu hỏi phỏng vấn liên quan.

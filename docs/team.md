# Nhóm dự án FlashMart: quy tắc làm việc

> Áp dụng từ 18/12/2026, thay cho mô hình ngày 17/12 (Dev team là workflow wf-coder, cùng nhiều sub-agent tạm). Cập nhật 21/12/2026: người dùng giữ vai trò PO, CEO và CTO; chuyển sang máy mới; tech lead được huy động thêm agent. Vai trò tổng quát ở [plan.md](plan.md) mục 2.1. Luật chung cho mọi agent ở [AGENTS.md](../AGENTS.md). Cập nhật 22/12/2026: mục 0 tả cách team đã làm việc thật trong Sprint 1-7; mục 1-5 là thiết kế ban đầu, vẫn đúng về vai trò và việc được làm.

## 0. Cách team đã làm việc thật (21-22/12/2026)

- **Một agent mỗi lúc.** Tài khoản Kiro có giới hạn mức dùng, nên TL chạy từng thành viên một bằng sub-agent, không chạy song song nhiều dev như mục 3 dự tính. Agent làm tiết kiệm: chỉ đọc phần cần, lọc output lệnh.
- **Lời giao việc là một brief.** Mỗi lượt có một file brief (việc, các bước, điều kiện xong) và một brief chung cho cả team (máy, cổng, luật). Brief và báo cáo bàn giao nằm ngoài repo, trong thư mục làm việc của team trên máy dev; phần cần giữ lâu dài được đưa vào repo: đặc tả (`docs/specs/`), báo cáo QA (`docs/qa/reports/`), nhật ký quyết định ([decisions.md](decisions.md)).
- **Tên agent theo mảng việc:** `ba`, `dev-backend`, `dev-worker`, `dev-web`, `dev-infra`, `dev-obs`, `dev-alerting`, `dev-cloud`, `dev-chaos`, `dev-ext`, `dev-followups`, `tester`, `writer`. Mỗi agent có worktree `.worktrees/<agent>` và branch riêng (ví dụ `infra/sprint-5` của `dev-cloud`, `qa/sprint-1` của `tester`, `docs/sprint-7` của `writer`).
- **Không hỏi owner.** Từ 22/12 owner giao mọi quyết định hướng đi cho TL (D40). Thành viên ghi câu hỏi vào báo cáo; TL quyết định và ghi vào [decisions.md](decisions.md) (D1-D68). Việc chỉ owner làm được nằm ở [plan.md](plan.md) mục 14.
- **Commit sau từng bước, làm tiếp khi bị dừng (D41).** Máy khởi động lại (07:52 ngày 22/12) hoặc hết mức dùng thì agent dừng giữa chừng; lượt sau đọc log branch và báo cáo của mình rồi làm tiếp từ bước chưa commit.
- **Cổng gộp (merge gate).** TL chỉ gộp branch của thành viên vào branch sprint sau khi tự chạy lại lint, typecheck, test, format:check và test tích hợp trên instance `tl` của riêng TL; commit gộp có dạng `merge: ... (<agent>)`. Branch sprint xếp chồng: `feat/sprint-1` (đã chứa `chore/agent-team`), rồi `feat/sprint-2` tới `feat/sprint-7`, mỗi branch tách từ branch trước; owner mở một PR cho mỗi branch sprint theo thứ tự đó (plan mục 14).
- **Kiểm thử theo đợt.** Tester chạy 4 đợt (`docs/qa/reports/`): đợt 1-3 không có Docker (PostgreSQL, Redis, Mailpit, Prometheus, Grafana, Loki, Alloy bản portable chạy thẳng trên Windows), đợt 4 trên Docker Desktop. Bug được sửa trên branch follow-up rồi tester kiểm lại (vòng đời ở `docs/qa/test-strategy.md` mục 7.1).
- **Branch game day không merge trước game day (D44):** `fix/gd1-redis-stock-gate`, `fix/gd2-payment-resilience`, `fix/gd3-stock-check-constraint`, `fix/gd5-forbidden-labels`.
- **Docker đã có.** Owner cài Docker Desktop ngày 22/12/2026 (U-01); stack đầy đủ chạy theo `deploy/compose/README.md`. Cách chạy không Docker ở mục 6 vẫn dùng được cho test tích hợp.

## 1. Thành viên

| Vai trò | Ai | Làm gì | Không làm |
|---|---|---|---|
| Product owner (PO) | Bạn | Chốt phạm vi và thứ tự task, trả lời câu hỏi nghiệp vụ, nghiệm thu, publish branch, mở và merge PR | |
| CTO | Bạn | Duyệt việc nằm ngoài plan: đổi kiến trúc hoặc ADR, dependency ngoài plan, CI và bảo mật, quyền của agent, thao tác GitHub | |
| CEO | Bạn | Ngân sách AWS, lịch, cắt phạm vi khi bị trễ | |
| Tech lead (TL) | Kiro, phiên chat chính | Chọn task theo plan, giao việc, duyệt đặc tả, review code, quyết định bug nào phải sửa, gộp branch, báo cáo cho PO | Push, merge |
| BA | Agent `ba` (`.kiro/agents/ba.json`) | Viết đặc tả cho từng task: quy tắc nghiệp vụ, hợp đồng API, tình huống lỗi, tiêu chí chấp nhận dạng Given/When/Then, câu hỏi mở | Sửa code |
| Dev | Agent `dev` (`.kiro/agents/dev.json`); TL có thể chạy nhiều dev song song, mỗi dev một mảng (`dev-backend`, `dev-worker`, `dev-web`, `dev-infra`) | Code và viết test theo đặc tả; sửa bug tester báo | Sửa đặc tả hay tài liệu QA, push, merge |
| Tester | Agent `tester` (`.kiro/agents/tester.json`) | Kiểm từng tiêu chí chấp nhận theo đặc tả, chạy lại toàn bộ test, viết thêm test, báo bug | Sửa code nguồn (`src/`) |
| Reviewer | Agent review có sẵn của Kiro, TL gọi khi cần | Review diff của một branch: hành vi, rủi ro, test còn thiếu | Sửa code |

TL duyệt đặc tả và tự quyết trong phạm vi plan và ADR. Câu hỏi nghiệp vụ chuyển cho PO (PO quyết định ngày 18/12/2026); việc nằm ngoài plan chuyển cho CTO (21/12/2026).

## 2. Cách phối hợp

Agent không nói chuyện trực tiếp với nhau, không nhớ gì từ lần chạy trước và không hỏi PO. Mọi trao đổi đi qua TL và qua file trong repo:

| Từ | Tới | Qua |
|---|---|---|
| TL | BA, dev, tester | Lời giao việc: mã task, worktree, branch, tài liệu cần đọc, việc được phép làm trước |
| BA | TL, dev | Đặc tả `docs/specs/<mã-task>-<tên>.md` |
| Dev | TL, tester | Commit trên branch của task, báo cáo bàn giao |
| Tester | TL, dev | Báo cáo `docs/qa/reports/<mã-task>.md`, bug trong `docs/qa/bugs/` |
| TL | PO | Câu hỏi nghiệp vụ, PR sẵn sàng để merge, ghi chú học `docs/learning/sprint-N.md` |

## 3. Quy trình một task

1. TL giao task cho BA. BA viết đặc tả.
2. TL duyệt đặc tả. Có câu hỏi nghiệp vụ thì TL hỏi PO.
3. TL giao task kèm đặc tả cho dev. Dev code, viết test, chạy lint, typecheck, test.
4. TL review code.
5. Tester kiểm tra. Có bug thì quay lại bước 3. Sau 3 vòng vẫn chưa đạt thì TL báo PO.
6. Đạt thì TL gộp đặc tả, code và kết quả test vào branch của task, rồi báo PO publish và merge PR.

- **Đường tắt cho task kỹ thuật nhỏ** (CI, cấu hình, refactor, sửa bug nhỏ): bỏ bước 1 và 2. TL tự viết tiêu chí chấp nhận trong lời giao việc.
- **Chạy song song:** trong lúc dev code task N, BA viết đặc tả task N+1 và tester kiểm task N-1.
- **Ghi chú học** (plan.md mục 2.2): TL gom mục "Giải thích cho người học" trong báo cáo của dev vào `docs/learning/sprint-N.md`.

## 4. Chỗ làm việc và branch

| Ai | Thư mục | Branch |
|---|---|---|
| PO, TL | Thư mục gốc của repo (máy hiện tại: `C:\Users\a\Downloads\New folder\devops4`, mở bằng GitHub Desktop) | `main` |
| BA | `.worktrees/ba` | `docs/<mã-task>-spec`, branch nội bộ |
| Dev | `.worktrees/dev` | `feat/<mã-task>-<tên>` (hoặc `fix/`, `chore/`...), là branch PO publish |
| Tester | `.worktrees/tester` | `qa/<mã-task>`, branch nội bộ |

- TL tạo branch và chuyển branch trong các worktree. Agent không tự chuyển sang branch khác, không sửa file ngoài worktree của mình.
- Branch của dev tách từ đặc tả đã duyệt, hoặc từ `main` nếu đi đường tắt. Branch của tester tách từ commit dev bàn giao. Sau mỗi vòng test, TL gộp `qa/<mã-task>` vào branch của dev, nên test và báo cáo của tester đi cùng PR.
- PO publish: trong GitHub Desktop chọn worktree `dev` ở mục Current worktree, bấm Publish branch rồi Create Pull Request. Merge bằng Squash and merge (CONTRIBUTING.md mục 3).
- `.worktrees/` nằm trong `.gitignore`.

## 5. Hướng dẫn cho từng vai trò

### 5.1 BA

- **Đầu vào:** lời giao việc của TL; task và acceptance criteria trong plan.md; architecture.md, ADR; code đã có trên `main` (là hiện trạng).
- **Đầu ra:** `docs/specs/<mã-task>-<tên>.md` gồm, theo thứ tự:
  1. phạm vi;
  2. quy tắc nghiệp vụ (`BR-<nn>`);
  3. hợp đồng API và dữ liệu: request, response, mã lỗi, header `Cache-Control`;
  4. luồng và trạng thái;
  5. tình huống lỗi;
  6. metric và log cần có (architecture.md mục 7);
  7. tiêu chí chấp nhận Given/When/Then (`AC-<mã-task>-<nn>`); mỗi acceptance criteria trong plan có ít nhất một AC;
  8. giả định (`A-<nn>`);
  9. câu hỏi mở, chia hai nhóm: nghiệp vụ (cho PO) và kỹ thuật (cho TL);
  10. vấn đề phát hiện ở plan, architecture hoặc code.
- Có hợp đồng API thì thêm file OpenAPI 3.1 trong `docs/specs/` và kiểm bằng `npx.cmd --yes @redocly/cli@2.94.0 lint <file>`.
- Code đã có khác tài liệu: ghi vào mục "vấn đề phát hiện", không sửa code, plan hay architecture.
- Dùng web ít: chỉ để kiểm chứng hành vi của thư viện hay dịch vụ, và ghi nguồn.

### 5.2 Dev

- **Đầu vào:** lời giao việc của TL; đặc tả (nếu có); acceptance criteria trong plan.md.
- Mỗi task gồm: code; unit test; test tích hợp khi đụng PostgreSQL hoặc Redis; metric và log theo architecture.md mục 7; cập nhật tài liệu liên quan.
- Dependency mới: chỉ gói TL cho phép trong lời giao việc. Kiểm phiên bản bằng `npm.cmd view <gói> version` và ghim chính xác. Image mới thì ghi vào `docs/versions.md`.
- Tiêu chí quan trọng thì kiểm ngược (mutation check): tạm bỏ đoạn code chính, test phải fail, rồi trả lại như cũ.
- Đặc tả sai hoặc thiếu: ghi vào báo cáo, không tự sửa `docs/specs/`.
- Sửa bug: đọc file bug trong `docs/qa/bugs/`, viết test tái hiện bug trước, rồi mới sửa. Commit ghi mã bug, ví dụ `fix(api): release stock once (BUG-003)`.
- Test tích hợp chạy trên infra chung: database `flashmart_test` và Redis database 15. TL chép sẵn `.env` vào worktree của dev.
- Trước khi bàn giao, các lệnh sau đều exit 0: `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd test`, `npm.cmd run format:check`, và `npm.cmd run test:integration` nếu có đụng infra.
- Báo cáo bàn giao phải có mục "Giải thích cho người học".

### 5.3 Tester

- **Đầu vào:** lời giao việc của TL: commit cần kiểm, đặc tả, danh sách AC.
- Kiểm theo đặc tả và acceptance criteria, không dựa vào lời giải thích của dev.
- Các việc:
  1. Chạy lại lint, typecheck, unit test và test tích hợp trên môi trường riêng (mục 6).
  2. Với mỗi AC, viết một hoặc nhiều test case `TC-<mã-task>-<nn>` truy vết về AC. Tự động hoá khi được, bằng test trong thư mục `test/` của app.
  3. Thử thêm các tình huống biên và lỗi mà đặc tả chưa nói tới.
  4. Ghi báo cáo `docs/qa/reports/<mã-task>.md`. Mỗi bug một file `docs/qa/bugs/BUG-<nnn>-<tên>.md` theo `docs/qa/bug-template.md`, có bước tái hiện, kết quả mong đợi, kết quả thực tế và bằng chứng.
- Không sửa code trong `src/`. Thấy cần sửa thì ghi bug.
- Dòng cuối của báo cáo là `VERDICT: PASS` hoặc `VERDICT: FAIL`.
- Mẫu bug và chiến lược test: tester hoàn thiện ở đợt đầu, từ bản nháp của QA-1 trên branch `docs/s1-qa-strategy`.

## 6. Môi trường dùng chung

**Không dùng Docker (cách team chạy từ 21/12/2026 tới đợt kiểm thử 3; máy đã có Docker Desktop từ 22/12).** PostgreSQL 18.7, Redis 8.12 và Mailpit chạy bằng bản portable, script `C:\Users\a\.flashmart-dev\infra.ps1` (ngoài repo, không cài gì vào hệ thống). Mỗi người chạy test tích hợp có một instance riêng, nên các lần chạy song song không xoá dữ liệu của nhau:

| Instance | PostgreSQL | Redis | SMTP | Mailpit UI | Ai dùng |
|---|---|---|---|---|---|
| `shared` | 5432 | 6379 | 1025 | 8025 | TL, dev-backend |
| `web` | 55450 | 56390 | 56035 | 58035 | dev-web |
| `infra` | 55460 | 56400 | 56045 | 58045 | dev-infra |
| `worker` | 55470 | 56410 | 56055 | 58055 | dev-worker |
| `tester` | 55440 | 56380 | 56025 | 58025 | tester |

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\a\.flashmart-dev\infra.ps1 start -Instance tester   # status, stop
$env:POSTGRES_PORT = '55440'; $env:POSTGRES_PASSWORD = 'flashmart-local-only'; $env:TEST_REDIS_URL = 'redis://127.0.0.1:56380/15'
npm.cmd run test:integration
```

Redis cho Windows là bản build từ mã nguồn chính thức của dự án cộng đồng `redis-windows/redis-windows` (đã kiểm SHA256 theo release); chỉ dùng cho test ở máy này. Khi đã cài Docker Desktop thì dùng lại cách bên dưới.

**Khi máy có Docker:**

- Project Compose `flashmart` (PostgreSQL, Redis, Mailpit) do TL quản lý. Agent không dừng, không khởi động lại.
- Dev dùng database `flashmart_test` và Redis database 15 của infra chung.
- Tester dùng PostgreSQL và Redis tạm của riêng mình, để không đụng test của dev:

```powershell
$pw = [guid]::NewGuid().ToString('N')
docker run --rm -d --name tester-postgres -e POSTGRES_USER=flashmart -e POSTGRES_PASSWORD=$pw -e POSTGRES_DB=flashmart -p 127.0.0.1:55440:5432 postgres:18.7-alpine
docker run --rm -d --name tester-redis -p 127.0.0.1:56380:6379 redis:8.8.6-alpine
docker exec tester-postgres pg_isready -U flashmart -d postgres   # chạy lại tới khi exit 0
$env:POSTGRES_PORT = '55440'; $env:POSTGRES_PASSWORD = $pw; $env:TEST_REDIS_URL = 'redis://127.0.0.1:56380/15'
npm.cmd run test:integration
docker stop tester-postgres tester-redis   # nhờ --rm, container và dữ liệu bị xoá luôn
```

  Cách này đã chạy thử ngày 18/12/2026: 34/34 test tích hợp pass, database `flashmart_test` chung không bị đụng. Biến môi trường được ưu tiên hơn giá trị trong `.env`.
- Chạy app để test end-to-end: dev dùng cổng mặc định (api 4000 và 9402, payment-mock 4002 và 9404). Tester dùng cổng riêng bằng biến môi trường:
  - api: `PORT=4100`, `INTERNAL_PORT=9502`, `PAYMENT_BASE_URL=http://127.0.0.1:4102`;
  - payment-mock: `PORT=4102`, `INTERNAL_PORT=9504`, `CALLBACK_URL=http://127.0.0.1:4100/api/payments/callback`;
  - các biến `POSTGRES_*` và `REDIS_URL` trỏ tới container tạm ở trên.

  Service mới (worker, web) làm theo cùng cách.
- Secret khi chạy app (ví dụ `PAYMENT_HMAC_SECRET`, `CHAOS_TOKEN`): tạo giá trị ngẫu nhiên trong biến môi trường của lần chạy. Không ghi vào file, không in ra.

## 7. Definition of Done theo vai trò

| Vai trò | Xong khi |
|---|---|
| BA | Đặc tả đủ 10 mục ở 5.1; mọi mã `BR`, `AC`, `A` được nhắc tới đều có định nghĩa; OpenAPI (nếu có) lint không lỗi |
| Dev | Code chạy được, có test; các lệnh ở 5.2 đều exit 0; báo cáo có "Giải thích cho người học" |
| Tester | Mỗi AC có ít nhất một test case truy vết được, có kết quả thật; bug ghi theo mẫu; báo cáo kết thúc bằng `VERDICT` |
| TL | Đặc tả đã duyệt; code đã review; tester ra `VERDICT: PASS`; branch của task có đủ đặc tả, code, test và báo cáo QA; ghi chú học đã cập nhật |

## 8. Mẫu báo cáo bàn giao

Mỗi agent kết thúc bằng một báo cáo bằng tiếng Việt (rút gọn từ mẫu HANDOFF của agent-kit):

1. **Đã làm:** commit (hash và message), file chính.
2. **Kiểm chứng:** lệnh đã chạy và kết quả thật, dán đoạn output quan trọng.
3. **Chưa kiểm chứng:** việc chưa chạy được và lý do.
4. **Giả định và câu hỏi:** nghiệp vụ (cho PO) và kỹ thuật (cho TL), tách riêng.
5. **Vấn đề phát hiện:** ở plan, architecture, đặc tả hoặc code có sẵn.
6. **Giải thích cho người học** (bắt buộc với dev): khái niệm chính, vì sao làm như vậy, câu hỏi phỏng vấn kèm gợi ý trả lời.
7. **Kết luận** (với tester): `VERDICT: PASS` hoặc `VERDICT: FAIL`.

## 9. Giới hạn đã biết

- Agent dừng khi cửa sổ chat của TL bị đóng, máy khởi động lại hoặc tài khoản hết mức dùng. Vì vậy mỗi lần TL chỉ chạy một agent, và agent commit sau từng bước rồi làm tiếp theo D41 (mục 0).
- Lớp chặn với agent, đã kiểm ngày 18/12/2026 bằng agent `ba`: hook chặn lệnh nguy hiểm có chạy cho lệnh shell của agent, và luật cấm ghi trong file agent có hiệu lực (thông báo có `Source: subagent-profile`). `AGENTS.md` được Kiro tự nạp cho mọi agent, nên file agent chỉ khai báo thêm `docs/team.md`.
- Hook dò theo chữ trong lệnh, nên chặn cả lệnh chỉ in ra một chuỗi khớp luật, kể cả commit message trong `git commit -m`. Trong lệnh shell và commit message, không ghi tên lệnh nguy hiểm, `.kiro/hooks`, `guard-config.json` hay `permissions.yaml`; tả bằng lời thường.
- Không chạy `/goal` hay workflow khác song song với team này, để hai bên không cùng sửa một phần code.
- Kiro chỉ nạp agent và hook từ `.kiro/` của thư mục đang mở, lúc phiên chat bắt đầu. Khi cấu hình team chưa có trên `main`, TL chạy các vai trò bằng sub-agent đa năng với cùng lời giao việc; luật cấm ghi theo vai trò trong file agent khi đó không có hiệu lực, nên TL review mọi diff trước khi gộp.

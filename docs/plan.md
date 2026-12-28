# FlashMart Observability: Kế hoạch dự án

> Tài liệu làm việc nội bộ, viết bằng tiếng Việt. README, runbook và postmortem sẽ viết bằng tiếng Anh để đưa vào portfolio.
> Thiết kế kỹ thuật: [architecture.md](architecture.md)
> Cập nhật: 17/12/2026, phiên bản 1.0

## 1. Mục tiêu và phạm vi

### 1.1 Mục tiêu dự án

Xây dựng một observability stack hoàn chỉnh cho FlashMart, một ứng dụng bán hàng có flash sale chạy trên AWS. Sau đó dùng chính stack này để phát hiện, điều tra và xử lý các sự cố mô phỏng. Toàn bộ dự án làm theo quy trình như ở công ty: backlog, Pull Request, CI, hạ tầng dạng code, runbook và postmortem.

### 1.2 Mục tiêu cá nhân

- Có kinh nghiệm thực hành DevOps/Cloud để chuyển từ Software Engineering sang.
- Có một dự án public với số liệu đo được để đưa vào CV và kể khi phỏng vấn.

### 1.3 Yêu cầu gốc và tiêu chí nghiệm thu

| Yêu cầu (Project 4) | Cách đáp ứng | Tiêu chí nghiệm thu |
|---|---|---|
| Prometheus for metrics | Prometheus 3.x lấy metrics của mọi service, exporter và chính stack | Mọi target `up == 1`. Không metric nào có label nhận giá trị không giới hạn |
| Grafana dashboards | Dashboard dạng JSON trong Git, Grafana tự nạp khi khởi động | Xoá dữ liệu Grafana, khởi động lại vẫn đủ dashboard |
| Centralized logging | Log JSON của mọi container đi qua Alloy vào Loki | Tìm được toàn bộ hành trình của một đơn hàng theo `request_id` trong dưới 1 phút |
| Application and infrastructure metrics | Metrics RED, nghiệp vụ, phụ thuộc; node_exporter, cAdvisor, postgres_exporter, redis_exporter | Mỗi nhóm metrics có dashboard riêng |
| Alerting rules | Prometheus rules, Alertmanager gửi Telegram | Mọi alert có runbook. Alert critical và alert SLO có unit test trong CI. Watchdog được giám sát từ bên ngoài |
| A simulated production incident | 5 game day bắt buộc (4 game day chính, 1 game day nhỏ về cardinality), mỗi game day một postmortem | Mỗi game day có MTTD, MTTR, timeline và action item |

### 1.4 Ngoài phạm vi của bản 1

- Không liên quan tới site production cá nhân của bạn.
- Không dùng Kubernetes (để dành cho project sau).
- Không có Grafana Faro (lỗi JavaScript, Web Vitals phía trình duyệt) và chưa có trace cho web (D43, D66). Tracing của api, worker, payment-mock đã vào bản 1 (mục 13.1).
- Không có thanh toán thật, không có dữ liệu người dùng thật.

### 1.5 Đối chiếu với yêu cầu của doanh nghiệp

Bảng dưới kiểm tra plan theo những gì doanh nghiệp thường đòi hỏi ở một observability stack, dựa trên thực hành của [Google SRE](https://sre.google/sre-book/managing-incidents/) và [DORA](https://dora.dev/guides/dora-metrics-four-keys/). Cột "Trong plan" chỉ nơi đáp ứng.

| Nhóm yêu cầu | Doanh nghiệp cần | Trong plan | Trạng thái |
|---|---|---|---|
| Thu thập tín hiệu | Metrics, log, trace cho mọi service | Metrics, log (Sprint 2, 3), trace (mục 13.1) | Đạt; web chưa có trace (D66) |
| Góc nhìn người dùng | Probe từng URL và kiểm tra định kỳ cả hành trình mua hàng | blackbox (S4-08), k6 synthetic (S4-11) | Đạt |
| Liên kết tín hiệu | Đi từ metric sang log (và trace) | Data link metric → log (S3-06); log ↔ trace, exemplar → trace (mục 13.1) | Đạt |
| Chất lượng alert | Alert theo SLO, ít nhiễu, có runbook, được review định kỳ | Mục 6, 7; ops review (S6-10) | Đạt |
| Quy trình sự cố | Mức độ nghiêm trọng, vai trò, leo thang, kênh trao đổi, thông báo cho khách | Incident policy (S4-12), game day (Sprint 6) | Đạt |
| Quản lý thay đổi | Gắn deploy lên biểu đồ, đo hiệu quả giao hàng (DORA) | Annotation deploy (mục 7.7 architecture), dashboard DORA (mục 13.1) | Đạt; thời gian khôi phục nhập tay từ postmortem |
| KPI nghiệp vụ | Đơn hàng, doanh thu, tỉ lệ thanh toán cho quản lý | Dashboard Business (S2-05) | Đạt |
| Bảo mật, truy cập | Tài khoản riêng, phân quyền, không public, audit thao tác quan trọng | SSM, Grafana OAuth (S5-14), audit log admin (S1-14), alert bảo mật (S4-13) | Đạt |
| Dữ liệu cá nhân | Che PII, giới hạn thời gian lưu | Che 2 lớp (S3-04), chính sách telemetry (S3-09) | Đạt |
| Bảo vệ nền tảng | Một service lỗi không được làm sập monitoring | `sample_limit` (S2-08), giới hạn Loki (S3-08), GD-5 | Đạt |
| Chi phí telemetry | Biết mỗi tín hiệu tốn bao nhiêu dữ liệu | Dashboard mức dùng telemetry (S3-08) | Đạt |
| Sao lưu, khôi phục | RPO/RTO rõ ràng, backup có giám sát | Snapshot, `pg_dump`, heartbeat backup (S5-16); dựng lại bằng Terraform (S5-13) | Đạt |
| Lưu trữ, mở rộng | Object storage, có đường nâng cấp khi lớn | Loki trên S3 (S5-15), ADR 0013 | Đạt cho quy mô lab |
| Năng lực hệ thống | Biết tải tối đa và khoảng dư | Báo cáo capacity (S6-08) | Đạt |
| Tài liệu sở hữu | Ai sở hữu service, phụ thuộc, SLO, runbook | Service catalog (S7-06) | Đạt |
| Frontend | Lỗi JavaScript, Web Vitals | | Chờ quyết định (mục 13.1) |
| Monitoring dự phòng (HA) | Prometheus và Alertmanager chạy dự phòng | Một máy; Watchdog bên ngoài; dựng lại dưới 20 phút | Chấp nhận giới hạn của lab (ADR 0013) |
| Kubernetes | Nhiều công ty chạy trên Kubernetes | | Ngoài phạm vi, để project sau |

## 2. Cách làm việc

### 2.1 Vai trò

Từ 18/12/2026 dự án chạy theo mô hình một nhóm nhỏ: Kiro (phiên chat chính) làm tech lead và điều phối ba agent cố định là BA, dev và tester. Mỗi agent làm trong worktree riêng. Quy tắc làm việc của nhóm ở [team.md](team.md), luật chung cho mọi agent ở [AGENTS.md](../AGENTS.md). S1-01 đến S1-06 được viết trước đó, ngày 17/12/2026, bởi workflow wf-coder.

| Vai trò | Người đảm nhận |
|---|---|
| Product owner: chốt phạm vi, trả lời câu hỏi nghiệp vụ, review và merge PR, người trực sự cố (on-call) | Bạn |
| CTO: duyệt việc nằm ngoài plan (kiến trúc, ADR, dependency ngoài plan, CI, bảo mật, quyền của agent) | Bạn |
| CEO: ngân sách AWS, lịch, cắt phạm vi khi bị trễ | Bạn |
| Tech lead: chia việc, duyệt đặc tả, review code, gộp branch, báo cáo tiến độ, gây sự cố trong game day | Kiro (phiên chat chính) |
| BA: đặc tả nghiệp vụ, API, tiêu chí chấp nhận | Agent `ba` |
| Developer: viết code và test theo đặc tả | Agent `dev` |
| Tester (QA): kiểm chứng độc lập theo tiêu chí chấp nhận, báo bug | Agent `tester` |

### 2.2 Nguyên tắc học khi agent viết code

Agent viết phần lớn code, nên bạn học bằng cách review. Báo cáo bàn giao của dev có mục "Giải thích cho người học": vì sao làm vậy, khái niệm nào cần nắm, câu hỏi phỏng vấn liên quan. Tech lead gom các mục này vào `docs/learning/sprint-N.md`. Trước khi merge, bạn đọc ghi chú và hỏi lại chỗ chưa hiểu. Với mỗi loại việc mới, ít nhất một lần bạn tự sửa một phần nhỏ để nắm tay nghề.

### 2.3 Quy trình Git

- Branch `main` được bảo vệ: chỉ merge qua Pull Request, CI phải pass. Repo chỉ có một người nên GitHub không bắt buộc approval (tác giả không tự approve được PR của mình). Thay vào đó, Kiro review diff trong chat trước khi bạn merge.
- Kiro chỉ commit trên branch làm việc. Push, mở PR và merge do bạn làm, hoặc Kiro làm khi bạn cho phép từng lần.
- Tên branch: `feat/...`, `fix/...`, `infra/...`, `obs/...`, `docs/...`, `chore/...`.
- Commit theo Conventional Commits, ví dụ `feat(api): reserve stock in a transaction`.
- Mỗi PR gắn với một issue và điền PR template: mục tiêu, thay đổi, cách test, ảnh chụp dashboard nếu có.
- Release bằng tag SemVer (`v0.1.0`). Image Docker có hai tag: theo commit (`sha-xxxxxxx`) và theo version.

### 2.4 Quản lý công việc

- GitHub Projects với các cột Backlog, Ready, In progress, In review, Done.
- Mỗi issue có mô tả, acceptance criteria và label: `area:app`, `area:obs`, `area:aws`, `area:ci`, `type:feature`, `type:bug`, `type:chore`, `type:docs`, `prio:p1`, `prio:p2`.
- ID ở mục 5 (ví dụ `S1-04`) dùng làm tiền tố tiêu đề issue.
- Cuối mỗi sprint: demo chạy thật và retro ngắn, ghi vào `docs/sprints/sprint-N.md`.

### 2.5 Definition of Done (áp dụng mọi issue)

- Code có test, CI pass.
- Phần code mới có metrics và log theo quy ước trong architecture.md.
- Dashboard và alert được cập nhật nếu cần. Alert mới phải có runbook.
- Tài liệu được cập nhật. Quyết định kiến trúc mới được ghi thành ADR.
- Không có secret trong code hay trong lịch sử Git.

## 3. Môi trường và công cụ

| Môi trường | Chạy ở đâu | Dùng để |
|---|---|---|
| local | Docker Desktop trên máy bạn | Phát triển, thử dashboard và alert, diễn tập nhẹ |
| staging | EC2 `t4g.medium`, đứng sau CloudFront | Chạy app như production, diễn tập sự cố |
| monitoring | EC2 `t4g.medium` riêng | Prometheus, Alertmanager, Grafana, Loki |
| CI | GitHub Actions | Lint, test, kiểm tra cấu hình, build image |

Staging và monitoring tách hai máy: khi staging gặp sự cố, hệ thống giám sát vẫn chạy.

| Công cụ | Khi nào cần | Ghi chú |
|---|---|---|
| Docker Desktop | Đã có | Engine 29.10.2, Compose v5.8.1, cấp khoảng 7.7 GB RAM |
| Git | Đã có | Repo có `.gitattributes` ép xuống dòng LF |
| Node.js 26 LTS | Đã có | PowerShell đang chặn `npm`: sửa execution policy hoặc gọi `npm.cmd` |
| Ubuntu trên WSL (khuyến nghị) | Sprint 0 | Shell Linux để chạy script, Terraform, AWS CLI giống server và CI. Bật WSL integration trong Docker Desktop |
| GitHub CLI `gh` (tuỳ chọn) | Sprint 0 | Tạo issue, PR từ terminal |
| k6 | Sprint 1 | Chạy bằng Docker image, không cần cài |
| Terraform, AWS CLI v2, Session Manager plugin | Sprint 5 | Cài trong Ubuntu WSL |

## 4. Lộ trình tổng quan

| Sprint | Thời lượng | Chủ đề | Kết quả demo |
|---|---|---|---|
| 0 | 3 ngày | Nền móng | Repo, CI, board; PostgreSQL, Redis, Mailpit chạy bằng Compose |
| 1 | 2 tuần | App MVP | Mua hàng từ đầu tới cuối trên local; k6 smoke pass |
| 2 | 4 ngày | Metrics và dashboard | Dashboard có số liệu thật khi chạy k6 |
| 3 | 4 ngày | Logging tập trung | Lần theo một đơn hàng qua các service bằng `request_id` |
| 4 | 1,5 tuần | Alerting và SLO | Alert thật về Telegram; unit test alert chạy trong CI |
| 5 | 2 tuần | AWS bằng Terraform | Dựng toàn bộ staging và monitoring từ đầu trong dưới 20 phút |
| 6 | 1,5 tuần | Game day | 5 sự cố, 5 postmortem, ít nhất 1 bản sửa được đo lại |
| 7 | 3 ngày | Hoàn thiện portfolio | README tiếng Anh, video demo, báo cáo chi phí, CV |

Tổng cộng 86 task trong khoảng 10 tuần lịch (tính cả tuần 0). Nếu làm full-time từ hôm nay thì xong khoảng cuối tháng 2/2027, chưa tính nghỉ Tết. Các đề xuất ở mục 13.1 nếu được duyệt sẽ cộng thêm thời gian ghi ở đó.

### 4.1 Lịch theo tuần

Mỗi tuần 5 ngày làm việc. Task có độ lớn khác nhau, nên số task mỗi tuần không đều; tuần nhiều task thường là tuần có nhiều task nhỏ (cấu hình, tài liệu).

| Tuần | Ngày | Sprint | Task | Số task |
|---|---|---|---|---|
| 0 | 17–19/12/2026 | 0 | S0-01 → S0-10 | 10 |
| 1 | 21–25/12 | 1 | S1-01 → S1-06 | 6 |
| 2 | 28–31/12 (nghỉ 1/1) | 1 | S1-07 → S1-12 | 6 |
| 3 | 4–8/1/2027 | 1, 2 | S1-13, S1-14, S2-01 → S2-08 | 10 |
| 4 | 11–15/1 | 3, 4 | S3-01 → S3-09, S4-01 | 10 |
| 5 | 18–22/1 | 4 | S4-02 → S4-08 | 7 |
| 6 | 25–29/1 | 4, 5 | S4-09 → S4-13, S5-01 → S5-03 | 8 |
| 7 | 1–5/2 | 5 | S5-04 → S5-11 | 8 |
| 8 | 8–12/2 | 5, 6 | S5-12 → S5-16, S6-01, S6-02 | 7 |
| 9 | 15–19/2 | 6 | S6-03 → S6-10 | 8 |
| 10 | 22–24/2 | 7 | S7-01 → S7-06 | 6 |
| **Tổng** | | | | **86** |

- Trung bình khoảng 8 task mỗi tuần.
- Nghỉ Tết rơi vào tuần nào thì các tuần sau dời lùi tương ứng.
- Cuối mỗi tuần đối chiếu tiến độ thật với bảng này. Nếu chậm hơn 2 ngày thì cắt bớt phần mở rộng, không cắt các task bắt buộc.
- **Trạng thái 17/12/2026:** Sprint 0 đang tạm dừng (xem bảng Sprint 0 ở mục 5). Ngày trong bảng trên sẽ được dời lại khi bạn tiếp tục.

Sprint 0 bắt đầu ngay khi bạn duyệt plan.

## 5. Chi tiết từng sprint

Cột "Trạng thái" cập nhật ngày 22/12/2026 theo các báo cáo kiểm thử trong `docs/qa/reports/`: "Xong" là đã làm và đã kiểm ở máy local (có Docker từ đợt 4); "Xong, chờ chạy trên AWS" là code, script và tài liệu đã có, việc nghiệm thu cần staging hoặc monitoring host; "Việc của PO" là cần tài khoản, tiền hoặc thao tác của bạn (thứ tự ở mục 14).

### Sprint 0: Nền móng (3 ngày)

Mục tiêu: repo và quy trình sẵn sàng để làm việc như ở công ty.

| ID | Việc | Acceptance criteria | Trạng thái (22/12/2026) |
|---|---|---|---|
| S0-01 | Tạo repo GitHub public `flashmart-observability`, bật branch protection cho `main` | Không push thẳng vào `main` được | Việc của PO: repo đã public (`Chibao78-code/devops4`); còn bật branch protection (mục 14) |
| S0-02 | Tạo GitHub Project, label, issue cho Sprint 0 và Sprint 1 | Board đủ cột, issue có acceptance criteria | Việc của PO: script `npm run github:bootstrap` có sẵn 10 label, 5 cột, 24 issue và chạy `--dry-run` được; cần `gh` đăng nhập (mục 14) |
| S0-03 | Khung monorepo: npm workspaces, TypeScript, ESLint, Prettier, `.editorconfig`, `.gitattributes`, `.gitignore`, `.env.example` | `npm run lint` và `npm run typecheck` chạy được | Xong (commit `ecfa76a`) |
| S0-04 | `CONTRIBUTING.md`, PR template, issue template, `CODEOWNERS`, LICENSE | PR đầu tiên dùng template | Việc của PO: đủ file (commit `f11254d`), `CODEOWNERS` là `@Chibao78-code`; PR của các branch sprint dùng template (mục 14) |
| S0-05 | Viết ADR 0001 đến 0005 (mục 11) | ADR được merge | Xong: 5 ADR merge qua PR #1 (17/12) |
| S0-06 | Compose cho PostgreSQL, Redis, Mailpit: healthcheck, volume, giới hạn RAM, chỉ bind `127.0.0.1` | Mọi container ở trạng thái `healthy` | Xong (commit `ae2b8e1`) |
| S0-07 | CI khung: lint, typecheck, quét secret bằng gitleaks | PR đầu tiên có check pass | Xong: CI của PR #1 xanh |
| S0-08 | Chốt phiên bản cụ thể cho mọi image và công cụ; kiểm tra image nào có bản arm64 | Không image nào dùng tag `latest` | Xong (commit `8e68f65`) |
| S0-09 | Cài Ubuntu WSL, bật WSL integration; xử lý execution policy | `docker version` chạy được trong Ubuntu | Việc của PO: Docker Desktop đã cài (U-01, đợt kiểm thử 4 chạy cả stack bằng Docker); còn tạo user Linux và bật WSL integration nếu muốn gọi `docker` trong Ubuntu |
| S0-10 | Tạo Telegram bot (qua BotFather) và group nhận alert; tạo tài khoản healthchecks.io | Có bot token và chat ID, lưu ngoài Git | Việc của PO: hướng dẫn ở `docs/setup/alert-channels.md` (mục 14) |

**Tình trạng Sprint 0 (cập nhật 22/12/2026):** xong 5/10 (S0-03, S0-05, S0-06, S0-07, S0-08). Repo đã public trên GitHub (`Chibao78-code/devops4`), PR #1 đã merge ngày 17/12, CI của PR #1 xanh, Docker Desktop đã cài (U-01). Năm task còn lại đều cần tài khoản hoặc thao tác của bạn; thứ tự làm ở mục 14. [tasks.md](tasks.md) là bản theo dõi ngày 17/12, chỉ còn giá trị lịch sử.

Quyết định còn chờ bạn:

| Việc | Trạng thái | Lý do |
|---|---|---|
| Giữ email Gmail trong commit hay đổi sang email noreply của GitHub | Coi như đã chốt: các commit đã public trên GitHub mang email Gmail | Đổi về sau chỉ áp dụng cho commit mới |
| Cho phép Kiro thao tác trên GitHub (tạo repo, push, branch protection, label, board, issue, mở PR) | Chưa cho phép | Đây là thao tác công khai, khó hoàn tác, nên cần bạn đồng ý rõ ràng |
| Mục 13.1: tracing, dashboard DORA, Grafana Faro | Đã quyết định (D43) | Tracing và DORA làm trong bản 1 (Sprint 3b và Sprint 7), Faro ngoài phạm vi bản 1 |
| Có đưa `docs/agent-kit/` vào repo không | Đã quyết định (18/12/2026) | Không đưa bộ kit vào repo. Luật trong kit đã được cài thành `AGENTS.md` và `.kiro/hooks/`; thư mục `agent-kit/` bị commit nhầm lên `main` ngày 20/12 được bỏ khỏi repo trên nhánh `chore/agent-team` |

Bạn sẽ học: Git flow, Conventional Commits, Docker Compose (service, volume, network, healthcheck), quản lý secret.

### Sprint 1: App MVP (1 tuần)

Mục tiêu: luồng mua hàng chạy đủ trên local, app được viết đúng các quy ước vận hành.

| ID | Việc | Acceptance criteria | Trạng thái |
|---|---|---|---|
| S1-01 | `packages/telemetry`: logger pino có redact, `request_id` bằng AsyncLocalStorage, middleware metrics HTTP, `flashmart_build_info`, health check, tắt máy an toàn, đọc cấu hình bằng zod, cờ chaos | Có unit test; mọi service dùng chung | Xong |
| S1-02 | Schema, migration, seed: 50 sản phẩm, 1 sản phẩm flash sale có 100 cái | Chạy lại migrate và seed nhiều lần không lỗi | Xong |
| S1-03 | api: xem sản phẩm, cache-aside bằng Redis, header `Cache-Control` theo bảng cache | Test kiểm tra đúng header cho từng route | Xong |
| S1-04 | api: đặt hàng, giữ tồn kho trong transaction bằng `UPDATE` có điều kiện | Test 200 request đồng thời không làm tồn kho âm | Xong |
| S1-05 | payment-mock: tạo phiên, trang thanh toán, callback có chữ ký HMAC, endpoint chaos | Callback sai chữ ký bị từ chối | Xong |
| S1-06 | api: nhận callback idempotent nhờ ràng buộc unique `provider_txn_id` | Gửi cùng callback 2 lần chỉ xử lý 1 lần, metric duplicate tăng | Xong |
| S1-07 | worker: huỷ đơn hết hạn (delayed job), email xác nhận, xoá cache CDN (ở local chỉ ghi log), job tính metric nghiệp vụ | Đơn không thanh toán tự huỷ sau 15 phút và trả lại tồn kho | Xong |
| S1-08 | api: admin đăng nhập JWT, đổi giá và tồn kho, tạo flash sale; rate limit đặt hàng | Đổi giá tạo job xoá cache; vượt rate limit trả 429 | Xong |
| S1-09 | web: trang chủ, trang sản phẩm, checkout, trạng thái đơn, admin tối thiểu | Mua được một đơn bằng trình duyệt | Xong |
| S1-10 | Caddy làm cổng vào: `/api/*` tới api, `/pay/*` tới payment-mock, còn lại tới web; sinh `x-request-id` | Trình duyệt chỉ gọi một origin, không cần CORS | Xong |
| S1-11 | Dockerfile multi-stage cho mọi service: user không phải root, có healthcheck | `docker compose --profile app up --build` chạy đủ | Xong |
| S1-12 | k6: kịch bản `smoke`, `baseline`, `flash-sale` | Smoke pass trên local | Xong |
| S1-13 | Test tích hợp trong CI với PostgreSQL và Redis thật | CI pass | Xong: mọi lệnh của CI pass ở máy (đợt 4); lượt CI thật trên GitHub chờ owner publish branch (mục 14) |
| S1-14 | Audit log cho thao tác admin: ai đổi giá hoặc tồn kho, giá trị cũ và mới (sự kiện `admin.product.updated`) | Tra được ai đổi giá lúc nào bằng một câu LogQL | Xong |

Bạn sẽ học: transaction và khoá dữ liệu trong PostgreSQL, idempotency, chữ ký HMAC, hàng đợi BullMQ, health check, tắt máy an toàn, Docker multi-stage.

### Sprint 2: Metrics và dashboard (4 ngày)

| ID | Việc | Acceptance criteria | Trạng thái |
|---|---|---|---|
| S2-01 | Prometheus: cấu hình scrape cho 2 chế độ chạy local, relabel thêm `env` và `service` | Mọi target `up == 1` | Xong |
| S2-02 | Exporter: node_exporter, cAdvisor, postgres_exporter, redis_exporter, metrics của Caddy | Có dữ liệu trong Prometheus | Xong |
| S2-03 | Recording rule cho RED và SLI | Dashboard dùng recording rule thay vì query thô | Xong |
| S2-04 | Grafana provisioning: datasource và dashboard JSON trong Git | Xoá volume Grafana, khởi động lại vẫn đủ dashboard | Xong |
| S2-05 | Dashboard: Service overview (RED), Business, Dependencies, Infrastructure, Meta-monitoring | Chạy k6 baseline thấy số liệu hợp lý | Xong |
| S2-06 | Rà soát cardinality | Ghi lại tổng số series, giải thích được 5 metric có nhiều series nhất | Xong |
| S2-07 | Bài tập PromQL trong `docs/learning/promql.md` | Bạn tự viết được các truy vấn | Xong (tài liệu); tự viết được truy vấn là việc của PO |
| S2-08 | Giới hạn bảo vệ Prometheus: `sample_limit` và `label_limit` cho từng scrape job | Một target vượt giới hạn chỉ làm hỏng chính target đó, Prometheus vẫn chạy | Xong |

Bạn sẽ học: mô hình dữ liệu của Prometheus, counter, gauge, histogram, PromQL (`rate`, `sum by`, `histogram_quantile`), recording rule, cardinality, dashboard có biến.

### Sprint 3: Logging tập trung (3 ngày)

| ID | Việc | Acceptance criteria | Trạng thái |
|---|---|---|---|
| S3-01 | Loki chế độ monolithic, lưu filesystem, giữ log 7 ngày | Loki báo `ready` | Xong |
| S3-02 | Alloy: thu log mọi container qua Docker socket, parse JSON, gắn label `env`, `service`, `container` | Log của mọi service hiện trong Grafana | Xong |
| S3-03 | Không dùng `request_id`, `order_id` làm label | Số stream không tăng khi traffic tăng | Xong |
| S3-04 | Che dữ liệu nhạy cảm ở 2 lớp: redact của pino và bộ lọc trong Alloy | Test: log chứa email giả bị che ở cả hai lớp | Xong |
| S3-05 | Giới hạn kích thước log của Docker (`max-size`, `max-file`) | Chạy k6 lâu, disk không tăng mãi | Xong |
| S3-06 | Dashboard Logs; link từ panel metrics sang Loki theo service và khoảng thời gian | Từ đỉnh lỗi trên dashboard mở được log liên quan | Xong |
| S3-07 | Bài tập LogQL trong `docs/learning/logql.md` | Bạn tự viết được các truy vấn | Xong (tài liệu); tự viết được truy vấn là việc của PO |
| S3-08 | Giới hạn ingest của Loki (tốc độ ghi, số label); dashboard mức dùng telemetry: số series, GB log mỗi ngày theo service | Biết service nào sinh nhiều dữ liệu nhất | Xong |
| S3-09 | `docs/telemetry-policy.md`: thời gian lưu từng tín hiệu theo môi trường, quy tắc dùng log level, ngân sách series cho mỗi service | Được review | Xong |

Bạn sẽ học: kiến trúc Loki, label và structured metadata, LogQL, pipeline của Alloy, xử lý dữ liệu cá nhân trong log.

### Sprint 4: Alerting và SLO (1 tuần)

| ID | Việc | Acceptance criteria | Trạng thái |
|---|---|---|---|
| S4-01 | `docs/slo.md`: SLI, SLO, error budget (mục 7) | Được review | Xong |
| S4-02 | Recording rule cho SLI; alert burn-rate nhiều cửa sổ theo Google SRE Workbook | Có unit test | Xong |
| S4-03 | Các alert ở mục 6, gắn `severity`, `runbook_url`, `dashboard_url` | `promtool check rules` pass | Xong |
| S4-04 | Unit test alert bằng `promtool test rules`, chạy trong CI | CI fail khi alert bị viết sai | Xong |
| S4-05 | Alertmanager: route theo severity, grouping, inhibition, template tin nhắn Telegram | Alert thử tới Telegram đúng định dạng | Xong với receiver giả (đợt 3); tin thật tới Telegram là việc của PO (mục 14) |
| S4-06 | Watchdog gửi heartbeat tới healthchecks.io, healthchecks.io báo Telegram | Tắt Alertmanager, vài phút sau Telegram báo mất heartbeat | Xong với receiver giả (đợt 3); healthchecks.io báo Telegram là việc của PO (mục 14) |
| S4-07 | Runbook cho từng alert theo mẫu | Mọi link runbook trong alert đều mở được | Xong: 34 runbook, `check:alerts` pass; link mở được trên GitHub sau khi merge vào `main` |
| S4-08 | blackbox_exporter probe các URL chính | Tắt web thì probe fail và alert bắn | Xong |
| S4-09 | Dashboard SLO: error budget còn lại, burn rate | Thấy budget giảm khi chạy game day | Xong |
| S4-10 | Diễn tập nhỏ trên local: tắt PostgreSQL | Chỉ nhận alert gốc, các alert hệ quả bị inhibition chặn | Xong |
| S4-11 | Synthetic check: k6 chạy hành trình mua hàng (xem, đặt, thanh toán) mỗi 5 phút, đẩy kết quả vào Prometheus. Chạy ở local trước; Sprint 5 chuyển lên monitoring host, gọi qua CloudFront | Hỏng một bước bất kỳ thì alert SyntheticCheckoutFailing bắn. Traffic nền này cũng giúp số liệu SLO có ý nghĩa | Xong, chờ chạy trên AWS (ở local đã chạy, đợt 3) |
| S4-12 | `docs/incident-policy.md`: mức độ SEV1–SEV3, vai trò (incident commander, ops, comms), leo thang khi alert critical không ai nhận sau 15 phút, kênh Telegram riêng cho sự cố, mẫu thông báo nội bộ và cho khách hàng | Dùng được ngay trong Sprint 6 | Xong |
| S4-13 | Alert bảo mật: đăng nhập admin sai nhiều lần, chữ ký callback sai tăng đột biến | Có unit test và runbook | Xong |

Bạn sẽ học: SLI, SLO, error budget, burn rate, vòng đời alert (pending, firing, resolved), routing, grouping, inhibition, silence, viết runbook.

### Sprint 5: AWS bằng Terraform (1,5 tuần)

| ID | Việc | Acceptance criteria | Trạng thái |
|---|---|---|---|
| S5-01 | Bảo mật tài khoản: MFA cho root rồi không dùng root nữa; tạo IAM user quản trị có MFA; CLI đăng nhập bằng `aws login` (AWS CLI ≥ 2.32), không tạo access key dài hạn | `aws login` rồi `aws sts get-caller-identity` chạy được trong Ubuntu WSL | Việc của PO (`docs/setup/aws.md`) |
| S5-02 | AWS Budgets 40 USD/tháng (báo ở 50%, 80%, 100% và theo dự báo) với tuỳ chọn **không tính credit**, Cost Anomaly Detection, tag `Project=flashmart` | Hạ ngưỡng tạm thời xuống 1 USD và nhận được email cảnh báo | Xong, chờ chạy trên AWS |
| S5-03 | Tạo S3 bucket chứa Terraform state: versioning, mã hoá, chặn public, khoá bằng `use_lockfile` | `terraform init` dùng backend S3 | Xong, chờ chạy trên AWS |
| S5-04 | Module network: VPC, public subnet, internet gateway; tách security group của staging làm hai (xem architecture.md mục 9.1) | `terraform apply` không báo vượt quota rule; không SG nào mở cổng 22 hay mở cổng quản trị ra Internet | Xong, chờ chạy trên AWS |
| S5-05 | Module host: EC2 `t4g.medium` Ubuntu 24.04, EBS gp3 mã hoá, bắt buộc IMDSv2, IAM role, cloud-init cài Docker | Vào được máy bằng SSM Session Manager | Xong, chờ chạy trên AWS |
| S5-06 | Secret ứng dụng lưu trong SSM Parameter Store (tạo bằng CLI), máy đọc lúc khởi động | Không secret nào nằm trong code. Trong Terraform state chỉ có header bí mật của CloudFront (architecture.md mục 9.4) | Xong, chờ chạy trên AWS |
| S5-07 | CloudFront: origin là Caddy trên staging, header bí mật, behavior cache và không cache, TTL cache lỗi 5xx bằng 0 | Lần gọi thứ hai vào trang sản phẩm trả `x-cache: Hit from cloudfront` | Xong, chờ chạy trên AWS |
| S5-08 | CI build image multi-arch (amd64, arm64) và đẩy lên GHCR khi merge `main`; đặt package GHCR ở chế độ public (mặc định là private) | Máy staging kéo được image mà không cần token | Xong, chờ chạy trên AWS |
| S5-09 | Script deploy và rollback staging qua SSM theo tag image | Deploy hoặc rollback xong trong dưới 5 phút | Xong, chờ chạy trên AWS |
| S5-10 | Monitoring host: Prometheus dùng `ec2_sd_configs`, Loki nhận log từ staging, Grafana truy cập qua SSM port forwarding | Dashboard staging có dữ liệu | Xong, chờ chạy trên AWS |
| S5-11 | freshness-exporter chạy trên monitoring host | Đổi giá xong, metric độ cũ về 0 khi invalidation hoàn tất | Xong, chờ chạy trên AWS (ở local đã chạy, đợt 4) |
| S5-12 | EventBridge Scheduler tắt 2 máy lúc 23:00 hằng ngày theo múi giờ `Asia/Ho_Chi_Minh` | Máy tự tắt đúng giờ | Xong, chờ chạy trên AWS |
| S5-13 | Chạy `terraform destroy` rồi `apply` lại từ đầu | Dựng lại xong trong dưới 20 phút; ghi lại thời gian thật | Xong, chờ chạy trên AWS: owner đo thời gian thật |
| S5-14 | Grafana đăng nhập bằng GitHub OAuth, phân quyền Viewer, Editor, Admin; tắt truy cập ẩn danh | Không còn dùng chung tài khoản admin | Xong, chờ chạy trên AWS |
| S5-15 | Loki lưu dữ liệu trên S3 qua IAM role, lifecycle xoá sau 7 ngày | Xoá máy monitoring rồi dựng lại vẫn còn log cũ | Xong, chờ chạy trên AWS |
| S5-16 | Backup: snapshot EBS hằng ngày (Data Lifecycle Manager, giữ 3 bản), `pg_dump` hằng ngày lên S3; job backup gửi heartbeat tới healthchecks.io; ghi RPO và RTO vào `docs/runbooks/restore.md` | Khôi phục thử được database từ backup; bỏ một lần backup thì Telegram báo | Xong, chờ chạy trên AWS |

Bạn sẽ học: VPC, subnet, security group, IAM role và least privilege, EC2, EBS, SSM, CloudFront, Budgets, Terraform (state, module, plan, apply), cloud-init, GHCR.

### Sprint 6: Game day (1 tuần)

| ID | Việc | Acceptance criteria | Trạng thái |
|---|---|---|---|
| S6-01 | GD-1 Flash sale quá tải | Làm đủ các bước ở mục 8.1 | Xong, chờ chạy trên AWS (kịch bản `docs/gamedays/GD-1.md`) |
| S6-02 | GD-2 Cổng thanh toán chậm | Làm đủ các bước ở mục 8.1 | Xong, chờ chạy trên AWS (kịch bản `docs/gamedays/GD-2.md`) |
| S6-03 | GD-3 Bản release bán vượt tồn kho, xử lý bằng rollback | Làm đủ các bước ở mục 8.1 | Xong, chờ chạy trên AWS (image `...-oversell` đã chạy trên stack local, đợt 4) |
| S6-04 | GD-4 CDN hiển thị giá cũ do mất quyền invalidation | Làm đủ các bước ở mục 8.1 | Xong, chờ chạy trên AWS (kịch bản `docs/gamedays/GD-4.md`) |
| S6-05 | Postmortem tiếng Anh cho từng game day | Đủ các mục trong mẫu ở mục 8.3 | Xong, chờ chạy trên AWS (mẫu `docs/postmortems/TEMPLATE.md`) |
| S6-06 | Làm ít nhất 1 action item rồi chạy lại game day tương ứng | Có số liệu trước và sau khi sửa | Xong, chờ chạy trên AWS (action item trên các branch `fix/gdN-*`, D44) |
| S6-07 | (Tuỳ chọn) Game day "mù": tôi gây một sự cố mà bạn không biết trước | Bạn tự tìm ra nguyên nhân bằng dashboard và log | Việc của PO (tuỳ chọn, cần staging) |
| S6-08 | Báo cáo capacity sau GD-1: tải tối đa trước khi vi phạm SLO, nút thắt đầu tiên, khoảng dư | Có số request/giây và tên thành phần nghẽn đầu tiên | Xong, chờ chạy trên AWS (mẫu `docs/reports/capacity-TEMPLATE.md`) |
| S6-09 | GD-5 Bùng nổ cardinality: một release thêm label `user_id` vào metric HTTP | `sample_limit` bảo vệ được Prometheus; alert PrometheusTooManySeries hoặc ScrapeSampleLimitHit bắn | Xong, chờ chạy trên AWS (image `...-cardinality`, `docs/gamedays/GD-5.md`) |
| S6-10 | Ops review hằng tuần: SLO còn bao nhiêu budget, alert tuần qua (số lượng, tỉ lệ cần hành động, thời gian từ lúc alert tới lúc có người nhận) | Ghi vào `docs/reports/ops-review-YYYY-WW.md` | Xong, chờ chạy trên AWS (mẫu `docs/reports/ops-review-TEMPLATE.md`) |

Bạn sẽ học: quy trình xử lý sự cố, vai trò incident commander, ghi timeline, đo MTTD và MTTR, viết postmortem không đổ lỗi.

### Sprint 7: Hoàn thiện portfolio (2–3 ngày)

| ID | Việc | Acceptance criteria |
|---|---|---|
| S7-01 | README tiếng Anh: bài toán, kiến trúc, chạy local trong 10 phút, ảnh chụp, link postmortem | Một người lạ chạy được theo README |
| S7-02 | Video demo 3–5 phút: flash sale, alert, điều tra, khắc phục | Video có link trong README |
| S7-03 | Báo cáo chi phí AWS thực tế | Có số liệu theo tháng |
| S7-04 | Bài học rút ra, CV bullet, luyện câu hỏi phỏng vấn ở mục 12 | Bạn trả lời được mọi câu ở mục 12.3 |
| S7-05 | Dọn AWS: destroy staging hoặc để chạy theo lịch | Không còn tài nguyên tốn tiền ngoài dự kiến |
| S7-06 | `docs/service-catalog.md`: mỗi service có người sở hữu, phụ thuộc, SLO, dashboard, runbook | Mọi service đều có mục trong catalog |

## 6. Danh mục alert (bản 1)

| Alert | Mức | Điều kiện |
|---|---|---|
| ServiceDown | critical | `up == 0` trong 2 phút với web, api, worker, payment-mock |
| ProbeFailed | critical | blackbox probe các URL chính thất bại trong 3 phút |
| BrowseErrorBudgetBurnFast | critical | Burn rate > 14.4 ở cả cửa sổ 1 giờ và 5 phút |
| BrowseErrorBudgetBurnSlow | warning | Burn rate > 6 ở cả cửa sổ 6 giờ và 30 phút |
| CheckoutErrorBudgetBurnFast | critical | Như trên, cho `POST /api/orders` |
| CheckoutErrorBudgetBurnSlow | warning | Như trên, cho `POST /api/orders` |
| CheckoutLatencyHigh | warning | p95 của `POST /api/orders` > 1 giây trong 10 phút, khi traffic ≥ 0.5 request/giây |
| InventoryOversold | critical | Số đã bán của một sản phẩm (đơn chờ thanh toán và đã thanh toán) lớn hơn tồn kho ban đầu |
| OrdersStuckPendingPayment | warning | Có đơn "chờ thanh toán" quá 20 phút, kéo dài 10 phút |
| CheckoutSuccessRateLow | warning | Đơn được thanh toán / phiên thanh toán đã hoàn tất ở cổng (payment-mock) < 80% trong 30 phút, khi có ít nhất 20 phiên hoàn tất trong cửa sổ; đơn bỏ dở trước khi tới cổng không tính (D59, D62) |
| PaymentProviderDegraded | warning | Lỗi tạo phiên thanh toán > 20% hoặc p95 > 3 giây trong 5 phút |
| PaymentCallbackDuplicates | info | Có callback trùng (cho thấy idempotency đang hoạt động) |
| QueueBacklog | warning | Job chờ lâu nhất > 5 phút |
| JobsFailing | warning | Hơn 5 job thất bại trong 10 phút |
| CdnContentStale | warning | Nội dung trên CDN khác origin quá 5 phút |
| PostgresDown | critical | `pg_up == 0` |
| PostgresConnectionsNearLimit | warning | Số kết nối > 80% `max_connections` |
| RedisDown | critical | `redis_up == 0` |
| HostDiskWillFillSoon | warning | Dự báo disk đầy trong 4 giờ |
| HostMemoryLow | warning | RAM khả dụng < 10% trong 10 phút |
| HostCpuHigh | warning | CPU > 90% trong 15 phút |
| ContainerMemoryNearLimit | warning | RAM container > 90% giới hạn |
| ContainerRestarted | warning | Container khởi động lại trong 10 phút gần nhất |
| AlertmanagerNotificationsFailing | critical | Alertmanager gửi thông báo thất bại |
| LogPipelineErrors | warning | Loki hoặc Alloy báo lỗi khi ghi log |
| SyntheticCheckoutFailing | critical | Synthetic check hành trình mua hàng thất bại 2 lần liên tiếp |
| PrometheusTooManySeries | warning | Số series tăng hơn 50% so với 1 giờ trước |
| ScrapeSampleLimitHit | warning | Một target bị bỏ vì vượt `sample_limit` |
| TargetDown | warning | `up == 0` trong 5 phút với mọi job không phải web, api, worker, payment-mock (ServiceDown) và node (NodeExporterDown), cũng không phải Loki, Alloy (`LogPipelineErrors`, reason `down`): exporter, Prometheus, Grafana, Alertmanager, Caddy, blackbox; trừ target bị bỏ vì vượt `sample_limit` (D85) |
| AdminLoginFailuresHigh | warning | Hơn 10 lần đăng nhập admin sai trong 5 phút |
| PaymentSignatureInvalidSpike | warning | Callback sai chữ ký vượt mức bình thường trong 5 phút |
| Watchdog | none | Luôn firing, gửi heartbeat tới healthchecks.io |

Backup bị bỏ lỡ không cần alert trong Prometheus: job backup gửi heartbeat tới healthchecks.io, thiếu heartbeat thì healthchecks.io báo Telegram.

Inhibition:
- `ServiceDown` của một service chặn các alert error rate và latency của chính service đó.
- `PostgresDown` chặn các alert lỗi database ở tầng app.
- `RedisDown` chặn các alert tầng app cùng env, giống `PostgresDown` (D61).
- Máy staging không phản hồi (node_exporter down) chặn mọi alert container trên máy đó, và `TargetDown` của các job chạy trên máy đó: cAdvisor, postgres, redis, Caddy (D85). Target của máy monitoring vẫn báo.

Routing:
- `critical`: gửi Telegram ngay, nhắc lại mỗi 1 giờ nếu chưa xử lý.
- `warning`: gửi Telegram, nhắc lại mỗi 4 giờ.
- `info`: chỉ hiện trên dashboard.
- `Watchdog`: chỉ gửi tới healthchecks.io.
- `AlertmanagerNotificationsFailing`: gửi tới đường dẫn báo lỗi của healthchecks.io (`/fail`) thay vì Telegram, vì lúc đó chính kênh Telegram có thể đang hỏng. Riêng khi integration hỏng là webhook (chính healthchecks.io) thì gửi Telegram (D86).

## 7. SLO ban đầu

| SLO | SLI | Mục tiêu (30 ngày) |
|---|---|---|
| Xem hàng: khả dụng | Tỉ lệ request `GET /api/public/*` không lỗi 5xx | 99.5% |
| Xem hàng: tốc độ | Tỉ lệ request `GET /api/public/products/:id` xử lý dưới 250 ms | 95% |
| Đặt hàng: khả dụng | Tỉ lệ `POST /api/orders` không lỗi 5xx (hết hàng và rate limit là 4xx, không tính là lỗi) | 99% |
| Đặt hàng: tốc độ | Tỉ lệ `POST /api/orders` xử lý dưới 1 giây | 95% |
| Xác nhận thanh toán | Tỉ lệ thanh toán thành công được xác nhận trong 2 phút | 99% |
| Độ mới nội dung CDN | Tỉ lệ thời gian nội dung CDN khớp origin, cho phép trễ tối đa 2 phút | 99% |

- Ngưỡng latency (250 ms, 1 giây) trùng với bucket của histogram để tính chính xác.
- Giới hạn cần ghi rõ trong `slo.md`: lab chỉ có traffic khi chạy k6, nên error budget 30 ngày chỉ mang tính minh hoạ. Alert burn-rate cửa sổ ngắn vẫn hoạt động đúng trong từng game day.

## 8. Game day

### 8.1 Quy trình

1. **Chuẩn bị:** chốt khung giờ, kiểm tra trạng thái ổn định (dashboard bình thường, k6 baseline đang chạy), phân vai. Bạn là incident commander; tôi gây sự cố và ghi timeline.
2. **Giả thuyết:** "Nếu X xảy ra, alert Y sẽ bắn trong Z phút, và dashboard W cho thấy nguyên nhân."
3. **Gây sự cố**, ghi thời điểm T0. Metric `flashmart_chaos_fault_enabled` tự tạo annotation trên dashboard.
4. **Phát hiện:** T1 là lúc alert tới Telegram. MTTD = T1 − T0.
5. **Điều tra:** đi từ dashboard tới log, ghi từng bước vào timeline.
6. **Khắc phục** (T2) và **xác nhận ổn định** (T3). MTTR = T3 − T0.
7. **Postmortem** trong 24 giờ, đưa action item vào backlog, sửa xong thì chạy lại game day.

### 8.2 Năm game day bắt buộc

| Game day | Cách gây sự cố | Dự kiến thấy gì | Hướng khắc phục và cải thiện |
|---|---|---|---|
| GD-1 Flash sale quá tải | k6 `flash-sale`: traffic tăng gấp 10 khi mở sale | Tranh chấp khoá trên dòng tồn kho của sản phẩm hot, pool kết nối đầy, latency đặt hàng tăng, alert burn-rate | Giữ chỗ tồn kho bằng lệnh nguyên tử trên Redis (Redis chỉ chặn sớm, database vẫn là nguồn sự thật), cache trang sản phẩm ở CDN, chỉnh pool; chạy lại để so p95 |
| GD-2 Cổng thanh toán chậm | payment-mock trễ 8 giây, lỗi 30%. Bản 1 cố ý đặt timeout gọi cổng thanh toán là 10 giây | Latency đặt hàng tăng lên khoảng 8 giây, đơn kẹt "chờ thanh toán", alert PaymentProviderDegraded và CheckoutLatencyHigh | Giảm timeout xuống 2 giây, retry có idempotency key, ngắt mạch (circuit breaker), báo lỗi thân thiện |
| GD-3 Release bán vượt tồn kho | Deploy image `...-oversell`: đọc tồn kho, kiểm tra trong code, rồi trừ kho không kèm điều kiện. Image này build từ branch riêng bằng workflow chạy tay, không đi qua `main` | CPU và latency bình thường nhưng InventoryOversold bắn; annotation deploy trùng thời điểm | Rollback về tag trước, xử lý các đơn bị bán vượt; action item: thêm `CHECK (available >= 0)` trong database |
| GD-4 CDN hiển thị giá cũ | Gỡ quyền `cloudfront:CreateInvalidation` bằng biến Terraform, rồi đổi giá | Job invalidation thất bại (log AccessDenied), CdnContentStale bắn | Trả lại quyền, chạy lại invalidation; action item: alert riêng khi job invalidation thất bại. Bài học chính: giá đi qua ba lớp cache (Redis, cache của Next.js, CloudFront), phải xoá đúng thứ tự (architecture.md mục 6) |
| GD-5 Bùng nổ cardinality (game day nhỏ, nửa ngày) | Deploy image thêm label `user_id` vào metric HTTP | Số series của api tăng vọt; `sample_limit` bỏ target api để bảo vệ Prometheus; alert ScrapeSampleLimitHit | Rollback; action item: thêm kiểm tra label bị cấm vào CI của `packages/telemetry` |

Kịch bản mở rộng (làm nếu còn thời gian, hoặc dùng cho game day "mù"): callback trùng, memory leak, rò kết nối database, Redis hết quota (phải chọn fail-open hay fail-closed cho rate limiter), Mailpit sập làm hàng đợi dồn, lỗi 5xx bị cache.

### 8.3 Mẫu postmortem

Lưu tại `docs/postmortems/YYYY-MM-DD-<ten>.md`, gồm:
- Tóm tắt.
- Ảnh hưởng: số đơn lỗi, doanh thu bị ảnh hưởng, thời gian.
- Timeline (giờ Việt Nam).
- Phát hiện: bằng cách nào, MTTD.
- Nguyên nhân gốc (5 whys).
- Khắc phục.
- Điều làm tốt, điều chưa tốt.
- Action item: người làm, hạn.

### 8.4 Mẫu runbook

Mỗi alert có một file `docs/runbooks/<TênAlert>.md`, gồm:
- Ý nghĩa: alert này báo điều gì, ảnh hưởng tới người dùng ra sao.
- Mức độ và thời gian cần phản hồi.
- Dashboard cần mở đầu tiên (link).
- Các bước chẩn đoán, kèm câu PromQL và LogQL copy dùng được ngay.
- Cách khắc phục cho từng nguyên nhân thường gặp.
- Khi nào leo thang, leo thang cho ai.
- Lịch sử: link các postmortem từng liên quan tới alert này.

## 9. Ngân sách AWS

| Hạng mục | Cách dùng | Ước tính mỗi tháng |
|---|---|---|
| 2 × EC2 `t4g.medium` (0.0424 USD/giờ tại Singapore) | Chạy khoảng 220 giờ/tháng mỗi máy theo giờ làm việc | ~19 USD |
| Elastic IP cho staging | Giữ địa chỉ origin cố định cho CloudFront; tính phí cả khi máy tắt | ~3.7 USD |
| Public IPv4 của monitoring | Chỉ tính khi máy chạy | ~1.1 USD |
| EBS gp3 2 × 30 GB | | ~6 USD (ước tính) |
| CloudFront | Nằm trong free tier (1.000 path invalidation đầu tiên mỗi tháng cũng miễn phí) | 0 |
| S3 (Terraform state, log Loki, backup database), snapshot EBS, SSM, EventBridge Scheduler | Dung lượng nhỏ | ~2 USD (ước tính) |
| **Tổng** | | **~32 USD/tháng**, 200 USD credit đủ khoảng 6 tháng |

Nếu cả hai máy chạy 24/7, chi phí khoảng 75 USD/tháng.

Biện pháp kiểm soát:
- Tạo AWS Budgets trước mọi tài nguyên khác (S5-02). Budget phải đặt **không tính credit**: mặc định AWS Budgets trừ credit trước khi so ngưỡng, nên khi 200 USD credit còn đang bù, hoá đơn luôn bằng 0 và alert không bao giờ bắn.
- Lịch tắt máy lúc 23:00 (S5-12).
- Gắn tag `Project=flashmart` cho mọi tài nguyên để xem chi phí theo tag.
- Không dùng NAT Gateway, Load Balancer, EKS, RDS.
- Kiểm tra hạn dùng credit trong Billing, mục Credits.

## 10. Rủi ro

| Rủi ro | Cách giảm |
|---|---|
| Phạm vi phình to | Làm bản MVP trước; phần mở rộng chỉ làm sau Sprint 7; mỗi sprint có thời hạn cố định |
| Docker Desktop thiếu RAM khi chạy toàn bộ stack | Dùng Compose profile, giới hạn RAM từng container, chế độ dev chạy app ngoài Docker |
| Vượt ngân sách AWS | Budgets, lịch tắt máy, tag chi phí, không dùng dịch vụ đắt |
| `t4g` là loại burstable, có thể bị giới hạn CPU khi test tải lâu | Theo dõi CPU credit; ghi chú điều này khi so sánh kết quả |
| Lộ secret trên repo public | `.env` nằm trong `.gitignore`, gitleaks trong CI, secret lưu ở SSM Parameter Store |
| Origin bị truy cập không qua CloudFront | SG chỉ nhận dải IP của CloudFront, Caddy kiểm tra header bí mật |
| Đoạn CloudFront tới origin dùng HTTP, chưa mã hoá | Chấp nhận cho lab vì không có dữ liệu thật; ghi trong ADR 0009. Cách sửa sau này: domain riêng có chứng chỉ hoặc CloudFront VPC origin |
| Rate limit theo IP chặn nhầm k6 (mọi VU chung một IP) và chặn nhầm người dùng sau CloudFront | Rate limit theo `customer_ref`, lấy IP thật từ header CloudFront gửi kèm (architecture.md mục 5.2) |
| Image không chạy được trên arm64 | Build multi-arch, kiểm tra image bên thứ ba ngay ở Sprint 0 |
| Lỗi xuống dòng CRLF làm hỏng script | `.gitattributes` ép LF |
| Quá tải kiến thức | Mỗi sprint có mục "bạn sẽ học"; tôi làm mẫu trước; ghi chú học tập trong `docs/learning/` |
| Traffic lab thấp làm số liệu SLO kém ý nghĩa | Chạy k6 baseline trong giờ làm; ghi rõ giới hạn trong `slo.md` |
| k6 chạy từ máy cá nhân không đủ tải | Chạy k6 dạng container trên monitoring host cho bài test lớn, theo dõi CPU của chính máy đó |

## 11. ADR dự kiến

Mỗi ADR là một file ngắn trong `docs/adr/NNNN-<ten>.md`, gồm: bối cảnh, các phương án đã cân nhắc, quyết định, hệ quả (được gì, mất gì).

| ADR | Quyết định | Sprint |
|---|---|---|
| 0001 | Docker Compose trên EC2 cho bản 1, chưa dùng Kubernetes | 0 |
| 0002 | Monorepo với npm workspaces | 0 |
| 0003 | Metrics bằng Prometheus client cho Node.js (`@prometheus-io/client`, tên mới của prom-client; Prometheus pull); tracing để sau | 0 |
| 0004 | PostgreSQL cho đơn hàng và tồn kho | 0 |
| 0005 | Caddy làm cổng vào và origin proxy | 0 |
| 0006 | Thu log bằng Alloy vào Loki (Promtail đã hết hỗ trợ) | 3 |
| 0007 | Alertmanager gửi Telegram; Watchdog qua healthchecks.io | 4 |
| 0008 | Terraform, state trên S3 với `use_lockfile` | 5 |
| 0009 | CloudFront làm CDN, origin kiểm tra header bí mật | 5 |
| 0010 | Không mở cổng quản trị ra Internet; truy cập qua SSM | 5 |
| 0011 | EC2 Graviton (arm64) và image multi-arch | 5 |
| 0012 | Loki lưu dữ liệu trên S3 | 5 |
| 0013 | Monitoring chạy một máy (chưa HA): giới hạn chấp nhận và đường nâng cấp (Prometheus chạy cặp, Alertmanager cluster, Mimir hoặc Thanos) | 5 |

## 12. Kết quả cho CV và phỏng vấn

### 12.1 Số liệu cần đo trong dự án

- MTTD và MTTR của từng game day.
- p95 latency đặt hàng trước và sau bản sửa ở GD-1.
- Thời gian dựng lại toàn bộ môi trường bằng Terraform.
- Chi phí AWS thực tế mỗi tháng.
- Số alert, số alert có unit test và runbook.

### 12.2 CV bullet mẫu (điền số thật sau dự án)

- Built FlashMart, a flash-sale e-commerce system (Next.js, Express, BullMQ, PostgreSQL, Redis), instrumented with Prometheus metrics, structured logs and fault-injection toggles.
- Provisioned staging and monitoring on AWS (EC2 Graviton, CloudFront, SSM, IAM) with Terraform; the full environment can be recreated in [X] minutes at about [Y] USD/month.
- Implemented SLO-based alerting (multi-window burn rate) with Alertmanager and Telegram; every alert has a runbook and critical alerts are unit-tested in CI.
- Ran [N] game days (flash-sale overload, payment gateway degradation, oversell bug, stale CDN cache) with blameless postmortems; median MTTD [X] min; a Redis-based stock reservation cut checkout p95 from [A] ms to [B] ms.

### 12.3 Câu hỏi phỏng vấn cần trả lời được

1. Pull và push metrics khác nhau thế nào? Khi nào dùng remote_write?
2. Counter, gauge, histogram, summary khác nhau ra sao? Vì sao dùng histogram cho latency?
3. `rate`, `irate`, `increase` khác nhau thế nào?
4. Cardinality là gì? Cho ví dụ label nguy hiểm.
5. Vì sao Loki không index nội dung log? Chọn label thế nào?
6. SLI, SLO, SLA, error budget, burn rate là gì?
7. Vì sao nên alert theo triệu chứng thay vì theo nguyên nhân?
8. Grouping, inhibition, silence trong Alertmanager dùng để làm gì?
9. Ai giám sát hệ thống giám sát?
10. Làm sao để không bán vượt tồn kho khi nhiều người mua cùng lúc?
11. Làm callback thanh toán idempotent thế nào?
12. Cache stampede là gì và chống ra sao?
13. Invalidate cache CDN thế nào? Rủi ro là gì?
14. Vì sao không mở cổng SSH? SSM hoạt động ra sao?
15. Terraform state là gì? Vì sao cần khoá state?
16. Kể một sự cố bạn đã xử lý theo cấu trúc STAR.

## 13. Mở rộng sau bản 1

### 13.1 Đề xuất chờ bạn quyết định

| Đề xuất | Lý do doanh nghiệp cần | Thêm thời gian | Khuyến nghị | Kết quả |
|---|---|---|---|---|
| Đưa tracing (OpenTelemetry + Tempo) vào bản 1, làm thành Sprint 3b | Request đi qua web, api, payment-mock, worker; trace chỉ ra ngay bước nào chậm (rất có ích ở GD-2). OpenTelemetry là kỹ năng hay có trong JD DevOps | 3–4 ngày | Nên làm | **Đã làm trong bản 1** (D43): api, worker, payment-mock gửi trace tới Tempo khi có `OTEL_EXPORTER_OTLP_ENDPOINT`; web chưa có trace trong bản 1 (D66). Xem architecture.md mục 7.8 |
| Dashboard DORA (tần suất deploy, thời gian từ commit tới deploy, tỉ lệ deploy lỗi, thời gian khôi phục) | Doanh nghiệp đo hiệu quả giao hàng bằng các chỉ số này; dữ liệu lấy từ GitHub Actions, `flashmart_build_info` và postmortem | 1–2 ngày | Nên làm | **Đã làm trong bản 1** (D43): dashboard `flashmart-dora`; số liệu lấy từ metric do `deploy-staging.sh` ghi trên máy staging, `flashmart_build_info` và postmortem (không lấy từ GitHub Actions). Xem architecture.md mục 7.2 |
| Grafana Faro cho frontend (lỗi JavaScript, Web Vitals) | Với thương mại điện tử, trang chậm hoặc lỗi JavaScript làm mất đơn hàng; đúng thế mạnh frontend của bạn | 2 ngày | Tuỳ thời gian | **Ngoài phạm vi bản 1** (D43) |

### 13.2 Để sau bản 1

- Exemplar để nhảy từ panel latency sang trace (cần tracing ở mục 13.1). Đã làm cùng tracing: exemplar `trace_id` trên `http_server_request_duration_seconds`.
- Pyroscope (continuous profiling) để điều tra memory leak.
- Deploy tự động bằng GitHub Actions qua OIDC và SSM; canary hoặc blue-green.
- Alert dựa trên log bằng Loki ruler.
- Chạy lại toàn bộ trên Kubernetes (có thể là project tiếp theo).

## 14. Việc của bạn (PO, CEO, CTO)

> Cập nhật 22/12/2026, sau đợt kiểm thử 4 (code của Sprint 1-6 và phần mở rộng đã xong ở local). Đây là danh sách
> duy nhất, theo thứ tự, những việc chỉ bạn làm được: tài khoản, tiền, máy, publish. Từ 22/12 bạn giao mọi quyết định
> hướng đi cho tech lead (D40); team không chờ các việc dưới đây. Mã `U-xx` giữ như các bản trước để tra trong báo
> cáo cũ.

### 14.1 Danh sách việc theo thứ tự

Bản chi tiết từng lệnh, đã đối chiếu với code ngày 22/12/2026: [owner-guide.md](owner-guide.md). Nếu danh sách dưới đây
khác owner-guide.md, làm theo owner-guide.md.

**A. Máy và công cụ**

1. **U-01 Docker Desktop (kèm WSL 2): đã xong** (22/12/2026). Đợt kiểm thử 4 đã chạy cả stack bằng Docker.
2. **Chỗ trống ổ C:.** Ngày 22/12 ổ C: chỉ còn khoảng 8 GB trống, và build image làm ổ giảm khoảng 2,3 GB trong 45
   phút (BUG-010). Ổ đĩa ảo của Docker Desktop nằm trên C:, nên giải phóng thêm chỗ trước khi build lại hoặc chạy
   stack lâu. Chỉ dọn của FlashMart (`docker system df` để xem); không xoá image hay volume của dự án khác.
3. **U-02 Git for Windows và GitHub CLI `gh`.** Cài cả hai (hiện git chỉ có bản đi kèm GitHub Desktop), rồi
   `gh auth login --scopes project,workflow`.

**B. Publish code lên GitHub**

4. **U-03 Một PR cho mỗi branch sprint, theo thứ tự.** `chore/agent-team` đã nằm trong `feat/sprint-1`, không cần PR
   riêng. Thứ tự: `feat/sprint-1`, `feat/sprint-2`, ..., `feat/sprint-7`; mỗi branch tách từ branch trước, nên mỗi PR
   chỉ mở sau khi PR trước đã merge:
   - `git push -u origin feat/sprint-N`, rồi `gh pr create --base main --head feat/sprint-N` (hoặc GitHub Desktop:
     Publish branch, Create Pull Request). Điền PR template (tiêu chí của S0-04).
   - Chờ CI xanh: `lint`, `typecheck`, `test`, `integration`, `gitleaks`, `images` (build không push) và các job của
     workflow observability, kể cả `alertmanager-config`. Lượt CI đầu tiên trên GitHub cũng là nghiệm thu S1-13 và
     S0-07; job `stack` xanh lần đầu là nghiệm thu S1-11 trên CI.
   - Merge bằng **Create a merge commit** cho chuỗi này (bật tạm trong Settings, mục Pull Requests, nếu đang tắt).
     Squash làm PR sau hiện lại thay đổi của các sprint trước và dễ xung đột ở file sửa qua nhiều sprint (plan.md,
     compose.yaml), vì branch sau vẫn chứa commit gốc của branch trước.
   - Branch `docs/sprint-7` và các branch nội bộ khác đã được gộp vào branch sprint; không mở PR cho chúng.
5. **U-04 Branch protection cho `main`**, sau khi `feat/sprint-7` đã merge:
   `npm run github:bootstrap -- --dry-run`, rồi `npm run github:bootstrap -- --only protection`. Check bắt buộc theo
   D42 và D49 (lint, typecheck, test, integration, gitleaks, images, alertmanager-config và các job observability);
   `stack` thêm vào sau lần xanh đầu; `terraform` không bắt buộc. Từ đó `main` cần lịch sử thẳng (linear history): các PR về sau dùng Squash and merge như CONTRIBUTING.md mục 3.
   Thử push thẳng vào `main` để thấy bị từ chối (nghiệm thu S0-01).
6. **U-05 Label, board và issue:** `npm run github:bootstrap -- --only labels,project,issues` (chạy `--dry-run`
   trước). Nghiệm thu S0-02.
7. **GHCR public.** Merge vào `main` làm workflow `images` đẩy image multi-arch lên
   `ghcr.io/chibao78-code/flashmart-<app>` cho `api`, `worker`, `payment-mock`, `web`, `freshness-exporter`. Trên
   GitHub đặt cả 5 package ở chế độ Public (mặc định là Private), để máy staging kéo image không cần token
   (S5-08). Ghi lại tag `sha-xxxxxxx` để deploy.

**C. Kênh alert thật**

8. **U-06 Telegram và healthchecks.io** theo [setup/alert-channels.md](setup/alert-channels.md): tạo bot bằng
   BotFather, tạo group **`FlashMart Incidents`**, thêm bot vào group, lấy chat ID; tạo tài khoản healthchecks.io với
   check `alertmanager-watchdog` (heartbeat của Watchdog) và `backup-postgres` (job backup); bật **tích hợp Telegram
   của healthchecks.io** vào cùng group, để mất heartbeat thì Telegram báo. Token và URL ping chỉ để trong `.env` và
   SSM, không gửi qua chat.
9. **U-08 Leo thang:** alert critical không ai nhận sau 15 phút được nhắc lại trong chính group
   `FlashMart Incidents` có @mention tên bạn (D52, `docs/incident-policy.md`); kiểm tra bạn nhận được thông báo của
   mention trên điện thoại.
10. **Kiểm kênh thật ở local** (nghiệm thu S0-10, S4-05, S4-06): điền `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
    `HEALTHCHECKS_PING_URL`, `GRAFANA_ADMIN_PASSWORD` vào `.env`, chạy stack theo
    [deploy/compose/README.md](../deploy/compose/README.md) với `--profile app --profile observability`.
    - **Volume cũ của tester:** volume `flashmart_postgres-data` còn từ lượt chạy của tester, với mật khẩu khác
      `POSTGRES_PASSWORD` trong `.env` của bạn, nên api không đăng nhập được PostgreSQL. Hoặc dùng lại đúng mật khẩu
      đó, hoặc xoá riêng volume này (mất dữ liệu thử, seed tạo lại):
      `docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability down`
      rồi `docker volume rm flashmart_postgres-data`. Không dùng `down -v` (xoá mọi volume).
    - Gửi một alert thử tới Telegram, rồi dừng Alertmanager và chờ khoảng 6 phút: healthchecks.io phải báo "down"
      trong group.

**D. AWS (Sprint 5)**, chi tiết từng lệnh ở [setup/aws.md](setup/aws.md)

11. **S5-01 Tài khoản:** MFA cho root rồi thôi dùng root; IAM user quản trị có MFA, không access key dài hạn; bật
    quyền IAM xem Billing; `aws configure set region ap-southeast-1`; `aws login`; `aws sts get-caller-identity`.
12. **Bootstrap và ngân sách:** `deploy/terraform/bootstrap`: `terraform init`, `plan -out`, `apply` (bucket state,
    Budgets 40 USD không tính credit, Cost Anomaly Detection). Nghiệm thu S5-02: hạ budget xuống 1 USD, chờ e-mail,
    đặt lại 40. Bật tag `Project` làm cost allocation tag trong Billing (cần cho báo cáo chi phí).
13. **Secret:** `deploy/scripts/put-secrets.sh` ghi mọi tham số của architecture 9.5, gồm token Telegram,
    URL healthchecks.io (cả check `backup-postgres`), hash mật khẩu admin và `/flashmart/staging/chaos_enabled=false`
    (D63).
14. **Dựng môi trường:** `deploy/terraform/envs/lab`: `terraform.tfvars` (`repo_ref`, `image_tag`),
    `terraform init -backend-config="bucket=flashmart-tfstate-<account id>"`, `plan -out`, `apply`. Theo dõi
    cloud-init qua `aws ssm start-session`; mở URL CloudFront; gọi thẳng origin phải bị chặn.
15. **Deploy và rollback:** `deploy/scripts/deploy-staging.sh sha-xxxxxxx`, rồi thử `rollback-staging.sh`; ghi thời
    gian (S5-09, dưới 5 phút).
16. **Monitoring:** port forwarding Grafana, Prometheus, Alertmanager qua SSM; dashboard staging có dữ liệu (S5-10);
    GitHub OAuth cho Grafana (S5-14); tuỳ chọn `probe_product_path`.
17. **Drill dựng lại và backup:** `time terraform destroy` rồi `time terraform apply`, deploy lại, khôi phục database
    theo [runbooks/restore.md](runbooks/restore.md); ghi thời gian thật (S5-13, S5-16). Hằng ngày bật máy bằng
    `aws ec2 start-instances`; máy tự tắt lúc 23:00.

**E. Game day (Sprint 6)**, mỗi game day theo `docs/gamedays/GD-N.md` và quy trình ở mục 8.1

18. **Bật chaos cho buổi diễn tập:** `aws ssm put-parameter --name /flashmart/staging/chaos_enabled --value true
    --type String --overwrite` rồi deploy lại; tắt lại (`false`) khi xong. GD-3 và GD-5 cần image riêng:
    workflow chỉ chạy trên branch `chaos/*`: tạo và push `chaos/gd3-oversell`, rồi
    `gh workflow run chaos-image.yml --ref chaos/gd3-oversell -f variant=oversell` (GD-5: `chaos/gd5-cardinality`,
    `-f variant=cardinality`), xem owner-guide.md phần 8.
19. **Chạy GD-1 tới GD-5**, mỗi buổi viết postmortem tiếng Anh từ [postmortems/TEMPLATE.md](postmortems/TEMPLATE.md)
    (S6-05). Sau GD-1 viết báo cáo capacity từ `docs/reports/capacity-TEMPLATE.md` (S6-08). GD-4 tắt quyền
    invalidation bằng `terraform apply -var allow_cdn_invalidation=false`, rồi apply lại.
20. **Branch sửa của game day, chỉ sau game day tương ứng** (D44): mở PR và merge `fix/gd1-redis-stock-gate` sau
    GD-1, `fix/gd2-payment-resilience` sau GD-2, `fix/gd3-stock-check-constraint` sau GD-3,
    `fix/gd5-forbidden-labels` sau GD-5 (GD-4 sửa bằng Terraform, không có branch). Merge sớm sẽ xoá điểm yếu cố ý
    trước buổi diễn tập. Chạy lại ít nhất một game day sau bản sửa để có số trước và sau (S6-06).
21. **Ops review hằng tuần** trong lúc staging chạy, từ `docs/reports/ops-review-TEMPLATE.md` (S6-10). Tuỳ chọn: game
    day "mù" (S6-07).

**F. Portfolio và đóng dự án (Sprint 7)**

22. **Video demo** theo [demo-script.md](demo-script.md), chụp ảnh theo danh sách ở README mục "Screenshots", thêm
    link vào README (S7-02).
23. **Báo cáo chi phí** mỗi tháng từ [reports/cost-TEMPLATE.md](reports/cost-TEMPLATE.md) (S7-03); điền số thật vào
    CV bullet ở [learning/interview.md](learning/interview.md) (S7-04).
24. **Dọn AWS** (S7-05): `terraform destroy` staging, hoặc để chạy theo lịch tắt 23:00; kiểm Billing không còn tài
    nguyên tốn tiền ngoài dự kiến.
25. **U-07 Dọn máy:** dừng PostgreSQL, Redis, Mailpit bản portable của team khi không dùng nữa bằng script
    `infra.ps1 stop -Instance <tên>` trong thư mục `.flashmart-dev` ở thư mục người dùng (instance `shared`,
    `tester`, `web`, `infra`, `worker`, `obs`, `tl`); không có gì được cài vào hệ thống.

### 14.2 Quyết định nghiệp vụ (PO)

Mặc định dưới đây là chốt (D45), trừ khi bạn đổi.

| Mã | Câu hỏi | Đang dùng | Nguồn |
|---|---|---|---|
| PO-01 | Ngưỡng rate limit | 10 đơn mỗi phút cho một khách (`customer_ref`), 1.200 đơn mỗi phút cho một IP, 5 lần đăng nhập admin mỗi phút cho một IP | `docs/specs/S1-08-admin-rate-limit-audit.md` |
| PO-02 | Giới hạn khi admin sửa | Giá tối đa 20.000.000 đồng, tồn kho tối đa 10.000.000; giá sale phải thấp hơn giá thường; hai đợt sale của cùng sản phẩm không chồng thời gian | S1-08 |
| PO-03 | Giỏ hàng | Không có: mỗi đơn mua một sản phẩm | `docs/specs/S1-09-web.md` |
| PO-04 | Không mở được trang thanh toán sau khi đã đặt đơn | Đơn giữ hàng 15 phút rồi tự huỷ; giao diện khuyên đặt đơn mới | S1-09 |
| PO-05 | Phiên đăng nhập admin | Mất khi đóng tab, không dùng chung giữa các tab | S1-09 |
| PO-06 | Callback báo thanh toán `failed` nhưng sai số tiền | Đơn giữ tồn kho tới khi hết hạn (15 phút), rồi worker trả lại | Báo cáo S1-06 |
| PO-07 | Người mua đã trả tiền nhưng callback tới sau khi đơn hết hạn | Chỉ ghi nhận và ghi log (sự kiện `payment.order_not_pending`), không mở lại đơn | `docs/specs/payments-and-jobs.md` Q-01 |

# Hướng dẫn cho owner: các bước bạn tự làm

> Viết ngày 22/12/2026, sau khi team code xong toàn bộ plan (Sprint 1 đến 7 và phần mở rộng). Mọi việc còn lại cần
> tài khoản, tiền, máy hoặc quyết định của bạn. Làm theo thứ tự các phần: phần sau dựa vào kết quả của phần trước.
> Danh sách ngắn ở [plan.md](plan.md) mục 14; file này là bản chi tiết từng lệnh.

## Cách đọc file này

- **Nơi chạy lệnh.** "PowerShell" là PowerShell trên Windows, đứng ở thư mục gốc của repo
  (`C:\Users\a\Downloads\New folder\devops4`), trừ khi ghi khác. "Ubuntu" là terminal Ubuntu trong WSL (phần 6).
  Trên PowerShell 5.1 gọi `npm.cmd` thay cho `npm`, vì execution policy chặn `npm.ps1`.
- **Secret.** Token, mật khẩu, ping URL chỉ ghi vào `.env` (đã nằm trong `.gitignore`) hoặc SSM Parameter Store.
  Không commit, không dán vào chat, issue hay ảnh chụp.
- **Khi một bước lỗi.** Dừng, chép nguyên lệnh và thông báo lỗi (với CI: `gh run view <run id> --log-failed`) rồi
  gửi cho Kiro. Không merge PR nào có check đỏ.
- **Thời gian ước tính** ghi ở đầu mỗi phần. Phần 2 đến 5 làm trong một buổi; AWS (phần 7) một đến hai buổi; mỗi game
  day nửa buổi.

## Tình trạng lúc bàn giao

| Mục | Trạng thái |
|---|---|
| Code | 7 branch sprint xếp chồng, chỉ có trên máy: `feat/sprint-1` ... `feat/sprint-7` (branch sau chứa branch trước) |
| GitHub | Chưa push gì. `main` trên GitHub vẫn ở commit `4529f32` |
| Kiểm tra cuối (`feat/sprint-7`) | lint, typecheck, format, 683 unit test, 150 test tích hợp, promtool, amtool, `terraform fmt`, gitleaks: đều pass |
| Đã chạy thật trên máy này | Stack Docker đầy đủ, mua hàng bằng trình duyệt, 20/20 target Prometheus, diễn tập tắt PostgreSQL, image chaos oversell |
| Chưa chạy lần nào | CI trên GitHub, mọi thứ trên AWS, gửi tin thật tới Telegram và healthchecks.io, game day |
| Branch sửa game day | `fix/gd1-redis-stock-gate`, `fix/gd2-payment-resilience`, `fix/gd3-stock-check-constraint`, `fix/gd5-forbidden-labels`: chỉ merge sau game day tương ứng (phần 8) |

Code của CI và AWS chưa từng chạy, nên lần đầu có thể phải sửa nhỏ. Rủi ro lớn nhất là cloud-init của máy EC2 và quyền
IAM. Gặp lỗi thì gửi log cho Kiro.

---

## Phần 1. Cài công cụ trên Windows (khoảng 20 phút)

Docker Desktop đã cài (U-01, xong ngày 22/12). Còn thiếu Git và GitHub CLI.

1. Cài Git for Windows và GitHub CLI (PowerShell, cửa sổ thường):

   ```powershell
   winget install --id Git.Git -e
   winget install --id GitHub.cli -e
   ```

   Đóng rồi mở lại PowerShell, kiểm tra `git --version` và `gh --version`.

2. Đăng nhập GitHub CLI với quyền tạo board và sửa workflow:

   ```powershell
   gh auth login --scopes project,workflow
   gh auth status
   ```

   Chọn GitHub.com, HTTPS, đăng nhập bằng trình duyệt.

3. Kiểm tra Docker: `docker version` phải in cả phần `Client` và `Server`.

4. Ổ C: nên còn ít nhất 20 GB trống trước khi build image (ngày 22/12 còn 18 GB). Ổ đĩa ảo của Docker nằm trên C:.
   Chỉ dọn của FlashMart; không xoá image hay volume của dự án khác (Splitly, k6-soak, a4).

## Phần 2. Đưa code lên GitHub (khoảng 1 đến 2 giờ, phần lớn là chờ CI)

Nghiệm thu: S0-04 (PR dùng template), S0-05 (ADR được merge), S0-07 và S1-13 (CI xanh trên PR thật), S1-11 trên CI
(job `stack` xanh).

1. Kiểm tra repo (PowerShell):

   ```powershell
   git remote -v                      # origin -> https://github.com/Chibao78-code/devops4.git
   git fetch origin
   git branch --list "feat/sprint-*"  # đủ 7 branch
   ```

2. Trên GitHub: repo `devops4`, **Settings**, **General**, mục **Pull Requests**: bật **Allow merge commits** (mặc
   định đang bật). Chưa chạy `github:bootstrap` ở bước này: bước `repo` của script tắt merge commit.

3. Làm lần lượt với N = 1, 2, ..., 7. Chỉ mở PR của sprint N sau khi PR của sprint N-1 đã merge.

   ```powershell
   git push -u origin feat/sprint-N
   gh pr create --base main --head feat/sprint-N --web   # mở trình duyệt, điền PR template
   gh pr checks feat/sprint-N --watch                    # chờ mọi check
   ```

   - Điền đủ PR template: mục tiêu, thay đổi, cách test (lấy từ báo cáo QA trong `docs/qa/reports/`).
   - Chờ mọi check xanh. `ci.yml`: `lint`, `typecheck`, `test`, `integration`, `images`, `stack`, `gitleaks`. Từ
     sprint 2 có thêm các job của `observability.yml`.
   - Check đỏ: không merge. Lấy log bằng `gh run view <run id> --log-failed` và gửi Kiro; Kiro sửa trên branch đó, bạn
     push lại.
   - Merge bằng nút **Create a merge commit** (không dùng Squash). Các branch xếp chồng nhau: squash làm PR sau lặp lại
     commit của PR trước và gây xung đột (quyết định D69).
   - Mỗi lần merge vào `main`, workflow `images.yml` build image amd64 và arm64 rồi đẩy lên GHCR.

4. Sau khi merge xong cả 7 PR, cập nhật `main` ở máy và đánh tag release (tag này là `repo_ref` của máy EC2 ở phần 7):

   ```powershell
   git pull --ff-only
   git tag -a v0.7.0 -m "Sprint 7: code complete"
   git push origin v0.7.0
   git rev-parse --short=7 'v0.7.0^{commit}'    # 7 ký tự này ghép thành tag image sha-xxxxxxx
   ```

   `^{commit}` là bắt buộc: `v0.7.0` là tag có chú thích (`-a`), nên `git rev-parse --short=7 v0.7.0` trả SHA của
   chính đối tượng tag, không phải của commit mà `images.yml` gắn vào image; image `sha-<SHA đó>` không tồn tại.

   Tag `v0.7.0` cũng làm `images.yml` đẩy image có tag version `0.7.0`.

## Phần 3. Cài đặt GitHub (khoảng 20 phút)

Nghiệm thu: S0-01 (không push thẳng vào `main` được), S0-02 (board, label, issue), S5-08 (máy staging kéo image không
cần token).

1. Cài dependency một lần (`npm.cmd ci`), xem trước rồi chạy:

   ```powershell
   npm.cmd ci
   npm.cmd run github:bootstrap -- --dry-run
   npm.cmd run github:bootstrap -- --only repo        # chỉ cho squash merge, tự xoá branch sau khi merge
   npm.cmd run github:bootstrap -- --only protection  # bảo vệ main
   ```

   Bước `protection` bắt buộc qua PR, lịch sử thẳng, áp dụng cả admin, và 14 check bắt buộc: 7 job của `ci.yml` cùng 7
   job của `observability.yml`. `terraform` không bắt buộc vì có bộ lọc đường dẫn. Từ đây mọi PR mới dùng
   **Squash and merge** (CONTRIBUTING.md mục 3).

2. Thử push thẳng vào `main` (nghiệm thu S0-01):

   ```powershell
   git commit --allow-empty -m "chore: test branch protection"
   git push origin main          # phải bị từ chối: protected branch
   git reset --soft HEAD~1       # bỏ commit rỗng vừa tạo ở máy
   ```

3. Label, board và issue (S0-02):

   ```powershell
   npm.cmd run github:bootstrap -- --only labels,project,issues --dry-run
   npm.cmd run github:bootstrap -- --only labels,project,issues
   ```

   Script tạo 10 label, board 5 cột và 24 issue cho Sprint 0 và 1. Các task đã xong thì đóng issue kèm link tới PR.

4. Chuyển package GHCR sang **Public** (S5-08). Mở `https://github.com/Chibao78-code?tab=packages`. Với từng package
   `flashmart-api`, `flashmart-worker`, `flashmart-payment-mock`, `flashmart-web`, `flashmart-freshness-exporter`:
   **Package settings**, **Change visibility**, **Public**. Kiểm tra kéo được khi chưa đăng nhập:

   ```powershell
   docker logout ghcr.io
   docker pull ghcr.io/chibao78-code/flashmart-api:sha-xxxxxxx
   ```

## Phần 4. Kênh alert thật (khoảng 30 phút)

Nghiệm thu: S0-10 (có bot token và chat ID, lưu ngoài Git), một phần S4-05 và S4-06. Hướng dẫn gốc:
[setup/alert-channels.md](setup/alert-channels.md).

1. **Bot:** trong Telegram mở `@BotFather`, gửi `/newbot`, đặt tên (ví dụ `FlashMart Alerts`), username kết thúc bằng
   `bot`. Giữ token.
2. **Hai group:**
   - `FlashMart Alerts`: chỉ Alertmanager và healthchecks.io gửi vào. Thêm bot vừa tạo, rồi gửi `/start@<username bot>`
     trong group.
   - `FlashMart Incidents`: nơi trao đổi khi có sự cố và leo thang (`docs/incident-policy.md` mục 4).
3. **File `.env` ở máy** (PowerShell, nếu chưa có): `Copy-Item .env.example .env`. Ghi `TELEGRAM_BOT_TOKEN=<token>`.
   Lấy chat ID của group `FlashMart Alerts` (số âm):

   ```powershell
   npm.cmd run check:alerting -- --find-chat
   ```

   Ghi `TELEGRAM_CHAT_ID=<số âm>`.
4. **healthchecks.io:** đăng ký, tạo project `FlashMart`, rồi tạo hai check:

   | Check | Period | Grace | Ping URL dùng ở |
   |---|---|---|---|
   | `alertmanager-watchdog` | 1 phút | 5 phút | `HEALTHCHECKS_PING_URL` trong `.env`, và SSM `/flashmart/monitoring/healthchecks_ping_url` |
   | `backup-postgres` | 1 ngày | 2 giờ | SSM `/flashmart/staging/backup_healthchecks_ping_url` (phần 7) |

   Đừng mở ping URL bằng trình duyệt: sau lần ping đầu, thiếu ping tiếp theo là check báo down.
   Trang **Integrations**: thêm **Telegram**, làm theo hướng dẫn để thêm bot của healthchecks.io vào group
   `FlashMart Alerts`, rồi bật integration này cho cả hai check. Tuỳ chọn: thêm e-mail làm kênh thứ hai.
5. **Kiểm tra** (nghiệm thu S0-10):

   ```powershell
   npm.cmd run check:alerting               # mong đợi: Alert channels OK.
   npm.cmd run check:alerting -- --send-test
   ```

6. **Leo thang (U-08):** trong group `FlashMart Incidents`, nhờ ai đó (hoặc dùng tài khoản thứ hai) @mention bạn, kiểm
   tra điện thoại có thông báo. Alert critical không ai nhận sau 15 phút được leo thang theo cách này (D52).

## Phần 5. Chạy stack thật trên máy với kênh thật (khoảng 30 phút)

Nghiệm thu: S4-05 (alert thử tới Telegram đúng định dạng), S4-06 (tắt Alertmanager, vài phút sau Telegram báo mất
heartbeat). Hướng dẫn gốc: [README.md](../README.md) mục Quick start, [deploy/compose/README.md](../deploy/compose/README.md).

1. **Xoá hai volume test cũ.** Volume `flashmart_postgres-data` và `flashmart_grafana-data` giữ mật khẩu từ các lượt
   chạy của tester, không ai biết. Chỉ chứa dữ liệu thử (seed tạo lại, dashboard nạp lại từ Git). Khi không có
   container FlashMart nào chạy:

   ```powershell
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability down
   docker volume rm flashmart_postgres-data flashmart_grafana-data
   ```

   Không dùng `down -v` (xoá mọi volume) và không đụng volume của dự án khác.
2. **Điền `.env`** theo README bước 1:
   - Chạy 4 lần `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` và dán vào
     `JWT_SECRET`, `PAYMENT_HMAC_SECRET`, `REVALIDATE_TOKEN`, `GRAFANA_ADMIN_PASSWORD`.
   - `PROMETHEUS_MODE=full`.
   - Mật khẩu admin của web: ghi mật khẩu (12 đến 128 ký tự) vào một file ngoài repo, ví dụ `C:\Users\a\pw.txt`, rồi
     `Get-Content C:\Users\a\pw.txt | npm.cmd run admin:hash -w @flashmart/api --silent`. Dán kết quả vào
     `ADMIN_PASSWORD_HASH`, xoá `pw.txt`.
   - Ba giá trị của phần 4: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTHCHECKS_PING_URL`.
3. **Chạy:**

   ```powershell
   npm.cmd run check:compose-env      # 0 problem(s)
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability up --build -d --wait
   ```

4. **Kiểm tra bằng tay:**
   - Shop <http://127.0.0.1:8080>: mua một đơn, thanh toán trên trang payment-mock, xem trạng thái đơn.
   - Mailpit <http://127.0.0.1:8025>: có e-mail xác nhận.
   - Admin <http://127.0.0.1:8080/admin>: đăng nhập `admin` với mật khẩu ở bước 2, đổi giá một sản phẩm.
   - Grafana <http://127.0.0.1:3001> (`admin`, `GRAFANA_ADMIN_PASSWORD`): 9 dashboard có dữ liệu.
   - `npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180` phải báo 0 failed.
5. **Alert thật tới Telegram** (S4-05): dừng worker, chờ khoảng 3 phút, group `FlashMart Alerts` nhận `ServiceDown`
   kèm link runbook; bật lại thì nhận tin RESOLVED.

   ```powershell
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability stop worker
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability start worker
   ```

6. **Dead man's switch** (S4-06): dừng Alertmanager, khoảng 6 phút sau healthchecks.io báo `alertmanager-watchdog`
   down trong group; bật lại thì báo up.

   ```powershell
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability stop alertmanager
   docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability start alertmanager
   ```

7. **Tắt:** `docker compose -f deploy/compose/compose.yaml --env-file .env --profile app --profile observability down`
   (không thêm `-v`).

## Phần 6. Ubuntu trên WSL cho phần AWS (khoảng 30 phút)

Nghiệm thu: S0-09 (`docker version` chạy được trong Ubuntu). Các script AWS là bash, chạy trong Ubuntu. Máy hiện chỉ có
distro `docker-desktop`, chưa có Ubuntu.

1. Cài Ubuntu 24.04 (PowerShell; nếu báo cần quyền admin thì mở PowerShell bằng **Run as administrator**):
   `wsl --install -d Ubuntu-24.04`. Mở Ubuntu, tạo user và mật khẩu Linux (dùng cho
   `sudo`), rồi `sudo apt update && sudo apt upgrade -y`.
2. Docker Desktop, **Settings**, **Resources**, **WSL integration**: bật **Ubuntu-24.04**, bấm **Apply**. Docker Desktop
   có thể khởi động lại, làm các container đang chạy (kể cả Splitly) dừng rồi chạy lại: chọn lúc không có việc đang
   chạy. Kiểm tra: `wsl -d Ubuntu-24.04 -- docker version` in cả phần `Server`.
3. Cài công cụ trong Ubuntu (phiên bản theo [versions.md](versions.md)):

   ```bash
   sudo apt-get install -y git jq openssl curl unzip
   # AWS CLI v2 (cần từ 2.32 trở lên để có aws login)
   curl -fsSLo awscliv2.zip https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip
   unzip -q awscliv2.zip && sudo ./aws/install && aws --version
   # Session Manager plugin
   curl -fsSLo smp.deb https://s3.amazonaws.com/session-manager-downloads/plugin/latest/ubuntu_64bit/session-manager-plugin.deb
   sudo dpkg -i smp.deb && session-manager-plugin --version
   # Terraform 1.17.3, đúng bản đã pin
   curl -fsSLO https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_linux_amd64.zip
   unzip -q terraform_1.17.3_linux_amd64.zip && sudo mv terraform /usr/local/bin/ && terraform version
   ```

4. Clone repo vào ổ của Linux (nhanh hơn `/mnt/c`, không có dấu cách trong đường dẫn):

   ```bash
   git clone https://github.com/Chibao78-code/devops4.git ~/devops4
   cd ~/devops4 && git checkout v0.7.0
   ```

   State của Terraform bootstrap (phần 7.2) nằm trong thư mục này: đừng xoá thư mục, và sao lưu file state.

## Phần 7. AWS (Sprint 5, một đến hai buổi; khoảng 32 USD mỗi tháng)

Hướng dẫn gốc từng lệnh: [setup/aws.md](setup/aws.md). Mọi lệnh chạy trong Ubuntu, ở `~/devops4`. Agent của team
không bao giờ gọi AWS: phần này chỉ bạn làm.

1. **Bảo mật tài khoản (S5-01).** Bật MFA cho root rồi không dùng root nữa. Tạo IAM user quản trị (ví dụ
   `flashmart-admin`) có MFA, không tạo access key. Trong Billing bật "IAM user and role access to Billing
   information". Rồi:

   ```bash
   aws configure set region ap-southeast-1
   aws login
   aws sts get-caller-identity      # nghiệm thu S5-01
   ```

   Ghi lại hạn dùng của credit (Billing, Credits).
2. **Bootstrap: bucket state và budget (S5-02, S5-03).**

   ```bash
   cd deploy/terraform/bootstrap
   cp terraform.tfvars.example terraform.tfvars    # sửa alert_email thành e-mail của bạn
   terraform init && terraform plan -out bootstrap.plan && terraform apply bootstrap.plan
   terraform output backend_init_command
   ```

   - Nghiệm thu S5-02: đặt `budget_limit_usd = 1`, apply, chờ e-mail cảnh báo, đặt lại `40`, apply.
   - Billing, **Cost allocation tags**: kích hoạt tag `Project` (cần cho báo cáo chi phí).
   - Sao lưu `deploy/terraform/bootstrap/terraform.tfstate` ra ngoài máy (state này chỉ nằm ở máy, không commit).
3. **Secret (S5-06).** Chuẩn bị: bot token và chat ID (phần 4), hai ping URL (phần 4), hash mật khẩu admin cho staging
   (tạo như phần 5 bước 2, nên dùng mật khẩu khác local).

   ```bash
   deploy/scripts/put-secrets.sh --list
   deploy/scripts/put-secrets.sh        # hỏi từng giá trị, không hiện ra màn hình
   ```

   Để trống secret máy thì script tự sinh. `chaos_enabled` để trống nghĩa là `false`. Năm tham số Grafana GitHub là tuỳ
   chọn (bước 6).
4. **Dựng lab (S5-04, S5-05, S5-07, S5-12, S5-15, S5-16).**

   ```bash
   cd ~/devops4/deploy/terraform/envs/lab
   cp terraform.tfvars.example terraform.tfvars
   #   repo_ref  = "v0.7.0"
   #   image_tag = "sha-xxxxxxx"     # từ phần 2 bước 4
   terraform init -backend-config="bucket=flashmart-tfstate-<account id>"
   terraform plan -out lab.plan       # khoảng 60 tài nguyên, không có NAT Gateway hay Load Balancer
   terraform apply lab.plan           # CloudFront mất 5 đến 15 phút
   terraform output
   ```

   Theo dõi cloud-init của từng máy:

   ```bash
   aws ssm start-session --target "$(terraform output -raw staging_instance_id)"
   sudo tail -f /var/log/flashmart-bootstrap.log
   ```

5. **Deploy và rollback (S5-09).** Ở `~/devops4`:

   ```bash
   time deploy/scripts/deploy-staging.sh sha-xxxxxxx     # nghiệm thu: dưới 5 phút
   ```

   - Mở `https://<cloudfront_domain_name>/` và mua một đơn.
   - Gọi thẳng origin phải không vào được: `curl -m 5 http://<staging_public_dns>/` hết giờ (SG chỉ nhận CloudFront).
   - Nghiệm thu S5-07: `curl -sI https://<cloudfront_domain_name>/api/public/products/<id>` hai lần, lần hai có
     `x-cache: Hit from cloudfront`.
   - Rollback: deploy một tag khác (ví dụ của một commit sau), rồi `time deploy/scripts/rollback-staging.sh`.
6. **Monitoring (S5-10, S5-11, S5-14).** Port forwarding Grafana về máy (tương tự cho Prometheus `9090`, Alertmanager
   `9093`):

   ```bash
   aws ssm start-session --target "$(terraform -chdir=deploy/terraform/envs/lab output -raw monitoring_instance_id)" \
     --document-name AWS-StartPortForwardingSession --parameters '{"portNumber":["3001"],"localPortNumber":["3001"]}'
   ```

   - S5-10: dashboard staging có dữ liệu.
   - S5-11: đổi giá một sản phẩm trong admin; metric `flashmart_cdn_stale_seconds` về 0 khi invalidation xong.
   - S5-14 (tuỳ chọn): Grafana đăng nhập bằng GitHub theo [setup/aws.md](setup/aws.md) mục 8, rồi làm mới `.env` của máy
     monitoring theo mục 9.
7. **Alert và backup trên AWS.** Telegram nhận alert từ máy monitoring. Ngày hôm sau, healthchecks.io có ping của
   `backup-postgres`. Nghiệm thu S5-16: khôi phục thử database theo [runbooks/restore.md](runbooks/restore.md), và bỏ
   một lần backup thì Telegram báo.
8. **Lịch tắt máy (S5-12).** Kiểm tra hai máy tự tắt lúc 23:00. Bật lại khi làm việc:
   `aws ec2 start-instances --instance-ids <staging id> <monitoring id>`.
9. **Dựng lại từ đầu (S5-13, S5-15).** Ở `envs/lab`: `time terraform destroy`, rồi `time terraform apply`, rồi deploy
   lại tag đang dùng. Mục tiêu dưới 20 phút; ghi thời gian thật. Sau khi dựng lại, Grafana vẫn xem được log cũ (Loki
   lưu trên S3, S5-15). Chi tiết và lưu ý ở [setup/aws.md](setup/aws.md) mục 11.

Chi phí: khoảng 32 USD mỗi tháng nếu tắt máy lúc 23:00 (chạy 24/7 khoảng 75 USD). Budget gửi e-mail ở 50, 80, 100 %.

## Phần 8. Game day (Sprint 6, mỗi game day nửa buổi)

Mỗi game day có checklist riêng: `docs/gamedays/GD-1.md` đến `GD-5.md` (giả thuyết, lệnh gây sự cố và khôi phục,
alert dự kiến, bảng timeline T0 đến T3). Quy trình chung: [plan.md](plan.md) mục 8.1. Bạn là incident commander.

**Chuẩn bị chung**

- Staging đang chạy ổn định, không có alert nào đang bắn, k6 `baseline` chạy ít nhất 10 phút. Chạy k6 trong Ubuntu
  bằng image đã pin:

  ```bash
  BASE_URL=https://<cloudfront_domain_name> docker compose -f deploy/compose/tools.yaml run --rm k6 run baseline.js
  ```

- Bật chaos trên staging cho buổi diễn tập (D63), tắt lại (`false`) khi xong:

  ```bash
  aws ssm put-parameter --region ap-southeast-1 --name /flashmart/staging/chaos_enabled --type String --value true --overwrite
  deploy/scripts/deploy-staging.sh "$(aws ssm get-parameter --name /flashmart/staging/deployed_tag --query Parameter.Value --output text)"
  ```

- Sau mỗi game day, trong 24 giờ: viết postmortem tiếng Anh `docs/postmortems/YYYY-MM-DD-<tên>.md` từ
  [postmortems/TEMPLATE.md](postmortems/TEMPLATE.md), có MTTD và MTTR (S6-05). Commit qua một PR như mọi thay đổi khác.

| Game day | Gây sự cố | Sau game day |
|---|---|---|
| GD-1 Flash sale quá tải (S6-01) | k6 `flash-sale.js` qua CloudFront | Báo cáo capacity từ `docs/reports/capacity-TEMPLATE.md` với k6 `capacity.js` (S6-08). Merge `fix/gd1-redis-stock-gate` |
| GD-2 Cổng thanh toán chậm (S6-02) | `deploy/scripts/chaos.sh` bật `payment_latency_ms=8000 payment_error_rate=0.3` trên payment-mock qua port forwarding (GD-2.md mục 3) | Merge `fix/gd2-payment-resilience` |
| GD-3 Release bán vượt tồn kho (S6-03) | Image oversell (xem dưới), deploy, chạy k6 flash-sale | Rollback bằng `rollback-staging.sh`. Merge `fix/gd3-stock-check-constraint` (thêm `CHECK (available >= 0)`) |
| GD-4 CDN hiển thị giá cũ (S6-04) | Ở `envs/lab`: `terraform apply -var allow_cdn_invalidation=false`, rồi đổi giá | `terraform apply -var allow_cdn_invalidation=true`, đổi giá lại. Không có branch sửa |
| GD-5 Bùng nổ cardinality (S6-09) | Image cardinality (xem dưới), deploy, chạy k6 | Rollback. Merge `fix/gd5-forbidden-labels` |

**Image game day (GD-3, GD-5).** Workflow `chaos-image.yml` chỉ chạy trên branch `chaos/*`, không bao giờ chạy trên
`main` (PowerShell):

```powershell
git switch main; git pull --ff-only
git switch -c chaos/gd3-oversell
git push -u origin chaos/gd3-oversell
gh workflow run chaos-image.yml --ref chaos/gd3-oversell -f variant=oversell
gh run watch                       # khi xong, ghi tag sha-xxxxxxx-oversell
git switch main
```

GD-5 làm giống vậy với `chaos/gd5-cardinality` và `-f variant=cardinality`. Không bao giờ merge branch `chaos/*`.

**Branch sửa (D44).** Chỉ merge `fix/gdN-*` sau khi đã chạy xong GD-N: merge sớm sẽ xoá điểm yếu cố ý trước buổi diễn
tập. Mỗi branch: `git push -u origin fix/gdN-...`, mở PR, chờ check xanh, Squash and merge. Nếu PR báo xung đột với
`main`, nhờ Kiro rebase. Chạy lại ít nhất một game day sau bản sửa để có số trước và sau (S6-06).

**Việc định kỳ.** Ops review hằng tuần khi staging chạy, từ `docs/reports/ops-review-TEMPLATE.md`, lưu thành
`docs/reports/ops-review-YYYY-WW.md` (S6-10). Tuỳ chọn: game day "mù", nhờ Kiro gây một sự cố bạn không biết trước
(S6-07).

## Phần 9. Portfolio (Sprint 7)

1. **Ảnh chụp:** 7 ảnh theo danh sách ở [README.md](../README.md) mục Screenshots, lưu vào `docs/images/`, thêm vào
   README.
2. **Video demo 3 đến 5 phút** theo [demo-script.md](demo-script.md), đăng (ví dụ YouTube chế độ unlisted), thêm link
   vào README (S7-02).
3. **Báo cáo chi phí** mỗi tháng từ [reports/cost-TEMPLATE.md](reports/cost-TEMPLATE.md), dùng Cost Explorer lọc theo
   tag `Project=flashmart` (S7-03).
4. **CV và phỏng vấn:** điền số thật (MTTD, MTTR, p95 trước và sau GD-1, thời gian dựng lại, chi phí) vào CV bullet ở
   [learning/interview.md](learning/interview.md), luyện 16 câu hỏi (S7-04).
5. **README mục Status:** thay phần "chưa chạy trên AWS" bằng số đo thật.
6. **Dọn AWS (S7-05):** `terraform destroy` trong `envs/lab`, hoặc để chạy theo lịch tắt 23:00. Giữ bootstrap (budget,
   bucket state) tới khi không dùng tài khoản nữa. Kiểm tra Billing không còn tài nguyên tốn tiền ngoài dự kiến.

## Phần 10. Dọn máy

Làm sau khi cả 7 PR đã merge.

1. Gỡ các worktree team còn để lại (PowerShell, ở thư mục gốc repo):

   ```powershell
   git worktree list
   git worktree remove .worktrees/sprint-7
   git worktree remove .worktrees/tester
   git worktree remove .worktrees/writer
   git worktree remove .worktrees/writer2
   git worktree prune
   ```

   Nếu báo "Filename too long": `git config --global core.longpaths true` rồi chạy lại. Sau đó xoá các thư mục rỗng
   còn lại trong `.worktrees\`.
2. `C:\Users\a\.flashmart-dev` (khoảng 6 GB): PostgreSQL, Redis, Mailpit bản portable, các công cụ (Prometheus, Loki,
   k6...), báo cáo của từng agent và ghi chép quyết định. Nhật ký quyết định đã có trong repo
   ([decisions.md](decisions.md)). Khi không cần nữa thì xoá cả thư mục; không có gì được cài vào hệ thống.
3. Docker: khi không chạy FlashMart nữa, xem `docker image ls` và chỉ xoá image `flashmart-*` và
   `ghcr.io/chibao78-code/*`. Không dùng `docker system prune`, vì lệnh này xoá cả image và cache của các dự án khác.

---

## Bảng nghiệm thu: task của bạn ở đâu

| Task | Việc | Phần |
|---|---|---|
| S0-01 | Branch protection, push thẳng bị từ chối | 3.1, 3.2 |
| S0-02 | Label, board, issue | 3.3 |
| S0-04, S0-05, S0-07 | PR đầu tiên dùng template, ADR được merge, CI xanh | 2 |
| S0-09 | Ubuntu WSL, `docker version` trong Ubuntu | 6 |
| S0-10 | Bot Telegram, group, healthchecks.io | 4 |
| S1-11, S1-13 | Job `stack` và `integration` xanh trên GitHub | 2 |
| S4-05, S4-06 | Alert thật tới Telegram; tắt Alertmanager thì healthchecks.io báo | 5.5, 5.6 |
| S5-01 đến S5-16 | AWS | 7 |
| S6-01 đến S6-10 | Game day, postmortem, capacity, ops review | 8 |
| S7-02, S7-03, S7-04, S7-05 | Video, chi phí, CV, dọn AWS | 9 |

Quyết định nghiệp vụ đang dùng mặc định (rate limit, giới hạn giá và tồn kho, không có giỏ hàng...): [plan.md](plan.md)
mục 14.2. Muốn đổi điều nào thì báo Kiro.

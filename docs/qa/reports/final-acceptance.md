# Báo cáo nghiệm thu cuối: quick start của README từ bản clone mới, BUG-010 trên Docker

> Người viết: tester, 22/12/2026. Đợt nghiệm thu cuối: làm theo đúng `README.md` như người lạ, từ một bản clone mới của `feat/sprint-7`; kiểm stack đang chạy; kiểm lại BUG-010. Đợt trước: [wave-4-docker.md](wave-4-docker.md).

## 1. Môi trường

- `git clone --branch feat/sprint-7 <repo> C:\Users\a\.flashmart-dev\fresh-clone` @ `25aaa31` (ngoài repo, đã xoá cuối đợt).
- Windows PowerShell 5.1, Node.js 26.15.1 (`.nvmrc` 26.15.0), Docker Desktop engine 29.10.2, Compose 5.8.1. Engine dùng chung: chỉ thao tác trên project Compose `flashmart`; không đụng `splitly-*`, `k6-soak`, `a4-*`, `k4-tools` hay project khác; không prune, không `down -v`.
- Trước khi chạy: không container `flashmart` nào; 9 volume `flashmart_*` còn từ đợt 4. Đã chạy `down` rồi xoá đúng một volume `flashmart_postgres-data` (mật khẩu của đợt 4 không còn). 8 volume kia giữ nguyên, nên đây chưa phải máy hoàn toàn sạch (xem R2).
- Secret: file env ngoài clone `C:\Users\a\.flashmart-dev\fresh.env`, từ `.env.example`, 4 giá trị ngẫu nhiên bằng đúng lệnh `node -e ...` của README; Telegram và healthchecks là giá trị giả (sau R1). Không in, không commit, đã xoá.
- Công cụ ngoài README: k6 2.4.0 (binary trong `C:\Users\a\.flashmart-dev\tools\`), Playwright 1.66.1 với Chrome cài sẵn (`E2E_BROWSER_CHANNEL=chrome`).

## 2. Thời gian quick start

| Mốc (UTC) | Việc | Đã trôi |
|---|---|---|
| 13:28:35 | bắt đầu `git clone` | 0 |
| | bước 1: `npm.cmd ci` 26 s, tạo file env, `check:compose-env` `0 problem(s)` | |
| 13:30:25 | bước 2: build 5 image và `up --build -d --wait` exit 0 sau 39 s | 1,8 phút |
| 13:32:19 | bước 3 xong: `check:gateway` và k6 smoke | 3,7 phút |
| 13:33:14 | bước 4 xong: profile observability healthy (lần đầu exit 1, R1; thêm giá trị giả rồi chạy lại) | 4,7 phút |

Quick start hết 4,7 phút, kịp lời hứa "about 10 minutes" của README. Lưu ý: build chỉ 39 s vì cache BuildKit của đợt 4 còn trên engine. Đợt này không đo được build lạnh (README nói khoảng 5 phút). Nếu cộng 5 phút build lạnh thì tổng vẫn khoảng 10 phút.

## 3. README: chỗ sai, chưa rõ hoặc thiếu bước

Có 7 chỗ, đánh số R1 đến R7. Không chỗ nào chặn hẳn người lạ, nhưng R1 làm lệnh của bước 4 thoát với lỗi.

| # | Loại | Bước | Lệnh và lỗi thật | Cách vượt qua | Đề xuất |
|---|---|---|---|---|---|
| R1 | Sai | 4 | `docker compose -f deploy/compose/compose.yaml --env-file <env> --profile app --profile observability up --build -d --wait` với `TELEGRAM_*`, `HEALTHCHECKS_PING_URL` rỗng như `.env.example`: `container flashmart-alertmanager-1 is unhealthy`, exit 1. `docker ps`: `flashmart-alertmanager-1 Restarting (1)`; log lặp `set TELEGRAM_BOT_TOKEN in .env`. README viết "Alertmanager starts only when ... are set; without them the alerts are still visible", người đọc hiểu là bỏ trống thì không sao | Đặt giá trị giả cho 3 biến (như đợt 4), chạy lại: exit 0, 20/20 target up | Sửa câu trong README (nói rõ phải có giá trị, giả cũng được, nếu không `--wait` thất bại) hoặc cho Alertmanager một profile riêng |
| R2 | Thiếu | 1, 4 | Volume `flashmart_grafana-data` có từ đợt 4: đăng nhập `admin` với `GRAFANA_ADMIN_PASSWORD` của file env mới, `GET /api/search` trả 401 `Invalid username or password`. Grafana chỉ dùng `GF_SECURITY_ADMIN_PASSWORD` khi tạo database lần đầu; `POSTGRES_PASSWORD` cũng thế với `postgres-data` (lý do phải xoá volume này ở mục 1). Máy sạch không gặp, nhưng ai chạy lại quick start với `.env` mới thì gặp | `docker exec flashmart-grafana-1 sh -c 'grafana cli --homepath /usr/share/grafana admin reset-admin-password "$GF_SECURITY_ADMIN_PASSWORD"'`, sau đó 9 dashboard, 3 datasource `OK` | Thêm một dòng: mật khẩu Postgres và Grafana gắn vào volume lúc tạo; đổi `.env` thì reset hoặc xoá volume đó |
| R3 | Sai trên Windows PowerShell 5.1 | 1, 3 | `npm ci`: `File C:\Program Files\nodejs\npm.ps1 cannot be loaded because running scripts is disabled on this system.` (execution policy mặc định). README gốc ghi `npm`, `deploy/compose/README.md` ghi `npm.cmd` | Dùng `npm.cmd` | Ghi `npm.cmd` như `deploy/compose/README.md`, hoặc nói rõ cần PowerShell 7 hay execution policy `RemoteSigned` |
| R4 | Thiếu yêu cầu | 3, 5 | `k6 run ...` cần k6 2.4.0, nhưng phần Requirements chỉ có Docker Desktop, Node.js 26 và Git. Phương án "the k6 image, see loadtest/README.md" là lệnh khác hẳn (`$env:BASE_URL = 'http://host.docker.internal:8080'; docker compose -f deploy/compose/tools.yaml run --rm k6 run ... smoke.js`) | Dùng binary k6 2.4.0 có sẵn | Thêm k6 vào Requirements, hoặc chép lệnh Docker vào ngay bước 3 |
| R5 | Chưa rõ | 1 | `npm run check:compose-env   # must end with 0 problem(s)` chỉ so `compose.yaml` với `.env.example` và các app (`check-compose-env.ts` dòng 2; output `0 problem(s) between deploy/compose/compose.yaml, .env.example and the apps.`), không đọc `.env`, nên vẫn ra 0 khi 4 secret còn rỗng. Bước 1 cũng không nói chép giá trị vào `.env` thế nào (lệnh `node -e` chỉ in một giá trị, phải chạy 4 lần rồi tự dán) | Tự ghi 4 giá trị vào file env | Nói rõ check này không kiểm `.env`; ghi "chạy 4 lần, dán vào 4 biến" |
| R6 | Thiếu | 5 | `k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/baseline.js` chạy 30 phút (`DURATION` mặc định `30m`, `loadtest/baseline.js:10`); README không nói | `-e DURATION=5m`: 1725/1725 check, `http_req_failed` 0 %, p95 19,47 ms | Ghi thời lượng hoặc thêm `-e DURATION=5m` vào lệnh |
| R7 | Chưa rõ (đọc, chưa chạy) | 4, 6 | `$env:PROMETHEUS_MODE = 'full'` chỉ có trong shell hiện tại, còn `.env.example` để `PROMETHEUS_MODE=dev`. Nếu `up` lại từ shell mới (ví dụ sau bước 6), Prometheus lặng lẽ chạy chế độ `dev` (target trên host) | | Ghi `PROMETHEUS_MODE=full` vào `.env` ở bước 1 |

Ghi nhận khác, không tính là lỗi README: `npm ci` (npm 11) báo bỏ qua install script của `esbuild`, `protobufjs`, `msgpackr-extract` (`npm install-scripts approve`); các check, k6 và Playwright vẫn chạy được.

## 4. Stack đang chạy

| Kiểm tra | Kết quả thật |
|---|---|
| `up --build -d --wait`, profile `app` | exit 0; `migrate` `Exited (0)`, 8 service `healthy` |
| `npm.cmd run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180` | `13 checks, 0 failed.` |
| k6 smoke `k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/smoke.js` | exit 0; `checks_succeeded 100.00% 80 out of 80`; `http_req_failed 0.00% 0 out of 90` |
| Mua bằng trình duyệt: `npm.cmd run test:e2e -w @flashmart/web -- e2e/buy-order.spec.ts` (`E2E_BASE_URL=http://127.0.0.1:8080`, `E2E_MAILPIT_URL=http://127.0.0.1:8025`) | `4 passed (18.4s)`: 3 lần mua thành công (AC-S1-09-01), 1 lần thanh toán thất bại (AC-S1-09-02) |
| Profile observability, `PROMETHEUS_MODE=full` | Sau R1: `--wait` exit 0; `/api/v1/targets` 20/20 `up` |
| Grafana | `/api/health` database `ok`; 9 dashboard; datasource Loki, Prometheus, Tempo `OK` (sau R2) |
| README bước 5, baseline 5 phút | 1725/1725 check, 0/1501 request lỗi, p95 19,47 ms |

### BUG-010 trên Docker Desktop

Đạt. Prometheus up lúc 13:33:14Z, đọc lúc 13:44:14Z (11 phút):

- Cờ node-exporter trong `compose.yaml`: `--collector.filesystem.mount-points-exclude=^/(sys|proc|dev|host|etc|mnt/host|run/desktop)($$|/)`, `fs-types-exclude` có `9p`, `drvfs`, `rootfs`.
- `count by (fstype) (node_filesystem_avail_bytes)`: `ext4=10` (đợt 4: `ext4=14 9p=5 tmpfs=27 rootfs=1`). `node_filesystem_avail_bytes{fstype=~"9p|drvfs"}`: 0 series. `count_over_time` trong 1 giờ còn 5 series cũ của đợt 4 (cùng volume Prometheus); bộ lọc của rule loại chúng.
- Selector của `HostDiskWillFillSoon`: 10 series ext4 của VM, không series nào dưới `/mnt/host` hay `/run/desktop`; `predict_linear(...) < 0`: 0 series. Recording rule `instance_mountpoint:node_filesystem_avail_bytes:ratio`: 10 series (đợt 4: 20).
- `ALERTS{alertname="HostDiskWillFillSoon"}`: 0 (không pending, không firing); rule `health=ok`, `state=inactive`. Rule có `for: 15m`, nên sau 10 phút chỉ có thể thấy pending; kết luận dựa chủ yếu vào việc selector không còn series nào của ổ Windows.
- Còn lại, không ghi bug vì chưa thấy bắn: rule vẫn tính theo mountpoint, và đĩa dữ liệu Docker `/dev/sdd` hiện ở 3 mountpoint (`/mnt/docker-desktop-disk`, `/parent-distro/mnt/docker-desktop-disk`, `/var/lib`). Nếu đĩa này đầy dần, sẽ có 3 alert cho một đĩa. TL quyết có gộp theo `device` không.

Các alert khác đang firing lúc 13:44:14Z: `Watchdog` (đúng thiết kế), `AlertmanagerNotificationsFailing` (token Telegram giả) và `ContainerMemoryNearLimit` cho `flashmart-cadvisor-1` (firing từ 13:37:32Z, giá trị 0,926; `docker stats` 235,1 MiB / 256 MiB). Đợt 4 không thấy alert cAdvisor này. Mới gặp 1 lần nên chưa ghi bug; nên xem lại giới hạn `memory: 256M` của cAdvisor.

## 5. Dọn dẹp

- `docker compose ... --profile app --profile observability down` (không `-v`): 0 container `flashmart`, 9 volume `flashmart_*` giữ nguyên (`postgres-data` là volume mới của đợt này).
- Đã xoá file env `fresh.env`, hai file ghi mốc giờ tạm và thư mục `fresh-clone`. Không đụng container, volume, network hay image nào của project khác. Không sửa mã nguồn ứng dụng.

## 6. Kết luận

| Hạng mục | Kết luận |
|---|---|
| Quick start theo README | Đạt: 4,7 phút với cache build, có 7 chỗ cần sửa trong README (R1 đến R7). R1 làm lệnh bước 4 thoát 1 nếu không có giá trị Telegram |
| `check:gateway`, k6 smoke, mua bằng trình duyệt | Đạt |
| Profile observability, 20/20 target up | Đạt (sau R1) |
| BUG-010 | Đạt, đã chuyển sang Đã kiểm. Còn một ghi nhận: nhiều mountpoint cho một đĩa VM |

# Môi trường local (S0-09)

Hướng dẫn chuẩn bị máy Windows để làm dự án. Phiên bản đã chốt: [docs/versions.md](../versions.md).

## 1. Trạng thái máy (kiểm tra 17/12/2026)

| Thành phần | Trạng thái | Lệnh kiểm tra |
|---|---|---|
| Docker Desktop (Engine 29.10.2, Compose v5.8.1) | Có | `docker version`, `docker compose version` |
| Node.js 26.15.0, npm 11.21.3 | Có | `node --version`, `npm.cmd --version` |
| WSL 3.0.5 | Có | `wsl --version` |
| Ubuntu 24.04.5 LTS trên WSL | Đã cài và đặt làm distro mặc định; **chưa tạo user Linux** | `wsl -l -v` |
| `docker` trong Ubuntu (WSL integration) | **Chưa bật** | `wsl -d Ubuntu-24.04 -- docker version` |
| Execution policy của PowerShell | **Đang chặn `npm`**: mọi scope là `Undefined`, mức hiệu lực là `Restricted` | `Get-ExecutionPolicy -List` |
| GitHub CLI 2.106.1 | Có, **chưa đăng nhập** | `gh auth status` |

Những gì Kiro đã chạy:

```powershell
wsl --install -d Ubuntu-24.04 --no-launch   # tải và cài distro, chưa mở lần đầu
wsl --set-default Ubuntu-24.04             # trước đó distro mặc định là docker-desktop (distro nội bộ của Docker)
```

Hoàn tác nếu cần: `wsl --set-default docker-desktop`. Gỡ hẳn Ubuntu thì bạn tự chạy `wsl --unregister Ubuntu-24.04` (xoá toàn bộ dữ liệu trong distro).

## 2. Tạo user Linux trong Ubuntu (bạn làm, một lần)

1. Mở PowerShell, chạy `wsl -d Ubuntu-24.04`.
2. Nhập username và password cho Linux. Password này dùng cho `sudo`, không ghi vào repo hay chat.
3. Cập nhật gói: `sudo apt update && sudo apt upgrade -y`.

## 3. Bật Docker trong Ubuntu (bạn làm, một lần)

Theo [tài liệu Docker Desktop](https://docs.docker.com/desktop/features/wsl/), integration được bật cho distro mặc định, và phải bấm **Apply** trong Settings:

1. Docker Desktop → **Settings** → **Resources** → **WSL integration**.
2. Bật **Enable integration with my default WSL distro** và bật **Ubuntu-24.04**.
3. Bấm **Apply**. Nếu Docker Desktop hỏi khởi động lại, các container đang chạy (kể cả của project khác) sẽ dừng rồi chạy lại theo `restart` policy của chúng, nên chọn lúc không có việc đang chạy.

Kiểm tra (acceptance criteria của S0-09), phải in ra cả phần `Client` và `Server`:

```powershell
wsl -d Ubuntu-24.04 -- docker version
```

Trước khi bật integration, lệnh trên vẫn thoát với mã 0 nhưng chỉ có phần `Client` (của `docker.exe` trên Windows, gọi qua một script của Docker Desktop) kèm dòng "The command 'docker' could not be found in this WSL 2 distro. We recommend to activate the WSL integration in Docker Desktop settings." Vì vậy phải nhìn thấy phần `Server`, không chỉ xem mã thoát.

Nếu báo `permission denied` khi nối tới `/var/run/docker.sock`, chạy trong Ubuntu: `sudo usermod -aG docker $USER`, rồi `wsl --shutdown` và mở lại Ubuntu.

## 4. PowerShell chặn `npm`

PowerShell gọi `npm.ps1` và báo "running scripts is disabled on this system". Chọn một trong ba cách:

| Cách | Lệnh | Ghi chú |
|---|---|---|
| Cho phép script cục bộ cho user hiện tại (khuyến nghị) | `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` | Không cần quyền admin. Script tải từ Internet vẫn phải có chữ ký. Hoàn tác: `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy Undefined` |
| Không đổi cấu hình | Gọi `npm.cmd`, `npx.cmd` thay cho `npm`, `npx` | Tài liệu và CI của repo đều chạy được theo cách này |
| Dùng Ubuntu | Chạy lệnh trong `wsl -d Ubuntu-24.04` | Cần cài Node.js 26.15.0 trong Ubuntu (ví dụ qua `nvm`) |

Kiro không tự đổi execution policy vì đó là thay đổi cấu hình hệ thống: bạn tự chạy lệnh ở dòng đầu nếu đồng ý.

## 5. GitHub CLI

```powershell
gh auth login --scopes project,workflow   # GitHub.com, HTTPS, đăng nhập bằng trình duyệt
gh auth status                            # phải thấy 'project' và 'workflow' trong Token scopes
```

- `project`: tạo GitHub Project và thêm issue vào board (S0-02).
- `workflow`: đẩy được file trong `.github/workflows/`. Git trên máy này dùng Git Credential Manager, nên lần `git push` đầu tiên có thể mở trình duyệt để đăng nhập thêm một lần.

## 6. Lưu ý về cổng

Mọi cổng của FlashMart chỉ bind `127.0.0.1` (architecture.md mục 3.4). Lúc kiểm tra, cổng `8080` (Caddy của FlashMart từ S1-10) đang bị một container khác dùng (`splitly-gateway-1`, bind `0.0.0.0:8080`). Tới S1-10 cần dừng container đó khi chạy FlashMart, hoặc đổi cổng.

## 7. Kiểm tra nhanh cả máy

```powershell
docker version --format '{{.Server.Version}}'
wsl -l -v
wsl -d Ubuntu-24.04 -- docker version
Get-ExecutionPolicy -List
gh auth status
npm.cmd ci; npm.cmd run lint; npm.cmd run typecheck; npm.cmd test
npm.cmd run infra:up; npm.cmd run infra:ps
```

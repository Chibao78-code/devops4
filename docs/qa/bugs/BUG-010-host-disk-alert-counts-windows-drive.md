# BUG-010: alerting: HostDiskWillFillSoon trên Docker Desktop bắn 5 lần cho ổ C: của Windows (mount 9p)

| Trường | Giá trị |
|---|---|
| Trạng thái | Đã kiểm (22/12/2026, nghiệm thu cuối trên Docker Desktop, `feat/sprint-7` @ `25aaa31`: 0 series `9p`/`drvfs`, 0 `HostDiskWillFillSoon` sau 11 phút; `final-acceptance.md` mục 4). Sửa ở D67, commit `62b4867` |
| Severity | S4: chỉ ở local (Docker Desktop); staging và monitoring host là EC2, không có mount 9p. Alert nhân 5 và đo một ổ đĩa mà README nói không đo |
| Priority đề xuất | P3 (TL chốt) |
| Task, AC | S2-02 (node_exporter), S4 (alert hạ tầng), `deploy/compose/README.md` bảng observability: node-exporter "Measures Docker Desktop's Linux VM, not Windows" |
| Test case phát hiện | Đợt 4, bước 2 và 5 (`docs/qa/reports/wave-4-docker.md` mục 3 và 7) |
| Test tái hiện tự động | Không có: cần node_exporter chạy trong Docker Desktop; có thể thêm một case promtool với series `fstype="9p"` nếu chọn cách sửa lọc theo `fstype` |
| Người báo, ngày | tester, 22/12/2026 |

## Tóm tắt

Trên Docker Desktop (WSL 2), node_exporter thấy ổ C: của Windows qua 5 mount `9p`: `/mnt/host/c`, `/parent-distro/mnt/host/c`, `/run/desktop/mnt/host/c` (device `C:\`) và `/usr/lib/wsl/drivers`, `/parent-distro/usr/lib/wsl/drivers` (device `drivers`, cùng ổ C:). Bộ lọc `fstype!~"tmpfs|ramfs|squashfs|overlay|nsfs|fuse.*"` của `HostDiskWillFillSoon` và của recording rule `instance_mountpoint:node_filesystem_avail_bytes:ratio` không loại `9p`, nên alert đo ổ của Windows (không phải đĩa của VM như README nói) và bắn 5 alert cho cùng một ổ. Các đĩa ext4 của VM (14 series) không bắn.

## Môi trường

- Branch và commit: `qa/sprint-1` @ `2d108fa` (gộp `feat/sprint-7`)
- Chạy ở: Docker Desktop, engine 29.10.2, `docker compose -f deploy/compose/compose.yaml --env-file <file> --profile app --profile observability up -d --wait`, `PROMETHEUS_MODE=full`
- Công cụ: `prom/node-exporter:v1.13.1`, `prom/prometheus:v3.17.0`
- Khác mặc định: không. Ổ C: của máy còn khoảng 8 GB trống và giảm khoảng 2,3 GB trong 45 phút (build image), nên `predict_linear` âm

## Điều kiện trước

Stack chạy trên Docker Desktop for Windows, ổ C: đang giảm dung lượng trống (ví dụ trong lúc build image).

## Bước tái hiện

1. Chạy stack như trên, đợi 15 phút (`for: 15m`).
2. Trong Prometheus `http://127.0.0.1:9090`:
   - `count by (fstype) (node_filesystem_avail_bytes)`
   - `node_filesystem_avail_bytes{fstype="9p"}`
   - `ALERTS{alertname="HostDiskWillFillSoon"}`

## Kết quả mong đợi

node_exporter đo đĩa của Linux VM, không đo ổ Windows (`deploy/compose/README.md`, bảng của profile observability); một ổ đĩa thật cho nhiều nhất một alert `HostDiskWillFillSoon`.

## Kết quả thực tế

- `count by (fstype)`: `ext4=14 9p=5 tmpfs=27 rootfs=1`.
- 5 series `fstype="9p"`, cả 5 đều `availGB=8.0` (cùng một ổ C:).
- `HostDiskWillFillSoon` `firing` cho đúng 5 mountpoint 9p trên, `activeAt=2026-12-22T12:17:54Z`, vẫn firing hơn 35 phút sau; không mountpoint ext4 nào bắn.
- Dashboard Infrastructure (recording rule `instance_mountpoint:node_filesystem_avail_bytes:ratio`, 20 series) cũng hiện ổ C: 5 lần.

## Tỉ lệ tái hiện

Liên tục: 5/5 mount 9p bắn ở mọi lần đánh giá rule từ 12:17:54 tới lúc ghi (khoảng 35 phút); 0/14 mount ext4.

## Bằng chứng

```
/mnt/host/c device=C:\ availGB=8.0
/parent-distro/mnt/host/c device=C:\ availGB=8.0
/run/desktop/mnt/host/c device=C:\ availGB=8.0
/parent-distro/usr/lib/wsl/drivers device=drivers availGB=8.0
/usr/lib/wsl/drivers device=drivers availGB=8.0
HostDiskWillFillSoon: 5 alert firing, activeAt 2026-12-22T12:17:54Z
```

## Nguyên nhân nghi ngờ và cách sửa đề xuất

`observability/prometheus/rules/infrastructure.alerts.yml:21` và recording rule `instance_mountpoint:node_filesystem_avail_bytes:ratio`: bộ lọc `fstype` không loại `9p` (mount ổ Windows của WSL 2). Hướng sửa (dev quyết định): thêm `9p` vào bộ lọc của cả alert và recording rule (hoặc `--collector.filesystem.fs-types-exclude` của node-exporter trong `compose.yaml`), kèm một case promtool; hoặc nếu muốn giữ cảnh báo ổ C: vì file VHDX của Docker Desktop nằm ở đó, gộp theo `device` để chỉ còn một alert và sửa câu trong README.

## Kiểm lại (22/12/2026, nghiệm thu cuối)

Bản clone mới của `feat/sprint-7` @ `25aaa31`, stack `--profile app --profile observability`, `PROMETHEUS_MODE=full`, Prometheus up lúc 13:33:14Z, đọc lúc 13:44:14Z (11 phút):

- `count by (fstype) (node_filesystem_avail_bytes)`: `ext4=10` (đợt 4: `ext4=14 9p=5 tmpfs=27 rootfs=1`).
- `node_filesystem_avail_bytes{fstype=~"9p|drvfs"}`: 0 series. `count_over_time(...[1h])` còn 5 series cũ của đợt 4 trong cùng volume Prometheus, trước khi node-exporter mới chạy; bộ lọc của rule loại chúng.
- Selector của `HostDiskWillFillSoon`: 10 series ext4 của VM, không series nào dưới `/mnt/host` hay `/run/desktop`; `predict_linear(...) < 0`: 0 series. Recording rule `instance_mountpoint:node_filesystem_avail_bytes:ratio`: 10 series (đợt 4: 20).
- `ALERTS`: `Watchdog`, `AlertmanagerNotificationsFailing` (token Telegram giả), `ContainerMemoryNearLimit` (cAdvisor); 0 `HostDiskWillFillSoon` (không pending, không firing); rule `health=ok`, `state=inactive`.

Kết luận: đạt cho ổ Windows. Còn lại, không ghi bug vì chưa thấy bắn: rule vẫn tính theo mountpoint, mà một đĩa ext4 của VM có nhiều mountpoint (`/dev/sdd` ở 3: `/mnt/docker-desktop-disk`, `/parent-distro/mnt/docker-desktop-disk`, `/var/lib`; `/dev/sde` ở 6). Nếu đĩa dữ liệu Docker đầy dần thì vẫn có 3 alert cho một đĩa; TL quyết có gộp theo `device` không.

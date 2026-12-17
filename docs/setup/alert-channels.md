# Kênh nhận alert: Telegram và healthchecks.io (S0-10)

Alertmanager gửi alert vào một group Telegram (S4-05). Watchdog gửi heartbeat tới healthchecks.io; mất heartbeat thì healthchecks.io báo Telegram (S4-06). Bước này chỉ tạo tài khoản và lấy thông tin kết nối.

Mọi giá trị dưới đây là secret hoặc gần như secret: chỉ ghi vào `.env` (đã nằm trong `.gitignore`). Không commit, không dán vào chat, issue hay ảnh chụp. Trên AWS, các giá trị này nằm trong SSM Parameter Store (architecture.md mục 9.5).

## 1. Tạo bot bằng BotFather

1. Trong Telegram, mở [@BotFather](https://t.me/BotFather), gửi `/newbot`.
2. Đặt tên hiển thị (ví dụ `FlashMart Alerts`) và username kết thúc bằng `bot`.
3. BotFather trả về token dạng `<số>:<chuỗi>`. Ghi vào `.env`:

```
TELEGRAM_BOT_TOKEN=<token>
```

Lộ token thì gửi `/revoke` cho BotFather, chọn bot để thu hồi token cũ và lấy token mới.

## 2. Tạo group nhận alert

1. Tạo group mới, ví dụ `FlashMart Alerts`, rồi thêm bot vào group.
2. Trong group, gửi `/start@<username của bot>`. Bot trong group mặc định chạy ở privacy mode và chỉ nhận lệnh gọi đích danh nó ([Telegram: Privacy Mode](https://core.telegram.org/bots/features#privacy-mode)); thông báo "bot được thêm vào group" cũng tới được bot.

Group riêng cho xử lý sự cố (`docs/incident-policy.md`, S4-12) tạo sau, cùng cách.

## 3. Lấy chat ID của group

```powershell
npm.cmd run check:alerting -- --find-chat
```

Lệnh in ra các chat mà bot đã thấy (id, loại, tên). Chat ID của group là số âm; group được nâng cấp thành supergroup có ID bắt đầu bằng `-100`. Ghi vào `.env`:

```
TELEGRAM_CHAT_ID=<số âm>
```

## 4. Tạo tài khoản healthchecks.io

1. Đăng ký tại [healthchecks.io](https://healthchecks.io), tạo project `FlashMart`.
2. Tạo một check tên `alertmanager-watchdog`. Chu kỳ và thời gian ân hạn chỉnh ở S4-06.
3. Copy **Ping URL** của check (dạng `https://hc-ping.com/<uuid>`) vào `.env`:

```
HEALTHCHECKS_PING_URL=<ping url>
```

Check mới ở trạng thái "new" cho tới lần ping đầu tiên. Đừng gửi ping thử bằng trình duyệt trước S4-06: sau lần ping đầu, thiếu ping tiếp theo là healthchecks.io báo down. Lệnh kiểm tra ở mục 5 dùng tín hiệu `log`, chỉ ghi một sự kiện mà không đổi trạng thái check ([healthchecks.io HTTP API](https://healthchecks.io/docs/http_api/)).

## 5. Kiểm tra (acceptance criteria của S0-10)

```powershell
npm.cmd run check:alerting                  # kiểm tra định dạng, Telegram getMe và getChat, healthchecks.io log
npm.cmd run check:alerting -- --send-test   # gửi thêm một tin nhắn thử vào group
```

Kết quả mong đợi: dòng `.env is ignored by git: yes` và `Alert channels OK.`. Lệnh không in giá trị token, chat ID hay URL, chỉ in độ dài.

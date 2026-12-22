# Chính sách xử lý sự cố (S4-12)

> Dùng từ Sprint 6 (game day) và mọi sự cố thật trên staging. Alert và kênh: `observability/alertmanager/alertmanager.yml`, `docs/setup/alert-channels.md`. Runbook từng alert: `docs/runbooks/<TênAlert>.md`. Mẫu postmortem: `docs/plan.md` mục 8.3.

## 1. Mức độ sự cố

| Mức | Khi nào | Ví dụ | Phản hồi | Thông báo khách |
|---|---|---|---|---|
| **SEV1** | Người mua không xem hàng hoặc không đặt, trả tiền được; hoặc sai dữ liệu tiền, hàng | ServiceDown của api, PostgresDown, CheckoutErrorBudgetBurnFast, InventoryOversold, SyntheticCheckoutFailing | Nhận trong 15 phút, bất kể giờ nào; làm tới khi ổn định | Có, trong 30 phút |
| **SEV2** | Một phần người mua bị ảnh hưởng, hoặc mất khả năng quan sát | PaymentProviderDegraded, CheckoutLatencyHigh kéo dài, ProbeFailed của một URL, mất heartbeat Watchdog, AlertmanagerNotificationsFailing | Nhận trong 30 phút trong giờ làm việc, 1 giờ ngoài giờ | Khi kéo dài quá 1 giờ |
| **SEV3** | Chưa ảnh hưởng người mua, có nguy cơ | Alert warning: QueueBacklog, HostDiskWillFillSoon, LogPipelineErrors, burn-rate chậm | Trong ngày làm việc | Không |

- Alert `critical` mặc định mở **SEV1** nếu người mua bị ảnh hưởng, nếu không thì **SEV2**. Alert `warning` là **SEV3**, trừ khi incident commander nâng mức.
- Không chắc thì chọn mức cao hơn; hạ mức sau dễ hơn.
- Game day cũng mở sự cố theo đúng quy trình này, ghi `[GAME DAY]` ở đầu tin nhắn.

## 2. Vai trò

| Vai trò | Ai (bản 1) | Việc |
|---|---|---|
| **Incident commander (IC)** | Product owner (bạn), hoặc người nhận alert đầu tiên cho tới khi bàn giao | Quyết định mức độ, giao việc, quyết định rollback, tuyên bố kết thúc. Không tự sửa code khi đang làm IC |
| **Ops** | Developer trực (agent hoặc người) của service liên quan | Chẩn đoán theo runbook, khắc phục, báo kết quả từng bước cho IC |
| **Comms** | Người thứ ba nếu có; nếu không thì IC kiêm | Gửi thông báo nội bộ và cho khách theo mẫu mục 5, cập nhật theo lịch |
| **Scribe** | Ops hoặc Comms | Ghi timeline (giờ Việt Nam) trong thread sự cố, làm đầu vào cho postmortem |

Trong lab một người có thể kiêm nhiều vai, nhưng phải nói rõ trong kênh "tôi là IC", "tôi làm ops".

## 3. Quy trình

1. **Nhận (acknowledge):** người thấy alert trả lời trong group alert "nhận <TênAlert>", rồi tạo silence trong Alertmanager nếu cần để tránh lặp lại (ghi lý do và thời hạn, tối đa 4 giờ).
2. **Mở sự cố:** tạo thread trong group Telegram sự cố (mục 4) theo mẫu 5.1, ghi mức SEV, IC.
3. **Chẩn đoán và khắc phục:** mở runbook của alert, đi từ dashboard tới log; ưu tiên **giảm ảnh hưởng trước** (rollback, tắt chaos, chuyển hướng) rồi mới tìm nguyên nhân gốc.
4. **Cập nhật:** SEV1 mỗi 30 phút, SEV2 mỗi giờ, kể cả khi chưa có gì mới.
5. **Kết thúc:** khi alert đã resolved và dashboard ổn định 15 phút (SLI về trên mục tiêu, burn rate 5 phút dưới 1). IC gửi tin kết thúc (mẫu 5.2).
6. **Postmortem:** trong 24 giờ cho SEV1 và SEV2, tại `docs/postmortems/YYYY-MM-DD-<tên>.md` theo plan mục 8.3; không đổ lỗi cá nhân. Action item vào backlog; thêm link postmortem vào mục "History" của runbook liên quan.

## 4. Kênh và leo thang

- **Group alert** (`FlashMart Alerts`): chỉ Alertmanager và healthchecks.io gửi vào. Không thảo luận ở đây.
- **Group sự cố** (`FlashMart Incidents`): tạo như group alert (`docs/setup/alert-channels.md` mục 2), thêm mọi người có vai trò ở mục 2. Mỗi sự cố một tin gốc, mọi trao đổi trả lời vào tin đó.
- **Leo thang khi không ai nhận:** alert `critical` không có ai nhận trong **15 phút** (không có tin "nhận" trong group alert, Alertmanager vẫn firing):
  1. phút 15: người trực phụ (hoặc developer của service) leo thang **trong chính group sự cố Telegram** (`FlashMart Incidents`): trả lời vào tin gốc của sự cố và @mention owner (product owner / CTO) (TL quyết định D52; owner tạo username Telegram và bật thông báo cho group này, task U-08). Không có kênh leo thang thứ hai;
  2. phút 30: product owner tự làm IC và chọn rollback về bản trước nếu sự cố bắt đầu sau một deploy;
  3. Alertmanager nhắc lại mỗi 1 giờ (critical), 4 giờ (warning) cho tới khi resolved. Route critical có `group_interval: 1m` (D52), nên tin RESOLVED tới group alert trong khoảng 1 phút sau khi sự cố hết (trước đây tới 5 phút).
- **Mất kênh cảnh báo:** khi healthchecks.io báo heartbeat Watchdog mất hoặc `AlertmanagerNotificationsFailing`, coi là SEV2: trong thời gian đó không alert nào tới được ai, nên kiểm tra dashboard bằng tay mỗi 30 phút cho tới khi sửa xong.

## 5. Mẫu thông báo

### 5.1 Nội bộ: mở sự cố

```text
🚨 [SEV1] <tóm tắt một dòng> — MỞ
Bắt đầu: <HH:MM> (giờ VN)   IC: <tên>   Ops: <tên>   Comms: <tên>
Alert: <TênAlert> (<link runbook>)
Ảnh hưởng: <ai bị ảnh hưởng, việc gì không làm được, ước lượng số đơn>
Đang làm: <bước hiện tại>
Cập nhật tiếp: <HH:MM>
```

### 5.2 Nội bộ: cập nhật và kết thúc

```text
🔄 [SEV1] <tóm tắt> — CẬP NHẬT <HH:MM>
Đã biết: <nguyên nhân nghi ngờ hoặc đã xác nhận>
Đã làm: <rollback / tắt chaos / ...>
Trạng thái: <đang khắc phục | đang theo dõi>
Cập nhật tiếp: <HH:MM>

✅ [SEV1] <tóm tắt> — KẾT THÚC <HH:MM>
Thời gian ảnh hưởng: <HH:MM> tới <HH:MM> (<n> phút). MTTD <n> phút, MTTR <n> phút
Nguyên nhân: <một câu>
Postmortem: <người viết>, hạn <ngày>
```

### 5.3 Cho khách hàng (banner trên web hoặc trang trạng thái)

Đang có sự cố:

```text
FlashMart đang gặp sự cố khiến [việc đặt hàng / thanh toán / xem sản phẩm] bị gián đoạn từ [HH:MM].
Chúng tôi đang khắc phục và sẽ cập nhật trước [HH:MM]. Đơn hàng đã thanh toán của bạn vẫn được giữ nguyên.
Xin lỗi vì sự bất tiện này.
```

Đã khắc phục:

```text
Sự cố từ [HH:MM] đến [HH:MM] đã được khắc phục, FlashMart hoạt động bình thường trở lại.
Nếu bạn đã bị trừ tiền mà chưa thấy đơn hàng, vui lòng liên hệ hỗ trợ kèm mã yêu cầu hiển thị trên trang lỗi.
Cảm ơn bạn đã kiên nhẫn.
```

Không công bố nguyên nhân kỹ thuật chưa được xác nhận, không hứa thời gian khắc phục cụ thể khi chưa biết nguyên nhân.

## 6. Sau mỗi game day

Game day (plan mục 8.1) đi đúng quy trình trên, cộng thêm: ghi T0 (gây sự cố), T1 (alert tới Telegram), T2 (khắc phục), T3 (ổn định) để tính MTTD và MTTR, và so với giả thuyết của game day.

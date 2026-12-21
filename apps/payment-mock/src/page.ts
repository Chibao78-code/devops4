// HTML pages under /pay/<session id> (spec section 3.4): plain HTML, no JavaScript, no cookie.
// Every dynamic value is HTML-escaped (BR-P09). The text is Vietnamese (TL decision D6).
import type { Session } from './sessions.ts';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

export function formatVnd(amount: number): string {
  return `${new Intl.NumberFormat('vi-VN').format(amount)} ₫`;
}

const DEADLINE_FORMAT = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hourCycle: 'h23',
});

/** A time in Vietnam, e.g. `16:45:00 05/01/2027` for 2027-01-05T09:45:00Z. */
export function formatVietnamTime(epochMs: number): string {
  return DEADLINE_FORMAT.format(epochMs);
}

export const SIMULATION_NOTICE = 'FlashMart Pay (giả lập, không trừ tiền thật)';

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 28rem; margin: 3rem auto; padding: 0 1rem; }
.amount { font-size: 2rem; font-weight: 600; }
button { font-size: 1rem; padding: .6rem 1.2rem; margin: 0 .5rem .5rem 0; }
.muted { color: #666; font-size: .9rem; }
</style>
</head>
<body>
<p class="muted">${escapeHtml(SIMULATION_NOTICE)}</p>
${body}
</body>
</html>
`;
}

export function paymentPage(session: Session): string {
  return layout(
    'FlashMart Pay',
    `<h1>FlashMart Pay</h1>
<p>Mã đơn: <code>${escapeHtml(session.orderId)}</code></p>
<p class="amount">${escapeHtml(formatVnd(session.amountVnd))}</p>
<p>Hạn thanh toán: ${escapeHtml(formatVietnamTime(session.expiresAt))} (giờ Việt Nam)</p>
<form method="post" action="/pay/${encodeURIComponent(session.id)}">
<button type="submit" name="status" value="succeeded">Thanh toán thành công</button>
<button type="submit" name="status" value="failed">Thanh toán thất bại</button>
</form>`,
  );
}

/** Error pages: 404, 409, 410 and 400 (spec section 3.4). */
export type ErrorPageKind = 'not_found' | 'already_completed' | 'expired' | 'invalid_request';

function errorText(kind: ErrorPageKind, session: Session | undefined): [string, string] {
  switch (kind) {
    case 'not_found':
      return ['Không tìm thấy phiên thanh toán', 'Đường dẫn thanh toán không đúng hoặc đã quá cũ.'];
    case 'already_completed':
      return [
        'Phiên thanh toán đã hoàn tất',
        session?.status === 'succeeded'
          ? 'Kết quả: thanh toán thành công.'
          : 'Kết quả: thanh toán thất bại.',
      ];
    case 'expired':
      return ['Phiên thanh toán đã hết hạn', 'Đơn hàng không còn chờ thanh toán.'];
    case 'invalid_request':
      return [
        'Yêu cầu không hợp lệ',
        'Hãy chọn "Thanh toán thành công" hoặc "Thanh toán thất bại".',
      ];
  }
}

/** Shows the request id so the buyer can report it (architecture.md section 7.4). */
export function errorPage(
  kind: ErrorPageKind,
  requestId: string,
  session: Session | undefined,
): string {
  const [title, detail] = errorText(kind, session);
  const order =
    session === undefined
      ? ''
      : `<p>Mã đơn: <code>${escapeHtml(session.orderId)}</code></p>
<p><a href="${escapeHtml(session.returnUrl)}">Quay lại đơn hàng</a></p>
`;
  return layout(
    title,
    `<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(detail)}</p>
${order}<p class="muted">Mã yêu cầu (x-request-id): <code>${escapeHtml(requestId)}</code></p>`,
  );
}

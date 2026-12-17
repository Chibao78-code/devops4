// The payment page shown at /pay/<session id>. Every value is HTML-escaped.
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

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 28rem; margin: 3rem auto; padding: 0 1rem; }
.amount { font-size: 2rem; font-weight: 600; }
button { font-size: 1rem; padding: .6rem 1.2rem; margin-right: .5rem; }
.muted { color: #666; font-size: .9rem; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

export function paymentPage(session: Session): string {
  return layout(
    'FlashMart Pay',
    `<h1>FlashMart Pay</h1>
<p class="muted">Simulated payment gateway. No real money moves.</p>
<p>Order <code>${escapeHtml(session.orderId)}</code></p>
<p class="amount">${escapeHtml(formatVnd(session.amountVnd))}</p>
<form method="post" action="/pay/${encodeURIComponent(session.id)}">
<button type="submit" name="outcome" value="success">Pay</button>
<button type="submit" name="outcome" value="failure">Decline</button>
</form>`,
  );
}

export function resultPage(session: Session): string {
  const outcome = session.status === 'succeeded' ? 'Payment succeeded' : 'Payment declined';
  return layout(
    outcome,
    `<h1>${escapeHtml(outcome)}</h1>
<p>Order <code>${escapeHtml(session.orderId)}</code></p>
<p><a href="${escapeHtml(session.returnUrl)}">Back to the order</a></p>`,
  );
}

export function notFoundPage(): string {
  return layout('Session not found', '<h1>Payment session not found or expired</h1>');
}

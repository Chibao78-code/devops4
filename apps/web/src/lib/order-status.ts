// Order page texts and polling rules (docs/specs/S1-09-web.md BR-W41 to BR-W43, A-04).

/** Poll every 2 s, at most 60 times: 2 minutes, the threshold of the payment confirmation SLO. */
export const POLL_INTERVAL_MS = 2_000;
export const MAX_POLLS = 60;

export interface StatusView {
  title: string;
  detail: string | null;
  /** Only an order waiting for payment is polled. */
  poll: boolean;
  /** Offer a link back to the product. */
  productLink: boolean;
}

export function statusView(status: string): StatusView {
  switch (status) {
    case 'pending_payment':
      return {
        title: 'Đang chờ thanh toán',
        detail: 'Nếu bạn vừa thanh toán, trang sẽ tự cập nhật sau vài giây.',
        poll: true,
        productLink: false,
      };
    case 'paid':
      return {
        title: 'Đã thanh toán',
        detail: 'Email xác nhận được gửi tới hộp thư giả lập',
        poll: false,
        productLink: false,
      };
    case 'expired':
      return {
        title: 'Đơn đã hết hạn',
        detail: 'Quá 15 phút chưa thanh toán nên đơn đã huỷ và hàng đã được trả lại.',
        poll: false,
        productLink: true,
      };
    case 'payment_failed':
      return {
        title: 'Thanh toán thất bại',
        detail: 'Đơn đã huỷ và hàng đã được trả lại. Bạn có thể đặt đơn mới.',
        poll: false,
        productLink: true,
      };
    default:
      return { title: `Trạng thái: ${status}`, detail: null, poll: false, productLink: false };
  }
}

export const ORDER_MESSAGES = {
  notFound: 'Không tìm thấy đơn hàng',
  loadFailed: 'Chưa tải được đơn hàng.',
  stillWaiting: 'Chưa nhận được xác nhận thanh toán',
} as const;

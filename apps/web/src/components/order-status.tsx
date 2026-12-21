'use client';

// Order status page (docs/specs/S1-09-web.md BR-W40 to BR-W44, section 4.2): load the order, then poll
// it every 2 s while it waits for payment, at most 60 times, paused while the tab is hidden.
import { use, useCallback, useEffect, useState } from 'react';
import { browser } from 'react-dom';
import { callApi, type ApiResult } from '../lib/api-client.ts';
import { parseOrder, type Order } from '../lib/api-types.ts';
import { formatVietnamTime, formatVnd } from '../lib/format.ts';
import { isUuid } from '../lib/ids.ts';
import { productHref } from '../lib/links.ts';
import { MAX_POLLS, ORDER_MESSAGES, POLL_INTERVAL_MS, statusView } from '../lib/order-status.ts';
import { ErrorNotice } from './error-notice.tsx';

type Phase =
  | { kind: 'loading' }
  | { kind: 'not_found' }
  | { kind: 'failed'; requestId: string }
  | { kind: 'shown'; order: Order };

type Fetched =
  { kind: 'order'; order: Order } | { kind: 'not_found' } | { kind: 'failed'; requestId: string };

function interpret(result: ApiResult): Fetched {
  if (result.kind === 'response' && result.status === 404) return { kind: 'not_found' };
  const order =
    result.kind === 'response' && result.status === 200 ? parseOrder(result.body) : undefined;
  return order === undefined
    ? { kind: 'failed', requestId: result.requestId }
    : { kind: 'order', order };
}

export function OrderStatus({ orderId }: { orderId: string }) {
  use(browser('The order is loaded and polled by the browser.'));
  // A malformed id is never sent to the api (BR-W40).
  if (!isUuid(orderId)) return <NotFound />;
  return <OrderView orderId={orderId} />;
}

function NotFound() {
  return (
    <div className="notice error" role="alert">
      <p data-testid="error-message">{ORDER_MESSAGES.notFound}</p>
      <a href="/">Về trang chủ</a>
    </div>
  );
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

function OrderView({ orderId }: { orderId: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [polls, setPolls] = useState(0);
  const [pollFailure, setPollFailure] = useState<string | undefined>();
  const visible = useDocumentVisible();
  const fetchOrder = useCallback(
    async () => interpret(await callApi({ path: `/api/orders/${orderId}` })),
    [orderId],
  );

  const firstLoad = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const fetched = await fetchOrder();
      if (!isCurrent()) return;
      setPhase(fetched.kind === 'order' ? { kind: 'shown', order: fetched.order } : fetched);
    },
    [fetchOrder],
  );

  useEffect(() => {
    let current = true;
    void firstLoad(() => current);
    return () => {
      current = false;
    };
  }, [firstLoad]);

  const waiting = phase.kind === 'shown' && statusView(phase.order.status).poll;
  const exhausted = polls >= MAX_POLLS;

  useEffect(() => {
    if (!waiting || exhausted || !visible) return;
    let current = true;
    const timer = setTimeout(() => {
      void fetchOrder().then((fetched) => {
        if (!current) return;
        if (fetched.kind === 'order') {
          setPhase({ kind: 'shown', order: fetched.order });
          setPollFailure(undefined);
        } else if (fetched.kind === 'not_found') {
          setPhase({ kind: 'not_found' });
        } else {
          // Keep what is shown and try again at the next tick (BR-W43).
          setPollFailure(fetched.requestId);
        }
        setPolls((count) => count + 1);
      });
    }, POLL_INTERVAL_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [waiting, exhausted, visible, polls, fetchOrder]);

  if (phase.kind === 'loading') return <p className="muted">Đang tải đơn hàng…</p>;
  if (phase.kind === 'not_found') return <NotFound />;
  if (phase.kind === 'failed') {
    return (
      <ErrorNotice
        message={ORDER_MESSAGES.loadFailed}
        requestId={phase.requestId}
        onRetry={() => {
          setPhase({ kind: 'loading' });
          void firstLoad();
        }}
      />
    );
  }

  const { order } = phase;
  const view = statusView(order.status);
  const firstProduct = order.items[0]?.product_id;
  return (
    <section>
      <h2 data-testid="order-status" data-status={order.status}>
        {view.title}
      </h2>
      {view.detail !== null && <p>{view.detail}</p>}
      {order.status === 'pending_payment' && (
        <p>Hạn thanh toán: {formatVietnamTime(order.expires_at)}</p>
      )}
      {order.status === 'paid' && order.paid_at !== null && (
        <p>Thanh toán lúc {formatVietnamTime(order.paid_at)}</p>
      )}
      {view.productLink && firstProduct !== undefined && (
        <p>
          <a href={productHref(firstProduct)}>Về trang sản phẩm</a>
        </p>
      )}
      <p className="muted">
        Mã đơn: <code data-testid="order-id">{order.order_id}</code>
      </p>
      <table className="order-lines">
        <thead>
          <tr>
            <th>Sản phẩm</th>
            <th>Đơn giá</th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((item) => (
            <tr key={item.product_id}>
              <td>
                {item.name} × {item.quantity}
              </td>
              <td>{formatVnd(item.unit_price_vnd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Tổng tiền: <strong data-testid="order-total">{formatVnd(order.total_vnd)}</strong>
      </p>
      {pollFailure !== undefined && waiting && (
        <p className="notice warning" data-testid="poll-error">
          Chưa cập nhật được trạng thái (mã yêu cầu{' '}
          <code data-testid="request-id">{pollFailure}</code>), đang thử lại
        </p>
      )}
      {waiting && exhausted && (
        <div className="notice warning">
          <p>{ORDER_MESSAGES.stillWaiting}</p>
          <button
            type="button"
            data-testid="order-recheck-button"
            onClick={() => {
              setPollFailure(undefined);
              setPolls(0);
            }}
          >
            Kiểm tra lại
          </button>
        </div>
      )}
    </section>
  );
}

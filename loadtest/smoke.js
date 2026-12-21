// smoke: a quick check after every deploy (architecture.md section 11). 1 VU for 1 minute walks the
// whole purchase journey; any failed request or check fails the run (k6 exits 99).
//   k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/smoke.js       (loadtest/README.md)
import { sleep } from 'k6';
import {
  completePayment,
  getProduct,
  journeysCompleted,
  listProducts,
  pick,
  placeOrder,
  prepare,
  viewHomePage,
  viewOrderPage,
  viewPaymentPage,
  viewProductPage,
  waitUntilPaid,
  WEB_PAGES,
} from './lib/flashmart.js';

/**
 * One journey every 8 seconds at most: about 7 orders a minute for the single customer_ref, below the
 * limit of 10 orders per customer_ref and minute (S1-08 spec, A-05).
 */
const PACE_SECONDS = 8;

export const options = {
  scenarios: {
    smoke: { executor: 'constant-vus', vus: 1, duration: '1m' },
  },
  thresholds: {
    http_req_failed: ['rate==0'],
    // Without a threshold on checks, a failed check still lets k6 exit 0.
    checks: ['rate==1'],
    flashmart_journeys_completed: ['count>=1'],
  },
};

export function setup() {
  return prepare();
}

/** Home, product list, product, order, payment page, payment, paid. Stops at the first failure. */
function journey(data) {
  const productId = pick(data.regularIds);
  if (WEB_PAGES && !viewHomePage()) return;
  if (!listProducts()) return;
  if (WEB_PAGES && !viewProductPage(productId)) return;
  if (!getProduct(productId)) return;
  const order = placeOrder(data, productId);
  if (order === undefined) return;
  if (!viewPaymentPage(order)) return;
  if (!completePayment(order)) return;
  if (!waitUntilPaid(order)) return;
  // The return_url of the payment page.
  if (WEB_PAGES && !viewOrderPage(order)) return;
  journeysCompleted.add(1);
}

export default function (data) {
  const started = Date.now();
  journey(data);
  sleep(Math.max(0, PACE_SECONDS - (Date.now() - started) / 1000));
}

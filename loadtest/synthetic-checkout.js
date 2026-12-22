// synthetic-checkout: one complete purchase, the way a buyer does it (plan S4-11, architecture.md
// sections 9.6 and 11): product list, product, (web pages), order, payment page, payment through the
// completion endpoint of payment-mock, order `paid`. A runner starts it every 5 minutes (Compose
// service synthetic-checkout, or loadtest/README.md) and pushes the results to Prometheus by remote
// write:
//   K6_PROMETHEUS_RW_SERVER_URL=http://127.0.0.1:9090/api/v1/write \
//   k6 run -o experimental-prometheus-rw -e BASE_URL=http://127.0.0.1:8080 loadtest/synthetic-checkout.js
// Metrics in Prometheus (k6 prefixes k6_ and adds _total to counters; architecture.md section 7.2):
//   k6_flashmart_synthetic_checkouts_total{result="success|failure"}   journeys by result
//   k6_flashmart_synthetic_step_failures_total{step}                   the step a journey failed at
//   k6_flashmart_synthetic_checkout_consecutive_failures               failed runs in a row, this one
//                                                                      included (0 after a success)
//   k6_flashmart_synthetic_checkout_duration_seconds_p95, _max          whole journey
// The runner passes the failures in a row so far as CONSECUTIVE_FAILURES (alert
// SyntheticCheckoutFailing fires at 2). Unlike smoke.js, nothing aborts the run: a gateway that does
// not answer must count as a failed journey, not as a run without data.
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Gauge, Trend } from 'k6/metrics';
import {
  BASE_URL,
  completePayment,
  getProduct,
  placeOrder,
  viewHomePage,
  viewOrderPage,
  viewPaymentPage,
  viewProductPage,
  waitUntilPaid,
  WEB_PAGES,
} from './lib/flashmart.js';

const checkouts = new Counter('flashmart_synthetic_checkouts');
const stepFailures = new Counter('flashmart_synthetic_step_failures');
const consecutiveFailures = new Gauge('flashmart_synthetic_checkout_consecutive_failures');
const journeyDuration = new Trend('flashmart_synthetic_checkout_duration_seconds', true);

/** Failed runs in a row before this one, kept by the runner between runs. */
const FAILURES_BEFORE = Math.max(0, Number.parseInt(__ENV.CONSECUTIVE_FAILURES || '0', 10) || 0);

export const options = {
  scenarios: {
    synthetic: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '2m' },
  },
  // env and service as labels in Prometheus (remote write adds no target labels).
  tags: { env: __ENV.APP_ENV || 'local', service: 'synthetic-checkout' },
  // No url tag: it holds order and session ids (architecture.md section 7.1). name is the route
  // template set by lib/flashmart.js.
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response'],
  thresholds: {
    // Exit code 99 when the journey failed: the runner counts failures in a row with it.
    flashmart_synthetic_checkouts: ['count>0'],
    'flashmart_synthetic_checkouts{result:failure}': ['count==0'],
  },
};

/** One product on sale normally, with stock, from the public list. */
function findProduct() {
  const res = http.get(`${BASE_URL}/api/public/products`, {
    tags: { name: 'GET /api/public/products', kind: 'browse', step: 'products' },
  });
  let products;
  try {
    products = res.json('products');
  } catch {
    products = undefined;
  }
  if (res.status !== 200 || !Array.isArray(products)) {
    console.warn(
      `products failed: status ${res.status}, request_id ${res.headers['X-Request-Id'] || '-'}`,
    );
    return undefined;
  }
  const regular = products.filter((p) => p.flash_sale === null && p.available >= 10);
  return regular.length > 0 ? regular[Math.floor(Math.random() * regular.length)].id : undefined;
}

/** The journey; returns the name of the failed step, or undefined when the order is paid. */
function journey() {
  if (BASE_URL === '') return 'config';
  const data = { runId: `synthetic-${Date.now()}` };
  if (WEB_PAGES && !viewHomePage()) return 'home';
  const productId = findProduct();
  if (productId === undefined) return 'products';
  if (WEB_PAGES && !viewProductPage(productId)) return 'product_page';
  if (!getProduct(productId)) return 'product';
  const order = placeOrder(data, productId);
  if (order === undefined) return 'order';
  if (!viewPaymentPage(order)) return 'payment_page';
  if (!completePayment(order)) return 'pay';
  if (!waitUntilPaid(order, 30)) return 'paid';
  if (WEB_PAGES && !viewOrderPage(order)) return 'order_page';
  return undefined;
}

export default function () {
  const started = Date.now();
  const failed = journey();
  journeyDuration.add(Date.now() - started);
  if (failed === undefined) {
    checkouts.add(1, { result: 'success' });
    consecutiveFailures.add(0);
    console.log(`synthetic checkout ok in ${Date.now() - started} ms`);
  } else {
    checkouts.add(1, { result: 'failure' });
    stepFailures.add(1, { step: failed });
    consecutiveFailures.add(FAILURES_BEFORE + 1);
    console.warn(
      `synthetic checkout failed at step ${failed} (${FAILURES_BEFORE + 1} in a row, iteration ${exec.scenario.iterationInTest})`,
    );
  }
}

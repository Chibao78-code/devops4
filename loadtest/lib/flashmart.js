// Shared steps of the FlashMart k6 scenarios (plan S1-12, architecture.md section 11, D22).
// Every request goes through the gateway at BASE_URL, like a browser: /api/* to the api, /pay/* to
// payment-mock, pages to web. Requests carry a `name` tag with the route template (no ids in tags)
// and a `kind` tag (browse, order, pay) for the thresholds.
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

/** Gateway URL, for example http://127.0.0.1:8080. Required: a wrong default could hit another app. */
export const BASE_URL = (__ENV.BASE_URL || '').replace(/\/+$/, '');
/** Fetch the web pages too. Set WEB_PAGES=false while apps/web is not deployed. */
export const WEB_PAGES = (__ENV.WEB_PAGES || 'true') !== 'false';
/** Seeded flash sale product (apps/api/src/db/seed.ts). */
export const FLASH_SALE_SKU = __ENV.FLASH_SALE_SKU || 'FM-0001';

// Names follow architecture.md section 7.1 once k6 writes them to Prometheus (remote write adds the
// prefix k6_, _total to counters, and the stat to trends): k6_flashmart_journeys_completed_total,
// k6_flashmart_client_payment_confirmation_seconds_p95. A time trend is pushed in seconds.
export const journeysCompleted = new Counter('flashmart_journeys_completed');
/**
 * From the payment completion answer until GET /api/orders/:id shows `paid`, seen by the client. Not
 * flashmart_payment_confirmation_seconds of the api (callback to `paid` on the server).
 */
export const paymentConfirmation = new Trend('flashmart_client_payment_confirmation_seconds', true);

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function tags(name, kind, step) {
  return { name, kind, step };
}

function json(res) {
  try {
    return res.json();
  } catch {
    return undefined;
  }
}

/** Logs the gateway's request id of a failed step, so the request can be found in the logs. */
function report(ok, step, res) {
  if (!ok) {
    const id = res.headers['X-Request-Id'] || '-';
    console.warn(`${step} failed: status ${res.status}, request_id ${id}`);
  }
  return ok;
}

/**
 * setup(): checks that BASE_URL is FlashMart (a Splitly gateway also listens on 8080 on this machine)
 * and returns the product ids the VUs use. Stops the test with a clear message otherwise.
 */
export function prepare() {
  if (BASE_URL === '') {
    exec.test.abort('BASE_URL is not set, for example -e BASE_URL=http://127.0.0.1:8080');
  }
  const res = http.get(`${BASE_URL}/api/public/products`, {
    tags: tags('GET /api/public/products', 'setup', 'setup'),
  });
  const products = json(res)?.products;
  if (
    res.status !== 200 ||
    !res.headers['X-Request-Id'] ||
    !Array.isArray(products) ||
    products.length === 0 ||
    !products.every((p) => typeof p.id === 'string' && /^FM-\d{4}$/.test(p.sku))
  ) {
    exec.test.abort(
      `${BASE_URL}/api/public/products is not the FlashMart api (status ${res.status})`,
    );
  }
  const now = Date.now();
  const running = (p) =>
    p.flash_sale !== null &&
    Date.parse(p.flash_sale.starts_at) <= now &&
    now < Date.parse(p.flash_sale.ends_at);
  const flash = products.find((p) => p.sku === FLASH_SALE_SKU && running(p));
  // Plenty of stock and no sale: orders on these never run out during a run (5,000 units each).
  const regular = products.filter((p) => p.flash_sale === null && p.available >= 100);
  if (regular.length === 0) {
    exec.test.abort('no regular product with stock: run npm run db:seed');
  }
  const runId = __ENV.RUN_ID || new Date(now).toISOString().replace(/\D/g, '').slice(0, 14);
  console.log(
    `run ${runId}: ${regular.length} regular products, flash sale ${flash ? flash.sku : 'not running'}`,
  );
  return {
    runId,
    regularIds: regular.map((p) => p.id),
    allIds: products.map((p) => p.id),
    flashId: flash ? flash.id : null,
  };
}

/** One fake customer per VU (architecture.md section 11): `k6-<run>-<vu>`, never personal data. */
export function customerRef(data) {
  return `k6-${data.runId}-${exec.vu.idInTest}`;
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

export function viewHomePage() {
  const res = http.get(`${BASE_URL}/`, { tags: tags('GET /', 'browse', 'home') });
  return report(
    check(res, { 'home page: 200 HTML': (r) => r.status === 200 && isHtml(r) }),
    'home page',
    res,
  );
}

export function viewProductPage(id) {
  const res = http.get(`${BASE_URL}/products/${id}`, {
    tags: tags('GET /products/:id', 'browse', 'product_page'),
  });
  return report(
    check(res, { 'product page: 200 HTML': (r) => r.status === 200 && isHtml(r) }),
    'product page',
    res,
  );
}

/** The order status page, where the payment page sends the buyer back (return_url). */
export function viewOrderPage(order) {
  const res = http.get(`${BASE_URL}/orders/${order.order_id}`, {
    tags: tags('GET /orders/:id', 'order_status', 'order_page'),
  });
  return report(
    check(res, { 'order page: 200 HTML': (r) => r.status === 200 && isHtml(r) }),
    'order page',
    res,
  );
}

export function listProducts() {
  const res = http.get(`${BASE_URL}/api/public/products`, {
    tags: tags('GET /api/public/products', 'browse', 'products'),
  });
  return report(
    check(res, {
      'products: 200 with a list': (r) => r.status === 200 && Array.isArray(json(r)?.products),
    }),
    'products',
    res,
  );
}

export function getProduct(id) {
  const res = http.get(`${BASE_URL}/api/public/products/${id}`, {
    tags: tags('GET /api/public/products/:id', 'browse', 'product'),
  });
  return report(
    check(res, { 'product: 200, same id': (r) => r.status === 200 && json(r)?.id === id }),
    'product',
    res,
  );
}

/**
 * POST /api/orders for one unit. Returns the order or undefined. `expected` lists the statuses that
 * are a normal answer: the flash sale scenario expects 409 out_of_stock once the 100 units are gone.
 */
export function placeOrder(data, productId, expected = [201]) {
  const res = http.post(
    `${BASE_URL}/api/orders`,
    JSON.stringify({
      customer_ref: customerRef(data),
      items: [{ product_id: productId, quantity: 1 }],
    }),
    {
      headers: JSON_HEADERS,
      tags: tags('POST /api/orders', 'order', 'order'),
      responseCallback: http.expectedStatuses(...expected),
    },
  );
  const order = res.status === 201 ? json(res) : undefined;
  report(
    check(res, {
      'order: expected status': (r) => expected.includes(r.status),
      'order: 201 has order_id and pay_url': (r) =>
        r.status !== 201 ||
        (typeof order?.order_id === 'string' && /^\/pay\/[0-9a-f-]{36}$/.test(order?.pay_url)),
    }),
    'order',
    res,
  );
  return order;
}

/** GET pay_url: the payment page a buyer sees, served by payment-mock through the gateway. */
export function viewPaymentPage(order) {
  const res = http.get(`${BASE_URL}${order.pay_url}`, {
    tags: tags('GET /pay/:session_id', 'pay', 'payment_page'),
  });
  return report(
    check(res, { 'payment page: 200 HTML': (r) => r.status === 200 && isHtml(r) }),
    'payment page',
    res,
  );
}

/** POST /pay/{session_id}/complete, the k6 endpoint of payment-mock (payments spec section 3.3). */
export function completePayment(order) {
  const res = http.post(`${BASE_URL}${order.pay_url}/complete`, '{"status":"succeeded"}', {
    headers: JSON_HEADERS,
    tags: tags('POST /pay/:session_id/complete', 'pay', 'pay'),
  });
  const body = json(res);
  return report(
    check(res, {
      'pay: 200 with provider_txn_id': (r) =>
        r.status === 200 &&
        body?.order_id === order.order_id &&
        /^txn_[0-9a-f]{32}$/.test(body?.provider_txn_id),
    }),
    'pay',
    res,
  );
}

/** Polls GET /api/orders/:id until the callback has made the order `paid` (BR-P07). */
export function waitUntilPaid(order, timeoutSeconds = 15) {
  const started = Date.now();
  let res;
  let status;
  do {
    res = http.get(`${BASE_URL}/api/orders/${order.order_id}`, {
      tags: tags('GET /api/orders/:id', 'order_status', 'order_status'),
    });
    status = json(res)?.status;
    if (status === 'paid') break;
    sleep(0.5);
  } while (Date.now() - started < timeoutSeconds * 1000);
  const paid = check(res, { 'order: paid after the callback': () => status === 'paid' });
  if (paid) paymentConfirmation.add(Date.now() - started);
  return report(paid, `order status (${status})`, res);
}

function isHtml(res) {
  return String(res.headers['Content-Type'] || '').startsWith('text/html');
}

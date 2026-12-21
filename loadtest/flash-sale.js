// flash-sale: game day GD-1 (architecture.md section 11). Baseline traffic, then 10 times baseline
// within 1 minute when the sale opens, held for 5 minutes, then down to baseline again. 70% of the
// browsing and of the orders go to the flash sale product (100 units, sold out within seconds; later
// orders get 409 out_of_stock, a normal answer here). No thresholds: this scenario measures.
//   k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/flash-sale.js
// Phase lengths can be changed with BEFORE, RAMP, HOLD and RAMP_DOWN (k6 durations, e.g. HOLD=10m).
// Reset the flash sale stock to 100 before each run (docs/qa/test-strategy.md section 4.3).
import exec from 'k6/execution';
import http from 'k6/http';
import { BASE_URL, prepare } from './lib/flashmart.js';
import { browse, checkout } from './lib/traffic.js';

const FLASH_SHARE = 0.7;
const PEAK_FACTOR = 10;
const BEFORE = __ENV.BEFORE || '1m';
const RAMP = __ENV.RAMP || '1m';
const HOLD = __ENV.HOLD || '5m';
const RAMP_DOWN = __ENV.RAMP_DOWN || '2m';

/** Baseline rate, then the sale: up to PEAK_FACTOR times within RAMP, HOLD, back within RAMP_DOWN. */
function stages(base) {
  return [
    { duration: BEFORE, target: base },
    { duration: RAMP, target: base * PEAK_FACTOR },
    { duration: HOLD, target: base * PEAK_FACTOR },
    { duration: RAMP_DOWN, target: base },
  ];
}

export const options = {
  scenarios: {
    // 4 browsing requests per second at baseline, 40 at the peak.
    browse: {
      executor: 'ramping-arrival-rate',
      exec: 'browseStep',
      startRate: 4,
      timeUnit: '1s',
      stages: stages(4),
      preAllocatedVUs: 20,
      maxVUs: 200,
    },
    // 3 orders every 4 seconds at baseline (0.75/s), 7.5/s at the peak. 100 VUs, one customer_ref
    // each, keep every customer at about 4.5 orders a minute at the peak (limit 10, S1-08).
    checkout: {
      executor: 'ramping-arrival-rate',
      exec: 'checkoutStep',
      startRate: 3,
      timeUnit: '4s',
      stages: stages(3),
      preAllocatedVUs: 100,
      maxVUs: 300,
    },
  },
};

export function setup() {
  const data = prepare();
  if (data.flashId === null) {
    exec.test.abort('the flash sale product is not on sale: run npm run db:seed');
  }
  return data;
}

export function browseStep(data) {
  browse(data, { flashShare: FLASH_SHARE });
}

export function checkoutStep(data) {
  checkout(data, { flashShare: FLASH_SHARE, pay: exec.scenario.iterationInTest % 3 === 0 });
}

/** Prints the stock of the flash sale product. Below 0 means oversold (game day GD-3). */
export function teardown(data) {
  // The list is read from PostgreSQL on every request; the product route may be cached for 60 s.
  const res = http.get(`${BASE_URL}/api/public/products`, {
    tags: { name: 'GET /api/public/products', kind: 'teardown', step: 'teardown' },
  });
  const product = (res.json('products') || []).find((p) => p.id === data.flashId);
  if (product === undefined) {
    console.warn(`teardown: could not read the flash sale product (status ${res.status})`);
  } else {
    const level = product.available < 0 ? 'OVERSOLD' : 'ok';
    console.log(`teardown: flash sale ${product.sku} available=${product.available} (${level})`);
  }
}

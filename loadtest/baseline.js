// baseline: background traffic while working and during game days (architecture.md section 11).
// About 5 requests per second: 80% browsing (4/s), 15% orders (0.75/s), 5% payments (0.25/s).
// Pass: p95 of browsing below 250 ms and less than 1% errors.
//   k6 run -e BASE_URL=http://127.0.0.1:8080 [-e DURATION=30m] loadtest/baseline.js
import exec from 'k6/execution';
import { browse, checkout } from './lib/traffic.js';
import { prepare } from './lib/flashmart.js';

const DURATION = __ENV.DURATION || '30m';

export const options = {
  scenarios: {
    // Arrival-rate executors keep the rate fixed even when the system slows down (open model).
    browse: {
      executor: 'constant-arrival-rate',
      exec: 'browseStep',
      rate: 4,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 10,
      maxVUs: 40,
    },
    // 3 orders every 4 seconds. k6 hands each iteration to the VU that has waited longest, so the
    // 10 VUs (10 customer_refs) place about 4.5 orders a minute each, below the limit of 10. More
    // VUs (new customer_refs) start only when orders get slow, for example during GD-2.
    checkout: {
      executor: 'constant-arrival-rate',
      exec: 'checkoutStep',
      rate: 3,
      timeUnit: '4s',
      duration: DURATION,
      preAllocatedVUs: 10,
      maxVUs: 30,
    },
  },
  thresholds: {
    'http_req_duration{kind:browse}': ['p(95)<250'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  return prepare();
}

export function browseStep(data) {
  browse(data, { flashShare: 0 });
}

export function checkoutStep(data) {
  // Every third order is paid: 0.25 payments per second. The rest expire after 15 minutes.
  checkout(data, { flashShare: 0, pay: exec.scenario.iterationInTest % 3 === 0 });
}

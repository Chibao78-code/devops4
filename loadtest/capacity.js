// capacity: the capacity report of S6-08 (architecture.md section 11). The baseline mix (80% browsing,
// 15% orders, 5% orders then payments, no flash sale product) in steps of STEP_SECONDS (2 minutes):
// the rate starts at START_RATE iterations per second and grows by STEP_RATE each step, for at most
// STEPS steps. Every request carries the tag cstep=<step>, and each step has the SLO thresholds of
// lib/thresholds.js. They are judged once the step has run MIN_STEP_SECONDS, and the first step
// that breaks one stops the run. The summary names the last good step: its rate is the capacity to
// write in docs/reports/capacity-TEMPLATE.md.
//   k6 run -e BASE_URL=http://127.0.0.1:8080 loadtest/capacity.js
//   k6 run -e BASE_URL=... -e START_RATE=10 -e STEP_RATE=10 -e STEPS=8 loadtest/capacity.js
// Exit code 99 is the expected end (a step broke the SLO); 0 means every step passed: raise STEPS.
// Every VU shares one client IP: raise RATE_LIMIT_ORDERS_PER_IP of the api for the run, or the
// per-IP limit (1,200 orders a minute) answers 429 first and becomes the "bottleneck".
// The summary is also written to RESULTS_DIR/capacity-<run id>.json (default loadtest/results).
import exec from 'k6/execution';
import { prepare } from './lib/flashmart.js';
import { sloThresholds } from './lib/thresholds.js';
import { browse, checkout } from './lib/traffic.js';

const START_RATE = Number(__ENV.START_RATE || 5);
const STEP_RATE = Number(__ENV.STEP_RATE || 5);
const STEPS = Number(__ENV.STEPS || 10);
const STEP_SECONDS = Number(__ENV.STEP_SECONDS || 120);
const MIN_STEP_SECONDS = Number(__ENV.MIN_STEP_SECONDS || Math.min(60, STEP_SECONDS / 2));
const RAMP_SECONDS = Math.min(5, STEP_SECONDS / 4);
const RESULTS_DIR = (__ENV.RESULTS_DIR || 'loadtest/results').replace(/\/+$/, '');

const rateOf = (step) => START_RATE + (step - 1) * STEP_RATE;
const MAX_RATE = rateOf(STEPS);
// 20% of the iterations are orders and each VU is one customer_ref (limit: 10 orders a minute).
// k6 gives each iteration to the VU that has waited longest, so N VUs place 12 * rate / N orders a
// minute each: 2.4 VUs per iteration per second keeps every customer at 5 orders a minute.
const VUS = Math.ceil(MAX_RATE * 2.4);

function stages() {
  const list = [];
  for (let step = 1; step <= STEPS; step += 1) {
    list.push({ duration: `${RAMP_SECONDS}s`, target: rateOf(step) });
    list.push({ duration: `${STEP_SECONDS - RAMP_SECONDS}s`, target: rateOf(step) });
  }
  return list;
}

/** The SLO thresholds of every step; a step is judged from MIN_STEP_SECONDS after its start. */
function thresholds() {
  const all = {};
  for (let step = 1; step <= STEPS; step += 1) {
    const delay = `${Math.round((step - 1) * STEP_SECONDS + MIN_STEP_SECONDS)}s`;
    for (const [metric, rules] of Object.entries(sloThresholds(`cstep:${step}`))) {
      all[metric] = rules.map((threshold) => ({
        threshold,
        abortOnFail: true,
        delayAbortEval: delay,
      }));
    }
    // Always true: it only makes k6 keep the request count of the step for the summary.
    all[`http_reqs{cstep:${step}}`] = ['count>=0'];
  }
  return all;
}

export const options = {
  scenarios: {
    capacity: {
      executor: 'ramping-arrival-rate',
      startRate: START_RATE,
      timeUnit: '1s',
      stages: stages(),
      preAllocatedVUs: VUS,
      maxVUs: VUS * 2,
    },
  },
  thresholds: thresholds(),
};

export function setup() {
  if (![START_RATE, STEP_RATE, STEPS, STEP_SECONDS].every((n) => Number.isFinite(n) && n > 0)) {
    exec.test.abort('START_RATE, STEP_RATE, STEPS and STEP_SECONDS must be positive numbers');
  }
  return prepare();
}

export default function (data) {
  const elapsed = (Date.now() - exec.scenario.startTime) / 1000;
  const step = Math.min(STEPS, Math.floor(elapsed / STEP_SECONDS) + 1);
  // Every metric of this iteration gets the step (a VU tag, not part of the request names).
  exec.vu.metrics.tags.cstep = String(step);
  const roll = Math.random();
  if (roll < 0.8) {
    browse(data, { flashShare: 0 });
  } else {
    checkout(data, { flashShare: 0, pay: roll >= 0.95 });
  }
}

function value(data, metric, stat) {
  const found = data.metrics[metric];
  return found === undefined ? undefined : found.values[stat];
}

function passed(data, metric) {
  const found = data.metrics[metric];
  if (found === undefined || found.thresholds === undefined) return true;
  return Object.values(found.thresholds).every((t) => t.ok);
}

/** Per step: target and measured rate, browse p95, error rates, verdict; then the last good step. */
export function handleSummary(data) {
  const steps = [];
  for (let step = 1; step <= STEPS; step += 1) {
    const requests = value(data, `http_reqs{cstep:${step}}`, 'count') || 0;
    if (requests === 0) break;
    const slo = Object.keys(sloThresholds(`cstep:${step}`));
    steps.push({
      step,
      target_iterations_per_s: rateOf(step),
      requests,
      requests_per_s: Math.round((requests / STEP_SECONDS) * 10) / 10,
      browse_p95_ms: Math.round(value(data, slo[0], 'p(95)') || 0),
      browse_error_rate: value(data, slo[1], 'rate') || 0,
      order_error_rate: value(data, slo[2], 'rate') || 0,
      slo_ok: slo.every((metric) => passed(data, metric)),
    });
  }
  const firstBad = steps.find((s) => !s.slo_ok);
  const good = steps.filter((s) => s.slo_ok && (firstBad === undefined || s.step < firstBad.step));
  const lastGood = good.length > 0 ? good[good.length - 1] : null;
  const runId = (data.setup_data && data.setup_data.runId) || 'run';
  const result = {
    run_id: runId,
    base_url: __ENV.BASE_URL,
    step_seconds: STEP_SECONDS,
    steps,
    first_broken_step: firstBad ? firstBad.step : null,
    last_good_step: lastGood,
  };

  const lines = [
    '',
    'capacity steps (SLO: browse p95 < 250 ms, browse errors < 0.5%, order errors < 1%)',
  ];
  for (const s of steps) {
    lines.push(
      `  step ${s.step}: target ${s.target_iterations_per_s} it/s, ${s.requests_per_s} req/s, ` +
        `browse p95 ${s.browse_p95_ms} ms, browse errors ${(s.browse_error_rate * 100).toFixed(2)}%, ` +
        `order errors ${(s.order_error_rate * 100).toFixed(2)}%: ${s.slo_ok ? 'ok' : 'SLO BROKEN'}`,
    );
  }
  lines.push(
    lastGood === null
      ? 'last good step: none (the first step already broke the SLO)'
      : `last good step: ${lastGood.step} (${lastGood.requests_per_s} req/s)` +
          (firstBad
            ? `, SLO broken at step ${firstBad.step}`
            : ', no step broke the SLO: raise STEPS'),
    '',
  );
  return {
    stdout: lines.join('\n'),
    [`${RESULTS_DIR}/capacity-${runId}.json`]: JSON.stringify(result, null, 2),
  };
}

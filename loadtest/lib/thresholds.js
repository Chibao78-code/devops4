// The SLOs of docs/slo.md as k6 thresholds, shared by baseline and capacity (architecture.md 11).
// k6 sees the gateway, not the api's histogram, so these are the client-side view of the same
// targets: browse_latency (95% under 250 ms), browse_availability (99.5%), checkout_availability (99%).

export const SLO = {
  /** browse_latency: 95% of product reads under 250 ms. */
  browseP95Ms: 250,
  /** browse_availability: 99.5% without an error, so at most 0.5% failed. */
  browseErrorRate: 0.005,
  /** checkout_availability: 99% of orders without an error. */
  orderErrorRate: 0.01,
};

/** The SLO thresholds on the requests that carry `tags` (for example `cstep:3`), or on all of them. */
export function sloThresholds(tags = '') {
  const extra = tags === '' ? '' : `,${tags}`;
  return {
    [`http_req_duration{kind:browse${extra}}`]: [`p(95)<${SLO.browseP95Ms}`],
    [`http_req_failed{kind:browse${extra}}`]: [`rate<${SLO.browseErrorRate}`],
    [`http_req_failed{kind:order${extra}}`]: [`rate<${SLO.orderErrorRate}`],
  };
}

/** Pass criteria of baseline (loadtest/README.md): browsing p95, 1% errors overall, 99% checks. */
export const BASELINE_THRESHOLDS = {
  'http_req_duration{kind:browse}': [`p(95)<${SLO.browseP95Ms}`],
  http_req_failed: ['rate<0.01'],
  checks: ['rate>0.99'],
};

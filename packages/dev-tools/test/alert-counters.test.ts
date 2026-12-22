import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JobProducer, type QueueClient } from '@flashmart/jobs';
import { createLogger, createMetrics } from '@flashmart/telemetry';
import type { Pool } from 'pg';
import {
  ADMIN_ACTIONS,
  API_CLOSE_REASONS,
  CHECKOUT_REJECT_REASONS,
  createApiMetrics,
  LIMITERS,
  LOGIN_RESULTS,
  PAYMENT_CALLBACK_RESULTS,
} from '../../../apps/api/src/metrics.ts';
import { PaymentClient } from '../../../apps/api/src/payment-client.ts';
import { createPaymentMockMetrics } from '../../../apps/payment-mock/src/metrics.ts';
import { createWebMetrics, REVALIDATE_RESULTS } from '../../../apps/web/src/server/metrics.ts';
import { createWorkerMetrics, JOB_STATUSES } from '../../../apps/worker/src/metrics.ts';
import { alertCounterUses, selectedValues, startupProblems } from '../src/alert-counters.ts';

const RULES = `groups:
  - name: g
    rules:
      - record: env_result:flashmart_callbacks:rate5m
        expr: sum by (env, result) (rate(flashmart_callbacks_total[5m]))
      - record: env_slo:flashmart_good:ratio_rate5m
        expr: |
          label_replace(sum by (env) (rate(flashmart_sessions_total{status="ok"}[5m])), "slo", "pay", "", "")
      - alert: Dup
        expr: env_result:flashmart_callbacks:rate5m{result="duplicate"} > 0
      - alert: Logins
        expr: sum by (env, service) (increase(flashmart_logins_total{result=~"failure|limited", env!="x"}[5m])) > 10
      - alert: Slo
        expr: env_slo:flashmart_good:ratio_rate5m{slo="pay", service="api"} < 0.9
      - alert: Jobs
        expr: increase(flashmart_job_seconds_count{status="failed"}[10m]) > 5
      - alert: NotACounter
        expr: flashmart_stock_units > 0 and on (env) flashmart_unused_total offset 1m
`;

function plain(uses: ReturnType<typeof alertCounterUses>) {
  return Object.fromEntries(
    [...uses].map(([name, labels]) => [
      name,
      Object.fromEntries([...labels].map(([label, values]) => [label, [...values].sort()])),
    ]),
  );
}

describe('alertCounterUses', () => {
  it('follows recording rules and keeps only the label values a counter must export', () => {
    assert.deepEqual(plain(alertCounterUses([RULES])), {
      flashmart_callbacks_total: { result: ['duplicate'] },
      flashmart_logins_total: { result: ['failure', 'limited'] },
      flashmart_sessions_total: { status: ['ok'] },
      flashmart_job_seconds_count: { status: ['failed'] },
      flashmart_unused_total: {},
    });
  });

  it('ignores negative matchers, regular expressions and target labels', () => {
    const selected = selectedValues('{a!="x", b=~"y.*", c!~"z", env="local", d="v"}');
    assert.deepEqual([...selected.keys()], ['d']);
  });
});

describe('startupProblems', () => {
  const uses = alertCounterUses([RULES]);
  it('reports a counter or a label value with no series', () => {
    const exposition = [
      'flashmart_callbacks_total{result="processed"} 0',
      'flashmart_logins_total{result="failure"} 0',
      'flashmart_logins_total{result="limited"} 0',
      'flashmart_sessions_total{status="ok"} 0',
      'flashmart_job_seconds_count{queue="q",status="failed"} 0',
      'flashmart_unused_total 0',
      '',
    ].join('\n');
    assert.deepEqual(
      startupProblems(uses, exposition, { flashmart_logins_total: { result: ['other'] } }),
      [
        'flashmart_callbacks_total{result="duplicate"} is not exported at start',
        'flashmart_logins_total{result="other"} is not exported at start',
      ],
    );
    assert.deepEqual(startupProblems(uses, ''), [
      'flashmart_callbacks_total is not exported at start',
      'flashmart_job_seconds_count is not exported at start',
      'flashmart_logins_total is not exported at start',
      'flashmart_sessions_total is not exported at start',
      'flashmart_unused_total is not exported at start',
    ]);
  });
});

// BUG-007 (D58): every counter an alert of the repository reads exists, with the label values the
// alert selects and the fixed label values of the code, right after the services start.
describe('counters of the alerts at service start', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const rulesDir = join(root, 'observability', 'prometheus', 'rules');
  const ruleTexts = readdirSync(rulesDir)
    .filter((name) => name.endsWith('.yml'))
    .map((name) => readFileSync(join(rulesDir, name), 'utf8'));
  const pool = { totalCount: 0, idleCount: 0, waitingCount: 0 } as unknown as Pool;

  async function startupExposition(): Promise<string> {
    const fresh = () => createMetrics({ version: 't', commit: 't', defaultMetrics: false });
    const api = fresh();
    createApiMetrics(api.registry, pool);
    new PaymentClient({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 1_000, metrics: api });
    new JobProducer({
      connection: {} as never,
      logger: createLogger({ service: 'api', env: 'test', version: 't', level: 'silent' }),
      registry: api.registry,
      createQueue: () => ({}) as QueueClient,
    });
    const worker = fresh();
    createWorkerMetrics(worker.registry, pool);
    const paymentMock = fresh();
    createPaymentMockMetrics(paymentMock.registry);
    const web = fresh();
    createWebMetrics(web.registry);
    const texts = await Promise.all(
      [api, worker, paymentMock, web].map((m) => m.registry.metrics()),
    );
    return texts.join('\n');
  }

  it('finds the counters of the security, business and job alerts', () => {
    const names = [...alertCounterUses(ruleTexts).keys()];
    for (const name of [
      'flashmart_payment_callbacks_total',
      'flashmart_admin_login_attempts_total',
      'flashmart_queue_job_duration_seconds_count',
    ]) {
      assert.ok(names.includes(name), name);
    }
  });

  it('exports all of them with their label values before the first event', async () => {
    const problems = startupProblems(alertCounterUses(ruleTexts), await startupExposition(), {
      flashmart_payment_callbacks_total: { result: PAYMENT_CALLBACK_RESULTS },
      flashmart_checkout_rejected_total: { reason: CHECKOUT_REJECT_REASONS },
      flashmart_orders_closed_total: { reason: [...API_CLOSE_REASONS, 'expired'] },
      flashmart_admin_login_attempts_total: { result: LOGIN_RESULTS },
      flashmart_ratelimit_errors_total: { limiter: LIMITERS },
      flashmart_admin_actions_total: { action: ADMIN_ACTIONS },
      flashmart_queue_job_duration_seconds_count: { status: JOB_STATUSES },
      flashmart_revalidations_total: { result: REVALIDATE_RESULTS },
    });
    assert.deepEqual(problems, []);
  });
});

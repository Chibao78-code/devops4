import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  findForbiddenLabels,
  isMetricSource,
  LABEL_ALLOWANCES,
  unallowed,
} from '../src/metric-labels.ts';

const root = new URL('../../../', import.meta.url);
const repoFile = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('findForbiddenLabels (GD-5 action item)', () => {
  it('finds a forbidden label in a labelNames array, with its line', () => {
    const text = [
      'new Histogram({',
      "  name: 'http_server_request_duration_seconds',",
      "  labelNames: ['method', 'route',",
      "    'status_code', 'user_id'],",
      '});',
    ].join('\n');
    assert.deepEqual(findForbiddenLabels('apps/api/src/x.ts', text), [
      { file: 'apps/api/src/x.ts', line: 4, label: 'user_id' },
    ]);
  });

  it('accepts the bounded labels of the services', () => {
    const text = `labelNames: ['method', 'route', 'status_code', 'sku', "queue", \`fault\`]`;
    assert.deepEqual(findForbiddenLabels('packages/telemetry/src/m.ts', text), []);
  });

  it('reads every quote style and every forbidden name', () => {
    const text = `labelNames: ["customer_ref", \`email\`, 'order_id']`;
    assert.deepEqual(
      findForbiddenLabels('f.ts', text).map((p) => p.label),
      ['customer_ref', 'email', 'order_id'],
    );
  });

  it('checks service and package code, not tests or scripts', () => {
    assert.equal(isMetricSource('apps/api/src/metrics.ts'), true);
    assert.equal(isMetricSource('packages/telemetry/src/metrics.ts'), true);
    assert.equal(isMetricSource('apps/api/test/unit/metrics.test.ts'), false);
    assert.equal(isMetricSource('loadtest/lib/flashmart.js'), false);
  });
});

describe('the metric definitions of this repository', () => {
  it('declare no forbidden label outside the allowances', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(isMetricSource);
    assert.ok(files.length > 10, 'the scan sees the service code');
    const found = files.flatMap((file) => findForbiddenLabels(file, repoFile(file)));
    assert.deepEqual(unallowed(found), []);
  });

  it('would have failed the GD-5 release: the cardinality variant is caught without its allowance', () => {
    const file = 'apps/api/src/chaos-variant.ts';
    const found = findForbiddenLabels(file, repoFile(file));
    assert.deepEqual(
      found.map((p) => p.label),
      ['user_id'],
    );
    assert.equal(unallowed(found, []).length, 1);
    assert.deepEqual(unallowed(found), []);
  });

  it('keeps every allowance justified and pointing at an existing file', () => {
    for (const allowance of LABEL_ALLOWANCES) {
      assert.ok(allowance.reason.length > 20, `${allowance.file}: reason`);
      assert.ok(repoFile(allowance.file).includes(allowance.label), allowance.file);
    }
  });
});

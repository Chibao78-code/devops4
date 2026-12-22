import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FAKE_EMAIL,
  FAKE_PHONE,
  applyReplaceStages,
  layerOneLines,
  parseEchoEntries,
  personalFields,
  readModule,
  redactionProblems,
  replaceStages,
  secretForms,
} from '../src/alloy-redaction.ts';

const stages = replaceStages(readModule());
const leaks = (text: string) =>
  [FAKE_EMAIL, FAKE_PHONE].flatMap(secretForms).filter((form) => text.includes(form));

describe('two-layer redaction of a fake buyer (S3-04, architecture.md section 7.3)', () => {
  it('layer 1, pino: the fields it knows are [REDACTED], free text still holds the e-mail', () => {
    const lines = layerOneLines();
    assert.equal(lines.length, 3);
    for (const line of lines) {
      for (const [path, value] of personalFields(line)) assert.equal(value, '[REDACTED]', path);
    }
    assert.equal(personalFields(lines[0] ?? '').length, 2);
    // The reason for layer 2: an error message and a msg carry the address in clear text.
    assert.ok(lines[1]?.includes(FAKE_EMAIL));
    assert.ok(lines[1]?.includes(FAKE_PHONE));
  });

  it('layer 2, the stage.replace expressions of modules/flashmart.alloy: nothing left', () => {
    assert.deepEqual(
      stages.map((stage) => stage.replace),
      ['[EMAIL]', '[PHONE]'],
    );
    for (const line of layerOneLines()) {
      const masked = applyReplaceStages(line, stages);
      assert.deepEqual(leaks(masked), [], masked);
      JSON.parse(masked);
    }
  });

  it('masks the usual forms of e-mail addresses and Vietnamese phone numbers', () => {
    for (const [input, expected] of [
      ['to a.b-c+tag@mail.example.com.vn now', 'to [EMAIL] now'],
      ['UPPER@EXAMPLE.ORG', '[EMAIL]'],
      ['call 0912345678.', 'call [PHONE].'],
      ['call 0912 345 678', 'call [PHONE]'],
      ['call 091.234.5678', 'call [PHONE]'],
      ['call +84 912-345-678', 'call [PHONE]'],
      ['call +84912345678', 'call [PHONE]'],
      ['"phone":"0281234567"', '"phone":"[PHONE]"'],
    ]) {
      assert.equal(applyReplaceStages(input ?? '', stages), expected, input);
    }
  });

  it('leaves ids, timestamps, prices and durations alone', () => {
    for (const text of [
      '"request_id":"6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77"',
      '"order_id":"0912a345-6789-4012-8345-091234567890"',
      '"time":"2026-12-22T03:00:00.000Z","ts":1797907142.4890842',
      '"total_vnd":1990000,"duration_ms":143,"available":0',
      '"price":10912345678',
      'GET /api/products/0912345678abc',
      'version 0.4.0',
    ]) {
      assert.equal(applyReplaceStages(text, stages), text);
    }
  });
});

describe('parseEchoEntries and redactionProblems', () => {
  const echo = (labels: string, entry: string, metadata: string) =>
    `ts=2026-12-22T02:51:11Z level=info msg="received log entry" component_id=loki.echo.out ` +
    `labels=${JSON.stringify(labels)} entry=${JSON.stringify(entry)} ` +
    `entry_timestamp=2026-12-22T03:00:00.000Z structured_metadata=${JSON.stringify(metadata)}`;

  it('reads the labels, the line and the structured metadata loki.echo prints', () => {
    const output = [
      'ts=2026-12-22T02:51:11Z level=info msg="finished node evaluation" node_id=loki.echo.out',
      echo(
        '{container="api", env="test", service="api"}',
        '{"request_id":"r-1","msg":"a \\"quoted\\" [EMAIL]"}',
        '{"request_id":"r-1"}',
      ),
    ].join('\n');
    assert.deepEqual(parseEchoEntries(output), [
      {
        labels: { container: 'api', env: 'test', service: 'api' },
        entry: '{"request_id":"r-1","msg":"a \\"quoted\\" [EMAIL]"}',
        structuredMetadata: { request_id: 'r-1' },
      },
    ]);
    assert.deepEqual(redactionProblems(output, 1), []);
  });

  it('reports missing lines, a leak, an extra label, a field pino missed and an id label', () => {
    const output = echo(
      '{container="api", env="test", service="api", request_id="r-1"}',
      `{"request_id":"r-1","customer":{"email":"[EMAIL]"},"msg":"${FAKE_PHONE.replace(/ /g, '')}"}`,
      '',
    );
    assert.deepEqual(redactionProblems(output, 2), [
      '2 line(s) sent, 1 received',
      '"0912345678" reached the output of Alloy',
      'entry 1: labels request_id',
      'entry 1: customer.email is "[EMAIL]", not [REDACTED] (pino redact)',
      'entry 1: request_id is not structured metadata',
    ]);
  });
});

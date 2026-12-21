import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArgs, renderExposition } from '../src/scrape-limit-target.ts';

const samples = (text: string) =>
  text.split('\n').filter((line) => line !== '' && !line.startsWith('#'));

describe('renderExposition', () => {
  it('always answers with one sample', () => {
    assert.deepEqual(samples(renderExposition({ series: 0, labels: 0 })), [
      'flashmart_cardinality_probe_up 1',
    ]);
  });

  it('adds one series per fake user_id', () => {
    const lines = samples(renderExposition({ series: 1200, labels: 0 }));
    assert.equal(lines.length, 1201);
    assert.equal(
      lines[1],
      'flashmart_cardinality_probe_total{route="/api/orders/:id",user_id="u0001"} 1',
    );
    assert.equal(new Set(lines).size, lines.length, 'every series is distinct');
    assert.match(lines.at(-1) ?? '', /user_id="u1200"\} 1200$/);
  });

  it('adds one series with the requested number of labels', () => {
    const wide = samples(renderExposition({ series: 0, labels: 30 })).at(-1) ?? '';
    assert.match(wide, /^flashmart_cardinality_probe_wide\{l01="v",.*,l30="v"\} 1$/);
    assert.equal(wide.match(/="v"/g)?.length, 30);
  });

  it('writes the text format: HELP and TYPE once per metric, then the samples', () => {
    const text = renderExposition({ series: 2, labels: 2 });
    assert.equal(text.match(/^# TYPE /gm)?.length, 3);
    assert.ok(text.endsWith('\n'));
    for (const line of samples(text)) {
      assert.match(line, /^[a-z_]+(\{[a-z_0-9]+="[^"]*"(,[a-z_0-9]+="[^"]*")*\})? \d+$/);
    }
  });
});

describe('parseArgs', () => {
  it('reads the port, the counts and the host', () => {
    assert.deepEqual(
      parseArgs(['--port', '19199', '--series', '5000', '--labels', '30', '--host', '0.0.0.0']),
      { options: { host: '0.0.0.0', port: 19199, series: 5000, labels: 30 }, problems: [] },
    );
  });

  it('defaults to 127.0.0.1 and no extra series', () => {
    assert.deepEqual(parseArgs(['--port', '19199']).options, {
      host: '127.0.0.1',
      port: 19199,
      series: 0,
      labels: 0,
    });
  });

  for (const [argv, reason] of [
    [[], /--port is required/],
    [['--port', '0'], /--port must be 1 to 65535/],
    [['--port', '19199', '--series', '-1'], /--series must be 0 to 1000000/],
    [['--port', '19199', '--series', '2e6'], /--series must be 0 to 1000000/],
    [['--port', '19199', '--labels', 'x'], /--labels must be 0 to 1000/],
    [['--port', '19199', '--rate', '1'], /unknown argument "--rate"/],
    [['--port'], /--port needs a value/],
  ] as const) {
    it(`rejects ${argv.join(' ') || '(nothing)'}`, () => {
      const { options, problems } = parseArgs([...argv]);
      assert.equal(options, undefined);
      assert.match(problems.join('\n'), reason);
    });
  }
});

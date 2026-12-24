import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { describe, it } from 'node:test';
import { createWebMetrics } from '../../src/server/metrics.ts';
import { RenderErrors } from '../../src/server/render-errors.ts';
import { memoryLogger, seriesValue, testMetrics } from './helpers.ts';

/** The fields of a response RenderErrors reads, plus its finish and close events. */
class FakeResponse extends EventEmitter {
  statusCode = 200;
  writableFinished = false;

  finish(status: number): void {
    this.statusCode = status;
    this.writableFinished = true;
    this.emit('finish');
  }
}

const request = (id: string) => ({
  path: '/products/b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
  method: 'GET',
  headers: { 'x-request-id': id },
});
const context = {
  routerKind: 'App Router' as const,
  routePath: '/products/[id]',
  routeType: 'render' as const,
  renderSource: 'react-server-components' as const,
  // What Next.js 16.5 passes for every ISR render, the first one included.
  revalidateReason: 'stale' as const,
};
const failure = (digest: string) =>
  Object.assign(new Error('api get_product answered 500'), { digest });

function setup() {
  const log = memoryLogger();
  const metrics = testMetrics();
  const renderErrors = new RenderErrors({
    logger: log.logger,
    webMetrics: createWebMetrics(metrics.registry),
  });
  const events = () => log.lines().filter((line) => line['event'] === 'page.render_failed');
  const count = (renderType: string) =>
    seriesValue(metrics, 'flashmart_page_render_errors_total', {
      route: '/products/:id',
      render_type: renderType,
    });
  return { renderErrors, events, count };
}

describe('RenderErrors (BR-W54)', () => {
  it('counts an error as "request" when the buyer got a 5xx, once per digest', async () => {
    const { renderErrors, events, count } = setup();
    const res = new FakeResponse();
    renderErrors.track(res as unknown as ServerResponse, () => {
      const error = failure('rid-1');
      renderErrors.report(error, request('rid-1'), context);
      // Next.js reports the same error a second time from the route module.
      renderErrors.report(error, request('rid-1'), context);
    });
    assert.equal(events().length, 0, 'logged when the response ends');
    res.finish(500);
    const [line, ...rest] = events();
    assert.equal(rest.length, 0);
    assert.equal(line?.['render_type'], 'request');
    assert.equal(line?.['digest'], 'rid-1');
    assert.equal(line?.['request_id'], 'rid-1');
    assert.equal(line?.['route'], '/products/:id');
    assert.equal(await count('request'), 1);
    assert.equal(await count('revalidate'), 0);
  });

  it('counts an error as "revalidate" when the old page was served', async () => {
    const { renderErrors, events, count } = setup();
    const res = new FakeResponse();
    renderErrors.track(res as unknown as ServerResponse, () => {
      renderErrors.report(failure('rid-2'), request('rid-2'), context);
    });
    res.finish(200);
    assert.equal(events()[0]?.['render_type'], 'revalidate');
    assert.equal(await count('revalidate'), 1);
  });

  it('counts a background re-render that fails after the response as "revalidate"', async () => {
    const { renderErrors, events, count } = setup();
    const res = new FakeResponse();
    // The timer runs in the async context of the request, like the background work of Next.js.
    const background = renderErrors.track(
      res as unknown as ServerResponse,
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            renderErrors.report(failure('rid-3'), request('rid-3'), context);
            resolve();
          }, 20),
        ),
    );
    res.finish(200);
    await background;
    assert.equal(events().length, 1);
    assert.equal(events()[0]?.['render_type'], 'revalidate');
    assert.equal(await count('revalidate'), 1);
  });

  it('counts an aborted request as "request"', async () => {
    const { renderErrors, count } = setup();
    const res = new FakeResponse();
    renderErrors.track(res as unknown as ServerResponse, () => {
      renderErrors.report(failure('rid-4'), request('rid-4'), context);
    });
    res.emit('close');
    assert.equal(await count('request'), 1);
  });

  it('logs the checked request id, never raw header text (D30, AUD-web-02)', () => {
    const { renderErrors, events } = setup();
    const res = new FakeResponse();
    const hostile = 'x" injected=1 <script>';
    renderErrors.track(res as unknown as ServerResponse, () => {
      renderErrors.report(failure('rid-5'), request(hostile), context);
    });
    res.finish(500);
    const logged = events()[0]?.['request_id'];
    assert.notEqual(logged, hostile);
    assert.match(String(logged), /^[0-9a-f-]{36}$/);
  });
});

// A stand-in for web's POST /internal/revalidate (TL decision D15) and for the CloudFront client, so
// cdn-invalidation tests control both steps and never call AWS.
import { AccessDenied, type CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';
import { closeServer, listen } from '@flashmart/telemetry';
import { createServer } from 'node:http';
import type { CloudFrontPort } from '../src/jobs/cdn-invalidation.ts';

export interface RevalidateRequest {
  authorization: string | undefined;
  requestId: string | undefined;
  body: unknown;
}

export interface FakeWeb {
  url: string;
  /** Statuses to answer, one per request; the last one repeats. */
  statuses: number[];
  requests: RevalidateRequest[];
  close(): Promise<void>;
}

export async function startFakeWeb(statuses: number[] = [200]): Promise<FakeWeb> {
  const fake: FakeWeb = { url: '', statuses, requests: [], close: () => closeServer(server) };
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    req.on('end', () => {
      const requestId = req.headers['x-request-id'];
      fake.requests.push({
        authorization: req.headers.authorization,
        requestId: typeof requestId === 'string' ? requestId : undefined,
        body: JSON.parse(text) as unknown,
      });
      const status = fake.statuses[fake.requests.length - 1] ?? fake.statuses.at(-1) ?? 200;
      const tags = (fake.requests.at(-1)?.body as { tags?: unknown }).tags;
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(status === 200 ? { revalidated: tags } : { error: 'failed' }));
    });
  });
  const { port } = await listen(server, 0, '127.0.0.1');
  fake.url = `http://127.0.0.1:${port}/internal/revalidate`;
  return fake;
}

export interface FakeCloudFront extends CloudFrontPort {
  commands: CreateInvalidationCommand[];
}

/** A URL on a port nothing listens on: the port was free a moment ago. */
export async function closedPortUrl(path = '/internal/revalidate'): Promise<string> {
  const server = createServer();
  const { port } = await listen(server, 0, '127.0.0.1');
  await closeServer(server);
  return `http://127.0.0.1:${port}${path}`;
}

/** `ok` answers like CloudFront (InProgress); `denied` throws the SDK's AccessDenied (GD-4). */
export function fakeCloudFront(mode: 'ok' | 'denied' = 'ok'): FakeCloudFront {
  const commands: CreateInvalidationCommand[] = [];
  return {
    commands,
    send(command) {
      commands.push(command);
      if (mode === 'denied') {
        return Promise.reject(
          new AccessDenied({
            message: 'User is not authorized to perform: cloudfront:CreateInvalidation',
            $metadata: { httpStatusCode: 403 },
          }),
        );
      }
      return Promise.resolve({
        $metadata: { httpStatusCode: 201 },
        Location: 'https://cloudfront.amazonaws.com/2020-05-31/distribution/E1/invalidation/I1',
        Invalidation: {
          Id: `I${commands.length}`,
          Status: 'InProgress',
          CreateTime: new Date(),
          InvalidationBatch: command.input.InvalidationBatch,
        },
      });
    },
  };
}

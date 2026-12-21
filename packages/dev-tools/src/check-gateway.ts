// Sends real requests to a running Caddy gateway (deploy/caddy/Caddyfile, plan S1-10) and checks the
// routes, request ids, forwarded headers, /internal, the origin secret, metrics and the admin API.
//   npm run check:gateway -- --url http://127.0.0.1:8080 --metrics-url http://127.0.0.1:9180
//   npm run check:gateway -- ... --stub-web 127.0.0.1:3000
// --stub-web runs a stand-in for web on that address (Caddy's WEB_UPSTREAM) while apps/web is not
// available, and adds the checks of what an upstream receives. When ORIGIN_VERIFY_SECRET is set in the
// environment it is sent as X-Origin-Verify and the 403 cases are checked; it is never printed.
// Exit code 0 when every check passes. Details: deploy/caddy/README.md.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { errorText, runGatewayChecks } from './gateway-checks.ts';
import { createSender, startStubWeb, type StubWeb } from './gateway-http.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:8080' },
    'metrics-url': { type: 'string', default: 'http://127.0.0.1:9180' },
    'admin-url': { type: 'string' },
    'stub-web': { type: 'string' },
  },
});

const gatewayUrl = new URL(values.url);
// Caddy's admin API listens on localhost:2019 unless the Caddyfile turns it off.
const adminUrl = values['admin-url'] ?? `http://${gatewayUrl.hostname}:2019`;
const originSecret = process.env['ORIGIN_VERIFY_SECRET'] || undefined;

let stub: StubWeb | undefined;
if (values['stub-web'] !== undefined) {
  const match = /^(.+):(\d+)$/.exec(values['stub-web']);
  if (!match?.[1] || !match[2]) {
    console.error('--stub-web needs host:port, for example 127.0.0.1:3000');
    process.exit(2);
  }
  try {
    stub = await startStubWeb(match[1], Number(match[2]));
  } catch (err) {
    console.error(`cannot start the stub web upstream on ${values['stub-web']}: ${errorText(err)}`);
    process.exit(2);
  }
}

console.log(`gateway ${gatewayUrl.origin}, metrics ${values['metrics-url']}, admin ${adminUrl}`);
console.log(
  `web upstream: ${stub ? `stub on ${values['stub-web']}` : 'real'}; origin secret: ${originSecret ? 'set' : 'not set'}`,
);

const results = await runGatewayChecks({
  send: createSender({ gatewayUrl: values.url, metricsUrl: values['metrics-url'], adminUrl }),
  gatewayHost: gatewayUrl.host,
  ...(stub ? { stubSeen: stub.seen } : {}),
  ...(originSecret ? { originSecret } : {}),
  newMarker: () => `gateway-check-${randomUUID()}`,
});
await stub?.close();

for (const result of results) {
  console.log(`${result.problems.length === 0 ? 'ok  ' : 'FAIL'} ${result.name}`);
  for (const problem of result.problems) {
    console.log(`       - ${problem}`);
  }
}
const failed = results.filter((result) => result.problems.length > 0).length;
console.log(`${results.length} checks, ${failed} failed.`);
process.exitCode = failed > 0 ? 1 : 0;

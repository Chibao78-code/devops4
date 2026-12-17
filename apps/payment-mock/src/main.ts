// payment-mock entry point.
//   npm run dev -w @flashmart/payment-mock    (reads ../../.env, restarts on change)
import {
  closeServer,
  createInternalServer,
  createLogger,
  exitOnFatalErrors,
  GracefulShutdown,
  Health,
  listen,
  loadConfigOrExit,
} from '@flashmart/telemetry';
import { createServer } from 'node:http';
import { createPaymentMock } from './app.ts';
import { paymentMockEnv } from './config.ts';

const config = loadConfigOrExit(paymentMockEnv, 'payment-mock');
const logger = createLogger({
  service: 'payment-mock',
  env: config.APP_ENV,
  version: config.VERSION,
  level: config.LOG_LEVEL,
});
exitOnFatalErrors(logger);

const mock = createPaymentMock({
  logger,
  version: config.VERSION,
  commit: config.GIT_SHA,
  appEnv: config.APP_ENV,
  chaosEnabled: config.CHAOS_ENABLED,
  chaosToken: config.CHAOS_TOKEN,
  secret: config.PAYMENT_HMAC_SECRET,
  callbackUrl: config.CALLBACK_URL,
  callbackTimeoutMs: config.CALLBACK_TIMEOUT_MS,
  callbackMaxAttempts: config.CALLBACK_MAX_ATTEMPTS,
  callbackRetryBaseMs: config.CALLBACK_RETRY_BASE_MS,
});

// No dependencies to check: ready until shutdown starts.
const health = new Health();
const server = createServer(mock.app);
const internal = createInternalServer({
  metrics: mock.metrics,
  health,
  logger,
  chaos: mock.chaos,
});

const shutdown = new GracefulShutdown({ logger, health });
shutdown.addServer(server);
// Retries still waiting are cancelled: their orders stay pending and expire (S1-07).
shutdown.onCleanup('callbacks', () => mock.callbacks.close());
shutdown.onCleanup('internal-server', () => closeServer(internal));
shutdown.listen();

await listen(internal, config.INTERNAL_PORT, config.BIND_HOST);
await listen(server, config.PORT, config.BIND_HOST);
logger.info(
  {
    event: 'service.started',
    port: config.PORT,
    internal_port: config.INTERNAL_PORT,
    chaos_enabled: mock.chaos.enabled,
  },
  'payment-mock started',
);

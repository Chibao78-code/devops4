// The Express app of the api: middleware order matters.
//   requestContext  request_id for every log line of the request (must be first)
//   httpTelemetry   RED metrics and the access log line
//   chaos           switches cache_errors and db_conn_leak (src/chaos.ts), inert unless enabled
//   routes          each route sets its Cache-Control policy (architecture.md section 6)
//   notFound, errorHandler  JSON errors with Cache-Control: no-store
import {
  httpTelemetry,
  requestContext,
  type Logger,
  type Metrics,
  type RoutedRequest,
} from '@flashmart/telemetry';
import express, { type Express } from 'express';
import type { AdminAuth } from './admin-auth.ts';
import type { AdminProducts } from './admin-products.ts';
import type { ApiChaos } from './chaos.ts';
import type { Catalog } from './catalog.ts';
import type { ClientIpResolver } from './client-ip.ts';
import { errorHandler, notFound } from './http.ts';
import type { Orders } from './orders.ts';
import type { Payments } from './payments.ts';
import { adminRoutes } from './routes/admin.ts';
import { orderRoutes } from './routes/orders.ts';
import { paymentRoutes } from './routes/payments.ts';
import { productRoutes } from './routes/products.ts';

export interface AppDeps {
  logger: Logger;
  metrics: Metrics;
  catalog: Catalog;
  orders: Orders;
  payments: Payments;
  adminAuth: AdminAuth;
  adminProducts: AdminProducts;
  /** The real client IP behind Caddy and CloudFront, for the rate limits (S1-08 BR-A20). */
  clientIp: ClientIpResolver;
  /** Chaos switches of architecture.md section 8; absent in tests that do not need them. */
  chaos?: ApiChaos;
  /** Extra HTTP metric labels: only the GD-5 image sets them (src/chaos-variant.ts). */
  httpLabels?: (req: RoutedRequest) => Record<string, string>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestContext());
  app.use(
    httpTelemetry({
      metrics: deps.metrics,
      logger: deps.logger,
      ...(deps.httpLabels === undefined ? {} : { extraLabels: deps.httpLabels }),
    }),
  );
  if (deps.chaos !== undefined) app.use(deps.chaos.middleware());

  app.use(productRoutes(deps.catalog));
  app.use(orderRoutes(deps.orders, deps.clientIp));
  app.use(paymentRoutes(deps.payments));
  app.use(
    adminRoutes({
      auth: deps.adminAuth,
      products: deps.adminProducts,
      clientIp: deps.clientIp,
      logger: deps.logger,
    }),
  );

  app.use(notFound);
  app.use(errorHandler(deps.logger));
  return app;
}

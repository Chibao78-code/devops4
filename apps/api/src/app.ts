// The Express app of the api: middleware order matters.
//   requestContext  request_id for every log line of the request (must be first)
//   httpTelemetry   RED metrics and the access log line
//   routes          each route sets its Cache-Control policy (architecture.md section 6)
//   notFound, errorHandler  JSON errors with Cache-Control: no-store
import { httpTelemetry, requestContext, type Logger, type Metrics } from '@flashmart/telemetry';
import express, { type Express } from 'express';
import type { Catalog } from './catalog.ts';
import { errorHandler, notFound } from './http.ts';
import type { Orders } from './orders.ts';
import type { Payments } from './payments.ts';
import { orderRoutes } from './routes/orders.ts';
import { paymentRoutes } from './routes/payments.ts';
import { productRoutes } from './routes/products.ts';

export interface AppDeps {
  logger: Logger;
  metrics: Metrics;
  catalog: Catalog;
  orders: Orders;
  payments: Payments;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestContext());
  app.use(httpTelemetry({ metrics: deps.metrics, logger: deps.logger }));

  app.use(productRoutes(deps.catalog));
  app.use(orderRoutes(deps.orders));
  app.use(paymentRoutes(deps.payments));

  app.use(notFound);
  app.use(errorHandler(deps.logger));
  return app;
}

// Order routes: never cached (architecture.md section 6).
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { ClientIpResolver } from '../client-ip.ts';
import { bodyParserError, CACHE_CONTROL, cacheControl, HttpError } from '../http.ts';
import { orderRequestSchema, type Orders } from '../orders.ts';
import { idSchema } from './products.ts';

export function orderRoutes(orders: Orders, clientIp: ClientIpResolver): Router {
  const router = Router();
  const noStore = cacheControl(CACHE_CONTROL.private);
  const json = express.json({ limit: '16kb' });
  // A body that cannot be read (bad JSON, over 16 KiB) is a refused checkout too: counted and logged
  // as checkout.rejected with reason invalid, like invalid_order, with the same answer (BUG-004).
  const readOrder = (req: Request, res: Response, next: NextFunction): void => {
    json(req, res, (err?: unknown) => {
      const unreadable = err === undefined ? undefined : bodyParserError(err);
      next(
        unreadable === undefined
          ? err
          : orders.reject('invalid', unreadable.status, unreadable.code),
      );
    });
  };

  router.post('/api/orders', noStore, readOrder, async (req, res) => {
    const parsed = orderRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      // Paths and messages only: request values never reach the response or the logs.
      throw orders.reject('invalid', 400, 'invalid_order', {
        problems: parsed.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`),
      });
    }
    // Only a valid order counts against the rate limits (S1-08 BR-A23), before any stock moves.
    await orders.admit(parsed.data, clientIp.forRequest(req));
    const placed = await orders.place(parsed.data);
    res.status(201).location(`/api/orders/${placed.order_id}`).json(placed);
  });

  router.get('/api/orders/:id', noStore, async (req, res) => {
    const id = idSchema.safeParse(req.params.id);
    const order = id.success ? await orders.get(id.data) : undefined;
    if (order === undefined) {
      throw new HttpError(404, 'order_not_found');
    }
    res.json(order);
  });

  return router;
}

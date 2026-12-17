// Gateway callback. express.raw keeps the exact bytes: the signature covers the raw body, and
// re-serialising parsed JSON could change it.
import express, { Router } from 'express';
import { CACHE_CONTROL, cacheControl } from '../http.ts';
import { SIGNATURE_HEADER, type Payments } from '../payments.ts';

export function paymentRoutes(payments: Payments): Router {
  const router = Router();

  router.post(
    '/api/payments/callback',
    cacheControl(CACHE_CONTROL.private),
    express.raw({ type: 'application/json', limit: '16kb' }),
    async (req, res) => {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const payload = payments.parseSignedCallback(body, req.get(SIGNATURE_HEADER));
      res.json({ result: await payments.handle(payload) });
    },
  );

  return router;
}

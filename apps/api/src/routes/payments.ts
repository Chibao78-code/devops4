// Gateway callback (docs/specs/payments-and-jobs.md section 4.3). express.raw keeps the exact bytes:
// the signature covers the raw body, and re-serialising parsed JSON could change it. A body over
// 16 KiB is refused with 413 before anything else (BR-P23 step 1), whatever its Content-Type: with
// type 'application/json' only, any other body was never read and got 401 even over 16 KiB
// (AUD-backend-04).
import express, { Router } from 'express';
import { CACHE_CONTROL, cacheControl } from '../http.ts';
import {
  ATTEMPT_HEADER,
  attemptFrom,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  type Payments,
} from '../payments.ts';

export function paymentRoutes(payments: Payments): Router {
  const router = Router();

  router.post(
    '/api/payments/callback',
    cacheControl(CACHE_CONTROL.private),
    express.raw({ type: () => true, limit: '16kb' }),
    async (req, res) => {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const signed = payments.verify(body, {
        timestamp: req.get(TIMESTAMP_HEADER),
        signature: req.get(SIGNATURE_HEADER),
      });
      if (!signed) {
        // The same body for every reason, without even the request id (BR-P24).
        res.status(401).json({ error: 'invalid_signature' });
        return;
      }
      const payload = payments.parse(body);
      const attempt = attemptFrom(req.get(ATTEMPT_HEADER));
      res.json({ result: await payments.handle(payload, { attempt }) });
    },
  );

  return router;
}

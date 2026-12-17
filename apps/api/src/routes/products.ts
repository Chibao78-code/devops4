// Public product routes. Routes are registered with their full path so the `route` metric label
// stays complete when an error leaves the router (packages/telemetry/src/http.ts).
import { Router } from 'express';
import { z } from 'zod';
import type { Catalog } from '../catalog.ts';
import { CACHE_CONTROL, cacheControl, HttpError } from '../http.ts';

/** Any 8-4-4-4-12 hex string, the format PostgreSQL accepts for uuid. */
export const idSchema = z.guid();

export function productRoutes(catalog: Catalog): Router {
  const router = Router();

  router.get('/api/public/products', cacheControl(CACHE_CONTROL.productList), async (_req, res) => {
    res.json({ products: await catalog.listProducts() });
  });

  router.get(
    '/api/public/products/:id',
    cacheControl(CACHE_CONTROL.productDetail),
    async (req, res) => {
      const id = idSchema.safeParse(req.params.id);
      const product = id.success ? await catalog.getProduct(id.data) : undefined;
      if (product === undefined) {
        throw new HttpError(404, 'product_not_found');
      }
      res.json(product);
    },
  );

  return router;
}

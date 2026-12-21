// Admin routes (docs/specs/S1-08-admin-rate-limit-audit.md section 3.1). Never cached, errors included.
// Login counts the client IP before reading the body (BR-A24). Every other route checks the token
// before reading the body (section 3.1), so a request without a token costs no JSON parsing.
import { routeLabel, type Logger } from '@flashmart/telemetry';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { AdminActor, AdminAuth } from '../admin-auth.ts';
import {
  flashSaleRequestSchema,
  flashSaleTimeProblems,
  productPatchSchema,
  type AdminProducts,
} from '../admin-products.ts';
import type { ClientIpResolver } from '../client-ip.ts';
import { CACHE_CONTROL, cacheControl, HttpError, invalidRequest, problemsOf } from '../http.ts';
import { idSchema } from './products.ts';

/** Admin request bodies are tiny; anything bigger is refused with 413 before parsing. */
export const ADMIN_BODY_LIMIT = '4kb';

export interface AdminRoutesDeps {
  auth: AdminAuth;
  products: AdminProducts;
  clientIp: ClientIpResolver;
  logger: Logger;
}

/** The actor that requireAdmin stored for this request. */
function actorOf(res: Response): AdminActor {
  const actor = res.locals['admin'] as AdminActor | undefined;
  if (actor === undefined) throw new Error('admin route without requireAdmin');
  return actor;
}

export function adminRoutes({ auth, products, clientIp, logger }: AdminRoutesDeps): Router {
  const router = Router();
  const noStore = cacheControl(CACHE_CONTROL.private);
  const json = express.json({ limit: ADMIN_BODY_LIMIT });

  /** BR-A12: 401 with WWW-Authenticate: Bearer unless the request carries a valid admin token. */
  const requireAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const result = await auth.authenticate(req.get('authorization'));
    if (!result.ok) {
      logger.warn(
        { event: 'admin.auth.rejected', reason: result.reason, route: routeLabel(req) },
        'admin.auth.rejected',
      );
      throw new HttpError(401, 'unauthorized', {}, { 'www-authenticate': 'Bearer' });
    }
    res.locals['admin'] = result.actor;
    next();
  };

  router.post(
    '/api/admin/login',
    noStore,
    async (req: Request, _res: Response, next: NextFunction) => {
      await auth.admitLogin(clientIp.forRequest(req));
      next();
    },
    // A body that cannot be read still counts once, as invalid.
    (req: Request, res: Response, next: NextFunction) => {
      json(req, res, (err?: unknown) => {
        if (err !== undefined) auth.countUnreadableLogin();
        next(err);
      });
    },
    async (req, res) => {
      res.json(await auth.login(req.body));
    },
  );

  router.get('/api/admin/products', noStore, requireAdmin, async (_req, res) => {
    res.json({ products: await products.list() });
  });

  router.patch('/api/admin/products/:id', noStore, requireAdmin, json, async (req, res) => {
    const id = idSchema.safeParse(req.params['id']);
    if (!id.success) throw new HttpError(404, 'product_not_found');
    const patch = productPatchSchema.safeParse(req.body);
    if (!patch.success) throw invalidRequest(problemsOf(patch.error.issues));
    res.json(await products.update(id.data.toLowerCase(), patch.data, actorOf(res)));
  });

  router.post('/api/admin/flash-sales', noStore, requireAdmin, json, async (req, res) => {
    const parsed = flashSaleRequestSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequest(problemsOf(parsed.error.issues));
    const problems = flashSaleTimeProblems(parsed.data, Date.now());
    if (problems.length > 0) throw invalidRequest(problems);
    res.status(201).json(await products.createFlashSale(parsed.data, actorOf(res)));
  });

  return router;
}

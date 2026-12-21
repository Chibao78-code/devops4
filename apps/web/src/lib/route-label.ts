// The `route` label of the web app port (docs/specs/S1-09-web.md section 3.3). Label values are
// route templates, never real paths, so ids never become label values (architecture.md 7.1).

export const UNMATCHED_ROUTE = 'unmatched';

const EXACT = new Map<string, string>([
  ['/', '/'],
  ['/checkout', '/checkout'],
  ['/admin', '/admin'],
  ['/internal/revalidate', '/internal/revalidate'],
  ['/favicon.ico', '/favicon.ico'],
]);

const PATTERNS: [RegExp, string][] = [
  [/^\/products\/[^/]+$/, '/products/:id'],
  [/^\/orders\/[^/]+$/, '/orders/:id'],
  [/^\/_next\/static\//, '/_next/static/*'],
  [/^\/images\//, '/images/*'],
];

/**
 * Route template of a request target such as `/products/<uuid>?_rsc=1`. The query is ignored, so
 * client-side navigation requests of Next.js count as the page they load.
 */
export function routeTemplate(target: string | undefined): string {
  const path = pathOf(target ?? '/');
  const exact = EXACT.get(path);
  if (exact !== undefined) return exact;
  for (const [pattern, label] of PATTERNS) {
    if (pattern.test(path)) return label;
  }
  return UNMATCHED_ROUTE;
}

function pathOf(target: string): string {
  const end = target.search(/[?#]/);
  const path = end === -1 ? target : target.slice(0, end);
  // A trailing slash is redirected by Next.js; label the redirect like the page it points to.
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

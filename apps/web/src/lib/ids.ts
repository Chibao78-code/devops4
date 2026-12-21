// Identifier formats checked before any api call (docs/specs/S1-09-web.md BR-W01, BR-W31, BR-W40).

/** A lowercase UUID, the form the api returns for product and order ids. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * `pay_url` of a new order must stay on this origin, `/pay/<session id>` (BR-W33). Anything else is
 * refused, so a wrong or tampered answer cannot send the buyer to a foreign site.
 */
const PAY_URL_PATTERN = /^\/pay\/[0-9a-f-]{36}$/;

export function isPayUrl(value: unknown): value is string {
  return typeof value === 'string' && PAY_URL_PATTERN.test(value);
}

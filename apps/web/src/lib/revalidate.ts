// The revalidate contract between the worker and web (TL decision D15, docs/specs/S1-09-web.md
// BR-W73): Bearer REVALIDATE_TOKEN and a body {"tags": ["product:<uuid>", ...]}. Shared by the
// internal port (9401) and the Route Handler it forwards to, so both check exactly the same rules.
import { createHash, timingSafeEqual } from 'node:crypto';

export const MAX_REVALIDATE_BODY_BYTES = 4 * 1024;
export const MAX_REVALIDATE_TAGS = 10;
export const MIN_REVALIDATE_TOKEN_LENGTH = 16;

const PRODUCT_TAG = /^product:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Cache tag of a product page and of its api data (BR-W02). */
export function productTag(productId: string): string {
  return `product:${productId}`;
}

/** The token of an `Authorization: Bearer <token>` header, or undefined. */
export function bearerToken(header: string | null | undefined): string | undefined {
  const match = /^Bearer (\S+)$/i.exec(header ?? '');
  return match?.[1];
}

/**
 * Compares the SHA-256 of both strings with `timingSafeEqual`: the two buffers always have the same
 * length, so neither the result nor the time taken tells anything about the expected token.
 */
export function tokenMatches(presented: string | undefined, expected: string): boolean {
  if (presented === undefined) return false;
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(presented), digest(expected));
}

export type RevalidateBody = { ok: true; tags: string[] } | { ok: false; problems: string[] };

/**
 * Validates the raw body: JSON object with exactly one field `tags`, an array of 1 to 10 distinct
 * product tags. Problems name the field and the rule, never the value received.
 */
export function parseRevalidateBody(raw: string): RevalidateBody {
  if (Buffer.byteLength(raw, 'utf8') > MAX_REVALIDATE_BODY_BYTES) {
    return { ok: false, problems: [`body: larger than ${MAX_REVALIDATE_BODY_BYTES} bytes`] };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, problems: ['body: not valid JSON'] };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, problems: ['body: expected a JSON object'] };
  }
  const problems: string[] = [];
  const extra = Object.keys(body).filter((key) => key !== 'tags');
  if (extra.length > 0) problems.push('body: only the field "tags" is allowed');

  const tags = (body as { tags?: unknown }).tags;
  if (!Array.isArray(tags)) {
    problems.push('tags: expected an array');
  } else {
    if (tags.length < 1 || tags.length > MAX_REVALIDATE_TAGS) {
      problems.push(`tags: expected 1 to ${MAX_REVALIDATE_TAGS} tags`);
    }
    tags.forEach((tag: unknown, index) => {
      if (typeof tag !== 'string' || !PRODUCT_TAG.test(tag)) {
        problems.push(`tags.${index}: expected product:<lowercase uuid>`);
      }
    });
    if (new Set(tags).size !== tags.length) problems.push('tags: each tag may appear only once');
  }
  return problems.length === 0 ? { ok: true, tags: tags as string[] } : { ok: false, problems };
}

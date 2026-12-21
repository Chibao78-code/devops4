// The Route Handler the internal port forwards POST /internal/revalidate to (docs/specs/S1-09-web.md
// BR-W74): revalidateTag only works inside a Route Handler or a Server Function. It checks the token
// and the body again. Without the right Bearer token every method answers 404, so from outside the
// route looks like it does not exist (BR-W75); Caddy also answers 404 for /internal/* (S1-10).
import { revalidateTag } from 'next/cache';
import { notFound } from 'next/navigation';
import { bearerToken, parseRevalidateBody, tokenMatches } from '../../../lib/revalidate.ts';
import { findRuntime } from '../../../server/runtime.ts';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store' };

export async function POST(request: Request): Promise<Response> {
  const runtime = findRuntime();
  const token = bearerToken(request.headers.get('authorization'));
  if (runtime === undefined || !tokenMatches(token, runtime.config.REVALIDATE_TOKEN)) notFound();

  const parsed = parseRevalidateBody(await request.text());
  if (!parsed.ok) {
    return Response.json(
      { error: 'invalid_request', problems: parsed.problems },
      { status: 400, headers: NO_STORE },
    );
  }
  // expire 0: the next request for a tagged page waits for fresh data instead of getting the old
  // page while it re-renders (revalidateTag.md, payments-and-jobs.md section 6.5).
  for (const tag of parsed.tags) revalidateTag(tag, { expire: 0 });
  return Response.json({ revalidated: parsed.tags }, { headers: NO_STORE });
}

function notFoundForOtherMethods(): never {
  notFound();
}

export {
  notFoundForOtherMethods as DELETE,
  notFoundForOtherMethods as GET,
  notFoundForOtherMethods as HEAD,
  notFoundForOtherMethods as OPTIONS,
  notFoundForOtherMethods as PATCH,
  notFoundForOtherMethods as PUT,
};

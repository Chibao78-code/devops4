// The id an error page shows (docs/specs/S1-09-web.md BR-W51). An api failure while rendering has
// the request id as its digest; any other server error has a digest made by Next.js, which the
// page.render_failed log line maps back to the request id (BR-W54).
export function errorDigest(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('digest' in error)) return undefined;
  return typeof error.digest === 'string' && error.digest !== '' ? error.digest : undefined;
}

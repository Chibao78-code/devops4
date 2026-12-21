// Next.js calls register() once when a server starts, and onRequestError() for every server error
// (node_modules/next/dist/docs/app/api-reference/file-conventions/instrumentation.md).
import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  // Only the Node.js server, and never while `next build` prerenders: a build needs no config.
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  if (process.env['NEXT_PHASE'] === 'phase-production-build') return;
  const { startWebRuntime } = await import('./server/start.ts');
  await startWebRuntime();
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  const { findRuntime } = await import('./server/runtime.ts');
  findRuntime()?.renderErrors.report(error, request, context);
};

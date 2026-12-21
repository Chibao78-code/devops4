'use client';

// Error page of every route below the root layout (docs/specs/S1-09-web.md BR-W51). It shows the
// error digest as the request id. "Thử lại" reloads the page: a plain request, like every link here.
import { ErrorNotice } from '../components/error-notice.tsx';
import { errorDigest } from '../lib/error-digest.ts';

export default function ErrorPage({ error }: { error: unknown; retry: () => void }) {
  return (
    <ErrorNotice
      message="Đã có lỗi xảy ra, vui lòng thử lại."
      requestId={errorDigest(error)}
      onRetry={() => window.location.reload()}
    />
  );
}

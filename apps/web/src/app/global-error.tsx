'use client';

// Replaces the root layout when the layout itself fails (docs/specs/S1-09-web.md BR-W51). It renders
// its own document, so it imports the styles again.
import { ErrorNotice } from '../components/error-notice.tsx';
import { errorDigest } from '../lib/error-digest.ts';
import './globals.css';

export default function GlobalError({ error }: { error: unknown; retry: () => void }) {
  return (
    <html lang="vi">
      <body>
        <main className="page">
          <title>Lỗi | FlashMart</title>
          <ErrorNotice
            message="Đã có lỗi xảy ra, vui lòng thử lại."
            requestId={errorDigest(error)}
            onRetry={() => window.location.reload()}
          />
        </main>
      </body>
    </html>
  );
}

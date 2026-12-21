import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AdminApp } from '../../components/admin/admin-app.tsx';

// A client page (docs/specs/S1-09-web.md BR-W60 to BR-W67): no cookie, the session lives in
// sessionStorage of the tab. next.config.ts adds X-Frame-Options and Referrer-Policy for /admin.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Quản trị',
  robots: { index: false, follow: false },
};

export default function AdminPage() {
  return (
    <>
      <h1>Quản trị</h1>
      <Suspense fallback={<p className="muted">Đang tải…</p>}>
        <AdminApp />
      </Suspense>
    </>
  );
}

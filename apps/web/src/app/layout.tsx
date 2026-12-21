import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'FlashMart', template: '%s | FlashMart' },
  description: 'FlashMart: cửa hàng flash sale (dự án học observability).',
};

// Links are plain <a> on purpose: every page load is a normal HTML GET with the Cache-Control of
// architecture.md section 6, and no client-side navigation request (?_rsc=) reaches the CDN.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>
        <header className="site-header">
          <a href="/" className="brand">
            FlashMart
          </a>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}

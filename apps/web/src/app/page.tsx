import { Suspense } from 'react';
import { ProductList } from '../components/product-list.tsx';

// A static shell, prerendered at build time and kept 30 s (docs/specs/S1-09-web.md BR-W03). The
// browser loads the list itself: the build has no api, and a page prerendered without products
// would stay on the CDN after every deploy (A-02, TL decision D25).
export const revalidate = 30;

export default function HomePage() {
  return (
    <>
      <h1>Sản phẩm</h1>
      <Suspense fallback={<p className="muted">Đang tải sản phẩm…</p>}>
        <ProductList />
      </Suspense>
    </>
  );
}

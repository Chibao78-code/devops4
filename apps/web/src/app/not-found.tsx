import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Không tìm thấy trang' };

// Every unknown path and every notFound() (docs/specs/S1-09-web.md BR-W52).
export default function NotFound() {
  return (
    <div className="notice">
      <h1>Không tìm thấy trang</h1>
      <p>
        <a href="/">Về trang chủ</a>
      </p>
    </div>
  );
}

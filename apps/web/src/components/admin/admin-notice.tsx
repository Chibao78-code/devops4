'use client';

import type { AdminNotice } from '../../lib/admin.ts';

/** Result of the last admin action; errors carry the request id (BR-W67, BR-W50). */
export function AdminNoticeView({ notice }: { notice: AdminNotice | undefined }) {
  if (notice === undefined) return null;
  return (
    <div className={`notice ${notice.tone}`} role={notice.tone === 'success' ? 'status' : 'alert'}>
      <p data-testid="admin-message">{notice.text}</p>
      {notice.requestId !== undefined && (
        <p className="muted">
          Mã yêu cầu: <code data-testid="request-id">{notice.requestId}</code>
        </p>
      )}
    </div>
  );
}

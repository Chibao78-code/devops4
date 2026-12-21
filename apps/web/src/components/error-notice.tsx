'use client';

// Every error message of a browser call shows the request id, a retry button and a link home
// (docs/specs/S1-09-web.md BR-W50), so a buyer can report the id and support can find the logs.
import type { ReactNode } from 'react';

export interface ErrorNoticeProps {
  message: string;
  requestId?: string | undefined;
  onRetry?: (() => void) | undefined;
  retryLabel?: string;
  /** Extra content, e.g. a link to the order. */
  children?: ReactNode;
}

export function ErrorNotice({
  message,
  requestId,
  onRetry,
  retryLabel = 'Thử lại',
  children,
}: ErrorNoticeProps) {
  return (
    <div className="notice error" role="alert">
      <p data-testid="error-message">{message}</p>
      {children}
      {requestId !== undefined && (
        <p className="muted">
          Mã yêu cầu: <code data-testid="request-id">{requestId}</code>
        </p>
      )}
      <div className="actions">
        {onRetry !== undefined && (
          <button type="button" className="secondary" onClick={onRetry}>
            {retryLabel}
          </button>
        )}
        <a href="/">Về trang chủ</a>
      </div>
    </div>
  );
}

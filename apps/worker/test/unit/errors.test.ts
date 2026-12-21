import { AccessDenied } from '@aws-sdk/client-cloudfront';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { errorCode, HttpStatusError } from '../../src/errors.ts';

function withFields(message: string, fields: Record<string, unknown>): Error {
  return Object.assign(new Error(message), fields);
}

describe('errorCode (spec section 7.2)', () => {
  it('names HTTP answers, timeouts, SMTP refusals, network and AWS errors', () => {
    const cases: [unknown, string][] = [
      [new HttpStatusError('web revalidate', 500), 'http_500'],
      [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), 'timeout'],
      [withFields('Request aborted', { name: 'AbortError' }), 'timeout'],
      // fetch: TypeError('fetch failed') with the system error as cause
      [
        new TypeError('fetch failed', { cause: withFields('connect', { code: 'ECONNREFUSED' }) }),
        'ECONNREFUSED',
      ],
      // nodemailer replaces a socket error's code and keeps the system code in originalCode
      [
        withFields('connect ECONNREFUSED', { code: 'ESOCKET', originalCode: 'ECONNREFUSED' }),
        'ECONNREFUSED',
      ],
      [withFields('Greeting never received', { code: 'ETIMEDOUT' }), 'ETIMEDOUT'],
      [withFields('Mailbox unavailable', { code: 'EENVELOPE', responseCode: 550 }), 'smtp_550'],
      [new AccessDenied({ message: 'denied', $metadata: {} }), 'AccessDenied'],
      [new Error('something else'), 'unknown'],
      ['not an error', 'unknown'],
    ];
    for (const [err, expected] of cases) {
      assert.equal(errorCode(err), expected, String(err));
    }
  });
});

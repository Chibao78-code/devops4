import { confirmationEmailJob } from '@flashmart/jobs';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sendEmail, type Mailer, type OutgoingEmail } from '../../src/jobs/email.ts';
import { composeConfirmation, formatVietnamTime, formatVnd } from '../../src/jobs/order-paid.ts';
import { memoryLogger } from '../helpers.ts';

const orderId = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const from = 'FlashMart <no-reply@flashmart.test>';

function fakeMailer(failWith?: Error): Mailer & { sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    sent,
    sendMail(message) {
      if (failWith !== undefined) return Promise.reject(failWith);
      sent.push(message);
      return Promise.resolve({});
    },
    close: () => undefined,
  };
}

const { data: email } = confirmationEmailJob({
  orderId,
  to: 'customer@flashmart.test',
  subject: `FlashMart: đơn hàng ${orderId} đã thanh toán`,
  text: 'Nội dung',
});

describe('composeConfirmation (BR-P78)', () => {
  it('has the order id, every line, the vi-VN total, the Vietnam time and the notice', () => {
    const paidAt = new Date('2026-12-21T03:04:05.000Z');
    const { subject, text } = composeConfirmation({
      id: orderId,
      totalVnd: 5_970_000,
      paidAt,
      items: [
        { name: 'Smart Watch Lite', quantity: 2, unitPriceVnd: 1_990_000 },
        { name: 'Power Bank Plus', quantity: 5, unitPriceVnd: 398_000 },
      ],
    });
    assert.equal(subject, `FlashMart: đơn hàng ${orderId} đã thanh toán`);
    assert.ok(subject.length <= 200);
    assert.match(text, new RegExp(`Mã đơn hàng: ${orderId}`));
    assert.ok(text.includes(`- Smart Watch Lite × 2: ${formatVnd(1_990_000)}`), text);
    assert.ok(text.includes(`- Power Bank Plus × 5: ${formatVnd(398_000)}`), text);
    assert.ok(text.includes(`Tổng cộng: ${formatVnd(5_970_000)}`), text);
    assert.ok(text.includes(formatVietnamTime(paidAt)), text);
    assert.ok(text.includes('Email giả lập, không có giao dịch thật'), text);
    // vi-VN groups thousands with dots; Asia/Ho_Chi_Minh is UTC+7, so 03:04:05Z is 10:04:05.
    assert.match(formatVnd(5_970_000), /^5\.970\.000\s₫$/u);
    assert.match(formatVietnamTime(paidAt), /10:04:05/);
    assert.match(formatVietnamTime(paidAt), /21\/12\/2026/);
  });
});

describe('sendEmail (BR-P80, BR-P81)', () => {
  it('sends with the payload Message-ID and logs email.sent without address, subject or text', async () => {
    const log = memoryLogger();
    const mailer = fakeMailer();
    const result = await sendEmail({ mailer, logger: log.logger, from }, email, {
      number: 1,
      max: 8,
      willRetry: true,
    });
    assert.deepEqual(result, { result: 'sent' });
    assert.deepEqual(mailer.sent, [
      {
        from,
        to: 'customer@flashmart.test',
        subject: email.subject,
        text: email.text,
        messageId: `<order-confirmation-${orderId}@flashmart.test>`,
      },
    ]);
    const [sent] = log.events('email.sent');
    assert.equal(sent?.['order_id'], orderId);
    assert.equal(sent?.['kind'], 'order_confirmation');
    assert.equal(sent?.['message_id'], `<order-confirmation-${orderId}@flashmart.test>`);
    assert.equal(sent?.['attempt'], 1);
    const written = JSON.stringify(log.lines());
    assert.doesNotMatch(written, /customer@flashmart\.test/);
    assert.doesNotMatch(written, /Nội dung/);
    assert.doesNotMatch(written, /đã thanh toán/);
  });

  it('logs email.failed with error_code and will_retry, then rethrows', async () => {
    const log = memoryLogger();
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1025'), {
      code: 'ESOCKET',
      originalCode: 'ECONNREFUSED',
    });
    const mailer = fakeMailer(refused);
    const deps = { mailer, logger: log.logger, from };
    await assert.rejects(sendEmail(deps, email, { number: 1, max: 8, willRetry: true }), /ECONN/);
    await assert.rejects(sendEmail(deps, email, { number: 8, max: 8, willRetry: false }), /ECONN/);
    const [first, last] = log.events('email.failed');
    assert.equal(first?.['level'], 'warn');
    assert.equal(first?.['will_retry'], true);
    assert.equal(first?.['error_code'], 'ECONNREFUSED');
    assert.equal(last?.['level'], 'error');
    assert.equal(last?.['will_retry'], false);
    assert.equal(last?.['attempt'], 8);
  });
});

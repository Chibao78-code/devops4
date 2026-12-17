import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  alertChannelProblems,
  describeSecret,
  healthchecksLogUrl,
  isHealthchecksPingUrl,
} from '../src/alert-channels.ts';

// Fake values with the right shape. Not real credentials.
const fakeToken = `123456789:${'A'.repeat(35)}`;
const fakeUuidUrl = 'https://hc-ping.com/00000000-0000-4000-8000-000000000000';

describe('alertChannelProblems', () => {
  it('accepts a bot token, a group chat id and a ping URL', () => {
    assert.deepEqual(
      alertChannelProblems({
        TELEGRAM_BOT_TOKEN: fakeToken,
        TELEGRAM_CHAT_ID: '-1001234567890',
        HEALTHCHECKS_PING_URL: fakeUuidUrl,
      }),
      [],
    );
  });

  it('reports every empty value', () => {
    const problems = alertChannelProblems({});
    assert.equal(problems.length, 3);
    assert.match(problems[0] ?? '', /TELEGRAM_BOT_TOKEN is empty/);
    assert.match(problems[1] ?? '', /TELEGRAM_CHAT_ID is empty/);
    assert.match(problems[2] ?? '', /HEALTHCHECKS_PING_URL is empty/);
  });

  it('rejects malformed values and private chats', () => {
    const problems = alertChannelProblems({
      TELEGRAM_BOT_TOKEN: 'not-a-token',
      TELEGRAM_CHAT_ID: '123456',
      HEALTHCHECKS_PING_URL: 'http://hc-ping.com/abc',
    });
    assert.equal(problems.length, 3);
    assert.match(problems[0] ?? '', /does not look like a bot token/);
    assert.match(problems[1] ?? '', /private chat/);
    assert.match(problems[2] ?? '', /must look like/);
  });

  it('never includes the token in a message', () => {
    const problems = alertChannelProblems({ TELEGRAM_BOT_TOKEN: `${fakeToken}!` });
    assert.ok(problems.every((problem) => !problem.includes(fakeToken)));
  });
});

describe('healthchecks.io URLs', () => {
  it('accepts UUID and slug ping URLs', () => {
    assert.ok(isHealthchecksPingUrl(fakeUuidUrl));
    assert.ok(
      isHealthchecksPingUrl('https://hc-ping.com/fqOOd6-F4MMNuCEnzTU01w/alertmanager-watchdog'),
    );
    assert.ok(!isHealthchecksPingUrl('https://example.com/00000000-0000-4000-8000-000000000000'));
  });

  it('builds the log signal URL', () => {
    assert.equal(healthchecksLogUrl(`${fakeUuidUrl}/`), `${fakeUuidUrl}/log`);
  });
});

describe('describeSecret', () => {
  it('shows the length only', () => {
    assert.equal(describeSecret(fakeToken), 'set (45 characters)');
    assert.equal(describeSecret(''), 'empty');
    assert.equal(describeSecret(undefined), 'empty');
  });
});

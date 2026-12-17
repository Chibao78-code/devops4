// Validation of the alert channel settings in .env (plan S0-10). Never returns or logs secret values.

export interface AlertChannelEnv {
  TELEGRAM_BOT_TOKEN?: string | undefined;
  TELEGRAM_CHAT_ID?: string | undefined;
  HEALTHCHECKS_PING_URL?: string | undefined;
}

/** Problems with the values themselves, before any network call. Empty means the format is valid. */
export function alertChannelProblems(env: AlertChannelEnv): string[] {
  const problems: string[] = [];
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
  const chatId = env.TELEGRAM_CHAT_ID?.trim() ?? '';
  const pingUrl = env.HEALTHCHECKS_PING_URL?.trim() ?? '';

  if (token === '') {
    problems.push('TELEGRAM_BOT_TOKEN is empty (BotFather gives it after /newbot)');
  } else if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
    problems.push('TELEGRAM_BOT_TOKEN does not look like a bot token (<digits>:<35 characters>)');
  }

  if (chatId === '') {
    problems.push('TELEGRAM_CHAT_ID is empty (see docs/setup/alert-channels.md, step 3)');
  } else if (!/^-?\d+$/.test(chatId)) {
    problems.push('TELEGRAM_CHAT_ID must be a number');
  } else if (!chatId.startsWith('-')) {
    problems.push(
      'TELEGRAM_CHAT_ID is a private chat (positive id); alerts go to a group, whose id is negative',
    );
  }

  if (pingUrl === '') {
    problems.push(
      'HEALTHCHECKS_PING_URL is empty (copy it from the check page on healthchecks.io)',
    );
  } else if (!isHealthchecksPingUrl(pingUrl)) {
    problems.push(
      'HEALTHCHECKS_PING_URL must look like https://hc-ping.com/<uuid> or https://hc-ping.com/<ping-key>/<slug>',
    );
  }
  return problems;
}

export function isHealthchecksPingUrl(value: string): boolean {
  const uuid =
    /^https:\/\/hc-ping\.com\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const slug = /^https:\/\/hc-ping\.com\/[A-Za-z0-9_-]{22}\/[a-z0-9_-]+$/;
  return uuid.test(value) || slug.test(value);
}

/** URL of the healthchecks.io "log" signal: records an event without changing the check status. */
export function healthchecksLogUrl(pingUrl: string): string {
  return `${pingUrl.replace(/\/+$/, '')}/log`;
}

/** Short description of a secret for output, without its value. */
export function describeSecret(value: string | undefined): string {
  return value && value.trim() !== '' ? `set (${value.trim().length} characters)` : 'empty';
}

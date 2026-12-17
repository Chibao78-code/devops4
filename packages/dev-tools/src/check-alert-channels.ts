// Checks the alert channels configured in .env (plan S0-10). Prints no secret values.
//   npm run check:alerting                   format checks + Telegram getMe/getChat + healthchecks.io "log" signal
//   npm run check:alerting -- --send-test    also send a test message to the Telegram group
//   npm run check:alerting -- --find-chat    list the chats the bot has seen, to find TELEGRAM_CHAT_ID
//   npm run check:alerting -- --offline      format checks only
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  alertChannelProblems,
  describeSecret,
  healthchecksLogUrl,
  type AlertChannelEnv,
} from './alert-channels.ts';

interface TelegramResponse<T> {
  ok: boolean;
  description?: string;
  result?: T;
}

interface TelegramChat {
  id: number;
  type: string;
  title?: string;
}

const { values } = parseArgs({
  options: {
    offline: { type: 'boolean', default: false },
    'send-test': { type: 'boolean', default: false },
    'find-chat': { type: 'boolean', default: false },
  },
});

if (!existsSync('.env')) {
  fail('.env not found. Copy .env.example to .env first (docs/setup/alert-channels.md).');
}
if (!isIgnoredByGit('.env')) {
  fail('.env is not ignored by git. Never commit it; check .gitignore.');
}
process.loadEnvFile('.env');
const env: AlertChannelEnv = {
  TELEGRAM_BOT_TOKEN: process.env['TELEGRAM_BOT_TOKEN'],
  TELEGRAM_CHAT_ID: process.env['TELEGRAM_CHAT_ID'],
  HEALTHCHECKS_PING_URL: process.env['HEALTHCHECKS_PING_URL'],
};
const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? '';

console.log('.env is ignored by git: yes');
console.log(`TELEGRAM_BOT_TOKEN: ${describeSecret(env.TELEGRAM_BOT_TOKEN)}`);
console.log(`TELEGRAM_CHAT_ID: ${env.TELEGRAM_CHAT_ID?.trim() ? 'set' : 'empty'}`);
console.log(`HEALTHCHECKS_PING_URL: ${describeSecret(env.HEALTHCHECKS_PING_URL)}`);

if (values['find-chat']) {
  await findChats();
  process.exit(0);
}

const problems = alertChannelProblems(env);
if (!values.offline && problems.length === 0) {
  problems.push(...(await onlineProblems()));
}

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log(`\nAlert channels OK${values.offline ? ' (format only, --offline)' : ''}.`);

async function onlineProblems(): Promise<string[]> {
  return [...(await telegramProblems()), ...(await healthchecksProblems())];
}

async function telegramProblems(): Promise<string[]> {
  const me = await telegram<{ username: string; is_bot: boolean }>('getMe');
  if (!me.ok || !me.result?.is_bot) {
    return [
      `Telegram getMe failed: ${me.description ?? 'unknown error'} (check TELEGRAM_BOT_TOKEN)`,
    ];
  }
  console.log(`Telegram bot: @${me.result.username}`);

  const chat = await telegram<TelegramChat>('getChat', {
    chat_id: env.TELEGRAM_CHAT_ID?.trim() ?? '',
  });
  if (!chat.ok || !chat.result) {
    return [
      `Telegram getChat failed: ${chat.description ?? 'unknown error'} (is the bot a member of the group?)`,
    ];
  }
  if (chat.result.type !== 'group' && chat.result.type !== 'supergroup') {
    return [`TELEGRAM_CHAT_ID points to a ${chat.result.type}, expected a group`];
  }
  console.log(`Telegram chat: ${chat.result.type} "${chat.result.title ?? ''}"`);

  if (values['send-test']) {
    const sent = await telegram('sendMessage', {
      chat_id: env.TELEGRAM_CHAT_ID?.trim() ?? '',
      text: 'FlashMart: kiểm tra kênh alert (S0-10). Tin này gửi từ npm run check:alerting.',
    });
    if (!sent.ok) {
      return [`Telegram sendMessage failed: ${sent.description ?? 'unknown error'}`];
    }
    console.log('Test message sent to the group.');
  }
  return [];
}

async function healthchecksProblems(): Promise<string[]> {
  // The "log" signal records an event but does not start or change the check (healthchecks.io HTTP API docs).
  try {
    const response = await fetch(healthchecksLogUrl(env.HEALTHCHECKS_PING_URL?.trim() ?? ''), {
      method: 'POST',
      body: 'flashmart: S0-10 channel check (log only, status unchanged)',
      signal: AbortSignal.timeout(10_000),
    });
    const text = (await response.text()).trim();
    if (response.status === 200 && text === 'OK') {
      console.log('healthchecks.io: check found (log event recorded, status unchanged)');
      return [];
    }
    return [`healthchecks.io: HTTP ${response.status} "${text}" (check HEALTHCHECKS_PING_URL)`];
  } catch {
    return ['healthchecks.io: request failed (network?)'];
  }
}

async function findChats(): Promise<void> {
  if (token === '') {
    fail('TELEGRAM_BOT_TOKEN is empty.');
  }
  const updates =
    await telegram<{ message?: { chat: TelegramChat }; my_chat_member?: { chat: TelegramChat } }[]>(
      'getUpdates',
    );
  if (!updates.ok || !updates.result) {
    fail(`Telegram getUpdates failed: ${updates.description ?? 'unknown error'}`);
  }
  const chats = new Map<number, TelegramChat>();
  for (const update of updates.result) {
    const chat = update.message?.chat ?? update.my_chat_member?.chat;
    if (chat) chats.set(chat.id, chat);
  }
  if (chats.size === 0) {
    console.log(
      'No chats yet. Add the bot to the group, send /start@<bot username> in the group, then run again.',
    );
    return;
  }
  console.log('Chats the bot has seen (put the group id into TELEGRAM_CHAT_ID):');
  for (const chat of chats.values()) {
    console.log(`  ${chat.id}  ${chat.type}  ${chat.title ?? ''}`);
  }
}

/** Calls the Bot API. The token is part of the URL, so errors are reported without the URL. */
async function telegram<T = unknown>(
  method: string,
  params?: Record<string, string>,
): Promise<TelegramResponse<T>> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params ?? {}),
      signal: AbortSignal.timeout(10_000),
    });
    return (await response.json()) as TelegramResponse<T>;
  } catch {
    return { ok: false, description: `request to the Bot API failed (${method})` };
  }
}

function isIgnoredByGit(path: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '--quiet', path], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

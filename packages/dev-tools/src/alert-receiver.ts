// Usage: node packages/dev-tools/src/alert-receiver.ts --port 29999 --out <file.jsonl>
// A fake of the outside world of Alertmanager for local drills (plan S4-10): it answers like the
// Telegram Bot API (POST /bot<token>/sendMessage) and like healthchecks.io (POST /hc/<uuid>,
// /hc/<uuid>/fail), and appends every request it gets to a JSON lines file: time, path kind,
// and the body (the Telegram message text, or the Alertmanager webhook payload). The bot token in
// the path is never written. Nothing leaves the machine: point telegram_configs.api_url and the
// webhook URLs of a copy of alertmanager.yml at this server, never at the real services.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

export interface ReceivedRecord {
  at: string;
  kind: 'telegram' | 'healthchecks-ping' | 'healthchecks-fail' | 'other';
  path: string;
  body: unknown;
}

/** What a request is, from its path; the bot token of a Telegram path is replaced by `***`. */
export function classify(path: string): { kind: ReceivedRecord['kind']; path: string } {
  const telegram = /^\/bot[^/]+\/(sendMessage)$/.exec(path);
  if (telegram !== null) return { kind: 'telegram', path: `/bot***/${telegram[1]}` };
  if (/^\/hc\/[^/]+\/fail$/.test(path)) return { kind: 'healthchecks-fail', path };
  if (/^\/hc\/[^/]+$/.test(path)) return { kind: 'healthchecks-ping', path };
  return { kind: 'other', path };
}

function parseBody(text: string, contentType: string | undefined): unknown {
  if (contentType?.includes('application/json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  if (contentType?.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return text;
}

if (import.meta.main) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const port = Number(arg('--port') ?? '29999');
  const out = arg('--out');
  if (out === undefined) {
    console.error('usage: alert-receiver.ts --port <port> --out <file.jsonl>');
    process.exit(2);
  }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const { kind, path } = classify(new URL(req.url ?? '/', 'http://x').pathname);
      const record: ReceivedRecord = {
        at: new Date().toISOString(),
        kind,
        path,
        body: parseBody(Buffer.concat(chunks).toString('utf8'), req.headers['content-type']),
      };
      appendFileSync(out, `${JSON.stringify(record)}\n`);
      res.setHeader('content-type', 'application/json');
      if (kind === 'telegram') {
        res.end(
          JSON.stringify({ ok: true, result: { message_id: Date.now(), date: 0, chat: {} } }),
        );
      } else {
        res.end(kind === 'other' ? '{"ok":false}' : 'OK');
      }
    });
  });
  server.listen(port, '127.0.0.1', () =>
    console.log(`alert receiver on 127.0.0.1:${port}, ${out}`),
  );
}

// Builds apps/web, starts its standalone server against a fake api and collects its JSON log lines.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareStandalone, WEB_DIR } from '../../../scripts/prepare-standalone.ts';

const require = createRequire(import.meta.url);
const NEXT_BIN = require.resolve('next/dist/bin/next', { paths: [WEB_DIR] });
const ENTRY = fileURLToPath(new URL('./standalone-entry.ts', import.meta.url));

/** A port that was free a moment ago (the server binds it right after). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        resolve(typeof address === 'object' && address !== null ? address.port : 0),
      );
    });
  });
}

/** `next build` of apps/web, then the static files copied next to server.js. */
export function buildWeb(): string {
  const result = spawnSync(process.execPath, [NEXT_BIN, 'build'], {
    cwd: WEB_DIR,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`next build failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
  return prepareStandalone(WEB_DIR);
}

export interface StartOptions {
  server: string;
  apiUrl: string;
  token: string;
  env?: Record<string, string>;
}

export class WebServer {
  readonly logs: Record<string, unknown>[] = [];
  readonly output: string[] = [];
  readonly appUrl: string;
  readonly internalUrl: string;
  readonly #child: ChildProcess;
  readonly #exited: Promise<number | null>;

  private constructor(child: ChildProcess, appPort: number, internalPort: number) {
    this.#child = child;
    this.appUrl = `http://127.0.0.1:${appPort}`;
    this.internalUrl = `http://127.0.0.1:${internalPort}`;
    this.#exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    let pending = '';
    const collect = (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        this.output.push(line);
        if (line.startsWith('{')) {
          try {
            this.logs.push(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // Not one of our JSON lines.
          }
        }
      }
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
  }

  static async start(options: StartOptions): Promise<WebServer> {
    const appPort = await freePort();
    const internalPort = await freePort();
    const child = spawn(process.execPath, [ENTRY, options.server], {
      cwd: dirname(options.server),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_MANUAL_SIG_HANDLE: 'true',
        HOSTNAME: '127.0.0.1',
        BIND_HOST: '127.0.0.1',
        PORT: String(appPort),
        INTERNAL_PORT: String(internalPort),
        API_INTERNAL_URL: options.apiUrl,
        REVALIDATE_TOKEN: options.token,
        APP_ENV: 'local',
        VERSION: '9.9.9-test',
        GIT_SHA: 'testsha',
        ...options.env,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const web = new WebServer(child, appPort, internalPort);
    await web.waitReady();
    return web;
  }

  async waitReady(timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.#child.exitCode !== null) {
        throw new Error(`web exited with ${this.#child.exitCode}:\n${this.output.join('\n')}`);
      }
      try {
        const res = await fetch(`${this.internalUrl}/readyz`);
        if (res.status === 200) return;
      } catch {
        // Not listening yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`web not ready after ${timeoutMs} ms:\n${this.output.join('\n')}`);
  }

  events(name: string): Record<string, unknown>[] {
    return this.logs.filter((line) => line['event'] === name);
  }

  /**
   * Log lines matching `predicate`, waiting until there are at least `count`: a line is written
   * when the response ends and reaches this process through a pipe, often after the response.
   */
  async waitForLogs(
    predicate: (line: Record<string, unknown>) => boolean,
    count = 1,
    timeoutMs = 5_000,
  ): Promise<Record<string, unknown>[]> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const lines = this.logs.filter(predicate);
      if (lines.length >= count || Date.now() > deadline) return lines;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** Sends SIGTERM (over IPC on Windows, see standalone-entry.ts) and resolves with the exit code. */
  terminate(): Promise<number | null> {
    if (process.platform === 'win32') this.#child.send('SIGTERM');
    else this.#child.kill('SIGTERM');
    return this.#exited;
  }

  get exited(): Promise<number | null> {
    return this.#exited;
  }

  /** Last resort for after(): the process must not outlive the test run. */
  async kill(): Promise<void> {
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      this.#child.kill('SIGKILL');
      await this.#exited;
    }
  }
}

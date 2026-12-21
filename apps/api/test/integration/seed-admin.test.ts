// The admin:hash script and the seed's admin upsert, run as the real scripts against flashmart_test
// (docs/specs/S1-08-admin-rate-limit-audit.md BR-A02 to BR-A04; AC-S1-08-05).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ADMIN_USERNAME } from '../../src/db/seed.ts';
import { login } from './admin-helpers.ts';
import { prepareDatabase, startApi, type TestApi } from './api.ts';
import { TEST_DATABASE, testDatabaseConfig } from './harness.ts';

const API_DIR = fileURLToPath(new URL('../../', import.meta.url));
const HASH_LINE = /^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/;

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(script: string, env: Record<string, string>, input = ''): Promise<Run> {
  return new Promise((resolve, reject) => {
    // Only the variables given here: never the developer's .env, never the flashmart database.
    const child = spawn(process.execPath, [script], {
      cwd: API_DIR,
      env: { PATH: process.env['PATH'] ?? '', SystemRoot: process.env['SystemRoot'] ?? '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

/** What `Get-Content pw.txt | npm run admin:hash` sends: the file's line, ended by \r\n. */
const hashOf = (password: string) => run('src/admin-hash.ts', {}, `${password}\r\n`);

function seedEnv(adminPasswordHash?: string): Record<string, string> {
  const config = testDatabaseConfig(TEST_DATABASE);
  return {
    POSTGRES_HOST: config.POSTGRES_HOST,
    POSTGRES_PORT: String(config.POSTGRES_PORT),
    POSTGRES_USER: config.POSTGRES_USER,
    POSTGRES_PASSWORD: config.POSTGRES_PASSWORD,
    POSTGRES_DB: TEST_DATABASE,
    ...(adminPasswordHash === undefined ? {} : { ADMIN_PASSWORD_HASH: adminPasswordHash }),
  };
}

const logLines = (output: string) =>
  output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

let api: TestApi;

before(async () => {
  await prepareDatabase();
  api = await startApi({ rateLimits: { loginPerIp: 1_000 } });
});
after(() => api.close());

const loginStatus = async (password: string) =>
  (await login(api, { username: ADMIN_USERNAME, password })).res.status;

describe('admin:hash and the seed (BR-A02 to BR-A04; AC-S1-08-05)', () => {
  it('hashes a 20-character password, seeds the admin twice, then changes the password', async () => {
    const password1 = 'First-Admin-Pass-207';
    const password2 = 'Second-Admin-Pass-2027';
    assert.equal(password1.length, 20);

    const hashed = await hashOf(password1);
    assert.equal(hashed.code, 0, hashed.stderr);
    assert.equal(hashed.stderr, '');
    assert.equal(hashed.stdout.split('\n').length, 2, 'exactly one line');
    const hash1 = hashed.stdout.replace(/\n$/, '');
    assert.match(hash1, HASH_LINE);
    assert.ok(!hashed.stdout.includes(password1), 'the password is not printed');

    for (let i = 0; i < 2; i += 1) {
      const seeded = await run('src/db/seed.ts', seedEnv(hash1));
      assert.equal(seeded.code, 0, seeded.stdout + seeded.stderr);
      const [done] = logLines(seeded.stdout).filter((line) => line['event'] === 'db.seeded');
      assert.equal(done?.['admin_seeded'], true);
      assert.equal(done?.['database'], TEST_DATABASE);
      assert.ok(!seeded.stdout.includes(hash1), 'the hash is not logged');
    }
    const { rows } = await api.pool.query<{ username: string; password_hash: string }>(
      'SELECT username, password_hash FROM admin_users',
    );
    assert.deepEqual(rows, [{ username: ADMIN_USERNAME, password_hash: hash1 }]);
    assert.equal(await loginStatus(password1), 200);

    const rehashed = await hashOf(password2);
    assert.equal(rehashed.code, 0, rehashed.stderr);
    const third = await run('src/db/seed.ts', seedEnv(rehashed.stdout.trim()));
    assert.equal(third.code, 0, third.stdout + third.stderr);
    assert.equal(await loginStatus(password1), 401);
    assert.equal(await loginStatus(password2), 200);
    const count = await api.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM admin_users');
    assert.equal(count.rows[0]?.n, 1);
  });

  it('refuses an 11-character password with exit code 1', async () => {
    const short = await hashOf('Short-Pass1');
    assert.equal(short.code, 1);
    assert.equal(short.stdout, '');
    assert.ok(!short.stderr.includes('Short-Pass1'));
  });

  it('stops the seed with exit code 1 on a malformed hash, without printing it', async () => {
    const malformed = 'scrypt$1000$8$3$c2FsdA==$aGFzaA==';
    const before = await api.pool.query('SELECT password_hash FROM admin_users');
    const seeded = await run('src/db/seed.ts', seedEnv(malformed));
    assert.equal(seeded.code, 1);
    const [invalid] = logLines(seeded.stdout).filter((line) => line['event'] === 'config.invalid');
    assert.ok(invalid, seeded.stdout + seeded.stderr);
    assert.match(JSON.stringify(invalid['problems']), /ADMIN_PASSWORD_HASH/);
    assert.ok(!(seeded.stdout + seeded.stderr).includes(malformed), 'the value is not printed');
    const after = await api.pool.query('SELECT password_hash FROM admin_users');
    assert.deepEqual(after.rows, before.rows);
  });

  it('leaves the admin user alone without ADMIN_PASSWORD_HASH', async () => {
    const seeded = await run('src/db/seed.ts', seedEnv());
    assert.equal(seeded.code, 0, seeded.stdout + seeded.stderr);
    const [done] = logLines(seeded.stdout).filter((line) => line['event'] === 'db.seeded');
    assert.equal(done?.['admin_seeded'], false);
  });
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { passwordFromInput, passwordProblem } from '../../src/admin-hash.ts';
import { verifyPassword } from '../../src/passwords.ts';

const SCRIPT = fileURLToPath(new URL('../../src/admin-hash.ts', import.meta.url));
/** The line AC-S1-08-05 expects on stdout. */
const HASH_PATTERN = /^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/;

/** Runs `npm run admin:hash` the way npm does (node src/admin-hash.ts) with `input` on stdin. */
function runScript(
  input: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

describe('admin:hash input (BR-A04)', () => {
  it('drops exactly one final line break and a byte order mark', () => {
    assert.equal(passwordFromInput('secret-password-1\r\n'), 'secret-password-1');
    assert.equal(passwordFromInput('secret-password-1\n'), 'secret-password-1');
    assert.equal(passwordFromInput('secret-password-1\n\n'), 'secret-password-1\n');
    assert.equal(passwordFromInput('\uFEFFsecret-password-1'), 'secret-password-1');
    assert.equal(passwordFromInput(' spaces count '), ' spaces count ');
  });

  it('accepts 12 to 128 characters (A-02)', () => {
    assert.equal(passwordProblem('x'.repeat(12)), undefined);
    assert.equal(passwordProblem('x'.repeat(128)), undefined);
    assert.match(passwordProblem('x'.repeat(11)) ?? '', /12 to 128 characters, got 11/);
    assert.match(passwordProblem('x'.repeat(129)) ?? '', /got 129/);
  });
});

describe('npm run admin:hash (AC-S1-08-05)', () => {
  it('prints exactly one hash line for a 20-character password piped by PowerShell, never the password', async () => {
    const password = 'Flash-Mart-Pass-2027';
    assert.equal(password.length, 20);
    // PowerShell's Get-Content | native.exe ends every line with \r\n.
    const { code, stdout, stderr } = await runScript(`${password}\r\n`);
    assert.equal(code, 0, stderr);
    assert.equal(stderr, '');
    const lines = stdout.split('\n');
    assert.equal(lines.length, 2, 'one line and its line break');
    assert.equal(lines[1], '');
    assert.match(lines[0] ?? '', HASH_PATTERN);
    assert.doesNotMatch(stdout, new RegExp(password));
    assert.equal(await verifyPassword(password, lines[0] ?? ''), 'match');
  });

  it('exits with code 1 for an 11-character password and prints no hash', async () => {
    const password = 'short-pass1';
    assert.equal(password.length, 11);
    const { code, stdout, stderr } = await runScript(`${password}\n`);
    assert.equal(code, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /^admin:hash: the password must have 12 to 128 characters, got 11\n$/);
    assert.doesNotMatch(stderr, new RegExp(password));
  });
});

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  checkDecoyPassword,
  hashPassword,
  KEY_BYTES,
  parseScryptHash,
  SALT_BYTES,
  scryptMaxmem,
  verifyPassword,
} from '../../src/passwords.ts';

/** AC-S1-08-05: the exact shape of a hash printed by the script. */
const HASH_PATTERN = /^scrypt\$32768\$8\$3\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/;

const salt = randomBytes(SALT_BYTES).toString('base64');
const key = randomBytes(KEY_BYTES).toString('base64');

describe('admin password hashes (BR-A02)', () => {
  it('hashes with N=32768, r=8, p=3, a 16-byte salt and a 32-byte key, in standard base64', async () => {
    const hash = await hashPassword('correct-horse-battery');
    assert.match(hash, HASH_PATTERN);
    const parsed = parseScryptHash(hash);
    assert.equal(parsed?.salt.length, SALT_BYTES);
    assert.equal(parsed?.hash.length, KEY_BYTES);
    assert.notEqual(await hashPassword('correct-horse-battery'), hash, 'a new salt every time');
    assert.equal(scryptMaxmem({ N: 32_768, r: 8, p: 3 }), 64 * 1024 * 1024);
  });

  it('checks a password against the parameters stored in the hash', async () => {
    const hash = await hashPassword('correct-horse-battery');
    assert.equal(await verifyPassword('correct-horse-battery', hash), 'match');
    assert.equal(await verifyPassword('correct-horse-batterY', hash), 'mismatch');
    assert.equal(await verifyPassword('', hash), 'mismatch');
    // Cheaper parameters, as an older or test hash could have: read back from the string.
    const light = await hashPassword('another-password-1', { N: 16_384, r: 8, p: 1 });
    assert.match(light, /^scrypt\$16384\$8\$1\$/);
    assert.equal(await verifyPassword('another-password-1', light), 'match');
  });

  it('calls a hash malformed when it breaks the format or the allowed parameter ranges', async () => {
    const malformed = [
      '',
      'plain-text-password',
      `bcrypt$32768$8$3$${salt}$${key}`,
      `scrypt$32768$8$3$${salt}`,
      `scrypt$30000$8$3$${salt}$${key}`,
      `scrypt$8192$8$3$${salt}$${key}`,
      `scrypt$262144$8$3$${salt}$${key}`,
      `scrypt$32768$0$3$${salt}$${key}`,
      `scrypt$32768$17$3$${salt}$${key}`,
      `scrypt$32768$8$0$${salt}$${key}`,
      `scrypt$32768$8$17$${salt}$${key}`,
      `scrypt$32768$8$3$${salt.replace(/=+$/, '')}$${key}`,
      `scrypt$32768$8$3$${randomBytes(8).toString('base64')}$${key}`,
      `scrypt$32768$8$3$${salt}$${randomBytes(16).toString('base64')}`,
      `scrypt$32768$8$3$${salt}$${key} `,
    ];
    for (const stored of malformed) {
      assert.equal(parseScryptHash(stored), undefined, stored);
      assert.equal(await verifyPassword('whatever-password', stored), 'malformed', stored);
    }
  });

  it('runs the decoy check for unknown usernames (BR-A05)', async () => {
    const started = performance.now();
    await checkDecoyPassword('a-guess-for-nobody');
    assert.ok(performance.now() - started > 1, 'real scrypt work, not a shortcut');
  });
});

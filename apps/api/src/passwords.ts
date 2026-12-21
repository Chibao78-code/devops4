// Admin password hashes (docs/specs/S1-08-admin-rate-limit-audit.md BR-A02, BR-A05; TL decision D16):
//   scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>
// scrypt is slow and memory-hard on purpose, so guessing passwords from a stolen hash is expensive.
// The cost parameters are stored with the hash and read back when checking, so a stronger setting
// later only needs a new hash. Checking compares in constant time (crypto.timingSafeEqual).
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** Parameters of new hashes: about 32 MiB of memory per check (spec A-01, OWASP minimum). */
export const SCRYPT_PARAMS = { N: 32_768, r: 8, p: 3 } as const;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
/** Length of a new admin password (A-02); a login may send 1 to 128 characters. */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export interface ScryptHash extends ScryptParams {
  salt: Buffer;
  hash: Buffer;
}

const FORMAT = /^scrypt\$(\d{1,7})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/;
/** Standard base64 with padding, as BR-A02 asks. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const isPowerOfTwo = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

/**
 * The parts of a stored hash, or undefined when it does not follow BR-A02: N a power of two from
 * 2^14 to 2^17, r and p from 1 to 16, a salt of 16 to 64 bytes and a key of 32 to 64 bytes.
 */
export function parseScryptHash(stored: string): ScryptHash | undefined {
  const match = FORMAT.exec(stored);
  if (match === null) return undefined;
  const [N, r, p] = [match[1], match[2], match[3]].map(Number) as [number, number, number];
  const [salt, hash] = [match[4] ?? '', match[5] ?? ''];
  if (!isPowerOfTwo(N) || N < 2 ** 14 || N > 2 ** 17) return undefined;
  if (r < 1 || r > 16 || p < 1 || p > 16) return undefined;
  if (!BASE64.test(salt) || !BASE64.test(hash)) return undefined;
  const saltBytes = Buffer.from(salt, 'base64');
  const hashBytes = Buffer.from(hash, 'base64');
  if (saltBytes.length < 16 || saltBytes.length > 64) return undefined;
  if (hashBytes.length < 32 || hashBytes.length > 64) return undefined;
  return { N, r, p, salt: saltBytes, hash: hashBytes };
}

/**
 * scrypt needs about 128 × N × r bytes (plus 128 × r × p); Node.js refuses anything above `maxmem`,
 * 32 MiB by default, which N=32768, r=8 just exceeds. Twice the main term covers every allowed setting.
 */
export function scryptMaxmem({ N, r }: ScryptParams): number {
  return 256 * N * r;
}

/** Runs scrypt on the libuv thread pool, so a login does not block the event loop. */
function derive(password: string, salt: Buffer, keyBytes: number, params: ScryptParams) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      keyBytes,
      { N: params.N, r: params.r, p: params.p, maxmem: scryptMaxmem(params) },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/** A new BR-A02 hash of `password` with a random salt. */
export async function hashPassword(
  password: string,
  params: ScryptParams = SCRYPT_PARAMS,
): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, KEY_BYTES, params);
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export type PasswordCheck = 'match' | 'mismatch' | 'malformed';

/** Compares `password` with a stored hash in constant time; `malformed` when the hash is unusable. */
export async function verifyPassword(password: string, stored: string): Promise<PasswordCheck> {
  const parsed = parseScryptHash(stored);
  if (parsed === undefined) return 'malformed';
  const key = await derive(password, parsed.salt, parsed.hash.length, parsed);
  return timingSafeEqual(key, parsed.hash) ? 'match' : 'mismatch';
}

// A random hash nobody knows the password of, with the parameters of real hashes (BR-A05).
const DECOY: ScryptHash = {
  ...SCRYPT_PARAMS,
  salt: randomBytes(SALT_BYTES),
  hash: randomBytes(KEY_BYTES),
};

/**
 * The same scrypt work as a real check, for a username that does not exist: the answer then takes
 * as long as for a wrong password, so timing does not tell which usernames exist (BR-A05).
 */
export async function checkDecoyPassword(password: string): Promise<void> {
  const key = await derive(password, DECOY.salt, DECOY.hash.length, DECOY);
  timingSafeEqual(key, DECOY.hash);
}

// Prints the scrypt hash of an admin password read from stdin, for ADMIN_PASSWORD_HASH (S1-08 BR-A04):
//   Get-Content pw.txt | npm.cmd run admin:hash -w @flashmart/api --silent
// stdout gets exactly one line, the hash; the password is never printed. A password that is too short
// or too long prints a message on stderr and exits with code 1.
import { text } from 'node:stream/consumers';
import { hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './passwords.ts';

/** stdin without one final line break (\n or \r\n) and without a byte order mark some editors add. */
export function passwordFromInput(input: string): string {
  return input.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
}

/** Why `password` cannot be the admin password (spec A-02), or undefined when it can. */
export function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return `the password must have ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters, got ${password.length}`;
  }
  return undefined;
}

if (import.meta.main) {
  const password = passwordFromInput(await text(process.stdin));
  const problem = passwordProblem(password);
  if (problem === undefined) {
    process.stdout.write(`${await hashPassword(password)}\n`);
  } else {
    process.stderr.write(`admin:hash: ${problem}\n`);
    process.exitCode = 1;
  }
}

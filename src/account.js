import { createInterface } from 'node:readline/promises';
import { db, passwordDigest } from './db.js';

const [id, role] = process.argv.slice(2);
if (!/^[a-z][a-z0-9._-]{0,79}$/.test(id || '') || !['professor', 'student'].includes(role)) {
  console.error('Usage: node src/account.js username professor|student < password-file');
  process.exit(1);
}
if (process.stdin.isTTY) {
  console.error('Pass a password of 14–256 characters through standard input.');
  process.exit(1);
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let password = '';
for await (const line of input) { password = line; break; }
if (password.length < 14 || password.length > 256) {
  console.error('Password must contain 14–256 characters.');
  process.exit(1);
}
try {
  db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(id, role, passwordDigest(password));
  console.log('Account created');
} catch {
  console.error('Account creation failed. Check whether the username already exists.');
  process.exitCode = 1;
}

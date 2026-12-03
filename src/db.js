import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { generateKeyPairSync, createPublicKey, scryptSync, timingSafeEqual, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

process.umask(0o077);
export const data = resolve(process.env.VIDEOLOCK_DATA || 'data');
mkdirSync(data, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(resolve(data, 'videolock.sqlite'));
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('professor','student')), password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS exams (id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, published INTEGER, media TEXT NOT NULL, captions TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS enrollments (exam TEXT NOT NULL REFERENCES exams(id), student TEXT NOT NULL REFERENCES users(id), multiplier REAL NOT NULL DEFAULT 1 CHECK(multiplier BETWEEN 1 AND 4), PRIMARY KEY(exam,student));
  CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, exam TEXT NOT NULL REFERENCES exams(id), student TEXT NOT NULL REFERENCES users(id), position REAL NOT NULL DEFAULT 0, tick INTEGER NOT NULL, seq INTEGER NOT NULL DEFAULT 0, idx INTEGER NOT NULL DEFAULT 0, sent INTEGER, ack INTEGER, deadline INTEGER, submitted INTEGER, multiplier REAL NOT NULL, UNIQUE(exam,student));
  CREATE TABLE IF NOT EXISTS responses (attempt TEXT NOT NULL REFERENCES attempts(id), question INTEGER NOT NULL, answer TEXT NOT NULL, salt TEXT NOT NULL, correct INTEGER NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(attempt,question));
  CREATE TABLE IF NOT EXISTS ledger (attempt TEXT NOT NULL REFERENCES attempts(id), seq INTEGER NOT NULL, payload TEXT NOT NULL, hash TEXT NOT NULL, signature TEXT NOT NULL, PRIMARY KEY(attempt,seq));
  CREATE TRIGGER IF NOT EXISTS published_immutable BEFORE UPDATE ON exams WHEN OLD.published IS NOT NULL BEGIN SELECT RAISE(ABORT, 'Published exam is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'Ledger is append only'); END;
  CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'Ledger is append only'); END;
`);

export function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const keyPath = resolve(data, 'receipt.pem');
if (!existsSync(keyPath)) {
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
}
export const signingKey = readFileSync(keyPath);
export const publicKey = createPublicKey(signingKey).export({ type: 'spki', format: 'pem' });

export function passwordDigest(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function passwordMatches(password, digest) {
  return timingSafeEqual(Buffer.from(passwordDigest(password, digest.split(':')[0])), Buffer.from(digest));
}

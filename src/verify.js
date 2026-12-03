import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hash } from './engine.js';

const [bundlePath, keyPath] = process.argv.slice(2);
if (!bundlePath || !keyPath) {
  console.error('Usage: node src/verify.js receipt-bundle.json trusted-public-key.pem');
  process.exit(1);
}
try {
  const trusted = createPublicKey(readFileSync(keyPath));
  const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
  let previousHash = null;
  for (const [index, event] of bundle.events.entries()) {
    const payload = JSON.parse(event.payload);
    if (payload.attemptId !== bundle.attemptId || payload.sequence !== index + 1 ||
        payload.previousHash !== previousHash || hash(event.payload) !== event.hash ||
        !verify(null, Buffer.from(event.payload), trusted, Buffer.from(event.signature, 'base64url'))) {
      throw new Error('Event validation failed');
    }
    previousHash = event.hash;
  }
  if (JSON.parse(bundle.events.at(-1).payload).event !== 'submitted') throw new Error('Incomplete receipt chain');
  console.log(`Verified ${bundle.events.length} signed events for attempt ${bundle.attemptId}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

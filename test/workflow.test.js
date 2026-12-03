import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash, verify } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

test('authoring, enrollment, attempt recovery, deadlines, scoring and signatures', { timeout: 45_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'videolock-test-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, VIDEOLOCK_DEMO: '1', VIDEOLOCK_DATA: dir, PORT: '0' }
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exit;
    await rm(dir, { recursive: true, force: true });
  });
  const [line] = await once(child.stdout, 'data');
  const origin = line.toString().trim().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  async function request(path, { cookie, data, headers = {} } = {}) {
    const response = await fetch(origin + '/api' + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { cookie: cookie || '', origin, 'content-type': 'application/json', ...headers },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    return { status: response.status, payload: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const professor = await request('/login', { data: { username: 'professor', password: 'videolock-demo' } });
  const student = await request('/login', { data: { username: 'student', password: 'videolock-demo' } });
  assert.equal(student.status, 200);
  assert.equal((await request('/exams', { cookie: student.cookie, data: {} })).status, 403);
  assert.equal((await request('/exams/field-methods/preview', { cookie: student.cookie })).status, 404);
  assert.equal((await request('/exams/field-methods/attempt', { cookie: student.cookie, data: {}, headers: { origin: 'https://example.test' } })).status, 403);

  const video = 'media/demo.mp4';
  const upload = await fetch(origin + '/api/uploads', { method: 'POST', duplex: 'half', body: createReadStream(video),
    headers: { cookie: professor.cookie, origin, 'content-type': 'video/mp4', 'content-length': (await stat(video)).size } });
  assert.equal(upload.status, 201);
  const { id: media } = await upload.json();
  const draft = await request('/exams', { cookie: professor.cookie, data: {
    title: 'Quick assessment', description: 'Transcript', media, captions: 'WEBVTT\n',
    questions: [
      { type: 'choice', at: 0.25, seconds: 5, prompt: 'What is 2 + 2?', options: ['4', '6'], correct: 0 },
      { type: 'timestamp', at: 0.5, seconds: 5, prompt: 'When did playback begin?', correct: 0, tolerance: 0.1 }
    ]
  } });
  assert.equal(draft.status, 201);
  const id = draft.payload.id;
  assert.equal((await request('/exams/' + id, { cookie: student.cookie })).status, 404);
  assert.equal((await request('/exams/' + id + '/publish', { cookie: professor.cookie, data: {} })).status, 200);
  assert.equal((await request('/exams/' + id + '/enroll', { cookie: professor.cookie, data: { student: 'student', multiplier: 1 } })).status, 200);
  const call = (route, data) => request(route, { cookie: student.cookie, data });
  const start = await call('/exams/' + id + '/attempt', {});
  assert.deepEqual((await call('/exams/' + id + '/attempt', {})).payload, start.payload);
  const path = '/attempts/' + start.payload.id + '/';
  assert.equal((await request(path + 'state', { cookie: professor.cookie })).status, 404);
  assert.equal((await call(path + 'state')).payload.question, null);
  assert.equal((await call(path + 'submit', {})).status, 409);
  const range = await fetch(origin + '/api/exams/' + id + '/media', { headers: { cookie: student.cookie, range: 'bytes=0-31' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 32);

  await sleep(300);
  const first = await call(path + 'heartbeat', { seq: 1, position: 0.25 });
  assert.equal(first.payload.question.id, 1);
  assert.equal(first.payload.question.correct, undefined);
  await call(path + 'ack', { question: 1 });
  const response = { question: 1, response: 0 };
  const locked = await call(path + 'answer', response);
  assert.equal(locked.status, 200);
  assert.deepEqual((await call(path + 'answer', response)).payload.receipt, locked.payload.receipt);
  assert.equal((await call(path + 'answer', { question: 1, response: 1 })).status, 409);
  await sleep(300);
  const second = await call(path + 'heartbeat', { seq: 2, position: 0.5 });
  assert.equal(second.payload.question.id, 2);
  const ack = await call(path + 'ack', { question: 2 });
  assert.equal((await call(path + 'state')).payload.deadline, ack.payload.deadline);
  await sleep(5100);
  const late = await call(path + 'answer', { question: 2, response: 0 });
  assert.equal(late.status, 409);
  assert.equal(late.payload.state.answered, 2);
  for (let seq = 3; seq <= 7; seq++) {
    if (seq > 3) await sleep(5700 / 2);
    const heartbeat = await call(path + 'heartbeat', { seq, position: 27 });
    assert.equal(heartbeat.status, 200);
  }
  for (let seq = 8; seq <= 11; seq++) {
    const state = (await call(path + 'state')).payload;
    if (state.ready) break;
    await sleep(2850);
    await call(path + 'heartbeat', { seq, position: 27 });
  }
  const submitted = await call(path + 'submit', {});
  assert.equal(submitted.status, 200);
  assert.equal(submitted.payload.score, 1);
  const bundle = (await call(path + 'receipts')).payload;
  let previous = null;
  for (const [i, event] of bundle.events.entries()) {
    const payload = JSON.parse(event.payload);
    assert.equal(payload.sequence, i + 1);
    assert.equal(payload.previousHash, previous);
    assert.equal(createHash('sha256').update(event.payload).digest('hex'), event.hash);
    assert.ok(verify(null, Buffer.from(event.payload), bundle.publicKey, Buffer.from(event.signature, 'base64url')));
    previous = event.hash;
  }
  assert.ok(bundle.events.some(event => JSON.parse(event.payload).event === 'timeout'));
});

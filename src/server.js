import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { execFile as callbackExecFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { db, data, transaction, passwordDigest, passwordMatches, signingKey, publicKey } from './db.js';
import { append, deadline, examInput, hash, lock, progress } from './engine.js';
import { seedDemo } from './seed.js';

process.umask(0o077);
const demo = process.env.VIDEOLOCK_DEMO === '1';
if (demo) seedDemo();
const execFile = promisify(callbackExecFile);
const port = Number(process.env.PORT || 3210);
const host = process.env.VIDEOLOCK_HOST || '127.0.0.1';
const secure = process.env.VIDEOLOCK_SECURE_COOKIE === '1';
if (host !== '127.0.0.1' && (!secure || !process.env.VIDEOLOCK_ORIGIN?.startsWith('https://'))) {
  throw new Error('External binding requires a fixed HTTPS origin and secure cookies');
}
const dummyPassword = passwordDigest(randomUUID());
const loginLimits = new Map();
const sessionCookie = (value, maxAge) => `vl=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
const examRow = id => db.prepare('SELECT * FROM exams WHERE id=?').get(id);
const attemptRow = id => db.prepare('SELECT * FROM attempts WHERE id=?').get(id);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireThat(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}
function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
async function body(req) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'Expected JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024) {
      req.resume();
      throw new HttpError(413, 'Request is too large');
    }
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch { throw new HttpError(400, 'Invalid JSON'); }
}
function file(req, res, path, type, ranges = false) {
  const size = statSync(path).size;
  let start = 0;
  let end = size - 1;
  const headers = { 'Content-Type': type };
  if (ranges) headers['Accept-Ranges'] = 'bytes';
  if (ranges && req.headers.range) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    start = Number(range?.[1] ?? size);
    end = Math.min(size - 1, Number(range?.[2] || size - 1));
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(headers['Content-Range'] ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(path, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
async function upload(req) {
  requireThat(req.headers['content-type'] === 'video/mp4', 415, 'Upload an MP4 file');
  const id = randomUUID();
  const path = resolve(data, id + '.mp4');
  let size = 0;
  const limit = 50 * 1024 * 1024;
  requireThat(Number(req.headers['content-length']) <= limit, 413, 'MP4 size limit is 50 MB');
  try {
    await pipeline(req, new Transform({
      transform(chunk, encoding, done) {
        size += chunk.length;
        if (size > limit) return done(new Error('File too large'));
        done(null, chunk);
      }
    }), createWriteStream(path, { flags: 'wx', mode: 0o600 }));
    const { stdout } = await execFile('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', path],
      { timeout: 5000, maxBuffer: 8192 });
    const result = JSON.parse(stdout);
    const duration = Number(result.format?.duration);
    requireThat(result.streams?.[0]?.codec_name === 'h264' && Number.isFinite(duration) && duration >= 2 && duration <= 14400,
      400, 'Use an H.264 MP4 between 2 seconds and 4 hours');
    db.prepare('INSERT INTO uploads VALUES (?, ?, ?)').run(id, req.user.id, duration);
    return { id, duration };
  } catch (error) {
    await unlink(path).catch(() => {});
    throw new HttpError(error.status || 400, error.status ? error.message : 'Could not process MP4');
  }
}

db.exec('CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), duration REAL NOT NULL)');
const enrollment = (exam, student) => db.prepare('SELECT * FROM enrollments WHERE exam=? AND student=?').get(exam, student);

function validatedExam(input, duration) {
  requireThat(typeof input.captions === 'string' && /^WEBVTT\r?\n/.test(input.captions) &&
    Buffer.byteLength(input.captions) <= 65_536, 400, 'Provide WebVTT captions up to 64 KB');
  try { return examInput({ ...input, duration }); }
  catch (error) { throw new HttpError(400, error.message); }
}

function current(a, spec, now) {
  if (!a.submitted && a.deadline !== null && now > a.deadline) {
    lock(db, a, spec.questions[a.idx], null, now, signingKey);
    return attemptRow(a.id);
  }
  return a;
}
function state(a, spec, now) {
  const question = a.sent !== null && !a.submitted ? spec.questions[a.idx] : null;
  const counts = a.submitted ? db.prepare('SELECT COALESCE(SUM(correct),0) AS correct FROM responses WHERE attempt=?').get(a.id) : null;
  return {
    id: a.id, position: a.position, sequence: a.seq, answered: a.idx, total: spec.questions.length,
    deadline: a.deadline, now, submitted: Boolean(a.submitted),
    ready: !a.submitted && a.idx === spec.questions.length && a.position >= spec.duration - 0.25,
    score: counts?.correct ?? null,
    question: question ? { id: question.id, prompt: question.prompt, type: question.type, at: question.at, options: question.options, acknowledged: a.ack !== null } : null
  };
}

function handleAttempt(req, attemptId, action, input, receivedAt) {
  const initial = attemptRow(attemptId);
  requireThat(initial?.student === req.user.id, 404, 'Attempt unavailable');
  const spec = JSON.parse(examRow(initial.exam).body);
  return transaction(() => {
    let a = current(attemptRow(attemptId), spec, receivedAt);
    const now = receivedAt;
    const question = spec.questions[a.idx];
    let receipt;
    let error;
    if (action === 'receipts') {
      requireThat(a.submitted, 409, 'Submit the exam before downloading receipts');
      return {
        publicKey, attemptId, events: db.prepare('SELECT payload,hash,signature FROM ledger WHERE attempt=? ORDER BY seq').all(a.id),
        salts: db.prepare('SELECT question,salt FROM responses WHERE attempt=? ORDER BY question').all(a.id)
      };
    }
    if (action === 'heartbeat' && !a.submitted && a.sent === null) {
      requireThat(Number.isSafeInteger(input.seq) && input.seq > 0, 400, 'Invalid sequence');
      if (input.seq > a.seq) {
        requireThat(input.seq === a.seq + 1, 409, 'Refresh attempt state');
        requireThat(Number.isFinite(input.position) && input.position >= 0 && input.position <= spec.duration + 0.25, 400, 'Invalid playback position');
        const next = progress(a.position, input.position, now - a.tick, spec.duration, question?.at ?? spec.duration);
        db.prepare('UPDATE attempts SET position=?, tick=?, seq=? WHERE id=?').run(next, Math.max(now, a.tick), input.seq, a.id);
        if (question && next >= question.at) {
          db.prepare('UPDATE attempts SET sent=?, deadline=? WHERE id=?').run(now, deadline(now, null, question.seconds * a.multiplier), a.id);
          append(db, a.id, 'question_open', { questionId: question.id, videoPosition: next }, now, signingKey);
        }
      }
    }
    if (action === 'ack' && a.sent !== null && !a.submitted && input.question === question?.id && a.ack === null) {
      const end = deadline(a.sent, now, question.seconds * a.multiplier);
      db.prepare('UPDATE attempts SET ack=?, deadline=? WHERE id=?').run(now, end, a.id);
      append(db, a.id, 'question_ack', { questionId: question.id, deadline: end, multiplier: a.multiplier }, now, signingKey);
    }
    if (action === 'answer') {
      requireThat(Number.isSafeInteger(input.question) && input.question > 0, 400, 'Invalid question ID');
      const old = db.prepare('SELECT answer,receipt,salt FROM responses WHERE attempt=? AND question=?').get(a.id, input.question ?? -1);
      if (old?.answer === JSON.stringify(input.response) && old.answer !== 'null') {
        receipt = { ...JSON.parse(old.receipt), salt: old.salt, questionId: input.question };
      } else if (old || a.submitted || a.sent === null || question?.id !== input.question) {
        error = { status: 409, message: 'That question is closed or the answer is already locked' };
      } else {
        const valid = question.type === 'choice'
          ? Number.isInteger(input.response) && input.response >= 0 && input.response < question.options.length
          : Number.isFinite(input.response) && input.response >= 0 && input.response <= question.at;
        if (!valid) error = { status: 400, message: 'Enter a valid response' };
        else receipt = lock(db, a, question, input.response, now, signingKey);
      }
    }
    if (action === 'submit' && !a.submitted) {
      if (!state(a, spec, now).ready) error = { status: 409, message: 'Finish the video and questions first' };
      else {
        db.prepare('UPDATE attempts SET submitted=? WHERE id=?').run(now, a.id);
        append(db, a.id, 'submitted', {}, now, signingKey);
      }
    }
    a = attemptRow(attemptId);
    return { ...state(a, spec, now), receipt, error };
  });
}

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/field-cover.webp': ['field-cover.webp', 'image/webp']
};

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method;
    if (method === 'GET' && Object.hasOwn(assets, path)) {
      const [name, type] = assets[path];
      return file(req, res, resolve('public', name), type);
    }
    if (method === 'GET' && path === '/health') return json(res, { ok: true });

    if (method === 'POST') {
      const expected = process.env.VIDEOLOCK_ORIGIN || `http://${req.headers.host}`;
      requireThat(req.headers.origin === expected, 403, 'Invalid request origin');
    }
    const token = /(?:^|;\s*)vl=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    const tokenHash = token ? hash(token) : '';
    if (method === 'POST' && path === '/api/login') {
      const address = req.socket.remoteAddress;
      const now = Date.now();
      for (const [key, limit] of loginLimits) if (limit.until < now) loginLimits.delete(key);
      const limit = loginLimits.get(address) || { count: 0, until: now + 60_000 };
      requireThat(limit.count < 10, 429, 'Too many login attempts. Try again in a minute.');
      limit.count += 1;
      loginLimits.set(address, limit);
      const input = await body(req);
      requireThat(typeof input.username === 'string' && input.username.length <= 80 && typeof input.password === 'string' && input.password.length <= 256, 400, 'Invalid credentials');
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(input.username);
      requireThat(passwordMatches(input.password, user?.password ?? dummyPassword) && user, 401, 'Invalid credentials');
      const session = randomUUID();
      transaction(() => {
        db.prepare('DELETE FROM sessions WHERE id=? OR expires<?').run(tokenHash, now);
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(session), user.id, now + 28_800_000);
      });
      res.setHeader('Set-Cookie', sessionCookie(session, 28_800));
      return json(res, { id: user.id, role: user.role });
    }
    if (method === 'GET' && path === '/api/config') return json(res, { demo });
    const user = db.prepare('SELECT users.id,users.role FROM sessions JOIN users ON users.id=sessions.user WHERE sessions.id=? AND sessions.expires>?').get(tokenHash, Date.now());
    requireThat(user, 401, 'Sign in to continue');
    req.user = user;
    if (method === 'GET' && path === '/api/me') return json(res, user);
    if (method === 'POST' && path === '/api/logout') {
      db.prepare('DELETE FROM sessions WHERE id=?').run(tokenHash);
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return json(res, {});
    }
    if (method === 'GET' && path === '/api/exams') {
      const rows = user.role === 'professor'
        ? db.prepare('SELECT * FROM exams WHERE owner=? ORDER BY published DESC').all(user.id)
        : db.prepare('SELECT exams.* FROM exams JOIN enrollments ON exams.id=enrollments.exam WHERE enrollments.student=? AND published IS NOT NULL').all(user.id);
      return json(res, rows.map(({ id, body, published }) => {
        const spec = JSON.parse(body);
        const attempt = user.role === 'student' ? db.prepare('SELECT id, submitted FROM attempts WHERE exam=? AND student=?').get(id, user.id) : null;
        return { id, published, title: spec.title, description: spec.description, duration: spec.duration, count: spec.questions.length, attempt };
      }));
    }
    if (method === 'POST' && path === '/api/uploads') {
      requireThat(user.role === 'professor', 403, 'Professor access required');
      return json(res, await upload(req), 201);
    }
    if (method === 'POST' && path === '/api/exams') {
      requireThat(user.role === 'professor', 403, 'Professor access required');
      const input = await body(req);
      requireThat(typeof input.media === 'string', 400, 'Upload your video first');
      const media = db.prepare('SELECT * FROM uploads WHERE id=? AND owner=?').get(input.media, user.id);
      requireThat(media, 400, 'Upload your video first');
      const spec = validatedExam(input, media.duration);
      const id = randomUUID();
      db.prepare('INSERT INTO exams VALUES (?, ?, ?, NULL, ?, ?)').run(id, user.id, JSON.stringify(spec), media.id, input.captions);
      return json(res, { id }, 201);
    }
    const examMatch = /^\/api\/exams\/([a-z0-9-]+)(?:\/(publish|attempt|media|captions|enroll|results|preview|draft))?$/.exec(path);
    if (examMatch) {
      const [, id, action] = examMatch;
      const row = examRow(id);
      requireThat(row && (row.owner === user.id || (row.published && enrollment(id, user.id))), 404, 'Exam unavailable');
      const spec = JSON.parse(row.body);
      if (method === 'GET' && action === 'results' && row.owner === user.id) {
        return json(res, db.prepare(`SELECT attempts.student, attempts.submitted, COALESCE(SUM(responses.correct),0) AS correct
          FROM attempts LEFT JOIN responses ON responses.attempt=attempts.id WHERE attempts.exam=?
          GROUP BY attempts.id ORDER BY attempts.student`).all(id));
      }
      if (method === 'GET' && action === 'preview' && row.owner === user.id) return json(res, { ...spec, captions: row.captions });
      if (method === 'POST' && action === 'draft' && row.owner === user.id) {
        const input = await body(req);
        const next = validatedExam(input, spec.duration);
        if (row.published) {
          const copy = randomUUID();
          db.prepare('INSERT INTO exams VALUES (?, ?, ?, NULL, ?, ?)').run(copy, user.id, JSON.stringify(next), row.media, input.captions);
          return json(res, { id: copy }, 201);
        }
        const updated = db.prepare('UPDATE exams SET body=?, captions=? WHERE id=? AND published IS NULL')
          .run(JSON.stringify(next), input.captions, id);
        requireThat(updated.changes, 409, 'Exam was published. Reload before creating a revision.');
        return json(res, { id });
      }
      if (method === 'POST' && action === 'publish' && row.owner === user.id) {
        db.prepare('UPDATE exams SET published=? WHERE id=? AND published IS NULL').run(Date.now(), id);
        return json(res, {});
      }
      if (method === 'POST' && action === 'enroll' && row.owner === user.id) {
        const input = await body(req);
        requireThat(typeof input.student === 'string' && Number.isFinite(input.multiplier) && input.multiplier >= 1 && input.multiplier <= 4, 400, 'Invalid student or time multiplier');
        requireThat(db.prepare('SELECT 1 FROM users WHERE id=? AND role=?').get(input.student, 'student'), 400, 'Student account unavailable');
        db.prepare('INSERT INTO enrollments VALUES (?, ?, ?) ON CONFLICT(exam,student) DO UPDATE SET multiplier=excluded.multiplier').run(id, input.student, input.multiplier);
        return json(res, {});
      }
      if (method === 'POST' && action === 'attempt' && user.role === 'student') {
        const assigned = enrollment(id, user.id);
        const now = Date.now();
        const attempt = transaction(() => {
          const existing = db.prepare('SELECT id FROM attempts WHERE exam=? AND student=?').get(id, user.id);
          if (existing) return existing;
          const attemptId = randomUUID();
          db.prepare('INSERT INTO attempts (id,exam,student,tick,multiplier) VALUES (?,?,?,?,?)').run(attemptId, id, user.id, now, assigned.multiplier);
          append(db, attemptId, 'started', { examId: id, multiplier: assigned.multiplier }, now, signingKey);
          return { id: attemptId };
        });
        return json(res, attempt);
      }
      if (method === 'GET' && !action) return json(res, { id, title: spec.title, description: spec.description, duration: spec.duration, count: spec.questions.length });
      if (['GET', 'HEAD'].includes(method) && action === 'media') {
        requireThat(row.owner === user.id || db.prepare('SELECT 1 FROM attempts WHERE exam=? AND student=?').get(id, user.id), 403, 'Start your attempt first');
        const mediaPath = row.media === 'demo' ? resolve('media/demo.mp4') : resolve(data, row.media + '.mp4');
        requireThat(existsSync(mediaPath), 404, 'Video unavailable');
        return file(req, res, mediaPath, 'video/mp4', true);
      }
      if (method === 'GET' && action === 'captions') {
        res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
        return res.end(row.captions);
      }
    }
    const attemptMatch = /^\/api\/attempts\/([a-f0-9-]+)\/(state|receipts|heartbeat|ack|answer|submit)$/.exec(path);
    if (attemptMatch) {
      const [, id, action] = attemptMatch;
      requireThat(method === (['state', 'receipts'].includes(action) ? 'GET' : 'POST'), 405, 'Method unavailable');
      const input = method === 'POST' ? await body(req) : {};
      const result = handleAttempt(req, id, action, input, Date.now());
      if (result.error) return json(res, { message: result.error.message, state: result }, result.error.status);
      return json(res, result);
    }
    throw new HttpError(404, 'Route unavailable');
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    if (res.headersSent) return res.destroy();
    json(res, { message: error.status ? error.message : 'Unexpected server error' }, error.status || 500);
  }
});
server.requestTimeout = 60_000;
server.headersTimeout = 10_000;
server.listen(port, host, () => console.log(`VideoLock listening on http://127.0.0.1:${server.address().port}`));

import { createHash, randomBytes, sign } from 'node:crypto';

export const ACK_WINDOW = 2000;
export const hash = value => createHash('sha256').update(value).digest('hex');

export function deadline(sent, ack, seconds) {
  return Math.min(ack ?? sent + ACK_WINDOW, sent + ACK_WINDOW) + seconds * 1000;
}

export function progress(previous, reported, elapsed, duration, boundary) {
  if (!Number.isFinite(reported) || reported < 0 || reported > duration + 0.25) {
    throw new Error('Invalid playback position');
  }
  return Math.min(Math.max(previous, reported), previous + Math.min(Math.max(elapsed, 0), 6000) / 1000 * 1.15, boundary, duration);
}

export function append(db, attemptId, event, details, now, privateKey) {
  const previous = db.prepare('SELECT seq, hash FROM ledger WHERE attempt=? ORDER BY seq DESC LIMIT 1').get(attemptId);
  const payload = JSON.stringify({
    attemptId, sequence: (previous?.seq ?? 0) + 1, previousHash: previous?.hash ?? null,
    event, serverTime: now, details
  });
  const digest = hash(payload);
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64url');
  db.prepare('INSERT INTO ledger VALUES (?, ?, ?, ?, ?)').run(attemptId, (previous?.seq ?? 0) + 1, payload, digest, signature);
  return { payload, hash: digest, signature };
}

export function lock(db, attempt, question, response, now, privateKey) {
  const salt = randomBytes(24).toString('base64url');
  const correct = response !== null && (question.type === 'timestamp'
    ? Math.abs(response - question.correct) <= question.tolerance
    : response === question.correct);
  const receipt = append(db, attempt.id, response === null ? 'timeout' : 'answer_locked', {
    questionId: question.id, deadline: attempt.deadline, videoPosition: attempt.position,
    answerHash: hash(JSON.stringify([salt, response]))
  }, now, privateKey);
  db.prepare('INSERT INTO responses VALUES (?, ?, ?, ?, ?, ?)').run(attempt.id, question.id,
    JSON.stringify(response), salt, correct ? 1 : 0, JSON.stringify(receipt));
  db.prepare('UPDATE attempts SET idx=idx+1, sent=NULL, ack=NULL, deadline=NULL, tick=? WHERE id=?').run(now, attempt.id);
  return { ...receipt, salt, questionId: question.id };
}

export function examInput(input) {
  const { title, description, duration, questions } = input;
  if (typeof title !== 'string' || !title.trim() || title.length > 120 ||
      typeof description !== 'string' || description.length > 4000 ||
      !Number.isFinite(duration) || duration < 2 || duration > 14400 ||
      !Array.isArray(questions) || !questions.length || questions.length > 100) throw new Error('Invalid exam fields');
  let previous = 0;
  const normalized = questions.map((q, index) => {
    if (!q || typeof q.prompt !== 'string' || !q.prompt.trim() || q.prompt.length > 1000 ||
        !Number.isFinite(q.at) || q.at <= previous || q.at >= duration ||
        !Number.isInteger(q.seconds) || q.seconds < 5 || q.seconds > 900) throw new Error('Check question text, duration, and marker order');
    previous = q.at;
    if (q.type === 'choice' && Array.isArray(q.options) && q.options.length >= 2 && q.options.length <= 8 &&
        q.options.every(o => typeof o === 'string' && o.trim() && o.length <= 300) &&
        new Set(q.options.map(o => o.trim())).size === q.options.length &&
        Number.isInteger(q.correct) && q.correct >= 0 && q.correct < q.options.length) {
      return { id: index + 1, prompt: q.prompt.trim(), at: q.at, seconds: q.seconds, type: q.type, options: q.options.map(o => o.trim()), correct: q.correct };
    }
    if (q.type === 'timestamp' && Number.isFinite(q.correct) && q.correct >= 0 && q.correct <= q.at &&
        Number.isFinite(q.tolerance) && q.tolerance > 0 && q.tolerance <= 30) {
      return { id: index + 1, prompt: q.prompt.trim(), at: q.at, seconds: q.seconds, type: q.type, correct: q.correct, tolerance: q.tolerance };
    }
    throw new Error('Invalid answer key or options');
  });
  return { title: title.trim(), description, duration, questions: normalized };
}

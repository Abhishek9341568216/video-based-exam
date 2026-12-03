import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deadline, examInput, progress } from '../src/engine.js';

test('fair clock uses render time with a bounded acknowledgment window', () => {
  assert.equal(deadline(1000, 1800, 30), 31800);
  assert.equal(deadline(1000, 9999, 30), 33000);
  assert.equal(deadline(1000, null, 30), 33000);
});
test('playback cannot advance beyond the elapsed budget or next question', () => {
  assert.ok(Math.abs(progress(1, 10, 2000, 20, 15) - 3.3) < 1e-8);
  assert.equal(progress(1, 10, 2000, 20, 2), 2);
  assert.ok(Math.abs(progress(1, 18, 60000, 20, 15) - 7.9) < 1e-8);
  assert.equal(progress(4, 2, 1000, 20, 15), 4);
  assert.throws(() => progress(1, NaN, 1000, 20, 15));
});
test('authoring rejects duplicate options and future answer timestamps', () => {
  const data = { title: 'Test', description: '', duration: 24 };
  const q = { prompt: 'Question?', at: 4, seconds: 5 };
  assert.throws(() => examInput({ ...data, questions: [{ ...q, type: 'choice', options: ['A', ' A'], correct: 1 }] }));
  assert.throws(() => examInput({ ...data, questions: [{ ...q, type: 'timestamp', correct: 5, tolerance: 1 }] }));
  assert.equal(examInput({ ...data, questions: [{ ...q, type: 'timestamp', correct: 2, tolerance: 1 }] }).questions[0].id, 1);
});

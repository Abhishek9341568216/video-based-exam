import { db, passwordDigest, transaction } from './db.js';

export function seedDemo() {
  transaction(() => {
    for (const account of ['professor', 'student']) {
      if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(account)) {
        db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(account, account, passwordDigest('videolock-demo'));
      }
    }
    const body = {
      title: 'Measuring stream flow',
      description: 'Field methods · Hydrology 101\nDischarge is the product of cross-sectional area and mean velocity. In this exercise the area is 3 square meters and velocity is 2 meters per second.',
      duration: 27,
      questions: [
        { id: 1, type: 'choice', at: 8, seconds: 30, prompt: 'What is the discharge in cubic meters per second?', options: ['2', '5', '6', '9'], correct: 2 },
        { id: 2, type: 'choice', at: 19, seconds: 25, prompt: 'Which measurement uses meters per second?', options: ['Discharge', 'Cross-sectional area', 'Mean velocity'], correct: 2 }
      ]
    };
    db.prepare('INSERT OR IGNORE INTO exams VALUES (?, ?, ?, ?, ?, ?)').run('field-methods', 'professor', JSON.stringify(body), Date.now(), 'demo', 'WEBVTT\n\n00:00:00.000 --> 00:00:27.000\nDischarge equals cross-sectional area times mean velocity. Area: 3 m². Velocity: 2 m/s.\n');
    db.prepare('INSERT OR IGNORE INTO enrollments VALUES (?, ?, ?)').run('field-methods', 'student', 1);
  });
}

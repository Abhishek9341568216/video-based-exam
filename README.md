# VideoLock

A runnable, self-paced video assessment foundation from the VideoLock product blueprint. The professor authors timeline questions and publishes a version. The student watches an assigned video, answers timed questions, and downloads signed attempt receipts after submission.

## Run the demo

Use Node.js 24 or newer. FFprobe is required when uploading new video. The sample exam is included and runs without FFmpeg tools.

```sh
VIDEOLOCK_DATA=data/demo VIDEOLOCK_DEMO=1 npm start
```

Open `http://127.0.0.1:3210` on the same machine. Use either demo button. The professor can preview and revise the sample as a new draft. The student can take the sample once per demo database. To try again from scratch, start with a new demo data directory.

## Run with separate local accounts

Create the accounts through the CLI, supplying each password through standard input. Use a fresh database and distinct passwords of 14–256 characters.

```sh
VIDEOLOCK_DATA=data/local node src/account.js instructor professor < /path/to/professor-password
VIDEOLOCK_DATA=data/local node src/account.js learner student < /path/to/student-password
VIDEOLOCK_DATA=data/local npm start
```

Sign in as the instructor. Upload an H.264 MP4 and an English WebVTT caption file. Provide a transcript in the exam instructions, add questions, then preview and publish. Assign the student by username. The time multiplier applies to new attempts. Published exams can be revised into a new draft, which must be published and assigned separately.

The app binds to loopback. Keep the demo database separate from any real student data.

## Checks and receipt verification

```sh
npm test
```

Export the instance public key through a trusted channel. Verification requires that key and the downloaded bundle.

```sh
openssl pkey -in data/local/receipt.pem -pubout -out public-receipt-key.pem
node src/verify.js videolock-receipts.json public-receipt-key.pem
```

The verifier checks the sequence, previous hashes, signatures, and the final submission event. To compare an answer with its signed hash, hash the UTF-8 JSON serialization of the two-element array `[salt, response]` with SHA-256. Choices use zero-based indexes and timestamps use decimal seconds.

## Implementation limits

This version is single-instance and uses SQLite, local files, local accounts, and a local Ed25519 key. Exam results are visible to students immediately after submission. Playback progress governs question release. The authorized student receives a regular MP4 and can access its full contents once an attempt starts. The prototype uses a strict disconnect policy and zero network grace. A browser heartbeat demonstrates client-reported progress, with a server elapsed-time check bounding forward movement.

See `ARCHITECTURE.md` for the production migration, Key Gate protocol, data boundaries, and rollout criteria.

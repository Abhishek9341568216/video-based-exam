# VideoLock architecture

## Runtime and data ownership

| Module | Responsibility |
| --- | --- |
| Identity | Local role checks, scrypt password digests, opaque session IDs stored as hashes, eight-hour session expiry, strict cookies and same-origin writes |
| Authoring | Instructor-owned media and questions, server-side validation, immutable publication, independent draft revisions, per-exam enrollment |
| Attempt engine | One attempt per student and version, immutable accommodation snapshot, bounded playback progress, strict timing, recovery from persisted state |
| Ledger | Transactional Ed25519-signed events, previous-event hashes, salted answer commitments, an offline verifier |
| Media | Authenticated byte-range playback, streamed 50 MB upload limit, H.264 validation, caption delivery |

`src/db.js` creates the current schema. A published exam row is a version. `enrollments` grants access to that version. `attempts` holds the state and question cursor. `responses` enforces one lock per question and attempt, and `ledger` enforces unique sequence numbers per attempt. A single SQLite write transaction commits a response, receipt and cursor transition together. An identical retry receives the stored receipt. A changed or late response receives a conflict. Timeout transitions are applied during the next attempt request, using the stored deadline to decide the outcome. This version records accepted locks and timeouts. Rejected-request audit events and institutional review are future work.

## Core API

Requests use the authenticated session cookie and same-origin POSTs.

| Endpoint | Request | Response |
| --- | --- | --- |
| `POST /api/uploads` | Raw MP4 | Media ID and duration |
| `POST /api/exams` | Title, description, media ID, WebVTT, question list | Draft ID |
| `POST /api/exams/:id/publish` | Empty object | Version becomes immutable |
| `POST /api/exams/:id/enroll` | Student username and multiplier | Enrollment upsert |
| `POST /api/exams/:id/attempt` | Empty object | Existing or new attempt ID |
| `GET /api/attempts/:id/state` | Session | Position, visible question, deadline, submission state |
| `POST /api/attempts/:id/heartbeat` | `{"seq":12,"position":8}` | State with any newly opened question |
| `POST /api/attempts/:id/ack` | `{"question":1}` | Server deadline after bounded render acknowledgment |
| `POST /api/attempts/:id/answer` | `{"question":1,"response":2}` | Updated state and signed lock receipt |
| `POST /api/attempts/:id/submit` | Empty object | Score and attempt status |
| `GET /api/attempts/:id/receipts` | Submitted attempt | Signed chain and answer salts |

Treat future start windows, grace, pausing and release settings as immutable version policy, with approved per-student overrides copied at attempt creation. Record request timing decisions using synchronized server time. In a distributed deployment define the authoritative database clock and boundary behavior at ingress before testing deadline bursts.

## Target infrastructure

1. **Identity and storage.** Integrate university OIDC or SAML. Add institutions, courses, roster imports, and tenant-scoped resource keys. Authorize every resource access, including reviewer access and background jobs. Move the transaction model to PostgreSQL with idempotency and concurrent row-lock tests. Use Redis for short-lived playback state and shared throttles. Keep grades, deadlines, enrollment, and accepted receipts durable in PostgreSQL.
2. **Video pipeline.** Stream direct uploads into a private quarantine bucket. Process media in isolated workers with quotas, time limits, disabled network, and sandboxed FFmpeg. Require valid captions and transcripts. Use ciphertext-only CDN delivery and a separate authenticated Key Gate. Store wrapped keys in KMS. Separate receipt signing from content encryption. Publish trusted verification keys with rotation metadata and independently anchor ledger roots in write-once storage.
3. **Exam experience.** Add device checks, adaptive playback, explicit result release, a synchronized Premiere lobby, configurable reconnect policies, overlays with deterministic server-side seeds, and deferred/manual grading. Run any answer-overlap analytics as reviewer evidence with access controls, retention, and appeal. Include accessible controls and text alternatives in acceptance testing.

### Key Gate protocol design

1. The player starts an attempt and obtains a short-lived credential bound to its authenticated session and exam version. The manifest contains ciphertext URLs and key identifiers.
2. The player periodically sends attempt ID, monotonic sequence, server-issued freshness challenge, and media position. The gate atomically validates scope, ordering, server elapsed-time budget, replay protection, and the current question boundary.
3. The player requests the next block key. The gate checks the released frontier, playback state, and capped lookahead. The response is private and non-cacheable. Record key grants and policy decisions for review.
4. When verified progress reaches a question marker, the question endpoint releases only that instance. A capped render acknowledgment establishes its deadline. PostgreSQL serializes answer or timeout and writes the signed receipt before replying.
5. On reconnect the client resumes from durable state. Redis recovery must rebuild a conservative playback frontier. Key service degradation pauses new access without rewriting any deadline.

An authenticated client can simulate playback at an allowed rate or record released content. Time gating is useful as access control. It cannot establish that a student watched attentively. Restrict lookahead at question boundaries and validate all behavior with real segmented playback.

## Capacity and rollout gates

At 5,000 concurrent students, a five-second heartbeat interval implies roughly 1,000 heartbeat requests per second. A 30-second key interval implies roughly 167 key requests per second on average. Synchronized deadlines and starts create bursts above those averages. Measure p95 and p99 key latency, deadline write latency, error rate, database contention, playback stalls, and freshness after reconnect. Test saturation, restart during an open question, reconnect storms, Redis failover, and point-in-time recovery. Choose measured service objectives and pilot limits before promising capacity.

Before a real pilot, verify tenant isolation and access revocation, transport encryption, sandboxed uploads, backups and recovery, key rotation, browser and accessibility coverage, incident response, and institution-approved privacy, retention, accommodation and appeal policies. Keep sensitive exam content and raw answers out of routine logs and tracing.

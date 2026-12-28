# NEXUS Security Controls — Current Branch

Status legend: **Implemented & tested** means the fixture/HTTP suite executes the control; **Implemented, integration pending** means the code and an opt-in real-MySQL harness exist but the harness has not produced a result in this environment; **Partial** means a control has an explicit residual boundary; **Missing** means it is not implemented. This document describes the canonical case workflow, not the older forensic replay prototype.

Local checkpoint (2026-12-28): `pnpm check`, `pnpm test` (**14 files / 109 tests**), and `pnpm build` passed. [GitHub Actions run 52359417992](https://github.com/Yashmko/nexus/actions/runs/52359417992) also passed the real MySQL 8.4 migration, workflow/concurrency, and production-build steps on commit `d356204`. No claim is made that a real browser, deployed OAuth provider, object store, or production database has been verified.

## 1. Identity and session

| Control | Status | Implementation / boundary |
|---|---|---|
| OAuth/OIDC login bound to a one-time nonce | Implemented & tested | Manus state nonce plus callback cookie; OIDC state, nonce, PKCE, and return cookies in `server/_core/oidc.ts`. |
| Session JWT signature, expiry, required claims, and application binding | Implemented & tested | `server/_core/sdk.ts`; HS256 only, required identity/name claims, and `appId` equality. |
| Server-side session records and revocation | Implemented & verified in fixtures and MySQL 8.4 CI | `auth_sessions` stores a token identifier, never the bearer token. Logout revokes the row; legacy tokens are migrated using a hash of the token. |
| Session lifetime | Partial | Default TTL is eight hours (`SESSION_TTL_MS` can override it). Rotation and sign-out-everywhere are not implemented. |
| Cookie hardening | Implemented; deployed browser check pending | HTTP-only, path-scoped cookies. HTTPS uses the configured cross-site mode with `Secure`; plain HTTP uses `SameSite=Lax` because browsers reject `SameSite=None` without `Secure`. |
| Host-only OAuth state cookie on HTTPS | Implemented & tested | `__Host-oauth_state` is used for secure requests; plain-HTTP development uses `nexus_oauth_state`. |
| Bearer fallback for cookie-blocked browsers | Implemented & tested | The client forwards a mirrored session only when present; the server still verifies the JWT and database session. |
| Cron identity isolation | Implemented & tested | Cron receives the synthetic id `-1`, no persistent tenant session, and no accessible missions. |
| Administrator assignment | Implemented & tested | Only the configured `OWNER_OPEN_ID` is promoted during user upsert; roles are read from the database per request. |
| User directory | Implemented & tested | `missions.users` is administrator-only. |

## 2. Tenant isolation and authorization

Mission access is owner ∪ assigned participant ∪ administrator. Unknown and inaccessible missions return the same not-found response where applicable.

| Capability | Owner | Administrator | Analyst | Reviewer | Approver | Other authenticated user |
|---|---|---|---|---|---|---|
| Read case, participants, activity, evidence metadata, approvals | yes | yes | yes | yes | yes | no |
| Update/archive/assign case | yes | yes | no | no | no | no |
| Upload evidence | yes | yes | yes | yes | no | no |
| Request human review | yes | yes | yes | yes | no | no |
| Generate/export case reports | yes | yes | yes | yes | yes | no |
| Decide an assigned approval | yes, except own request | yes, except own request | no | no | assigned approver only | no |

The matrix is enforced in `server/db.ts`, not only in the React controls. Archived cases remain readable but reject mutations. Canonical reports are available to mission participants; legacy reports remain owner-scoped. Notification reads are additionally recipient-scoped for non-administrators.

| Control | Status | Notes |
|---|---|---|
| Exact evidence-object authorization | Implemented & tested | A mission-prefixed storage key must match a `mission_attachments` row for the same mission as well as pass mission access. Unregistered objects under an authorized prefix return 404. |
| Storage key validation | Implemented & tested | Rejects empty, absolute, traversal-shaped, over-long, backslash, and NUL-containing keys. |
| Private evidence bytes | Implemented; external provider pending | Local/S3 paths use the authenticated proxy; Forge signed URLs are only minted after authorization. Object-store CORS and namespace behavior remain external checks. |
| Public landing-page assets | Implemented with a residual risk | Forge non-`missions/` keys retain legacy public presign behavior. This is not a general private-object namespace guarantee. |
| Evidence download without third-party cookies | Implemented; browser check pending | The case workspace uses the credentialed fetch/blob helper, including the Bearer fallback when a mirrored session exists. |

## 3. Approval gate

| Control | Status | Notes |
|---|---|---|
| Durable request, assignee, decision, note, actor, and timestamps | Implemented & tested | Stored in `mission_approvals` and audited in `mission_activity`. |
| Separation of duties | Implemented & tested | A requester cannot assign or decide their own request, including administrators. |
| Assignee eligibility | Implemented & tested | A supplied assignee must exist and hold the mission's `approver` assignment. |
| Pending-only, assigned-approver decisions | Implemented & tested | Concurrent decisions use a row lock and a pending-status update guard. |
| Approval state gates mission transitions | **Missing** | No execution adapter exists. `missions.update` can change workflow status without consulting approval state; do not describe approvals as enforcement for an external executor. |
| Notification delivery ledger | Implemented; external delivery unverified | Rows record queued/sent/failed state. The optional notification provider is not a guaranteed delivery channel. |

## 4. Audit and evidence provenance

| Control | Status | Notes |
|---|---|---|
| Server-side activity attribution | Implemented & tested | Actor identity comes from the authenticated session, not client-supplied owner/actor fields. |
| Activity hash chain | Implemented & verified in fixtures and MySQL 8.4 CI | New rows include `previousHash` and `entryHash`; verification reports legacy rows separately. |
| Append-only database enforcement | **Missing** | The application database credential can still rewrite rows; hash chains are tamper-evident, not an access-control substitute. |
| Report-write audit events | Implemented & tested | Canonical report generation records an activity event with report id, revision, and content hash. |
| Evidence content digest | Implemented & tested | SHA-256 is computed server-side and stored with attachment metadata. |
| Evidence counters | Implemented & tested | Attachment creation increments `evidenceCount` in the metadata transaction. |
| Capture source/tool and custody transitions | **Missing** | Uploader, mission, key, size, MIME type, digest, and timestamp are present; source/tool metadata is not. |
| Evidence read auditing | **Missing** | Downloads are authorized but are not currently written as activity events. |
| Canonical report integrity | Implemented & tested in fixtures | Canonical snapshots have a SHA-256 content hash; altered snapshots are rejected on export. Legacy rows are explicitly labeled and are not claimed as canonical. |

## 5. Transport, CSRF, and input handling

| Control | Status | Notes |
|---|---|---|
| JSON-only tRPC mutations | Implemented & tested | The media type must be exactly `application/json` (parameters such as charset are allowed); form and text bodies are rejected. |
| Explicit Origin/Fetch-Site check | Implemented & tested | Cross-site metadata, `Origin: null`, malformed origins, and unconfigured foreign origins are rejected. |
| OAuth/OIDC callback nonce | Implemented & tested | Forged/missing state is rejected before token exchange. |
| No permissive CORS middleware | Implemented & tested | The application does not emit `Access-Control-Allow-Origin` or credentials for foreign origins. |
| Security headers | Implemented | `nosniff`, frame options, referrer policy, permissions policy, and production HSTS are set by the server. A full Content Security Policy is not yet implemented. |
| Body and evidence limits | Implemented | JSON/urlencoded parsers use an 8 MB limit; evidence is limited to 5 MB after base64 decoding. |
| Rate limiting | Partial | In-process per-client mutation and evidence limits exist. They are not distributed across replicas and do not replace per-account quotas. |
| Input validation | Implemented & tested | Zod schemas bound procedure inputs; ownership and actor fields are derived server-side. |

## 6. Secrets and data handling

| Control | Status | Notes |
|---|---|---|
| Secrets outside source control | Implemented | `.env` files and logs are ignored; configuration is read from environment variables. |
| Server credentials not returned to clients | Implemented & tested | No procedure returns database, OAuth, JWT, or storage credentials. |
| Raw evidence kept out of relational columns | Implemented | Attachment rows contain metadata and storage references only. |
| Development debug log redaction | Implemented & tested | Credential-shaped request/response headers are redacted by the development collector. Non-sensitive payloads can still be logged; the collector is development-only. |
| Stack traces hidden in production | Implemented | tRPC stack serialization remains development-only; unexpected errors use a generic message. |
| External storage namespace isolation | Unverified | Depends on the Forge/S3 deployment and signed URL policy. |

## 7. Testing and process

| Control | Status | Notes |
|---|---|---|
| Type check, Vitest, and production build | Implemented & passing locally | Test files are included in `tsconfig.json`; the current checkpoint has 109 passing tests. |
| Authorization and workflow regression tests | Implemented & tested | Synthetic in-memory Drizzle fixtures exercise real SQL shapes and router authorization. |
| Real MySQL migration and concurrency harnesses | Implemented & verified in MySQL 8.4 CI (run 52359417992) | `server/mysqlMigration.integration.ts` and `server/mysqlWorkflow.integration.ts` require an isolated `*_test` database and explicit opt-in. Fresh/upgraded migrations, workflow assertions, concurrent revisions, archive immutability, and session revocation passed. |
| Browser/end-to-end authorization tests | **Missing** | No real browser result is claimed. |
| Dependency/supply-chain scanning and SBOM | **Missing** | Not run in this checkpoint. |
| Deployment, backup/restore, and restart verification | **Missing** | No production deployment or data-migration result is claimed. |

## 8. Known gaps requiring a product or deployment decision

1. **Approval enforcement point (F-06):** define what an external execution adapter must check before acting.
2. **Session rotation/sign-out everywhere (F-12):** choose token lifetime, rotation, and revocation policy.
3. **Audit retention and append-only enforcement (F-08):** choose hash anchoring versus database privileges and define retention/export.
4. **Capture-source metadata (F-09):** define how evidence provenance is supplied by future adapters.
5. **Distributed abuse controls:** choose a shared rate-limit/quota store if multiple server replicas are deployed.
6. **External verification:** browser cookie/download behavior, object-store CORS/namespace policy, deployed OAuth configuration, production database grants/replication, and dependency auditing remain open until their respective checks run.

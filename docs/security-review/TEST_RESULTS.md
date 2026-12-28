# NEXUS Security Review — Test Results

> **Current-branch checkpoint — 2026-12-28.** On `arena/1a5efc80-nexus`, the following commands were executed locally: `corepack pnpm check` exited 0; `corepack pnpm test` passed **14 test files / 109 tests**; `corepack pnpm build` exited 0. The production build emitted the normal Vite chunk-size warning. Test files are now included in TypeScript checking. [GitHub Actions run 52359417992](https://github.com/Yashmko/nexus/actions/runs/52359417992) passed install, type check, tests, fresh/upgraded MySQL 8.4 migrations, real workflow/concurrency verification, and the production build on commit `d356204`. The final PR-head check is tracked separately. No authenticated browser E2E, deployed-provider, backup/restore, or production verification has been performed.
>
> The sections below are retained as historical baseline-audit evidence. Their older test counts, commit ids, environment statements, and limitations describe that earlier review, not the current branch. See `SECURITY_CONTROLS.md` for the current control matrix.

Every result below was produced by a command that was actually executed in the review environment. Nothing is projected, estimated, or copied from another run.

## 1. Environment

| Item | Value |
|---|---|
| Repository | `/home/user/nexus` at `d0ae072` (`main`) + this pull request's branch |
| Node | `v22.22.3` (npm from the image; `pnpm 10.4.1` installed with `npm i -g pnpm@10.15.1`) |
| Dependency install | `pnpm install --frozen-lockfile` → `Done in 11.2s` (lockfile respected; `@tailwindcss/oxide`, `core-js`, `esbuild` build scripts were skipped by pnpm's default policy, which does not affect the Vitest suite) |
| Test runner | Vitest 2.1.9 (`vitest.config.ts`, `include: server/**/*.{test,spec}.ts`) |
| Database | **None available.** No `DATABASE_URL`, no MySQL/MariaDB/SQLite binary, no Docker. Tenant-isolation tests therefore run against the in-memory Drizzle harness described in §5 |
| Browser | **None available** (`/usr/bin/chromium` absent), so the project's Playwright verification scripts were not run and no UI flow was executed |
| Production/live systems | **Not touched.** No external host was contacted; external services (Forge presign, OAuth token exchange, S3) are stubbed in tests |

## 2. Baseline before any change

```
$ pnpm test
 ✓ server/missions.test.ts (5 tests)
 ✓ server/auth.logout.test.ts (1 test)
 ✓ server/reports.test.ts (3 tests)
 Test Files  3 passed (3)
      Tests  9 passed (9)
```
The pre-existing suite covers only unauthenticated rejections, the admin-only user directory, and the logout cookie. It contained no test for ownership/assignment scoping, approvals, evidence, or provenance — matching the project's own roadmap item "the project should add unit tests for … ownership boundaries".

## 3. New tests added

| File | Tests | Covers |
|---|---|---|
| `server/security/authorization.test.ts` | 21 | Mission visibility per role (owner, analyst, reviewer, approver, unrelated user, administrator, unauthenticated); archived-mission filtering; sub-resource scoping (`activity`, `attachments`, `assignments`, `notifications`, `approvals`); owner/admin-only archive and assignment; admin-only user directory; mission creation; evidence upload scoping, attribution, filename sanitization, empty payload; report owner scoping and cross-owner `reportId` (IDOR); procedure allowlist (21 endpoints); client-supplied `ownerId`/`role` ignored |
| `server/security/approvalGate.test.ts` | 12 | Request/decide matrix for owner, admin, assigned approver, non-assigned approver, analyst, unrelated user, unauthenticated; non-pending re-decision; **self-assignment and self-decision rejection**; non-participant assignee (documented gap); audit attribution of requests and decisions; notification ledger row; demonstration that approvals do not gate mission state |
| `server/security/httpSurface.test.ts` | 9 | Real Express + tRPC over HTTP: authorized query, unauthenticated query, **GET mutation rejected**, form-urlencoded POST rejected, `text/plain` POST rejected, authorized POST executes and is attributed, unauthenticated POST rejected, no permissive CORS headers, forged OAuth `state` rejected |
| `server/security/storageProxy.test.ts` | 10 | Real `/manus-storage/*` handler over HTTP: anonymous evidence fetch denied, invalid/tampered session denied, non-participant denied, owner/analyst/approver/admin allowed, `Bearer`-only session allowed, traversal-shaped keys rejected, malformed mission keys rejected, public artwork still public, missing key, backend failure |
| `server/security/session.test.ts` | 8 | Session minted for this app accepted; `Bearer` fallback accepted; **foreign `appId` rejected**; foreign secret rejected; expired token rejected; empty name claim rejected; missing credentials rejected; cron identity sees no tenant missions |
| `client/src/lib/evidenceDownload.test.ts` | 11 | Evidence download helper: mirrored-session token parsing (including storage that throws), request options (cookie always, bearer when known), blob saved under the evidence file name on success, 401/404/503 do **not** save, transport failure flagged so the caller can fall back, no token sent when the session is absent |
| `client/src/lib/debugCollector.test.ts` | 10 | Debug collector loaded as the real file in a Node `vm` sandbox: `Authorization`/`Cookie`/`X-Api-Key` request headers redacted with non-sensitive headers preserved; `Set-Cookie`/`X-Session-Token` response headers redacted; case-insensitive matching against a case-preserving `Headers` double; **every documented credential header name** (`Proxy-Authorization`, `Authentication`, `X-Auth-Token`, `X-Session-Id`, `X-Amz-Security-Token`, …) redacted; unparsable header input fails closed (`_parseError`); credential-shaped **body** keys redacted and long values truncated; unload (`sendBeacon`) payload secret-free **including the >60 000-character truncation branch**; XHR payload secret-free; sensitive header names inside console arguments redacted. All assertions search the serialized payloads for the synthetic secrets, not just the marker |
| **Total new** | **81** | |

Test infrastructure (not tests): `server/security/inMemoryDb.ts` (in-memory Drizzle/MySQL fixture engine), `server/security/fixtures.ts` (synthetic role matrix), `server/security/harness.ts`, `server/security/httpClient.ts`, `server/security/testEnv.ts` (registered in `vitest.config.ts` `setupFiles`).

## 4. "Fails without the fix" evidence

Each fix was temporarily reverted in the working tree and the corresponding test re-run before restoring it. This is the evidence that the tests actually detect the defects (not that they merely pass).

### 4.1 Self-approval (`server/db.ts` guards reverted)

```
$ pnpm vitest run server/security/approvalGate.test.ts
 × approval requests > rejects a request that names the requester as its own approver
   → promise resolved "[ …(4) ]" instead of rejecting
 × approval decisions > denies a decision by the operator who raised the request (self-approval)
   → promise resolved "{ id: 900, missionId: 100, …(10) }" instead of rejecting
 Test Files  1 failed (1)
      Tests  2 failed | 10 passed (12)
```

### 4.2 Evidence access control (`server/_core/storageProxy.ts` reverted to `d0ae072`)

```
$ git show d0ae072:server/_core/storageProxy.ts > server/_core/storageProxy.ts
$ pnpm vitest run server/security/storageProxy.test.ts
 × denies an unauthenticated fetch of a mission evidence object        → expected 307 to be 401
 × denies a signed-in non-participant (horizontal privilege escalation) → expected 307 to be 404
 × rejects an invalid or tampered session token                        → expected 307 to be 401
 × rejects traversal-shaped keys regardless of session                 → 307 issued
 × fails closed for mission-prefixed keys that are not mission objects → 307 issued
 × keeps mission scoping for other sub-paths inside a mission prefix   → expected 307 to be 404
 Test Files  1 failed (1)
      Tests  6 failed | 4 passed (10)
```
A `307` here means the proxy returned a presigned URL — i.e. the object was retrievable.

### 4.3 Session app-id binding (`server/_core/sdk.ts` check reverted)

```
$ pnpm vitest run server/security/session.test.ts
 × rejects a token issued for a different application id
   → promise resolved "{ id: 1, openId: 'owner-a', …(7) }" instead of rejecting
 Test Files  1 failed (1)
      Tests  1 failed | 7 passed (8)
```

### 4.4 Debug-collector header redaction (test written against the unfixed collector)

The regression test was written and run **before** the collector was changed, so the failure is the evidence that the exposure was real — no revert step was needed.

```
$ pnpm vitest run client/src/lib/debugCollector.test.ts      # collector still unfixed
 FAIL  debug collector credential redaction > redacts Authorization, Cookie and API-key request headers before they are buffered
   AssertionError: expected 'Bearer nxs_live_9f3c1d7a5b2e4f6089abc…' to be '[REDACTED]'
 FAIL  debug collector credential redaction > redacts sensitive response headers, including Set-Cookie
   AssertionError: expected 'app_session_id=eyJhbGciOiJIUzI1NiJ9.r…' to be '[REDACTED]'
 FAIL  debug collector credential redaction > redacts header names case-insensitively even when the platform preserves casing
   AssertionError: expected 'Bearer nxs_live_9f3c1d7a5b2e4f6089abc…' to be '[REDACTED]'
 FAIL  debug collector credential redaction > does not leak credentials through the unload beacon payload
   AssertionError: expected '{"timestamp":…,"networkRequests":[{"…"request":{"headers":{"authorization":"Bearer nxs_live_9f3c1d7a5b2e4f6089abcdef01234567","cookie":"app_session_id=…"}}…' not to contain 'nxs_live_9f3c1d7a5b2e4f6089abcdef01234567'
 Test Files  1 failed (1)
      Tests  4 failed | 2 passed (6)
```

The two tests that passed pre-fix pin behaviour that was already safe (no XHR header capture; console arguments already redacted).

After the file was widened to 10 tests (§3), the same pre-fix collector fails 6 of them:

```
$ pnpm vitest run client/src/lib/debugCollector.test.ts     # pre-fix collector, widened file
 FAIL  … > redacts every documented credential header name, including names only the explicit list covers
 FAIL  … > keeps the truncated unload beacon secret-free
 … (plus the four failures listed above)
 Test Files  1 failed (1)
      Tests  6 failed | 4 passed (10)
```

The two additions that change verdict are the name-table test (the `authentication` entry is covered by the explicit list alone, since it matches no `sensitiveFields` substring) and the truncated-beacon test. The `_parseError` and request-body additions pass pre-fix, because they pin behaviour that was already safe.

## 5. Final state after the fixes

```
$ pnpm test
 ✓ client/src/lib/debugCollector.test.ts (10 tests) 40ms
 ✓ server/security/authorization.test.ts (21 tests) 82ms
 ✓ server/security/approvalGate.test.ts (12 tests) 102ms
 ✓ server/security/storageProxy.test.ts (10 tests) 96ms
 ✓ server/security/httpSurface.test.ts (9 tests) 137ms
 ✓ client/src/lib/evidenceDownload.test.ts (11 tests) 8ms
 ✓ server/security/session.test.ts (8 tests) 29ms
 ✓ server/missions.test.ts (5 tests) 5ms
 ✓ server/auth.logout.test.ts (1 test) 6ms
 ✓ server/reports.test.ts (3 tests) 3ms
 Test Files  10 passed (10)
      Tests  90 passed (90)
```
```
$ pnpm check      # tsc --noEmit
(no output — exit code 0)
$ pnpm build      # vite build + esbuild server bundle
✓ built in 5.38s
  dist/index.js  56.7kb
⚡ Done in 8ms
```

### Production-mode HTTP probe (temporary harness, not committed)

To check behaviour that unit tests cannot show (real Express middleware, real cookies, `NODE_ENV=production`), the app wiring of `server/_core/index.ts` was booted locally on `127.0.0.1:4599` against the synthetic fixtures and driven with `curl` and a real session cookie. The object-storage backend was stubbed (no egress from the review environment).

| Request | Observed |
|---|---|
| `GET /manus-storage/missions/100/evidence/…` anonymous | `401` `Authentication required` |
| same, unrelated signed-in user | `404` `Storage object not found` |
| same, tampered token | `401` |
| same, owner / analyst / approver / admin | `307` → signed URL (`Location` present) |
| same, `Authorization: Bearer <token>` only (no cookie) | `307` |
| `GET /manus-storage/missions/../secrets.txt` sent with `--path-as-is` and as `%2e%2e` | `400` `Invalid storage key` (plain `curl` normalizes `..` client-side and never reaches this path) |
| `GET /manus-storage/nexus-mark_bc2a72c9.png` anonymous | `307` (public artwork preserved) |
| `missions.archive` over GET (owner) | `405` `METHOD_NOT_SUPPORTED`; mission unchanged |
| `missions.archive` with `application/x-www-form-urlencoded` / `text/plain` | `415`; mission unchanged |
| `missions.archive` JSON with owner session | `200`, `status: "archived"`, audit row `mission_archived (actor=1)` appended |
| `missions.archive` JSON as a non-owner participant | `500` `Only a mission owner or administrator can archive this mission.` (see F-10: message is not masked) |
| `missions.requestApproval` naming the requester as approver | `500` `An approval request cannot be assigned to its own requester.`; no approval row created |
| `missions.requestApproval` from an unrelated user | `404` `Mission was not found or is outside your workspace.` |
| Cross-origin request (`Origin: https://attacker.invalid`) | no `Access-Control-Allow-*` headers emitted |
| `/api/oauth/callback` with forged `state`, no nonce cookie | `403` `invalid oauth state` |

Re-verified at `e05e7d8` with a second temporary in-process probe (real Express + tRPC middleware, synthetic fixtures, `NODE_ENV=production` set before the app modules load; script deleted afterwards):

```
$ pnpm tsx tmp-prod-error-probe.ts
denial (analyst-a archiving the owner's mission): 500
  [{"error":{"json":{"message":"Only a mission owner or administrator can archive this mission.",
    "code":-32603,"data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":500,"path":"missions.archive"}}}}]
  contains "stack": false
denial (outsider, not a participant): 404  "Mission was not found or is outside your workspace."
owner control                        : 200  archived: true
```

That confirms the F-10 correction on the current head: the internal denial message is returned verbatim in production with no stack trace, while the owner's archive still succeeds.

The verified `NODE_ENV=production` error payload for a denied action was `INTERNAL_SERVER_ERROR` (HTTP 500) with `message` intact and **no** `stack` field — this is the evidence behind the F-10 correction.

### Download helper against a live HTTP server

`client/src/lib/evidenceDownload.ts` was driven against the same local server with injected `save`/`fetchImpl` (temporary script, deleted afterwards):

```
init built for mirrored session: {"credentials":"include","headers":{"Authorization":"Bearer eyJ…"}}
result: {"ok":true,"status":200}
saved : {"name":"scan-output.txt","size":638,"type":"image/svg+xml;charset=utf-8"}
denied : {"ok":false,"status":401,"message":"Sign in again to download this evidence file.","network":false} | savedAnything: false
```
That is a bearer-only session (no cookie) exercising the exact helper the browser will run: authorized download saves a blob under the evidence file name; the unauthenticated control saves nothing. The bytes returned came from the harness's placeholder object route, because the sandbox has no route to real object storage.

### Debug-collector log redaction against a live dev server

The real collector file was loaded into a Node `vm` sandbox whose `fetch` is Node's own, so the collector's report POST travelled over real HTTP to the dev server started by the temporary preview harness (`setupVite` → the unmodified `vite.config.ts` plugin). A request carrying synthetic credentials was made, the report was flushed, and `.manus-logs/networkRequests.log` was inspected (script deleted afterwards; the log directory is git-ignored via `*.log`):

```
$ grep -c "nxs_live_e2e\|e2e-cookie\|forge_e2e" .manus-logs/*.log
.manus-logs/browserConsole.log:0
.manus-logs/networkRequests.log:0

$ cat .manus-logs/networkRequests.log
[2026-10-16T05:32:19.803Z] {"timestamp":1792128739659,"type":"fetch","method":"GET","url":"http://localhost:4599/__preview/session?as=owner","request":{"headers":{"accept":"text/html","authorization":"[REDACTED]","cookie":"[REDACTED]","x-api-key":"[REDACTED]","x-request-id":"e2e-1"},"body":null},"response":{"status":200,…},"duration":30,"error":null}
```

Non-sensitive headers survive and the credentials do not reach either log file. Not covered by this probe: response-side `Set-Cookie` redaction over the wire. The dev sign-in route (`/__preview/session?as=owner`) does return `Set-Cookie: app_session_id=…` (visible to `curl -i`), but neither Node's fetch nor a browser exposes `set-cookie` on a response object, so it never reached the collector here; that path is covered by the unit test that constructs an explicit `Response` with a `set-cookie` header.

### Independent CI run

The pull request CI workflow (`.github/workflows/ci.yml`: `pnpm install --frozen-lockfile` → `pnpm check` → `pnpm test` → `pnpm build`, Node 22) was executed by GitHub Actions on this branch:

```
$ gh run list --branch arena/a560927c-nexus
38856492975  e05e7d8  completed/success   # F-13 debug-collector redaction
38353753178  50fcf81  completed/success   # Part 2 client evidence download
38348954138  e906483  completed/success
38348880302  0180620  completed/success
```

Each run executes `pnpm install --frozen-lockfile` → `pnpm check` → `pnpm test` → `pnpm build` on Node 22. Commits pushed after this document was written (including documentation-only commits) are validated by the same workflow; the PR checks page shows the result for the current head.

### HTTP status codes observed (real server, synthetic fixtures)

| Request | Observed |
|---|---|
| `GET /api/trpc/missions.activity` (owner, batch query) | `200` + activity payload |
| `GET /api/trpc/missions.activity` (no session) | `200` envelope containing `UNAUTHORIZED` (no data) |
| `GET /api/trpc/missions.archive` (owner) | `405` `METHOD_NOT_SUPPORTED`; mission unchanged |
| `POST /api/trpc/missions.archive` with `application/x-www-form-urlencoded` (owner cookie) | `415` `UNSUPPORTED_MEDIA_TYPE`; mission unchanged |
| `POST /api/trpc/missions.archive` with `text/plain` (owner cookie) | `415`; mission unchanged |
| `POST /api/trpc/missions.archive` JSON, no session | `401` `UNAUTHORIZED`; mission unchanged |
| `POST /api/trpc/missions.archive` JSON, owner cookie | `200`; mission archived and an `mission_archived` activity row attributed to user 1 |
| `GET /manus-storage/missions/100/evidence/…` anonymous (pre-fix / post-fix) | `307` presigned / `401` |
| `GET /manus-storage/missions/100/evidence/…` non-participant (pre-fix / post-fix) | `307` presigned / `404` |
| `GET /manus-storage/nexus-mark_bc2a72c9.png` anonymous | `307` (public artwork preserved) |
| `GET /api/oauth/callback` with forged `state`, no nonce cookie | `403 invalid oauth state` |

## 6. Limitations and how to interpret these results

1. **The in-memory harness is not MySQL.** `server/security/inMemoryDb.ts` compiles the real SQL that Drizzle generates and evaluates it against synthetic rows, so the tests exercise the actual `WHERE` clauses and joins written by `server/db.ts`. It supports the statement shapes those helpers emit (`SELECT` with `inner/left join`, `WHERE`, `ORDER BY`, `LIMIT`, `INSERT … VALUES/ON DUPLICATE KEY UPDATE`, `UPDATE … SET … WHERE`) and throws on anything else. It does not model MySQL type coercion, collation, NULL semantics beyond equality, transactions, or isolation levels.
2. **Production code gained one test seam.** `server/db.ts` exports `__setTestDatabase()` so a Drizzle instance can be injected; `getDb()` returns it verbatim and production never calls it. This is the only production change made purely for testability, and it is additive (no behavior change).
3. **External services are stubbed.** The Forge presign call and the OAuth token exchange are replaced with local fakes; no network request leaves the machine. Consequently the *upstream* behavior of those services is not verified (see `FINDINGS.md` U-1/U-2).
4. **No browser, no UI execution.** Client-side gating, visual/interaction behavior, and the evidence-download helper's DOM path (`URL.createObjectURL` → anchor click, and the `window.open` fallback) were not executed; the helper is covered by unit tests with an injected transport/save, and exercised against a live HTTP server with an injected save. Cookie-mediated sessions are simulated with a minted `app_session_id` cookie; the `Bearer` path is simulated with an `Authorization` header.
5. **No production verification.** No deployed environment, real user record, or external target was accessed. The 90 passing tests are evidence about the reviewed commit's logic, not a statement that the application is secure.
6. **Tests are not a coverage metric.** No coverage tooling was run and no coverage percentage is claimed.
7. **Re-run before relying on these results.** The commands are `pnpm install --frozen-lockfile && pnpm test && pnpm check && pnpm build` (see `README.md`).
8. **The debug-collector tests do not run a browser.** `client/public/__manus__/debug-collector.js` is loaded into a Node `vm` sandbox with stub `window`/`document`/`XMLHttpRequest`/`navigator`; the fetch wrapper's own report POST is played by a recording `fetch` whose payload is asserted against what `vite.config.ts` writes to `.manus-logs`. That covers the collector's capture and redaction logic, but not a real browser's `Headers`/`sendBeacon`/`XMLHttpRequest` implementations, and it cannot observe what a browser would put into the log. The end-to-end variant of this check (collector POST driven over real HTTP to a locally running dev server, log file inspected) is described in §5.
9. **Historical limitation only:** the baseline review excluded test files from TypeScript checking. The current branch includes them in `tsconfig.json`, so `pnpm check` validates production and test sources; Vitest still executes the tests separately.

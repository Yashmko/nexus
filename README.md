<div align="center">

<img src="docs/nexus-mark.svg" width="120" alt="NEXUS mark — four converging evidence paths" />

# NEXUS

### Security missions, not scanner dashboards. 🛡️

**NEXUS is a governance-first security mission-control workspace for authorized security testing.** It turns an assessment into a traceable mission ledger — where every action has scope, every conclusion has evidence, and every consequential transition has an accountable decision.

`TypeScript` · `React 19` · `Vite 7` · `Tailwind CSS 4` · `Express` · `tRPC 11` · `Drizzle ORM` · `MySQL-compatible` · `S3-compatible storage`

![License: MIT](https://img.shields.io/badge/license-MIT-8DA4B5?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square)
![Vite](https://img.shields.io/badge/Vite-7-646CFF?style=flat-square)
![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-4-38BDF8?style=flat-square)
![Express](https://img.shields.io/badge/Express-4-9CA3AF?style=flat-square)
![tRPC](https://img.shields.io/badge/tRPC-11-0F172A?style=flat-square)
![Drizzle ORM](https://img.shields.io/badge/Drizzle%20ORM-0.44-C7F564?style=flat-square)
![Vitest](https://img.shields.io/badge/Vitest-ready-ACC267?style=flat-square)
![Governance first](https://img.shields.io/badge/philosophy-governance%20before%20automation-8DA4B5?style=flat-square)

📖 Full technical description → **[NEXUS_PROJECT_DETAILS.md](NEXUS_PROJECT_DETAILS.md)**

**Current branch:** the active entry point is an authenticated, database-backed **Case Workspace**. It replaces the synthetic demo entry point with real case ownership, participants, evidence metadata, approval decisions, audit events, and canonical report revisions. The older forensic replay components remain in the repository for reference but are not rendered by `Home.tsx`.

</div>

---

## 🔭 Why NEXUS exists

Conventional security tooling drowns operators in scanner output while hiding the operational decision trail. A typical dashboard will show a host, a finding, or a severity score — but rarely *whether the target was authorized, which approval enabled the action, which evidence supports the conclusion, or which hypothesis was rejected*.

NEXUS inverts that model. A security assessment is treated as a **controlled mission** with a visible chain of reasoning. Every important state answers four questions:

> **What was permitted? → What was attempted? → What evidence supports the conclusion? → Who approved the next action?**

## ⚔️ The NEXUS difference

| Instead of a… | NEXUS gives you a… |
|---|---|
| Scanner dashboard | **Replayable forensic mission timeline** |
| Generic "run" button | **Durable approval gate** — with actor, note, and timestamp |
| Detached file list | **Evidence wired into hypotheses, findings, and decisions** |
| Opaque automation | **Governance before automation** — scope, audit, and approval designed in *before* any tool is allowed to act |
| Neon cyberpunk UI | **Restrained forensic-ledger operations room** |

## 📦 What's inside

### 🎯 Mission Timeline Replay
The visual spine of NEXUS — a chronological ten-stage mission spine:

```
TARGET → SCOPE → RECON → ATTACK SURFACE → TEST → HYPOTHESIS → CRITIC → VALIDATION → EVIDENCE → REPORT
```

Play, pause, step, and reset the whole assessment like a case file. Select any stage to inspect its metadata, tools, assigned agent, hypotheses, and evidence context — with keyboard shortcuts for rapid operator navigation.

### 🛡️ Approval workflow
Mission participation and ownership checks, visible authorization posture, durable approval requests and decisions, recipient-scoped notification records, and an explicit role matrix. Analysts and reviewers can contribute evidence and request review; approvers decide assigned requests. Approval decisions **do not currently gate mission status changes or an external executor**; see F-06 in the [security review](docs/security-review/FINDINGS.md).

### 🧾 Evidence custody
Evidence records capture uploader, artifact metadata, mission context, and a server-computed SHA-256 digest. Raw bytes are designed for private S3-compatible/local storage while the database keeps the metadata. Mission-prefixed downloads require a session, mission access, and an exact registered attachment key. External object-store integrity, capture-source metadata, and read-event auditing remain open (F-08 and F-09).

### 🗺️ Interactive Attack Surface
A topology-style map of assets and services with live search, type/risk filters, a detailed asset inspector (services, exposures, evidence provenance), and direct navigation into linked findings and evidence.

### 📋 Findings & Evidence registers
Searchable, filterable forensic registers with full review states — validated, rejected, carried into the report — and detailed provenance views.

### 📚 Authenticated case workspace
A real case ledger, not a fixture list: create cases, inspect canonical ownership and scope, manage analyst/reviewer/approver assignments, request and decide approvals, preserve evidence, review audit events, and archive — all behind secured tRPC procedures. Archived cases remain readable and reject mutations.

### 📄 Canonical reports with history
Persisted report revisions include the canonical case, participants, approvals, activity, selected evidence, and a SHA-256 content hash. The authenticated server exports **Markdown / JSON**; altered canonical snapshots are rejected. Legacy report rows remain separately labeled and are not claimed as canonical. Browser-side PDF export remains available in the older report workspace, not as a claim of server-side PDF generation.

### 🔍 Audit ledger
A mission-scoped operational history covering lifecycle changes, assignments, approvals, attachments, notifications, and report generation. New entries form a SHA-256 hash chain and are verified by the Activity view; legacy entries are identified separately. Database append-only privileges, retention/export, and evidence-read auditing remain roadmap items.

### 🧰 Safe tooling surfaces
A tool registry and terminal staging interface that communicate status, command context, and execution boundaries as UI state — deliberately **non-executing** until governed adapters exist.

## 🏗️ Architecture

```text
Authenticated browser
        │
        ▼
React 19 + TypeScript + Tailwind CSS
        │
        │  typed tRPC client · React Query cache · SuperJSON
        ▼
Express server + tRPC router
        │
        ├──▶ Manus OAuth or OIDC session context
        ├──▶ Drizzle ORM ──▶ MySQL-compatible database
        ├──▶ S3-compatible object storage (evidence bytes & artifacts)
        └──▶ Future isolated execution service
                └── approval-aware adapter workers · redacted output · audit events
```

## 🧰 Technology stack

| Layer | Technology | Role |
|---|---|---|
| Language | **TypeScript** | Shared type safety across client, server, schema, and tests |
| UI | **React 19** + **Vite 7** | Component-based workspace, dev server, HMR, production bundling |
| Styling | **Tailwind CSS 4** + custom CSS | Responsive layout plus the forensic-ledger visual system |
| Typography | **Space Grotesk** + **IBM Plex Mono** | Display hierarchy; machine/evidence data treatment |
| Icons | **Lucide React** | Consistent operational iconography |
| Server | **Express 4** | HTTP server and application host |
| API | **tRPC 11** + **SuperJSON** | End-to-end typed client/server procedures with structured values |
| Client data | **TanStack React Query** | Query caching, mutation state, invalidation |
| Auth | **Manus OAuth** | Authenticated browser sessions and server-side user context |
| ORM | **Drizzle ORM** | Type-safe relational schema and queries |
| Database | **MySQL-compatible** (TiDB-style) | Mission, report, approval, audit, and metadata records |
| Object storage | **S3-compatible helpers** | Evidence and artifact bytes outside the relational DB |
| Reports | **jsPDF** + browser Markdown/JSON | Local report export formats |
| Validation | **Vitest**, **tsc**, **Playwright Core** | Unit tests, static checks, browser interaction tests |

## 📁 Repository layout

```
client/    React 19 SPA — mission shell, timeline replay, workspaces, portfolio, audit panel
server/    Express + tRPC — protected procedures, database helpers, storage, tests
shared/    Shared types, constants, and error contracts
drizzle/   Drizzle schema, relations, and SQL migrations
docs/      Brand assets and the security review deliverables (docs/security-review/)
```

**Data model:** `users` · `auth_sessions` · `report_records` · `missions` · `mission_assignments` · `mission_approvals` · `mission_activity` · `mission_attachments` · `mission_notifications` — separating identity, revocable sessions, governance, operational history, evidence metadata, and canonical report snapshots. See `drizzle/0003_canonical_case_contracts.sql` for the additive upgrade migration.

## 🚀 Getting started

CI uses Node.js 22 and the pnpm version declared in `package.json`.

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

The environment template lists the service configuration needed for authenticated, persisted workflows. Fill in your own MySQL-compatible database and Manus OAuth configuration; hosted storage integrations require their corresponding service credentials. The development server alone does not provision those services. Apply migrations only against a development database you control.

For validation without configuring a live service, run the type check, test suite and production build. The [security test results](docs/security-review/TEST_RESULTS.md) describe fixture coverage and limitations.

| Command | What it does |
|---|---|
| `pnpm check` | Type-checks the entire workspace (no emit) |
| `pnpm test` | Runs the Vitest suite |
| `pnpm build` | Produces client and server production bundles |
| `pnpm db:push` | Generates & applies Drizzle migrations |

### Real MySQL verification

The default test suite uses synthetic in-memory fixtures and never requires a database. To opt into destructive verification, use a **dedicated database whose name ends in `_test`** and set both the explicit opt-in and its connection URL:

```bash
NEXUS_MYSQL_TEST=isolated \
MYSQL_MIGRATION_TEST_DATABASE_URL='mysql://user:password@127.0.0.1:3306/nexus_migration_test' \
pnpm test:mysql:migration

NEXUS_MYSQL_TEST=isolated \
MYSQL_TEST_DATABASE_URL='mysql://user:password@127.0.0.1:3306/nexus_workflow_test' \
pnpm test:mysql:workflow
```

The migration harness checks baseline-to-canonical upgrades and fresh installs. The workflow harness uses synthetic rows, local temporary evidence storage, concurrency checks, and cleanup. Neither command should be pointed at a development or production database. GitHub Actions runs both against an isolated MySQL 8.4 service; consult the PR checks for the actual result.

## ⚠️ Safety boundary — read this

NEXUS is designed for **authorized security testing only**. The current implementation is a governed investigation and reporting workspace — **it does not scan public targets, silently execute offensive tools, or claim operations that were never run**. That is an architectural decision, not a limitation to be hacked around.

Before any future execution adapter may act, the platform must enforce the full sequence:

```text
Mission exists → user authenticated → permitted role → target in scope
→ compatible approval → approval current & not revoked → execution intent audited
→ adapter runs with bounded permissions & timeout → output redacted & stored with provenance
→ operator reviews evidence and conclusion
```

## 🔒 Security review

A security-focused review of the governance surface — role-based access control, server-side authorization, approval gates, audit logging, and evidence provenance — lives in **[docs/security-review/](docs/security-review/)**:

| Document | Contents |
|---|---|
| [THREAT_MODEL.md](docs/security-review/THREAT_MODEL.md) | Assets, trust boundaries, roles, attack scenarios, assumptions |
| [FINDINGS.md](docs/security-review/FINDINGS.md) | Confirmed defects, gaps and unverified areas with evidence and reproduction steps |
| [TEST_RESULTS.md](docs/security-review/TEST_RESULTS.md) | Commands, pass/fail counts, and the limitations of those results |
| [SECURITY_CONTROLS.md](docs/security-review/SECURITY_CONTROLS.md) | Implemented controls versus missing or unverified controls |

The review covers the server-side authorization model and its regression tests. It is not a statement that the application is free of vulnerabilities, and several controls remain unimplemented (see `SECURITY_CONTROLS.md`).

## 🗺️ Roadmap

| Phase | Focus |
|---|---|
| **A — Core execution service** | Python `nexus-core` package + CLI with local SQLite model, language-neutral contract |
| **B — Governed adapter contract** | Capability declaration, safe command construction, redaction, evidence registration — one adapter at a time, authorized lab only |
| **C — Tauri sidecar** | Local desktop distribution with a narrow loopback IPC contract — never a remote execution endpoint |
| **D — AI orchestration** | Agents that *propose, prioritize, and challenge* — never silently expand scope or execute destructive actions |
| **E — Authorized demo lab** | An isolated, clearly-marked vulnerable lab for adapter validation |
| **F — Production readiness** | Logging, audit export, retention, authorization expiry, hardening, CI, observability |

## 🎨 Design language

Charcoal and slate surfaces. Off-white content. **Signal Slate `#8DA4B5`** reserved for the active timeline point, keyboard focus, and selected mission context. Semantic red, amber, and green appear *only* when communicating a real security or approval state. It should feel like a serious forensic operations room — not a neon cyberpunk dashboard.

## 📜 License

Released under the [MIT License](LICENSE). Use NEXUS on systems you are explicitly authorized to test.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow and [SECURITY.md](SECURITY.md) for vulnerability reporting.

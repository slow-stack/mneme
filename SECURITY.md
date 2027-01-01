# Security Policy

> **English** | [中文](#安全策略)

---

## Supported Versions

We actively maintain the latest minor version. Security fixes are backported to the latest patch release, and critical fixes may be backported to the previous minor version.

| Version | Supported | Status |
|---|---|---|
| 0.19.x | ✅ Yes | Active development |
| 0.18.x | ⚠️ Best-effort | Critical fixes only |
| < 0.18.0 | ❌ No | Please upgrade to 0.19.x |

**End-of-life notice**: 0.18.x is in best-effort maintenance (critical fixes only). Its end-of-life date will be announced in advance; after that date no security fixes will be provided for 0.18.x. Security support for 0.17.x and below has ended — please upgrade to 0.19.x.

---

## Known Security Features

The following security features are implemented and maintained in the project:

| Feature | Description | Status |
|---|---|---|
| `apiToken` Authentication | When a token is configured, **write** routes plus the sensitive reads (`/export`, `/external-api`, `/vector-config`, `/maintenance/*`, `/share`) require `Authorization: Bearer <apiToken>`; comparison uses `crypto.timingSafeEqual`. Plain reads stay open by design — see [Security Model](#5-security-model-what-actually-protects-what) | ✅ Implemented |
| `policyEpoch` Memory Governance | Bumping `policyEpoch` downgrades all prior `dream_runs` to historical evidence; their receipts no longer drive real-time memory decisions | ✅ Implemented |
| `conflictFreezeEnabled` Conflict Freeze | Conflicting memories are not auto-merged; they are flagged as pending human review, preserving data integrity | ✅ Implemented |
| CAS (Compare-and-Swap) Guard | Prevents concurrent write conflicts; ensures atomic write operations | ✅ Implemented |
| Digest Baseline Audit | Memory updates are compared against digest baselines to detect unauthorized changes | ✅ Implemented |
| `failure_memories` Audit Trail | Every failed write operation is logged for forensic analysis | ✅ Implemented |
| `recall_run` Search Audit | Every search operation is recorded with timestamp and query metadata | ✅ Implemented |
| Local-First Data Processing | Local by default; **not** zero-network: with an OpenAI-compatible embedder (`embedProvider`, default `openai`) memory text is POSTed to the configured endpoint, and consolidation/summarization send text to the host LLM. Local model downloads (runtime) and the npm registry version check are the only other outbound calls | ⚠️ Conditional |
| No Telemetry | No analytics and no remote logging of memories; the plugin does make the outbound calls listed above (version check, model download, configured embedder/LLM) | ✅ Implemented (no telemetry) |
| Query Sanitization | LIKE-query escaping, **bounded paging** (`limit` ≤ 1000, `topK` ≤ 200, request body ≤ 4 MiB), and Markdown mirror escaping prevent injection, memory amplification and malformed input | ✅ Implemented |
| `entityExtractionEnabled` Opt-In Entity Extraction | Entity extraction is opt-in via configuration (default: off), minimizing data processing by default | ✅ Implemented |
| Graceful Degradation | System falls back to keyword search on component failure; no crash | ✅ Implemented |
| Human-Editable Mirrors | All memories mirrored to Markdown files; users can verify and reconstruct data | ✅ Implemented |
| Mirror Generation CAS/Fence | Mirror sync is bound to a monotonic `generation` counter with CAS/fence semantics; stale or concurrent mirror writes are rejected | ✅ Implemented |
| Crash-Recovery Debt Model | Business writes atomically bump `desired generation` in the same transaction; after a crash, `recoverMirror` replays the debt instead of silently skipping repairs | ✅ Implemented |
| `/health` Auth-Gated Endpoint | Health endpoint requires `apiToken`; error codes are sanitized (no-space / permission / sync-failed) and read failures fail closed as `unknown` | ✅ Implemented |
| Fail-Closed Input Validation | Generation counters and hot-memory parameters are validated (`Number.isInteger`, finite, non-negative) with SQL `CHECK` constraints; invalid input falls back to safe defaults or is rejected | ✅ Implemented |
| Hybrid Score Clamping | Hybrid fusion scores are clamped to [0, 1] to prevent vector + BM25 stacking from breaking normalization bounds | ✅ Implemented |
| Standalone External API (opt-in) | Optional per-plugin HTTP server for ecosystem integrations, bound to `127.0.0.1` by default with an auto-generated persistent Bearer token (`timingSafeEqual` verified); `/health` is the only unauthenticated route; binding a non-loopback host is an explicit operator decision | Implemented |
| Tag Sanitization | Tag normalization reuses the sanitizer; `autoTag` skips forgotten memories; `setMemoryTags` runs inside a SAVEPOINT for atomic rollback | ✅ Implemented |

### Standalone External API

The plugin can optionally start its own HTTP server (`externalApiEnabled`, default **off**) so other plugins, CLIs, and desktop tools can read and write memories without going through the DSH host port.

- **Loopback by default**: the server binds `127.0.0.1:8790` (`externalApiHost` / `externalApiPort`, or persisted panel settings). Rebinding to a non-loopback address exposes the store to your network and is an explicit operator decision.
- **Token authentication**: every route except `GET /health` requires `Authorization: Bearer <token>`; the token is auto-generated on first use, persisted in the plugin settings store and verified with `timingSafeEqual`. To rotate it, clear the persisted value (settings kv key `external_api`) and let the next boot mint a new one — there is no rotate endpoint yet.
- **Surface**: memories read/write (`GET/POST /memories`, `GET/PUT/DELETE /memories/:id`, `GET /search`, `GET /context`, `GET /status`), profile/rules **reads** (`GET /profile`, `GET /rules`), `GET /memory/provenance`, `POST /bootstrap` and `POST /maintenance/reclaim` (the host-side twin `/api/dsh-mneme/maintenance/reclaim` also answers `GET` for dry-run previews). Writes go through the same dedupe + quality-filter path as in-conversation saves. The full route list lives in [docs/DAEMON.md](dsh-mneme/docs/DAEMON.md).
- **CLI**: `bin/cli.mjs` is a thin client over this API and stores its credentials in `~/.dsh-mneme/cli.json` - treat that file like any credential file.

---

## Reporting a Vulnerability

### Please DO NOT

- Open a public issue for security vulnerabilities
- Post exploit details in discussions or comments
- Submit PRs that expose security flaws without prior coordination

### Please DO

1. **Email** `work@modusensus.space` (or open a **private security advisory** via [GitHub Security Advisories](https://github.com/slow-stack/mneme/security/advisories))
2. Include:
   - A clear description of the vulnerability
   - Steps to reproduce (minimal test case preferred)
   - Impact assessment (data exposure? local-only? remote?)
   - Affected versions
   - Your proposed fix (if any)
   - Whether you are requesting credit / disclosure preferences

### Scope and Out of Scope

**In scope** — issues this policy covers:
- Remote API authentication or authorization bypass (`apiToken`-protected surfaces)
- Memory integrity violations (CAS/fence bypass, unauthorized overwrite, replay paths)
- Mirror consistency and recovery logic that can cause silent data corruption
- Exploitable vulnerabilities in shipped runtime dependencies (supported versions only)

**Out of scope** — we will not act on:
- Social engineering or phishing against maintainers or users
- DoS claims that require unrealistic local resource exhaustion with no product defect
- Vulnerabilities present only in unsupported versions (`< 0.10.0`)
- Best-practice hardening suggestions with no demonstrable security impact

Not sure whether your finding is in scope? Report it anyway via the private channel — we will triage and respond.

### Response Timeline

| Phase | Time | Action |
|---|---|---|
| Acknowledgment | Within 48 hours | We confirm receipt and assign a tracking ID |
| Initial Assessment | Within 7 days | We validate severity and scope; we may request additional information |
| Fix Development | Severity-dependent | Critical: ≤ 14 days; High: ≤ 30 days; Medium/Low: next release |
| Validation & Testing | 1–3 days after fix | We run regression and security tests on the patch |
| Coordinated Disclosure | At fix release | We publish a security advisory and release patch simultaneously |

**Note**: For Critical vulnerabilities, if a full fix cannot be developed within 14 days, we will provide a temporary mitigation or workaround within that timeframe.

### Escalation (If You Do Not Hear Back)

- If you do not receive an acknowledgment within **48 hours**, re-send to `work@modusensus.space` with subject prefix: `[SECURITY][FOLLOW-UP]`.
- If there is still no response after another **48 hours**, open a **private security advisory** via [GitHub Security Advisories](https://github.com/slow-stack/mneme/security/advisories) and reference your original report timestamp.
- Do not disclose details publicly while escalation is in progress.

### Severity Classification

We follow the [CVSS v3.1](https://www.first.org/cvss/v3.1/specification-document) standard:

- **Critical** (9.0–10.0): Remote code execution, unauthorized data exfiltration, bypass of core security controls
- **High** (7.0–8.9): Local privilege escalation, significant data integrity compromise, DoS with high impact
- **Medium** (4.0–6.9): Information disclosure under specific conditions, partial bypass of controls
- **Low** (0.1–3.9): Minor information leakage, defense-in-depth improvements

---

## Security Design Principles

### 1. Local-First (not zero-network)

- Storage, keyword/BM25 search, mirroring and the injection pipeline are entirely local
- Embeddings and consolidation **run locally only when configured to**: `embedProvider` defaults to `openai`, which POSTs memory text to the endpoint you configure; `autoDream` / `autoSummarize` send text through the host LLM. Set `embedProvider: local` (plus the local runtime) if text must not leave the machine
- Other outbound calls: the npm registry version check, and local model downloads when the runtime is provisioned
- No telemetry, no analytics, no remote logging of memory content

### 2. Fail-Safe by Default

- Any component failure (LLM, embedder, reranker) degrades gracefully to keyword search
- Malformed input never crashes the plugin or corrupts the database
- Concurrent write conflicts are resolved via CAS (compare-and-swap) guards

### 3. Audit Everything

- Every `autoDream` run generates a cryptographically verifiable receipt
- Every memory update creates a `failure_memories` audit trail
- Every search records a `recall_run` for later inspection

### 4. Human Sovereignty

- All memories are mirrored to human-editable Markdown files
- Machine writes vs. human edits are distinguished via digest baselines
- Users can fully reconstruct the database from Markdown mirrors alone

### 5. Security Model: What Actually Protects What

The token is a lock on the **write** surface, not a wall around the whole API.

- **The real boundary is loopback + the DSH host listener.** The host-side routes (`/api/dsh-mneme/*`) are mounted on the DSH port, which binds `127.0.0.1`. Every one of them asks the host for a verdict before doing anything else — DSH 0.2.x: `ctx.connection.requestRejection(req)` (status code or `undefined`); DSH 0.3.x: `ctx.connection.admit(req)` (`{ peer }` or `{ rejection }`, read through `?.[Symbol.for("cordis.original")]` when cordis wraps the service in a traceable proxy) — so the host's own fence against DNS rebinding and cross-site browser requests applies to this plugin's routes too: a page open in your browser cannot call them, and gets `403` (fence) or `401` (not signed in to the host) instead of memory data. That fence is not identity: any process already running locally, and any page in the host's own origin, is inside the perimeter. If the check itself throws (for example while the host service is being torn down), the request is rejected with `503` and `{"error":"connection-unavailable"}` rather than skipped — an exception must not fall back to fail-open. When the host provides no `connection` service (headless, an older host, tests), the check is skipped and behaviour falls back to what it was before this gate existed — a missing host service must not 401 the panel.
- **Authentication is opt-in and fail-open.** `apiToken` defaults to empty; while it is empty, `isAuthorized()` returns true for every request — reads *and* writes. Setting a token gates the write routes and the sensitive reads; it does not gate plain reads.
Request-body transport failures are never treated as an empty body: when a request errors or aborts before completion (and below the 4 MiB cap), readBody answers 400 { error: "request-incomplete" } and resolves null, and callers such as the entity prune and batch-delete routes return without touching the database (so a half-sent {"dryRun":false} cannot delete on a dropped connection). Also on gated entity routes, token authentication runs before the method check: a missing token answers 401 even on a non-POST method, and an authenticated non-POST is answered per route: /entities/delete returns 405, whereas /entities/prune returns 404.

- **Open reads (no token even when one is configured)**: `GET /`, `/info`, `/version-check`, `/list`, `/recall-stats`, `/search`, `/semantic`, `/semantic/llm-audit`, `/semantic/llm-audit/stats`, `/semantic/consolidation-stats`, `/semantic/graph/*`, `/entities`, `/memories/entities`, `/workspaces`, `/dream-status`, `/inject-status`, `/inject-preview`, `/pipeline`, `/candidates`, `/diary`, `/diary/entry`, `/diary/library`, `/diary/library/entry`, `/diary/agent-audit`, `/llm-providers`, `/config-keys`, plus the `GET`/`HEAD` branches of `/profile`, `/rules`, `/persona`, `/persona/session`, `/profile-facts`, `/profile-digest`, `/mode`, `/features`, `/settings-pack`, `/commands`, `/nudge`, `/diary/compose`, `/diary/export`, of the two share-receive routes `/receive` and `/receive/undo`, of `/profile-facts/apply`, of the six chorography read routes `/choro/repos`, `/choro/modules`, `/choro/page`, `/choro/search`, `/choro/claims`, `/choro/run` (M1/finale: they read repo-local wiki pages and `choro_*` index tables — not memory rows; with `chorographyEnabled` off they uniformly answer `409 disabled`, the #497 mount-anyway-gate-in-logic pattern), of the two T1 job routes `/choro/t1` and `/choro/t1/status` (same `token-write` shape as `/choro/run`: the only token-exempt branch is a `405`, and the POST itself answers `409 disabled` unless both `chorographyEnabled` and `chorographyT1FromPanel` are on), and of the three `token-write` knowledge-base routes `/kb/collections`, `/kb/ingest` and `/kb/search` (again only a `405` is genuinely open on them, because `needsToken()` exempts `GET`/`HEAD` under `token-write`; the two plain-`token` reads under `/kb/*` stay gated even on `GET`). `/choro/run` is the same shape as `/receive`: a `token-write` route whose GET branch is token-exempt, so the only genuinely open thing on that path is a `405` — the POST write itself stays gated. Treat them as readable by anything local. `/receive` and `/receive/undo` belong on this list even though they write: under the `token-write` policy, `needsToken()` exempts `GET`/`HEAD` from the token, so the only thing genuinely open on those two paths is a `405` — no read branch exists. `/profile-facts/apply` is POST-only for the same reason (its only open branch is a `405`). The `GET` branch of `/profile-facts` stays open even while `profileFactsEnabled` is off: facts survive a switch-off and the panel must be able to show them (same reasoning as `GET /profile`). This section mirrors the policy declarations rather than anyone's intent, which is why a write route shows up under "open reads"; `dsh-mneme/test/security-doc.test.js` compares both lists against the routes actually mounted, in both directions.
- **Gated routes (when a token is configured)**: every write — `/create`, `/update`, `/delete`, `/entities/delete` (POST-only batch hard-delete of entities plus their `entity_attrs` / `entity_relations` rows in one transaction; any other method gets 405), `/import`, `/bootstrap`, `/vector-config`, `/vector-reindex`, `/runtime/provision`, `/maintenance/reclaim`, `/maintenance/backfill` (POST-only: the batch pass over imported DeepSeek-export sessions; it has no read branch — any other method is a `404` — and `dryRun` defaults to true, so the first call spends nothing; only a run with `"dryRun": false` reaches the host LLM), `/maintenance/entity-backfill` (POST-only: the batch pass that re-runs entity extraction over memories whose write-time extraction failed, so they never got `entity_attrs`; same shape as `/maintenance/backfill` — no read branch, `dryRun` defaults to true, only `"dryRun": false` reaches the host LLM — and it answers `503` rather than `200` when extraction is disabled or no route is configured, so "ran 0" can never be mistaken for success), ``/entities/prune` (POST-only, plain `token`: removes dangling entity attributes/relations — or, with `includeArchivedOnly`, those pointing only at archived memories — plus the entities left with zero references; `dryRun` defaults to false and only counts plus samples when true; manually-curated rows with a NULL/empty `memory_id` are never touched; invalid JSON is a 400), `/test-model`, `/conflicts/resolve`, `/conflicts/ledger/resolve` (POST-only: the only human adjudication left on the triage ledger — it sets `superseded`/`differentiated` and at most a supersede chain, and never rewrites a body or archives a row), `/profile/extract` (POST-only: one host-LLM call that returns a profile **draft**; other methods get 405 before any side effect), `/profile-facts/apply` (POST-only: per-fact manual corrections from the panel; writes the `profile_facts` tables, never `user_settings`), `/semantic/graph/affective/apply` (POST-only: per-group manual corrections on `affective_context` edges — rename/archive/restore/promote/demote; writes edge metadata plus the `affective_journal` ledger, never `user_settings`; its GET branch is open under the wildcard above — no gated read exists there), `/profile-facts/run` (POST-only, `token` policy like `/profile/extract`: one host-LLM maintenance pass with no read branch; 409 while `profileFactsEnabled` is off), `/profile-digest/generate` (POST-only, `token` policy: one host-LLM distillation of the fact list into a readable digest; 409 while `profileDigestEnabled` is off; the digest is panel-reading only and is never injected), `/scope/promote` (POST-only, plain `token`: re-stamps the `workspace_scope` of selected rows, one at a time, with a `scope_changes` audit row per success — it moves memories out of a hard-walled import area, so an unauthenticated caller must never reach it), `/choro/run` (POST-only: the panel "rebuild skeleton" write path, re-running T0 into the repo's `.chorography/**`; with `chorographyEnabled` off it uniformly answers 409 disabled), `/choro/t1` (POST-only: spawns a real T1 run through the choro CLI — a host-LLM pass that costs money, so it carries its own `chorographyT1FromPanel` switch on top of `chorographyEnabled`), `/choro/t1/status` (the job poll: its `logTail` carries CLI/model output, so it is not a public-repo read like the rest of `/choro/*`), `/kb/collections`, `/kb/search` (POST-only writes; the only token-exempt branch is the `405`, same shape as `/choro/run`), `/kb/ingest` (POST-only: pulls a configured local source into the knowledge base; source-level failures still answer `200` with `ok:false`, which is a result, not a permission), `/kb/docs`, `/kb/doc` (plain `token`: they hand back whatever collection content the user ingested — that is private material, unlike the repo-documentation `/choro/*` reads), `/receive`, `/receive/undo` (the two share-receive routes write into *this* machine's library, which is why they are `token-write`), `/diary/compose` (POST-only: one host-LLM call that writes `<memoryDir>/diaries/<projectKey>/YYYY-MM-DD.md`; 409 while `diaryEnabled` is off), `/diary/export` (POST-only: copies one entry into the *user's* bound project directory, which is outside every path the plugin otherwise owns — 409 on an existing target unless `overwrite` is explicit), and the non-`GET` branches of `/profile`, `/rules`, `/persona`, `/persona/session`, `/profile-facts`, `/profile-digest`, `/mode`, `/features`, `/settings-pack` (a whole persona/rules/flag set arrives over POST, so the write side is gated; the GET side exports the same three readings that `/persona`, `/rules` and `/features` already serve openly, so it stays on the open list, and `dryRun` defaults to true), `/commands`, `/nudge` — plus seven reads: `/export`, `/external-api`, `/conflicts`, `/conflicts/ledger` (read-only triage ledger — tier/status/detection timestamps and title-level info, same sensitivity as `/conflicts`), `/health`, `/share`, `/memory/provenance`. `/share` is gated because the share pack is a whole-library read delivered over POST, and it answers 405 to GET — no open read path exists. `/memory/provenance` is gated because it returns the **verbatim raw text** of distilled conversation windows (opt-in via `distillRecords.enabled`); chained with the open list route it would otherwise let any local process enumerate ids and then pull that text back, which reaches the same result as `/export` in a different shape.
- **The standalone data plane** (`127.0.0.1:8790`) is the opposite shape: every route except `GET /health` requires its own Bearer token. Pointing `externalApiHost` at a non-loopback address therefore turns it into a plaintext, token-only HTTP surface — an explicit operator decision.
- **Consequence**: if you expose the plugin beyond loopback (reverse proxy, non-loopback bind), set `apiToken` *and* check that the plain reads above are acceptable to expose — they are not covered by it.
- **How this list stays true**: every route declares its own `policy` (`open` / `token` / `token-write`) at registration, and `createRouteRegistrar` throws when a route has none or reuses a path. A new route that forgets its classification **fails to boot** instead of silently opening. The two lists above are compared against the routes actually mounted by `dsh-mneme/test/security-doc.test.js` in both directions, so adding a route without updating this section fails CI rather than quietly drifting — the matrix is derived from code, not from anyone's memory.

---

## Dependency Vulnerability Handling

### Process

We follow a 5-step process for handling third-party dependency vulnerabilities:

| Step | Action | Timeframe | Tooling |
|---|---|---|---|
| 1. Scan | Continuous automated scanning of all runtime and development dependencies | Automated (every PR, and every push to `main`) | gitleaks (full history), dependency-review (PR diff), OSV-Scanner (lockfile), Dependabot alerts |
| 2. Assess | For each detected vulnerability, assess severity, exploitability, and impact on dsh-mneme | Within 48 hours of detection | CVSS v3.1, manual code analysis |
| 3. Report | Document findings in the security tracker; report to maintainers | Immediately after assessment | Security tracker, maintainer channel |
| 4. Fix | Upgrade dependency to a patched version or apply mitigation | Critical: ≤ 14 days; High: ≤ 30 days; Medium/Low: next release | npm/pnpm update, manual patching |
| 5. Disclose | Publish security advisory with details and fixed version | At release of fixed version | GitHub Security Advisories + npm release notes |

### Third-Party Dependency Policy

- All new runtime dependencies must pass a security review before inclusion
- Dependencies with known critical vulnerabilities that cannot be fixed within the timeline will be replaced with alternatives
- Dependency lockfiles (`package-lock.json`) are committed and reviewed in PRs

### Recent Dependency Fixes

| CVE | Package | Version (Before) | Version (After) | Severity | Fixed In |
|---|---|---|---|---|---|
| CVE-2026-39244 | `adm-zip` | 0.5.18 | 0.6.0 | High | v0.3.4 |
| CVE-2026-118773 | `glob` | 13.0.6 | 14.0.3 | Medium | Unreleased |
| CVE-2026-118764 | `minimatch` | 10.2.6 | 11.0.3 | Medium | Unreleased |

The last two arrive through the devDependency chain `c8` → `test-exclude`; they never enter the published package and are not imported at runtime. Pinned via `overrides` because both upstream packages still resolve the vulnerable versions.

---

## Security Audit History

### v0.2.10 — Security Hardening

| ID | Finding | Severity | Status |
|---|---|---|---|
| F-NEW-01 | Concurrent write race on `store.js` | **Critical** | ✅ Fixed (CAS guard + atomic write) |
| F-NEW-02 | Transactional inconsistency during mirror sync | **High** | ✅ Fixed (transactional mirror + rollback) |
| F-NEW-03 | Mirror health state not validated before overwrite | **High** | ✅ Fixed (digest baseline + FSM validation) |

### v0.3.4 — Dependency Security

| CVE | Package | Severity | Status |
|---|---|---|---|
| CVE-2026-39244 | `adm-zip` 0.5.18 | **High** | ✅ Fixed (upgraded to 0.6.0) |

### v0.3.6 — Mirror Debt Modeling (audit peer re-verification)

| Finding | Severity | Status |
|---|---|---|
| Mirror sync not bound to a generation counter (stale overwrite window) | **High** | ✅ Fixed (generation + CAS/fence semantics, per-type status) |
| `/health` endpoint unauthenticated with verbose error codes | **High** | ✅ Fixed (auth-gated, sanitized codes, fail-closed `unknown`) |
| COMMIT-crash window could permanently skip mirror repairs | **High** | ✅ Fixed (recoverMirror triggers on dirty OR generation > applied) |

### v0.3.8 — Mirror Sync Reliability (peer 6 blockers)

| Finding | Severity | Status |
|---|---|---|
| Silent mirror sync failures (no error surfaced to write path) | **High** | ✅ Fixed (`syncMirror` returns `{success, error}`; `afterSync` check on write entry) |
| Non-atomic generation increments under multi-process concurrency | **High** | ✅ Fixed (`UPDATE ... RETURNING` atomic statement + `PRAGMA busy_timeout=5000`) |
| Generation counter overflow / negative values | **Medium** | ✅ Fixed (JS validation + SQL `CHECK(0..MAX_SAFE_INTEGER)`) |

### v0.3.9 — Audit A/B/D/F

| Finding | Severity | Status |
|---|---|---|
| CAS update and generation increment not in the same transaction | **High** | ✅ Fixed (atomic `runAtomically`; miss does not increment) |
| Failed updates could report success | **High** | ✅ Fixed (degraded/pending receipts with mirror attributes) |
| Generation validation not fail-closed | **Medium** | ✅ Fixed (`Number.isInteger` fail-closed + migration detects stale dirty values) |

### v0.5.1 — Hot Memory Parameter Defense

| Finding | Severity | Status |
|---|---|---|
| Negative / non-finite `maxRounds`/`maxTokens` could trigger a synchronous infinite loop via public API | **High** | ✅ Fixed (fallback to safe defaults 5/2000) |
| Hybrid fusion score could exceed 1.0 (vector + BM25 stacking) | **Medium** | ✅ Fixed (clamp to [0, 1]) |

### v0.6.5 — Tag System Hardening

| Finding | Severity | Status |
|---|---|---|
| `autoTag` could tag forgotten memories | **Medium** | ✅ Fixed (filter `forgotten` before tagging) |
| Tag normalization bypassed the sanitizer | **Medium** | ✅ Fixed (reuse `sanitize` in `normalizeTags`) |
| `setMemoryTags` not atomic on failure | **Medium** | ✅ Fixed (SAVEPOINT rollback) |

### 2026-11-05 — Accidental local tool-state exposure (`feat/choro-panel-run-and-vectors`)

| Finding | Severity | Status |
|---|---|---|
| A local scanning hook's state directory (`.mimosa/`, 22 files) reached a feature branch through a coarse `git add`; removed two commits later, but still reachable from that branch's history | **Medium** | ✅ Ignore rule added to both `.gitignore` files (#580); branch history rebuilt 2026-11-06 so no reachable commit carries it — tree content unchanged |

**What leaked.** The files were the hook's own bookkeeping: session-id filenames, one `PostToolUse` record naming a temporary file under the local user profile, and bundled snapshots of this plugin's own module-loader output. **No credentials, API tokens, memory rows, library contents, or user text.** The disclosure is limited to local directory structure, one local temporary path, and one session identifier.

**What was not done, and why.** Git does not collect unreachable objects immediately, and the pull request keeps its pre-rewrite refs, so two of the blobs stay retrievable by anyone who recorded their object ids. A repository-wide history rewrite plus a force-push of `main` was rejected: it would invalidate every existing clone and every recorded object id to withdraw content that is already public and carries no secret. The honest record is this entry, not a claim of erasure.

**Residual risk.** A local username, a temporary directory path, and a session id are public. Nothing in the memory library, the API surface, or any credential is affected.

### Ongoing

- Automated scanning in CI ([`.github/workflows/security.yml`](.github/workflows/security.yml)): gitleaks for secrets, dependency-review for PR dependency diffs, OSV-Scanner for the lockfile; GitHub Dependabot alerts and secret scanning are enabled repository-side
- Community security reviews welcome via private advisory

---

## Security Advisory Channels

Security advisories are published through the following channels simultaneously:

1. **[GitHub Security Advisories](https://github.com/slow-stack/mneme/security/advisories)** — primary channel with detailed technical information
2. **[npm Releases](https://www.npmjs.com/package/@modusensus/dsh-mneme)** — release notes include security advisories and fix summaries

To receive security notifications:
- **GitHub**: Watch the repository and enable "Security alerts" in repository settings
- **npm**: Subscribe to package release notifications for `@modusensus/dsh-mneme`

---

## Disclosure Policy

We practice **coordinated disclosure**:

1. Reporter submits vulnerability privately
2. We investigate and acknowledge within 48 hours
3. We develop fix and prepare advisory (timeline based on severity)
4. We notify reporter of fix timeline and planned disclosure date
5. We release patch + publish advisory simultaneously
6. We credit the reporter (with their consent) in the advisory

We do **not** pursue legal action against security researchers who:
- Act in good faith
- Do not exploit vulnerabilities beyond proof-of-concept
- Do not access data belonging to others
- Allow reasonable time for us to respond before public disclosure

**Bug Bounty Policy**: This project does not currently offer monetary rewards. We provide public credit in the advisory (with the reporter's consent).

---

## Security Logs & Data Retention

All plugin-side audit data is stored **locally** in the plugin database and never leaves the device (dependency scan reports are the one exception — they live on GitHub, see the table):

| Data Type | Storage Location | Notes |
|---|---|---|
| `failure_memories` audit logs | Local database | Every failed write is recorded; used for forensic analysis |
| `recall_run` search logs | Local database | Every search is recorded with timestamp and query metadata |
| AutoDream receipts | Local database + Markdown mirror | Cryptographically verifiable; persist until user deletes them |
| `distill_records` raw window text (#399) | Local database | **Opt-in, off by default.** Only when `distillRecords.enabled: true`: the raw prompt/answer text of distilled windows is kept verbatim (no truncation), capped by `retentionDays` (default 90). Never includes private reasoning, plugin-injected content, tool arguments or tool output. Retention trims the text only — provenance links stay (they point at an empty range, shown as "source expired") |
| `distill_runs` run ledger + `memory_mints` (#512) | Local database | Attribution metadata only — **no conversation text**. `distill_runs` records one row per distillation *round* (status, window range, memory count, provider/model, and `audit_id` joining the spend row); `memory_mints` records which run minted a given memory. Both live as long as the library does; unlike the raw text above they are not covered by `distillRecords.enabled` (they contain no transcript). Rows written before this change are left **NULL / absent on purpose**: guessing an attribution is worse than not having one |
| Dependency scan reports | GitHub Security tab (code scanning / Dependabot) | Not stored on device |

Retention is user-controlled: audit records live only as long as the local database does. There is no remote logging and no telemetry.

---

## Security-Related Configuration

```yaml
# Hardened configuration example (all keys below match src/config.js where applicable)
dsh-mneme:
  # Disable autoDream if you want full manual control
  autoDream: false

  # Enable conflict freeze for sensitive environments
  conflictFreezeEnabled: true

  # Use local-only embedding (no network)
  embedProvider: local

  # Require Authorization: Bearer <apiToken> on writes and the sensitive reads
  # (timing-safe). Plain reads stay open — see "Security Model" above.
  apiToken: "set-a-strong-unique-token"

  # Bump to downgrade all prior dream_runs to historical evidence
  policyEpoch: 1

  # Keep entity extraction off by default (data minimization)
  entityExtractionEnabled: false

  # Reranking is opt-in (default: off) — no extra model downloads unless enabled
  rerankEnabled: false

  # Coding-memory distillation is off by default (data minimization)
  codingRetrospect: false

  # Disable sleep mode maintenance if you want zero background activity
  sleepModeEnabled: false

  # Epistemic trust weighting is opt-in (default: off)
  trustEpistemicWeighting: false

  # LLM audit log retention (days)
  llmAudit:
    enabled: true
    retentionDays: 90

  # Raw distilled-window text is off by default (data minimization).
  # Turn it on only if you need to audit what a memory was distilled from:
  # text is kept verbatim (untruncated), so enable a short retentionDays.
  distillRecords:
    enabled: false
    retentionDays: 90
```

---

## Contributor Security Guidelines

All contributors must comply with the following security requirements:

1. **Dependency Audit**: Run `npm audit` before submitting a PR; newly introduced dependencies must pass security review
2. **Secret Scanning**: Never commit API keys, tokens, or credentials to the repository. Test fixtures need credential *shapes*, not literals — assemble them from parts (`"sk-" + "proj-" + …`) instead of writing one whole string. CI runs gitleaks over the full history and GitHub push protection rejects the push outright (GH013), and a literal in `test/helpers/` is exactly how alert #1 was created. `test/sensitive-scan.test.js` enforces this for fixture files.
3. **Input Validation**: All user inputs must be validated and sanitized (including LLM-derived content)
4. **Secure Code Review**: PRs with security-relevant changes require approval from a maintainer with security expertise
5. **Documentation**: New features must include a security impact analysis in the PR description
6. **Responsible Disclosure**: Security vulnerabilities found during development must be reported via the appropriate channel, not in public PRs

---

## Contact

- **Security Team**: `work@modusensus.space`
- **Private Advisory**: [GitHub Security Advisories](https://github.com/slow-stack/mneme/security/advisories)
- **GPG Key**: Available upon request for encrypted communication

---

## License

This project is licensed under the **MIT License**. See [LICENSE](https://github.com/slow-stack/mneme/blob/main/LICENSE) for details.

---

# 安全策略

> **中文** | [English](#security-policy)

---

## 支持版本

我们积极维护最新的 minor 版本。安全修复会 backport 到最新的 patch 版本，关键修复可能 backport 到前一个 minor 版本。

| 版本 | 支持状态 | 说明 |
|---|---|---|
| 0.19.x | ✅ 支持 | 活跃开发中 |
| 0.18.x | ⚠️ 尽力维护 | 仅关键修复 |
| < 0.18.0 | ❌ 不支持 | 请升级至 0.19.x |

**停止维护通知**：0.18.x 处于尽力维护阶段（仅关键修复）。停止维护的具体日期将提前公布；该日期之后将不再提供 0.18.x 的安全修复。0.17.x 及更早版本的安全支持已终止——请升级至 0.19.x。

---

## 已知安全特性

项目已实现并维护以下安全特性：

| 特性 | 描述 | 状态 |
|---|---|---|
| `apiToken` 鉴权 | 配置 token 后，**写**路由与敏感读（`/export`、`/external-api`、`/vector-config`、`/maintenance/*`、`/share`）需 `Authorization: Bearer <apiToken>`，比较使用 `crypto.timingSafeEqual`。普通读按设计保持开放——见[安全模型](#5-安全模型什么在真正保护什么) | ✅ 已实现 |
| `policyEpoch` 记忆治理 | 提升 `policyEpoch` 后，所有先前的 `dream_runs` 降级为历史证据，其 receipt 不再驱动实时记忆决策 | ✅ 已实现 |
| `conflictFreezeEnabled` 冲突冻结 | 冲突记忆不自动合并，标记为待人工复核，保护数据完整性 | ✅ 已实现 |
| CAS（比较并交换）守卫 | 防止并发写入冲突，确保原子写操作 | ✅ 已实现 |
| Digest 基线审计 | 记忆更新与 digest 基线比对，检测未授权修改 | ✅ 已实现 |
| `failure_memories` 审计轨迹 | 每次写入失败均记录，供取证分析 | ✅ 已实现 |
| `recall_run` 搜索审计 | 每次搜索操作均记录时间戳和查询元数据 | ✅ 已实现 |
| 本地优先数据处理 | 本地优先，但**不是**零网络：`embedProvider` 默认 `openai`，记忆正文会 POST 到所配置端点；巩固/蒸馏走宿主 LLM。其余出站调用只有运行时模型下载与 npm registry 版本检查 | ⚠️ 视配置而定 |
| 无遥测 | 无分析、无远程日志；但插件确实会发起上面列出的出站调用 | ✅ 已实现（无遥测） |
| 查询净化 | LIKE 查询转义、**分页边界**（`limit` ≤ 1000、`topK` ≤ 200、请求体 ≤ 4 MiB）、Markdown 镜像转义，防止注入、记忆放大与畸形输入 | ✅ 已实现 |
| `entityExtractionEnabled` 实体抽取 Opt-In | 实体抽取为配置项、默认关闭（数据最小化原则） | ✅ 已实现 |
| 优雅降级 | 组件故障时自动回退至关键词搜索，不崩溃 | ✅ 已实现 |
| 人工可编辑镜像 | 所有记忆镜像至 Markdown 文件，用户可验证和重建数据 | ✅ 已实现 |
| Mirror Generation CAS/Fence | 镜像同步绑定单调递增的 `generation` 计数器并采用 CAS/fence 语义，拒绝过期或并发镜像写入 | ✅ 已实现 |
| 崩溃恢复债务模型 | 业务写入在自身事务内原子递增 `desired generation`；崩溃后 `recoverMirror` 依据债务重放修复，不再静默跳过 | ✅ 已实现 |
| `/health` 鉴权门控 | 健康端点要求 `apiToken`；错误码净化（no-space / permission / sync-failed），读取失败 fail-closed 为 `unknown` | ✅ 已实现 |
| Fail-Closed 输入校验 | generation 计数与热记忆参数均做 `Number.isInteger`、有限性、非负校验并配 SQL `CHECK` 约束；非法输入回退安全默认值或被拒绝 | ✅ 已实现 |
| 混合分数钳制 | 混合检索融合分数钳制在 [0, 1]，防止向量 + BM25 叠加突破归一化边界 | ✅ 已实现 |
| 独立外部 API（opt-in） | 可选的插件自带 HTTP 服务，用于生态集成；默认绑 `127.0.0.1`，Bearer token 自动生成并持久化（`timingSafeEqual` 比较）；`/health` 是唯一免鉴权路由；绑非回环地址是运营者的显式决定 | ✅ 已实现 |
| Tag 净化 | Tag 规范化复用 sanitizer；`autoTag` 跳过已遗忘记忆；`setMemoryTags` 在 SAVEPOINT 内执行，失败原子回滚 | ✅ 已实现 |

### 独立外部 API

插件可以选择启动自己的 HTTP 服务（`externalApiEnabled`，默认**关闭**），好让其他插件、CLI 与桌面工具不必经过 DSH 宿主端口就能读写记忆。

- **默认只绑回环**：服务绑 `127.0.0.1:8790`（`externalApiHost` / `externalApiPort`，或面板里持久化的设置）。改绑非回环地址等于把记忆库暴露给你的网络，这是运营者的显式决定。
- **Token 鉴权**：除 `GET /health` 外每条路由都要 `Authorization: Bearer <token>`；token 首次使用时自动生成、持久化在插件设置库、用 `timingSafeEqual` 校验。要轮换就清掉持久化的值（设置 kv 键 `external_api`），下次启动会重新铸造——目前没有 rotate 端点。
- **路由面**：记忆读写（`GET/POST /memories`、`GET/PUT/DELETE /memories/:id`、`GET /search`、`GET /context`、`GET /status`），profile/rules 的**读**（`GET /profile`、`GET /rules`），`GET /memory/provenance`，以及 `POST /bootstrap` 与 `POST /maintenance/reclaim`（宿主侧孪生路由 `/api/dsh-mneme/maintenance/reclaim` 另外还答 `GET`，用于 dry-run 预览）。写入走与对话内保存相同的去重 + 质量过滤路径。完整路由表见 [docs/DAEMON.md](dsh-mneme/docs/DAEMON.md)。
- **CLI**：`bin/cli.mjs` 是这个 API 上的薄客户端，凭据存在 `~/.dsh-mneme/cli.json`——请把该文件当凭据文件对待。

---

## 报告漏洞

### 请不要

- 在公开 issue 中披露安全漏洞
- 在讨论区或评论中发布漏洞利用细节
- 未经事先协调就提交暴露安全缺陷的 PR

### 请这样做

1. **发送邮件**至 `work@modusensus.space`（或通过 [GitHub 私有安全公告](https://github.com/slow-stack/mneme/security/advisories) 提交）
2. 邮件内容请包含：
   - 漏洞的清晰描述
   - 复现步骤（优先提供最小测试用例）
   - 影响评估（数据泄露？仅本地？远程？）
   - 受影响的版本
   - 你建议的修复方案（如有）
   - 是否要求在公告中署名 / 披露偏好

### 受理范围与不受理范围

**受理范围**——本政策覆盖以下问题：
- 远程 API 鉴权 / 授权绕过（`apiToken` 保护面）
- 记忆完整性破坏（CAS/fence 绕过、未授权覆盖、重放路径）
- 可导致静默数据损坏的镜像一致性与恢复逻辑缺陷
- 在受支持版本中可利用的已发布运行时依赖漏洞

**不受理范围**——以下问题我们不予处理：
- 针对维护者或用户的社工 / 钓鱼类问题
- 仅通过不现实的本地资源耗尽触发、且无产品缺陷支撑的 DoS 声明
- 仅存在于不支持版本（`< 0.10.0`）的问题
- 无可证明安全影响的"最佳实践建议"类问题

不确定你的发现是否在受理范围内？仍请通过私有渠道提交——我们会评估并回复。

### 响应时间线

| 阶段 | 时间 | 行动 |
|---|---|---|
| 确认收到 | 48 小时内 | 我们确认收到并分配追踪 ID |
| 初步评估 | 7 天内 | 我们验证严重程度和影响范围；可能需要更多信息 |
| 修复开发 | 按严重程度 | 严重：≤ 14 天；高：≤ 30 天；中/低：下个版本 |
| 验证与测试 | 修复完成后 1–3 天 | 对补丁进行回归测试和安全测试 |
| 协调披露 | 修复发布时 | 同时发布安全公告和补丁版本 |

**备注**：对于严重漏洞，如果 14 天内无法提供完整修复，我们将在该时间内提供临时缓解措施或替代方案。

### 无响应升级路径

- 若 **48 小时内**未收到确认，请重新发送到 `work@modusensus.space`，邮件标题加前缀：`[SECURITY][FOLLOW-UP]`。
- 若再次等待 **48 小时**仍无回复，请通过 [GitHub 私有安全公告](https://github.com/slow-stack/mneme/security/advisories) 提交，并注明首次报告时间。
- 升级处理中请勿公开披露漏洞细节。

### 严重程度分级

我们遵循 [CVSS v3.1](https://www.first.org/cvss/v3.1/specification-document) 标准：

- **严重** (9.0–10.0)：远程代码执行、未授权数据外泄、核心安全控制绕过
- **高** (7.0–8.9)：本地权限提升、重大数据完整性破坏、高影响 DoS
- **中** (4.0–6.9)：特定条件下的信息泄露、部分控制绕过
- **低** (0.1–3.9)：轻微信息泄露、纵深防御改进

---

## 安全设计原则

### 1. 本地优先，非零网络

- 存储、关键词/BM25 检索、镜像与注入管线完全在本地运行
- 嵌入与巩固**只在配置为本地时才本地运行**：`embedProvider` 默认 `openai`，会把记忆正文 POST 到你配置的端点；`autoDream` / `autoSummarize` 会把文本交给宿主 LLM。若要求文本绝不出机器，请设 `embedProvider: local` 并装好本地运行时
- 其余出站调用：npm registry 版本检查，以及本地运行时装载时的模型下载
- 无遥测、无分析、无记忆内容的远程日志

### 2. 默认 Fail-Safe

- 任何组件故障（LLM、embedder、reranker）均优雅降级到关键词搜索
- 畸形输入不会导致插件崩溃或数据库损坏
- 并发写入冲突通过 CAS（比较并交换）守卫解决

### 3. 全面审计

- 每次 `autoDream` 运行生成密码学可验证的 receipt
- 每次记忆更新创建 `failure_memories` 审计轨迹
- 每次搜索记录 `recall_run` 供后续检查

### 4. 人类主权

- 所有记忆镜像到人类可编辑的 Markdown 文件
- 机器写入 vs 人工编辑通过 digest 基线区分
- 用户可仅凭 Markdown 镜像完整重建数据库

### 5. 安全模型：什么在真正保护什么

Token 是**写**面上的锁，不是把整个 API 围起来的墙。

- **真正的边界是回环 + 宿主监听器。** 宿主侧路由（`/api/dsh-mneme/*`）挂在 DSH 端口上，该端口绑 `127.0.0.1`。**每一条路由在动手之前都先问宿主一句**：DSH 0.2.x 问 `ctx.connection.requestRejection(req)`（状态码或 `undefined`）；DSH 0.3.x 问 `ctx.connection.admit(req)`（`{ peer }` 或 `{ rejection }`，服务被 cordis 包成可追踪代理时先经 `?.[Symbol.for("cordis.original")]` 拆出原始实例），所以宿主挡 DNS rebinding 与跨站浏览器请求的那道围栏，对插件的路由同样生效：浏览器里开着的网页调不动它们，拿到的是 `403`（围栏不过）或 `401`（没登录宿主），而不是记忆数据。这道围栏**不建立身份**：任何本地进程、以及任何跑在宿主同源页面里的脚本，都在这道围栏之内。访问检查本身抛错时（例如宿主服务正在卸载/拒绝过程中），请求会被 `503` + `{"error":"connection-unavailable"}` 挡下，而不是跳过——异常不能退回 fail-open。宿主没提供 `connection` 服务时（headless、旧宿主、测试）这道检查跳过，行为退回加它之前的样子——缺一个宿主服务不能让整个面板 401。
- **鉴权是 opt-in 且 fail-open。** `apiToken` 默认为空；为空期间 `isAuthorized()` 对每个请求都返回 true——读和写都放行。配了 token 之后，它守的是写路由与敏感读，不守普通读。
请求体在传输中途断开（error / aborted）时绝不当成空体处理：未收完且未超 4 MiB 上限的情况下，readBody 直接回 400 { error: "request-incomplete" } 并 resolve null，实体 prune 与批量删除等调用方收到 null 立即返回、不写库（半截 {"dryRun":false} 不会因连接断开变成真实删除）。另外，受门控的实体写路由都是先过 token 鉴权再判方法：没带 token 时哪怕方法不对也回 401；已鉴权的非 POST 按各路由自身口径回码：`/entities/delete` 回 405，`/entities/prune` 回 404。

- **开放读（即使配了 token 也不需要）**：`GET /`、`/info`、`/version-check`、`/list`、`/recall-stats`、`/search`、`/semantic`、`/semantic/llm-audit`、`/semantic/llm-audit/stats`、`/semantic/consolidation-stats`、`/semantic/graph/*`、`/entities`、`/memories/entities`、`/workspaces`、`/dream-status`、`/inject-status`、`/inject-preview`、`/pipeline`、`/candidates`、`/diary`、`/diary/entry`、`/diary/library`、`/diary/library/entry`、`/diary/agent-audit`、`/llm-providers`、`/config-keys`，以及 `/profile`、`/rules`、`/persona`、`/persona/session`、`/profile-facts`、`/profile-digest`、`/mode`、`/features`、`/settings-pack`、`/commands`、`/nudge`、`/diary/compose`、`/diary/export`、`/receive`、`/receive/undo`、`/profile-facts/apply`、`/choro/repos`、`/choro/modules`、`/choro/page`、`/choro/search`、`/choro/claims`、`/choro/run`、`/choro/t1`、`/choro/t1/status`、`/kb/collections`、`/kb/ingest`、`/kb/search` 的 `GET`/`HEAD` 分支。`/choro/run` 与 `/receive` 同款：token-write 的 GET 分支免 token 后真正开放的只有一个 405（它只收 POST），出现在这里是 policy 声明的忠实投影。把它们当作「本地任何东西都能读」。`/receive`、`/receive/undo` 明明是写路由也出现在这一串里，这不是笔误：`token-write` 下 `needsToken()` 对 `GET`/`HEAD` 免 token，所以这两条路径上真正「开放」的只有一个 `405`，压根没有可读分支；`/profile-facts/apply` 同理只收 POST，开放的唯一分支是一个 `405`。`/profile-facts` 的 `GET` 分支在 `profileFactsEnabled` 关着时同样开放：开关关掉后存量事实还在库里，面板要能展示（与 `GET /profile` 同一理由）。`/choro/*` 六条（chorography 仓库地志读侧，M1 + 收尾档）读的是**仓库里的 MD 页与 choro_* 索引表**，不是记忆行——内容是代码仓库的公开文档面，`chorographyEnabled` 关着时统一回 409 disabled（路由挂着、逻辑层挡，#497 先例），不因为开放读而绕过这个闸。这一节照 policy 声明抄、不照意图写，`dsh-mneme/test/security-doc.test.js` 会拿真实装配出来的路由双向比对这两行。
- **受门控的路由（配了 token 之后）**：全部写操作——`/create`、`/update`、`/delete`、`/entities/delete`（只收 POST：按 id 批量硬删实体及其 `entity_attrs` / `entity_relations` 行，单事务执行；其它方法 405）、`/import`、`/bootstrap`、`/vector-config`、`/vector-reindex`、`/runtime/provision`、`/maintenance/reclaim`、`/maintenance/backfill`（只收 POST：把导入的 DeepSeek 导出会话按批过一遍蒸馏；没有读分支，其它方法一律 `404`；`dryRun` 默认 true，第一次调用一个 token 都不花，只有显式 `"dryRun": false` 才真的走到宿主 LLM）、`/maintenance/entity-backfill`（只收 POST：把「写入时抽取失败、因此从未留下 `entity_attrs`」的存量记忆按批重抽一遍实体；与 `/maintenance/backfill` 同形——无读分支、`dryRun` 默认 true、只有 `"dryRun": false` 才走到宿主 LLM——且抽取关闸或没配路由时回 `503` 而不是 `200`，避免把「跑了 0 条」读成「已经补过了」）、``/entities/prune`（只收 POST，纯 `token`：清理指向不存在记忆的悬空实体属性/关系——带上 `includeArchivedOnly` 时把只指向归档记忆的也算进去——以及因此零引用的实体；`dryRun` 缺省 false，传 true 只统计给样本不写库；`memory_id` 为 NULL/空串的手工行永不触碰；坏 JSON 回 400）、`/test-model`、`/conflicts/resolve`、`/conflicts/ledger/resolve`（只收 POST：分诊账本上仅剩的人工指认——只改账本状态与取代链，绝不改正文、不归档）、`/profile/extract`（只收 POST：花一次宿主 LLM 产一段画像**草稿**，其它方法在产生任何副作用之前就 405）、`/profile-facts/apply`（只收 POST：面板的逐条人工修正；写的是 profile_facts 三表，绝不碰 user_settings）、`/semantic/graph/affective/apply`（只收 POST：情绪的逐组人工修正——改词/归档/恢复/升格/降格，作用于 affective_context 边；写的是边的 metadata 加 affective_journal 账本，绝不碰 user_settings；其 GET 分支按上方通配开放，那里没有受门控的读分支）、`/profile-facts/run`（只收 POST，`token` 政策与 `/profile/extract` 同款：一次宿主 LLM 维护轮，无读分支；`profileFactsEnabled` 关着时 409）、`/profile-digest/generate`（只收 POST，`token` 政策：一次宿主 LLM 蒸馏，把事实清单改成可扫读的摘要；`profileDigestEnabled` 关着时 409；摘要只作阅读面，注入不读）、`/scope/promote`（只收 POST，`token` 政策：把选中条目的 `workspace_scope` 逐条改写出去，每条成功都落一行 `scope_changes` 审计——它负责把记忆搬出硬墙导入区，绝不能给未鉴权的调用方）、`/choro/run`（只收 POST：面板「重建骨架」的写入口，重跑 T0 落仓库磁盘的 `.chorography/**`——chorographyEnabled 关着时统一 409 disabled）、`/choro/t1`（只收 POST：经 choro CLI 真起一次 T1——一次要花模型额度的宿主 LLM 作业，所以在 `chorographyEnabled` 之上另有一枚 `chorographyT1FromPanel` 闸）、`/choro/t1/status`（任务轮询：`logTail` 里带 CLI 与模型的原始输出，不属 `/choro/*` 其余几条那种「仓库公开文档面」）、`/kb/collections`、`/kb/search`（只收 POST 的写入口，token-write 下真正开放的只有一个 405，与 `/choro/run` 同款）、`/kb/ingest`（只收 POST：把用户配置的本地来源抽进知识库；来源级失败仍回 `200` + `ok:false`，那是结果不是权限）、`/kb/docs`、`/kb/doc`（纯 `token`：回的是用户导进来的集合内容，属私料，与 `/choro/*` 那类仓库文档读侧不同量级）、`/receive`、`/receive/undo`（这两条写的是**本机自己的库**，所以归 `token-write`）、`/diary/compose`（只收 POST：花一次宿主 LLM 写 `<memoryDir>/diaries/<项目键>/YYYY-MM-DD.md`；`diaryEnabled` 关着时 409）、`/diary/export`（只收 POST：把某一篇**复制**进用户绑定的项目目录——那是插件本来不拥有的路径，目标已存在时默认 409，要覆盖必须显式传 `overwrite`），以及 `/profile`、`/rules`、`/persona`、`/persona/session`、`/profile-facts`、`/profile-digest`、`/mode`、`/features`、`/settings-pack`（整份人格/规则/开关是从 POST 递进来的，所以写侧要 token；读侧的 GET 导出的就是 `/persona`、`/rules`、`/features` 本来就各自开放读的那三样拼在一起，所以它同样在开放读那一串里，且 `dryRun` 缺省为 true）、`/commands`、`/nudge` 的非 `GET` 分支——外加七条读：`/export`、`/external-api`、`/conflicts`、`/conflicts/ledger`（矛盾分诊账本的只读面：tier/status/检出时间与标题级信息，与 `/conflicts` 同级——处置由 enforce 档自动完成，行不是待办）、`/health`、`/share`（分享包是「用 POST 递出来的全库读取」，GET 一律 405，没有开放的读分支）、`/memory/provenance`（它回的是蒸馏窗口的**逐字会话原文**，并自 #512 起按窗口带出 `distill_run_id` / `run_type` / `trigger_source` / `run_status` 的运行归因；`distillRecords.enabled` 打开才有；否则把它和上面那个开放的列表路由串起来，任何本地进程都能先枚举 id、再按 id 把那些原文捞回去——可达结果与 `/export`（一次拿全库）同量级，只是换了形状）。
- **独立数据面**（`127.0.0.1:8790`）是反过来的形状：除 `GET /health` 外每条路由都要自己的 Bearer token。因此把 `externalApiHost` 指向非回环地址，就等于把它变成一个「明文、只靠 token」的 HTTP 面——这是运营者的显式决定。
- **推论**：如果你把插件暴露到回环之外（反代、绑非回环地址），请设 `apiToken`，**并**核对上面那串开放读是否也能被看到——它们不受 token 保护。
- **这张表怎么保持为真**：每条路由在注册时自己声明 `policy`（`open` / `token` / `token-write`），`createRouteRegistrar` 在路由没声明或复用同一路径时直接抛错。新路由忘了归类会**启动失败**，而不是静默开门。上面两张清单还会被 `dsh-mneme/test/security-doc.test.js` 拿真实装配出来的路由做双向比对——加了路由却不更新这一节，CI 会红，而不是悄悄漂走。这张矩阵来自代码，不来自谁的记忆。

---

## 依赖漏洞处理

### 处理流程

我们采用 5 步流程处理第三方依赖漏洞：

| 步骤 | 行动 | 时间要求 | 工具 |
|---|---|---|---|
| 1. 扫描 | 对所有运行时和开发依赖进行持续自动扫描 | 自动（每个 PR，以及每次推送到 `main`） | gitleaks（全历史）、dependency-review（PR 依赖 diff）、OSV-Scanner（lockfile）、Dependabot 告警 |
| 2. 评估 | 对每个检测到的漏洞评估严重程度、可利用性和对 dsh-mneme 的影响 | 检测后 48 小时内 | CVSS v3.1、人工代码分析 |
| 3. 上报 | 将发现记录到安全追踪器，并上报给维护者 | 评估后立即 | 安全追踪器、维护者通道 |
| 4. 修复 | 升级依赖至已修复版本或应用缓解措施 | 严重：≤ 14 天；高：≤ 30 天；中/低：下个版本 | npm/pnpm 更新、手动补丁 |
| 5. 披露 | 发布包含详情和已修复版本的安全公告 | 修复版本发布时 | GitHub Security Advisories + npm 发布说明 |

### 第三方依赖政策

- 所有新增运行时依赖需通过安全审查后方可引入
- 存在已知严重漏洞且在期限内无法修复的依赖将被替换为替代方案
- 依赖锁文件（`package-lock.json`）已提交并在 PR 中审查

### 近期依赖修复

| CVE | 包 | 修复前版本 | 修复后版本 | 严重程度 | 修复版本 |
|---|---|---|---|---|---|
| CVE-2026-39244 | `adm-zip` | 0.5.18 | 0.6.0 | 高 | v0.3.4 |
| CVE-2026-118773 | `glob` | 13.0.6 | 14.0.3 | 中 | 未发布 |
| CVE-2026-118764 | `minimatch` | 10.2.6 | 11.0.3 | 中 | 未发布 |

后两条来自 devDependency 链（`c8` → `test-exclude`），不进发布包、运行时不 import；因为两个上游包自己还没跟上，只能在本仓库用 `overrides` 钉版本。

---

## 安全审计历史

### v0.2.10 — 安全加固

| ID | 发现 | 严重程度 | 状态 |
|---|---|---|---|
| F-NEW-01 | `store.js` 并发写入竞态 | **严重** | ✅ 已修复（CAS 守卫 + 原子写入） |
| F-NEW-02 | 镜像同步期间事务不一致 | **高** | ✅ 已修复（事务化镜像 + 回滚） |
| F-NEW-03 | 覆盖前未验证镜像健康状态 | **高** | ✅ 已修复（digest 基线 + FSM 验证） |

### v0.3.4 — 依赖安全

| CVE | 包 | 严重程度 | 状态 |
|---|---|---|---|
| CVE-2026-39244 | `adm-zip` 0.5.18 | **高** | ✅ 已修复（升级至 0.6.0） |

### v0.3.6 — Mirror 债务建模（审计 peer 复核修复）

| 发现 | 严重程度 | 状态 |
|---|---|---|
| 镜像同步未绑定 generation 计数器（过期覆盖窗口） | **高** | ✅ 已修复（generation + CAS/fence 语义，per-type 状态） |
| `/health` 端点未鉴权且错误码冗长 | **高** | ✅ 已修复（鉴权门控、错误码净化、读取失败 fail-closed `unknown`） |
| COMMIT-崩溃窗口可能永久跳过镜像修复 | **高** | ✅ 已修复（dirty 或 generation > applied 时触发 recoverMirror） |

### v0.3.8 — Mirror 同步可靠性（peer 6 blockers）

| 发现 | 严重程度 | 状态 |
|---|---|---|
| 镜像同步静默失败（错误未上抛至写路径） | **高** | ✅ 已修复（`syncMirror` 返回 `{success, error}`；写入口 `afterSync` 检查） |
| 多进程并发下 generation 非原子递增 | **高** | ✅ 已修复（`UPDATE ... RETURNING` 原子语句 + `PRAGMA busy_timeout=5000`） |
| generation 溢出 / 负值 | **中** | ✅ 已修复（JS 校验 + SQL `CHECK(0..MAX_SAFE_INTEGER)`） |

### v0.3.9 — 审计 A/B/D/F

| 发现 | 严重程度 | 状态 |
|---|---|---|
| CAS 更新与 generation 递增不在同一事务 | **高** | ✅ 已修复（`runAtomically` 原子执行；miss 不递增） |
| 失败更新可能虚报成功 | **高** | ✅ 已修复（degraded/pending 回执，带 mirror 属性） |
| generation 校验未 fail-closed | **中** | ✅ 已修复（`Number.isInteger` fail-closed + 迁移检测旧脏值） |

### v0.5.1 — 热记忆负参数防御

| 发现 | 严重程度 | 状态 |
|---|---|---|
| 负 / 非有限 `maxRounds`/`maxTokens` 可经公开 API 触发同步死循环 | **高** | ✅ 已修复（回退安全默认值 5/2000） |
| 混合融合分数可超过 1.0（向量 + BM25 叠加） | **中** | ✅ 已修复（钳制到 [0, 1]） |

### v0.6.5 — Tag 系统加固

| 发现 | 严重程度 | 状态 |
|---|---|---|
| `autoTag` 可能给已遗忘记忆打标签 | **中** | ✅ 已修复（打标前过滤 `forgotten`） |
| Tag 规范化绕过 sanitizer | **中** | ✅ 已修复（`normalizeTags` 复用 `sanitize`） |
| `setMemoryTags` 失败时非原子 | **中** | ✅ 已修复（SAVEPOINT 回滚） |

### 2026-11-05 — 本地工具状态误入库（`feat/choro-panel-run-and-vectors`）

| 发现 | 严重程度 | 状态 |
|---|---|---|
| 本地扫描钩子的状态目录（`.mimosa/`，22 个文件）被一次粗粒度 `git add` 带进功能分支；两个提交后移除，但仍可从该分支历史取到 | **中** | ✅ 两处 `.gitignore` 均加入忽略规则（#580）；2026-11-06 重建分支历史，已无可达提交携带它——树内容未变 |

**泄露了什么。** 这些文件是钩子自己的记账：以会话 id 命名的文件名、一条点名本机用户目录下临时文件的 `PostToolUse` 记录，以及本插件模块加载产物的打包快照。**不含凭据、API token、记忆行、库内容或用户文本。** 暴露面限于本机目录结构、一条本地临时路径与一个会话 id。

**没有做什么，以及为什么。** Git 不会立刻回收不可达对象，且 PR 保留着重写前的 ref，其中两个 blob 仍可被记录过其对象 id 的人取到。全仓历史重写并强推 `main` 被否决：为撤回一份已经公开、且不含任何秘密的内容，代价是作废每一个既有 clone 和每一个已记录的对象 id。诚实的记录是这一条，而不是宣称已抹除。

**残留风险。** 本机用户名、一条临时目录路径、一个会话 id 处于公开状态。记忆库、API 面与任何凭据均不受影响。

### 持续进行

- CI 内自动化扫描（[`.github/workflows/security.yml`](.github/workflows/security.yml)）：gitleaks 扫密钥、dependency-review 扫 PR 依赖 diff、OSV-Scanner 扫 lockfile；仓库侧已开启 GitHub Dependabot 告警与 secret scanning
- 欢迎社区通过私有公告提交安全审查

---

## 安全公告渠道

安全公告通过以下渠道同时发布：

1. **[GitHub Security Advisories](https://github.com/slow-stack/mneme/security/advisories)** — 主要渠道，包含详细技术信息
2. **[npm Releases](https://www.npmjs.com/package/@modusensus/dsh-mneme)** — 发布说明中包含安全公告和修复摘要

接收安全通知方式：
- **GitHub**：Watch 仓库并在仓库设置中启用“安全警报”
- **npm**：订阅 `@modusensus/dsh-mneme` 的发布通知

---

## 披露政策

我们实行**协调披露**：

1. 报告者私下提交漏洞
2. 我们在 48 小时内确认收到
3. 我们开发修复并准备公告（时间取决于严重程度）
4. 我们通知报告者修复时间线和计划披露日期
5. 我们同时发布补丁和安全公告
6. 我们在公告中致谢报告者（经其同意）

我们**不会**对以下安全研究人员采取法律行动：
- 出于善意行事
- 不将漏洞利用超出概念验证范围
- 不访问属于他人的数据
- 在公开披露前给予我们合理的响应时间

**漏洞赏金政策**：本项目目前不提供经济奖励。我们会在公告中公开致谢报告者（经其同意）。

---

## 安全日志与数据保留

所有插件侧审计数据**本地**存储于插件数据库，不离开设备（唯一例外是依赖扫描报告，它存在 GitHub，见下表）：

| 数据类型 | 存储位置 | 说明 |
|---|---|---|
| `failure_memories` 审计日志 | 本地数据库 | 每次写入失败均记录，供取证分析 |
| `recall_run` 搜索日志 | 本地数据库 | 每次搜索均记录时间戳和查询元数据 |
| AutoDream receipts | 本地数据库 + Markdown 镜像 | 密码学可验证；保留至用户删除 |
| `distill_runs` 运行台账 + `memory_mints` 铸造归因（#512） | 本地数据库 | 只有归因元数据，**不含任何会话正文**。`distill_runs` 一次蒸馏落一行（状态、窗口区间、记忆条数、provider/model，以及连到开销行的 `audit_id`）；`memory_mints` 记「这条记忆出生自哪一轮」。两者随库存续，**不受** `distillRecords.enabled` 约束（里面没有转录文本）。改造之前写下的行**刻意留 NULL / 不补**：猜一个归因比没有归因更坏 |
| `distill_records` 蒸馏窗口原文（#399） | 本地数据库 | **opt-in，默认关。** 仅当 `distillRecords.enabled: true` 时：被蒸馏窗口的用户提示与助手公开正文**逐字留存**（不截断），受 `retentionDays`（默认 90）约束。**绝不**包含私有推理链、插件注入的机器内容、工具入参与工具输出。到期裁剪只删原文，溯源链接保留（指向空区间，显示「来源已过期」） |
| 依赖扫描报告 | GitHub Security 标签页（code scanning / Dependabot） | 不存储于设备 |

保留期由用户控制：审计记录仅随本地数据库存续。无远程日志、无遥测。

---

## 安全相关配置

```yaml
# 加固配置示例（键均对应 src/config.js 实际配置，除注明外）
dsh-mneme:
  # 如需完全手动控制，可禁用 autoDream
  autoDream: false

  # 敏感环境启用冲突冻结
  conflictFreezeEnabled: true

  # 仅使用本地 embedding（无网络）
  embedProvider: local

  # 写路由与敏感读需 Authorization: Bearer <apiToken>（timing-safe）；
  # 普通读按设计保持开放——见上文「安全模型」
  apiToken: "set-a-strong-unique-token"

  # 提升以将先前的 dream_runs 降级为历史证据
  policyEpoch: 1

  # 实体抽取默认关闭（数据最小化）
  entityExtractionEnabled: false

  # Rerank 为 opt-in（默认关闭）——未启用时不下载额外模型
  rerankEnabled: false

  # 编码记忆蒸馏默认关闭（数据最小化）
  codingRetrospect: false

  # 不需要后台维护时可关闭 Sleep Mode
  sleepModeEnabled: false

  # 记忆可信度加权为 opt-in（默认关闭）
  trustEpistemicWeighting: false

  # LLM 审计日志保留天数
  llmAudit:
    enabled: true
    retentionDays: 90

  # 蒸馏窗口原文默认关闭（数据最小化）。
  # 只有需要复核「一条记忆蒸馏自哪段对话」时才打开：
  # 原文逐字留存（不截断），请同时设一个较短的 retentionDays
  distillRecords:
    enabled: false
    retentionDays: 90
```

---

## 贡献者安全指南

所有贡献者必须遵守以下安全要求：

1. **依赖审计**：提交 PR 前运行 `npm audit`；新增依赖必须通过安全审查
2. **密钥扫描**：禁止向仓库提交 API 密钥、令牌或凭据。测试语料需要的是凭据**形状**而非字面量——请用拼接（`"sk-" + "proj-" + …`）而不是整串写死。CI 用 gitleaks 扫全历史，GitHub push protection 会直接以 GH013 拒推；`test/helpers/` 里的整串字面量正是 secret scanning 告警 #1 的来由。`test/sensitive-scan.test.js` 会对语料文件强制这一条。
3. **输入验证**：所有用户输入必须验证和净化（包括 LLM 相关内容）
4. **安全代码审查**：涉及安全相关变更的 PR 需获得具有安全专业知识维护者的批准
5. **文档记录**：新功能必须在 PR 描述中包含安全影响分析
6. **负责任的披露**：开发过程中发现的安全漏洞必须通过适当渠道报告，而非在公开 PR 中提交

---

## 联系方式

- **安全团队**：`work@modusensus.space`
- **私有公告**：[GitHub Security Advisories](https://github.com/slow-stack/mneme/security/advisories)
- **GPG 密钥**：如需加密通信，可应请求提供

---

## 许可协议

本项目基于 **MIT License** 开源。详见 [LICENSE](https://github.com/slow-stack/mneme/blob/main/LICENSE)。

---

*Last updated: 2026-10-23*  
*Policy version: 3.0*

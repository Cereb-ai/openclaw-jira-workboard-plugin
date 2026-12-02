# Changelog

All notable changes to `@cereb/jira-openclaw-plugin` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.1] - 2026-12-02

### Fixed
- **`jira_search` `total` semantics (CP-6291)** — `GET search/jql` is cursor-paged and usually returns no `total`; the handler used to fall back to the page length (`data.total ?? issues.length`), so a `maxResults=5` page advertised `total: 5` and consumers stopped after page 1. `total` is now emitted **only** when the server returns a numeric value; otherwise the key is absent — never inferred from `count`. The `details` summary now says `本次返回 N 票, 服务端未提供总数 (isLast=true|false)` instead of claiming `命中 N 票`.
- **`isLast` is always present (CP-6291)** — every successful search carries `isLast` (boolean): the server value when it sends one, otherwise derived from the absence of `nextPageToken`. Single-page queries no longer lose the flag.

### Changed
- ⚠️ **Incompatible for strict consumers**: the single-page envelope is now `{ok, method, request, total?, count, issues, isLast}` (was `{ok, method, request, total, count, issues}`). `total` may be **absent** — code that reads `total` unconditionally must switch to `isLast` for paging decisions (or treat a missing total as unknown).
- devDependency `openclaw` pinned to `2026.6.1` (was `latest`) and `package-lock.json` refreshed: `npm ci` had drifted out of sync (missing `protobufjs` / `tar` / `@types/retry` entries) and failed on a clean clone.

### Added
- `prepare` script (`npm run build`) — `npm pack` (and `npm install <git>`) now build `dist` automatically, so the tarball contains `dist/index.js` + `dist/cli.js` without a manual build step. `dist/` stays untracked (`.gitignore`).

### Tests
- `src/handlers/search_paging.test.ts` — new: total missing → no `total` key and no 命中 wording; total present → server value (137) wins over page length; `isLast` always boolean. Updated the 0.8.0 envelope assertions for the new `isLast` field.

### Docs
- README / `skills/jira/SKILL.md` / `jira_search` tool description: `total` documented as optional (absent = server does not provide a count, never 0) plus the `isLast` paging recipe. `package.json` + `openclaw.plugin.json` → 0.8.1.

## [0.8.0] - 2026-12-02

### Added
- **`jira_changelog` (CP-6288)** — read a ticket's change history without falling back to raw REST. New named tool plus `jira-tool changelog` / `jira-tool jira_changelog` entry. Returns `{ok, method:"changelog", request{issueIdOrKey}, total, count, histories[]}`; each history is `{id, created, author{displayName, accountId}, items[{field, fieldtype, fieldId, fromString, toString}]}` with `self` / `avatarUrls` / `expandable` noise stripped.
  - Fetches `issue/{key}?expand=changelog` first, then transparently continues with `issue/{key}/changelog?startAt&maxResults=100` pages (`values` → `histories`) until `total` is reached — no silent page-cap truncation.
  - Optional `startAt` / `maxResults` window the returned histories; `total` stays the server-reported total.

### Changed
- **`jira_search` pagination (CP-6288)** — new optional `nextPageToken` (string) argument forwarded to `GET search/jql`. When the response is part of a token-based page sequence the envelope appends `nextPageToken` and `isLast` (server `isLast` passed through, otherwise derived from the presence of a token). A single-page query (no token in, no token out) keeps the byte-identical 0.7.0 envelope (`ok/method/request/total/count/issues`).

### Tests
- `src/handlers/changelog.test.ts` — shape mapping + noise stripping, continuation merge with de-duplication, missing `issueIdOrKey`, window (`startAt`/`maxResults`), numeric id, invalid paging args, HTTP error.
- `src/handlers/search_paging.test.ts` — 0.7.0 envelope unchanged, token pass-through, `nextPageToken`/`isLast` echo, last-page `isLast:true`, derived `isLast`, empty token, non-string token rejection.
- `src/index_6288.test.ts` + `src/index.test.ts` — 15 registered tools, `jira_changelog` schema, `nextPageToken` string-only schema.

### Docs
- README / `skills/jira/SKILL.md` / manifest description updated to 15 named tools, with pagination + changelog guidance. `package.json` + `openclaw.plugin.json` → 0.8.0.

## [0.7.0] - 2026-11-20

### Added
- **`jira_upload_attachment`: cross-sandbox byte sources `url` and `base64` (CP-5107)** — the tool used to only accept a `filePath` readable on the gateway host, so artifacts produced inside an e2e-runner Job / coder sandbox could never be uploaded (a 404 was guaranteed and evidence upload degraded to "comment text + link"). Two new entry points:
  - `url` (preferred): http/https URL. The gateway downloads the bytes itself (streaming, aborted as soon as the 100 MB cap is crossed), so the file never has to exist on the gateway filesystem. Filename = basename of the URL path (percent-decoded), overridable with an explicit `filename`. Non-http(s) schemes → 400. Download failures (non-2xx / network error) → **502** carrying the target URL (truncated) plus the upstream status / reason — never a misleading 404.
  - `base64`: base64 payload, optionally with a `data:<mime>;base64,` prefix (whitespace/newlines tolerated). Requires an explicit `filename` — missing → 400, never a silently generated name. Oversize is detected from the arithmetic decoded length, before any Buffer is allocated.
  - New optional `filename` argument: required with `base64`, overrides the URL-path basename with `url`, ignored with `filePath`.

### Changed
- `jira_upload_attachment` source validation (CP-5107): `filePath` / `url` / `base64` are **mutually exclusive**; zero sources or more than one → 400 listing the available sources (never a silent pick). The 100 MB cap now applies uniformly (`filePath`: stat size / `url`: actual downloaded bytes / `base64`: decoded length) and the 413 message carries the actual byte count.
- `jira_upload_attachment` 404 diagnostics (CP-5107): the `file not found: <path>` prefix is kept (0.6.0 consumers that match on it keep working), and the message now states that `filePath` must be an absolute path readable **on the gateway host**, that sandbox-local paths are not readable, and points at `url` / `base64`.

### Unchanged (deliberately)
- `filePath` success behaviour and return contract: identical field-by-field to 0.6.0 (same compact 5-field `attachments[]`, `request` = `{issueIdOrKey}` only, same `details` wording).

### Tests
- `src/handlers/upload_attachment.test.ts`: 15 new cases covering url happy path (zero filesystem access, bytes uploaded verbatim), url naming / override, base64 (data URL + plain, newlines), base64 missing filename, mutual exclusion, no source, non-http(s) scheme, 100 MB cap for all three sources (content-length, chunked download, decoded base64), unreadable-path diagnostics, url 404 / network-error diagnostics, and a byte-identical `filePath` success contract check.

## [0.6.0] - 2026-11-06

### Added
- **`jira_search` opt-in rich fields (CP-4287)** — new optional `include` argument (array of tokens). Whitelist: `statusCategory` / `assignee` / `updated` / `commentCount` / `issuelinks`. Unknown tokens are rejected with an actionable error and **zero Jira calls** — never silently dropped.
  - Each token is merged into the server-side `fields` query (union with the default / caller-supplied list), so `commentCount` really fetches `comment` on the wire instead of relying on a local guess.
  - Requested keys are appended after `parent`, always in whitelist order:
    - `statusCategory`: `fields.status.statusCategory.key` (`""` when absent).
    - `assignee`: `{displayName, accountId}`, or `null` when unassigned.
    - `updated`: Jira ISO timestamp, verbatim.
    - `commentCount`: `fields.comment.total ?? fields.comment.comments.length ?? 0`.
    - `issuelinks`: compact `{blocks:[{key,statusCategory}], blockedBy:[...]}` — identical to `jira_get`.
  - Omitting `include` (or passing `[]`) keeps the output **byte-identical to 0.5.4** (exactly 8 keys, same order, unchanged wire fields).

### Changed
- `compactIssueLinks` moved from `src/handlers/get.ts` to `src/handlers/_issuelinks.ts` and is now shared by `jira_get` and `jira_search` — one parser, no second copy (CP-4287 AC4). `jira_get` output is unchanged.

### Tests
- `src/handlers/search.test.ts`: 12 new cases covering the include whitelist (unknown / non-array → error with zero `jiraGet` calls), the byte-identical default path, rich-value extraction from real Jira fields, wire-level `comment` merge, explicit-`fields` union without duplicates, and `issuelinks` parity with `jira_get`.

## [Unreleased]

### Changed
- Open-source release: added `LICENSE` (MIT), `CONTRIBUTING.md`, `CHANGELOG.md`. Updated `package.json` metadata (license, author, repository, bugs, homepage) and removed `private: true`. Replaced internal proxy URL placeholder. Removed internal `TASK.md` (was a dev implementation brief, not part of OSS surface).

### Fixed
- `jira_create_task`: labels array now always includes the `"plan"` label, regardless of whether the caller passed `args.labels` (was a regression risk when caller passed `labels=[]`).

## [0.5.4] - 2026-10-26

### Changed
- **Registered tool schema no longer uses JSON Schema union keywords (CP-3767)** — the three parameter aliases (`IdParam` / `IntParam` / `StringOrNumberArray`) now emit a JSON Schema **type array** (`{ "type": ["string", "number"] }`, and `{ "type": ["number", "string"] }` for the pagination flavour) via `Type.Unsafe` instead of a TypeBox union.
  - Why: a TypeBox union serializes to the JSON Schema union keyword `anyOf`, and the DeepSeek provider's tool-compat hook treats `anyOf` / `oneOf` as unsupported — it flattens the union down to its **first** variant (`selected = nonNullVariants[0]`). The schema the model sees (and the tool-call validation that runs against it) therefore collapsed back to a single type: `jira_get_comment.commentId` was string-only, `maxResults` was number-only. This is the root cause found in CP-3765 and the reason CP-3740's acceptance failed.
  - A type array is not a union keyword, so the hook leaves it untouched — the model now genuinely sees "string or number" for every id-class, pagination-class and array-member field.
  - The declared accept-set is unchanged: string or number. Objects, arrays and booleans are still rejected at the schema layer, and the handler-side normalization (`normalizeId` / `normalizeInt` / `normalizeStringArray`) is untouched.

### Added
- `src/index.test.ts` — CP-3767 schema-shape suite: asserts (a) no alias-driven field emits a union keyword, (b) every id-class field declares a `["string","number"]` type array and every pagination field a `["number","string"]` type array, (c) array-class fields declare type-array `items`, (d) the descriptions still state "string or number", and (e) the registered schemas survive the real DeepSeek tool-compat hook (`normalizeDeepSeekToolSchemas`) unchanged.
- `src/index.test.ts` — CP-3767 value-layer suite: numeric / numeric-string / padded-string ids and pagination values are accepted, object / array values are still rejected.

### Unchanged (deliberately)
- `jira_submit_verdict.verdict` stays a TypeBox Literal union — the provider hook rewrites it to `{ "type": "string", "enum": ["PASS","FAIL"] }`, which is already correct.
- Content fields (`body` / `summary` / `question` / `requirements` / `scope` / `acceptance_criteria` / `reason` / `description` / `jql` / `orderBy` / `since` / `targetStatus` / `verdict` / `label` / `filePath`) stay **strict**.
- Handler normalization and rejection rules, tool return shapes, and the `details` wording are unchanged.

## [0.5.3] - 2026-10-25

### Added
- `src/normalize.ts` — shared parameter normalization helpers (`normalizeId` / `normalizeInt` / `normalizeStringArray` / `normalizeBlockParam`), used by every handler that touches an id-class, pagination-class or array-class parameter.
- `src/normalize.test.ts` — unit tests for the normalization helpers (number / numeric string / padded string / clamp / illegal type coverage).
- `src/handlers/param_normalization.test.ts` — cross-handler reproduction tests for the CP-3751 contract (id / pagination / array members / strict content fields).

### Changed
- **Parameter typing (CP-3751)** — id-class parameters (`issueIdOrKey` / `commentId` / `attachmentId` / `parent` / `project` / `blocker` / `blocked`), pagination-class parameters (`maxResults` / `startAt`) and array-class parameter members (`fields` / `mentionAccountIds` / `labels` / `block.blocks` / `block.blockedBy`) now accept **string | number** at the schema layer and are normalized in the handler before the REST call. Previously a numeric `commentId` was rejected with `must be string` and a numeric-string `maxResults` with `must be number` — three consecutive schema rejections trip the runtime's hard circuit breaker, which kills the agent session and re-dispatches the ticket.
  - id → trimmed `string` (number → `String(number)`; leading/trailing whitespace stripped).
  - pagination → `integer` (numeric strings accepted; whitespace tolerated).
  - array members → `string[]` (numeric members normalized instead of being silently dropped — `fields: [10019]` previously produced an empty field list).
- `jira_list_comments`: `maxResults` above the 100 limit is now **clamped to 100** instead of returning a hard `maxResults is capped at 100` error. The effective value is echoed back in `request.maxResults` and in the `details` one-liner.

### Fixed
- `jira_get` / `jira_search`: a numeric member in `fields` (e.g. `[10019]`) was silently dropped by the `.filter((f) => typeof f === "string")` guard, so the request went out with the wrong field set. Members are now normalized to strings.
- `jira_create_task` / `jira_create_subtask`: numeric label members were silently dropped — `labels: [3740]` created the issue with only the auto `"plan"` label. Members are now normalized to strings.
- `jira_comment`: numeric `mentionAccountIds` members were silently dropped, so the @mention never reached the ADF mention node. Members are now normalized to strings.

### Unchanged (deliberately)
- Content fields (`body` / `summary` / `question` / `requirements` / `scope` / `acceptance_criteria` / `reason` / `description` / `jql` / `orderBy` / `since` / `targetStatus` / `verdict` / `label` / `filePath`) stay **strict** — passing an object or array is still rejected with an actionable error, never silently `String()`-ed.
- Tool return shapes and `details` wording are unchanged (the only addition is `request.maxResults` on the clamped `jira_list_comments` path).

## [0.5.2] - 2026-09-09

### Changed
- `jira_submit_verdict` (FAIL branch): the escalation `PUT /issue/{key}` now adds both `"escalated"` and `"failed"` labels in one `update.labels` array (CP-2856 / planner A+E v0.11 §3 改动 C + §7.2 改动 9 + §7.3 label 语义分离). `"escalated"` remains the 瞬时派发信号 (routing / JQL / 父任务门只认这个); `"failed"` is the new 持久失败事实 label that survives `jira_abandon_task` (which keeps its `DEFAULT_LABELS_TO_REMOVE=["escalated"]` default — `failed` 天然保留, enabling the E 表 done 状态 to distinguish escalation sources). Return contract: top-level `label` (string) → `labels: [escalated, failed]` (array) on the FAIL success / FAIL-partial paths; PASS path unchanged.

## [0.5.1] - 2026-07-01

### Added
- `jira_upload_attachment` handler — replaces the legacy `curl + ATST_TOKEN` workaround; routes through the plugin's auth and proxy pipeline.

### Changed
- Tool descriptions now explicitly state atomicity (e.g. `jira_submit_verdict` posts verdict + transitions ticket in one round-trip vs two).

## [0.5.0] - 2026-06-30

### Added
- `jira_list_attachments`, `jira_get_attachment` — pull ticket attachment metadata + bytes (saves ~80% context vs `jira_get` with `fields: ['*all']`).
- `scripts/e2e_comment_list.mjs` — 7-scenario e2e harness for comment-list behavior.
- Skill triggers in `skills/jira/SKILL.md` for attachment / list-comments / get-comment patterns.

## [0.4.0] - 2026-06-12

### Changed
- **Breaking**: rewrote from `definePluginEntry` + single dispatcher tool to `defineToolPlugin` + 9 named tools. Each tool's parameters are a flat TypeBox object. The OpenClaw tool-discovery manifest reads static metadata without loading runtime code.

### Added
- Logical transitions (`done` / `in_progress` / `review` / `blocked` / `reopen` / `todo` / `cancelled`) — project-agnostic, matched via Atlassian `statusCategory`.

## [0.3.x] - 2026-06

### Changed
- `jira_create_task` / `jira_create_subtask`: `requirements`, `scope`, `acceptance_criteria` are plain-text strings (not ADF dicts, not arrays); the plugin auto-formats them into a 3-section ADF `description`.
- `jira_comment`: `body` is a plain-text string; the plugin auto-wraps it as ADF. Agents never need to construct ADF directly.

### Renamed
- `jira_complete_task` → `jira_submit_verdict` (more accurate naming).

## [0.2.x] - 2026-06

### Added
- Initial `definePluginEntry` + single-dispatcher tool shape (`atlassian.search`, `atlassian.get`, etc.).

## [0.1.0] - 2026-06-09

### Added
- Initial implementation: 6 read-only tools (`atlassian.search`, `atlassian.get`, `atlassian.list_comments`, `atlassian.get_comment`, `atlassian.transition`, `atlassian.create_task`).

[Unreleased]: https://github.com/Cereb-ai/openclaw-jira-workboard-plugin/compare/v0.5.1...HEAD
[0.5.1]: https://github.com/Cereb-ai/openclaw-jira-workboard-plugin/releases/tag/v0.5.1
[0.5.0]: https://github.com/Cereb-ai/openclaw-jira-workboard-plugin/releases/tag/v0.5.0
[0.4.0]: https://github.com/Cereb-ai/openclaw-jira-workboard-plugin/releases/tag/v0.4.0

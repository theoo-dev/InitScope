# InitScope Canonical Report Contract

This document describes the canonical JSON report contract established in Phase 2.

## Versioning Separation

InitScope deliberately separates four version concepts:

| Field / Concept        | Value / Location                               | Purpose                                                                 |
| ---------------------- | ---------------------------------------------- | ----------------------------------------------------------------------- |
| JSON Schema draft      | `https://json-schema.org/draft/2020-12/schema` | Standard specification used to author `schemas/report.schema.json`      |
| Report `schemaVersion` | `"1.1"` (accepts legacy `"1.0"`)               | Structure/compatibility version of the InitScope report envelope itself |
| `tool.version`         | SemVer string (e.g., `"0.0.0"`)                | Version of the InitScope CLI/engine that produced the report            |
| `ruleSetVersion`       | SemVer string (e.g., `"0.1.0"`)                | Version of the validation rule set used during scanning                 |

## Finding Status vs. Severity

`status` and `severity` are intentionally distinct concepts:

- **`status`** describes the _outcome_ of evaluating a check:
  - `pass` — check ran and passed.
  - `warning` — potential inconsistency or incomplete setup detected.
  - `error` — high-confidence issue detected.
  - `info` — useful observation that is not a failure.
  - `not_applicable` — rule does not apply to the repository/profile.
  - `not_checked` — rule could not be evaluated reliably or is unsupported.
- **`severity`** describes the _impact_ if a finding is real:
  - `error`
  - `warning`
  - `info`

A `pass` finding may still carry `severity: "error"` (indicating that a failure of that check would be an error), and a `not_checked` finding may carry `severity: "warning"` (indicating the potential impact of the unchecked condition).

## Unknown Properties Policy

`schemas/report.schema.json` sets `"additionalProperties": false` on the root envelope and every nested object (`tool`, `project`, `source`, `summary`, `finding`). Unrecognized properties are rejected during validation so downstream consumers can rely on a strict, predictable contract.

## Summary Derivation

`summary` counts are always derived from the normalized (deduplicated and sorted) `findings` array:

- `total` = `findings.length`
- `passed` = count of `status === "pass"`
- `warnings` = count of `status === "warning"`
- `errors` = count of `status === "error"`
- `info` = count of `status === "info"`
- `notApplicable` = count of `status === "not_applicable"`
- `notChecked` = count of `status === "not_checked"`

`validateScanReport` rejects reports whose `summary` counters disagree with `findings`, even if the JSON Schema structure itself is valid.

## Deterministic Finding Ordering

`normalizeFindings` sorts findings using locale-independent ordinal comparison across these keys in order:

1. `status` rank: `error` → `warning` → `info` → `not_checked` → `pass` → `not_applicable`
2. `severity` rank: `error` → `warning` → `info`
3. `ruleId` (ordinal ascending)
4. `category` (ordinal ascending)
5. `file` (defined values before `undefined`, ordinal ascending)
6. `line` (defined values before `undefined`, numeric ascending)
7. `title` (ordinal ascending)
8. `message` (ordinal ascending)
9. `evidence` (ordinal ascending)
10. `recommendation` (ordinal ascending)
11. `confidence` rank: `high` → `medium` → `low` → `undefined`

The same set of findings always produces the same output order regardless of input order.

## Duplicate Identity Policy

`deduplicateFindings` collapses **only** genuinely identical findings where every field matches exactly:

`ruleId`, `category`, `status`, `severity`, `file`, `line`, `title`, `message`, `evidence`, `recommendation`, and `confidence`.

Findings sharing the same `ruleId` remain **distinct** when they differ in `file`, `line`, `status`, `severity`, `title`, `message`, `evidence`, `recommendation`, or `confidence`.

## Privacy and Path Rules

- `project` exposes only repository name and optional Git `commit`/`branch` metadata — never local filesystem paths.
- `finding.file` must be a repository-relative POSIX-style path (no leading `/`, no Windows drive letters like `C:`, no backslashes, and no `..` traversal).
- `finding.line` is 1-indexed and requires `finding.file` to be present.
- `finding.evidence` must be concise (max 500 chars) and redacted — never raw `.env` values, credentials, secrets, or full source snippets.

## Validation and Serialization Interface

- `validateScanReport(input: unknown)` validates against `schemas/report.schema.json` (JSON Schema Draft 2020-12 via Ajv + `ajv-formats`) — including `ruleId` prefix ↔ `category` consistency, `uniqueItems: true` on `profiles` and `findings`, and exact `summary` count consistency — returning `{ valid: true, report, issues: [] }` or `{ valid: false, issues }`. It accepts unsorted `findings`/`profiles` arrays from external producers so schema validation remains order-tolerant while canonical ordering is guaranteed by `createScanReport` and `serializeScanReport`.
- `serializeScanReport(report: ScanReport)` validates the report (throwing `ReportValidationError` if invalid), normalizes `findings`, orders `profiles` deterministically, derives `summary`, and emits canonical key-ordered JSON with 2-space indentation and a trailing newline.
- Schema loading resolves relative to `import.meta.url`, never `process.cwd()`, and returns a cloned copy so callers cannot mutate the cached schema object.

## Rule-Set Versioning Policy (Phase 10)

- `RULE_SET_VERSION` is exported from `src/core/domain/reports.ts` (and `src/index.ts`) independently of `REPORT_SCHEMA_VERSION` (`"1.1"`) and CLI `tool.version` (`package.json`).
- The initial v0.1 implemented rule catalogue uses `"0.1.0"`.
- Bump `RULE_SET_VERSION` when rule semantics, active rule IDs, or finding classification rules change; bump `REPORT_SCHEMA_VERSION` only when the report envelope structure changes.

## Source Provenance & Schema 1.1 Compatibility (Phase 14)

- Newly generated reports emit `schemaVersion: "1.1"` with a required `source` object:
  - Local scans: `{ "kind": "local" }` (never exposes absolute local filesystem paths).
  - Public GitHub scans: `{ "kind": "github", "repository": "owner/repo", "repositoryUrl": "https://github.com/owner/repo", "requestedRef": "<ref>", "resolvedCommit": "<40-char-sha>" }` (never exposes temporary extraction paths).
- `schemas/report.schema.json` and `validateScanReport` remain backward-compatible with legacy `schemaVersion: "1.0"` reports (which must omit `source`).
- `serializeScanReport` preserves `schemaVersion: "1.0"` when re-serializing valid legacy reports and emits canonical `source` ordering right after `project` for `schemaVersion: "1.1"`.

## Single-Source Rendering & Failure Thresholds (Phase 10)

- Both canonical JSON (`serializeScanReport`) and terminal output (`renderTerminalReport`) consume the **same** validated `ScanReport` object. Renderers must not recalculate `summary` counters or re-evaluate checks.
- `evaluateFailureThreshold(report, threshold)` evaluates strictly by finding **`status`** (never `severity` alone):
  - `failOn: "error"` (default): exits `1` only when `report.summary.errors > 0`.
  - `failOn: "warning"`: exits `1` when `report.summary.errors + report.summary.warnings > 0`.
  - `pass` findings with `severity: "error"` and `not_checked` findings with `severity: "warning"` do not fail a scan.
- Explicit `--output <path>` exports require `--format json`, resolve relative to the CLI working directory, use exclusive creation (`O_CREAT | O_EXCL | O_WRONLY`, mode `0o600`), refuse to overwrite existing files, and make a best-effort attempt to remove partially written files on write failure (preserving the original write error and reporting `partialFileMayRemain: true` when cleanup fails).

## Local Scan History Persistence (Phase 11 & Phase 14)

- Local scan history persists **existing canonical `ScanReport` JSON files verbatim** via `serializeScanReport` and validates loaded entries via `validateScanReport`.
- No separate history report schema is introduced. Existing `schemaVersion: "1.0"` history records remain readable alongside `schemaVersion: "1.1"` records and are never rewritten or discarded.
- Remote GitHub scans record stable repository identity (`source.repository`, `source.repositoryUrl`, `source.requestedRef`, `source.resolvedCommit`), never temporary extraction paths.
- Record identifiers live in the filename (`<YYYYMMDDTHHMMSSmmmZ>_<uuid>.json`), never inside the `ScanReport` envelope.

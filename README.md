# InitScope

InitScope is an open-source, CLI-first repository readiness validator. It is designed to statically and read-only inspect software repositories for configuration consistency and onboarding readiness.

## Current Development Status

- **Phase 0 — Project Setup and Engineering Contract:** `COMPLETE / MERGED`
- **Phase 1 — CLI Shell and Command Contract:** `COMPLETE / MERGED`
- **Phase 2 — Core Domain and Report Contracts:** `COMPLETE / MERGED`
- **Phase 3 — Safe Repository Discovery and File Inventory:** `COMPLETE / MERGED`
- **Phase 4 — Fingerprinting and Profile Selection:** `COMPLETE / MERGED`
- **Phase 5 — Ecosystem Parsers and Normalized Metadata:** `COMPLETE / MERGED`
- **Phase 6 — Environment Consistency:** `COMPLETE / MERGED`
- **Phase 7 — Documentation Consistency:** `COMPLETE / MERGED`
- **Phase 8 — Configuration Cross-Validation:** `COMPLETE / MERGED`
- **Phase 9 — Repository Configuration (`initscope.config.json`):** `COMPLETE / MERGED`
- **Phase 10 — Canonical JSON and Terminal Reporting; Exit Codes:** `COMPLETE / MERGED`
- **Phase 11 — Local Scan History:** `COMPLETE / MERGED`
- **Phase 12 — Windows Integration Hardening and npm Alpha:** `COMPLETE / MERGED`
- **Phase 13 — Interactive CLI and Unified Command Experience:** `COMPLETE / MERGED`
- **Phase 14 — Public GitHub Repository Acquisition and Report Provenance:** `COMPLETE / MERGED`
- **Phase 15 — Portable Windows Application and PowerShell Bootstrapper:** `COMPLETE / MERGED`
- **Phase 16 — Alpha Release Integrity and End-to-End Validation:** `IN PROGRESS`

The TypeScript development foundation, quality gates, Windows CI workflow, Commander.js Raw CLI shell, core domain types, canonical JSON report contract (`1.1` with backward-compatible `1.0` validation), bounded read-only repository discovery layer, inventory-based fingerprinting and profile-selection layer, safe read-only ecosystem metadata parsers, secret-safe environment consistency checks, bounded documentation consistency checks, normalized configuration cross-validation, optional repository configuration (`initscope.config.json`), full `initscope scan` pipeline orchestration, canonical JSON export, terminal renderer, status-based exit codes, local plaintext scan history (`initscope history`, `--limit`, `--no-history`), hardened npm tarball packaging (`files` allowlist, `prepack`, clean-install/shim/Windows-path/golden verification), guided Interactive CLI (`initscope` in a TTY / `initscope --interactive`), public GitHub repository acquisition with report provenance (`--repo`, `--ref`, `src/sources/`), portable Windows distribution pipeline (Option B self-contained Node.js runtime ZIP + `launcher/launcher.ps1` PowerShell bootstrapper), and Phase 16 alpha release-integrity pipeline (canonical manifest with `signingKeyId`, key rotation/revocation, protected draft prerelease workflow, and GitHub Artifact Attestations) are implemented. Public npm publication, production signing key configuration, first official alpha version bump/tag, and public GitHub Release publishing have **not** been performed (`private: true`, provisional name `initscope`, version `0.0.0`, `$TrustedReleaseKeys = @{}` fails closed until owner pins a key). Private GitHub repositories, non-GitHub hosts, GitHub Action publication (Phase 17), history comparison, history deletion/pruning, HTML reports (FR-012), and Docker relationship checks (FR-009) are **not yet implemented**.

Local documentation under `docs/` (gitignored) tracks detailed specifications and the phase-gated implementation plan.

## Alpha Release Integrity (Phase 16)

See [packaging/RELEASE_INTEGRITY.md](packaging/RELEASE_INTEGRITY.md) for the complete operational runbook:

- **Dedicated workflow:** `.github/workflows/release-alpha.yml` (tag-only `v*-alpha` / `v*-alpha.*`, top-level `permissions: {}`, serialized concurrency, all actions pinned to full 40-char commit SHAs). Separates `build` (no secrets), `attest` (`actions/attest` + constrained `gh attestation verify`), and `sign-and-draft-release` (protected `release-alpha` environment, creates a **draft prerelease**).
- **Canonical manifest & checksums:** `schemas/release-manifest.schema.json` requires `signingKeyId`. `packaging/manifest.mjs` serializes canonical UTF-8 (no BOM, LF, fixed property order) signed with detached RSA-SHA256 (`release-manifest.json.sig`) and emits `SHA256SUMS.txt` (corruption detection only — does not authenticate the publisher by itself).
- **Versioning contract:** `package.json` `version` stays at `0.0.0` until owner bumps and tags an approved alpha version; `packaging/validate-release-tag.mjs` rejects invalid tags, mismatches against `package.json`/bundle/`--version`, and commits not on `origin/main`.
- **Launcher keyset, rotation & revocation:** `launcher/launcher.ps1` verifies raw manifest bytes against active non-revoked keys in `$TrustedReleaseKeys` **before** parsing JSON, rejects keys in `$RevokedReleaseKeyIds` on both remote and cached/offline launches, and preserves verified caches after failed updates when the cached key remains trusted.
- **Owner-pending items:** Production RSA key generation, `release-alpha` GitHub Environment & tag protection setup, pinning the public key in `$TrustedReleaseKeys`, bumping the first alpha version/tag, running the first draft prerelease attestation, and executing the 12-step virgin clean-VM acceptance checklist.

## Portable Windows Application and PowerShell Bootstrapper (Phase 15)

InitScope now builds a self-contained portable Windows x64 distribution that runs **without requiring end users to separately install Node.js, npm, Git, or hold administrator privileges**.

- **Selected packaging strategy (Option B):** Following head-to-head prototype evaluation against Node.js Single Executable Application (Option A), InitScope selects **Option B — self-contained portable Node.js runtime (`initscope-win-x64.zip`)** containing the unmodified official `runtime/node.exe` (preserving its valid OpenJS Foundation Authenticode signature), bundled `app/initscope.cjs`, minimal `app/package.json`, `app/schemas/*.json`, `initscope.cmd`, and `LICENSE`. See [packaging/ADR-001-windows-portable-packaging.md](packaging/ADR-001-windows-portable-packaging.md) for full benchmark measurements, SHA-256 reproducibility results, and trade-offs.
- **Zero duplicated logic:** `src/runtime/assets.ts` provides a unified asset-loading and install-root abstraction used across standard npm/Node execution, Node.js SEA prototypes, and the portable runtime bundle.
- **PowerShell bootstrapper (`launcher/launcher.ps1`):**
  - Resolves approved non-draft alpha prereleases from the GitHub Releases collection (never `/releases/latest`).
  - Verifies a detached RSA-SHA256 signature on `release-manifest.json` before trusting artifact metadata, validates the artifact size and SHA-256 hash against the authenticated manifest, verifies extracted payload integrity on cached/offline launches, and **fails closed** on any missing key, invalid signature, tampered manifest/payload, untrusted redirect, size mismatch, or wrong hash.
  - Caches versioned releases under `%LOCALAPPDATA%\InitScope\releases\<version>` with per-version locking, unique staging directories, atomic NTFS directory move installation, staging cleanup, update checks, and verified offline fallback.
  - Presents `[1] Interactive Mode`, `[2] Raw CLI Mode` (registers temporary `global:initscope` and `global:initscope-unload` functions and returns immediately to the real PowerShell prompt with conflict detection and zero `PATH`/`$PROFILE`/execution-policy edits), and `[3] Exit`.
  - **Ctrl+C behavior:** Interactive Mode cancels the active prompt/scan and exits cleanly back to PowerShell. Raw CLI Mode interrupts only the running InitScope command and leaves the idle PowerShell session open. Closing PowerShell removes the session-scoped functions automatically.
  - See [launcher/README.md](launcher/README.md) for full launcher details and mode semantics.
- **Planned one-line launch format (Phase 16 release):**

  ```powershell
  irm https://<official-initscope-release-source>/launcher.ps1 | iex
  ```

  No official release URL or production signing key is published yet (`$TrustedReleaseKeys = @{}` fails closed until the owner pins the official production public key; see [packaging/RELEASE_INTEGRITY.md](packaging/RELEASE_INTEGRITY.md)).

- **Trust boundary & manual alternative:** `irm <official-launcher-url> | iex` executes the PowerShell script **before** it can verify itself. The signed release manifest authenticates the downloaded portable application artifact — it does **not** authenticate the already-executed bootstrapper script. Users who prefer to review first may manually download `launcher.ps1` from the official HTTPS repository source, inspect its contents, and run it locally in accordance with their organization's existing PowerShell policy. Never disable or bypass enterprise execution policies.
- **Tested Windows & PowerShell versions:**
  - Microsoft Windows 11 Home Single Language (`10.0.26300` Build `26300`, `win32/x64`), **Windows PowerShell `5.1.26100.10248`** and **PowerShell `7.7.1`**.
  - **Clean-environment evidence & limitation:** `tests/packaging/clean-env.test.ts` executes the portable artifact with `PATH` stripped to `%SystemRoot%\System32;%SystemRoot%` only and asserts both `where.exe node` and `where.exe npm` fail while InitScope runs end-to-end (including `initscope.cmd` from a spaced Unicode path). Because this runs on a host/CI runner rather than a virgin OS VM with no Node.js binary anywhere on disk, full clean-VM alpha acceptance remains part of Phase 16.
  - **ConPTY Ctrl+C verification & remaining limitations:** `tests/launcher/launcher.test.ts` + `tests/helpers/conpty-ctrlc.ps1` verify real Win32 ConPTY Ctrl+C (`0x03`) interruption of active `initscope --interactive` (exit `130`), cooked-mode child interruption, idle-prompt Ctrl+C preservation, and subsequent `initscope --version` execution on both Windows PowerShell `5.1` and PowerShell `7.x` (see [launcher/README.md](launcher/README.md#manual-ctrlc-verification-procedure) for the manual verification steps). Live public GitHub scans over the internet and virgin clean-VM acceptance remain part of Phase 16.

## Public GitHub Repository Scanning & Report Provenance (Phase 14)

Implemented under `src/sources/` with **zero new runtime dependencies** (built-in Node.js `fetch` with manual redirect enforcement and streaming `node:zlib` + POSIX USTAR/PAX tar validation/extraction). Both Raw CLI and Interactive Mode share the same acquisition and scanning pipeline (`acquireGitHubScanSource` → `runRepositoryScan` → `saveHistoryRecord` → `cleanup`).

- **Public `github.com` scope only:** Supports `https://github.com/owner/repository`, `https://github.com/owner/repository.git`, and `owner/repository`. Private repositories, GitHub Enterprise hosts, GitLab, Bitbucket, SSH/HTTP/file URLs, embedded credentials, custom ports, query/fragment strings, pull-request/issue/release/subpath URLs, and arbitrary archive URLs are rejected with actionable errors.
- **Immutable commit resolution:** Optional `--ref <branch|tag|commit>` (defaults to the repository's default branch) is resolved via the unauthenticated public GitHub REST API to a 40-character commit SHA **before** downloading. The `.tar.gz` archive is fetched strictly for that immutable SHA. `source.requestedRef` always records the exact reference requested; `project.branch` is populated only when verified as the default branch so tags and abbreviated commit SHAs are never mislabeled as branches.
- **Network & rate limits:** Public GitHub scans require HTTPS access only to allowlisted hosts (`api.github.com` for API calls; `api.github.com` and `codeload.github.com` for archive downloads and redirects, max 3 hops). No GitHub token or GitHub CLI is required or sent. Unauthenticated GitHub API rate limits return `GITHUB_RATE_LIMITED` (exit `2`) with the reset timestamp when provided. Local scanning remains completely offline.
- **Archive safety & resource limits:** All archives are inspected end-to-end **before** extraction and extracted with defense-in-depth checks into a fresh random temporary directory outside the target repository, history directory, and InitScope installation directory:
  - Compressed download limit: `50 MiB` (checked via `Content-Length` and actual streamed bytes)
  - Decompressed stream limit: `256 MiB` (defeats gzip bombs)
  - Expanded regular-file limit: `200 MiB`
  - Individual file limit: `10 MiB`
  - Maximum entries: `20,000`
  - Maximum relative path length / depth: `240` chars / `40` levels (on Windows without `LongPathsEnabled`, full extraction paths `>= 260` characters fail safely with `WORKSPACE_ERROR`)
  - Rejects path traversal (`../`), absolute/drive/UNC/backslash paths, control characters, Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `CONIN$`, `CONOUT$`, `COM0`–`COM9`, `LPT0`–`LPT9`), symlinks, hardlinks, FIFOs/devices/unsupported types, duplicate paths (including repeated root directory), Windows case collisions (files and directories), nested/mixed extended headers, multiple top-level directories, root-level files, invalid checksums, truncated archives, and trailing garbage. Only a single leading `comment`-only global PAX header (`<= 1 KiB`, as emitted by GitHub/`git archive`) is accepted; global PAX overrides (`path`, `size`, `linkpath`, etc.), malformed, empty, duplicate, or mid-archive global PAX headers are rejected.
  - Never executes `git clone`, Git commands, package managers, shells, or repository scripts.
- **Temporary workspace cleanup:** Cleaned up in a `finally` lifecycle on success, download/extraction failure, scanner error, and Ctrl+C cancellation. Cleanup failures emit a concise warning without exposing sensitive absolute temporary paths.
- **Report provenance & schema `1.1`:** Newly generated reports emit `schemaVersion: "1.1"` with a required `source` object (`{ "kind": "local" }` or `{ "kind": "github", "repository": "owner/repo", "repositoryUrl": "https://github.com/owner/repo", "requestedRef": "<ref>", "resolvedCommit": "<40-char-sha>" }`). Existing `schemaVersion: "1.0"` reports and history records (without `source`) remain valid and readable without rewriting. Local history stores stable GitHub repository identity instead of temporary extraction paths.
- **Raw CLI examples:**

  ```powershell
  initscope scan --repo https://github.com/owner/project
  initscope scan --repo owner/project --ref main
  initscope scan --repo owner/project --ref v1.0.0 --format json
  initscope scan --repo owner/project --fail-on warning --no-history
  ```

  Combining a positional local `[path]` with `--repo`, or passing `--ref` without `--repo`, is rejected with `INVALID_ARGUMENT` (exit `2`).

- **Interactive Mode:** Selecting `[2] Scan a GitHub Repository` prompts for repository URL or `owner/repository` and optional reference (Enter uses the default branch), shows real acquisition and scan stages, supports Ctrl+C cancellation with cleanup, displays provenance on results and history screens, and allows JSON export.
- **Optional live-repository smoke test:** Automated CI uses deterministic mocked GitHub responses and never depends on live GitHub availability. To manually smoke-test against a real public repository: `node .\dist\cli\bin.js scan --repo octocat/Hello-World --format json`.

## Interactive CLI and Unified Command Experience (Phase 13)

Implemented under `src/cli/interactive/` on top of the existing scanner, configuration, reporting, and history APIs (zero new dependencies; zero scanner rules duplicated in UI modules):

- **Entry behavior:**
  - `initscope` with no arguments launches **Interactive Mode** when attached to an interactive terminal (TTY).
  - `initscope --interactive` explicitly launches Interactive Mode (reserved entry flag for the future Phase 15 PowerShell bootstrapper).
  - Running with no arguments in a non-TTY environment does **not** hang: it prints help plus guidance and exits `0`.
  - Running `--interactive` in a non-TTY environment does **not** hang: it reports `Error [INTERACTIVE_NOT_AVAILABLE]` and exits `2`.
  - Combining `--interactive` with commands or other options (except `--help`/`--version`) fails with `INVALID_ARGUMENT` (exit `2`).
  - All existing direct Commander.js commands (`scan`, `history`, `config init`, `profiles list`), flags, JSON stdout cleanliness, and exit codes remain unchanged.
- **Main menu:** `[1] Scan a Local Project`, `[2] Scan a GitHub Repository` (wired in Phase 14 to public GitHub repository acquisition), `[3] Scan History`, `[4] Help and Settings`, and `[5] Exit`.
- **Guided local scanning:** Offers the current working directory on Enter, strips matching outer quotes from pasted Windows paths, validates paths using `validateTargetDirectory`, lets users adjust profile (`auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic` — never `containerized`), config mode (auto / explicit / `--no-config`, without creating config files), failure threshold (`error` / `warning`), and history saving.
- **Real scan progress & cancellation:** Emits optional `ScanProgressEvent` transitions from `runRepositoryScan` across all 6 actual pipeline stages (`discover`, `fingerprint`, `parse`, `environment`, `cross_validation`, `report`, marking disabled checks `(skipped)`). Progress output is never emitted during Raw CLI JSON mode.
- **Results, finding detail, export, and history:** Renders `report.summary` verbatim from the canonical `ScanReport`, groups findings by status with drill-down detail views (`ruleId`, `title`, `category`, `status`, `severity`, `file:line`, `confidence`, `message`, `evidence`, `recommendation`), exports canonical JSON via `exportJsonReportApplication` (preserving overwrite protection), and browses saved local history entries using `listHistoryEntries`.
- **Ctrl+C behavior:**
  - **Interactive Mode:** Ctrl+C cancels the active prompt or cooperatively aborts an active scan (`AbortSignal`), skips saving incomplete scan history, restores terminal state (raw mode, listeners, stdin pause), and exits with code `130`.
  - **Raw CLI Mode (future Phase 15 PowerShell session):** No permanent global `SIGINT` handlers are installed by the Interactive CLI. In the planned temporary PowerShell `initscope` function, Ctrl+C interrupts only the active command and leaves an idle PowerShell session open.

## Supported Platform, Ecosystems, and Alpha Packaging (Phase 12)

- **Supported operating system:** **Windows** only for the initial alpha candidate (`windows-latest` CI matrix). Linux and macOS are **not yet supported** (Linux compatibility is deferred to Phase 20 under Roadmap v2.0).
- **Supported Node.js runtimes:** `24.x` and `26.x` (`"engines": { "node": "^24.0.0 || ^26.0.0" }`); Node.js `26` is the primary development runtime.
- **Alpha release-candidate status (not published):** `package.json` intentionally retains `"private": true`, provisional `"name": "initscope"`, and `"version": "0.0.0"` until the project owner explicitly approves the package name, publishing owner, and version. Do **not** assume `npm install -g initscope` is available from the public npm registry.
- **Runtime package contents (`files` allowlist):** Only `dist/**/*.js`, `dist/**/*.d.ts`, `schemas/report.schema.json`, `schemas/config.schema.json`, plus npm-standard `package.json`, `README.md`, and `LICENSE`. Tests, `src/`, fixtures, source maps, `.github/`, `docs/`, `examples/`, and dev configs are excluded. `prepack` runs `npm run build` automatically.
- **Safety & offline guarantees:**
  - Scanning is **static and read-only** and never modifies the scanned repository.
  - InitScope **never executes** target-repository scripts, package managers, build tools, wrappers, or Docker commands.
  - **No network access is required for scanning** after installation (dependency installation may require registry access).
- **Supported ecosystems & key file patterns:**
  - **Node.js / JS / TS:** `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `.nvmrc`, `.node-version`, `.env.example`/`.sample`/`.template`, JS/TS source env references (`process.env.*`).
  - **PHP:** `composer.json`, `composer.lock`, `.php-version`, PHP source env references (`getenv`, `$_ENV`, `$_SERVER`).
  - **Java:** `pom.xml`, `build.gradle`, `build.gradle.kts`, Maven/Gradle wrapper scripts and `.properties`, Java source env references (`System.getenv`).
  - **Documentation:** `README`/`CONTRIBUTING` (extensionless, `.md`, `.markdown`) for command, file-reference, and runtime-version checks.
  - **Docker (presence-only):** `Dockerfile` / Compose files are detected as fingerprint signals only; relationship validation is deferred under FR-009.

## Local Scan History (Phase 11)

Exported from `src/core/history` and re-exported from `src/index.ts` (independent of Commander.js; zero new dependencies added):

- **Automatic recording:** Every completed CLI scan (`initscope scan [path]`) automatically persists its validated canonical `ScanReport` — both exit code `0` and exit code `1` (threshold exceeded), and even if an optional `--output` file export subsequently fails. Pre-report failures (invalid arguments, path, config, discovery, evaluator, or report validation errors) are not recorded.
- **Per-scan opt-out (`--no-history`):** `initscope scan [path] --no-history` skips history persistence for that scan without creating the history directory or affecting viewing previously saved history, report generation, or exit codes.
- **Listing history (`initscope history [--limit <count>]`):** Lists saved scans newest-first by report timestamp (with deterministic ordinal ID tie-breaking). `--limit` defaults to `20` and accepts integers `1` through `100` (invalid values exit `2`). Never triggers a repository scan.
- **Storage location (never inside the scanned repository):**
  - Windows: `%LOCALAPPDATA%\InitScope\history\v1` (fallbacks: `%APPDATA%\InitScope\history\v1`, then `<homeDir>\AppData\Local\InitScope\history\v1`).
  - Non-Windows: absolute `$XDG_STATE_HOME/initscope/history/v1` (fallback: `~/.local/state/initscope/history/v1`).
  - If the resolved history directory would fall inside the canonical target repository root, persistence is skipped with a warning on stderr without writing into the repository.
- **Plaintext storage format & permissions:** Each scan is saved as an immutable plaintext JSON file (`<YYYYMMDDTHHMMSSmmmZ>_<uuid>.json`) produced by `serializeScanReport()` with exclusive creation (`O_CREAT | O_EXCL | O_WRONLY`, mode `0o600` file and `0o700` directory where supported). Reports are **not encrypted**. The canonical `ScanReport` schema is unchanged (history IDs live in filenames only).
- **Privacy:** Stored history contains only the existing canonical report fields (safe project name, optional Git branch/commit, profiles, timestamp, summary, and repository-relative findings). Absolute repository/config paths, source contents, and actual `.env` values are never stored or displayed.
- **Failure, empty, and corrupt-record behavior:**
  - Missing history directory displays a friendly empty message and exits `0`.
  - Corrupted, malformed JSON, schema-invalid, symlinked, or oversized records are skipped safely while valid entries remain visible, with a concise count warning on stderr (no raw JSON or absolute paths).
  - Inaccessible history storage exits `2` with `HISTORY_READ_FAILED`.
  - A failed history write during `initscope scan` emits a concise warning to stderr, **never** writes into JSON stdout, and preserves the completed scan's exit code (`0` or `1`).
- **Retention & deferred features:** Old history records are **not** automatically deleted or pruned in this phase. History comparison (`FR-014`), deletion/clear/purge commands, storage-directory CLI/config overrides, and database-backed storage are deferred.

## Scanning, Reporting, and Exit Codes (Phase 10)

Exported from `src/core/scanner`, `src/core/reports`, `src/git`, and re-exported from `src/index.ts` (zero new dependencies added):

- **`initscope scan [path]`** runs the full read-only pipeline (`loadRepositoryConfig` → `discoverRepository` → `fingerprintRepository` → `selectProfiles` → `parseRepositoryMetadata` → enabled Phase 6/7/8 checks → single validated canonical `ScanReport` with `RULE_SET_VERSION = "0.1.0"`).
- **Single-source rendering:** Both terminal output (`renderTerminalReport`) and canonical JSON (`serializeScanReport`) render from the **same** validated `ScanReport` object without recalculating summary counters or re-evaluating rules.
- **Terminal output (default):** Displays project/profile/version/timestamp metadata, summary counters, and grouped findings (`Errors`, `Warnings`, `Informational`, `Not Checked`, `Passed`, `Not Applicable`) wrapped cleanly for narrow widths (`>= 40` columns). ANSI colors are enabled only when stdout is an interactive TTY, `NO_COLOR` is unset/empty, and `TERM !== "dumb"`. Never prints absolute local repository paths.
- **JSON output (`--format json`):** Emits only canonical JSON to stdout (no banners or progress text). No ANSI sequences are ever included in JSON.
- **JSON file export (`--format json --output <path>`):** Resolves relative output paths against the CLI current working directory, writes exclusively (`O_CREAT | O_EXCL | O_WRONLY`, mode `0o600`), refuses to overwrite existing files (`OUTPUT_ALREADY_EXISTS`, exit `2`), makes a best-effort attempt to remove partial files on write failure (preserving the original write error and explicitly warning if cleanup fails so a partial file may remain), and emits no JSON to stdout when exporting to a file. Requires `--format json`.
- **Read-only Git metadata (`src/git`):** Best-effort optional `branch` and `commit` read directly from `.git/` using bounded read-only file access (loose refs + `packed-refs`, zero subprocess/shell execution). Symlinked `.git` entries and `.git` `gitdir:` pointer files (such as external Git worktrees or submodules) are intentionally skipped and never followed outside the repository root, leaving `branch` and `commit` omitted.
- **Status-based failure threshold:** Uses the resolved `failurePolicy.failOn` (`CLI --fail-on > explicit --config > auto initscope.config.json > default "error"`). Evaluates finding **`status`**, never `severity` alone (`pass` with `severity: "error"` and `not_checked` with `severity: "warning"` never fail a scan).

## Repository Configuration (Phase 9)

Exported from `src/config` and re-exported from `src/index.ts` (independent of Commander.js; zero new dependencies added):

- **Target-repository vs. dev configuration:** `initscope.config.json` is an **optional** policy file owned by the scanned repository. It is separate from InitScope's own development configs (`package.json`, `tsconfig.json`, ESLint, Prettier, Vitest).
- **Schema & example:** [schemas/config.schema.json](schemas/config.schema.json) (JSON Schema Draft 2020-12, `version: 1`), [schemas/CONFIG_CONTRACT.md](schemas/CONFIG_CONTRACT.md), and [examples/initscope.config.example.json](examples/initscope.config.example.json).
- **Discovery & flags:**
  - **Automatic discovery:** inspects only root-level `initscope.config.json` (case-insensitive on Windows). Missing files fall back to built-in defaults without error; duplicate case variants fail with `AMBIGUOUS_CONFIG`.
  - **`--config <path>`:** resolves an explicit path relative to the canonical target repository root. Must stay strictly inside the target root, cannot be a symlink or sensitive file, and must exist (`CONFIG_NOT_FOUND`).
  - **`--no-config`:** skips automatic configuration discovery completely. Mutually exclusive with `--config`.
- **Precedence (highest to lowest):** `CLI overrides > explicit config (--config) > auto-discovered root config > built-in defaults`. `ResolvedRepositoryConfig.origin` records the source of every configurable field.
- **Supported properties & defaults:**
  - `version` (required integer, must be `1`)
  - `profile` (default `'auto'`; `auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic`; `containerized` rejected as deferred under FR-009)
  - `scan.exclude` (default `[]`; additive repository-relative patterns; max 200 entries; rejects `!` negations, `#` comments, `..`, `.`, `./`, bare `/`, drive/UNC prefixes, newlines, and NUL; a single leading `/` anchors matching to the repository root per gitignore semantics, never an OS path; built-in exclusions always run first)
  - `scan.limits` (`maxFiles`: `10000` [`1..100000`], `maxFileSizeBytes`: `1048576` [`1..10485760`], `maxDepth`: `25` [`0..100`], `maxDurationMs`: `30000` [`1..300000`]). **Per-analyzer cap note:** `scan.limits.maxFileSizeBytes` applies directly to Phase 3 discovery, while Phase 6 environment and Phase 7 documentation integration keep their built-in `512 KiB` (`524,288` B) ceiling (`min(512 KiB, configured)` — smaller values tighten them, larger values do not weaken them). Phase 5 parsers retain their own `512 KiB` default unless overridden directly. Explicit `overrides` passed to `build*OptionsFromConfig` take precedence.
  - `checks` (`environmentConsistency`, `documentationConsistency`, `configurationCrossValidation`, all default `true`; Docker check keys rejected as deferred under FR-009)
  - `environment.required` (default `[]`; variable names only matching `^[A-Za-z_][A-Za-z0-9_]*$`; `KEY=value` rejected)
  - `failurePolicy.failOn` (default `'error'`; `'error'` or `'warning'`)
- **Starter template (`initscope config init [path]`):** writes a safe, schema-valid starter `initscope.config.json` atomically (`O_CREAT | O_EXCL`) and refuses to overwrite an existing file (`CONFIG_ALREADY_EXISTS`, exit `2`).
- **Integration helpers:** `buildDiscoveryOptionsFromConfig`, `buildProfileSelectionOptionsFromConfig`, `buildEnvironmentOptionsFromConfig`, `buildConfigurationCrossValidationOptionsFromConfig`, and `getEnabledAnalysisChecks` wire config into Phases 3–8 without duplicating evaluators.
- **Safety & errors:** uses Phase 3 `readBoundedUtf8File` (default max 64 KiB, hard cap 1 MiB), rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`), rejects unknown properties and unsupported versions rather than silently ignoring them, and never echoes raw config file contents or absolute local paths in errors or `configFile`.
- **Limitations:** Docker/Compose config toggles (`FR-009`) and HTML report options (`FR-012`) are deferred. (At the time of Phase 9, `initscope scan [path]` did not yet run the full scan pipeline; Phase 10 wired full scanning and reporting.)

## Configuration Cross-Validation (Phase 8)

Exported from `src/core/configuration` and re-exported from `src/index.ts` (independent of Commander.js and CLI presentation; zero new dependencies added):

- **`evaluateConfigurationCrossValidation(discovery, metadata, options?)`** — Connects related declarations across files using Phase 3 `DiscoveryResult`, Phase 5 `RepositoryMetadataResult`, Phase 6 `evaluateEnvironmentConsistency`, and Phase 7 `evaluateDocumentationConsistency` (or caller-supplied precomputed `documentationResult` / `environmentResult` to avoid re-reading files). Never executes target commands, opens `.env` secrets, accesses the network, or performs direct filesystem reads.
- **Runtime version consistency (`RNT001`–`RNT003`):** Uses bounded interval-based constraint parsing (`parseNodeConstraint`, `parsePhpConstraint`, `parseJavaConstraint`, `rangesIntersect`) so compatible ranges never trigger false warnings merely because text differs:
  - **Node.js (`RNT001`):** compares `package.json` `engines.node`, `.nvmrc`, `.node-version`, and recognizable Markdown runtime mentions (aliases such as `lts/*` and unsupported syntax emit `not_checked`).
  - **PHP (`RNT002`):** compares `composer.json` `require.php`, `config.platform.php`, `.php-version`, and recognizable docs using Composer tilde/caret semantics (`~8.1` allows `8.x`, `~8.1.2` locks minor). `config.platform.php` is treated as a simulated Composer platform version: violating `require.php` warns, while differing from `.php-version` without violating `require.php` reports `not_checked`.
  - **Java (`RNT003`):** compares Maven/Gradle declarations and documented versions respecting semantic roles (`release`, `source`, `target`, `java.version` property, and JDK `toolchain`). A newer JDK toolchain building an older target/release is valid. Generic or runtime documentation mentions (e.g. `Requires Java 21 or newer`) that differ from a declared JDK toolchain or allow versions newer than bytecode target/source/release report `not_checked` rather than a definite warning; explicit build/compiler JDK mentions (e.g. `Build with JDK 21`) compare directly against declared toolchains, and strictly incompatible bytecode requirements (e.g. `Requires Java 17` vs `release 21`) emit a warning. `pluginManagement` and unresolved expressions also emit `not_checked`.
- **Package-manager consistency (`CFG001`, `CFG002`):** compares `npm`, `pnpm`, and `yarn` across `package.json` `packageManager`, lockfiles (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`), and documented install commands. Respects root-workspace layouts (nested packages without local lockfiles under a single root lockfile do not warn); distinguishes absent root evidence from conflicting or unsupported root evidence (propagating `not_checked` with `AMBIGUOUS_PROJECT_SCOPE` to dependent nested workspace checks). Absent evidence and unsupported managers (such as Bun) emit `not_checked` rather than warnings.
- **Build configuration consistency (`CFG003`) & Phase 6/7 reuse:** flags dual Maven + Gradle build files in the same directory and inconsistent wrapper script/properties pairs (downgrading missing properties/scripts to `not_checked` when discovery is incomplete, `UNREADABLE_DIRECTORY` affects the path, or metadata is truncated). Reuses Phase 7 `DOC001`–`DOC005` and Phase 6 `ENV001`–`ENV003` findings directly without duplication.
- **Consolidated, schema-valid output:** multiple conflicting declarations within a project scope consolidate into a single finding naming every contributing file and normalized value, bounded by `DEFAULT_CONFIGURATION_LIMITS` (`maxFindings: 500`, `maxDiagnostics: 500`, `maxDeclarationsPerProject: 100`).
- **Deferred:** Dockerfile and Docker Compose relationship checks (**FR-009**, `DKR` rules) remain explicitly deferred and are not implemented in Phase 8.

### Configuration Cross-Validation Rule IDs (`CONFIGURATION_RULES`)

| Rule ID  | Category        | Status                    | Severity           | Support Level | Meaning                                                                                                                                |
| -------- | --------------- | ------------------------- | ------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `RNT001` | `runtime`       | `warning` / `not_checked` | `warning` / `info` | `stable`      | Node.js runtime declarations conflict across `engines.node`, `.nvmrc`, `.node-version`, and docs (`not_checked` for aliases/ambiguous) |
| `RNT002` | `runtime`       | `warning` / `not_checked` | `warning` / `info` | `stable`      | PHP declarations conflict across `require.php`, `config.platform.php`, `.php-version`, and docs (`platform.php` semantics honored)     |
| `RNT003` | `runtime`       | `warning` / `not_checked` | `warning` / `info` | `stable`      | Java declarations conflict respecting semantic roles (`release`, `source`, `target`, `toolchain`, `pluginManagement`, and docs)        |
| `CFG001` | `configuration` | `warning` / `not_checked` | `warning` / `info` | `stable`      | Node.js `packageManager` and lockfiles conflict within the same project scope (workspace layouts respected; Bun `not_checked`)         |
| `CFG002` | `configuration` | `warning` / `not_checked` | `warning` / `info` | `stable`      | Documented install command conflicts with project package-manager evidence (`not_checked` when missing, unsupported, or ambiguous)     |
| `CFG003` | `configuration` | `warning` / `not_checked` | `warning` / `info` | `stable`      | Dual Maven + Gradle build files in the same directory or inconsistent wrapper script/properties configuration                          |

### Phase 8 Limitations

- Prerelease tags, Node aliases (`lts/*`, `node`), Composer `!=` / stability flags (`@dev`, `dev-*`), dynamic Gradle/Maven expressions, and Bun lockfiles are reported conservatively as `not_checked`.
- Runtime mention extraction in Markdown is intentionally conservative (requires recognizable `Node.js`, `PHP`, or `Java`/`JDK`/`OpenJDK` version phrases outside code fences and URLs).
- Does not verify locally installed tool versions, run target build commands, or inspect Dockerfile/Compose relationships (FR-009).

## Documentation Consistency (Phase 7)

Exported from `src/core/documentation` and re-exported from `src/index.ts` (independent of Commander.js and CLI presentation; zero new dependencies added):

- **`evaluateDocumentationConsistency(discovery, metadata, options?)`** — Compares recognizable setup, build, and test commands and recognizable setup/configuration file references in supported Markdown documents against Phase 5 normalized metadata and the Phase 3 `DiscoveryResult` inventory.
- **Supported documentation files:** Strictly `README`, `README.md`, `README.markdown`, `CONTRIBUTING`, `CONTRIBUTING.md`, and `CONTRIBUTING.markdown` (case-insensitive). Every content read passes strictly through Phase 3 `readRepositoryTextFile`. Raw Markdown bodies and full command lines are **never** retained in output metadata, diagnostics, or findings.
- **Non-execution guarantee:** Documented commands extracted from `README` or `CONTRIBUTING` are **never executed**. InitScope never invokes target `npm`, `pnpm`, `yarn`, `composer`, `mvn`, `mvnw`, `gradle`, `gradlew`, or shell commands.
- **Supported command families** (extracted conservatively from shell-oriented fenced code blocks, unlabeled fences with unambiguous supported commands, and standalone inline code spans; non-shell code fences such as `ts`, `js`, `json`, `php`, `java`, `yaml`, and `dockerfile` are skipped):
  - **Node.js (`npm`, `pnpm`, `yarn`):** `npm run <script>`, `npm run-script <script>`, `npm test` / `npm t`, `pnpm run <script>`, `pnpm run-script <script>`, `pnpm test` / `pnpm t`, `pnpm <script>` (excluding built-ins), `yarn run <script>`, `yarn <script>` (excluding built-ins). Uses `NodeProjectMetadata.scriptNames` plus lockfile/`packageManager` corroboration; missing or conflicting package-manager evidence emits `DOC005` (`not_checked`) instead of assuming global availability or implementing Phase 8 cross-validation.
  - **Composer:** `composer run-script <script>`, `composer run <script>`, and `composer <custom-script>` (also `composer.phar` / `php composer.phar`). Built-in Composer commands (`install`, `update`, `require`, `dump-autoload`, `validate`, `audit`, etc.) are excluded and never falsely reported as missing custom scripts.
  - **Maven & Gradle:** Global `mvn` / `gradle` and explicit wrappers (`./mvnw`, `mvnw`, `.\mvnw.cmd`, `./gradlew`, `gradlew`, `.\gradlew.bat`). Distinguishes explicit wrapper scripts from global executables: wrapper commands verify both the build file and the matching wrapper script in scope; global commands verify build file presence without claiming global tool installation or build success.
- **Setup & configuration file references:** Checks relative Markdown links (ignoring images, external URI schemes, `#anchors`, absolute paths, and actual `.env` files) and allowlisted inline setup/config filenames (`.env.example`, `.env.sample`, `.env.template`, `package.json`, `composer.json`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `tsconfig.json`, `.nvmrc`, `CONTRIBUTING.md`, etc.) resolved relative to the document directory against `discovery.files` **only** — referenced files are never opened. Traversal escaping the repository root records `INVALID_FILE_REFERENCE`. Symlinks, excluded directories, and incomplete discovery (`!discovery.complete` or `UNREADABLE_DIRECTORY`) report `not_checked` rather than definite missing-file warnings.
- **Project / monorepo association:** Nested documentation matches its owning project directory without bleeding across sibling subprojects. Root documentation with a root manifest uses the root project; root documentation in a multi-project repository without a root manifest emits `DOC005` (`not_checked`) instead of guessing a child project.

### Documentation Rule IDs (`DOCUMENTATION_RULES`)

| Rule ID  | Category        | Status                    | Severity  | Support Level | Meaning                                                                                                                                              |
| -------- | --------------- | ------------------------- | --------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DOC001` | `documentation` | `warning`                 | `warning` | `stable`      | Recognizable Node.js (`npm`, `pnpm`, `yarn`) script command is missing from the associated `package.json` scripts declaration.                       |
| `DOC002` | `documentation` | `warning`                 | `warning` | `stable`      | Recognizable custom Composer script command is missing from the associated `composer.json` scripts declaration (built-in commands excluded).         |
| `DOC003` | `documentation` | `warning`                 | `warning` | `stable`      | Recognizable Maven or Gradle build entry point (`pom.xml`, `build.gradle`, `build.gradle.kts`) or explicitly referenced wrapper is missing.          |
| `DOC004` | `documentation` | `warning` / `not_checked` | `warning` | `stable`      | Recognizable setup or configuration file reference is missing from inventory (`not_checked` for symlinks, excluded dirs, or incomplete discovery).   |
| `DOC005` | `documentation` | `not_checked`             | `info`    | `heuristic`   | Recognizable command or doc entry cannot be checked reliably (unsupported syntax, workspace flag, PM conflict, ambiguous scope, or incomplete read). |

### Documentation Resource Limits (`DEFAULT_DOCUMENTATION_LIMITS`)

| Limit                          | Default             | Rationale                                                         |
| ------------------------------ | ------------------- | ----------------------------------------------------------------- |
| `maxDocuments`                 | `25`                | Caps supported README/CONTRIBUTING files read in one pass         |
| `maxFileSizeBytes`             | `524,288` (512 KiB) | Per-file cap forwarded to `readRepositoryTextFile`                |
| `maxAggregateBytes`            | `4,194,304` (4 MiB) | Bounds total Markdown bytes read in one pass                      |
| `maxCommandsPerDocument`       | `100`               | Caps recognizable commands extracted per Markdown document        |
| `maxTotalCommands`             | `500`               | Caps total commands extracted across all documents                |
| `maxFileReferencesPerDocument` | `100`               | Caps setup/config file references extracted per Markdown document |
| `maxTotalFileReferences`       | `500`               | Caps total file references extracted across all documents         |
| `maxFindings`                  | `500`               | Bounds emitted findings (`stats.findingsSuppressed` tracked)      |
| `maxDiagnostics`               | `500`               | Bounds diagnostic records (`stats.diagnosticsSuppressed` tracked) |

### Phase 7 Limitations and Unsupported Syntax

- Only recognizable command patterns are inspected; arbitrary prose, deployment commands (`docker`, `kubectl`, `terraform`), shell chaining (`&&`, `||`, `;`, `|`), command substitutions, environment/variable expansion (`$VAR`, `%VAR%`), placeholders (`<name>`), and workspace/custom path flags (`-w`, `--filter`, `-d`, `-f`, `-p`) are skipped or reported conservatively as `DOC005` (`not_checked`).
- Commands inside unclosed fenced code blocks emit `UNCLOSED_CODE_FENCE` and `DOC005` (`not_checked`) rather than definite warnings.
- Phase 7 does not prove that a documented command succeeds at runtime, nor does it implement Phase 8 cross-file configuration validation.

## Environment Consistency (Phase 6)

Exported from `src/core/environment` and re-exported from `src/index.ts` (independent of Commander.js and CLI presentation; zero new dependencies added):

- **`evaluateEnvironmentConsistency(discovery, options?)`** — Compares statically recognized environment-variable references and explicitly supplied `requiredVariables` (future Phase 9 config seam) against safe example environment files (`.env.example`, `.env.sample`, `.env.template`). Every content read goes strictly through Phase 3 `readRepositoryTextFile`.
- **Supported source syntax** (bounded, iterative lexical scanners ignoring comments, unrelated strings, regex literals, template text, PHP heredocs/HTML outside `<?php`/`<?=`, and Java text blocks; no source snippets or dynamic expressions retained):
  - **JavaScript / TypeScript** (`.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`): `process.env.NAME`, `process.env["NAME"]`, `process.env['NAME']` (plus optional chaining).
  - **PHP** (`.php`): `getenv('NAME')`, `getenv("NAME")`, `$_ENV['NAME']`, `$_ENV["NAME"]`, `$_SERVER['NAME']`, `$_SERVER["NAME"]`.
  - **Java** (`.java`): `System.getenv("NAME")` and `java.lang.System.getenv("NAME")`.
- **Dynamic / whole-map access (never guessed):** `process.env[expr]`, ``process.env[`...${x}`]``, `getenv($var)`, `getenv()`, `$_ENV[$var]`, `$_SERVER[$var]`, `System.getenv(expr)`, and `System.getenv()` emit aggregated `ENV003` (`not_checked`) observations across all scanned source files — including unscoped shared files outside detected project directories.
- **Example environment parser (`parseExampleEnvFile`):** Accepts **only** `.env.example`, `.env.sample`, and `.env.template` (case-insensitively). Supports blank lines, `#` comments, `KEY=value`, optional `export` prefix, quoted/unquoted/multiline values, and values containing `=`. **Extracts variable names only** — assignment values are discarded immediately and never stored in metadata, findings, diagnostics, or logs.
- **Secret-safety guarantee:** InitScope **never** opens, inspects, or reads actual `.env`, `.env.local`, `.env.production`, or other secret-bearing files. They are excluded from candidate lists before calling `readRepositoryTextFile` (in addition to Phase 3's `isSensitiveFilePath` guard).
- **Project / subproject association:** Scopes are derived from Phase 5 `metadata` (when supplied) or manifest directories (`package.json`, `composer.json`, `pom.xml`, `build.gradle`, `build.gradle.kts`). Sibling subprojects are strictly isolated — an example file inside one subproject never satisfies another subproject. Ambiguous root-level example files when only subprojects exist emit `AMBIGUOUS_PROJECT_ASSOCIATION` and mark missing local coverage as `not_checked`. When repository discovery is incomplete and no applicable example file was discovered (or an applicable example file failed to read/was truncated), `ENV001` emits `not_checked` (`confidence: 'low'`) instead of a definite `warning`.

### Environment Rule IDs (`ENVIRONMENT_RULES`)

| Rule ID  | Category      | Status                    | Severity  | Support Level | Meaning                                                                                                                                   |
| -------- | ------------- | ------------------------- | --------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ENV001` | `environment` | `warning` / `not_checked` | `warning` | `stable`      | Referenced or explicitly required variable absent from applicable example file (`not_checked` if ambiguous or discovery/reads incomplete) |
| `ENV002` | `environment` | `info`                    | `info`    | `heuristic`   | Documented variable appears unused in supported static patterns (suppressed if discovery/source scan incomplete)                          |
| `ENV003` | `environment` | `not_checked`             | `info`    | `stable`      | Dynamic or whole-map environment access cannot be verified statically (aggregated per file and pattern, including unscoped files)         |

### Environment Resource Limits (`DEFAULT_ENVIRONMENT_LIMITS`)

| Limit                  | Default             | Rationale                                                         |
| ---------------------- | ------------------- | ----------------------------------------------------------------- |
| `maxSourceFiles`       | `500`               | Caps supported source files scanned in one pass                   |
| `maxExampleFiles`      | `25`                | Caps `.env.example` / `.env.sample` / `.env.template` files       |
| `maxFileSizeBytes`     | `524,288` (512 KiB) | Per-file cap forwarded to `readRepositoryTextFile`                |
| `maxAggregateBytes`    | `8,388,608` (8 MiB) | Bounds total bytes read across example and source files           |
| `maxReferences`        | `5,000`             | Caps combined static and dynamic reference observations           |
| `maxDistinctVariables` | `1,000`             | Caps distinct declared variable names tracked globally            |
| `maxFindings`          | `500`               | Bounds emitted findings (`stats.findingsSuppressed` tracked)      |
| `maxDiagnostics`       | `500`               | Bounds diagnostic records (`stats.diagnosticsSuppressed` tracked) |

Candidate files are ordered by `(depth, ordinalPath)` before applying budgets; exceeding any cap records `truncated: true`, `truncatedReasons`, and `LIMIT_REACHED` (subject to `maxDiagnostics`).

## Ecosystem Parsers and Normalized Metadata (Phase 5)

Exported from `src/parsers` and re-exported from `src/index.ts` (independent of Commander.js and CLI presentation; zero new dependencies added):

- **`parseRepositoryMetadata(discovery, fingerprint?, options?)`** — Orchestrates bounded, deterministic parsing across discovered subprojects, preserving per-project repository-relative POSIX `sourcePath` and `directory`. Every content read goes strictly through Phase 3 `readRepositoryTextFile`; lockfile contents, wrapper scripts (`mvnw`/`gradlew`), and `.env`/credential files are **never** opened or read.
- **Pure parsers (text-in, metadata-out):**
  - `parsePackageJson` / `parseNodeRuntimeFile` — extracts `name`, `version`, `description`, `type`, `private`, `engines.node`, `packageManager`, **script names only** (command strings excluded), entry-point/export/bin metadata, and `.nvmrc`/`.node-version` literals or unresolved aliases (`lts/*`, `node`, etc.). Node lockfiles (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`) are tracked from inventory only.
  - `parseComposerJson` / `parsePhpRuntimeFile` — extracts `name`, explicit `type`, `description`, `require.php` constraint verbatim, `config.platform.php`, **script names only**, PSR-4/PSR-0 autoload namespaces, `bin` presence, and `.php-version` literals. `composer.lock` is tracked from inventory only.
  - `parseSafeXml` / `parseMavenPom` — iterative (non-recursive), zero-dependency XML 1.0 parser enforcing strict well-formedness (attribute syntax/quoting/uniqueness, QName/NCName validity, closing-tag syntax, XML declaration uniqueness/placement/attributes, PI/comment/CDATA rules, XML character validity, single root, and literal `]]>` rejection) and rejecting `<!DOCTYPE`, `<!ENTITY`, and other `<!` constructs immediately (`XML_UNSAFE_CONSTRUCT`; zero external DTD/entity resolution) with depth (`64`) and element (`10,000`) bounds (exceeding XML limits emits `LIMIT_REACHED` and sets `truncated: true`). Extracts coordinates, `packaging`, `modules`, bounded `<properties>`, compiler/property Java versions (single-hop `${prop}` resolution; unresolved references marked `DYNAMIC_DECLARATION`), and `maven-compiler-plugin` / `maven-toolchains-plugin` declarations (tagging `<pluginManagement>` entries with `sourceProperty: 'pluginManagement'`).
  - `parseGradleBuild` — conservative static parser for Groovy (`build.gradle`) and Kotlin (`build.gradle.kts`) DSLs stripping nested block comments and line comments safely while preserving strings; extracts literal/backticked plugins (including `apply plugin:` and `apply(plugin = ...)`), `sourceCompatibility`, `targetCompatibility`, `options.release`, and `JavaLanguageVersion.of(...)`. Dynamic/variable expressions are preserved as unresolved (`DYNAMIC_DECLARATION`).
  - `parseWrapperProperties` — extracts Maven/Gradle wrapper `distributionUrl` (stripping any embedded credentials, query strings, and fragments) and recognizable distribution version from `.mvn/wrapper/maven-wrapper.properties` and `gradle/wrapper/gradle-wrapper.properties`. Never reads or runs `mvnw`/`gradlew`. Tracks `skipped_due_to_limit` separately from `unreadable_properties` and `missing_properties`.
  - `parseMarkdownDocument` — bounded structural reader for Markdown `README` and `CONTRIBUTING` files (extensionless, `.md`, `.markdown` only — `.txt`/`.rst` are skipped) extracting `title`, nested ATX headings (ignoring headings inside fences), fenced code-block metadata/language/line ranges, and unclosed-fence diagnostics (`UNCLOSED_CODE_FENCE`). Does **not** store raw document text or validate/execute documented commands.
- **`refineProjectClassification(fingerprint, metadata)`** — Conservatively refines Phase 4's `projectClassification` using parsed manifest declarations without mutating `fingerprint`: Node `exports`/`main`/`module`/`types` vs. `bin` (`private: true` alone stays `unknown`), PHP explicit `type: "library"` vs. `"project"`, Java Gradle `java-library` vs. app plugins and Maven `war`/`ear` (`jar` alone stays `unknown`), marking conflicts between inventory and manifest metadata as `unknown` + `ambiguous: true`.

### Parser Resource Limits (`DEFAULT_PARSER_LIMITS`)

| Limit                   | Default             | Rationale                                                        |
| ----------------------- | ------------------- | ---------------------------------------------------------------- |
| `maxMetadataFiles`      | `100`               | Caps parsed manifests, runtime files, and wrapper properties     |
| `maxAggregateBytes`     | `4,194,304` (4 MiB) | Bounds total bytes read across all metadata files in one pass    |
| `maxFileSizeBytes`      | `524,288` (512 KiB) | Per-file cap forwarded to `readRepositoryTextFile`               |
| `maxMarkdownDocuments`  | `25`                | Caps README/CONTRIBUTING documents parsed                        |
| `maxEntriesPerDocument` | `200`               | Caps script names, export keys, properties, headings, and blocks |
| `maxDiagnostics`        | `500`               | Bounds parser diagnostic records (`diagnosticsSuppressed` track) |

Candidate files are ordered by `(depth, ordinalPath)` before applying budgets; exceeding file, byte, Markdown, per-document entry, or XML complexity limits sets `truncated: true`, records `truncatedReasons`, and emits `LIMIT_REACHED` (subject to `maxDiagnostics`). Exceeding `maxDiagnostics` suppresses further diagnostic records without emitting `LIMIT_REACHED`, incrementing `stats.diagnosticsSuppressed` and recording a summary limitation.

### Phase 5 Limitations and Deferred Work

- Static, conservative parsing: unresolved Maven parent/external properties, dynamic Gradle expressions, and runtime aliases (`lts/*`) are reported as `DYNAMIC_DECLARATION` rather than guessed.
- No dependency installation, script execution, wrapper execution, or remote POM/schema fetching.
- At the time of Phase 5, later validation, configuration, reporting, and history features (Phases 8–11) had not yet been added.

## Repository Fingerprinting and Profile Selection (Phase 4)

Exported from `src/core/fingerprint` and re-exported from `src/index.ts` (purely consumes Phase 3 `DiscoveryResult`; independent of Commander.js and CLI presentation):

- **`fingerprintRepository(discovery)`** — Produces deterministic, evidence-backed `RepositoryFingerprintSignal[]`, per-ecosystem summaries (`node`, `php`, `java`), `hasContainerSignals` (presence-only), preserved `discoveryDiagnostics`, `ambiguities`, and `limitations`. Performs **no** direct filesystem reads, **no** manifest content parsing (deferred to Phase 5), and **no** `.env` inspection.
- **`selectProfiles(fingerprint, options?)`** — Selects concrete repository profiles (`node`, `php`, `java`, `full-stack`, `library`, `generic`) in either `automatic` mode (default / `requestedProfile: 'auto'`) or `explicit` mode.
- **`listProfiles()`**, **`getProfileDefinition(id)`**, **`isProfileId(value)`** — Registry for the seven approved profile IDs: `auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic` (rejects unsupported IDs including deferred `containerized`).

### Evidence Tiers and Confirmation Rules

- **Node.js:** strong (`package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`); moderate (`.nvmrc`, `.node-version`, recognized framework configs such as `next.config.*`, `nuxt.config.*`, `vite.config.*`, `angular.json`, `nest-cli.json`, `svelte.config.*`, `astro.config.*`, `gatsby-config.{js,ts}`, `remix.config.*`); weak (`tsconfig.json`, library packaging markers `.npmignore`, `api-extractor.json`, `jsr.json`/`.jsonc`, `rollup.config.{js,mjs,cjs,ts}`, `tsup.config.{js,mjs,cjs,ts}`, `unbuild.config.{js,mjs,cjs,ts}`, aggregated JS/TS source files excluding matched framework/library/generic configs).
- **PHP:** strong (`composer.json`, `composer.lock`); moderate (`.php-version`, `symfony.lock`, `wp-config-sample.php`, and `artisan` paired with a sibling `composer.json`); weak (isolated `artisan`, aggregated `.php` source files excluding `wp-config-sample.php`).
- **Java:** strong (`pom.xml`, `build.gradle`, `build.gradle.kts`); moderate (`settings.gradle`, `settings.gradle.kts`, Maven/Gradle wrapper files with path-segment boundaries); weak (aggregated `.java` source files).
- **Docker (presence-only, FR-009 deferred):** `Dockerfile`, `Dockerfile.<variant>`, `<name>.dockerfile` (excluding doc/backup extensions like `.txt`/`.md`/`.bak`), and `docker-compose.yml`/`.yaml`, `compose.yml`/`.yaml`, `docker-compose.<variant>.yml`/`.yaml`, `compose.<variant>.yml`/`.yaml` emit `container_file` signals with `ecosystem: 'docker'` and `hasContainerSignals: true`. They never confirm a primary ecosystem or activate `containerized`.
- **Generic (always weak — never confirms Node.js, PHP, or Java):**
  - Documentation (`documentation`): `README`, `README.md`, `README.markdown`, `README.txt`, `README.rst`, `CONTRIBUTING`, `CONTRIBUTING.md`, `CONTRIBUTING.markdown`, `CONTRIBUTING.txt`, `CONTRIBUTING.rst`, `CHANGELOG.md`, `LICENSE`, `LICENSE.md`, `LICENSE.txt`.
  - Generic project manifests (`manifest`): `Makefile`, `GNUmakefile`, `Justfile`, `Taskfile.yml`/`.yaml`, `CMakeLists.txt`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `Gemfile`, `initscope.config.json`.
  - Safe configuration files (`config_file`): `.gitignore`, `.gitattributes`, `.editorconfig`, `.env.example`/`.sample`/`.template`, Prettier/ESLint/Biome configs, aggregated `.github/workflows/*.{yml,yaml}`, and deployment configs (`Procfile`, `vercel.json`, `netlify.toml`, `fly.toml`, `render.yaml`, `serverless.yml`/`.yaml`, `app.yaml`). Actual `.env` files are never signaled or read.
  - Common top-level directories (`directory_structure`): one bounded signal per recognized directory (`src`, `app`, `apps`, `lib`, `packages`, `services`, `tests`, `test`, `docs`).

### Evidence Confirmation & Conflict Policy

- An ecosystem is **confirmed** when it has at least **`1` strong signal** OR at least **`2` moderate signals from distinct evidence categories** (`moderateCategoryCount >= 2`).
- Correlated moderate files in the same category do **not** confirm an ecosystem on their own:
  - `.nvmrc` + `.node-version` (2 runtime files, 1 category) → **not confirmed** (`ambiguous: true`).
  - `mvnw` + `mvnw.cmd` + `maven-wrapper.properties` (3 wrapper files, 1 category) → **not confirmed** (`ambiguous: true`).
  - `next.config.mjs` + `vite.config.ts` (2 framework markers, 1 category) → **not confirmed** (`ambiguous: true`).
  - `.nvmrc` + `vite.config.ts` (runtime + framework marker, 2 categories) → **confirmed** (`confidence: 'medium'`).
- **Same-directory conflicts:** multiple distinct Node.js lockfiles or both Maven and Gradle build files in the same directory preserve `detected: true` while setting `ambiguous: true`, capping ecosystem/selection confidence at `medium`, and recording the conflict in `ambiguities`. Separate subproject directories in a monorepo do not trigger a conflict.
- Signal IDs follow `${ecosystem}:${kind}:${value}:${source}` using normalized repository-relative POSIX paths (matched case-insensitively on filenames and directory segments used in wrapper/companion checks, while preserving original path casing).

### Library vs. Application Classification & Profile Selection

- **Project classification (`projectClassification`):** `application`, `library`, `full-stack`, or `unknown`.
  - **Multiple confirmed ecosystems:** `full-stack`; automatic selection returns `[...detected, 'full-stack']` with `primaryProfile: 'full-stack'`. Repeated manifests of the same ecosystem do not count as multiple ecosystems.
  - **Single confirmed ecosystem + library packaging marker(s) without deployable app markers:** `library` (`confidence: 'medium'`); automatic selection returns `[eco, 'library']` with `primaryProfile: 'library'`. _(Currently only Node.js defines inventory-only library packaging markers; PHP and Java cannot auto-classify as `library` prior to Phase 5 manifest parsing.)_
  - **Single confirmed ecosystem + deployable app markers** (matching ecosystem framework markers, Docker/Compose files, `index.html`, `public/index.html`, `public/index.php` for PHP, or deployment configs) **without library markers:** `application` (`confidence: 'medium'`); automatic selection returns `[eco]`.
  - **Both library and application markers:** `unknown` (`confidence: 'low'`, `ambiguous: true`) with an ambiguity note; automatic selection returns `[eco]` without selecting `library`.
  - **Neither marker set (e.g., manifest + source files only):** `unknown` (`confidence: 'low'`, `ambiguous: false`); automatic selection returns `[eco]` and never guesses `library`.
- **No confirmed ecosystem:** falls back to `['generic']` (`confidence: 'low'`).
- **Explicit profile override:** honors any concrete profile (`node`, `php`, `java`, `full-stack`, `library`, `generic`) without letting automatic detection override it; lowers confidence to `low` and records a mismatch ambiguity when primary ecosystems lack evidence or `full-stack` has fewer than two confirmed ecosystems.
- **Phase 3 integration:** symlinks (`isSymlink: true`) and malformed inventory entries are excluded from evidence; excluded/gitignored files are already absent from discovery; incomplete discovery (`complete: false`) caps signal and selection confidence at `medium` and preserves `discoveryDiagnostics`.

### Phase 4 Limitations and Proposed Deferral

- **Inventory-only fingerprinting (proposed Phase 5 refinement for owner approval):** Phase 4 does not parse manifest contents (`package.json` `exports`/`main`/`bin`/`private`, `composer.json` `type`, `pom.xml` packaging, runtime versions, scripts, or dependencies). Repositories that contain only a manifest and source files cannot be reliably distinguished as reusable library vs. deployable application from filenames alone; refining `projectClassification` with parsed manifest metadata is deferred to Phase 5 pending owner approval.
- Dockerfile/Compose relationship checks and the `containerized` profile remain deferred (FR-009).
- _(At the time of Phase 4, `initscope scan [path]` had not yet been wired to the full scan pipeline; Phase 10 implemented full scanning and reporting.)_

## Safe Repository Discovery and File Inventory (Phase 3)

Exported from `src/core/discovery` and re-exported from `src/index.ts` (independent of Commander.js and CLI presentation):

- **`resolveRepositoryRoot(inputPath, options?)`** — Resolves relative, absolute, Windows drive-letter, and spaced paths to a canonical absolute root via `realpath`, verifies directory existence and readability, and never exposes absolute paths in inventory entries.
- **`discoverRepository(targetPath, options?)`** — Performs bounded, deterministic, read-only traversal returning `DiscoveryResult` with POSIX repository-relative `FileInventoryItem[]`, statistics, truncation flags, and bounded structured diagnostics (`DiscoveryDiagnostic[]`).
- **`readRepositoryTextFile(discovery, relativePosixPath, options?)`** — Bounded safe UTF-8 text reader for selected inventoried files; rejects out-of-root paths, non-inventoried files, symlinks, sensitive files (before `lstat`/`open`), stale/replaced files (`FILE_CHANGED`), oversized/growing/shrinking files, binary data, and invalid UTF-8 without exposing raw contents.

### Default Exclusions

Applied before descending into any directory (always matched case-insensitively), and **cannot** be undone by `.gitignore` negation patterns:

- `.git`
- `node_modules`
- `vendor`
- `dist`
- `build`
- `coverage`

Local scan history (Phase 11) is stored outside scanned repositories in the OS user-data directory by default, and explicit `--output` report exports (Phase 10) require a user-supplied path. Important project files (`.nvmrc`, `.gitignore`, `.env.example`, `package.json`, `README.md`) remain discoverable.

### Structured Discovery Diagnostics

`DiscoveryDiagnosticCode` values (bounded by `maxDiagnostics`, with overflow tracked in `stats.diagnosticsSuppressed`):

`SYMLINK_SKIPPED`, `FILE_TOO_LARGE`, `BINARY_FILE`, `UNREADABLE_FILE`, `UNREADABLE_DIRECTORY`, `SENSITIVE_FILE_BLOCKED`, `EXCLUDED_BY_DEFAULT`, `EXCLUDED_BY_GITIGNORE`, `MAX_FILES_REACHED`, `MAX_DEPTH_REACHED`, `MAX_DURATION_REACHED`, `GITIGNORE_LIMITATION`, `PATH_OUTSIDE_ROOT`, `NOT_IN_INVENTORY`, `FILE_CHANGED`, `UNSUPPORTED_FILE_TYPE`.

### `.gitignore` Support and Limitations

- `.gitignore` files (root and nested) are read as **bounded UTF-8 data only** (powered by `ignore`); InitScope never invokes Git commands to resolve ignored files.
- Supports standard patterns, directory rules, wildcards, and negation patterns following Git's ancestor-directory exclusion rules: a child file cannot be re-included while its parent directory remains ignored; both parent and child must be re-included, and nested `.gitignore` files cannot bypass an ignored ancestor directory.
- Unreadable, symlinked, binary, or oversized `.gitignore` files emit a `GITIGNORE_LIMITATION` diagnostic and continue safely with built-in exclusions.
- Global Git excludes (`~/.config/git/ignore`) and `.git/info/exclude` are not read.

### Symlink, Special-Entry, and Safe-Open Policy

- Directory symlinks and Windows directory junctions/reparse points are **never traversed**.
- File symlinks are **never read** through `readRepositoryTextFile` (checked via inventory metadata, `O_RDONLY | O_NOFOLLOW` where exposed by the OS, opened-handle `fstat()` identity verification against inventory/pre-open snapshots, and post-open `lstat`/`realpath` revalidation).
- **Windows safe-open limitation:** Node.js on Windows does not expose `O_NOFOLLOW`, so kernel-atomic symlink rejection at `open()` is enforced on POSIX (`ELOOP` → `SYMLINK_SKIPPED`) while Windows relies on pre-open `lstat`/`realpath`, opened-handle `fstat()` metadata checks, and post-open `lstat`/`realpath` revalidation. This strongly mitigates, but cannot mathematically eliminate, an arbitrary concurrent kernel-level race on Windows.
- Symlink entries are recorded with `isSymlink: true`, `sizeBytes: 0`, and a `SYMLINK_SKIPPED` diagnostic.
- Unsupported special filesystem entries (FIFOs, sockets, character/block devices, or other non-regular/non-directory entries) are **never opened or traversed**; they are skipped with a bounded `UNSUPPORTED_FILE_TYPE` diagnostic, counted in `stats.unsupportedEntriesSkipped`, and do **not** mark discovery truncated (`complete` tracks truncation limits only).
- Containment checks use `path.relative` against the canonical root (handling Windows drive-letter boundaries, case-insensitivity, and sibling prefix collisions).

### Resource-Limit Defaults (`DEFAULT_DISCOVERY_LIMITS`)

| Limit                   | Default             | Rationale                                                                |
| ----------------------- | ------------------- | ------------------------------------------------------------------------ |
| `maxFiles`              | `10,000`            | Bounds memory and runtime on very large repositories                     |
| `maxFileSizeBytes`      | `1,048,576` (1 MiB) | Caps safe UTF-8 content reads and prevents unbounded allocation          |
| `maxDepth`              | `25`                | Prevents runaway nesting and deep traversal stalls                       |
| `maxDurationMs`         | `30,000` (30 s)     | **Cooperative traversal budget** (not a preemptive OS syscall interrupt) |
| `maxDiagnostics`        | `500`               | Caps diagnostic records (`diagnosticsSuppressed` counts overflow)        |
| `maxGitignoreSizeBytes` | `262,144` (256 KiB) | Bounds data reads for individual `.gitignore` files                      |

When a limit is reached, discovery stops deterministically, sets `complete: false`, and records the reason in `truncatedReasons` (`max_files`, `max_depth`, `max_duration`). Because `maxDurationMs` is a **cooperative traversal budget**, checks execute before and after each filesystem operation and `.gitignore` read chunk without abandoning in-flight calls or leaking handles; an individual slow OS syscall may exceed the budget by its own duration. Discovery limits can be configured via `scan.limits` in `initscope.config.json` (Phase 9), while downstream Phase 5–7 analyzers retain their built-in `512 KiB` per-file ceiling.

### Sensitive-File Restrictions

`readRepositoryTextFile` blocks sensitive files **before opening or `lstat`-ing them**:

- Actual `.env` files and variants (`.env`, `.env.local`, `.env.production`, `.envrc`, etc.)
- Private keys/certificates (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.kdbx`, `.ppk`, `.gpg`, `.asc`, `.age`)
- Common credential files (`id_rsa`, `id_ed25519`, `.npmrc`, `.pypirc`, `.netrc`, `_netrc`, `.htpasswd`, `credentials.json`, `service-account.json`, `secrets.json`, `secrets.yaml`, `secrets.yml`, `master.key`, `credentials.yml.enc`)

Safe template files (`.env.example`, `.env.sample`, `.env.template`) are **not** read automatically during traversal, and may be read explicitly via `readRepositoryTextFile`.

### Windows-Specific Behavior

- Uses `node:fs/promises` and `node:path` directly (no `fast-glob` or child-process execution).
- Case-insensitive `.gitignore` lookup and pattern matching on Windows (`process.platform === 'win32'`). Default exclusions are always matched case-insensitively.
- On restricted Windows environments, `fs.symlink` creation may return `EPERM`; symlink safety is verified unconditionally via deterministic `DiscoveryFsAdapter` tests plus real junction tests when permitted by the OS.

## Canonical Report Contract (Phase 2)

- **Schema:** [schemas/report.schema.json](schemas/report.schema.json) — authored in **JSON Schema Draft 2020-12** with InitScope report `schemaVersion: "1.1"` (backward-compatible validation for legacy `"1.0"` reports; kept distinct from `tool.version` and `ruleSetVersion`).
- **Contract documentation:** [schemas/REPORT_CONTRACT.md](schemas/REPORT_CONTRACT.md) — status vs. severity distinction, strict unknown-property rejection (`additionalProperties: false`), deterministic ordering keys, duplicate identity policy, and privacy/path rules.
- **Rule-ID conventions:** [schemas/RULE_ID_CONVENTIONS.md](schemas/RULE_ID_CONVENTIONS.md) — active namespaces (`FPR`, `ENV`, `DOC`, `RNT`, `CFG`) and reserved deferred namespace (`DKR` for FR-009).
- **Example report:** [examples/report.example.json](examples/report.example.json) — valid canonical JSON report demonstrating all six finding statuses (`pass`, `warning`, `error`, `info`, `not_applicable`, `not_checked`), separated from severity (`error`, `warning`, `info`).

## Initial Runtime Requirements

- **Operating System:** Windows (initial target platform; Linux compatibility is planned for Phase 20 under Roadmap v2.0)
- **Node.js:** `24.x` or `26.x` (`^24.0.0 || ^26.0.0`); Node.js `26` is the primary development runtime
- **Package Manager:** `npm` (with committed `package-lock.json`)
- **External Services:** None required (no database server, Docker, or `.env` file is needed for development)

## Installing Development Dependencies

```powershell
npm ci
```

## Installing and Testing the Alpha Release Candidate (Local Tarball)

> **Not yet published:** InitScope is currently `"private": true` (`initscope@0.0.0`). Build and test the package from a local tarball rather than installing from the public npm registry.

```powershell
# 1. Inspect package contents without writing a tarball
npm pack --dry-run

# 2. Generate a local release-candidate tarball (runs prepack -> npm run build)
npm pack --pack-destination "$env:TEMP\initscope-pack"

# 3a. Local install into a consumer project (creates initscope.cmd & initscope.ps1 shims)
npm install --no-audit --no-fund "$env:TEMP\initscope-pack\initscope-0.0.0.tgz"
.\node_modules\.bin\initscope.cmd --version

# 3b. Global install into an isolated prefix (does not alter your existing global npm prefix)
npm install --global --prefix "$env:TEMP\initscope-global" --no-audit --no-fund "$env:TEMP\initscope-pack\initscope-0.0.0.tgz"
& "$env:TEMP\initscope-global\initscope.cmd" --version

# 3c. Run directly via npm exec using the local tarball (installs initscope from the local tarball; runtime dependencies may still require cache or registry access)
npm exec --yes --package="$env:TEMP\initscope-pack\initscope-0.0.0.tgz" -- initscope --version
```

### Representative CLI Examples

```powershell
initscope --help
initscope --version
initscope scan .
initscope scan "C:\path\to\my repo" --format json
initscope scan . --format json --output .\report.json
initscope scan . --no-history --fail-on warning
initscope history --limit 10
initscope config init .
```

## Invoking the CLI (Development)

Build the project first, then invoke the compiled CLI entry point:

```powershell
npm run build
node ./dist/cli/bin.js --help
node ./dist/cli/bin.js --version
```

The package also defines `"bin": { "initscope": "./dist/cli/bin.js" }` so npm generates the `initscope` executable shim (including on Windows) when linked or installed.

## Available Commands (Current Status)

| Command                               | Current Behavior                                                                                                                                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initscope`                           | Launches Interactive Mode when attached to a TTY; prints help + guidance and exits `0` in non-TTY environments                                                               |
| `initscope --interactive`             | Explicitly launches Interactive Mode (exits `2` with `INTERACTIVE_NOT_AVAILABLE` when no TTY is available)                                                                   |
| `initscope --help` (`-h`)             | Displays top-level help and exits `0`                                                                                                                                        |
| `initscope --version` (`-V`)          | Prints the version from `package.json` and exits `0`                                                                                                                         |
| `initscope scan [path]`               | Runs the read-only scan pipeline, renders terminal or canonical JSON output (stdout or `--output <path>`), and exits `0`, `1`, or `2` based on status-based threshold policy |
| `initscope profiles list`             | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                              |
| `initscope history [--limit <count>]` | Lists recent locally saved scan reports newest-first (default `20`, range `1`–`100`) and exits `0` (`2` on invalid args or inaccessible storage)                             |
| `initscope config init [path]`        | Creates a safe starter `initscope.config.json` in `path` (or cwd) without overwriting existing files (`CONFIG_ALREADY_EXISTS`, exit `2`)                                     |

## `scan` Options

| Option                  | Allowed Values                                                    | Default    | Notes                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `--profile <name>`      | `auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic` | `auto`     | Overrides configured profile when explicitly supplied. `containerized` is rejected (deferred under FR-009).                      |
| `--format <format>`     | `terminal`, `json`                                                | `terminal` | Selects terminal or canonical JSON rendering from the same `ScanReport`. `html` is rejected (deferred under FR-012).             |
| `--output <path>`       | File path                                                         | —          | Writes canonical JSON to an explicit file (requires `--format json`; resolved against cwd; refuses to overwrite existing files). |
| `--config <path>`       | Non-empty path                                                    | —          | Path to explicit `initscope.config.json` inside the target repository root. Cannot be combined with `--no-config`.               |
| `--no-config`           | Flag                                                              | `false`    | Disables automatic root `initscope.config.json` discovery. Cannot be combined with `--config`.                                   |
| `--no-history`          | Flag                                                              | `false`    | Disables automatic local scan history recording for this scan without creating the history directory.                            |
| `--fail-on <threshold>` | `error`, `warning`                                                | `error`    | Overrides configured failure threshold when explicitly supplied. Evaluated against finding `status`, not `severity` alone.       |

## `history` Options

| Option            | Allowed Values    | Default | Notes                                                                             |
| ----------------- | ----------------- | ------- | --------------------------------------------------------------------------------- |
| `--limit <count>` | Integer `1`–`100` | `20`    | Maximum number of valid history entries displayed (newest-first, ID tie-breaker). |

## Exit Codes

| Code  | Meaning                                                                                                                                           |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`   | Scan or command completed and no finding met the effective failure threshold                                                                      |
| `1`   | Scan completed, and at least one finding met or exceeded the effective failure threshold (`status: "error"` or `"warning"`)                       |
| `2`   | Operational, argument, path, config, report validation, output write, unknown command/option, non-TTY `--interactive`, or `NOT_IMPLEMENTED` error |
| `130` | User interrupted an active prompt or scan with Ctrl+C in Interactive Mode                                                                         |

## Current Limitations

- **Production signing key, first alpha release tag, and live attestation run are owner-pending:** `launcher/launcher.ps1` ships with `$TrustedReleaseKeys = @{}` and fails closed until the owner configures the protected `release-alpha` environment and pins the public key per [packaging/RELEASE_INTEGRITY.md](packaging/RELEASE_INTEGRITY.md).
- **Clean-machine verification limitation:** Automated clean-environment testing isolates `PATH` to Windows system directories (`where.exe node` and `where.exe npm` fail), but runs on a host/CI runner rather than a virgin Windows VM. Complete the 12-step owner clean-VM checklist in [packaging/RELEASE_INTEGRITY.md](packaging/RELEASE_INTEGRITY.md#8-owner-clean-machine-acceptance-checklist) before publishing the first alpha prerelease.
- **Private GitHub repositories and non-GitHub hosts** are not supported (public `github.com` only).
- Optional Git metadata omits `branch` and `commit` when `.git` is a symlink or a `gitdir:` pointer file (such as external Git worktrees or submodules), because InitScope never spawns `git` subprocesses or follows pointers outside the repository root.
- **Windows shim/encoding note:** `initscope.cmd` and `initscope.ps1` shims work on Windows; when passing non-ASCII repository paths through legacy `cmd.exe`, ensure a UTF-8 codepage (`chcp 65001`) or invoke via PowerShell or `node <path>\dist\cli\bin.js`.
- **External real-world repository validation:** Automated verification runs against in-repository fixture repositories; scanning external third-party repositories remains pending explicit owner permission.
- **Alpha packaging:** Public npm publishing, dist-tags, and GitHub Releases are withheld until the owner approves the final package name, scope/owner, and version (`private: true` remains enabled).
- `initscope profiles list` is not yet implemented.
- History comparison (FR-014), deletion/cleanup/pruning commands, and database-backed history are deferred.
- Local history stores plaintext JSON files (not encrypted), protected by filesystem permissions where supported.
- FR-009 (Dockerfile and Docker Compose relationship checks, `DKR` rules) and FR-012 (self-contained HTML report generation) remain deferred.
- Linux and macOS support are not yet implemented (Linux compatibility is planned for Phase 20 under Roadmap v2.0).

## Available Development Commands

| Command                  | Description                                                                      |
| ------------------------ | -------------------------------------------------------------------------------- |
| `npm run build:dev`      | Compile `src/` to `dist/` with source maps and inline sources for development    |
| `npm run build`          | Clean `dist/` and run the production TypeScript build                            |
| `npm run lint`           | Run ESLint across project source, test, and config files                         |
| `npm run format:check`   | Verify formatting with Prettier                                                  |
| `npm run format`         | Format project files with Prettier                                               |
| `npm run typecheck`      | Run TypeScript strict type checking (`tsc --noEmit`)                             |
| `npm run test:unit`      | Run Vitest unit tests (`tests/unit`)                                             |
| `npm test`               | Run the full Vitest unit, integration, and built-API test suite (offline)        |
| `npm run test:package`   | Pack a tarball and test clean local/global/`npm exec` installs and shims         |
| `npm run build:portable` | Build the deterministic portable Windows runtime ZIP (Option B)                  |
| `npm run test:portable`  | Validate manifest schema, both packaging prototypes, and isolated-PATH execution |
| `npm run test:launcher`  | Test `launcher/launcher.ps1` across Windows PowerShell 5.1 and PowerShell 7.x    |
| `npm run test:release`   | Validate release tag rules, workflow security contract, and attestation checks   |
| `npm pack --dry-run`     | Preview the exact files included in the release-candidate tarball                |
| `npm run clean`          | Remove the generated `dist/` directory                                           |

## License

Licensed under the [Apache License 2.0](LICENSE).

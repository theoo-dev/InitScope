# InitScope

InitScope is an open-source, CLI-first repository readiness validator. It is designed to statically and read-only inspect software repositories for configuration consistency and onboarding readiness.

## Current Development Status

- **Phase 0 — Project Setup and Engineering Contract:** `COMPLETE / MERGED`
- **Phase 1 — CLI Shell and Command Contract:** `COMPLETE / MERGED`
- **Phase 2 — Core Domain and Report Contracts:** `COMPLETE / MERGED`
- **Phase 3 — Safe Repository Discovery and File Inventory:** `IN PROGRESS`

The TypeScript development foundation, quality gates, Windows CI workflow, Commander.js CLI shell, core domain types, canonical JSON report contract, and bounded read-only repository discovery layer are implemented. Repository fingerprinting, profile selection, ecosystem parsers, validation rules, `initscope.config.json` parsing, CLI report rendering, and local scan history are **not yet implemented**.

Local documentation under `docs/` (gitignored) tracks detailed specifications and the phase-gated implementation plan.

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

InitScope history/output paths are not yet defined (Phase 11 stores local history outside scanned repositories by default). Important project files (`.nvmrc`, `.gitignore`, `.env.example`, `package.json`, `README.md`) remain discoverable.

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

When a limit is reached, discovery stops deterministically, sets `complete: false`, and records the reason in `truncatedReasons` (`max_files`, `max_depth`, `max_duration`). Because `maxDurationMs` is a **cooperative traversal budget**, checks execute before and after each filesystem operation and `.gitignore` read chunk without abandoning in-flight calls or leaking handles; an individual slow OS syscall may exceed the budget by its own duration. Limits are internal API options only (no CLI flags or `initscope.config.json` yet).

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

- **Schema:** [schemas/report.schema.json](schemas/report.schema.json) — authored in **JSON Schema Draft 2020-12** with InitScope report `schemaVersion: "1.0"` (kept distinct from `tool.version` and `ruleSetVersion`).
- **Contract documentation:** [schemas/REPORT_CONTRACT.md](schemas/REPORT_CONTRACT.md) — status vs. severity distinction, strict unknown-property rejection (`additionalProperties: false`), deterministic ordering keys, duplicate identity policy, and privacy/path rules.
- **Rule-ID conventions:** [schemas/RULE_ID_CONVENTIONS.md](schemas/RULE_ID_CONVENTIONS.md) — active namespaces (`FPR`, `ENV`, `DOC`, `RNT`, `CFG`) and reserved deferred namespace (`DKR` for FR-009).
- **Example report:** [examples/report.example.json](examples/report.example.json) — valid canonical JSON report demonstrating all six finding statuses (`pass`, `warning`, `error`, `info`, `not_applicable`, `not_checked`), separated from severity (`error`, `warning`, `info`).

## Initial Runtime Requirements

- **Operating System:** Windows (initial target platform; Linux support is planned for a later phase)
- **Node.js:** `24.x` or `26.x` (`^24.0.0 || ^26.0.0`); Node.js `26` is the primary development runtime
- **Package Manager:** `npm` (with committed `package-lock.json`)
- **External Services:** None required (no database server, Docker, or `.env` file is needed for development)

## Installing Development Dependencies

```powershell
npm ci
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

| Command                      | Current Behavior                                                                                                                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initscope --help` (`-h`)    | Displays top-level help and exits `0`                                                                                                                                                                                                           |
| `initscope --version` (`-V`) | Prints the version from `package.json` and exits `0`                                                                                                                                                                                            |
| `initscope scan [path]`      | Validates CLI options and target directory (defaults to current working directory, supports Windows relative/absolute/drive-letter/spaced paths, rejects missing/file/inaccessible paths), then reports `Error [NOT_IMPLEMENTED]` and exits `2` |
| `initscope profiles list`    | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                                                                                                 |
| `initscope history`          | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                                                                                                 |
| `initscope config init`      | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                                                                                                 |

## Planned `scan` Options (Validated Contract Only)

| Option                  | Allowed Values                                                    | Default    | Notes                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--profile <name>`      | `auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic` | `auto`     | Validated only; profile evaluation is not yet implemented. `containerized` is rejected (deferred under FR-009).               |
| `--format <format>`     | `terminal`, `json`                                                | `terminal` | Validated only; CLI report generation is not yet implemented. `html` is rejected (deferred under FR-012).                     |
| `--config <path>`       | Non-empty path                                                    | —          | Validated only; `initscope.config.json` discovery and parsing are not yet implemented. Cannot be combined with `--no-config`. |
| `--no-config`           | Flag                                                              | `false`    | Validated only; cannot be combined with `--config`.                                                                           |
| `--fail-on <threshold>` | `error`, `warning`                                                | `error`    | Validated only; threshold evaluation against scan findings is not yet implemented.                                            |

## Exit Codes

| Code | Meaning                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Command completed successfully (e.g., `--help`, `--version`)                                                                                  |
| `1`  | Reserved for completed scans where findings meet the configured `--fail-on` threshold (not triggered yet because scanning is not implemented) |
| `2`  | Operational, argument, path, unknown command/option, internal, or transitional `NOT_IMPLEMENTED` error                                        |

## Current Limitations

- No repository fingerprinting, profile selection, ecosystem parsers, environment/doc/config validation rules, CLI JSON/terminal report output, `initscope.config.json` parsing, or local scan history exist yet.
- The `initscope scan` CLI command remains `NOT_IMPLEMENTED` until the later CLI integration/reporting phase.
- FR-009 (Dockerfile and Docker Compose relationship checks) and FR-012 (self-contained HTML report generation) remain deferred.
- Linux support is deferred to the late-cycle compatibility phase.

## Available Development Commands

| Command                | Description                                                                   |
| ---------------------- | ----------------------------------------------------------------------------- |
| `npm run build:dev`    | Compile `src/` to `dist/` with source maps and inline sources for development |
| `npm run build`        | Clean `dist/` and run the production TypeScript build                         |
| `npm run lint`         | Run ESLint across project source, test, and config files                      |
| `npm run format:check` | Verify formatting with Prettier                                               |
| `npm run format`       | Format project files with Prettier                                            |
| `npm run typecheck`    | Run TypeScript strict type checking (`tsc --noEmit`)                          |
| `npm run test:unit`    | Run Vitest unit tests (`tests/unit`)                                          |
| `npm test`             | Run the full Vitest test suite                                                |
| `npm run clean`        | Remove the generated `dist/` directory                                        |

## License

Licensed under the [Apache License 2.0](LICENSE).

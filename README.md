# InitScope

InitScope is an open-source, CLI-first repository readiness validator. It is designed to statically and read-only inspect software repositories for configuration consistency and onboarding readiness.

## Current Development Status

- **Phase 0 — Project Setup and Engineering Contract:** `COMPLETE / MERGED`
- **Phase 1 — CLI Shell and Command Contract:** `COMPLETE / MERGED`
- **Phase 2 — Core Domain and Report Contracts:** `IN PROGRESS`

The TypeScript development foundation, quality gates, Windows CI workflow, Commander.js CLI shell, core domain types, canonical JSON report schema, report validator/serializer, and rule-ID conventions are implemented. Repository file discovery, fingerprinting, profile evaluation, ecosystem parsers, validation rules, `initscope.config.json` parsing, CLI report rendering, and local scan history are **not yet implemented**.

Local documentation under `docs/` (gitignored) tracks detailed specifications and the phase-gated implementation plan.

## Canonical Report Contract (Phase 2)

- **Schema:** [schemas/report.schema.json](schemas/report.schema.json) — authored in **JSON Schema Draft 2020-12** with InitScope report `schemaVersion: "1.0"` (kept distinct from `tool.version` and `ruleSetVersion`).
- **Contract documentation:** [schemas/REPORT_CONTRACT.md](schemas/REPORT_CONTRACT.md) — status vs. severity distinction, strict unknown-property rejection (`additionalProperties: false`), deterministic ordering keys, duplicate identity policy, and privacy/path rules.
- **Rule-ID conventions:** [schemas/RULE_ID_CONVENTIONS.md](schemas/RULE_ID_CONVENTIONS.md) — active namespaces (`FPR`, `ENV`, `DOC`, `RNT`, `CFG`) and reserved deferred namespace (`DKR` for FR-009).
- **Example report:** [examples/report.example.json](examples/report.example.json) — valid canonical JSON report demonstrating all six finding statuses (`pass`, `warning`, `error`, `info`, `not_applicable`, `not_checked`), separated from severity (`error`, `warning`, `info`).
- **Programmatic interface:** `src/core/domain` and `src/core/reports` (re-exported from `src/index.ts`) provide `createScanReport`, `deriveScanSummary`, `normalizeFindings`, `deduplicateFindings`, `validateScanReport` (Ajv Draft 2020-12 + `ajv-formats` + summary consistency), and `serializeScanReport`.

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

- No repository file discovery, fingerprinting, profile evaluation, ecosystem parsers, environment/doc/config rules, CLI JSON/terminal report output, `initscope.config.json` parsing, or local scan history exist yet.
- FR-009 (Dockerfile and Docker Compose relationship checks) and FR-012 (self-contained HTML report generation) remain deferred.
- Target directories passed to `scan` are checked read-only for existence, directory type, and readability; no files inside them are read or modified.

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

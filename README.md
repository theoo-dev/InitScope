# InitScope

InitScope is an open-source, CLI-first repository readiness validator. It is designed to statically and read-only inspect software repositories for configuration consistency and onboarding readiness.

## Current Development Status

**Active Phase:** Phase 1 — CLI Shell and Command Contract (`IN PROGRESS`)

The TypeScript development foundation, quality gates, Windows CI workflow, and Commander.js CLI shell are implemented. Repository scanning, fingerprinting, profiles, validation rules, `initscope.config.json` parsing, canonical JSON reporting, and local scan history are **not yet implemented**. Commands whose functionality belongs to later phases validate inputs/paths where applicable and explicitly report `NOT_IMPLEMENTED` (exit code `2`) rather than reporting false success.

Local documentation under `docs/` (gitignored) tracks phase status and the phase-gated implementation plan.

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

## Available Commands (Phase 1 Status)

| Command                      | Phase 1 Behavior                                                                                                                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initscope --help` (`-h`)    | Displays top-level help and exits `0`                                                                                                                                                                                                           |
| `initscope --version` (`-V`) | Prints the version from `package.json` and exits `0`                                                                                                                                                                                            |
| `initscope scan [path]`      | Validates CLI options and target directory (defaults to current working directory, supports Windows relative/absolute/drive-letter/spaced paths, rejects missing/file/inaccessible paths), then reports `Error [NOT_IMPLEMENTED]` and exits `2` |
| `initscope profiles list`    | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                                                                                                 |
| `initscope history`          | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                                                                                                 |
| `initscope config init`      | Reports `Error [NOT_IMPLEMENTED]` and exits `2`                                                                                                                                                                                                 |

## Planned `scan` Options (Validated Contract Only)

| Option                  | Allowed Values                                                    | Default    | Phase 1 Notes                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--profile <name>`      | `auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic` | `auto`     | Validated only; profile evaluation is not yet implemented. `containerized` is rejected (deferred under FR-009).               |
| `--format <format>`     | `terminal`, `json`                                                | `terminal` | Validated only; report generation is not yet implemented. `html` is rejected (deferred under FR-012).                         |
| `--config <path>`       | Non-empty path                                                    | —          | Validated only; `initscope.config.json` discovery and parsing are not yet implemented. Cannot be combined with `--no-config`. |
| `--no-config`           | Flag                                                              | `false`    | Validated only; cannot be combined with `--config`.                                                                           |
| `--fail-on <threshold>` | `error`, `warning`                                                | `error`    | Validated only; threshold evaluation against scan findings is not yet implemented.                                            |

## Exit Codes

| Code | Meaning                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Command completed successfully (e.g., `--help`, `--version`)                                                                                             |
| `1`  | Reserved for completed scans where findings meet the configured `--fail-on` threshold (not triggered in Phase 1 because scanning is not yet implemented) |
| `2`  | Operational, argument, path, unknown command/option, internal, or transitional `NOT_IMPLEMENTED` error                                                   |

## Current Limitations

- No repository file discovery, fingerprinting, profile evaluation, environment/doc/config rules, JSON/terminal report output, `initscope.config.json` parsing, or local scan history exist yet.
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

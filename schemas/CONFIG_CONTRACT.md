# InitScope Repository Configuration Contract (`initscope.config.json`)

**Schema file:** [schemas/config.schema.json](config.schema.json) (JSON Schema Draft 2020-12)  
**Supported schema version:** `1`  
**Example file:** [examples/initscope.config.example.json](../examples/initscope.config.example.json)

`initscope.config.json` is an **optional** configuration file owned by the repository being scanned. It is distinct from InitScope's own development configuration (`package.json`, `tsconfig.json`, ESLint, Prettier, Vitest).

## Discovery Rules

1. **Disabled (`--no-config`):** Automatic root discovery is skipped completely. Only built-in defaults and explicit CLI overrides apply.
2. **Explicit (`--config <path>`):**
   - Mutually exclusive with `--no-config` (`CONFLICTING_CONFIG_OPTIONS`).
   - Resolved relative to the canonical target repository root.
   - Must stay strictly within the canonical target repository root (`CONFIG_PATH_OUTSIDE_ROOT`), must not be the root directory itself (`INVALID_CONFIG_PATH`), must not be a symbolic link (`SYMLINK_NOT_ALLOWED`), and must not match sensitive filename/extension rules (`SENSITIVE_CONFIG_PATH`).
   - Missing explicit config files fail deterministically with `CONFIG_NOT_FOUND`.
3. **Automatic discovery (default):**
   - Looks only for a root-level `initscope.config.json` (matched case-insensitively on Windows; exact on case-sensitive filesystems).
   - If absent, built-in defaults apply without error.
   - If multiple case-variant matches exist in the root directory, loading fails with `AMBIGUOUS_CONFIG`.
   - Symlinks and non-regular files are rejected conservatively.

## Precedence (Highest to Lowest)

1. **Explicit CLI arguments** (`--profile`, `--fail-on`)
2. **Explicit configuration file** (`--config <path>`)
3. **Automatically discovered root configuration** (`initscope.config.json`)
4. **Built-in defaults and automatic detection**

`ResolvedRepositoryConfig.origin` records which layer supplied each configurable setting (`cli`, `explicit_config`, `auto_config`, or `default`).

## Supported Properties & Defaults

All objects enforce `additionalProperties: false`. Unknown keys and unsupported `version` values fail validation rather than being silently ignored or replaced with defaults.

| Property                              | Type       | Default   | Constraints / Notes                                                                                   |
| ------------------------------------- | ---------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `version`                             | `integer`  | _(req)_   | Must be `1`. Missing or unsupported versions fail with `UNSUPPORTED_CONFIG_VERSION` / schema error.   |
| `profile`                             | `string`   | `auto`    | `auto`, `node`, `php`, `java`, `full-stack`, `library`, `generic` (`containerized` deferred: FR-009). |
| `scan.exclude`                        | `string[]` | `[]`      | Max 200 entries, 1–256 chars each. Normalized (`\` → `/`), deduplicated, sorted. Strictly additive.   |
| `scan.limits.maxFiles`                | `integer`  | `10000`   | `1`–`100000`.                                                                                         |
| `scan.limits.maxFileSizeBytes`        | `integer`  | `1048576` | `1`–`10485760` (10 MiB).                                                                              |
| `scan.limits.maxDepth`                | `integer`  | `25`      | `0`–`100`.                                                                                            |
| `scan.limits.maxDurationMs`           | `integer`  | `30000`   | `1`–`300000` (5 min; cooperative traversal budget).                                                   |
| `checks.environmentConsistency`       | `boolean`  | `true`    | Enables/disables Phase 6 environment consistency evaluation.                                          |
| `checks.documentationConsistency`     | `boolean`  | `true`    | Enables/disables Phase 7 documentation consistency evaluation.                                        |
| `checks.configurationCrossValidation` | `boolean`  | `true`    | Enables/disables Phase 8 configuration cross-validation evaluation.                                   |
| `environment.required`                | `string[]` | `[]`      | Max 200 names matching `^[A-Za-z_][A-Za-z0-9_]*$`. Names only — `KEY=value` is rejected.              |
| `failurePolicy.failOn`                | `string`   | `error`   | `error` or `warning`.                                                                                 |

### `scan.exclude` Safety Restrictions

- Rejects whitespace-only strings, NUL/newline/CR characters, leading `#` comment strings, leading `!` negation patterns, `..` traversal segments, `.`, `./`, bare `/`, Windows drive prefixes (`C:`), and UNC/double-slash prefixes (`\\` / `//`).
- A **single leading `/`** (for example `/generated`, `/generated/`, `/generated/**`, or `/etc/**`) follows standard gitignore semantics and anchors matching to the **repository root**, never to an operating-system filesystem path. For example, `/generated` excludes `<repo>/generated` while keeping `<repo>/packages/app/generated`, and `/etc/**` matches only `<repo>/etc/...` inside the discovered repository inventory.
- Built-in directory exclusions (`.git`, `node_modules`, `vendor`, `dist`, `build`, `coverage`) are always enforced before config exclusions and cannot be undone.
- To prune a directory before descending into it, use directory-matching patterns such as `**/generated`, `generated/`, or `/generated` (whereas `generated/**` excludes entries _inside_ `generated/` after listing it, following standard gitignore semantics).

### File-Size Limit Scope (`scan.limits.maxFileSizeBytes`)

`scan.limits.maxFileSizeBytes` configures the **repository discovery** per-file limit (default `1 MiB` / `1,048,576` B, allowed `1`–`10,485,760` B). Downstream static analyzers keep their own stricter built-in safety ceilings and are **not** raised automatically by a larger discovery limit:

| Component                                                | Default   | Effect of `scan.limits.maxFileSizeBytes`                                                        |
| -------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------- |
| Repository discovery (Phase 3)                           | `1 MiB`   | Applied directly (`1`–`10 MiB`).                                                                |
| Environment consistency (Phase 6)                        | `512 KiB` | Capped at `min(512 KiB, configured)`; smaller values tighten it, larger values do not raise it. |
| Documentation consistency (Phase 7 via cross-validation) | `512 KiB` | Capped at `min(512 KiB, configured)`; smaller values tighten it, larger values do not raise it. |
| Ecosystem metadata parsers (Phase 5)                     | `512 KiB` | Retain their built-in `512 KiB` default unless explicitly overridden via parser options.        |

Explicit programmatic `overrides` passed to `buildDiscoveryOptionsFromConfig`, `buildEnvironmentOptionsFromConfig`, or `buildConfigurationCrossValidationOptionsFromConfig` take precedence over values derived from `initscope.config.json`.

## Security & Privacy Guarantees

- Bounded reads via Phase 3 `readBoundedUtf8File` (default max config file size: `65,536` bytes; hard cap: `1,048,576` bytes).
- Prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are rejected recursively before schema validation.
- Raw configuration file contents are never embedded in `ConfigError` messages or validation issues.
- `ResolvedRepositoryConfig.configFile` always stores a repository-relative POSIX path, never an absolute local filesystem path.
- Never executes commands, scripts, or expressions from configuration values.
- Never stores or requires credentials or actual `.env` values.

## Error Codes (`ConfigErrorCode`)

`CONFLICTING_CONFIG_OPTIONS`, `INVALID_CONFIG_PATH`, `CONFIG_PATH_OUTSIDE_ROOT`, `SENSITIVE_CONFIG_PATH`, `SYMLINK_NOT_ALLOWED`, `CONFIG_NOT_FOUND`, `CONFIG_UNREADABLE`, `CONFIG_TOO_LARGE`, `AMBIGUOUS_CONFIG`, `INVALID_CONFIG_JSON`, `UNSUPPORTED_CONFIG_VERSION`, `INVALID_CONFIG_SCHEMA`, `CONFIG_ALREADY_EXISTS`.

## Deferred Options

- Docker / Docker Compose relationship check toggles and `profile: "containerized"` remain deferred under **FR-009** and are rejected with an explanatory error.
- HTML report options remain deferred under **FR-012**.

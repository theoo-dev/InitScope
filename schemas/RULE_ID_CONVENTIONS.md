# InitScope Rule-ID Conventions

This document defines the stable rule-ID naming convention for InitScope validation rules.

## Format

```text
<PREFIX><NNN>
```

- **`PREFIX`**: Three uppercase ASCII letters identifying the rule category namespace.
- **`NNN`**: Zero-padded three-digit integer from `001` through `999` (`000` is forbidden).
- Example (from SRS v1.1): `ENV001`.
- Validation regex (active namespaces): `^(FPR|ENV|DOC|RNT|CFG)(00[1-9]|0[1-9][0-9]|[1-9][0-9]{2})$`.

## Active Category Namespaces (Initial Release)

| Prefix | Category         | Purpose                                                                                               |
| ------ | ---------------- | ----------------------------------------------------------------------------------------------------- |
| `FPR`  | `fingerprinting` | Ecosystem, manifest, lockfile, framework, and project-type detection signals                          |
| `ENV`  | `environment`    | Environment-variable reference vs `.env.example` / `.env.sample` / `.env.template` / config checks    |
| `DOC`  | `documentation`  | README / CONTRIBUTING command and setup-file reference consistency checks                             |
| `RNT`  | `runtime`        | Runtime version declaration checks (`.nvmrc`, `.node-version`, `.php-version`, `engines`, toolchains) |
| `CFG`  | `configuration`  | Cross-file configuration consistency checks (package manager, scripts, build entry points, config)    |

## Reserved (Inactive) Namespaces

| Prefix | Status   | Purpose                                                                                             |
| ------ | -------- | --------------------------------------------------------------------------------------------------- |
| `DKR`  | Reserved | Deferred Dockerfile and Docker Compose relationship checks (**FR-009**, planned for a later phase). |

Reserved namespaces **must not** be emitted in canonical v1.0 reports until their governing requirement is implemented and the schema is updated.

## Numbering Policy

1. Numbers within each prefix start at `001` and increment monotonically (`001`, `002`, `003`, ...).
2. No rule ID may be assigned without an implemented rule; do **not** create placeholder or fake rules merely to occupy numbers.
3. Retired or superseded rule IDs are **never** reused for a different check.

## Implemented Rule IDs

### Environment Consistency (`ENV` — Phase 6)

| Rule ID  | Category      | Default Severity | Support Level | Description                                                                                           |
| -------- | ------------- | ---------------- | ------------- | ----------------------------------------------------------------------------------------------------- |
| `ENV001` | `environment` | `warning`        | `stable`      | Referenced or explicitly required environment variable is absent from applicable example env files.   |
| `ENV002` | `environment` | `info`           | `heuristic`   | Documented example environment variable has no matching statically recognized source reference.       |
| `ENV003` | `environment` | `info`           | `stable`      | Dynamic or whole-map environment access cannot be verified statically and is reported conservatively. |

### Documentation Consistency (`DOC` — Phase 7)

| Rule ID  | Category        | Default Severity | Support Level | Description                                                                                                                                    |
| -------- | --------------- | ---------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `DOC001` | `documentation` | `warning`        | `stable`      | Recognizable Node.js (`npm`, `pnpm`, `yarn`) script command is missing from the associated `package.json` scripts declaration.                 |
| `DOC002` | `documentation` | `warning`        | `stable`      | Recognizable custom Composer script command is missing from the associated `composer.json` scripts declaration (built-in commands excluded).   |
| `DOC003` | `documentation` | `warning`        | `stable`      | Recognizable Maven or Gradle build entry point (`pom.xml`, `build.gradle`, `build.gradle.kts`) or explicitly referenced wrapper is missing.    |
| `DOC004` | `documentation` | `warning`        | `stable`      | Recognizable setup or configuration file reference is missing from the discovered repository inventory.                                        |
| `DOC005` | `documentation` | `info`           | `heuristic`   | Recognizable command or documentation entry cannot be checked reliably (unsupported syntax, PM conflict, ambiguous scope, or incomplete read). |

### Runtime Consistency (`RNT` — Phase 8)

| Rule ID  | Category  | Default Severity | Support Level | Description                                                                                                                                       |
| -------- | --------- | ---------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RNT001` | `runtime` | `warning`        | `stable`      | Node.js runtime declarations conflict across `package.json` `engines.node`, `.nvmrc`, `.node-version`, and recognizable documentation.            |
| `RNT002` | `runtime` | `warning`        | `stable`      | PHP version declarations conflict across `composer.json` `require.php`, `config.platform.php`, `.php-version`, and recognizable documentation.    |
| `RNT003` | `runtime` | `warning`        | `stable`      | Java runtime or compiler version declarations conflict across Maven/Gradle declarations and recognizable documentation respecting semantic roles. |

### Configuration Cross-Validation (`CFG` — Phase 8)

| Rule ID  | Category        | Default Severity | Support Level | Description                                                                                                                             |
| -------- | --------------- | ---------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `CFG001` | `configuration` | `warning`        | `stable`      | Node.js `package.json` `packageManager` metadata and lockfiles conflict within the same project scope (workspace layouts respected).    |
| `CFG002` | `configuration` | `warning`        | `stable`      | Documented package-manager install command conflicts with repository `packageManager` or lockfile evidence (unsupported managers safe). |
| `CFG003` | `configuration` | `warning`        | `stable`      | Dual Maven and Gradle build files in the same directory or inconsistent Maven/Gradle wrapper script and properties configuration.       |

## Compatibility Expectations

- Rule IDs are part of InitScope's public compatibility surface (used by canonical JSON reports, CI thresholds, and future historical comparison under FR-014).
- Existing rule IDs must not be renamed or repurposed across minor or patch releases.
- New checks receive the next unused number in their category namespace.
- Introducing a new category namespace requires updating `src/core/domain/rules.ts`, `schemas/report.schema.json`, and this document together.

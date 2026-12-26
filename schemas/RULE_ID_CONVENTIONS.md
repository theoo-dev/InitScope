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

## Compatibility Expectations

- Rule IDs are part of InitScope's public compatibility surface (used by canonical JSON reports, CI thresholds, and future historical comparison under FR-014).
- Existing rule IDs must not be renamed or repurposed across minor or patch releases.
- New checks receive the next unused number in their category namespace.
- Introducing a new category namespace requires updating `src/core/domain/rules.ts`, `schemas/report.schema.json`, and this document together.

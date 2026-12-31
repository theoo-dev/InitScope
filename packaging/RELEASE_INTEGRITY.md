# InitScope Alpha Release Integrity & Verification Runbook

This document describes the Phase 16 release-integrity pipeline for InitScope portable Windows alpha releases. No paid Authenticode certificate, Microsoft Artifact Signing, custom domain, or personal access token is used.

## 1. Release Workflow & Asset Layout

Dedicated workflow: `.github/workflows/release-alpha.yml` (separate from `.github/workflows/ci.yml`).

- **Trigger:** Approved alpha prerelease tags only (`v*-alpha`, `v*-alpha.*`). Never runs on pull requests.
- **Top-level permissions:** `{}` (deny by default).
- **Concurrency:** `release-alpha-${{ github.ref_name }}` with `cancel-in-progress: false`.
- **Action pinning:** Every action is pinned to a full 40-character commit SHA.
- **Draft-only output:** The workflow creates a **draft prerelease** (`--draft --prerelease`). The project owner reviews the assets and attestation before publishing manually.

### Job Separation

1. **`build`** (`windows-latest`, `permissions: { contents: read }`, **no `environment:`**, **no secrets**):
   - Validates tag format, `package.json` version equality, and `origin/main` ancestry via `packaging/validate-release-tag.mjs`.
   - Runs `npm ci`, `build`, `lint`, `format:check`, `typecheck`, `test:unit`, `test`, `test:package`, `build:portable`, embedded version check, `test:portable`, `test:launcher`, and `test:release`.
   - Uploads `initscope-win-x64.zip` and `build-metadata.json`.
2. **`attest`** (`windows-latest`, `permissions: { contents: read, id-token: write, attestations: write }`, **no secrets**):
   - Verifies downloaded ZIP SHA-256 and metadata match both `build-metadata.json` and `needs.build.outputs`.
   - Generates a SLSA v1 build provenance attestation via `actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6` (`v4.2.2`).
   - Immediately verifies the generated attestation via `packaging/verify-attestation.mjs` (`gh attestation verify`).
3. **`sign-and-draft-release`** (`windows-latest`, `environment: release-alpha`, `permissions: { contents: write }`):
   - Verifies downloaded ZIP SHA-256 and metadata match both `build-metadata.json` and `needs.build.outputs`.
   - Loads the private signing key strictly from `INITSCOPE_RELEASE_PRIVATE_KEY_BASE64` env and key ID from `INITSCOPE_RELEASE_KEY_ID` var.
   - Runs `packaging/release-sign.mjs` to generate and self-verify `release-manifest.json`, `release-manifest.json.sig`, and `SHA256SUMS.txt`.
   - Refuses to overwrite an existing release for the same tag.
   - Creates the draft prerelease containing:
     - `initscope-win-x64.zip`
     - `release-manifest.json`
     - `release-manifest.json.sig`
     - `SHA256SUMS.txt`
     - `launcher.ps1`

## 2. Canonical Release Manifest & Checksums

Schema: `schemas/release-manifest.schema.json` (`schemaVersion: "1.0"`).

Canonical serialization rules enforced by `packaging/manifest.mjs`:

- **Encoding:** UTF-8 **without** BOM.
- **Line endings:** LF (`\n`) with exactly one trailing newline.
- **Indentation:** 2 spaces.
- **Fixed property order:**
  - Top-level: `schemaVersion`, `version`, `channel`, `commit`, `platform`, `arch`, `signingKeyId`, `artifact`.
  - `artifact`: `filename`, `kind`, optional `entryRelativePath` (required for `zip`, forbidden for `exe`), `size`, `sha256`.
- **Signature:** Detached base64 RSA-SHA256 (PKCS#1 v1.5, minimum 2048-bit key) written to `release-manifest.json.sig` over the **exact raw bytes** of `release-manifest.json`. The exact bytes signed are the exact bytes distributed.
- **Checksums (`SHA256SUMS.txt`):** Standard `sha256sum` format (`<64-char-lowercase-sha256>  <filename>\n`), ordinally sorted by filename.
  > **Important:** Checksums alone detect download corruption only — they do **not** authenticate the publisher if an attacker can replace both the artifact and the checksum file. Always verify the detached manifest signature and/or GitHub Artifact Attestation.

## 3. Versioning Consistency Contract

`package.json` `version` is the single authoritative version source.

- During Phase 16 implementation, `package.json` remains `"0.0.0"` with `"private": true`. No alpha version is chosen, bumped, or tagged automatically.
- Before creating the first official alpha release, the owner bumps `package.json` `version` (for example, to `0.1.0-alpha.1`) via a reviewed commit merged into `main`, then tags that `main` commit `v0.1.0-alpha.1`.
- `packaging/validate-release-tag.mjs` rejects:
  - Tags not matching `^v<MAJOR>.<MINOR>.<PATCH>-alpha(\.<N>)?$`.
  - Any mismatch between the tag, `package.json`, the portable bundle's `app/package.json`, and `initscope --version`.
  - Any tagged commit that is not an ancestor of `origin/main`.

## 4. Owner Signing-Key Setup (Not Performed by Agent)

No production key is created or committed in this repository. Perform these steps offline on a trusted machine:

### 4.1 Generate an RSA-4096 Signing Keypair

```powershell
# Generate unencrypted PKCS#8 RSA-4096 private key and inspect JWK public parameters
node -e "
const crypto = require('node:crypto');
const fs = require('node:fs');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 4096 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
fs.writeFileSync('initscope-release-private.pem', pem, { mode: 0o600 });
console.log('PUBLIC_JWK=' + JSON.stringify(publicKey.export({ format: 'jwk' })));
console.log('SECRET_B64_FILE=initscope-release-private.b64');
fs.writeFileSync('initscope-release-private.b64', Buffer.from(pem, 'utf8').toString('base64'));
"
```

Store `initscope-release-private.pem` in an offline encrypted backup (e.g., hardware-backed password manager / encrypted offline volume). **Never commit either `.pem` or `.b64` files to Git**, and delete temporary plaintext copies after uploading the secret.

### 4.2 Configure GitHub Environment & Tag Protection

1. In GitHub repository **Settings → Environments**, create environment **`release-alpha`**:
   - Require owner approval (required reviewers).
   - Restrict deployment tags/branches to `v*-alpha` and `v*-alpha.*`.
2. Add environment **secret**: `INITSCOPE_RELEASE_PRIVATE_KEY_BASE64` = exact contents of `initscope-release-private.b64`.
3. Add environment **variable**: `INITSCOPE_RELEASE_KEY_ID` = lowercase key identifier matching `^[a-z0-9][a-z0-9._-]{1,63}$` (e.g., `alpha-2026-01`).
4. In **Settings → Rules → Rulesets** (or Branch/Tag protection), protect `main` and restrict creation/deletion/force-update of `v*-alpha*` tags to repository owners.

### 4.3 Pin the Public Key in `launcher/launcher.ps1`

Update `$TrustedReleaseKeys` inside `launcher/launcher.ps1` via a reviewed PR to `main`:

```powershell
$TrustedReleaseKeys = @{
    'alpha-2026-01' = @{
        n = '<base64url-modulus-from-PUBLIC_JWK>'
        e = '<base64url-exponent-from-PUBLIC_JWK>'
    }
}
```

## 5. Key Rotation, Revocation, and Compromise Recovery

- **Planned key rotation:**
  1. Generate a new keypair with a new ID (e.g., `alpha-2027-01`).
  2. Add the new public key to `$TrustedReleaseKeys` while keeping the previous key during the overlap window.
  3. Update `INITSCOPE_RELEASE_PRIVATE_KEY_BASE64` and `INITSCOPE_RELEASE_KEY_ID` in the `release-alpha` environment.
  4. Cut the next alpha release with the new key; older cached releases signed by the previous key continue to work until that key is retired.
- **Revocation / compromise recovery:**
  1. Immediately disable the compromised secret in the `release-alpha` GitHub Environment.
  2. Add the compromised key ID to `$RevokedReleaseKeyIds` in `launcher/launcher.ps1` and merge via a reviewed commit.
  3. Generate a new keypair, pin it in `$TrustedReleaseKeys`, and store its private key in `release-alpha`.
  4. Re-cut a clean draft prerelease from a verified `main` commit and notify users to update `launcher.ps1`.
  5. Note: `launcher/launcher.ps1` checks `$RevokedReleaseKeyIds` on **both** new downloads and previously cached/offline launches, so revoked releases fail closed immediately.

## 6. Verifying GitHub Artifact Attestations

Use GitHub CLI (`gh >= 2.49`, tested with `2.103.3`):

```powershell
gh attestation verify initscope-win-x64.zip `
  --repo theoo-dev/InitScope `
  --signer-workflow theoo-dev/InitScope/.github/workflows/release-alpha.yml `
  --source-ref refs/tags/v<version> `
  --source-digest <commit-sha> `
  --predicate-type https://slsa.dev/provenance/v1 `
  --deny-self-hosted-runners
```

> **Note on Git object formats:** InitScope release manifests, tag validation, attestation verification, and `launcher/launcher.ps1` accept both 40-character lowercase SHA-1 and 64-character lowercase SHA-256 Git commit object IDs verbatim without truncation (InitScope uses a SHA-256 Git repository).

`packaging/verify-attestation.mjs` runs this exact check automatically inside the `attest` job and additionally verifies the JSON response's `sourceRepositoryURI`, `sourceRepositoryRef`, `sourceRepositoryDigest`, `subjectAlternativeName`, `predicateType`, subject name, and SHA-256 digest.

## 7. Bootstrapper Trust Boundary

The planned one-line command:

```powershell
irm https://<official-initscope-release-source>/launcher.ps1 | iex
```

executes `launcher.ps1` **before** that script can verify itself. The signed release manifest and GitHub Artifact Attestation authenticate the **downloaded portable application**, **not** the already-executed bootstrapper script. Users who prefer to inspect before running should download `launcher.ps1` manually from the official HTTPS GitHub repository/release, review it, and run it locally without disabling enterprise execution policies.

## 8. Owner Clean-Machine Acceptance Checklist

Automated CI tests (`tests/packaging/clean-env.test.ts`) perform **isolated-`PATH` execution** on a Windows runner (where `where.exe node` and `where.exe npm` fail). That is **not** equivalent to a virgin clean VM with no Node.js binary anywhere on disk.

Complete these steps on a genuine clean Windows 10/11 VM (no Node.js, no npm, no Git, non-admin account) after pinning the production key and cutting the first draft alpha prerelease:

1. Download and execute the official bootstrapper (`launcher.ps1`).
2. Confirm release manifest signature, artifact size/SHA-256, and cached payload verification succeed.
3. Select **`[1] Interactive Mode`**.
4. Scan a local repository.
5. Scan a public GitHub repository (e.g., `octocat/Hello-World`).
6. Review findings in Interactive Mode.
7. Export a canonical JSON report.
8. Browse local scan history.
9. Exit Interactive Mode and verify temporary GitHub workspace cleanup.
10. Re-run the launcher and select **`[2] Raw CLI Mode`**.
11. Confirm normal PowerShell prompt behavior (`initscope --help`, `initscope --version`, `initscope scan .`, Ctrl+C interruption on active command and idle prompt, `initscope-unload`, and no permanent `PATH`/`$PROFILE`/execution-policy changes).
12. Disconnect network access and confirm offline local scanning succeeds using the verified cache.

Record the exact Windows OS edition/build, PowerShell version(s), tested release tag, commit SHA, and `gh attestation verify` output in the release notes before publishing the draft prerelease.

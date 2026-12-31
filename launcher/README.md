# InitScope PowerShell Bootstrapper

`launcher/launcher.ps1` is the Windows PowerShell bootstrapper for InitScope's portable Windows distribution.

## Design Goals

- Compatible with **Windows PowerShell 5.1** and **PowerShell 7.x**.
- Requires **no administrator privileges**.
- Makes **no permanent changes** to `PATH`, `$PROFILE`, or PowerShell execution policy.
- Starts **no nested PowerShell sessions** and **no custom REPL**.
- Requires **no separately installed Node.js, npm, or Git** on the end user's machine.
- Fails closed on any missing public key, invalid manifest signature, tampered manifest, size mismatch, SHA-256 mismatch, truncated download, wrong version, or unexpected asset.

## Planned Official Invocation

Once Phase 16 establishes the official GitHub Releases source and protected release signing key, the planned one-line command format will be:

```powershell
irm https://<official-initscope-release-source>/launcher.ps1 | iex
```

> **Note:** No production release URL or production signing key is published yet. `launcher/launcher.ps1` ships with `$TrustedReleaseKeys = @{}` and `$RevokedReleaseKeyIds = @()` and refuses to execute unverified artifacts until the project owner configures and pins the official production public key (see [../packaging/RELEASE_INTEGRITY.md](../packaging/RELEASE_INTEGRITY.md)).

## Trust Boundary and Manual Alternative

`irm <official-launcher-url> | iex` executes the downloaded PowerShell script **before** the script can verify itself. The portable application's signed manifest and GitHub Artifact Attestation authenticate the downloaded application artifact — they do **not** authenticate the already-executed bootstrapper script.

For environments or users who prefer to review the script before running it:

1. Download `launcher.ps1` manually from the official InitScope GitHub repository/release over HTTPS.
2. Inspect the script contents.
3. Run it directly from your local download path in accordance with your organization's existing PowerShell policy.

Do **not** disable or bypass enterprise execution policies or endpoint security controls to run InitScope.

## Key Rotation, Revocation & Troubleshooting

- **Active keyset & verification order:** The launcher downloads `release-manifest.json` and `release-manifest.json.sig`, verifies the raw manifest bytes against active (non-revoked) keys in `$TrustedReleaseKeys` **before** parsing JSON, validates `signingKeyId` matches the verifying key and all metadata (`version`, `channel`, `platform`, `arch`, `commit`, `artifact`), downloads the artifact, verifies exact byte size and SHA-256, extracts safely, and re-verifies every extracted file against the cached ZIP on every cached/offline launch.
- **Failed updates:** If a newer release fails download or verification, a previously cached version remains usable as long as its signing key has not been revoked.
- **Revoked keys:** Any release signed by a key ID in `$RevokedReleaseKeyIds` is rejected immediately on both remote download and cached/offline launches.
- **Common errors:**
  - `Release manifest verification public key is not configured`: expected until the owner pins a production key in `$TrustedReleaseKeys`.
  - `All configured trusted release signing keys are revoked`: update to a current `launcher.ps1` containing the replacement trusted key.
  - `No verified cached InitScope release is available`: reconnect to the network (or verify cache integrity) so a verified release can be acquired.

## Modes and Ctrl+C Behavior

After verifying or locating a cached release under `%LOCALAPPDATA%\InitScope\releases\<version>`, the launcher displays:

- **`[1] Interactive Mode`**: invokes the portable application directly with `--interactive`. Ctrl+C cancels the active prompt or scan, cleans up temporary acquisition workspaces, and exits back to PowerShell.
- **`[2] Raw CLI Mode`**: registers a temporary `global:initscope` function (and `global:initscope-unload` helper) in the current PowerShell session and immediately returns to your real PowerShell prompt.
  - Multiple sequential commands work normally (`initscope --help`, `initscope scan .`, `initscope history`, etc.).
  - Arguments, quoting, stdout, stderr, current working directory, and `$LASTEXITCODE` are preserved.
  - Existing non-InitScope `initscope` commands are detected and never silently overwritten.
  - Ctrl+C interrupts only the active InitScope command; an idle PowerShell session stays open and retains normal PowerShell behavior.
  - Run `initscope-unload` to remove the temporary functions sooner, or simply close the PowerShell window.
- **`[3] Exit`**: exits cleanly without launching InitScope or registering session functions.

## Manual Ctrl+C Verification Procedure

Automated tests (`tests/launcher/launcher.test.ts` + `tests/helpers/conpty-ctrlc.ps1`) exercise real Win32 ConPTY Ctrl+C (`0x03`) delivery on both Windows PowerShell 5.1 and PowerShell 7.x. To confirm manually on a real interactive Windows console (including during Phase 16 clean-VM acceptance):

1. Open a normal Windows PowerShell 5.1 or PowerShell 7.x terminal (no admin required).
2. Run `launcher.ps1` and select **`[2] Raw CLI Mode`**.
3. Run `initscope --interactive`, wait for the main menu, and press **Ctrl+C**.
   - Confirm InitScope exits cleanly back to the PowerShell prompt with `$LASTEXITCODE` equal to `130`.
4. Run `initscope --version` and confirm the version prints cleanly (`$LASTEXITCODE` equal to `0`).
5. Run a long-running native command in the same session (for example, `& $global:__InitScopeSessionState.RuntimeExe -e "setInterval(() => {}, 1000)"`) and press **Ctrl+C**.
   - Confirm the child process stops, the PowerShell session stays open, and `initscope --version` still succeeds.
6. Press **Ctrl+C** at the idle PowerShell prompt and confirm normal PowerShell prompt behavior is unchanged (the session does not close).
7. Run `initscope-unload` and confirm `Get-Command initscope -ErrorAction SilentlyContinue` returns nothing.

## Signing Boundary & Release Integrity Runbook

- **Automated tests** use ephemeral per-test RSA-2048 keypairs injected via explicit test-only parameters (`-TestPublicKeyModulusBase64Url` / `-TestPublicKeyExponentBase64Url` / `-TestPublicKeyId`, `-TestTrustedKeysJson`, `-TestRevokedKeyIds`, `-AllowLoopbackForTesting`). No production private or public key is committed.
- **Production release setup, key rotation, revocation, attestation verification, and owner clean-VM acceptance:** see [../packaging/RELEASE_INTEGRITY.md](../packaging/RELEASE_INTEGRITY.md).

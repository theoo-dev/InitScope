<#
.SYNOPSIS
    InitScope portable Windows PowerShell bootstrapper.

.DESCRIPTION
    Resolves an approved InitScope alpha release, verifies its signed release
    manifest and artifact SHA-256 hash, caches it under %LOCALAPPDATA%\InitScope,
    and offers Interactive Mode, Raw CLI Mode (temporary session function), or Exit.

    Compatible with Windows PowerShell 5.1 and PowerShell 7.x.
    Requires no administrator privileges, no permanent PATH edits, no $PROFILE
    edits, no execution-policy changes, no nested PowerShell sessions, and no
    separately installed Node.js, npm, or Git.
#>
[CmdletBinding()]
param(
    [Parameter()]
    [string]$CacheRoot = $(if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
            Join-Path $env:LOCALAPPDATA 'InitScope'
        }
        else {
            Join-Path ([System.IO.Path]::GetTempPath()) 'InitScope'
        }),

    [Parameter()]
    [string]$ReleasesApiUrl = 'https://api.github.com/repos/theoo-dev/InitScope/releases?per_page=30',

    [Parameter()]
    [string]$Mode = '',

    [Parameter()]
    [switch]$ForceRegister,

    [Parameter()]
    [switch]$OfflineOnly,

    # Phase 15/16 test-only parameters. Production trust key pinning is performed by the owner.
    [Parameter()]
    [string]$TestPublicKeyModulusBase64Url = '',

    [Parameter()]
    [string]$TestPublicKeyExponentBase64Url = '',

    [Parameter()]
    [string]$TestPublicKeyId = 'test-alpha-key-1',

    [Parameter()]
    [string]$TestTrustedKeysJson = '',

    [Parameter()]
    [string[]]$TestRevokedKeyIds = @(),

    [Parameter()]
    [switch]$AllowLoopbackForTesting
)

# Execute the launcher inside an isolated child scriptblock so invoking via
# `irm ... | iex` never mutates the caller session's $ErrorActionPreference,
# Set-StrictMode, or leaks internal helper functions/variables.
& {
    param(
        [string]$LauncherCacheRoot,
        [string]$LauncherReleasesApiUrl,
        [string]$LauncherMode,
        [bool]$LauncherForceRegister,
        [bool]$LauncherOfflineOnly,
        [string]$LauncherTestModulus,
        [string]$LauncherTestExponent,
        [string]$LauncherTestKeyId,
        [string]$LauncherTestTrustedKeysJson,
        [string[]]$LauncherTestRevokedKeyIds,
        [bool]$LauncherAllowLoopback
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    # Ensure TLS 1.2 is enabled on Windows PowerShell 5.1 (.NET Framework 4.x).
    try {
        [System.Net.ServicePointManager]::SecurityProtocol =
        [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
    }
    catch {
        Write-Verbose "Could not update ServicePointManager.SecurityProtocol: $($_.Exception.Message)"
    }

    # Production trusted release-manifest signing public keys (keyId -> @{ n = '<base64url>'; e = '<base64url>' }).
    # Intentionally empty until the project owner generates the protected signing key and pins its public JWK.
    # The launcher fails closed when no active trusted verification key is configured.
    $TrustedReleaseKeys = @{
        'v0.1.0-alpha' = @{
            n = '7d2lxwkDwHPr7bjLLi2MjTOiVnIC3tgsrR9RfDFVtXisCQuFTnm4kc_eG0K6Dsg-S9cpQPLxsfgVfPJDoZPbCm6Z691MuFNooIxxl41DuwJ_hfTJIedQAyfrENsvklnUDYDTdgGfYAnlreVWbdzRhTGbKUkL-nk4hDmKNCUtcoqP-tqkJX5yzsj9kJyRM7yUC7CsYXnYv4DBxAxGgc1E3gcMLZ04bs18G8_KSwuJNG34kpN9EsHcKoBVd-oylxbU88JZoKtXDLr3PhCqYP5VogyfNiEfxu2ECzwPYB-xB5OuhpYzNz_82aNuIkLWhn4oIQmC6ZyBJ20z6fFvQhJNS_aiYqz1_xr0xUEkKbtkrqGBtYIrQik4qdcPvAP4wZQq7ngMpPh3Bk59ZIa1MGFX4ya6JZpbTViVEUub-hm6JKa5isOMg2Pm0NO7P5it3vHXAvlEb40gg0WoZyRWUCHbuzosYbFn1tjNzLl4Bw3r_r1RsvDzIreQzzY-Z9rpNRoigndmMaouiUe2GP4iFQ1hSsbxcrr-PbXmimQtOWc_UYhrWS7b0P_ii6zm2q96X-w_2JQzSLV4t25UrvQrrAWDaw8bbO3VrqdEG4vBCf4KisyjVKlvIDmTHK6POyXpQIfr__zKgSjXeY3HzO-a7eWdm4r2gMc4b0QxvHbpYx6n2pE'
            e = 'AQAB'
        }
    }


    # Explicitly revoked release signing key IDs. Keys listed here are always rejected even if cached.
    $RevokedReleaseKeyIds = @()

    $AllowedHttpsHosts = @(
        'api.github.com',
        'github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com'
    )
    $AlphaVersionPattern = '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha(?:\.(0|[1-9]\d*))?\z'
    $CommitShaPattern = '^(?:[0-9a-f]{40}|[0-9a-f]{64})\z'
    $Sha256Pattern = '^[0-9a-f]{64}\z'
    $KeyIdPattern = '^[a-z0-9][a-z0-9._-]{1,63}\z'
    $ArtifactFilenamePattern = '^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:exe|zip)\z'
    $EntryRelativePathPattern = '^[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:exe|cjs)\z'
    $ManifestAssetName = 'release-manifest.json'
    $SignatureAssetName = 'release-manifest.json.sig'
    $RuntimeNodeRelPath = 'runtime/node.exe'
    $RuntimeNodeRelWin = 'runtime\node.exe'
    $MaxManifestBytes = 1048576          # 1 MiB
    $MaxSignatureBytes = 65536           # 64 KiB
    $MaxArtifactBytes = 268435456        # 256 MiB
    $MaxZipEntries = 1000
    $MaxZipExpandedBytes = 536870912     # 512 MiB
    $MaxRedirects = 3
    $HttpTimeoutMs = 30000
    $LockTimeoutMs = 60000

    function ConvertFrom-Base64Url {
        param([Parameter(Mandatory = $true)][string]$Value)
        $normalized = $Value.Replace('-', '+').Replace('_', '/')
        switch ($normalized.Length % 4) {
            2 { $normalized += '==' }
            3 { $normalized += '=' }
            1 { throw 'Invalid base64url encoding length.' }
        }
        return [System.Convert]::FromBase64String($normalized)
    }

    function Get-ActiveVerificationKeySet {
        $rawKeys = @{}
        $revoked = @()
        $source = 'production-pinned'

        $hasSingleTestKey = (
            -not [string]::IsNullOrWhiteSpace($LauncherTestModulus) -or
            -not [string]::IsNullOrWhiteSpace($LauncherTestExponent)
        )
        $hasMultiTestKeys = -not [string]::IsNullOrWhiteSpace($LauncherTestTrustedKeysJson)

        if ($hasSingleTestKey -and $hasMultiTestKeys) {
            throw 'Specify either TestPublicKeyModulus/Exponent or TestTrustedKeysJson, not both.'
        }

        if ($hasMultiTestKeys) {
            $source = 'test-override'
            $parsedMap = $LauncherTestTrustedKeysJson | ConvertFrom-Json
            if ($null -eq $parsedMap) {
                throw 'TestTrustedKeysJson must be a non-empty JSON object.'
            }
            foreach ($prop in $parsedMap.PSObject.Properties) {
                $keyId = [string]$prop.Name
                if ($keyId -cnotmatch $KeyIdPattern) {
                    throw "Invalid key ID in TestTrustedKeysJson: $keyId"
                }
                $entry = $prop.Value
                if ($null -eq $entry -or
                    [string]::IsNullOrWhiteSpace([string]$entry.n) -or
                    [string]::IsNullOrWhiteSpace([string]$entry.e)) {
                    throw "Invalid JWK entry for key ID '$keyId' in TestTrustedKeysJson."
                }
                $rawKeys[$keyId] = @{
                    Modulus  = (ConvertFrom-Base64Url -Value ([string]$entry.n))
                    Exponent = (ConvertFrom-Base64Url -Value ([string]$entry.e))
                }
            }
            $revoked = @($LauncherTestRevokedKeyIds)
        }
        elseif ($hasSingleTestKey) {
            if ([string]::IsNullOrWhiteSpace($LauncherTestModulus) -or
                [string]::IsNullOrWhiteSpace($LauncherTestExponent)) {
                throw 'Both TestPublicKeyModulusBase64Url and TestPublicKeyExponentBase64Url must be supplied together.'
            }
            if ($LauncherTestKeyId -cnotmatch $KeyIdPattern) {
                throw "Invalid TestPublicKeyId: $LauncherTestKeyId"
            }
            $source = 'test-override'
            $rawKeys[$LauncherTestKeyId] = @{
                Modulus  = (ConvertFrom-Base64Url -Value $LauncherTestModulus)
                Exponent = (ConvertFrom-Base64Url -Value $LauncherTestExponent)
            }
            $revoked = @($LauncherTestRevokedKeyIds)
        }
        else {
            foreach ($keyId in $TrustedReleaseKeys.Keys) {
                $entry = $TrustedReleaseKeys[$keyId]
                $rawKeys[[string]$keyId] = @{
                    Modulus  = (ConvertFrom-Base64Url -Value ([string]$entry.n))
                    Exponent = (ConvertFrom-Base64Url -Value ([string]$entry.e))
                }
            }
            $revoked = @($RevokedReleaseKeyIds)
        }

        if ($rawKeys.Count -eq 0) {
            throw 'Release manifest verification public key is not configured. Configure and pin the official signing public key before launching release artifacts.'
        }

        $activeKeys = @{}
        foreach ($keyId in $rawKeys.Keys) {
            if ($revoked -ccontains $keyId) {
                continue
            }
            $activeKeys[$keyId] = $rawKeys[$keyId]
        }

        if ($activeKeys.Count -eq 0) {
            throw 'All configured trusted release signing keys are revoked; refusing to launch release artifacts.'
        }

        return @{
            ActiveKeys    = $activeKeys
            RevokedKeyIds = $revoked
            Source        = $source
        }
    }

    function Test-AllowedUri {
        param([Parameter(Mandatory = $true)][Uri]$Uri)

        if (-not $Uri.IsAbsoluteUri) {
            throw "Rejected non-absolute release URL: $($Uri.OriginalString)"
        }
        if (-not [string]::IsNullOrEmpty($Uri.UserInfo)) {
            throw 'Rejected release URL containing embedded credentials.'
        }

        $hostLower = $Uri.Host.ToLowerInvariant()
        if ($LauncherAllowLoopback) {
            $isLoopback = ($hostLower -eq '127.0.0.1' -or $hostLower -eq 'localhost' -or $hostLower -eq '::1' -or $hostLower -eq '[::1]')
            if ($isLoopback -and ($Uri.Scheme -eq 'http' -or $Uri.Scheme -eq 'https')) {
                return
            }
        }

        if ($Uri.Scheme -ne 'https') {
            throw "Rejected non-HTTPS release URL: $($Uri.Scheme)://$hostLower"
        }
        if (-not $Uri.IsDefaultPort) {
            throw "Rejected release URL with non-default HTTPS port: $($Uri.Port)"
        }
        if ($AllowedHttpsHosts -notcontains $hostLower) {
            throw "Rejected release URL host not in allowlist: $hostLower"
        }
    }

    function Resolve-RedirectUri {
        param(
            [Parameter(Mandatory = $true)][Uri]$BaseUri,
            [Parameter(Mandatory = $true)][System.Net.HttpWebResponse]$Response
        )
        $location = $Response.Headers['Location']
        if ([string]::IsNullOrWhiteSpace($location)) {
            throw "HTTP redirect ($([int]$Response.StatusCode)) missing Location header."
        }
        return New-Object System.Uri($BaseUri, $location)
    }

    function Read-BoundedHttpStream {
        param(
            [Parameter(Mandatory = $true)][System.IO.Stream]$SourceStream,
            [Parameter(Mandatory = $true)][System.IO.Stream]$TargetStream,
            [Parameter(Mandatory = $true)][int64]$MaxBytes,
            [Parameter(Mandatory = $true)][string]$Label
        )
        $buffer = New-Object byte[] 65536
        [int64]$totalBytes = 0
        while (($read = $SourceStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $totalBytes += $read
            if ($totalBytes -gt $MaxBytes) {
                throw "$Label exceeds maximum allowed size ($MaxBytes bytes)."
            }
            $TargetStream.Write($buffer, 0, $read)
        }
        return $totalBytes
    }

    function Invoke-InitScopeHttpDownload {
        param(
            [Parameter(Mandatory = $true)][string]$Url,
            [Parameter(Mandatory = $true)][int64]$MaxBytes,
            [Parameter()][string]$DestinationPath = '',
            [Parameter()][string]$Accept = '*/*'
        )

        $currentUri = [Uri]$Url
        for ($hop = 0; $hop -le $MaxRedirects; $hop++) {
            Test-AllowedUri -Uri $currentUri

            $request = [System.Net.HttpWebRequest]::Create($currentUri)
            $request.Method = 'GET'
            $request.AllowAutoRedirect = $false
            $request.Timeout = $HttpTimeoutMs
            $request.ReadWriteTimeout = $HttpTimeoutMs
            $request.UserAgent = 'InitScope-Launcher/1.0'
            $request.Accept = $Accept

            $response = $null
            try {
                $response = [System.Net.HttpWebResponse]$request.GetResponse()
            }
            catch [System.Net.WebException] {
                if ($null -ne $_.Exception.Response) {
                    $errorResponse = [System.Net.HttpWebResponse]$_.Exception.Response
                    try {
                        $statusCode = [int]$errorResponse.StatusCode
                        if ($statusCode -in @(301, 302, 303, 307, 308)) {
                            $currentUri = Resolve-RedirectUri -BaseUri $currentUri -Response $errorResponse
                            continue
                        }
                        throw "HTTP request failed with status $statusCode for $($currentUri.Host)."
                    }
                    finally {
                        $errorResponse.Close()
                    }
                }
                throw "Network error accessing $($currentUri.Host): $($_.Exception.Message)"
            }

            try {
                $statusCode = [int]$response.StatusCode
                if ($statusCode -in @(301, 302, 303, 307, 308)) {
                    $currentUri = Resolve-RedirectUri -BaseUri $currentUri -Response $response
                    continue
                }
                if ($statusCode -lt 200 -or $statusCode -ge 300) {
                    throw "HTTP request failed with status $statusCode for $($currentUri.Host)."
                }

                if ($response.ContentLength -gt $MaxBytes) {
                    throw "Remote response exceeds maximum allowed size ($MaxBytes bytes)."
                }

                $stream = $response.GetResponseStream()
                try {
                    if (-not [string]::IsNullOrWhiteSpace($DestinationPath)) {
                        $fileStream = [System.IO.File]::Open($DestinationPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
                        try {
                            return Read-BoundedHttpStream -SourceStream $stream -TargetStream $fileStream -MaxBytes $MaxBytes -Label 'Downloaded file'
                        }
                        finally {
                            $fileStream.Dispose()
                        }
                    }
                    else {
                        $memoryStream = New-Object System.IO.MemoryStream
                        try {
                            $null = Read-BoundedHttpStream -SourceStream $stream -TargetStream $memoryStream -MaxBytes $MaxBytes -Label 'Remote response'
                            return , $memoryStream.ToArray()
                        }
                        finally {
                            $memoryStream.Dispose()
                        }
                    }
                }
                finally {
                    if ($null -ne $stream) {
                        $stream.Dispose()
                    }
                }
            }
            finally {
                if ($null -ne $response) {
                    $response.Close()
                }
            }
        }

        throw "Too many HTTP redirects (maximum $MaxRedirects)."
    }

    function Parse-AlphaVersion {
        param([Parameter(Mandatory = $true)][string]$RawVersion)

        $trimmed = $RawVersion.Trim()
        if ($trimmed.StartsWith('v', [System.StringComparison]::Ordinal)) {
            $trimmed = $trimmed.Substring(1)
        }

        $match = [regex]::Match($trimmed, $AlphaVersionPattern)
        if (-not $match.Success) {
            return $null
        }

        $hasIndex = $match.Groups[4].Success
        return @{
            Version    = $trimmed
            Major      = [int]$match.Groups[1].Value
            Minor      = [int]$match.Groups[2].Value
            Patch      = [int]$match.Groups[3].Value
            HasAlphaId = $hasIndex
            AlphaIndex = $(if ($hasIndex) { [int]$match.Groups[4].Value } else { -1 })
        }
    }

    function Compare-AlphaVersions {
        param(
            [Parameter(Mandatory = $true)][hashtable]$Left,
            [Parameter(Mandatory = $true)][hashtable]$Right
        )
        if ($Left.Major -ne $Right.Major) { return [Math]::Sign($Left.Major - $Right.Major) }
        if ($Left.Minor -ne $Right.Minor) { return [Math]::Sign($Left.Minor - $Right.Minor) }
        if ($Left.Patch -ne $Right.Patch) { return [Math]::Sign($Left.Patch - $Right.Patch) }
        if ($Left.HasAlphaId -ne $Right.HasAlphaId) {
            return $(if ($Left.HasAlphaId) { 1 } else { -1 })
        }
        if ($Left.AlphaIndex -ne $Right.AlphaIndex) {
            return [Math]::Sign($Left.AlphaIndex - $Right.AlphaIndex)
        }
        return 0
    }

    function Find-MatchingSigningKeyId {
        param(
            [Parameter(Mandatory = $true)][byte[]]$ManifestBytes,
            [Parameter(Mandatory = $true)][string]$SignatureBase64,
            [Parameter(Mandatory = $true)][hashtable]$KeySet
        )

        if ([string]::IsNullOrWhiteSpace($SignatureBase64)) {
            return $null
        }

        try {
            $signatureBytes = [System.Convert]::FromBase64String($SignatureBase64.Trim())
        }
        catch {
            return $null
        }

        foreach ($keyId in $KeySet.ActiveKeys.Keys) {
            if ($KeySet.RevokedKeyIds -ccontains $keyId) {
                continue
            }
            $keyEntry = $KeySet.ActiveKeys[$keyId]
            $rsaParams = New-Object System.Security.Cryptography.RSAParameters
            $rsaParams.Modulus = $keyEntry.Modulus
            $rsaParams.Exponent = $keyEntry.Exponent

            $rsa = $null
            try {
                # Use RSACryptoServiceProvider on Windows PowerShell 5.1 (.NET Framework)
                # and RSA.Create() on PowerShell 7.x (.NET Core / .NET 8+).
                if ($PSVersionTable.PSEdition -eq 'Core') {
                    $rsa = [System.Security.Cryptography.RSA]::Create()
                }
                else {
                    $rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider
                }
                $rsa.ImportParameters($rsaParams)
                $valid = $rsa.VerifyData(
                    $ManifestBytes,
                    $signatureBytes,
                    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
                    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
                )
                if ($valid) {
                    return [string]$keyId
                }
            }
            finally {
                if ($null -ne $rsa) {
                    $rsa.Dispose()
                }
            }
        }

        return $null
    }

    function Get-StreamSha256Hex {
        param([Parameter(Mandatory = $true)][System.IO.Stream]$Stream)

        $sha = [System.Security.Cryptography.SHA256]::Create()
        try {
            $hashBytes = $sha.ComputeHash($Stream)
            return ([System.BitConverter]::ToString($hashBytes).Replace('-', '').ToLowerInvariant())
        }
        finally {
            $sha.Dispose()
        }
    }

    function Get-FileSha256Hex {
        param([Parameter(Mandatory = $true)][string]$FilePath)

        $stream = [System.IO.File]::OpenRead($FilePath)
        try {
            return Get-StreamSha256Hex -Stream $stream
        }
        finally {
            $stream.Dispose()
        }
    }

    function Assert-ValidReleaseManifest {
        param(
            [Parameter(Mandatory = $true)]$Manifest,
            [Parameter(Mandatory = $true)][string]$ExpectedVersion,
            [Parameter(Mandatory = $true)][string]$ExpectedKeyId,
            [Parameter()][AllowEmptyCollection()][string[]]$RevokedKeyIds = @()
        )

        $requiredTop = @('schemaVersion', 'version', 'channel', 'commit', 'platform', 'arch', 'signingKeyId', 'artifact')
        $propNames = @($Manifest.PSObject.Properties | ForEach-Object { $_.Name })
        foreach ($name in $requiredTop) {
            if ($propNames -cnotcontains $name) {
                throw "Release manifest is missing required property: $name"
            }
        }
        foreach ($name in $propNames) {
            if ($requiredTop -cnotcontains $name) {
                throw "Release manifest contains unexpected property: $name"
            }
        }

        if (-not ($Manifest.schemaVersion -is [string]) -or $Manifest.schemaVersion -cne '1.0') {
            throw "Unsupported release manifest schemaVersion: $($Manifest.schemaVersion)"
        }
        if (-not ($Manifest.channel -is [string]) -or $Manifest.channel -cne 'alpha') {
            throw "Unsupported release channel in manifest: $($Manifest.channel)"
        }
        if (-not ($Manifest.platform -is [string]) -or $Manifest.platform -cne 'win32' -or
            -not ($Manifest.arch -is [string]) -or $Manifest.arch -cne 'x64') {
            throw "Unsupported release target in manifest: $($Manifest.platform)/$($Manifest.arch)"
        }
        if (-not ($Manifest.version -is [string]) -or $Manifest.version -cne $ExpectedVersion) {
            throw "Manifest version ($($Manifest.version)) does not match selected release ($ExpectedVersion)."
        }
        if ($null -eq (Parse-AlphaVersion -RawVersion $Manifest.version)) {
            throw "Manifest version is not an eligible alpha semver: $($Manifest.version)"
        }
        if (-not ($Manifest.commit -is [string]) -or $Manifest.commit -cnotmatch $CommitShaPattern) {
            throw 'Manifest commit SHA is invalid.'
        }
        if (-not ($Manifest.signingKeyId -is [string]) -or $Manifest.signingKeyId -cnotmatch $KeyIdPattern) {
            throw 'Manifest signingKeyId is invalid.'
        }
        if ($RevokedKeyIds -ccontains $Manifest.signingKeyId) {
            throw "Release manifest signing key '$($Manifest.signingKeyId)' has been revoked."
        }
        if ($Manifest.signingKeyId -cne $ExpectedKeyId) {
            throw "Release manifest signingKeyId ($($Manifest.signingKeyId)) does not match verifying key ($ExpectedKeyId)."
        }

        $artifact = $Manifest.artifact
        if ($null -eq $artifact) {
            throw 'Release manifest artifact descriptor is missing.'
        }
        $artifactProps = @($artifact.PSObject.Properties | ForEach-Object { $_.Name })
        $allowedArtifactProps = @('filename', 'kind', 'entryRelativePath', 'size', 'sha256')
        foreach ($name in @('filename', 'kind', 'size', 'sha256')) {
            if ($artifactProps -cnotcontains $name) {
                throw "Release manifest artifact is missing required property: $name"
            }
        }
        foreach ($name in $artifactProps) {
            if ($allowedArtifactProps -cnotcontains $name) {
                throw "Release manifest artifact contains unexpected property: $name"
            }
        }

        if (-not ($artifact.filename -is [string])) {
            throw 'Release manifest artifact filename must be a string.'
        }
        $filename = $artifact.filename
        if ($filename -cnotmatch $ArtifactFilenamePattern -or $filename.Contains('..') -or $filename.Contains('/') -or $filename.Contains('\')) {
            throw "Release manifest artifact filename is invalid: $filename"
        }

        if (-not ($artifact.kind -is [string])) {
            throw 'Release manifest artifact kind must be a string.'
        }
        $kind = $artifact.kind
        if ($kind -ceq 'exe') {
            if (-not $filename.EndsWith('.exe', [System.StringComparison]::Ordinal)) {
                throw "Executable artifact filename must end with .exe: $filename"
            }
            if ($artifactProps -ccontains 'entryRelativePath') {
                throw 'Executable artifact manifest must not specify entryRelativePath.'
            }
        }
        elseif ($kind -ceq 'zip') {
            if (-not $filename.EndsWith('.zip', [System.StringComparison]::Ordinal)) {
                throw "ZIP artifact filename must end with .zip: $filename"
            }
            if ($artifactProps -cnotcontains 'entryRelativePath') {
                throw 'ZIP artifact manifest must specify entryRelativePath.'
            }
            if (-not ($artifact.entryRelativePath -is [string])) {
                throw 'ZIP artifact entryRelativePath must be a string.'
            }
            $entryRel = $artifact.entryRelativePath
            if ($entryRel -cnotmatch $EntryRelativePathPattern -or $entryRel.Contains('..') -or $entryRel.Contains('\') -or $entryRel.StartsWith('/', [System.StringComparison]::Ordinal)) {
                throw "Invalid entryRelativePath in release manifest: $entryRel"
            }
        }
        else {
            throw "Unsupported artifact kind in release manifest: $kind"
        }

        $sizeValue = $artifact.size
        if ($null -eq $sizeValue -or -not ($sizeValue -is [int] -or $sizeValue -is [long])) {
            throw 'Release manifest artifact size must be an integer.'
        }
        [int64]$size = [int64]$sizeValue
        if ($size -le 0 -or $size -gt $MaxArtifactBytes) {
            throw "Release manifest artifact size out of allowed bounds: $size"
        }

        if (-not ($artifact.sha256 -is [string]) -or $artifact.sha256 -cnotmatch $Sha256Pattern) {
            throw 'Release manifest artifact sha256 is invalid.'
        }
    }

    function Assert-ValidArtifactFile {
        param(
            [Parameter(Mandatory = $true)][string]$ArtifactPath,
            [Parameter(Mandatory = $true)]$ArtifactManifest
        )

        if (-not (Test-Path -LiteralPath $ArtifactPath -PathType Leaf)) {
            throw "Artifact file is missing: $($ArtifactManifest.filename)"
        }

        $fileInfo = Get-Item -LiteralPath $ArtifactPath
        [int64]$expectedSize = [int64]$ArtifactManifest.size
        if ($fileInfo.Length -ne $expectedSize) {
            throw "Artifact size mismatch for $($ArtifactManifest.filename): expected $expectedSize bytes, got $($fileInfo.Length) bytes."
        }

        $actualHash = Get-FileSha256Hex -FilePath $ArtifactPath
        $expectedHash = [string]$ArtifactManifest.sha256
        if ($actualHash -cne $expectedHash) {
            throw "Artifact SHA-256 verification failed for $($ArtifactManifest.filename)."
        }
    }

    function Expand-SafeZipArchive {
        param(
            [Parameter(Mandatory = $true)][string]$ZipPath,
            [Parameter(Mandatory = $true)][string]$DestinationDir
        )

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $fullDest = [System.IO.Path]::GetFullPath($DestinationDir)
        $destPrefix = $fullDest.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        [System.IO.Directory]::CreateDirectory($fullDest) | Out-Null

        $archive = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
        try {
            if ($archive.Entries.Count -gt $MaxZipEntries) {
                throw "ZIP archive exceeds maximum entry count ($MaxZipEntries)."
            }

            [int64]$declaredExpanded = 0
            $seenPaths = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)

            # Pass 1: validate every entry before extracting anything.
            foreach ($entry in $archive.Entries) {
                $rawName = $entry.FullName
                if ([string]::IsNullOrEmpty($rawName)) {
                    throw 'ZIP archive contains an empty entry name.'
                }
                if ($rawName.Contains('\') -or $rawName.Contains(':') -or $rawName.StartsWith('/', [System.StringComparison]::Ordinal)) {
                    throw "ZIP archive contains an unsafe entry path: $rawName"
                }
                $segments = $rawName.Split('/')
                foreach ($seg in $segments) {
                    if ($seg -eq '..' -or $seg -eq '.') {
                        throw "ZIP archive contains a path traversal entry: $rawName"
                    }
                }
                if ($rawName.EndsWith('/', [System.StringComparison]::Ordinal)) {
                    continue
                }

                # Reject Unix symlink entries if external attributes indicate S_IFLNK (0xA000).
                $unixMode = ($entry.ExternalAttributes -shr 16) -band 0xF000
                if ($unixMode -eq 0xA000) {
                    throw "ZIP archive contains a symlink entry: $rawName"
                }

                $targetPath = [System.IO.Path]::GetFullPath((Join-Path $fullDest ($rawName.Replace('/', [System.IO.Path]::DirectorySeparatorChar))))
                if (-not $targetPath.StartsWith($destPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                    throw "ZIP archive entry escapes extraction root: $rawName"
                }
                if (-not $seenPaths.Add($targetPath)) {
                    throw "ZIP archive contains duplicate or colliding entry path: $rawName"
                }

                $declaredExpanded += [int64]$entry.Length
                if ($declaredExpanded -gt $MaxZipExpandedBytes) {
                    throw "ZIP archive exceeds maximum expanded size ($MaxZipExpandedBytes bytes)."
                }
            }

            # Pass 2: extract validated regular files while bounding actual decompressed bytes written.
            $buffer = New-Object byte[] 65536
            [int64]$actualExpanded = 0
            foreach ($entry in $archive.Entries) {
                if ($entry.FullName.EndsWith('/', [System.StringComparison]::Ordinal)) {
                    continue
                }
                $targetPath = [System.IO.Path]::GetFullPath((Join-Path $fullDest ($entry.FullName.Replace('/', [System.IO.Path]::DirectorySeparatorChar))))
                $parentDir = [System.IO.Path]::GetDirectoryName($targetPath)
                [System.IO.Directory]::CreateDirectory($parentDir) | Out-Null

                $entryStream = $entry.Open()
                try {
                    $outStream = [System.IO.File]::Open($targetPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
                    try {
                        while (($read = $entryStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                            $actualExpanded += $read
                            if ($actualExpanded -gt $MaxZipExpandedBytes) {
                                throw "Extracted ZIP contents exceed maximum expanded size ($MaxZipExpandedBytes bytes)."
                            }
                            $outStream.Write($buffer, 0, $read)
                        }
                    }
                    finally {
                        $outStream.Dispose()
                    }
                }
                finally {
                    $entryStream.Dispose()
                }
            }
        }
        finally {
            $archive.Dispose()
        }
    }

    function Test-CachedZipPayloadIntegrity {
        param(
            [Parameter(Mandatory = $true)][string]$ZipPath,
            [Parameter(Mandatory = $true)][string]$PayloadDir,
            [Parameter(Mandatory = $true)][string]$EntryRelativePath
        )

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
        try {
            $nodeEntry = $archive.GetEntry($RuntimeNodeRelPath)
            $appEntry = $archive.GetEntry($EntryRelativePath)
            if ($null -eq $nodeEntry -or $null -eq $appEntry) {
                return $false
            }

            foreach ($entry in $archive.Entries) {
                if ($entry.FullName.EndsWith('/', [System.StringComparison]::Ordinal)) {
                    continue
                }
                $targetPath = Join-Path $PayloadDir ($entry.FullName.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
                if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
                    return $false
                }
                $info = Get-Item -LiteralPath $targetPath
                if ($info.Length -ne [int64]$entry.Length) {
                    return $false
                }

                $expectedStream = $entry.Open()
                try {
                    $expectedHash = Get-StreamSha256Hex -Stream $expectedStream
                }
                finally {
                    $expectedStream.Dispose()
                }
                $actualHash = Get-FileSha256Hex -FilePath $targetPath
                if ($actualHash -cne $expectedHash) {
                    return $false
                }
            }
            return $true
        }
        catch {
            return $false
        }
        finally {
            $archive.Dispose()
        }
    }

    function Get-VerifiedCachedRelease {
        param(
            [Parameter(Mandatory = $true)][string]$VersionDir,
            [Parameter(Mandatory = $true)][string]$ExpectedVersion,
            [Parameter(Mandatory = $true)][hashtable]$KeySet
        )

        try {
            $manifestPath = Join-Path $VersionDir $ManifestAssetName
            $sigPath = Join-Path $VersionDir $SignatureAssetName
            if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf) -or
                -not (Test-Path -LiteralPath $sigPath -PathType Leaf)) {
                return $null
            }

            if ((Get-Item -LiteralPath $manifestPath).Length -gt $MaxManifestBytes -or
                (Get-Item -LiteralPath $sigPath).Length -gt $MaxSignatureBytes) {
                return $null
            }

            $manifestBytes = [System.IO.File]::ReadAllBytes($manifestPath)
            $sigText = [System.IO.File]::ReadAllText($sigPath, [System.Text.Encoding]::UTF8)

            $matchedKeyId = Find-MatchingSigningKeyId -ManifestBytes $manifestBytes -SignatureBase64 $sigText -KeySet $KeySet
            if ($null -eq $matchedKeyId) {
                return $null
            }

            $manifestText = [System.Text.Encoding]::UTF8.GetString($manifestBytes)
            $manifest = $manifestText | ConvertFrom-Json
            Assert-ValidReleaseManifest -Manifest $manifest -ExpectedVersion $ExpectedVersion -ExpectedKeyId $matchedKeyId -RevokedKeyIds $KeySet.RevokedKeyIds
            $artifactPath = Join-Path $VersionDir ([string]$manifest.artifact.filename)
            Assert-ValidArtifactFile -ArtifactPath $artifactPath -ArtifactManifest $manifest.artifact

            $kind = [string]$manifest.artifact.kind
            if ($kind -ceq 'exe') {
                return @{
                    Version      = $ExpectedVersion
                    Kind         = 'exe'
                    RuntimeExe   = $artifactPath
                    EntryPath    = ''
                    VersionDir   = $VersionDir
                    Commit       = [string]$manifest.commit
                    SigningKeyId = $matchedKeyId
                }
            }

            $payloadDir = Join-Path $VersionDir 'payload'
            $entryRel = [string]$manifest.artifact.entryRelativePath
            $entryRelWin = $entryRel.Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $entryFullPath = Join-Path $payloadDir $entryRelWin
            $runtimeExe = Join-Path $payloadDir $RuntimeNodeRelWin
            if (-not (Test-Path -LiteralPath $entryFullPath -PathType Leaf) -or
                -not (Test-Path -LiteralPath $runtimeExe -PathType Leaf)) {
                return $null
            }

            if (-not (Test-CachedZipPayloadIntegrity -ZipPath $artifactPath -PayloadDir $payloadDir -EntryRelativePath $entryRel)) {
                return $null
            }

            return @{
                Version      = $ExpectedVersion
                Kind         = 'zip'
                RuntimeExe   = $runtimeExe
                EntryPath    = $entryFullPath
                VersionDir   = $VersionDir
                Commit       = [string]$manifest.commit
                SigningKeyId = $matchedKeyId
            }
        }
        catch {
            return $null
        }
    }

    function Find-BestVerifiedCachedRelease {
        param(
            [Parameter(Mandatory = $true)][string]$ReleasesDir,
            [Parameter(Mandatory = $true)][hashtable]$KeySet
        )

        if (-not (Test-Path -LiteralPath $ReleasesDir -PathType Container)) {
            return $null
        }

        $best = $null
        $bestParsed = $null

        foreach ($dir in (Get-ChildItem -LiteralPath $ReleasesDir -Directory -ErrorAction SilentlyContinue)) {
            $parsed = Parse-AlphaVersion -RawVersion $dir.Name
            if ($null -eq $parsed -or $parsed.Version -cne $dir.Name) {
                continue
            }
            $verified = Get-VerifiedCachedRelease -VersionDir $dir.FullName -ExpectedVersion $parsed.Version -KeySet $KeySet
            if ($null -eq $verified) {
                continue
            }
            if ($null -eq $bestParsed -or (Compare-AlphaVersions -Left $parsed -Right $bestParsed) -gt 0) {
                $best = $verified
                $bestParsed = $parsed
            }
        }

        return $best
    }

    function Resolve-LatestEligibleAlphaRelease {
        param([Parameter(Mandatory = $true)][string]$ApiUrl)

        $rawBytes = Invoke-InitScopeHttpDownload -Url $ApiUrl -MaxBytes (5 * 1024 * 1024) -Accept 'application/vnd.github+json'
        if ($null -eq $rawBytes -or $rawBytes.Length -eq 0) {
            throw 'GitHub releases endpoint returned empty response.'
        }
        $jsonText = [System.Text.Encoding]::UTF8.GetString($rawBytes)
        $releases = $jsonText | ConvertFrom-Json

        if ($null -eq $releases) {
            throw 'GitHub releases endpoint returned empty response.'
        }

        # Normalize single-object ConvertFrom-Json result to array.
        $releaseList = @($releases)
        $bestRelease = $null
        $bestParsed = $null

        foreach ($rel in $releaseList) {
            if ($null -eq $rel) { continue }
            $propNames = @($rel.PSObject.Properties | ForEach-Object { $_.Name })
            if ($propNames -notcontains 'tag_name' -or $propNames -notcontains 'assets') { continue }
            if (($propNames -contains 'draft') -and $rel.draft -eq $true) { continue }
            if (($propNames -notcontains 'prerelease') -or $rel.prerelease -ne $true) { continue }

            $parsed = Parse-AlphaVersion -RawVersion ([string]$rel.tag_name)
            if ($null -eq $parsed) { continue }

            $assets = @($rel.assets)
            $manifestAsset = $null
            $sigAsset = $null
            $artifactAssets = @()

            foreach ($asset in $assets) {
                if ($null -eq $asset) { continue }
                $assetProps = @($asset.PSObject.Properties | ForEach-Object { $_.Name })
                if ($assetProps -notcontains 'name' -or $assetProps -notcontains 'browser_download_url') { continue }
                $assetName = [string]$asset.name
                if ($assetName -ceq $ManifestAssetName) {
                    $manifestAsset = $asset
                }
                elseif ($assetName -ceq $SignatureAssetName) {
                    $sigAsset = $asset
                }
                elseif ($assetName -cmatch $ArtifactFilenamePattern) {
                    $artifactAssets += $asset
                }
            }

            if ($null -eq $manifestAsset -or $null -eq $sigAsset -or $artifactAssets.Count -eq 0) {
                continue
            }

            if ($null -eq $bestParsed -or (Compare-AlphaVersions -Left $parsed -Right $bestParsed) -gt 0) {
                $bestParsed = $parsed
                $bestRelease = @{
                    Version        = $parsed.Version
                    ManifestAsset  = $manifestAsset
                    SignatureAsset = $sigAsset
                    ArtifactAssets = $artifactAssets
                }
            }
        }

        if ($null -eq $bestRelease) {
            throw 'No eligible non-draft alpha release with signed manifest assets was found.'
        }

        return $bestRelease
    }

    function Acquire-LockFile {
        param([Parameter(Mandatory = $true)][string]$LockPath)

        $deadline = [DateTime]::UtcNow.AddMilliseconds($LockTimeoutMs)
        while ($true) {
            try {
                return [System.IO.File]::Open($LockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
            }
            catch [System.IO.IOException] {
                if ([DateTime]::UtcNow -ge $deadline) {
                    throw "Timed out waiting for release cache lock: $LockPath"
                }
                Start-Sleep -Milliseconds 150
            }
        }
    }

    function Install-VerifiedRelease {
        param(
            [Parameter(Mandatory = $true)][hashtable]$ReleaseInfo,
            [Parameter(Mandatory = $true)][string]$CacheRootPath,
            [Parameter(Mandatory = $true)][hashtable]$KeySet
        )

        $releasesDir = Join-Path $CacheRootPath 'releases'
        $stagingRoot = Join-Path $CacheRootPath 'staging'
        $locksDir = Join-Path $CacheRootPath 'locks'
        [System.IO.Directory]::CreateDirectory($releasesDir) | Out-Null
        [System.IO.Directory]::CreateDirectory($stagingRoot) | Out-Null
        [System.IO.Directory]::CreateDirectory($locksDir) | Out-Null

        $version = $ReleaseInfo.Version
        $versionDir = Join-Path $releasesDir $version
        $lockPath = Join-Path $locksDir "$version.lock"
        $lockHandle = Acquire-LockFile -LockPath $lockPath

        $stagingDir = Join-Path $stagingRoot ("$version-$PID-" + [guid]::NewGuid().ToString('N'))
        try {
            # Double-check after acquiring the per-version lock so concurrent launches reuse the result.
            $existing = Get-VerifiedCachedRelease -VersionDir $versionDir -ExpectedVersion $version -KeySet $KeySet
            if ($null -ne $existing) {
                return $existing
            }

            [System.IO.Directory]::CreateDirectory($stagingDir) | Out-Null

            # 1. Download manifest and detached signature first.
            $manifestBytes = Invoke-InitScopeHttpDownload -Url ([string]$ReleaseInfo.ManifestAsset.browser_download_url) -MaxBytes $MaxManifestBytes
            if ($null -eq $manifestBytes -or $manifestBytes.Length -eq 0) {
                throw "Release manifest is empty for version $version."
            }
            $sigBytes = Invoke-InitScopeHttpDownload -Url ([string]$ReleaseInfo.SignatureAsset.browser_download_url) -MaxBytes $MaxSignatureBytes
            if ($null -eq $sigBytes -or $sigBytes.Length -eq 0) {
                throw "Release manifest signature verification failed for version $version (signature is empty)."
            }
            $sigText = [System.Text.Encoding]::UTF8.GetString($sigBytes)

            # 2. Verify manifest signature against active (non-revoked) trusted keys BEFORE trusting any field.
            $matchedKeyId = Find-MatchingSigningKeyId -ManifestBytes $manifestBytes -SignatureBase64 $sigText -KeySet $KeySet
            if ($null -eq $matchedKeyId) {
                throw "Release manifest signature verification failed for version $version."
            }

            $manifestText = [System.Text.Encoding]::UTF8.GetString($manifestBytes)
            $manifest = $manifestText | ConvertFrom-Json
            Assert-ValidReleaseManifest -Manifest $manifest -ExpectedVersion $version -ExpectedKeyId $matchedKeyId -RevokedKeyIds $KeySet.RevokedKeyIds

            $expectedFilename = [string]$manifest.artifact.filename
            $artifactAsset = $null
            foreach ($candidate in $ReleaseInfo.ArtifactAssets) {
                if ([string]$candidate.name -ceq $expectedFilename) {
                    $artifactAsset = $candidate
                    break
                }
            }
            if ($null -eq $artifactAsset) {
                throw "Release $version is missing expected allowlisted artifact asset: $expectedFilename"
            }

            # 3. Persist verified manifest + signature and download artifact into staging only.
            $stagingManifestPath = Join-Path $stagingDir $ManifestAssetName
            $stagingSigPath = Join-Path $stagingDir $SignatureAssetName
            $stagingArtifactPath = Join-Path $stagingDir $expectedFilename
            [System.IO.File]::WriteAllBytes($stagingManifestPath, $manifestBytes)
            [System.IO.File]::WriteAllText($stagingSigPath, $sigText, (New-Object System.Text.UTF8Encoding($false)))

            [int64]$expectedSize = [int64]$manifest.artifact.size
            $null = Invoke-InitScopeHttpDownload -Url ([string]$artifactAsset.browser_download_url) -MaxBytes $expectedSize -DestinationPath $stagingArtifactPath

            # 4. Verify downloaded artifact size and SHA-256 against the authenticated manifest.
            Assert-ValidArtifactFile -ArtifactPath $stagingArtifactPath -ArtifactManifest $manifest.artifact

            # 5. Extract ZIP payload safely inside staging when artifact is a portable runtime archive.
            if ([string]$manifest.artifact.kind -ceq 'zip') {
                $stagingPayloadDir = Join-Path $stagingDir 'payload'
                Expand-SafeZipArchive -ZipPath $stagingArtifactPath -DestinationDir $stagingPayloadDir
                $entryRelWin = ([string]$manifest.artifact.entryRelativePath).Replace('/', [System.IO.Path]::DirectorySeparatorChar)
                $entryPath = Join-Path $stagingPayloadDir $entryRelWin
                $runtimeExe = Join-Path $stagingPayloadDir $RuntimeNodeRelWin
                if (-not (Test-Path -LiteralPath $entryPath -PathType Leaf) -or
                    -not (Test-Path -LiteralPath $runtimeExe -PathType Leaf)) {
                    throw "Extracted archive is missing expected runtime entry point: $($manifest.artifact.entryRelativePath)"
                }
            }

            # 6. Atomically move verified staging directory into versioned cache (never replace a valid cache).
            if (Test-Path -LiteralPath $versionDir -PathType Container) {
                $rechecked = Get-VerifiedCachedRelease -VersionDir $versionDir -ExpectedVersion $version -KeySet $KeySet
                if ($null -ne $rechecked) {
                    return $rechecked
                }
                # Existing directory failed verification; quarantine it before replacing.
                $quarantineDir = Join-Path $stagingRoot ("corrupt-$version-" + [guid]::NewGuid().ToString('N'))
                [System.IO.Directory]::Move($versionDir, $quarantineDir)
                try {
                    Remove-Item -LiteralPath $quarantineDir -Recurse -Force -ErrorAction Stop
                }
                catch {
                    Write-Verbose "Best-effort quarantine cleanup failed for ${version}: $($_.Exception.Message)"
                }
            }

            [System.IO.Directory]::Move($stagingDir, $versionDir)
            $installed = Get-VerifiedCachedRelease -VersionDir $versionDir -ExpectedVersion $version -KeySet $KeySet
            if ($null -eq $installed) {
                throw "Post-install verification failed for cached version $version."
            }
            return $installed
        }
        finally {
            if (Test-Path -LiteralPath $stagingDir -PathType Container) {
                try {
                    Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction Stop
                }
                catch {
                    Write-Verbose "Best-effort staging cleanup failed for ${version}: $($_.Exception.Message)"
                }
            }
            if ($null -ne $lockHandle) {
                $lockHandle.Dispose()
            }
        }
    }

    function Resolve-VerifiedInitScopeRelease {
        param(
            [Parameter(Mandatory = $true)][string]$CacheRootPath,
            [Parameter(Mandatory = $true)][string]$ApiUrl,
            [Parameter(Mandatory = $true)][hashtable]$KeySet
        )

        $releasesDir = Join-Path $CacheRootPath 'releases'
        $cached = Find-BestVerifiedCachedRelease -ReleasesDir $releasesDir -KeySet $KeySet

        if ($LauncherOfflineOnly) {
            if ($null -ne $cached) {
                Write-Host "Notice: Offline mode enabled. Using verified cached version $($cached.Version)."
                return $cached
            }
            throw 'Offline mode requested and no verified cached InitScope release is available.'
        }

        try {
            $latest = Resolve-LatestEligibleAlphaRelease -ApiUrl $ApiUrl
            if ($null -ne $cached -and $cached.Version -ceq $latest.Version) {
                return $cached
            }
            $latestParsed = Parse-AlphaVersion -RawVersion $latest.Version
            if ($null -ne $cached) {
                $cachedParsed = Parse-AlphaVersion -RawVersion $cached.Version
                if ($null -ne $cachedParsed -and (Compare-AlphaVersions -Left $cachedParsed -Right $latestParsed) -ge 0) {
                    return $cached
                }
            }
            Write-Host "Downloading InitScope $($latest.Version)..."
            return Install-VerifiedRelease -ReleaseInfo $latest -CacheRootPath $CacheRootPath -KeySet $KeySet
        }
        catch {
            $reason = $_.Exception.Message
            if ($null -ne $cached) {
                Write-Host "Notice: Unable to obtain or verify a newer release ($reason). Using verified cached version $($cached.Version)."
                return $cached
            }
            throw "Unable to acquire a verified InitScope release and no verified cache exists. $reason"
        }
    }

    function Show-ModeSelector {
        Write-Host ''
        Write-Host '========================================'
        Write-Host '             InitScope'
        Write-Host '     Repository Readiness Scanner'
        Write-Host '========================================'
        Write-Host ''
        Write-Host '[1] Interactive Mode'
        Write-Host '    Guided scanning, findings, reports, and history.'
        Write-Host ''
        Write-Host '[2] Raw CLI Mode'
        Write-Host '    Use InitScope commands in this PowerShell session.'
        Write-Host ''
        Write-Host '[3] Exit'
        Write-Host ''

        while ($true) {
            Write-Host -NoNewline 'Select an option [1-3]: '
            $choice = [Console]::ReadLine()
            if ($null -eq $choice) {
                return '3'
            }
            $trimmed = $choice.Trim()
            if ($trimmed -eq '1' -or $trimmed -eq '2' -or $trimmed -eq '3') {
                return $trimmed
            }
            Write-Host "Invalid selection '$trimmed'. Please enter 1, 2, or 3."
        }
    }

    function Invoke-InitScopeInteractiveMode {
        param([Parameter(Mandatory = $true)][hashtable]$Release)

        if ($Release.Kind -ceq 'zip') {
            & $Release.RuntimeExe $Release.EntryPath '--interactive'
        }
        else {
            & $Release.RuntimeExe '--interactive'
        }
        return $LASTEXITCODE
    }

    function Register-InitScopeRawCliSession {
        param(
            [Parameter(Mandatory = $true)][hashtable]$Release,
            [Parameter(Mandatory = $true)][bool]$AllowOverwrite
        )

        $existingCommands = @(Get-Command -Name 'initscope' -All -ErrorAction SilentlyContinue)
        $existingState = Get-Variable -Name '__InitScopeSessionState' -Scope Global -ValueOnly -ErrorAction SilentlyContinue
        $managedUnmodified = $false
        if ($existingCommands.Count -eq 1 -and $null -ne $existingState -and $existingCommands[0].CommandType -eq 'Function') {
            $managedUnmodified = ($existingCommands[0].ScriptBlock.ToString() -ceq $existingState.FunctionBody)
        }

        if ($existingCommands.Count -gt 0 -and -not $managedUnmodified -and -not $AllowOverwrite) {
            $first = $existingCommands[0]
            $sourceLabel = if (-not [string]::IsNullOrWhiteSpace($first.Source)) { $first.Source } else { [string]$first.CommandType }
            Write-Host "Warning: An existing 'initscope' command was detected ($($first.CommandType): $sourceLabel)."
            Write-Host -NoNewline 'Replace it for this PowerShell session only? [y/N]: '
            $answer = [Console]::ReadLine()
            if ($null -eq $answer -or ($answer.Trim().ToLowerInvariant() -notin @('y', 'yes'))) {
                Write-Host "Aborted registering 'initscope' to avoid overwriting the existing command."
                return $false
            }
        }

        function global:initscope {
            $state = Get-Variable -Name '__InitScopeSessionState' -Scope Global -ValueOnly -ErrorAction SilentlyContinue
            if ($null -eq $state) {
                Write-Error 'InitScope session state is not initialized. Re-run the launcher to enable Raw CLI Mode.'
                $global:LASTEXITCODE = 2
                return
            }
            if ($state.Kind -ceq 'zip') {
                & $state.RuntimeExe $state.EntryPath @args
            }
            else {
                & $state.RuntimeExe @args
            }
        }

        function global:initscope-unload {
            # Note: PowerShell's Function: provider ignores Remove-Item 'Function:\global:...'.
            if (Test-Path -Path 'Function:\initscope') {
                Remove-Item -Path 'Function:\initscope' -Force
            }
            if (Test-Path -Path 'Function:\initscope-unload') {
                Remove-Item -Path 'Function:\initscope-unload' -Force
            }
            if (Test-Path -Path 'Variable:\global:__InitScopeSessionState') {
                Remove-Variable -Name '__InitScopeSessionState' -Scope Global -Force
            }
        }

        $registeredFn = Get-Command -Name 'initscope' -CommandType Function -ErrorAction Stop
        $global:__InitScopeSessionState = @{
            Version      = $Release.Version
            Kind         = $Release.Kind
            RuntimeExe   = $Release.RuntimeExe
            EntryPath    = $Release.EntryPath
            FunctionBody = $registeredFn.ScriptBlock.ToString()
            Managed      = $true
        }

        Write-Host ''
        Write-Host "InitScope $($Release.Version) Raw CLI Mode is ready for this session."
        Write-Host 'Try: initscope --help  |  initscope scan .  |  initscope-unload'
        Write-Host 'Ctrl+C interrupts an active InitScope command without closing this PowerShell session.'
        Write-Host 'Temporary functions are removed automatically when this PowerShell session closes.'
        return $true
    }

    # Main execution flow.
    $keySet = Get-ActiveVerificationKeySet
    $selectedRelease = Resolve-VerifiedInitScopeRelease -CacheRootPath $LauncherCacheRoot -ApiUrl $LauncherReleasesApiUrl -KeySet $keySet

    $selectedOption = ''
    if (-not [string]::IsNullOrWhiteSpace($LauncherMode)) {
        switch ($LauncherMode.Trim().ToLowerInvariant()) {
            '1' { $selectedOption = '1' }
            'interactive' { $selectedOption = '1' }
            '2' { $selectedOption = '2' }
            'raw' { $selectedOption = '2' }
            '3' { $selectedOption = '3' }
            'exit' { $selectedOption = '3' }
            default { throw "Invalid -Mode value '$LauncherMode'. Expected: interactive, raw, or exit." }
        }
    }
    else {
        $selectedOption = Show-ModeSelector
    }

    switch ($selectedOption) {
        '1' {
            $exitCode = Invoke-InitScopeInteractiveMode -Release $selectedRelease
            $global:LASTEXITCODE = $exitCode
            return
        }
        '2' {
            $registered = Register-InitScopeRawCliSession -Release $selectedRelease -AllowOverwrite $LauncherForceRegister
            if ($registered) {
                $global:LASTEXITCODE = 0
            }
            else {
                $global:LASTEXITCODE = 1
            }
            return
        }
        '3' {
            $global:LASTEXITCODE = 0
            return
        }
    }
} `
    -LauncherCacheRoot $CacheRoot `
    -LauncherReleasesApiUrl $ReleasesApiUrl `
    -LauncherMode $Mode `
    -LauncherForceRegister ([bool]$ForceRegister) `
    -LauncherOfflineOnly ([bool]$OfflineOnly) `
    -LauncherTestModulus $TestPublicKeyModulusBase64Url `
    -LauncherTestExponent $TestPublicKeyExponentBase64Url `
    -LauncherTestKeyId $TestPublicKeyId `
    -LauncherTestTrustedKeysJson $TestTrustedKeysJson `
    -LauncherTestRevokedKeyIds $TestRevokedKeyIds `
    -LauncherAllowLoopback ([bool]$AllowLoopbackForTesting)

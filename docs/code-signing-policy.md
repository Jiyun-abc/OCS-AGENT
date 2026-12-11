# Code Signing Policy

Last updated: 2026-12-09

Project: OCS AGENT (formerly OCS Desktop Community)  
Repository: <https://github.com/Jiyun-abc/ocs-desktop-community>  
Signing service: [SignPath Foundation](https://signpath.org/) / SignPath.io

## Current status

The SignPath Foundation application was not approved because the project does not yet have sufficient public visibility and external validation. Current releases are unsigned. This policy describes the intended signing process for future releases; until signing is enabled, users should verify `SHA256SUMS.txt` and, when available, GitHub build provenance attestations.

## Scope

This policy applies to Windows x64 release artifacts published by OCS AGENT:

- the NSIS installer executable;
- the application executable and other PE files inside the installer or portable ZIP.

The ZIP archive itself is a distribution container and does not carry an Authenticode signature. Users should verify the installer or the extracted application executable.

## Certificate and key protection

If the project is accepted into the SignPath Foundation program, code signing certificates will be provided by SignPath Foundation and issued in the name of SignPath Foundation. The private key is generated and stored in SignPath's Hardware Security Module (HSM). No project maintainer has access to the private key, and the key cannot be exported or used outside SignPath.io.

## Unsigned releases

While no signing certificate is available, release assets are published unsigned and accompanied by `SHA256SUMS.txt`. Users should verify the SHA256 hash and, for releases built after the attestation workflow was added, the GitHub build provenance attestation.

## Build process

Official release artifacts are built by the GitHub Actions workflow in `.github/workflows/release.yml` from a version tag on the public `main` branch of this repository. The workflow builds the application from source and, when signing is enabled, submits the resulting PE files to SignPath for signing.

Local development builds and artifacts built from modified source are not signed as official releases. Maintainers must not submit locally built artifacts for signing.

## Signing requests

Signing requests are submitted by the official release workflow. Each request is subject to the signing policy and approval configuration in SignPath. Only artifacts produced by the official workflow from this public repository are eligible for signing.

The project does not store code signing private keys, API tokens, or certificates in the repository. SignPath credentials are stored as encrypted GitHub Actions secrets.

## Verification

Users can verify a signed artifact on Windows:

```powershell
Get-AuthenticodeSignature ".\ocs-desktop-community-<version>-win-x64.exe" |
  Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
```

Or with the Windows SDK:

```powershell
signtool verify /pa /v ".\ocs-desktop-community-<version>-win-x64.exe"
```

A valid official release should report a valid Authenticode signature, a signer certificate issued through SignPath Foundation, and a timestamp countersignature.

## Revocation

If a signed artifact is built from unauthorized source, is compromised, or no longer represents the published source code, the maintainer will request certificate or artifact revocation through SignPath and remove the affected release from GitHub. A security advisory will be published when appropriate.

## Changes and contact

Changes to this policy are committed to this repository. Questions about signing can be raised in the repository issue tracker:

<https://github.com/Jiyun-abc/ocs-desktop-community/issues>

Security reports should use GitHub Security Advisories when available.

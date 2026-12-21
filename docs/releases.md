# Releasing Disk Atlas for macOS

The production pipeline packages a successful CI revision of the current main branch. It uses the existing GitHub Actions token to create the exact version tag and release. An already published version is not republished; there is no in-app updater. Linux builds and the separate ad hoc CI test ZIP are unchanged.

The release archive contains an Apple Silicon app with macOS 15 as its declared minimum. Do not advertise Intel or earlier macOS support from this workflow. Versioned Releases assets and their verified checksums are used for Homebrew, never a temporary Actions artifact.

## Signing and Homebrew setup

- The default release mode is `ad-hoc`. CI verifies the archive and its signature, but **ad hoc signing is not notarization**. The Homebrew cask clears the quarantine flag after install, so Gatekeeper does not block Homebrew installs. A ZIP downloaded in a browser can still be blocked on a clean Mac. Use a notarized release for standard Gatekeeper verification. macOS can still show its normal first-open confirmation, and CI does not exercise a clean-Mac launch.
- For Developer ID distribution, set the repository Actions variable `MACOS_RELEASE_SIGNING=notarized`. In the `macos-release` GitHub environment, configure `APPLE_CERTIFICATE` (base64 Developer ID Application .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_KEY` (App Store Connect key ID), `APPLE_API_ISSUER` and `APPLE_API_PRIVATE_KEY` (the contents of the .p8). Use a protected environment that permits releases from main. Enter credentials only in the GitHub environment. Missing, invalid or expired credentials fail the notarized job; it never downgrades to ad hoc. The app is built without those secrets, then signed with a temporary runner keychain, notarized, stapled and verified after extracting the production ZIP. See [Apple’s distribution guide](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
- A versioned release can be published without changing GitHub settings. CI checks that GitHub's uploaded archive digest equals the exact verified build and reports whether the new release is immutable, mutable, or unconfirmed. [Enable GitHub release immutability](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes) to stop anyone replacing a published archive. The tap does not require it: its pinned SHA-256 rejects a replaced archive. This setting only applies to future releases.
- The [Homebrew tap](https://github.com/VariableThe/homebrew-tap) polls stable releases every six hours. It checks the ZIP against GitHub's digest and `SHA256SUMS`, opens a PR changing only the version and SHA-256, test-installs it on Apple Silicon and merges it if everything passes. There are no cross-repository tokens.

## Publishing and recovery

- Merge the reviewed release code into main with a stable version matching `package.json`, `src-tauri/tauri.conf.json`, both Cargo manifests and the changelog. The first release uses the current version if one does not already exist. Update the version in a reviewed PR for subsequent releases.
- Wait for the Linux and macOS main checks for that exact commit. Production then runs automatically. If postponed by setup or superseded by another commit, run **Publish Disk Atlas for macOS** from main. It still checks that revision’s successful main run.
- If an upload is interrupted, inspect the tag and draft before trying again. Do not overwrite an asset or retarget a production tag. Correct a published mistake with a new reviewed version.
- To update Homebrew without waiting for the schedule, run **Sync releases** in the tap with the package `disk-atlas`.

# Releasing Disk Atlas for macOS

The production pipeline packages a successful CI revision of the current main branch. It uses the existing GitHub Actions token to create the exact version tag and release. An already published version is not republished; there is no in-app updater. Linux builds and the separate ad hoc CI test ZIP are unchanged.

The release archive contains an Apple Silicon app with macOS 15 as its declared minimum. Do not advertise Intel or earlier macOS support from this workflow. Versioned Releases assets and their verified checksums are used for Homebrew, never a temporary Actions artifact.

## Signing and Homebrew setup

- The default release mode is `ad-hoc`. CI verifies the archive and its signature, but **ad hoc signing is not notarization**. Homebrew installation only confirms the bundle can be placed in Applications; Gatekeeper can still block it from opening on a clean Mac. Neither workflow changes Gatekeeper or removes quarantine. Use a notarized release for standard Gatekeeper verification. macOS can still show its normal first-open confirmation, and CI does not exercise a clean-Mac launch.
- For Developer ID distribution, set the repository Actions variable `MACOS_RELEASE_SIGNING=notarized`. In the `macos-release` GitHub environment, configure `APPLE_CERTIFICATE` (base64 Developer ID Application .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_KEY` (App Store Connect key ID), `APPLE_API_ISSUER` and `APPLE_API_PRIVATE_KEY` (the contents of the .p8). Use a protected environment that permits releases from main. Enter credentials only in the GitHub environment. Missing, invalid or expired credentials fail the notarized job; it never downgrades to ad hoc. The app is built without those secrets, then signed with a temporary runner keychain, notarized, stapled and verified after extracting the production ZIP. See [Apple’s distribution guide](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
- A versioned release can be published without changing GitHub settings. CI checks that GitHub's uploaded archive digest equals the exact verified build and reports whether the new release is immutable, mutable, or unconfirmed. [Enable GitHub release immutability](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes) for subsequent unattended tap updates. This setting only applies to future releases.
- The separate [Homebrew tap](https://github.com/VariableThe/homebrew-tap) sync workflow accepts only immutable releases. It verifies the public archive’s SHA-256, smoke-installs it into a temporary directory on Apple Silicon, then proposes a PR. It needs permission to open PRs in its own repository. There are no cross-repository tokens. If GitHub holds the generated PR’s CI, approve the checks before reviewing and merging. Once the cask is in the tap’s main branch, use `brew install --cask variablethe/tap/disk-atlas` and later `brew upgrade --cask disk-atlas`.

## Publishing and recovery

- Merge the reviewed release code into main with a stable version matching `package.json`, `src-tauri/tauri.conf.json`, both Cargo manifests and the changelog. The first release uses the current version if one does not already exist. Update the version in a reviewed PR for subsequent releases.
- Wait for the Linux and macOS main checks for that exact commit. Production then runs automatically. If postponed by setup or superseded by another commit, run **Publish Disk Atlas for macOS** from main. It still checks that revision’s successful main run.
- If an upload is interrupted, inspect the tag and draft before trying again. Do not overwrite an asset or retarget a production tag. Correct a published mistake with a new reviewed version.
- For an immutable first release, run **Sync Disk Atlas** in the tap to propose the first cask immediately instead of waiting for its schedule.

## One-time manual first cask for a mutable release

If the first release was published without immutability, prepare a manually reviewed cask PR instead of relaxing the unattended checks.

1. Download the **original build** `SHA256SUMS` from the `disk-atlas-verified-macos` Actions artifact for the exact successful release build. Confirm it matches the digest printed by that run’s macOS build job before publication. Do not substitute the public release's own `SHA256SUMS` as the independent reference.
2. In an empty temporary directory, use the exact tag to retrieve the release metadata and public ZIP. For example (replace the tag in the first line):

```sh
tag=v0.4.5
gh api "repos/VariableThe/disk-atlas/releases/tags/$tag" > release.json
gh release download "$tag" --repo VariableThe/disk-atlas --pattern Disk-Atlas-macos-arm64.zip
```

3. From this source checkout run the helper with those files. It prints a cask only when the independent build checksum, exact GitHub asset link and digest, and actual ZIP bytes agree.

```sh
node scripts/release-metadata.mjs manual-cask "$tag" \
  /path/to/release.json /path/to/original-build/SHA256SUMS /path/to/Disk-Atlas-macos-arm64.zip
```

4. Put the result in `Casks/disk-atlas.rb` on a new tap branch, then run the normal macOS install and audit in the PR. Keep the public versioned release URL and SHA-256 in the cask. Never refer to the Actions artifact in the cask itself. Review before merging; an ad hoc package smoke test does not attest to a clean-Mac launch. For unattended future updates, enable immutability and publish the next reviewed version. Do not change the tap sync policy.

# Contributing

1. Work on a branch and open a focused pull request. Explain the user-visible result and identify platform differences.
2. Run `npm test`, `npm run icons`, `cargo test --manifest-path src-tauri/scanner/Cargo.toml`, and `cargo check --manifest-path src-tauri/Cargo.toml`.
3. Smoke-test the desktop picker, cancellation, malformed filenames, skipped paths, each map and one mounted-folder fixture on the affected platform. Use only temporary fixtures. See [the verification checklist](docs/testing.md).
4. Add a changelog entry and relevant tests. Wait for required checks and review before merging.

Do not include private paths, screenshots from a real machine, credentials, downloaded Pro source or licensed registry configuration in issues or pull requests.

Maintainers: see [the release workflow](docs/releases.md) before publishing or updating the Homebrew tap.

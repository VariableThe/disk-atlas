# Disk Atlas

Read [README.md](README.md) for product scope and [CONTRIBUTING.md](CONTRIBUTING.md) for verification and PR workflow. [Testing](docs/testing.md) contains the manual checks.

- `frontend/`: bundled local UI, model and original Canvas wave. Keep untrusted filenames as text.
- `src-tauri/`: native picker and scoped commands. No shell, arbitrary scan-path command, network discovery, file contents, deletes, or privilege escalation.
- `src-tauri/scanner/`: read-only traversal and temporary-fixture tests.
- `tests/`: dependency-free model tests and optional Chromium interaction test.

Preserve a clearly labelled synthetic preview. Never commit secret keys, private filenames or a downloaded React Bits Pro component into this repository.

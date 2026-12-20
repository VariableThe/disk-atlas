# Disk Atlas

A read-only disk explorer for macOS and Linux. Rust scans the filesystem; a local Tauri window shows where the space went. An original cobalt dither wave gives the dashboard its look without an external asset request.

## What it does

- Choose a folder or a volume and scan without administrator access. See progress, cancel, or rescan.
- Navigate with treemap, sunburst, icicle, bars and table views. Switch between allocated and logical size.
- Sort the largest files, search paths, filter by minimum size and see file age.
- Find **possible copies** by matching nonzero logical sizes. It does not hash or read file contents, so a match is not proof that files are identical.
- Stage files or folders in a session-only review list. Parent and child are never counted twice in the list. The app cannot delete, trash or move files.
- Revisit explicitly selected mounted shares from the session-only Tailscale mounts view. The OS manages connectivity and permissions.

## Try the UI

With Node.js 22+ installed, run `npm run preview` and open the printed localhost URL. Add `?demo=1` to land on the populated map. The browser preview is synthetic and cannot access your disk.

## Run the desktop app from source

1. Install a current stable Rust toolchain and the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for macOS or Linux. Node.js 22+ is used to generate app icons and run the frontend tests.
2. Run `npm run icons` from the repository root.
3. Run `cargo run --manifest-path src-tauri/Cargo.toml`.
4. For a platform package, install the supported [Tauri 2 CLI](https://v2.tauri.app/reference/cli/) and run `cargo tauri build` from the repository root.

No additional npm packages or credentials are needed for the included UI. The requested React Bits Pro Dither Wave is **not bundled**. See [the design notes](docs/design.md) for the licensed switch-in path. No Windows build is maintained.

## Tailscale-mounted shares

Connect to your tailnet and mount your authorized filesystem share through your operating system first. On the desktop, open **Tailscale mounts → Add mounted folder**, then select a folder **inside the mounted share**. The app remembers that folder until it closes. It binds rescans to the directory identity it originally opened; if it changed or was disconnected, reselect only after remounting. Disk Atlas does not discover devices, open network shares itself, install Tailscale, expose ports or store credentials. It consumes the mounted folder through ordinary filesystem reads.

## Scan behavior

Allocated size is filesystem-reported 512-byte blocks. Logical size is file length, with extra hard links excluded from both totals. Reflinks, compression, reserved space and snapshots can make allocation differ from actual space recoverable. The scan skips symbolic links, special files and nested filesystems. It reports errors and bounded partial results rather than probing with elevated privileges. Network/filesystem calls can delay cancellation until the OS returns control. App metadata is kept in memory; on-disk files and mounts are not modified.

See [contributing](CONTRIBUTING.md), [changelog](CHANGELOG.md) and [design notes](docs/design.md).

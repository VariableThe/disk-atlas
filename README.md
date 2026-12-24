# Disk Atlas

A read-only disk explorer for macOS and Linux. Rust scans the filesystem; a local Tauri window shows where the space went. An original cobalt dither wave gives the dashboard its look without an external asset request.

## What it does

- Scan the startup disk, scan your own Home on macOS, or choose a specific folder or mounted volume. See live progress, cancel, or rescan. The app uses your existing permissions.
- Reopen the last successful scan without reading the disk or share again. It is dated and marked **Previous scan**. Browse it or run an explicit rescan for today’s sizes.
- Navigate with treemap, sunburst, icicle, bars and table views. Switch between allocated and logical size.
- Sort the largest indexed files, search paths, filter by minimum size and see file age. On very large scans, extra entries contribute to totals without having individual rows.
- Find **possible copies** by matching nonzero logical sizes. It does not hash or read file contents, so a match is not proof that files are identical.
- Stage files or folders in a session-only review list. Parent and child are never counted twice in the list. The app cannot delete, trash or move files.
- Save up to 24 mounted folders in **Tailscale mounts** and revisit them after reopening Disk Atlas. The OS manages connectivity and permissions.
- Set the accent, background texture, motion, default map and size display in **Settings**. **Custom** offers a hue wheel, HSV, RGB and hex fields, a system color picker, and a screen eyedropper where the webview supports it. Display preferences are stored locally, with no account or tracking. Close scan details when you are done; scan limits remain visible.

## Try the UI

With Node.js 22+ installed, run `npm run preview` and open the printed localhost URL. Add `?demo=1` to land on the populated map. The browser preview is synthetic and cannot access your disk.

## Run the desktop app from source

1. Install a current stable Rust toolchain and the [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for macOS or Linux. Node.js 22+ is used to generate app icons and run the frontend tests.
2. Run `npm run icons` from the repository root.
3. Run `cargo run --manifest-path src-tauri/Cargo.toml`.
4. For a platform package, install the supported [Tauri 2 CLI](https://v2.tauri.app/reference/cli/) and run `cargo tauri build` from the repository root.

No additional npm packages or credentials are needed for the included UI. The requested React Bits Pro Dither Wave is **not bundled**. See [the design notes](docs/design.md) for the licensed switch-in path. No Windows build is maintained.

## Linux test package

The [Linux package workflow](https://github.com/VariableThe/disk-atlas/actions/workflows/linux-package-check.yml)
provides an **amd64 Debian test build** from successful runs. Sign in to GitHub,
open a run for the source revision you want, and download its
`Disk-Atlas-linux-amd64-test-…` artifact. Extract the ZIP and run
`sha256sum --check SHA256SUMS`; `SOURCE_COMMIT` identifies the checkout used
for the build. These artifacts expire after 14 days. They are verified on
Ubuntu 24.04 and are separate from GitHub Releases. Use the source build above
for other distributions and architectures.

## Android folder preview

The Android preview shares the maps and appearance of the desktop app, but it only scans a folder you grant through Android’s system picker. Choose a subfolder under local storage (for example, a folder in Documents or Pictures). It does not accept a whole storage volume, Android app-data areas, or cloud document providers. The preview requests no storage or network permission.

Android shows logical file sizes reported by the provider. It cannot see allocated blocks, protected app data, or whole-device usage. Unknown sizes and incomplete scans are reported, not inferred to be zero. You can rescan the same folder while the app is open; the grant and map are not stored for reopening. Desktop last-scan restoration and Tailscale bookmarks are unchanged.

Build this separate preview from source with Java 17, Android SDK 35, and an Android 8+ device or emulator with an updated System WebView. From the repository root: `cd android && ./gradlew :app:assembleDebug`. This is a debug test package, not a published Android release or a Windows port. See [Android’s Storage Access Framework](https://developer.android.com/training/data-storage/shared/documents-files) for the system picker’s boundaries.

## Tailscale-mounted shares

Mount your authorized share in Finder or your Linux file manager first. In **Tailscale mounts → Add mounted folder**, choose the folder on the share, not its parent. After the scan, Disk Atlas remembers it on this computer until you choose **Forget**. To scan once without saving a bookmark, use **Choose folder** instead.

Reopening Disk Atlas or viewing the list does not open, connect to or scan a share. Click **Scan** to check and read the selected folder. If the share is offline, its bookmark stays in the list. After rebooting the computer or remounting a volume, check that the right share is mounted and use **Add mounted folder** again if prompted. Confirming the same location updates its existing bookmark. A different path adds a new one. **Forget** works offline and never unmounts a volume or deletes files.

Only the native app stores bookmarks, in the owner-only `mounts/saved.json` under its app config directory. The local folder path includes the name used as its label, and the filesystem and boot-session identifiers help prevent an accidental scan of a replacement. The file is not encrypted; treat it as private. Credentials and connection settings are never saved. The most recent scan of a remembered share may be restored from local history while its bookmark is still saved. Forget removes the bookmark and tries to clear that share’s map from the local history. If cleanup fails, the map no longer opens from the forgotten bookmark and Disk Atlas tells you to try **Settings → Clear saved scan**. No share is contacted. The app never discovers devices, configures networking or gives itself additional access. If the list is invalid, the app leaves it untouched; ordinary scans still work.

## What "Scan this device" covers

**Scan this Mac** starts at the startup root and includes the verified local APFS **Mac Data** volume when available. It shows a separate **Home** branch for the current account, counted once, and includes readable **Users/Shared** without opening other profiles. **Show Home in map** jumps to that same indexed result; **Scan Home** starts a separate scan of only the current user's Home. Both quick scans use a standard local startup Home when available. For a custom or network Home, choose its folder explicitly.

Automatic Mac scans leave protected Home locations such as Desktop, Documents, Downloads, the user Library (including iCloud data), Trash and Photos library bundles unopened. This reduces permission requests but the displayed totals are limited to the places actually scanned. To scan a specific skipped folder, select that exact folder with **Choose folder**. macOS still controls access and the app never changes privacy settings. See [Apple's file access and consent guide](https://support.apple.com/en-tm/guide/security/secddd1d86a6/web).

Linux **Scan this device** stays on its startup root filesystem. Neither platform scans external disks, network mounts, other startup snapshots or other volume groups automatically. Choose a folder on another volume if you want to scan it separately.

## Scan behavior

Allocated size is filesystem-reported 512-byte blocks. Logical size is file length, with extra hard links excluded from both totals. Reflinks, compression, reserved space and snapshots can make allocation differ from actual space recoverable. The scan skips symbolic links, special files and nested filesystems outside the selected scope. There is **no folder-size or ordinary entry-count cutoff**. A bounded detail index keeps the window usable when you scan a large disk. Extra file and folder records roll into the nearest indexed folder; their bytes still count in totals. The interface says when entries were rolled up, and search, age, possible copies and largest-file lists include indexed names only. Unreadable paths, cancellation, deep directories and the extreme identity-tracking guard report partial coverage rather than probing with elevated privileges. Network/filesystem calls can delay cancellation until the OS returns control. The app only writes its own preferences, bookmarks and saved scan, never the files being scanned.

### Last scan on this device

The desktop app stores one bounded copy of the latest successful scan, including folder and file names, paths, sizes, dates and coverage notes, in its owner-only `scan-history/latest.json` under its app config directory. This private local file isn’t encrypted. File contents, credentials and review selections are not stored or sent anywhere. Partial scans still carry their coverage notices; a failed, cancelled or safety-limited scan does not replace the saved map.

Opening Disk Atlas reads the saved map only. It doesn’t open the source, grant permissions or scan in the background. **Rescan** is explicit. A folder chosen once requires the native picker again after relaunch; a remembered mount still goes through its existing volume and directory checks before any rescan. Items can’t be staged from the old map. Use **Settings → Clear saved scan** to remove the local history without changing the files on your disk.

See [contributing](CONTRIBUTING.md), [changelog](CHANGELOG.md) and [design notes](docs/design.md).

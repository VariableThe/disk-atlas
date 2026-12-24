# Verification

## Automated

- `npm test`: frontend accounting and chart layout, search, age, possible copy and review invariants.
- `cargo test --manifest-path src-tauri/scanner/Cargo.toml`: read-only fixtures for sparse files, hard links, permissions, link cycles, missing/replaced roots, bounded indexing, cancellation, and the Mac Home policy. The Mac fixtures use synthetic trees and an injected fake account; they do not access real Home or mount actual APFS volumes.
- `cargo check --manifest-path src-tauri/Cargo.toml`: native Tauri types and compile-time asset validation.
- `npm run test:browser`: optional UI test. Install `playwright-core` and Chromium into a separate test tool directory or point `PLAYWRIGHT_CORE` to its installed package and `CHROMIUM` to the executable. The Linux CI job also runs it and attaches synthetic startup, map and search screenshots. Before shipping UI changes, inspect both, especially the loaded Rings plot, arc legibility, wave visibility and aligned size/share columns. The browser checks that the rail, map and inspector have no separate fill or enclosing border, the same dither canvas spans the viewport, pointer and keyboard openings have a real intermediate wedge, a second click/back/resize does not leave a stale layer, both motion settings suppress it, and the bundled variable font loads without an external request. It attaches synthetic midpoint and settled Rings screenshots. It uses localhost and mocked Tauri calls, not real device contents, and does not attest to a live native startup scan.

## Manual desktop acceptance

On macOS launch the packaged app, not the browser preview. Confirm the real close, minimize and zoom controls sit inside the dark header and retain their system actions. Drag by the brand or the empty strip, including in a narrow window; Search, Motion and Settings must remain clickable. Verify Linux still has its standard window decorations. Browser fixtures can test the layout inset, but not AppKit controls or window dragging.

Open Settings with the keyboard, change preferences, reopen the app, then reset. Check that Flat black stops the dither, Soft dither reduces it, and operating system reduced motion takes precedence. Close the skipped-items details and reopen them; the limited scan status should remain throughout. The screenshots include synthetic settings and custom-accent views. Verify keyboard hue and all numeric inputs stay in sync, invalid values do not replace a valid color, a custom color survives reload and switching presets, and reset restores Cobalt. Try both pure white and black in the packaged UI. The browser test stubs the eyedropper and exercises the unsupported fallback; it never samples the tester’s screen. Verify the system picker itself on a Mac and Linux webview.

Use a disposable directory containing nested folders, empty files, a sparse file, one duplicate-size pair, a hard link and a symlink that goes outside. Confirm the app requests only the selected directory and never follows the link. Compare allocated and logical totals with the fixture. Cancel while scanning a larger test tree. A protected folder should be noted without asking for administrator access.

Click Scan this Mac/device once and verify the picker does not open. Linux stays on the startup root. On a Mac with a disposable test account, verify that local Mac Data shows once and Home has a single indexed branch. Open it with Show Home in map without rescanning, then run Scan Home and Rescan Home; both must show only the test account. Put benign test files in a normal project folder and in Desktop, Documents, Downloads and Library. The automatic runs should count the ordinary folder and note the omissions instead of opening those areas. Select one test folder explicitly with Choose folder to check behavior under the current macOS permissions; do not grant Full Disk Access or administrator privileges as a testing workaround. Confirm other profiles and mounted filesystems are not traversed. Browser and Cargo fixtures do not attest to live macOS consent dialogs or startup-volume topology. Also verify on a large disposable fixture that totals continue when the detail index fills, the map marks rollups and list views describe the limit.

Change ring depth, use the arrow keys to move across sectors and between levels, drill in and back out, find a directory with the top search field, and stage a file and its parent folder in the review list. Compare the branch swatch, percent and rank between the plot and contents pane. Verify no deletion or move. Turn reduced motion on and confirm the viewport dither holds still in the opening and loaded views.

## Remembered mounts

The scanner tests use private temporary directories to exercise saving, restarting, going offline, directory and mount identity mismatches, explicit reselection, persistent Forget, size and count limits, corrupt files, symlinks, concurrent writers and failed writes. Browser tests mock the native bookmark store, never real mounted devices. Neither test suite connects to a tailnet.

For desktop acceptance on macOS and Linux, use a disposable read-only test share mounted by the OS and a disposable test account:

1. Scan via **Choose folder** and verify no bookmark. Then use **Tailscale mounts → Add mounted folder**, cancel the picker and confirm no change. Select the mounted test folder and finish the scan.
2. Relaunch with the share still mounted. Its original label remains, with no scan or connection attempt. Click **Scan**, then **Rescan**. Verify that changing or resetting display preferences does not affect the bookmark.
3. Unmount, leaving an empty local mountpoint. Relaunch, try the bookmark, and verify no local scan. Replace the mount with a different test volume at the same path. Neither the bookmark nor Rescan should silently follow it.
4. Mount the correct share again. If a rebind is required, verify the mount and reselect it through **Add mounted folder**. The same path updates one entry. After a system reboot expect reconfirmation. Disconnect, choose **Forget**, then restart: no entry, and no share changes.
5. On the test account, verify that a damaged or unreadable list is not overwritten, ordinary folder scans still work, and an unsuccessful Forget never appears successful. Never publish the local config, real paths or mount identifiers.

## Saved scan history

The native scanner tests reopen the bounded private cache after moving a disposable source, verify that cancelled scans cannot replace it, and exercise malformed versions, permissions, symlinks, byte limits and forgetting an offline fixture. The Chromium fixture exercises the real UI and simulated native storage across reloads: no startup scan, clear age labels, no review staging, explicit rescan/picker, preservation on cancel or failure, and clearing local history. It never uses a real user's disk or tailnet.

For native acceptance on macOS and Linux, scan a disposable local folder, close the app, move the folder and reopen. Confirm the dated map loads and remains viewable, and that its Rescan button reopens the native folder picker. Scan a second fixture and cancel; relaunch must still show the first result. Use Clear saved scan in Settings and verify the next startup is blank while both fixture directories remain untouched. Repeat with a remembered read-only fixture share, disconnect it before reopening, and confirm its saved map loads without access prompts. A rescan must still enforce the bookmark's existing identity checks. Forget it while offline and verify the cached map no longer reopens. Separately, an unavailable saved-scan file must report a cleanup problem without pretending that a successfully removed bookmark still exists.

## Linux Debian package check

The amd64 package check is separate from the existing Linux source build and macOS publisher. On Ubuntu 24.04, it builds the .deb with the pinned Tauri CLI, checks its locked version, package architecture, expected GTK/WebKit dependency metadata, bundled ELF and desktop launcher, and verifies a SHA-256 checksum. It opens the extracted app in an isolated Xvfb display with fresh application directories. This smoke check does not install the package on the runner, scan a user's disk, or disable the WebKit sandbox. Only after it passes does the workflow upload the exact checked .deb, its SHA256SUMS and SOURCE_COMMIT as a 14-day Actions test artifact. It does not create or change a GitHub Release.

Run the offline verifier tests with **bash tests/linux-package-fixture.sh** on an amd64 Linux host with Node, a C compiler, dpkg-deb and readelf. They build small synthetic packages, not the actual Tauri app. The native package check also needs Rust, Linux Tauri build dependencies and Xvfb; it does not attest to AppImage or older distribution compatibility.

## Android preview

- Run `cd android && ./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug :app:connectedDebugAndroidTest` with Java 17 and Android SDK 35. Use an emulator or test phone, never a user's library.
- Instrumentation opens the packaged local UI and checks the folder-picker intent. The disposable API-35 CI emulator also chooses a synthetic folder with the real Android picker, verifies known nested sizes and allocated-size labeling, then changes a fixture size and rescans without reopening the picker. It checks a recreated activity restores no folder. JVM tests cover missing sizes, limits, cancellation, repeated IDs, and the subtree guard.
- To check a real provider, create a disposable local subfolder with two known-size files, a nested folder, and a zero-byte file. Choose it through the system picker and verify its totals, maps, Details and Rescan. Cancel another attempt and confirm the last displayed map stays visible. Close the app and reopen it; no folder should be opened or scanned automatically.
- Also verify a denied or cancelled folder selection, blocked storage roots, private Android folders and cloud choices, text search in a narrow window, and the fallback with out-of-date System WebView. An emulator fixture does not attest to other Android builds, vendors or physical storage.

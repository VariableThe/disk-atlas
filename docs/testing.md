# Verification

## Automated

- `npm test`: frontend accounting and chart layout, search, age, possible copy and review invariants.
- `cargo test --manifest-path src-tauri/scanner/Cargo.toml`: read-only fixtures for sparse files, hard links, permissions, link cycles, missing/replaced roots, uncapped traversal with bounded detail indexing, and cancellation.
- `cargo check --manifest-path src-tauri/Cargo.toml`: native Tauri types and compile-time asset validation.
- `npm run test:browser`: optional UI test. Install `playwright-core` and Chromium into a separate test tool directory or point `PLAYWRIGHT_CORE` to its installed package and `CHROMIUM` to the executable. The Linux CI job also runs it and attaches synthetic startup, map and search screenshots. Before shipping UI changes, inspect both, especially the loaded Rings plot, arc legibility, wave visibility and aligned size/share columns. The browser checks that the rail, map and inspector have no separate fill or enclosing border, the same dither canvas spans the viewport, folder motion works with pointer and keyboard input, both motion settings suppress it, and the bundled variable font loads without an external request. It uses localhost and mocked Tauri calls, not real device contents, and does not attest to a live native startup scan.

## Manual desktop acceptance

Use a disposable directory containing nested folders, empty files, a sparse file, one duplicate-size pair, a hard link and a symlink that goes outside. Confirm the app requests only the selected directory and never follows the link. Compare allocated and logical totals with the fixture. Cancel while scanning a larger test tree. A protected folder should be noted without asking for administrator access.

Click Scan this Mac/device once and verify the picker does not open. Confirm the scope says startup root only on Linux and shows Mac Data once on a supported Mac. Validate that a distinct mounted filesystem is skipped. Do not grant privacy or administrator permissions just for this test. On a large fixture, confirm the summary totals keep going after the detail index fills, the map identifies rollups, and list views explain that only indexed names are shown.

Change ring depth, use the arrow keys to move across sectors and between levels, drill in and back out, find a directory with the top search field, and stage a file and its parent folder in the review list. Compare the branch swatch, percent and rank between the plot and contents pane. Verify no deletion or move. Turn reduced motion on and confirm the viewport dither holds still in the opening and loaded views.

Mount a share you control via the OS with read-only access. Select it from Tailscale mounts, scan, rescan, unmount, then check that the saved entry refuses a replacement path at the same location. Confirm the app did not configure networking or authenticate to the share. Test on both a Mac and a Linux desktop before calling this workflow verified.

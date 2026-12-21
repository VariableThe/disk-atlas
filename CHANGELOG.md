# Changelog

## Unreleased

- Fit the Android preview inside system bars and cutouts, and wrap the phone navigation so Search, Review, Settings, and post-scan Rescan remain reachable.

- Show Android-reported internal storage totals separately from the logical sizes of the selected folder, without adding a storage permission. Android folder scanning remains a read-only source preview. No Android APK is part of the macOS release.

## 0.4.6

- Expand the selected Rings segment into the next folder level. Navigation stays instant when motion is off.
- Reopen the last successful scan without scanning again. Rescan explicitly or clear the saved map in Settings. A failed or cancelled scan leaves the previous map intact.

## 0.4.5

- Remember Tailscale-mounted folders across app restarts. Recheck the mounted directory before scanning and let Forget remove its local bookmark even while offline.

## 0.4.4

- Add a live custom accent editor with a hue wheel, HSV, RGB and hex values, plus the system color picker and an eyedropper where supported.
- Keep exact chosen colors in local settings while automatically adjusting text contrast for dark and light accents.

## 0.4.3

- Place the native macOS traffic lights inside the dark app header; Linux keeps its existing title bar.
- Close and reopen scan details without dismissing scan limits or errors.
- Save local preferences for accent color, dither, motion and the default map and size display.

## 0.4.2

- Include the current local Home once in startup-disk results and add a separate Home scan.
- Avoid opening common macOS privacy-protected folders during automatic scans and show what was left out.

## 0.4.1

- Give the slower full-window wave finer, softer twilight-blue and cobalt dither with rounded halftone echoes.
- Add short, directional guide-ring transitions when opening a folder or moving up. Both animations respect reduced motion.

## 0.4.0

- Use one continuous matte-black workspace and a full-window cobalt dither field.
- Bundle Space Grotesk with the SIL Open Font License for local, tabular typography.

## 0.3.0

- Make five-level orbital rings the default allocation view. Label larger sectors, link branch colors to measured share rows, and keep a cobalt dither field visible in the loaded map.
- Add quick file/folder search and keyboard navigation for the ring hierarchy.

## 0.2.0

- Start a device scan at `/` with one button. Include the verified local macOS startup Data volume once when available.
- Continue counting readable entries after the detail index fills; disclose rollups, status and actual volume scope.
- Give the file map the largest pane, keep details beside it, and reserve the pixel wave for the opening screen.

## 0.1.0

- Initial macOS and Linux desktop explorer with read-only Rust traversal and honest partial-scan states.
- Original cobalt pixel wave, five disk visualizations, size metrics, largest files, search, age and a read-only review list.
- Session-only shortcuts for mounted folders, with path identity verification for rescans.
- Browser demo, frontend tests and Linux/macOS native check jobs.

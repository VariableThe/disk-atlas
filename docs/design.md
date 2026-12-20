# Visual and technical design

Disk Atlas should feel like a filesystem instrument, not a marketing page. The startup view pairs a direct scan action with a cobalt pixel wave. The loaded workspace uses graphite (`#0D1016`, `#131820`) and one bright brand ink (`#2561FB`): a compact navigation rail, a strip of real totals, and a single wide map alongside its rows and selection. System UI type is used for labels; tabular monospace distinguishes byte counts and paths. No decorative statistics or step numbers.

A low-resolution Canvas makes the original wave draw in 6 CSS px squares. It runs at a 24 FPS cap, honors reduced motion and becomes a static detail in the toolbar once a map is shown. No other ambient animation is required. [Frontend Design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) provided a review rubric, not code or assets.

[Linux Disk Atlas](https://github.com/mikeholp87/disk-atlas), [GNOME Disk Usage Analyzer](https://apps.gnome.org/Baobab/) and [DaisyDisk](https://daisydiskapp.com/guide/) informed the choice of familiar features. No code or assets from them were copied.

## Licensed Dither Wave

The installed background is an independent Canvas effect, **not the React Bits Pro component**. The exact shadcn registry command is `npx shadcn@latest add @reactbits-starter/dither-wave-tw`. It belongs to the licensed [React Bits Pro Starter registry](https://pro.reactbits.dev/docs/installation), not the open-source React Bits registry. It requires an authorized license and a shadcn-initialized React workspace. The public app cannot contain the licensed source or any registry key.

For a separately licensed local React build, keep the rest of the UI unchanged and mount a React background into the hero only. Use the real uppercase component export after checking the installed file: lowercase JSX `<w />` is interpreted as a tag, not a React component. Suggested settings from the [public prop reference](https://pro.reactbits.dev/docs/components/dither-wave): Bayer mode, `pixelSize={5}`, primary `#2561FB`, secondary `#133B9B`, tertiary `#070E1D`, capped at 24 FPS with cursor interaction off and paused for reduced motion. There is no license dependency for the included original UI.

## Data model

The scanner accepts a native picker selection or the fixed startup root. It opens directory entries relative to capability handles and deduplicates by device and inode. When scanning the startup root on macOS it checks the opened standard Data directory with fstatfs before accepting it as the only additional local APFS volume. [Apple describes startup volume groups](https://support.apple.com/en-ie/guide/disk-utility/dskua9e6a110/mac) and [firmlinks](https://developer.apple.com/documentation/system/fileflags/firmlink).

The bounded parent-indexed detail index preserves up to 340,000 named records and 24 MiB of name text, with space reserved for shallow folders. Hitting an index budget does not stop filesystem traversal. Omitted metadata contributes a count and a byte rollup to the closest indexed ancestor; it never appears as a known file, duplicate candidate, date, or list row. A separate finite guard bounds remembered directory and hard-link identities; crossing it ends with marked partial totals. The depth limit bounds open handles. The GUI polls progress on a worker and can request cancellation while scanning. Automatic storage recovery recommendations and content-based duplicate verification are intentionally not included.

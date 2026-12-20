# Visual and technical design

The indigo workspace uses a single bright brand ink, `#2561FB`. A low-resolution Canvas backing store makes the original wave draw in 5 CSS px squares. It uses an ordered dither threshold, runs at no more than 24 FPS and stops when hidden. It honors the user's reduced-motion system setting and the top-bar motion toggle. Only the hero animates; maps, controls and labels stay crisp.

[Linux Disk Atlas](https://github.com/mikeholp87/disk-atlas), [GNOME Disk Usage Analyzer](https://apps.gnome.org/Baobab/) and [DaisyDisk](https://daisydiskapp.com/guide/) informed the choice of familiar features. No code or assets from them were copied.

## Licensed Dither Wave

The installed background is an independent Canvas effect, **not the React Bits Pro component**. The exact shadcn registry command is `npx shadcn@latest add @reactbits-starter/dither-wave-tw`. It belongs to the licensed [React Bits Pro Starter registry](https://pro.reactbits.dev/docs/installation), not the open-source React Bits registry. It requires an authorized license and a shadcn-initialized React workspace. The public app cannot contain the licensed source or any registry key.

For a separately licensed local React build, keep the rest of the UI unchanged and mount a React background into the hero only. Use the real uppercase component export after checking the installed file: lowercase JSX `<w />` is interpreted as a tag, not a React component. Suggested settings from the [public prop reference](https://pro.reactbits.dev/docs/components/dither-wave): Bayer mode, `pixelSize={5}`, primary `#2561FB`, secondary `#133B9B`, tertiary `#070E1D`, capped at 24 FPS with cursor interaction off and paused for reduced motion. There is no license dependency for the included original UI.

## Data model

The scanner works only from a native picker selection. It opens directory entries relative to capability handles and deduplicates by device and inode. Scan nodes form a parent-indexed array so the front end can sum subtrees and reconstruct paths without sending full strings for every node. An entry and depth limit bounds memory and open handles. Automatic storage recovery recommendations and content-based duplicate verification are intentionally not included.

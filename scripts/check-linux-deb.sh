#!/usr/bin/env bash
# Check a build-owned Debian package; do not install it or change the host.
set -euo pipefail
if (( $# < 1 || $# > 2 )) || [[ "${2:-}" != "" && "${2:-}" != "--smoke" ]]; then
  echo 'Usage: bash scripts/check-linux-deb.sh PACKAGE.deb [--smoke]' >&2
  exit 2
fi
test -f "$1"
test ! -L "$1"
archive="$(realpath -- "$1")"
[[ "$archive" == *.deb ]]
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
version="$(cd -- "$repo"; env -u GITHUB_OUTPUT node scripts/release-metadata.mjs validate "v$(node -p "require('./package.json').version")")"
test "$(dpkg-deb --field "$archive" Package)" = disk-atlas
test "$(dpkg-deb --field "$archive" Version)" = "$version"
test "$(dpkg-deb --field "$archive" Architecture)" = amd64
deps="$(dpkg-deb --field "$archive" Depends)"
grep -Eq '(^|[ ,])libwebkit2gtk-4\.1-0([ ,(]|$)' <<< "$deps"
grep -Eq '(^|[ ,])libgtk-3-0(t64)?([ ,(]|$)' <<< "$deps"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/disk-atlas-deb.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
tmp="$(realpath -- "$tmp")"
dpkg-deb --extract "$archive" "$tmp/bundle"
bin="$tmp/bundle/usr/bin/disk-atlas"
test -f "$bin"
test -x "$bin"
test ! -L "$bin"
test "$(realpath -- "$bin")" = "$bin"
machine="$(LC_ALL=C readelf -h "$bin")"
grep -Eq 'Class:[[:space:]]+ELF64$' <<< "$machine"
grep -Eq 'Machine:[[:space:]]+Advanced Micro Devices X86-64$' <<< "$machine"

apps="$tmp/bundle/usr/share/applications"
test -d "$apps"
mapfile -d '' -t desktop < <(find "$apps" -maxdepth 1 -type f -name '*.desktop' -print0)
test "${#desktop[@]}" = 1
grep -Fxq 'Type=Application' "${desktop[0]}"
grep -Eq '^Exec=(/usr/bin/)?disk-atlas([[:space:]]+%[fFuU])?$' "${desktop[0]}"

if [[ "${2:-}" == "--smoke" ]]; then
  if [[ "$(id -u)" == 0 ]]; then
    echo 'A normal, unprivileged runner is required for the Linux launch check.' >&2
    exit 1
  fi
  for tool in timeout xvfb-run xauth xdotool; do command -v "$tool" >/dev/null; done
  mkdir -m 700 "$tmp/home" "$tmp/runtime" "$tmp/config" "$tmp/cache" "$tmp/state" "$tmp/data"
  if ! env -i PATH=/usr/bin:/bin LANG=C.UTF-8 GDK_BACKEND=x11 \
      HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/runtime" XDG_CONFIG_HOME="$tmp/config" \
      XDG_CACHE_HOME="$tmp/cache" XDG_STATE_HOME="$tmp/state" XDG_DATA_HOME="$tmp/data" \
      timeout --kill-after=3s 35s xvfb-run -a --server-args='-screen 0 1440x900x24 -nolisten tcp' \
      bash -euc '
        "$1" > "$2" 2>&1 &
        app=$!
        trap "kill $app 2>/dev/null || true; wait $app 2>/dev/null || true" EXIT
        for t in {1..50}; do
          if ! kill -0 "$app" 2>/dev/null; then exit 1; fi
          if xdotool search --onlyvisible --name "^Disk Atlas$" >/dev/null 2>&1; then exit 0; fi
          sleep .5
        done
        exit 1
      ' launch "$bin" "$tmp/launch.log"; then
    echo 'The extracted package did not open its window with the normal WebKitGTK sandbox.' >&2
    if [[ -f "$tmp/launch.log" ]]; then sed -n '1,80p' "$tmp/launch.log" >&2; fi
    exit 1
  fi
fi

printf 'Verified Linux Debian package: disk-atlas %s (amd64).\n' "$version" >&2
(cd -- "$(dirname -- "$archive")"; sha256sum -- "$(basename -- "$archive")")

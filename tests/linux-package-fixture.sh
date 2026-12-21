#!/usr/bin/env bash
# Offline guard tests with a scratch ELF stub, not an actual Disk Atlas build.
set -euo pipefail
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd -- "$repo"
version="$(node -p "require('./package.json').version")"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/disk-atlas-deb-fixture.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
root="$tmp/staging"
mkdir -p "$root/DEBIAN" "$root/usr/bin" "$root/usr/share/applications"
printf '%s\n' 'int main(void){return 0;}' | cc -x c - -o "$root/usr/bin/disk-atlas"
printf '[Desktop Entry]\nType=Application\nName=Fixture\nExec=disk-atlas\n' >"$root/usr/share/applications/fixture.desktop"
build() {
  cat >"$root/DEBIAN/control" <<CONTROL
Package: disk-atlas
Version: $1
Architecture: $2
Maintainer: Fixture <fixture@example.invalid>
Depends: $3
Description: Purely synthetic package verification fixture
CONTROL
  dpkg-deb -Znone --build --root-owner-group "$root" "$tmp/$4.deb" >/dev/null
}
reject() {
  if bash scripts/check-linux-deb.sh "$tmp/$1.deb" >"$tmp/rejected.sha" 2>"$tmp/rejected.log"; then
    echo "Should have rejected synthetic package: $1" >&2
    exit 1
  fi
  test ! -s "$tmp/rejected.sha"
}

dependencies='libwebkit2gtk-4.1-0, libgtk-3-0t64'
build "$version" amd64 "$dependencies" valid
bash scripts/check-linux-deb.sh "$tmp/valid.deb" >"$tmp/SHA256SUMS"
(cd "$tmp"; sha256sum --check SHA256SUMS)
build '0.0.0' amd64 "$dependencies" wrong-version
reject wrong-version
build "$version" arm64 "$dependencies" wrong-arch
reject wrong-arch
build "$version" amd64 'libgtk-3-0t64' missing-webkit
reject missing-webkit
printf '[Desktop Entry]\nType=Application\nName=Fixture\nExec=other-app\n' >"$root/usr/share/applications/fixture.desktop"
build "$version" amd64 "$dependencies" wrong-launcher
reject wrong-launcher
printf '[Desktop Entry]\nType=Application\nName=Fixture\nExec=disk-atlas\n' >"$root/usr/share/applications/fixture.desktop"
chmod 0644 "$root/usr/bin/disk-atlas"
build "$version" amd64 "$dependencies" non-executable
reject non-executable
echo 'Linux package gate passed 1 valid and 5 negative synthetic cases.'

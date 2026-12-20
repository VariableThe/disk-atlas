#!/usr/bin/env bash
# Release runner only: sign a bundle built without access to credentials.
set -euo pipefail
umask 077

version=$1
output=$2
mode=$3
[[ "$mode" == ad-hoc || "$mode" == notarized ]]
[[ "$version" =~ ^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$ ]]
[[ "$(uname -m)" == arm64 ]]

app='src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Disk Atlas.app'
verify_bundle() {
  local bundle="$1" info="$1/Contents/Info.plist" executable icon
  [[ -d "$bundle" ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$info")" == "$version" ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$info")" == com.variablethe.diskatlas ]]
  [[ "$(/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' "$info")" == 15.0 ]]
  executable="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$info")"
  [[ -n "$executable" && "$executable" == "${executable##*/}" ]]
  [[ "$(lipo -archs "$bundle/Contents/MacOS/$executable")" == arm64 ]]
  icon="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIconFile' "$info")"
  [[ -n "$icon" && "$icon" == "${icon##*/}" ]]
  case "$icon" in *.icns) ;; *) icon="$icon.icns" ;; esac
  [[ -s "$bundle/Contents/Resources/$icon" ]]
}
verify_bundle "$app"
if [[ -d "$app/Contents/Frameworks" || -d "$app/Contents/PlugIns" || -d "$app/Contents/XPCServices" ]]; then
  echo "A new embedded-code bundle requires explicit inside-out signing configuration." >&2
  exit 1
fi

temp="$(mktemp -d "$RUNNER_TEMP/disk-atlas-sign.XXXXXX")"
keychain="$temp/disk-atlas.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf -- "$temp"
}
trap cleanup EXIT

if [[ "$mode" == ad-hoc ]]; then
  codesign --force --sign - --timestamp=none "$app"
else
  for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_API_KEY APPLE_API_ISSUER APPLE_API_PRIVATE_KEY; do
    if [[ -z "${!name:-}" ]]; then
      printf 'Missing required macos-release environment secret: %s\n' "$name" >&2
      exit 1
    fi
  done
  [[ "$APPLE_SIGNING_IDENTITY" == "Developer ID Application: "* ]]

  # Do not give build tools the signing or notarization secrets, and don't use
  # the default or login keychain. Only this isolated CI step can see them.
  printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$temp/identity.p12"
  printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$temp/notary.p8"
  password="$(openssl rand -hex 32)"
  echo "::add-mask::$password"
  security create-keychain -p "$password" "$keychain"
  security set-keychain-settings -lut 1800 "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  security import "$temp/identity.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
  codesign --force --options runtime --timestamp --keychain "$keychain" --sign "$APPLE_SIGNING_IDENTITY" "$app"
  codesign --verify --strict --deep "$app"

  ditto -c -k --keepParent "$app" "$temp/for-notary.zip"
  xcrun notarytool submit "$temp/for-notary.zip" --key "$temp/notary.p8" --key-id "$APPLE_API_KEY" \
    --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$temp/notary-result.json"
  node -e 'if (require(process.argv[1]).status !== "Accepted") throw Error("Notarization was not accepted")' "$temp/notary-result.json"
  xcrun stapler staple "$app"
fi

mkdir -p "$output"
archive="$output/Disk-Atlas-macos-arm64.zip"
ditto -c -k --keepParent "$app" "$archive"
unzip -tq "$archive"
ditto -x -k "$archive" "$temp/unpacked"
unpacked="$temp/unpacked/Disk Atlas.app"
verify_bundle "$unpacked"
codesign --verify --strict --deep "$unpacked"
if [[ "$mode" == notarized ]]; then
  xcrun stapler validate "$unpacked"
  spctl --assess --type execute "$unpacked"
else
  codesign -dv "$unpacked" 2>&1 | grep -F 'Signature=adhoc' >/dev/null
fi
(cd "$output"; shasum -a 256 Disk-Atlas-macos-arm64.zip > SHA256SUMS)

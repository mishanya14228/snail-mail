#!/bin/sh
# Builds the release app, signs it with the local "Snail Local Signing" certificate,
# installs it into /Applications and restarts it.
#
# The certificate is self-signed and lives only in this Mac's login keychain. Signing every
# build with it keeps the app's code identity stable, so the Keychain keeps trusting Snail
# across updates instead of asking "Always Allow" again after each rebuild.
set -eu
cd "$(dirname "$0")/.."

IDENTITY="${SNAIL_SIGNING_IDENTITY:-Snail Local Signing}"
APP=target/release/bundle/macos/Snail.app

if security find-identity -p codesigning | grep -q "\"$IDENTITY\""; then
  APPLE_SIGNING_IDENTITY="$IDENTITY" npm run tauri build -- --bundles app
else
  echo "No \"$IDENTITY\" certificate in the keychain; building with an ad-hoc signature." >&2
  npm run tauri build -- --bundles app
fi
codesign -dr - "$APP" 2>&1 | tail -1

if pgrep -f "/Applications/Snail.app/Contents/MacOS/snail" >/dev/null; then
  osascript -e 'quit app "Snail"'
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -f "/Applications/Snail.app/Contents/MacOS/snail" >/dev/null || break
    sleep 1
  done
fi
rm -rf /Applications/Snail.app
ditto "$APP" /Applications/Snail.app
open /Applications/Snail.app
echo "Installed and started /Applications/Snail.app"

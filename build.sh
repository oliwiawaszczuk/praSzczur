#!/usr/bin/env bash
# Local macOS build → praSzczur.app in the project root, then installed into
# /Applications. The local build bakes PRASZCZUR_ROOT in at compile time, so the installed
# app still reads/writes workspaces/, boards/ etc. in this project folder (sidecar via uv).
#   ./build.sh               build + install to /Applications (replaces the old copy)
#   ./build.sh --no-install  build only (praSzczur.app stays in the project root)
#   ./build.sh --install-only  copy the last build to /Applications (app must be closed)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/app"
DEST="$ROOT/praSzczur.app"
INSTALLED="/Applications/praSzczur.app"
INSTALL=1
[ "${1:-}" = "--no-install" ] && INSTALL=0

if [ "${1:-}" = "--install-only" ]; then
  [ -d "$DEST" ] || { echo "Brak $DEST — najpierw ./build.sh"; exit 1; }
  pgrep -f "$INSTALLED/Contents/MacOS/" >/dev/null 2>&1 && { echo "⚠ Zamknij praSzczur (⌘Q) i spróbuj ponownie"; exit 1; }
  rm -rf "$INSTALLED"
  ditto "$DEST" "$INSTALLED"
  echo "✓ Zainstalowano: $INSTALLED"
  exit 0
fi

echo "▶ Budowanie praSzczur.app…"
cd "$APP"
[ -d node_modules ] || pnpm install --frozen-lockfile
pnpm tauri build --bundles app

echo "▶ Kopiowanie do roota projektu…"
rm -rf "$DEST"
cp -R "$APP/src-tauri/target/release/bundle/macos/praSzczur.app" "$DEST"
du -sh "$DEST"
echo "✓ Gotowe: $DEST"

if [ "$INSTALL" = 1 ]; then
  # An app that is running keeps its old files open: ask to quit it first.
  if pgrep -f "$INSTALLED/Contents/MacOS/" >/dev/null 2>&1; then
    echo "⚠ praSzczur jest uruchomiony — zamknij go (⌘Q) i uruchom: ./build.sh --install-only"
    exit 0
  fi
  echo "▶ Instalacja w /Applications…"
  rm -rf "$INSTALLED"
  ditto "$DEST" "$INSTALLED"
  echo "✓ Zainstalowano: $INSTALLED"
fi

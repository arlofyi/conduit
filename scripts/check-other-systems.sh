#!/usr/bin/env bash
# From a Linux computer: does Conduit still compile for the systems this is not?
#
#   scripts/check-other-systems.sh
#
#   macOS, Windows   type-checks and lints the desktop app and all its tests for each
#   iOS, Android     bundles the phone app for each, with that system's own files
#
# It compiles nothing to run: C code is skipped with stand-in tools, so no Mac, Xcode or Visual
# Studio is needed. The tests themselves run on real macOS and Windows machines in ci.yml, and
# the Release workflow, started by hand, builds the iOS app on a Mac and publishes nothing.
# Needs `rustup` and `npm ci` in mobile/. About 6 GB in ${CARGO_TARGET_DIR:-~/.cache/conduit-check}.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
target=${CARGO_TARGET_DIR:-$HOME/.cache/conduit-check}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/sdk"

# A stand-in compiler or archiver: writes the file it was asked for, empty.
cat > "$work/bin/stand-in" <<'TOOL'
#!/usr/bin/env bash
prev=
for a in "$@"; do
  case "$a" in
    [-/]Fo?*) out=${a:3} ;;
    [-/]out:*|[-/]OUT:*) out=${a:5} ;;
    *.a) out=$a ;;
    *) out= ;;
  esac
  case "$prev" in -o|[-/]fo) out=$a ;; esac
  if [ -n "$out" ]; then mkdir -p "$(dirname "$out")"; : > "$out"; fi
  prev=$a
done
TOOL
cat > "$work/bin/xcrun" <<TOOL
#!/usr/bin/env bash
case "\$*" in *show-sdk-path*) echo "$work/sdk" ;; *show-sdk-version*) echo 14.0 ;; esac
TOOL
for t in cl.exe clang-cl lib.exe llvm-lib llvm-rc rc.exe; do ln -s stand-in "$work/bin/$t"; done
chmod +x "$work/bin/stand-in" "$work/bin/xcrun"

failed=()
check() {
  local what=$1
  shift
  echo "== $what"
  if "$@"; then echo "ok"; else failed+=("$what"); fi
}
rust() {
  local triple=$1 cc=$2 ar=$3 name=${1//-/_}
  rustup target add "$triple" > /dev/null 2>&1 || return 1
  local -x PATH="$work/bin:$PATH" SDKROOT="$work/sdk" CARGO_TARGET_DIR="$target"
  local -x "CC_$name=$work/bin/$cc" "CXX_$name=$work/bin/$cc" "AR_$name=$work/bin/$ar" "RANLIB_$name=true"
  # The app the window tests drive, then the app itself. In this order: the first leaves a
  # generated file in the tree that the second removes.
  cargo check --manifest-path "$root/src-tauri/Cargo.toml" --target "$triple" --features wdio &&
    cargo clippy --manifest-path "$root/src-tauri/Cargo.toml" --target "$triple" --all-targets -- -D warnings
}
phone() {
  (cd mobile && CI=1 EXPO_NO_TELEMETRY=1 npx expo export --platform "$1" --output-dir "$work/$1")
}

check "macOS" rust aarch64-apple-darwin stand-in stand-in
check "Windows" rust x86_64-pc-windows-msvc cl.exe lib.exe
check "iOS" phone ios
check "Android" phone android
if [ ${#failed[@]} -gt 0 ]; then echo "FAILED: ${failed[*]}"; exit 1; fi
echo "All four compile."

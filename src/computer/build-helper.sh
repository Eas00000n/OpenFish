#!/bin/bash
# Builds the macOS screen helper from source: bash src/computer/build-helper.sh [outdir]
# Output: <outdir>/openfish-screen (universal arm64 + x86_64 when both SDK slices are available).
# Ship it in the app's resources and set OPENFISH_SCREEN_HELPER=<path> before startOpenFish().
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/bin}"
mkdir -p "$out"
if [ "$(uname)" != "Darwin" ]; then echo "只在 macOS 上需要编译" >&2; exit 0; fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
ok=()
for arch in arm64 x86_64; do
  if swiftc -O -target "$arch-apple-macos13.0" "$here/helper.swift" -o "$tmp/openfish-screen-$arch" 2>"$tmp/err-$arch"; then ok+=("$tmp/openfish-screen-$arch")
  else echo "编译 $arch 失败：" >&2; cat "$tmp/err-$arch" >&2; fi
done
[ ${#ok[@]} -gt 0 ] || exit 1
lipo -create "${ok[@]}" -output "$out/openfish-screen"
chmod +x "$out/openfish-screen"
echo "$out/openfish-screen"

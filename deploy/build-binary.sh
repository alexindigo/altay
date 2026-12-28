#!/bin/sh
# Builds one executable with everything in it: build-binary.sh [x86_64|arm64]
# Without an argument, for this machine. Either can be built on both.
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)"

arch=${1:-$(uname -m)}
case "$arch" in
  x86_64) target=x86_64-unknown-linux-gnu ;;
  arm64 | aarch64) arch=arm64 target=aarch64-unknown-linux-gnu ;;
  *) echo 'build-binary: only x86_64 and arm64' >&2; exit 1 ;;
esac

# Always new, so that no older pages end up in the executable.
(cd web && deno install --frozen && deno task build)

binary=altay-linux-$arch
mkdir -p dist
# The permissions of the program are in deno.json. The tests run with the same ones.
deno compile --frozen --no-prompt --target "$target" -P=program \
  --include layers --include defaults --include web/dist \
  --output "dist/$binary" main.ts
cd dist
sha256sum "$binary" > "$binary.sha256"

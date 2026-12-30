#!/bin/sh
# Makes SHA256SUMS from the sums that were written when the executables were built, and compares both files with it.
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)/dist"
cat altay-linux-x86_64.sha256 altay-linux-arm64.sha256 > SHA256SUMS
sha256sum --check --strict SHA256SUMS

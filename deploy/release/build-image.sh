#!/bin/sh
# Puts the executable that is already in dist/ into the image, and the image into a file beside it:
#   build-image.sh <x86_64|arm64> <version> <commit>
# Needs Podman, on a machine of the same kind.
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)"
arch=$1 version=$2 commit=$3
image=localhost/altay:$arch file=dist/altay-image-$arch.tar

cp "dist/altay-linux-$arch" dist/altay
# Only the format of Docker has a health check.
podman build --format docker --build-arg EXECUTABLE=given \
  --label "org.opencontainers.image.version=$version" \
  --label "org.opencontainers.image.revision=$commit" \
  --tag "$image" .
rm -f dist/altay "$file"
podman save --format docker-archive --output "$file" "$image"
chmod a+r "$file"

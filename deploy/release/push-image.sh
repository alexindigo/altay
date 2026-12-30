#!/bin/sh
# Pushes the images of both architectures in dist/ as one image, with each of the tags:
#   push-image.sh <name without a tag> <tag>...
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)"
[ $# -ge 2 ] || { echo 'push-image: a name and at least one tag' >&2; exit 2; }
name=$1
shift
both=localhost/altay:both

podman manifest rm "$both" >/dev/null 2>&1 || :
podman manifest create "$both" >/dev/null
for arch in x86_64 arm64; do
  podman load --quiet --input "dist/altay-image-$arch.tar"
  podman manifest add "$both" "containers-storage:localhost/altay:$arch" >/dev/null
done
architectures=$(podman manifest inspect "$both" | jq -r '[.manifests[].platform.architecture] | sort | join(" ")')
[ "$architectures" = 'amd64 arm64' ] || {
  echo "push-image: for '$architectures', not for amd64 and arm64" >&2
  exit 1
}
for tag; do
  podman manifest push --all --format v2s2 "$both" "docker://$name:$tag"
  echo "pushed $name:$tag"
done

#!/bin/sh
# Starts an image as Home and as a Facade, and looks whether it is the version that it says:
#   try-image.sh <image> <version>
# It has no network, and nothing is paired: a paired Facade would ask Let's Encrypt for a certificate.
set -eu
image=$1 version=$2
name=altay-try-$$
trap 'podman rm --force --volumes "$name" >/dev/null 2>&1 || :' EXIT

fail() {
  echo "try-image: $1" >&2
  podman logs "$name" 2>/dev/null | sed 's/ code=.*/ code=.../' >&2 || :
  exit 1
}

says=$(podman run --rm --network none "$image" --version)
[ "$says" = "altay $version" ] || fail "it says '$says', not 'altay $version'"
label=$(podman image inspect --format '{{index .Labels "org.opencontainers.image.version"}}' "$image")
[ "$label" = "$version" ] || fail "its label says '$label', not '$version'"

for role in home facade; do
  podman run --detach --name "$name" --network none \
    --env ALTAY_ROLE="$role" --env ALTAY_NAME=sync.example.com "$image" >/dev/null
  tries=0
  # The health check that is in the image.
  until podman healthcheck run "$name" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || fail "$role is not healthy"
    sleep 1
  done
  podman stop --time 20 "$name" >/dev/null
  code=$(podman inspect --format '{{.State.ExitCode}}' "$name")
  [ "$code" = 0 ] || fail "$role ended with $code"
  podman logs "$name" 2>&1 | grep -q " started role=$role " || fail "$role did not start"
  ! podman logs "$name" 2>&1 | grep -q '^[^ ]* error ' || fail "$role has errors"
  podman rm --volumes "$name" >/dev/null
  echo "$role: started, healthy, stopped"
done

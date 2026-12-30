#!/bin/sh
# Makes the draft of a release on GitHub, or fills it again: draft.sh <tag> <file with the notes>
# Only a person publishes it. What is published already is never changed.
# Needs GH_TOKEN and GITHUB_REPOSITORY.
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)"
tag=$1 notes=$2

# This list has the drafts too, and an error is not taken for "there is none".
drafts=$(TAG="$tag" gh api --paginate "repos/$GITHUB_REPOSITORY/releases" \
  --jq '.[] | select(.tag_name == env.TAG) | .draft')
case $drafts in
  '')
    gh release create "$tag" --repo "$GITHUB_REPOSITORY" --verify-tag --draft \
      --title "$tag" --notes-file "$notes"
    ;;
  true) echo "draft: there is one for $tag. It gets the new files, and keeps its text" ;;
  *) echo "draft: $tag is published already, so it stays as it is" >&2; exit 1 ;;
esac
gh release upload "$tag" --repo "$GITHUB_REPOSITORY" --clobber \
  dist/altay-linux-x86_64 dist/altay-linux-arm64 dist/SHA256SUMS

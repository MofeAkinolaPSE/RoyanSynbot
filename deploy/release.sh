#!/usr/bin/env bash
# Make a release (29 Dec 2026): put a version name (a git tag, vYYYY.MM.N) on main as it is now, so each server can
# install exactly that code with  bash update.sh --version=vYYYY.MM.N  instead of whatever is newest on main.
# Run on the development laptop, from the deploy folder, once main has been tested:
#   bash release.sh             shows the next version and what it contains, asks, then makes and pushes the tag
#   bash release.sh --dry-run   only shows
# It changes no file and no branch: the tag is a name on a commit that is already on main.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
git fetch --quiet --tags origin || { echo "git fetch failed; nothing was made." >&2; exit 1; }
MAIN="$(git rev-parse --verify -q origin/main)" || { echo "There is no origin/main here." >&2; exit 1; }
MONTH="v$(date +%Y.%m)"
N="$(git tag -l "$MONTH.*" | sed "s/^$MONTH\.//" | grep -E '^[0-9]+$' | sort -n | tail -1 || true)"
TAG="$MONTH.$(( ${N:-0} + 1 ))"
LAST="$(git tag -l 'v*' --sort=-v:refname | head -1)"
if [ -n "$LAST" ] && [ "$(git rev-parse "$LAST^{commit}")" = "$MAIN" ]; then
  echo "main has not changed since $LAST: there is nothing new to release."; exit 0
fi
RANGE="${LAST:+$LAST..}$MAIN"
echo "Next release: $TAG  (main at ${MAIN:0:8}${LAST:+, last release $LAST})"
echo "What it brings:"
git log --no-merges --format='  - %s' "$RANGE" | head -60
NEWDB="$(git diff --name-only --diff-filter=A ${LAST:+"$LAST"} "$MAIN" -- backend/migrations 2>/dev/null || true)"
[ -n "$LAST" ] && [ -n "$NEWDB" ] && { echo "It changes the database (update.sh backs it up first):"; echo "$NEWDB" | sed 's/^/  /'; }
[ "$DRY" = 1 ] && exit 0
read -r -p "Make release $TAG and push it? [y/N] " ok
[ "$ok" = y ] || [ "$ok" = Y ] || { echo "Nothing was made."; exit 1; }
git tag -a "$TAG" "$MAIN" -m "Release $TAG" -m "$(git log --no-merges --format='- %s' "$RANGE" | head -200)"
git push --quiet origin "refs/tags/$TAG"
echo "Done: $TAG. On a server, from its deploy folder:  bash update.sh --version=$TAG"

#!/usr/bin/env bash
set -euo pipefail

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

LATEST=$(gh release list --exclude-drafts --exclude-pre-releases --limit 1 --json tagName -q '.[0].tagName // "0.0.0"')
[[ $LATEST =~ ^(v?)([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || { echo "Invalid semver tag: $LATEST" >&2; exit 1; }
NEXT="${BASH_REMATCH[1]}${BASH_REMATCH[2]}.${BASH_REMATCH[3]}.$((BASH_REMATCH[4] + 1))"

gh release create "$NEXT" --target main --title "$NEXT" --generate-notes

RUN_ID=""
for _ in {1..30}; do
  RUN_ID=$(gh run list --workflow release.yml --branch "$NEXT" --limit 1 --json databaseId -q '.[0].databaseId // empty')
  [[ -n $RUN_ID ]] && break
  sleep 2
done

gh run watch "${RUN_ID:?No release.yml run found for $NEXT}" --exit-status
gh release view "$NEXT"

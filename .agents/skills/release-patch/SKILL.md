---
name: release-patch
description: Create a GitHub patch release on main (incrementing the latest patch version by 1) and wait for the release CI/CD workflow to complete.
---

# Release Patch

Publishes the next patch release targeting `main` (e.g. `1.0.3` → `1.0.4`) with auto-generated notes and waits for `.github/workflows/release.yml` (`ci.yml` validation, Docker build/push, and Cloud Run deployment) to complete.

```bash
./.agents/skills/release-patch/scripts/release_patch.sh
```

The script:
1. Reads the latest published release tag via `gh release list` and increments `PATCH + 1`.
2. Creates the release via `gh release create "$NEXT" --target main --title "$NEXT" --generate-notes`.
3. Polls for the triggered `release.yml` run on `$NEXT`, blocks with `gh run watch --exit-status`, and prints `gh release view "$NEXT"`.

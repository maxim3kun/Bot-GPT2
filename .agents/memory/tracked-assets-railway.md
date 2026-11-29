---
name: Tracked assets for Railway builds
description: Machine-wide Git ignore behavior can omit imported assets from Railway source builds.
---

The workspace's machine-wide Git ignore excludes `attached_assets/*`. A local build can succeed with an imported asset that GitHub and Railway do not receive.

**Why:** A Railway build failed because the Activity imported a character sheet that existed locally but was not tracked by Git.

**How to apply:** Before deploying, check referenced binary assets with `git check-ignore -v` and `git ls-files`. If a required existing asset is ignored, add only that exact file with `git add -f`; do not force-add the entire uploads directory.

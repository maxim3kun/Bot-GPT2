---
name: Published source verification
description: Confirm the live build contains the workspace code and assets before diagnosing a production-only failure.
---

A healthy published build can still be stale relative to the workspace, including missing code and static assets.

**Why:** A reported bot failure came from a serving build that predated the working command implementation and its GIF assets.

**How to apply:** When a production symptom differs from local behavior, compare the active build or revision with the relevant code and asset history, then check the live asset route. A green health check alone does not prove the latest workspace changes are published.

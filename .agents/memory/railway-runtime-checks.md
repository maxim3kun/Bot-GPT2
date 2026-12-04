---
name: Railway runtime diagnosis
description: Distinguishing deployment health, process interruptions, resource evidence and deployed source.
---

A Railway service reported as online with no recent failed deployments can still have runtime logs showing a killed process followed by a bot reconnection within the same active deployment. Exit code 137 establishes forced termination, not its cause; low sampled memory does not rule out a brief peak.

**Why:** Investigation of the user's silent bus command found this discrepancy between healthy deployment status and runtime logs. The deployed revision also lacked the locally verified transport changes.

**How to apply:** Correlate deployment revision, scoped runtime logs and resource measurements. Separate confirmed interruptions from suspected memory exhaustion, and do not attribute an interruption to a particular Discord command without timing or event evidence. A local restart does not verify the independently hosted Railway bot.

The user runs Railway with a different Discord token for tests.

**Why:** The user explicitly distinguished the Railway test bot from the bot used for their other transport reproduction.

**How to apply:** Treat them as separate bot instances; do not assume a local restart updates Railway or that logs from one instance explain an interaction with the other. Never inspect or display token values.

The user disables Railway and pushes production changes manually; the agent does not have direct deployment access and must not attempt Railway publication.

**Why:** The user explicitly said they handle every push themselves and asked the agent not to worry about Railway access.

**How to apply:** Verify code and tests in the workspace, then leave production pushes to the user. Do not call Railway deployment or write tools unless the user changes this instruction.

---
name: AI moderation cost gate
description: The moderation model should not run serially for every harmless bot mention.
---

Routine conversational messages should bypass the separate moderation-model call; use a broad, multilingual local cue gate for likely insults, threats, harassment, apologies, and requests to stop teasing. Keep safety checks on cue-positive messages and maintain tests for both routine bypass and risk-cue coverage.

**Why:** Running a second model for every normal mention adds avoidable delay and token use, while removing moderation altogether would break the bot’s banter and safety behavior.

**How to apply:** When changing the cue list or moderation flow, add multilingual tests and consider indirect abuse/repair cases; do not restore classify-every-message behavior without measuring its latency and token cost.

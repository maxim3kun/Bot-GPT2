---
name: AI feedback and private diagnostics
description: User requirements and privacy/delivery decisions for ratings and scheduled owner summaries.
---

The user wants manual thumbs-up/down feedback on MaximeGPT replies, not reactions automatically added everywhere. The bot may seed ratings on long substantive answers, never basic replies or personas. Personas are excluded from the rating system.

The user wants a private diagnostic/error summary at most once every 48 hours, at a stable Paris-local hour, to the owner account they explicitly supplied. Resolve the recipient from application configuration, never from a matching display name.

**Why:** The user wants to identify recurring problems and improve answer reliability while limiting private notifications to one every two days.

**How to apply:** Ratings are feedback for reviewing quality, not permission to retrain a model or retain raw conversations. Keep summaries metadata-only, with no private message text or raw provider error payloads. Count one active opinion per voter and whole answer, not per chunk.

Prefer at-most-once scheduled delivery over repeated DMs after uncertain sends or restarts. Do not claim a report was delivered if Discord refused it. Scheduling requires the bot to be running; do not flood the owner with missed historical reports after an outage.

Keep the delivery-attempt time separate from the report period's start and end. The 48-hour gate follows the latest attempt, while the next summary starts at the last successful period boundary (or an unresolved failed period) so delayed sends and DST skips do not create gaps.

**Why:** A Paris 09:00 window can be skipped to avoid a 47-hour spring-forward interval, and the actual send may happen later than the summary cutoff.

**How to apply:** When changing this schedule, preserve the durable slot key and both period boundaries; test that a later report continues from the last covered timestamp.

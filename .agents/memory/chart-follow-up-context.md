---
name: Chart follow-up context
description: User-selected behavior for questions about a chart MaximeGPT generated.
---

Use the chart's exact stored values when answering a direct reply to its message. For follow-ups without a direct reply, use the requester's most recent chart only in the same channel and only for 20 minutes after chart creation. Keep user-entered or user-linked data marked as unverified; do not invent missing values.

**Why:** Maxime asked MaximeGPT to understand its charts and selected direct replies plus a 20-minute follow-up window.

**How to apply:** Keep chart context temporary and scoped by chart message, channel, requester, and expiry. A direct reply explicitly identifies the chart; an unthreaded server message should not trigger an unsolicited bot answer.

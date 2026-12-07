---
name: Research answer style
description: User-facing formatting expectations for researched MaximeGPT answers.
---

For web-researched answers, answer directly and briefly, matching the detail to the question; never impose a fixed word count. Prefer plain prose or a few bullets; do not use Markdown tables or pipe-separated formatting unless the user explicitly requests a table. Latest-news replies should focus on at most three specific, verified stories. Never use a publisher, homepage, or generic news section as a story. For broad latest-news lists, prefer retrieved article titles and snippets over model-generated summaries. Keep source links available without repeating a directory of site names in the answer.

For broad latest-news searches, if general search returns no verifiable article pages, use recent, date-stamped publisher feed items as a fallback rather than weakening the filter for homepages and news sections.

**Why:** The user said the bot's researched answers were too long, Markdown tables looked ugly, and a fixed 75-word cap was absurd. They also objected to generic publishers such as 20 Minutes being presented as news and to unrelated stories appearing after a search change.

**How to apply:** Use these defaults in researched-response prompts and formatting. For broad news roundups, show only specific retrieved headlines and snippets; use the model for detailed follow-up questions grounded in the article text. Keep generic landing pages excluded even when a fallback feed is available.

For explicit chart requests, verify the retrieved numeric table separately from the model's prose answer. If the table is source-backed, show the chart even when the prose audit rejects its draft. If no table is available, keep a useful text-only answer when possible; clearly label any unsupported numbers as unverified AI estimates. Never invent chart values.

**Why:** Maxime strongly disliked the generic verification refusal and expects a useful, direct response to a chart request without sacrificing source-backed numbers. He approved a text-only fallback when no table is available, with any AI estimates explicitly labeled.

**How to apply:** Keep exact source-table values as the only chart input, but do not let a rejected prose answer suppress a chart built from that table. If chart data is missing, do not suppress all text; distinguish verified prose from an AI estimate.

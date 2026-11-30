---
name: Classic bot versus personas
description: Server-message routing preference between the regular assistant and active personas.
---

In server channels, an explicit mention of the regular bot is a request for the regular assistant, not an instruction to switch to an active persona. Continue a persona only when the user explicitly replies to that persona's message; do not let a persona-module failure suppress the regular bot's response when no active persona is established.

**Why:** The user reported that a server member wanted the classic bot, not the persona, and did not want persona responses to interrupt ordinary requests.

**How to apply:** Preserve this precedence when editing Discord message routing. Explicit persona commands remain available; direct messages and replies to a persona can continue an active persona session.

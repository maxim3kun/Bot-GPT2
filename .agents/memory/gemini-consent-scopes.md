---
name: Scoped Gemini consent
description: Keep consent to direct Gemini answers separate from mixed-request routing permission.
---

Consent is scoped by purpose. A user's existing permission for Gemini to split difficult mixed requests does not authorize sending a direct `!gemini <question>` prompt. A direct question needs its own explicit approval; the `!gemini on` setting may explicitly approve both scopes, while a consent button offered for routing must only approve routing.

**Why:** The routing permission was originally disclosed as applying only to mixed-request splitting. Reusing it for direct answers would silently broaden what the user had approved.

**How to apply:** When adding Gemini features, check the specific stored consent for that operation. Preserve the separation in consent prompts, button handlers, status output, and reset behavior.

---
name: Localized private-question safeguards
description: Keep multilingual clarifications safe across locale-specific scripts and punctuation.
---

Sensitive-question and intent filters must not rely exclusively on JavaScript `\b` boundaries: they do not recognize many non-Latin scripts as word characters, and accented French initial letters can also fail boundary checks. Normalize accents for intent matching, add explicit terms for supported scripts, and accept the locale's standard question punctuation, such as Japanese fullwidth `？`.

**Why:** A review test showed a Russian location question passing a filter that relied on Latin word boundaries; Japanese questions also use fullwidth punctuation. A French event-edit request beginning with “Déplace” was missed until accents were normalized before applying `\b`.

**How to apply:** Normalize accented input before matching intent with `\b`. When adding supported languages to private prompts, test both a safe question and a sensitive question in each script, then verify normalization and punctuation acceptance.

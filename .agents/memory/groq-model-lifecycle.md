---
name: Groq model lifecycle
description: Avoid provider model deprecations breaking Discord AI features.
---

Groq model IDs can be deprecated independently across features. Check the official production-model and deprecation pages before choosing or retaining an ID, then update all call sites that use the retired model.

**Why:** A retired model caused chat replies to fall back to a generic error while moderation logged a separate model-not-found failure.

**How to apply:** When Groq reports a model error, inspect the exact provider error and verify replacement IDs against current official docs before changing code.

## Independent account quotas

Maxime confirms that each Groq API key belongs to a separate account and has an independent quota.

**Why:** The user explicitly confirmed that the keys' quotas are fully independent.

**How to apply:** Treat each configured key as its own quota slot when balancing requests and applying cooldowns; do not assume the keys share one account-level quota.

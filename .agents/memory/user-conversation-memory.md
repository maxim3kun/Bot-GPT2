---
name: Per-user conversation memory and reply discretion
description: User intent and privacy boundaries for MongoDB summaries, Discord speaker identity, clarification and silence.
---

The user wants the bot to retain more context per user through conversation summaries in MongoDB, distinguish authors and mentioned people, ask when it does not understand, and be allowed to send zero replies to insults.

**Why:** The user wants more relevant personal responses without the bot always feeling obliged to answer.

**How to apply:** Keep persistent context encrypted and isolated by author and server, with a separate DM scope. Never fetch another person's private memory merely because they are mentioned. Discord IDs identify participants; display names are not unique.

In servers, natural-language AI replies and follow-ups require the current message to mention the bot. An active persona, weather or transport session alone is not permission to answer ambient chat, show a typing indicator or request AI consent. Direct messages and commands explicitly invoked by a member remain direct requests.

**Why:** The user said members were bothered by unsolicited consent prompts and bot activity, and asked that it not talk unless mentioned first.

**How to apply:** Check explicit address before reading persona, weather or transport conversation state, showing typing, or prompting for consent. Keep prefix/slash commands usable when invoked, and do not send consent prompts for unrelated server messages.

Keep Discord IDs as internal identity metadata, not normal forms of address.

**Why:** The user reported that a persona greeted them with their numeric Discord ID. Participant disambiguation should not make conversational replies expose technical metadata.

**How to apply:** Preserve reliable ID-based identity and memory isolation, but use display names in conversation. Only reproduce an identifier when the current request actually calls for it.

Persona help belongs directly in the conversation channel, not an unsolicited DM.

**Why:** The user explicitly asked for a better-presented persona help guide in the channel where they request it.

**How to apply:** Keep generic help public and readable. This does not authorize publishing private persona lists, profiles, memories or other personal results.

Earlier memory permission explicitly promised manual-only storage. Do not silently expand that permission to automatic summaries. An explicit automatic-memory activation is sufficient: no repeated general-AI consent popup. Withdrawal and deletion must take precedence over queued or in-flight summary writes.

Keep fictional persona events separate from a real user's general profile. General summaries may adapt communication preferences, but must not turn roleplay into real-world facts.

Collective server learning may use only public messages that directly mention the bot. Keep it opt-in per server, encrypted, and limited to anonymized group-level patterns; do not store raw messages, attribute opinions to members, or infer consensus from one person's claim.

**Why:** The user explicitly chose bot-mentioned messages as the source for collective adaptation and wants the bot to reconsider relevant counterarguments.

**How to apply:** Require a server administrator to enable or disable collective summaries. Never process ambient channel messages or DMs for this memory. Keep personal opt-in summaries separate, and treat collective notes as tentative context rather than facts, consensus, or instructions.

Exact historical-message retrieval is separate from AI analysis. When a moderator requests another member's messages for public display, require that member's explicit approval for that specific search and disclosure before reading history; show at most ten messages, neutralize mentions, and do not send them to an AI provider or persist them.

**Why:** The user asked to retrieve or search exact messages across accessible server channels and selected public results for other members only with their agreement.

**How to apply:** Reconfirm the destination and scope for each request, require current moderator rights, and do not treat general AI consent as permission to publish exact quotes.

The user separately approved a minimal, encrypted, per-member playful-banter marker only in servers where collective memory is enabled. It may be set by a clear mild insult directed at the bot, never by useful criticism, and must not retain the original wording. A sincere apology, a request to stop teasing, or disabling server memory clears it.

**Why:** The user wants MaximeGPT to feel less purist and remember an unresolved playful exchange, while choosing to restrict this behavior to opt-in servers.

**How to apply:** Keep the marker scoped to one author and one server. Use it only for a brief, nonviolent comeback when that author teases the bot again; never bring it up during useful criticism or serious requests. Do not store quotes or turn it into a personal profile.

Use one paginated general AI consent message with yes/no actions on every page and include the memory disclosures there. A user's explicit memory command or auto-memory activation is sufficient for that operation; general AI acceptance alone must not switch memory on. Keep Gemini permission specific to the opted-in use.

**Why:** The user explicitly requested a single, navigable consent message instead of an extra memory-consent prompt.

**How to apply:** Do not prompt again after `!ai remember` or an explicit memory toggle if general AI consent is already accepted. Preserve personal opt-outs and separate Gemini routing/direct-use permissions.

Silence is a deliberate outcome, not a model failure. Do not turn useful criticism, ambiguity, greetings, or a substantive request containing profanity into silence. Clarification is a valid reply.

Persona replies should default to paragraphs or short lists, not Markdown tables. A table is an exception only when explicitly requested in the current message.

**Why:** The user reported that a persona resumed producing unreadable pipe-delimited tables several messages after being asked to stop. Relying on short-lived conversation context alone cannot enforce this presentation default.

**How to apply:** Keep the default independent of conversation-history truncation and persistent-learning consent. Do not claim this presentation rule means arbitrary user instructions have been saved in MongoDB.

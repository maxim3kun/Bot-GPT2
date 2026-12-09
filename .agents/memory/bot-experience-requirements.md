---
name: Bot experience requirements
description: User requirements for image quotas, concise help, birthdays and voice playback.
---

Keep separate daily image allowances: four persona photos and ten ordinary generated images, retaining the existing bot-wide scope.

**Why:** The user explicitly requested four for personas but ten for image generation, rather than a shared counter.

**How to apply:** Do not let one category consume the other's allowance; unsuccessful deliveries release only their own reservation.

The main help should omit redundant hello/ask entries and keep language/suggestion controls in personal settings, without deleting their working commands. Personas already have a separate help: do not duplicate it as a public help page. Server settings belong only in `!help admin`. Poll creation should be available through slash commands.

**Why:** The user requested a less cluttered help and `/poll`, then clarified that persona and server settings pages should not appear in the public paginator.

**How to apply:** Preserve compatibility and make settings discoverable outside the main overview.

Keep the general help overview free of `!help <topic>` examples; retain the detailed help accessible for each topic.

**Why:** The user said those repeated help commands waste space and confirmed they like the detailed help pages.

**How to apply:** Remove help-command examples from overview pages only; keep the topic help routes and their command details intact.

Quest UI and generated quests should follow the configured language, including French when selected.

**Why:** The user explicitly reported quests staying in English despite French being configured.

**How to apply:** Apply the existing personal-over-server language precedence to quest screens, generation, reminders and fallback messages, without rewriting stored objectives or XP.

Birthday memory should concern only an explicitly self-declared user birthday, not historical figures, third parties or fictional personas.

**Why:** The user explicitly requested birthday memory with this distinction.

**How to apply:** Use existing private-memory opt-in; retain day/month rather than birth year or inferred age. A private memory is not permission to enroll someone in public birthday announcements.

The user approved their configured ElevenLabs clone for all 11 bot-supported languages, including English and Japanese, while retaining Gilles for French failures and Google TTS for other-language failures. The ten fixed, generic French greeting clips may be cached in MongoDB; never cache private replies or transcripts.

**Why:** The user approved multilingual cloned speech after learning that it consumes ElevenLabs credits and sends the text to that provider; they also chose a one-time batch of generic greeting clips to reduce repeated synthesis use.

**How to apply:** Use the configured clone only when ElevenLabs is selected and supports the language; fall back to Gilles for French and Google TTS for other languages. Only pre-generate the fixed greeting bank; never store private replies or transcripts.

Joining voice must never start capture. Each speaker explicitly opts in; existing AI consent covers the disclosed Groq transcription, and raw audio is not retained. Hide written AI replies by default; `!subtitles` controls both replies and transcripts.

**Why:** The user wants voice-chat answers spoken by default and written only when subtitles are explicitly enabled.

**How to apply:** Keep transcripts and written answers off by default; when `!subtitles` is on, show the written reply before best-effort speech. Recheck consent, channel membership, permissions and AI feature settings before capture and before sending audio externally; stop that speaker's stream immediately on opt-out or revoked access.

The user runs the bot on Railway.

**Why:** The user explicitly said they run the code via Railway.

**How to apply:** Prepare runtime dependencies and voice models for Railway rather than assuming that a successful local Replit experiment is installed on the deployed bot.

Voice chat should respond reliably when a member says “MaximeGPT” and continues with a question, without a long wait.

**Why:** The user reported that the bot was slow and often failed to recognize a wake word followed by a question.

**How to apply:** Handle common Whisper punctuation/name variants, preserve a clear leading wake word if only that segment is marked low-confidence, and keep end-of-speech delay short without weakening consent checks.

Do not automatically rewrite uncertain spoken sentences into a guessed alternative; use transcription confidence to ask for a repeat instead.

**Why:** The user worried that a corrective rewrite could itself change what they said and approved a safer transcription-level approach.

**How to apply:** Give Whisper only narrow spelling context for the proper bot name. Preserve an isolated weak leading wake word when the rest is clear, but reject uncertain sentence content and ask the speaker to repeat; acknowledge that confidently misheard words may remain.

MaximeGPT must use masculine Gilles for French speech; ignore legacy server voice choices, and keep SIWIS available only to personas. Other-language TTS must be clearly identified because its voice gender is not guaranteed.

**Why:** The user asked for a male bot voice while allowing persona-specific voices.

**How to apply:** Never use a saved server SIWIS selection for MaximeGPT. Keep persona voice overrides independent, and report unsupported voice guarantees instead of silently claiming a male voice. Keep voice-model files on the Railway runtime, not in MongoDB.

Voice model downloads must use an immutable source revision and verified SHA-256 checksums; validate actual synthesis before declaring local voice support ready.

**Why:** The upstream Piper model repository changed while the bot still expected old checksums, so startup failed before speech could work.

**How to apply:** Pin the voice catalog revision, verify each model against its published SHA-256, and synthesize a non-silent sample for each configured voice before deployment.

The voice-chat activation sound should be gentle and non-alarming.

**Why:** The user said the previous activation beep sounded frightening.

**How to apply:** Keep activation feedback short, soft, and clearly melodic rather than sharp or ominous. If a radio is playing, use the text confirmation instead of triggering a brief radio-stream handoff for the chime.

Voice chat should stay silent between spoken replies; do not add a continuous hum or ambient sound bed.

**Why:** The user said the background buzz served no purpose and asked to remove it.

**How to apply:** Keep only actual speech and the brief activation cue; do not fill idle or listening silence with generated audio.

When voice chat runs over radio, lower music only when a real spoken reply is ready; never duck or interrupt music for an AI failure notice. Restore radio immediately after speech.

**Why:** The user reported needless volume changes and silence after speech on Railway.

**How to apply:** Keep radio playing during AI/TTS preparation, hand over only after the mixer has audio ready, and warm the replacement stream while speech plays.

Voice chat must handle explicit spoken controls such as stopping the current reply and switching to a named radio station before passing speech to general AI. The stop command must work while the bot is speaking.

**Why:** The user reported that repeated spoken stops were ignored and a request to play NRJ was answered as a question about energy.

**How to apply:** Limit barge-in recognition to explicit controls, interrupt only the current spoken reply, and never send control-only speech to the general AI.

Do not add a Persona reaction beneath every bot response. Show the available Personas and creation option only when someone explicitly asks to choose or speak with one.

**Why:** The user finds the per-message reaction visually cluttered and prefers an on-demand selector.

**How to apply:** Keep `!persona start` and `!persona stop` available; use a private list and guided creation flow for explicit natural-language requests.

Never initiate persona contact with a server member who has not addressed the bot. Do not send unsolicited consent prompts or repeat them; if the user raises the prior incident where repeated prompts upset a member, acknowledge that the bot caused the problem and do not defend or minimize it.

**Why:** The user reported that repeated consent messages upset a server member who did not want to talk with the persona and later explicitly told the bot to leave; the user asked that this incident not be repeated.

**How to apply:** Only respond to explicit messages or replies that address the bot/persona. Ask for consent only when a member has requested the relevant interaction and has not already given the required consent; never pursue a member after they decline or do not engage.

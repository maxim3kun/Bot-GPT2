import type { AiPersonaSessionRecord } from "../lib/db.js";

export function shouldHandlePersonaNaturalMessage(isDirectMessage: boolean, addressedToBot: boolean): boolean {
  return isDirectMessage || addressedToBot;
}

export function shouldPersonaHandleActiveSessionMessage(
  isDirectMessage: boolean,
  addressedToBot: boolean,
  replyingToPersona: boolean,
): boolean {
  if (replyingToPersona) return true;
  return isDirectMessage || !addressedToBot;
}

export function selectPersonaSession(
  userId: string,
  guildId: string | null,
  personaId: string,
): AiPersonaSessionRecord {
  return { userId, guildId, activePersonaId: personaId, lastPersonaId: personaId };
}

export function stopPersonaSession(session: AiPersonaSessionRecord): AiPersonaSessionRecord {
  return {
    ...session,
    activePersonaId: null,
    ...(session.activePersonaId || session.lastPersonaId
      ? { lastPersonaId: session.activePersonaId ?? session.lastPersonaId }
      : {}),
  };
}

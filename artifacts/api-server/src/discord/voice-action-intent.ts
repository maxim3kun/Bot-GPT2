import { parseDurationMs } from "./private-agenda-time.js";

export type VoiceTimerIntent =
  | { kind: "create"; duration: string; title: string }
  | { kind: "cancel"; id: string }
  | { kind: "invalid" };

export type VoiceMessageIntent =
  | { kind: "channel"; destination: "current" | "voice"; content: string }
  | { kind: "self-dm"; content: string }
  | { kind: "member-dm"; targetName: string; content: string }
  | { kind: "invalid" };

function normalized(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

const durationUnits: Record<string, string> = {
  s: "s", sec: "s", seconde: "s", secondes: "s", second: "s", seconds: "s",
  m: "m", min: "m", mins: "m", minute: "m", minutes: "m",
  h: "h", heure: "h", heures: "h", hour: "h", hours: "h",
  j: "d", jour: "d", jours: "d", d: "d", day: "d", days: "d",
};

export function parseVoiceTimerIntent(text: string): VoiceTimerIntent | null {
  const value = text.trim();
  const normalizedValue = normalized(value);
  if (!/\b(?:minuteur|timer)\b/.test(normalizedValue)) return null;

  const cancel = /\b(?:annule|annuler|supprime|supprimer|arrete|stoppe|cancel|delete)\b[\s\S]*?\b(?:minuteur|timer)\b[\s:#-]*([a-f\d]{6})\b/i.exec(value)
    ?? /\b(?:minuteur|timer)\b[\s:#-]*([a-f\d]{6})\b[\s\S]*?\b(?:annule|annuler|supprime|supprimer|arrete|stoppe|cancel|delete)\b/i.exec(value);
  if (cancel?.[1]) return { kind: "cancel", id: cancel[1]!.toUpperCase() };

  const create = /^(?:s'il te plait\s+)?(?:lance|démarre|demarre|mets|crée|cree|programme|start|set)\s+(?:moi[- ]+)?(?:un\s+)?(?:minuteur|timer)\s+(?:de\s+|dans\s+|for\s+)?(\d{1,4})\s*([a-zA-Zéèêëàâäîïôöùûüç]+)(?:\s+(?:pour|afin de|to|for)\s+(.+))?$/i.exec(value);
  if (!create) return { kind: "invalid" };
  const amount = Number(create[1]);
  const unit = durationUnits[normalized(create[2] ?? "")];
  if (!Number.isSafeInteger(amount) || !unit) return { kind: "invalid" };
  const duration = `${amount}${unit}`;
  if (parseDurationMs(duration) === null) return { kind: "invalid" };
  const title = create[3]?.replace(/^[\s,:-]+|[\s,:-]+$/g, "").trim() || "Minuteur";
  if (title.length > 120 || /[\r\n]/.test(title)) return { kind: "invalid" };
  return { kind: "create", duration, title };
}

export function parseVoiceMessageIntent(text: string): VoiceMessageIntent | null {
  const value = text.trim();
  const normalizedValue = normalized(value);

  if (/\b(?:envoie|envoyer|poste|publie|ecris|ecrire|send|post)\b/.test(normalizedValue)
    && /\b(?:message|texte|annonce)\b/.test(normalizedValue)
    && /\b(?:salon|channel)\b/.test(normalizedValue)) {
    const match = /^(?:envoie|envoyer|poste|publie|ecris|écris|ecrire|écrire|send|post)\s+(?:moi\s+)?(?:un(?:e)?\s+)?(?:message|texte|annonce)\s+(?:dans|sur|à|a|to|in)\s+(?:le\s+)?(salon\s+(?:courant|actuel)|ce\s+salon|salon\s+(?:associé|associe|du)\s+(?:au\s+)?vocal|salon\s+vocal|current\s+channel|voice\s+channel)\s*(?::|,|en disant|disant|qui dit|saying|that says)\s*(.+)$/i.exec(value);
    if (!match) return { kind: "invalid" };
    const destination = /\b(?:vocal|voice)\b/i.test(match[1] ?? "") ? "voice" : "current";
    const content = match[2]!.trim();
    return content ? { kind: "channel", destination, content } : { kind: "invalid" };
  }

  if (/\b(?:envoie|envoyer|ecris|ecrire|send)\b/.test(normalizedValue)
    && /\b(?:mp|message prive|dm|direct message)\b/.test(normalizedValue)) {
    const self = /^(?:envoie|envoyer|ecris|écris|ecrire|écrire|send)[- ]+(?:moi|me)\s+(?:un\s+)?(?:mp|message privé|message prive|dm|direct message)\s*(?::|,|pour|disant|saying)?\s*(.*)$/i.exec(value);
    if (self) {
      const content = self[1]!.trim();
      return content ? { kind: "self-dm", content } : { kind: "invalid" };
    }
    const other = /^(?:envoie|envoyer|ecris|écris|ecrire|écrire|send)\s+(?:un\s+)?(?:mp|message privé|message prive|dm|direct message)\s+(?:à|a|to)\s+(.+?)\s*(?::|,|en disant|qui dit|saying)\s*(.+)$/i.exec(value);
    if (!other) return { kind: "invalid" };
    const targetName = other[1]!.trim();
    const content = other[2]!.trim();
    return targetName && content ? { kind: "member-dm", targetName, content } : { kind: "invalid" };
  }

  return null;
}

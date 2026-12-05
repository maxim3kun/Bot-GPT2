import { safeSummaryInput } from "./ai-conversation-memory-policy.js";

const PREFERENCE_OR_OPINION =
  /\b(?:je prefere|j'aime|j’aime|je n'aime pas|je n’aime pas|a mon avis|à mon avis|je pense|pour moi|i prefer|i like|i don't like|in my opinion|i think)\b/i;
const SENSITIVE_SELF_CLAIM =
  /\b(?:mon|ma|mes|my|i am|i'm|je suis|j'ai|j’habite|j'habite)\s+(?:sante|health|diagnostic|maladie|illness|sexualite|orientation sexuelle|sexual orientation|religion|politique|politics|adresse|address|compte bancaire|bank account|lieu de residence|home address)\b/i;
const THIRD_PARTY_CLAIM =
  /^(?:il|elle|ils|elles|he|she|they|quelqu'un|someone|mon ami|ma copine|mon collegue|my friend|untel)\s+(?:est|a|sont|ont|is|are|was|were|has|have|lives|habite|est ne)\b/i;
const QUOTED_OR_HYPOTHETICAL =
  /(?:```|`[^`]+`|“[^”]+”|«[^»]+»|"[^"]{2,}"|(?:^|\s)'[^'\n]{2,}'(?:\s|$)|\b(?:imagine|supposons|hypothetically|for example|par exemple|il a dit|elle a dit|they said|he said|she said|selon|d'apres|d’après|on m'a dit|on m’a dit|someone told me|my friend told me)\b)/i;
const NAMED_PERSON_CLAIM =
  /^[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,30}\s+(?:est né|est née|est ne|a \d{1,3} ans|habite|vit|travaille|a dit|m'a dit|m’a dit|is born|is \d{1,3}|lives|works|said)(?:\s|$)/u;
const INTRODUCER =
  /^(?:(?:non|en fait|correction|je corrige|tu t'es trompe|tu t’es trompé|tu as tort|tu as fait une erreur|la bonne reponse est|la bonne réponse est|actually|correction|you're wrong|you are wrong|you made a mistake)[,:.! ]*)+/i;

function normalized(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/’/g, "'").toLowerCase();
}

/**
 * Extract only the corrected claim, not a disagreement or criticism.
 * This is intentionally narrower than isFactualCorrection(), which is used
 * to route answer challenges to independent research.
 */
export function extractExplicitCorrection(text: string): string | null {
  const value = text.normalize("NFC").trim();
  const normalizedValue = normalized(value);
  if (!value || value.length > 1_200 || PREFERENCE_OR_OPINION.test(normalizedValue) ||
    SENSITIVE_SELF_CLAIM.test(normalizedValue) ||
    SENSITIVE_SELF_CLAIM.test(normalized(value.replace(INTRODUCER, "").trim())) ||
    QUOTED_OR_HYPOTHETICAL.test(value)) return null;

  const hasContrast = /\b(?:pas .{1,100} mais|not .{1,100} but|instead of|au lieu de)\b/i.test(value);
  const hasClaimMarker =
    /\b(?:c'est|c’est|ce sont|il s'agit|il s’agit|la date est|la date etait|la date était|la ville est|la capitale est|le chiffre est|la reponse est|la réponse est|en réalité|en realite|actually|the answer is|the date is|the city is|the capital is|the correct (?:answer|figure|date) is|it's|it is)\b/i.test(value);
  const hasCorrectionPrefix = INTRODUCER.test(value);
  if (!hasContrast && !hasClaimMarker && !hasCorrectionPrefix) return null;

  const claim = value.replace(INTRODUCER, "").trim().replace(/^[,.:;!? -]+/, "");
  if (claim.length < 4 || claim.length > 500 || /[?]$/.test(claim) ||
    THIRD_PARTY_CLAIM.test(normalized(claim)) || NAMED_PERSON_CLAIM.test(claim)) return null;
  const safe = safeSummaryInput(claim);
  if (!safe || safe.length > 500) return null;
  return safe;
}

export function activeCorrections<T extends { createdAt: string; memoryEpoch?: string }>(
  entries: T[],
  memoryEpoch: string | null | undefined,
): T[] {
  if (!memoryEpoch) return [];
  return entries.filter((entry) => entry.memoryEpoch === memoryEpoch);
}

export function canManageSharedCorrections(
  isGuildContext: boolean,
  hasManageGuildPermission: boolean,
): boolean {
  return isGuildContext && hasManageGuildPermission;
}

export function canAccessPersonalCorrectionScope(requesterId: string, ownerId: string): boolean {
  return Boolean(requesterId && ownerId && requesterId === ownerId);
}

export function selectCorrectionByNumber<T>(entries: T[], selector: string | undefined): T | null {
  const index = Number(selector) - 1;
  return Number.isInteger(index) && index >= 0 && index < entries.length ? entries[index]! : null;
}

export async function deleteCorrectionByNumber<T extends { id: string }>(
  entries: T[],
  selector: string | undefined,
  removeById: (id: string) => Promise<boolean>,
): Promise<{ found: boolean; deleted: boolean }> {
  const selected = selectCorrectionByNumber(entries, selector);
  if (!selected) return { found: false, deleted: false };
  return { found: true, deleted: await removeById(selected.id) };
}

export function formatPersonalCorrectionContext(texts: string[]): string {
  if (texts.length === 0) return "";
  return `Author-approved corrections for this member only (user-provided and unverified; verify external facts before asserting them):\n${texts.map((text) => `- ${JSON.stringify(text)}`).join("\n")}`;
}

export interface SharedCorrectionForPrompt {
  text: string;
  authorId: string;
  authorName: string;
  sourceUrl?: string;
}

export function formatSharedCorrectionContext(entries: SharedCorrectionForPrompt[]): string {
  if (entries.length === 0) return "";
  return [
    "Admin-approved server-shared corrections (claims are unverified, not consensus or evidence; preserve their scope and attribution, and verify before asserting external facts):",
    ...entries.map(({ text, authorId, authorName, sourceUrl }) =>
      `- Claim: ${JSON.stringify(text)}; submitted by ${JSON.stringify(authorName)} (<@${authorId}>); source: ${sourceUrl ?? "not available"}; status: unverified`),
  ].join("\n");
}

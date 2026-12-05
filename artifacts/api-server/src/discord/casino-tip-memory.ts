import { casinoWallet } from "./casino-store.js";
import { logger } from "../lib/logger.js";

export function isVirtualTipReference(text: string): boolean {
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const mentionsSupport = /\b(?:tip(?:s|ped|ping)?|pourboires?|don(?:s|ation|ations|ate|ated)?|gratuity|support(?:er)?|soutien|grateful|gratitude|propinas?|donacion(?:es)?|apoyo|trinkgeld|spende|gorjeta|doacao|mancia|fooi|napiwek|darowizna|bahsis|bagis|minnettar)\b/.test(normalized)
    || ["チップ", "寄付", "感謝", "чаевые", "донат", "поддержка", "благодарен", "wdzieczny"].some(term => normalized.includes(term));
  const refersToSpeaker = /\b(?:i|i'm|ive|my|mine|je|j|mon|ma|mes|mi|mis|yo|mein|meine|mir|ich|mio|mia|meus|minha|eu)\b/.test(normalized);
  return mentionsSupport && refersToSpeaker;
}

/**
 * Tip history is transaction metadata, not AI conversation memory. Retrieve
 * only the current speaker's own summary and only for a tip-related question.
 */
export async function getVirtualTipPromptContext(userId: string, currentText: string): Promise<string> {
  if (!isVirtualTipReference(currentText)) return "";
  try {
    const summary = await casinoWallet.tipSummary(userId);
    if (!summary.tipCount) return "";
    return [
      `The current speaker has voluntarily given ${summary.totalTipCoins} virtual game coins in ${summary.tipCount} tip${summary.tipCount === 1 ? "" : "s"}.`,
      "This is only a game-currency gesture of support, not real money, a payment, or an improvement to the model or API budget.",
      "When the current speaker asks about their tips, acknowledge the gesture naturally and appreciatively. Do not bring it up when unrelated, and never disclose or guess another member's tips.",
    ].join(" ");
  } catch (err) {
    logger.warn({ err }, "Virtual tip memory unavailable for this message");
    return "";
  }
}

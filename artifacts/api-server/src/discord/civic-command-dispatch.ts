import type { Message } from "discord.js";
import type { CivicLanguage } from "./civic-data.js";
import { handleHolidays } from "./civic-command-holidays.js";
import { handleLaw, handleLegifranceSetup } from "./civic-command-law.js";
import { handleVotes } from "./civic-command-votes.js";

export function isCivicCommand(command: string): boolean {
  return ["vote", "votes", "scrutin", "scrutins", "loi", "droit", "law", "feries", "holiday", "holidays", "jourferie", "joursferies"]
    .includes(command);
}

export async function handleCivicCommand(
  message: Message,
  command: string,
  args: string[],
  language: CivicLanguage,
): Promise<boolean> {
  if (["vote", "votes", "scrutin", "scrutins"].includes(command)) {
    await handleVotes(message, args, language);
    return true;
  }
  if (["feries", "holiday", "holidays", "jourferie", "joursferies"].includes(command)) {
    await handleHolidays(message, args, language);
    return true;
  }
  if (["loi", "droit", "law"].includes(command)) {
    if (/^(?:connecter|connect|authorize|setup)$/i.test(args[0] ?? "")) {
      await handleLegifranceSetup(message, language);
      return true;
    }
    await handleLaw(message, args, language);
    return true;
  }
  return false;
}

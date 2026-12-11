import { EmbedBuilder, type Message } from "discord.js";
import { searchAssemblyVotes, type CivicLanguage } from "./civic-data.js";
import { cleanExternalText, dateText, sendTyping, sourceFooter } from "./civic-command-format.js";
import { TEXT } from "./civic-command-text.js";

function translateVoteResult(value: string, language: CivicLanguage): string {
  const normalized = value.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const copy = TEXT[language];
  if (normalized === "adopte" || normalized.includes("a adopte")) return copy.adopted;
  if (normalized.includes("non adopte")) return copy.notAdopted;
  if (normalized === "rejete" || normalized.includes("a rejete")) return copy.rejected;
  return value ? cleanExternalText(value, 100) : "";
}

export async function handleVotes(message: Message, args: string[], language: CivicLanguage): Promise<void> {
  await sendTyping(message);
  try {
    const result = await searchAssemblyVotes(args.join(" ").slice(0, 160));
    const copy = TEXT[language];
    if (!result.votes.length) {
      await message.reply(copy.noVotes);
      return;
    }
    const embed = new EmbedBuilder()
      .setColor(0x315bba)
      .setTitle(copy.votesTitle)
      .setDescription(args.length ? `**${cleanExternalText(args.join(" "), 120)}**` : copy.latestVotes)
      .setFooter({ text: result.stale
        ? `${copy.updating} · ${sourceFooter("Assemblée nationale", result.fetchedAt, language)}`
        : sourceFooter("Assemblée nationale · 17e législature", result.fetchedAt, language) });
    for (const vote of result.votes) {
      const counts = [
        vote.forCount !== undefined ? `${copy.for}: **${vote.forCount}**` : "",
        vote.againstCount !== undefined ? `${copy.against}: **${vote.againstCount}**` : "",
        vote.abstentionCount !== undefined ? `${copy.abstentions}: **${vote.abstentionCount}**` : "",
      ].filter(Boolean).join(" · ");
      const title = `N° ${vote.number} · ${dateText(vote.date, language)}`;
      const description = [
        `**${cleanExternalText(vote.title, 300)}**`,
        vote.result ? `${translateVoteResult(vote.result, language)}${vote.kind ? ` · ${cleanExternalText(vote.kind, 80)}` : ""}` : "",
        counts,
        `[${copy.source}](${`https://www.assemblee-nationale.fr/dyn/${encodeURIComponent(vote.legislature)}/scrutins/${encodeURIComponent(vote.number)}`})`,
      ].filter(Boolean).join("\n");
      embed.addFields({ name: title, value: description.slice(0, 1_024) });
    }
    await message.reply({ embeds: [embed] });
  } catch {
    await message.reply(TEXT[language].sourceUnavailable);
  }
}

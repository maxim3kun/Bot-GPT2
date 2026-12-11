/** Embeds et boutons de choix de gobelet du Shell Game. */

import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
} from "discord.js";
import { COLORS, type Difficulty, type SGSession } from "./shellgame-shared.js";
import type { RewardResult } from "./shellgame-rewards.js";

// ── Embed builders ────────────────────────────────────────────────────────────

const DIFF_EMOJI: Record<Difficulty, string> = { easy: "🟢", medium: "🟡", hard: "🔴" };
const DIFF_LABEL: Record<Difficulty, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };

export function buildAnimEmbed(session: SGSession): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.neutral)
    .setTitle("🎩 Shell Game")
    .setDescription(
      `**${session.username}** is playing on ${DIFF_EMOJI[session.difficulty]} **${DIFF_LABEL[session.difficulty]}**\n\n` +
      `👀 **Watch carefully!** The ball starts under **Cup 1** — follow it through the shuffle!` +
      (session.wager > 0 ? `\n🪙 Mise : **${session.wager.toLocaleString("fr-FR")} pièces**` : ""),
    )
    .addFields(
      { name: "Cups",       value: `${session.numCups}`,           inline: true },
      { name: "Difficulty", value: DIFF_LABEL[session.difficulty], inline: true },
      { name: "You have",   value: "15s to choose",                inline: true },
    )
    .setImage("attachment://animation.gif")
    .setFooter({ text: "Shell Game • Don't lose track!" });
}

export function buildChoiceEmbed(session: SGSession): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.gold)
    .setTitle("🎩 Shell Game — Choose a Cup!")
    .setDescription(
      `The shuffle is done! 🎯\n\n` +
      `**Which cup is hiding the ball?**\n` +
      `You have **15 seconds** to choose. Trust your eyes!`,
    )
    .setImage("attachment://final.png")
    .setFooter({ text: "Shell Game • Only you can interact with your game" });
}

export function buildWinEmbed(session: SGSession, chosen: number, reward: RewardResult, coinsSettled: boolean): EmbedBuilder {
  const wagerResult = session.wager > 0
    ? `\n🪙 Mise gagnante : **+${session.wager.toLocaleString("fr-FR")} pièces nettes**`
    : "";
  const activityBonus = (session.dailyPlayRewardCoins ?? 0) > 0
    ? `\n🎁 Bonus de jeu quotidien : **+${session.dailyPlayRewardCoins} pièces**`
    : "";
  const pending = coinsSettled ? "" : "\n⚠️ Le solde est temporairement indisponible; la partie sera régularisée automatiquement.";
  return new EmbedBuilder()
    .setColor(COLORS.win)
    .setTitle("🎉 You found the ball!")
    .setDescription(
      `**${session.username}** correctly chose **Cup ${chosen}**! 🏆\n\n` +
      `**Reward:** ${reward.label}${wagerResult}${activityBonus}${pending}`,
    )
    .setImage("attachment://reveal.gif")
    .setFooter({ text: "Shell Game • Well done!" });
}

export function buildLoseStep1Embed(session: SGSession, chosen: number): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.lose)
    .setTitle("😬 You chose Cup " + chosen + "…")
    .setDescription(`**${session.username}** lifted Cup ${chosen}… it's empty! 😱\n\n_Revealing the correct cup…_`)
    .setFooter({ text: "Shell Game • Better luck next time!" });
}

export function buildLoseStep2Embed(session: SGSession, chosen: number, winning: number, consolation: string, coinsSettled: boolean): EmbedBuilder {
  const wagerResult = session.wager > 0 ? `\n🪙 Mise perdue : **${session.wager.toLocaleString("fr-FR")} pièces**.` : "";
  const activityBonus = (session.dailyPlayRewardCoins ?? 0) > 0
    ? `\n🎁 Bonus de jeu quotidien : **+${session.dailyPlayRewardCoins} pièces**`
    : "";
  const pending = coinsSettled ? "" : "\n⚠️ Le solde est temporairement indisponible; la partie sera régularisée automatiquement.";
  return new EmbedBuilder()
    .setColor(COLORS.lose)
    .setTitle("❌ Wrong cup!")
    .setDescription(
      `The ball was under **Cup ${winning}** the whole time! 🔮\n\n` +
      `**${session.username}** chose Cup ${chosen}.${wagerResult}${activityBonus}\n\n` +
      `**Consolation:** ${consolation}${pending}`,
    )
    .setImage("attachment://reveal.gif")
    .setFooter({ text: "Shell Game • Keep practicing!" });
}

export function buildTimeoutEmbed(session: SGSession, winning: number, refunded: boolean): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0x747f8d)
    .setTitle("⏰ Time's up!")
    .setDescription(
      `**${session.username}** ran out of time!\n` +
      `The ball was under **Cup ${winning}**.\n` +
      (refunded ? "Ta mise a été rendue." : "⚠️ Le remboursement est en attente de la banque de pièces."),
    )
    .setImage("attachment://reveal.gif")
    .setFooter({ text: "Shell Game • React faster next time!" });
}

// ── Cup selection buttons ─────────────────────────────────────────────────────

export function buildCupButtons(numCups: number, disabled = false, gameId?: string): ActionRowBuilder<ButtonBuilder>[] {
  const CUP_EMOJIS = ["1️⃣","2️⃣","3️⃣","4️⃣","5️⃣"];
  const buttons = Array.from({ length: numCups }, (_, i) =>
    new ButtonBuilder()
      .setCustomId(gameId ? `sg:cup:${gameId}:${i + 1}` : `sg:cup:${i + 1}`)
      .setLabel(`Cup ${i + 1}`)
      .setEmoji(CUP_EMOJIS[i]!)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
  );

  // Discord allows max 5 buttons per row, max 5 rows
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < buttons.length; i += 5) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(i, i + 5)));
  }
  return rows;
}

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

// ── Website viewer helpers ───────────────────────────────────────────────────
// The official MaximeGPT4 website is https://www.maximegpt.com/ ; the embed
// links out instead of relying on Discord's automatic preview.

export const WEBSITE_URL = "https://www.maximegpt.com/";
export const WEBSITE_SECTIONS = [
  { label: "Top",    emoji: "🔝", scrollTo: 0    },
];

export function buildWebsiteMessage(sectionIndex: number) {
  const section = WEBSITE_SECTIONS[sectionIndex]!;

  const embed = new EmbedBuilder()
    .setTitle(`🌐 MaximeGPT4 ${section.emoji}`)
    .setURL(WEBSITE_URL)
    .setDescription("Ouvrir le site avec le bouton ci-dessous. L’aperçu automatique n’est pas affiché : la protection du site peut présenter une vérification de navigateur au lieu de la page.")
    .setColor(0x5865f2)
    .setFooter({ text: "Made with ❤️ by Maxime • www.maximeGPT.com" });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel("🌐 Open Site")
      .setStyle(ButtonStyle.Link)
      .setURL(WEBSITE_URL),
  );

  return { embeds: [embed], components: [row] };
}

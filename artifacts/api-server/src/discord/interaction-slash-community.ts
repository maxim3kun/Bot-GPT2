import { GuildMember, PermissionFlagsBits } from "discord.js";
import { startQuestSetup, showQuestList, showQuestProfile, resetQuests, addQuestWithCoach, showQuestStats, negotiateQuests, improveActiveQuests } from "./quests";
import { handleProfileCosmeticSlashCommand } from "./player-profile-cosmetics.js";
import { loadPlayerProfileCardData } from "./player-profile-card-data.js";
import type { SlashCommandContext } from "./interaction-context.js";

// Community slash commands: quests, welcome message and schedule setup,
// and the player profile card.
// Extracted from the slash command switch without behaviour changes;

export async function handleSlashCommunityCommand(ctx: SlashCommandContext): Promise<boolean> {
  const { interaction, fakeMsg, openai } = ctx;
  switch (interaction.commandName) {
    case "quest": {
      const action = interaction.options.getString("action") ?? "start";
      if      (action === "list")    await showQuestList(fakeMsg);
      else if (action === "profile") await showQuestProfile(fakeMsg);
      else if (action === "stats")   await showQuestStats(fakeMsg);
      else if (action === "reset")   await resetQuests(fakeMsg);
      else if (action === "add") {
        await addQuestWithCoach(
          fakeMsg,
          interaction.options.getString("goal") ?? "",
          openai,
          { details: interaction.options.getString("details") ?? "", allowFollowup: false },
        );
      } else if (action === "edit" || action === "negotiate") {
        await negotiateQuests(
          fakeMsg,
          openai,
          interaction.options.getString("request") ?? "",
          interaction.options.getString("details") ?? "",
          false,
        );
      } else if (action === "improve") {
        await improveActiveQuests(fakeMsg, openai, false);
      } else await startQuestSetup(fakeMsg, openai);
      break;
    }

    case "welcome": {
      if (!interaction.guildId) { await interaction.editReply("❌ Server only."); break; }
      const memberObj = interaction.member instanceof GuildMember ? interaction.member : null;
      const isAdminUser = memberObj?.permissions.has(PermissionFlagsBits.Administrator) || memberObj?.permissions.has(PermissionFlagsBits.ManageGuild);
      if (!isAdminUser) {
        const loc = interaction.locale;
        await interaction.editReply(loc.startsWith("fr") ? "❌ Réservé aux admins." : loc.startsWith("es") ? "❌ Solo administradores." : "❌ Admin only.");
        break;
      }
      const wSub = interaction.options.getSubcommand();
      const wGuildId = interaction.guildId;
      const wLocale = interaction.locale;
      if (wSub === "set") {
        const ch = interaction.options.getChannel("channel", true);
        const { handleWelcomeSlashSet } = await import("./welcome.js");
        await handleWelcomeSlashSet(wGuildId, ch.id, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
      } else if (wSub === "message") {
        const txt = interaction.options.getString("text", true);
        const { handleWelcomeSlashMsg } = await import("./welcome.js");
        await handleWelcomeSlashMsg(wGuildId, txt, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
      } else if (wSub === "clear") {
        const { handleWelcomeSlashClear } = await import("./welcome.js");
        await handleWelcomeSlashClear(wGuildId, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
      } else if (wSub === "status") {
        const { handleWelcomeSlashStatus } = await import("./welcome.js");
        await handleWelcomeSlashStatus(wGuildId, wLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
      }
      break;
    }

    case "schedule": {
      if (!interaction.guildId) { await interaction.editReply("❌ Server only."); break; }
      const schSub = interaction.options.getSubcommand();
      const schGuildId = interaction.guildId;
      const schLocale = interaction.locale;
      const memberObj2 = interaction.member instanceof GuildMember ? interaction.member : null;
      const isSchAdmin = memberObj2?.permissions.has(PermissionFlagsBits.Administrator) || memberObj2?.permissions.has(PermissionFlagsBits.ManageGuild);
      const { handleScheduleSlash } = await import("./schedule.js");
      await handleScheduleSlash(schSub, schGuildId, interaction, isSchAdmin ?? false, schLocale, (o) => interaction.editReply(o as Parameters<typeof interaction.editReply>[0]));
      break;
    }

    case "profile": {
      await handleProfileCosmeticSlashCommand(interaction, async () => {
        let member: GuildMember | null = null;
        if (interaction.member instanceof GuildMember) {
          member = interaction.member;
        } else if (interaction.guild) {
          member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        }
        return loadPlayerProfileCardData(
          interaction.user,
          member,
          interaction.guildId,
          interaction.guild?.name ?? null,
        );
      });
      break;
    }
    default:
      return false;
  }
  return true;
}

// Commande slash /quest : quêtes personnelles assistées par IA.
import { SlashCommandBuilder } from "discord.js";

export const QUEST_SLASH_COMMANDS = [
  // ── Quest ─────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("quest")
    .setDescription("Manage your personal quests and goals")
    .setDescriptionLocalizations({ fr: "Créer et modifier tes quêtes personnelles avec l’IA" })
    .addStringOption(opt =>
      opt.setName("action")
        .setDescription("Choose a quest action; AI edits need your confirmation")
        .setDescriptionLocalizations({ fr: "Choisir une action; l’IA demande ta confirmation avant un changement" })
        .setRequired(false)
        .addChoices(
          { name: "start — Create quests with AI",   value: "start"   },
          { name: "list — View your quests",          value: "list"    },
          { name: "profile — Level & XP",             value: "profile" },
          { name: "stats — 7-day chart",              value: "stats"   },
          { name: "reset — Reset all quests",         value: "reset"   },
          { name: "add — Create one quest with AI",   name_localizations: { fr: "add — Créer une quête avec l’IA" }, value: "add" },
          { name: "edit — Suggest changes to active quests", name_localizations: { fr: "edit — Modifier mes quêtes actives" }, value: "edit" },
          { name: "improve — Review and clarify active quests", name_localizations: { fr: "improve — Améliorer mes quêtes actives" }, value: "improve" },
          { name: "negotiate — Discuss an edit",      name_localizations: { fr: "negotiate — Décrire une modification" }, value: "negotiate" },
        ),
    )
    .addStringOption(opt =>
      opt.setName("goal")
        .setDescription("Your goal for action:add; the AI asks if the success condition is unclear")
        .setDescriptionLocalizations({ fr: "Ton objectif pour action:add; l’IA demande une précision si nécessaire" })
        .setRequired(false)
        .setMaxLength(240),
    )
    .addStringOption(opt =>
      opt.setName("request")
        .setDescription("What to change in your active quests; completed quests stay unchanged")
        .setDescriptionLocalizations({ fr: "Changement souhaité sur tes quêtes actives; les quêtes terminées restent intactes" })
        .setRequired(false)
        .setMaxLength(500),
    )
    .addStringOption(opt =>
      opt.setName("details")
        .setDescription("Extra detail if the AI asks a question")
        .setDescriptionLocalizations({ fr: "Précision à fournir si l’IA pose une question" })
        .setRequired(false)
        .setMaxLength(500),
    )
    .toJSON(),
] as const;

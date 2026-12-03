import {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  type MessageComponentInteraction,
} from "discord.js";
import {
  getConsent,
  getGeminiRoutingConsent,
  resetGeminiRoutingConsent,
  setGeminiRoutingConsent,
} from "./ai-consent.js";

type PanelRow = ActionRowBuilder<StringSelectMenuBuilder>;

interface OwnerAiSettingsPanelOptions {
  ownerId: string;
  selectId: string;
  update: (content: string, row?: PanelRow) => Promise<void>;
  openStylePreferences: (interaction: MessageComponentInteraction) => Promise<void>;
  returnHome: (interaction: MessageComponentInteraction) => Promise<void>;
}

function consentLabel(status: "accepted" | "declined" | "unknown"): string {
  if (status === "accepted") return "autorisé";
  if (status === "declined") return "refusé";
  return "aucun choix enregistré";
}

function selectRow(selectId: string): PanelRow {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(selectId)
      .setPlaceholder("Réglages IA personnels")
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions([
        {
          label: "Autoriser Gemini",
          value: "ai:gemini:on",
          description: "Pour le routage des demandes mélangées difficiles",
        },
        {
          label: "Désactiver Gemini",
          value: "ai:gemini:off",
          description: "Le découpage local et Groq restent utilisés",
        },
        {
          label: "Réinitialiser mon choix Gemini",
          value: "ai:gemini:reset",
          description: "Le bot te reposera la question si nécessaire",
        },
        {
          label: "Préférences de réponse",
          value: "ai:style",
          description: "Longueur et ton des réponses",
        },
        { label: "Actualiser l’état", value: "ai:root" },
        { label: "Retour au panneau", value: "ai:back" },
      ]),
  );
}

export function createOwnerAiSettingsPanel(options: OwnerAiSettingsPanelOptions) {
  const { ownerId, selectId, update, openStylePreferences, returnHome } = options;

  const show = async (prefix = "") => {
    const [generalConsent, geminiConsent] = await Promise.all([
      getConsent(ownerId),
      getGeminiRoutingConsent(ownerId),
    ]);
    await update(
      `${prefix}🧠 **Réglages IA personnels**\n` +
      `Accord général IA : **${consentLabel(generalConsent)}**\n` +
      `Routage Gemini : **${consentLabel(geminiConsent)}**\n\n` +
      "Gemini ne reçoit que le texte de la demande actuelle pour aider à séparer les thèmes difficiles. Il ne reçoit ni tes souvenirs privés ni l’historique. Groq rédige toujours la réponse finale. Si Gemini est désactivé ou sans accord, le bot reste sur son découpage local et Groq.",
      selectRow(selectId),
    );
  };

  return {
    async open(interaction: MessageComponentInteraction) {
      if (!interaction.deferred && !interaction.replied) await interaction.deferUpdate();
      await show();
    },

    async handleSelect(interaction: MessageComponentInteraction, value: string): Promise<boolean> {
      if (!value.startsWith("ai:")) return false;
      if (value === "ai:style") {
        await openStylePreferences(interaction);
        return true;
      }
      if (value === "ai:back") {
        await returnHome(interaction);
        return true;
      }
      if (value === "ai:root") {
        await interaction.deferUpdate();
        await show();
        return true;
      }

      await interaction.deferUpdate();
      if (value === "ai:gemini:on" || value === "ai:gemini:off") {
        const status = value.endsWith(":on") ? "accepted" : "declined";
        const saved = await setGeminiRoutingConsent(ownerId, status);
        const prefix = saved
          ? status === "accepted"
            ? "✅ Gemini est autorisé pour ton compte.\n"
            : "✅ Gemini est désactivé pour ton compte.\n"
          : status === "accepted"
            ? "⚠️ Gemini est autorisé pour cette session, mais le choix n’a pas pu être enregistré.\n"
            : "⚠️ Gemini est désactivé pour cette session, mais le choix n’a pas pu être enregistré.\n";
        await show(prefix);
        return true;
      }
      if (value === "ai:gemini:reset") {
        const saved = await resetGeminiRoutingConsent(ownerId);
        await show(saved
          ? "♻️ Le choix Gemini a été réinitialisé.\n"
          : "⚠️ Le choix Gemini a été réinitialisé pour cette session, mais la réinitialisation n’a pas pu être enregistrée.\n");
        return true;
      }
      await show("⚠️ Ce réglage IA n’est pas reconnu.\n");
      return true;
    },
  };
}

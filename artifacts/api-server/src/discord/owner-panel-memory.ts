import type { Message, MessageComponentInteraction, StringSelectMenuInteraction } from "discord.js";
import { getAiMemory, saveAiMemory } from "../lib/db.js";
import { handleAiMemoryCommand } from "./ai-memory.js";
import {
  selectRow,
  menuPayload,
  type OwnerPanelShowConfirm,
  type OwnerPanelShowModal,
  type OwnerPanelUpdate,
} from "./owner-panel-ui.js";

interface OwnerMemoryPanelOptions {
  message: Message;
  selectId: string;
  update: OwnerPanelUpdate;
  showModal: OwnerPanelShowModal;
  showConfirm: OwnerPanelShowConfirm;
  openKnowledge: (interaction: MessageComponentInteraction) => Promise<void>;
}

export function createOwnerMemoryPanel(options: OwnerMemoryPanelOptions) {
  const { message, selectId, update, showModal, showConfirm, openKnowledge } = options;
  const showMemory = async (interaction: MessageComponentInteraction) => {
    await interaction.update(menuPayload(
      "🧠 **Ma mémoire personnelle**\nLes notes restent privées et les mêmes règles de consentement s’appliquent.",
      selectRow(selectId, "Choisir une action mémoire", [
        { label: "Consulter ma mémoire", value: "memory:view" },
        { label: "Ajouter un souvenir", value: "memory:add" },
        { label: "Supprimer une note", value: "memory:delete-one" },
        { label: "Activer les résumés automatiques", value: "memory:auto-on" },
        { label: "Désactiver les résumés automatiques", value: "memory:auto-off" },
        { label: "Gérer les questions/réponses", value: "memory:knowledge" },
        { label: "Tout supprimer", value: "memory:forget-all" },
        { label: "Retour", value: "back" },
      ]),
    ));
  };
  const rowForMemory = async () => selectRow(selectId, "Choisir une action mémoire", [
    { label: "Consulter ma mémoire", value: "memory:view" },
    { label: "Ajouter un souvenir", value: "memory:add" },
    { label: "Supprimer une note", value: "memory:delete-one" },
    { label: "Activer les résumés automatiques", value: "memory:auto-on" },
    { label: "Désactiver les résumés automatiques", value: "memory:auto-off" },
    { label: "Gérer les questions/réponses", value: "memory:knowledge" },
    { label: "Tout supprimer", value: "memory:forget-all" },
    { label: "Retour", value: "back" },
  ]);
  const handleSelect = async (interaction: StringSelectMenuInteraction, value: string): Promise<boolean> => {
    if (value.startsWith("memory:")) {
      const action = value.slice("memory:".length);
      if (action === "view") {
        await interaction.deferUpdate();
        await handleAiMemoryCommand(message, ["memory"]);
        await update("Je t’ai envoyé ta mémoire personnelle dans ce DM.", await rowForMemory());
      } else if (action === "add") {
        await showModal(interaction, "memory:add");
      } else if (action === "knowledge") {
        await openKnowledge(interaction);
      } else if (action === "delete-one") {
        await interaction.deferUpdate();
        const entries = await getAiMemory("direct-message", message.author.id);
        if (!entries.length) {
          await update("Ta mémoire en DM ne contient aucune note à supprimer.", await rowForMemory());
          return true;
        }
        await update(
          "Choisis la note à supprimer. Le numéro affiché correspond à celui de `!ai memory`.",
          selectRow(selectId, "Choisir une note", [
            ...entries.slice(0, 24).map((entry, index) => ({
              label: `${index + 1}. ${entry.text}`,
              value: `memory:delete:${entry.id}`,
            })),
            { label: "Retour", value: "back" },
          ]),
        );
      } else if (action.startsWith("delete:")) {
        await interaction.deferUpdate();
        const entries = await getAiMemory("direct-message", message.author.id);
        const index = entries.findIndex((entry) => entry.id === action.slice("delete:".length));
        if (index < 0) {
          await update("Cette note n’existe plus. Rouvre la liste pour choisir une note actuelle.", await rowForMemory());
          return true;
        }
        entries.splice(index, 1);
        const saved = await saveAiMemory("direct-message", message.author.id, entries);
        await message.reply(saved
          ? "✅ Cette note de mémoire en DM a été supprimée."
          : "⚠️ La suppression n’a pas pu être confirmée.");
        await update(saved ? "Note supprimée." : "La note n’a pas été supprimée.", await rowForMemory());
      } else if (action === "auto-on" || action === "auto-off") {
        await interaction.deferUpdate();
        await handleAiMemoryCommand(message, ["memory", "auto", action === "auto-on" ? "on" : "off"]);
        await update("Lis le résultat du réglage dans le message précédent avant de considérer le changement confirmé.", await rowForMemory());
      } else if (action === "forget-all") {
        await showConfirm(interaction, "memory:forget-all", "Supprimer toutes tes notes et le résumé automatique de tes DM ?");
      }
      return true;
    }
    return false;
  };
  const confirmForgetAll = async () => {
    await handleAiMemoryCommand(message, ["forget", "all"]);
    await update("Lis le résultat de la suppression dans le message précédent pour vérifier que l’effacement est confirmé.", await rowForMemory());
  };

  return { open: showMemory, rowForMemory, handleSelect, confirmForgetAll };
}

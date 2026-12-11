import type { Client, Message, MessageComponentInteraction, StringSelectMenuInteraction } from "discord.js";
import { customCommandStore } from "./custom-command-store.js";
import { handleCustomCommandManagement } from "./custom-commands.js";
import {
  selectRow,
  menuPayload,
  type OwnerPanelShowModal,
  type OwnerPanelUpdate,
} from "./owner-panel-ui.js";

interface OwnerCommandsPanelOptions {
  message: Message;
  client: Client;
  selectId: string;
  update: OwnerPanelUpdate;
  showModal: OwnerPanelShowModal;
}

export function createOwnerCommandsPanel(options: OwnerCommandsPanelOptions) {
  const { message, client, selectId, update, showModal } = options;
  const showCommands = async (interaction: MessageComponentInteraction) => {
    await interaction.update(menuPayload(
      "⌨️ **Commandes personnalisées**\nLes réponses texte restent fixes. Les actions viennent d’une liste fermée; les annonces demandent une confirmation.",
      selectRow(selectId, "Choisir une action de commande", [
        { label: "Créer une commande texte", value: "commands:create" },
        { label: "Créer une commande action", value: "commands:create-action" },
        { label: "Afficher mes commandes", value: "commands:list" },
        { label: "Modifier une commande", value: "commands:edit" },
        { label: "Activer ou désactiver", value: "commands:toggle" },
        { label: "Supprimer une commande", value: "commands:delete" },
        { label: "Retour", value: "back" },
      ]),
    ));
  };
  const rowForCommands = async () => selectRow(selectId, "Choisir une action de commande", [
    { label: "Créer une commande texte", value: "commands:create" },
    { label: "Créer une commande action", value: "commands:create-action" },
    { label: "Afficher mes commandes", value: "commands:list" },
    { label: "Modifier une commande", value: "commands:edit" },
    { label: "Activer ou désactiver", value: "commands:toggle" },
    { label: "Supprimer une commande", value: "commands:delete" },
    { label: "Retour", value: "back" },
  ]);
  const handleSelect = async (interaction: StringSelectMenuInteraction, value: string): Promise<boolean> => {
    if (value.startsWith("commands:")) {
      const action = value.slice("commands:".length);
      if (action === "create") {
        await showModal(interaction, "commands:create");
      } else if (action === "create-action") {
        await showModal(interaction, "commands:create-action");
      } else if (action === "list") {
        await interaction.deferUpdate();
        try {
          const commands = await customCommandStore.list(client.user?.id ?? "");
          const summary = commands.length
            ? `📋 **Commandes personnalisées (${commands.length}/50)**\n${commands.map((command) =>
              `• ${command.enabled ? "✅" : "⏸️"} \`!${command.name}\` — ${command.type === "text" ? "texte" : command.action.kind}`,
            ).join("\n")}`
            : "📋 Aucune commande personnalisée enregistrée.";
          await message.author.send({ content: summary, allowedMentions: { parse: [] } });
          await update("Je t’ai envoyé la liste de tes commandes dans ce DM.", await rowForCommands());
        } catch {
          await update("⚠️ Le stockage est indisponible; je n’ai pas pu confirmer la liste.", await rowForCommands());
        }
      } else if (["edit", "toggle", "delete"].includes(action)) {
        await interaction.deferUpdate();
        try {
          const commands = await customCommandStore.list(client.user?.id ?? "");
          if (!commands.length) {
            await update("Aucune commande personnalisée enregistrée.", await rowForCommands());
            return true;
          }
          const label = action === "edit" ? "à modifier" : action === "toggle" ? "à activer ou désactiver" : "à supprimer";
          await update(
            `Choisis une commande ${label}. Le menu affiche les 24 premières; les autres restent gérables avec \`!custom ${action === "toggle" ? "enable|disable" : action} nom\` en DM.`,
            selectRow(selectId, "Choisir une commande", [
              ...commands.slice(0, 24).map((command) => ({
                label: `${command.enabled ? "✅" : "⏸️"} !${command.name}`,
                value: `commands:${action}:${command.name}`,
                description: command.type === "text" ? "Réponse fixe" : `Action · ${command.action.kind}`,
              })),
              { label: "Retour", value: "back" },
            ]),
          );
        } catch {
          await update("⚠️ Le stockage est indisponible.", await rowForCommands());
        }
      } else if (action.startsWith("edit:")) {
        const name = action.slice("edit:".length);
        const command = await customCommandStore.get(client.user?.id ?? "", name).catch(() => null);
        if (!command) {
          await update("Cette commande n’existe plus.", await rowForCommands());
          return true;
        }
        await showModal(
          interaction,
          command.type === "action" ? "commands:edit-action" : "commands:edit-text",
          undefined,
          undefined,
          name,
        );
      } else if (action.startsWith("toggle:")) {
        await interaction.deferUpdate();
        const name = action.slice("toggle:".length);
        const command = await customCommandStore.get(client.user?.id ?? "", name).catch(() => null);
        if (!command) {
          await update("Cette commande n’existe plus.", await rowForCommands());
          return true;
        }
        await handleCustomCommandManagement(message, [command.enabled ? "disable" : "enable", name]);
        await update("Lis le résultat de l’activation dans le message précédent.", await rowForCommands());
      } else if (action.startsWith("delete:")) {
        await interaction.deferUpdate();
        await handleCustomCommandManagement(message, ["delete", action.slice("delete:".length)]);
        await update("Lis le résultat de suppression dans le message précédent avant de considérer la commande supprimée.", await rowForCommands());
      }
      return true;
    }
    return false;
  };

  return { open: showCommands, rowForCommands, handleSelect };
}

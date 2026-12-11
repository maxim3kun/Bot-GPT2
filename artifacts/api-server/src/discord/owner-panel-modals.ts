import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Client,
  type Message,
  type MessageComponentInteraction,
} from "discord.js";
import { handleAiMemoryCommand } from "./ai-memory.js";
import { customCommandStore } from "./custom-command-store.js";
import { handleCustomCommandManagement } from "./custom-commands.js";
import { handleServerAdminDmCommand } from "./server-admin-dm.js";
import { getPrefix } from "./prefix-store.js";
import {
  menuPayload,
  type OwnerPanelModalKind,
  type OwnerPanelRow,
  type OwnerPanelUpdate,
} from "./owner-panel-ui.js";

interface OwnerPanelModalsOptions {
  message: Message;
  client: Client;
  panelId: string;
  update: OwnerPanelUpdate;
  rowForMemory: () => Promise<OwnerPanelRow>;
  rowForCommands: () => Promise<OwnerPanelRow>;
  rowForServer: (guildId: string) => Promise<OwnerPanelRow>;
}

export function createOwnerPanelModals(options: OwnerPanelModalsOptions) {
  const { message, client, panelId, update, rowForMemory, rowForCommands, rowForServer } = options;
  const showModal = async (
    interaction: MessageComponentInteraction,
    kind: OwnerPanelModalKind,
    guildId?: string,
    channelId?: string,
    commandName?: string,
  ) => {
    const customId = `${panelId}:modal:${kind}`;
    const modal = new ModalBuilder().setCustomId(customId);
    if (kind === "memory:add") {
      modal.setTitle("Ajouter un souvenir");
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("text").setLabel("Information à mémoriser")
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500),
      ));
    } else if (kind === "commands:create") {
      modal.setTitle("Créer une commande texte");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("name").setLabel("Nom sans le préfixe !")
            .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("response").setLabel("Réponse fixe")
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1500),
        ),
      );
    } else if (kind === "commands:create-action") {
      modal.setTitle("Créer une commande action");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("name").setLabel("Nom sans le préfixe !")
            .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(32),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("definition")
            .setLabel("Action permise et paramètres (ex. minesweeper | easy)")
            .setPlaceholder("minesweeper | easy, connect4, guessnumber, announce | texte")
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1900),
        ),
      );
    } else if (kind === "commands:edit-text" || kind === "commands:edit-action") {
      modal.setTitle(kind === "commands:edit-action" ? "Modifier une commande action" : "Modifier une commande texte");
      const current = await customCommandStore.get(client.user?.id ?? "", commandName ?? "").catch(() => null);
      if (!current || kind === "commands:edit-action" !== (current.type === "action")) {
        await interaction.update(menuPayload("Cette commande n’existe plus ou a changé de type.", await rowForCommands()));
        return;
      }
      const definitionValue = current?.type === "action"
        ? current.action.kind === "announcement" ? `announce | ${current.action.content}`
          : current.action.game === "minesweeper" ? `minesweeper | ${current.action.difficulty}`
            : current.action.game === "connect4" ? "connect4" : "guessnumber"
        : current?.type === "text" ? current.response : "";
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("definition")
            .setLabel(kind === "commands:edit-action" ? "Action permise et paramètres" : "Réponse fixe")
            .setStyle(TextInputStyle.Paragraph).setRequired(true)
            .setMaxLength(kind === "commands:edit-action" ? 1900 : 1500)
            .setValue(definitionValue),
        ),
      );
    } else if (kind === "welcome:message") {
      modal.setTitle("Modifier le message de bienvenue");
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("text").setLabel("Texte; variables {user}, {server}, {count}")
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1900),
      ));
    } else if (kind === "server:prefix") {
      modal.setTitle("Changer le préfixe du serveur");
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("prefix").setLabel("Nouveau préfixe (1 à 3 caractères)")
          .setPlaceholder(`Actuel : ${getPrefix(guildId ?? null)}`)
          .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(3),
      ));
    } else if (kind === "schedule:once" || kind === "schedule:daily") {
      modal.setTitle(kind === "schedule:daily" ? "Message quotidien" : "Message ponctuel");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("time").setLabel("Heure UTC au format HH:MM")
            .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(5).setMaxLength(5),
        ),
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("text").setLabel("Texte à envoyer")
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1900),
        ),
      );
    } else {
      modal.setTitle("Annuler un message planifié");
      modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("id").setLabel("ID depuis la liste des messages planifiés")
          .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(3).setMaxLength(12),
      ));
    }

    await interaction.showModal(modal);
    const submitted = await interaction.awaitModalSubmit({
      time: 2 * 60_000,
      filter: (candidate) => candidate.customId === customId && candidate.user.id === message.author.id,
    }).catch(() => null);
    if (!submitted) {
      const row = kind === "memory:add"
        ? await rowForMemory()
        : kind.startsWith("commands:")
          ? await rowForCommands()
          : guildId ? await rowForServer(guildId) : undefined;
      await update("⌛ Le formulaire a expiré. Aucun changement n’a été appliqué.", row);
      return;
    }
    await submitted.deferUpdate().catch(() => undefined);
    if (kind === "memory:add") {
      await handleAiMemoryCommand(message, ["remember", submitted.fields.getTextInputValue("text")]);
      await update("Lis le résultat du gestionnaire mémoire dans le message précédent avant de considérer le souvenir enregistré.", await rowForMemory());
    } else if (kind === "commands:create") {
      const name = submitted.fields.getTextInputValue("name").trim();
      const response = submitted.fields.getTextInputValue("response");
      await handleCustomCommandManagement(message, ["create", `${name} | ${response}`]);
      await update("Lis le résultat dans le message précédent avant de considérer la commande créée.", await rowForCommands());
    } else if (kind === "commands:create-action") {
      const name = submitted.fields.getTextInputValue("name").trim();
      const definition = submitted.fields.getTextInputValue("definition");
      await handleCustomCommandManagement(message, ["create-action", `${name} | ${definition}`]);
      await update("Lis l’aperçu dans le message précédent et confirme-le pour enregistrer l’action.", await rowForCommands());
    } else if (kind === "commands:edit-text" && commandName) {
      const response = submitted.fields.getTextInputValue("definition");
      await handleCustomCommandManagement(message, ["edit", `${commandName} | ${response}`]);
      await update("Lis le résultat de modification dans le message précédent.", await rowForCommands());
    } else if (kind === "commands:edit-action" && commandName) {
      const definition = submitted.fields.getTextInputValue("definition");
      await handleCustomCommandManagement(message, ["edit-action", `${commandName} | ${definition}`]);
      await update("Lis l’aperçu dans le message précédent et confirme-le pour enregistrer l’action.", await rowForCommands());
    } else if (kind === "welcome:message" && guildId) {
      await handleServerAdminDmCommand(message, client, [guildId, "welcome", "msg", submitted.fields.getTextInputValue("text")]);
      await update("Le résultat a été envoyé dans ce DM. Consulte-le avant de considérer le réglage modifié.", await rowForServer(guildId));
    } else if (kind === "server:prefix" && guildId) {
      await handleServerAdminDmCommand(message, client, [guildId, "prefix", submitted.fields.getTextInputValue("prefix").trim()]);
      await update("Lis le résultat du changement de préfixe dans le message précédent.", await rowForServer(guildId));
    } else if ((kind === "schedule:once" || kind === "schedule:daily") && guildId && channelId) {
      const repeat = kind === "schedule:daily" ? "daily" : "set";
      const time = submitted.fields.getTextInputValue("time").trim();
      const text = submitted.fields.getTextInputValue("text");
      await handleServerAdminDmCommand(message, client, [guildId, "schedule", repeat, time, `<#${channelId}>`, text]);
      await update("Le résultat a été envoyé dans ce DM. Consulte-le avant de considérer le message planifié.", await rowForServer(guildId));
    } else if (kind === "schedule:cancel" && guildId) {
      await handleServerAdminDmCommand(message, client, [guildId, "schedule", "cancel", submitted.fields.getTextInputValue("id")]);
      await update("Le résultat de l’annulation a été envoyé dans ce DM.", await rowForServer(guildId));
    }
  };

  return { showModal };
}

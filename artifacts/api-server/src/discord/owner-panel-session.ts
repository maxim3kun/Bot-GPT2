import { randomUUID } from "node:crypto";
import {
  ButtonStyle,
  ChannelType,
  type Client,
  type Message,
  type MessageComponentInteraction,
} from "discord.js";
import { logger } from "../lib/logger.js";
import { isBotOwner } from "./owner.js";
import { createOwnerKnowledgePanel } from "./owner-knowledge-panel.js";
import { createOwnerAiSettingsPanel } from "./owner-ai-settings-panel.js";
import { createOwnerLearningPanel } from "./owner-learning-panel.js";
import { createOwnerMemoryPanel } from "./owner-panel-memory.js";
import { createOwnerCommandsPanel } from "./owner-panel-commands.js";
import { createOwnerServersPanel } from "./owner-panel-servers.js";
import { createOwnerPanelModals } from "./owner-panel-modals.js";
import {
  selectRow,
  buttonRow,
  menuPayload,
  showOwnerPanelConfirm,
  type OwnerPanelShowConfirm,
  type OwnerPanelShowModal,
  type OwnerPanelState,
  type OwnerPanelUpdate,
} from "./owner-panel-ui.js";

export function canOpenOwnerPanel(userId: string, isDm: boolean): boolean {
  return isDm && isBotOwner(userId);
}

export async function openOwnerPanel(message: Message, client: Client): Promise<boolean> {
  if (message.channel.type !== ChannelType.DM) {
    await message.reply("🔒 Ouvre un message privé avec le bot pour utiliser le panneau propriétaire.");
    return true;
  }
  if (!canOpenOwnerPanel(message.author.id, true)) {
    await message.reply("🔒 Ce panneau privé est réservé au propriétaire du bot.");
    return true;
  }

  const panelId = randomUUID();
  const selectId = `${panelId}:select`;
  const panel = await message.reply(menuPayload(
    "🛠️ **Panneau privé de Maxim3kun**\nChoisis une catégorie. Les commandes personnelles et réglages serveur restent protégés par leurs contrôles habituels.",
    selectRow(selectId, "Choisir une catégorie", [
      { label: "Ma mémoire", value: "category:memory", description: "Consulter, ajouter ou gérer tes souvenirs" },
      { label: "Commandes personnalisées", value: "category:commands", description: "Gérer les réponses texte et les actions permises" },
      { label: "Réglages IA", value: "category:ai", description: "Gemini et préférences de réponse personnelles" },
      { label: "Améliorer le bot", value: "category:learning", description: "Répondre à ses questions d’amélioration" },
      { label: "Réglages serveur", value: "category:servers", description: "Langue, préfixe, accueil et outils serveur" },
      { label: "Réponses classées", value: "category:knowledge", description: "Gérer les questions/réponses du bot" },
    ]),
  ));
  const collector = panel.createMessageComponentCollector({ time: 10 * 60_000 });
  const state: OwnerPanelState = { selectedGuildId: null, pendingSchedule: null, pendingConfirmation: null };

  const update: OwnerPanelUpdate = async (content, row) => {
    await panel.edit(menuPayload(content, row)).catch((error) => {
      logger.error({ err: error }, "Owner panel message could not be updated");
    });
  };
  let learningPanel: ReturnType<typeof createOwnerLearningPanel>;
  const knowledgePanel = createOwnerKnowledgePanel({
    message,
    panelId,
    selectId,
    update,
    markLearningQuestionAnswered: (questionId) => learningPanel.markAnswered(questionId),
  });
  const showHome = async (interaction: MessageComponentInteraction) => {
    state.selectedGuildId = null;
    state.pendingSchedule = null;
    state.pendingConfirmation = null;
    await interaction.update(menuPayload(
      "🛠️ **Panneau privé de Maxim3kun**\nChoisis une catégorie.",
      selectRow(selectId, "Choisir une catégorie", [
        { label: "Ma mémoire", value: "category:memory", description: "Consulter, ajouter ou gérer tes souvenirs" },
        { label: "Commandes personnalisées", value: "category:commands", description: "Gérer les réponses texte et les actions permises" },
        { label: "Réglages IA", value: "category:ai", description: "Gemini et préférences de réponse personnelles" },
        { label: "Améliorer le bot", value: "category:learning", description: "Répondre à ses questions d’amélioration" },
        { label: "Réglages serveur", value: "category:servers", description: "Langue, préfixe, accueil et outils serveur" },
        { label: "Réponses classées", value: "category:knowledge", description: "Gérer les questions/réponses du bot" },
      ]),
    ));
  };
  const aiSettingsPanel = createOwnerAiSettingsPanel({
    ownerId: message.author.id,
    selectId,
    update,
    openStylePreferences: (interaction) => knowledgePanel.openPreferences(interaction),
    returnHome: showHome,
  });
  learningPanel = createOwnerLearningPanel({
    ownerId: message.author.id,
    selectId,
    update,
    beginAnswer: (interaction, question, questionId) =>
      knowledgePanel.beginFromSuggestedQuestion(interaction, question, questionId),
    returnHome: showHome,
  });
  let modalPanel: ReturnType<typeof createOwnerPanelModals>;
  const showModal: OwnerPanelShowModal = (interaction, kind, guildId, channelId, commandName) =>
    modalPanel.showModal(interaction, kind, guildId, channelId, commandName);
  const showConfirm: OwnerPanelShowConfirm = (interaction, action, prompt) =>
    showOwnerPanelConfirm(state, panelId, interaction, action, prompt);
  const memoryPanel = createOwnerMemoryPanel({
    message,
    selectId,
    update,
    showModal,
    showConfirm,
    openKnowledge: (interaction) => knowledgePanel.open(interaction),
  });
  const commandsPanel = createOwnerCommandsPanel({ message, client, selectId, update, showModal });
  const serversPanel = createOwnerServersPanel({
    message,
    client,
    panelId,
    selectId,
    state,
    update,
    showModal,
    showConfirm,
  });
  modalPanel = createOwnerPanelModals({
    message,
    client,
    panelId,
    update,
    rowForMemory: memoryPanel.rowForMemory,
    rowForCommands: commandsPanel.rowForCommands,
    rowForServer: serversPanel.rowForServer,
  });
  collector.on("collect", async (interaction) => {
    if (interaction.user.id !== message.author.id || !isBotOwner(interaction.user.id)) {
      await interaction.reply({ content: "🔒 Ce panneau appartient au propriétaire du bot.", ephemeral: true }).catch(() => undefined);
      return;
    }
    try {
      if (interaction.isButton()) {
        if (await knowledgePanel.handleButton(interaction)) return;
        if (interaction.customId === `${panelId}:back`) {
          await showHome(interaction);
          return;
        }
        if (interaction.customId === `${panelId}:back-server` && state.selectedGuildId) {
          const guild = client.guilds.cache.get(state.selectedGuildId);
          if (guild) await serversPanel.showServerActions(interaction, guild);
          else await showHome(interaction);
          return;
        }
        if (interaction.customId === `${panelId}:cancel`) {
          state.pendingConfirmation = null;
          if (state.selectedGuildId) {
            const guild = client.guilds.cache.get(state.selectedGuildId);
            if (guild) await serversPanel.showServerActions(interaction, guild);
            else await showHome(interaction);
          } else await memoryPanel.open(interaction);
          return;
        }
        if (interaction.customId === `${panelId}:confirm` && state.pendingConfirmation) {
          const action = state.pendingConfirmation;
          state.pendingConfirmation = null;
          await interaction.deferUpdate();
          if (action === "memory:forget-all") {
            await memoryPanel.confirmForgetAll();
          } else if (action === "welcome:clear" && state.selectedGuildId) {
            await serversPanel.confirmWelcomeClear(state.selectedGuildId);
          }
          return;
        }
      }

      if (!interaction.isStringSelectMenu() || interaction.customId !== selectId) return;
      const value = interaction.values[0] ?? "";
      if (value === "back") { await showHome(interaction); return; }
      if (value.startsWith("learning:")) {
        await learningPanel.handleSelect(interaction, value);
        return;
      }
      if (value.startsWith("ai:")) {
        await aiSettingsPanel.handleSelect(interaction, value);
        return;
      }
      if (value.startsWith("knowledge:")) {
        await knowledgePanel.handleSelect(interaction, value);
        return;
      }
      if (value.startsWith("category:")) {
        const category = value.slice("category:".length);
        if (category === "memory") await memoryPanel.open(interaction);
        else if (category === "commands") await commandsPanel.open(interaction);
        else if (category === "ai") await aiSettingsPanel.open(interaction);
        else if (category === "learning") await learningPanel.open(interaction);
        else if (category === "servers") await serversPanel.open(interaction);
        else if (category === "knowledge") await knowledgePanel.open(interaction);
        return;
      }
      if (await serversPanel.handleSelect(interaction, value)) return;
      if (await memoryPanel.handleSelect(interaction, value)) return;
      if (await commandsPanel.handleSelect(interaction, value)) return;
    } catch (error) {
      const action = interaction.isStringSelectMenu()
        ? (interaction.values[0] ?? "sélection")
        : interaction.customId.startsWith(`${panelId}:`)
          ? interaction.customId.slice(panelId.length + 1, panelId.length + 81)
          : "bouton";
      logger.error({ err: error, action }, "Owner panel action failed");
      if (!interaction.deferred && !interaction.replied) {
        await interaction.deferUpdate().catch(() => undefined);
      }
      const recovery = state.selectedGuildId
        ? buttonRow([{ id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary }])
        : buttonRow([{ id: `${panelId}:back`, label: "Retour au panneau", style: ButtonStyle.Secondary }]);
      await update(
        `⚠️ L’action « ${action} » a échoué. Aucun changement n’est confirmé. Le détail a été enregistré pour diagnostic.`,
        recovery,
      ).catch((updateError) => logger.error({ err: updateError, action }, "Owner panel recovery update failed"));
    }
  });

  collector.on("end", () => {
    void panel.edit(menuPayload("⌛ Ce panneau a expiré. Relance `!admin` en DM pour en ouvrir un nouveau."))
      .catch(() => undefined);
  });
  return true;
}

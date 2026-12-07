import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  TextChannel,
  type Client,
  type Guild,
  type Message,
  type MessageComponentInteraction,
} from "discord.js";
import { getAiMemory, saveAiMemory } from "../lib/db.js";
import { logger } from "../lib/logger.js";
import { isBotOwner } from "./owner.js";
import { handleAiMemoryCommand } from "./ai-memory.js";
import { customCommandStore } from "./custom-command-store.js";
import { handleCustomCommandManagement } from "./custom-commands.js";
import { getBotGuilds, handleServerAdminDmCommand } from "./server-admin-dm.js";
import { createOwnerKnowledgePanel } from "./owner-knowledge-panel.js";
import { createOwnerAiSettingsPanel } from "./owner-ai-settings-panel.js";
import { createOwnerLearningPanel } from "./owner-learning-panel.js";
import { getLang } from "./lang-store.js";
import { getPrefix } from "./prefix-store.js";
import { COLLECTIVE_MEMORY_USER_ID, conversationMemoryRepository } from "./ai-conversation-store.js";
import { USER_LANGUAGES, USER_LANG_LABELS } from "./user-lang-store.js";
import { isElevenLabsConfigured } from "./elevenlabs-tts.js";
import { getBotTtsProvider, setBotTtsProvider, type BotTtsProviderChoice } from "./voice-settings.js";

type PanelOption = { label: string; value: string; description?: string };
type ScheduleRepeat = "set" | "daily";

function selectRow(customId: string, placeholder: string, options: PanelOption[]) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder.slice(0, 150))
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options.slice(0, 25).map((option) => ({
        label: option.label.slice(0, 100),
        value: option.value.slice(0, 100),
        ...(option.description ? { description: option.description.slice(0, 100) } : {}),
      }))),
  );
}

function multiSelectRow(customId: string, placeholder: string, options: PanelOption[], maxValues: number) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder.slice(0, 150))
      .setMinValues(1)
      .setMaxValues(maxValues)
      .addOptions(options.slice(0, 25).map((option) => ({
        label: option.label.slice(0, 100),
        value: option.value.slice(0, 100),
        ...(option.description ? { description: option.description.slice(0, 100) } : {}),
      }))),
  );
}

function buttonRow(buttons: Array<{ id: string; label: string; style: ButtonStyle }>) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    buttons.map(({ id, label, style }) =>
      new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style),
    ),
  );
}

function menuPayload(content: string, row?: ReturnType<typeof selectRow> | ReturnType<typeof buttonRow>) {
  return {
    content,
    components: row ? [row] : [],
    allowedMentions: { parse: [] },
  };
}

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
  let selectedGuildId: string | null = null;
  let pendingSchedule: ScheduleRepeat | null = null;
  let pendingConfirmation: "memory:forget-all" | "welcome:clear" | null = null;

  const update = async (content: string, row?: ReturnType<typeof selectRow> | ReturnType<typeof buttonRow>) => {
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
    selectedGuildId = null;
    pendingSchedule = null;
    pendingConfirmation = null;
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
  const showServers = async (interaction: MessageComponentInteraction) => {
    await interaction.deferUpdate();
    const guilds = await getBotGuilds(client).catch(() => null);
    if (!guilds) {
      await update(
        "⚠️ Je n’arrive pas à actualiser les serveurs du bot. Aucun réglage n’a été modifié.",
        buttonRow([{ id: `${panelId}:back`, label: "Retour", style: ButtonStyle.Secondary }]),
      );
      return;
    }
    if (!guilds.length) {
      await update(
        "🏠 Le bot n’est actuellement présent dans aucun serveur accessible.",
        buttonRow([{ id: `${panelId}:back`, label: "Retour", style: ButtonStyle.Secondary }]),
      );
      return;
    }
    const options: PanelOption[] = guilds.slice(0, guilds.length > 23 ? 23 : 24).map((guild) => ({
      label: guild.name,
      value: `guild:${guild.id}`,
      description: `ID ${guild.id}`,
    }));
    if (guilds.length > 23) {
      options.push({ label: "Liste complète par commande", value: "guild:overflow", description: "Utilise !server list pour tous les serveurs" });
    }
    options.push({ label: "Retour", value: "back" });
    await update(
      `🏠 **Choisis un serveur**\nLe bot actualise sa présence et vérifie ses permissions avant chaque action.${guilds.length > 23 ? "\nLa liste interactive est limitée; \`!server list\` affiche tous les serveurs." : ""}`,
      selectRow(selectId, "Choisir un serveur", options),
    );
  };
  const showServerActions = async (interaction: MessageComponentInteraction, guild: Guild) => {
    await interaction.update(menuPayload(
      `🏠 **${guild.name}**\nLangue, préfixe, accueil, annonces, voix principale et réglages serveur. Le bot revérifie sa présence et ses droits avant chaque action.`,
      selectRow(selectId, "Choisir un réglage serveur", [
        { label: "Langue du serveur", value: "server:language" },
        { label: "Changer le préfixe", value: "server:prefix" },
        { label: "Voir la configuration de bienvenue", value: "server:welcome-status" },
        { label: "Choisir le salon de bienvenue", value: "server:welcome-channel" },
        { label: "Modifier le message de bienvenue", value: "server:welcome-message" },
        { label: "Réinitialiser le message de bienvenue", value: "server:welcome-clear" },
        { label: "Voir les messages planifiés", value: "server:schedule-list" },
        { label: "Planifier un message une fois", value: "server:schedule-once" },
        { label: "Planifier un message quotidien", value: "server:schedule-daily" },
        { label: "Annuler un message planifié", value: "server:schedule-cancel" },
        { label: "Voix principale du bot", value: "server:tts-voice" },
        { label: "Salons du sélecteur vocal", value: "server:voicepicker" },
        { label: "Salon d’alertes administratives", value: "server:admin-channel" },
        { label: "Mémoire collective", value: "server:memory" },
        { label: "Choisir un autre serveur", value: "servers:choose" },
        { label: "Retour au menu", value: "back" },
      ]),
    ));
  };
  const showLanguageOptions = async (interaction: MessageComponentInteraction, guild: Guild) => {
    await interaction.update(menuPayload(
      `🌐 **Langue du serveur · ${guild.name}**\nLangue actuelle : **${USER_LANG_LABELS[getLang(guild.id)]}**. Les préférences personnelles des membres restent prioritaires.`,
      selectRow(selectId, "Choisir la langue du serveur", [
        ...USER_LANGUAGES.map((lang) => ({ label: USER_LANG_LABELS[lang], value: `server:lang:${lang}` })),
        { label: "Retour aux réglages serveur", value: "server:menu" },
      ]),
    ));
  };
  const showVoicePickerOptions = async (interaction: MessageComponentInteraction, guild: Guild) => {
    await interaction.deferUpdate();
    const [channels, botMember] = await Promise.all([
      guild.channels.fetch().catch(() => null),
      guild.members.fetchMe({ force: true }).catch(() => null),
    ]);
    if (!channels || !botMember) {
      await update("⚠️ Je n’arrive pas à charger les salons vocaux.", buttonRow([
        { id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary },
      ]));
      return;
    }
    const options: PanelOption[] = channels
      .filter((channel): channel is NonNullable<typeof channel> =>
        channel !== null &&
        channel.type === ChannelType.GuildVoice &&
        channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel),
      )
      .map((channel) => ({ label: `🔊 ${channel.name}`, value: `voice:channel:${channel.id}` }))
      .slice(0, 23);
    options.push({ label: "Réinitialiser aux deux premiers salons", value: "voice:reset" });
    options.push({ label: "Retour", value: "server:menu" });
    if (options.length === 2) {
      await update("Aucun salon vocal accessible n’a été trouvé.", buttonRow([
        { id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary },
      ]));
      return;
    }
    await update(
      `🔊 **Sélecteur vocal · ${guild.name}**\nChoisis un ou deux salons à proposer. Ne sélectionne pas « Réinitialiser » avec un autre salon.`,
      multiSelectRow(selectId, "Choisir jusqu’à deux salons", options, 2),
    );
  };
  const renderTtsVoiceOptions = async (guild: Guild, notice = "") => {
    const provider = await getBotTtsProvider(guild.id);
    const providerName = provider === "elevenlabs" ? "ElevenLabs · voix clonée" : "Gilles · voix locale";
    await update(
      `${notice ? `${notice}\n\n` : ""}🎙️ **Voix principale · ${guild.name}**\nVoix active : **${providerName}**.${provider === "elevenlabs" ? " Les réponses vocales françaises consomment des crédits ElevenLabs; Gilles sert de secours si l’API échoue." : " Gilles fonctionne localement, sans crédits ElevenLabs."}\n\nLes autres langues restent sur Google TTS.`,
      selectRow(selectId, "Choisir la voix principale", [
        {
          label: "Voix clonée ElevenLabs",
          value: "server:tts-voice:elevenlabs",
          description: isElevenLabsConfigured() ? "Consomme des crédits; Gilles prend le relais si besoin" : "Indisponible tant que les variables ne sont pas configurées",
        },
        { label: "Gilles, voix locale", value: "server:tts-voice:gilles", description: "Gratuit et disponible localement" },
        { label: "Réglage par défaut", value: "server:tts-voice:default", description: "ElevenLabs si configuré, sinon Gilles" },
        { label: "Retour aux réglages serveur", value: "server:menu" },
      ]),
    );
  };
  const showTtsVoiceOptions = async (interaction: MessageComponentInteraction, guild: Guild) => {
    await interaction.deferUpdate();
    await renderTtsVoiceOptions(guild);
  };
  const showChannelOptions = async (interaction: MessageComponentInteraction, guild: Guild, purpose: "welcome" | "schedule" | "admin") => {
    await interaction.deferUpdate();
    const botMember = await guild.members.fetchMe({ force: true }).catch(() => null);
    const channels = await guild.channels.fetch().catch(() => null);
    if (!botMember || !channels) {
      await update(
        "⚠️ Je n’arrive pas à vérifier les salons ou mes permissions.",
        buttonRow([{ id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary }]),
      );
      return;
    }
    const options = channels
      .filter((channel): channel is TextChannel => channel instanceof TextChannel)
      .filter((channel) => {
        const permissions = channel.permissionsFor(botMember);
        return permissions?.has(PermissionFlagsBits.SendMessages)
          && (purpose !== "welcome" || permissions.has(PermissionFlagsBits.EmbedLinks));
      })
      .map((channel) => ({
        label: `#${channel.name}`,
        value: channel.id,
        description: `Salon textuel · ${channel.id}`,
      }));
    if (!options.length) {
      await update("Je ne trouve aucun salon textuel où le bot peut écrire.", buttonRow([
        { id: `${panelId}:back-server`, label: "Retour", style: ButtonStyle.Secondary },
      ]));
      return;
    }
    pendingSchedule = purpose === "schedule" ? (pendingSchedule ?? "set") : null;
    await update(
      purpose === "welcome"
        ? "Choisis le salon de bienvenue. Le bot vérifie aussi qu’il peut publier l’embed de bienvenue."
        : purpose === "schedule"
          ? "Choisis d’abord le salon. Je te demanderai ensuite l’heure et le texte du message."
          : "Choisis le salon textuel où les alertes administratives seront envoyées.",
      selectRow(selectId, "Choisir un salon textuel", [
        ...options.slice(0, 23).map((option) => ({
          ...option,
          value: `${purpose === "welcome" ? "channel:welcome:" : purpose === "schedule" ? "channel:schedule:" : "channel:admin:"}${option.value}`,
        })),
        ...(purpose === "admin" ? [{ label: "Retirer le salon d’alertes", value: "channel:admin:reset" }] : []),
        { label: "Retour", value: "back" },
      ]),
    );
  };

  const showConfirm = async (
    interaction: MessageComponentInteraction,
    action: "memory:forget-all" | "welcome:clear",
    prompt: string,
  ) => {
    pendingConfirmation = action;
    await interaction.update(menuPayload(
      `⚠️ ${prompt}\nCette action supprimera le réglage ou les données indiqués.`,
      buttonRow([
        { id: `${panelId}:confirm`, label: "Confirmer", style: ButtonStyle.Danger },
        { id: `${panelId}:cancel`, label: "Annuler", style: ButtonStyle.Secondary },
      ]),
    ));
  };

  const showModal = async (
    interaction: MessageComponentInteraction,
    kind: "memory:add" | "commands:create" | "commands:create-action" | "commands:edit-text" | "commands:edit-action" | "welcome:message" | "schedule:once" | "schedule:daily" | "schedule:cancel" | "server:prefix",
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
  const rowForCommands = async () => selectRow(selectId, "Choisir une action de commande", [
    { label: "Créer une commande texte", value: "commands:create" },
    { label: "Créer une commande action", value: "commands:create-action" },
    { label: "Afficher mes commandes", value: "commands:list" },
    { label: "Modifier une commande", value: "commands:edit" },
    { label: "Activer ou désactiver", value: "commands:toggle" },
    { label: "Supprimer une commande", value: "commands:delete" },
    { label: "Retour", value: "back" },
  ]);
  const rowForServer = async (guildId: string) => {
    return selectRow(selectId, "Choisir un réglage serveur", [
      { label: "Langue du serveur", value: "server:language" },
      { label: "Changer le préfixe", value: "server:prefix" },
      { label: "Voir la configuration de bienvenue", value: "server:welcome-status" },
      { label: "Choisir le salon de bienvenue", value: "server:welcome-channel" },
      { label: "Modifier le message de bienvenue", value: "server:welcome-message" },
      { label: "Réinitialiser le message de bienvenue", value: "server:welcome-clear" },
      { label: "Voir les messages planifiés", value: "server:schedule-list" },
      { label: "Planifier un message une fois", value: "server:schedule-once" },
      { label: "Planifier un message quotidien", value: "server:schedule-daily" },
      { label: "Annuler un message planifié", value: "server:schedule-cancel" },
      { label: "Voix principale du bot", value: "server:tts-voice" },
      { label: "Salons du sélecteur vocal", value: "server:voicepicker" },
      { label: "Salon d’alertes administratives", value: "server:admin-channel" },
      { label: "Mémoire collective", value: "server:memory" },
      { label: "Choisir un autre serveur", value: "servers:choose" },
      { label: "Retour au menu", value: "back" },
    ]);
  };
  const rowForServerMemory = () => selectRow(selectId, "Gérer la mémoire collective", [
    { label: "Activer pour tout le serveur", value: "server:memory-enable" },
    { label: "Désactiver et effacer", value: "server:memory-disable" },
    { label: "Actualiser l’état", value: "server:memory-refresh" },
    { label: "Retour aux réglages serveur", value: "server:menu" },
  ]);
  const updateServerMemory = async (guild: Guild) => {
    try {
      const memory = await conversationMemoryRepository.read(guild.id, COLLECTIVE_MEMORY_USER_ID);
      await update(
        `🧠 **Mémoire collective · ${guild.name}**\nÉtat : **${memory?.enabled ? "activée pour tout le serveur" : "désactivée"}**.\n` +
        "Les notes collectives sont chiffrées et s’appuient uniquement sur de futurs messages publics qui mentionnent le bot. L’activation ne relit pas l’historique passé et ne conserve pas les textes exacts.",
        rowForServerMemory(),
      );
    } catch {
      await update(
        "⚠️ Je ne peux pas lire l’état de la mémoire collective. Aucun réglage n’a été modifié.",
        rowForServerMemory(),
      );
    }
  };
  const showServerMemory = async (interaction: MessageComponentInteraction, guild: Guild) => {
    await interaction.deferUpdate();
    await updateServerMemory(guild);
  };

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
        if (interaction.customId === `${panelId}:back-server` && selectedGuildId) {
          const guild = client.guilds.cache.get(selectedGuildId);
          if (guild) await showServerActions(interaction, guild);
          else await showHome(interaction);
          return;
        }
        if (interaction.customId === `${panelId}:cancel`) {
          pendingConfirmation = null;
          if (selectedGuildId) {
            const guild = client.guilds.cache.get(selectedGuildId);
            if (guild) await showServerActions(interaction, guild);
            else await showHome(interaction);
          } else await showMemory(interaction);
          return;
        }
        if (interaction.customId === `${panelId}:confirm` && pendingConfirmation) {
          const action = pendingConfirmation;
          pendingConfirmation = null;
          await interaction.deferUpdate();
          if (action === "memory:forget-all") {
            await handleAiMemoryCommand(message, ["forget", "all"]);
            await update("Lis le résultat de la suppression dans le message précédent pour vérifier que l’effacement est confirmé.", await rowForMemory());
          } else if (action === "welcome:clear" && selectedGuildId) {
            await handleServerAdminDmCommand(message, client, [selectedGuildId, "welcome", "clear"]);
            await update("Le résultat a été envoyé dans ce DM. Consulte-le pour confirmer la réinitialisation.", await rowForServer(selectedGuildId));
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
        if (category === "memory") await showMemory(interaction);
        else if (category === "commands") await showCommands(interaction);
        else if (category === "ai") await aiSettingsPanel.open(interaction);
        else if (category === "learning") await learningPanel.open(interaction);
        else if (category === "servers") await showServers(interaction);
        else if (category === "knowledge") await knowledgePanel.open(interaction);
        return;
      }
      if (value === "servers:choose") { await showServers(interaction); return; }
      if (value === "guild:overflow") {
        await interaction.deferUpdate();
        await update("La liste interactive est limitée à 24 serveurs. Utilise `!server list` en DM pour afficher tous les serveurs et leurs identifiants.");
        return;
      }
      if (value.startsWith("guild:")) {
        selectedGuildId = value.slice("guild:".length);
        await interaction.deferUpdate();
        const guilds = await getBotGuilds(client).catch(() => null);
        const guild = guilds?.find((candidate) => candidate.id === selectedGuildId);
        if (!guild) {
          selectedGuildId = null;
          await update(guilds
            ? "🔒 Le bot n’est plus présent sur ce serveur. Relance le panneau."
            : "⚠️ Je n’arrive pas à actualiser ce serveur; aucun réglage n’a été modifié.");
          return;
        }
        await update(
          `🏠 **${guild.name}**\nChoisis le réglage. Le bot revérifie sa présence et ses droits avant chaque action.`,
          await rowForServer(guild.id),
        );
        return;
      }
      if (value.startsWith("channel:welcome:")) {
        const channelId = value.slice("channel:welcome:".length);
        if (selectedGuildId) {
          await interaction.deferUpdate();
          await handleServerAdminDmCommand(message, client, [selectedGuildId, "welcome", "set", `<#${channelId}>`]);
          await update("Le résultat a été envoyé dans ce DM. Consulte-le avant de considérer le salon modifié.", await rowForServer(selectedGuildId));
        }
        return;
      }
      if (value.startsWith("channel:admin:")) {
        const channelId = value.slice("channel:admin:".length);
        if (selectedGuildId) {
          await interaction.deferUpdate();
          await handleServerAdminDmCommand(
            message,
            client,
            channelId === "reset"
              ? [selectedGuildId, "admin-channel", "reset"]
              : [selectedGuildId, "admin-channel", "set", `<#${channelId}>`],
          );
          await update("Le résultat du réglage du salon d’alertes a été envoyé dans ce DM.", await rowForServer(selectedGuildId));
        }
        return;
      }
      if (value.startsWith("channel:schedule:")) {
        const channelId = value.slice("channel:schedule:".length);
        if (selectedGuildId && pendingSchedule) {
          const kind = pendingSchedule === "daily" ? "schedule:daily" : "schedule:once";
          pendingSchedule = null;
          await showModal(interaction, kind, selectedGuildId, channelId);
        }
        return;
      }
      if (value.startsWith("memory:")) {
        const action = value.slice("memory:".length);
        if (action === "view") {
          await interaction.deferUpdate();
          await handleAiMemoryCommand(message, ["memory"]);
          await update("Je t’ai envoyé ta mémoire personnelle dans ce DM.", await rowForMemory());
        } else if (action === "add") {
          await showModal(interaction, "memory:add");
        } else if (action === "knowledge") {
          await knowledgePanel.open(interaction);
        } else if (action === "delete-one") {
          await interaction.deferUpdate();
          const entries = await getAiMemory("direct-message", message.author.id);
          if (!entries.length) {
            await update("Ta mémoire en DM ne contient aucune note à supprimer.", await rowForMemory());
            return;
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
            return;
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
        return;
      }
      if (value.startsWith("voice:")) {
        if (!selectedGuildId) return;
        const selections = interaction.values;
        if (selections.includes("voice:reset") && selections.length > 1) {
          await interaction.update(menuPayload(
            "Choisis « Réinitialiser » seul, ou sélectionne un ou deux salons vocaux.",
            buttonRow([{ id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary }]),
          ));
          return;
        }
        await interaction.deferUpdate();
        if (selections.includes("voice:reset")) {
          await handleServerAdminDmCommand(message, client, [selectedGuildId, "voicechannels", "reset"]);
        } else {
          const channelIds = selections
            .map((selection) => selection.replace(/^voice:channel:/u, ""))
            .filter((id) => /^\d{17,20}$/u.test(id));
          await handleServerAdminDmCommand(message, client, [selectedGuildId, "voicechannels", "set", ...channelIds]);
        }
        await update("Le résultat du réglage du sélecteur vocal a été envoyé dans ce DM.", await rowForServer(selectedGuildId));
        return;
      }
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
              return;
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
            return;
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
            return;
          }
          await handleCustomCommandManagement(message, [command.enabled ? "disable" : "enable", name]);
          await update("Lis le résultat de l’activation dans le message précédent.", await rowForCommands());
        } else if (action.startsWith("delete:")) {
          await interaction.deferUpdate();
          await handleCustomCommandManagement(message, ["delete", action.slice("delete:".length)]);
          await update("Lis le résultat de suppression dans le message précédent avant de considérer la commande supprimée.", await rowForCommands());
        }
        return;
      }
      if (value.startsWith("server:") && selectedGuildId) {
        const action = value.slice("server:".length);
        const guild = await client.guilds.fetch({ guild: selectedGuildId, force: true }).catch(() => null);
        if (!guild) {
          await interaction.update(menuPayload("Le serveur n’est plus accessible. Relance le panneau."));
          return;
        }
        if (action === "welcome-status") {
          await interaction.deferUpdate();
          await handleServerAdminDmCommand(message, client, [selectedGuildId, "welcome", "status"]);
          await update("Le résultat de la consultation a été envoyé dans ce DM.", await rowForServer(selectedGuildId));
        } else if (action === "welcome-channel") {
          await showChannelOptions(interaction, guild, "welcome");
        } else if (action === "language") {
          await showLanguageOptions(interaction, guild);
        } else if (action.startsWith("lang:")) {
          const language = action.slice("lang:".length);
          await interaction.deferUpdate();
          await handleServerAdminDmCommand(message, client, [selectedGuildId, "language", language]);
          await update("Le résultat du changement de langue a été envoyé dans ce DM.", await rowForServer(selectedGuildId));
        } else if (action === "menu") {
          await showServerActions(interaction, guild);
        } else if (action === "prefix") {
          await showModal(interaction, "server:prefix", selectedGuildId);
        } else if (action === "voicepicker") {
          await showVoicePickerOptions(interaction, guild);
        } else if (action === "tts-voice") {
          await showTtsVoiceOptions(interaction, guild);
        } else if (action.startsWith("tts-voice:")) {
          await interaction.deferUpdate();
          const selected = action.slice("tts-voice:".length) as BotTtsProviderChoice;
          if (selected === "elevenlabs" && !isElevenLabsConfigured()) {
            await renderTtsVoiceOptions(guild, "⚠️ ElevenLabs n’est pas configuré sur cette instance. Aucun changement n’a été enregistré.");
            return;
          }
          if (!["elevenlabs", "gilles", "default"].includes(selected)) {
            await renderTtsVoiceOptions(guild, "⚠️ Choix inconnu. Aucun changement n’a été enregistré.");
            return;
          }
          await setBotTtsProvider(guild.id, selected);
          const provider = await getBotTtsProvider(guild.id);
          const providerName = provider === "elevenlabs" ? "ElevenLabs" : "Gilles";
          await renderTtsVoiceOptions(guild, `✅ Voix enregistrée pour **${guild.name}** : **${providerName}**.`);
        } else if (action === "admin-channel") {
          await showChannelOptions(interaction, guild, "admin");
        } else if (action === "memory" || action === "memory-refresh") {
          await showServerMemory(interaction, guild);
        } else if (action === "memory-enable" || action === "memory-disable") {
          await interaction.deferUpdate();
          await handleServerAdminDmCommand(
            message,
            client,
            [selectedGuildId, "memory", "auto", action === "memory-enable" ? "on" : "off"],
          );
          await updateServerMemory(guild);
        } else if (action === "welcome-message") {
          await showModal(interaction, "welcome:message", selectedGuildId);
        } else if (action === "welcome-clear") {
          await showConfirm(interaction, "welcome:clear", "Réinitialiser le texte personnalisé de bienvenue ?");
        } else if (action === "schedule-list") {
          await interaction.deferUpdate();
          await handleServerAdminDmCommand(message, client, [selectedGuildId, "schedule", "list"]);
          await update("Le résultat de la consultation a été envoyé dans ce DM.", await rowForServer(selectedGuildId));
        } else if (action === "schedule-once" || action === "schedule-daily") {
          pendingSchedule = action === "schedule-daily" ? "daily" : "set";
          await showChannelOptions(interaction, guild, "schedule");
        } else if (action === "schedule-cancel") {
          await showModal(interaction, "schedule:cancel", selectedGuildId);
        }
        return;
      }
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
      const recovery = selectedGuildId
        ? buttonRow([{ id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary }])
        : buttonRow([{ id: `${panelId}:back`, label: "Retour au panneau", style: ButtonStyle.Secondary }]);
      await update(
        `⚠️ L’action « ${action} » a échoué. Aucun changement n’est confirmé. Le détail a été enregistré pour diagnostic.`,
        recovery,
      );
    }
  });

  collector.on("end", () => {
    void panel.edit(menuPayload("⌛ Ce panneau a expiré. Relance `!admin` en DM pour en ouvrir un nouveau."))
      .catch(() => undefined);
  });
  return true;
}

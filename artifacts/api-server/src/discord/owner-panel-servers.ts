import {
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  TextChannel,
  type Client,
  type Guild,
  type Message,
  type MessageComponentInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { getBotGuilds, handleServerAdminDmCommand } from "./server-admin-dm.js";
import { getLang } from "./lang-store.js";
import { COLLECTIVE_MEMORY_USER_ID, conversationMemoryRepository } from "./ai-conversation-store.js";
import { USER_LANGUAGES, USER_LANG_LABELS } from "./user-lang-store.js";
import { isElevenLabsConfigured } from "./elevenlabs-tts.js";
import { getBotTtsProvider, setBotTtsProvider, type BotTtsProviderChoice } from "./voice-settings.js";
import {
  selectRow,
  multiSelectRow,
  buttonRow,
  menuPayload,
  type OwnerPanelShowConfirm,
  type OwnerPanelShowModal,
  type OwnerPanelState,
  type OwnerPanelUpdate,
  type PanelOption,
} from "./owner-panel-ui.js";

interface OwnerServersPanelOptions {
  message: Message;
  client: Client;
  panelId: string;
  selectId: string;
  state: OwnerPanelState;
  update: OwnerPanelUpdate;
  showModal: OwnerPanelShowModal;
  showConfirm: OwnerPanelShowConfirm;
}

export function createOwnerServersPanel(options: OwnerServersPanelOptions) {
  const { message, client, panelId, selectId, state, update, showModal, showConfirm } = options;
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
    state.pendingSchedule = purpose === "schedule" ? (state.pendingSchedule ?? "set") : null;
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
  const handleSelect = async (interaction: StringSelectMenuInteraction, value: string): Promise<boolean> => {
    if (value === "servers:choose") { await showServers(interaction); return true; }
    if (value === "guild:overflow") {
      await interaction.deferUpdate();
      await update("La liste interactive est limitée à 24 serveurs. Utilise `!server list` en DM pour afficher tous les serveurs et leurs identifiants.");
      return true;
    }
    if (value.startsWith("guild:")) {
      state.selectedGuildId = value.slice("guild:".length);
      await interaction.deferUpdate();
      const guilds = await getBotGuilds(client).catch(() => null);
      const guild = guilds?.find((candidate) => candidate.id === state.selectedGuildId);
      if (!guild) {
        state.selectedGuildId = null;
        await update(guilds
          ? "🔒 Le bot n’est plus présent sur ce serveur. Relance le panneau."
          : "⚠️ Je n’arrive pas à actualiser ce serveur; aucun réglage n’a été modifié.");
        return true;
      }
      await update(
        `🏠 **${guild.name}**\nChoisis le réglage. Le bot revérifie sa présence et ses droits avant chaque action.`,
        await rowForServer(guild.id),
      );
      return true;
    }
    if (value.startsWith("channel:welcome:")) {
      const channelId = value.slice("channel:welcome:".length);
      if (state.selectedGuildId) {
        await interaction.deferUpdate();
        await handleServerAdminDmCommand(message, client, [state.selectedGuildId, "welcome", "set", `<#${channelId}>`]);
        await update("Le résultat a été envoyé dans ce DM. Consulte-le avant de considérer le salon modifié.", await rowForServer(state.selectedGuildId));
      }
      return true;
    }
    if (value.startsWith("channel:admin:")) {
      const channelId = value.slice("channel:admin:".length);
      if (state.selectedGuildId) {
        await interaction.deferUpdate();
        await handleServerAdminDmCommand(
          message,
          client,
          channelId === "reset"
            ? [state.selectedGuildId, "admin-channel", "reset"]
            : [state.selectedGuildId, "admin-channel", "set", `<#${channelId}>`],
        );
        await update("Le résultat du réglage du salon d’alertes a été envoyé dans ce DM.", await rowForServer(state.selectedGuildId));
      }
      return true;
    }
    if (value.startsWith("channel:schedule:")) {
      const channelId = value.slice("channel:schedule:".length);
      if (state.selectedGuildId && state.pendingSchedule) {
        const kind = state.pendingSchedule === "daily" ? "schedule:daily" : "schedule:once";
        state.pendingSchedule = null;
        await showModal(interaction, kind, state.selectedGuildId, channelId);
      }
      return true;
    }
    if (value.startsWith("voice:")) {
      if (!state.selectedGuildId) return true;
      const selections = interaction.values;
      if (selections.includes("voice:reset") && selections.length > 1) {
        await interaction.update(menuPayload(
          "Choisis « Réinitialiser » seul, ou sélectionne un ou deux salons vocaux.",
          buttonRow([{ id: `${panelId}:back-server`, label: "Retour aux réglages", style: ButtonStyle.Secondary }]),
        ));
        return true;
      }
      await interaction.deferUpdate();
      if (selections.includes("voice:reset")) {
        await handleServerAdminDmCommand(message, client, [state.selectedGuildId, "voicechannels", "reset"]);
      } else {
        const channelIds = selections
          .map((selection) => selection.replace(/^voice:channel:/u, ""))
          .filter((id) => /^\d{17,20}$/u.test(id));
        await handleServerAdminDmCommand(message, client, [state.selectedGuildId, "voicechannels", "set", ...channelIds]);
      }
      await update("Le résultat du réglage du sélecteur vocal a été envoyé dans ce DM.", await rowForServer(state.selectedGuildId));
      return true;
    }
    if (value.startsWith("server:") && state.selectedGuildId) {
      const action = value.slice("server:".length);
      const guild = await client.guilds.fetch({ guild: state.selectedGuildId, force: true }).catch(() => null);
      if (!guild) {
        await interaction.update(menuPayload("Le serveur n’est plus accessible. Relance le panneau."));
        return true;
      }
      if (action === "welcome-status") {
        await interaction.deferUpdate();
        await handleServerAdminDmCommand(message, client, [state.selectedGuildId, "welcome", "status"]);
        await update("Le résultat de la consultation a été envoyé dans ce DM.", await rowForServer(state.selectedGuildId));
      } else if (action === "welcome-channel") {
        await showChannelOptions(interaction, guild, "welcome");
      } else if (action === "language") {
        await showLanguageOptions(interaction, guild);
      } else if (action.startsWith("lang:")) {
        const language = action.slice("lang:".length);
        await interaction.deferUpdate();
        await handleServerAdminDmCommand(message, client, [state.selectedGuildId, "language", language]);
        await update("Le résultat du changement de langue a été envoyé dans ce DM.", await rowForServer(state.selectedGuildId));
      } else if (action === "menu") {
        await showServerActions(interaction, guild);
      } else if (action === "prefix") {
        await showModal(interaction, "server:prefix", state.selectedGuildId);
      } else if (action === "voicepicker") {
        await showVoicePickerOptions(interaction, guild);
      } else if (action === "tts-voice") {
        await showTtsVoiceOptions(interaction, guild);
      } else if (action.startsWith("tts-voice:")) {
        await interaction.deferUpdate();
        const selected = action.slice("tts-voice:".length) as BotTtsProviderChoice;
        if (selected === "elevenlabs" && !isElevenLabsConfigured()) {
          await renderTtsVoiceOptions(guild, "⚠️ ElevenLabs n’est pas configuré sur cette instance. Aucun changement n’a été enregistré.");
          return true;
        }
        if (!["elevenlabs", "gilles", "default"].includes(selected)) {
          await renderTtsVoiceOptions(guild, "⚠️ Choix inconnu. Aucun changement n’a été enregistré.");
          return true;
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
          [state.selectedGuildId, "memory", "auto", action === "memory-enable" ? "on" : "off"],
        );
        await updateServerMemory(guild);
      } else if (action === "welcome-message") {
        await showModal(interaction, "welcome:message", state.selectedGuildId);
      } else if (action === "welcome-clear") {
        await showConfirm(interaction, "welcome:clear", "Réinitialiser le texte personnalisé de bienvenue ?");
      } else if (action === "schedule-list") {
        await interaction.deferUpdate();
        await handleServerAdminDmCommand(message, client, [state.selectedGuildId, "schedule", "list"]);
        await update("Le résultat de la consultation a été envoyé dans ce DM.", await rowForServer(state.selectedGuildId));
      } else if (action === "schedule-once" || action === "schedule-daily") {
        state.pendingSchedule = action === "schedule-daily" ? "daily" : "set";
        await showChannelOptions(interaction, guild, "schedule");
      } else if (action === "schedule-cancel") {
        await showModal(interaction, "schedule:cancel", state.selectedGuildId);
      }
      return true;
    }
    return false;
  };
  const confirmWelcomeClear = async (guildId: string) => {
    await handleServerAdminDmCommand(message, client, [guildId, "welcome", "clear"]);
    await update("Le résultat a été envoyé dans ce DM. Consulte-le pour confirmer la réinitialisation.", await rowForServer(guildId));
  };

  return { open: showServers, showServerActions, rowForServer, handleSelect, confirmWelcomeClear };
}

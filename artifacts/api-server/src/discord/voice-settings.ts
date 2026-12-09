import { ActionRowBuilder, StringSelectMenuBuilder, PermissionFlagsBits, EmbedBuilder, escapeMarkdown, type Message } from "discord.js";
import { getGuildTtsProvider, setGuildTtsProvider, getAiPersona, saveAiPersona, type AiPersonaRecord } from "../lib/db.js";
import { getEffectiveLanguage } from "./effective-language.js";
import { getPrefix } from "./prefix-store.js";
import { DEFAULT_VOICE, VOICE_CATALOG, isVoiceId, voiceName } from "./piper-tts.js";
import { isElevenLabsConfigured } from "./elevenlabs-tts.js";
import { logger } from "../lib/logger.js";

const copy = (message: Message, fr: string, en: string) => getEffectiveLanguage(message.guildId, message.author.id) === "fr" ? fr : en;

export type BotTtsProvider = "elevenlabs" | "gilles";
export type BotTtsProviderChoice = BotTtsProvider | "default";

export async function getBotTtsProvider(guildId: string): Promise<BotTtsProvider> {
  const configured = await getGuildTtsProvider(guildId).catch(() => "gilles" as const);
  if (configured) return configured;
  return isElevenLabsConfigured() ? "elevenlabs" : "gilles";
}

export async function setBotTtsProvider(guildId: string, provider: BotTtsProviderChoice): Promise<void> {
  if (provider === "elevenlabs" && !isElevenLabsConfigured()) {
    throw new Error("ElevenLabs voice is not configured");
  }
  await setGuildTtsProvider(guildId, provider === "default" ? null : provider);
}

export async function getBotVoice(guildId: string): Promise<string> {
  // Gilles remains the local fallback; the configured ElevenLabs clone is
  // selected separately by speechAudio for MaximeGPT's supported languages.
  void guildId;
  return DEFAULT_VOICE;
}

export interface VoiceSelection {
  label: string;
  current?: string;
  canEdit: () => boolean | Promise<boolean>;
  save: (voiceId: string | undefined) => Promise<void>;
}

export function personaVoiceSelection(message: Message, persona: Pick<AiPersonaRecord, "id" | "name" | "ttsVoiceId">): VoiceSelection {
  return {
    label: escapeMarkdown(persona.name).replace(/@/g, "@\u200b"),
    current: isVoiceId(persona.ttsVoiceId) ? persona.ttsVoiceId : undefined,
    canEdit: async () => (await getAiPersona(persona.id))?.ownerId === message.author.id,
    save: async id => {
      if (id !== undefined && !isVoiceId(id)) throw new Error("Unknown voice");
      const fresh = await getAiPersona(persona.id);
      if (!fresh || fresh.ownerId !== message.author.id) throw new Error("Persona access denied");
      await saveAiPersona({ ...fresh, ttsVoiceId: id, updatedAt: new Date().toISOString() });
    },
  };
}

export async function selectVoice(message: Message, selection: VoiceSelection, requested?: string): Promise<void> {
  const save = async (id: string) => {
    if (!await selection.canEdit()) throw new Error(copy(message, "Tu n’as pas la permission de modifier cette voix.", "You cannot change this voice."));
    if (id !== "default" && !isVoiceId(id)) throw new Error(copy(message, "Voix inconnue. Choisis une voix dans la liste.", "Unknown voice. Choose one from the list."));
    await selection.save(id === "default" ? undefined : id);
    return copy(message, `Voix enregistrée pour **${selection.label}** : **${id === "default" ? "Par défaut" : voiceName(id)}**.`, `Saved voice for **${selection.label}**: **${id === "default" ? "Default" : voiceName(id)}**.`);
  };
  if (requested && !["list", "liste"].includes(requested)) {
    try { await message.reply(await save(requested.toLowerCase())); }
    catch (error) {
      logger.warn({ errorName: error instanceof Error ? error.name : "Error" }, "Voice setting was not saved");
      const permission = !await selection.canEdit();
      await message.reply(permission ? copy(message, "Tu n’as pas la permission de modifier cette voix.", "You cannot change this voice.")
        : !isVoiceId(requested.toLowerCase()) && requested !== "default" ? copy(message, "Voix inconnue : choisis SIWIS, Gilles ou `default`.", "Unknown voice: choose SIWIS, Gilles or `default`.")
        : copy(message, "Impossible d’enregistrer cette voix. Aucun changement confirmé ; vérifie MongoDB.", "Could not save the voice. No change confirmed; check MongoDB."));
    }
    return;
  }
  const prefix = await getPrefix(message.guildId);
  const description = (id?: string) => copy(message,
    `Voix du persona : **${id ? voiceName(id) : "voix principale du serveur"}**.\nChoisis une voix locale pour ce persona, ou laisse « Par défaut » pour hériter de la voix principale réglée dans \`!admin\`. Les autres langues conservent Google TTS.`,
    `Persona voice: **${id ? voiceName(id) : "server primary voice"}**.\nChoose a local voice for this persona, or keep “Default” to inherit the primary voice selected in \`!admin\`. Other languages keep Google TTS.`);
  const embed = new EmbedBuilder().setColor(0x8b5cf6)
    .setTitle(copy(message, `Voix · ${selection.label}`, `Voice · ${selection.label}`))
    .setDescription(description(selection.current))
    .addFields(VOICE_CATALOG.voices.map(voice => ({ name: voice.name, value: `${voice.description}\n${voice.license} · [Source](${voice.source})` })))
    .setFooter({ text: `${prefix}voice list · ${prefix}persona voice <nom> [siwis|gilles|default]` });
  const menu = new StringSelectMenuBuilder().setCustomId("tts_voice_select")
    .setPlaceholder(copy(message, "Choisir une voix", "Choose a voice"))
    .addOptions(
      { label: copy(message, "Par défaut", "Default"), value: "default", default: !selection.current },
      ...VOICE_CATALOG.voices.map(voice => ({ label: voice.name, value: voice.id, default: selection.current === voice.id })),
    );
  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
  const response = await message.reply({ embeds: [embed], components: [row], allowedMentions: { parse: [] } });
  const collector = response.createMessageComponentCollector({ time: 120_000 });
  collector.on("collect", async interaction => {
    if (!interaction.isStringSelectMenu() || interaction.customId !== "tts_voice_select") return;
    if (interaction.user.id !== message.author.id) {
      await interaction.reply({ content: copy(message, "Ouvre ton propre menu de voix.", "Open your own voice menu."), ephemeral: true }).catch(() => null);
      return;
    }
    try {
      // Acknowledge before MongoDB operations; recheck permissions on every click.
      await interaction.deferReply({ ephemeral: true });
      const text = await save(interaction.values[0]!);
      await interaction.editReply(text);
      const id = interaction.values[0]!;
      for (const option of menu.options) option.setDefault(option.toJSON().value === id);
      embed.setDescription(description(id === "default" ? undefined : id));
      await response.edit({ embeds: [embed], components: [row] });
    } catch (error) {
      logger.warn({ errorName: error instanceof Error ? error.name : "Error" }, "Voice selection failed");
      await interaction.editReply(copy(message, "Voix non enregistrée : vérifie tes permissions et la connexion MongoDB.", "Voice not saved: check your permissions and MongoDB connection.")).catch(() => null);
    }
  });
  collector.on("end", () => { menu.setDisabled(true); void response.edit({ components: [row] }).catch(() => null); });
}

export async function handleBotVoiceSelection(message: Message, requested?: string): Promise<void> {
  if (!message.guildId) {
    await message.reply(copy(message, "Choisis la voix du bot dans un serveur.", "Choose the bot voice in a server."));
    return;
  }
  const guildId = message.guildId;
  const action = requested?.toLowerCase();
  const language = getEffectiveLanguage(guildId, message.author.id);
  const prefix = await getPrefix(guildId);

  if (!action || ["status", "statut", "list", "liste"].includes(action)) {
    const provider = await getBotTtsProvider(guildId);
    const description = language === "fr"
      ? `**Français :** ${provider === "elevenlabs" ? "ta voix clonée ElevenLabs; Gilles prend le relais en cas d’échec." : "Gilles, voix masculine locale."}\n**Autres langues prises en charge :** ${provider === "elevenlabs" ? "ta voix clonée; Google TTS prend le relais en cas d’échec." : "Google TTS."}\n**Personas :** un réglage propre reste indépendant; sinon ils héritent de la voix principale.\n\nChange la voix dans \`!admin\` ou avec \`${prefix}voice gilles|elevenlabs|default\`.`
      : `**French:** ${provider === "elevenlabs" ? "your ElevenLabs clone; Gilles takes over if it fails." : "Gilles, local male voice."}\n**Other supported languages:** ${provider === "elevenlabs" ? "your cloned voice; Google TTS takes over if it fails." : "Google TTS."}\n**Personas:** their own voice setting stays independent; otherwise they inherit the primary voice.\n\nChange the voice in \`!admin\` or with \`${prefix}voice gilles|elevenlabs|default\`.`;
    const embed = new EmbedBuilder()
      .setColor(0x8b5cf6)
      .setTitle(language === "fr" ? "Voix · MaximeGPT" : "Voice · MaximeGPT")
      .setDescription(description);
    await message.reply({ embeds: [embed], allowedMentions: { parse: [] } });
    return;
  }

  const member = await message.guild?.members.fetch(message.author.id).catch(() => null);
  if (!member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
    await message.reply(copy(message, "Tu n’as pas la permission de modifier cette voix.", "You cannot change this voice."));
    return;
  }

  if (action === "siwis") {
    await message.reply(copy(
      message,
      "SIWIS est une voix féminine réservée aux personas. MaximeGPT utilise Gilles, la voix masculine.",
      "SIWIS is a feminine voice reserved for personas. MaximeGPT uses Gilles, the male voice.",
    ));
    return;
  }
  if (action === "elevenlabs" && !isElevenLabsConfigured()) {
    await message.reply(copy(
      message,
      "ElevenLabs n’est pas configuré. Aucun changement n’a été enregistré; ajoute la clé et l’identifiant de voix dans l’environnement du bot.",
      "ElevenLabs is not configured. No change was saved; add the API key and voice ID to the bot environment.",
    ));
    return;
  }
  if (!["gilles", "elevenlabs", "default"].includes(action)) {
    await message.reply(copy(
      message,
      `Option inconnue. Choisis \`gilles\`, \`elevenlabs\` ou \`default\`. SIWIS reste disponible pour les personas.`,
      `Unknown option. Choose \`gilles\`, \`elevenlabs\` or \`default\`. SIWIS remains available for personas.`,
    ));
    return;
  }

  try {
    await setBotTtsProvider(guildId, action as BotTtsProviderChoice);
    const provider = await getBotTtsProvider(guildId);
    await message.reply(provider === "elevenlabs"
      ? copy(message, "Voix principale de MaximeGPT confirmée : **ta voix clonée ElevenLabs** pour les langues prises en charge; Gilles (français) ou Google TTS (autres langues) prend le relais en cas d’échec.",
        "MaximeGPT primary voice confirmed: **your ElevenLabs clone** for supported languages; Gilles (French) or Google TTS (other languages) takes over if it fails.")
      : copy(message, "Voix principale confirmée : **Gilles**, voix masculine locale.", "Primary voice confirmed: **Gilles**, local male voice."));
  } catch (error) {
    logger.warn({ errorName: error instanceof Error ? error.name : "Error" }, "Could not save bot voice provider");
    await message.reply(copy(
      message,
      "Je garde Gilles comme voix pendant cette session, mais le réglage n’a pas pu être enregistré dans MongoDB.",
      "Gilles remains the voice for this session, but the setting could not be saved to MongoDB.",
    ));
  }
}

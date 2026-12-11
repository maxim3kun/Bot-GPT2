import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  type Message,
} from "discord.js";
import {
  getAiPersonaPublicProfile,
  getOrCreateGuildBullyPersona,
  listVisibleAiPersonas,
} from "../lib/db.js";
import {
  buildPublicAiPersonaDetails,
} from "../lib/ai-persona-public-view.js";
import {
  logger,
} from "../lib/logger.js";
import {
  requireConsent,
} from "./ai-consent.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  selectPersonaSession,
  stopPersonaSession,
} from "./ai-persona-session-policy.js";
import {
  MAX_PERSONA_MEMORY_MESSAGES,
  escapeMarkdown,
  findVisiblePersona,
  loadPersonaSession,
  localized,
  persistPersonaSession,
  personaDraftQuestion,
  resolvePersona,
  safeName,
  safeReply,
  sendPrivately,
} from "./ai-persona-core.js";

export async function listPersonas(message: Message, language: UserLang): Promise<void> {
  const personas = await listVisibleAiPersonas(message.guildId, message.author.id);
  if (message.guildId && !personas.some((persona) => persona.id.startsWith("guild-bully:"))) {
    personas.unshift(await getOrCreateGuildBullyPersona(message.guildId));
  }
  const session = await loadPersonaSession(message.author.id, message.guildId);
  const customId = `persona_select:${message.author.id}:${message.id}`;
  const stopCustomId = `persona_stop:${message.author.id}:${message.id}`;
  const createCustomId = `persona_create:${message.author.id}:${message.id}`;
  const shown = personas.slice(0, 25);
  const options = shown.map((persona) => {
    const scope = persona.visibility === "public"
      ? localized(language, "Public · ce serveur", "Public · this server")
      : localized(language, "Privé · toi seul", "Private · only you");
    const summary = persona.description.replace(/\s+/g, " ").trim();
    return {
      label: safeName(persona.name).slice(0, 100),
      value: persona.id,
      description: `${scope} · ${summary}`.slice(0, 100),
      ...(session?.activePersonaId === persona.id ? { default: true } : {}),
    };
  });
  const menu = options.length
    ? new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(localized(language, "Choisis le persona à activer", "Choose a persona to activate"))
      .addOptions(options)
    : null;
  const listEmbed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(localized(language, "🎭 Tes personas", "🎭 Your personas"))
    .setDescription(localized(
      language,
      !shown.length
        ? "Aucun persona n’est disponible pour le moment. Tu peux en créer un ici."
        : session?.activePersonaId
        ? "Choisis un autre persona pour le remplacer, ou arrête celui qui est actif avec le bouton ci-dessous."
        : "Choisis un persona dans la liste pour l’activer uniquement pour toi.",
      !shown.length
        ? "There are no personas available yet. You can create one here."
        : session?.activePersonaId
        ? "Choose another persona to switch, or stop the active one with the button below."
        : "Choose a persona from the menu to activate it for yourself.",
    ))
    .addFields(shown.slice(0, 20).map((persona) => {
      const active = session?.activePersonaId === persona.id;
      const scope = persona.visibility === "public"
        ? localized(language, "public · ce serveur", "public · this server")
        : localized(language, "privé · toi seul", "private · only you");
      return {
        name: `${active ? "✅ " : ""}${escapeMarkdown(persona.name)} · ${scope}`.slice(0, 256),
        value: persona.description.replace(/\s+/g, " ").trim().slice(0, 140)
          || localized(language, "Aucune description fournie.", "No description provided."),
      };
    }))
    .setFooter({ text: personas.length > 20
      ? localized(language, "L’embed affiche 20 personas ; le menu en propose jusqu’à 25.", "The embed shows 20 personas; the menu includes up to 25.")
      : localized(language, "Choisis un Persona ou crée le tien.", "Choose a persona or create your own.") });
  const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(createCustomId)
      .setLabel(localized(language, "Créer mon persona", "Create my persona"))
      .setEmoji("✨")
      .setStyle(ButtonStyle.Success),
    ...(session?.activePersonaId
      ? [new ButtonBuilder()
        .setCustomId(stopCustomId)
        .setLabel(localized(language, "Arrêter", "Stop"))
        .setStyle(ButtonStyle.Danger)]
      : []),
  );
  const components = [
    ...(menu ? [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] : []),
    actions,
  ];
  const response = await sendPrivately(message, {
    embeds: [listEmbed],
    components,
    allowedMentions: { parse: [] },
  }, language);
  if (!response) return;
  const collector = response.createMessageComponentCollector({
    time: 5 * 60_000,
    filter: (interaction) => interaction.customId === createCustomId
      || interaction.customId === customId
      || interaction.customId === stopCustomId,
  });
  collector.on("collect", async (interaction) => {
    try {
      if (interaction.user.id !== message.author.id) {
        await interaction.reply({
          content: localized(language, "Cette liste appartient à une autre personne.", "This list belongs to another person."),
          ephemeral: true,
        });
        return;
      }
      if (interaction.customId === stopCustomId) {
        const current = await loadPersonaSession(message.author.id, message.guildId);
        if (!current?.activePersonaId) {
          await interaction.update({
            content: localized(language, "Aucun persona n’est actif.", "No persona is currently active."),
            embeds: [], components: [],
          });
          return;
        }
        await persistPersonaSession(stopPersonaSession(current));
        await interaction.update({
          content: localized(language, "✅ Persona arrêté. MaximeGPT reprend ; tu peux choisir un autre persona avec `!persona list`.", "✅ Persona stopped. MaximeGPT is back; choose another with `!persona list`."),
          embeds: [], components: [],
        });
        return;
      }
      if (interaction.customId === createCustomId) {
        await interaction.deferUpdate();
        if (!await requireConsent(message, language)) {
          return;
        }
        const current = await loadPersonaSession(message.author.id, message.guildId);
        const pendingDraft = { name: "", description: "", waitingFor: "name" as const, guided: true };
        await persistPersonaSession({
          userId: message.author.id,
          guildId: message.guildId,
          activePersonaId: null,
          ...(current?.lastPersonaId ? { lastPersonaId: current.lastPersonaId } : {}),
          pendingDraft,
        });
        await response.edit({
          content: personaDraftQuestion(pendingDraft, language),
          embeds: [],
          components: [],
        });
        return;
      }
      if (!interaction.isStringSelectMenu()) return;
      const selected = await resolvePersona(
        await listVisibleAiPersonas(message.guildId, message.author.id).then(async (visible) => {
          if (message.guildId && !visible.some((persona) => persona.id.startsWith("guild-bully:"))) {
            visible.unshift(await getOrCreateGuildBullyPersona(message.guildId));
          }
          return visible;
        }),
        interaction.values[0] ?? "",
      );
      if (!selected) {
        await interaction.reply({
          content: localized(language, "Ce persona n’est plus accessible ici. Relance la liste.", "That persona is no longer accessible here. Open the list again."),
          ephemeral: true,
        });
        return;
      }
      await persistPersonaSession(selectPersonaSession(message.author.id, message.guildId, selected.id));
      await interaction.update({
        content: localized(
          language,
          `✅ **${escapeMarkdown(selected.name)}** est activé pour toi dans ce contexte. Utilise \`!persona stop\` pour l’arrêter.`,
          `✅ **${escapeMarkdown(selected.name)}** is active for you in this context. Use \`!persona stop\` to stop it.`,
        ),
        components: [],
      });
    } catch (error) {
      logger.warn({ error }, "Could not activate persona from private selector");
      const errorReply = {
        content: localized(language, "Impossible d’activer ce persona pour le moment.", "Could not activate this persona right now."),
        ephemeral: true,
      };
      if (interaction.deferred || interaction.replied) await interaction.followUp(errorReply).catch(() => null);
      else await interaction.reply(errorReply).catch(() => null);
    }
  });
  collector.on("end", () => { void response.edit({ components: [] }).catch(() => null); });
}

export async function showPersona(message: Message, selector: string, language: UserLang): Promise<void> {
  const persona = await findVisiblePersona(message, selector);
  if (!persona) {
    await safeReply(message, localized(language, "Persona introuvable ou non accessible. Utilise `!persona list`.", "Persona not found or not accessible. Use `!persona list`."));
    return;
  }
  if (persona.visibility === "private") {
    await sendPrivately(message, {
      content: [
        `🎭 **${escapeMarkdown(persona.name)}** — privé`,
        "",
        `**Description :** ${persona.description}`,
        "",
        `**Profil interne :** ${persona.profile}`,
        "",
        localized(
          language,
          `**Mémoire :** ${persona.knowledgeMemories?.length ?? persona.knowledgeSummaries.length}/${MAX_PERSONA_MEMORY_MESSAGES} souvenirs classés ; ${persona.messagesAnalyzedTotal} messages analysés au total.`,
          `**Memory:** ${persona.knowledgeMemories?.length ?? persona.knowledgeSummaries.length}/${MAX_PERSONA_MEMORY_MESSAGES} ranked notes; ${persona.messagesAnalyzedTotal} messages analyzed overall.`,
        ),
      ].join("\n"),
      allowedMentions: { parse: [] },
    }, language);
    return;
  }
  const creatorProfile = message.guildId && persona.visibility === "public"
    ? await getAiPersonaPublicProfile(persona.ownerId, message.guildId)
    : null;
  await message.reply({
    embeds: [buildPublicAiPersonaDetails(
      safeName(persona.name),
      persona.description,
      creatorProfile?.text,
      language,
    )],
    allowedMentions: { parse: [] },
  });
}

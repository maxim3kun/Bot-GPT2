import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder,
  type Message,
} from "discord.js";
import {
  getAiPersona, getSharedAiPersona, listAiPersonasOwnedBy, listSharedAiPersonas, saveAiPersona,
  type AiPersonaRecord,
} from "../lib/db.js";
import { logger } from "../lib/logger.js";
import { stablePersonaImageSeed } from "./persona-image-provider.js";
import type { UserLang } from "./user-lang-store.js";
import {
  MAX_PERSONAS_PER_USER, escapeMarkdown, findOwnedPersona, isDiscordApplicationOwner,
  localized, resolvePersona, safeName, safeReply, shortId,
} from "./ai-persona-core.js";
import {
  buildAdoptedPersona, galleryPage, publishPersonaRecord, recordAdoption, reportPersonaRecord,
  parisDateKey, personaOfTheDay, topSharedPersonas, unpublishPersonaRecord,
} from "./ai-persona-shared-policy.js";

const GALLERY_PER_PAGE = 5;

async function resolveShared(selector: string): Promise<AiPersonaRecord | null> {
  const personas = await listSharedAiPersonas(200);
  return resolvePersona(personas, selector);
}

export async function publishPersona(message: Message, selector: string, language: UserLang): Promise<void> {
  const persona = await findOwnedPersona(message, selector);
  if (!persona) {
    await safeReply(message, localized(language,
      "Persona introuvable ou tu n’en es pas le créateur. Utilise `!persona publish <nom ou id>`.",
      "Persona not found or you are not its creator. Use `!persona publish <name or id>`."));
    return;
  }
  if (persona.shared?.publishedAt) {
    await safeReply(message, localized(language,
      `🌍 **${escapeMarkdown(persona.name)}** est déjà dans la galerie partagée. ID : \`${shortId(persona.id)}\`.`,
      `🌍 **${escapeMarkdown(persona.name)}** is already in the shared gallery. ID: \`${shortId(persona.id)}\`.`));
    return;
  }
  await saveAiPersona(publishPersonaRecord(persona, new Date().toISOString()));
  await safeReply(message, localized(language,
    `🌍 **${escapeMarkdown(persona.name)}** est publié dans la galerie partagée entre serveurs. Les autres peuvent l’adopter avec \`!persona adopt ${shortId(persona.id)}\` ; seule sa fiche créative est copiée, jamais sa mémoire ni tes données. Retire-le avec \`!persona unpublish ${persona.name}\`.`,
    `🌍 **${escapeMarkdown(persona.name)}** is published in the cross-server gallery. Others can adopt it with \`!persona adopt ${shortId(persona.id)}\`; only its creative profile is copied, never its memory or your data. Remove it with \`!persona unpublish ${persona.name}\`.`));
}

export async function unpublishPersona(message: Message, selector: string, language: UserLang): Promise<void> {
  const persona = await findOwnedPersona(message, selector);
  if (!persona) {
    await safeReply(message, localized(language,
      "Persona introuvable ou tu n’en es pas le créateur.",
      "Persona not found or you are not its creator."));
    return;
  }
  if (!persona.shared?.publishedAt) {
    await safeReply(message, localized(language,
      `**${escapeMarkdown(persona.name)}** n’est pas dans la galerie partagée.`,
      `**${escapeMarkdown(persona.name)}** is not in the shared gallery.`));
    return;
  }
  await saveAiPersona(unpublishPersonaRecord(persona, new Date().toISOString()));
  await safeReply(message, localized(language,
    `✅ **${escapeMarkdown(persona.name)}** a été retiré de la galerie. Ton persona et les copies déjà adoptées restent inchangés.`,
    `✅ **${escapeMarkdown(persona.name)}** was removed from the gallery. Your persona and already-adopted copies are unchanged.`));
}

async function adoptSharedPersonaText(
  userId: string, guildId: string | null, selector: string, language: UserLang,
): Promise<string> {
  if (!guildId) {
    return localized(language,
      "Adopte un persona dans le serveur où il sera visible : `!persona adopt <id>` dans un serveur.",
      "Adopt a persona in the server where it will be visible: run `!persona adopt <id>` in a server.");
  }
  const source = await resolveShared(selector);
  if (!source) {
    return localized(language,
      "Ce persona n’est pas (ou plus) dans la galerie partagée. Parcours-la avec `!persona gallery`.",
      "That persona is not (or no longer) in the shared gallery. Browse it with `!persona gallery`.");
  }
  const owned = await listAiPersonasOwnedBy(userId);
  if (owned.length >= MAX_PERSONAS_PER_USER) {
    return localized(language,
      `Tu as déjà atteint la limite de ${MAX_PERSONAS_PER_USER} personas. Supprime-en un avant d’en adopter un autre.`,
      `You already have the limit of ${MAX_PERSONAS_PER_USER} personas. Delete one before adopting another.`);
  }
  if (owned.some((persona) => persona.name.toLowerCase() === source.name.toLowerCase())) {
    return localized(language,
      "Tu as déjà un persona avec ce nom, l’adoption est annulée pour éviter les doublons.",
      "You already have a persona with that name, so adoption was cancelled to avoid duplicates.");
  }
  const now = new Date().toISOString();
  const id = randomUUID();
  const adopted = buildAdoptedPersona(source, userId, guildId, id, now, stablePersonaImageSeed(id));
  await saveAiPersona(adopted);
  await saveAiPersona(recordAdoption(source, now)).catch((error) =>
    logger.warn({ error }, "Could not count persona adoption"));
  return localized(language,
    `✅ **${escapeMarkdown(adopted.name)}** adopté dans ce serveur, sans mémoire ni données du créateur. Active-le avec \`!persona start ${adopted.name}\`.`,
    `✅ **${escapeMarkdown(adopted.name)}** adopted into this server, with none of the creator's memory or data. Activate it with \`!persona start ${adopted.name}\`.`);
}

export async function adoptPersona(message: Message, selector: string, language: UserLang): Promise<void> {
  await safeReply(message, await adoptSharedPersonaText(message.author.id, message.guildId, selector, language));
}

async function reportSharedPersonaText(
  userId: string, selector: string, reason: string, language: UserLang,
): Promise<string> {
  const source = await resolveShared(selector);
  if (!source) {
    return localized(language,
      "Ce persona n’est pas dans la galerie partagée. Utilise `!persona report <id> [raison]`.",
      "That persona is not in the shared gallery. Use `!persona report <id> [reason]`.");
  }
  const { persona, added } = reportPersonaRecord(source, userId, reason, new Date().toISOString());
  if (added) await saveAiPersona(persona);
  return localized(language,
    added ? "✅ Signalement enregistré. Merci, le propriétaire du bot pourra retirer ce persona de la galerie."
      : "Tu as déjà signalé ce persona, ton signalement est déjà compté.",
    added ? "✅ Report recorded. Thank you; the bot owner can remove this persona from the gallery."
      : "You already reported this persona, so your report is already counted.");
}

export async function reportSharedPersona(message: Message, args: string[], language: UserLang): Promise<void> {
  await safeReply(message, await reportSharedPersonaText(
    message.author.id, args[0] ?? "", args.slice(1).join(" "), language));
}

export async function takedownSharedPersona(message: Message, selector: string, language: UserLang): Promise<void> {
  if (!await isDiscordApplicationOwner(message)) {
    await safeReply(message, localized(language,
      "Seul le propriétaire du bot peut retirer un persona de la galerie.",
      "Only the bot owner can remove a persona from the gallery."));
    return;
  }
  const source = await resolveShared(selector) ?? await getAiPersona(selector.trim());
  if (!source?.shared?.publishedAt) {
    await safeReply(message, localized(language,
      "Ce persona n’est pas dans la galerie partagée.",
      "That persona is not in the shared gallery."));
    return;
  }
  await saveAiPersona(unpublishPersonaRecord(source, new Date().toISOString()));
  await safeReply(message, localized(language,
    `✅ **${escapeMarkdown(source.name)}** retiré de la galerie (le persona original n’est pas supprimé).`,
    `✅ **${escapeMarkdown(source.name)}** removed from the gallery (the original persona is not deleted).`));
}

function galleryPayload(personas: AiPersonaRecord[], page: number, language: UserLang, ownerId: string, messageId: string) {
  const view = galleryPage(personas, page, GALLERY_PER_PAGE);
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setTitle(localized(language, "🌍 Galerie de personas partagés", "🌍 Shared persona gallery"))
    .setDescription(personas.length
      ? localized(language,
        "Des personas publiés volontairement par leurs créateurs. Adopter copie seulement la fiche créative, jamais la mémoire.",
        "Personas voluntarily published by their creators. Adopting copies only the creative profile, never memory.")
      : localized(language,
        "La galerie est vide pour le moment. Publie le tien avec `!persona publish <nom>`.",
        "The gallery is empty for now. Publish yours with `!persona publish <name>`."))
    .addFields(view.items.map((persona) => ({
      name: `${escapeMarkdown(persona.name)} · \`${shortId(persona.id)}\`${persona.shared?.tone ? ` · ${persona.shared.tone}` : ""}${persona.shared?.adoptions ? ` · ❤️ ${persona.shared.adoptions}` : ""}`.slice(0, 256),
      value: persona.description.replace(/\s+/g, " ").trim().slice(0, 220)
        || localized(language, "Aucune description fournie.", "No description provided."),
    })))
    .setFooter({ text: localized(language,
      `Page ${view.page + 1}/${view.pageCount} · ${personas.length} persona(s) · !persona adopt <id>`,
      `Page ${view.page + 1}/${view.pageCount} · ${personas.length} persona(s) · !persona adopt <id>`) });
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (view.items.length) {
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`persona_gallery:select:${ownerId}:${messageId}:${view.page}`)
        .setPlaceholder(localized(language, "Choisir un persona de cette page", "Pick a persona on this page"))
        .addOptions(view.items.map((persona) => ({
          label: safeName(persona.name).slice(0, 100),
          value: persona.id,
          description: persona.description.replace(/\s+/g, " ").trim().slice(0, 100) || shortId(persona.id),
        }))),
    ));
  }
  components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`persona_gallery:prev:${ownerId}:${messageId}:${view.page}`)
      .setLabel(localized(language, "Précédent", "Previous")).setStyle(ButtonStyle.Secondary)
      .setDisabled(view.page <= 0),
    new ButtonBuilder().setCustomId(`persona_gallery:next:${ownerId}:${messageId}:${view.page}`)
      .setLabel(localized(language, "Suivant", "Next")).setStyle(ButtonStyle.Secondary)
      .setDisabled(view.page >= view.pageCount - 1),
  ));
  return { embeds: [embed], components, allowedMentions: { parse: [] as never[] } };
}

export async function showPersonaGallery(message: Message, language: UserLang): Promise<void> {
  let personas = await listSharedAiPersonas(200);
  let page = 0;
  let selectedId: string | null = null;
  const reply = await message.reply(galleryPayload(personas, page, language, message.author.id, message.id));
  const collector = reply.createMessageComponentCollector({
    time: 5 * 60_000,
    filter: (interaction) => interaction.customId.startsWith("persona_gallery:")
      && interaction.customId.includes(`:${message.author.id}:${message.id}:`),
  });
  collector.on("collect", async (interaction) => {
    try {
      if (interaction.user.id !== message.author.id) {
        await interaction.reply({
          content: localized(language, "Cette galerie appartient à une autre personne, ouvre la tienne avec `!persona gallery`.",
            "This gallery belongs to someone else; open yours with `!persona gallery`."),
          ephemeral: true,
        });
        return;
      }
      const [, action, , , actionPersonaId] = interaction.customId.split(":");
      personas = await listSharedAiPersonas(200);
      if (action === "prev") page -= 1;
      if (action === "next") page += 1;
      if (action === "adopt" || action === "report") {
        const text = action === "adopt"
          ? await adoptSharedPersonaText(interaction.user.id, interaction.guildId, actionPersonaId ?? "", language)
          : await reportSharedPersonaText(interaction.user.id, actionPersonaId ?? "", "", language);
        if (interaction.isButton()) {
          await interaction.update({ content: text, components: [], allowedMentions: { parse: [] } });
        } else {
          await interaction.reply({ content: text, ephemeral: true, allowedMentions: { parse: [] } });
        }
        return;
      }
      if (action === "select" && interaction.isStringSelectMenu()) {
        selectedId = interaction.values[0] ?? null;
        const selected = selectedId ? await getSharedAiPersona(selectedId) : null;
        await interaction.reply({
          content: selected
            ? localized(language,
              `🎭 **${escapeMarkdown(selected.name)}** (\`${shortId(selected.id)}\`)\n${selected.description.slice(0, 600)}`,
              `🎭 **${escapeMarkdown(selected.name)}** (\`${shortId(selected.id)}\`)\n${selected.description.slice(0, 600)}`)
            : localized(language, "Ce persona n’est plus dans la galerie.", "That persona is no longer in the gallery."),
          components: selected ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(`persona_gallery:adopt:${message.author.id}:${message.id}:${selected.id}`)
              .setLabel(localized(language, "Adopter", "Adopt")).setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId(`persona_gallery:report:${message.author.id}:${message.id}:${selected.id}`)
              .setLabel(localized(language, "Signaler", "Report")).setStyle(ButtonStyle.Danger),
          )] : [],
          ephemeral: true,
          allowedMentions: { parse: [] },
        });
        if (selected) {
          // The ephemeral preview is its own message: it needs its own collector,
          // the gallery message collector never sees these button clicks.
          const preview = await interaction.fetchReply().catch(() => null);
          const previewCollector = preview?.createMessageComponentCollector({
            time: 5 * 60_000,
            filter: (button) => button.user.id === message.author.id
              && (button.customId === `persona_gallery:adopt:${message.author.id}:${message.id}:${selected.id}`
                || button.customId === `persona_gallery:report:${message.author.id}:${message.id}:${selected.id}`),
          });
          previewCollector?.on("collect", async (button) => {
            try {
              const text = button.customId.includes(":adopt:")
                ? await adoptSharedPersonaText(button.user.id, button.guildId, selected.id, language)
                : await reportSharedPersonaText(button.user.id, selected.id, "", language);
              await button.update({ content: text, components: [], allowedMentions: { parse: [] } });
              previewCollector.stop();
            } catch (error) {
              logger.warn({ error }, "Could not handle persona gallery preview button");
              await button.reply({
                content: localized(language, "Action impossible pour le moment, réessaie avec la commande.",
                  "That action failed for now; please retry with the command."),
                ephemeral: true,
              }).catch(() => null);
            }
          });
          previewCollector?.on("end", () => {
            void interaction.editReply({ components: [] }).catch(() => null);
          });
        }
        return;
      }
      page = galleryPage(personas, page, GALLERY_PER_PAGE).page;
      await interaction.update(galleryPayload(personas, page, language, message.author.id, message.id));
    } catch (error) {
      logger.warn({ error }, "Could not update persona gallery");
      const errorReply = {
        content: localized(language, "Impossible d’actualiser la galerie pour le moment.", "Could not refresh the gallery right now."),
        ephemeral: true,
      };
      if (interaction.deferred || interaction.replied) await interaction.followUp(errorReply).catch(() => null);
      else await interaction.reply(errorReply).catch(() => null);
    }
  });
  collector.on("end", () => { void reply.edit({ components: [] }).catch(() => null); });
}

export async function showPersonaTop(message: Message, language: UserLang): Promise<void> {
  const top = topSharedPersonas(await listSharedAiPersonas(200), 10);
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setTitle(localized(language, "🏆 Personas partagés les plus adoptés", "🏆 Most adopted shared personas"))
    .setDescription(top.length
      ? localized(language,
        "Le classement de la galerie entre serveurs. Adopte ton préféré avec `!persona adopt <id>`.",
        "The cross-server gallery ranking. Adopt your favourite with `!persona adopt <id>`.")
      : localized(language,
        "Aucun persona partagé pour le moment. Publie le tien avec `!persona publish <nom>`.",
        "No shared persona yet. Publish yours with `!persona publish <name>`."))
    .addFields(top.map((persona, index) => ({
      name: `${index + 1}. ${escapeMarkdown(persona.name)} · \`${shortId(persona.id)}\``.slice(0, 256),
      value: localized(language,
        `❤️ ${persona.shared?.adoptions ?? 0} adoption(s)${persona.shared?.tone ? ` · ${persona.shared.tone}` : ""}`,
        `❤️ ${persona.shared?.adoptions ?? 0} adoption(s)${persona.shared?.tone ? ` · ${persona.shared.tone}` : ""}`),
    })));
  await message.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

export async function showPersonaOfTheDay(message: Message, language: UserLang): Promise<void> {
  const persona = personaOfTheDay(await listSharedAiPersonas(200), parisDateKey());
  if (!persona) {
    await safeReply(message, localized(language,
      "🌟 Aucun persona partagé pour le moment, donc pas de persona du jour. Publie le tien avec `!persona publish <nom>` !",
      "🌟 No shared persona yet, so no persona of the day. Publish yours with `!persona publish <name>`!"));
    return;
  }
  const embed = new EmbedBuilder()
    .setColor(0xf59e0b)
    .setTitle(localized(language, "🌟 Persona du jour", "🌟 Persona of the day"))
    .setDescription(`🎭 **${escapeMarkdown(persona.name)}** · \`${shortId(persona.id)}\``
      + `${persona.shared?.tone ? ` · ${persona.shared.tone}` : ""}`
      + `${persona.shared?.adoptions ? ` · ❤️ ${persona.shared.adoptions}` : ""}\n\n`
      + `${persona.description.replace(/\s+/g, " ").trim().slice(0, 600)
        || localized(language, "Aucune description fournie.", "No description provided.")}`)
    .setFooter({ text: localized(language,
      "Un nouveau persona est mis en avant chaque jour · !persona gallery pour tout voir",
      "A different persona is featured every day · !persona gallery to browse them all") });
  const reply = await message.reply({
    embeds: [embed],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`persona_today:adopt:${message.id}:${persona.id}`)
        .setLabel(localized(language, "Adopter ce persona", "Adopt this persona"))
        .setStyle(ButtonStyle.Success),
    )],
    allowedMentions: { parse: [] },
  });
  const collector = reply.createMessageComponentCollector({
    time: 10 * 60_000,
    filter: (interaction) => interaction.customId === `persona_today:adopt:${message.id}:${persona.id}`,
  });
  collector.on("collect", async (interaction) => {
    try {
      const text = await adoptSharedPersonaText(interaction.user.id, interaction.guildId, persona.id, language);
      await interaction.reply({ content: text, ephemeral: true, allowedMentions: { parse: [] } });
    } catch (error) {
      logger.warn({ error }, "Could not adopt persona of the day");
      await interaction.reply({
        content: localized(language, "Adoption impossible pour le moment, réessaie avec `!persona adopt <id>`.",
          "Adoption failed for now; please retry with `!persona adopt <id>`."),
        ephemeral: true,
      }).catch(() => null);
    }
  });
  collector.on("end", () => { void reply.edit({ components: [] }).catch(() => null); });
}

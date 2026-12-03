import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Message,
  type MessageComponentInteraction,
} from "discord.js";
import {
  OWNER_KNOWLEDGE_CATEGORIES,
  buildOwnerAiPreferenceGuidance,
  loadOwnerKnowledgeData,
  sanitizeOwnerKnowledgeData,
  saveOwnerKnowledgeData,
  type OwnerAiPreferences,
  type OwnerKnowledgeData,
  type OwnerKnowledgeEntry,
  type OwnerKnowledgeVisibility,
} from "./ai-owner-knowledge.js";

type PanelOption = { label: string; value: string; description?: string };
type PanelRow = ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>;

interface Draft {
  id?: string;
  sourceQuestionId?: string;
  question: string;
  aliases: string[];
  answer: string;
  category?: string;
  visibility?: OwnerKnowledgeVisibility;
  createdAt?: string;
}

interface OwnerKnowledgePanelOptions {
  message: Message;
  panelId: string;
  selectId: string;
  update: (content: string, row?: PanelRow) => Promise<void>;
  markLearningQuestionAnswered?: (questionId: string) => Promise<boolean>;
}

function selectRow(customId: string, placeholder: string, options: PanelOption[]): ActionRowBuilder<StringSelectMenuBuilder> {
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

function buttonRow(buttons: Array<{ id: string; label: string; style: ButtonStyle }>): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    buttons.map(({ id, label, style }) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style)),
  );
}

function payload(content: string, row?: PanelRow) {
  return { content, components: row ? [row] : [], allowedMentions: { parse: [] } };
}

function aliasesFromInput(value: string): string[] | null {
  const aliases = value.split(/[\n|]+/u).map((alias) => alias.trim()).filter(Boolean);
  if (aliases.length > 8 || aliases.some((alias) => alias.length > 100) || aliases.reduce((sum, alias) => sum + alias.length, 0) > 500) return null;
  return aliases;
}

function displayVisibility(visibility: OwnerKnowledgeVisibility): string {
  return visibility === "private" ? "Privée · envoyée uniquement en DM" : "Publique · répond dans la conversation";
}

function preferencesDescription(preferences: OwnerAiPreferences): string {
  const detail = preferences.detail === "concise"
    ? "concis"
    : preferences.detail === "detailed" ? "détaillé" : preferences.detail === "balanced" ? "équilibré" : "par défaut";
  const tone = preferences.tone === "warm"
    ? "chaleureux"
    : preferences.tone === "neutral" ? "neutre" : preferences.tone === "playful" ? "léger" : "par défaut";
  return `Longueur : **${detail}** · Ton : **${tone}**`;
}

function entryDescription(entry: OwnerKnowledgeEntry): string {
  return [
    `**Question :** ${entry.question}`,
    entry.aliases.length ? `**Autres formulations :** ${entry.aliases.join(" · ")}` : "",
    `**Catégorie :** ${entry.category}`,
    `**Diffusion :** ${displayVisibility(entry.visibility)}`,
    `**Réponse :**\n${entry.answer}`,
  ].filter(Boolean).join("\n");
}

export function createOwnerKnowledgePanel(options: OwnerKnowledgePanelOptions) {
  const { message, panelId, selectId, update, markLearningQuestionAnswered } = options;
  const ownerId = message.author.id;
  let selectedEntryId: string | null = null;
  let pendingDeleteId: string | null = null;
  let pendingDraft: Draft | null = null;
  let listPage = 0;

  const rootRow = () => selectRow(selectId, "Choisir une action", [
    { label: "Ajouter une réponse", value: "knowledge:add" },
    { label: "Consulter, modifier ou supprimer", value: "knowledge:list" },
    { label: "Retour au panneau", value: "knowledge:back" },
  ]);

  const deferForPanel = async (interaction?: MessageComponentInteraction) => {
    if (interaction && !interaction.deferred && !interaction.replied) {
      await interaction.deferUpdate().catch(() => undefined);
    }
  };

  const showRoot = async (interaction?: MessageComponentInteraction, prefix = "") => {
    await deferForPanel(interaction);
    const stored = await loadOwnerKnowledgeData(ownerId);
    const storageWarning = stored.available
      ? ""
      : "\n⚠️ Le stockage chiffré est indisponible. Aucune réponse ni préférence ne peut être enregistrée ou utilisée.";
    const content = `${prefix}📚 **Réponses classées**\nAjoute des questions/réponses, choisis leur catégorie et leur diffusion. Une fiche n’est utilisée que si la question correspond exactement à sa formulation ou à l’un de ses alias. Elle ne remplace jamais la météo, l’heure, le football, les transports ni les recherches récentes. Ces fiches n’entraînent pas le modèle.${storageWarning}`;
    await update(content, rootRow());
  };

  const showPreferences = async (interaction?: MessageComponentInteraction, prefix = "") => {
    await deferForPanel(interaction);
    const stored = await loadOwnerKnowledgeData(ownerId);
    const preferences = stored.available ? stored.data.aiPreferences : {};
    const guidance = buildOwnerAiPreferenceGuidance(preferences);
    const storageWarning = stored.available
      ? ""
      : "\n⚠️ Stockage indisponible; les réglages ne seront pas modifiés.";
    const status = guidance
      ? preferencesDescription(preferences)
      : "Aucun réglage personnalisé.";
    const row = selectRow(selectId, "Choisir un réglage de style", [
      { label: "Réponses concises", value: "knowledge:pref:detail:concise" },
      { label: "Réponses équilibrées", value: "knowledge:pref:detail:balanced" },
      { label: "Réponses détaillées", value: "knowledge:pref:detail:detailed" },
      { label: "Ton chaleureux", value: "knowledge:pref:tone:warm" },
      { label: "Ton neutre", value: "knowledge:pref:tone:neutral" },
      { label: "Ton léger", value: "knowledge:pref:tone:playful" },
      { label: "Réinitialiser le style", value: "knowledge:pref:reset" },
      { label: "Retour aux réglages IA", value: "ai:root" },
    ]);
    const content = `${prefix}⚙️ **Préférences de réponse IA**\n${status}\nCes choix structurés règlent seulement la longueur et le ton. Ils ne changent ni les règles de sécurité, le consentement, la confidentialité, les permissions, les sources ni les standards factuels. Aucun texte libre n’est injecté dans les consignes.${storageWarning}`;
    await update(content, row);
  };

  const showEntryList = async (interaction?: MessageComponentInteraction, prefix = "") => {
    await deferForPanel(interaction);
    const stored = await loadOwnerKnowledgeData(ownerId);
    if (!stored.available) {
      const row = selectRow(selectId, "Réponses classées", [{ label: "Retour", value: "knowledge:root" }]);
      const content = `${prefix}⚠️ Le stockage chiffré est indisponible; la liste n’a pas pu être consultée.`;
      await update(content, row);
      return;
    }
    const entries = stored.data.entries;
    if (!entries.length) {
      const row = selectRow(selectId, "Réponses classées", [{ label: "Retour", value: "knowledge:root" }]);
      const content = `${prefix}Aucune réponse classée n’est enregistrée.`;
      await update(content, row);
      return;
    }
    const pageSize = 20;
    const pageCount = Math.ceil(entries.length / pageSize);
    listPage = Math.max(0, Math.min(listPage, pageCount - 1));
    const pageEntries = entries.slice(listPage * pageSize, (listPage + 1) * pageSize);
    const items: PanelOption[] = pageEntries.map((entry) => ({
      label: `${entry.category} · ${entry.question.slice(0, 72)}`,
      value: `knowledge:entry:${entry.id}`,
      description: entry.visibility === "private" ? "Réponse envoyée uniquement en DM" : "Réponse visible dans la conversation",
    }));
    if (listPage > 0) items.push({ label: "Page précédente", value: `knowledge:list:${listPage - 1}` });
    if (listPage + 1 < pageCount) items.push({ label: "Page suivante", value: `knowledge:list:${listPage + 1}` });
    items.push({ label: "Retour", value: "knowledge:root" });
    const content = `${prefix}📋 **Réponses classées (${entries.length})** · Page ${listPage + 1}/${pageCount}\nChoisis une fiche pour la consulter ou la modifier.`;
    const row = selectRow(selectId, "Choisir une fiche", items);
    await update(content, row);
  };

  const showEntry = async (interaction?: MessageComponentInteraction, prefix = "") => {
    await deferForPanel(interaction);
    const stored = await loadOwnerKnowledgeData(ownerId);
    const entry = stored.available ? stored.data.entries.find((candidate) => candidate.id === selectedEntryId) : null;
    if (!entry) {
      selectedEntryId = null;
      await showEntryList(interaction, `${prefix}Cette fiche n’existe plus ou le stockage est indisponible.\n`);
      return;
    }
    const row = selectRow(selectId, "Gérer cette fiche", [
      { label: "Modifier", value: "knowledge:edit" },
      { label: "Supprimer", value: "knowledge:delete" },
      { label: "Retour à la liste", value: `knowledge:list:${listPage}` },
    ]);
    const content = `${prefix}🗂️ **Fiche classée**\n${entryDescription(entry)}`;
    await update(content, row);
  };

  const showCategoryChoice = async (interaction?: MessageComponentInteraction) => {
    const row = selectRow(selectId, "Classer la réponse", [
      ...OWNER_KNOWLEDGE_CATEGORIES.map((category) => ({ label: category, value: `knowledge:category:${category}` })),
      { label: "Créer une catégorie", value: "knowledge:category:custom" },
      { label: "Annuler", value: "knowledge:root" },
    ]);
    const content = "Choisis une catégorie. Une correction enregistrée ici ne remplacera pas une vérification des faits actuels.";
    if (interaction) await interaction.update(payload(content, row));
    else await update(content, row);
  };

  const showVisibilityChoice = async (interaction?: MessageComponentInteraction) => {
    const row = selectRow(selectId, "Choisir la diffusion", [
      { label: "Publique dans la conversation", value: "knowledge:visibility:public", description: "Réponse visible dans le salon ou en DM" },
      { label: "Privée, uniquement en DM", value: "knowledge:visibility:private", description: "Si le DM échoue, le contenu ne sera pas publié dans le salon" },
      { label: "Annuler", value: "knowledge:root" },
    ]);
    const content = `Choisis qui recevra la réponse.\n**Question :** ${pendingDraft?.question ?? ""}\n**Catégorie :** ${pendingDraft?.category ?? ""}`;
    if (interaction) await interaction.update(payload(content, row));
    else await update(content, row);
  };

  const openEntryModal = async (
    interaction: MessageComponentInteraction,
    existing?: OwnerKnowledgeEntry,
    suggested?: { question: string; questionId: string },
  ) => {
    const customId = `${panelId}:knowledge-modal:${existing ? "edit" : "add"}`;
    const modal = new ModalBuilder()
      .setCustomId(customId)
      .setTitle(existing ? "Modifier une réponse classée" : "Ajouter une réponse classée");
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("question")
          .setLabel("Question exacte")
          .setPlaceholder("Ex. Que signifie le nom MaximeGPT ?")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(200)
           .setValue(existing?.question ?? suggested?.question ?? ""),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("aliases")
          .setLabel("Autres formulations (une par ligne)")
          .setPlaceholder("Chaque formulation doit être distincte")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(600)
          .setValue(existing?.aliases.join("\n") ?? ""),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("answer")
          .setLabel("Réponse à envoyer")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(1_000)
          .setValue(existing?.answer ?? ""),
      ),
    );

    await interaction.showModal(modal);
    const submitted = await interaction.awaitModalSubmit({
      time: 2 * 60_000,
      filter: (candidate) => candidate.customId === customId && candidate.user.id === ownerId,
    }).catch(() => null);
    if (!submitted) return;
    await submitted.deferUpdate().catch(() => undefined);

    const question = submitted.fields.getTextInputValue("question").trim();
    const aliases = aliasesFromInput(submitted.fields.getTextInputValue("aliases"));
    const answer = submitted.fields.getTextInputValue("answer").trim();
    if (!aliases || !question || question.length > 200 || !answer || answer.length > 1_000) {
      await update("⚠️ Formulation ou réponse invalide : 8 alias maximum, 100 caractères chacun (500 au total), 200 pour la question et 1 000 pour la réponse.", rootRow());
      return;
    }
    pendingDraft = {
      ...(existing ? { id: existing.id, createdAt: existing.createdAt } : {}),
      ...(suggested ? { sourceQuestionId: suggested.questionId } : {}),
      question,
      aliases,
      answer,
      ...(existing?.category ? { category: existing.category } : {}),
      ...(existing?.visibility ? { visibility: existing.visibility } : {}),
    };
    await showCategoryChoice();
  };

  const openCategoryModal = async (interaction: MessageComponentInteraction) => {
    const customId = `${panelId}:knowledge-modal:category`;
    const modal = new ModalBuilder().setCustomId(customId).setTitle("Créer une catégorie");
    modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("category")
        .setLabel("Nom de la catégorie")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(32),
    ));
    await interaction.showModal(modal);
    const submitted = await interaction.awaitModalSubmit({
      time: 2 * 60_000,
      filter: (candidate) => candidate.customId === customId && candidate.user.id === ownerId,
    }).catch(() => null);
    if (!submitted) return;
    await submitted.deferUpdate().catch(() => undefined);
    const category = submitted.fields.getTextInputValue("category").trim();
    if (!category || category.length > 32 || /[\u0000-\u001f\u007f]/u.test(category)) {
      await update("⚠️ Le nom de catégorie doit contenir entre 1 et 32 caractères.", rootRow());
      return;
    }
    if (!pendingDraft) {
      await update("La fiche en cours a expiré. Recommence l’ajout ou la modification.", rootRow());
      return;
    }
    pendingDraft.category = category;
    await showVisibilityChoice();
  };

  const saveDraft = async (visibility: OwnerKnowledgeVisibility) => {
    if (!pendingDraft?.category) {
      await update("⚠️ Il manque la question ou la catégorie; aucun changement n’a été enregistré.", rootRow());
      return;
    }
    const stored = await loadOwnerKnowledgeData(ownerId);
    if (!stored.available) {
      await update("⚠️ Le stockage chiffré est indisponible; la réponse n’a pas été enregistrée.", rootRow());
      return;
    }
    const now = new Date().toISOString();
    const nextEntry: OwnerKnowledgeEntry = {
      id: pendingDraft.id ?? randomUUID(),
      question: pendingDraft.question,
      aliases: pendingDraft.aliases,
      answer: pendingDraft.answer,
      category: pendingDraft.category,
      visibility,
      createdAt: pendingDraft.createdAt ?? now,
      updatedAt: now,
    };
    const entries = stored.data.entries.filter((entry) => entry.id !== nextEntry.id);
    const nextData: OwnerKnowledgeData = { ...stored.data, entries: [...entries, nextEntry] };
    if (!sanitizeOwnerKnowledgeData(nextData)) {
      await update("⚠️ Une question ou un alias existe déjà, ou la fiche ne respecte pas les limites. Rien n’a été enregistré.", rootRow());
      return;
    }
    if (!await saveOwnerKnowledgeData(ownerId, nextData)) {
      await update("⚠️ L’enregistrement n’a pas pu être confirmé. La fiche n’a pas été annoncée comme créée.", rootRow());
      return;
    }
    const sourceQuestionId = pendingDraft.sourceQuestionId;
    pendingDraft = null;
    selectedEntryId = nextEntry.id;
    const questionMarked = sourceQuestionId
      ? await markLearningQuestionAnswered?.(sourceQuestionId)
      : undefined;
    const prefix = sourceQuestionId
      ? questionMarked
        ? "✅ Réponse classée enregistrée; question marquée comme traitée.\n\n"
        : "✅ Réponse classée enregistrée, mais la question reste dans la file car son statut n’a pas pu être enregistré.\n\n"
      : "✅ Réponse classée enregistrée.\n\n";
    await showEntry(undefined, prefix);
  };

  const updatePreferences = async (key: "detail" | "tone" | "reset", value?: string) => {
    const stored = await loadOwnerKnowledgeData(ownerId);
    if (!stored.available) {
      await update("⚠️ Le stockage chiffré est indisponible; les préférences n’ont pas été modifiées.", rootRow());
      return;
    }
    let aiPreferences: OwnerAiPreferences = { ...stored.data.aiPreferences };
    if (key === "reset") aiPreferences = {};
    else if (key === "detail" && (value === "concise" || value === "balanced" || value === "detailed")) {
      aiPreferences.detail = value;
    } else if (key === "tone" && (value === "warm" || value === "neutral" || value === "playful")) {
      aiPreferences.tone = value;
    } else {
      await update("⚠️ Ce réglage de réponse n’est pas autorisé.", rootRow());
      return;
    }
    const nextData = { ...stored.data, aiPreferences };
    if (!await saveOwnerKnowledgeData(ownerId, nextData)) {
      await update("⚠️ L’enregistrement des préférences n’a pas pu être confirmé.", rootRow());
      return;
    }
    await showPreferences(undefined, "✅ Préférences enregistrées.\n");
  };

  return {
    async open(interaction: MessageComponentInteraction) {
      await showRoot(interaction);
    },

    async openPreferences(interaction: MessageComponentInteraction) {
      await showPreferences(interaction);
    },

    async beginFromSuggestedQuestion(
      interaction: MessageComponentInteraction,
      question: string,
      questionId: string,
    ) {
      await openEntryModal(interaction, undefined, { question, questionId });
    },

    async handleSelect(interaction: MessageComponentInteraction, value: string): Promise<boolean> {
      if (!value.startsWith("knowledge:")) return false;
      if (value === "knowledge:root") {
        await showRoot(interaction);
        return true;
      }
      if (value === "knowledge:back") {
        await interaction.update(payload(
          "🛠️ **Panneau privé de Maxim3kun**\nChoisis une catégorie.",
          selectRow(selectId, "Choisir une catégorie", [
            { label: "Ma mémoire", value: "category:memory" },
            { label: "Commandes personnalisées", value: "category:commands" },
              { label: "Réglages IA", value: "category:ai" },
              { label: "Améliorer le bot", value: "category:learning" },
            { label: "Réglages serveur", value: "category:servers" },
            { label: "Réponses classées", value: "category:knowledge" },
          ]),
        ));
        return true;
      }
      if (value === "knowledge:add") {
        pendingDraft = null;
        await openEntryModal(interaction);
        return true;
      }
      if (value === "knowledge:list") {
        listPage = 0;
        await showEntryList(interaction);
        return true;
      }
      if (value.startsWith("knowledge:list:")) {
        const requestedPage = Number(value.slice("knowledge:list:".length));
        if (!Number.isInteger(requestedPage) || requestedPage < 0) {
          await showEntryList(interaction, "⚠️ Page invalide.\n");
        } else {
          listPage = requestedPage;
          await showEntryList(interaction);
        }
        return true;
      }
      if (value === "knowledge:preferences") {
        await showPreferences(interaction);
        return true;
      }
      if (value.startsWith("knowledge:pref:")) {
        const [, , key, choice] = value.split(":");
        await interaction.deferUpdate();
        if (key === "reset") await updatePreferences("reset");
        else if (key === "detail" || key === "tone") await updatePreferences(key, choice);
        else await update("⚠️ Réglage de style inconnu.", rootRow());
        return true;
      }
      if (value.startsWith("knowledge:entry:")) {
        selectedEntryId = value.slice("knowledge:entry:".length);
        await showEntry(interaction);
        return true;
      }
      if (value === "knowledge:edit") {
        const stored = await loadOwnerKnowledgeData(ownerId);
        const entry = stored.available ? stored.data.entries.find((candidate) => candidate.id === selectedEntryId) : null;
        if (!entry) {
          await showEntryList(interaction, "⚠️ Cette fiche n’existe plus.\n");
          return true;
        }
        await openEntryModal(interaction, entry);
        return true;
      }
      if (value === "knowledge:delete") {
        if (!selectedEntryId) {
          await showEntryList(interaction, "⚠️ Aucune fiche n’est sélectionnée.\n");
          return true;
        }
        pendingDeleteId = selectedEntryId;
        await interaction.update(payload(
          "⚠️ **Confirmer la suppression de cette réponse classée ?**\nCette suppression est définitive pour cette fiche.",
          buttonRow([
            { id: `${panelId}:knowledge-delete:confirm`, label: "Supprimer", style: ButtonStyle.Danger },
            { id: `${panelId}:knowledge-delete:cancel`, label: "Annuler", style: ButtonStyle.Secondary },
          ]),
        ));
        return true;
      }
      if (value.startsWith("knowledge:category:")) {
        const category = value.slice("knowledge:category:".length);
        if (category === "custom") {
          await openCategoryModal(interaction);
        } else if (OWNER_KNOWLEDGE_CATEGORIES.includes(category as (typeof OWNER_KNOWLEDGE_CATEGORIES)[number])) {
          if (!pendingDraft) {
            await update("La fiche en cours a expiré. Recommence l’ajout ou la modification.", rootRow());
          } else {
            pendingDraft.category = category;
            await showVisibilityChoice(interaction);
          }
        }
        return true;
      }
      if (value.startsWith("knowledge:visibility:")) {
        const visibility = value.slice("knowledge:visibility:".length);
        if (visibility !== "public" && visibility !== "private") {
          await update("⚠️ Choix de diffusion invalide.", rootRow());
          return true;
        }
        await interaction.deferUpdate();
        await saveDraft(visibility);
        return true;
      }
      return true;
    },

    async handleButton(interaction: MessageComponentInteraction): Promise<boolean> {
      if (!interaction.isButton()) return false;
      if (interaction.customId === `${panelId}:knowledge-delete:cancel`) {
        pendingDeleteId = null;
        await showEntry(interaction);
        return true;
      }
      if (interaction.customId !== `${panelId}:knowledge-delete:confirm`) return false;
      const deleteId = pendingDeleteId;
      pendingDeleteId = null;
      await interaction.deferUpdate();
      const stored = await loadOwnerKnowledgeData(ownerId);
      if (!deleteId || !stored.available) {
        await update("⚠️ Le stockage est indisponible ou la fiche n’existe plus; rien n’a été supprimé.", rootRow());
        return true;
      }
      const nextData = { ...stored.data, entries: stored.data.entries.filter((entry) => entry.id !== deleteId) };
      if (nextData.entries.length === stored.data.entries.length) {
        await showEntryList(undefined, "⚠️ Cette fiche n’existe plus.\n");
        return true;
      }
      if (!await saveOwnerKnowledgeData(ownerId, nextData)) {
        await update("⚠️ La suppression n’a pas pu être confirmée. La fiche n’a pas été annoncée comme supprimée.", rootRow());
        return true;
      }
      selectedEntryId = null;
      await showEntryList(undefined, "✅ Réponse classée supprimée.\n");
      return true;
    },
  };
}

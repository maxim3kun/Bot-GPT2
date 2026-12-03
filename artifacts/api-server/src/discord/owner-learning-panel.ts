import {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  type MessageComponentInteraction,
} from "discord.js";
import {
  ensureGeneralOwnerLearningQuestions,
  listOwnerLearningQuestions,
  ownerLearningQuestionSourceLabel,
  setOwnerLearningQuestionStatus,
  type OwnerLearningLoadResult,
  type OwnerLearningQuestion,
  type OwnerLearningStatus,
} from "./ai-owner-learning.js";

type PanelRow = ActionRowBuilder<StringSelectMenuBuilder>;
type PanelOption = { label: string; value: string; description?: string };

interface OwnerLearningPanelOptions {
  ownerId: string;
  selectId: string;
  update: (content: string, row?: PanelRow) => Promise<void>;
  beginAnswer: (interaction: MessageComponentInteraction, question: string, questionId: string) => Promise<void>;
  returnHome: (interaction: MessageComponentInteraction) => Promise<void>;
  store?: {
    ensureGeneral: (ownerId: string) => Promise<boolean>;
    list: (ownerId: string) => Promise<OwnerLearningLoadResult>;
    setStatus: (ownerId: string, id: string, status: Extract<OwnerLearningStatus, "answered" | "dismissed">) => Promise<boolean>;
  };
}

function selectRow(selectId: string, placeholder: string, options: PanelOption[]): PanelRow {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(selectId)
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

function questionOption(question: OwnerLearningQuestion): PanelOption {
  return {
    label: question.question.length > 94 ? `${question.question.slice(0, 91)}…` : question.question,
    value: `learning:item:${question.id}`,
    description: ownerLearningQuestionSourceLabel(question.source),
  };
}

export function createOwnerLearningPanel(options: OwnerLearningPanelOptions) {
  const { ownerId, selectId, update, beginAnswer, returnHome } = options;
  const ensureGeneral = options.store?.ensureGeneral ?? ensureGeneralOwnerLearningQuestions;
  const listQuestions = options.store?.list ?? listOwnerLearningQuestions;
  const setQuestionStatus = options.store?.setStatus ?? setOwnerLearningQuestionStatus;

  const showList = async (prefix = "") => {
    const loaded = await listQuestions(ownerId);
    if (!loaded.available) {
      await update(
        `${prefix}⚠️ La file chiffrée est indisponible. Aucune question ne peut être affichée ou modifiée.`,
        selectRow(selectId, "Questions d’amélioration", [{ label: "Retour au panneau", value: "learning:back" }]),
      );
      return;
    }
    const questions = loaded.questions;
    const choices = questions.slice(0, 23).map(questionOption);
    choices.push({ label: "Retour au panneau", value: "learning:back" });
    await update(
      `${prefix}🧭 **Questions pour améliorer le bot**\n` +
      `${questions.length ? `Choisis une question pour la lire, y répondre ou l’ignorer. ${questions.length} en attente.` : "Aucune question en attente."}\n` +
      "Les questions générales sont préparées à l’avance. Les sujets d’incertitude sont généralisés : le message d’origine et l’identité du membre ne sont pas conservés. Répondre ajoute une fiche classée; cela n’entraîne pas le modèle.",
      selectRow(selectId, "Choisir une question", choices),
    );
  };

  const showQuestion = async (interaction: MessageComponentInteraction, id: string) => {
    if (!interaction.deferred && !interaction.replied) await interaction.deferUpdate();
    const loaded = await listQuestions(ownerId);
    if (!loaded.available) {
      await showList("⚠️ La file n’a pas pu être lue.\n");
      return;
    }
    const question = loaded.questions.find((item) => item.id === id);
    if (!question) {
      await showList("Cette question n’est plus en attente.\n");
      return;
    }
    await update(
      `📝 **Question proposée**\n${question.question}\n\nOrigine : **${ownerLearningQuestionSourceLabel(question.source)}**\nAucun contenu de conversation n’est attaché à cette question.`,
      selectRow(selectId, "Choisir une action", [
        { label: "Répondre et classer", value: `learning:answer:${question.id}` },
        { label: "Ignorer cette question", value: `learning:dismiss:${question.id}` },
        { label: "Retour à la liste", value: "learning:list" },
      ]),
    );
  };

  return {
    async open(interaction: MessageComponentInteraction) {
      if (!interaction.deferred && !interaction.replied) await interaction.deferUpdate();
      const seeded = await ensureGeneral(ownerId);
      await showList(seeded ? "" : "⚠️ Les questions générales n’ont pas pu être actualisées.\n");
    },

    async handleSelect(interaction: MessageComponentInteraction, value: string): Promise<boolean> {
      if (!value.startsWith("learning:")) return false;
      if (value === "learning:back") {
        await returnHome(interaction);
        return true;
      }
      if (value === "learning:list") {
        await interaction.deferUpdate();
        await showList();
        return true;
      }
      const [, action, id] = value.split(":");
      if (!id) return true;
      if (action === "item") {
        await showQuestion(interaction, id);
        return true;
      }
      if (action === "answer") {
        const loaded = await listQuestions(ownerId);
        const question = loaded.available ? loaded.questions.find((item) => item.id === id) : null;
        if (!question) {
          await interaction.deferUpdate();
          await showList("Cette question n’est plus disponible.\n");
          return true;
        }
        await beginAnswer(interaction, question.question, question.id);
        return true;
      }
      if (action === "dismiss") {
        await interaction.deferUpdate();
        const saved = await setQuestionStatus(ownerId, id, "dismissed");
        await showList(saved
          ? "✅ Question ignorée.\n"
          : "⚠️ Cette question n’a pas pu être retirée de la file.\n");
        return true;
      }
      return true;
    },

    async markAnswered(questionId: string): Promise<boolean> {
      return setQuestionStatus(ownerId, questionId, "answered");
    },
  };
}

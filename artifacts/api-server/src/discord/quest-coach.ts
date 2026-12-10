import { EmbedBuilder, type Message, type TextChannel } from "discord.js";
import type OpenAI from "openai";
import { logger } from "../lib/logger.js";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { USER_LANG_NAMES } from "./user-lang-store.js";
import { BOT_EMBED_COLORS } from "./bot-visual-style.js";
import {
  extractQuestDrafts, hasUsableQuestDraft, normalizeGeneratedQuest, parseNaturalQuestRequest,
  qt, questContentLanguage, questLanguage, questText, QUEST_POINTS,
} from "./quest-core.js";
import { getProfile, persistUser, recordChannel } from "./quest-store.js";
import { buildQuestEmbed, QUEST_NUMS } from "./quest-embeds.js";
import { attachReactionCollector } from "./quest-progress.js";
import { presentQuestProposal, type QuestEditDraft } from "./quest-proposals.js";

// ── Public commands ───────────────────────────────────────────────────────────

export async function startQuestSetup(message: Message, openai: OpenAI | null): Promise<void> {
  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;
  if (!openai) {
    await message.reply(
      qt(message, "❌ The AI quest creator isn't available right now.\n" +
      "You can still add quests manually with `!quest add <goal>` ➕\n" +
      "Or view your existing quests with `!quest list` 📋", "❌ La création de quêtes par IA est indisponible.\nAjoute une quête avec `!quest add <objectif>` ou consulte `!quest list`."),
    );
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  persistUser(profile.userId);

  // If the user already has quests, show them instead of re-running setup
  if (profile.quests.length > 0) {
    const embed = buildQuestEmbed(profile, questLanguage(message));
    const questMsg = await message.reply({
      content: qt(message, "✅ You already have quests set up! Here's your current list:", "✅ Tu as déjà des quêtes ! Voici ta liste actuelle :"),
      embeds: [embed],
    });
    const activeIndices = profile.quests
      .map((q, i) => ({ q, i }))
      .filter(({ q }) => !q.completed)
      .map(({ i }) => i);
    for (const i of activeIndices) {
      await questMsg.react(QUEST_NUMS[i]!).catch(() => null);
    }
    if (activeIndices.length > 0) {
      attachReactionCollector(questMsg, profile, message.channel as TextChannel);
    }
    return;
  }

  const promptEmbed = new EmbedBuilder()
    .setTitle(qt(message, "🎯 Quest Setup", "🎯 Création des quêtes"))
    .setDescription(
      qt(message, "Tell me your goals and I'll turn them into epic quests!\n\n" +
      "What do you want to accomplish? *(work, fitness, projects, habits, learning...)*\n\n" +
      "You have **5 minutes** to reply. 📝", "Décris tes objectifs et je les transformerai en quêtes !\n\nQue veux-tu accomplir ? Travail, sport, projets, habitudes, apprentissage…\n\nTu as **5 minutes** pour répondre. 📝"),
    )
    .setColor(BOT_EMBED_COLORS.quests);

  await message.reply({ embeds: [promptEmbed] });

  let collected;
  try {
    collected = await message.channel.awaitMessages({
      filter: m => m.author.id === message.author.id,
      max: 1,
      time: 300_000,
    });
  } catch {
    await message.channel.send(qt(message, "⏰ No response received. Use `!quest start` when you're ready!", "⏰ Aucune réponse reçue. Relance `!quest start` quand tu veux !"));
    return;
  }

  if (collected.size === 0) {
    await message.channel.send(qt(message, "⏰ No response received. Use `!quest start` when you're ready!", "⏰ Aucune réponse reçue. Relance `!quest start` quand tu veux !"));
    return;
  }

  const userInput = collected.first()!.content;
  const generationLanguage = questContentLanguage(message, userInput);
  const userLang = USER_LANG_NAMES[generationLanguage] ?? "English";
  const waitMsg = await message.channel.send(qt(message, "⚙️ Creating your quests...", "⚙️ Création de tes quêtes…"));

  try {
    let goalWithClarification = userInput;
    let generatedQuests: unknown[] | null = null;
    for (let attempt = 0; attempt < 2 && !generatedQuests; attempt += 1) {
      const response = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "You are a practical personal quest designer. Create quests only from the goals the user explicitly gave.\n" +
              "Return ONLY valid JSON with no markdown or surrounding text. Use either {\"action\":\"clarify\",\"question\":\"one short question\"} or {\"action\":\"ready\",\"quests\":[...]}.\n" +
              'Each quest: {"title":"max 40 chars","description":"one sentence, max 240 chars","difficulty":"easy|medium|hard","points":10|25|50}. Maximum 9 quests.\n' +
              "Every title and description must be entirely in the requested language. Keep the JSON keys and difficulty enum in English.\n" +
              "Each quest must describe one clear action and a checkable completion result, not vague advice. Make it realistic and small enough to complete. " +
              "Use only quantities, frequency, deadlines, tools, or places the user supplied. Do not invent goals, schedules, health assumptions, or personal facts. " +
              "If a goal is too vague to make a checkable task without guessing, ask one concise clarification instead of making up a target. " +
              "Do not split one goal into several quests unless the user explicitly named separate goals. " +
              "Difficulty must match the actual scope: easy=10 XP, medium=25 XP, hard=50 XP. Set points to that exact value.\n" +
              `Write all user-visible text in ${userLang}.`,
          },
          { role: "user", content: goalWithClarification },
        ],
        temperature: 0.35,
        max_tokens: 900,
      });
      incrementGroqCalls();
      const raw = response.choices[0]?.message?.content?.trim() ?? "";
      const arrayMatch = raw.match(/\[[\s\S]*\]/);
      const parsed: unknown = arrayMatch
        ? JSON.parse(arrayMatch[0])
        : parseQuestJson(raw);
      if (Array.isArray(parsed)) {
        generatedQuests = parsed;
        break;
      }
      const responseObject = parsed as Record<string, unknown> | null;
      if (responseObject?.["action"] === "clarify" && attempt === 0) {
        const question = typeof responseObject["question"] === "string" && responseObject["question"].trim()
          ? responseObject["question"].trim()
          : questText(generationLanguage, "What result would count as completing this goal?", "Quel résultat concret validerait cet objectif ?");
        const answer = await askQuestFollowup(message, question, true, "/quest start");
        if (!answer) return;
        goalWithClarification += `\nUser clarification: ${answer}`;
        continue;
      }
      if (responseObject?.["action"] === "ready" && Array.isArray(responseObject["quests"])) {
        generatedQuests = responseObject["quests"];
        break;
      }
      throw new Error("Quest generator did not return a valid draft");
    }
    if (!generatedQuests?.length) throw new Error("No quests in response");
    if (generatedQuests.slice(0, 9).some(quest => !hasUsableQuestDraft(quest))) {
      throw new Error("Quest generator returned an incomplete quest");
    }
    const quests = generatedQuests.slice(0, 9).map((quest, index) =>
      normalizeGeneratedQuest(quest, index + 1, goalWithClarification, generationLanguage),
    );

    await waitMsg.edit(questText(
      generationLanguage,
      "✅ I drafted a quest plan. Review the proposal below; nothing is saved until you confirm.",
      "✅ J’ai préparé un plan de quêtes. Vérifie la proposition ci-dessous; rien n’est enregistré avant ta confirmation.",
    ));
    await presentQuestProposal(message, { kind: "setup", quests, language: generationLanguage });

  } catch (err) {
    logger.error({ err }, "Quest setup error");
    await waitMsg.edit(questText(
      generationLanguage,
      "❌ I couldn't prepare a solid quest plan. Nothing was saved. Try `!quest start` again with clearer goals.",
      "❌ Je n’ai pas pu préparer un plan de quêtes fiable. Rien n’a été enregistré. Réessaie `!quest start` avec des objectifs plus précis.",
    ));
  }
}

interface QuestFlowOptions {
  details?: string;
  allowFollowup?: boolean;
}

function parseQuestJson(raw: string): Record<string, unknown> | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function askQuestFollowup(
  message: Message,
  question: string,
  allowFollowup: boolean,
  slashRetry: string,
): Promise<string | null> {
  if (!allowFollowup) {
    await message.reply(qt(
      message,
      `💬 ${question}\n\nAdd your detail with \`${slashRetry}\`. No quest was created or modified.`,
      `💬 ${question}\n\nAjoute ta précision avec \`${slashRetry}\`. Aucune quête n’a été créée ni modifiée.`,
    ));
    return null;
  }

  const channel = message.channel;
  if (!channel.isTextBased() || !channel.isSendable()) return null;
  const sendableChannel = channel as TextChannel;
  const prompt = await sendableChannel.send({
    content: `${question}\n\n${qt(message, "Reply directly to this message within 5 minutes. Nothing will be saved without your answer.", "Réponds directement à ce message dans les 5 minutes. Rien ne sera enregistré sans ta réponse.")}`,
    allowedMentions: { parse: [] },
  });
  const collected = await sendableChannel.awaitMessages({
    filter: (reply: Message) => reply.author.id === message.author.id && reply.reference?.messageId === prompt.id,
    max: 1,
    time: 300_000,
  }).catch(() => null);
  const answer = collected?.first()?.content?.trim();
  if (answer) return answer;
  await sendableChannel.send(qt(
    message,
    "⏰ Request expired. No quests were created or modified.",
    "⏰ Demande expirée. Aucune quête n’a été créée ni modifiée.",
  ));
  return null;
}

export async function addQuestWithCoach(
  message: Message,
  objective: string,
  openai: OpenAI | null,
  options: QuestFlowOptions = {},
): Promise<void> {
  if (!objective.trim()) {
    await message.reply(qt(
      message,
      "❓ What goal should I turn into a quest? Describe the action and the result that would count as done. Example: `!quest add Read 10 pages each evening`.",
      "❓ Quel objectif veux-tu transformer en quête ? Décris l’action et le résultat qui te ferait dire que c’est terminé. Exemple : `!quest add Lire 10 pages chaque soir`.",
    ));
    return;
  }

  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;
  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);

  if (profile.quests.length >= 9) {
    await message.reply(qt(message, "❌ You already have 9 quests (max). Complete or reset some before adding more.", "❌ Tu as déjà 9 quêtes (maximum). Termine ou réinitialise des quêtes avant d’en ajouter."));
    return;
  }

  const allowFollowup = options.allowFollowup !== false;
  const availableSlots = 9 - profile.quests.length;
  const generationLanguage = questContentLanguage(message, [objective, options.details ?? ""].join("\n"));
  const userLangAdd = USER_LANG_NAMES[generationLanguage] ?? "English";
  const initialGoal = [objective.trim(), options.details?.trim()].filter(Boolean).join(
    generationLanguage === "fr" ? "\nPrécisions supplémentaires : " : "\nAdditional details: ",
  );

  try {
    let generationInput = initialGoal;
    let generated: unknown = null;
    if (openai) {
      const decision = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "You are a practical personal quest coach. Identify each distinct quest the user requests; keep separate goals separate. Assess whether every goal has a clear, observable completion condition. " +
              "If any goal is ambiguous, return ONLY JSON: {\"action\":\"clarify\",\"question\":\"one short question\"}. " +
              "If clear enough, return ONLY JSON: {\"action\":\"ready\",\"quests\":[{\"title\":\"max 40 chars\",\"description\":\"max 240 chars\",\"difficulty\":\"easy|medium|hard\"}]}. For one quest, return a one-item array. " +
              `Return no more than ${availableSlots} quests. ` +
              `Write the title, description, and clarification entirely in ${userLangAdd}; keep JSON keys and difficulty values in English. ` +
              "Each quest must state one doable action and a checkable completion result, not generic advice. " +
              "Use only the user's stated goals. Do not invent deadlines, schedules, health facts, personal facts, or extra goals. " +
              "Each description must state an observable success condition. Difficulty is easy for 10 XP, medium for 25 XP, hard for 50 XP; the application assigns XP.",
          },
          { role: "user", content: initialGoal },
        ],
        temperature: 0.4,
        max_tokens: 220,
      });
      incrementGroqCalls();
      const decisionJson = parseQuestJson(decision.choices[0]?.message?.content?.trim() ?? "");
      if (!decisionJson) throw new Error("Invalid quest clarification response");
      if (decisionJson["action"] === "clarify") {
        const question = typeof decisionJson["question"] === "string" && decisionJson["question"].trim()
          ? decisionJson["question"].trim()
          : qt(message, "What concrete result would count as completing this goal?", "Quel résultat concret te ferait considérer cet objectif comme terminé ?");
        const answer = await askQuestFollowup(
          message,
          question,
          allowFollowup,
          `/quest action:add goal:${objective.slice(0, 80)} details:<ta précision>`,
        );
        if (!answer) return;
        generationInput = `${initialGoal}\n${generationLanguage === "fr" ? "Précision de l’utilisateur" : "User clarification"}: ${answer}`;
      } else if (decisionJson["action"] === "ready") {
        generated = decisionJson["quest"];
      } else {
        throw new Error("Unknown quest clarification action");
      }
    }

    if (!generated && openai) {
      const questRes = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "Create one concrete, measurable, achievable personal quest for each distinct goal the user requested. Return ONLY valid JSON as {\"quests\":[{\"title\":\"<max 40 chars>\",\"description\":\"<observable completion condition, max 240 chars>\",\"difficulty\":\"easy|medium|hard\"}]}. " +
              `Return no more than ${availableSlots} quests. ` +
              `Write every user-visible word in ${userLangAdd}; keep JSON keys and difficulty values in English. ` +
              "Each quest must use one specific action and an observable completion criterion. Do not give vague advice. " +
              "Do not invent deadlines, schedules, health facts, personal facts, or extra goals. The application calculates XP: easy=10, medium=25, hard=50.\n",
          },
          { role: "user", content: generationInput },
        ],
        temperature: 0.4,
        max_tokens: 220,
      });
      incrementGroqCalls();
      generated = parseQuestJson(questRes.choices[0]?.message?.content?.trim() ?? "");
    }

    const drafts = extractQuestDrafts(generated);
    if (!drafts?.length || drafts.length > availableSlots) {
      throw new Error("Quest generator returned an invalid number of quest drafts");
    }
    const firstId = Math.max(0, ...profile.quests.map(item => item.id)) + 1;
    const quests = drafts.map((draft, index) =>
      normalizeGeneratedQuest(draft, firstId + index, objective, generationLanguage));
    await presentQuestProposal(message, {
      kind: "add",
      ...(quests.length === 1 ? { quest: quests[0] } : { quests }),
      language: generationLanguage,
    });
  } catch (err) {
    logger.error({ err }, "Quest add error");
    await message.reply(qt(message, "❌ Impossible de préparer cette quête. Tes quêtes n’ont pas changé. Réessaie avec un objectif plus précis.", "❌ Impossible de préparer cette quête. Tes quêtes n’ont pas changé. Réessaie avec un objectif plus précis.")).catch(() => null);
  }
}

export async function handleNaturalQuestRequest(
  message: Message,
  text: string,
  openai: OpenAI | null,
): Promise<boolean> {
  const request = parseNaturalQuestRequest(text);
  if (!request) return false;

  const botId = message.client.user?.id;
  const otherMentionedMember = [...message.mentions.users.keys()]
    .some(userId => userId !== message.author.id && userId !== botId);
  if (otherMentionedMember) {
    await message.reply(qt(
      message,
      "Je peux créer ou ajuster uniquement tes quêtes personnelles, pas celles d’un autre membre.",
      "I can only create or edit your own personal quests, not another member’s.",
    ));
    return true;
  }

  if (request.action === "add") {
    if (!request.text) {
      await message.reply(qt(
        message,
        "Quel objectif veux-tu transformer en quête ? Décris l’action et le résultat qui te ferait dire que c’est terminé.",
        "What goal should I turn into a quest? Describe the action and what result would count as done.",
      ));
      return true;
    }
    await addQuestWithCoach(message, request.text, openai, { allowFollowup: true });
    return true;
  }

  if (request.action === "improve") {
    await improveActiveQuests(message, openai);
    return true;
  }

  await negotiateQuests(message, openai, request.text, "", true);
  return true;
}

export async function improveActiveQuests(
  message: Message,
  openai: OpenAI | null,
  allowFollowup = true,
): Promise<void> {
  const language = questContentLanguage(message, message.content);
  const request = language === "fr"
    ? "Améliore toutes mes quêtes actives. Garde leur objectif et leur difficulté, écris-les en français, et rends chaque action ainsi que son critère de réussite concrets et vérifiables. N’invente ni objectif, ni quantité, ni date, ni horaire. Montre les changements à confirmer."
    : "Improve all my active quests. Preserve each goal and difficulty, write them in English, and make every action and completion criterion concrete and checkable. Do not invent a goal, quantity, date, or schedule. Show me the changes for confirmation.";
  await negotiateQuests(message, openai, request, "", allowFollowup, false);
}

export async function negotiateQuests(
  message: Message,
  openai: OpenAI | null,
  request = "",
  details = "",
  allowFollowup = true,
  allowDifficultyChanges = true,
): Promise<void> {
  if (!message.channel.isTextBased() || !message.channel.isSendable()) return;
  if (!openai) {
    await message.reply(qt(message, "❌ AI quest editing is unavailable right now.", "❌ La modification par IA est indisponible pour le moment."));
    return;
  }

  const profile = getProfile(message.author.id, message.author.displayName ?? message.author.username);
  recordChannel(profile, message);
  if (profile.quests.length === 0) {
    await message.reply(qt(message, "❌ You don't have any quests yet. Use `!quest add <goal>` to create one.", "❌ Tu n’as pas encore de quêtes. Utilise `!quest add <objectif>` pour en créer une."));
    return;
  }
  const active = profile.quests.filter(quest => !quest.completed);
  if (active.length === 0) {
    await message.reply(qt(message, "✅ All your quests are completed. AI can't edit them, but you can create a new one.", "✅ Toutes tes quêtes sont terminées. L’IA ne peut pas les modifier; tu peux en créer une nouvelle."));
    return;
  }

  let userRequest = [request.trim(), details.trim()].filter(Boolean).join("\nAdditional details: ");
  if (!userRequest) {
    const activeList = active.map(quest => `• **${quest.title}** — ${quest.description}`).join("\n");
    const answer = await askQuestFollowup(
      message,
      `${qt(message, "Quêtes actives", "Quêtes actives")} :\n${activeList}\n\n${qt(message, "Quelle quête veux-tu modifier et quel résultat concret souhaites-tu ?", "Quelle quête veux-tu modifier et quel résultat concret souhaites-tu ?")}`,
      allowFollowup,
      "/quest action:edit request:<ta demande> details:<précision>",
    );
    if (!answer) return;
    userRequest = answer;
  }

  const activeSnapshot = active.map(quest => ({
    id: quest.id,
    title: quest.title,
    description: quest.description,
    difficulty: quest.difficulty,
    points: quest.points,
  }));
  const completedTitles = profile.quests.filter(quest => quest.completed).map(quest => quest.title);
  const generationLanguage = questContentLanguage(message, userRequest);
  const userLang = USER_LANG_NAMES[generationLanguage] ?? "English";
  const conversation: string[] = [userRequest];

  for (let round = 0; round < 5; round += 1) {
    let parsed: Record<string, unknown> | null = null;
    try {
      const result = await openai.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
          {
            role: "system",
            content:
              "You are a practical personal quest editor. Edit only the user's active personal quests listed below, and only the ones the user clearly asked to change. " +
              "If you need the target quest or a measurable completion condition, return ONLY JSON {\"action\":\"clarify\",\"question\":\"one concise question\"}. " +
              "If the user asks to edit a completed quest, another member's quests, or something unrelated, return ONLY JSON {\"action\":\"cannot_change\",\"message\":\"brief explanation\"}. " +
              "When clear, return ONLY JSON {\"action\":\"proposal\",\"message\":\"short explanation\",\"updatedQuests\":[{\"id\":1,\"title\":\"max 40 chars\",\"description\":\"observable completion condition, max 240 chars\",\"difficulty\":\"easy|medium|hard\"}]}. " +
              "Never include completed quest IDs. Never invent goals, schedules, deadlines, or personal facts. The user controls whether to accept; do not say anything was saved. " +
              "The application calculates fixed XP (easy=10, medium=25, hard=50) and preserves XP already earned. Keep a quest's difficulty/reward unchanged unless the user specifically requests changing difficulty; never lower a reward. " +
              `Write all user-visible text in ${userLang}; keep JSON keys and difficulty enum values in English.`,
          },
          {
            role: "user",
            content: `Active quests:\n${JSON.stringify(activeSnapshot)}\nCompleted quests (never edit):\n${JSON.stringify(completedTitles)}\n\nRequest and clarification so far:\n${conversation.join("\n")}`,
          },
        ],
        temperature: 0.3,
        max_tokens: 500,
      });
      incrementGroqCalls();
      parsed = parseQuestJson(result.choices[0]?.message?.content?.trim() ?? "");
    } catch (err) {
      logger.error({ err }, "Quest negotiation AI error");
      await message.reply(qt(message, "❌ AI error. Your quests were not changed; try `!quest edit <request>` again.", "❌ Erreur de l’IA. Tes quêtes n’ont pas changé; réessaie avec `!quest edit <demande>`."));
      return;
    }

    if (!parsed) {
      await message.reply(qt(message, "❌ Invalid AI response. No quests were changed; try a more precise request.", "❌ Réponse IA invalide. Aucune quête n’a changé; réessaie avec une demande plus précise."));
      return;
    }
    if (parsed["action"] === "cannot_change") {
      const explanation = typeof parsed["message"] === "string" && parsed["message"].trim()
        ? parsed["message"].trim()
        : qt(message, "I can only edit your active quests.", "Je peux seulement modifier tes quêtes actives.");
      await message.reply(`${explanation}\n\n${qt(message, "No quests were changed.", "Aucune quête n’a changé.")}`);
      return;
    }
    if (parsed["action"] === "clarify") {
      const question = typeof parsed["question"] === "string" && parsed["question"].trim()
        ? parsed["question"].trim()
        : qt(message, "Which quest do you want to change, and what concrete result do you want?", "Quelle quête veux-tu modifier et quel résultat concret souhaites-tu ?");
      const answer = await askQuestFollowup(
        message,
        question,
        allowFollowup,
        `/quest action:edit request:${userRequest.slice(0, 80)} details:<ta précision>`,
      );
      if (!answer) return;
      conversation.push(`Clarification: ${answer}`);
      continue;
    }
    if (parsed["action"] !== "proposal" || !Array.isArray(parsed["updatedQuests"])) {
      await message.reply(qt(message, "❌ Invalid AI response. Your quests were not changed.", "❌ Réponse IA invalide. Tes quêtes n’ont pas changé."));
      return;
    }

    const edits: QuestEditDraft[] = [];
    const seenIds = new Set<number>();
    for (const value of parsed["updatedQuests"]) {
      if (!value || typeof value !== "object") continue;
      const updated = value as Record<string, unknown>;
      const id = updated["id"];
      if (typeof id !== "number" || !Number.isSafeInteger(id) || seenIds.has(id)) continue;
      seenIds.add(id);
      const original = active.find(quest => quest.id === id);
      if (!original) continue;
      const normalized = normalizeGeneratedQuest({
        title: typeof updated["title"] === "string" ? updated["title"] : original.title,
        description: typeof updated["description"] === "string" ? updated["description"] : original.description,
        difficulty: ["easy", "medium", "hard"].includes(String(updated["difficulty"]))
          ? updated["difficulty"]
          : original.difficulty,
      }, original.id, original.description, generationLanguage);
      let difficulty = allowDifficultyChanges ? normalized.difficulty : original.difficulty;
      let points = QUEST_POINTS[difficulty];
      if (points < original.points) {
        difficulty = original.difficulty;
        points = original.points;
      }
      const after = {
        title: normalized.title,
        description: normalized.description.slice(0, 240),
        difficulty,
        points,
      };
      if (after.title === original.title && after.description === original.description &&
        after.difficulty === original.difficulty && after.points === original.points) continue;
      edits.push({
        id: original.id,
        before: {
          title: original.title,
          description: original.description,
          difficulty: original.difficulty,
          points: original.points,
        },
        after,
      });
    }
    if (edits.length === 0) {
      await message.reply(qt(message, "No usable edit was proposed, so your quests stay unchanged. Include the quest number or title and the change you want.", "Aucune modification exploitable n’a été proposée. Tes quêtes restent inchangées. Précise le numéro ou le titre et le changement souhaité."));
      return;
    }
    await presentQuestProposal(message, { kind: "edit", edits, language: generationLanguage });
    return;
  }

  await message.reply(qt(message, "⏰ One detail is still missing. Your quests remain unchanged.", "⏰ Il manque encore une précision. Tes quêtes restent inchangées."));
}

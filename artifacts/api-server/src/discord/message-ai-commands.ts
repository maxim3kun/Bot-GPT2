import type { Client, Message } from "discord.js";
import type OpenAI from "openai";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { activeBattles, runAiBattle, stoppedBattles } from "./ai-battle.js";
import {
  buildGeminiDirectConsentPrompt,
  geminiDirectDecision,
  getGeminiDirectConsent,
  getGeminiRoutingConsent,
  resetGeminiDirectConsent,
  requireConsent,
  resetConsent,
  resetGeminiRoutingConsent,
  setGeminiDirectConsent,
  setGeminiRoutingConsent,
} from "./ai-consent.js";
import { answerDirectlyWithGemini } from "./ai-gemini-multi-intent.js";
import { formatSearchSources } from "../lib/web-search.js";
import { handleAiMemoryCommand, showRandomMemory } from "./ai-memory.js";
import { handleAiPersonaCommand } from "./ai-personas.js";
import { handleOneTimeApologyCommand } from "./one-time-apology.js";
import { handleAiCustomCommand } from "./custom-commands.js";
import { isSendable } from "./message-utils.js";
import { getUserLangOverride, USER_LANG_NAMES } from "./user-lang-store.js";
import type { Language } from "./responses.js";
import { moduleFallbackMessage } from "./module-fallback.js";
import { reportModuleFailure } from "./module-technician.js";
import { parseGeminiCommandInput, resolvePersonalCommandLanguage, splitDiscordMessage } from "./message-ai-command-routing.js";
import { resolveAiResponseLanguage } from "./ai-language-guard.js";
import { isBotOwner } from "./owner.js";
import { measureAiRequestStage } from "./ai-request-tracing.js";

export { isMessageAiCommand } from "./message-ai-command-routing.js";

type AnswerAiQuestion = (
  message: Message,
  text: string,
  language: Language,
  prefix: string,
) => Promise<void>;

interface MessageAiCommandContext {
  message: Message;
  command: string | undefined;
  args: string[];
  responseLang: Language;
  guildPrefix: string;
  openai: OpenAI | null;
  client: Client;
  client2: Client | null;
  answerAiQuestion: AnswerAiQuestion;
}

export async function handleMessageAiCommand(context: MessageAiCommandContext): Promise<boolean> {
  const {
    message,
    command,
    args,
    responseLang,
    guildPrefix,
    openai,
    client,
    client2,
    answerAiQuestion,
  } = context;

  switch (command) {
    case "conspiracy": {
      if (!openai) {
        await message.reply("❌ AI features are not configured. Ask a moderator to set it up — use `!mode d'emploi` for instructions.");
        return true;
      }
      if (!await requireConsent(message)) return true;
      try {
        const topic = args.join(" ").trim();
        if (message.channel.isSendable()) void message.channel.sendTyping().catch(() => null);
        const prompt = topic
          ? `Generate a short, absurd and funny conspiracy theory about: "${topic}". Under 200 words. Be creative, dramatic, ridiculous. Start directly with the theory.`
          : "Generate a short, absurd and funny random conspiracy theory. Under 200 words. Be creative, dramatic, ridiculous. Start directly with the theory.";
        const response = await openai.chat.completions.create({
          model: "openai/gpt-oss-20b",
          max_completion_tokens: 300,
          messages: [
            { role: "system", content: `You are a dramatic conspiracy theory generator. Always write in ${USER_LANG_NAMES[responseLang]}, regardless of the language of the input. Be creative, funny, absurd — never harmful.` },
            { role: "user", content: prompt },
          ],
        });
        incrementGroqCalls();
        const theory = response.choices[0]?.message?.content ?? "The truth is too dangerous to reveal... 🤫";
        await message.reply(`🕵️ **CONSPIRACY UNLOCKED** 🕵️\n\n${theory}`);
      } catch (err) {
        await reportModuleFailure(message, "ai", err, "groq");
        await message.reply(moduleFallbackMessage("ai", responseLang));
      }
      return true;
    }

    case "gemini":
    case "ai": {
      const memoryHandled = command === "ai" ? await handleAiMemoryCommand(message, args, responseLang) : false;
      if (memoryHandled) return true;
      if (command === "ai" && await handleAiCustomCommand(message, args)) return true;
      const subcommand = command === "gemini" ? "gemini" : args.shift()?.toLowerCase();

      if (subcommand === "apologize" || subcommand === "excuse") {
        await handleOneTimeApologyCommand(message);
        return true;
      }

      if (subcommand === "stop") {
        if (!activeBattles.has(message.channelId)) {
          await message.reply("🤷 No battle running in this channel.");
        } else {
          stoppedBattles.add(message.channelId);
          await message.reply("🛑 Stopping the battle after the current message...");
        }
        return true;
      }

      if (subcommand === "reset") {
        await resetConsent(message.author.id);
        await message.reply(responseLang === "fr"
          ? "♻️ Tes choix IA, y compris Gemini, ont été réinitialisés. La prochaine commande IA te redemandera ton accord."
          : "♻️ Your AI choices, including Gemini, have been reset. The next AI command will ask for consent again.");
        return true;
      }

      if (subcommand === "gemini") {
        const geminiLanguage = resolvePersonalCommandLanguage(
          getUserLangOverride(message.author.id),
          responseLang,
        );
        const input = parseGeminiCommandInput(args);
        if (input.type === "question") {
          if (!isBotOwner(message.author.id)) {
            await message.reply(geminiLanguage === "fr"
              ? "❌ La question directe à Gemini est réservée au propriétaire du bot."
              : "❌ Direct Gemini questions are reserved for the bot owner.");
            return true;
          }

          const aiResponseLanguage = resolveAiResponseLanguage(
            input.text,
            getUserLangOverride(message.author.id),
            geminiLanguage,
          );
          if (!await requireConsent(message, aiResponseLanguage)) return true;

          const directDecision = geminiDirectDecision(await getGeminiDirectConsent(message.author.id));
          if (directDecision === "blocked") {
            await message.reply(aiResponseLanguage === "fr"
              ? `🚫 Gemini est désactivé. Utilise \`${guildPrefix}gemini on\` si tu veux l’autoriser.`
              : `🚫 Gemini is disabled. Use \`${guildPrefix}gemini on\` if you want to allow it.`);
            return true;
          }
          if (directDecision === "ask") {
            await message.reply(buildGeminiDirectConsentPrompt(
              message.author.id,
              aiResponseLanguage,
            ));
            return true;
          }

          const result = await measureAiRequestStage(
            "provider",
            () => answerDirectlyWithGemini(input.text, {
              authorName: message.author.globalName ?? message.author.username,
              createdAt: message.createdAt,
            }),
            (answer) => answer.ok ? undefined : { name: "ProviderUnavailable", status: 503 },
          );
          if (!result.ok) {
            const failure = result.reason === "not_configured"
              ? aiResponseLanguage === "fr"
                ? "❌ Gemini n’est pas configuré. Aucune réponse n’a été générée."
                : "❌ Gemini is not configured. No answer was generated."
              : aiResponseLanguage === "fr"
                ? "❌ Gemini n’a pas pu répondre. Aucune autre IA n’a été utilisée."
                : "❌ Gemini could not answer. No other AI provider was used.";
            await message.reply(failure);
            return true;
          }
          const formattedAnswer = `💎 **Gemini**\n${result.answer}`;
          for (const chunk of splitDiscordMessage(formattedAnswer)) {
            await message.reply({ content: chunk, allowedMentions: { parse: [] } });
          }
          if (result.searched) {
            const researchFollowUp = result.sources.length
              ? formatSearchSources(result.sources, aiResponseLanguage)
              : aiResponseLanguage === "fr"
                ? "🔎 **Recherche web** : aucune source exploitable n’a été récupérée."
                : "🔎 **Web search**: no usable source was retrieved.";
            for (const chunk of splitDiscordMessage(researchFollowUp)) {
              await message.reply({ content: chunk, allowedMentions: { parse: [] } });
            }
          }
          return true;
        }

        if (input.value === "on") {
          const routingSaved = await setGeminiRoutingConsent(message.author.id, "accepted");
          const directSaved = await setGeminiDirectConsent(message.author.id, "accepted");
          const saved = routingSaved && directSaved;
          await message.reply(geminiLanguage === "fr"
            ? `✅ Gemini est autorisé pour les questions directes \`${guildPrefix}gemini <question>\` et pour séparer les demandes mélangées difficiles.${saved ? "" : " Ce choix est actif pour cette session, mais n’a pas pu être enregistré."}`
            : `✅ Gemini is allowed for direct \`${guildPrefix}gemini <question>\` questions and to split difficult mixed requests.${saved ? "" : " This choice is active for this session but could not be saved."}`);
        } else if (input.value === "off") {
          const routingSaved = await setGeminiRoutingConsent(message.author.id, "declined");
          const directSaved = await setGeminiDirectConsent(message.author.id, "declined");
          const saved = routingSaved && directSaved;
          await message.reply(geminiLanguage === "fr"
            ? `✅ Gemini est désactivé pour ton compte. Il ne sera pas utilisé pour les questions directes ni le routage mélangé.${saved ? "" : " Ce choix est actif pour cette session, mais n’a pas pu être enregistré."}`
            : `✅ Gemini is disabled for your account. It won't be used for direct questions or mixed-request routing.${saved ? "" : " This choice is active for this session but could not be saved."}`);
        } else if (input.value === "reset") {
          const routingSaved = await resetGeminiRoutingConsent(message.author.id);
          const directSaved = await resetGeminiDirectConsent(message.author.id);
          const saved = routingSaved && directSaved;
          await message.reply(geminiLanguage === "fr"
            ? `♻️ Ton choix Gemini est réinitialisé. Le bot te redemandera ton accord avant une question directe ou un routage mélangé.${saved ? "" : " La réinitialisation n’a pas pu être enregistrée."}`
            : `♻️ Your Gemini choice is reset. The bot will ask again before a direct question or mixed-request routing.${saved ? "" : " The reset could not be saved."}`);
        } else {
          const [routingStatus, directStatus] = await Promise.all([
            getGeminiRoutingConsent(message.author.id),
            getGeminiDirectConsent(message.author.id),
          ]);
          const statusText = (status: "accepted" | "declined" | "unknown") => status === "accepted"
            ? geminiLanguage === "fr" ? "Gemini est autorisé." : "Gemini is allowed."
            : status === "declined"
              ? geminiLanguage === "fr" ? "Gemini est refusé." : "Gemini is declined."
              : geminiLanguage === "fr" ? "Aucun choix enregistré." : "No choice is saved.";
          const description = geminiLanguage === "fr"
            ? `Questions directes : ${statusText(directStatus)} Routage mélangé : ${statusText(routingStatus)}`
            : `Direct questions: ${statusText(directStatus)} Mixed-request routing: ${statusText(routingStatus)}`;
          await message.reply(geminiLanguage === "fr"
            ? `${description} Utilise \`${guildPrefix}gemini on\`, \`${guildPrefix}gemini off\` ou \`${guildPrefix}gemini reset\`.`
            : `${description} Use \`${guildPrefix}gemini on\`, \`${guildPrefix}gemini off\` or \`${guildPrefix}gemini reset\`.`);
        }
        return true;
      }

      if (subcommand === "enable" || subcommand === "consent") {
        if (await requireConsent(message, responseLang)) {
          await message.reply(responseLang === "fr"
            ? "✅ Les fonctions IA sont activées pour ton compte."
            : "✅ AI features are enabled for your account.");
        }
        return true;
      }

      if (subcommand !== "battle") return true;
      if (!openai) {
        await message.reply("❌ AI features are not configured. Ask a moderator to set it up — use `!mode d'emploi` for instructions.");
        return true;
      }
      if (!await requireConsent(message)) return true;
      if (!client2) {
        await message.reply("❌ The second bot is not configured. Ask a moderator to set it up — use `!mode d'emploi` for instructions.");
        return true;
      }
      if (!isSendable(message.channel)) return true;

      const topic = args.join(" ").trim() || "Is pineapple on pizza acceptable?";
      if (activeBattles.has(message.channelId)) {
        await message.reply("⚔️ A battle is already running! Type `!ai stop` to end it.");
        return true;
      }

      activeBattles.add(message.channelId);
      const bot1Name = client.user?.username ?? "Defender";
      runAiBattle(topic, message.channel, openai, bot1Name, client2)
        .catch(async (err) => {
          await reportModuleFailure(message, "ai", err, "groq");
          await message.reply(moduleFallbackMessage("ai", responseLang)).catch(() => null);
        })
        .finally(() => {
          activeBattles.delete(message.channelId);
          stoppedBattles.delete(message.channelId);
        });
      return true;
    }

    case "souvenir":
    case "memory":
      await showRandomMemory(message, responseLang);
      return true;

    case "persona":
      await handleAiPersonaCommand(message, args, openai, responseLang);
      return true;

    case "ask":
    case "ia":
      await answerAiQuestion(message, args.join(" "), responseLang, guildPrefix);
      return true;

    default:
      return false;
  }
}

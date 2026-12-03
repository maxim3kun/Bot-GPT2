import type { Client, Message } from "discord.js";
import type OpenAI from "openai";
import { incrementGroqCalls } from "../lib/bot-stats.js";
import { activeBattles, runAiBattle, stoppedBattles } from "./ai-battle.js";
import {
  getGeminiRoutingConsent,
  requireConsent,
  resetConsent,
  resetGeminiRoutingConsent,
  setGeminiRoutingConsent,
} from "./ai-consent.js";
import { handleAiMemoryCommand } from "./ai-memory.js";
import { handleAiPersonaCommand } from "./ai-personas.js";
import { handleOneTimeApologyCommand } from "./one-time-apology.js";
import { handleAiCustomCommand } from "./custom-commands.js";
import { isSendable } from "./message-utils.js";
import { getUserLangOverride, USER_LANG_NAMES } from "./user-lang-store.js";
import type { Language } from "./responses.js";
import { moduleFallbackMessage } from "./module-fallback.js";
import { reportModuleFailure } from "./module-technician.js";
import { resolvePersonalCommandLanguage } from "./message-ai-command-routing.js";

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
        if (message.channel.isSendable()) await message.channel.sendTyping();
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
      const memoryHandled = command === "ai" ? await handleAiMemoryCommand(message, args) : false;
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
        const choice = args.shift()?.toLowerCase();
        if (choice === "on" || choice === "yes") {
          const saved = await setGeminiRoutingConsent(message.author.id, "accepted");
          await message.reply(geminiLanguage === "fr"
            ? `✅ Gemini est autorisé uniquement pour séparer les demandes mélangées difficiles. Groq reste chargé de la réponse.${saved ? "" : " Ce choix est actif pour cette session, mais n’a pas pu être enregistré."}`
            : `✅ Gemini is allowed only to split difficult mixed requests. Groq still writes the answer.${saved ? "" : " This choice is active for this session but could not be saved."}`);
        } else if (choice === "off" || choice === "no") {
          const saved = await setGeminiRoutingConsent(message.author.id, "declined");
          await message.reply(geminiLanguage === "fr"
            ? `✅ Gemini est désactivé pour ton compte. Le bot gardera le découpage local et Groq.${saved ? "" : " Ce choix est actif pour cette session, mais n’a pas pu être enregistré."}`
            : `✅ Gemini is disabled for your account. The bot will use local routing and Groq.${saved ? "" : " This choice is active for this session but could not be saved."}`);
        } else if (choice === "reset") {
          const saved = await resetGeminiRoutingConsent(message.author.id);
          await message.reply(geminiLanguage === "fr"
            ? `♻️ Ton choix Gemini est réinitialisé. Le bot te le proposera lors d’une prochaine demande mélangée difficile.${saved ? "" : " La réinitialisation n’a pas pu être enregistrée."}`
            : `♻️ Your Gemini choice is reset. The bot will ask again on a future difficult mixed request.${saved ? "" : " The reset could not be saved."}`);
        } else {
          const status = await getGeminiRoutingConsent(message.author.id);
          const description = status === "accepted"
            ? geminiLanguage === "fr" ? "Gemini est autorisé." : "Gemini is allowed."
            : status === "declined"
              ? geminiLanguage === "fr" ? "Gemini est refusé; Groq reste utilisé." : "Gemini is declined; Groq remains in use."
              : geminiLanguage === "fr" ? "Aucun choix n’a encore été enregistré; Groq est utilisé par défaut." : "No choice is saved yet; Groq is used by default.";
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

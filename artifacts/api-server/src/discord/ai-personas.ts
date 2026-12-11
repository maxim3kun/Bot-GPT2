import {
  type Message,
} from "discord.js";
import {
  type OpenAI,
} from "openai";
import {
  isDbReady,
} from "../lib/db.js";
import {
  reportModuleFailure,
} from "./module-technician.js";
import {
  sendPersonaHelp,
} from "./persona-help.js";
import {
  selectVoice,
  personaVoiceSelection,
} from "./voice-settings.js";
import {
  isVoiceId,
} from "./piper-tts.js";
import {
  type UserLang,
} from "./user-lang-store.js";
import {
  parsePersonaLearnArguments,
} from "./ai-persona-memory-policy.js";
import {
  findOwnedPersona,
  localized,
  persistPersonaSession,
  safeReply,
  splitSelectorAndMode,
} from "./ai-persona-core.js";
import {
  changeVisibility,
  createPersona,
  deletePersona,
  editPersona,
  listPersonas,
  manageCreatorProfile,
  manageMaximePersona,
  showPersona,
} from "./ai-persona-management.js";
import {
  handlePersonaAvatarCommand,
} from "./ai-persona-avatar.js";
import {
  usePersona,
} from "./ai-persona-respond.js";
import {
  learnPersona,
  recallOldestPersonaMessage,
} from "./ai-persona-memory.js";
import {
  activatePersona,
} from "./ai-persona-natural.js";
import {
  adoptPersona, publishPersona, reportSharedPersona, showPersonaGallery, showPersonaOfTheDay, showPersonaTop,
  takedownSharedPersona, unpublishPersona,
} from "./ai-persona-shared.js";

export { getPersonaRequestScope } from "./ai-persona-core.js";
export { maybeAskMainAssistantCreatorPrivately } from "./ai-persona-private-questions.js";
export { handleAiPersonaNaturalMessage } from "./ai-persona-natural.js";

export async function handleAiPersonaCommand(
  message: Message,
  args: string[],
  openai: OpenAI | null,
  language: UserLang,
): Promise<boolean> {
  const action = args.shift()?.toLowerCase();
  if (!action || action === "help" || action === "aide") {
    await sendPersonaHelp(message, language);
    return true;
  }
  if (!isDbReady()) {
    await safeReply(message, localized(
      language,
      "Le stockage des personas nécessite MongoDB et ENCRYPTION_KEY. Rien n’a été enregistré.",
      "Persona storage requires MongoDB and ENCRYPTION_KEY. Nothing was saved.",
    ));
    return true;
  }

  try {
    switch (action) {
      case "bully":
        await activatePersona(message, "Bully", language);
        return true;
      case "maxime":
        await manageMaximePersona(message, args[0], language);
        return true;
      case "create":
      case "generate":
        await createPersona(message, args, openai, language);
        return true;
      case "edit":
      case "modifier":
        await editPersona(message, args, openai, language);
        return true;
      case "publish":
      case "publier":
        await publishPersona(message, args.join(" "), language);
        return true;
      case "unpublish":
      case "depublier":
      case "dépublier":
        await unpublishPersona(message, args.join(" "), language);
        return true;
      case "gallery":
      case "galerie":
        await showPersonaGallery(message, language);
        return true;
      case "top":
      case "classement":
        await showPersonaTop(message, language);
        return true;
      case "today":
      case "jour":
      case "du-jour":
        await showPersonaOfTheDay(message, language);
        return true;
      case "adopt":
      case "adopter":
        await adoptPersona(message, args.join(" "), language);
        return true;
      case "report":
      case "signaler":
        await reportSharedPersona(message, args, language);
        return true;
      case "takedown":
      case "retirer":
        await takedownSharedPersona(message, args.join(" "), language);
        return true;
      case "list":
        await listPersonas(message, language);
        return true;
      case "show":
        await showPersona(message, args[0] ?? "", language);
        return true;
      case "privacy":
      case "visibility":
        await changeVisibility(message, args[0] ?? "", args[1], language);
        return true;
      case "profile":
      case "fiche":
        await manageCreatorProfile(message, args, language);
        return true;
      case "avatar":
        await handlePersonaAvatarCommand(message, args, language);
        return true;
      case "voice":
      case "voix": {
        const last = args.at(-1)?.toLowerCase();
        const requested = args.length > 1 && (isVoiceId(last) || last === "default" || last === "list") ? args.pop()?.toLowerCase() : undefined;
        const persona = await findOwnedPersona(message, args.join(" "));
        if (!persona) {
          await safeReply(message, localized(language, "Persona introuvable ou tu n’en es pas le créateur. Utilise `!persona voice <nom> [siwis|gilles|default]`.", "Persona not found or you are not its creator. Use `!persona voice <name> [siwis|gilles|default]`."));
          return true;
        }
        await selectVoice(message, personaVoiceSelection(message, persona), requested);
        return true;
      }
      case "use":
      case "talk":
        await usePersona(message, args, openai, language);
        return true;
      case "recall": {
        const recallArgs = splitSelectorAndMode(args, ["confirm", "confirmer"]);
        await recallOldestPersonaMessage(
          message,
          recallArgs.selector,
          recallArgs.mode === "confirm" || recallArgs.mode === "confirmer",
          language,
        );
        return true;
      }
      case "start":
      case "activate":
        await activatePersona(message, args.join(" "), language);
        return true;
      case "stop":
      case "deactivate": {
        await persistPersonaSession({
          userId: message.author.id,
          guildId: message.guildId,
          activePersonaId: null,
        });
        await safeReply(message, localized(
          language,
          "✅ Persona arrêté. MaximeGPT reprend.",
          "✅ Persona stopped. MaximeGPT is back.",
        ));
        return true;
      }
      case "learn": {
        const learnArgs = parsePersonaLearnArguments(args);
        await learnPersona(message, learnArgs.selector, learnArgs.mode, openai, language);
        return true;
      }
      case "delete":
        await deletePersona(message, args[0] ?? "", args[1], language);
        return true;
      default:
        await usePersona(message, [action, ...args], openai, language);
        return true;
    }
  } catch (error) {
    const dependency = ["create", "generate", "edit", "modifier", "use", "talk", "learn"].includes(action)
      && process.env["GROQ_API_KEY"]
      ? "groq"
      : undefined;
    await reportModuleFailure(message, "ai", error, dependency);
    await safeReply(message, localized(
      language,
      "Une erreur a empêché cette opération. Aucune nouvelle donnée n’a été enregistrée.",
      "An error prevented this operation. No new data was saved.",
    ));
    return true;
  }
}

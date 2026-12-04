import { PermissionFlagsBits, type Message } from "discord.js";
import { getLang, setLang } from "./lang-store.js";
import { botText, languageStoreErrorText } from "./bot-i18n.js";
import { isValidUserLang, USER_LANG_LABELS, USER_LANGUAGES } from "./user-lang-store.js";
import type { UserLang } from "./user-lang-store.js";

export async function handleSetLanguageCommand(
  message: Message,
  args: string[],
  prefix: string,
  responseLang: UserLang,
): Promise<void> {
  if (args[0]?.toLowerCase() !== "lang" && args[0]?.toLowerCase() !== "language") {
    await message.reply(`❓ Utilise \`${prefix}set lang <code>\` pour changer la langue par défaut du serveur.`);
    return;
  }

  const guildId = message.guildId;
  if (!guildId) {
    await message.reply(botText(responseLang, "serverOnly"));
    return;
  }

  const current = getLang(guildId);
  const choice = args[1]?.toLowerCase();
  if (!choice || choice === "status" || choice === "statut") {
    await message.reply(
      `${botText(responseLang, "serverLanguageCurrent", USER_LANG_LABELS[current])}\n` +
      `${botText(responseLang, "serverLanguageOptions")}\n` +
      USER_LANGUAGES.map((lang) => `\`${prefix}set lang ${lang}\` — ${USER_LANG_LABELS[lang]}`).join("\n"),
    );
    return;
  }

  const canManageServer = message.member?.permissions.has(PermissionFlagsBits.Administrator)
    || message.member?.permissions.has(PermissionFlagsBits.ManageGuild);
  if (!canManageServer) {
    await message.reply(botText(responseLang, "serverLanguageAdminOnly"));
    return;
  }

  if (!isValidUserLang(choice)) {
    const invalid = botText(responseLang, "serverLanguageInvalid", prefix)
      .replace(`${prefix}server language`, `${prefix}set lang`);
    await message.reply(invalid);
    return;
  }

  if (choice === current) {
    await message.reply(botText(responseLang, "serverLanguageAlready", USER_LANG_LABELS[choice]));
    return;
  }

  const saved = await setLang(guildId, choice);
  await message.reply(saved
    ? botText(responseLang, "serverLanguageChanged", USER_LANG_LABELS[choice])
    : languageStoreErrorText(responseLang, "server-save"));
}

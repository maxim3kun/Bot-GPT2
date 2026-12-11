import { EmbedBuilder, PermissionFlagsBits, type Message } from "discord.js";
import { getLegifranceOAuthRefreshToken, saveLegifranceOAuthRefreshToken } from "../lib/db.js";
import { createLegifranceAuthorization, LegifranceOAuthError } from "./civic-oauth.js";
import {
  CivicSourceError,
  getLegifranceArticle,
  searchLegifrance,
  type CivicLanguage,
} from "./civic-data.js";
import {
  cleanExternalText,
  cleanLegalText,
  dateText,
  retrievedText,
  sendTyping,
} from "./civic-command-format.js";
import { PISTE_SETUP_TEXT, TEXT } from "./civic-command-text.js";

function parseArticleRequest(raw: string): { articleNumber: string; codeName: string } | undefined {
  const match = raw.match(/^(?:(.+?)\s+)?(?:article\s*)?([a-z]?\d+(?:-\d+)*[a-z]?)$/i);
  if (!match) return undefined;
  const prefix = match[1]?.trim() ?? "";
  return {
    codeName: prefix || "Code civil",
    articleNumber: match[2]!,
  };
}

async function getLegifranceCredentials(): Promise<{
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  persistRefreshToken: (token: string) => Promise<void>;
} | undefined> {
  const clientId = process.env.LEGIFRANCE_CLIENT_ID?.trim();
  const clientSecret = process.env.LEGIFRANCE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return undefined;
  const refreshToken = await getLegifranceOAuthRefreshToken() || process.env.LEGIFRANCE_REFRESH_TOKEN?.trim();
  return refreshToken
    ? { clientId, clientSecret, refreshToken, persistRefreshToken: saveLegifranceOAuthRefreshToken }
    : undefined;
}

export async function handleLegifranceSetup(message: Message, language: CivicLanguage): Promise<void> {
  const copy = PISTE_SETUP_TEXT[language];
  if (!message.guild || !message.member?.permissions.has(PermissionFlagsBits.Administrator)) {
    await message.reply(copy.adminOnly);
    return;
  }
  const clientId = process.env.LEGIFRANCE_CLIENT_ID?.trim();
  const clientSecret = process.env.LEGIFRANCE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    await message.reply(copy.unavailable);
    return;
  }
  try {
    const authorization = createLegifranceAuthorization(message.author.id, clientId);
    const instructions = copy.instructions
      .replace("{redirectUri}", authorization.redirectUri)
      .replace("{authorizationUrl}", `<${authorization.authorizationUrl}>`);
    await message.author.send(instructions);
    await message.reply(copy.sent);
  } catch (error) {
    if (!(error instanceof LegifranceOAuthError)) throw error;
    await message.reply(copy.unavailable);
  }
}

export async function handleLaw(message: Message, args: string[], language: CivicLanguage): Promise<void> {
  const copy = TEXT[language];
  const query = args.join(" ").trim();
  if (!query) {
    await message.reply(copy.legalUsage);
    return;
  }
  let credentials: Awaited<ReturnType<typeof getLegifranceCredentials>>;
  try {
    credentials = await getLegifranceCredentials();
  } catch {
    await message.reply(copy.legalUnavailable);
    return;
  }
  if (!credentials) {
    await message.reply(copy.legalNeedsCredentials);
    return;
  }
  await sendTyping(message);
  try {
    const searchMode = /^(?:search|recherche)\s+/i.test(query);
    if (!searchMode) {
      const parsed = parseArticleRequest(query);
      if (parsed) {
        const article = await getLegifranceArticle(parsed.articleNumber, parsed.codeName, credentials);
        const version = article.versionStart
          ? `${copy.version} ${dateText(article.versionStart, language)}${article.versionEnd ? ` – ${dateText(article.versionEnd, language)}` : ""}`
          : `${copy.version} · ${retrievedText(Date.now(), language)}`;
        const embed = new EmbedBuilder()
          .setColor(0x375ba9)
          .setTitle(`${cleanExternalText(article.codeTitle, 120)} · Article ${cleanExternalText(article.articleNumber, 32)}`)
          .setURL(article.officialUrl)
          .setDescription(cleanLegalText(article.text))
          .addFields({ name: copy.state, value: cleanExternalText(article.state, 100) })
          .setFooter({ text: `${version} · ${copy.legalDisclaimer} · ${copy.source}` });
        await message.reply({ embeds: [embed], allowedMentions: { parse: [] } });
        return;
      }
    }

    const searchTerm = searchMode ? query.replace(/^(?:search|recherche)\s+/i, "").trim() : query;
    if (!searchTerm) {
      await message.reply(copy.legalUsage);
      return;
    }
    const results = await searchLegifrance(searchTerm.slice(0, 160), credentials);
    if (!results.length) {
      await message.reply(copy.legalNoResults);
      return;
    }
    const embed = new EmbedBuilder()
      .setColor(0x375ba9)
      .setTitle("Légifrance")
      .setDescription(copy.legalDisclaimer);
    for (const result of results) {
      const details = [
        result.state ? `${copy.state}: ${cleanExternalText(result.state, 80)}` : "",
        result.date ? `${copy.version}: ${dateText(result.date, language)}` : "",
        result.excerpt ? cleanExternalText(result.excerpt, 700) : "",
        result.officialUrl ? `[${copy.source}](${result.officialUrl})` : "",
      ].filter(Boolean).join("\n");
      embed.addFields({ name: cleanExternalText(result.title, 200), value: (details || copy.legalNoResults).slice(0, 1_024) });
    }
    await message.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    await message.reply(error instanceof CivicSourceError && error.reason === "unsupported"
      ? copy.legalNoResults
      : copy.legalUnavailable);
  }
}

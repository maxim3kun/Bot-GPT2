import { AttachmentBuilder, ChannelType, type Message } from "discord.js";
import type { botText } from "./bot-i18n.js";
import {
  buildUserProvidedChart, buildUserProvidedLinkChart, researchChartAvailableMeasureQuestion, researchChartNotice,
} from "./research-charts.js";
import { chartUrlsInText, fetchUserChartUrlEvidence } from "./chart-url-import.js";
import { createResearchChartInputPrompt, isUserProvidedChartRequest } from "./research-chart-input.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";
import { registerChart } from "./ai-chart-context.js";
import { createResearchChartMeasureRows } from "./ai-research-sources.js";

// ── AI question answerer: user-provided research charts ─────────────────────
// Stateless handler for explicit chart requests built from a user link, user
// rows or the private input form. Moved verbatim out of
// createAiQuestionAnswerer; it captured no factory state.

export const handleCustomResearchChart = async (
  message: Message,
  prompt: string,
  language: Parameters<typeof botText>[0],
): Promise<boolean> => {
  if (!isExplicitResearchChartRequest(prompt)) return false;
  if (isUnlicensedMarketDataRequest(prompt)) {
    await message.reply(researchChartNotice(language, "market-data-unlicensed"));
    return true;
  }

  const urls = chartUrlsInText(prompt);
  if (urls.length > 1) {
    await message.reply(language === "fr"
      ? "Envoie un seul lien HTTPS avec ta demande pour que je sache quel tableau lire."
      : "Send one HTTPS link with your request so I know which table to read.");
    return true;
  }
  if (urls.length === 1) {
    const evidence = await fetchUserChartUrlEvidence(prompt, urls[0]!);
    if (evidence.status !== "ready") {
      const text = evidence.status === "blocked"
        ? language === "fr"
          ? "Je peux lire uniquement un lien HTTPS public, sans connexion, jeton d’accès ni redirection vers une adresse privée."
          : "I can only read a public HTTPS link, without sign-in tokens or redirects to a private address."
        : evidence.status === "no-table"
          ? language === "fr"
            ? "Je n’ai pas trouvé de tableau numérique lisible sur ce lien. Essaie une page qui affiche le tableau directement."
            : "I couldn't find a readable numeric table at that link. Try a page that displays the table directly."
          : language === "fr"
            ? "Je n’ai pas pu lire ce lien cette fois. Vérifie qu’il est public et réessaie."
            : "I couldn't read that link this time. Check that it is public and try again.";
      await message.reply(text);
      return true;
    }
    const chart = await buildUserProvidedLinkChart(
      evidence.chartPrompt,
      evidence.source,
      language,
      new Date(),
      message.author.id,
      prompt,
    );
    const safeSourceUrl = new URL(evidence.source.url);
    safeSourceUrl.search = "";
    safeSourceUrl.hash = "";
    const sourceReference = safeSourceUrl.toString().length <= 1_200
      ? safeSourceUrl.toString()
      : safeSourceUrl.origin;
    if (chart.status === "ready") {
      const chartMessage = await message.reply({
        content: language === "fr"
          ? `Voilà le graphique. Les valeurs sont reprises du tableau du lien fourni, sans vérification indépendante.\nSource : ${sourceReference}`
          : `Here's the chart. Values are copied from your link and have not been independently verified.\nSource: ${sourceReference}`,
        files: [new AttachmentBuilder(chart.buffer, { name: chart.fileName, description: chart.altText })],
        allowedMentions: { parse: [] },
      });
      registerChart([chartMessage.id], chart.dataContext, message.channelId, message.author.id);
    } else if (chart.status === "needs-measure") {
      await message.reply({
        content: `${researchChartAvailableMeasureQuestion(language)}\n\n${language === "fr" ? "Les valeurs viennent du lien fourni et ne sont pas vérifiées indépendamment." : "Values come from your link and are not independently verified."}\nSource: ${sourceReference}`,
        components: createResearchChartMeasureRows(chart.selectionId, chart.measures, language),
        allowedMentions: { parse: [] },
      });
    } else {
      await message.reply(language === "fr"
        ? chart.status === "render-failed"
          ? researchChartNotice(language, "render-failed")
          : "Je n’ai pas pu repérer une série de périodes et de nombres suffisamment claire dans le tableau."
        : chart.status === "render-failed"
          ? researchChartNotice(language, "render-failed")
          : "I couldn't identify a clear series of periods and numbers in that table.");
    }
    return true;
  }

  const rows = prompt.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^.{1,64}?\s*[:|,]\s*[+-]?\d[\d\s,.'’]*$/.test(line));
  if (rows.length >= 2) {
    const title = prompt
      .replace(/<@!?\d+>/g, "")
      .replace(/\b(?:fais(?:-moi)?|cr[eé]e(?:-moi)?|montre(?:-moi)?|affiche(?:-moi)?|make|create|show)\b/gi, "")
      .replace(/\b(?:un|une|le|la|les|des|du|de|sur|graphique|graphe|courbe|diagramme|chart|graph|plot)\b/gi, "")
      .replace(/^\s*[:\- ]+/, "")
      .trim();
    const measure = /relation/i.test(title)
      ? language === "fr" ? "Nombre de relations" : "Number of relationships"
      : language === "fr" ? "Valeur" : "Value";
    const chart = await buildUserProvidedChart(title, measure, rows.join("\n"), language);
    if (chart.status === "ready") {
      const chartMessage = await message.reply({
        content: language === "fr"
          ? "Voilà le graphique d’après les valeurs que tu as fournies. Elles n’ont pas été vérifiées par une source externe."
          : "Here's the chart from the values you supplied. They have not been externally verified.",
        files: [new AttachmentBuilder(chart.buffer, { name: chart.fileName, description: chart.altText })],
        allowedMentions: { parse: [] },
      });
      registerChart([chartMessage.id], chart.dataContext, message.channelId, message.author.id);
    } else {
      await message.reply(language === "fr"
        ? "Je n’ai pas pu lire les lignes. Utilise le format `2022: 0`, une ligne par période, avec au moins deux lignes."
        : "I couldn't read those rows. Use `2022: 0`, one line per period, with at least two lines.");
    }
    return true;
  }

  if (!isUserProvidedChartRequest(prompt)) return false;

  const flow = createResearchChartInputPrompt(message.author.id, prompt, language);
  try {
    if (message.channel.type === ChannelType.DM) {
      await message.reply({ content: flow.content, components: flow.components, allowedMentions: { parse: [] } });
    } else {
      await message.author.send({ content: flow.content, components: flow.components, allowedMentions: { parse: [] } });
      await message.reply(language === "fr"
        ? "Je t’ai envoyé en message privé un formulaire pour saisir tes valeurs; le graphique y restera aussi."
        : "I sent you a private form for the values; the chart will stay there too.");
    }
  } catch {
    await message.reply(language === "fr"
      ? "Je ne peux pas t’envoyer le formulaire privé. Active les messages privés de ce serveur et renvoie ta demande."
      : "I couldn't send you the private form. Enable this server's direct messages and send your request again.");
  }
  return true;
};

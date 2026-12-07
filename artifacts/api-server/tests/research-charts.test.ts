import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import sharp from "sharp";
import { classifyAiMessage } from "../src/discord/ai-router.js";
import {
  buildVerifiedResearchChart, buildUserProvidedChart, buildUserProvidedLinkChart,
  cancelResearchChartMeasureSelection, parseUserChartPoints, researchChartAnswer, researchChartNotice,
  completeResearchChartMeasureSelection, researchChartMeasureCopy,
  researchLineAxisTickValues, researchLineLabelIndices,
} from "../src/discord/research-charts.js";
import { createResearchChartMeasureRows } from "../src/discord/ai-research-sources.js";
import { prepareEvidence } from "../src/discord/ai-research-policy.js";
import { extractHtmlDataTables, type WebSearchResult } from "../src/lib/web-search.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../src/lib/research-chart-intent.js";
import { fetchFrenchChartEvidence } from "../src/discord/ai-chart-research.js";
import {
  chartUrlsInText, fetchUserChartUrlEvidence, isAllowedChartImportUrl, isPublicChartIPv4,
} from "../src/discord/chart-url-import.js";
import {
  chartInputFallbackCopy, createResearchChartInputPrompt, chartInputPendingCount,
  isUserProvidedChartRequest, openResearchChartInputModal, submitResearchChartInput,
} from "../src/discord/research-chart-input.js";

const energyTableHtml = `
  <main>
    <p>Energy use in this report is compared across several countries using the same published unit.</p>
    <table>
      <caption>Energy use by country</caption>
      <thead><tr><th>Country</th><th>Annual use (TWh)</th></tr></thead>
      <tbody>
        <tr><td>France</td><td>420</td></tr>
        <tr><td>Norway</td><td>300</td></tr>
        <tr><td>Sweden</td><td>280</td></tr>
      </tbody>
    </table>
  </main>`;

function sourceFromTable(html = energyTableHtml): WebSearchResult {
  return {
    title: "Energy use by country",
    url: "https://data.example.org/energy",
    snippet: "Published energy figures by country.",
    content: "This page presents published energy use across several countries. The table below gives the figures used in the report.",
    qualityScore: 8,
    tables: extractHtmlDataTables(html),
  };
}

test("explicit chart requests are routed to verified web research", () => {
  assert.equal(isExplicitResearchChartRequest("Fais un graphique de la consommation d’énergie par pays"), true);
  assert.equal(isExplicitResearchChartRequest("Show me a chart of energy use by country"), true);
  assert.equal(isExplicitResearchChartRequest("Fais-moi un graphique de l’énergie"), true);
  assert.equal(isExplicitResearchChartRequest("Pas de graphique, réponds en texte"), false);
  assert.deepEqual(classifyAiMessage("Fais un graphique de la consommation d’énergie par pays"), {
    intent: "research",
    needsResearch: true,
    needsConfirmation: false,
  });
  assert.equal(classifyAiMessage("Donne-moi la bourse pour Samsung").needsResearch, false);
  assert.equal(classifyAiMessage("Quel est le cours de l’action Samsung ?").needsResearch, false);
  assert.equal(isUnlicensedMarketDataRequest("Fais un graphique du cours du Bitcoin"), true);
  assert.equal(isUnlicensedMarketDataRequest("Fais un graphique avec cette URL https://api.binance.com/api/v3/klines"), true);
  assert.equal(isUnlicensedMarketDataRequest("Fais un graphique sur la consommation énergétique de Bitcoin"), false);
});

test("HTML extraction retains only small, aligned source tables with headings", () => {
  const tables = extractHtmlDataTables(energyTableHtml);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0]!.headers, ["Country", "Annual use (TWh)"]);
  assert.deepEqual(tables[0]!.rows, [["France", "420"], ["Norway", "300"], ["Sweden", "280"]]);
  assert.equal(extractHtmlDataTables(energyTableHtml.replace("<th>Country</th>", "<td>Country</td>")).length, 0);
  assert.equal(extractHtmlDataTables(energyTableHtml.replace("<td>France</td>", '<td colspan="2">France</td>')).length, 0);
});

test("audited evidence keeps the complete table so charts can use exact source values", () => {
  const prepared = prepareEvidence([sourceFromTable()], Date.now(), "Show a chart of energy use by country");
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0]!.tables?.length, 1);
  assert.match(prepared[0]!.content!, /France \| 420/);
  assert.match(prepared[0]!.content!, /Sweden \| 280/);
});

test("chart images are generated only from a reviewed source table", async () => {
  const reviewed = prepareEvidence([sourceFromTable()], Date.now(), "Show a chart of energy use by country");
  const chart = await buildVerifiedResearchChart(
    "Show a chart of energy use by country",
    reviewed,
    "en",
    new Date("2026-12-07T12:00:00Z"),
  );
  assert.equal(chart.status, "ready");
  if (chart.status !== "ready") return;
  assert.equal(chart.fileName, "graphique-recherche-verifie.png");
  assert.equal(chart.chartType, "bars");
  assert.match(chart.altText, /France: 420/);
  const metadata = await sharp(chart.buffer).metadata();
  assert.equal(metadata.format, "png");
  assert.equal(metadata.width, 1_200);
  assert.ok((metadata.height ?? 0) >= 520);
  if (process.env["DUMP_RESEARCH_CHART"] === "1") {
    await writeFile("node_modules/.cache/research-chart-preview.png", chart.buffer);
  }

  const noReview = await buildVerifiedResearchChart("Show a chart of energy use by country", [], "en");
  assert.equal(noReview.status, "no-verified-table");
  const ordinaryQuestion = await buildVerifiedResearchChart("How much energy does France use?", reviewed, "en");
  assert.equal(ordinaryQuestion.status, "not-requested");
});

test("raw source tables still produce a chart when the separate prose audit cannot support its draft", async () => {
  const populationHtml = `
    <main>
      <p>Population en France par année selon les statistiques publiées.</p>
      <table>
        <caption>Population française par année</caption>
        <thead><tr><th>Année</th><th>Population (millions)</th></tr></thead>
        <tbody>
          <tr><td>1960</td><td>46,7</td></tr>
          <tr><td>1980</td><td>53,7</td></tr>
          <tr><td>2000</td><td>60,5</td></tr>
        </tbody>
      </table>
    </main>`;
  const source = sourceFromTable(populationHtml);
  source.title = "Population française par année";
  source.url = "https://www.insee.fr/fr/statistiques/population";
  const chart = await buildVerifiedResearchChart("Fais-moi un graphique sur la population française", [source], "fr");
  assert.equal(chart.status, "ready");
  if (chart.status === "ready") {
    assert.equal(chart.chartType, "line");
    assert.match(chart.altText, /1960: 46,7/);
  }
});

test("chart requests keep source-backed text but suppress unverified estimates without a table", () => {
  const generic = "Les éléments disponibles ne suffisent pas à vérifier ce point de façon fiable. Je préfère ne pas présenter une affirmation non étayée comme un fait.";
  const usefulAnswer = "La population française a augmenté au fil des dernières décennies.";
  const estimateAnswer = "La population se situe autour de 68 millions d’habitants.";
  const answerWithDiy = `${estimateAnswer}\n\nTu peux placer ces points sur un diagramme pour visualiser l’évolution.`;
  const success = researchChartAnswer(generic, "ready", "fr");
  assert.equal(success, researchChartNotice("fr", "ready"));
  assert.doesNotMatch(success, /éléments disponibles ne suffisent pas/);

  const sourcedText = researchChartAnswer(usefulAnswer, "no-verified-table", "fr", false, true);
  assert.match(sourcedText, /La population française a augmenté/);
  assert.match(sourcedText, /pas trouvé de tableau fiable/);
  assert.doesNotMatch(sourcedText, /graphique en courbe|copier ces valeurs/i);

  const labeledEstimate = researchChartAnswer(answerWithDiy, "no-verified-table", "fr", false, false);
  assert.equal(labeledEstimate, researchChartNotice("fr", "no-verified-table"));
  assert.doesNotMatch(labeledEstimate, /68 millions|Estimation IA non vérifiée|Tu peux placer|diagramme pour visualiser/);

  const noData = researchChartAnswer(generic, "no-verified-table", "fr", true, false);
  assert.equal(noData, researchChartNotice("fr", "no-verified-table"));
  assert.doesNotMatch(noData, /éléments disponibles ne suffisent pas/);

  const renderFailure = researchChartAnswer(usefulAnswer, "render-failed", "fr", false, true);
  assert.match(renderFailure, /La population française a augmenté/);
  assert.match(renderFailure, /n’ai pas réussi à produire l’image/);
});

test("French GDP and population chart requests fetch the official annual World Bank tables", async () => {
  const requestedUrls: string[] = [];
  const makeResponse = (indicator: string, values: Array<{ date: string; value: number }>) => new Response(JSON.stringify([
    { page: 1, pages: 1, total: values.length, lastupdated: "2026-11-11" },
    values.map(({ date, value }) => ({
      indicator: { id: indicator, value: indicator === "SP.POP.TOTL" ? "Population, total" : "GDP (current LCU)" },
      country: { id: "FR", value: "France" },
      countryiso3code: "FRA",
      date,
      value,
      unit: "",
      obs_status: "",
      decimal: 0,
    })),
  ]), { headers: { "content-type": "application/json" } });

  const evidence = await fetchFrenchChartEvidence(
    "Fais-moi un graphique sur le PIB de la population française",
    new Date("2026-12-07T12:00:00Z"),
    async (input) => {
      const url = new URL(String(input));
      requestedUrls.push(url.toString());
      if (url.pathname.endsWith("NY.GDP.MKTP.CN")) {
        return makeResponse("NY.GDP.MKTP.CN", [
          { date: "2020", value: 2300000000000 },
          { date: "2021", value: 2500000000000 },
          { date: "2022", value: 2650000000000 },
        ]);
      }
      return makeResponse("SP.POP.TOTL", [
        { date: "2020", value: 67390000 },
        { date: "2021", value: 67750000 },
        { date: "2022", value: 68100000 },
      ]);
    },
  );

  assert.equal(requestedUrls.length, 2);
  assert.ok(requestedUrls.some((url) => url.includes("NY.GDP.MKTP.CN")));
  assert.ok(requestedUrls.some((url) => url.includes("SP.POP.TOTL")));
  assert.ok(evidence);
  assert.equal(evidence.length, 2);
  assert.match(evidence[0]!.url, /^https:\/\/api\.worldbank\.org\//);
  assert.deepEqual(evidence[0]!.tables?.[0]?.headers, [
    "Année", "PIB (EUR courants)", "Population (habitants)",
  ]);
  assert.deepEqual(evidence[0]!.tables?.[0]?.rows[2], ["2022", "2650000000000", "68100000"]);

  const chart = await buildVerifiedResearchChart(
    "Fais-moi un graphique sur le PIB de la population française",
    evidence,
    "fr",
    new Date("2026-12-07T12:00:00Z"),
    "requester",
  );
  assert.equal(chart.status, "needs-measure");
  if (chart.status === "needs-measure") {
    assert.deepEqual(chart.measures, ["PIB (EUR courants)", "Population (habitants)"]);
  }

  const dualAxis = await buildVerifiedResearchChart(
    "Fais-moi un graphique sur la population française et sur le PIB",
    evidence,
    "fr",
    new Date("2026-12-07T12:00:00Z"),
    "requester",
  );
  assert.equal(dualAxis.status, "ready");
  if (dualAxis.status === "ready") {
    assert.equal(dualAxis.chartType, "line");
    assert.match(dualAxis.altText, /PIB \(EUR courants\)/);
    assert.match(dualAxis.altText, /Population \(habitants\)/);
    assert.match(dualAxis.altText, /2022: 2650000000000/);
    assert.match(dualAxis.altText, /2022: 68100000/);
    assert.match(dualAxis.altText, /Deux axes/);
    if (process.env.DUMP_RESEARCH_CHART === "1") {
      await writeFile("node_modules/.cache/research-chart-dual-axis-preview.png", dualAxis.buffer);
    }
  }

  const populationOnly = await buildVerifiedResearchChart(
    "Fais-moi un graphique seulement sur la population française et le PIB",
    evidence,
    "fr",
    new Date("2026-12-07T12:00:00Z"),
    "requester",
  );
  assert.equal(populationOnly.status, "needs-measure");
});

test("French marriage and PACS chart requests use definitive annual INSEE data", async () => {
  const csv = [
    "GEO;GEO_OBJECT;FREQ;EC_MEASURE;SEASONAL_ADJUST;UNIT_MEASURE;MARSTA;OBS_STATUS_FR;OBS_STATUS;UNIT_MULT;DECIMALS;TIME_PERIOD;OBS_VALUE",
    "F;FRANCE;A;MAR_REG;N;NR;MAR;D;A;0;0;2022;241710",
    "F;FRANCE;A;PACS;N;NR;REP;D;A;0;0;2022;202566",
    "F;FRANCE;A;MAR_REG;N;NR;MAR;D;A;0;0;2023;241080",
    "F;FRANCE;A;PACS;N;NR;REP;D;A;0;0;2023;196132",
    "F;FRANCE;A;MAR_REG;N;NR;MAR;D;A;0;0;2024;248174",
    "F;FRANCE;A;PACS;N;NR;REP;D;A;0;0;2024;197176",
    "F;FRANCE;A;MAR_REG;N;NR;MAR;PROV;P;0;0;2025;251000",
    "FM;FRANCE;A;MAR_REG;N;NR;MAR;D;A;0;0;2024;242103",
    "F;FRANCE;M;PACS;N;NR;REP;D;A;0;0;2024-01;1",
  ].join("\n");
  const archive = zipSync({
    "DS_MAR_PACS_DIV_SERIES_data.csv": strToU8(csv),
  });
  const requestedUrls: string[] = [];
  const evidence = await fetchFrenchChartEvidence(
    "Fais-moi un graphique sur l’évolution en France de la courbe des mariages et des PACS",
    new Date("2026-12-07T12:00:00Z"),
    async (input) => {
      requestedUrls.push(String(input));
      return new Response(Buffer.from(archive));
    },
  );

  assert.equal(requestedUrls.length, 1);
  assert.match(requestedUrls[0]!, /api\.insee\.fr\/melodi\/file\/DS_MAR_PACS_DIV_SERIES/);
  assert.ok(evidence);
  assert.equal(evidence.length, 1);
  assert.match(evidence[0]!.url, /^https:\/\/www\.insee\.fr\//);
  assert.deepEqual(evidence[0]!.tables?.[0]?.headers, [
    "Année", "Mariages enregistrés (nombre)", "PACS (nombre)",
  ]);
  assert.deepEqual(evidence[0]!.tables?.[0]?.rows, [
    ["2022", "241710", "202566"],
    ["2023", "241080", "196132"],
    ["2024", "248174", "197176"],
  ]);

  const chart = await buildVerifiedResearchChart(
    "Fais-moi un graphique sur l’évolution en France de la courbe des mariages et des PACS",
    evidence!,
    "fr",
    new Date("2026-12-07T12:00:00Z"),
    "requester",
  );
  assert.equal(chart.status, "ready");
  if (chart.status === "ready") {
    assert.match(chart.altText, /Mariages enregistrés \(nombre\)/);
    assert.match(chart.altText, /PACS \(nombre\)/);
    assert.match(chart.altText, /2024: 248174/);
    assert.match(chart.altText, /2024: 197176/);
  }
});

test("official population data becomes a line chart, while unrelated/stock requests skip that source", async () => {
  const fetcher = async () => new Response(JSON.stringify([
    { page: 1, pages: 1, total: 3, lastupdated: "2026-11-11" },
    [
      { date: "2020", value: 67390000 },
      { date: "2021", value: 67750000 },
      { date: "2022", value: 68100000 },
    ].map(({ date, value }) => ({
      indicator: { id: "SP.POP.TOTL", value: "Population, total" },
      country: { id: "FR", value: "France" }, countryiso3code: "FRA", date, value, unit: "", obs_status: "", decimal: 0,
    })),
  ]), { headers: { "content-type": "application/json" } });
  const population = await fetchFrenchChartEvidence(
    "Fais-moi un graphique sur la population française",
    new Date("2026-12-07T12:00:00Z"),
    fetcher,
  );
  assert.ok(population);
  const chart = await buildVerifiedResearchChart(
    "Fais-moi un graphique sur la population française", population!, "fr",
  );
  assert.equal(chart.status, "ready");
  if (chart.status === "ready") {
    assert.equal(chart.chartType, "line");
    if (process.env["DUMP_RESEARCH_CHART"] === "1") {
      await writeFile("node_modules/.cache/research-chart-timeseries-preview.png", chart.buffer);
    }
  }

  let stockFetches = 0;
  const stock = await fetchFrenchChartEvidence(
    "Graphique du cours de l’action française",
    new Date(),
    async () => { stockFetches++; throw new Error("must not fetch stock quote data"); },
  );
  assert.equal(stock, null);
  assert.equal(stockFetches, 0);

  const unrelated = await fetchFrenchChartEvidence("Fais un graphique sur les touristes au Japon");
  assert.equal(unrelated, null);
});

test("date-labelled source tables render as time-series charts", async () => {
  const timeSeriesHtml = `
    <article>
      <p>Annual carbon emissions are recorded for each year.</p>
      <table>
        <caption>Annual CO2 emissions</caption>
        <thead><tr><th>Year</th><th>Emissions (Mt)</th></tr></thead>
        <tbody>
          <tr><td>2022</td><td>38.2</td></tr>
          <tr><td>2020</td><td>39.1</td></tr>
          <tr><td>2021</td><td>38.8</td></tr>
        </tbody>
      </table>
    </article>`;
  const reviewed = prepareEvidence(
    [sourceFromTable(timeSeriesHtml)],
    Date.now(),
    "Show a chart of annual CO2 emissions over time",
  );
  const chart = await buildVerifiedResearchChart(
    "Show a chart of annual CO2 emissions over time",
    reviewed,
    "en",
  );
  assert.equal(chart.status, "ready");
  if (chart.status === "ready") assert.equal(chart.chartType, "line");
});

test("stock-price requests remain blocked and ambiguous measures require a choice", async () => {
  assert.equal(isUnlicensedMarketDataRequest("Show a chart of Samsung's stock price"), true);
  const stock = await buildVerifiedResearchChart("Show a chart of Samsung's stock price", [sourceFromTable()], "en");
  assert.equal(stock.status, "market-data-unlicensed");
  const quoteWithoutChart = await buildVerifiedResearchChart("Quel est le cours de l’action Samsung ?", [sourceFromTable()], "fr");
  assert.equal(quoteWithoutChart.status, "market-data-unlicensed");

  const ambiguousHtml = energyTableHtml
    .replace("Energy use by country", "Country indicators")
    .replace("<th>Annual use (TWh)</th>", "<th>Population</th><th>GDP</th>")
    .replace("<td>420</td>", "<td>10</td><td>20</td>")
    .replace("<td>300</td>", "<td>30</td><td>40</td>")
    .replace("<td>280</td>", "<td>50</td><td>60</td>");
  const ambiguousReviewed = prepareEvidence(
    [sourceFromTable(ambiguousHtml)],
    Date.now(),
    "Show a chart of country population and GDP",
  );
  const ambiguous = await buildVerifiedResearchChart(
    "Show a chart of country population and GDP",
    ambiguousReviewed,
    "en",
    new Date("2026-12-07T12:00:00Z"),
    "asking-member",
  );
  assert.equal(ambiguous.status, "needs-measure");
  if (ambiguous.status !== "needs-measure") return;
  assert.deepEqual(ambiguous.measures, ["Population", "GDP"]);
  const rows = createResearchChartMeasureRows(ambiguous.selectionId, ambiguous.measures, "en");
  assert.equal(rows.length, 1);
  const buttons = rows[0]!.components.map((button) => button.toJSON());
  assert.deepEqual(buttons.slice(0, 2).map((button) => button.label), ["Population", "GDP"]);
  assert.match(buttons[0]!.custom_id!, new RegExp(`^ai_chart_measure:${ambiguous.selectionId}:0$`));
  assert.equal(buttons[2]!.label, "Cancel");

  const explicitlySelected = await buildVerifiedResearchChart(
    "Show a chart of country GDP",
    ambiguousReviewed,
    "en",
    new Date("2026-12-07T12:00:00Z"),
    "asking-member",
  );
  assert.equal(explicitlySelected.status, "ready");
  if (explicitlySelected.status === "ready") {
    assert.match(explicitlySelected.altText, /GDP/);
    assert.match(explicitlySelected.altText, /France: 20/);
  }

  const unauthorized = await completeResearchChartMeasureSelection(
    ambiguous.selectionId,
    "another-member",
    0,
    new Date("2026-12-07T12:01:00Z"),
  );
  assert.equal(unauthorized.status, "forbidden");

  const selected = await completeResearchChartMeasureSelection(
    ambiguous.selectionId,
    "asking-member",
    1,
    new Date("2026-12-07T12:01:00Z"),
  );
  assert.equal(selected.status, "ready");
  if (selected.status === "ready") {
    assert.match(selected.altText, /GDP/);
    assert.match(selected.altText, /France: 20/);
    assert.doesNotMatch(selected.altText, /France: 10/);
  }

  const cancelled = await buildVerifiedResearchChart(
    "Show a chart of country population and GDP",
    ambiguousReviewed,
    "en",
    new Date("2026-12-07T12:00:00Z"),
    "asking-member",
  );
  assert.equal(cancelled.status, "needs-measure");
  if (cancelled.status === "needs-measure") {
    assert.equal(cancelResearchChartMeasureSelection(
      cancelled.selectionId,
      "asking-member",
      new Date("2026-12-07T12:01:00Z"),
    ), "cancelled");
    assert.equal((await completeResearchChartMeasureSelection(
      cancelled.selectionId,
      "asking-member",
      0,
      new Date("2026-12-07T12:01:00Z"),
    )).status, "expired");
  }

  const expiring = await buildVerifiedResearchChart(
    "Show a chart of country population and GDP",
    ambiguousReviewed,
    "en",
    new Date("2026-12-07T12:00:00Z"),
    "asking-member",
  );
  assert.equal(expiring.status, "needs-measure");
  if (expiring.status === "needs-measure") {
    assert.equal((await completeResearchChartMeasureSelection(
      expiring.selectionId,
      "asking-member",
      0,
      new Date("2026-12-07T12:05:00Z"),
    )).status, "expired");
  }

  const localeAmbiguousHtml = energyTableHtml.replace("<td>420</td>", "<td>1,234</td>");
  const localeAmbiguous = await buildVerifiedResearchChart(
    "Show a chart of energy use by country",
    [sourceFromTable(localeAmbiguousHtml)],
    "en",
  );
  assert.equal(localeAmbiguous.status, "no-verified-table");
});

test("measure question, cancellation and result copy cover all supported languages", () => {
  const languages = ["fr", "en", "es", "de", "pt", "it", "ja", "nl", "ru", "pl", "tr"];
  for (const language of languages) {
    assert.ok(researchChartMeasureCopy(language, "question").length > 8);
    assert.ok(researchChartMeasureCopy(language, "cancelled").length > 4);
    assert.ok(researchChartMeasureCopy(language, "expired").length > 8);
    assert.ok(researchChartMeasureCopy(language, "completed").length > 8);
    assert.ok(createResearchChartMeasureRows("00000000-0000-4000-8000-000000000000", ["GDP", "Population"], language)[0]!.components.length === 3);
  }
});

test("line chart axes increase upward and annual labels stay separated", () => {
  assert.deepEqual(researchLineAxisTickValues(-1, 1), [1, 0.5, 0, -0.5, -1]);
  const x = Array.from({ length: 20 }, (_, index) => index * (1_010 / 19));
  const labels = researchLineLabelIndices(x, 2);
  assert.equal(labels.at(-1), 19);
  assert.ok(labels.every((index, position) => position === 0 || x[index]! - x[labels[position - 1]!]! >= 82));
});

test("user-entered data preserves zeroes and rejects ambiguous rows", async () => {
  const input = "2020: 0\n2021: 0\n2022: 0\n2023: 0\n2024: 0";
  const parsed = parseUserChartPoints(input);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.kind, "line");
    assert.deepEqual(parsed.points.map((point) => point.value), [0, 0, 0, 0, 0]);
  }
  assert.deepEqual(parseUserChartPoints("2020: 0\n2021: 1\n2021: 2"), {
    ok: false,
    reason: "duplicate-label",
  });
  assert.deepEqual(parseUserChartPoints("2020: 0\nnot a data point"), {
    ok: false,
    reason: "invalid-row",
  });

  const chart = await buildUserProvidedChart("My relationships", "Number of relationships", input, "en");
  assert.equal(chart.status, "ready");
  if (chart.status === "ready") {
    assert.equal(chart.chartType, "line");
    assert.equal(chart.fileName, "graphique-personnalise.png");
    assert.match(chart.altText, /2020: 0; 2021: 0; 2022: 0; 2023: 0; 2024: 0/);
    const metadata = await sharp(chart.buffer).metadata();
    assert.equal(metadata.format, "png");
    assert.equal(metadata.width, 1_200);
    if (process.env["DUMP_RESEARCH_CHART"] === "1") {
      await writeFile("node_modules/.cache/custom-chart-preview.png", chart.buffer);
    }
  }
});

test("private custom-chart form is owner-bound, expires, and renders submitted values", async () => {
  const before = chartInputPendingCount();
  const now = Date.now();
  const form = createResearchChartInputPrompt(
    "requester",
    "Fais-moi un graphique sur le nombre de mes relations",
    "fr",
    now,
  );
  assert.match(form.content, /resteront dans ce MP/);
  assert.equal(form.components.length, 1);
  const buttonId = form.components[0]!.components[0]!.data.custom_id!;
  assert.match(buttonId, /^ai_chart_input_open:/);
  assert.equal(chartInputPendingCount(), before + 1);

  const forbidden = await openResearchChartInputModal({
    customId: buttonId,
    guildId: null,
    user: { id: "another-member" },
  } as never, now + 1);
  assert.equal(forbidden, "forbidden");
  assert.equal(await openResearchChartInputModal({
    customId: buttonId,
    guildId: null,
    user: { id: "requester" },
  } as never, now + 10 * 60_000), "expired");

  const retryForm = createResearchChartInputPrompt("requester", "Fais-moi un graphique sur mes relations", "fr", now);
  const retryButtonId = retryForm.components[0]!.components[0]!.data.custom_id!;
  let modalId = "";
  const opened = await openResearchChartInputModal({
    customId: retryButtonId,
    guildId: null,
    user: { id: "requester" },
    showModal: async (modal: { toJSON(): { custom_id?: string } }) => { modalId = modal.toJSON().custom_id ?? ""; },
  } as never, now + 1);
  assert.equal(opened, "opened");
  assert.match(modalId, /^ai_chart_input_submit:/);

  const fields: Record<string, string> = {
    chart_title: "Mes relations",
    chart_measure: "Nombre de relations",
    chart_values: "2020: 0\n2021: 0\n2022: 0",
  };
  const submitted = await submitResearchChartInput({
    customId: modalId,
    guildId: null,
    user: { id: "requester" },
    fields: { getTextInputValue: (field: string) => fields[field]! },
  } as never, now + 2);
  assert.equal(submitted.status, "ready");
  assert.match(submitted.copy, /pas été vérifiées par une source externe/);
  assert.equal(submitted.result?.status, "ready");
  assert.equal(chartInputPendingCount(), before);
});

test("ordinary chart requests search for sources before offering manual input", () => {
  assert.equal(isUserProvidedChartRequest("Fais-moi un graphique sur la population française"), false);
  assert.equal(isUserProvidedChartRequest("Fais-moi un graphique sur le PIB de la France"), false);
  assert.equal(isUserProvidedChartRequest("Fais-moi un graphique sur le nombre de mes relations"), true);
  assert.equal(isUserProvidedChartRequest("Create a custom chart with my values"), true);
  assert.equal(chartInputFallbackCopy("fr", true), "Je n’ai pas trouvé de tableau fiable. Je t’ai envoyé un formulaire privé pour saisir tes valeurs si tu veux créer ce graphique.");
  assert.match(chartInputFallbackCopy("fr", false), /active les MP/);
});

test("a supplied public HTML table can be graphed without calling it independently verified", async () => {
  const html = `
    <title>Population française annuelle</title>
    <table>
      <thead><tr><th>Année</th><th>Population (millions)</th></tr></thead>
      <tbody>
        <tr><td>2020</td><td>67,4</td></tr>
        <tr><td>2021</td><td>67,7</td></tr>
        <tr><td>2022</td><td>68,1</td></tr>
      </tbody>
    </table>`;
  const evidence = await fetchUserChartUrlEvidence(
    "Fais-moi un graphique de la population française",
    "https://data.example.org/population",
    new Date("2026-12-07T12:00:00Z"),
    async (url) => ({
      finalUrl: url,
      response: {
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: Buffer.from(html),
      },
    }),
  );
  assert.equal(evidence.status, "ready");
  if (evidence.status === "ready") {
    const chart = await buildUserProvidedLinkChart(
      evidence.chartPrompt,
      evidence.source,
      "fr",
      new Date("2026-12-07T12:00:00Z"),
    );
    assert.equal(chart.status, "ready");
    if (chart.status === "ready") {
      assert.equal(chart.chartType, "line");
      assert.match(chart.altText, /data\.example\.org/);
      assert.match(chart.altText, /2022: 68,1/);
    }
  }
});

test("a supplied table can plot GDP and population together on separate axes", async () => {
  const html = `
    <title>France indicators by year</title>
    <table>
      <caption>France: GDP and population</caption>
      <thead><tr><th>Year</th><th>GDP (EUR)</th><th>Population (people)</th></tr></thead>
      <tbody>
        <tr><td>2020</td><td>2300000000000</td><td>67390000</td></tr>
        <tr><td>2021</td><td>2500000000000</td><td>67750000</td></tr>
        <tr><td>2022</td><td>2650000000000</td><td>68100000</td></tr>
      </tbody>
    </table>`;
  const prompt = "Make a chart of GDP and population in France";
  const evidence = await fetchUserChartUrlEvidence(
    `${prompt} https://data.example.org/indicators`,
    "https://data.example.org/indicators",
    new Date("2026-12-07T12:00:00Z"),
    async (url) => ({
      finalUrl: url,
      response: {
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: Buffer.from(html),
      },
    }),
  );
  assert.equal(evidence.status, "ready");
  if (evidence.status !== "ready") return;
  const chart = await buildUserProvidedLinkChart(
    evidence.chartPrompt,
    evidence.source,
    "en",
    new Date("2026-12-07T12:00:00Z"),
    "requester",
    prompt,
  );
  assert.equal(chart.status, "ready");
  if (chart.status === "ready") {
    assert.equal(chart.chartType, "line");
    assert.match(chart.altText, /GDP \(EUR\)/);
    assert.match(chart.altText, /Population \(people\)/);
    assert.match(chart.altText, /2022: 2650000000000/);
    assert.match(chart.altText, /2022: 68100000/);
    assert.match(chart.altText, /not independently verified/);
  }
});

test("a supplied semicolon CSV keeps French decimal commas", async () => {
  const csv = [
    "Année;Population (millions)",
    "2020;67,4",
    "2021;67,7",
    "2022;68,1",
  ].join("\n");
  const evidence = await fetchUserChartUrlEvidence(
    "Fais-moi un graphique sur la population française",
    "https://data.example.org/population.csv",
    new Date("2026-12-07T12:00:00Z"),
    async (url) => ({
      finalUrl: url,
      response: { status: 200, contentType: "text/csv; charset=utf-8", body: Buffer.from(csv) },
    }),
  );
  assert.equal(evidence.status, "ready");
  if (evidence.status === "ready") {
    assert.deepEqual(evidence.source.tables?.[0]?.rows, [
      ["2020", "67,4"],
      ["2021", "67,7"],
      ["2022", "68,1"],
    ]);
    const chart = await buildUserProvidedLinkChart(evidence.chartPrompt, evidence.source, "fr");
    assert.equal(chart.status, "ready");
    if (chart.status === "ready") {
      assert.equal(chart.chartType, "line");
      assert.match(chart.altText, /2020: 67,4/);
    }
  }
});

test("URL import rejects non-HTTPS and private literal links before any fetch", async () => {
  assert.deepEqual(chartUrlsInText("Chart this https://data.example.org/table. Thanks!"), [
    "https://data.example.org/table",
  ]);
  assert.deepEqual(chartUrlsInText("<https://data.example.org/table>"), [
    "https://data.example.org/table",
  ]);
  let fetched = false;
  const result = await fetchUserChartUrlEvidence("make a chart", "http://127.0.0.1/admin", new Date(), async () => {
    fetched = true;
    throw new Error("must not fetch");
  });
  assert.equal(result.status, "blocked");
  assert.equal(fetched, false);
  assert.equal(isAllowedChartImportUrl("https://127.0.0.1/admin"), false);
  assert.equal(isAllowedChartImportUrl("https://user:pass@data.example.org/table"), false);
  assert.equal(isAllowedChartImportUrl("https://data.example.org:8443/table"), false);
  assert.equal(isAllowedChartImportUrl("https://data.example.org/table?api_key=redacted"), false);
  assert.equal(isAllowedChartImportUrl("https://data.example.org/table?X-Amz-Signature=redacted"), false);
  assert.equal(isAllowedChartImportUrl("https://data.example.org/table"), true);
  assert.equal(isAllowedChartImportUrl("https://data.example.org/table?monkey=value"), true);
  assert.equal(isPublicChartIPv4("8.8.8.8"), true);
  for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "224.0.0.1"]) {
    assert.equal(isPublicChartIPv4(address), false, `${address} must not be routable for chart import`);
  }
});

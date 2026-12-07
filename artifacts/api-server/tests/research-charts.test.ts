import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";
import { classifyAiMessage } from "../src/discord/ai-router.js";
import { buildVerifiedResearchChart } from "../src/discord/research-charts.js";
import { prepareEvidence } from "../src/discord/ai-research-policy.js";
import { extractHtmlDataTables, type WebSearchResult } from "../src/lib/web-search.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../src/lib/research-chart-intent.js";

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

test("ambiguous values and stock-price requests fail closed", async () => {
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
  const ambiguous = await buildVerifiedResearchChart(
    "Show a chart of country population and GDP",
    [sourceFromTable(ambiguousHtml)],
    "en",
  );
  assert.equal(ambiguous.status, "no-verified-table");

  const localeAmbiguousHtml = energyTableHtml.replace("<td>420</td>", "<td>1,234</td>");
  const localeAmbiguous = await buildVerifiedResearchChart(
    "Show a chart of energy use by country",
    [sourceFromTable(localeAmbiguousHtml)],
    "en",
  );
  assert.equal(localeAmbiguous.status, "no-verified-table");
});

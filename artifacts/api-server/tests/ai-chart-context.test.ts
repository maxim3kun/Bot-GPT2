import assert from "node:assert/strict";
import test from "node:test";
import {
  CHART_FOLLOW_UP_TTL_MS,
  chartContextPrompt,
  getChartContextFromReply,
  getRecentChartFollowUpContext,
  getRecentChartContext,
  registerChart,
  rememberChartMessage,
} from "../src/discord/ai-chart-context.js";
import type { ResearchChartDataContext } from "../src/discord/research-charts.js";

const chart: ResearchChartDataContext = {
  title: "France: GDP and population by year",
  series: [
    {
      measure: "GDP (EUR)",
      points: [{ label: "2020", value: 2_500_000_000_000, rawValue: "2500000000000" }],
    },
    {
      measure: "Population (people)",
      points: [{ label: "2020", value: 67_000_000, rawValue: "67000000" }],
    },
  ],
  sourceTitle: "World Bank",
  sourceHost: "api.worldbank.org",
  origin: "verified-source",
  checkedAt: "2026-12-07T10:00:00.000Z",
};

test("chart context supports direct replies and the requester's 20-minute follow-up", () => {
  const now = 10_000;
  const context = registerChart(["chart-message"], chart, "channel-a", "user-a", now);

  assert.equal(getChartContextFromReply("chart-message", "channel-a", now + 1)?.chart.title, chart.title);
  assert.equal(getChartContextFromReply("chart-message", "channel-b", now + 1), null);
  assert.equal(getRecentChartContext("channel-a", "user-a", now + 1)?.chart.title, chart.title);
  assert.equal(getRecentChartFollowUpContext("channel-a", "user-a", "Quelle valeur en 2020 ?", now + 1)?.chart.title, chart.title);
  assert.equal(getRecentChartFollowUpContext("channel-a", "user-a", "Quelle heure est-il ?", now + 1), null);
  assert.equal(getRecentChartFollowUpContext("channel-a", "user-a", "Quel temps fait-il ?", now + 1), null);
  assert.equal(getRecentChartContext("channel-a", "user-b", now + 1), null);

  rememberChartMessage("answer-message", context, now + 2);
  assert.equal(getChartContextFromReply("answer-message", "channel-a", now + 3)?.requesterId, "user-a");
  assert.equal(
    getRecentChartContext("channel-a", "user-a", now + CHART_FOLLOW_UP_TTL_MS - 1)?.chart.title,
    chart.title,
  );
  assert.equal(getChartContextFromReply("chart-message", "channel-a", now + CHART_FOLLOW_UP_TTL_MS), null);
  assert.equal(getRecentChartContext("channel-a", "user-a", now + CHART_FOLLOW_UP_TTL_MS), null);
});

test("chart prompt includes every series and identifies its verification status", () => {
  const context = registerChart(["dual-axis"], chart, "channel-c", "user-c", 20_000);
  const prompt = chartContextPrompt(context);
  assert.match(prompt, /GDP \(EUR\)/);
  assert.match(prompt, /Population \(people\)/);
  assert.match(prompt, /2500000000000/);
  assert.match(prompt, /67000000/);
  assert.match(prompt, /verified source table/);
});

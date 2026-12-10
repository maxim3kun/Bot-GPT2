// Rendu SVG des graphiques de recherche (barres, courbes, double axe) et export PNG via sharp.
import sharp from "sharp";
import { CHART_COPY, ORIGIN_COPY } from "./research-charts-copy.js";
import { clip, parseDateLabel } from "./research-charts-parse.js";
import type { ChartData, ChartPoint, ResearchChartDataContext, ResearchChartOutcome } from "./research-charts-types.js";

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function localeFor(language: string): string {
  return ({
    fr: "fr-FR", en: "en-GB", es: "es-ES", de: "de-DE", pt: "pt-PT", it: "it-IT", ja: "ja-JP",
    nl: "nl-NL", ru: "ru-RU", pl: "pl-PL", tr: "tr-TR",
  } as Record<string, string>)[language] ?? "en-GB";
}

function numberLabel(value: number, language: string): string {
  return new Intl.NumberFormat(localeFor(language), {
    ...(Math.abs(value) >= 1_000_000 ? { notation: "compact" as const, maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }),
  }).format(value);
}


function timeLabel(value: number, language: string): string {
  return new Intl.DateTimeFormat(localeFor(language), { timeZone: "UTC", year: "numeric", month: "short" }).format(new Date(value));
}

export function researchLineAxisTickValues(low: number, high: number): number[] {
  return Array.from({ length: 5 }, (_, index) => high - ((high - low) * index) / 4);
}

export function researchLineLabelIndices(xCoordinates: number[], step: number, minimumGap = 82): number[] {
  const indices: number[] = [];
  let lastLabelX = Number.NEGATIVE_INFINITY;
  xCoordinates.forEach((x, index) => {
    if ((index % step === 0 || index === xCoordinates.length - 1) && x - lastLabelX >= minimumGap) {
      indices.push(index);
      lastLabelX = x;
    }
  });
  const finalIndex = xCoordinates.length - 1;
  if (finalIndex >= 0 && indices.at(-1) !== finalIndex) {
    if (indices.length > 0 && xCoordinates[finalIndex]! - xCoordinates[indices.at(-1)!]! < minimumGap) {
      indices[indices.length - 1] = finalIndex;
    } else {
      indices.push(finalIndex);
    }
  }
  return indices;
}

function chartPeriod(points: ChartPoint[]): string {
  const first = points[0]?.label ?? "";
  const last = points.at(-1)?.label ?? first;
  return first === last ? first : `${first}–${last}`;
}

function sourceDate(data: ChartData): string {
  const locale = localeFor(data.language);
  if (!data.publishedAt || !Number.isFinite(Date.parse(data.publishedAt))) {
    return ({
      fr: "non indiquée", en: "not stated", es: "no indicada", de: "nicht angegeben", pt: "não indicada",
      it: "non indicata", ja: "記載なし", nl: "niet vermeld", ru: "не указана", pl: "nie podano", tr: "belirtilmedi",
    } as Record<string, string>)[data.language] ?? "not stated";
  }
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Paris", dateStyle: "medium" }).format(new Date(data.publishedAt));
}

function renderBars(data: ChartData, width: number, height: number, top: number): string {
  const left = 300, right = 120, bottom = 150;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const rowHeight = plotHeight / data.points.length;
  const minimum = Math.min(0, ...data.points.map((point) => point.value));
  const maximum = Math.max(0, ...data.points.map((point) => point.value));
  const spread = maximum - minimum || 1;
  const zeroX = left + ((0 - minimum) / spread) * plotWidth;
  const axis: string[] = [];
  for (let index = 0; index <= 4; index++) {
    const value = minimum + (spread * index) / 4;
    const x = left + (plotWidth * index) / 4;
    axis.push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${height - bottom}" stroke="#414957" stroke-width="1"/>`);
    axis.push(`<text x="${x}" y="${height - bottom + 28}" fill="#9ba8b7" font-size="15" text-anchor="middle">${escapeXml(numberLabel(value, data.language))}</text>`);
  }
  axis.push(`<line x1="${zeroX}" y1="${top}" x2="${zeroX}" y2="${height - bottom}" stroke="#bac6d3" stroke-width="2" opacity=".75"/>`);
  const rows = data.points.map((point, index) => {
    const y = top + rowHeight * index + rowHeight / 2;
    const valueX = left + ((point.value - minimum) / spread) * plotWidth;
    const x = Math.min(zeroX, valueX);
    const barWidth = Math.max(3, Math.abs(valueX - zeroX));
    const label = escapeXml(clip(point.label, 34));
    const value = escapeXml(clip(point.rawValue, 30));
    const valueLabelX = point.value >= 0 ? Math.min(width - 12, valueX + 12) : Math.max(left + 4, valueX - 12);
    const anchor = point.value >= 0 ? "start" : "end";
    return `<text x="${left - 18}" y="${y + 6}" fill="#dbe5ef" font-size="17" text-anchor="end">${label}</text>
      <rect x="${x}" y="${y - Math.min(13, rowHeight * .25)}" width="${barWidth}" height="${Math.min(26, rowHeight * .5)}" rx="7" fill="url(#barFill)"/>
      <text x="${valueLabelX}" y="${y + 6}" fill="#f2f6fa" font-size="16" text-anchor="${anchor}" font-weight="600">${value}</text>`;
  });
  return [...axis, ...rows].join("\n");
}

function renderDualAxisLine(data: ChartData, width: number, height: number, top: number): string {
  const series = data.series!;
  const [first, second] = series;
  const left = 125, right = 145, bottom = 150;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const dates = first!.points.map((point) => parseDateLabel(point.label)!);
  const minDate = Math.min(...dates), maxDate = Math.max(...dates);
  const bounds = (points: ChartPoint[]) => {
    const minimum = Math.min(...points.map((point) => point.value));
    const maximum = Math.max(...points.map((point) => point.value));
    const span = maximum - minimum || Math.max(1, Math.abs(maximum) * 0.1);
    return { low: minimum - span * 0.12, high: maximum + span * 0.12 };
  };
  const firstBounds = bounds(first!.points);
  const secondBounds = bounds(second!.points);
  const xAt = (date: number) => left + ((date - minDate) / (maxDate - minDate || 1)) * plotWidth;
  const yAt = (value: number, limits: { low: number; high: number }) =>
    top + ((limits.high - value) / (limits.high - limits.low)) * plotHeight;
  const output: string[] = [
    `<text x="${left}" y="${top - 12}" fill="#66d6d1" font-size="14" font-weight="700">${escapeXml(clip(first!.measure, 36))}</text>`,
    `<text x="${width - right}" y="${top - 12}" fill="#dfa1ff" font-size="14" font-weight="700" text-anchor="end">${escapeXml(clip(second!.measure, 36))}</text>`,
  ];
  const firstTicks = researchLineAxisTickValues(firstBounds.low, firstBounds.high);
  const secondTicks = researchLineAxisTickValues(secondBounds.low, secondBounds.high);
  firstTicks.forEach((value, index) => {
    const y = top + (plotHeight * index) / 4;
    output.push(`<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#414957" stroke-width="1"/>`);
    output.push(`<text x="${left - 14}" y="${y + 5}" fill="#9ba8b7" font-size="14" text-anchor="end">${escapeXml(numberLabel(value, data.language))}</text>`);
    output.push(`<text x="${width - right + 14}" y="${y + 5}" fill="#9ba8b7" font-size="14">${escapeXml(numberLabel(secondTicks[index]!, data.language))}</text>`);
  });
  output.push(
    `<line x1="${left}" y1="${top}" x2="${left}" y2="${height - bottom}" stroke="#566170" stroke-width="1"/>`,
    `<line x1="${width - right}" y1="${top}" x2="${width - right}" y2="${height - bottom}" stroke="#566170" stroke-width="1"/>`,
  );
  for (const [index, item] of series.entries()) {
    const limits = index === 0 ? firstBounds : secondBounds;
    const color = index === 0 ? "#66d6d1" : "#dfa1ff";
    const path = item.points.map((point, pointIndex) =>
      `${pointIndex ? "L" : "M"} ${xAt(dates[pointIndex]!)} ${yAt(point.value, limits)}`,
    ).join(" ");
    output.push(`<path d="${path}" fill="none" stroke="${index === 0 ? "url(#lineStroke)" : "url(#lineStrokeSecond)"}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
    item.points.forEach((point, pointIndex) => {
      output.push(`<circle cx="${xAt(dates[pointIndex]!)}" cy="${yAt(point.value, limits)}" r="${pointIndex === item.points.length - 1 ? 7 : 4}" fill="${color}" stroke="#1e2531" stroke-width="2"/>`);
    });
    const last = item.points.at(-1)!;
    const lastY = yAt(last.value, limits);
    const otherLastY = yAt(series[1 - index]!.points.at(-1)!.value, index === 0 ? secondBounds : firstBounds);
    const overlapOffset = Math.abs(lastY - otherLastY) < 28 ? (index === 0 ? -15 : 18) : -15;
    output.push(`<text x="${width - right - 8}" y="${lastY + overlapOffset}" fill="${color}" font-size="15" text-anchor="end" font-weight="700">${escapeXml(numberLabel(last.value, data.language))}</text>`);
  }
  const annual = first!.points.every((point) => /^(?:19|20)\d{2}$/.test(point.label));
  const step = Math.max(1, Math.ceil(first!.points.length / (annual ? 10 : 8)));
  const xCoordinates = first!.points.map((_, index) => xAt(dates[index]!));
  for (const index of researchLineLabelIndices(xCoordinates, step)) {
    const label = annual ? first!.points[index]!.label : timeLabel(dates[index]!, data.language);
    output.push(`<text x="${xCoordinates[index]}" y="${height - bottom + 32}" fill="#b5c0ce" font-size="15" text-anchor="middle">${escapeXml(label)}</text>`);
  }
  return output.join("\n");
}

function renderLine(data: ChartData, width: number, height: number, top: number): string {
  if (data.series?.length === 2) return renderDualAxisLine(data, width, height, top);
  const left = 100, right = 90, bottom = 150;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const dates = data.points.map((point) => parseDateLabel(point.label)!);
  const minDate = Math.min(...dates), maxDate = Math.max(...dates);
  const minValue = Math.min(...data.points.map((point) => point.value));
  const maxValue = Math.max(...data.points.map((point) => point.value));
  const span = maxValue - minValue || Math.max(1, Math.abs(maxValue) * 0.1);
  const low = minValue - span * 0.12;
  const high = maxValue + span * 0.12;
  const xAt = (date: number) => left + ((date - minDate) / (maxDate - minDate || 1)) * plotWidth;
  const yAt = (value: number) => top + ((high - value) / (high - low)) * plotHeight;
  const output: string[] = [];
  for (const [index, value] of researchLineAxisTickValues(low, high).entries()) {
    const y = top + (plotHeight * index) / 4;
    output.push(`<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#414957" stroke-width="1"/>`);
    output.push(`<text x="${left - 18}" y="${y + 5}" fill="#9ba8b7" font-size="15" text-anchor="end">${escapeXml(numberLabel(value, data.language))}</text>`);
  }
  const path = data.points.map((point, index) =>
    `${index ? "L" : "M"} ${xAt(dates[index]!)} ${yAt(point.value)}`,
  ).join(" ");
  output.push(`<path d="${path}" fill="none" stroke="url(#lineStroke)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
  const annual = data.points.every((point) => /^(?:19|20)\d{2}$/.test(point.label));
  const step = Math.max(1, Math.ceil(data.points.length / (annual ? 10 : 8)));
  const xCoordinates: number[] = [];
  data.points.forEach((point, index) => {
    const x = xAt(dates[index]!);
    const y = yAt(point.value);
    xCoordinates.push(x);
    output.push(`<circle cx="${x}" cy="${y}" r="${index === data.points.length - 1 ? 7 : 4}" fill="#72d2dc" stroke="#1e2531" stroke-width="2"/>`);
  });
  const labelIndices = researchLineLabelIndices(xCoordinates, step);
  for (const index of labelIndices) {
    const label = annual ? data.points[index]!.label : timeLabel(dates[index]!, data.language);
    output.push(`<text x="${xAt(dates[index]!)}" y="${height - bottom + 32}" fill="#b5c0ce" font-size="15" text-anchor="middle">${escapeXml(label)}</text>`);
  }
  const last = data.points.at(-1)!;
  output.push(`<text x="${width - right}" y="${yAt(last.value) - 16}" fill="#f4f8fc" font-size="16" text-anchor="end" font-weight="700">${escapeXml(numberLabel(last.value, data.language))}</text>`);
  return output.join("\n");
}

function chartSvg(data: ChartData): string {
  const width = 1_200;
  const title = data.title || data.sourceTitle;
  const titleSize = title.length > 72 ? 22 : title.length > 58 ? 27 : 31;
  const displayTitle = clip(title, title.length > 72 ? 74 : 82);
  const top = data.series?.length === 2 ? 196 : 164;
  const height = data.kind === "bars" ? Math.min(1_500, Math.max(550, top + data.points.length * 40 + 250)) : 820;
  const copy = CHART_COPY[data.language] ?? CHART_COPY.en!;
  const checkedDate = new Intl.DateTimeFormat(localeFor(data.language), {
    timeZone: "Europe/Paris", dateStyle: "medium", timeStyle: "short",
  }).format(data.checkedAt);
  const labels = data.origin === "verified-source"
    ? { badge: copy.badge, footer: copy.footer, source: `${copy.published}: ${sourceDate(data)} · ${copy.checked}: ${checkedDate}` }
    : (ORIGIN_COPY[data.language] ?? ORIGIN_COPY.en!)[data.origin];
  const sourceLine = data.origin === "provided-data"
    ? labels.source
    : `${data.sourceHost} · ${labels.source}${data.origin === "provided-link" ? `: ${checkedDate}` : ""}`;
  const bottomNote = `${chartPeriod(data.points)} · ${labels.footer}`;
  const chart = data.kind === "line"
    ? renderLine(data, width, height, top)
    : renderBars(data, width, height, top);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, ui-sans-serif, system-ui, sans-serif">
    <defs>
      <linearGradient id="background" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#171a22"/><stop offset="1" stop-color="#202532"/></linearGradient>
      <linearGradient id="barFill" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#50c6cd"/><stop offset="1" stop-color="#668cf4"/></linearGradient>
      <linearGradient id="lineStroke" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#64d7d2"/><stop offset="1" stop-color="#7d9dff"/></linearGradient>
      <linearGradient id="lineStrokeSecond" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#dfa1ff"/><stop offset="1" stop-color="#f4ba75"/></linearGradient>
    </defs>
    <rect width="100%" height="100%" rx="28" fill="url(#background)"/>
    <rect x="32" y="30" width="${width - 64}" height="${height - 60}" rx="22" fill="#212632" stroke="#37404e" stroke-width="2"/>
    <rect x="64" y="60" width="7" height="57" rx="4" fill="#68d3d7"/>
    <text x="91" y="84" fill="#8fa0b3" font-size="15" font-weight="700" letter-spacing="2">${escapeXml(labels.badge)}</text>
    <text x="91" y="124" fill="#f4f7fb" font-size="${titleSize}" font-weight="700">${escapeXml(displayTitle)}</text>
    <text x="66" y="151" fill="#aab7c7" font-size="17">${escapeXml(data.measure.slice(0, 80))}</text>
    ${chart}
    <line x1="64" y1="${height - 88}" x2="${width - 64}" y2="${height - 88}" stroke="#3c4654" stroke-width="1"/>
    <text x="66" y="${height - 62}" fill="#d0d9e3" font-size="13">${escapeXml(bottomNote)}</text>
    <text x="66" y="${height - 38}" fill="#8d9aaa" font-size="12">${escapeXml(clip(sourceLine, 150))}</text>
  </svg>`;
}

export function renderResearchChart(
  data: ChartData,
): Promise<Extract<ResearchChartOutcome, { status: "ready" | "render-failed" }>> {
  const provenance = data.origin === "verified-source"
    ? `Source: ${data.sourceTitle} (${data.sourceHost}).`
    : `${data.origin === "provided-link" ? `Source link: ${data.sourceHost}.` : "Source: values entered by the requester."} ${(ORIGIN_COPY[data.language] ?? ORIGIN_COPY.en!)[data.origin].footer}.`;
  const values = data.series
    ? data.series.map((series) => `${series.measure}: ${series.points.map((point) => `${point.label}: ${point.rawValue}`).join("; ")}`).join(". ")
    : data.points.map((point) => `${point.label}: ${point.rawValue}`).join("; ");
  const altText = `${data.title}. ${data.measure}. ${values}. ${provenance}`
    .slice(0, 1_000);
  const dataContext: ResearchChartDataContext = {
    title: data.title,
    series: data.series ?? [{ measure: data.measure, points: data.points }],
    sourceTitle: data.sourceTitle,
    sourceHost: data.sourceHost,
    origin: data.origin,
    ...(data.publishedAt ? { publishedAt: data.publishedAt } : {}),
    checkedAt: data.checkedAt.toISOString(),
  };
  return sharp(Buffer.from(chartSvg(data))).png({ compressionLevel: 9 }).toBuffer()
    .then((buffer) => ({
      status: "ready" as const,
      buffer,
      fileName: data.origin === "verified-source" ? "graphique-recherche-verifie.png" : "graphique-personnalise.png",
      altText,
      chartType: data.kind,
      dataContext,
    }))
    .catch(() => ({ status: "render-failed" as const }));
}

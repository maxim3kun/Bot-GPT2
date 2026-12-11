import type { WebSearchTable } from "./web-search-shared.js";

export function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
}

export function stripHtml(value: string): string {
  return decodeHtml(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function tagAttribute(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value ? decodeHtml(value).trim() : undefined;
}

export function extractPageDescriptions(html: string): string {
  const descriptions = new Set<string>();
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = tagAttribute(tag, "name") ?? tagAttribute(tag, "property") ?? "";
    if (!/^(?:description|og:description|twitter:description)$/i.test(key)) continue;
    const content = tagAttribute(tag, "content")?.replace(/\s+/g, " ").trim();
    if (content && content.length >= 30) descriptions.add(content);
  }
  return [...descriptions].join("\n");
}

export function extractHtmlDataTables(html: string): WebSearchTable[] {
  const tables: WebSearchTable[] = [];
  for (const tableMatch of html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)) {
    if (/\b(?:role\s*=\s*["']presentation|aria-hidden\s*=\s*["']true|display\s*:\s*none)\b/i.test(tableMatch[1] ?? "")) continue;
    const body = tableMatch[2]!;
    const rowMatches = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
    if (rowMatches.length < 3 || rowMatches.length > 21) continue;
    const parsedRows: string[][] = [];
    let hasHeader = false;
    let malformedSpan = false;
    for (const [rowIndex, rowMatch] of rowMatches.entries()) {
      const rowHtml = rowMatch[1]!;
      if (/<(?:th|td)\b[^>]*\b(?:rowspan|colspan)\s*=\s*["']?(?:[2-9]|\d{2,})/i.test(rowHtml)) {
        malformedSpan = true;
        break;
      }
      const cellMatches = [...rowHtml.matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)];
      if (cellMatches.length < 2 || cellMatches.length > 8) {
        malformedSpan = true;
        break;
      }
      if (rowIndex === 0) hasHeader = cellMatches.every((cell) => cell[1]!.toLowerCase() === "th");
      const cells = cellMatches.map((cell) => stripHtml(cell[3]!).replace(/\s+/g, " ").trim().slice(0, 120));
      if (cells.some((cell) => !cell || cell.includes("|"))) {
        malformedSpan = true;
        break;
      }
      if (parsedRows.length && cells.length !== parsedRows[0]!.length) {
        malformedSpan = true;
        break;
      }
      parsedRows.push(cells);
    }
    if (malformedSpan || !hasHeader || parsedRows.length < 3) continue;
    const headers = parsedRows[0]!;
    const rows = parsedRows.slice(1);
    if (!headers[0] || rows.some((row) => !row[0])) continue;
    const caption = stripHtml(body.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i)?.[1] ?? "").slice(0, 180);
    const table: WebSearchTable = { caption, headers, rows };
    const serializedLength = [caption, headers, ...rows.flat()].join(" ").length;
    if (serializedLength > 5_000) continue;
    tables.push(table);
    if (tables.length >= 4) break;
  }
  return tables;
}

export function extractPublishedAt(html: string): string | undefined {
  const candidates = [
    html.match(/<meta[^>]+(?:property|name)=["'](?:article:published_time|datepublished|date|pubdate)["'][^>]+content=["']([^"']+)/i)?.[1],
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|datepublished|date|pubdate)["']/i)?.[1],
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1],
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const date = new Date(candidate);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return undefined;
}

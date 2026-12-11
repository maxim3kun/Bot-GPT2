import { logger } from "../lib/logger.js";
import { fetchWithRetry } from "../lib/http-fetch.js";
import { recordUsage } from "../lib/bot-stats.js";
import type { OffProduct } from "./food-shared.js";

// ── Open Food Facts API ────────────────────────────────────────────────────────

const OFF_SEARCH_URL = "https://world.openfoodfacts.org/cgi/search.pl";
const OFF_PRODUCT_URL = "https://world.openfoodfacts.org/api/v0/product";

// Browser-like UA required — OFF blocks generic bot UAs
const OFF_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; MaximeGPT/1.0; +https://discord.com)",
  "Accept": "application/json",
};

export async function fetchByBarcode(barcode: string): Promise<OffProduct | null> {
  try {
    const res = await fetchWithRetry(`${OFF_PRODUCT_URL}/${barcode}.json`, { headers: OFF_HEADERS });
    if (!res.ok) return null;
    const data = await res.json() as { status: number; product?: OffProduct };
    recordUsage("open-food-facts"); // API answered; HTTP/parse failures never count
    if (data.status !== 1 || !data.product) return null;
    return data.product;
  } catch (err) {
    logger.error({ err }, "OFF barcode fetch error");
    return null;
  }
}

async function searchProduct(query: string): Promise<OffProduct | null> {
  try {
    const params = new URLSearchParams({
      search_terms: query,
      json: "1",
      page_size: "5",
      sort_by: "popularity",
    });
    const res = await fetchWithRetry(`${OFF_SEARCH_URL}?${params.toString()}`, { headers: OFF_HEADERS });
    if (!res.ok) {
      logger.warn({ status: res.status }, "OFF search non-OK response");
      return null;
    }
    const text = await res.text();
    if (text.trimStart().startsWith("<")) {
      logger.warn("OFF search returned HTML instead of JSON");
      return null;
    }
    const data = JSON.parse(text) as { products?: OffProduct[] };
    recordUsage("open-food-facts"); // each successful search variant is a real API call
    const products = (data.products ?? []).filter(
      (p) => p.product_name || p.product_name_en || p.product_name_fr,
    );
    return products[0] ?? null;
  } catch (err) {
    logger.error({ err }, "OFF search error");
    return null;
  }
}

// Tries the query AND fallback variations (brand-only, normalised spelling, etc.)
// so that AI/OCR results like "Haribo Goldbears" still find the product.
export async function smartSearch(query: string): Promise<OffProduct | null> {
  const clean = query.trim();
  if (!clean) return null;

  // Build a list of progressively simpler variants to try in order
  const variants: string[] = [clean];

  const words = clean.split(/\s+/).filter((w) => w.length > 1);

  if (words.length >= 2) {
    // "Haribo Gold-Bears" → "Haribo Gold Bears"
    variants.push(clean.replace(/[-_]/g, " "));

    // First two words: "Haribo Goldbears"
    variants.push(words.slice(0, 2).join(" "));

    // Brand only (first word): "Haribo"
    variants.push(words[0]!);

    // Last word only (sometimes the product name is more distinctive): "Goldbears"
    if (words.length > 2) variants.push(words[words.length - 1]!);
  }

  // Deduplicate while preserving order
  const seen = new Set<string>();
  const queue = variants.filter((v) => {
    const k = v.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  for (const variant of queue) {
    logger.info({ variant }, "OFF smart search variant");
    const result = await searchProduct(variant);
    if (result) return result;
  }
  return null;
}

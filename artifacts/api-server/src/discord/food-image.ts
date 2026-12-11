import { execFile } from "child_process";
import { writeFile, unlink } from "fs/promises";
import { tmpdir } from "os";
import { promisify } from "util";

import { logger } from "../lib/logger.js";
import { downloadBoundedBuffer } from "../lib/http-fetch.js";

const execFileAsync = promisify(execFile);

// ── OCR (tesseract, local, no external calls, no storage) ─────────────────────

// Discord CDN supports ?width=N&height=N for server-side resize
function discordResizedUrl(url: string, maxPx = 600): string {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith("discordapp.com") || u.hostname.endsWith("discordapp.net")) {
      u.searchParams.set("width", String(maxPx));
      u.searchParams.set("height", String(maxPx));
      return u.toString();
    }
  } catch { /* ignore */ }
  return url;
}

export async function downloadImageBuffer(url: string, maxPx = 600): Promise<Buffer | null> {
  const resized = discordResizedUrl(url, maxPx);
  try {
    return await downloadBoundedBuffer(resized, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MaximeGPT/1.0)" },
      timeoutMs: 15_000,
    });
  } catch (err) {
    logger.error({ err }, "downloadImageBuffer error");
    return null;
  }
}

// ── Barcode detection (zbarimg — EAN/UPC/QR) ──────────────────────────────────

export async function detectBarcode(buffer: Buffer): Promise<string | null> {
  const tmpPath = `${tmpdir()}/food_barcode_${Date.now()}_${Math.random().toString(36).slice(2)}.png`;
  try {
    // Scale up to 1600px wide — zbarimg needs high resolution to decode barcodes reliably
    const sharp = (await import("sharp")).default;
    const meta = await sharp(buffer).metadata();
    const w = meta.width ?? 800;
    const upscaled = w < 1600
      ? await sharp(buffer).resize(1600, null, { kernel: "lanczos3" }).grayscale().toBuffer()
      : await sharp(buffer).grayscale().toBuffer();

    await writeFile(tmpPath, upscaled);

    // Simple flags: just raw output and quiet — let zbar use all symbologies
    const { stdout } = await execFileAsync(
      "zbarimg",
      ["--raw", "-q", tmpPath],
      { timeout: 10_000 },
    );

    // zbarimg outputs one code per line, take first digit-only EAN/UPC (8-14 digits)
    const code = stdout.trim().split("\n")
      .map((l) => l.trim())
      .find((l) => /^\d{8,14}$/.test(l)) ?? null;

    logger.info({ code, stdout: stdout.trim().slice(0, 100) }, "zbarimg output");
    return code;
  } catch (err) {
    logger.warn({ err }, "detectBarcode error");
    return null;
  } finally {
    await unlink(tmpPath).catch(() => null);
  }
}

async function preprocessForOcr(buffer: Buffer): Promise<Buffer> {
  try {
    const sharp = (await import("sharp")).default;
    return await sharp(buffer)
      .grayscale()
      .normalize()
      .sharpen({ sigma: 1.2 })
      .linear(1.3, -20)
      .toBuffer();
  } catch {
    return buffer;
  }
}

export async function ocrImageBuffer(buffer: Buffer): Promise<string> {
  const processed = await preprocessForOcr(buffer);
  const base = `${tmpdir()}/food_ocr_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const tmpPath = `${base}.png`;

  const PSM_MODES = ["3", "6", "11", "1"];

  try {
    await writeFile(tmpPath, processed);
    const results: string[] = [];

    for (const psm of PSM_MODES) {
      try {
        const { stdout } = await execFileAsync(
          "tesseract",
          [tmpPath, "stdout", "-l", "eng+fra", "--psm", psm],
          { timeout: 12_000 },
        );
        const text = stdout.trim();
        if (text) results.push(text);
      } catch { /* skip failed PSM mode */ }
    }

    if (results.length === 0) return "";

    // Pick the result with the most meaningful words
    const scored = results.map((r) => ({
      text: r,
      score: r.split(/\s+/).filter((w) => /[a-zA-ZÀ-ÿ]{2,}/.test(w)).length,
    }));
    scored.sort((a, b) => b.score - a.score);
    return scored[0]!.text;
  } catch (err) {
    logger.warn({ err }, "Tesseract OCR error");
    return "";
  } finally {
    await unlink(tmpPath).catch(() => null);
  }
}

function lineScore(line: string): number {
  // Count tokens that look like real words (3+ letters, no special chars)
  const realWords = line.split(/\s+/).filter((w) => /^[a-zA-ZÀ-ÿ]{3,}$/.test(w));
  const allTokens = line.split(/\s+/).filter(Boolean);
  if (allTokens.length === 0) return 0;
  return (realWords.length / allTokens.length) * realWords.length;
}

export function extractProductQuery(ocrText: string): string | null {
  if (!ocrText) return null;

  const lines = ocrText
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => {
      if (l.length < 2) return false;
      // Must contain at least one letter sequence (3+)
      if (!/[a-zA-ZÀ-ÿ]{3,}/.test(l)) return false;
      // Reject pure numbers/units lines
      if (/^\d[\d\s,.%kKgGmMlL°]*$/.test(l)) return false;
      // Reject lines with too many special characters (price tags, garbled OCR)
      const specialRatio = (l.match(/[^a-zA-ZÀ-ÿ0-9\s]/g) ?? []).length / l.length;
      if (specialRatio > 0.35) return false;
      // Reject lines that are mostly 1-2 char tokens (garbled OCR noise like "mm TN E")
      const tokens = l.split(/\s+/).filter(Boolean);
      const shortTokens = tokens.filter((w) => w.length <= 2).length;
      if (tokens.length >= 3 && shortTokens / tokens.length > 0.6) return false;
      return true;
    });

  if (lines.length === 0) return null;

  // Pick the two highest-scoring lines (most real words)
  const scored = lines
    .map((l) => ({ line: l, score: lineScore(l) }))
    .filter((x) => x.score >= 0.3)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;

  const query = scored.slice(0, 2).map((x) => x.line).join(" ")
    .replace(/\s+/g, " ").trim().slice(0, 100);
  return query.length >= 3 ? query : null;
}

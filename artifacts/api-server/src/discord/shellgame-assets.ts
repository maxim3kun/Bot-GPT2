/** Assets d'animation Shell Game : sélection aléatoire, chargement GIF et commande de test admin. */

import { readFile, readdir } from "fs/promises";
import path from "path";
import { EmbedBuilder, type Message } from "discord.js";
import { logger } from "../lib/logger.js";
import { ASSET_BASE, FALLBACK_DURATION, type Difficulty } from "./shellgame-shared.js";

// ── Asset helpers ─────────────────────────────────────────────────────────────

interface AnimationMeta {
  winningCup: number;
  /** Total GIF duration in ms (intro + shuffle + final). */
  durationMs?: number;
}

export async function pickRandomAnimation(difficulty: Difficulty): Promise<{ dir: string; winningCup: number; durationMs: number }> {
  const diffDir = path.join(ASSET_BASE, difficulty);
  let folders: string[];
  try {
    const entries = await readdir(diffDir, { withFileTypes: true });
    folders = entries.filter(e => e.isDirectory()).map(e => e.name).sort();
  } catch {
    throw new Error(`Shell game assets not found at ${diffDir}. Run the asset generator.`);
  }
  if (folders.length === 0) throw new Error(`No animation folders found in ${diffDir}`);
  const chosen = folders[Math.floor(Math.random() * folders.length)]!;
  const dir = path.join(diffDir, chosen);
  const meta = JSON.parse(await readFile(path.join(dir, "metadata.json"), "utf8")) as AnimationMeta;
  return { dir, winningCup: meta.winningCup, durationMs: meta.durationMs ?? FALLBACK_DURATION[difficulty] };
}

export async function loadFile(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch {
    logger.warn({ path: filePath }, "Shell game asset not found");
    return null;
  }
}

// ── Animation test command ────────────────────────────────────────────────────

export async function handleAnimationTest(message: Message): Promise<void> {
  // Admin-only gate — prevents channel spam of 10 large GIFs by non-admins
  const member = (message as any).member;
  const isAdmin = member?.permissions?.has("Administrator") || member?.permissions?.has("ManageGuild");
  if (!isAdmin) {
    await message.reply("🔒 Only server admins can use `!animation test` (it sends 10 GIFs to this channel).");
    return;
  }

  const testBase = path.join(ASSET_BASE, "test");

  // Check if test assets exist
  try {
    await readdir(testBase);
  } catch {
    await message.reply(
      "❌ Test animations not found. Run the asset generator first:\n" +
      "```\nnode artifacts/api-server/scripts/generate-shellgame-assets.mjs\n```",
    );
    return;
  }

  await message.reply(
    "🎩 **Shell Game — Animation Style Test**\n" +
    "Here are all **10 animation styles**. Watch each one and reply with the number of your favourite! " +
    "Sending them now…",
  );

  for (let styleId = 1; styleId <= 10; styleId++) {
    const styleDir = path.join(testBase, `style${styleId}`);
    let meta: { name: string; description: string; durationMs: number } | null = null;

    try {
      meta = JSON.parse(await readFile(path.join(styleDir, "metadata.json"), "utf8"));
    } catch {
      // Style not generated yet — skip silently
      continue;
    }

    const gifBuf = await loadFile(path.join(styleDir, "animation.gif"));
    if (!gifBuf || !meta) continue;

    const seconds = (meta.durationMs / 1000).toFixed(1);

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`Style ${styleId} — ${meta.name}`)
      .setDescription(`*${meta.description}*\n\n⏱️ Duration: **${seconds}s**`)
      .setImage("attachment://animation.gif")
      .setFooter({ text: `Style ${styleId} of 10 • Reply with the number you want to keep!` });

    try {
      await (message.channel as any).send({
        embeds: [embed],
        files: [{ attachment: gifBuf, name: "animation.gif" }],
      });
    } catch (err) {
      logger.error({ err, styleId }, "handleAnimationTest: send failed");
    }

    // Small delay between messages to respect Discord rate limits
    await new Promise(r => setTimeout(r, 800));
  }

  await (message.channel as any).send(
    "✅ **All 10 styles shown!** Reply with the style number (1–10) you'd like to use as the default shuffle animation.",
  );
}

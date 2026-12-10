import { Message, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } from "discord.js";
import { logger } from "./lib/logger";
import { downloadBoundedBuffer } from "./lib/http-fetch.js";
import { LogoBrand, HARDCODED_BRANDS, loadBrandsWithCache } from "./discord/logo-brands";
import { getApprovedBrandsForTiers } from "./discord/logo-brand-store";
import { normalize, toSendable, type DiscordChannel } from "./games-shared.js";

// ─────────────────────────────────────────
// GUESS THE LOGO
// ─────────────────────────────────────────

// ── Logo brand pool (grows dynamically at runtime) ───────────────────────────
let logoBrandPool: LogoBrand[] = [...HARDCODED_BRANDS];
let dynamicBrandsLoaded = false;
let dynamicLoadPromise: Promise<void> | null = null;

function triggerDynamicLoad(): void {
  if (dynamicBrandsLoaded || dynamicLoadPromise) return;
  const token = process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
  if (!token) return;
  dynamicLoadPromise = loadBrandsWithCache(token).then((brands) => {
    logoBrandPool = [...HARDCODED_BRANDS, ...brands];
    dynamicBrandsLoaded = true;
    logger.info({ total: logoBrandPool.length, dynamic: brands.length }, "Logo brand pool loaded");
  }).catch((err) => {
    logger.warn({ err }, "Dynamic logo brand load failed — using hardcoded list only");
  });
}

// fire dynamic load on module init
triggerDynamicLoad();

type LogoDifficulty = "easy" | "medium" | "hard";

interface LogoGame {
  brand: LogoBrand;
  difficulty: LogoDifficulty;
  maxHints: number;
}

const activeLogoGames = new Map<string, LogoGame>();
const recentLogoBrands = new Map<string, Set<string>>();

const LOGO_DIFF_CONFIG: Record<LogoDifficulty, {
  tiers: number[];
  maxHints: number;
  timeMs: number;
  label: string;
  popularityLabel: string;
  color: number;
}> = {
  easy:   { tiers: [1],       maxHints: 3, timeMs: 90_000, label: "🟢 Easy",   popularityLabel: "World-famous brands",  color: 0x2ecc71 },
  medium: { tiers: [1, 2],    maxHints: 2, timeMs: 60_000, label: "🟡 Medium",  popularityLabel: "Well-known brands",    color: 0xf1c40f },
  hard:   { tiers: [1, 2, 3], maxHints: 0, timeMs: 45_000, label: "🔴 Hard", popularityLabel: "All brands, no hints", color: 0xe74c3c },
};

// ── Play Again button row ─────────────────────────────────────────────────────
function makePlayAgainRow(difficulty: LogoDifficulty): ActionRowBuilder<ButtonBuilder> {
  if (difficulty === "easy") {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("logo_again_easy")
        .setLabel("▶ Play Again (Easy)")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("logo_again_medium")
        .setLabel("⬆️ Next Level (Medium)")
        .setStyle(ButtonStyle.Primary),
    );
  }
  if (difficulty === "medium") {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("logo_again_easy").setLabel("🟢 Play (Easy)").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("logo_again_medium").setLabel("🟡 Play Again (Medium)").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("logo_again_hard").setLabel("🔴 Play (Hard)").setStyle(ButtonStyle.Danger),
    );
  }
  // hard
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("logo_again_medium").setLabel("🟡 Play (Medium)").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("logo_again_hard").setLabel("🔴 Play Again (Hard)").setStyle(ButtonStyle.Danger),
  );
}

function pickLogoToken(): string {
  return process.env["LOGO_DEV_PUBLIC_KEY"] ?? process.env["LOGO_DEV_TOKEN"] ?? "";
}

function buildLogoUrl(domain: string): string {
  const token = pickLogoToken();
  const base = `https://img.logo.dev/${domain}?size=200&format=png`;
  return token ? `${base}&token=${token}` : base;
}

async function fetchAndBlurLogo(url: string): Promise<Buffer | null> {
  try {
    const sharp = (await import("sharp")).default;
    const buf = await downloadBoundedBuffer(url, { timeoutMs: 10_000 });
    return await sharp(buf).blur(5).png().toBuffer();
  } catch (err) {
    logger.warn({ err }, "fetchAndBlurLogo failed — will use original URL");
    return null;
  }
}

function pickBrandForDifficulty(channelId: string, difficulty: LogoDifficulty): LogoBrand {
  const cfg = LOGO_DIFF_CONFIG[difficulty];

  // Prefer OCR-validated brands from MongoDB store; fall back to hardcoded list if store is empty
  let pool: LogoBrand[] = getApprovedBrandsForTiers(cfg.tiers as (1 | 2 | 3)[]);
  if (pool.length === 0) {
    pool = logoBrandPool.filter((b) => cfg.tiers.includes(b.tier) && !b.textLogo);
  }

  const recent = recentLogoBrands.get(channelId) ?? new Set();
  const fresh = pool.filter((b) => !recent.has(b.name));
  const source = fresh.length > 0 ? fresh : pool;
  const brand = source[Math.floor(Math.random() * source.length)]!;
  recent.add(brand.name);
  if (recent.size > Math.floor(pool.length / 2)) { recent.clear(); recent.add(brand.name); }
  recentLogoBrands.set(channelId, recent);
  return brand;
}

function isCorrectLogoBrand(guess: string, brand: LogoBrand): boolean {
  const norm = normalize(guess);
  return [brand.name, ...brand.aliases].some((a) => normalize(a) === norm);
}

// ── Core game loop — shared between message command and button replay ─────────
async function runLogoGame(channel: DiscordChannel, channelId: string, diffArg?: string): Promise<void> {
  if (activeLogoGames.has(channelId)) {
    await channel.send("🏷️ A game is already running here! Guess the logo or wait for it to end.");
    return;
  }

  if (!pickLogoToken()) {
    await channel.send("❌ Logo game is not configured. Ask a moderator to set `LOGO_DEV_PUBLIC_KEY` — use `!mode d'emploi` for instructions.");
    return;
  }

  const difficulty: LogoDifficulty = (["easy", "medium", "hard"].includes(diffArg ?? "") ? diffArg : "easy") as LogoDifficulty;
  const cfg = LOGO_DIFF_CONFIG[difficulty];
  const brand = pickBrandForDifficulty(channelId, difficulty);
  const game: LogoGame = { brand, difficulty, maxHints: cfg.maxHints };
  activeLogoGames.set(channelId, game);

  const logoUrl = buildLogoUrl(brand.domain);
  const blurredBuffer = await fetchAndBlurLogo(logoUrl);
  const makeAttachment = () => blurredBuffer ? new AttachmentBuilder(blurredBuffer, { name: "logo.png" }) : null;

  const storePool = getApprovedBrandsForTiers(cfg.tiers as (1 | 2 | 3)[]);
  const poolSize = storePool.length > 0
    ? storePool.length
    : logoBrandPool.filter((b) => cfg.tiers.includes(b.tier)).length;

  const buildEmbed = (hintsShown: string[]): EmbedBuilder => {
    const embed = new EmbedBuilder()
      .setTitle(`🏷️ GUESS THE LOGO — ${cfg.label} *(${cfg.popularityLabel})*`)
      .setImage(blurredBuffer ? "attachment://logo.png" : logoUrl)
      .setColor(cfg.color)
      .setFooter({
        text: cfg.maxHints > 0
          ? `${cfg.maxHints} hint${cfg.maxHints > 1 ? "s" : ""} available • ${cfg.timeMs / 1000}s • !guessthelogo stop to quit • ${poolSize} logos in pool`
          : `No hints • ${cfg.timeMs / 1000}s • !guessthelogo stop to quit • ${poolSize} logos in pool`,
      });

    if (hintsShown.length === 0) {
      embed.setDescription(
        cfg.maxHints > 0
          ? "🔍 Which brand does this logo belong to?\nType your answer — wrong answers unlock hints!"
          : "🔍 Which brand does this logo belong to?\nHard mode — no hints, good luck! 😈"
      );
    } else {
      embed.setDescription(
        "🔍 Which brand does this logo belong to?\n\n" +
        hintsShown.map((h, i) => `💡 **Hint ${i + 1}:** ${h}`).join("\n")
      );
    }
    return embed;
  };

  const initFile = makeAttachment();
  await channel.send(initFile ? { embeds: [buildEmbed([])], files: [initFile] } : { embeds: [buildEmbed([])] });

  const hintsUsed: string[] = [];
  const playAgainRow = makePlayAgainRow(difficulty);

  try {
    while (true) {
      const collected = await channel.awaitMessages({
        filter: (m: Message) => !m.author.bot,
        max: 1,
        time: cfg.timeMs,
        errors: ["time"],
      });

      const reply = [...collected.values()][0];
      if (!reply) break;

      const text = reply.content.trim();

      if (
        normalize(text) === "!guessthelogo stop" || normalize(text) === "guessthelogo stop" ||
        normalize(text) === "!logo stop" || normalize(text) === "logo stop"
      ) {
        await channel.send({
          embeds: [new EmbedBuilder()
            .setColor(0x95a5a6)
            .setTitle("🏳️ Game abandoned!")
            .setDescription(`The logo was **${brand.name}** — ${brand.category} ${brand.country.split(" ")[0] ?? ""}`)
            .setThumbnail(logoUrl)],
          components: [playAgainRow],
        });
        break;
      }

      if (isCorrectLogoBrand(text, brand)) {
        const hintsLabel =
          hintsUsed.length === 0
            ? "with no hints at all — incredible! 🤯"
            : hintsUsed.length === 1
            ? "with only 1 hint"
            : `with ${hintsUsed.length} hints`;

        const score = cfg.maxHints + 1 - hintsUsed.length;
        const stars = "⭐".repeat(Math.max(1, score));

        const embed = new EmbedBuilder()
          .setColor(0x2ecc71)
          .setTitle(`✅ ${reply.author.displayName} got it!`)
          .setDescription(
            `The logo was **${brand.name}** ${hintsLabel}!\n` +
            `**Category:** ${brand.category} ${brand.country.split(" ")[0] ?? ""}\n` +
            `**Score:** ${stars} (${score}/${cfg.maxHints + 1})`
          )
          .setThumbnail(logoUrl);

        await channel.send({ embeds: [embed], components: [playAgainRow] });
        break;
      }

      // Wrong answer
      const nextHint = brand.hints[hintsUsed.length];
      if (!nextHint || hintsUsed.length >= cfg.maxHints) {
        await channel.send({
          embeds: [new EmbedBuilder()
            .setColor(0xe74c3c)
            .setTitle("❌ No more hints!")
            .setDescription(`The logo was **${brand.name}** — ${brand.category} ${brand.country.split(" ")[0] ?? ""}\nBetter luck next time!`)
            .setThumbnail(logoUrl)],
          components: [playAgainRow],
        });
        break;
      }

      hintsUsed.push(nextHint);
      const hintFile = makeAttachment();
      await channel.send(hintFile ? { embeds: [buildEmbed(hintsUsed)], files: [hintFile] } : { embeds: [buildEmbed(hintsUsed)] });
    }
  } catch {
    await channel.send({
      embeds: [new EmbedBuilder()
        .setColor(0xe74c3c)
        .setTitle("⏱️ Time's up!")
        .setDescription(`The logo was **${brand.name}** — ${brand.category} ${brand.country.split(" ")[0] ?? ""}`)
        .setThumbnail(logoUrl)],
      components: [playAgainRow],
    });
  } finally {
    activeLogoGames.delete(channelId);
  }
}

export async function playGuessLogo(message: Message, diffArg?: string): Promise<void> {
  const channel = toSendable(message.channel);
  if (!channel) return;
  await runLogoGame(channel, message.channelId, diffArg);
}

export async function startLogoGameFromButton(
  channel: Message["channel"],
  channelId: string,
  diffArg?: string,
): Promise<void> {
  const ch = toSendable(channel);
  if (!ch) return;
  await runLogoGame(ch, channelId, diffArg);
}

export function stopGuessLogo(channelId: string): boolean {
  return activeLogoGames.delete(channelId);
}

export function isLogoActive(channelId: string): boolean {
  return activeLogoGames.has(channelId);
}

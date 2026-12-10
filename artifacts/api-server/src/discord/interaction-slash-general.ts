import { EmbedBuilder } from "discord.js";
import { logger } from "../lib/logger";
import { downloadBoundedBuffer } from "../lib/http-fetch.js";
import { getPrefix } from "./prefix-store";
import { getEffectiveLanguage } from "./effective-language.js";
import { type HelpLanguage, sendHelpPaginator } from "./help-builders.js";
import { handleDefine } from "./define.js";
import { handleQrCreate } from "./qrcode.js";
import { toggleEcho } from "./echo.js";
import { handlePokemon } from "./pokemon.js";
import { sendGeneratedImage } from "./image-command.js";
import { handleTransportSearch } from "./transport-menu.js";
import { handlePollCommand } from "./poll.js";
import { getAiResponseLanguage } from "./ai-conversation-history.js";
import type { SlashCommandContext } from "./interaction-context.js";

// General slash commands: transport search, poll, help, image generation,
// dictionary, QR codes, echo, Pokédex and say.
// Extracted from the slash command switch without behaviour changes;

export async function handleSlashGeneralCommand(ctx: SlashCommandContext): Promise<boolean> {
  const { interaction, fakeMsg, responseLang } = ctx;
  switch (interaction.commandName) {
    case "bus": {
      const city = interaction.options.getString("ville", true);
      await handleTransportSearch(fakeMsg, { place: city, territory: "fr", mode: "bus" },
        responseLang, getPrefix(interaction.guildId));
      break;
    }

    case "poll":
      await handlePollCommand(fakeMsg, [
        interaction.options.getString("question", true), "|", interaction.options.getString("choices", true),
      ], responseLang);
      break;

    case "help": {
      const lang = (interaction.options.getString("lang") ?? responseLang) as HelpLanguage;
      await sendHelpPaginator(interaction, lang);
      break;
    }

    case "image": {
      const desc = interaction.options.getString("description", true);
      const imageLanguage = getAiResponseLanguage(
        interaction.user.id,
        desc,
        getEffectiveLanguage(interaction.guildId, interaction.user.id),
      );
      await sendGeneratedImage(fakeMsg, desc, imageLanguage);
      break;
    }

    case "define": {
      const word = interaction.options.getString("word", true);
      await handleDefine(word, interaction.locale, (opts) => interaction.editReply(opts as Parameters<typeof interaction.editReply>[0]));
      break;
    }

    case "qr": {
      const text = interaction.options.getString("text");
      const image = interaction.options.getAttachment("image");
      if (image) {
        if (!image.contentType?.startsWith("image/")) {
          await interaction.editReply("❌ Please attach a valid image file.");
          break;
        }
        try {
          const jsQRMod = await import("jsqr");
          const jsQR = (jsQRMod as unknown as { default: typeof import("jsqr").default }).default ?? jsQRMod;
          const sharpMod = (await import("sharp")).default;
          const buf = await downloadBoundedBuffer(image.url, { timeoutMs: 15_000 });
          const { data, info } = await sharpMod(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
          const code = (jsQR as (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null)(
            new Uint8ClampedArray(data), info.width, info.height,
          );
          if (!code) {
            const loc = interaction.locale;
            await interaction.editReply(loc.startsWith("fr") ? "❌ Aucun QR code trouvé dans l'image." : loc.startsWith("es") ? "❌ No se encontró ningún código QR." : "❌ No QR code found in the image.");
          } else {
            const embed = new EmbedBuilder().setColor(0x57f287).setTitle("✅ QR Code detected")
              .addFields({ name: "Content", value: `\`\`\`${code.data.slice(0, 1000)}\`\`\`` });
            await interaction.editReply({ embeds: [embed] });
          }
        } catch (err) {
          logger.error({ err }, "QR read slash error");
          await interaction.editReply("❌ Could not read the image.");
        }
      } else if (text) {
        await handleQrCreate(text, interaction.locale, (opts) => interaction.editReply(opts as Parameters<typeof interaction.editReply>[0]));
      } else {
        const loc = interaction.locale;
        await interaction.editReply(loc.startsWith("fr")
          ? "📷 Fournis un **texte** à encoder OU joins une **image** à lire."
          : loc.startsWith("es")
            ? "📷 Proporciona un **texto** OU adjunta una **imagen** para leer."
            : "📷 Provide **text** to encode OR attach an **image** to read.");
      }
      break;
    }

    case "echo": {
      if (!interaction.guildId) { await interaction.editReply("❌ Server only."); break; }
      const result = toggleEcho(interaction.guildId, interaction.channelId);
      await interaction.deleteReply().catch(() => null);
      await interaction.followUp({ content: result, ephemeral: true });
      break;
    }

    case "pokemon": {
      const pokeName = interaction.options.getString("name", true);
      await handlePokemon(pokeName, responseLang, (opts) => interaction.editReply(opts as Parameters<typeof interaction.editReply>[0]));
      break;
    }

    case "say": {
      const text = interaction.options.getString("text", true);
      if (interaction.channel && "send" in interaction.channel) {
        await (interaction.channel as import("discord.js").TextChannel).send(text);
        await interaction.deleteReply().catch(() => null);
      } else {
        await interaction.editReply(text);
      }
      break;
    }
    default:
      return false;
  }
  return true;
}

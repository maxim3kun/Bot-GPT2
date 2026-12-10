import { handleNewCommand } from "./new-commands";
import { handleDefine } from "./define.js";
import { handleQrCreate, handleQrRead } from "./qrcode.js";
import { startEcho, stopEcho } from "./echo.js";
import { handlePokemon } from "./pokemon.js";
import { handleWelcomeCommand } from "./welcome.js";
import { handleScheduleCommand } from "./schedule.js";
import { handlePrivateAgendaCommand, handlePrivateTimerCommand } from "./private-agenda.js";
import { type PrefixCommandContext } from "./message-handler-context.js";

// New commands, dictionary, QR code, echo, Pokédex, welcome, schedule and
// private agenda/timer prefixed commands. Extracted from the messageCreate
// command switch without behaviour changes.

export async function handleUtilitiesPrefixCommand(ctx: PrefixCommandContext): Promise<boolean> {
  const { message, guildPrefix, responseLang, command, args } = ctx;
  switch (command) {
    // ── New commands (beta) ───────────────────────────────────────────────
    case "new": {
      await handleNewCommand(message, args, guildPrefix);
      return true;
    }

    // ── Dictionary ────────────────────────────────────────────────────────
    case "define":
    case "dict":
    case "dictionary": {
      const word = args.join(" ");
      const locale = message.guild?.preferredLocale ?? "en-US";
      await handleDefine(word, locale, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
      return true;
    }

    // ── QR Code ───────────────────────────────────────────────────────────
    case "qr": {
      const locale = message.guild?.preferredLocale ?? "en-US";
      const attachment = message.attachments.first();
      if (attachment) {
        await handleQrRead(message, locale);
      } else {
        const text = args.join(" ");
        await handleQrCreate(text, locale, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
      }
      return true;
    }

    // ── Echo ──────────────────────────────────────────────────────────────
    case "echo":
    case "écho": {
      if (!message.guildId) return true;
      if (args[0]?.toLowerCase() === "stop") {
        await message.reply(stopEcho(message.guildId, message.channelId));
      } else {
        await message.reply(startEcho(message.guildId, message.channelId));
      }
      return true;
    }

    // ── Pokédex ───────────────────────────────────────────────────────────
    case "pokemon":
    case "pokedex":
    case "dex": {
      const pokeName = args.join(" ");
      await handlePokemon(pokeName, responseLang, (opts) => message.reply(opts as Parameters<typeof message.reply>[0]));
      return true;
    }

    // ── Welcome ───────────────────────────────────────────────────────────
    case "welcome": {
      await handleWelcomeCommand(message, args);
      return true;
    }

    // ── Schedule ──────────────────────────────────────────────────────────
    case "schedule":
    case "sched": {
      await handleScheduleCommand(message, args);
      return true;
    }

    // ── Private agenda and timers ──────────────────────────────────────────
    case "agenda":
    case "calendar": {
      await handlePrivateAgendaCommand(message, args, guildPrefix);
      return true;
    }
    case "timer": {
      await handlePrivateTimerCommand(message, args, guildPrefix);
      return true;
    }
    default:
      return false;
  }
  return false;
}

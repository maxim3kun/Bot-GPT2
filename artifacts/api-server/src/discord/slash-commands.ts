// Agrégat des définitions de commandes slash, dans l'ordre d'enregistrement d'origine.
import { GENERAL_SLASH_COMMANDS } from "./slash-commands-general.js";
import { PROFILE_SLASH_COMMANDS } from "./slash-commands-profile.js";
import { MUSIC_SLASH_COMMANDS } from "./slash-commands-music.js";
import { TRANSPORT_SLASH_COMMANDS } from "./slash-commands-transport.js";
import { VOICE_SLASH_COMMANDS } from "./slash-commands-voice.js";
import { FUN_SLASH_COMMANDS } from "./slash-commands-fun.js";
import { QUEST_SLASH_COMMANDS } from "./slash-commands-quest.js";
import { TOOL_SLASH_COMMANDS } from "./slash-commands-tools.js";
import { CRYPTO_SLASH_COMMANDS } from "./slash-commands-crypto.js";
import { ADMIN_SLASH_COMMANDS_DEFINITIONS } from "./slash-commands-admin.js";
import { CASINO_SLASH_COMMANDS } from "./slash-commands-casino.js";

export const SLASH_COMMANDS = [
  ...GENERAL_SLASH_COMMANDS,
  ...PROFILE_SLASH_COMMANDS,
  ...MUSIC_SLASH_COMMANDS,
  ...TRANSPORT_SLASH_COMMANDS,
  ...VOICE_SLASH_COMMANDS,
  ...FUN_SLASH_COMMANDS,
  ...QUEST_SLASH_COMMANDS,
  ...TOOL_SLASH_COMMANDS,
  ...CRYPTO_SLASH_COMMANDS,
  ...ADMIN_SLASH_COMMANDS_DEFINITIONS,
  ...CASINO_SLASH_COMMANDS,
] as const;

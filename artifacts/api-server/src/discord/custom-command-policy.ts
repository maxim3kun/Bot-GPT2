export const CUSTOM_COMMAND_MAX_COUNT = 50;
export const CUSTOM_COMMAND_RESPONSE_MAX_LENGTH = 1_500;

export type CustomCommandAction =
  | { kind: "game"; game: "minesweeper"; difficulty: "easy" | "medium" | "hard" }
  | { kind: "game"; game: "connect4" | "guess_number" }
  | { kind: "announcement"; content: string };

export type BotCustomCommand =
  | { name: string; type: "text"; response: string; enabled: boolean }
  | { name: string; type: "action"; action: CustomCommandAction; enabled: boolean };

export type BotCustomCommandInput =
  | { name: string; type?: "text"; response: string; enabled?: boolean }
  | { name: string; type: "action"; action: CustomCommandAction; enabled?: boolean };

const RESERVED_COMMAND_NAMES = new Set([
  "custom", "new", "admin", "panel", "server", "serveur", "meteo", "weather", "transport", "transports", "bus", "metro", "tram", "train",
  "trajet", "itineraire", "favoris", "favorites", "persona", "crypto", "status", "artist", "yttest",
  "welcome", "schedule", "sched", "define", "dict", "qr", "echo", "pokemon", "pokedex", "dex",
  "agenda", "calendar", "timer", "poll", "quest", "profile", "casino", "dm", "prefix", "suggest", "unblock",
  "join", "leave", "voice", "subtitles", "pause", "resume", "stop", "skip", "queue", "np", "nowplaying",
  "radio", "youtube", "yt", "image", "music", "credits", "balance", "birthday", "playlist", "shazam",
  "help", "aide", "hello", "bonjour", "salut", "hi", "say", "compliment", "joke", "encouragement", "cheer", "hug",
  "8ball", "dice", "roll", "conspiracy", "minesweeper", "mine", "geo", "trivia", "guessnumber", "guess", "connect4",
  "guessthelogo", "guesslogo", "devinelelogo", "ai", "ia", "ask", "battle", "guide", "instruction", "gemini",
  "shellgame", "fortune", "hangman", "pendu", "tierlist", "tier", "blindtest", "musicquiz", "milliongame", "million",
  "roulette", "blackjack", "shop", "inventory", "buy", "equip", "unequip", "memory", "remember", "forget",
  "corrections", "persona", "weather", "meteo", "transport", "trajet", "itineraire", "journey", "favorites",
  "welcome", "schedule", "announcement", "poll", "sondage", "shell", "config", "settings", "setup", "dm",
  "admin", "panel", "server", "serveur", "unblock", "recherche", "search", "start", "stop", "next", "current",
  "nrj", "fun", "skyrock", "franceinter", "franceinfo", "musique", "fip", "mouv", "culture", "ouifm",
  "nostalgie", "rtl", "rtl2", "evasion", "sanef", "los40", "cadena100", "m80", "dial", "rock_es",
  "cope", "capital", "heart", "radiox", "classicfm", "smooth", "kexp", "groove", "lush", "defcon",
  "jazz", "hits90s", "hits2000s", "hiphop",
]);

const validDifficulties = ["easy", "medium", "hard"] as const;

export function parseCustomCommandAction(value: unknown): CustomCommandAction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate["kind"] === "game") {
    if (candidate["game"] === "minesweeper" &&
      Object.keys(candidate).every((key) => ["kind", "game", "difficulty"].includes(key)) &&
      validDifficulties.includes(candidate["difficulty"] as typeof validDifficulties[number])) {
      return { kind: "game", game: "minesweeper", difficulty: candidate["difficulty"] as typeof validDifficulties[number] };
    }
    if ((candidate["game"] === "connect4" || candidate["game"] === "guess_number") &&
      Object.keys(candidate).every((key) => ["kind", "game"].includes(key))) {
      return { kind: "game", game: candidate["game"] };
    }
    return null;
  }
  if (candidate["kind"] === "announcement" &&
    Object.keys(candidate).every((key) => ["kind", "content"].includes(key))) {
    const content = normalizeCustomCommandResponse(String(candidate["content"] ?? ""));
    return content ? { kind: "announcement", content } : null;
  }
  return null;
}

export function parseCustomCommandActionDefinition(value: string): BotCustomCommandInput | null {
  const firstSeparator = value.indexOf("|");
  const secondSeparator = firstSeparator < 0 ? -1 : value.indexOf("|", firstSeparator + 1);
  if (firstSeparator < 0) return null;
  const name = normalizeCustomCommandName(value.slice(0, firstSeparator));
  const actionType = value.slice(firstSeparator + 1, secondSeparator < 0 ? undefined : secondSeparator).trim().toLowerCase();
  const parameters = secondSeparator < 0 ? "" : value.slice(secondSeparator + 1).trim();
  if (!name) return null;

  if (actionType === "minesweeper" || actionType === "demineur") {
    const difficulty = parameters.toLowerCase();
    if (!validDifficulties.includes(difficulty as typeof validDifficulties[number])) return null;
    return { name, type: "action", action: { kind: "game", game: "minesweeper", difficulty: difficulty as typeof validDifficulties[number] }, enabled: true };
  }
  if (actionType === "connect4" || actionType === "puissance4") {
    return parameters ? null : { name, type: "action", action: { kind: "game", game: "connect4" }, enabled: true };
  }
  if (actionType === "guessnumber" || actionType === "devine-nombre") {
    return parameters ? null : { name, type: "action", action: { kind: "game", game: "guess_number" }, enabled: true };
  }
  if (actionType === "announce" || actionType === "annonce") {
    const content = normalizeCustomCommandResponse(parameters);
    return content ? { name, type: "action", action: { kind: "announcement", content }, enabled: true } : null;
  }
  return null;
}

export function isReservedCustomCommandName(value: string, additionalNames: Iterable<string> = []): boolean {
  const name = normalizeCustomCommandName(value);
  return !name || RESERVED_COMMAND_NAMES.has(name) ||
    [...additionalNames].some((reserved) => normalizeCustomCommandName(reserved) === name);
}

export function parseNaturalCustomCommandRequest(text: string): BotCustomCommandInput | null {
  const normalized = text.trim().replace(/\s+/g, " ");
  const requestMatch = normalized.match(
    /^(?:(?:s['’]il te pla[iî]t|please)\s+)?(?:peux-tu\s+|pourrais-tu\s+|can you\s+)?(?:cr[eé]e(?:r)?|ajoute(?:r)?|enregistre(?:r)?|create|add)\s+(?:moi\s+)?(?:une?\s+)?(?:nouvelle?\s+)?commande\s+!?([a-z][a-z0-9_-]{0,31})\s+(.+)$/iu,
  );
  if (requestMatch?.[1] && requestMatch[2]) {
    if (["qui", "that", "repond", "répond", "dit", "affiche", "envoie"].includes(requestMatch[1].toLowerCase())) return null;
    const name = normalizeCustomCommandName(requestMatch[1]);
    const request = requestMatch[2].trim();
    if (!name) return null;

    const announcement = request.match(/^(?:qui\s+)?(?:publie|annonce|post|publishes|announces)\s+(.+)$/iu);
    if (announcement?.[1]) {
      const content = normalizeCustomCommandResponse(unwrapQuotedText(announcement[1]));
      return content ? { name, type: "action", action: { kind: "announcement", content }, enabled: true } : null;
    }

    const game = request.match(/^(?:qui\s+)?(?:lance|d[eé]marre|start|launch)\s+(?:(?:une?\s+partie\s+(?:de|du))\s+)?(.+)$/iu);
    if (game?.[1]) {
      const parsedGame = parseNaturalGameAction(game[1]);
      return parsedGame ? { name, type: "action", action: parsedGame, enabled: true } : null;
    }
  }

  const match = normalized.match(
    /^(?:(?:s['’]il te pla[iî]t|please)\s+)?(?:peux-tu\s+|pourrais-tu\s+|can you\s+)?(?:cr[eé]e(?:r)?|ajoute(?:r)?|enregistre(?:r)?|create|add)\s+(?:moi\s+)?(?:une?\s+)?(?:nouvelle?\s+)?commande\s+!?([a-z][a-z0-9_-]{0,31})\s+(?:qui\s+(?:r[eé]pond|dit|affiche|envoie)|(?:r[eé]pond|dit|affiche|envoie)|that\s+(?:replies|says|responds))\s+(.+)$/iu,
  );
  if (!match?.[1] || !match[2]) return null;
  const name = normalizeCustomCommandName(match[1]);
  const response = normalizeCustomCommandResponse(unwrapQuotedText(match[2]));
  return name && response ? { name, type: "text", response, enabled: true } : null;
}

function unwrapQuotedText(value: string): string {
  const text = value.trim();
  const quotePairs: Array<[string, string]> = [["«", "»"], ["“", "”"], ["\"", "\""], ["'", "'"]];
  for (const [open, close] of quotePairs) {
    if (text.startsWith(open) && text.endsWith(close) && text.length >= open.length + close.length) {
      return text.slice(open.length, -close.length).trim();
    }
  }
  return text;
}

function parseNaturalGameAction(value: string): CustomCommandAction | null {
  const text = value.trim().replace(/[.!?]+$/u, "");
  const difficultyMatch = text.match(/\s+(?:en\s+|mode\s+|niveau\s+)?(facile|moyen|moyenne|difficile|easy|medium|hard)$/iu);
  const difficultyText = difficultyMatch?.[1]?.toLowerCase();
  const difficulty = !difficultyText || /^(?:facile|easy)$/u.test(difficultyText) ? "easy"
    : /^(?:difficile|hard)$/u.test(difficultyText) ? "hard" : "medium";
  const game = difficultyMatch ? text.slice(0, difficultyMatch.index).trim() : text;
  if (/^(?:le\s+)?(?:d[eé]mineur|minesweeper)$/iu.test(game))
    return { kind: "game", game: "minesweeper", difficulty };
  if (difficultyText) return null;
  if (/^(?:le\s+)?(?:puissance\s*4|connect\s*4|connect4)$/iu.test(game))
    return { kind: "game", game: "connect4" };
  if (/^(?:le\s+)?(?:jeu\s+)?(?:devine\s+(?:le\s+)?nombre|guess\s*number)$/iu.test(game))
    return { kind: "game", game: "guess_number" };
  return null;
}

/* Legacy text commands are parsed as a fixed reply, never as executable input. */
export function parseCustomCommandDefinition(value: string): BotCustomCommandInput | null {
  const separator = value.indexOf("|");
  if (separator < 0) return null;
  const name = normalizeCustomCommandName(value.slice(0, separator));
  const response = normalizeCustomCommandResponse(value.slice(separator + 1));
  return name && response ? { name, type: "text", response, enabled: true } : null;
}

export function parseAiCustomCommandArgs(args: string[]): string[] | null {
  const first = args[0]?.toLowerCase();
  const second = args[1]?.toLowerCase();
  const commandAliases = new Set(["command", "commands", "commande", "commandes"]);

  if (first && commandAliases.has(first)) {
    return args.slice(1).length ? args.slice(1) : ["help"];
  }
  if (["create", "add", "ajouter", "cree", "crée"].includes(first ?? "") && commandAliases.has(second ?? "")) {
    return [first === "add" || first === "ajouter" ? "create" : first === "cree" || first === "crée" ? "create" : first!, ...args.slice(2)];
  }
  return null;
}

export function normalizeCustomCommandName(value: string): string | null {
  const name = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,31}$/.test(name) ? name : null;
}

export function normalizeCustomCommandResponse(value: string): string | null {
  const response = value.trim();
  if (!response || response.length > CUSTOM_COMMAND_RESPONSE_MAX_LENGTH) return null;
  return response;
}

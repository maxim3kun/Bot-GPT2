export const CUSTOM_COMMAND_MAX_COUNT = 50;
export const CUSTOM_COMMAND_RESPONSE_MAX_LENGTH = 1_500;

export interface BotCustomCommand {
  name: string;
  response: string;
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

export function parseCustomCommandDefinition(value: string): BotCustomCommand | null {
  const separator = value.indexOf("|");
  if (separator < 0) return null;
  const name = normalizeCustomCommandName(value.slice(0, separator));
  const response = normalizeCustomCommandResponse(value.slice(separator + 1));
  return name && response ? { name, response } : null;
}

// Façade commandes slash : ré-exporte l'API publique des modules slash-commands-* et slash-registration (voir README).
export { SLASH_COMMANDS } from "./slash-commands.js";
export { mergePrimaryEntryPointCommand, registerSlashCommands } from "./slash-registration.js";

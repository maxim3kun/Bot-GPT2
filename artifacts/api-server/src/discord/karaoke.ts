// Façade karaoke : ré-exporte l’API publique des modules karaoke-* (voir README).
export {
  setKaraokeOffset,
  getGuildKaraokeSource,
  setGuildKaraokeSource,
  stopKaraokeSession,
  isKaraokeActive,
} from "./karaoke-state.js";
export { stopKaraoke, startKaraoke } from "./karaoke-commands.js";

// Catalogue des stations radio (intégrées et personnalisées), liste paginée et résolution de station.
import { type UserLang } from "./user-lang-store.js";
import { customStationsCol } from "../lib/db.js";
import { logger } from "../lib/logger";
import { EmbedBuilder } from "discord.js";

export const RADIO_COMMAND_COPY: Record<UserLang, { missing: string; suggestions: string; fullList: string }> = {
  en: { missing: "No station found for", suggestions: "Station not found. Did you mean:", fullList: "Full list" },
  fr: { missing: "Aucune station trouvée pour", suggestions: "Station introuvable. Tu voulais dire :", fullList: "Liste complète" },
  es: { missing: "No se encontró ninguna emisora para", suggestions: "Emisora no encontrada. ¿Querías decir:", fullList: "Lista completa" },
  de: { missing: "Kein Sender gefunden für", suggestions: "Sender nicht gefunden. Meintest du:", fullList: "Vollständige Liste" },
  pt: { missing: "Nenhuma estação encontrada para", suggestions: "Estação não encontrada. Você quis dizer:", fullList: "Lista completa" },
  it: { missing: "Nessuna stazione trovata per", suggestions: "Stazione non trovata. Intendevi:", fullList: "Elenco completo" },
  ja: { missing: "次のラジオ局は見つかりませんでした：", suggestions: "ラジオ局が見つかりません。こちらのことですか？", fullList: "全一覧" },
  nl: { missing: "Geen station gevonden voor", suggestions: "Station niet gevonden. Bedoelde je:", fullList: "Volledige lijst" },
  ru: { missing: "Станция не найдена:", suggestions: "Станция не найдена. Возможно, вы имели в виду:", fullList: "Полный список" },
  pl: { missing: "Nie znaleziono stacji dla", suggestions: "Nie znaleziono stacji. Czy chodziło Ci o:", fullList: "Pełna lista" },
  tr: { missing: "Şu istasyon bulunamadı:", suggestions: "İstasyon bulunamadı. Şunu mu demek istedin:", fullList: "Tam liste" },
};

// ── Custom stations (admin-added, persisted in MongoDB) ───────────────────────

export interface RadioStation {
  name: string;
  url: string;
  emoji: string;
  genre: string;
  lang: "fr" | "es" | "en";
}

export const customStations = new Map<string, RadioStation>();

export async function loadCustomStations(): Promise<void> {
  if (!customStationsCol) return;
  try {
    const docs = await customStationsCol.find({}).toArray();
    for (const doc of docs) {
      customStations.set(doc._id, {
        name: doc.name,
        url: doc.url,
        emoji: doc.emoji,
        genre: doc.genre,
        lang: doc.lang,
      });
    }
    if (docs.length > 0) logger.info({ count: docs.length }, "Custom radio stations loaded");
  } catch (err) {
    logger.error({ err }, "Failed to load custom radio stations");
  }
}

export async function addCustomRadio(
  key: string,
  name: string,
  url: string,
  emoji: string,
  genre: string,
  lang: "fr" | "es" | "en",
  addedBy: string,
): Promise<void> {
  customStations.set(key, { name, url, emoji, genre, lang });
  if (!customStationsCol) return;
  try {
    await customStationsCol.replaceOne(
      { _id: key },
      { name, url, emoji, genre, lang, addedBy, addedAt: new Date() },
      { upsert: true },
    );
  } catch (err) {
    logger.error({ err, key }, "Failed to save custom station to DB");
  }
}

export async function removeCustomRadio(key: string): Promise<boolean> {
  if (!customStations.has(key)) return false;
  customStations.delete(key);
  if (!customStationsCol) return true;
  try {
    await customStationsCol.deleteOne({ _id: key });
  } catch (err) {
    logger.error({ err, key }, "Failed to delete custom station from DB");
  }
  return true;
}

// ── Radio station list ────────────────────────────────────────────────────────

export const RADIO_STATIONS: Record<string, { name: string; url: string; emoji: string; genre: string; lang: "fr" | "es" | "en" }> = {
  // 🇫🇷 French
  nrj:         { name: "NRJ",            url: "https://cdn.nrjaudio.fm/audio1/fr/30001/mp3_128.mp3",               emoji: "🔥", genre: "Pop / Hits",              lang: "fr" },
  fun:         { name: "Fun Radio",      url: "https://icecast.rtl.fr/fun-1-44-128",                               emoji: "🎉", genre: "Dance / Electronic",       lang: "fr" },
  skyrock:     { name: "Skyrock",        url: "https://icecast.skyrock.net/s/natio_mp3_128k",                      emoji: "🎤", genre: "Hip-Hop / R&B",            lang: "fr" },
  franceinter: { name: "France Inter",   url: "https://icecast.radiofrance.fr/franceinter-midfi.mp3",              emoji: "🎙️", genre: "Culture / Talk",          lang: "fr" },
  franceinfo:  { name: "France Info",    url: "https://icecast.radiofrance.fr/franceinfo-midfi.mp3",               emoji: "📰", genre: "News / Info",              lang: "fr" },
  musique:     { name: "France Musique", url: "https://icecast.radiofrance.fr/francemusique-midfi.mp3",            emoji: "🎼", genre: "Classical",                lang: "fr" },
  fip:         { name: "FIP",            url: "https://icecast.radiofrance.fr/fip-midfi.mp3",                      emoji: "🎨", genre: "Éclectique / Jazz / World", lang: "fr" },
  mouv:        { name: "Mouv'",          url: "https://icecast.radiofrance.fr/mouv-midfi.mp3",                     emoji: "🎤", genre: "Hip-Hop / Urbain",          lang: "fr" },
  culture:     { name: "France Culture", url: "https://icecast.radiofrance.fr/franceculture-midfi.mp3",            emoji: "📚", genre: "Culture / Podcast",         lang: "fr" },
  ouifm:       { name: "OÜI FM",         url: "https://ouifm.ice.infomaniak.ch/ouifm-high.mp3",                    emoji: "🎸", genre: "Rock / Alternative",       lang: "fr" },
  nostalgie:   { name: "Nostalgie",      url: "https://cdn.nrjaudio.fm/audio1/fr/30601/mp3_128.mp3",              emoji: "🕰️", genre: "Oldies / French classics", lang: "fr" },
  rtl:         { name: "RTL",            url: "https://icecast.rtl.fr/rtl-1-44-128",                               emoji: "📡", genre: "Généraliste / Info",        lang: "fr" },
  rtl2:        { name: "RTL 2",          url: "https://icecast.rtl.fr/rtl2-1-44-128",                              emoji: "🔊", genre: "Rock / Pop",               lang: "fr" },
  evasion:     { name: "Évasion FM",     url: "https://stream.evasionfm.com/stream",                               emoji: "🌅", genre: "Variété / Détente",        lang: "fr" },
  sanef:       { name: "Sanef 107.7",    url: "https://sanef.ice.infomaniak.ch/sanef1077-nord.mp3",                 emoji: "🛣️", genre: "Info Trafic / Musique",     lang: "fr" },
  // 🇪🇸 Spanish
  los40:       { name: "Los 40",         url: "https://playerservices.streamtheworld.com/api/livestream-redirect/LOS40_SC.mp3",       emoji: "🔊", genre: "Pop / Hits",              lang: "es" },
  cadena100:   { name: "Cadena 100",     url: "https://streaming.cope.es/cope/cadena100/directo.mp3",              emoji: "💃", genre: "Pop / Dance",             lang: "es" },
  m80:         { name: "M80 Radio",      url: "https://playerservices.streamtheworld.com/api/livestream-redirect/M80RADIO_SC.mp3",    emoji: "🌟", genre: "Pop / Hits 80s-90s",      lang: "es" },
  dial:        { name: "Cadena Dial",    url: "https://playerservices.streamtheworld.com/api/livestream-redirect/CADENADIAL_SC.mp3",  emoji: "🎶", genre: "Spanish Pop / Romántica", lang: "es" },
  rock_es:     { name: "Rock FM",        url: "http://flucast31-h-cloud.flumotion.com/cope/rockfm-low.mp3",                    emoji: "🤘", genre: "Rock",                    lang: "es" },
  cope:        { name: "COPE",           url: "http://flucast28-h-cloud.flumotion.com/cope/net1.mp3",                          emoji: "📢", genre: "News / Talk",             lang: "es" },
  // 🇬🇧 English
  capital:     { name: "Capital FM",     url: "https://media-ice.musicradio.com/CapitalMP3",                        emoji: "🏙️", genre: "Pop / Dance Hits",        lang: "en" },
  heart:       { name: "Heart FM",       url: "https://media-ice.musicradio.com/HeartLondonMP3",                     emoji: "❤️", genre: "Easy Listening / Pop",    lang: "en" },
  radiox:      { name: "Radio X",        url: "https://media-ice.musicradio.com/RadioXManchesterMP3",               emoji: "📻", genre: "Rock / Indie",             lang: "en" },
  classicfm:   { name: "Classic FM",     url: "https://media-ice.musicradio.com/ClassicFMMP3",                      emoji: "🎼", genre: "Classical",                lang: "en" },
  smooth:      { name: "Smooth Radio",   url: "https://media-ice.musicradio.com/SmoothLondonMP3",                   emoji: "🌊", genre: "Soul / Smooth",            lang: "en" },
  kexp:        { name: "KEXP",           url: "https://kexp-mp3-128.streamguys1.com/kexp128.mp3",                   emoji: "🌍", genre: "Indie / Alternative",      lang: "en" },
  groove:      { name: "Groove Salad",   url: "http://ice3.somafm.com/groovesalad-128-mp3",                         emoji: "🌿", genre: "Ambient / Electronic",     lang: "en" },
  lush:        { name: "Lush",           url: "http://ice3.somafm.com/lush-128-mp3",                                emoji: "🌸", genre: "Pop / Chill",              lang: "en" },
  defcon:      { name: "DEF CON Radio",  url: "http://ice3.somafm.com/defcon-128-mp3",                              emoji: "🔒", genre: "Electronic / Hacker",      lang: "en" },
  jazz:        { name: "Jazz Radio",     url: "https://jazz.streamr.ru/jazz-64.mp3",                                emoji: "🎷", genre: "Jazz",                      lang: "en" },
  // 🌍 International / Genre
  hits90s:     { name: "90s Hits",       url: "https://streams.90s90s.de/90er/mp3-128/streams.90s90s.de/",          emoji: "💿", genre: "90s Pop / Rock",           lang: "en" },
  hits2000s:   { name: "2000s Hits",     url: "https://streams.90s90s.de/2000er/mp3-128/streams.90s90s.de/",        emoji: "📀", genre: "2000s Pop / R&B",          lang: "en" },
  hiphop:      { name: "Hip-Hop Radio",  url: "https://streams.90s90s.de/hiphop/mp3-128/streams.90s90s.de/",        emoji: "🎤", genre: "Hip-Hop",                   lang: "en" },
};

const RADIO_PAGES: { lang: "en" | "fr" | "es"; flag: string; label: string }[] = [
  { lang: "en", flag: "🇬🇧", label: "English" },
  { lang: "fr", flag: "🇫🇷", label: "French" },
  { lang: "es", flag: "🇪🇸", label: "Spanish" },
];

export function langToPage(lang?: string): 1 | 2 | 3 {
  if (lang === "fr") return 2;
  if (lang === "es") return 3;
  return 1;
}

export function buildRadioListEmbed(page: 1 | 2 | 3): EmbedBuilder {
  const { lang, flag, label } = RADIO_PAGES[page - 1]!;
  const color = lang === "fr" ? 0x5865f2 : lang === "es" ? 0xe74c3c : 0x1abc9c;
  const stations = Object.entries(RADIO_STATIONS).filter(([, s]) => s.lang === lang);
  const lines = stations.map(([key, s]) => `${s.emoji} \`${key}\` — **${s.name}** · *${s.genre}*`).join("\n");

  return new EmbedBuilder()
    .setTitle(`📻 Radio — ${flag} ${label}`)
    .setColor(color)
    .setDescription(lines)
    .setFooter({ text: `Page ${page}/3 · ⬅️ ➡️ to navigate · !radio <key> to play · !radio leave to stop` });
}

// ── Fuzzy station matching ────────────────────────────────────────────────────

function normalizeForSearch(s: string): string {
  return s.toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i]![j] = a[i - 1] === b[j - 1]
        ? dp[i - 1]![j - 1]!
        : 1 + Math.min(dp[i - 1]![j]!, dp[i]![j - 1]!, dp[i - 1]![j - 1]!);
    }
  }
  return dp[m]![n]!;
}

/**
 * Resolve a raw user input to a station key (built-in or custom).
 * Returns the key if found, or fuzzy suggestions when not found.
 */
export function resolveStation(input: string): { key: string } | { suggestions: string[] } {
  const norm = normalizeForSearch(input);
  if (!norm) return { suggestions: [] };

  // Exact match — built-in first, then custom
  for (const [key, station] of Object.entries(RADIO_STATIONS)) {
    if (normalizeForSearch(key) === norm || normalizeForSearch(station.name) === norm) {
      return { key };
    }
  }
  for (const [key, station] of customStations) {
    if (normalizeForSearch(key) === norm || normalizeForSearch(station.name) === norm) {
      return { key };
    }
  }

  // Fuzzy match across built-in + custom
  const scored: { key: string; score: number }[] = [];
  const allStations: [string, { name: string }][] = [
    ...Object.entries(RADIO_STATIONS),
    ...Array.from(customStations.entries()),
  ];
  for (const [key, station] of allStations) {
    const keyNorm  = normalizeForSearch(key);
    const nameNorm = normalizeForSearch(station.name);

    if (keyNorm.includes(norm) || norm.includes(keyNorm) ||
        nameNorm.includes(norm) || norm.includes(nameNorm)) {
      scored.push({ key, score: 0.9 });
      continue;
    }

    const distKey  = levenshtein(norm, keyNorm);
    const distName = levenshtein(norm, nameNorm);
    const dist     = Math.min(distKey, distName);
    const maxLen   = Math.max(norm.length, Math.min(keyNorm.length, nameNorm.length));
    const similarity = 1 - dist / maxLen;

    if (similarity >= 0.55 || dist <= 2) {
      scored.push({ key, score: similarity });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return { suggestions: scored.slice(0, 3).map(r => r.key) };
}

// ── Types ──────────────────────────────────────────────────────────────────────

export type HelpLanguage = "en" | "fr" | "es" | "de" | "pt" | "it" | "ja" | "nl" | "ru" | "pl" | "tr";
export type HelpPage = 1 | 2 | 3 | 4 | 5;
export const HELP_TOTAL_PAGES = 5;
export type HelpTopic =
  | "language" | "general" | "games" | "dj" | "music" | "radio" | "youtube" | "karaoke"
  | "playlist" | "voice" | "ai" | "quest" | "levels" | "birthday" | "guesslogo" | "tools"
  | "dictionary" | "qr" | "echo" | "pokemon" | "welcome" | "schedule" | "agenda" | "food" | "civic"
  | "tierlist" | "blindtest" | "milliongame" | "persona" | "memory" | "diagnostics" | "translation" | "meme" | "crypto";

export interface FavoriteCommand {
  id: string;
  page: HelpPage;
  command: string;
  frenchCommand?: string;
  topics: HelpTopic[];
}

export const FAVORITE_COMMANDS: FavoriteCommand[] = [
  { id: "say", page: 1, command: "!say", topics: ["general"] },
  { id: "poll", page: 1, command: "/poll", topics: ["general"] },
  { id: "profile", page: 1, command: "!profile", topics: ["general"] },
  { id: "website", page: 1, command: "!website", topics: ["general"] },
  { id: "image", page: 1, command: "!image", topics: ["general"] },
  { id: "transport", page: 1, command: "!transport", topics: ["ai"] },
  { id: "bus", page: 1, command: "!bus", topics: ["ai"] },
  { id: "metro", page: 1, command: "!metro", topics: ["ai"] },
  { id: "train", page: 1, command: "!train", topics: ["ai"] },
  { id: "favorites", page: 1, command: "!favorites", frenchCommand: "!favoris", topics: ["ai"] },
  { id: "joke", page: 1, command: "!joke", topics: ["general"] },
  { id: "compliment", page: 1, command: "!compliment", topics: ["general"] },
  { id: "hug", page: 1, command: "!hug", topics: ["general"] },
  { id: "encouragement", page: 1, command: "!encouragement", topics: ["general"] },
  { id: "8ball", page: 1, command: "!8ball", topics: ["general"] },
  { id: "dice", page: 1, command: "!dice", topics: ["general"] },
  { id: "birthday", page: 1, command: "!birthday", topics: ["birthday"] },
  { id: "agenda", page: 1, command: "!agenda", topics: ["agenda"] },
  { id: "timer", page: 1, command: "!timer", topics: ["agenda"] },
  { id: "minesweeper", page: 2, command: "!minesweeper", topics: ["games"] },
  { id: "geo", page: 2, command: "!geo", topics: ["games"] },
  { id: "trivia", page: 2, command: "!trivia", topics: ["games"] },
  { id: "guessnumber", page: 2, command: "!guessnumber", topics: ["games"] },
  { id: "hangman", page: 2, command: "!hangman", topics: ["games"] },
  { id: "pendu", page: 2, command: "!pendu", topics: ["games"] },
  { id: "connect4", page: 2, command: "!connect4", topics: ["games"] },
  { id: "guessthelogo", page: 2, command: "!guessthelogo", topics: ["games", "guesslogo"] },
  { id: "tierlist", page: 2, command: "!tierlist", topics: ["tierlist"] },
  { id: "blindtest", page: 2, command: "!blindtest", topics: ["blindtest"] },
  { id: "milliongame", page: 2, command: "!milliongame", topics: ["milliongame"] },
  { id: "define", page: 2, command: "!define", topics: ["tools", "dictionary"] },
  { id: "pokemon", page: 2, command: "!pokemon", topics: ["tools", "pokemon"] },
  { id: "qr", page: 2, command: "!qr", topics: ["tools", "qr"] },
  { id: "echo", page: 2, command: "!echo", topics: ["tools", "echo"] },
  { id: "food", page: 2, command: "!food", topics: ["tools", "food"] },
  { id: "rate", page: 2, command: "!rate", topics: ["tools", "food"] },
  { id: "shazam", page: 2, command: "!shazam", topics: ["tools"] },
  { id: "translate", page: 2, command: "!translate", topics: ["tools", "translation"] },
  { id: "meme", page: 2, command: "!meme", topics: ["tools", "meme"] },
  { id: "excel", page: 2, command: "!excel", topics: ["tools"] },
  { id: "pdf", page: 2, command: "!pdf", topics: ["tools"] },
  { id: "play", page: 3, command: "/play", topics: ["youtube"] },
  { id: "y", page: 3, command: "!y", topics: ["youtube"] },
  { id: "np", page: 3, command: "!np", topics: ["youtube"] },
  { id: "skip", page: 3, command: "!skip", topics: ["youtube"] },
  { id: "voteskip", page: 3, command: "!voteskip", topics: ["youtube"] },
  { id: "queue", page: 3, command: "!queue", topics: ["youtube"] },
  { id: "likes", page: 3, command: "!likes", topics: ["youtube"] },
  { id: "playlist", page: 3, command: "!playlist", topics: ["playlist"] },
  { id: "dj", page: 3, command: "!dj", topics: ["dj"] },
  { id: "radio", page: 3, command: "!radio", topics: ["radio"] },
  { id: "karaoke", page: 3, command: "!karaoke", topics: ["karaoke"] },
  { id: "music-generator", page: 3, command: "!music generator", topics: ["music"] },
  { id: "music-prompt", page: 3, command: "!music prompt", topics: ["music"] },
  { id: "balance", page: 3, command: "!balance", topics: ["music"] },
  { id: "join", page: 4, command: "!join", topics: ["voice"] },
  { id: "leave", page: 4, command: "!leave", topics: ["voice"] },
  { id: "subtitles", page: 4, command: "!subtitles", topics: ["voice"] },
  { id: "voice-chat", page: 4, command: "!voice chat", topics: ["voice"] },
  { id: "voice-say", page: 4, command: "!voice say", topics: ["voice"] },
  { id: "voice-stop", page: 4, command: "!voice stop", topics: ["voice"] },
  { id: "voice-resume", page: 4, command: "!voice resume", topics: ["voice"] },
  { id: "weather", page: 5, command: "!meteo", topics: ["ai"] },
  { id: "driving", page: 5, command: "!trajet voiture", topics: ["ai"] },
  { id: "ai-analyze", page: 5, command: "@bot analyse", topics: ["ai"] },
  { id: "direct-message", page: 5, command: "!dm", topics: ["ai"] },
  { id: "ai-battle", page: 5, command: "!ai battle", topics: ["ai"] },
  { id: "ai-stop", page: 5, command: "!ai stop", topics: ["ai"] },
  { id: "ai-enable", page: 5, command: "!ai enable", topics: ["ai"] },
  { id: "ai-gemini", page: 5, command: "!gemini", topics: ["ai"] },
  { id: "ai-reset", page: 5, command: "!ai reset", topics: ["ai"] },
  { id: "conspiracy", page: 5, command: "!conspiracy", topics: ["ai"] },
  { id: "quest", page: 5, command: "!quest", topics: ["quest", "levels"] },
  { id: "vote", page: 5, command: "!vote", topics: ["civic"] },
  { id: "loi", page: 5, command: "!loi", topics: ["civic"] },
  { id: "feries", page: 5, command: "!feries", topics: ["civic"] },
  { id: "help-language", page: 1, command: "!help language", topics: ["language"] },
  { id: "help-persona", page: 5, command: "!help persona", topics: ["persona"] },
  { id: "help-memory", page: 5, command: "!help memory", topics: ["memory"] },
  { id: "help-diagnostics", page: 5, command: "!help diagnostics", topics: ["diagnostics"] },
];

export const MAX_FAVORITE_CHOICES = 25;

// Text languages with full translations — new langs fall back to "en"
const FULL_TEXT_LANGS = ["en", "fr", "es", "de", "pt", "it"] as const;
type TextLang = (typeof FULL_TEXT_LANGS)[number];
export function textLang(lang: HelpLanguage): TextLang {
  return (FULL_TEXT_LANGS as readonly string[]).includes(lang) ? (lang as TextLang) : "en";
}

// ── Language helpers ──────────────────────────────────────────────────────────

export const L = {
  title:    { en: "📖 Bot Help",       fr: "📖 Aide du bot",    es: "📖 Ayuda del bot",   de: "📖 Bot-Hilfe",      pt: "📖 Ajuda do bot",   it: "📖 Guida del bot",  ja: "📖 ボットヘルプ",   nl: "📖 Bot hulp",       ru: "📖 Помощь бота",   pl: "📖 Pomoc bota",     tr: "📖 Bot yardım"     },
  footer:   { en: "Page",              fr: "Page",               es: "Página",             de: "Seite",             pt: "Página",            it: "Pagina",            ja: "ページ",           nl: "Pagina",            ru: "Страница",         pl: "Strona",            tr: "Sayfa"             },
  nav:      { en: "Use the buttons to navigate",
               fr: "Utilise les boutons pour naviguer",
               es: "Usa los botones para navegar",
               de: "Mit den Tasten navigieren",
               pt: "Use os botões para navegar",
               it: "Usa i pulsanti per navigare",
               ja: "ボタンで移動",
               nl: "Gebruik de knoppen om te navigeren",
               ru: "Используй кнопки для навигации",
               pl: "Użyj przycisków, aby nawigować",
               tr: "Gezinmek için düğmeleri kullan" },
  prev:     { en: "⬅️ Prev", fr: "⬅️ Préc.", es: "⬅️ Ant.", de: "⬅️ Zurück", pt: "⬅️ Ant.", it: "⬅️ Prec.", ja: "⬅️ 前", nl: "⬅️ Vorige", ru: "⬅️ Назад", pl: "⬅️ Poprz.", tr: "⬅️ Önceki" },
  next:     { en: "Next ➡️", fr: "Suiv. ➡️", es: "Sig. ➡️", de: "Weiter ➡️", pt: "Próx. ➡️", it: "Succ. ➡️", ja: "次 ➡️", nl: "Volgende ➡️", ru: "Вперёд ➡️", pl: "Następna ➡️", tr: "Sonraki ➡️" },
  expired:  { en: "Expired · Run !help again", fr: "Expirée · Relance !help", es: "Expirada · Usa !help de nuevo",
               de: "Abgelaufen · !help erneut eingeben", pt: "Expirada · Use !help novamente", it: "Scaduta · Usa !help di nuovo",
               ja: "期限切れ · !help を再実行", nl: "Verlopen · Voer !help opnieuw uit",
               ru: "Истекло · Запусти !help снова", pl: "Wygasło · Użyj !help ponownie", tr: "Süresi doldu · !help yazın tekrar" },
  unauthorized: { en: "These buttons aren't for you!", fr: "Ces boutons ne sont pas pour toi !", es: "¡Estos botones no son para ti!",
    de: "Diese Schaltflächen sind nicht für dich!", pt: "Estes botões não são para você!", it: "Questi pulsanti non sono per te!",
    ja: "このボタンはあなた用ではありません！", nl: "Deze knoppen zijn niet voor jou!", ru: "Эти кнопки не для вас!",
    pl: "Te przyciski nie są dla ciebie!", tr: "Bu düğmeler sana ait değil!" },
} as const;

export function t<K extends keyof typeof L>(key: K, lang: HelpLanguage): string {
  return (L[key] as Record<string, string>)[lang] ?? (L[key] as Record<string, string>)["en"] ?? "";
}

export const COLORS: Record<HelpLanguage, number> = {
  en: 0x1abc9c, fr: 0x5865f2, es: 0xe74c3c, de: 0xf1c40f, pt: 0x2ecc71, it: 0xe67e22,
  ja: 0xff0000, nl: 0xff6600, ru: 0x2166ac, pl: 0xdc143c, tr: 0xe30a17,
};

interface MobileHelpCopy {
  titles: [string, string, string, string, string];
  descriptions: [string, string, string, string, string];
  sections: {
    general: string; transport: string; fun: string; daily: string;
    games: string; tools: string; youtube: string; radio: string;
    music: string; voice: string; voiceChat: string; ai: string;
    quests: string; civic: string;
  };
  args: {
    question: string; description: string; city: string; title: string;
    text: string; word: string; name: string; language: string;
    station: string; country: string; year: string; topic: string; goal: string;
    query: string; artistSong: string; prompt: string; article: string;
  };
}

export const MOBILE_HELP_COPY: Record<HelpLanguage, MobileHelpCopy> = {
  en: {
    titles: ["🌟 Start here", "🎮 Games & tools", "🎵 Music & radio", "🎙️ Voice", "🤖 AI & useful info"],
    descriptions: [
      "Essential commands for everyday use.",
      "Popular games and practical tools.",
      "Music and radio controls.",
      "Voice channel controls and optional AI voice chat.",
      "AI, personal goals and official information.",
    ],
    sections: { general: "🌐 General", transport: "🚍 Transport", fun: "🎉 Fun", daily: "📅 Daily life", games: "🎮 Games", tools: "🔎 Tools", youtube: "▶️ YouTube", radio: "📻 Radio & DJ", music: "🎼 More music", voice: "🎙️ Voice channel", voiceChat: "🤖 AI voice chat", ai: "🤖 AI", quests: "🎯 Quests", civic: "📚 Civic info" },
    args: { question: "question", description: "description", city: "city", title: "title", text: "text", word: "word", name: "name", language: "language", station: "station", country: "country", year: "year", topic: "topic", goal: "goal", query: "search", artistSong: "artist song", prompt: "prompt", article: "article" },
  },
  fr: {
    titles: ["🌟 Pour commencer", "🎮 Jeux et outils", "🎵 Musique et radio", "🎙️ Vocal", "🤖 IA et infos utiles"],
    descriptions: [
      "Les commandes essentielles du quotidien.",
      "Les jeux et outils principaux.",
      "Les commandes de musique et de radio.",
      "Commandes vocales et chat vocal IA facultatif.",
      "IA, objectifs personnels et informations officielles.",
    ],
    sections: { general: "🌐 Général", transport: "🚍 Transports", fun: "🎉 Loisirs", daily: "📅 Vie quotidienne", games: "🎮 Jeux", tools: "🔎 Outils", youtube: "▶️ YouTube", radio: "📻 Radio et DJ", music: "🎼 Autres musiques", voice: "🎙️ Salon vocal", voiceChat: "🤖 Chat vocal IA", ai: "🤖 IA", quests: "🎯 Quêtes", civic: "📚 Infos civiques" },
    args: { question: "question", description: "description", city: "ville", title: "titre", text: "texte", word: "mot", name: "nom", language: "langue", station: "station", country: "pays", year: "année", topic: "sujet", goal: "objectif", query: "recherche", artistSong: "artiste morceau", prompt: "consigne", article: "article" },
  },
  es: {
    titles: ["🌟 Para empezar", "🎮 Juegos y herramientas", "🎵 Música y radio", "🎙️ Voz", "🤖 IA e información útil"],
    descriptions: [
      "Comandos esenciales para el día a día.",
      "Juegos y herramientas principales.",
      "Controles de música y radio.",
      "Controles de voz y chat de voz con IA opcional.",
      "IA, objetivos personales e información oficial.",
    ],
    sections: { general: "🌐 General", transport: "🚍 Transporte", fun: "🎉 Diversión", daily: "📅 Vida diaria", games: "🎮 Juegos", tools: "🔎 Herramientas", youtube: "▶️ YouTube", radio: "📻 Radio y DJ", music: "🎼 Más música", voice: "🎙️ Canal de voz", voiceChat: "🤖 Chat de voz con IA", ai: "🤖 IA", quests: "🎯 Misiones", civic: "📚 Información cívica" },
    args: { question: "pregunta", description: "descripción", city: "ciudad", title: "título", text: "texto", word: "palabra", name: "nombre", language: "idioma", station: "emisora", country: "país", year: "año", topic: "tema", goal: "objetivo", query: "búsqueda", artistSong: "artista canción", prompt: "instrucción", article: "artículo" },
  },
  de: {
    titles: ["🌟 Erste Schritte", "🎮 Spiele und Tools", "🎵 Musik und Radio", "🎙️ Sprache", "🤖 KI und nützliche Infos"],
    descriptions: [
      "Wichtige Befehle für den Alltag.",
      "Beliebte Spiele und praktische Tools.",
      "Musik- und Radiosteuerung.",
      "Sprachkanal-Steuerung und optionaler KI-Sprachchat.",
      "KI, persönliche Ziele und offizielle Informationen.",
    ],
    sections: { general: "🌐 Allgemein", transport: "🚍 Verkehr", fun: "🎉 Spaß", daily: "📅 Alltag", games: "🎮 Spiele", tools: "🔎 Tools", youtube: "▶️ YouTube", radio: "📻 Radio und DJ", music: "🎼 Weitere Musik", voice: "🎙️ Sprachkanal", voiceChat: "🤖 KI-Sprachchat", ai: "🤖 KI", quests: "🎯 Quests", civic: "📚 Bürgerinfos" },
    args: { question: "Frage", description: "Beschreibung", city: "Stadt", title: "Titel", text: "Text", word: "Wort", name: "Name", language: "Sprache", station: "Sender", country: "Land", year: "Jahr", topic: "Thema", goal: "Ziel", query: "Suchbegriff", artistSong: "Künstler Lied", prompt: "Prompt", article: "Artikel" },
  },
  pt: {
    titles: ["🌟 Comece aqui", "🎮 Jogos e ferramentas", "🎵 Música e rádio", "🎙️ Voz", "🤖 IA e informações úteis"],
    descriptions: [
      "Comandos essenciais para o dia a dia.",
      "Jogos e ferramentas populares.",
      "Controles de música e rádio.",
      "Controles de voz e chat de voz com IA opcional.",
      "IA, objetivos pessoais e informações oficiais.",
    ],
    sections: { general: "🌐 Geral", transport: "🚍 Transporte", fun: "🎉 Diversão", daily: "📅 Dia a dia", games: "🎮 Jogos", tools: "🔎 Ferramentas", youtube: "▶️ YouTube", radio: "📻 Rádio e DJ", music: "🎼 Mais música", voice: "🎙️ Canal de voz", voiceChat: "🤖 Chat de voz com IA", ai: "🤖 IA", quests: "🎯 Missões", civic: "📚 Informações cívicas" },
    args: { question: "pergunta", description: "descrição", city: "cidade", title: "título", text: "texto", word: "palavra", name: "nome", language: "idioma", station: "rádio", country: "país", year: "ano", topic: "tema", goal: "objetivo", query: "pesquisa", artistSong: "artista música", prompt: "instrução", article: "artigo" },
  },
  it: {
    titles: ["🌟 Per iniziare", "🎮 Giochi e strumenti", "🎵 Musica e radio", "🎙️ Voce", "🤖 IA e informazioni utili"],
    descriptions: [
      "Comandi essenziali per ogni giorno.",
      "Giochi e strumenti principali.",
      "Controlli per musica e radio.",
      "Controlli vocali e chat vocale IA facoltativa.",
      "IA, obiettivi personali e informazioni ufficiali.",
    ],
    sections: { general: "🌐 Generale", transport: "🚍 Trasporti", fun: "🎉 Divertimento", daily: "📅 Ogni giorno", games: "🎮 Giochi", tools: "🔎 Strumenti", youtube: "▶️ YouTube", radio: "📻 Radio e DJ", music: "🎼 Altra musica", voice: "🎙️ Canale vocale", voiceChat: "🤖 Chat vocale IA", ai: "🤖 IA", quests: "🎯 Missioni", civic: "📚 Informazioni civiche" },
    args: { question: "domanda", description: "descrizione", city: "città", title: "titolo", text: "testo", word: "parola", name: "nome", language: "lingua", station: "stazione", country: "paese", year: "anno", topic: "argomento", goal: "obiettivo", query: "ricerca", artistSong: "artista brano", prompt: "prompt", article: "articolo" },
  },
  ja: {
    titles: ["🌟 まずはこちら", "🎮 ゲームとツール", "🎵 音楽とラジオ", "🎙️ ボイス", "🤖 AIと便利な情報"],
    descriptions: [
      "毎日使える基本コマンド。",
      "主なゲームと便利なツール。",
      "音楽とラジオの操作。",
      "ボイスチャンネル操作と任意のAI音声チャット。",
      "AI、個人の目標、公式情報。",
    ],
    sections: { general: "🌐 基本", transport: "🚍 交通", fun: "🎉 お楽しみ", daily: "📅 日常", games: "🎮 ゲーム", tools: "🔎 ツール", youtube: "▶️ YouTube", radio: "📻 ラジオとDJ", music: "🎼 その他の音楽", voice: "🎙️ ボイスチャンネル", voiceChat: "🤖 AI音声チャット", ai: "🤖 AI", quests: "🎯 クエスト", civic: "📚 公共情報" },
    args: { question: "質問", description: "説明", city: "都市", title: "タイトル", text: "テキスト", word: "単語", name: "名前", language: "言語", station: "局", country: "国", year: "年", topic: "話題", goal: "目標", query: "検索語", artistSong: "アーティスト 曲", prompt: "プロンプト", article: "条文" },
  },
  nl: {
    titles: ["🌟 Begin hier", "🎮 Games en tools", "🎵 Muziek en radio", "🎙️ Spraak", "🤖 AI en nuttige info"],
    descriptions: [
      "Belangrijke opdrachten voor dagelijks gebruik.",
      "Populaire games en handige tools.",
      "Bediening voor muziek en radio.",
      "Spraakkanaalbediening en optionele AI-spraakchat.",
      "AI, persoonlijke doelen en officiële informatie.",
    ],
    sections: { general: "🌐 Algemeen", transport: "🚍 Vervoer", fun: "🎉 Plezier", daily: "📅 Dagelijks", games: "🎮 Games", tools: "🔎 Tools", youtube: "▶️ YouTube", radio: "📻 Radio en DJ", music: "🎼 Meer muziek", voice: "🎙️ Spraakkanaal", voiceChat: "🤖 AI-spraakchat", ai: "🤖 AI", quests: "🎯 Doelen", civic: "📚 Overheidsinfo" },
    args: { question: "vraag", description: "beschrijving", city: "stad", title: "titel", text: "tekst", word: "woord", name: "naam", language: "taal", station: "zender", country: "land", year: "jaar", topic: "onderwerp", goal: "doel", query: "zoekopdracht", artistSong: "artiest nummer", prompt: "prompt", article: "artikel" },
  },
  ru: {
    titles: ["🌟 Начало", "🎮 Игры и инструменты", "🎵 Музыка и радио", "🎙️ Голос", "🤖 ИИ и полезная информация"],
    descriptions: [
      "Основные команды на каждый день.",
      "Популярные игры и полезные инструменты.",
      "Управление музыкой и радио.",
      "Управление голосовым каналом и необязательный голосовой чат с ИИ.",
      "ИИ, личные цели и официальная информация.",
    ],
    sections: { general: "🌐 Общее", transport: "🚍 Транспорт", fun: "🎉 Развлечения", daily: "📅 На каждый день", games: "🎮 Игры", tools: "🔎 Инструменты", youtube: "▶️ YouTube", radio: "📻 Радио и DJ", music: "🎼 Ещё музыка", voice: "🎙️ Голосовой канал", voiceChat: "🤖 Голосовой чат с ИИ", ai: "🤖 ИИ", quests: "🎯 Цели", civic: "📚 Общественная информация" },
    args: { question: "вопрос", description: "описание", city: "город", title: "название", text: "текст", word: "слово", name: "имя", language: "язык", station: "станция", country: "страна", year: "год", topic: "тема", goal: "цель", query: "запрос", artistSong: "исполнитель песня", prompt: "запрос", article: "статья" },
  },
  pl: {
    titles: ["🌟 Zacznij tutaj", "🎮 Gry i narzędzia", "🎵 Muzyka i radio", "🎙️ Głos", "🤖 AI i przydatne informacje"],
    descriptions: [
      "Podstawowe polecenia na co dzień.",
      "Popularne gry i praktyczne narzędzia.",
      "Sterowanie muzyką i radiem.",
      "Sterowanie kanałem głosowym i opcjonalny czat głosowy AI.",
      "AI, osobiste cele i oficjalne informacje.",
    ],
    sections: { general: "🌐 Ogólne", transport: "🚍 Transport", fun: "🎉 Rozrywka", daily: "📅 Na co dzień", games: "🎮 Gry", tools: "🔎 Narzędzia", youtube: "▶️ YouTube", radio: "📻 Radio i DJ", music: "🎼 Więcej muzyki", voice: "🎙️ Kanał głosowy", voiceChat: "🤖 Czat głosowy AI", ai: "🤖 AI", quests: "🎯 Cele", civic: "📚 Informacje publiczne" },
    args: { question: "pytanie", description: "opis", city: "miasto", title: "tytuł", text: "tekst", word: "słowo", name: "nazwa", language: "język", station: "stacja", country: "kraj", year: "rok", topic: "temat", goal: "cel", query: "wyszukiwanie", artistSong: "artysta utwór", prompt: "prompt", article: "artykuł" },
  },
  tr: {
    titles: ["🌟 Buradan başla", "🎮 Oyunlar ve araçlar", "🎵 Müzik ve radyo", "🎙️ Ses", "🤖 Yapay zekâ ve bilgiler"],
    descriptions: [
      "Günlük kullanım için temel komutlar.",
      "Popüler oyunlar ve kullanışlı araçlar.",
      "Müzik ve radyo kontrolleri.",
      "Ses kanalı kontrolleri ve isteğe bağlı yapay zekâ sesli sohbeti.",
      "Yapay zekâ, kişisel hedefler ve resmî bilgiler.",
    ],
    sections: { general: "🌐 Genel", transport: "🚍 Ulaşım", fun: "🎉 Eğlence", daily: "📅 Günlük", games: "🎮 Oyunlar", tools: "🔎 Araçlar", youtube: "▶️ YouTube", radio: "📻 Radyo ve DJ", music: "🎼 Diğer müzikler", voice: "🎙️ Ses kanalı", voiceChat: "🤖 Yapay zekâ sesli sohbeti", ai: "🤖 Yapay zekâ", quests: "🎯 Hedefler", civic: "📚 Resmî bilgiler" },
    args: { question: "soru", description: "açıklama", city: "şehir", title: "başlık", text: "metin", word: "kelime", name: "ad", language: "dil", station: "istasyon", country: "ülke", year: "yıl", topic: "konu", goal: "hedef", query: "arama", artistSong: "sanatçı şarkı", prompt: "istem", article: "madde" },
  },
};

export const ARGUMENT_LABELS: Record<TextLang, {
  question: string; description: string; location: string; title: string; word: string;
  name: string; text: string; food: string; theme: string; query: string; station: string;
  artistSong: string; prompt: string; topic: string; information: string; number: string;
  country: string; year: string; article: string; goal: string; language: string;
}> = {
  en: { question: "question", description: "description", location: "city", title: "title", word: "word", name: "name", text: "text", food: "food", theme: "theme", query: "query", station: "station", artistSong: "artist song", prompt: "prompt", topic: "topic", information: "information", number: "number", country: "country", year: "year", article: "article", goal: "goal", language: "language" },
  fr: { question: "question", description: "description", location: "ville", title: "titre", word: "mot", name: "nom", text: "texte", food: "aliment", theme: "thème", query: "recherche", station: "station", artistSong: "artiste morceau", prompt: "consigne", topic: "sujet", information: "information", number: "numéro", country: "pays", year: "année", article: "article", goal: "objectif", language: "langue" },
  es: { question: "pregunta", description: "descripción", location: "ciudad", title: "título", word: "palabra", name: "nombre", text: "texto", food: "alimento", theme: "tema", query: "búsqueda", station: "emisora", artistSong: "artista canción", prompt: "instrucción", topic: "tema", information: "información", number: "número", country: "país", year: "año", article: "artículo", goal: "objetivo", language: "idioma" },
  de: { question: "Frage", description: "Beschreibung", location: "Stadt", title: "Titel", word: "Wort", name: "Name", text: "Text", food: "Lebensmittel", theme: "Thema", query: "Suchbegriff", station: "Sender", artistSong: "Künstler Titel", prompt: "Eingabe", topic: "Thema", information: "Information", number: "Nummer", country: "Land", year: "Jahr", article: "Artikel", goal: "Ziel", language: "Sprache" },
  pt: { question: "pergunta", description: "descrição", location: "cidade", title: "título", word: "palavra", name: "nome", text: "texto", food: "alimento", theme: "tema", query: "pesquisa", station: "estação", artistSong: "artista música", prompt: "instrução", topic: "tema", information: "informação", number: "número", country: "país", year: "ano", article: "artigo", goal: "objetivo", language: "idioma" },
  it: { question: "domanda", description: "descrizione", location: "città", title: "titolo", word: "parola", name: "nome", text: "testo", food: "alimento", theme: "tema", query: "ricerca", station: "stazione", artistSong: "artista brano", prompt: "istruzione", topic: "argomento", information: "informazione", number: "numero", country: "paese", year: "anno", article: "articolo", goal: "obiettivo", language: "lingua" },
};

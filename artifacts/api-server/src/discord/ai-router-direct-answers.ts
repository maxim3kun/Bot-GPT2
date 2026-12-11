import type { Message } from "discord.js";
import type { UserLang } from "./user-lang-store.js";
import { normalize } from "./ai-router-shared.js";
import { isCollectiveGreeting } from "./ai-router-classify.js";

export function directGreeting(message: Message, language: UserLang = "en"): string {
  const botId = message.client.user?.id;
  const otherMentionCount = [...message.mentions.users.keys()]
    .filter(userId => userId !== message.author.id && userId !== botId).length;
  if (isCollectiveGreeting(message.content, otherMentionCount)) {
    const groupGreetings: Record<UserLang, string> = {
      en: "Hello everyone! How can I help you all?",
      fr: "Bonjour l’équipe ! Comment puis-je vous aider ?",
      es: "¡Hola a todos! ¿En qué puedo ayudarles?",
      de: "Hallo zusammen! Wie kann ich euch helfen?",
      pt: "Olá, pessoal! Como posso ajudar vocês?",
      it: "Ciao a tutti! Come posso aiutarvi?",
      ja: "みなさん、こんにちは！何かお手伝いできますか？",
      nl: "Hallo allemaal! Hoe kan ik jullie helpen?",
      ru: "Всем привет! Чем могу помочь?",
      pl: "Cześć wszystkim! W czym mogę pomóc?",
      tr: "Herkese merhaba! Nasıl yardımcı olabilirim?",
    };
    return groupGreetings[language];
  }
  const greetings: Record<UserLang, (name: string) => string> = {
    en: (name) => `Hello ${name}! How can I help?`,
    fr: (name) => `Coucou ${name} ! Comment vas-tu ?`,
    es: (name) => `¡Hola ${name}! ¿Cómo puedo ayudarte?`,
    de: (name) => `Hallo ${name}! Wie kann ich dir helfen?`,
    pt: (name) => `Olá, ${name}! Como posso ajudar?`,
    it: (name) => `Ciao ${name}! Come posso aiutarti?`,
    ja: (name) => `${name}さん、こんにちは！何かお手伝いできますか？`,
    nl: (name) => `Hallo ${name}! Hoe kan ik je helpen?`,
    ru: (name) => `Привет, ${name}! Чем могу помочь?`,
    pl: (name) => `Cześć ${name}! Jak mogę pomóc?`,
    tr: (name) => `Merhaba ${name}! Nasıl yardımcı olabilirim?`,
  };
  return greetings[language](message.author.toString());
}

export function directIdentityAnswer(language: UserLang = "en"): string {
  const answers: Record<UserLang, string> = {
    en: "My name is **MaximeGPT** 🤖",
    fr: "Je m’appelle **MaximeGPT** 🤖",
    es: "Me llamo **MaximeGPT** 🤖",
    de: "Ich heiße **MaximeGPT** 🤖",
    pt: "Meu nome é **MaximeGPT** 🤖",
    it: "Mi chiamo **MaximeGPT** 🤖",
    ja: "私の名前は **MaximeGPT** です 🤖",
    nl: "Ik heet **MaximeGPT** 🤖",
    ru: "Меня зовут **MaximeGPT** 🤖",
    pl: "Mam na imię **MaximeGPT** 🤖",
    tr: "Benim adım **MaximeGPT** 🤖",
  };
  return answers[language];
}

export function directCreatorAnswer(language: UserLang = "en", isConfiguredOwner = false): string {
  if (isConfiguredOwner) {
    const ownerAnswers: Record<UserLang, string> = {
      en: "Yes, Maxime — you created me and still develop me as Maxim3kun.",
      fr: "Oui, Maxime, c’est toi : tu m’as créé et tu continues à me développer sous le pseudo Maxim3kun.",
      es: "Sí, Maxime, eres tú: me creaste y sigues desarrollándome como Maxim3kun.",
      de: "Ja, Maxime, du hast mich als Maxim3kun geschaffen und entwickelst mich weiter.",
      pt: "Sim, Maxime, foi você quem me criou e continua a me desenvolver como Maxim3kun.",
      it: "Sì, Maxime, sei tu: mi hai creato e continui a svilupparmi come Maxim3kun.",
      ja: "そう、Maxime、あなたがMaxim3kunとして私を作り、今も開発しているよ。",
      nl: "Ja, Maxime, jij hebt me als Maxim3kun gemaakt en ontwikkelt me nog steeds.",
      ru: "Да, Maxime, это ты создал меня под именем Maxim3kun и продолжаешь развивать.",
      pl: "Tak, Maxime, to ty stworzyłeś mnie jako Maxim3kun i nadal mnie rozwijasz.",
      tr: "Evet Maxime, Maxim3kun olarak beni sen oluşturdun ve geliştirmeye devam ediyorsun.",
    };
    return ownerAnswers[language];
  }
  const answers: Record<UserLang, string> = {
    en: "I was created and developed by **Maxime**, also known as **Maxim3kun**. I’m the MaximeGPT Discord bot.",
    fr: "J’ai été créé et développé par **Maxime**, connu sous le pseudo **Maxim3kun**. Je suis le bot Discord MaximeGPT.",
    es: "Fui creado y desarrollado por **Maxime**, conocido como **Maxim3kun**. Soy el bot de Discord MaximeGPT.",
    de: "Ich wurde von **Maxime**, auch bekannt als **Maxim3kun**, erstellt und entwickelt. Ich bin der MaximeGPT-Discord-Bot.",
    pt: "Fui criado e desenvolvido por **Maxime**, conhecido como **Maxim3kun**. Sou o bot do Discord MaximeGPT.",
    it: "Sono stato creato e sviluppato da **Maxime**, conosciuto come **Maxim3kun**. Sono il bot Discord MaximeGPT.",
    ja: "**Maxime**（**Maxim3kun**）が開発したDiscordボット、MaximeGPTです。",
    nl: "Ik ben gemaakt en ontwikkeld door **Maxime**, ook bekend als **Maxim3kun**. Ik ben de MaximeGPT-Discordbot.",
    ru: "Меня создал и разработал **Maxime**, также известный как **Maxim3kun**. Я Discord-бот MaximeGPT.",
    pl: "Stworzył mnie i rozwija **Maxime**, znany także jako **Maxim3kun**. Jestem botem Discord MaximeGPT.",
    tr: "Beni **Maxime**, diğer adıyla **Maxim3kun**, oluşturup geliştirdi. Ben MaximeGPT Discord botuyum.",
  };
  return answers[language];
}

export function creatorClaimAcknowledgementReply(
  text: string,
  language: UserLang,
  isConfiguredOwner: boolean,
): string | null {
  const normalized = normalize(text);
  const isClaim = /\bje suis ton createur\b|\bje suis ton developpeur\b|\bi am your creator\b|\bi am your developer\b/.test(normalized);
  if (!isConfiguredOwner || !isClaim || /[?؟]/u.test(text)) return null;
  const replies: Record<UserLang, string> = {
    en: "Oh right, boss 😄",
    fr: "Ah oui, patron 😄",
    es: "Ah, claro, jefe 😄",
    de: "Stimmt, Chef 😄",
    pt: "Ah, é verdade, chefe 😄",
    it: "Ah già, capo 😄",
    ja: "そうだった、ボス 😄",
    nl: "O ja, baas 😄",
    ru: "Точно, шеф 😄",
    pl: "Racja, szefie 😄",
    tr: "Doğru ya, patron 😄",
  };
  return replies[language];
}

export const CREATOR_PREFERENCE_GUIDANCE =
  "Maxime has explicitly stated that he prefers women. Mention this only when directly asked about his preference, and answer in one short sentence without extra reasons or commentary. Never introduce it in unrelated conversations or use it to decide social outcomes.";

export function directCreatorPreferenceAnswer(language: UserLang = "en"): string {
  const answers: Record<UserLang, string> = {
    en: "I prefer women; it’s just a personal preference.",
    fr: "Plutôt les femmes ; c’est juste une préférence personnelle.",
    es: "Prefiero a las mujeres; es solo una preferencia personal.",
    de: "Ich bevorzuge Frauen; das ist nur eine persönliche Vorliebe.",
    pt: "Prefiro mulheres; é apenas uma preferência pessoal.",
    it: "Preferisco le donne; è solo una preferenza personale.",
    ja: "女性のほうが好きですが、あくまで個人的な好みです。",
    nl: "Ik heb een voorkeur voor vrouwen; het is gewoon persoonlijk.",
    ru: "Мне больше нравятся женщины — это лишь личное предпочтение.",
    pl: "Wolę kobiety, ale to tylko osobista preferencja.",
    tr: "Kadınları tercih ediyorum; bu sadece kişisel bir tercih.",
  };
  return answers[language];
}

export function directCapabilitiesAnswer(language: UserLang = "en"): string {
  const answers: Record<UserLang, string> = {
    en: "I’m **MaximeGPT**, created by **Maxime (Maxim3kun)**. I can chat and search the web with sources, check live bus, metro, tram and train departures in France where open real-time feeds are available, run quizzes and mini-games, help with quests, handle voice chat, and play radio or YouTube audio. I can also generate music when Suno is configured. Server admins can configure the prefix, language, welcome messages, and scheduled posts. I can’t assign roles or ban, kick, or mute members on request. Some features require permissions or extra setup. Type `help` with your server’s configured prefix (default: `!help`) for the command list.",
    fr: "Je suis **MaximeGPT**, créé par **Maxime (Maxim3kun)**. Je peux discuter et rechercher sur le Web avec des sources, donner les prochains passages en temps réel des bus, métros, tramways et trains en France lorsque le réseau publie un flux ouvert, lancer des quiz et mini-jeux, aider avec les quêtes, participer aux échanges vocaux et lire la radio ou l’audio YouTube. Je peux aussi générer de la musique si Suno est configuré. Les admins peuvent régler le préfixe, la langue, les messages de bienvenue et les messages programmés. Je ne peux pas attribuer de rôles ni bannir, expulser ou muter des membres à la demande. Certaines fonctions nécessitent des permissions ou une configuration. Tape `help` après le préfixe de ton serveur (par défaut : `!help`) pour voir les commandes.",
    es: "Soy **MaximeGPT**, creado por **Maxime (Maxim3kun)**. Puedo conversar y buscar en la web con fuentes, consultar salidas en tiempo real de autobuses, metro, tranvía y trenes en Francia cuando la red ofrece un flujo abierto, iniciar concursos y minijuegos, ayudar con misiones, participar en voz y reproducir radio o audio de YouTube. También puedo generar música si el Suno está configurado. Los administradores pueden configurar el prefijo, el idioma, los mensajes de bienvenida y los mensajes programados. No puedo asignar roles ni expulsar, banear o silenciar miembros por petición. Algunas funciones requieren permisos o configuración. Escribe `help` con el prefijo configurado en tu servidor (por defecto: `!help`) para ver los comandos.",
    de: "Ich bin **MaximeGPT**, erstellt von **Maxime (Maxim3kun)**. Ich kann chatten, mit Quellen im Web suchen, Echtzeit-Abfahrten von Bus, U-Bahn, Straßenbahn und Zug in Frankreich abrufen, sofern offene Live-Daten verfügbar sind, Quizze und Minispiele starten, bei Quests helfen, Sprachfunktionen nutzen sowie Radio oder YouTube-Audio abspielen. Mit eingerichtetem Suno kann ich auch Musik generieren. Admins können Präfix, Sprache, Begrüßungen und geplante Nachrichten konfigurieren. Ich kann auf Anfrage keine Rollen vergeben oder Mitglieder bannen, kicken oder stummschalten. Einige Funktionen benötigen Berechtigungen oder zusätzliche Einrichtung. Gib `help` mit dem Serverpräfix ein (Standard: `!help`), um die Befehle zu sehen.",
    pt: "Sou o **MaximeGPT**, criado por **Maxime (Maxim3kun)**. Posso conversar e pesquisar na Web com fontes, consultar partidas em tempo real de ônibus, metrô, bonde e trem na França quando a rede oferece um feed aberto, iniciar quizzes e minijogos, ajudar com missões, participar de conversas por voz e reproduzir rádio ou áudio do YouTube. Também posso gerar música se o Suno estiver configurado. Administradores podem configurar prefixo, idioma, mensagens de boas-vindas e mensagens agendadas. Não posso atribuir cargos nem banir, expulsar ou silenciar membros a pedido. Alguns recursos exigem permissões ou configuração. Use `help` com o prefixo configurado no servidor (padrão: `!help`) para ver os comandos.",
    it: "Sono **MaximeGPT**, creato da **Maxime (Maxim3kun)**. Posso chattare e cercare sul Web con fonti, consultare le prossime partenze in tempo reale di autobus, metro, tram e treni in Francia quando la rete pubblica un feed aperto, avviare quiz e minigiochi, aiutare con le missioni, partecipare alla chat vocale e riprodurre radio o audio YouTube. Posso anche generare musica se Suno è configurato. Gli amministratori possono configurare prefisso, lingua, messaggi di benvenuto e messaggi programmati. Non posso assegnare ruoli né bannare, espellere o silenziare membri su richiesta. Alcune funzioni richiedono autorizzazioni o configurazione. Digita `help` con il prefisso configurato nel server (predefinito: `!help`) per vedere i comandi.",
    ja: "**Maxime（Maxim3kun）**が作成したMaximeGPTです。会話、出典付きWeb検索、フランス国内でオープンなリアルタイムデータが提供されているバス・地下鉄・トラム・鉄道の発車時刻の確認、クイズやミニゲーム、クエスト支援、音声チャット、ラジオやYouTube音声の再生ができます。Sunoの設定があれば音楽も生成できます。管理者はプレフィックス、言語、歓迎メッセージ、予約投稿を設定できます。依頼に応じてロールを付与したり、メンバーをBAN・キック・ミュートしたりはできません。一部機能には権限や追加設定が必要です。コマンド一覧はサーバー設定のプレフィックスと`help`（初期値は`!help`）で確認できます。",
    nl: "Ik ben **MaximeGPT**, gemaakt door **Maxime (Maxim3kun)**. Ik kan chatten, met bronnen op het web zoeken, live vertrektijden van bus, metro, tram en trein in Frankrijk opvragen wanneer de vervoerder een open realtimefeed aanbiedt, quizzen en minigames starten, helpen met quests, spraakchat ondersteunen en radio of YouTube-audio afspelen. Met Suno ingesteld kan ik ook muziek genereren. Beheerders kunnen prefix, taal, welkomstberichten en geplande berichten instellen. Ik kan op verzoek geen rollen toewijzen of leden bannen, kicken of dempen. Sommige functies vereisen rechten of extra instellingen. Typ `help` met de ingestelde serverprefix (standaard: `!help`) voor de opdrachten.",
    ru: "Я **MaximeGPT**, созданный **Maxime (Maxim3kun)**. Я могу общаться, искать информацию в интернете с источниками, проверять время отправления автобусов, метро, трамваев и поездов во Франции в реальном времени, если перевозчик публикует открытый поток данных, запускать викторины и мини-игры, помогать с заданиями, работать с голосовым чатом и воспроизводить радио или аудио YouTube. При настройке Suno я также могу создавать музыку. Администраторы могут настраивать префикс, язык, приветствия и запланированные сообщения. Я не могу по запросу назначать роли, банить, исключать или отключать звук участникам. Для некоторых функций нужны права или дополнительная настройка. Введите `help` с префиксом сервера (по умолчанию: `!help`), чтобы посмотреть список команд.",
    pl: "Jestem **MaximeGPT**, stworzonym przez **Maxime (Maxim3kun)**. Mogę rozmawiać, wyszukiwać w sieci ze źródłami i sprawdzać odjazdy autobusów, metra, tramwajów oraz pociągów we Francji w czasie rzeczywistym, jeśli przewoźnik udostępnia otwarty strumień danych, uruchamiać quizy i minigry, pomagać w zadaniach, obsługiwać rozmowy głosowe oraz odtwarzać radio lub dźwięk z YouTube. Po skonfigurowaniu Suno mogę też generować muzykę. Administratorzy mogą ustawiać prefiks, język, powitania i zaplanowane wiadomości. Nie mogę na żądanie nadawać ról ani banować, wyrzucać lub wyciszać członków. Niektóre funkcje wymagają uprawnień lub konfiguracji. Wpisz `help` z prefiksem serwera (domyślnie: `!help`), aby zobaczyć polecenia.",
    tr: "**MaximeGPT**, **Maxime (Maxim3kun)** tarafından oluşturuldu. Sohbet edebilir, kaynaklı web araması yapabilir ve taşıyıcının açık canlı veri akışı sunduğu Fransa ağlarında otobüs, metro, tramvay ve tren kalkışlarını gerçek zamanlı kontrol edebilirim. Ayrıca quiz ve mini oyunlar başlatabilir, görevlerde yardımcı olabilir, sesli sohbeti kullanabilir ve radyo ya da YouTube sesi oynatabilirim. Suno yapılandırılmışsa müzik de oluşturabilirim. Yöneticiler öneki, dili, karşılama mesajlarını ve zamanlanmış iletileri ayarlayabilir. İstek üzerine rol veremem; üyeleri banlayamam, atamam veya susturamam. Bazı özellikler izin ya da ek yapılandırma gerektirir. Komut listesini görmek için sunucu önekin ve `help` yaz (varsayılan: `!help`).",
  };
  const controlledActions = language === "fr"
    ? "\n\nTu peux me demander les horaires de transport en France ou au Québec, lancer un démineur, Puissance 4 solo, GeoGuessr, trivia, devine le nombre ou les logos, rechercher un titre YouTube ou une radio connue, et contrôler la lecture. Une demande précise suffit, avec ton accord IA et tes permissions habituelles. Les itinéraires passent par le calculateur officiel; le diagnostic reste réservé aux administrateurs."
    : language === "en"
      ? "\n\nAsk for transport timetables in France or Québec, minesweeper, solo Connect Four, GeoGuessr, trivia, number or logo guessing, YouTube search, a known radio or playback controls. One explicit request is sufficient with existing AI consent and permissions. Itineraries use the official planner; diagnostics remain administrator-only."
      : "";
  return answers[language] + controlledActions;
}

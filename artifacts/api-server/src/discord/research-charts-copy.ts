// Textes multilingues des graphiques de recherche et réponses associées (notices, choix de mesure).

export const NOTICES: Record<string, { ready: string; noData: string; unlicensed: string; renderFailed: string }> = {
  fr: {
    ready: "Voilà le graphique, tracé à partir des valeurs du tableau de la source.",
    noData: "Je n’ai pas trouvé de tableau fiable à tracer. Je préfère ne pas inventer les chiffres.",
    unlicensed: "Je ne peux pas fournir ni afficher de cours boursiers ou crypto dans Discord sans licence de redistribution. Je peux tracer des chiffres de recherche provenant d’un tableau de source.",
    renderFailed: "Les chiffres ont été vérifiés, mais je n’ai pas réussi à produire l’image du graphique. Consulte les sources avec le bouton 🔎.",
  },
  en: {
    ready: "Here’s the chart, drawn from the values in the source table.",
    noData: "I couldn’t find a reliable table to chart, so I won’t make up the figures.",
    unlicensed: "I can’t provide or display stock or crypto prices in Discord without a redistribution licence. I can chart research figures from a source table.",
    renderFailed: "The figures were verified, but I couldn’t render the chart image. Open the sources with the 🔎 button.",
  },
  es: {
    ready: "Aquí tienes el gráfico, trazado con los valores de la tabla de la fuente.",
    noData: "No encontré una tabla fiable para crear el gráfico, así que no voy a inventar las cifras.",
    unlicensed: "No puedo proporcionar ni mostrar precios de acciones o criptomonedas en Discord sin licencia de redistribución. Sí puedo representar cifras de investigación.",
    renderFailed: "Las cifras se verificaron, pero no pude crear la imagen del gráfico. Consulta las fuentes con el botón 🔎.",
  },
  de: {
    ready: "Hier ist das Diagramm, erstellt aus den Werten der Quellentabelle.",
    noData: "Ich habe keine verlässliche Tabelle für das Diagramm gefunden und werde keine Zahlen erfinden.",
    unlicensed: "Ohne Weiterverbreitungslizenz kann ich in Discord keine Aktien- oder Kryptokurse bereitstellen oder anzeigen. Forschungsdaten aus einer Quellentabelle kann ich darstellen.",
    renderFailed: "Die Zahlen wurden geprüft, aber das Diagramm konnte nicht erstellt werden. Öffne die Quellen über die Schaltfläche 🔎.",
  },
  pt: {
    ready: "Aqui está o gráfico, criado com os valores da tabela da fonte.",
    noData: "Não encontrei uma tabela fiável para o gráfico, por isso não vou inventar os números.",
    unlicensed: "Não posso fornecer nem mostrar cotações de ações ou criptomoedas no Discord sem licença de redistribuição. Posso representar dados de pesquisa.",
    renderFailed: "Os números foram verificados, mas não consegui criar a imagem do gráfico. Consulta as fontes pelo botão 🔎.",
  },
  it: {
    ready: "Ecco il grafico, tracciato usando i valori della tabella della fonte.",
    noData: "Non ho trovato una tabella attendibile per il grafico, quindi non inventerò i numeri.",
    unlicensed: "Non posso fornire o mostrare quotazioni azionarie o criptovalute su Discord senza una licenza di ridistribuzione. Posso rappresentare dati di ricerca.",
    renderFailed: "I dati sono stati verificati, ma non sono riuscito a creare l’immagine del grafico. Apri le fonti con il pulsante 🔎.",
  },
  ja: {
    ready: "出典の表にある数値からグラフを作成しました。",
    noData: "グラフに使える信頼できる表が見つからなかったため、数値を作り出すことはしません。",
    unlicensed: "再配布ライセンスがないため、Discordで株価や暗号資産の価格を提供・表示できません。出典の数値表にある調査データなら表示できます。",
    renderFailed: "数値は確認できましたが、グラフ画像を作成できませんでした。🔎ボタンから出典を確認してください。",
  },
  nl: {
    ready: "Hier is de grafiek, gemaakt met de waarden uit de brontabel.",
    noData: "Ik vond geen betrouwbare tabel voor deze grafiek en ga daarom geen cijfers verzinnen.",
    unlicensed: "Zonder herverdelingslicentie kan ik geen aandelen- of cryptoprijzen in Discord geven of tonen. Onderzoeksgegevens uit een brontabel kan ik wel weergeven.",
    renderFailed: "De cijfers zijn gecontroleerd, maar de grafiekafbeelding kon niet worden gemaakt. Bekijk de bronnen via de 🔎-knop.",
  },
  ru: {
    ready: "Вот график, построенный по значениям из таблицы источника.",
    noData: "Не удалось найти надёжную таблицу для графика, поэтому я не буду придумывать числа.",
    unlicensed: "Без лицензии на распространение я не могу показывать биржевые котировки или цены криптовалют в Discord. Данные исследований из таблицы источника показать можно.",
    renderFailed: "Данные проверены, но создать изображение графика не удалось. Откройте источники кнопкой 🔎.",
  },
  pl: {
    ready: "Oto wykres utworzony na podstawie wartości z tabeli źródłowej.",
    noData: "Nie znalazłem wiarygodnej tabeli do tego wykresu, więc nie będę wymyślać liczb.",
    unlicensed: "Bez licencji na redystrybucję nie mogę podawać ani wyświetlać cen akcji lub kryptowalut na Discordzie. Mogę przedstawić dane badawcze z tabeli źródłowej.",
    renderFailed: "Dane zostały sprawdzone, ale nie udało się utworzyć obrazu wykresu. Otwórz źródła przyciskiem 🔎.",
  },
  tr: {
    ready: "İşte kaynak tablodaki değerlerle oluşturulan grafik.",
    noData: "Grafik için güvenilir bir tablo bulamadım; bu yüzden sayı uydurmayacağım.",
    unlicensed: "Yeniden dağıtım lisansı olmadan Discord'da hisse veya kripto fiyatı veremem ya da gösteremem. Kaynak tablodaki araştırma verilerini görselleştirebilirim.",
    renderFailed: "Veriler doğrulandı ancak grafik görseli oluşturulamadı. Kaynakları 🔎 düğmesiyle aç.",
  },
};

export const CHART_COPY: Record<string, { badge: string; footer: string; published: string; checked: string }> = {
  fr: { badge: "RECHERCHE VÉRIFIÉE", footer: "Valeurs reprises du tableau de la source, sans extrapolation", published: "page publiée", checked: "page consultée" },
  en: { badge: "VERIFIED RESEARCH", footer: "Values copied from the source table, without extrapolation", published: "page published", checked: "page checked" },
  es: { badge: "INVESTIGACIÓN VERIFICADA", footer: "Valores copiados de la tabla de origen, sin extrapolación", published: "página publicada", checked: "página consultada" },
  de: { badge: "GEPRÜFTE RECHERCHE", footer: "Werte unverändert aus der Quellentabelle übernommen", published: "Seite veröffentlicht", checked: "Seite abgerufen" },
  pt: { badge: "PESQUISA VERIFICADA", footer: "Valores copiados da tabela da fonte, sem extrapolação", published: "página publicada", checked: "página consultada" },
  it: { badge: "RICERCA VERIFICATA", footer: "Valori copiati dalla tabella della fonte, senza estrapolazioni", published: "pagina pubblicata", checked: "pagina consultata" },
  ja: { badge: "確認済みの調査", footer: "出典の表から数値を転記。外挿なし", published: "ページ公開日", checked: "ページ確認" },
  nl: { badge: "GECONTROLEERD ONDERZOEK", footer: "Waarden rechtstreeks overgenomen uit de brontabel", published: "pagina gepubliceerd", checked: "pagina geraadpleegd" },
  ru: { badge: "ПРОВЕРЕННЫЕ ДАННЫЕ", footer: "Значения перенесены из таблицы источника без экстраполяции", published: "страница опубликована", checked: "страница проверена" },
  pl: { badge: "ZWERYFIKOWANE DANE", footer: "Wartości przepisano z tabeli źródłowej bez ekstrapolacji", published: "strona opublikowana", checked: "strona sprawdzona" },
  tr: { badge: "DOĞRULANMIŞ ARAŞTIRMA", footer: "Değerler kaynak tablodan aktarıldı, ekstrapolasyon yapılmadı", published: "sayfa yayın tarihi", checked: "sayfa kontrol tarihi" },
};

export const ORIGIN_COPY: Record<string, {
  "provided-link": { badge: string; footer: string; source: string };
  "provided-data": { badge: string; footer: string; source: string };
}> = {
  fr: {
    "provided-link": { badge: "LIEN FOURNI", footer: "Tableau extrait du lien transmis, sans vérification indépendante", source: "lien consulté" },
    "provided-data": { badge: "DONNÉES SAISIES", footer: "Valeurs fournies par le demandeur, sans vérification externe", source: "saisie privée" },
  },
  en: {
    "provided-link": { badge: "PROVIDED LINK", footer: "Table extracted from the supplied link; not independently verified", source: "link checked" },
    "provided-data": { badge: "USER-ENTERED DATA", footer: "Values entered by the requester; not externally verified", source: "private entry" },
  },
  es: {
    "provided-link": { badge: "ENLACE APORTADO", footer: "Tabla extraída del enlace; sin verificación independiente", source: "enlace consultado" },
    "provided-data": { badge: "DATOS INTRODUCIDOS", footer: "Valores aportados por quien lo pidió; sin verificación externa", source: "entrada privada" },
  },
  de: {
    "provided-link": { badge: "BEREITGESTELLTER LINK", footer: "Tabelle aus dem angegebenen Link; nicht unabhängig geprüft", source: "Link abgerufen" },
    "provided-data": { badge: "EINGEGEBENE DATEN", footer: "Vom Anfragenden eingegebene Werte; nicht extern geprüft", source: "private Eingabe" },
  },
  pt: {
    "provided-link": { badge: "LINK FORNECIDO", footer: "Tabela extraída do link indicado; sem verificação independente", source: "link consultado" },
    "provided-data": { badge: "DADOS INTRODUZIDOS", footer: "Valores fornecidos pelo utilizador; sem verificação externa", source: "entrada privada" },
  },
  it: {
    "provided-link": { badge: "LINK FORNITO", footer: "Tabella estratta dal link indicato; non verificata in modo indipendente", source: "link consultato" },
    "provided-data": { badge: "DATI INSERITI", footer: "Valori forniti da chi ha fatto la richiesta; non verificati esternamente", source: "inserimento privato" },
  },
  ja: {
    "provided-link": { badge: "提供されたリンク", footer: "指定されたリンクの表を使用。独立した検証は未実施", source: "リンク確認" },
    "provided-data": { badge: "入力データ", footer: "依頼者が入力した値。外部検証は未実施", source: "非公開入力" },
  },
  nl: {
    "provided-link": { badge: "AANGELEVERDE LINK", footer: "Tabel uit de opgegeven link; niet onafhankelijk gecontroleerd", source: "link geraadpleegd" },
    "provided-data": { badge: "INGEVOERDE GEGEVENS", footer: "Waarden van de aanvrager; niet extern gecontroleerd", source: "privé-invoer" },
  },
  ru: {
    "provided-link": { badge: "ПРЕДОСТАВЛЕННАЯ ССЫЛКА", footer: "Таблица из указанной ссылки; независимая проверка не проводилась", source: "ссылка проверена" },
    "provided-data": { badge: "ВВЕДЁННЫЕ ДАННЫЕ", footer: "Значения указаны автором запроса; внешней проверки не было", source: "личный ввод" },
  },
  pl: {
    "provided-link": { badge: "PODANY LINK", footer: "Tabela z podanego linku; bez niezależnej weryfikacji", source: "link sprawdzono" },
    "provided-data": { badge: "WPROWADZONE DANE", footer: "Wartości podane przez autora; bez weryfikacji zewnętrznej", source: "dane prywatne" },
  },
  tr: {
    "provided-link": { badge: "VERİLEN BAĞLANTI", footer: "Tablo verilen bağlantıdan alındı; bağımsız olarak doğrulanmadı", source: "bağlantı kontrol edildi" },
    "provided-data": { badge: "GİRİLEN VERİLER", footer: "Değerler isteği yapan kişi tarafından girildi; haricen doğrulanmadı", source: "özel giriş" },
  },
};

export const MEASURE_CHOICE_COPY: Record<string, {
  question: string;
  cancelled: string;
  expired: string;
  forbidden: string;
  completed: string;
}> = {
  fr: { question: "Plusieurs mesures vérifiées conviennent. Laquelle veux-tu tracer ?", cancelled: "Sélection annulée.", expired: "Ce choix a expiré. Relance la demande pour refaire une recherche.", forbidden: "Seule la personne qui a demandé ce graphique peut choisir la mesure.", completed: "Graphique généré à partir de la mesure choisie." },
  en: { question: "Several verified measures match. Which one should I chart?", cancelled: "Selection cancelled.", expired: "This choice has expired. Send the request again to search again.", forbidden: "Only the person who requested this chart can choose its measure.", completed: "Chart generated from the selected measure." },
  es: { question: "Hay varias medidas verificadas. ¿Cuál quieres representar?", cancelled: "Selección cancelada.", expired: "Esta selección ha caducado. Vuelve a enviar la solicitud para buscar de nuevo.", forbidden: "Solo quien pidió este gráfico puede elegir la medida.", completed: "Gráfico creado con la medida seleccionada." },
  de: { question: "Mehrere geprüfte Messwerte passen. Welchen soll ich darstellen?", cancelled: "Auswahl abgebrochen.", expired: "Diese Auswahl ist abgelaufen. Sende die Anfrage erneut, um neu zu suchen.", forbidden: "Nur die Person, die dieses Diagramm angefordert hat, kann den Messwert auswählen.", completed: "Diagramm mit dem ausgewählten Messwert erstellt." },
  pt: { question: "Há várias medidas verificadas. Qual queres representar?", cancelled: "Seleção cancelada.", expired: "Esta escolha expirou. Envia o pedido novamente para pesquisar outra vez.", forbidden: "Só quem pediu este gráfico pode escolher a medida.", completed: "Gráfico criado com a medida escolhida." },
  it: { question: "Sono disponibili più misure verificate. Quale vuoi rappresentare?", cancelled: "Selezione annullata.", expired: "Questa scelta è scaduta. Invia di nuovo la richiesta per ripetere la ricerca.", forbidden: "Solo chi ha chiesto questo grafico può scegliere la misura.", completed: "Grafico creato con la misura selezionata." },
  ja: { question: "確認済みの指標が複数あります。どれをグラフにしますか？", cancelled: "選択をキャンセルしました。", expired: "選択の有効期限が切れました。もう一度リクエストしてください。", forbidden: "このグラフを依頼した人だけが指標を選べます。", completed: "選択した指標でグラフを作成しました。" },
  nl: { question: "Er zijn meerdere gecontroleerde meetwaarden. Welke wil je in de grafiek?", cancelled: "Keuze geannuleerd.", expired: "Deze keuze is verlopen. Verstuur het verzoek opnieuw om opnieuw te zoeken.", forbidden: "Alleen degene die deze grafiek heeft gevraagd, kan de meetwaarde kiezen.", completed: "Grafiek gemaakt met de gekozen meetwaarde." },
  ru: { question: "Подходят несколько проверенных показателей. Какой показать на графике?", cancelled: "Выбор отменён.", expired: "Срок выбора истёк. Отправьте запрос ещё раз, чтобы повторить поиск.", forbidden: "Выбрать показатель может только автор запроса на этот график.", completed: "График построен по выбранному показателю." },
  pl: { question: "Pasuje kilka sprawdzonych miar. Którą przedstawić na wykresie?", cancelled: "Wybór anulowany.", expired: "Wybór wygasł. Wyślij prośbę ponownie, aby powtórzyć wyszukiwanie.", forbidden: "Tylko osoba, która poprosiła o wykres, może wybrać miarę.", completed: "Wykres utworzono dla wybranej miary." },
  tr: { question: "Birden fazla doğrulanmış ölçüm uygun. Hangisini grafiğe ekleyeyim?", cancelled: "Seçim iptal edildi.", expired: "Bu seçimin süresi doldu. Yeniden arama yapmak için isteği tekrar gönder.", forbidden: "Ölçümü yalnızca bu grafiği isteyen kişi seçebilir.", completed: "Grafik seçilen ölçüme göre oluşturuldu." },
};

export const MEASURE_AVAILABLE_COPY: Record<string, string> = {
  fr: "Plusieurs mesures sont disponibles. Laquelle veux-tu tracer ?",
  en: "Several measures are available. Which one should I chart?",
  es: "Hay varias medidas disponibles. ¿Cuál quieres representar?",
  de: "Mehrere Messwerte sind verfügbar. Welchen soll ich darstellen?",
  pt: "Há várias medidas disponíveis. Qual queres representar?",
  it: "Sono disponibili più misure. Quale vuoi rappresentare?",
  ja: "利用できる指標が複数あります。どれをグラフにしますか？",
  nl: "Er zijn meerdere meetwaarden beschikbaar. Welke wil je in de grafiek?",
  ru: "Доступно несколько показателей. Какой показать на графике?",
  pl: "Dostępnych jest kilka miar. Którą przedstawić na wykresie?",
  tr: "Birden fazla ölçüm mevcut. Hangisini grafiğe ekleyeyim?",
};
export const DUAL_AXIS_MEASURE_COPY: Record<string, string> = {
  fr: "Deux axes · une échelle par mesure",
  en: "Two axes · one scale per measure",
  es: "Dos ejes · una escala por medida",
  de: "Zwei Achsen · je eine Skala pro Messwert",
  pt: "Dois eixos · uma escala por medida",
  it: "Due assi · una scala per misura",
  ja: "2軸・指標ごとに別の目盛り",
  nl: "Twee assen · per meetwaarde een eigen schaal",
  ru: "Две оси · отдельная шкала для каждого показателя",
  pl: "Dwie osie · osobna skala dla każdej miary",
  tr: "İki eksen · her ölçüm için ayrı ölçek",
};
export const DUAL_AXIS_TITLE_COPY: Record<string, { join: string; byYear: string }> = {
  fr: { join: "et", byYear: "par année" },
  en: { join: "and", byYear: "by year" },
  es: { join: "y", byYear: "por año" },
  de: { join: "und", byYear: "nach Jahr" },
  pt: { join: "e", byYear: "por ano" },
  it: { join: "e", byYear: "per anno" },
  ja: { join: "・", byYear: "年次" },
  nl: { join: "en", byYear: "per jaar" },
  ru: { join: "и", byYear: "по годам" },
  pl: { join: "i", byYear: "według roku" },
  tr: { join: "ve", byYear: "yıllara göre" },
};

export function researchChartMeasureCopy(language: string, key: keyof (typeof MEASURE_CHOICE_COPY)["en"]): string {
  return (MEASURE_CHOICE_COPY[language] ?? MEASURE_CHOICE_COPY.en!)[key];
}

export function researchChartAvailableMeasureQuestion(language: string): string {
  return MEASURE_AVAILABLE_COPY[language] ?? MEASURE_AVAILABLE_COPY.en!;
}

export function removeResearchChartMeasureQuestion(text: string): string {
  const questions = [
    ...Object.values(MEASURE_CHOICE_COPY).map((copy) => copy.question),
    ...Object.values(MEASURE_AVAILABLE_COPY),
  ];
  return questions.reduce(
    (value, question) => value.replace(question, ""),
    text,
  ).trim();
}

export function researchChartNotice(
  language: string,
  status: "ready" | "no-verified-table" | "market-data-unlicensed" | "render-failed",
): string {
  const copy = NOTICES[language] ?? NOTICES.en!;
  if (status === "ready") return copy.ready;
  if (status === "market-data-unlicensed") return copy.unlicensed;
  return status === "render-failed" ? copy.renderFailed : copy.noData;
}

export function researchChartAnswer(
  answer: string,
  status: "ready" | "no-verified-table" | "market-data-unlicensed" | "render-failed" | "needs-measure" | "not-requested",
  language: string,
  answerIsUncertain = false,
  hasVerifiedTextEvidence = false,
): string {
  if (status === "market-data-unlicensed") return researchChartNotice(language, status);
  if (status === "ready") return researchChartNotice(language, status);
  if (status === "no-verified-table") {
    const answerWithoutDiy = answer.split(/\n\s*\n/)
      .filter((paragraph) => !/\b(?:tu peux|tu pourrais|placer ces points|copier ces valeurs|tableur|excel|google sheets|you can|copy these values|plot these points|spreadsheet|puedes|puoi|kannst du|グラフを作成|создать график)\b/i.test(paragraph))
      .join("\n\n")
      .trim();
    if (!answerWithoutDiy || answerIsUncertain || !hasVerifiedTextEvidence) return researchChartNotice(language, status);
    const copy = NOTICES[language] ?? NOTICES.en!;
    return `${answerWithoutDiy}\n\n${copy.noData}`;
  }
  if (status === "render-failed") {
    return answer.trim() ? `${answer.trim()}\n\n${researchChartNotice(language, status)}` : researchChartNotice(language, status);
  }
  if (status === "needs-measure") return researchChartMeasureCopy(language, "question");
  return answer;
}

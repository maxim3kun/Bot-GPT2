import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { prepareEvidence } from "./ai-research-policy.js";
import type { WebSearchResult, WebSearchTable } from "../lib/web-search.js";
import { isExplicitResearchChartRequest, isUnlicensedMarketDataRequest } from "../lib/research-chart-intent.js";

export type ResearchChartOutcome =
  | { status: "not-requested" }
  | { status: "market-data-unlicensed" }
  | { status: "no-verified-table" }
  | { status: "render-failed" }
  | { status: "needs-measure"; selectionId: string; measures: string[] }
  | {
    status: "ready";
    buffer: Buffer;
    fileName: string;
    altText: string;
    chartType: "bars" | "line";
    dataContext: ResearchChartDataContext;
  };

export interface ResearchChartDataContext {
  title: string;
  series: Array<{
    measure: string;
    points: Array<{ label: string; value: number; rawValue: string }>;
  }>;
  sourceTitle: string;
  sourceHost: string;
  origin: "verified-source" | "provided-link" | "provided-data";
  publishedAt?: string;
  checkedAt: string;
}

export type ResearchChartSelectionOutcome =
  | { status: "expired" | "invalid" }
  | { status: "forbidden" }
  | { status: "cancelled" }
  | Extract<ResearchChartOutcome, { status: "ready" | "render-failed" }>;

interface ChartPoint {
  label: string;
  value: number;
  rawValue: string;
}

interface ChartSeries {
  measure: string;
  points: ChartPoint[];
}

interface ChartData {
  kind: "bars" | "line";
  title: string;
  measure: string;
  points: ChartPoint[];
  series?: ChartSeries[];
  sourceTitle: string;
  sourceHost: string;
  origin: "verified-source" | "provided-link" | "provided-data";
  qualityScore: number;
  publishedAt?: string;
  language: string;
  checkedAt: Date;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "by", "can", "chart", "compare", "create", "data", "de", "des", "du", "en",
  "et", "for", "from", "graph", "how", "i", "in", "la", "le", "les", "make", "me", "of", "on", "or", "par", "please",
  "pour", "show", "the", "to", "un", "une", "vers", "what", "with", "year", "years", "sur", "dans", "donne", "fais",
  "montre", "affiche", "graphe", "graphique", "courbe", "diagramme", "histogramme", "grafico", "grafica", "grafik",
  "wykres", "график", "グラフ", "チャート",
]);

const NOTICES: Record<string, { ready: string; noData: string; estimate: string; unlicensed: string; renderFailed: string }> = {
  fr: {
    ready: "Voilà le graphique, tracé à partir des valeurs du tableau de la source.",
    noData: "Je n’ai pas trouvé de tableau fiable à tracer. Je préfère ne pas inventer les chiffres.",
    estimate: "Pas de tableau source fiable pour le graphique. Estimation IA non vérifiée :",
    unlicensed: "Je ne peux pas fournir ni afficher de cours boursiers ou crypto dans Discord sans licence de redistribution. Je peux tracer des chiffres de recherche provenant d’un tableau de source.",
    renderFailed: "Les chiffres ont été vérifiés, mais je n’ai pas réussi à produire l’image du graphique. Consulte les sources avec le bouton 🔎.",
  },
  en: {
    ready: "Here’s the chart, drawn from the values in the source table.",
    noData: "I couldn’t find a reliable table to chart, so I won’t make up the figures.",
    estimate: "No reliable source table was available for a chart. Unverified AI estimate:",
    unlicensed: "I can’t provide or display stock or crypto prices in Discord without a redistribution licence. I can chart research figures from a source table.",
    renderFailed: "The figures were verified, but I couldn’t render the chart image. Open the sources with the 🔎 button.",
  },
  es: {
    ready: "Aquí tienes el gráfico, trazado con los valores de la tabla de la fuente.",
    noData: "No encontré una tabla fiable para crear el gráfico, así que no voy a inventar las cifras.",
    estimate: "No encontré una tabla fiable para el gráfico. Estimación de IA no verificada:",
    unlicensed: "No puedo proporcionar ni mostrar precios de acciones o criptomonedas en Discord sin licencia de redistribución. Sí puedo representar cifras de investigación.",
    renderFailed: "Las cifras se verificaron, pero no pude crear la imagen del gráfico. Consulta las fuentes con el botón 🔎.",
  },
  de: {
    ready: "Hier ist das Diagramm, erstellt aus den Werten der Quellentabelle.",
    noData: "Ich habe keine verlässliche Tabelle für das Diagramm gefunden und werde keine Zahlen erfinden.",
    estimate: "Keine verlässliche Quellentabelle für das Diagramm gefunden. Ungeprüfte KI-Schätzung:",
    unlicensed: "Ohne Weiterverbreitungslizenz kann ich in Discord keine Aktien- oder Kryptokurse bereitstellen oder anzeigen. Forschungsdaten aus einer Quellentabelle kann ich darstellen.",
    renderFailed: "Die Zahlen wurden geprüft, aber das Diagramm konnte nicht erstellt werden. Öffne die Quellen über die Schaltfläche 🔎.",
  },
  pt: {
    ready: "Aqui está o gráfico, criado com os valores da tabela da fonte.",
    noData: "Não encontrei uma tabela fiável para o gráfico, por isso não vou inventar os números.",
    estimate: "Não encontrei uma tabela de fonte fiável para o gráfico. Estimativa de IA não verificada:",
    unlicensed: "Não posso fornecer nem mostrar cotações de ações ou criptomoedas no Discord sem licença de redistribuição. Posso representar dados de pesquisa.",
    renderFailed: "Os números foram verificados, mas não consegui criar a imagem do gráfico. Consulta as fontes pelo botão 🔎.",
  },
  it: {
    ready: "Ecco il grafico, tracciato usando i valori della tabella della fonte.",
    noData: "Non ho trovato una tabella attendibile per il grafico, quindi non inventerò i numeri.",
    estimate: "Non ho trovato una tabella attendibile per il grafico. Stima IA non verificata:",
    unlicensed: "Non posso fornire o mostrare quotazioni azionarie o criptovalute su Discord senza una licenza di ridistribuzione. Posso rappresentare dati di ricerca.",
    renderFailed: "I dati sono stati verificati, ma non sono riuscito a creare l’immagine del grafico. Apri le fonti con il pulsante 🔎.",
  },
  ja: {
    ready: "出典の表にある数値からグラフを作成しました。",
    noData: "グラフに使える信頼できる表が見つからなかったため、数値を作り出すことはしません。",
    estimate: "グラフに使える信頼できる出典の表が見つかりませんでした。未検証のAI推定値：",
    unlicensed: "再配布ライセンスがないため、Discordで株価や暗号資産の価格を提供・表示できません。出典の数値表にある調査データなら表示できます。",
    renderFailed: "数値は確認できましたが、グラフ画像を作成できませんでした。🔎ボタンから出典を確認してください。",
  },
  nl: {
    ready: "Hier is de grafiek, gemaakt met de waarden uit de brontabel.",
    noData: "Ik vond geen betrouwbare tabel voor deze grafiek en ga daarom geen cijfers verzinnen.",
    estimate: "Geen betrouwbare brontabel voor de grafiek gevonden. Niet-geverifieerde AI-schatting:",
    unlicensed: "Zonder herverdelingslicentie kan ik geen aandelen- of cryptoprijzen in Discord geven of tonen. Onderzoeksgegevens uit een brontabel kan ik wel weergeven.",
    renderFailed: "De cijfers zijn gecontroleerd, maar de grafiekafbeelding kon niet worden gemaakt. Bekijk de bronnen via de 🔎-knop.",
  },
  ru: {
    ready: "Вот график, построенный по значениям из таблицы источника.",
    noData: "Не удалось найти надёжную таблицу для графика, поэтому я не буду придумывать числа.",
    estimate: "Не удалось найти надёжную таблицу источника для графика. Непроверенная оценка ИИ:",
    unlicensed: "Без лицензии на распространение я не могу показывать биржевые котировки или цены криптовалют в Discord. Данные исследований из таблицы источника показать можно.",
    renderFailed: "Данные проверены, но создать изображение графика не удалось. Откройте источники кнопкой 🔎.",
  },
  pl: {
    ready: "Oto wykres utworzony na podstawie wartości z tabeli źródłowej.",
    noData: "Nie znalazłem wiarygodnej tabeli do tego wykresu, więc nie będę wymyślać liczb.",
    estimate: "Nie znaleziono wiarygodnej tabeli źródłowej do wykresu. Niezweryfikowane oszacowanie AI:",
    unlicensed: "Bez licencji na redystrybucję nie mogę podawać ani wyświetlać cen akcji lub kryptowalut na Discordzie. Mogę przedstawić dane badawcze z tabeli źródłowej.",
    renderFailed: "Dane zostały sprawdzone, ale nie udało się utworzyć obrazu wykresu. Otwórz źródła przyciskiem 🔎.",
  },
  tr: {
    ready: "İşte kaynak tablodaki değerlerle oluşturulan grafik.",
    noData: "Grafik için güvenilir bir tablo bulamadım; bu yüzden sayı uydurmayacağım.",
    estimate: "Grafik için güvenilir bir kaynak tablosu bulamadım. Doğrulanmamış yapay zekâ tahmini:",
    unlicensed: "Yeniden dağıtım lisansı olmadan Discord'da hisse veya kripto fiyatı veremem ya da gösteremem. Kaynak tablodaki araştırma verilerini görselleştirebilirim.",
    renderFailed: "Veriler doğrulandı ancak grafik görseli oluşturulamadı. Kaynakları 🔎 düğmesiyle aç.",
  },
};

const CHART_COPY: Record<string, { badge: string; footer: string; published: string; checked: string }> = {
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

const ORIGIN_COPY: Record<string, {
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

const MEASURE_CHOICE_COPY: Record<string, {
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

const MEASURE_SELECTION_TTL_MS = 5 * 60_000;
const pendingMeasureSelections = new Map<string, { userId: string; data: ChartData[]; expiresAt: number }>();
const MEASURE_AVAILABLE_COPY: Record<string, string> = {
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
const DUAL_AXIS_MEASURE_COPY: Record<string, string> = {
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
const DUAL_AXIS_TITLE_COPY: Record<string, { join: string; byYear: string }> = {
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
    if (!answerWithoutDiy || answerIsUncertain) return researchChartNotice(language, status);
    const copy = NOTICES[language] ?? NOTICES.en!;
    return hasVerifiedTextEvidence
      ? `${answerWithoutDiy}\n\n${copy.noData}`
      : `${copy.estimate}\n${answerWithoutDiy}`;
  }
  if (status === "render-failed") {
    return answer.trim() ? `${answer.trim()}\n\n${researchChartNotice(language, status)}` : researchChartNotice(language, status);
  }
  if (status === "needs-measure") return researchChartMeasureCopy(language, "question");
  return answer;
}

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function queryTerms(query: string): string[] {
  return [...new Set(normalize(query).match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .filter((term) => !STOP_WORDS.has(term) && !/^(?:19|20)\d{2}$/.test(term))
    .slice(0, 24);
}

function tableEvidenceIsPresent(source: WebSearchResult, table: WebSearchTable): boolean {
  const content = source.content ?? "";
  return content.includes(table.headers.join(" | ")) &&
    table.rows.every((row) => content.includes(row.join(" | ")));
}

function tableMatchesQuery(query: string, source: WebSearchResult, table: WebSearchTable): number {
  const terms = queryTerms(query);
  const context = normalize([
    source.title,
    source.snippet,
    table.caption,
    ...table.headers,
    ...table.rows.slice(0, 5).map((row) => row[0] ?? ""),
  ].join(" "));
  return terms.filter((term) => context.includes(term)).length;
}

function unitTokens(text: string): string[] {
  const value = normalize(text);
  const units = new Set<string>();
  if (/%|\bpercent(?:age)?\b/.test(value)) units.add("%");
  for (const currency of ["usd", "eur", "gbp", "cad", "aud", "jpy", "cny", "krw", "chf"]) {
    if (new RegExp(`\\b${currency}\\b`, "i").test(value)) units.add(currency.toUpperCase());
  }
  if (value.includes("€")) units.add("€");
  if (value.includes("£")) units.add("£");
  if (value.includes("$")) units.add("$");
  if (/[¥￥]/.test(text)) units.add("¥");
  if (value.includes("₩")) units.add("₩");
  if (/\b(?:billion|billions|bn)\b/.test(value)) units.add("billion");
  if (/\b(?:million|millions)\b/.test(value)) units.add("million");
  if (/\b(?:thousand|thousands)\b/.test(value)) units.add("thousand");
  if (/\b(?:km|kilometers?|kilometres?)\b/.test(value)) units.add("km");
  if (/\b(?:kg|kilograms?)\b/.test(value)) units.add("kg");
  if (/\b(?:°c|celsius)\b/.test(value)) units.add("°C");
  if (/\b(?:°f|fahrenheit)\b/.test(value)) units.add("°F");
  return [...units];
}

function parseNumberText(input: string): { value: number; units: string[] } | null {
  let text = input.normalize("NFKC").replace(/[−–]/g, "-").replace(/\[[^\]]*\]|\(\s*(?:est\.?|approx\.?|estimated|provisional)\s*\)/gi, "").trim();
  const negativeParens = /^\(.*\)$/.test(text);
  if (negativeParens) text = text.slice(1, -1).trim();
  const units = unitTokens(text);
  text = text
    .replace(/(?:USD|EUR|GBP|CAD|AUD|JPY|CNY|KRW|CHF)\b/gi, " ")
    .replace(/[%€£$¥￥₩]/g, " ")
    .replace(/\b(?:percent(?:age)?|billion|billions|bn|million|millions|thousand|thousands|km|kilometers?|kilometres?|kg|kilograms?|celsius|fahrenheit)\b/gi, " ")
    .trim();
  if (!/^[+-]?\d[\d\s\u00a0\u202f'’.,]*$/.test(text)) return null;
  text = text.replace(/[\s\u00a0\u202f'’]/g, "");
  const commas = [...text.matchAll(/,/g)].length;
  const dots = [...text.matchAll(/\./g)].length;
  if (commas && dots) {
    const decimal = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const grouping = decimal === "," ? /\./g : /,/g;
    text = text.replace(grouping, "").replace(decimal, ".");
  } else if (commas || dots) {
    const separator = commas ? "," : ".";
    const parts = text.split(separator);
    if (parts.length > 2) {
      if (parts.slice(1).every((part) => part.length === 3)) {
        text = parts.join("");
      } else {
        const fraction = parts.pop()!;
        if (fraction.length === 3 && parts[0]!.length <= 3) return null;
        text = `${parts.join("")}.${fraction}`;
      }
    } else {
      const [whole, fraction] = parts;
      if (fraction!.length === 3 && whole!.length <= 3) return null;
      text = `${whole}.${fraction}`;
    }
  }
  let value = Number(text);
  if (negativeParens) value = -Math.abs(value);
  return Number.isFinite(value) ? { value, units } : null;
}

function measureColumns(headers: string[], rows: string[][]): number[] {
  const candidates: number[] = [];
  for (let column = 1; column < headers.length; column++) {
    if (rows.every((row) => !!parseNumberText(row[column] ?? ""))) candidates.push(column);
  }
  return candidates;
}

function selectMeasureColumn(prompt: string, headers: string[], candidates: number[]): number | null {
  if (!candidates.length) return null;
  const requestedYears = [...new Set(normalize(prompt).match(/\b(?:19|20)\d{2}\b/g) ?? [])];
  if (requestedYears.length) {
    const matching = candidates.filter((column) => requestedYears.some((year) => headers[column]!.includes(year)));
    return matching.length === 1 ? matching[0]! : null;
  }
  if (candidates.length === 1) return candidates[0]!;
  const allYearColumns = candidates.every((column) => /(?:19|20)\d{2}/.test(headers[column]!));
  if (allYearColumns) {
    return candidates.sort((a, b) =>
      Number(headers[b]!.match(/(?:19|20)\d{2}/)?.[0]) - Number(headers[a]!.match(/(?:19|20)\d{2}/)?.[0]),
    )[0]!;
  }
  const terms = queryTerms(prompt);
  const scores = candidates.map((column) => ({
    column,
    score: terms.filter((term) => normalize(headers[column]!).includes(term)).length,
  }));
  const maximum = Math.max(...scores.map((item) => item.score));
  const matching = scores.filter((item) => item.score === maximum && maximum > 0);
  return matching.length === 1 ? matching[0]!.column : null;
}

function selectExplicitComparisonColumns(prompt: string, headers: string[], candidates: number[]): number[] | null {
  if (candidates.length < 2 || candidates.length > 8) return null;
  const value = normalize(prompt);
  const connector = /,|&|\b(?:and|both|et|und|y|e|with|avec|con|och|и|oraz|ve|los dos|les deux|ambos)\b|両方|と/.test(value);
  const singleOnly = /\b(?:only|just|seulement|uniquement|solo|nur|alleen|tylko|только)\b/.test(value);
  if (!connector || singleOnly) return null;
  const terms = queryTerms(prompt);
  const matching = candidates.filter((column) =>
    terms.some((term) => normalize(headers[column]!).includes(term)),
  );
  return matching.length === 2 ? matching : null;
}

function parseDateLabel(label: string): number | null {
  const value = label.trim();
  if (/^(?:19|20)\d{2}$/.test(value)) return Date.UTC(Number(value), 0, 1);
  if (/^(?:19|20)\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?$/.test(value)) {
    const timestamp = Date.parse(value.replace(/\//g, "-"));
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (/^(?:q[1-4]\s*(?:19|20)\d{2}|(?:19|20)\d{2}\s*q[1-4])$/i.test(value)) {
    const match = value.match(/(q[1-4])?\s*((?:19|20)\d{2})/i)!;
    const quarter = Number(match[1]?.[1] ?? value.match(/q([1-4])/i)?.[1] ?? "1");
    return Date.UTC(Number(match[2]), (quarter - 1) * 3, 1);
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && /\b(?:19|20)\d{2}\b/.test(value) ? parsed : null;
}

function parseTableStructure(prompt: string, source: WebSearchResult, table: WebSearchTable): {
  relevance: number;
  columns: number[];
} | null {
  if (!tableEvidenceIsPresent(source, table) || table.headers.length < 2 || table.rows.length < 2 || table.rows.length > 20) return null;
  const relevance = tableMatchesQuery(prompt, source, table);
  if (relevance === 0) return null;
  if (table.rows.some((row) => row.length !== table.headers.length || !row[0]?.trim())) return null;
  const labels = table.rows.map((row) => row[0]!.trim());
  if (new Set(labels.map(normalize)).size !== labels.length) return null;
  const columns = measureColumns(table.headers, table.rows);
  if (!columns.length) return null;
  return { relevance, columns };
}

function parseTableMeasure(
  prompt: string,
  source: WebSearchResult,
  table: WebSearchTable,
  column: number,
  relevance: number,
  language: string,
  origin: ChartData["origin"] = "verified-source",
): { data: ChartData; relevance: number } | null {
  const measure = table.headers[column]!.trim();
  const headerUnits = unitTokens(measure);
  const parsed: { value: number; units: string[] }[] = [];
  for (const row of table.rows) {
    const cell = parseNumberText(row[column]!);
    if (!cell) return null;
    if (headerUnits.length && cell.units.length && cell.units.some((unit) => !headerUnits.includes(unit))) return null;
    parsed.push(cell);
  }
  const unitSignature = parsed.map((item) => item.units.filter((unit) => !headerUnits.includes(unit)).join("|"));
  if (new Set(unitSignature).size > 1) return null;
  const points = table.rows.map((row, index) => ({
    label: row[0]!.trim(),
    value: parsed[index]!.value,
    rawValue: row[column]!.trim(),
  }));
  const datePoints = points.map((point) => ({ ...point, timestamp: parseDateLabel(point.label) }));
  const kind = datePoints.length >= 3 && datePoints.every((point) => point.timestamp !== null) ? "line" : "bars";
  let chartPoints = points;
  if (kind === "line") {
    datePoints.sort((left, right) => left.timestamp! - right.timestamp!);
    if (datePoints.some((point, index) => index > 0 && point.timestamp === datePoints[index - 1]!.timestamp)) return null;
    chartPoints = datePoints.map(({ label, value, rawValue }) => ({ label, value, rawValue }));
  }
  let sourceHost = "";
  try {
    const url = new URL(source.url);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    sourceHost = url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  return {
    relevance,
    data: {
      kind,
      title: (table.caption || source.title).replace(/\s+/g, " ").trim().slice(0, 100),
      measure,
      points: chartPoints,
      sourceTitle: source.title.slice(0, 120),
      sourceHost,
      origin,
      qualityScore: source.qualityScore ?? 0,
      publishedAt: source.publishedAt,
      language,
      checkedAt: new Date(),
    },
  };
}

function buildDualAxisChartData(measures: ChartData[]): ChartData | null {
  if (measures.length !== 2 || measures.some((item) => item.kind !== "line" || item.points.length < 3)) return null;
  const first = measures[0]!;
  const second = measures[1]!;
  if (
    first.points.length !== second.points.length ||
    first.points.some((point, index) => normalize(point.label) !== normalize(second.points[index]!.label))
  ) return null;
  const copy = DUAL_AXIS_TITLE_COPY[first.language] ?? DUAL_AXIS_TITLE_COPY.en!;
  const location = first.title.match(/^(.{1,34}?)\s*[:：]/)?.[1]?.trim();
  const shortName = (measure: string) => clip(measure.replace(/\s*\([^)]*\)/g, "").trim(), 24);
  return {
    ...first,
    title: `${location ? `${location}: ` : ""}${shortName(first.measure)} ${copy.join} ${shortName(second.measure)} ${copy.byYear}`,
    measure: DUAL_AXIS_MEASURE_COPY[first.language] ?? DUAL_AXIS_MEASURE_COPY.en!,
    series: measures.map((item) => ({ measure: item.measure, points: item.points })),
  };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function localeFor(language: string): string {
  return ({
    fr: "fr-FR", en: "en-GB", es: "es-ES", de: "de-DE", pt: "pt-PT", it: "it-IT", ja: "ja-JP",
    nl: "nl-NL", ru: "ru-RU", pl: "pl-PL", tr: "tr-TR",
  } as Record<string, string>)[language] ?? "en-GB";
}

function numberLabel(value: number, language: string): string {
  return new Intl.NumberFormat(localeFor(language), {
    ...(Math.abs(value) >= 1_000_000 ? { notation: "compact" as const, maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }),
  }).format(value);
}

function clip(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function timeLabel(value: number, language: string): string {
  return new Intl.DateTimeFormat(localeFor(language), { timeZone: "UTC", year: "numeric", month: "short" }).format(new Date(value));
}

export function researchLineAxisTickValues(low: number, high: number): number[] {
  return Array.from({ length: 5 }, (_, index) => high - ((high - low) * index) / 4);
}

export function researchLineLabelIndices(xCoordinates: number[], step: number, minimumGap = 82): number[] {
  const indices: number[] = [];
  let lastLabelX = Number.NEGATIVE_INFINITY;
  xCoordinates.forEach((x, index) => {
    if ((index % step === 0 || index === xCoordinates.length - 1) && x - lastLabelX >= minimumGap) {
      indices.push(index);
      lastLabelX = x;
    }
  });
  const finalIndex = xCoordinates.length - 1;
  if (finalIndex >= 0 && indices.at(-1) !== finalIndex) {
    if (indices.length > 0 && xCoordinates[finalIndex]! - xCoordinates[indices.at(-1)!]! < minimumGap) {
      indices[indices.length - 1] = finalIndex;
    } else {
      indices.push(finalIndex);
    }
  }
  return indices;
}

function chartPeriod(points: ChartPoint[]): string {
  const first = points[0]?.label ?? "";
  const last = points.at(-1)?.label ?? first;
  return first === last ? first : `${first}–${last}`;
}

function sourceDate(data: ChartData): string {
  const locale = localeFor(data.language);
  if (!data.publishedAt || !Number.isFinite(Date.parse(data.publishedAt))) {
    return ({
      fr: "non indiquée", en: "not stated", es: "no indicada", de: "nicht angegeben", pt: "não indicada",
      it: "non indicata", ja: "記載なし", nl: "niet vermeld", ru: "не указана", pl: "nie podano", tr: "belirtilmedi",
    } as Record<string, string>)[data.language] ?? "not stated";
  }
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Paris", dateStyle: "medium" }).format(new Date(data.publishedAt));
}

function renderBars(data: ChartData, width: number, height: number, top: number): string {
  const left = 300, right = 120, bottom = 150;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const rowHeight = plotHeight / data.points.length;
  const minimum = Math.min(0, ...data.points.map((point) => point.value));
  const maximum = Math.max(0, ...data.points.map((point) => point.value));
  const spread = maximum - minimum || 1;
  const zeroX = left + ((0 - minimum) / spread) * plotWidth;
  const axis: string[] = [];
  for (let index = 0; index <= 4; index++) {
    const value = minimum + (spread * index) / 4;
    const x = left + (plotWidth * index) / 4;
    axis.push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${height - bottom}" stroke="#414957" stroke-width="1"/>`);
    axis.push(`<text x="${x}" y="${height - bottom + 28}" fill="#9ba8b7" font-size="15" text-anchor="middle">${escapeXml(numberLabel(value, data.language))}</text>`);
  }
  axis.push(`<line x1="${zeroX}" y1="${top}" x2="${zeroX}" y2="${height - bottom}" stroke="#bac6d3" stroke-width="2" opacity=".75"/>`);
  const rows = data.points.map((point, index) => {
    const y = top + rowHeight * index + rowHeight / 2;
    const valueX = left + ((point.value - minimum) / spread) * plotWidth;
    const x = Math.min(zeroX, valueX);
    const barWidth = Math.max(3, Math.abs(valueX - zeroX));
    const label = escapeXml(clip(point.label, 34));
    const value = escapeXml(clip(point.rawValue, 30));
    const valueLabelX = point.value >= 0 ? Math.min(width - 12, valueX + 12) : Math.max(left + 4, valueX - 12);
    const anchor = point.value >= 0 ? "start" : "end";
    return `<text x="${left - 18}" y="${y + 6}" fill="#dbe5ef" font-size="17" text-anchor="end">${label}</text>
      <rect x="${x}" y="${y - Math.min(13, rowHeight * .25)}" width="${barWidth}" height="${Math.min(26, rowHeight * .5)}" rx="7" fill="url(#barFill)"/>
      <text x="${valueLabelX}" y="${y + 6}" fill="#f2f6fa" font-size="16" text-anchor="${anchor}" font-weight="600">${value}</text>`;
  });
  return [...axis, ...rows].join("\n");
}

function renderDualAxisLine(data: ChartData, width: number, height: number, top: number): string {
  const series = data.series!;
  const [first, second] = series;
  const left = 125, right = 145, bottom = 150;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const dates = first!.points.map((point) => parseDateLabel(point.label)!);
  const minDate = Math.min(...dates), maxDate = Math.max(...dates);
  const bounds = (points: ChartPoint[]) => {
    const minimum = Math.min(...points.map((point) => point.value));
    const maximum = Math.max(...points.map((point) => point.value));
    const span = maximum - minimum || Math.max(1, Math.abs(maximum) * 0.1);
    return { low: minimum - span * 0.12, high: maximum + span * 0.12 };
  };
  const firstBounds = bounds(first!.points);
  const secondBounds = bounds(second!.points);
  const xAt = (date: number) => left + ((date - minDate) / (maxDate - minDate || 1)) * plotWidth;
  const yAt = (value: number, limits: { low: number; high: number }) =>
    top + ((limits.high - value) / (limits.high - limits.low)) * plotHeight;
  const output: string[] = [
    `<text x="${left}" y="${top - 12}" fill="#66d6d1" font-size="14" font-weight="700">${escapeXml(clip(first!.measure, 36))}</text>`,
    `<text x="${width - right}" y="${top - 12}" fill="#dfa1ff" font-size="14" font-weight="700" text-anchor="end">${escapeXml(clip(second!.measure, 36))}</text>`,
  ];
  const firstTicks = researchLineAxisTickValues(firstBounds.low, firstBounds.high);
  const secondTicks = researchLineAxisTickValues(secondBounds.low, secondBounds.high);
  firstTicks.forEach((value, index) => {
    const y = top + (plotHeight * index) / 4;
    output.push(`<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#414957" stroke-width="1"/>`);
    output.push(`<text x="${left - 14}" y="${y + 5}" fill="#9ba8b7" font-size="14" text-anchor="end">${escapeXml(numberLabel(value, data.language))}</text>`);
    output.push(`<text x="${width - right + 14}" y="${y + 5}" fill="#9ba8b7" font-size="14">${escapeXml(numberLabel(secondTicks[index]!, data.language))}</text>`);
  });
  output.push(
    `<line x1="${left}" y1="${top}" x2="${left}" y2="${height - bottom}" stroke="#566170" stroke-width="1"/>`,
    `<line x1="${width - right}" y1="${top}" x2="${width - right}" y2="${height - bottom}" stroke="#566170" stroke-width="1"/>`,
  );
  for (const [index, item] of series.entries()) {
    const limits = index === 0 ? firstBounds : secondBounds;
    const color = index === 0 ? "#66d6d1" : "#dfa1ff";
    const path = item.points.map((point, pointIndex) =>
      `${pointIndex ? "L" : "M"} ${xAt(dates[pointIndex]!)} ${yAt(point.value, limits)}`,
    ).join(" ");
    output.push(`<path d="${path}" fill="none" stroke="${index === 0 ? "url(#lineStroke)" : "url(#lineStrokeSecond)"}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
    item.points.forEach((point, pointIndex) => {
      output.push(`<circle cx="${xAt(dates[pointIndex]!)}" cy="${yAt(point.value, limits)}" r="${pointIndex === item.points.length - 1 ? 7 : 4}" fill="${color}" stroke="#1e2531" stroke-width="2"/>`);
    });
    const last = item.points.at(-1)!;
    const lastY = yAt(last.value, limits);
    const otherLastY = yAt(series[1 - index]!.points.at(-1)!.value, index === 0 ? secondBounds : firstBounds);
    const overlapOffset = Math.abs(lastY - otherLastY) < 28 ? (index === 0 ? -15 : 18) : -15;
    output.push(`<text x="${width - right - 8}" y="${lastY + overlapOffset}" fill="${color}" font-size="15" text-anchor="end" font-weight="700">${escapeXml(numberLabel(last.value, data.language))}</text>`);
  }
  const annual = first!.points.every((point) => /^(?:19|20)\d{2}$/.test(point.label));
  const step = Math.max(1, Math.ceil(first!.points.length / (annual ? 10 : 8)));
  const xCoordinates = first!.points.map((_, index) => xAt(dates[index]!));
  for (const index of researchLineLabelIndices(xCoordinates, step)) {
    const label = annual ? first!.points[index]!.label : timeLabel(dates[index]!, data.language);
    output.push(`<text x="${xCoordinates[index]}" y="${height - bottom + 32}" fill="#b5c0ce" font-size="15" text-anchor="middle">${escapeXml(label)}</text>`);
  }
  return output.join("\n");
}

function renderLine(data: ChartData, width: number, height: number, top: number): string {
  if (data.series?.length === 2) return renderDualAxisLine(data, width, height, top);
  const left = 100, right = 90, bottom = 150;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const dates = data.points.map((point) => parseDateLabel(point.label)!);
  const minDate = Math.min(...dates), maxDate = Math.max(...dates);
  const minValue = Math.min(...data.points.map((point) => point.value));
  const maxValue = Math.max(...data.points.map((point) => point.value));
  const span = maxValue - minValue || Math.max(1, Math.abs(maxValue) * 0.1);
  const low = minValue - span * 0.12;
  const high = maxValue + span * 0.12;
  const xAt = (date: number) => left + ((date - minDate) / (maxDate - minDate || 1)) * plotWidth;
  const yAt = (value: number) => top + ((high - value) / (high - low)) * plotHeight;
  const output: string[] = [];
  for (const [index, value] of researchLineAxisTickValues(low, high).entries()) {
    const y = top + (plotHeight * index) / 4;
    output.push(`<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#414957" stroke-width="1"/>`);
    output.push(`<text x="${left - 18}" y="${y + 5}" fill="#9ba8b7" font-size="15" text-anchor="end">${escapeXml(numberLabel(value, data.language))}</text>`);
  }
  const path = data.points.map((point, index) =>
    `${index ? "L" : "M"} ${xAt(dates[index]!)} ${yAt(point.value)}`,
  ).join(" ");
  output.push(`<path d="${path}" fill="none" stroke="url(#lineStroke)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
  const annual = data.points.every((point) => /^(?:19|20)\d{2}$/.test(point.label));
  const step = Math.max(1, Math.ceil(data.points.length / (annual ? 10 : 8)));
  const xCoordinates: number[] = [];
  data.points.forEach((point, index) => {
    const x = xAt(dates[index]!);
    const y = yAt(point.value);
    xCoordinates.push(x);
    output.push(`<circle cx="${x}" cy="${y}" r="${index === data.points.length - 1 ? 7 : 4}" fill="#72d2dc" stroke="#1e2531" stroke-width="2"/>`);
  });
  const labelIndices = researchLineLabelIndices(xCoordinates, step);
  for (const index of labelIndices) {
    const label = annual ? data.points[index]!.label : timeLabel(dates[index]!, data.language);
    output.push(`<text x="${xAt(dates[index]!)}" y="${height - bottom + 32}" fill="#b5c0ce" font-size="15" text-anchor="middle">${escapeXml(label)}</text>`);
  }
  const last = data.points.at(-1)!;
  output.push(`<text x="${width - right}" y="${yAt(last.value) - 16}" fill="#f4f8fc" font-size="16" text-anchor="end" font-weight="700">${escapeXml(numberLabel(last.value, data.language))}</text>`);
  return output.join("\n");
}

function chartSvg(data: ChartData): string {
  const width = 1_200;
  const title = data.title || data.sourceTitle;
  const titleSize = title.length > 72 ? 22 : title.length > 58 ? 27 : 31;
  const displayTitle = clip(title, title.length > 72 ? 74 : 82);
  const top = data.series?.length === 2 ? 196 : 164;
  const height = data.kind === "bars" ? Math.min(1_500, Math.max(550, top + data.points.length * 40 + 250)) : 820;
  const copy = CHART_COPY[data.language] ?? CHART_COPY.en!;
  const checkedDate = new Intl.DateTimeFormat(localeFor(data.language), {
    timeZone: "Europe/Paris", dateStyle: "medium", timeStyle: "short",
  }).format(data.checkedAt);
  const labels = data.origin === "verified-source"
    ? { badge: copy.badge, footer: copy.footer, source: `${copy.published}: ${sourceDate(data)} · ${copy.checked}: ${checkedDate}` }
    : (ORIGIN_COPY[data.language] ?? ORIGIN_COPY.en!)[data.origin];
  const sourceLine = data.origin === "provided-data"
    ? labels.source
    : `${data.sourceHost} · ${labels.source}${data.origin === "provided-link" ? `: ${checkedDate}` : ""}`;
  const bottomNote = `${chartPeriod(data.points)} · ${labels.footer}`;
  const chart = data.kind === "line"
    ? renderLine(data, width, height, top)
    : renderBars(data, width, height, top);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, ui-sans-serif, system-ui, sans-serif">
    <defs>
      <linearGradient id="background" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#171a22"/><stop offset="1" stop-color="#202532"/></linearGradient>
      <linearGradient id="barFill" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#50c6cd"/><stop offset="1" stop-color="#668cf4"/></linearGradient>
      <linearGradient id="lineStroke" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#64d7d2"/><stop offset="1" stop-color="#7d9dff"/></linearGradient>
      <linearGradient id="lineStrokeSecond" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#dfa1ff"/><stop offset="1" stop-color="#f4ba75"/></linearGradient>
    </defs>
    <rect width="100%" height="100%" rx="28" fill="url(#background)"/>
    <rect x="32" y="30" width="${width - 64}" height="${height - 60}" rx="22" fill="#212632" stroke="#37404e" stroke-width="2"/>
    <rect x="64" y="60" width="7" height="57" rx="4" fill="#68d3d7"/>
    <text x="91" y="84" fill="#8fa0b3" font-size="15" font-weight="700" letter-spacing="2">${escapeXml(labels.badge)}</text>
    <text x="91" y="124" fill="#f4f7fb" font-size="${titleSize}" font-weight="700">${escapeXml(displayTitle)}</text>
    <text x="66" y="151" fill="#aab7c7" font-size="17">${escapeXml(data.measure.slice(0, 80))}</text>
    ${chart}
    <line x1="64" y1="${height - 88}" x2="${width - 64}" y2="${height - 88}" stroke="#3c4654" stroke-width="1"/>
    <text x="66" y="${height - 62}" fill="#d0d9e3" font-size="13">${escapeXml(bottomNote)}</text>
    <text x="66" y="${height - 38}" fill="#8d9aaa" font-size="12">${escapeXml(clip(sourceLine, 150))}</text>
  </svg>`;
}

async function buildChartFromTables(
  prompt: string,
  reviewedSources: WebSearchResult[],
  language: string,
  now = new Date(),
  userId?: string,
  origin: ChartData["origin"] = "verified-source",
  measurePrompt = prompt,
): Promise<ResearchChartOutcome> {
  if (isUnlicensedMarketDataRequest(prompt)) return { status: "market-data-unlicensed" };
  if (!isExplicitResearchChartRequest(prompt)) return { status: "not-requested" };

  // A table parsed directly from a fetched page remains useful even when the
  // separate prose-answer audit rejects every sentence in the draft.
  const evidenceSources = prepareEvidence(reviewedSources, now.getTime(), prompt);
  const tableCandidates = evidenceSources.flatMap((source) =>
    (source.tables ?? []).map((table) => {
      const structure = parseTableStructure(prompt, source, table);
      if (!structure) return null;
      const comparison = selectExplicitComparisonColumns(measurePrompt, table.headers, structure.columns);
      const preferred = comparison ? null : selectMeasureColumn(prompt, table.headers, structure.columns);
      const columns = comparison ?? (preferred === null ? structure.columns : [preferred]);
      const measures = columns.map((column) => parseTableMeasure(prompt, source, table, column, structure.relevance, language, origin))
        .filter((candidate): candidate is { data: ChartData; relevance: number } => candidate !== null);
      return measures.length
        ? {
          relevance: structure.relevance,
          qualityScore: source.qualityScore ?? 0,
          measures,
          dualAxisRequested: comparison !== null,
        }
        : null;
    }),
  ).filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
  if (!tableCandidates.length) return { status: "no-verified-table" };
  tableCandidates.sort((left, right) => right.relevance - left.relevance || right.qualityScore - left.qualityScore);
  const best = tableCandidates[0]!;
  const bestData = best.measures[0]!.data;
  const equivalent = (candidate: ChartData, reference: ChartData) =>
    candidate.measure === reference.measure &&
    candidate.points.length === reference.points.length &&
    candidate.points.every((point, index) =>
      normalize(point.label) === normalize(reference.points[index]!.label) &&
      point.value === reference.points[index]!.value,
    );
  if (tableCandidates.slice(1).some((candidate) =>
    candidate.relevance === best.relevance &&
    candidate.measures.some((measure) => !best.measures.some((bestMeasure) => equivalent(measure.data, bestMeasure.data))),
  )) {
    return { status: "no-verified-table" };
  }
  if (best.dualAxisRequested && best.measures.length !== 2) return { status: "no-verified-table" };
  if (best.measures.length > 1) {
    const comparison = best.dualAxisRequested
      ? buildDualAxisChartData(best.measures.map(({ data }) => data))
      : null;
    if (comparison) return renderResearchChart({ ...comparison, language, checkedAt: now });
    if (!userId) return { status: "no-verified-table" };
    const nowMs = now.getTime();
    for (const [key, pending] of pendingMeasureSelections) {
      if (pending.expiresAt <= nowMs) pendingMeasureSelections.delete(key);
    }
    while (pendingMeasureSelections.size >= 500) {
      pendingMeasureSelections.delete(pendingMeasureSelections.keys().next().value!);
    }
    const selectionId = randomUUID();
    pendingMeasureSelections.set(selectionId, {
      userId,
      data: best.measures.map(({ data }) => ({ ...data, language, checkedAt: now })),
      expiresAt: nowMs + MEASURE_SELECTION_TTL_MS,
    });
    return {
      status: "needs-measure",
      selectionId,
      measures: best.measures.map(({ data }) => data.measure),
    };
  }
  return renderResearchChart({ ...bestData, language, checkedAt: now });
}

export function buildVerifiedResearchChart(
  prompt: string,
  reviewedSources: WebSearchResult[],
  language: string,
  now = new Date(),
  userId?: string,
): Promise<ResearchChartOutcome> {
  return buildChartFromTables(prompt, reviewedSources, language, now, userId);
}

export function buildUserProvidedLinkChart(
  prompt: string,
  source: WebSearchResult,
  language: string,
  now = new Date(),
  userId?: string,
  measurePrompt = prompt,
): Promise<ResearchChartOutcome> {
  return buildChartFromTables(prompt, [source], language, now, userId, "provided-link", measurePrompt);
}

export type UserChartParseResult =
  | { ok: true; points: ChartPoint[]; kind: "bars" | "line" }
  | { ok: false; reason: "too-few-points" | "too-many-points" | "invalid-row" | "duplicate-label" };

export function parseUserChartPoints(input: string): UserChartParseResult {
  if (input.length > 3_000) return { ok: false, reason: "too-many-points" };
  const lines = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return { ok: false, reason: "too-few-points" };
  if (lines.length > 20) return { ok: false, reason: "too-many-points" };
  const points: ChartPoint[] = [];
  for (const line of lines) {
    const match = line.match(/^(.+?)\s*(?::|\||\t|;)\s*(.+)$/) ??
      line.match(/^([^,]+),\s*(.+)$/) ??
      line.match(/^(.+?)\s{2,}(.+)$/);
    if (!match) return { ok: false, reason: "invalid-row" };
    const label = match[1]!.trim();
    const rawValue = match[2]!.trim();
    const parsed = parseNumberText(rawValue);
    if (!label || label.length > 64 || !parsed) return { ok: false, reason: "invalid-row" };
    points.push({ label, value: parsed.value, rawValue });
  }
  if (new Set(points.map((point) => normalize(point.label))).size !== points.length) {
    return { ok: false, reason: "duplicate-label" };
  }
  const datePoints = points.map((point) => ({ ...point, timestamp: parseDateLabel(point.label) }));
  const kind = datePoints.length >= 3 && datePoints.every((point) => point.timestamp !== null) ? "line" : "bars";
  if (kind === "line") {
    datePoints.sort((a, b) => a.timestamp! - b.timestamp!);
    return { ok: true, points: datePoints.map(({ label, value, rawValue }) => ({ label, value, rawValue })), kind };
  }
  return { ok: true, points, kind };
}

export type UserChartOutcome =
  | Extract<ResearchChartOutcome, { status: "ready" | "render-failed" }>
  | { status: "invalid-user-data"; reason: Extract<UserChartParseResult, { ok: false }>["reason"] };

export async function buildUserProvidedChart(
  title: string,
  measure: string,
  input: string,
  language: string,
  now = new Date(),
): Promise<UserChartOutcome> {
  const parsed = parseUserChartPoints(input);
  if (!parsed.ok) return { status: "invalid-user-data", reason: parsed.reason };
  const cleanTitle = title.replace(/\s+/g, " ").trim().slice(0, 100);
  const cleanMeasure = measure.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!cleanTitle || !cleanMeasure) return { status: "invalid-user-data", reason: "invalid-row" };
  return renderResearchChart({
    kind: parsed.kind,
    title: cleanTitle,
    measure: cleanMeasure,
    points: parsed.points,
    sourceTitle: "User-entered data",
    sourceHost: "",
    origin: "provided-data",
    qualityScore: 0,
    language,
    checkedAt: now,
  });
}

function renderResearchChart(
  data: ChartData,
): Promise<Extract<ResearchChartOutcome, { status: "ready" | "render-failed" }>> {
  const provenance = data.origin === "verified-source"
    ? `Source: ${data.sourceTitle} (${data.sourceHost}).`
    : `${data.origin === "provided-link" ? `Source link: ${data.sourceHost}.` : "Source: values entered by the requester."} ${(ORIGIN_COPY[data.language] ?? ORIGIN_COPY.en!)[data.origin].footer}.`;
  const values = data.series
    ? data.series.map((series) => `${series.measure}: ${series.points.map((point) => `${point.label}: ${point.rawValue}`).join("; ")}`).join(". ")
    : data.points.map((point) => `${point.label}: ${point.rawValue}`).join("; ");
  const altText = `${data.title}. ${data.measure}. ${values}. ${provenance}`
    .slice(0, 1_000);
  const dataContext: ResearchChartDataContext = {
    title: data.title,
    series: data.series ?? [{ measure: data.measure, points: data.points }],
    sourceTitle: data.sourceTitle,
    sourceHost: data.sourceHost,
    origin: data.origin,
    ...(data.publishedAt ? { publishedAt: data.publishedAt } : {}),
    checkedAt: data.checkedAt.toISOString(),
  };
  return sharp(Buffer.from(chartSvg(data))).png({ compressionLevel: 9 }).toBuffer()
    .then((buffer) => ({
      status: "ready" as const,
      buffer,
      fileName: data.origin === "verified-source" ? "graphique-recherche-verifie.png" : "graphique-personnalise.png",
      altText,
      chartType: data.kind,
      dataContext,
    }))
    .catch(() => ({ status: "render-failed" as const }));
}

export async function completeResearchChartMeasureSelection(
  selectionId: string,
  userId: string,
  measureIndex: number,
  now = new Date(),
): Promise<ResearchChartSelectionOutcome> {
  const pending = pendingMeasureSelections.get(selectionId);
  if (!pending) return { status: "expired" };
  if (pending.userId !== userId) return { status: "forbidden" };
  pendingMeasureSelections.delete(selectionId);
  if (pending.expiresAt <= now.getTime()) return { status: "expired" };
  const data = pending.data[measureIndex];
  if (!data) return { status: "invalid" };
  return renderResearchChart({ ...data, checkedAt: now });
}

export function cancelResearchChartMeasureSelection(
  selectionId: string,
  userId: string,
  now = new Date(),
): "cancelled" | "expired" | "forbidden" {
  const pending = pendingMeasureSelections.get(selectionId);
  if (!pending || pending.expiresAt <= now.getTime()) {
    pendingMeasureSelections.delete(selectionId);
    return "expired";
  }
  if (pending.userId !== userId) return "forbidden";
  pendingMeasureSelections.delete(selectionId);
  return "cancelled";
}

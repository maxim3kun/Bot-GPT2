import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { buildUserProvidedChart, type UserChartOutcome } from "./research-charts.js";

const INPUT_TTL_MS = 10 * 60_000;
const MAX_PENDING_INPUTS = 500;
const pendingInputs = new Map<string, {
  userId: string;
  title: string;
  measure: string;
  language: string;
  expiresAt: number;
}>();

const COPY: Record<string, {
  prompt: string;
  button: string;
  noTableSent: string;
  noTableDmUnavailable: string;
  title: string;
  measure: string;
  values: string;
  placeholder: string;
  expired: string;
  forbidden: string;
  badValues: string;
  success: string;
  invalid: string;
  tooFew: string;
  tooMany: string;
  duplicate: string;
}> = {
  fr: {
    prompt: "Saisis chaque période et sa valeur sur une ligne. Exemple : `2022: 0` puis `2023: 0`. Les zéros sont conservés. Tes données et le graphique resteront dans ce MP.",
    button: "Saisir les données",
    noTableSent: "Je n’ai pas trouvé de tableau fiable. Je t’ai envoyé un formulaire privé pour saisir tes valeurs si tu veux créer ce graphique.",
    noTableDmUnavailable: "Je n’ai pas trouvé de tableau fiable. Je ne peux pas t’envoyer le formulaire privé; active les MP si tu veux saisir tes valeurs.",
    title: "Titre du graphique",
    measure: "Nom et unité de la valeur",
    values: "Période : valeur, une ligne par point",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Ce formulaire a expiré. Renvoie ta demande de graphique.",
    forbidden: "Seule la personne qui a demandé ce graphique peut le remplir.",
    badValues: "Je n’ai pas pu tracer ces données. Vérifie le format et réessaie.",
    success: "Graphique créé à partir des données saisies. Elles n’ont pas été vérifiées par une source externe.",
    invalid: "Chaque ligne doit suivre le format `période: nombre`, par exemple `2022: 0`.",
    tooFew: "Ajoute au moins deux lignes au format `période: nombre`.",
    tooMany: "Le graphique accepte au maximum 20 lignes.",
    duplicate: "Deux lignes ont la même période. Utilise une seule valeur par période.",
  },
  en: {
    prompt: "Enter one period and value per line, for example `2022: 0` and `2023: 0`. Zeros are kept. Your data and chart stay in this DM.",
    button: "Enter data",
    noTableSent: "I couldn't find a reliable table. I sent you a private form in case you'd like to enter values for this chart.",
    noTableDmUnavailable: "I couldn't find a reliable table or send you the private form. Enable DMs if you'd like to enter values.",
    title: "Chart title",
    measure: "Value name and unit",
    values: "Period: value, one point per line",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "This form expired. Send your chart request again.",
    forbidden: "Only the person who requested this chart can fill it in.",
    badValues: "I couldn't chart those values. Check the format and try again.",
    success: "Chart created from the values you entered. They have not been externally verified.",
    invalid: "Each line must use `period: number`, for example `2022: 0`.",
    tooFew: "Add at least two `period: number` lines.",
    tooMany: "A chart can contain at most 20 lines.",
    duplicate: "Two lines use the same period. Use one value per period.",
  },
  es: {
    prompt: "Escribe un periodo y un valor por línea, por ejemplo `2022: 0` y `2023: 0`. Los ceros se conservan. Tus datos y el gráfico permanecerán en este mensaje privado.",
    button: "Introducir datos",
    noTableSent: "No encontré una tabla fiable. Te envié un formulario privado por si quieres introducir los valores.",
    noTableDmUnavailable: "No encontré una tabla fiable y no pude enviarte el formulario privado. Activa los mensajes privados si quieres introducir los valores.",
    title: "Título del gráfico",
    measure: "Nombre y unidad del valor",
    values: "Periodo: valor, un punto por línea",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Este formulario ha caducado. Vuelve a enviar la solicitud.",
    forbidden: "Solo quien pidió el gráfico puede completarlo.",
    badValues: "No pude representar esos datos. Comprueba el formato e inténtalo de nuevo.",
    success: "Gráfico creado con los datos introducidos. No se han verificado externamente.",
    invalid: "Cada línea debe usar `periodo: número`, por ejemplo `2022: 0`.",
    tooFew: "Añade al menos dos líneas `periodo: número`.",
    tooMany: "El gráfico admite un máximo de 20 líneas.",
    duplicate: "Dos líneas tienen el mismo periodo. Usa un solo valor por periodo.",
  },
  de: {
    prompt: "Gib pro Zeile einen Zeitraum und einen Wert ein, zum Beispiel `2022: 0` und `2023: 0`. Nullen bleiben erhalten. Deine Daten und das Diagramm bleiben in dieser Direktnachricht.",
    button: "Daten eingeben",
    noTableSent: "Ich habe keine zuverlässige Tabelle gefunden und dir ein privates Formular zum Eingeben eigener Werte gesendet.",
    noTableDmUnavailable: "Ich habe keine zuverlässige Tabelle gefunden und konnte dir kein privates Formular senden. Aktiviere Direktnachrichten, um eigene Werte einzugeben.",
    title: "Diagrammtitel",
    measure: "Wertname und Einheit",
    values: "Zeitraum: Wert, ein Punkt je Zeile",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Dieses Formular ist abgelaufen. Sende die Diagrammanfrage erneut.",
    forbidden: "Nur die anfragende Person kann dieses Diagramm ausfüllen.",
    badValues: "Diese Werte konnten nicht dargestellt werden. Prüfe das Format und versuche es erneut.",
    success: "Diagramm mit deinen Eingaben erstellt. Die Werte wurden nicht extern geprüft.",
    invalid: "Jede Zeile muss `Zeitraum: Zahl` verwenden, zum Beispiel `2022: 0`.",
    tooFew: "Füge mindestens zwei Zeilen im Format `Zeitraum: Zahl` hinzu.",
    tooMany: "Ein Diagramm kann höchstens 20 Zeilen enthalten.",
    duplicate: "Zwei Zeilen haben denselben Zeitraum. Verwende einen Wert je Zeitraum.",
  },
  pt: {
    prompt: "Indica um período e um valor por linha, por exemplo `2022: 0` e `2023: 0`. Os zeros são mantidos. Os dados e o gráfico ficam nesta mensagem privada.",
    button: "Introduzir dados",
    noTableSent: "Não encontrei uma tabela fiável. Enviei-te um formulário privado caso queiras inserir os valores.",
    noTableDmUnavailable: "Não encontrei uma tabela fiável nem consegui enviar o formulário privado. Ativa as mensagens privadas para inserir valores.",
    title: "Título do gráfico",
    measure: "Nome e unidade do valor",
    values: "Período: valor, um ponto por linha",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Este formulário expirou. Envia novamente o pedido de gráfico.",
    forbidden: "Só quem pediu o gráfico pode preenchê-lo.",
    badValues: "Não consegui representar estes valores. Confirma o formato e tenta novamente.",
    success: "Gráfico criado com os valores introduzidos. Não foram verificados externamente.",
    invalid: "Cada linha deve usar `período: número`, por exemplo `2022: 0`.",
    tooFew: "Adiciona pelo menos duas linhas `período: número`.",
    tooMany: "O gráfico aceita no máximo 20 linhas.",
    duplicate: "Duas linhas têm o mesmo período. Usa um valor por período.",
  },
  it: {
    prompt: "Inserisci un periodo e un valore per riga, ad esempio `2022: 0` e `2023: 0`. Gli zeri vengono mantenuti. I dati e il grafico resteranno in questo messaggio privato.",
    button: "Inserisci dati",
    noTableSent: "Non ho trovato una tabella affidabile. Ti ho inviato un modulo privato per inserire i valori, se vuoi.",
    noTableDmUnavailable: "Non ho trovato una tabella affidabile e non sono riuscito a inviarti il modulo privato. Attiva i messaggi privati per inserire i valori.",
    title: "Titolo del grafico",
    measure: "Nome e unità del valore",
    values: "Periodo: valore, un punto per riga",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Questo modulo è scaduto. Invia di nuovo la richiesta.",
    forbidden: "Solo chi ha richiesto il grafico può compilarlo.",
    badValues: "Non sono riuscito a rappresentare questi valori. Controlla il formato e riprova.",
    success: "Grafico creato con i valori inseriti. Non sono stati verificati esternamente.",
    invalid: "Ogni riga deve usare `periodo: numero`, ad esempio `2022: 0`.",
    tooFew: "Aggiungi almeno due righe `periodo: numero`.",
    tooMany: "Il grafico accetta al massimo 20 righe.",
    duplicate: "Due righe hanno lo stesso periodo. Usa un solo valore per periodo.",
  },
  ja: {
    prompt: "1行に期間と値を1つずつ入力してください。例: `2022: 0`、`2023: 0`。ゼロもそのまま扱います。データとグラフはこのDM内にとどまります。",
    button: "データを入力",
    noTableSent: "信頼できる表が見つからなかったため、値を入力できる非公開フォームをDMで送りました。",
    noTableDmUnavailable: "信頼できる表が見つからず、非公開フォームも送れませんでした。値を入力するにはDMを有効にしてください。",
    title: "グラフのタイトル",
    measure: "値の名前と単位",
    values: "期間: 値（1行に1点）",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "フォームの期限が切れました。もう一度グラフを依頼してください。",
    forbidden: "このグラフを依頼した人だけが入力できます。",
    badValues: "この値をグラフにできませんでした。形式を確認して再試行してください。",
    success: "入力した値からグラフを作成しました。外部での検証は行っていません。",
    invalid: "各行を `期間: 数値` の形式で入力してください。例: `2022: 0`。",
    tooFew: "`期間: 数値` の行を2行以上入力してください。",
    tooMany: "グラフには最大20行まで入力できます。",
    duplicate: "同じ期間が重複しています。期間ごとに1つの値を入力してください。",
  },
  nl: {
    prompt: "Vul één periode en waarde per regel in, bijvoorbeeld `2022: 0` en `2023: 0`. Nullen blijven behouden. Je gegevens en grafiek blijven in dit privébericht.",
    button: "Gegevens invoeren",
    noTableSent: "Ik vond geen betrouwbare tabel. Ik heb je een privéformulier gestuurd om eventueel zelf waarden in te voeren.",
    noTableDmUnavailable: "Ik vond geen betrouwbare tabel en kon het privéformulier niet sturen. Schakel privéberichten in om zelf waarden in te voeren.",
    title: "Grafiektitel",
    measure: "Naam en eenheid van de waarde",
    values: "Periode: waarde, één punt per regel",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Dit formulier is verlopen. Verstuur je grafiekverzoek opnieuw.",
    forbidden: "Alleen de aanvrager kan deze grafiek invullen.",
    badValues: "Ik kon deze waarden niet weergeven. Controleer het formaat en probeer opnieuw.",
    success: "Grafiek gemaakt met de ingevoerde waarden. Ze zijn niet extern gecontroleerd.",
    invalid: "Elke regel moet `periode: getal` gebruiken, bijvoorbeeld `2022: 0`.",
    tooFew: "Voeg minstens twee regels `periode: getal` toe.",
    tooMany: "Een grafiek kan maximaal 20 regels bevatten.",
    duplicate: "Twee regels hebben dezelfde periode. Gebruik één waarde per periode.",
  },
  ru: {
    prompt: "Укажите период и значение в каждой строке, например `2022: 0` и `2023: 0`. Нули сохраняются. Данные и график останутся в личном сообщении.",
    button: "Ввести данные",
    noTableSent: "Надёжная таблица не найдена. Я отправил личную форму, если вы хотите ввести значения самостоятельно.",
    noTableDmUnavailable: "Надёжная таблица не найдена, и личную форму отправить не удалось. Включите личные сообщения, чтобы ввести значения.",
    title: "Название графика",
    measure: "Название и единица значения",
    values: "Период: значение, одна точка в строке",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Срок действия формы истёк. Отправьте запрос на график ещё раз.",
    forbidden: "Заполнить график может только автор запроса.",
    badValues: "Не удалось построить график по этим значениям. Проверьте формат и повторите попытку.",
    success: "График построен по введённым значениям. Они не проверялись по внешним источникам.",
    invalid: "Каждая строка должна иметь формат `период: число`, например `2022: 0`.",
    tooFew: "Добавьте минимум две строки `период: число`.",
    tooMany: "В графике может быть не более 20 строк.",
    duplicate: "В двух строках указан одинаковый период. Используйте одно значение на период.",
  },
  pl: {
    prompt: "Wpisz jeden okres i wartość w każdym wierszu, na przykład `2022: 0` i `2023: 0`. Zera pozostają bez zmian. Dane i wykres pozostaną w tej prywatnej wiadomości.",
    button: "Wpisz dane",
    noTableSent: "Nie znalazłem wiarygodnej tabeli. Wysłałem prywatny formularz, jeśli chcesz samodzielnie wpisać wartości.",
    noTableDmUnavailable: "Nie znalazłem wiarygodnej tabeli i nie mogłem wysłać prywatnego formularza. Włącz wiadomości prywatne, aby wpisać wartości.",
    title: "Tytuł wykresu",
    measure: "Nazwa i jednostka wartości",
    values: "Okres: wartość, jeden punkt w wierszu",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Formularz wygasł. Wyślij prośbę o wykres ponownie.",
    forbidden: "Tylko autor prośby może wypełnić ten wykres.",
    badValues: "Nie udało się przedstawić tych danych. Sprawdź format i spróbuj ponownie.",
    success: "Wykres utworzono z wprowadzonych wartości. Nie zostały zweryfikowane zewnętrznie.",
    invalid: "Każdy wiersz musi mieć format `okres: liczba`, na przykład `2022: 0`.",
    tooFew: "Dodaj co najmniej dwa wiersze `okres: liczba`.",
    tooMany: "Wykres może zawierać najwyżej 20 wierszy.",
    duplicate: "Dwa wiersze mają ten sam okres. Użyj jednej wartości na okres.",
  },
  tr: {
    prompt: "Her satıra bir dönem ve değer gir; örnek: `2022: 0`, `2023: 0`. Sıfırlar korunur. Verilerin ve grafik bu özel mesajda kalır.",
    button: "Verileri gir",
    noTableSent: "Güvenilir bir tablo bulamadım. Değerleri girmek istersen diye sana özel bir form gönderdim.",
    noTableDmUnavailable: "Güvenilir bir tablo bulamadım ve özel formu gönderemedim. Değerleri girmek için özel mesajları aç.",
    title: "Grafik başlığı",
    measure: "Değerin adı ve birimi",
    values: "Dönem: değer, her satırda bir nokta",
    placeholder: "2022: 0\n2023: 0\n2024: 0",
    expired: "Bu formun süresi doldu. Grafik isteğini tekrar gönder.",
    forbidden: "Bu grafiği yalnızca isteği yapan kişi doldurabilir.",
    badValues: "Bu değerleri grafiğe aktaramadım. Biçimi kontrol edip tekrar dene.",
    success: "Grafik girdiğin değerlerle oluşturuldu. Değerler haricen doğrulanmadı.",
    invalid: "Her satır `dönem: sayı` biçiminde olmalı; örnek: `2022: 0`.",
    tooFew: "En az iki `dönem: sayı` satırı ekle.",
    tooMany: "Grafik en fazla 20 satır içerebilir.",
    duplicate: "İki satırda aynı dönem var. Her dönem için tek değer kullan.",
  },
};

function copyFor(language: string) {
  return COPY[language] ?? COPY.en!;
}

export function isUserProvidedChartRequest(prompt: string): boolean {
  const normalized = prompt.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const withoutImperativeMe = normalized.replace(
    /\b(fais|cree|montre|affiche|donne|make|create|show|give)-moi\b/g,
    "$1",
  );
  const personalMetric = /\b(?:mon|ma|mes|moi|my|mine|our|ours|mi|mis|mio|mia|meine|mein|meiner|meines|nostro|nostra|私の|내)\b/.test(
    withoutImperativeMe,
  );
  const explicitUserData = /\b(?:custom|customized|customised|personnalise|personnalisee|personnalises|personnalisees|mes donnees|mes valeurs|mes propres donnees|avec mes valeurs|my data|my values|own data|own values|user provided data)\b/.test(
    normalized,
  );
  return personalMetric || explicitUserData;
}

export function chartInputFallbackCopy(language: string, sentToDm: boolean): string {
  const copy = copyFor(language);
  return sentToDm ? copy.noTableSent : copy.noTableDmUnavailable;
}

function shortText(value: string, limit: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, limit);
}

export function createResearchChartInputPrompt(userId: string, prompt: string, language: string, now = Date.now()) {
  for (const [id, entry] of pendingInputs) if (entry.expiresAt <= now) pendingInputs.delete(id);
  while (pendingInputs.size >= MAX_PENDING_INPUTS) pendingInputs.delete(pendingInputs.keys().next().value!);
  const text = prompt
    .replace(/<@!?\d+>/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\b(?:fais(?:-moi)?|cr[eé]e(?:-moi)?|montre(?:-moi)?|affiche(?:-moi)?|make|create|show)\b/gi, "")
    .replace(/\b(?:un|une|le|la|les|des|du|de|sur|graphique|graphe|courbe|diagramme|chart|graph|plot)\b/gi, "")
    .replace(/[?!]/g, " ");
  let title = shortText(text, 80) || (language === "fr" ? "Mon graphique" : "My chart");
  if (/relation/i.test(title)) title = language === "fr" ? "Nombre de mes relations" : "My relationships";
  const relationTitle = /relation/i.test(title)
    ? language === "fr" ? "Nombre de relations" : "Number of relationships"
    : title;
  const id = randomUUID();
  pendingInputs.set(id, {
    userId,
    title,
    measure: relationTitle,
    language,
    expiresAt: now + INPUT_TTL_MS,
  });
  const copy = copyFor(language);
  const button = new ButtonBuilder()
    .setCustomId(`ai_chart_input_open:${id}`)
    .setLabel(copy.button)
    .setStyle(ButtonStyle.Primary);
  return {
    id,
    content: copy.prompt,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
  };
}

export function cancelResearchChartInputPrompt(id: string): void {
  pendingInputs.delete(id);
}

export async function openResearchChartInputModal(
  interaction: ButtonInteraction,
  now = Date.now(),
): Promise<"opened" | "expired" | "forbidden" | "invalid"> {
  const match = /^ai_chart_input_open:([0-9a-f-]{36})$/.exec(interaction.customId);
  if (!match) return "invalid";
  const pending = pendingInputs.get(match[1]!);
  if (!pending || pending.expiresAt <= now) {
    pendingInputs.delete(match[1]!);
    return "expired";
  }
  if (interaction.guildId || pending.userId !== interaction.user.id) return "forbidden";
  const copy = copyFor(pending.language);
  const modal = new ModalBuilder()
    .setCustomId(`ai_chart_input_submit:${match[1]}`)
    .setTitle(copy.title);
  const title = new TextInputBuilder()
    .setCustomId("chart_title")
    .setLabel(copy.title)
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(true)
    .setValue(pending.title);
  const measure = new TextInputBuilder()
    .setCustomId("chart_measure")
    .setLabel(copy.measure)
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setRequired(true)
    .setValue(pending.measure);
  const values = new TextInputBuilder()
    .setCustomId("chart_values")
    .setLabel(copy.values)
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(3_000)
    .setRequired(true)
    .setPlaceholder(copy.placeholder);
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(title),
    new ActionRowBuilder<TextInputBuilder>().addComponents(measure),
    new ActionRowBuilder<TextInputBuilder>().addComponents(values),
  );
  await interaction.showModal(modal);
  return "opened";
}

export async function submitResearchChartInput(
  interaction: ModalSubmitInteraction,
  now = Date.now(),
): Promise<{ status: "ready" | "render-failed" | "invalid" | "expired" | "forbidden"; copy: string; result?: UserChartOutcome }> {
  const match = /^ai_chart_input_submit:([0-9a-f-]{36})$/.exec(interaction.customId);
  if (!match) return { status: "invalid", copy: copyFor("en").badValues };
  const pending = pendingInputs.get(match[1]!);
  if (!pending || pending.expiresAt <= now) {
    pendingInputs.delete(match[1]!);
    return { status: "expired", copy: copyFor(pending?.language ?? "en").expired };
  }
  const copy = copyFor(pending.language);
  if (interaction.guildId || pending.userId !== interaction.user.id) {
    return { status: "forbidden", copy: copy.forbidden };
  }
  const result = await buildUserProvidedChart(
    interaction.fields.getTextInputValue("chart_title"),
    interaction.fields.getTextInputValue("chart_measure"),
    interaction.fields.getTextInputValue("chart_values"),
    pending.language,
  );
  if (result.status === "invalid-user-data") {
    const validationCopy = result.reason === "too-few-points" ? copy.tooFew
      : result.reason === "too-many-points" ? copy.tooMany
        : result.reason === "duplicate-label" ? copy.duplicate
          : copy.invalid;
    return { status: "invalid", copy: `${validationCopy}\n${copy.badValues}`, result };
  }
  pendingInputs.delete(match[1]!);
  return {
    status: result.status,
    copy: result.status === "ready" ? copy.success : copy.badValues,
    result,
  };
}

export function chartInputPendingCount(): number {
  return pendingInputs.size;
}

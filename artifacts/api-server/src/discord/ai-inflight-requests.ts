import { createHash } from "node:crypto";
import type { UserLang } from "./user-lang-store.js";

export interface AiInFlightRequestIdentity {
  guildId: string | null;
  channelId: string;
  userId: string;
  personaId: string | null;
  surface: string;
  text: string;
  replyToMessageId?: string | null;
  attachmentIds?: readonly string[];
}

export type AiInFlightStart<T> =
  | { status: "started" | "joined"; promise: Promise<T> }
  | { status: "full" };

function identityKey(identity: AiInFlightRequestIdentity): string {
  const normalizedText = identity.text
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("en");
  const payload = JSON.stringify([
    identity.guildId ?? "dm",
    identity.channelId,
    identity.userId,
    identity.personaId ?? "assistant",
    identity.surface,
    normalizedText,
    identity.replyToMessageId ?? null,
    identity.attachmentIds ?? [],
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

export class AiInFlightRequestRegistry {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly maxPending = 500) {}

  start<T>(identity: AiInFlightRequestIdentity, work: () => Promise<T>): AiInFlightStart<T> {
    const key = identityKey(identity);
    const existing = this.pending.get(key);
    if (existing) return { status: "joined", promise: existing as Promise<T> };
    if (this.pending.size >= this.maxPending) return { status: "full" };

    const promise = Promise.resolve().then(work);
    this.pending.set(key, promise);
    const clear = () => {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    };
    void promise.then(clear, clear);
    return { status: "started", promise };
  }

  get size(): number {
    return this.pending.size;
  }
}

export type AiInFlightNotice = "joined" | "finished" | "failed" | "full";

export function aiInFlightNotice(language: UserLang, notice: AiInFlightNotice): string {
  const copy: Record<UserLang, Record<AiInFlightNotice, string>> = {
    en: {
      joined: "⏳ I already received this request and am working on it. I won't start a second generation or action.",
      finished: "ℹ️ Processing has finished. Check the first request for its answer or any failure message before retrying.",
      failed: "⚠️ The original request failed or its result isn't confirmed. Check before sending it again.",
      full: "⏳ Too many AI requests are running. No new request was started; try again shortly.",
    },
    fr: {
      joined: "⏳ J’ai déjà reçu cette demande et je la traite. Je ne lance pas une deuxième génération ou action.",
      finished: "ℹ️ Le traitement est terminé. Vérifie la première demande pour voir la réponse ou son éventuel message d’échec avant de réessayer.",
      failed: "⚠️ Le traitement initial a échoué ou son résultat n’est pas confirmé. Vérifie avant de renvoyer la demande.",
      full: "⏳ Trop de demandes IA sont déjà en cours. Aucune nouvelle demande n’a été lancée; réessaie un peu plus tard.",
    },
    es: {
      joined: "⏳ Ya recibí esta solicitud y la estoy procesando. No iniciaré otra generación ni acción.",
      finished: "ℹ️ El procesamiento terminó. Revisa la primera solicitud para ver la respuesta o el posible error antes de volver a intentarlo.",
      failed: "⚠️ La solicitud inicial falló o su resultado no está confirmado. Compruébalo antes de enviarla de nuevo.",
      full: "⏳ Hay demasiadas solicitudes de IA en curso. No se inició otra; inténtalo de nuevo en un momento.",
    },
    de: {
      joined: "⏳ Ich habe diese Anfrage bereits erhalten und bearbeite sie. Ich starte keine zweite Generierung oder Aktion.",
      finished: "ℹ️ Die Verarbeitung ist abgeschlossen. Prüfe die erste Anfrage auf eine Antwort oder Fehlermeldung, bevor du es erneut versuchst.",
      failed: "⚠️ Die ursprüngliche Anfrage ist fehlgeschlagen oder ihr Ergebnis ist unbestätigt. Prüfe das, bevor du sie erneut sendest.",
      full: "⏳ Es laufen zu viele KI-Anfragen. Es wurde keine neue gestartet; versuche es gleich noch einmal.",
    },
    pt: {
      joined: "⏳ Já recebi este pedido e estou a processá-lo. Não vou iniciar uma segunda geração ou ação.",
      finished: "ℹ️ O processamento terminou. Verifica o primeiro pedido para consultar a resposta ou um possível erro antes de tentar novamente.",
      failed: "⚠️ O pedido inicial falhou ou o resultado não foi confirmado. Verifica antes de o enviar novamente.",
      full: "⏳ Há demasiados pedidos de IA em curso. Não foi iniciado outro; tenta novamente daqui a pouco.",
    },
    it: {
      joined: "⏳ Ho già ricevuto questa richiesta e la sto elaborando. Non avvierò una seconda generazione o azione.",
      finished: "ℹ️ L’elaborazione è terminata. Controlla la prima richiesta per la risposta o eventuali errori prima di riprovare.",
      failed: "⚠️ La richiesta iniziale è fallita o il risultato non è confermato. Verifica prima di inviarla di nuovo.",
      full: "⏳ Ci sono troppe richieste IA in corso. Non ne è stata avviata un’altra; riprova tra poco.",
    },
    ja: {
      joined: "⏳ このリクエストはすでに受け取り、処理中です。生成や操作を重複して開始しません。",
      finished: "ℹ️ 処理が完了しました。再試行する前に、最初のリクエストの回答やエラーを確認してください。",
      failed: "⚠️ 最初のリクエストは失敗したか、結果を確認できません。再送信する前に確認してください。",
      full: "⏳ AIリクエストが多すぎます。新しい処理は開始していません。少し待ってから再試行してください。",
    },
    nl: {
      joined: "⏳ Ik heb dit verzoek al ontvangen en ben ermee bezig. Ik start geen tweede generatie of actie.",
      finished: "ℹ️ De verwerking is klaar. Controleer het eerste verzoek op het antwoord of een fout voordat je het opnieuw probeert.",
      failed: "⚠️ Het eerste verzoek is mislukt of het resultaat is niet bevestigd. Controleer dit voordat je het opnieuw verstuurt.",
      full: "⏳ Er lopen te veel AI-verzoeken. Er is geen nieuw verzoek gestart; probeer het straks opnieuw.",
    },
    ru: {
      joined: "⏳ Я уже получил этот запрос и обрабатываю его. Вторую генерацию или действие я не запускаю.",
      finished: "ℹ️ Обработка завершена. Перед повторной отправкой проверьте ответ или возможную ошибку в первом запросе.",
      failed: "⚠️ Первый запрос завершился ошибкой или его результат не подтверждён. Проверьте его перед повторной отправкой.",
      full: "⏳ Сейчас выполняется слишком много запросов к ИИ. Новый запрос не запущен; попробуйте чуть позже.",
    },
    pl: {
      joined: "⏳ Otrzymałem już to żądanie i je przetwarzam. Nie uruchomię drugiego generowania ani działania.",
      finished: "ℹ️ Przetwarzanie zakończone. Przed ponowną próbą sprawdź odpowiedź lub ewentualny błąd przy pierwszym żądaniu.",
      failed: "⚠️ Pierwsze żądanie nie powiodło się lub jego wynik nie jest potwierdzony. Sprawdź je przed ponownym wysłaniem.",
      full: "⏳ Trwa zbyt wiele żądań AI. Nie uruchomiono nowego; spróbuj ponownie za chwilę.",
    },
    tr: {
      joined: "⏳ Bu isteği zaten aldım ve işliyorum. İkinci bir üretim veya işlem başlatmayacağım.",
      finished: "ℹ️ İşlem tamamlandı. Yeniden denemeden önce ilk isteğin yanıtını veya hata mesajını kontrol et.",
      failed: "⚠️ İlk istek başarısız oldu veya sonucu doğrulanmadı. Yeniden göndermeden önce kontrol et.",
      full: "⏳ Çok fazla yapay zekâ isteği işleniyor. Yeni bir istek başlatılmadı; biraz sonra tekrar dene.",
    },
  };
  return copy[language][notice];
}

import { logger } from "../lib/logger.js";
import {
  getModuleLastFailureAt,
  recordModuleSuccess,
  reportModuleFailure,
  resetModuleProbe,
  shouldUseModuleFallback,
  type TechnicianContext,
  type TechnicianDependencyName,
  type TechnicianModuleName,
} from "./module-technician.js";
import type { UserLang } from "./user-lang-store.js";

export type ModuleFallbackReason = "operation_failed" | "circuit_open";

export interface ModuleFallbackContext {
  reason: ModuleFallbackReason;
  error?: unknown;
}

export async function runModuleWithFallback<T>(
  context: TechnicianContext,
  moduleName: TechnicianModuleName,
  operation: () => Promise<T>,
  fallback: (context: ModuleFallbackContext) => Promise<T>,
  dependency?: TechnicianDependencyName,
): Promise<T> {
  if (shouldUseModuleFallback(moduleName)) {
    return fallback({ reason: "circuit_open" });
  }

  const failureBeforeRun = getModuleLastFailureAt(moduleName);
  try {
    const result = await operation();
    if (result !== false && getModuleLastFailureAt(moduleName) === failureBeforeRun) {
      recordModuleSuccess(moduleName, dependency);
    } else if (result === false) {
      resetModuleProbe(moduleName);
    }
    return result;
  } catch (error) {
    await reportModuleFailure(context, moduleName, error, dependency);
    try {
      return await fallback({ reason: "operation_failed", error });
    } catch (fallbackError) {
      logger.error({ err: fallbackError, module: moduleName }, "Module fallback failed");
      throw fallbackError;
    }
  }
}

export function moduleFallbackMessage(
  moduleName: TechnicianModuleName,
  language: string,
  command?: string,
): string {
  const lang = language.toLowerCase().split(/[-_]/u)[0] as UserLang;
  const strings: Record<UserLang, {
    command: (name: string) => string;
    music: string;
    admin: string;
    service: string;
  }> = {
    fr: {
      command: name => `⚠️ La commande \`${name}\` n’a pas pu être terminée. Vérifie si elle a eu un effet avant de la relancer; l’erreur est enregistrée pour diagnostic.`,
      music: "⚠️ Le service musical demandé est indisponible. La lecture n’est pas confirmée; réessaie un peu plus tard.",
      admin: "⚠️ Le réglage n’a pas pu être appliqué. Vérifie son état avant de réessayer.",
      service: "⚠️ Le service nécessaire à cette action n’a pas répondu correctement. Aucune réussite n’est confirmée; réessaie un peu plus tard.",
    },
    en: {
      command: name => `⚠️ The \`${name}\` command could not be completed. Check whether it had an effect before retrying; the error was recorded for diagnostics.`,
      music: "⚠️ The requested music service did not respond correctly. Playback is not confirmed; try again shortly.",
      admin: "⚠️ The setting could not be applied. Check its status before trying again.",
      service: "⚠️ The service needed for this action did not respond correctly. No success is confirmed; try again shortly.",
    },
    es: {
      command: name => `⚠️ No se pudo completar el comando \`${name}\`. Comprueba si tuvo efecto antes de repetirlo; el error se registró para el diagnóstico.`,
      music: "⚠️ El servicio de música solicitado no respondió correctamente. La reproducción no está confirmada; vuelve a intentarlo más tarde.",
      admin: "⚠️ No se pudo aplicar el ajuste. Comprueba su estado antes de volver a intentarlo.",
      service: "⚠️ El servicio necesario para esta acción no respondió correctamente. No se confirmó ningún resultado; inténtalo más tarde.",
    },
    de: {
      command: name => `⚠️ Der Befehl \`${name}\` konnte nicht abgeschlossen werden. Prüfe vor einem erneuten Versuch, ob er bereits etwas bewirkt hat; der Fehler wurde für die Diagnose protokolliert.`,
      music: "⚠️ Der angeforderte Musikdienst hat nicht richtig geantwortet. Die Wiedergabe ist nicht bestätigt; versuche es später erneut.",
      admin: "⚠️ Die Einstellung konnte nicht übernommen werden. Prüfe ihren Status, bevor du es erneut versuchst.",
      service: "⚠️ Der für diese Aktion benötigte Dienst hat nicht richtig geantwortet. Ein Erfolg ist nicht bestätigt; versuche es später erneut.",
    },
    pt: {
      command: name => `⚠️ Não foi possível concluir o comando \`${name}\`. Verifica se teve efeito antes de tentar novamente; o erro foi registado para diagnóstico.`,
      music: "⚠️ O serviço de música solicitado não respondeu corretamente. A reprodução não está confirmada; tenta novamente mais tarde.",
      admin: "⚠️ Não foi possível aplicar a definição. Verifica o estado antes de tentar novamente.",
      service: "⚠️ O serviço necessário para esta ação não respondeu corretamente. Não há confirmação de sucesso; tenta novamente mais tarde.",
    },
    it: {
      command: name => `⚠️ Non è stato possibile completare il comando \`${name}\`. Controlla se ha avuto effetto prima di riprovare; l’errore è stato registrato per la diagnosi.`,
      music: "⚠️ Il servizio musicale richiesto non ha risposto correttamente. La riproduzione non è confermata; riprova più tardi.",
      admin: "⚠️ Non è stato possibile applicare l’impostazione. Controllane lo stato prima di riprovare.",
      service: "⚠️ Il servizio necessario per questa azione non ha risposto correttamente. Nessun risultato è confermato; riprova più tardi.",
    },
    ja: {
      command: name => `⚠️ コマンド \`${name}\` を完了できませんでした。再実行する前に処理済みでないか確認してください。エラーは診断用に記録されました。`,
      music: "⚠️ 音楽サービスが正常に応答しませんでした。再生は確認できていません。しばらくしてから再試行してください。",
      admin: "⚠️ 設定を適用できませんでした。再試行する前に状態を確認してください。",
      service: "⚠️ 操作に必要なサービスが正常に応答しませんでした。成功は確認できていません。しばらくしてから再試行してください。",
    },
    nl: {
      command: name => `⚠️ Opdracht \`${name}\` kon niet worden voltooid. Controleer vóór een nieuwe poging of er al iets is gebeurd; de fout is vastgelegd voor diagnose.`,
      music: "⚠️ De gevraagde muziekdienst reageerde niet goed. Afspelen is niet bevestigd; probeer het later opnieuw.",
      admin: "⚠️ De instelling kon niet worden toegepast. Controleer de status voordat je het opnieuw probeert.",
      service: "⚠️ De dienst die nodig is voor deze actie reageerde niet goed. Succes is niet bevestigd; probeer het later opnieuw.",
    },
    ru: {
      command: name => `⚠️ Не удалось выполнить команду \`${name}\`. Перед повтором проверьте, не сработала ли она; ошибка записана для диагностики.`,
      music: "⚠️ Музыкальный сервис не ответил корректно. Воспроизведение не подтверждено; попробуйте позже.",
      admin: "⚠️ Не удалось применить настройку. Проверьте её состояние перед повторной попыткой.",
      service: "⚠️ Сервис, необходимый для этого действия, не ответил корректно. Успех не подтверждён; попробуйте позже.",
    },
    pl: {
      command: name => `⚠️ Nie udało się wykonać polecenia \`${name}\`. Przed ponowną próbą sprawdź, czy nie przyniosło skutku; błąd zapisano do diagnostyki.`,
      music: "⚠️ Usługa muzyczna nie odpowiedziała prawidłowo. Odtwarzanie nie jest potwierdzone; spróbuj później.",
      admin: "⚠️ Nie udało się zastosować ustawienia. Sprawdź jego stan przed ponowną próbą.",
      service: "⚠️ Usługa potrzebna do tej akcji nie odpowiedziała prawidłowo. Sukces nie jest potwierdzony; spróbuj później.",
    },
    tr: {
      command: name => `⚠️ \`${name}\` komutu tamamlanamadı. Yeniden denemeden önce işlem yapılıp yapılmadığını kontrol et; hata tanılama için kaydedildi.`,
      music: "⚠️ İstenen müzik hizmeti düzgün yanıt vermedi. Çalma işlemi doğrulanmadı; biraz sonra yeniden dene.",
      admin: "⚠️ Ayar uygulanamadı. Yeniden denemeden önce durumunu kontrol et.",
      service: "⚠️ Bu işlem için gereken hizmet düzgün yanıt vermedi. Başarı doğrulanmadı; biraz sonra yeniden dene.",
    },
  };
  const localized = strings[lang] ?? strings.en;
  if (command) return localized.command(command);
  if (moduleName === "music") return localized.music;
  if (moduleName === "admin") return localized.admin;
  return localized.service;
}


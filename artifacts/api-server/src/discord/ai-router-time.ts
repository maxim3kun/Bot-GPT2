import type { UserLang } from "./user-lang-store.js";
import { WEATHER_TERMS, includesAny, normalize } from "./ai-router-shared.js";

const CITY_TIMEZONES: Record<string, string> = {
  "paris": "Europe/Paris",
  "france": "Europe/Paris",
  "londres": "Europe/London",
  "london": "Europe/London",
  "new york": "America/New_York",
  "new-york": "America/New_York",
  "montreal": "America/Toronto",
  "montréal": "America/Toronto",
  "toronto": "America/Toronto",
  "los angeles": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles",
  "mexico": "America/Mexico_City",
  "mexico city": "America/Mexico_City",
  "sao paulo": "America/Sao_Paulo",
  "são paulo": "America/Sao_Paulo",
  "bresil": "America/Sao_Paulo",
  "brasil": "America/Sao_Paulo",
  "brazil": "America/Sao_Paulo",
  "buenos aires": "America/Argentina/Buenos_Aires",
  "reykjavik": "Atlantic/Reykjavik",
  "lisbonne": "Europe/Lisbon",
  "lisbon": "Europe/Lisbon",
  "berlin": "Europe/Berlin",
  "rome": "Europe/Rome",
  "madrid": "Europe/Madrid",
  "athenes": "Europe/Athens",
  "athens": "Europe/Athens",
  "moscou": "Europe/Moscow",
  "moscow": "Europe/Moscow",
  "dubai": "Asia/Dubai",
  "delhi": "Asia/Kolkata",
  "mumbai": "Asia/Kolkata",
  "bangkok": "Asia/Bangkok",
  "singapour": "Asia/Singapore",
  "singapore": "Asia/Singapore",
  "tokyo": "Asia/Tokyo",
  "japon": "Asia/Tokyo",
  "japan": "Asia/Tokyo",
  "séoul": "Asia/Seoul",
  "seoul": "Asia/Seoul",
  "coree du sud": "Asia/Seoul",
  "south korea": "Asia/Seoul",
  "pekin": "Asia/Shanghai",
  "beijing": "Asia/Shanghai",
  "chine": "Asia/Shanghai",
  "china": "Asia/Shanghai",
  "sydney": "Australia/Sydney",
  "australie": "Australia/Sydney",
  "australia": "Australia/Sydney",
  "auckland": "Pacific/Auckland",
  "nouvelle zelande": "Pacific/Auckland",
  "new zealand": "Pacific/Auckland",
};

function frenchPlacePreposition(place: string): string {
  const normalized = normalize(place);
  if (["france", "chine", "australie", "coree du sud", "nouvelle zelande"].includes(normalized)) {
    return "en";
  }
  if (["japon", "mexique"].includes(normalized)) return "au";
  return "à";
}

export function resolveTimeZone(place: string): string | null {
  const normalizedPlace = normalize(place);
  return CITY_TIMEZONES[place] ?? CITY_TIMEZONES[normalizedPlace] ?? (
    /^[a-z]+\/[a-z_]+(?:\/[a-z_]+)?$/i.test(place.trim()) ? place.trim() : null
  );
}

export function isWeatherRequest(text: string): boolean {
  return includesAny(normalize(text), WEATHER_TERMS);
}

export function requestedTimePlace(text: string): string | null {
  const normalized = normalize(text);
  const match = normalized.match(/(?:heure|time)(?: actuelle| locale)?(?:\s+est[- ]il|\s+is it|\s+is)?\s+(?:a|en|in)\s+(.+?)(?=\s+(?:et|and)\s+|[?.!,]|$)/);
  if (match?.[1]?.trim()) return match[1].trim();

  // Prefer the longest name first so "new york" is not partially matched
  // as "york", and normalize aliases such as Montréal/Montréal.
  for (const place of Object.keys(CITY_TIMEZONES).sort((a, b) => b.length - a.length)) {
    if (normalize(place) && normalized.includes(normalize(place))) return place;
  }
  return null;
}

export function currentTimeAnswer(
  text: string,
  fallbackPlace?: string | null,
  language: UserLang = "en",
): string {
  const prompts: Record<UserLang, { askPlace: string; unknownPlace: (place: string) => string; result: (time: string, place: string) => string }> = {
    en: { askPlace: "Which city or country? Reply with its name once and I'll remember it for next time.", unknownPlace: (place) => `I don't know the time zone for **${place}**.`, result: (time, place) => `It's **${time}** in **${place}**.` },
    fr: { askPlace: "Dans quelle ville ou quel pays ? Réponds avec son nom et je le retiendrai pour la prochaine fois.", unknownPlace: (place) => `Je ne connais pas le fuseau horaire de **${place}**.`, result: (time, place) => `Il est **${time}** ${frenchPlacePreposition(place)} **${place}**.` },
    es: { askPlace: "¿En qué ciudad o país?", unknownPlace: (place) => `No conozco la zona horaria de **${place}**.`, result: (time, place) => `Son las **${time}** en **${place}**.` },
    de: { askPlace: "In welcher Stadt oder welchem Land?", unknownPlace: (place) => `Ich kenne die Zeitzone von **${place}** nicht.`, result: (time, place) => `In **${place}** ist es **${time}** Uhr.` },
    pt: { askPlace: "Em qual cidade ou país?", unknownPlace: (place) => `Não conheço o fuso horário de **${place}**.`, result: (time, place) => `São **${time}** em **${place}**.` },
    it: { askPlace: "In quale città o paese?", unknownPlace: (place) => `Non conosco il fuso orario di **${place}**.`, result: (time, place) => `Sono le **${time}** a **${place}**.` },
    ja: { askPlace: "どの都市または国ですか？", unknownPlace: (place) => `**${place}** のタイムゾーンがわかりません。`, result: (time, place) => `**${place}** は **${time}** です。` },
    nl: { askPlace: "Welke stad of welk land?", unknownPlace: (place) => `Ik ken de tijdzone van **${place}** niet.`, result: (time, place) => `Het is **${time}** in **${place}**.` },
    ru: { askPlace: "В каком городе или стране?", unknownPlace: (place) => `Я не знаю часовой пояс **${place}**.`, result: (time, place) => `В **${place}** сейчас **${time}**.` },
    pl: { askPlace: "W jakim mieście lub kraju?", unknownPlace: (place) => `Nie znam strefy czasowej **${place}**.`, result: (time, place) => `W **${place}** jest **${time}**.` },
    tr: { askPlace: "Hangi şehir veya ülke?", unknownPlace: (place) => `**${place}** saat dilimini bilmiyorum.`, result: (time, place) => `**${place}** saat **${time}**.` },
  };
  const localeNames: Record<UserLang, string> = {
    en: "en-GB", fr: "fr-FR", es: "es-ES", de: "de-DE", pt: "pt-PT",
    it: "it-IT", ja: "ja-JP", nl: "nl-NL", ru: "ru-RU", pl: "pl-PL", tr: "tr-TR",
  };
  const place = requestedTimePlace(text) ?? fallbackPlace;
  if (!place) return prompts[language].askPlace;

  const timezone = resolveTimeZone(place);
  if (!timezone) return prompts[language].unknownPlace(place);

  const now = new Date();
  const formatted = new Intl.DateTimeFormat(localeNames[language], {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);

  if (["bresil", "brasil", "brazil"].includes(normalize(place))) {
    const brazilAnswers: Record<UserLang, (time: string) => string> = {
      en: (time) => `In Brasília, it is **${time}**. This is the reference time for most of Brazil; the country has several time zones.`,
      fr: (time) => `À Brasília, il est **${time}**. C’est l’heure de référence de la majeure partie du Brésil; le pays compte plusieurs fuseaux horaires.`,
      es: (time) => `En Brasilia son las **${time}**. Es la hora de referencia de la mayor parte de Brasil; el país tiene varios husos horarios.`,
      de: (time) => `In Brasília ist es **${time}**. Das ist die Referenzzeit für den größten Teil Brasiliens; das Land hat mehrere Zeitzonen.`,
      pt: (time) => `Em Brasília são **${time}**. Este é o horário de referência da maior parte do Brasil; o país tem vários fusos horários.`,
      it: (time) => `A Brasilia sono le **${time}**. È l’ora di riferimento per la maggior parte del Brasile; il paese ha più fusi orari.`,
      ja: (time) => `ブラジリアは **${time}** です。ブラジルの大部分の基準時ですが、国内には複数のタイムゾーンがあります。`,
      nl: (time) => `In Brasília is het **${time}**. Dit is de referentietijd voor het grootste deel van Brazilië; het land heeft meerdere tijdzones.`,
      ru: (time) => `В Бразилиа **${time}**. Это время для большей части Бразилии; в стране несколько часовых поясов.`,
      pl: (time) => `W Brasílii jest **${time}**. To czas dla większości Brazylii; kraj ma kilka stref czasowych.`,
      tr: (time) => `Brasília’da saat **${time}**. Bu, Brezilya’nın büyük bölümü için referans saatidir; ülkede birden fazla saat dilimi vardır.`,
    };
    return brazilAnswers[language](formatted);
  }

  const displayPlace = place
    .split(" ")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return prompts[language].result(formatted, displayPlace);
}

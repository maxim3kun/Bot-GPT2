import { idfmDate, plannerDate, placeKey } from "./idfm-itinerary.js";

export interface TravelTurn {
  request: boolean;
  origin?: string;
  destination?: string;
  service?: boolean;
  line?: string;
  stationQuestion?: boolean;
  paris?: boolean;
  outside?: boolean;
  unsupportedMode?: boolean;
  mode?: "car" | "walk" | "transit" | "compare";
  correction?: boolean;
  reverse?: boolean;
  cancel?: boolean;
  bare?: string;
}
const temporalTail = /\s+(?:demain|aujourd['’]hui|après[- ]demain|apres[- ]demain|ce\s+(?:soir|matin)|tomorrow|today|à\s+\d{1,2}(?:h|:)|a\s+\d{1,2}(?:h|:)|pour\s+\d{1,2}(?:h|:)|le\s+\d{1,2}\/|on\s+\d{4}-).*$/i;
const place = (s: string | undefined) => s?.split(/[?!;]/)[0]?.replace(temporalTail, "")
  .replace(/\s+(?:quel(?:le)?|comment|peux|puis|pourrais)\b.*$/i, "")
  .replace(/\s+(?:et\s+)?je\s+.*$/i, "")
  .replace(/\s+(?:pour\s+(?:aller|me\s+rendre)|vers|en\s+direction\s+de)\s+.*$/i, "")
  .replace(/\s+(?:(?:à|a)\s+pied|on\s+foot|walking|walk).*$/i, "")
  .replace(/\s+(?:(?:à|a)\s+vélo|cycling|by\s+bike|bicycle).*$/i, "")
  .replace(/\s+(?:en\s+(?:voiture|auto|m[eé]tro|bus|train|tram|transports?)|(?:à|a)\s+pied|by\s+(?:car|foot|walking)|driving|on foot).*$/i, "")
  .replace(/^[\s"'`]+|[\s."’'`]+$/g, "").trim().slice(0, 140) || undefined;

export function travelTurn(input: string): TravelTurn {
  const clean = input.replace(/<@!?\d+>/g, " ").replace(/\s+/g, " ").trim(), n = placeKey(clean);
  // In French, "car" is also a common conjunction meaning "because".
  // Only treat it as a vehicle when the phrase explicitly says "by car";
  // otherwise a sentence like "je compare X car..." can become a route.
  const travelObject = /\b(?:trajets?|itineraires?|routes?|transports?|bus|metros?|rer|trams?|trains?|voiture|auto|a pied|velo|aller|rendre|rejoindre|travel|journey|commute|transit|driving|walking|cycling)\b/.test(n) ||
    /\bby car\b/.test(n);
  const travelComparison = /\b(?:compare|comparer|comparaison|comparison)\b/.test(n) && travelObject;
  const request = /\b(?:itineraire|trajet|quel(?:le)?(?: est)?(?: le)? chemin|meilleur moyen|meilleur mode|plus rapide|comment.*(?:aller|rendre|rejoindre)|je\s+(?:dois|veux|souhaite)\s+(?:aller|me rendre)|chemin.*(?:prendre|suivre)|quelles? correspondances?|combien de temps|route from|directions to|best way|fastest|how.*(?:get|go|travel).*(?:to|from)|(?:which|what).*(?:route|way))\b/.test(n) ||
    travelComparison ||
    /\b(?:metro|rer|bus|tram|train|ligne)\b/.test(n) && /\b(?:comment.*(?:prendre|emprunter)|quell?e?s?.*(?:prendre|emprunter)|quelle direction)\b/.test(n);
  const service = /\b(?:mon service|je (?:prends?|commence) (?:mon )?service|je travaille)\b/.test(n);
  const origin = place(clean.match(/\b(?:je\s+(?:prends?|prend|vais\s+prendre|monte)|j['’]embarque)\s+(?:dans\s+)?(?:le\s+)?(?:m[eé]tro|bus|train|tram(?:way)?)\s+(?:à|a|au|depuis|de)\s+(.+)$/i)?.[1]
    ?? clean.match(/\b(?:je\s+(?:pars|suis)|d[eé]part)\s*(?:[:=]\s*|(?:de|depuis|à|a|au)\s+)(.+)$/i)?.[1]);
  const destination = place(clean.match(/\b(?:je\s+(?:prends?|prend|commence)\s+(?:mon\s+)?service|mon\s+service|je\s+travaille)\s+(?:à|a|au)\s+(?!\d)(.+)$/i)?.[1]
    ?? clean.match(/\b(?:service|je\s+travaille)\s+(?:(?:commence|commencera)\s+)?(?:à|a)\s+\d{1,2}(?:h\d{0,2}|:\d{2})\s+(?:à|a|au)\s+(.+)$/i)?.[1]
    ?? clean.match(/\b(?:pour\s+(?:aller|me\s+rendre)|je\s+(?:veux|dois)\s+(?:aller|être|etre)|aller|me\s+rendre|arriver|arriv[eé]e)\s*(?:[:=]\s*|(?:à|a|au|vers)\s+)(?!\d)(.+)$/i)?.[1]
    ?? (request ? clean.match(/\b(?:vers|pour|to)\s+(?!\d)(.+)$/i)?.[1] : undefined));
  const arrow = request ? clean.match(/^(?:(?:itin[eé]raire|trajet|route|directions)(?:\s+(?:(?:en\s+)?(?:voiture|auto|car|m[eé]tro|bus|train|tram|transports?|transit)|(?:à|a)\s+(?:pied|vélo)(?:\s+(?:ou|or)\s+(?:en\s+)?(?:voiture|auto|car))?|cycling|by\s+bike|bicycle|walking|walk|compare|comparer|comparaison))?\s+)(.+?)\s*(?:→|->)\s*(.*)$/i) : null;
  const pairSource = clean.replace(/^(?:combien\s+de\s+temps|how\s+long)(?:\s+(?:does\s+it\s+take|is\s+it|faut[- ]il))?\s+/i, "");
  const pair = request || /^(?:de|from|depuis)\s+/i.test(clean) || /\b(?:m[eé]tro|bus|train|tram)\b/i.test(clean)
    ? pairSource.match(/\b(?:depuis|au\s+d[eé]part\s+de|from|de)\s+(.+?)\s+(?:vers|à|a|pour|to|→|->)\s+(.+)$/i) : null;
  const singleFrom = !pair ? clean.match(/(?:^(?:trajet|itin[eé]raire)(?:\s+(?:voiture|transports?|car|en voiture))?|aller|partir|drive)\s+(?:de|from|depuis)\s+(.+)$/i)?.[1] : undefined;
  const line = clean.match(/\b(?:ligne|line)\s*(\d{1,2}(?:bis)?)\b/i)?.[1]?.toLowerCase();
  const stationQuestion = !!line && /\b(?:stations?|arrets?|stops?)\b/.test(n) &&
    /\b(?:combien|nombre|how many|compte|y a|there are|\d+)\b/.test(n);
  const sentenceLike = /^(?:peut[- ]on|peux[- ]tu|pourrais[- ]tu|est[- ]ce (?:que )?|qui (?:est|sont|sera|seraient)|selon toi|dis[- ]moi|what|who|why|how|can you|could you|tell me|do you)\b/.test(n);
  const bare = clean.length >= 2 && clean.length <= 140 && !/[?!]/.test(clean) && !sentenceLike && !isTravelTimeReply(clean) &&
    !/\b(?:merci|salut|bonjour|bonsoir|hello|thanks|oui|non|yes|no|pourquoi|parle|aide|help)\b/.test(n)
    ? place(clean) : undefined;
  const car = /\b(?:en voiture|en auto|by car|driving|(?:trajet|itineraire|route) (?:voiture|car))\b/.test(n) || /^(?:voiture|auto|car)$/.test(n);
  const walk = /\b(?:a pied|on foot|walking|walk)\b/.test(n);
  const transit = /\b(?:metro|rer|bus|train|tram|transports?|public transit)\b/.test(n) || n === "transit";
  const bike = /\b(?:a velo|en velo|cycling|by bike|bicycle)\b/.test(n);
  const connectedModes = [car, walk, bike, transit].filter(Boolean).length > 1 && /\b(?:ou|or|et|and)\b/.test(n);
  const compare = travelComparison ||
    /\b(?:meilleur moyen|meilleur mode|plus rapide|best way|fastest|toutes? les options|tous les modes|all modes|compare modes)\b/.test(n) && travelObject ||
    connectedModes;
  return {
    request: request || !!(origin && destination) || !!(pair?.[1] && pair?.[2]),
    origin: arrow ? place(arrow[1]) : pair?.[1] ? place(pair[1]) : origin ?? place(singleFrom),
    destination: arrow ? place(arrow[2]) : pair?.[2] ? place(pair[2]) : destination, service,
    line, stationQuestion,
    paris: /\b(?:paris|parisien(?:ne)?|ile de france|idf)\b/.test(n),
    outside: /\b(?:quebec|montreal|laval|sherbrooke|gatineau|toronto|london|londres|lyon|marseille|lille|toulouse|amiens|beauvais|breteuil)\b/.test(n.replace(/\bgare de lyon\b/g, "")),
    mode: compare ? "compare" : car ? "car" : walk ? "walk" : transit ? "transit" : undefined,
    unsupportedMode: bike,
    correction: /\b(?:tu mens|c est faux|ce n est pas vrai|tu t es trompe|reverifie|verifie|wrong|not true|check again)\b/.test(n),
    reverse: /\b(?:inverse|inverser|sens inverse|dans l autre sens|reverse|other way)\b/.test(n),
    cancel: /^(?:stop|annule|annuler|arrete|cancel|forget it)(?: (?:le |ce )?(?:trajet|itineraire|route))?$/.test(n),
    bare,
  };
}

export interface TravelTime { at: number; represents: "arrival" | "departure" }
export function isTravelTimeReply(input: string) {
  return /^(?:(?:et|non|plutot|en fait) )*(?:demain|apres demain|aujourd hui|depart|arrivee|pour|avant|a |le \d|\d)/.test(placeKey(input))
    && /(?:\d{1,2}[h:]|demain|tomorrow|\d{1,2}\/\d{1,2})/i.test(input);
}
export function requestedTravelTime(input: string, now: number, arrivalDefault = false): TravelTime | { error: string } | null {
  const n = placeKey(input), current = plannerDate(Math.floor(now / 1000));
  const clock = input.match(/\b(\d{1,2})(?:h(\d{2})?|:(\d{2}))(?!\d)\b/i);
  const explicit = input.match(/\b(\d{4})-(\d\d)-(\d\d)\b/);
  const frenchDate = input.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  const offset = /\b(?:apres demain|day after tomorrow)\b/.test(n) ? 2 : /\b(?:demain|tomorrow)\b/.test(n) ? 1 : 0;
  if (!clock) {
    return explicit || frenchDate || offset || /\b\d{1,2}[:h]/i.test(input) || /\b(?:ce soir|ce matin|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/.test(n)
      ? { error: "Quelle heure souhaites-tu ? Indique par exemple « demain à 8h30 », en précisant départ ou arrivée." } : null;
  }
  if (/\b(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|monday|tuesday|wednesday|thursday|friday|saturday|sunday|semaine prochaine|next week)\b/.test(n))
    return { error: "Précise la date du trajet au format jour/mois/année pour éviter de choisir le mauvais jour." };
  let day = current.slice(0, 8);
  if (explicit) day = explicit[1]! + explicit[2]! + explicit[3]!;
  else if (frenchDate) day = (frenchDate[3] ?? current.slice(0, 4)) + frenchDate[2]!.padStart(2, "0") + frenchDate[1]!.padStart(2, "0");
  else if (offset) {
    const date = new Date(`${current.slice(0, 4)}-${current.slice(4, 6)}-${current.slice(6, 8)}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    day = date.toISOString().slice(0, 10).replaceAll("-", "");
  }
  const at = idfmDate(`${day}T${clock[1]!.padStart(2, "0")}${clock[2] ?? clock[3] ?? "00"}00`);
  if (at == null) return { error: "Cette date ou cette heure n’est pas valide en Europe/Paris. Peux-tu la préciser ?" };
  if (at < now / 1000 - 60) return { error: "Cette heure est déjà passée. Précise la date souhaitée du trajet." };
  const arrival = /\b(?:arriver|arrivee|etre|service|avant|by)\b/.test(n) ||
    arrivalDefault && !/\b(?:depart|je pars|leave|departure)\b/.test(n);
  return { at, represents: arrival ? "arrival" : "departure" };
}

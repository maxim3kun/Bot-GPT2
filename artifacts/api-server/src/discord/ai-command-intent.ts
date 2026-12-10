import { parseAiCommandTool, safeSearchText, type AiCommandAction } from "./ai-command-tools.js";
import { extractRadioStationRequest } from "./radio-intent.js";
import { parseTransportCommand } from "./transport-command-query.js";
import { travelTurn } from "./transport-intent.js";
import { weatherTurn } from "./weather-intent.js";

export type CommandParameter = "youtube" | "youtube_search" | "radio" | "game";
export type CommandIntent = { kind: "action"; action: AiCommandAction } | { kind: "clarify"; fr: string; en: string; parameter?: CommandParameter } | { kind: "none" };
export const actionText = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’']/g, " ").replace(/\s+/g, " ").trim();
const starters = "(?:lance|demarre|joue|mets|cherche|recherche|ouvre|affiche|montre|arrete|stop|pause|reprends|reprend|passe|itineraire|trajet|play|start|show|search|resume|skip)";
export function commandSafety(text: string): "quoted" | "multiple" | null {
  const n = actionText(text);
  const explicitWeather = weatherTurn(text) !== null;
  const explicitCivicLookup = /\b(?:explique|que dit|quel est|recherche|cherche|consulte)\b/.test(n)
    && /\b(?:article|code civil|code penal|loi)\b/.test(n);
  if (/^[>"'«`]|```/.test(text.trim()) ||
    !explicitCivicLookup && /^(?:explique|traduis|cite|repete|imagine|suppose|si |quand |il a dit|elle a dit|on m a dit|comment (?:faire|utiliser|lancer|jouer))/.test(n) ||
    /\b(?:si tu|si je|si on|si nous|if you|if i|if we|quand tu|when you|a titre d exemple)\b/.test(n) ||
    /\bpar exemple\b/.test(n) && !explicitWeather ||
    /\b(?:ne pas|ne jamais|pas maintenant|not now)\b/.test(n) ||
    /^(?:ne |n )(?:lance|execute|ouvre|mets|joue|demarre|arrete|cherche).*\b(?:pas|jamais)\b/.test(n) ||
    /^(?:mets|joue|lance|demarre|arrete)\s+(?:pas|jamais)\b/.test(n)) return "quoted";
  const primary = actionText(requestBody(text));
  const startsAction = new RegExp(`^(?:${starters}|donne|quels?|quelle|bus|metro|tram|train|horaires?)\\b`).test(primary) ||
    hasRouteRequest(primary) || /^(?:je (?:pars|prends|prend|dois)|mon service)\b/.test(primary);
  if (startsAction && (new RegExp(`(?:\\b(?:et|puis|ensuite|and|then)\\s+(?:(?:aussi|apres|me|un|une|le|la)\\s+)*|[;,.\\n]\\s*)${starters}\\b`).test(n) ||
    /\b(?:et|ou|and|or)\s+(?:un |une |le |la )?(?:demineur|puissance\s*4|geoguessr|trivia|radio|bus|metro|tram|train)\b/.test(n))) return "multiple";
  return null;
}
function requestBody(text: string) {
  return text.replace(/<@!?\d+>/g, " ").trim().replace(/^(?:stp|s['’]il te pla[iî]t|please)[,\s]+/i, "")
    .replace(/^dis[- ]moi\s+/i, "")
    .replace(/^(?:(?:est[- ]ce que )?tu peux|peux[- ]tu|pourrais[- ]tu|est[- ]ce que tu pourrais|can you|could you|je (?:veux|voudrais|souhaite))\s+/i, "")
    .replace(/^(?:me|moi)\s+/i, "").replace(/[?!.\s]+$/, "").replace(/\s+(?:stp|s['’]il te pla[iî]t|please|merci)$/i, "").trim();
}
const clarify = (fr: string, en: string, parameter?: CommandParameter): CommandIntent => ({ kind: "clarify", fr, en, ...(parameter ? { parameter } : {}) });
const none: CommandIntent = { kind: "none" };
export const hasRouteRequest = (text: string) => /\b(?:itineraire|trajet|correspondance|chemin|comment.*(?:aller|rendre|rejoindre)|quel(?:le)?s?.*(?:prendre|emprunter)|quelle direction|route from|how.*get)\b/.test(actionText(text));
export function isTimetableSearch(text: string) {
  const n = actionText(requestBody(text));
  return !hasRouteRequest(n) && /^(?:(?:quels? (?:sont |est )?(?:les? |le |la )?|y a[- ]t[- ]il (?:un |une |des )?|il y a (?:un |une |des )?|donne[r]?(?: moi)? |montre[r]?(?: moi)? |affiche[r]?(?: moi)? |cherche[r]? |recherche[r]? |consulte[r]? |ouvre |ouvrir |trouve[r]? |show |search )?(?:les? |une? |la |le |des? |du )?)(?:horaires?|prochains? (?:passages?|departs?|bus|metros?|trains?|trams?)|recherche (?:de )?transports?|autobus|bus|metro|tram|train|rer)\b/.test(n);
}
export function selectAiCommand(text: string, stations: Readonly<Record<string, { name: string }>>): CommandIntent {
  const safety = commandSafety(text);
  if (safety === "quoted") return none;
  if (safety === "multiple") return clarify("Demande une seule action à la fois, pour que je n’en exécute pas seulement une partie.", "Request one action at a time so I do not execute only part of it.");
  const body = requestBody(text), n = actionText(body);
  const action = (value: AiCommandAction): CommandIntent => {
    const { name, ...args } = value;
    const checked = parseAiCommandTool([{ type: "function", function: { name, arguments: JSON.stringify(args) } }], Object.keys(stations));
    return checked ? { kind: "action", action: checked } : clarify("Précise des paramètres valides, sans commande, lien externe ni identifiant de membre ou de salon.", "Use valid arguments without commands, external links, or member/channel identifiers.");
  };
  if (/\b(?:votes?|scrutins?)\b/.test(n) && /\b(?:assemblee|parlement|scrutin|vote)\b/.test(n)) {
    const voteMatch = body.match(/\b(?:votes?|scrutins?)\b/i);
    const query = (voteMatch ? body.slice(voteMatch.index! + voteMatch[0].length) : "")
      .replace(/^\s*(?:de l['’]assembl[eé]e(?: nationale)?|du parlement)\b/i, "")
      .replace(/^\s*(?:sur|concernant|pour)\s+/i, "").trim();
    return action({ name: "civic_lookup", section: "votes", query: query.slice(0, 160) });
  }
  if (/\b(?:jours? f[eé]ri[eé]s?|bank holidays?)\b/i.test(body)) {
    const afterLabel = body.replace(/^.*?\b(?:jours? f[eé]ri[eé]s?|bank holidays?)\b/i, "")
      .replace(/^\s*(?:en|au|aux|de|du|for|in)\s+/i, "")
      .replace(/\s+(?:en|for)\s+(?=\d{4}\b)/i, " ").replace(/[?!.,]+$/g, "").trim();
    return afterLabel
      ? action({ name: "civic_lookup", section: "holidays", query: afterLabel.slice(0, 160) })
      : clarify("Pour quel pays et quelle année veux-tu les jours fériés ?", "Which country and year should I check for public holidays?");
  }
  if (/\b(?:article|code civil|code p[eé]nal|loi|legislation|legislation)\b/i.test(body)) {
    const query = body.replace(/^(?:(?:explique(?:[- ]moi)?|que dit|cherche|recherche|consulte|affiche|montre(?: moi)?|quelle est|what is|find)\s+)?/i, "")
      .replace(/^l['’]article\b/i, "Article").replace(/\bdu (code\b)/i, "$1").replace(/[?!.,]+$/g, "").trim();
    if (query.length > 2) return action({ name: "civic_lookup", section: "law", query: query.slice(0, 160) });
  }
  if (/^(?:(?:montre|affiche|consulte|liste|voir|ouvre|show|list|open|check)\s+(?:moi\s+)?(?:mon|mes|my)?\s*(?:prochains?\s+)?(?:agenda|rappels?|reminders?)|(?:c est quoi|quels? sont|qu est ce que j ai dans|j ai quoi (?:dans|comme)|what (?:is|are))\s+(?:mon|mes|my)?\s*(?:prochains?\s+)?(?:agenda|rappels?|reminders?)|(?:mon|mes|my)\s+(?:prochains?\s+)?(?:agenda|rappels?|reminders?))$/.test(n)) {
    return action({ name: "show_private_agenda" });
  }
  const station = extractRadioStationRequest(body, stations);
  const weather = weatherTurn(body);
  if (weather) return action({ name: "get_weather", ...weather });
  if (station) return action({ name: "play_radio", station });
  if (/^(?:(?:mets|mettre|lance|lancer|joue|jouer|ecoute|ecouter|play|start)\s+(?:la |une |le )?)?(?:radio|station)\b/.test(n))
    return clarify(`Quelle radio connue souhaites-tu ? Par exemple : ${Object.values(stations).slice(0, 6).map(s => s.name).join(", ")}.`, "Which configured radio station would you like?", "radio");
  if (/^(?:(?:mets|mettre|fais|faire)\s+(?:la |le |en )?)?pause(?: (?:la |le |de la )?(?:musique|lecture|son|radio))?$/.test(n) ||
    /^(?:mets|mettre) (?:la |le )?(?:musique|lecture|son|radio) en pause$/.test(n)) return action({ name: "music_pause" });
  if (/^(?:reprends|reprendre|reprend|relance|resume)(?: (?:la |le |de la )?(?:musique|lecture|son|radio))?$/.test(n)) return action({ name: "music_resume" });
  if (/^(?:suivant|suivante|skip|passe (?:au |a la |la )?(?:morceau |titre |chanson |musique )?(?:suivant(?:e)?)?|change de (?:musique|chanson|morceau|titre)|(?:morceau|titre|chanson) suivant(?:e)?)$/.test(n)) return action({ name: "music_skip" });
  if (/^(?:arrete|arreter|stop|stoppe|coupe|couper)(?: (?:la |le |de la )?(?:musique|lecture|son|radio))$/.test(n)) return action({ name: "music_stop" });
  if (/^(?:(?:montre|affiche|voir|show) (?:moi )?(?:la |le )?)?(?:file d attente|queue)(?: (?:musicale|musique))?$/.test(n)) return action({ name: "music_queue" });
  if (/^(?:(?:quel(?:le)? (?:est |est le |est la )?(?:le |la )?|c est quoi (?:ce |cette |le |la )?)(?:titre|morceau|chanson|musique|son)(?: (?:actuel(?:le)?|en cours|qui joue|joue))?|qu est ce qui joue|what s playing|now playing|titre en cours)$/.test(n)) return action({ name: "music_current" });
  const youtube = body.match(/^(?:joue[r]?|mets|mettre|lance[r]?|[eé]coute[r]?|play)\s+(?:(?:sur\s+)?YouTube\s+)?(.+?)(?:\s+sur\s+YouTube)?$/i);
  const search = body.match(/^(?:cherche[r]?|recherche[r]?|search)\s+(?:sur\s+YouTube\s+(.+)|(.+?)\s+sur\s+YouTube)$/i);
  if (/^(?:cherche[r]?|recherche[r]?|search)\s+(?:sur\s+)?YouTube$/i.test(body))
    return clarify("Quel titre ou artiste veux-tu rechercher sur YouTube ?", "Which title or artist should I search for on YouTube?", "youtube_search");
  const musicVerb = !/^lance[r]?\b/.test(n) || /\b(?:musique|chanson|morceau|titre|youtube)\b/.test(n);
  if (search || youtube && musicVerb && (/\byoutube\b/.test(n) || !/\b(?:jeu|game|partie|echecs|chess|sudoku|poker|uno|fortnite|minecraft|demineur|puissance ?4|connect ?4|puissance|connect|minesweeper|geo|geoguessr|guess ?number|guess ?logo|guessthelogo|devinelelogo|trivia|quiz|devine|logo|nombre|blindtest|tierlist|milliongame|shellgame|bus|metro|tram|train|aide|help|trajet|itineraire|chemin|correspondance)\b/.test(n) && !/^(?:joue[r]?|play) (?:a |au |aux |a la )/.test(n))) {
    const query = (search?.[1] ?? search?.[2] ?? youtube?.[1] ?? "").trim();
    if (/^(?:la |de la |une? )?(?:musique|chanson|son|youtube)$/i.test(query))
      return clarify("Quel titre ou artiste veux-tu rechercher sur YouTube ?", "Which title or artist would you like on YouTube?", search ? "youtube_search" : "youtube");
    return action({ name: search ? "search_youtube" : "play_youtube", query });
  }
  const game = n.match(/^(?:(?:lance[r]?|demarre[r]?|joue[r]?|mets|mettre|start|launch|play|ouvre|on fait|on joue|fais[- ]moi|faire|let s play)\s+)?(?:(?:une partie de|une partie du|a la|aux|au|a|un petit|une petite|un|une|le|la)\s+)?(.+)$/);
  const explicitGamePrefix = /^(?:lance[r]?|demarre[r]?|joue[r]?|mets|mettre|start|launch|play|ouvre|on fait|on joue|fais[- ]moi|faire|let s play|une partie de|une partie du)\b/.test(n);
  if (game && explicitGamePrefix) {
    const g = game[1]!, difficulty = g.match(/\s+(?:en |mode |niveau )?(facile|moyen|moyenne|difficile|easy|medium|hard)$/)?.[1];
    const clean = difficulty ? g.replace(/\s+(?:en |mode |niveau )?(facile|moyen|moyenne|difficile|easy|medium|hard)$/, "") : g;
    const diff = difficulty && /facile|easy/.test(difficulty) ? "easy" : difficulty && /difficile|hard/.test(difficulty) ? "hard" : "medium";
    if (/^(?:demineur|minesweeper)$/.test(clean)) return action({ name: "start_minesweeper", difficulty: diff });
    if (/^(?:geo|geoguessr|geo guessr)$/.test(clean)) return action({ name: "start_geoguessr", difficulty: difficulty ? diff : "easy" });
    if (/^(?:devine (?:le )?logo|devinelelogo|guess ?logo|guessthelogo)$/.test(clean)) return action({ name: "start_guess_logo", difficulty: difficulty ? diff : "easy" });
    if (/^(?:puissance ?4|connect ?4)(?: solo| avec (?:moi|le bot|toi))?$/.test(g)) return action({ name: "start_connect4" });
    if (/^(?:trivia|quiz|quiz trivia)$/.test(g)) return action({ name: "start_trivia" });
    if (/^(?:devine (?:le )?nombre|guess ?number)$/.test(g)) return action({ name: "start_guess_number" });
    if (/\b(?:jeu|game|demineur|minesweeper|geoguessr|trivia|quiz|echecs|chess|sudoku|poker|uno|puissance|connect|logo|nombre)\b/.test(g))
      return clarify("Je peux lancer démineur, Puissance 4 solo, GeoGuessr, trivia, devine le nombre (1 à 100) ou devine le logo. Pour démineur, GeoGuessr et les logos : facile, moyen ou difficile. Lequel souhaites-tu ?", "Choose minesweeper, solo Connect Four, GeoGuessr, trivia, guess the number (1–100) or guess the logo. Only minesweeper, GeoGuessr and logos accept easy, medium or hard.", "game");
  }
  if (isTimetableSearch(text)) {
    const match = body.match(/\b(autobus|bus|m[eé]tros?|tram(?:way)?s?|trains?|RER)\b/i);
    let query = match ? body.slice(match.index! + match[0].length) : "";
    const key = match ? actionText(match[0]).replace(/(?<!bu)s$/, "") : null;
    const modes = { autobus: "bus", bus: "bus", metro: "metro", tram: "tram", tramway: "tram", train: "rail", rer: "rail" } as const;
    const mode = key ? modes[key as keyof typeof modes] : null;
    const territory = /\b(?:au|du|pour le|en)\s+Qu[eé]bec\b|\bqc\b/i.test(query) ? "qc" :
      /\b(?:en|de|pour la)\s+France\b|\bfr\b/i.test(query) ? "fr" :
      /\b(?:Angleterre|England|London|Londres)\b/i.test(query) ? "en" : undefined;
    query = query.replace(/\b(?:(?:au|du|pour le|en)\s+Qu[eé]bec|(?:en|de|pour la)\s+France|(?:en|d['’]?|in)\s*(?:Angleterre|England)|qc|fr)\b/gi, "")
      .replace(/^\s*(?:[àa]|au|de|du|des|dans|en)\s+/i, "").trim();
    const parsed = parseTransportCommand(query.split(/\s+/));
    // A leading number is commonly the route, not part of the locality.
    const leading = parsed.place.match(/^(\d{1,4}(?:bis)?)\s+(.+)$/i);
    if (!parsed.line && leading) { parsed.line = leading[1]; parsed.place = leading[2]!; }
    if (!safeSearchText(query, 240) || /\b(?:ligne|line)\s*$/i.test(query)) return clarify("Précise la localité et, si tu la connais, la ligne recherchée.", "Specify the locality and optionally its route.");
    return action({ name: "search_transport", mode, place: parsed.place, ...(parsed.direction ? { direction: parsed.direction } : {}),
      ...(parsed.line ? { line: parsed.line } : {}), ...(territory ?? parsed.territory ? { territory: territory ?? parsed.territory } : {}) });
  }
  const travel = travelTurn(body);
  if (travel.request && travel.unsupportedMode && travel.mode !== "compare")
    return clarify("Le vélo est disponible seulement dans une comparaison vérifiée en France métropolitaine. Demande une comparaison des modes; je ne vais pas inventer un trajet vélo.",
      "Cycling is available only in a verified comparison within metropolitan France. Ask for a mode comparison; I won't invent a bike route.");
  if (travel.request && travel.mode && (!travel.unsupportedMode || travel.mode === "compare"))
    return action({ name: "plan_journey", mode: travel.mode, ...(travel.origin ? { origin: travel.origin } : {}),
      ...(travel.destination ? { destination: travel.destination } : {}) });
  if (/^(?:affiche[r]?|montre[r]?|ouvre|show)\s+(?:l |la |le )?(?:aide|help)$/.test(n)) return action({ name: "show_help" });
  if (/^(?:(?:affiche[r]?|montre[r]?|consulte[r]?|verifie[r]?) (?:le |les )?)?(?:diagnostic(?: des modules)?|module diagnostics|tech status)$/.test(n)) return action({ name: "module_diagnostic" });
  return none;
}
/** Complete only a parameter of an earlier explicit request, never arbitrary command text. */
export function completeAiCommand(parameter: CommandParameter, text: string, stations: Readonly<Record<string, { name: string }>>): CommandIntent {
  if (commandSafety(text) || !safeSearchText(text, 200) || !text.trim() ||
    /^(?:non|pas|aucun|rien|annule|stop|arrete|cancel|no|nothing|never)\b/.test(actionText(text))) return none;
  if (parameter === "youtube" || parameter === "youtube_search")
    return { kind: "action", action: { name: parameter === "youtube" ? "play_youtube" : "search_youtube", query: text.trim() } };
  if (parameter === "radio") {
    const key = Object.keys(stations).find(k => actionText(k) === actionText(text) || actionText(stations[k]!.name) === actionText(text));
    return key ? { kind: "action", action: { name: "play_radio", station: key } } : clarify("Cette radio n’est pas dans les stations configurées. Donne son nom exact.", "That station is not configured. Give its exact name.", "radio");
  }
  // The local grammar resolves game names and accepted difficulty, not prefix commands.
  const result = selectAiCommand(`Lance ${text}`, stations);
  return result.kind === "action" && result.action.name.startsWith("start_") || result.kind === "clarify" && result.parameter === "game" ? result
    : clarify("Choisis l’un des jeux proposés.", "Choose one of the listed games.", "game");
}

import { isExplicitResearchChartRequest } from "./research-chart-intent.js";
import { normalizedQuery } from "./web-search-shared.js";

export type ResearchTopic = "general" | "practical" | "comparison" | "statistics" | "current" | "game" | "health" | "legal" | "technology" | "science" | "travel" | "flight" | "jobs" | "football";

export interface ResearchPlan {
  initialPages: number;
  maxPages: number;
  topic: ResearchTopic;
}

export function getResearchPlan(query: string): ResearchPlan {
  const normalized = normalizedQuery(query);
  if (isExplicitResearchChartRequest(query)) return { initialPages: 4, maxPages: 6, topic: "statistics" };
  const explicitConflict = /\b(?:contradictoire?s?|contredisent|desaccord|verifie|recoupe|conflicting|disagree)\b/.test(normalized);
  const flight = /\b(?:flight status|flight number|track(?:ing)? (?:my )?flight|my flight|statut du vol|suivi du vol|mon vol|horaires? de vol|vol\s+(?:[a-z]{2,3}\s?\d{1,4}|n\s?\d)|vols?\s+(?:de|entre|vers|pour)|flights?\s+(?:from|between|to))\b/.test(normalized);
  const jobs = /\b(?:offres? d emploi|emploi|job search|job opening|job vacancy|vacanc(?:y|ies)|recruit(?:ment)?|hiring)\b/.test(normalized);
  const football = /\b(?:football|soccer|match(?:s)? de foot|match(?:s)? de football|resultat(?:s)? de foot|score(?:s)? de foot|fixtures?)\b/.test(normalized);
  const travel = /\b(?:visa|visas|passeport|passport|formalites? d entree|conditions? d entree|entry requirements|immigration requirements|fiche\s+(?:du\s+)?pays|infos?\s+pratiques?|informations?\s+pratiques?|guide\s+(?:de\s+)?voyage|travel\s+(?:guide|advice|information)|country\s+profile)\b/.test(normalized);
  const game = /\b(?:gta\s*(?:6|vi)|grand theft auto\s*(?:6|vi))\b/.test(normalized);
  const health = /\b(?:sante|sante|medical|medic(?:al|ine)|maladie|symptome|traitement|nutrition)\b/.test(normalized);
  const legal = /\b(?:juridique|legal|loi|droit|administration|impot|visa|passeport|demarche)\b/.test(normalized);
  const technology = /\b(?:code|coder|programm(?:e|ation)|logiciel|api|documentation|installer|bug|erreur|javascript|typescript|python|discord|application|appli|app|jeu|game|gaming|multijoueur|multiplayer)\b/.test(normalized);
  const science = /\b(?:etude|etudes|scientifique|science|recherche|universite|publication)\b/.test(normalized);
  const current = /\b(?:actualite?s?|aujourd'hui|dernier|recen(?:t|te)|prix|meteo|medical|politique|election|news|today|latest|current)\b/.test(normalized);
  const statistics = /\b(?:statistiques?|statistics|statistical|chiffres|nombre de morts|combien de morts|nombre de victimes|bilan humain|deces|victimes civiles|death toll|death count|number of deaths|how many people died|casualties|fatalities|reported deaths)\b/.test(normalized);
  const comparison = /\b(?:compar(?:e|aison)|versus|vs|difference|meilleur|recommand(?:e|ation)|avis|review|top|qui est le plus violent|who is more violent|which is more dangerous)\b/.test(normalized);
  const practical = /\b(?:comment|recette|faire|tutoriel|guide|utiliser|etapes?|how to|recipe|tutorial)\b/.test(normalized);
  const entityLookup = /\b(?:qu['’]est[- ]ce que|qu est ce que|c['’]est quoi|c est quoi|qui est|que signifie|what is|who is|who was|tell me about)\b/.test(normalized);

  if (flight) return { initialPages: 3, maxPages: 5, topic: "flight" };
  if (travel) return { initialPages: 3, maxPages: 5, topic: "travel" };
  if (jobs) return { initialPages: 3, maxPages: 5, topic: "jobs" };
  if (football) return { initialPages: 4, maxPages: 6, topic: "football" };
  if (current) return { initialPages: 4, maxPages: 6, topic: "current" };
  if (statistics) return { initialPages: 4, maxPages: 6, topic: "statistics" };
  if (explicitConflict) return { initialPages: 4, maxPages: 6, topic: "general" };
  if (game) return { initialPages: 3, maxPages: 5, topic: "game" };
  if (health) return { initialPages: 4, maxPages: 6, topic: "health" };
  if (legal) return { initialPages: 4, maxPages: 6, topic: "legal" };
  if (technology) return { initialPages: comparison ? 3 : 2, maxPages: 6, topic: "technology" };
  if (science) return { initialPages: 3, maxPages: 6, topic: "science" };
  if (comparison) return { initialPages: 3, maxPages: 6, topic: "comparison" };
  if (practical) return { initialPages: 2, maxPages: 4, topic: "practical" };
  if (entityLookup) return { initialPages: 3, maxPages: 5, topic: "general" };
  return { initialPages: 1, maxPages: 2, topic: "general" };
}

export function buildTargetedQuery(query: string, plan: ResearchPlan): string | undefined {
  if (/\bsite:/i.test(query)) return undefined;
  if (plan.topic === "travel") return `${query} official government immigration entry requirements`;
  if (plan.topic === "flight") return `${query} flight status schedule airline airport`;
  if (plan.topic === "legal") return `${query} site:gouv.fr`;
  if (plan.topic === "health") return `${query} site:who.int OR site:sante.gouv.fr`;
  if (plan.topic === "game") return `${query} site:rockstargames.com OR site:take2games.com`;
  if (plan.topic === "statistics") {
    const normalized = normalizedQuery(query);
    const french = /\b(?:combien|chiffres|morts?|deces|victimes?|bilan|entre|les|des)\b/.test(normalized);
    const deathCounts = /\b(?:morts?|deces|victimes?|death toll|death count|deaths|casualties|fatalities|killed)\b/.test(normalized);
    const supplement = deathCounts
      ? french
        ? "bilan des morts victimes civils combattants méthode périmètre période source"
        : "reported deaths casualties fatalities civilian combatant methodology scope period source"
      : french
        ? "statistiques méthode définition période source primaire"
        : "statistics methodology definition period primary source";
    return `${query} ${supplement}`;
  }
  if (plan.topic === "technology") {
    if (/\b(?:application|appli|app|jeu|game|gaming|multijoueur|multiplayer)\b/.test(normalizedQuery(query))) {
      return `${query} official app`;
    }
    return `${query} official documentation`;
  }
  if (plan.topic === "science") return `${query} scientific study`;
  // The original news query already expresses recency. Adding English
  // modifiers here can broaden a French request into unrelated international
  // stories, so leave current-news searches focused on what the user asked.
  if (plan.topic === "current") return undefined;
  return undefined;
}

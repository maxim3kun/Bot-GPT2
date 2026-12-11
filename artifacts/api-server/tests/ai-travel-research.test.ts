import test from "node:test";
import assert from "node:assert/strict";
import type { Message } from "discord.js";
import { researchForTurn } from "../src/discord/ai-research-service.js";
import { classifyAiMessage } from "../src/discord/ai-router.js";
import {
  findTvCountry, isQuebecTvRequest, liveServiceKind, liveServiceSearchQuery, parseCurrencyRequest,
} from "../src/discord/ai-live-services.js";
import {
  fetchFootballEvidence, fetchJobEvidence, isSupportedFootballQuery, jobSearchClarification,
} from "../src/discord/ai-public-sports-jobs.js";

const message = {} as Message;
const officialAndUnverified = [
  { title: "Entry requirements", url: "https://www.gov.uk/foreign-travel-advice/japan/entry-requirements",
    snippet: "Official travel entry requirements.", content: "Official immigration information. ".repeat(12) },
  { title: "Travel blog", url: "https://travel.example.org/japan",
    snippet: "A personal guide.", content: "Personal travel advice. ".repeat(12) },
  { title: "Insecure government page", url: "http://visa.gov.example/entry",
    snippet: "Not HTTPS.", content: "Government information. ".repeat(12) },
];

test("GTA 6 reports clearly when Internet search returns no usable sources", async () => {
  let calls = 0;
  const result = await researchForTurn(
    message,
    "Recherche sur Internet et parle moi de GTA 6",
    [],
    true,
    "GTA 6 Rockstar official release date platforms",
    "fr",
    async () => { calls++; return []; },
  );
  assert.equal(calls, 1);
  assert.match(result.immediateReply!, /rechercher des informations actuelles sur GTA 6/);
  assert.match(result.immediateReply!, /aucune source exploitable/);
});

test("general research uses one compact AI-planned retry after an empty successful search", async () => {
  const question = "Quelle est la population de la France ?";
  const searchQueries: string[] = [];
  const retryInputs: Array<{ diagnosis: string; query: string }> = [];
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    "population France",
    "fr",
    async (query) => {
      searchQueries.push(query);
      return searchQueries.length === 1 ? [] : [{
        title: "Population par année - Insee",
        url: "https://www.insee.fr/fr/statistiques/1234567",
        snippet: "Population de la France selon l'année.",
        content: "La population française évolue chaque année selon les données de l’Insee. ".repeat(12),
      }];
    },
    undefined,
    undefined,
    undefined,
    null,
    async (input) => {
      retryInputs.push({ diagnosis: input.diagnosis, query: input.query });
      return "INSEE population France par année";
    },
  );

  assert.deepEqual(searchQueries, ["population France", "INSEE population France par année"]);
  assert.deepEqual(retryInputs, [{ diagnosis: "no_results", query: "population France" }]);
  assert.equal(result.immediateReply, undefined);
  assert.match(result.results[0]?.url ?? "", /insee\.fr/);
});

test("chart research retries once when search has text but no source table", async () => {
  const question = "Fais-moi un graphique sur la population française";
  const searchQueries: string[] = [];
  let diagnosis = "";
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    question,
    "fr",
    async (query) => {
      searchQueries.push(query);
      if (searchQueries.length === 1) return [{
        title: "Population française",
        url: "https://example.org/population",
        snippet: "Présentation de la population française.",
        content: "La population de la France évolue selon les années. ".repeat(12),
      }];
      return [{
        title: "Population par année - Insee",
        url: "https://www.insee.fr/fr/statistiques/1234567",
        snippet: "Valeurs de population par année.",
        content: "La population française évolue chaque année selon les données de l’Insee. ".repeat(12),
        tables: [{
          caption: "Population par année",
          headers: ["Année", "Population"],
          rows: [["2020", "67 000 000"], ["2021", "67 200 000"], ["2022", "67 400 000"]],
        }],
      }];
    },
    async () => ({ ok: false } as Response),
    undefined,
    undefined,
    null,
    async (input) => {
      diagnosis = input.diagnosis;
      return "Insee population France";
    },
  );

  assert.equal(diagnosis, "no_source_table");
  assert.equal(searchQueries.length, 2);
  assert.match(searchQueries[1]!, /graphique tableau données annuelles/);
  assert.ok(result.results[0]?.tables?.length);
  assert.equal(result.immediateReply, undefined);
});

test("research does not spend a Groq retry on a search provider error", async () => {
  let plannerCalls = 0;
  let searchCalls = 0;
  const result = await researchForTurn(
    message,
    "Quelle est la population de la France ?",
    [],
    true,
    "population France",
    "fr",
    async (_query, options) => {
      searchCalls += 1;
      options.onProviderError?.({ status: 429, code: "rate_limit" });
      return [];
    },
    undefined,
    undefined,
    undefined,
    null,
    async () => {
      plannerCalls += 1;
      return "INSEE population France";
    },
  );

  assert.equal(searchCalls, 1);
  assert.equal(plannerCalls, 0);
  assert.equal(result.immediateReply, undefined);
  assert.match(result.guidance, /Answer from your own knowledge/);
});

test("failed second research search stops without another AI retry decision", async () => {
  let searchCalls = 0;
  let plannerCalls = 0;
  const result = await researchForTurn(
    message,
    "Quelle est la population de la France ?",
    [],
    true,
    "population France",
    "fr",
    async () => {
      searchCalls += 1;
      return [];
    },
    undefined,
    undefined,
    undefined,
    null,
    async () => {
      plannerCalls += 1;
      return "INSEE population France";
    },
  );

  assert.equal(searchCalls, 2);
  assert.equal(plannerCalls, 1);
  assert.equal(result.immediateReply, undefined);
  assert.match(result.guidance, /Answer from your own knowledge/);
});

test("chart requests with no source table do not invite unverified estimates", async () => {
  const question = "Fais-moi un graphique sur la population française";
  let searches = 0;
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    question,
    "fr",
    async () => { searches++; return []; },
    async () => ({ ok: false } as Response),
  );

  assert.equal(searches, 1);
  assert.equal(result.immediateReply, undefined);
  assert.deepEqual(result.results, []);
  assert.match(result.guidance, /N’invente aucun chiffre, même sous forme d’estimation/);
  assert.doesNotMatch(result.guidance, /estimation IA non vérifiée/);
});

test("GTA VI rating requests search critic-score sources instead of guessing a release status", async () => {
  let usedQuery = "";
  const result = await researchForTurn(
    message,
    "Donne-moi la note de GTA 6",
    [],
    true,
    "Donne-moi la note de GTA 6",
    "fr",
    async query => {
      usedQuery = query;
      return [{
        title: "Grand Theft Auto VI Reviews - Metacritic",
        url: "https://www.metacritic.com/game/grand-theft-auto-vi/",
        snippet: "GTA VI Metascore critic reviews and user ratings.",
        content: "GTA VI Metascore critic review score: 87/100. ".repeat(10),
      }];
    },
  );
  assert.match(usedQuery, /Metacritic.*OpenCritic/);
  assert.equal(result.results.length, 1);
  assert.match(result.guidance, /distinguish critic averages from user scores/i);
});

test("GTA VI rating requests say when no current score is verifiable", async () => {
  const result = await researchForTurn(
    message,
    "Donne-moi la note de GTA 6",
    [],
    true,
    "Donne-moi la note de GTA 6",
    "fr",
    async () => [{
      title: "Grand Theft Auto VI release date",
      url: "https://example.test/gta-release",
      snippet: "A release date page.",
      content: "This page is about GTA VI release information, not critic ratings. ".repeat(4),
    }],
  );
  assert.equal(result.results.length, 0);
  assert.match(result.immediateReply ?? "", /note critique actuelle et vérifiable/i);
});

test("GTA VI research treats passed dates as historical and excludes secondary sources", async () => {
  const result = await researchForTurn(
    message,
    "Parle moi de GTA 6",
    [],
    true,
    "GTA 6 Rockstar official release date platforms",
    "fr",
    async () => [
      {
        title: "Grand Theft Auto VI Now Available",
        url: "https://www.rockstargames.com/newswire/article/gta-vi-now-available",
        snippet: "Grand Theft Auto VI is available worldwide.",
        publishedAt: "2026-11-19T12:00:00Z",
        content: "Grand Theft Auto VI is now available worldwide for PlayStation 5 and Xbox Series X|S. ".repeat(3),
      },
      {
        title: "Grand Theft Auto VI is Now Set to Launch November 19, 2026",
        url: "https://www.rockstargames.com/newswire/article/gta-vi-is-set-to-launch",
        snippet: "The previous launch announcement said November 19, 2026.",
        publishedAt: "2025-11-06T12:00:00Z",
        content: "Grand Theft Auto VI will now release on Thursday, November 19, 2026. ".repeat(3),
      },
      {
        title: "Rockstar Games Announces GTA VI Now Available",
        url: "https://www.take2games.com/ir/news/gta-vi-now-available",
        snippet: "Take-Two confirms the global launch of Grand Theft Auto VI.",
        publishedAt: "2026-11-19T12:00:00Z",
        content: "Take-Two Interactive announced the worldwide launch of Grand Theft Auto VI. The title is available to players on PlayStation 5 and Xbox Series X|S. This investor release confirms the launch date and supported consoles. ",
      },
      {
        title: "Grand Theft Auto VI",
        url: "https://en.wikipedia.org/wiki/Grand_Theft_Auto_VI",
        snippet: "Game information.",
        content: "Grand Theft Auto VI is a video game. ".repeat(12),
      },
    ],
    undefined,
    () => new Date("2026-11-30T18:00:00Z"),
  );
  assert.equal(result.results.length, 3);
  assert.ok(result.results.some(source => source.url.includes("take2games.com")));
  assert.ok(result.results.every(source => !source.url.includes("wikipedia.org")));
  assert.match(result.guidance, /Checked date in Europe\/Paris: 30 novembre 2026/);
  assert.match(result.guidance, /treat that statement as historical/);
  assert.match(result.guidance, /do not call it a contradiction/);
});

test("visa questions ask passport nationality before searching", async () => {
  let calls = 0;
  const result = await researchForTurn(message, "Visa pour le Japon", [], true, "Visa pour le Japon", "fr",
    async () => { calls++; return officialAndUnverified; });
  assert.match(result.immediateReply!, /nationalité du passeport/);
  assert.equal(calls, 0);
});

test("visa and country research keeps only readable secure government sources", async () => {
  let calls = 0;
  const visa = await researchForTurn(message, "Visa pour le Japon avec un passeport français", [], true,
    "Visa pour le Japon avec un passeport français", "fr",
    async () => { calls++; return officialAndUnverified; });
  assert.equal(calls, 1);
  assert.deepEqual(visa.results.map(page => page.url), [officialAndUnverified[0]!.url]);
  assert.match(visa.guidance, /not legal advice or a guarantee of admission/);
  assert.match(visa.guidance, /lookup date/);

  const country = await researchForTurn(message, "Infos pratiques pour le Japon", [], true,
    "Infos pratiques pour le Japon", "fr", async () => officialAndUnverified);
  assert.deepEqual(country.results.map(page => page.url), [officialAndUnverified[0]!.url]);
  assert.match(country.guidance, /official entry-condition links/);
});

test("missing official travel evidence fails clearly instead of using blogs", async () => {
  const result = await researchForTurn(message, "Visa Japon, passeport français", [], true,
    "Visa Japon, passeport français", "fr", async () => [officialAndUnverified[1]!]);
  assert.equal(result.results.length, 0);
  assert.match(result.immediateReply!, /page officielle/);
});

test("old government visa pages are withheld with an explicit stale-data warning", async () => {
  const result = await researchForTurn(message, "Visa Japon, passeport français", [], true,
    "Visa Japon, passeport français", "fr", async () => [{
      title: "Old official entry rules", url: "https://www.gov.uk/foreign-travel-advice/japan/entry-requirements",
      snippet: "Official entry rules.", publishedAt: "2000-01-01", content: "Official immigration information. ".repeat(12),
    }]);
  assert.equal(result.results.length, 0);
  assert.match(result.immediateReply!, /date est trop ancienne/);
});

test("flight research distinguishes schedules from live status and timestamps", async () => {
  const result = await researchForTurn(message, "Quel est le statut du vol AF123 aujourd’hui ?", [], true,
    "Quel est le statut du vol AF123 aujourd’hui ?", "fr", async () => [{
      title: "Flight AF123 status", url: "https://flights.example.com/AF123",
      snippet: "AF123 departure board.", content: "Flight AF123 departure information. ".repeat(8),
    }]);
  assert.equal(result.results.length, 1);
  assert.match(result.guidance, /exact flight or route and date/);
  assert.match(result.guidance, /distinguish a published schedule from a live status/);
  assert.match(result.guidance, /source's own timestamp only if present/);
});

test("employment, football, television, and currency requests use live research", () => {
  assert.equal(classifyAiMessage("Je cherche des offres d'emploi à Amiens").needsResearch, true);
  assert.equal(classifyAiMessage("Quand est le prochain match du PSG ?").needsResearch, true);
  assert.equal(classifyAiMessage("Quel est le score du PSG ?").needsResearch, true);
  assert.equal(classifyAiMessage("Quel est le programme TV ce soir en France ?").needsResearch, true);
  assert.equal(classifyAiMessage("Convertir 100 euros en dollars canadiens").needsResearch, true);
  assert.equal(classifyAiMessage("100 dollars en euros, ça fait combien ?").needsResearch, true);
  assert.equal(classifyAiMessage("What is on TV tonight in the US?").needsResearch, true);
  assert.equal(liveServiceKind("offres d'emploi"), "jobs");
  assert.equal(liveServiceKind("programme télévision"), "tv");
  assert.equal(liveServiceSearchQuery("emploi développeur Amiens", "jobs", "fr").includes("offres"), true);
});

test("personal wording help cannot become a football lookup from incidental team-name substrings", () => {
  const prompt = "Honnêtement les dates que j'ai fait j'attendais quelque chose inconsciemment en retour, c'est assez rare et quand c'est le cas et que j'attends rien, je l'ai exposé pour avoir un peu d'attention. Mon message que j'ai envoyé, je voulais dire : c'est la misterbification du monde, on attend un résultat. Dis-moi comment je pourrais mieux dire ?";
  assert.equal(isSupportedFootballQuery(prompt), false);
  assert.equal(liveServiceKind(prompt), null);
  assert.deepEqual(classifyAiMessage(prompt), {
    intent: "creative",
    needsResearch: false,
    needsConfirmation: false,
  });
  assert.equal(isSupportedFootballQuery("Quel est le score de l'OM ?"), true);
  assert.equal(liveServiceKind("Quel est le score de l'OM ?"), "football");
});

test("currency lookup parses pairs and returns a dated, non-live reference source", async () => {
  assert.deepEqual(parseCurrencyRequest("convertir 100 euros en dollars canadiens"), {
    from: "EUR", to: "CAD", amount: 100,
  });
  const result = await researchForTurn(message, "Convertir 100 euros en dollars canadiens", [], true,
    "Convertir 100 euros en dollars canadiens", "fr", async () => {
      throw new Error("Currency conversion should not use generic web search");
    }, async (input) => {
      assert.match(String(input), /base=EUR/);
      assert.match(String(input), /symbols=CAD/);
      return new Response(JSON.stringify({ amount: 1, base: "EUR", date: "2026-11-13", rates: { CAD: 1.45 } }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }, () => new Date("2026-11-14T14:30:00.000Z"));
  assert.equal(result.results.length, 1);
  assert.match(result.results[0]!.content!, /100 EUR = 145 CAD/);
  assert.match(result.results[0]!.content!, /Rate date: 2026-11-13/);
  assert.match(result.results[0]!.content!, /Lookup time: 2026-11-14T14:30:00.000Z/);
  assert.match(result.results[0]!.content!, /not a live trading, card or bank rate/);

  const malformed = await researchForTurn(message, "Convertir 100 EUR en CAD", [], true,
    "Convertir 100 EUR en CAD", "fr", async () => [], async () => new Response(JSON.stringify({
      base: "EUR", date: "2026-11-13", rates: { CAD: "1.45" },
    }), { status: 200 }));
  assert.match(malformed.immediateReply!, /ne vais pas deviner le taux/);
});

test("TV schedules require an explicit supported country and use its local date", async () => {
  assert.equal(findTvCountry("Programme TV ce soir en France")?.code, "FR");
  assert.equal(findTvCountry("Programme TV ce soir au Canada")?.code, "CA");
  assert.equal(findTvCountry("Programme TV ce soir au Portugal"), undefined);
  const result = await researchForTurn(message, "Programme TV ce soir en France", [], true,
    "Programme TV ce soir en France", "fr", async () => {
      throw new Error("TV schedule should use its public schedule source");
    }, async (input) => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get("country"), "FR");
      assert.equal(url.searchParams.get("date"), "2026-11-14");
      return new Response(JSON.stringify([{
        airdate: "2026-11-14", airtime: "20:15", name: "Journal", url: "https://www.tvmaze.com/episodes/1/journal",
        show: { name: "Le Journal", network: { name: "France 2" } },
      }]), { status: 200, headers: { "content-type": "application/json" } });
    }, () => new Date("2026-11-14T22:30:00.000Z"));
  assert.equal(result.results.length, 1);
  assert.match(result.results[0]!.content!, /Airtime shown by TVMaze: 20:15/);
  assert.match(result.results[0]!.content!, /No timezone is supplied by the schedule source/);
  assert.doesNotMatch(result.results[0]!.content!, /Europe\/Paris/);
  assert.match(result.guidance, /do not imply broader country coverage or a complete national schedule/);
  assert.match(result.guidance, /covers FR, GB, US, CA, DE, IE, AU, ES, IT, JP and SG/);
  assert.match(result.guidance, /Call a listing current for the requested date only when the source explicitly dates it for that day/);
  assert.match(result.guidance, /Include a timezone only when the listing source explicitly confirms it/);

  const staleSchedule = await researchForTurn(message, "Programme TV ce soir en France", [], true,
    "Programme TV ce soir en France", "fr", async () => [], async () => new Response(JSON.stringify([
      { airdate: "2026-11-13", airtime: "20:00", show: { name: "Ancien épisode" } },
      { airdate: "2026-11-14", airtime: "inconnue", show: { name: "Horaire mal formé" } },
    ]), { status: 200 }), () => new Date("2026-11-14T12:00:00.000Z"));
  assert.match(staleSchedule.immediateReply!, /Aucun épisode n’est listé/);

  const invalidSchedule = await researchForTurn(message, "Programme TV ce soir en France", [], true,
    "Programme TV ce soir en France", "fr", async () => [], async () => new Response(JSON.stringify({ episodes: [] }), { status: 200 }),
    () => new Date("2026-11-14T12:00:00.000Z"));
  assert.match(invalidSchedule.immediateReply!, /grille TV n’a pas pu être chargée/);

  const missingCountry = await researchForTurn(message, "Quel est le programme TV ce soir ?", [], true,
    "Quel est le programme TV ce soir ?", "fr", async () => [], async () => {
      throw new Error("TV lookup should ask for the country");
    });
  assert.match(missingCountry.immediateReply!, /Pour quel pays/);

  let fallbackQuery = "";
  const unsupportedCountry = await researchForTurn(message, "Programme TV ce soir au Portugal", [], true,
    "Programme TV ce soir au Portugal", "fr", async (searchQuery) => {
      fallbackQuery = searchQuery;
      return [{
        title: "Programme TV Portugal", url: "https://example.pt/tv",
        snippet: "Guide TV du Portugal.",
        content: "Programme publié par une source consultable au Portugal. ".repeat(4),
      }];
    }, async () => {
      throw new Error("Unsupported country should use sourced web search, not TVMaze");
    });
  assert.match(fallbackQuery, /Portugal/);
  assert.match(fallbackQuery, /grille publique télévision chaînes diffuseur horaires date/);
  assert.equal(unsupportedCountry.results.length, 1);
  assert.match(unsupportedCountry.guidance, /State which sources, channels\/platforms and dates were actually found/);

  const noPublicListings = await researchForTurn(message, "Programme TV ce soir au Portugal", [], true,
    "Programme TV ce soir au Portugal", "fr", async () => [], async () => {
      throw new Error("Unsupported countries must use public web search");
    });
  assert.match(noPublicListings.immediateReply!, /Je n’ai pas trouvé de grille publiée que je puisse vérifier/);
  assert.match(noPublicListings.immediateReply!, /Cela ne prouve pas qu’aucun programme n’est diffusé/);

  const unavailableSearch = await researchForTurn(message, "Programme TV ce soir au Portugal", [], true,
    "Programme TV ce soir au Portugal", "fr", async () => {
      throw new Error("public search unavailable");
    });
  assert.match(unavailableSearch.immediateReply!, /grille TV n’a pas pu être chargée/);
  assert.doesNotMatch(unavailableSearch.immediateReply!, /Je n’ai pas trouvé de grille publiée/);
});

test("Québec TV requests use the dated public ICI Télé schedule without inventing a timezone", async () => {
  const question = "Quel est le programme TV ce soir au Québec ?";
  assert.equal(findTvCountry(question)?.code, "CA");
  assert.equal(isQuebecTvRequest(question), true);
  assert.equal(isQuebecTvRequest("Programme TV ce soir au Canada"), false);
  let requestedUrl = "";
  const result = await researchForTurn(message, question, [], true, question, "fr", async () => {
    throw new Error("A Québec schedule should use Radio-Canada's direct source");
  }, async (input) => {
    const url = new URL(String(input));
    requestedUrl = url.toString();
    assert.equal(url.origin, "https://ici.tou.tv");
    assert.equal(url.pathname, "/chaine/ici-tele-montreal");
    assert.equal(url.searchParams.get("date"), "2026-11-14");
    const data = {
      channelName: "ICI Télé",
      schedule: {
        date: "2026-11-14",
        items: [
          { title: "Journal du matin", formattedHour: "09 h 00" },
          { title: "Le téléjournal", episodeTitle: "Édition du soir", formattedHour: "20 h 15" },
          { title: "Culture", formattedHour: "18 h 30" },
          { title: "Horaire invalide", formattedHour: "heure inconnue" },
          { title: "Date différente", formattedHour: "21 h 00", airDateBegin: "2026-11-15T21:00:00Z" },
        ],
      },
    };
    return new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { data } },
    })}</script>`, { status: 200, headers: { "content-type": "text/html" } });
  }, () => new Date("2026-11-14T22:30:00.000Z"));

  assert.match(requestedUrl, /date=2026-11-14/);
  assert.equal(result.results.length, 2);
  assert.deepEqual(result.results.map((entry) => entry.title), ["Le téléjournal — Édition du soir", "Culture"]);
  assert.match(result.results[0]!.content!, /Date shown by the source: 2026-11-14/);
  assert.match(result.results[0]!.content!, /Airtime shown by the source: 20 h 15/);
  assert.match(result.results[0]!.content!, /Channel shown by the source: ICI Télé/);
  assert.match(result.results[0]!.content!, /formatted airtime field does not identify a timezone/);
  assert.match(result.results[0]!.content!, /covers ICI Télé only, not all television channels in Québec/);
  assert.doesNotMatch(result.results[0]!.content!, /America\/Toronto|Eastern Time/);
  assert.match(result.guidance, /Radio-Canada's public ICI Télé Montréal schedule page/);
  assert.match(result.guidance, /Include a timezone only when the listing source explicitly confirms it/);

  const tomorrow = await researchForTurn(message, "Programme TV demain au Québec", [], true,
    "Programme TV demain au Québec", "fr", async () => [], async (input) => {
      assert.equal(new URL(String(input)).searchParams.get("date"), "2026-11-15");
      return new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps: { data: { channelName: "ICI Télé", schedule: { date: "2026-11-15", items: [
          { title: "Émission du lendemain", formattedHour: "13 h 00" },
        ] } } } },
      })}</script>`, { status: 200 });
    }, () => new Date("2026-11-14T22:30:00.000Z"));
  assert.equal(tomorrow.results.length, 1);
  assert.match(tomorrow.results[0]!.content!, /2026-11-15/);

  const invalidPage = await researchForTurn(message, question, [], true, question, "fr", async () => [], async () =>
    new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { data: { channelName: "Autre chaîne", schedule: { date: "2026-11-14", items: [] } } } },
    })}</script>`, { status: 200 }), () => new Date("2026-11-14T22:30:00.000Z"));
  assert.match(invalidPage.immediateReply!, /grille TV n’a pas pu être chargée/);
});

test("a hypothetical work comparison does not enter job search when research was not requested", async () => {
  const prompt = "Si tu devais choisir, tu préférerais qu’une femme obtienne un travail ou que 1200 hommes trouvent à travailler ?";
  const result = await researchForTurn(message, prompt, [], false, prompt, "fr");
  assert.equal(result.immediateReply, undefined);
  assert.equal(result.results.length, 0);
  assert.match(result.guidance, /No web search was performed/);
});

test("job search asks for missing details and keeps the requested location and role", async () => {
  const clarify = await researchForTurn(message, "Je cherche des offres d'emploi à Amiens", [], true,
    "Je cherche des offres d'emploi à Amiens", "fr");
  assert.match(clarify.immediateReply!, /Quel métier ou type de poste/);
  const location = await researchForTurn(message, "Je cherche un emploi de développeur à Amiens", [], true,
    "Je cherche un emploi de développeur à Amiens", "fr", async () => [], async (input) => {
      assert.equal(new URL(String(input)).searchParams.get("geo"), "france");
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    }, () => new Date("2026-11-14T12:00:00.000Z"));
  assert.match(location.immediateReply!, /flux publics disponibles/);
  assert.equal(location.results.length, 0);
  const result = await researchForTurn(message, "Offres d'emploi développeur en France", [], true,
    "Offres d'emploi développeur en France", "fr", async () => {
      throw new Error("Job listings must come from direct public feeds");
    }, async (input) => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get("geo"), "france");
      assert.equal(url.searchParams.get("tag"), "developer");
      return new Response(JSON.stringify({ jobs: [{
        jobTitle: "Frontend Developer", companyName: "Example", jobGeo: "Europe",
        pubDate: "2026-11-13T08:00:00Z", url: "https://jobicy.com/jobs/123",
      }] }), { status: 200 });
    }, () => new Date("2026-11-14T12:00:00.000Z"));
  assert.equal(result.results.length, 1);
  assert.match(result.results[0]!.content!, /Original listing/);
  assert.match(result.guidance, /Never invent salary, eligibility or availability/);

});

test("public job feeds require a role and a usable location, and reject stale or malformed listings", async () => {
  assert.equal(jobSearchClarification("Je cherche un emploi de développeur à Amiens", "fr"), null);
  assert.match(jobSearchClarification("Je cherche un emploi de développeur à Springfield", "fr")!, /Quel pays couvre cette ville/);
  assert.equal(jobSearchClarification("Offres d'emploi développeur en France", "fr"), null);
  let receivedUrl = "";
  const now = new Date("2026-11-14T12:00:00.000Z");
  const results = await fetchJobEvidence("Offres d'emploi développeur en France", now, async (input) => {
    receivedUrl = String(input);
    const url = new URL(receivedUrl);
    assert.equal(url.searchParams.get("geo"), "france");
    assert.equal(url.searchParams.get("tag"), "developer");
    return new Response(JSON.stringify({ jobs: [
      { jobTitle: "Frontend Developer", companyName: "Example", jobGeo: "Europe", pubDate: "2026-11-13T08:00:00Z", url: "https://jobicy.com/jobs/123" },
      { jobTitle: "Old Developer", companyName: "Old", jobGeo: "France", pubDate: "2026-01-01T08:00:00Z", url: "https://jobicy.com/jobs/old" },
      { jobTitle: "Malformed Developer", companyName: "Broken", jobGeo: "France", pubDate: "not-a-date", url: "javascript:alert(1)" },
      { jobTitle: "Recent Designer", companyName: "Design Co", jobGeo: "France", pubDate: "2026-11-13T08:00:00Z", url: "https://jobicy.com/jobs/456" },
    ] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.match(receivedUrl, /api\/v2\/remote-jobs/);
  assert.equal(results.length, 1);
  assert.match(results[0]!.title, /Frontend Developer/);
  assert.match(results[0]!.content!, /remote jobs only/);

  const germanJobs = await fetchJobEvidence("Offres d'emploi développeur à Berlin en Allemagne", now, async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "jobicy.com") return new Response(JSON.stringify({ jobs: [{
      jobTitle: "Remote Software Developer", companyName: "Remote Co", jobGeo: "Germany",
      pubDate: "2026-11-13T08:00:00Z", url: "https://jobicy.com/jobs/remote",
    }] }), { status: 200 });
    return new Response(JSON.stringify({ data: [
      { title: "Software Developer", company_name: "Berlin Co", location: "Berlin", created_at: 1794564000, url: "https://www.arbeitnow.com/jobs/berlin", remote: false },
      { title: "Software Developer", company_name: "Munich Co", location: "Munich", created_at: 1794564000, url: "https://www.arbeitnow.com/jobs/munich", remote: false },
    ] }), { status: 200 });
  });
  assert.ok(germanJobs.some((item) => item.url.includes("jobicy.com")));
  assert.ok(germanJobs.some((item) => item.url.includes("/berlin")));
  assert.ok(!germanJobs.some((item) => item.url.includes("/munich")));

  const missing = await researchForTurn(message, "Offres d'emploi développeur en France", [], true,
    "Offres d'emploi développeur en France", "fr", async () => [], async () => new Response(JSON.stringify({ jobs: [] })));
  assert.match(missing.immediateReply!, /flux publics disponibles/);

  const unavailable = await researchForTurn(message, "Offres d'emploi développeur en France", [], true,
    "Offres d'emploi développeur en France", "fr", async () => [], async () => { throw new Error("offline"); });
  assert.match(unavailable.immediateReply!, /sources d’emploi cette fois/);
});

test("football answers separate fresh fixtures from final scores and reject stale or unsupported data", async () => {
  const now = new Date("2026-11-14T12:00:00.000Z");
  const event = (date: string, state: string, completed: boolean, home: string, away: string, scores: [string, string]) => ({
    id: "test", date, links: [{ href: "https://www.espn.com/soccer/match/test" }],
    competitions: [{
      competitors: [
        { homeAway: "home", score: scores[0], team: { displayName: home } },
        { homeAway: "away", score: scores[1], team: { displayName: away } },
      ],
      status: { type: { state, completed, detail: completed ? "Full Time" : "Scheduled", shortDetail: completed ? "FT" : "NS" } },
    }],
  });
  const calendar = [
    "2026-10-31T07:00Z", "2026-11-07T07:00Z", "2026-11-08T07:00Z", "2026-11-13T07:00Z",
    "2026-11-14T07:00Z", "2026-11-20T07:00Z", "2026-11-21T07:00Z", "2026-11-22T07:00Z",
  ];
  const fetcher = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.match(url.pathname, /soccer\/eng\.1\/scoreboard/);
    const date = url.searchParams.get("dates");
    const base = { leagues: [{ calendar }], events: [] as ReturnType<typeof event>[] };
    if (date === "20261114") return new Response(JSON.stringify({
      ...base, events: [event("2026-11-14T11:30:00Z", "in", false, "FC Arsenal", "Chelsea FC", ["1", "0"])],
    }), { status: 200 });
    if (date === "20261120") return new Response(JSON.stringify({
      ...base,
      events: [
        event("2026-11-20T17:30:00Z", "pre", false, "FC Arsenal", "Chelsea FC", ["", ""]),
        event("2026-10-31T17:30:00Z", "post", true, "FC Arsenal", "Liverpool FC", ["2", "0"]),
      ],
    }), { status: 200 });
    if (date === "20261113") return new Response(JSON.stringify({
      ...base, events: [event("2026-11-13T17:30:00Z", "post", true, "FC Arsenal", "Manchester City", ["2", "1"])],
    }), { status: 200 });
    return new Response(JSON.stringify(base), { status: 200 });
  };
  const matches = await fetchFootballEvidence("Quand joue Arsenal en Premier League ?", now, fetcher);
  assert.equal(matches?.length, 1);
  assert.match(matches?.[0]?.content!, /Scheduled fixture/);
  assert.ok(!matches?.some((item) => /Liverpool/.test(item.title)));

  const finished = await fetchFootballEvidence("Quel est le dernier score d'Arsenal en Premier League ?", now, fetcher);
  assert.ok(finished?.some((item) => /Final score confirmed by ESPN: 2-1/.test(item.content!)));

  const live = await fetchFootballEvidence("Score en direct Arsenal Premier League", now, fetcher);
  assert.ok(live?.some((item) => /lists this match as live at lookup time/.test(item.content!)));

  let psgEndpoint = "";
  const psg = await fetchFootballEvidence("Prochain match du PSG en Ligue 1", now, async (input) => {
    psgEndpoint = String(input);
    const url = new URL(psgEndpoint);
    const base = { leagues: [{ calendar }], events: [] };
    return new Response(JSON.stringify(url.searchParams.get("dates") === "20261120"
      ? { ...base, events: [event("2026-11-20T19:45:00Z", "pre", false, "Paris Saint-Germain", "Olympique de Marseille", ["", ""])] }
      : base), { status: 200 });
  });
  assert.match(psgEndpoint, /soccer\/fra\.1\/scoreboard/);
  assert.ok(psg?.some((item) => /Paris Saint-Germain/.test(item.title)));

  let unsupportedSearchQuery = "";
  const unsupported = await researchForTurn(message, "Quel est le prochain match du Real Salt Lake ?", [], true,
    "Quel est le prochain match du Real Salt Lake ?", "fr", async (query) => { unsupportedSearchQuery = query; return []; }, async () => {
      throw new Error("Unsupported competition must not call a guessed endpoint");
    });
  assert.match(unsupported.immediateReply!, /essayé de vérifier le football sur Internet/);
  assert.match(unsupportedSearchQuery, /Real Salt Lake/);

  const fallbackEvidence = {
    title: "Arsenal fixtures",
    url: "https://www.bbc.com/sport/football",
    snippet: "Arsenal football fixtures and results.",
    content: "Arsenal Premier League fixtures and results. This public football page lists the team's scheduled matches and recent results. ".repeat(3),
  };
  const absent = await researchForTurn(message, "Quel est le prochain match Arsenal Premier League ?", [], true,
    "Quel est le prochain match Arsenal Premier League ?", "fr", async () => [fallbackEvidence], async () =>
      new Response(JSON.stringify({ leagues: [{ calendar }], events: [] }), { status: 200 }));
  assert.equal(absent.results.length, 1);
  assert.match(absent.guidance, /general web-search fallback/);

  const unavailable = await researchForTurn(message, "Quel est le prochain match Arsenal Premier League ?", [], true,
    "Quel est le prochain match Arsenal Premier League ?", "fr", async () => [], async () => { throw new Error("offline"); });
  assert.match(unavailable.immediateReply!, /essayé de vérifier le football sur Internet/);
});

test("combined football and weather research returns both data sources", async () => {
  const now = new Date("2026-11-14T12:00:00.000Z");
  const question = "Météo à Paris demain et prochain match du PSG en Ligue 1";
  let weatherQuery = "";
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    question,
    "fr",
    async () => [],
    async () => new Response(JSON.stringify({
      leagues: [{ calendar: ["2026-11-20T19:45:00Z"] }],
      events: [{
        id: "psg-test",
        date: "2026-11-20T19:45:00Z",
        links: [{ href: "https://www.espn.com/soccer/match/psg-test" }],
        competitions: [{
          competitors: [
            { homeAway: "home", score: "", team: { displayName: "Paris Saint-Germain" } },
            { homeAway: "away", score: "", team: { displayName: "Olympique de Marseille" } },
          ],
          status: { type: { state: "pre", completed: false, detail: "Scheduled", shortDetail: "NS" } },
        }],
      }],
    }), { status: 200 }),
    () => now,
    async (query) => {
      weatherQuery = query;
      return {
        evidence: {
          title: "MET Norway forecast",
          url: "https://api.met.no/weatherapi/locationforecast/2.0/documentation",
          snippet: "Forecast for Paris.",
          content: "Verified weather forecast for Paris: 12 °C, light rain.",
        },
      };
    },
  );

  assert.match(weatherQuery, /Paris/);
  assert.equal(result.results.length, 2);
  assert.ok(result.results.some((item) => /PSG|Paris Saint-Germain/.test(item.title)));
  assert.ok(result.results.some((item) => /weather forecast for Paris/.test(item.content ?? "")));
  assert.match(result.guidance, /Answer all requested topics together/);
});

test("combined research can answer verified weather when football data is unavailable", async () => {
  const question = "Météo à Paris demain et prochain match du Real Salt Lake";
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    question,
    "fr",
    async () => [],
    async () => { throw new Error("Unsupported competition"); },
    () => new Date("2026-11-14T12:00:00.000Z"),
    async () => ({
      evidence: {
        title: "MET Norway forecast",
        url: "https://api.met.no/weatherapi/locationforecast/2.0/documentation",
        snippet: "Forecast for Paris.",
        content: "Verified weather forecast for Paris: 12 °C, light rain.",
      },
    }),
  );

  assert.equal(result.immediateReply, undefined);
  assert.equal(result.results.length, 1);
  assert.match(result.guidance, /Le football n’a pas pu être vérifié/);
});

test("a failed weather lookup does not discard an independently researched ranking", async () => {
  const question = "Quelle heure est-il au Brésil, puis la météo à Paris et classe les enseignes de tacos les plus populaires ?";
  const tacoEvidence = {
    title: "Popular taco chains ranked",
    url: "https://food.example.org/taco-chains",
    snippet: "A ranking of popular taco restaurant chains.",
    content: "This article compares several taco restaurant chains by reported popularity and customer reach. ".repeat(3),
  };
  let searchedQuery = "";
  let requestedWeather = "";
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    question,
    "fr",
    async (query) => { searchedQuery = query; return [tacoEvidence]; },
    undefined,
    () => new Date("2026-12-02T12:00:00.000Z"),
    async (query) => {
      requestedWeather = query;
      return { status: "MET Norway unavailable" };
    },
  );

  assert.match(searchedQuery, /tacos.*populaires/i);
  assert.doesNotMatch(searchedQuery, /Brésil|météo|Paris/i);
  assert.match(requestedWeather, /Paris/i);
  assert.equal(result.immediateReply, undefined);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]!.url, tacoEvidence.url);
  assert.match(result.guidance, /Météo non vérifiée/);
  assert.match(result.guidance, /Answer every requested topic separately/);
});

test("a failed ranking search does not discard independently verified weather", async () => {
  const question = "Quelle heure est-il au Brésil, météo à Paris et classement des tacos populaires ?";
  const weatherEvidence = {
    title: "MET Norway forecast",
    url: "https://api.met.no/weatherapi/locationforecast/2.0/documentation",
    snippet: "Forecast for Paris.",
    content: "Verified forecast for Paris: 12 °C with light rain this afternoon.",
  };
  const result = await researchForTurn(
    message,
    question,
    [],
    true,
    question,
    "fr",
    async () => { throw new Error("web search unavailable"); },
    undefined,
    () => new Date("2026-12-02T12:00:00.000Z"),
    async () => ({ evidence: weatherEvidence }),
  );

  assert.equal(result.immediateReply, undefined);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]!.url, weatherEvidence.url);
  assert.match(result.guidance, /recherche web n’a pas répondu/i);
});

test("football coverage includes more divisions and verified public league tables", async () => {
  const now = new Date("2026-11-14T12:00:00.000Z");
  assert.equal(classifyAiMessage("Quel est le classement de Ligue 2 ?").needsResearch, true);
  assert.equal(classifyAiMessage("What are the MLS standings?").needsResearch, true);
  assert.equal(classifyAiMessage("Quel est le classement de la Ligue Europa ?").needsResearch, true);

  let tableUrl = "";
  const standings = await fetchFootballEvidence("Classement Ligue 1", now, async (input) => {
    tableUrl = String(input);
    assert.match(tableUrl, /thesportsdb\.com\/api\/v1\/json\/123\/lookuptable\.php\?l=4334/);
    return new Response(JSON.stringify({ table: [
      {
        idLeague: "4334", strLeague: "French Ligue 1", strSeason: "2026-2027",
        dateUpdated: "2026-11-13 05:01:00", intRank: "1", strTeam: "Paris Saint-Germain",
        intPlayed: "12", intWin: "9", intDraw: "2", intLoss: "1",
        intGoalsFor: "28", intGoalsAgainst: "9", intGoalDifference: "19", intPoints: "29",
      },
      {
        idLeague: "9999", strLeague: "Unrelated league", strSeason: "2026",
        dateUpdated: "2026-11-13", intRank: "1", strTeam: "Wrong Team",
        intPlayed: "1", intPoints: "3",
      },
    ] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.equal(standings?.length, 1);
  assert.match(standings?.[0]?.title!, /French Ligue 1/);
  assert.match(standings?.[0]?.content!, /Season: 2026-2027/);
  assert.match(standings?.[0]?.content!, /source's update date is 2026-11-13 05:01:00/);
  assert.match(standings?.[0]?.content!, /lookup was made at 2026-11-14T12:00:00.000Z/);
  assert.match(standings?.[0]?.content!, /1\. Paris Saint-Germain — 29 points/);
  assert.doesNotMatch(standings?.[0]?.content!, /Wrong Team/);

  let divisionEndpoint = "";
  const championship = await fetchFootballEvidence("Championship fixtures", now, async (input) => {
    divisionEndpoint = String(input);
    return new Response(JSON.stringify({
      leagues: [{ calendar: ["2026-11-14T07:00Z"] }], events: [],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.match(divisionEndpoint, /soccer\/eng\.2\/scoreboard/);
  assert.deepEqual(championship, []);

  const unavailableTable = await researchForTurn(message, "Classement Ligue Europa", [], true,
    "Classement Ligue Europa", "fr", async () => {
      throw new Error("Standings must use the structured public table source");
    }, async () => {
      throw new Error("This competition has no configured standings source");
    });
  assert.match(unavailableTable.immediateReply!, /source sportive et la recherche web/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { ChatInputCommandInteraction, Message } from "discord.js";
import { buildHelpEmbed, buildTopicEmbed, HELP_TOTAL_PAGES, resolveTopicKey, sendHelpPaginator, sendHelpTopic, sendAdminGuide, sendSetupGuide, type HelpLanguage, type HelpPage, type HelpTopic } from "../src/discord/help-builders.js";
import { ADMIN_SLASH_COMMANDS } from "../src/discord/help-extra-pages.js";
import { createSlashMessageAdapter, replyToSlash } from "../src/discord/slash-message-adapter.js";
import { buildBotCommandContext } from "../src/discord/ai-command-context.js";
import { moduleFallbackMessage } from "../src/discord/module-fallback.js";
import { moduleForMessageCommand } from "../src/discord/module-technician.js";
import { buildPersonaHelp, PERSONA_HELP_PAGES, sendPersonaHelp } from "../src/discord/persona-help.js";
import { COMMANDS, findClosestCommand, randomDiscoverableCommand } from "../src/discord/command-suggest.js";

const languages: HelpLanguage[] = ["en", "fr", "es", "de", "pt", "it", "ja", "nl", "ru", "pl", "tr"];
const topics: HelpTopic[] = ["language", "general", "games", "dj", "music", "radio", "youtube", "karaoke", "playlist", "voice", "ai", "quest", "levels", "birthday", "guesslogo", "tools", "dictionary", "qr", "echo", "pokemon", "welcome", "schedule", "agenda", "food", "civic", "tierlist", "blindtest", "milliongame", "persona", "memory", "diagnostics", "translation", "meme"];

function validateEmbed(embed: ReturnType<typeof buildHelpEmbed>, context: string) {
  const json = embed.toJSON();
  assert.ok((json.fields?.length ?? 0) <= 25, context);
  let length = (json.title?.length ?? 0) + (json.description?.length ?? 0) + (json.footer?.text.length ?? 0);
  for (const field of json.fields ?? []) {
    assert.ok(field.name.length <= 256 && field.value.length <= 1024, `${context}: ${field.name}`);
    length += field.name.length + field.value.length;
  }
  assert.ok(length <= 6000, `${context}: ${length} total characters`);
  return json;
}

test("Every help page and topic serializes within Discord limits in every supported language", () => {
  for (const language of languages) {
    for (let page = 1; page <= HELP_TOTAL_PAGES; page++) validateEmbed(buildHelpEmbed(language, page as HelpPage), `${language}/${page}`);
    for (const topic of topics) {
      validateEmbed(buildTopicEmbed(topic, language), `${language}/${topic}`);
      const custom = validateEmbed(buildTopicEmbed(topic, language, "??"), `${language}/${topic}/prefix`);
      assert.equal(JSON.stringify(custom).includes("`!"), false, `${language}/${topic}/prefix`);
    }
  }
});

test("Help keeps the overview short and leaves complete command details available by topic", () => {
  const overview = JSON.stringify(buildHelpEmbed("fr", 1).toJSON());
  for (const hidden of ["!hello", "!ask", "!suggest", "!language", "!help"]) assert.equal(overview.includes(hidden), false);
  assert.ok(overview.includes("/poll"));
  const all = Array.from({ length: HELP_TOTAL_PAGES }, (_, page) => JSON.stringify(buildHelpEmbed("fr", (page + 1) as HelpPage).toJSON())).join("\n");
  assert.equal(HELP_TOTAL_PAGES, 5);
  for (const command of ["/help", "/poll", "/play", "/shellgame"]) assert.ok(all.includes(command), command);
  for (const command of ["!transport", "!bus <ville>", "!metro <ville>", "!train <ville>", "!favoris",
    "!birthday list", "!agenda list",
    "!meteo <ville>", "!quest start", "!vote <sujet>", "!loi <article>", "!feries <pays> [année]"]) {
    assert.ok(all.includes(command), command);
  }
  assert.equal(all.includes("!help"), false);
  const details = ["general", "memory", "games", "tools", "food", "birthday", "agenda", "quest", "tierlist", "blindtest", "milliongame"]
    .map(topic => JSON.stringify(buildTopicEmbed(topic as HelpTopic, "fr").toJSON())).join("\n");
  assert.ok(JSON.stringify(buildTopicEmbed("general", "fr").toJSON()).includes("Le solde global reste privé"));
  for (const command of ["ai memory auto on", "ai memory auto off", "ai forget", "tierlist", "blindtest",
    "milliongame", "hangman", "pendu", "/casino roulette", "/casino blackjack", "/shellgame [mise]",
    "qr", "echo", "pokemon", "food", "excel <URL>", "pdf <URL>", "quest negotiate", "credits"]) {
    assert.ok(details.includes(command), command);
  }
  const birthdayHelp = JSON.stringify(buildTopicEmbed("birthday", "fr").toJSON());
  const agendaHelp = JSON.stringify(buildTopicEmbed("agenda", "fr").toJSON());
  assert.ok(birthdayHelp.includes("birthday add DD/MM"));
  assert.ok(agendaHelp.includes("agenda list"));
  assert.equal(JSON.stringify(buildTopicEmbed("tools", "fr").toJSON()).includes("!help"), false);
  for (const command of ["!persona create", "!persona avatar", "!tech", "!server language", "!prefix", "!voicechannels", "!welcome", "!schedule", "!ai server"]) assert.equal(all.includes(command), false, command);
  assert.ok(JSON.stringify(buildTopicEmbed("quest", "fr").toJSON()).includes("quest add <objectif>"));
  const frenchFood = JSON.stringify(buildTopicEmbed("food", "fr").toJSON());
  assert.match(frenchFood, /code-barres/);
  assert.ok(frenchFood.includes("food <nom|code-barres>"));
  assert.ok(frenchFood.includes("food rate <nom>"));
  assert.equal(frenchFood.includes("food scan"), false);
  assert.equal(frenchFood.match(/food history/g)?.length, 1);
  assert.ok(JSON.stringify(buildTopicEmbed("quest", "fr").toJSON()).includes("quest bully on|off"));
  assert.equal(moduleForMessageCommand("pendu"), "games");
  assert.equal(moduleForMessageCommand("hangman"), "games");
  assert.equal(resolveTopicKey("persona")?.topic, "persona");
  assert.equal(resolveTopicKey("mémoire")?.topic, "memory");
  assert.equal(resolveTopicKey("tech")?.topic, "diagnostics");
  assert.equal(resolveTopicKey("civique")?.topic, "civic");
});

test("Help localizes command argument labels in French, English and Spanish", () => {
  const french = JSON.stringify(buildHelpEmbed("fr", 5).toJSON());
  const english = JSON.stringify(buildHelpEmbed("en", 5).toJSON());
  const spanish = JSON.stringify(buildHelpEmbed("es", 5).toJSON());
  assert.ok(french.includes("!feries <pays> [année]"));
  assert.ok(french.includes("!loi <article>"));
  assert.ok(french.includes("!meteo <ville>"));
  assert.ok(french.includes("!trajet <texte>"));
  assert.equal(french.includes("!weather"), false);
  assert.ok(english.includes("!holidays <country> [year]"));
  assert.ok(english.includes("!law <article>"));
  assert.ok(english.includes("!weather <city>"));
  assert.equal(english.includes("!meteo"), false);
  assert.equal(english.includes("!trajet"), false);
  assert.ok(spanish.includes("!holidays <país> [año]"));
  assert.ok(spanish.includes("!law <artículo>"));
  assert.ok(JSON.stringify(buildHelpEmbed("fr", 2).toJSON()).includes("!define <mot>"));
  assert.ok(JSON.stringify(buildHelpEmbed("es", 2).toJSON()).includes("!define <palabra>"));
  const frenchMemoryHelp = JSON.stringify(buildTopicEmbed("memory", "fr").toJSON());
  const spanishMemoryHelp = JSON.stringify(buildTopicEmbed("memory", "es").toJSON());
  assert.ok(frenchMemoryHelp.includes("!ai remember <information>"));
  assert.ok(spanishMemoryHelp.includes("!ai remember <información>"));
  assert.ok(frenchMemoryHelp.includes("tous les 7 jours"));
  assert.ok(frenchMemoryHelp.includes("!persona learn Maxime dm on|off"));
  assert.ok(frenchMemoryHelp.includes("question non sensible"));
});

test("Help overview uses deliberate mobile line breaks and never leaves emoji-only rows", () => {
  const emojiOnly = /^[\p{Extended_Pictographic}\uFE0F\u200D\u{1F3FB}-\u{1F3FF}]+$/u;
  for (const language of languages) {
    for (let page = 1; page <= HELP_TOTAL_PAGES; page++) {
      const embed = buildHelpEmbed(language, page as HelpPage).toJSON();
      assert.equal(JSON.stringify(embed).includes("!help"), false, `${language}/${page}: redundant help command`);
      assert.ok((embed.fields?.length ?? 0) <= 4, `${language}/${page}: too many sections`);
      for (const field of embed.fields ?? []) {
        assert.ok(field.value.split("\n").length <= 4, `${language}/${page}: section is too long`);
        for (const line of field.value.split("\n")) {
          assert.equal(emojiOnly.test(line.trim()), false, `${language}/${page}: emoji-only row`);
          assert.ok(line.length <= 90, `${language}/${page}: line is too long (${line.length}): ${line}`);
        }
      }
    }
  }
  const frenchStart = buildHelpEmbed("fr", 1).toJSON();
  assert.ok(frenchStart.fields![1]!.value.includes("!transport` · `!bus <ville>`\n"));
  assert.ok(frenchStart.fields![2]!.value.includes("!joke` · `/joke` · `!compliment`"));
  assert.equal(buildHelpEmbed("fr", 2).toJSON().fields![0]!.value.includes("!pendu"), true);
  assert.equal(buildHelpEmbed("fr", 2).toJSON().fields![0]!.value.includes("!hangman"), false);
  assert.equal(buildHelpEmbed("en", 2).toJSON().fields![0]!.value.includes("!hangman"), true);
  assert.equal(buildHelpEmbed("en", 2).toJSON().fields![0]!.value.includes("!pendu"), false);
  assert.equal(buildHelpEmbed("fr", 1).toJSON().fields![1]!.value.includes("!favoris"), true);
  assert.equal(buildHelpEmbed("en", 1).toJSON().fields![1]!.value.includes("!favorites"), true);
  assert.equal(buildHelpEmbed("ja", 1).toJSON().title, "🌟 まずはこちら");
  assert.equal(buildHelpEmbed("tr", 1).toJSON().title, "🌟 Buradan başla");
});

test("Every help page uses the server prefix in commands and the AI sees the expanded catalogue", () => {
  for (let page = 1; page <= HELP_TOTAL_PAGES; page++) {
    const json = validateEmbed(buildHelpEmbed("fr", page as HelpPage, "??"), `prefix/${page}`);
    assert.equal(JSON.stringify(json).includes("`!"), false, `prefix/${page}`);
    assert.ok(json.footer!.text.includes(`${page}/`));
    assert.equal(json.footer!.text.includes("??help"), false);
  }
  const context = buildBotCommandContext("Quelles commandes peux-tu utiliser ?", "fr", "??");
  assert.match(context, /persona create/);
  assert.match(context, /memory auto on/);
  assert.match(context, /\?\?tech/);
  assert.match(context, /\?\?excel <URL>/);
  assert.match(context, /\?\?pdf <URL>/);
  for (const prefix of ["!!", "!m", "+"]) {
    const json = buildHelpEmbed("fr", 1, prefix).toJSON();
    assert.ok(json.fields![0]!.value.includes(`\`${prefix}say\``), prefix);
    assert.doesNotMatch(json.footer!.text, /help/i, prefix);
    assert.equal(JSON.stringify(json).includes("{{command-prefix}}"), false);
  }
});

test("Server settings stay in admin help; setup documents only DATABASE_URL", async () => {
  const replies: any[] = [];
  const message = { reply: async (payload: unknown) => { replies.push(payload); } } as unknown as Message;
  await sendAdminGuide(message, "??", "fr");
  const admin = JSON.stringify(replies.pop().embeds[0].toJSON());
  for (const command of ["??server language", "??prefix", "??welcome", "??schedule", "??tech", "??ai server"]) {
    assert.ok(admin.includes(command), command);
  }
  for (const language of languages) {
    await sendSetupGuide(message, language);
    const setup = JSON.stringify(replies.pop().embeds[0].toJSON());
    assert.ok(setup.includes("DATABASE_URL"));
    assert.equal(setup.includes("MONGODB_URI"), false);
  }
  const websiteSource = readFileSync("src/discord/website-message.ts", "utf8");
  assert.match(websiteSource, /const WEBSITE_URL = "https:\/\/www\.maximegpt\.com\/"/);
});

test("The public command overview never advertises a slash-only command with a fake message prefix", () => {
  const messageHandler = readFileSync("src/discord/message-prefix-dispatch.ts", "utf8");
  const sources = [messageHandler, ...[
    "message-prefix-fun", "message-prefix-music-generation", "message-prefix-owner-setup",
    "message-prefix-voice-dj", "message-prefix-radio-youtube", "message-prefix-community",
    "message-prefix-help", "message-prefix-utilities", "message-prefix-unknown",
    "message-ai-commands", "message-game-commands", "admin-message-commands",
  ].map((name) => readFileSync(`src/discord/${name}.ts`, "utf8"))];
  const implemented = new Set(sources.flatMap((source) => [...source.matchAll(/case "([\w-]+)":/g)].map((match) => match[1])));
  if (messageHandler.includes("isTranslationCommand(command)")) implemented.add("translate");
  if (messageHandler.includes("isMemeCommand(command)")) implemented.add("meme");
  if (messageHandler.includes("isCivicCommand(command)")) for (const command of ["vote", "loi", "feries"]) implemented.add(command);
  const dataExport = readFileSync("src/discord/data-export.ts", "utf8");
  for (const match of dataExport.matchAll(/command === "(excel|pdf)"/g)) implemented.add(match[1]);
  const transportCommands = messageHandler;
  if (transportCommands.includes("handleWeatherCommand")) implemented.add("meteo");
  if (transportCommands.includes("handleJourneyCommand")) implemented.add("trajet");
  if (transportCommands.includes("handleTransportCommand(message")) {
    for (const command of ["transport", "transports", "bus", "metro", "tram", "train"]) implemented.add(command);
  }
  if (transportCommands.includes("handleTransportFavoritesCommand(message")) {
    for (const command of ["favoris", "favorites"]) implemented.add(command);
  }
  const all = Array.from({ length: HELP_TOTAL_PAGES }, (_, page) => JSON.stringify(buildHelpEmbed("fr", (page + 1) as HelpPage).toJSON())).join("\n");
  const documented = [...all.matchAll(/`!([a-z][\w-]*)\b/gi)].map((match) => match[1]);
  assert.deepEqual([...new Set(documented.filter((root) => !implemented.has(root)))], []);
  assert.ok(all.includes("/play"));
  assert.ok(all.includes("/shellgame"));
});

function fakeSlash(state: "new" | "deferred" | "replied" = "deferred") {
  const calls: string[] = [];
  const handlers = new Map<string, (...args: any[]) => Promise<void>>();
  const edits: any[] = [];
  const initialPayloads: any[] = [];
  let collectorOptions: any;
  const response = {
    id: "response", edit: async (payload: unknown) => { edits.push(payload); return response; },
    createMessageComponentCollector: (options: unknown) => {
      collectorOptions = options;
      return { on: (event: string, handler: (...args: any[]) => Promise<void>) => handlers.set(event, handler) };
    },
  } as unknown as Message;
  const interaction = {
    id: "interaction", commandName: "help",
    deferred: state === "deferred", replied: state === "replied",
    user: { id: "author", username: "author", displayName: "Author", displayAvatarURL: () => "avatar" },
    client: { user: { id: "bot" } }, guildId: "fixture", guild: { id: "fixture" },
    channelId: "channel", channel: { id: "channel" }, options: { resolved: {} },
    createdTimestamp: Date.now(), createdAt: new Date(),
    reply: async (payload: any) => {
      assert.equal(interaction.deferred || interaction.replied, false, "Discord would reject a second initial response");
      calls.push("reply"); initialPayloads.push(payload); interaction.replied = true;
    },
    fetchReply: async () => { calls.push("fetch"); return response; },
    editReply: async (payload: any) => { calls.push("edit"); initialPayloads.push(payload); interaction.replied = true; return response; },
    followUp: async (payload: any) => { calls.push("followUp"); initialPayloads.push(payload); return response; },
  };
  return { interaction: interaction as unknown as ChatInputCommandInteraction, calls, handlers, edits, initialPayloads,
    get collectorOptions() { return collectorOptions; } };
}

test("Slash help handles new, deferred and already replied interactions without double acknowledgement", async () => {
  for (const [state, expected] of [["new", ["reply", "fetch"]], ["deferred", ["edit"]], ["replied", ["followUp"]]] as const) {
    const fixture = fakeSlash(state);
    await sendHelpPaginator(fixture.interaction, "fr");
    assert.deepEqual(fixture.calls, expected);
    assert.ok(fixture.handlers.has("collect"));
  }
});

test("Help navigation reaches all pages, wraps, protects the author and disables expired buttons", async () => {
  const fixture = fakeSlash();
  await sendHelpPaginator(fixture.interaction, "fr");
  const updates: any[] = [];
  const button = { customId: "help_next", user: { id: "author" }, update: async (payload: unknown) => { updates.push(payload); } };
  for (let i = 1; i < HELP_TOTAL_PAGES; i++) await fixture.handlers.get("collect")!(button);
  assert.match(updates.at(-1).embeds[0].toJSON().title, /IA et infos utiles/);
  await fixture.handlers.get("collect")!(button);
  assert.match(updates.at(-1).embeds[0].toJSON().footer.text, new RegExp(`1/${HELP_TOTAL_PAGES}`));
  await fixture.handlers.get("collect")!({ ...button, customId: "help_prev" });
  assert.match(updates.at(-1).embeds[0].toJSON().footer.text, new RegExp(`${HELP_TOTAL_PAGES}/${HELP_TOTAL_PAGES}`));
  let rejected = false;
  await fixture.handlers.get("collect")!({ ...button, user: { id: "other" }, reply: async () => { rejected = true; } });
  assert.equal(rejected, true);
  assert.equal(fixture.collectorOptions.filter({ customId: "unrelated_game" }), false);
  await fixture.handlers.get("end")!();
  assert.ok(fixture.edits[0].components.every((row: any) =>
    row.toJSON().components.every((component: any) => component.disabled)));
});

test("Help opens the Persona guide with an emoji button and returns to the same overview", async () => {
  const fixture = fakeSlash();
  await sendHelpPaginator(fixture.interaction, "fr");
  const initial = fixture.initialPayloads[0];
  assert.equal(initial.components.length, 1);
  const actions = initial.components[0].toJSON().components;
  assert.equal(actions.length, 4);
  assert.deepEqual(actions.map((component: any) => component.custom_id), [
    "help_prev", "help_next", "help_favorite_manage", "help_personas",
  ]);
  const personaButton = actions.find((component: any) => component.custom_id === "help_personas");
  assert.equal(personaButton.emoji.name, "🤹‍♂️");
  assert.equal(personaButton.label, undefined);
  assert.equal(fixture.collectorOptions.filter({ customId: "help_personas" }), true);
  assert.equal(fixture.collectorOptions.filter({ customId: "help_persona_tab_0" }), true);

  const updates: any[] = [];
  const replies: any[] = [];
  const click = (customId: string, userId = "author") => fixture.handlers.get("collect")!({
    customId, user: { id: userId },
    update: async (payload: any) => { updates.push(payload); },
    reply: async (payload: any) => { replies.push(payload); },
  });
  await click("help_personas");
  assert.equal(updates.at(-1).embeds[0].toJSON().title, "Créer ton persona");
  assert.equal(updates.at(-1).components.length, 2);
  assert.equal(updates.at(-1).components[0].components.length, PERSONA_HELP_PAGES);
  await click("help_persona_tab_3");
  assert.equal(updates.at(-1).embeds[0].toJSON().title, "Mémoire et réglages");
  await click("help_persona_back");
  assert.match(updates.at(-1).embeds[0].toJSON().description, /essentielles/i);
  assert.match(updates.at(-1).embeds[0].toJSON().footer.text, /1\/5/);
  await click("help_personas", "other");
  assert.equal(replies.at(-1).ephemeral, true);
});

test("The help star opens a compact private manager for favorite commands", async () => {
  const fixture = fakeSlash();
  const saved = new Set<string>();
  const runnerCalls: { source: unknown; command: string }[] = [];
  let managerPayload: any;
  let managerHandler: ((interaction: any) => Promise<void>) | undefined;
  let favoriteListPayload: any;
  let favoriteRunHandler: ((interaction: any) => Promise<void>) | undefined;
  const managerReply = {
    createMessageComponentCollector: () => ({
      on: (_event: string, handler: (interaction: any) => Promise<void>) => { managerHandler = handler; },
    }),
  };
  const favoriteListReply = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (interaction: any) => Promise<void>) => {
        if (event === "collect") favoriteRunHandler = handler;
      },
    }),
  };
  const store = {
    async get(userId: string) { return userId === "author" ? [...saved] : []; },
    async toggle(userId: string, commandId: string) {
      if (userId !== "author") return { ok: false, saved: false };
      if (saved.has(commandId)) { saved.delete(commandId); return { ok: true, saved: false, removed: true }; }
      saved.add(commandId); return { ok: true, saved: true };
    },
  };
  await sendHelpPaginator(fixture.interaction, "fr", 1, store, async (source, command) => {
    runnerCalls.push({ source, command });
  });
  const initial = fixture.initialPayloads[0];
  assert.equal(initial.components.length, 1);
  assert.equal(initial.components.some((row: any) => row.toJSON().components.some((component: any) => component.options)), false);
  const actions = initial.components[0].toJSON().components;
  const favoriteToggle = actions.find((component: any) => component.custom_id === "help_favorite_manage");
  assert.equal(favoriteToggle.emoji.name, "⭐");
  assert.equal(favoriteToggle.label, undefined);
  assert.equal(actions.some((component: any) => component.custom_id === "help_favorites_list"), false);
  assert.equal(actions.some((component: any) => component.custom_id === "help_personas"), true);

  const replies: any[] = [];
  const button = (customId: string) => ({
    customId, user: { id: "author" }, isStringSelectMenu: () => false,
    reply: async (payload: any) => {
      replies.push(payload);
      if (customId === "help_favorite_manage") managerPayload = payload;
      if (customId === "help_favorites_list") favoriteListPayload = payload;
    },
    fetchReply: async () => customId === "help_favorites_list" ? favoriteListReply : managerReply,
  });
  const collect = fixture.handlers.get("collect")!;
  await collect(button("help_favorite_manage"));
  assert.equal(managerPayload.ephemeral, true);
  assert.match(managerPayload.content, /Sélectionne une commande/);
  const manageSelect = managerPayload.components[0].toJSON().components[0];
  assert.equal(manageSelect.options.some((option: any) => option.value === "bus"), true);
  assert.ok(managerHandler);
  const managerUpdates: any[] = [];
  await managerHandler!({
    customId: "help_favorite_manage_select", values: ["bus"], user: { id: "author" },
    isStringSelectMenu: () => true, update: async (payload: any) => { managerUpdates.push(payload); },
  });
  assert.match(managerUpdates.at(-1).content, /!bus.*ajouté/i);
  assert.equal(managerUpdates.at(-1).components.length, 2, "saved commands expose a launch control only inside the private panel");
  assert.equal(managerUpdates.at(-1).components[1].toJSON().components[0].custom_id, "help_favorites_list");

  const managerButton = {
    customId: "help_favorites_list", user: { id: "author" }, isStringSelectMenu: () => false,
    reply: async (payload: any) => { replies.push(payload); favoriteListPayload = payload; },
    fetchReply: async () => favoriteListReply,
  };
  await managerHandler!(managerButton);
  assert.match(favoriteListPayload.content, /!bus/);
  assert.equal(replies.at(-1).ephemeral, true);
  assert.equal(favoriteListPayload.components[0].toJSON().components[0].options[0].value, "bus");
  assert.ok(favoriteRunHandler);
  const runUpdates: any[] = [];
  await favoriteRunHandler!({
    customId: "help_favorite_run",
    values: ["bus"],
    user: { id: "author" },
    isStringSelectMenu: () => true,
    update: async (payload: any) => { runUpdates.push(payload); },
  });
  assert.match(runUpdates[0].content, /Lancement de `!bus`/);
  assert.equal(runnerCalls.length, 1);
  assert.equal(runnerCalls[0]?.source, fixture.interaction);
  assert.equal(runnerCalls[0]?.command, "!bus");
  const deniedReplies: any[] = [];
  await favoriteRunHandler!({
    customId: "help_favorite_run",
    values: ["bus"],
    user: { id: "other" },
    isStringSelectMenu: () => true,
    reply: async (payload: any) => { deniedReplies.push(payload); },
  });
  assert.equal(deniedReplies[0]?.ephemeral, true);
  assert.equal(runnerCalls.length, 1);
  saved.delete("bus");
  const staleUpdates: any[] = [];
  await favoriteRunHandler!({
    customId: "help_favorite_run",
    values: ["bus"],
    user: { id: "author" },
    isStringSelectMenu: () => true,
    update: async (payload: any) => { staleUpdates.push(payload); },
  });
  assert.match(staleUpdates[0].content, /n’est plus disponible/);
  assert.equal(runnerCalls.length, 1);
  saved.add("bus");
  await collect(button("help_favorite_manage"));
  const removeUpdates: any[] = [];
  await managerHandler!({
    customId: "help_favorite_manage_select", values: ["bus"], user: { id: "author" },
    isStringSelectMenu: () => true, update: async (payload: any) => { removeUpdates.push(payload); },
  });
  assert.match(removeUpdates.at(-1).content, /!bus.*retiré/i);
  assert.deepEqual([...saved], []);
});

test("Command details offer only their relevant favorites and use the server prefix", async () => {
  const handlers = new Map<string, (...args: any[]) => Promise<void>>();
  const replies: any[] = [];
  let managerHandler: ((interaction: any) => Promise<void>) | undefined;
  let managerPayload: any;
  const response = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (...args: any[]) => Promise<void>) => {
        if (event === "collect") handlers.set(event, handler);
      },
    }),
    edit: async () => undefined,
  };
  const message = {
    author: { id: "member" }, guildId: "fixture",
    reply: async (payload: any) => { replies.push(payload); return response; },
  } as unknown as Message;
  const store = {
    async get() { return []; },
    async toggle() { return { ok: true, saved: true }; },
  };
  await sendHelpTopic(message, "games", "fr", "??", store as any);
  assert.equal(replies[0].components.length, 1);
  const action = replies[0].components[0].toJSON().components[0];
  assert.equal(action.custom_id, "help_favorite_manage");
  assert.equal(action.emoji.name, "⭐");

  const managerReply = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (interaction: any) => Promise<void>) => {
        if (event === "collect") managerHandler = handler;
      },
    }),
  };
  await handlers.get("collect")!({
    customId: "help_favorite_manage", user: { id: "member" },
    reply: async (payload: any) => { managerPayload = payload; },
    fetchReply: async () => managerReply,
  });
  assert.equal(managerPayload.ephemeral, true);
  const selectOptions = managerPayload.components[0].toJSON().components[0].options;
  assert.ok(selectOptions.some((option: any) => option.label === "??pendu"));
  assert.ok(selectOptions.every((option: any) => option.value !== "bus"));
  assert.ok(managerHandler);
});

test("The message-command help opens the same Persona guide from its button", async () => {
  const handlers = new Map<string, (...args: any[]) => Promise<void>>();
  const payloads: any[] = [];
  const guideReply = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: (...args: any[]) => Promise<void>) => handlers.set(event, handler),
    }),
    edit: async () => undefined,
  };
  const message = {
    author: { id: "member" },
    guildId: "fixture",
    reply: async (payload: any) => { payloads.push(payload); return guideReply; },
  } as unknown as Message;

  await sendHelpPaginator(message, "fr");
  assert.equal(payloads[0].components[0].components.find((component: any) =>
    component.toJSON().custom_id === "help_personas").toJSON().emoji.name, "🤹‍♂️");
  let openedTitle = "";
  await handlers.get("collect")!({
    customId: "help_personas",
    user: { id: "member" },
    update: async (payload: any) => { openedTitle = payload.embeds[0].toJSON().title; },
  });
  assert.equal(openedTitle, "Créer ton persona");
});

test("Shared slash adapter keeps real guild/client/user and sends follow-ups instead of overwriting results", async () => {
  const fixture = fakeSlash();
  const message = createSlashMessageAdapter(fixture.interaction, null);
  assert.equal(message.guild, fixture.interaction.guild);
  assert.equal(message.client, fixture.interaction.client);
  assert.equal(message.author, fixture.interaction.user);
  assert.equal(message.author.displayAvatarURL(), "avatar");
  assert.equal(message.attachments.size, 0);
  await Promise.all([message.reply("first"), message.reply("second")]);
  assert.deepEqual(fixture.calls, ["edit", "followUp"]);
  const other = fakeSlash("new");
  await replyToSlash(other.interaction, "failure");
  assert.deepEqual(other.calls, ["reply", "fetch"]);
});

test("A failed help-button update is contained, recorded and offers reopening help instead of rejecting the event", async () => {
  const fixture = fakeSlash();
  await sendHelpPaginator(fixture.interaction, "fr");
  let alerted = false;
  await fixture.handlers.get("collect")!({
    customId: "help_next", user: { id: "author" },
    update: async () => { throw new Error("Deleted message fixture"); },
    reply: async () => { alerted = true; },
  });
  assert.equal(alerted, true);
});

test("Help failures are isolated and do not announce a fictitious fallback for all other commands", () => {
  assert.equal(moduleForMessageCommand("help"), "help");
  assert.equal(moduleForMessageCommand("aide"), "help");
  assert.equal(moduleForMessageCommand("radio"), "music");
  const failure = moduleFallbackMessage("help", "fr", "/help");
  assert.match(failure, /\/help/);
  assert.doesNotMatch(failure, /Autres commandes|mode dégradé est actif/);
});

test("Provider failures are actionable and localized for all supported bot languages", () => {
  const languages = ["en", "fr", "es", "de", "pt", "it", "ja", "nl", "ru", "pl", "tr"] as const;
  for (const language of languages) {
    const general = moduleFallbackMessage("other", language);
    const music = moduleFallbackMessage("music", language);
    const admin = moduleFallbackMessage("admin", language);
    if (language !== "en") {
      assert.notEqual(general, moduleFallbackMessage("other", "en"), language);
      assert.notEqual(music, moduleFallbackMessage("music", "en"), language);
      assert.notEqual(admin, moduleFallbackMessage("admin", "en"), language);
    }
    assert.ok(general.startsWith("⚠️"), language);
    assert.ok(music.startsWith("⚠️"), language);
    assert.ok(admin.startsWith("⚠️"), language);
  }
  assert.match(moduleFallbackMessage("music", "fr"), /lecture n’est pas confirmée/);
  assert.match(moduleFallbackMessage("music", "en"), /Playback is not confirmed/);
});

test("Persona help has short themed pages, real examples and the current command prefix", () => {
  for (const language of languages) {
    const all: string[] = [];
    for (let page = 0; page < PERSONA_HELP_PAGES; page++) {
      const json = validateEmbed(buildPersonaHelp(language, page, "??"), `${language}/persona/${page}`);
      const text = JSON.stringify(json);
      assert.equal(text.includes("`!persona"), false);
      assert.ok(json.fields?.length && json.fields.length <= 5);
      const pageTextLength = (json.title?.length ?? 0) + (json.description?.length ?? 0) +
        json.fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0);
      assert.ok(pageTextLength <= 1_800, `${language}/persona/${page} should stay concise`);
      assert.match(json.footer!.text, new RegExp(`${page + 1}/4`));
      all.push(text);
    }
    for (const action of ["create", "edit", "start", "stop", "list", "show", "avatar", "learn", "recall", "privacy", "profile", "delete"]) {
      assert.ok(all.join("\n").includes(`??persona ${action}`), `${language}/${action}`);
    }
    assert.ok(all.join("\n").includes("??persona Maxime"), `${language}/Maxime server access`);
    assert.ok(all.join("\n").includes("??persona Maxime off"), `${language}/Maxime server revocation`);
    assert.ok(all.join("\n").includes("??persona bully"), `${language}/bully`);
    assert.match(all.join("\n"), /quest reminders|rappels de quêtes/);
    assert.doesNotMatch(all.join("\n"), /retire la réaction|remove your reaction/i);
  }
  const frenchStart = JSON.stringify(buildPersonaHelp("fr", 0, "??").toJSON());
  assert.match(frenchStart, /personality|personnalité|description/i);
  assert.match(frenchStart, /\?\?persona edit/);
  assert.match(frenchStart, /bouton d’arrêt/i);
  const englishStart = JSON.stringify(buildPersonaHelp("en", 0, "??").toJSON());
  assert.match(englishStart, /\?\?persona edit/);
  assert.match(englishStart, /stop button/i);
  const personaCommands = readFileSync("src/discord/ai-personas.ts", "utf8");
  assert.match(personaCommands, /case "edit":\s*case "modifier":\s*await editPersona/);
});

test("Persona help stays in the requesting channel, supports every tab and never sends a DM", async () => {
  const handlers = new Map<string, (event?: any) => Promise<void>>();
  const replies: any[] = [], edits: any[] = [];
  let options: any;
  const response = {
    createMessageComponentCollector: (config: any) => {
      options = config;
      return { on: (event: string, handler: any) => handlers.set(event, handler) };
    },
    edit: async (payload: any) => { edits.push(payload); },
  };
  const message = {
    id: "help-message", guildId: "fixture", author: {
      id: "author", send: async () => { assert.fail("Public help must not send a DM"); },
    },
    reply: async (payload: any) => { replies.push(payload); return response; },
  } as unknown as Message;
  await sendPersonaHelp(message, "fr");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].components[0].components.length, 4);
  assert.deepEqual(replies[0].allowedMentions, { parse: [], repliedUser: false });
  assert.equal(options.filter({ customId: "other" }), false);
  const updates: any[] = [];
  for (let page = 0; page < PERSONA_HELP_PAGES; page++) {
    await handlers.get("collect")!({
      customId: `persona_help:help-message:${page}`, user: { id: "author" },
      update: async (payload: any) => { updates.push(payload); },
    });
    assert.match(updates.at(-1).embeds[0].toJSON().footer.text, new RegExp(`${page + 1}/4`));
  }
  let rejected = false;
  await handlers.get("collect")!({
    customId: "persona_help:help-message:0", user: { id: "other" },
    reply: async (payload: any) => { rejected = payload.ephemeral; },
  });
  assert.equal(rejected, true);
  assert.equal(updates.length, 4);
  await handlers.get("end")!();
  assert.equal(edits[0].components[0].components.every((button: any) => button.toJSON().disabled), true);
  const source = readFileSync("src/discord/ai-personas.ts", "utf8");
  assert.match(source, /if \(!action \|\| action === "help" \|\| action === "aide"\) \{\s*await sendPersonaHelp\(message, language\);/);
});

test("!surprise picks a discoverable command, never admin/meta, and is suggestible", () => {
  assert.ok(COMMANDS.some((entry) => entry.cmd === "surprise"));
  assert.equal(findClosestCommand("surpris")?.cmd, "surprise");
  for (const value of [0, 0.25, 0.5, 0.75, 0.999999]) {
    const entry = randomDiscoverableCommand(() => value);
    assert.ok(!["admin", "unblock", "help", "surprise", "prefix"].includes(entry.cmd), entry.cmd);
  }
  const help = JSON.stringify(buildHelpEmbed("fr", 1).toJSON());
  assert.match(help, /surprise/);
});

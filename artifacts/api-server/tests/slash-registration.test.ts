import assert from "node:assert/strict";
import test from "node:test";
import {
  ApplicationCommandType,
  type RESTPostAPIApplicationCommandsJSONBody,
} from "discord.js";
import { mergePrimaryEntryPointCommand, SLASH_COMMANDS } from "../src/discord/slash.js";
import { PROFILE_COSMETIC_CATALOG } from "../src/discord/profile-cosmetics-catalog.js";

const localCommands: RESTPostAPIApplicationCommandsJSONBody[] = [
  {
    name: "help",
    description: "Show help",
    type: ApplicationCommandType.ChatInput,
  },
];

test("profile command offers purchasable items while keeping the challenge boost unequippable", () => {
  const profile = SLASH_COMMANDS.find(command => command.name === "profile");
  assert.ok(profile);
  assert.deepEqual(profile.options?.map(option => option.name), ["shop", "inventory", "buy", "equip", "unequip"]);
  const buy = profile.options?.find(option => option.name === "buy");
  const equip = profile.options?.find(option => option.name === "equip");
  assert.equal(buy?.options?.[0]?.choices?.length, 25);
  assert.deepEqual(buy?.options?.[0]?.choices?.map(choice => choice.value), PROFILE_COSMETIC_CATALOG.map(item => item.id));
  assert.match(buy?.options?.[0]?.choices?.find(choice => choice.value === "theme-classic")?.name ?? "", /Free/);
  assert.match(
    buy?.options?.[0]?.choices?.find(choice => choice.value === "theme-classic")?.name_localizations?.fr ?? "",
    /Gratuit/,
  );
  assert.deepEqual(
    equip?.options?.[0]?.choices?.map(choice => choice.value),
    PROFILE_COSMETIC_CATALOG.filter(item => item.kind !== "challenge-boost").map(item => item.id),
  );
});

test("quest command exposes AI add/edit/improve flows with optional clarification details", () => {
  const quest = SLASH_COMMANDS.find(command => command.name === "quest");
  assert.ok(quest);
  const options = quest.options ?? [];
  assert.deepEqual(options.map(option => option.name), ["action", "goal", "request", "details"]);
  const actions = options[0]?.choices?.map(choice => choice.value);
  assert.ok(actions?.includes("add"));
  assert.ok(actions?.includes("edit"));
  assert.ok(actions?.includes("improve"));
  assert.ok(actions?.includes("negotiate"));
  assert.equal(options[1]?.required, false);
  assert.equal(options[2]?.required, false);
  assert.equal(options[3]?.required, false);
  assert.match(options[3]?.description ?? "", /asks a question/i);
  assert.match(options[3]?.description_localizations?.fr ?? "", /précision/i);
});

test("crypto command offers private simulation and a read-only Binance balance", () => {
  const crypto = SLASH_COMMANDS.find(command => command.name === "crypto");
  assert.ok(crypto);
  assert.deepEqual(crypto.options?.map(option => option.name), ["demarrer", "solde", "reinitialiser", "strategie", "pilote", "reel"]);
  const start = crypto.options?.find(option => option.name === "demarrer");
  assert.deepEqual(start?.options?.[0]?.choices?.map(choice => choice.value), ["btc", "eth", "sol"]);
  const strategy = crypto.options?.find(option => option.name === "strategie");
  assert.deepEqual(strategy?.options?.[0]?.choices?.map(choice => choice.value), ["btc", "eth", "sol"]);
  assert.equal(strategy?.options?.[1]?.name, "frais_pct");
  assert.equal(strategy?.options?.[2]?.name, "glissement_pct");
  const autopilot = crypto.options?.find(option => option.name === "pilote");
  assert.deepEqual(autopilot?.options?.map(option => option.name), ["demarrer", "solde", "arreter"]);
  const live = crypto.options?.find(option => option.name === "reel");
  assert.deepEqual(live?.options?.map(option => option.name), ["solde"]);
});

test("casino and Shell Game publish the bounded coin economy options", () => {
  const casino = SLASH_COMMANDS.find(command => command.name === "casino");
  assert.ok(casino);
  assert.deepEqual(casino.options?.map(option => option.name), [
    "solde", "quotidien", "defis", "reclamer", "tip", "classement", "roulette", "blackjack", "boutique", "surnom",
  ]);
  const claim = casino.options?.find(option => option.name === "reclamer");
  assert.deepEqual(claim?.options?.map(option => option.name), ["periode", "bonus"]);
  assert.deepEqual(claim?.options?.[0]?.choices?.map(choice => choice.value), [
    "daily", "weekly",
  ]);
  assert.equal(claim?.options?.[1]?.type, 5);
  const tip = casino.options?.find(option => option.name === "tip");
  assert.deepEqual(tip?.options?.map(option => option.name), ["montant"]);
  assert.equal(tip?.options?.[0]?.max_value, 5000);
  const shop = casino.options?.find(option => option.name === "boutique");
  assert.deepEqual(shop?.options?.map(option => option.name), ["liste", "acheter", "ajouter", "retirer"]);
  const addShopRole = shop?.options?.find(option => option.name === "ajouter");
  assert.equal(addShopRole?.options?.find(option => option.name === "prix")?.max_value, 100000);
  const removeShopRole = shop?.options?.find(option => option.name === "retirer");
  assert.deepEqual(removeShopRole?.options?.map(option => option.name), ["role", "role_id"]);
  const nicknameShop = casino.options?.find(option => option.name === "surnom");
  assert.deepEqual(nicknameShop?.options?.map(option => option.name), ["activer", "desactiver", "acheter"]);
  const nicknameBuy = nicknameShop?.options?.find(option => option.name === "acheter");
  assert.equal(nicknameBuy?.options?.[0]?.name, "surnom");
  assert.equal(nicknameBuy?.options?.[0]?.max_length, 32);
  const roulette = casino.options?.find(option => option.name === "roulette");
  assert.deepEqual(roulette?.options?.map(option => option.name), ["mise", "pari", "numero"]);
  assert.equal(roulette?.options?.[0]?.min_value, 1);
  assert.equal(roulette?.options?.[0]?.max_value, 5000);
  assert.deepEqual(roulette?.options?.[1]?.choices?.map(choice => choice.value), [
    "red", "black", "odd", "even", "number",
  ]);

  const blackjack = casino.options?.find(option => option.name === "blackjack");
  assert.equal(blackjack?.options?.[0]?.name, "mise");
  assert.equal(blackjack?.options?.[0]?.max_value, 5000);
  const shellgame = SLASH_COMMANDS.find(command => command.name === "shellgame");
  const wager = shellgame?.options?.find(option => option.name === "mise");
  assert.equal(wager?.min_value, 0);
  assert.equal(wager?.max_value, 5000);
  // Every casino/Shell Game description and choice is localized for French clients,
  // while the default description stays English for everyone else.
  const walk = (node: { description?: string; description_localizations?: Record<string, string>; options?: readonly unknown[]; choices?: readonly { name_localizations?: Record<string, string> }[] }): void => {
    assert.ok(node.description_localizations?.fr, `missing fr localization for: ${node.description}`);
    for (const choice of node.choices ?? []) assert.ok(choice.name_localizations?.fr);
    for (const option of node.options ?? []) walk(option as typeof node);
  };
  walk(casino); walk(shellgame!);
});

test("bulk overwrite preserves the existing Activity Entry Point", () => {
  const result = mergePrimaryEntryPointCommand(localCommands, [
    {
      id: "entry-point-id",
      application_id: "application-id",
      version: "command-version",
      name: "launch",
      type: ApplicationCommandType.PrimaryEntryPoint,
      description: "",
      handler: 1,
      integration_types: [0, 1],
      contexts: [0, 1, 2],
    },
    {
      id: "old-help-id",
      name: "old-help",
      type: ApplicationCommandType.ChatInput,
    },
  ]);

  assert.equal(result.length, 2);
  assert.deepEqual(result[0], localCommands[0]);
  assert.deepEqual(result[1], {
    name: "launch",
    type: ApplicationCommandType.PrimaryEntryPoint,
    description: "",
    handler: 1,
    integration_types: [0, 1],
    contexts: [0, 1, 2],
  });
});

test("bulk overwrite stays unchanged when no Activity Entry Point exists", () => {
  assert.deepEqual(
    mergePrimaryEntryPointCommand(localCommands, [
      { name: "old-help", type: ApplicationCommandType.ChatInput },
    ]),
    localCommands,
  );
});

test("an invalid remote Entry Point fails closed instead of deleting it", () => {
  assert.throws(
    () => mergePrimaryEntryPointCommand(localCommands, [
      { type: ApplicationCommandType.PrimaryEntryPoint },
    ]),
    /invalid Activity Entry Point/i,
  );
});

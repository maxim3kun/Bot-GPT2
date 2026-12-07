import assert from "node:assert/strict";
import test from "node:test";
import { runCustomCommandAction } from "../src/discord/custom-command-actions.js";
import { fixture } from "./fixtures/custom-command-actions.js";

function makePermissions(values: string[]) {
  const allowed = new Set(values);
  return {
    has(permission: string | string[]) {
      return Array.isArray(permission) ? permission.every(value => allowed.has(value)) : allowed.has(permission);
    },
  };
}

function makeMessage(options: { admin?: boolean; userCanSend?: boolean; botCanSend?: boolean } = {}) {
  const sent: Array<{ content: string; allowedMentions: { parse: [] } }> = [];
  const replies: string[] = [];
  const previews: any[] = [];
  const collectors: Array<{
    on: (event: string, handler: (...args: any[]) => unknown) => unknown;
    once: (event: string, handler: (...args: any[]) => unknown) => unknown;
    stop: (reason: string) => void;
    emitCollect: (interaction: any) => Promise<void>;
    handlers: Map<string, (...args: any[]) => unknown>;
  }> = [];
  let userCanSend = options.userCanSend ?? true;
  let botCanSend = options.botCanSend ?? true;
  const sendPermissions = () => makePermissions([
    "viewChannel",
    ...(userCanSend ? ["sendMessages"] : []),
    ...(botCanSend ? ["sendMessages"] : []),
  ]);
  const channel = {
    id: "channel",
    isThread: () => false,
    permissionsFor: (member: { id: string }) => member.id === "bot" ? makePermissions([
      "viewChannel", ...(botCanSend ? ["sendMessages"] : []),
    ]) : makePermissions(["viewChannel", ...(userCanSend ? ["sendMessages"] : [])]),
    send: async (payload: { content: string; allowedMentions: { parse: [] } }) => {
      sent.push(payload);
      return { id: "posted" };
    },
  };
  const guild = {
    id: "guild",
    members: {
      fetch: async ({ user }: { user: string }) => ({
        id: user,
        permissions: makePermissions(options.admin ? ["manageGuild"] : options.admin === false ? [] : ["manageGuild"]),
      }),
      fetchMe: async () => ({ id: "bot" }),
    },
    channels: { fetch: async () => channel },
  };
  const message = {
    id: "request",
    author: { id: "member" },
    guildId: "guild",
    channelId: "channel",
    guild,
    reply: async (payload: any) => {
      if (typeof payload === "string") replies.push(payload);
      else if (payload?.content) replies.push(payload.content);
      const handlers = new Map<string, (...args: any[]) => unknown>();
      const collector = {
        handlers,
        on(event: string, handler: (...args: any[]) => unknown) { handlers.set(event, handler); return this; },
        once(event: string, handler: (...args: any[]) => unknown) { handlers.set(event, handler); return this; },
        stop(reason: string) { handlers.get("end")?.([], reason); },
        async emitCollect(interaction: any) { await handlers.get("collect")?.(interaction); },
      };
      const preview = {
        ...payload,
        createMessageComponentCollector: () => { collectors.push(collector); return collector; },
        edit: async (next: any) => { Object.assign(preview, next); return preview; },
      };
      previews.push(preview);
      return preview;
    },
  };
  return {
    message: message as any,
    sent,
    replies,
    collectors,
    previews,
    revokeUserSend() { userCanSend = false; },
    revokeBotSend() { botCanSend = false; },
  };
}

function confirmInteraction(customId: string, userId = "member") {
  const interaction = {
    customId,
    user: { id: userId },
    guildId: "guild",
    channelId: "channel",
    replies: [] as string[],
    deferred: false,
    reply: async (payload: { content: string }) => { interaction.replies.push(payload.content); },
    deferUpdate: async () => { interaction.deferred = true; },
    update: async () => { interaction.deferred = true; },
  };
  return interaction;
}

test("game actions dispatch only a typed action through the existing permission-aware executor", async () => {
  fixture.reset();
  const { message } = makeMessage();
  await runCustomCommandAction(
    message,
    { kind: "game", game: "minesweeper", difficulty: "easy" },
    null,
    "fr",
    async () => true,
  );
  assert.deepEqual(fixture.dispatches, [{
    action: { name: "start_minesweeper", difficulty: "easy" },
    language: "fr",
  }]);
});

test("announcements are restricted to the current server channel and require a separate confirmation", async () => {
  const context = makeMessage();
  await runCustomCommandAction(
    context.message,
    { kind: "announcement", content: "Réunion à 18 h @everyone" },
    null,
    "fr",
    async () => true,
  );
  assert.equal(context.sent.length, 0);
  assert.equal(context.collectors.length, 1);
  const preview = context.previews[0]!;
  assert.match(preview.content, /Aperçu de l’annonce/u);
  const confirmId = preview.components[0].components[0].customId as string;
  const collector = context.collectors[0]!;
  const unauthorized = confirmInteraction(confirmId, "another-member");
  await collector.emitCollect(unauthorized);
  assert.equal(context.sent.length, 0);
  assert.match(unauthorized.replies.join("\n"), /appartient à la personne/u);
  await collector.emitCollect(confirmInteraction(confirmId));
  assert.equal(context.sent.length, 1);
  assert.equal(context.sent[0]?.content, "Réunion à 18 h @everyone");
  assert.deepEqual(context.sent[0]?.allowedMentions, { parse: [] });
  assert.match(preview.content, /a été publiée/u);
  assert.deepEqual(preview.components, []);
});

test("confirmation rechecks permissions and never sends after access is revoked", async () => {
  const context = makeMessage();
  await runCustomCommandAction(
    context.message,
    { kind: "announcement", content: "Information confirmée" },
    null,
    "fr",
    async () => true,
  );
  context.revokeUserSend();
  const collector = context.collectors[0]!;
  const preview = context.previews[0]!;
  const confirmId = preview.components[0].components[0].customId as string;
  await collector.emitCollect(confirmInteraction(confirmId));
  assert.equal(context.sent.length, 0);
  assert.match(preview.content, /accès à ce salon/u);
});

test("non-admins cannot create a public announcement", async () => {
  const context = makeMessage({ admin: false });
  await runCustomCommandAction(
    context.message,
    { kind: "announcement", content: "Nope" },
    null,
    "fr",
    async () => true,
  );
  assert.equal(context.collectors.length, 0);
  assert.equal(context.sent.length, 0);
  assert.match(context.replies.join("\n"), /administrateurs/u);
});

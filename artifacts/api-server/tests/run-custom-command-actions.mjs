import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.stringify(path.join(here, "fixtures/custom-command-actions.ts"));
const imports = `import { fixture } from ${fixture};`;
const stubs = {
  "discord.js": `
    export const ButtonStyle = { Danger: "danger", Secondary: "secondary" };
    export const PermissionFlagsBits = {
      ManageGuild: "manageGuild", ViewChannel: "viewChannel",
      SendMessages: "sendMessages", SendMessagesInThreads: "sendMessagesInThreads",
    };
    export class ButtonBuilder {
      setCustomId(value) { this.customId = value; return this; }
      setLabel(value) { this.label = value; return this; }
      setStyle(value) { this.style = value; return this; }
    }
    export class ActionRowBuilder {
      addComponents(...components) { this.components = components.flat(); return this; }
    }`,
  "ai-command-dispatch.js": `
    export const dispatchAiCommand = async (_message, action, language, _openai) => {
      fixture.dispatches.push({ action, language });
    };`,
};

const outfile = path.join(here, "../node_modules/.cache/custom-command-actions.test.mjs");
await build({
  entryPoints: [path.join(here, "custom-command-actions.test.ts")],
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  outfile,
  plugins: [{
    name: "offline-custom-command-actions",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const key = ["discord.js"].includes(args.path) ? args.path : path.basename(args.path);
        if (Object.hasOwn(stubs, key)) return { path: key, namespace: "offline" };
      });
      build.onLoad({ filter: /.*/, namespace: "offline" }, (args) => ({
        contents: imports + stubs[args.path],
        loader: "js",
        resolveDir: here,
      }));
    },
  }],
});
const result = spawnSync(process.execPath, ["--test", outfile], { stdio: "inherit" });
process.exitCode = result.status ?? 1;

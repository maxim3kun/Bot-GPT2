import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.stringify(path.join(here, "fixtures/language-settings.ts"));
const stubs = {
  "db.js": `
    export const isDbReady = () => fixture.mongoReady;
    export const getAllUserLangPreferences = async () => fixture.mongoReadFails
      ? null : [...fixture.preferences].map(([userId, lang]) => ({ userId, lang }));
    export const saveUserLangPreference = async (userId, lang) => {
      if (fixture.mongoWriteFails) return false;
      if (lang === null) fixture.preferences.delete(userId);
      else fixture.preferences.set(userId, lang);
      return true;
    };`,
  "logger.js": `export const logger = { info() {}, warn() {}, error() {} };`,
  "lang-store.js": `
    export const getLang = guildId => fixture.guildLanguages.get(guildId) ?? "en";
    export const setLang = async (guildId, lang) => {
      if (fixture.guildWriteFails) return false;
      fixture.guildLanguages.set(guildId, lang);
      return true;
    };`,
  "discord.js": `export const PermissionFlagsBits = { Administrator: 1n, ManageGuild: 2n };`,
};
const output = await mkdtemp(path.join(tmpdir(), "language-settings-"));
try {
  const outfile = path.join(output, "language-settings.test.mjs");
  await build({
    entryPoints: [path.join(here, "language-settings.test.ts")],
    outfile,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    plugins: [{
      name: "language-settings-dependencies",
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          const key = args.path === "discord.js" ? args.path : path.basename(args.path);
          if (Object.hasOwn(stubs, key)) return { path: key, namespace: "language-test" };
        });
        build.onLoad({ filter: /.*/, namespace: "language-test" }, (args) => ({
          contents: `import { fixture } from ${fixture};\n${stubs[args.path]}`,
          loader: "js",
          resolveDir: here,
        }));
      },
    }],
  });
  const dataDir = path.join(output, "data");
  const result = spawnSync(process.execPath, ["--test", outfile], {
    cwd: output,
    stdio: "inherit",
  });
  await rm(dataDir, { recursive: true, force: true });
  process.exitCode = result.status ?? 1;
} finally {
  await rm(output, { recursive: true, force: true });
}

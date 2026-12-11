import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { cp, mkdir, rm, access, readdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";

// Plugins (e.g. 'esbuild-plugin-pino') may use `require` to resolve dependencies
globalThis.require = createRequire(import.meta.url);

const artifactDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceDir = path.resolve(artifactDir, "../..");

async function buildActivityAssets() {
  const activityDir = path.resolve(workspaceDir, "artifacts/maximegpt-activity-demo");
  const sourceDir = path.resolve(activityDir, "dist/public");
  const destinationDir = path.resolve(artifactDir, "public/activity");
  await new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["--filter", "@workspace/maximegpt-activity-demo", "run", "build"], {
      cwd: workspaceDir,
      env: { ...process.env, BASE_PATH: "/activity/", PORT: "19883" },
      stdio: "inherit",
    });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Activity build exited ${code}`))));
  });
  // The VRM avatar lives as a static file in public/activity/assets and is
  // not part of the Vite build output: preserve it across the wipe below,
  // otherwise every Railway deploy deletes it and /activity/assets/avatar.vrm
  // answers 404 (2D fallback instead of the 3D avatar).
  const preserved = new Map();
  try {
    const assetsDir = path.join(destinationDir, "assets");
    for (const name of await readdir(assetsDir)) {
      if (name.endsWith(".vrm")) {
        preserved.set(name, await readFile(path.join(assetsDir, name)));
      }
    }
  } catch {
    // No previous build output: nothing to preserve.
  }
  await rm(destinationDir, { recursive: true, force: true });
  await mkdir(path.dirname(destinationDir), { recursive: true });
  await cp(sourceDir, destinationDir, { recursive: true });
  for (const [name, content] of preserved) {
    const target = path.join(destinationDir, "assets", name);
    try {
      await access(target);
    } catch {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }
}

/** Regenerate DJ assets only when the generator script is newer than the output */
async function ensureDjAssets() {
  const outFile = path.resolve(artifactDir, "public/dj/playing1.gif");
  const genScript = path.resolve(artifactDir, "scripts/generate-dj-assets.mjs");
  try {
    await access(outFile);
    // Assets already exist — skip re-generation (fast build)
    return;
  } catch {
    // File missing — generate
  }
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [genScript], {
      cwd: artifactDir,
      stdio: "inherit",
    });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Asset gen exited ${code}`))));
  });
}

/** Regenerate Shell Game assets only when they don't yet exist */
async function ensureShellGameAssets() {
  const outFile = path.resolve(artifactDir, "public/shellgame/easy/animation001/animation.gif");
  const genScript = path.resolve(artifactDir, "scripts/generate-shellgame-assets.mjs");
  try {
    await access(outFile);
    // Assets already exist — skip re-generation
    return;
  } catch {
    // File missing — generate
  }
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [genScript], {
      cwd: artifactDir,
      stdio: "inherit",
    });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Shell game asset gen exited ${code}`))));
  });
}

async function buildAll() {
  const distDir = path.resolve(artifactDir, "dist");
  await rm(distDir, { recursive: true, force: true });

  await buildActivityAssets();
  await ensureDjAssets();
  await ensureShellGameAssets();

  await esbuild({
    entryPoints: [path.resolve(artifactDir, "src/index.ts")],
    platform: "node",
    bundle: true,
    format: "esm",
    outdir: distDir,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
    // Some packages may not be bundleable, so we externalize them, we can add more here as needed.
    // Some of the packages below may not be imported or installed, but we're adding them in case they are in the future.
    // Examples of unbundleable packages:
    // - uses native modules and loads them dynamically (e.g. sharp)
    // - use path traversal to read files (e.g. @google-cloud/secret-manager loads sibling .proto files)
    external: [
      "geo-tz",
      "*.node",
      "sharp",
      "better-sqlite3",
      "sqlite3",
      "canvas",
      "bcrypt",
      "argon2",
      "fsevents",
      "re2",
      "farmhash",
      "xxhash-addon",
      "bufferutil",
      "utf-8-validate",
      "ssh2",
      "cpu-features",
      "dtrace-provider",
      "isolated-vm",
      "lightningcss",
      "pg-native",
      "oracledb",
      "mongodb-client-encryption",
      "nodemailer",
      "handlebars",
      "knex",
      "typeorm",
      "protobufjs",
      "gtfs-realtime-bindings",
      "onnxruntime-node",
      "@tensorflow/*",
      "@prisma/client",
      "@mikro-orm/*",
      "@grpc/*",
      "@swc/*",
      "@aws-sdk/*",
      "@azure/*",
      "@opentelemetry/*",
      "@google-cloud/*",
      "@google/*",
      "googleapis",
      "firebase-admin",
      "@parcel/watcher",
      "@sentry/profiling-node",
      "@tree-sitter/*",
      "aws-sdk",
      "classic-level",
      "dd-trace",
      "ffi-napi",
      "grpc",
      "hiredis",
      "kerberos",
      "leveldown",
      "miniflare",
      "mysql2",
      "newrelic",
      "odbc",
      "piscina",
      "realm",
      "ref-napi",
      "rocksdb",
      "sass-embedded",
      "sequelize",
      "serialport",
      "snappy",
      "tinypool",
      "usb",
      "workerd",
      "wrangler",
      "zeromq",
      "zeromq-prebuilt",
      "playwright",
      "puppeteer",
      "puppeteer-core",
      "jsdom",
      "electron",
      "@discordjs/opus",
      "@snazzah/davey",
      "@snazzah/davey-linux-x64-gnu",
      "ffmpeg-static",
      "opusscript",
      "prism-media",
      "@discordjs/voice",
      "play-dl",
      "m3u8stream",
      "miniget",
      "mongodb",
      "tesseract.js",
    ],
    sourcemap: "linked",
    plugins: [
      // pino relies on workers to handle logging, instead of externalizing it we use a plugin to handle it
      esbuildPluginPino({ transports: ["pino-pretty"] })
    ],
    // Make sure packages that are cjs only (e.g. express) but are bundled continue to work in our esm output file
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
    `,
    },
  });
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});

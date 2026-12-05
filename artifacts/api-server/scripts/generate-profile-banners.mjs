/**
 * Generate lightweight looping GIF banners for the player profile shop.
 * Run with: node scripts/generate-profile-banners.mjs
 */
import sharp from "sharp";
import GIFEncoder from "gif-encoder-2";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/profile-cosmetics");
const WIDTH = 560;
const HEIGHT = 148;
const FRAMES = 16;
const DELAY_MS = 95;

const THEMES = [
  { file: "nebula.gif", colors: ["#080b21", "#372269", "#55d9f3", "#bd7bff"] },
  { file: "aurora.gif", colors: ["#06151d", "#075d5b", "#62f0c1", "#8aafff"] },
  { file: "solar.gif", colors: ["#1d071a", "#81294c", "#ffc76a", "#ff76b7"] },
];

const stars = Array.from({ length: 38 }, (_, index) => ({
  x: (index * 137 + 41) % WIDTH,
  y: (index * 73 + 23) % HEIGHT,
  radius: 0.7 + ((index * 17) % 12) / 10,
  phase: (index * 7) % FRAMES,
}));

function svgFrame(theme, frame) {
  const [dark, colorA, colorB, colorC] = theme.colors;
  const phase = (frame / FRAMES) * Math.PI * 2;
  const drift = Math.sin(phase) * 55;
  const driftY = Math.cos(phase) * 22;
  const sparkles = stars.map(star => {
    const alpha = 0.18 + ((Math.sin((frame + star.phase) * Math.PI / 12) + 1) * 0.4);
    return `<circle cx="${star.x}" cy="${star.y}" r="${star.radius}" fill="#fff" opacity="${alpha.toFixed(2)}"/>`;
  }).join("");
  const centerX = WIDTH / 2;
  const centerY = HEIGHT / 2;
  const orbit = `
    <path d="M -60 ${HEIGHT * 0.76 + driftY} C ${WIDTH * 0.18} ${HEIGHT * 0.12 - driftY}, ${centerX} ${HEIGHT * 1.18 + driftY}, ${WIDTH + 60} ${HEIGHT * 0.2 - driftY}"
      fill="none" stroke="url(#line)" stroke-width="2" opacity=".42"/>
    <path d="M -45 ${HEIGHT * 0.94 - driftY} C ${WIDTH * 0.22} ${HEIGHT * 0.34 + driftY}, ${WIDTH * 0.63} ${HEIGHT * 1.12 - driftY}, ${WIDTH + 45} ${HEIGHT * 0.5 + driftY}"
      fill="none" stroke="url(#line)" stroke-width="1" opacity=".23"/>
    <ellipse cx="${centerX + drift}" cy="${centerY + driftY}" rx="${WIDTH * 0.27}" ry="${HEIGHT * 0.38}"
      fill="none" stroke="${colorC}" stroke-width="1" opacity=".22"
      transform="rotate(${frame * 1.2} ${centerX + drift} ${centerY + driftY})"/>`;

  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${dark}"/><stop offset=".55" stop-color="${colorA}"/><stop offset="1" stop-color="${dark}"/>
      </linearGradient>
      <radialGradient id="glowA">
        <stop offset="0" stop-color="${colorB}" stop-opacity=".78"/><stop offset="1" stop-color="${colorB}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="glowB">
        <stop offset="0" stop-color="${colorC}" stop-opacity=".52"/><stop offset="1" stop-color="${colorC}" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="line" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${colorC}" stop-opacity="0"/><stop offset=".52" stop-color="${colorB}"/><stop offset="1" stop-color="${colorC}" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="edge" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${colorC}" stop-opacity="0"/><stop offset=".5" stop-color="${colorC}" stop-opacity=".6"/><stop offset="1" stop-color="${colorC}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
    <ellipse cx="${WIDTH * 0.25 + drift}" cy="${centerY + driftY}" rx="${WIDTH * 0.4}" ry="${HEIGHT * 0.8}" fill="url(#glowA)"/>
    <ellipse cx="${WIDTH * 0.78 - drift}" cy="${centerY - driftY}" rx="${WIDTH * 0.38}" ry="${HEIGHT * 0.78}" fill="url(#glowB)"/>
    ${orbit}
    <path d="M0 8H${WIDTH} M0 ${HEIGHT - 8}H${WIDTH}" stroke="url(#edge)" stroke-width="1"/>
    ${sparkles}
    <rect x="1" y="1" width="${WIDTH - 2}" height="${HEIGHT - 2}" rx="22" fill="none" stroke="#fff" stroke-opacity=".12"/>
  </svg>`);
}

async function encode(theme) {
  const encoder = new GIFEncoder(WIDTH, HEIGHT, "neuquant", true);
  encoder.setRepeat(0);
  encoder.setQuality(20);
  encoder.start();
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const { data } = await sharp(svgFrame(theme, frame))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    encoder.setDelay(DELAY_MS);
    encoder.addFrame(data);
  }
  encoder.finish();
  return Buffer.from(encoder.out.getData());
}

await mkdir(DIR, { recursive: true });
for (const theme of THEMES) {
  const gif = await encode(theme);
  await writeFile(path.join(DIR, theme.file), gif);
  console.log(`${theme.file}: ${gif.length.toLocaleString()} bytes`);
}

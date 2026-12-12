import {
  BoxGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  MeshBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  PointLight,
  RepeatWrapping,
  SRGBColorSpace,
  SphereGeometry,
  TorusGeometry,
  Sprite,
  SpriteMaterial,
  Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { fallbackWeather, type LiveWeather } from './live-weather.ts';

export interface LiveBedroomScene {
  group: Group;
  keyboardKeys: Mesh[];
  plantLeaves: Mesh[];
  sleepCover: Mesh;
  updateMonitor: (elapsedSeconds: number, mode: boolean | 'stream' | 'game' | 'off') => void;
  updateLife: (elapsedSeconds: number, activity: string | undefined) => void;
  setWeather: (weather: LiveWeather) => void;
  avatarShadow: Mesh;
  dispose: () => void;
}

export const LIVE_BEDROOM_DESK_X_RATIO = 1.38;
export const LIVE_BEDROOM_WINDOW_DISTANCE_RATIO = 0.82;
export const LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO = 0.24;
export const LIVE_BEDROOM_DESK_STAND_Z_RATIO = -0.12;
// Gaming chair in front of the desk, centred on the monitor half
// (x 1.54, just right of the desk centre 1.38) and pulled out toward
// the room. Maxime stands at the keyboard spot (x 1.14) on the left
// half, clear of the chair's armrest (left edge ~x 1.32).
export const LIVE_BEDROOM_CHAIR_X_RATIO = 1.54;
export const LIVE_BEDROOM_CHAIR_Z_RATIO = -0.18;
export const LIVE_BEDROOM_FLOOR_TOP_RATIO = -0.01;
export const LIVE_BEDROOM_WINDOW_WALL_Z_RATIO = -0.92;
export const LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO = LIVE_BEDROOM_WINDOW_WALL_Z_RATIO + 0.12;
export const LIVE_BEDROOM_WINDOW_BODY_CLEARANCE_RATIO = 0.2;
export const LIVE_BEDROOM_WINDOW_STANDOFF_RATIO = 0.35;
export const LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO =
  LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO + LIVE_BEDROOM_WINDOW_STANDOFF_RATIO;
export const LIVE_BEDROOM_CHAIR_SEAT_HEIGHT_RATIO = 0.27;
export const LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO = 0.012;
// Room layout (avatar-height units, back wall z=-0.92): bed against the
// solid left stretch of back wall (x -2.13..-0.88, back edge z=-0.86),
// nightstand in the gap (x -0.73..-0.39), window clear in the middle
// (x 0.16..0.96), desk right (x 0.99..1.77), bookcase far right
// (x 1.89..2.71). No spans overlap; the front lane (z>=-0.1) and the
// bed approach (-1.05, 0.02) stay open for circulation.
export const LIVE_BEDROOM_WINDOW_X_RATIO = 0.56;
export const LIVE_BEDROOM_BED_X_RATIO = -1.5;
export const LIVE_BEDROOM_BED_Z_RATIO = -0.55;
export const LIVE_BEDROOM_BOOKCASE_X_RATIO = 2.3;
// Mattress top 0.26h: a real seat height, so sitting on the edge puts
// his feet near the floor. Lying root plane sits a body half-thickness
// above the duvet so the whole body rests ON the bed, visible.
export const LIVE_BEDROOM_BED_SURFACE_Y_RATIO = 0.26;
export const LIVE_BEDROOM_BED_SLEEP_Y_RATIO = 0.37;
export const LIVE_BEDROOM_BED_LENGTH_RATIO = 1.25;
export const LIVE_BEDROOM_BED_WIDTH_RATIO = 0.62;
export const LIVE_BEDROOM_BED_SLEEP_ROOT_X_RATIO = LIVE_BEDROOM_BED_X_RATIO + 0.5;
export const LIVE_BEDROOM_BED_APPROACH_X_RATIO = -1.05;
export const LIVE_BEDROOM_BED_APPROACH_Z_RATIO = 0.02;
// Where he stands when he comes to say hi to the viewers: centre-frame,
// well in front of the rug, clear of every furniture footprint. Mirrors
// the server companion "camera" spot.
export const LIVE_BEDROOM_CAMERA_SPOT = { x: 0.35, z: 0.78 } as const;

export type LiveSeason = 'christmas' | 'halloween' | 'valentine' | 'spring' | 'summer' | 'autumn' | 'none';

/** Seasonal decorations follow the Europe/Paris date automatically. */
export function seasonForDate(now = new Date()): LiveSeason {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', month: 'numeric', day: 'numeric',
  }).formatToParts(now);
  const month = Number(parts.find((part) => part.type === 'month')?.value ?? 1);
  const day = Number(parts.find((part) => part.type === 'day')?.value ?? 1);
  if (month === 12 || (month === 1 && day <= 6)) return 'christmas';
  if (month === 10 && day >= 15) return 'halloween';
  if (month === 2 && day >= 7 && day <= 14) return 'valentine';
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'none';
}

export function createLiveBedroomScene(avatarHeight: number, windowX: number): LiveBedroomScene {
  const h = Math.max(avatarHeight, 0.1);
  const group = new Group();
  const keyboardKeys: Mesh[] = [];
  const plantLeaves: Mesh[] = [];
  const materials = new Set<MeshStandardMaterial | MeshBasicMaterial>();
  const textures = new Set<Texture>();
  const materialCache = new Map<string, MeshStandardMaterial>();
  const createTexture = (
    draw: (context: CanvasRenderingContext2D, size: number) => void,
    repeat: [number, number],
  ) => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext('2d');
    if (context) draw(context, canvas.width);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
    texture.repeat.set(...repeat);
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    textures.add(texture);
    return texture;
  };
  const woodTexture = createTexture((context, size) => {
    const base = context.createLinearGradient(0, 0, size, size);
    base.addColorStop(0, '#8a6a4e');
    base.addColorStop(0.5, '#75563d');
    base.addColorStop(1, '#93755a');
    context.fillStyle = base;
    context.fillRect(0, 0, size, size);
    for (let line = 0; line < 78; line += 1) {
      const y = line * 6.6;
      context.strokeStyle = line % 5 === 0 ? '#4e3826aa' : '#c9a87c44';
      context.lineWidth = line % 5 === 0 ? 1.5 : 0.8;
      context.beginPath();
      context.moveTo(0, y);
      context.bezierCurveTo(size * 0.3, y + Math.sin(line) * 4, size * 0.7, y - Math.cos(line) * 4, size, y + Math.sin(line * 0.4) * 3);
      context.stroke();
    }
    for (let knot = 0; knot < 8; knot += 1) {
      const x = (knot * 83 + 41) % size;
      const y = (knot * 137 + 63) % size;
      context.strokeStyle = '#76553755';
      context.lineWidth = 1;
      context.beginPath();
      context.ellipse(x, y, 17, 5, 0.04, 0, Math.PI * 2);
      context.stroke();
    }
  }, [5, 3.6]);
  const wallTexture = createTexture((context, size) => {
    const wall = context.createLinearGradient(0, 0, size, size);
    wall.addColorStop(0, '#ddd6c9');
    wall.addColorStop(0.55, '#ccd1d6');
    wall.addColorStop(1, '#b9c1cb');
    context.fillStyle = wall;
    context.fillRect(0, 0, size, size);
    for (let i = 0; i < 2_800; i += 1) {
      const x = (i * 167 + 31) % size;
      const y = (i * 293 + 79) % size;
      context.fillStyle = i % 23 === 0 ? '#c9a24d55' : i % 2 ? '#ffffff18' : '#5a667214';
      const star = i % 17 === 0 ? 2.4 : 1 + (i % 3);
      context.fillRect(x, y, star, star);
    }
  }, [1, 1]);
  const fabricTexture = createTexture((context, size) => {
    context.fillStyle = '#7d8a96';
    context.fillRect(0, 0, size, size);
    for (let line = 0; line < size; line += 4) {
      context.strokeStyle = line % 8 === 0 ? '#e8dcc422' : '#2e3a4422';
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, line);
      context.lineTo(size, line + 2);
      context.stroke();
      context.beginPath();
      context.moveTo(line, 0);
      context.lineTo(line + 2, size);
      context.stroke();
    }
  }, [1, 1]);
  // Deep-blue rug with a gold double border and a subtle diamond
  // pattern: it ties the curtains, duvet and chair together and gives
  // the pale floor a finished centre. Drawn once (no repeat) so the
  // border follows the rug edges.
  const rugTexture = createTexture((context, size) => {
    context.fillStyle = '#3c4e68';
    context.fillRect(0, 0, size, size);
    context.strokeStyle = '#c9a24d';
    context.lineWidth = 7;
    context.strokeRect(16, 16, size - 32, size - 32);
    context.strokeStyle = '#e8dcc4';
    context.lineWidth = 2.5;
    context.strokeRect(34, 34, size - 68, size - 68);
    context.strokeStyle = 'rgba(232,220,196,0.20)';
    context.lineWidth = 1.6;
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 7; col += 1) {
        const cx = 72 + col * 62;
        const cy = 72 + row * 122;
        context.beginPath();
        context.moveTo(cx, cy - 26);
        context.lineTo(cx + 20, cy);
        context.lineTo(cx, cy + 26);
        context.lineTo(cx - 20, cy);
        context.closePath();
        context.stroke();
        context.fillStyle = 'rgba(201,162,77,0.5)';
        context.fillRect(cx - 2.5, cy - 2.5, 5, 5);
      }
    }
    context.strokeStyle = 'rgba(16,24,38,0.16)';
    context.lineWidth = 1;
    for (let y = 0; y < size; y += 5) {
      context.beginPath();
      context.moveTo(0, y + 0.5);
      context.lineTo(size, y + 0.5);
      context.stroke();
    }
  }, [1, 1]);
  // Plank floor: staggered boards with seams, warmer than the raw wood
  // texture used on furniture.
  const floorTexture = createTexture((context, size) => {
    const tones = ['#96754f', '#8a6a47', '#a07c55', '#7e6040'];
    const plankH = size / 6;
    for (let row = 0; row < 6; row += 1) {
      context.fillStyle = tones[row % tones.length]!;
      context.fillRect(0, row * plankH, size, plankH);
      for (let line = 0; line < 12; line += 1) {
        const y = row * plankH + 4 + line * (plankH / 12);
        context.strokeStyle = line % 4 === 0 ? 'rgba(78,56,38,0.35)' : 'rgba(201,168,124,0.25)';
        context.lineWidth = 0.9;
        context.beginPath();
        context.moveTo(0, y);
        context.bezierCurveTo(size * 0.3, y + Math.sin(row * 7 + line) * 2.5, size * 0.7, y - Math.cos(row + line) * 2.5, size, y);
        context.stroke();
      }
      context.fillStyle = 'rgba(62,44,28,0.85)';
      context.fillRect(0, row * plankH - 1.5, size, 3);
      const jointX = ((row * 197) % size);
      context.fillRect(jointX, row * plankH, 3, plankH);
    }
  }, [6, 4]);
  const artworkTexture = createTexture((context, size) => {
    const sky = context.createLinearGradient(0, 0, 0, size);
    sky.addColorStop(0, '#16263f');
    sky.addColorStop(0.6, '#2c4a6b');
    sky.addColorStop(1, '#5b7d9c');
    context.fillStyle = sky;
    context.fillRect(0, 0, size, size);
    for (let star = 0; star < 130; star += 1) {
      const x = (star * 197 + 41) % size;
      const y = (star * 113 + 17) % Math.floor(size * 0.72);
      context.fillStyle = star % 9 === 0 ? '#ffd97a' : '#ffffffbb';
      const r = star % 9 === 0 ? 2.2 : 1.2;
      context.fillRect(x, y, r, r);
    }
    context.fillStyle = '#101c2c';
    for (let i = 0; i < 9; i += 1) {
      const x = i * 61;
      const height = 70 + (i * 37) % 130;
      context.fillRect(x, size - height, 35, height);
      context.fillStyle = '#ffd97a';
      for (let row = 0; row < 4; row += 1) context.fillRect(x + 8, size - height + 12 + row * 22, 5, 7);
      context.fillStyle = '#101c2c';
    }
    context.fillStyle = '#f2e3bc';
    context.beginPath();
    context.arc(size * 0.78, size * 0.22, 40, 0, Math.PI * 2);
    context.fill();
  }, [1, 1]);
  const material = (
    color: number,
    roughness = 0.76,
    extra: { emissive?: number; emissiveIntensity?: number; map?: Texture } = {},
  ) => {
    const key = `${color}-${roughness}-${extra.emissive ?? 0}-${extra.map ? [...textures].indexOf(extra.map) : 0}`;
    if (materialCache.has(key)) return materialCache.get(key)!;
    const { map, ...materialOptions } = extra;
    const result = new MeshStandardMaterial({
      color,
      roughness,
      ...(map ? { map } : {}),
      ...materialOptions,
      ...(extra.emissive !== undefined ? { emissive: new Color(extra.emissive) } : {}),
    });
    materialCache.set(key, result);
    materials.add(result);
    return result;
  };
  const makeBox = (
    name: string,
    size: [number, number, number],
    position: [number, number, number],
    color: number,
    roughness = 0.76,
    extra: { emissive?: number; emissiveIntensity?: number } = {},
    texture?: Texture,
  ) => {
    const mesh = new Mesh(
      new BoxGeometry(...size),
      material(color, roughness, { ...extra, ...(texture ? { map: texture } : {}) }),
    );
    mesh.name = name;
    mesh.position.set(...position);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const makeRoundedBox = (
    name: string,
    size: [number, number, number],
    position: [number, number, number],
    color: number,
    roughness = 0.76,
    radius = 0.025 * h,
    texture?: Texture,
  ) => {
    const mesh = new Mesh(
      new RoundedBoxGeometry(...size, 3, radius),
      material(color, roughness, texture ? { map: texture } : {}),
    );
    mesh.name = name;
    mesh.position.set(...position);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const makeCylinder = (
    name: string,
    radiusTop: number,
    radiusBottom: number,
    height: number,
    position: [number, number, number],
    color: number,
    segments = 20,
  ) => {
    const mesh = new Mesh(
      new CylinderGeometry(radiusTop, radiusBottom, height, segments),
      material(color, 0.74),
    );
    mesh.name = name;
    mesh.position.set(...position);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const makeSphere = (
    name: string,
    size: [number, number, number],
    position: [number, number, number],
    color: number,
    roughness = 0.8,
  ) => {
    const mesh = new Mesh(
      new SphereGeometry(1, 18, 14),
      material(color, roughness),
    );
    mesh.name = name;
    mesh.scale.set(...size);
    mesh.position.set(...position);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  // Generous shell: with the orbit/zoom clamps the camera always stays
  // inside finished calm surfaces, never past an edge into void.
  const roomW = 8.6 * h;
  const roomD = 6.4 * h;
  const wallZ = LIVE_BEDROOM_WINDOW_WALL_Z_RATIO * h;
  const floorCenterZ = wallZ + roomD / 2;
  const wallH = 3.3 * h;
  const wallT = 0.09 * h;
  const winW = 0.8 * h;
  const winH = 0.82 * h;
  // Lower the aperture into the camera's actual vertical field of view at the back wall.
  const winY = 0.84 * h;
  const winBottom = winY - winH / 2;
  const winTop = winY + winH / 2;
  const white = 0xffffff;
  const trim = 0xb08d57;
  const darkWood = 0x4a3428;
  const deskX = LIVE_BEDROOM_DESK_X_RATIO * h;
  const walkStartX = (LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO) * h;
  const walkStartZ = LIVE_BEDROOM_DESK_STAND_Z_RATIO * h;
  const deskY = 0.44 * h;
  // Keep the desk beside and slightly behind the avatar so it never hides the body.
  const deskZ = -0.58 * h;

  // Finished room shell: pale walls, warm wood, deep blue night outside. Shell pieces do
  // not cast shadows (desktop shadow map stays about the furniture).
  const shell = (mesh: Mesh) => { mesh.castShadow = false; return mesh; };
  // Deep night ground far below/around the floorboards: any extreme
  // angle still lands on night, never on a raw slab edge.
  shell(makeBox('night-ground', [34 * h, 0.05 * h, 34 * h], [0, -0.14 * h, 2 * h], 0x141c28, 1));
  shell(makeBox('bedroom-floor', [roomW, 0.09 * h, roomD], [0, -0.055 * h, floorCenterZ], 0xffffff, 0.88, {}, floorTexture));
  // Slate-blue wainscot band along the back wall with a wood trim rail:
  // grounds the pale wall and echoes the rug/curtains.
  shell(makeBox('back-wall-wainscot', [roomW, 0.4 * h, 0.025 * h], [0, 0.2 * h, wallZ + 0.06 * h], 0x8fa5ba, 0.94, {}, wallTexture));
  makeRoundedBox('wainscot-trim', [roomW, 0.035 * h, 0.045 * h], [0, 0.415 * h, wallZ + 0.065 * h], 0x8a6a4e, 0.65, 0.012 * h);
  shell(makeBox('back-wall-left', [Math.max(0.1 * h, windowX + roomW / 2 - winW / 2), wallH, wallT],
    [(-roomW / 2 + (windowX - winW / 2 - (-roomW / 2)) / 2), wallH / 2 - 0.02 * h, wallZ], white, 0.94, {}, wallTexture));
  shell(makeBox('back-wall-right', [Math.max(0.1 * h, roomW / 2 - (windowX + winW / 2)), wallH, wallT],
    [(windowX + winW / 2 + roomW / 2) / 2, wallH / 2 - 0.02 * h, wallZ], white, 0.94, {}, wallTexture));
  shell(makeBox('wall-above-window', [winW, Math.max(0.1 * h, wallH - winTop), wallT],
    [windowX, (winTop + wallH) / 2 - 0.02 * h, wallZ], white, 0.94, {}, wallTexture));
  shell(makeBox('wall-below-window', [winW, winBottom, wallT],
    [windowX, winBottom / 2 - 0.02 * h, wallZ], white, 0.94, {}, wallTexture));
  shell(makeBox('left-side-wall', [wallT, wallH, roomD], [-roomW / 2, wallH / 2 - 0.02 * h, floorCenterZ], white, 0.94, {}, wallTexture));
  shell(makeBox('right-side-wall', [wallT, wallH, roomD], [roomW / 2, wallH / 2 - 0.02 * h, floorCenterZ], white, 0.94, {}, wallTexture));
  shell(makeBox('ceiling', [roomW, 0.055 * h, roomD], [0, wallH, floorCenterZ], 0xe6e0d2, 0.96, {}, wallTexture));
  // Wood beams and skirting finish the shell edges.
  for (const beamZ of [-0.4, 0.9, 2.2]) {
    shell(makeBox(`ceiling-beam-${beamZ}`, [roomW, 0.07 * h, 0.09 * h], [0, wallH - 0.06 * h, beamZ * h], darkWood, 0.8));
  }
  makeRoundedBox('skirting-board', [roomW, 0.085 * h, 0.06 * h], [0, 0.035 * h, wallZ + 0.07 * h], 0x8a6a4e, 0.65, 0.018 * h);
  for (const side of [-1, 1]) {
    makeRoundedBox(`skirting-side-${side}`, [0.06 * h, 0.085 * h, roomD],
      [side * (roomW / 2 - 0.07 * h), 0.035 * h, floorCenterZ], 0x8a6a4e, 0.65, 0.018 * h);
  }
  for (const offset of [-0.68, 0.68]) {
    makeRoundedBox(
      `wall-panel-${offset}`,
      [0.025 * h, 0.68 * h, 0.018 * h],
      [windowX + offset * h, 0.63 * h, wallZ + 0.055 * h],
      0xc4bda9,
      0.9,
      0.025 * h,
      wallTexture,
    );
  }

  // Recessed window, frame, muntins and a live sky: the canvas behind
  // the glass renders the real Picardy weather (day/night, sun, clouds,
  // rain on the pane, fog, snow) fed by setWeather() from Open-Meteo.
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = 512;
  skyCanvas.height = 512;
  const skyContext = skyCanvas.getContext('2d');
  const skyTexture = new CanvasTexture(skyCanvas);
  skyTexture.colorSpace = SRGBColorSpace;
  skyTexture.anisotropy = 4;
  textures.add(skyTexture);
  const skyMaterial = new MeshBasicMaterial({ map: skyTexture, toneMapped: false });
  materials.add(skyMaterial);
  const skyPlane = new Mesh(new PlaneGeometry(winW - 0.02 * h, winH - 0.02 * h), skyMaterial);
  skyPlane.name = 'window-sky';
  skyPlane.position.set(windowX, winY, wallZ + 0.03 * h);
  group.add(skyPlane);
  // Faint glass sheen in front of the sky, behind the muntins.
  const glassMaterial = new MeshBasicMaterial({
    color: 0xcfe4f2, transparent: true, opacity: 0.07, toneMapped: false, depthWrite: false,
  });
  materials.add(glassMaterial);
  const glassPlane = new Mesh(new PlaneGeometry(winW - 0.06 * h, winH - 0.06 * h), glassMaterial);
  glassPlane.name = 'window-glass';
  glassPlane.position.set(windowX, winY, wallZ + 0.115 * h);
  group.add(glassPlane);

  let weather: LiveWeather = fallbackWeather();
  let weatherDirty = true;
  let lastSkyFrame = -Infinity;
  const setWeather = (next: LiveWeather) => {
    if (next.kind === weather.kind && next.isDay === weather.isDay
      && Math.abs(next.cloudCover - weather.cloudCover) < 0.05 && !weather.estimated === !next.estimated) return;
    weather = next;
    weatherDirty = true;
  };
  const drawSky = (elapsedSeconds: number) => {
    if (!skyContext) return;
    const ctx = skyContext;
    const W = skyCanvas.width;
    const H = skyCanvas.height;
    const { kind, isDay, cloudCover } = weather;
    const grey = kind === 'rain' || kind === 'storm' || kind === 'fog'
      || (kind === 'cloudy' && cloudCover > 0.75);
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    if (isDay) {
      if (grey) { sky.addColorStop(0, '#7d8b99'); sky.addColorStop(0.7, '#a7b2ba'); sky.addColorStop(1, '#c3c9c9'); }
      else if (kind === 'snow') { sky.addColorStop(0, '#9fb4c6'); sky.addColorStop(1, '#dfe7ec'); }
      else { sky.addColorStop(0, '#4f8fd0'); sky.addColorStop(0.65, '#8fc0e8'); sky.addColorStop(1, '#d9ecf7'); }
    } else {
      if (grey) { sky.addColorStop(0, '#232b36'); sky.addColorStop(1, '#3d4754'); }
      else { sky.addColorStop(0, '#0d1830'); sky.addColorStop(0.65, '#1d3355'); sky.addColorStop(1, '#33507a'); }
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // Stars on a clear night.
    if (!isDay && kind === 'clear') {
      for (let star = 0; star < 110; star += 1) {
        const x = (star * 197 + 41) % W;
        const y = (star * 113 + 17) % Math.floor(H * 0.62);
        ctx.fillStyle = star % 9 === 0 ? '#ffd97a' : 'rgba(255,255,255,0.75)';
        const r = star % 9 === 0 ? 2.4 : 1.3;
        ctx.fillRect(x, y, r, r);
      }
    }
    // Sun by day (soft disc + halo), moon by night; both fade under cloud.
    const orbAlpha = (kind === 'clear' ? 1 : kind === 'cloudy' ? 0.45 : 0) * (1 - cloudCover * 0.8);
    if (orbAlpha > 0.05) {
      ctx.save();
      ctx.globalAlpha = orbAlpha;
      const ox = W * 0.72;
      const oy = H * 0.24;
      if (isDay) {
        const halo = ctx.createRadialGradient(ox, oy, 8, ox, oy, 110);
        halo.addColorStop(0, 'rgba(255,236,170,0.85)');
        halo.addColorStop(1, 'rgba(255,236,170,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(ox - 110, oy - 110, 220, 220);
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath(); ctx.arc(ox, oy, 34, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = '#f2e3bc';
        ctx.beginPath(); ctx.arc(ox, oy, 30, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(190,170,130,0.5)';
        ctx.beginPath(); ctx.arc(ox - 10, oy + 6, 6, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(ox + 12, oy - 10, 4.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    // Drifting cloud banks; density follows the real cloud cover.
    const cloudCount = Math.round(2 + cloudCover * 9);
    const cloudTone = isDay ? (grey ? '105,116,128' : '255,255,255') : '52,64,84';
    for (let i = 0; i < cloudCount; i += 1) {
      const speed = 4 + (i % 4) * 2.2;
      const cx = ((i * 173 + elapsedSeconds * speed) % (W + 260)) - 130;
      const cy = 34 + (i * 67) % Math.floor(H * 0.42);
      const scale = 0.7 + (i % 3) * 0.32;
      ctx.fillStyle = `rgba(${cloudTone},${isDay ? 0.82 : 0.75})`;
      for (const [dx, dy, r] of [[0, 0, 46], [-42, 8, 34], [44, 9, 36], [-16, -14, 32], [20, -12, 30]] as const) {
        ctx.beginPath();
        ctx.ellipse(cx + dx * scale, cy + dy * scale, r * scale, r * 0.52 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Distant Picardy rooftops and a church spire on the horizon.
    const horizon = H * 0.86;
    ctx.fillStyle = isDay ? (grey ? '#5d6873' : '#5f7d95') : '#101c2c';
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.lineTo(0, horizon + 18);
    for (let x = 0; x <= W; x += 32) {
      ctx.lineTo(x + 16, horizon + 6 + ((x * 37) % 22));
      ctx.lineTo(x + 32, horizon + 18);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(W * 0.16, horizon - 52, 16, 66);
    ctx.beginPath();
    ctx.moveTo(W * 0.16 - 4, horizon - 50);
    ctx.lineTo(W * 0.16 + 8, horizon - 96);
    ctx.lineTo(W * 0.16 + 20, horizon - 50);
    ctx.closePath();
    ctx.fill();
    if (!isDay) {
      ctx.fillStyle = '#ffd97a';
      for (let i = 0; i < 26; i += 1) {
        ctx.fillRect((i * 89 + 23) % W, horizon + 26 + (i * 41) % 52, 5, 7);
      }
    }
    if (kind === 'snow') {
      ctx.fillStyle = 'rgba(245,249,252,0.92)';
      ctx.fillRect(0, H - 26, W, 26);
    }
    // Precipitation, animated: slanted rain streaks (heavier in a
    // storm), slow snowflakes, plus droplets beading on the pane.
    if (kind === 'rain' || kind === 'storm') {
      const drops = kind === 'storm' ? 150 : 95;
      ctx.strokeStyle = isDay ? 'rgba(220,235,248,0.55)' : 'rgba(190,215,240,0.5)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < drops; i += 1) {
        const fall = kind === 'storm' ? 620 : 460;
        const x = (i * 67 + elapsedSeconds * 90) % (W + 60) - 30;
        const y = (i * 131 + elapsedSeconds * fall) % (H + 40) - 20;
        ctx.moveTo(x, y);
        ctx.lineTo(x - 5, y + 17);
      }
      ctx.stroke();
      for (let i = 0; i < 42; i += 1) {
        const x = (i * 113 + 29) % W;
        const slide = (elapsedSeconds * (6 + (i % 5) * 3) + i * 47) % (H * 0.9);
        const y = 18 + slide;
        ctx.fillStyle = 'rgba(225,240,252,0.5)';
        ctx.beginPath();
        ctx.ellipse(x, y, 2.6, 4.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (kind === 'storm' && Math.sin(elapsedSeconds * 0.7) > 0.985) {
        ctx.fillStyle = 'rgba(240,246,255,0.35)';
        ctx.fillRect(0, 0, W, H);
      }
    } else if (kind === 'snow') {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      for (let i = 0; i < 110; i += 1) {
        const x = (i * 83 + Math.sin(elapsedSeconds * 0.9 + i) * 16 + W) % W;
        const y = (i * 97 + elapsedSeconds * (26 + (i % 4) * 9)) % (H + 16) - 8;
        ctx.beginPath();
        ctx.arc(x, y, 1.8 + (i % 3), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (kind === 'fog') {
      for (let band = 0; band < 5; band += 1) {
        const y = H * (0.3 + band * 0.15) + Math.sin(elapsedSeconds * 0.25 + band * 1.7) * 9;
        const fog = ctx.createLinearGradient(0, y - 34, 0, y + 34);
        const tone = isDay ? '205,214,220' : '120,135,155';
        fog.addColorStop(0, `rgba(${tone},0)`);
        fog.addColorStop(0.5, `rgba(${tone},0.55)`);
        fog.addColorStop(1, `rgba(${tone},0)`);
        ctx.fillStyle = fog;
        ctx.fillRect(0, y - 34, W, 68);
      }
    }
    skyTexture.needsUpdate = true;
  };
  const tickWeather = (elapsedSeconds: number) => {
    const animated = weather.kind === 'rain' || weather.kind === 'storm'
      || weather.kind === 'snow' || weather.kind === 'fog' || weather.cloudCover > 0.08;
    if (!weatherDirty && (!animated || elapsedSeconds - lastSkyFrame < 1 / 10)) return;
    weatherDirty = false;
    lastSkyFrame = elapsedSeconds;
    drawSky(elapsedSeconds);
  };
  drawSky(0);
  for (const [name, size, pos] of [
    ['window-frame-top', [winW + 0.08 * h, 0.075 * h, 0.1 * h], [windowX, winTop, wallZ + 0.13 * h]],
    ['window-frame-bottom', [winW + 0.08 * h, 0.08 * h, 0.11 * h], [windowX, winBottom, wallZ + 0.13 * h]],
    ['window-frame-left', [0.075 * h, winH, 0.1 * h], [windowX - winW / 2, winY, wallZ + 0.13 * h]],
    ['window-frame-right', [0.075 * h, winH, 0.1 * h], [windowX + winW / 2, winY, wallZ + 0.13 * h]],
    ['window-mullion-v', [0.03 * h, winH - 0.05 * h, 0.07 * h], [windowX, winY, wallZ + 0.14 * h]],
    ['window-mullion-h', [winW - 0.05 * h, 0.03 * h, 0.07 * h], [windowX, winY, wallZ + 0.14 * h]],
  ] as [string, [number, number, number], [number, number, number]][]) {
    makeBox(name, size, pos, trim);
  }
  // Rounded curtain rail and layered cloth panels frame a softly lit night view.
  makeCylinder('curtain-rail', 0.018 * h, 0.018 * h, winW + 0.34 * h,
    [windowX, winTop + 0.11 * h, wallZ + 0.18 * h], darkWood, 18).rotation.z = Math.PI / 2;
  for (const side of [-1, 1]) {
    const cx = windowX + side * (winW * 0.43);
    for (let pleat = 0; pleat < 4; pleat += 1) {
      const panel = makeRoundedBox(
        `curtain-${side}-${pleat}`,
        [0.075 * h, winH + 0.16 * h, 0.055 * h],
        [cx + side * pleat * 0.052 * h, winY - 0.04 * h, wallZ + 0.21 * h],
        pleat % 2 ? 0x5f7488 : 0x4e6276,
        0.98,
        0.025 * h,
        fabricTexture,
      );
      panel.rotation.z = Math.sin(pleat * 1.4) * 0.025;
    }
  }
  const artworkFrame = makeRoundedBox(
    'bedroom-art-frame',
    [0.42 * h, 0.52 * h, 0.045 * h],
    [windowX, 1.68 * h, wallZ + 0.09 * h],
    0xffffff,
    0.7,
    0.035 * h,
    woodTexture,
  );
  artworkFrame.rotation.y = -0.04;
  makeBox('bedroom-artwork', [0.35 * h, 0.45 * h, 0.008 * h],
    [windowX, 1.68 * h, wallZ + 0.125 * h], 0xffffff, 0.85, {}, artworkTexture);
  // Plants and a book stack on the window sill.
  for (const side of [-1, 1]) {
    makeCylinder(`window-sill-pot-${side}`, 0.04 * h, 0.032 * h, 0.06 * h,
      [windowX + side * 0.27 * h, winBottom + 0.07 * h, wallZ + 0.17 * h], 0xb27e68, 14);
    makeSphere(`window-sill-plant-${side}`, [0.045 * h, 0.06 * h, 0.045 * h],
      [windowX + side * 0.27 * h, winBottom + 0.15 * h, wallZ + 0.17 * h],
      side < 0 ? 0x62806c : 0x789076, 0.88);
  }
  makeRoundedBox('window-sill-book', [0.14 * h, 0.03 * h, 0.1 * h],
    [windowX, winBottom + 0.055 * h, wallZ + 0.17 * h], 0x44586e, 0.85, 0.008 * h);
  // Round wall clock between the nightstand poster and the artwork.
  const clockFace = makeCylinder('wall-clock', 0.115 * h, 0.115 * h, 0.03 * h,
    [-0.28 * h, 1.8 * h, wallZ + 0.09 * h], 0xf3efe6, 28);
  clockFace.rotation.x = Math.PI / 2;
  const clockRim = makeCylinder('wall-clock-rim', 0.125 * h, 0.125 * h, 0.02 * h,
    [-0.28 * h, 1.8 * h, wallZ + 0.08 * h], 0x8a6a4e, 28);
  clockRim.rotation.x = Math.PI / 2;
  const hourHand = makeBox('wall-clock-hour-hand', [0.014 * h, 0.065 * h, 0.008 * h],
    [-0.28 * h, 1.83 * h, wallZ + 0.11 * h], 0x2e3d55, 0.6);
  hourHand.rotation.z = -0.9;
  const minuteHand = makeBox('wall-clock-minute-hand', [0.01 * h, 0.09 * h, 0.008 * h],
    [-0.28 * h, 1.845 * h, wallZ + 0.11 * h], 0xc9a24d, 0.6);
  minuteHand.rotation.z = 2.4;

  // Rounded oak desktop with a slim front edge and discreet drawers.
  makeRoundedBox('desk-top', [0.78 * h, 0.055 * h, 0.34 * h], [deskX, deskY, deskZ], 0xffffff, 0.58, 0.035 * h, woodTexture);
  makeRoundedBox('desk-apron', [0.66 * h, 0.09 * h, 0.25 * h], [deskX, deskY - 0.085 * h, deskZ], darkWood, 0.7, 0.018 * h);
  for (const x of [-0.29, 0.29]) {
    for (const z of [-0.11, 0.11]) {
      makeRoundedBox(`desk-leg-${x}-${z}`, [0.032 * h, 0.39 * h, 0.032 * h], [deskX + x * h, 0.2 * h, deskZ + z * h], darkWood, 0.72, 0.012 * h);
    }
  }
  for (const side of [-1, 1]) {
    makeRoundedBox(`desk-drawer-${side}`, [0.22 * h, 0.105 * h, 0.24 * h],
      [deskX + side * 0.23 * h, deskY - 0.12 * h, deskZ + 0.035 * h], 0xffffff, 0.65, 0.012 * h, woodTexture);
    makeCylinder(`drawer-pull-${side}`, 0.008 * h, 0.008 * h, 0.05 * h,
      [deskX + side * 0.23 * h, deskY - 0.12 * h, deskZ + 0.16 * h], 0xc2a66e, 10).rotation.z = Math.PI / 2;
  }
  // Premium gaming chair in front of the desk, facing it (backrest
  // toward the room/camera): soft pillowy forms (flattened spheres and
  // large-radius rounded boxes, no hard slabs), deep blue-night
  // upholstery with slate quilted panels, fine gold piping and a gold
  // star emblem on the shell, chrome gas lift and twin-wheel casters.
  // Turned a few degrees like a chair left casually after a session.
  const chairX = LIVE_BEDROOM_CHAIR_X_RATIO * h;
  const chairZ = LIVE_BEDROOM_CHAIR_Z_RATIO * h;
  const chairSeatY = LIVE_BEDROOM_CHAIR_SEAT_HEIGHT_RATIO * h;
  const chairNavy = 0x243a5e;
  const chairDeep = 0x16263f;
  const chairSlate = 0x3d5878;
  const chairViolet = 0x54458a;
  const chairGold = 0xd4af5e;
  const chairMetal = 0x2c333c;
  const chairChrome = 0xb8c2ca;
  const backTilt = 0.09;
  const backY = 0.54 * h;
  const backZ = chairZ + 0.165 * h;
  // Seat: layered soft cushion, waterfall front, raised side bolsters,
  // gold piping ring around the cushion edge.
  makeSphere('desk-chair-seat-base', [0.185 * h, 0.045 * h, 0.175 * h],
    [chairX, chairSeatY - 0.02 * h, chairZ], chairDeep, 0.92);
  makeSphere('desk-chair-seat', [0.175 * h, 0.052 * h, 0.165 * h],
    [chairX, chairSeatY + 0.012 * h, chairZ], chairNavy, 0.96);
  const seatFront = makeSphere('desk-chair-seat-front', [0.155 * h, 0.045 * h, 0.06 * h],
    [chairX, chairSeatY - 0.012 * h, chairZ - 0.145 * h], chairNavy, 0.96);
  seatFront.rotation.x = -0.3;
  for (const side of [-1, 1]) {
    const bolster = makeSphere(`desk-chair-seat-bolster-${side}`,
      [0.045 * h, 0.055 * h, 0.145 * h],
      [chairX + side * 0.15 * h, chairSeatY + 0.035 * h, chairZ + 0.01 * h], chairSlate, 0.96);
    bolster.rotation.z = -side * 0.22;
  }
  const seatPiping = new Mesh(new TorusGeometry(0.168 * h, 0.006 * h, 8, 40),
    material(chairGold, 0.42));
  seatPiping.name = 'desk-chair-seat-piping';
  seatPiping.rotation.x = Math.PI / 2;
  seatPiping.scale.set(1, 0.94, 1);
  seatPiping.position.set(chairX, chairSeatY + 0.028 * h, chairZ);
  group.add(seatPiping);
  // Quilted seat panel: three soft slate pads stitched across.
  for (let pad = 0; pad < 3; pad += 1) {
    makeSphere(`desk-chair-seat-pad-${pad}`, [0.115 * h, 0.028 * h, 0.042 * h],
      [chairX, chairSeatY + 0.045 * h, chairZ + (pad - 1) * 0.085 * h], chairSlate, 0.97);
  }
  // Backrest: smooth outer shell (camera side) as a tall flattened
  // ellipsoid, pillowy segmented inner cushions, enveloping wings.
  const shellPanel = makeSphere('desk-chair-back-shell', [0.17 * h, 0.27 * h, 0.045 * h],
    [chairX, backY, backZ + 0.035 * h], chairDeep, 0.62);
  shellPanel.rotation.x = backTilt;
  // Quilted slate inset on the shell (camera side) with gold seams,
  // so the back reads as premium upholstery, not a plain oval.
  const shellInset = makeSphere('desk-chair-back-inset', [0.122 * h, 0.2 * h, 0.032 * h],
    [chairX, backY - 0.01 * h, backZ + 0.062 * h], chairSlate, 0.9);
  shellInset.rotation.x = backTilt;
  for (let seam = 0; seam < 3; seam += 1) {
    const seamMesh = makeCylinder(`desk-chair-back-seam-${seam}`, 0.004 * h, 0.004 * h, 0.19 * h,
      [chairX, backY + (seam - 1) * 0.11 * h, backZ + 0.092 * h], chairGold, 8);
    seamMesh.rotation.z = Math.PI / 2;
    seamMesh.rotation.x = backTilt;
  }
  const backMain = makeSphere('desk-chair-back', [0.165 * h, 0.26 * h, 0.055 * h],
    [chairX, backY, backZ], chairNavy, 0.96);
  backMain.rotation.x = backTilt;
  for (let pad = 0; pad < 4; pad += 1) {
    const cushion = makeSphere(`desk-chair-back-pad-${pad}`,
      [0.115 * h, 0.052 * h, 0.035 * h],
      [chairX, backY + (pad - 1.5) * 0.108 * h, backZ - 0.045 * h],
      pad % 2 ? chairSlate : chairNavy, 0.97);
    cushion.rotation.x = backTilt;
  }
  for (const side of [-1, 1]) {
    const wing = makeSphere(`desk-chair-back-wing-${side}`,
      [0.05 * h, 0.21 * h, 0.07 * h],
      [chairX + side * 0.145 * h, backY + 0.01 * h, backZ - 0.02 * h], chairDeep, 0.96);
    wing.rotation.x = backTilt;
    wing.rotation.z = -side * 0.1;
    // Fine gold piping down each side of the shell.
    const piping = makeCylinder(`desk-chair-back-piping-${side}`, 0.005 * h, 0.005 * h, 0.4 * h,
      [chairX + side * 0.135 * h, backY, backZ + 0.062 * h], chairGold, 8);
    piping.rotation.x = backTilt;
    piping.rotation.z = side * 0.06;
  }
  // Gold star emblem + crescent on the shell, his night-sky signature.
  const emblem = new Mesh(new SphereGeometry(0.028 * h, 14, 10),
    new MeshBasicMaterial({ color: 0xffd97a, toneMapped: false }));
  emblem.name = 'desk-chair-emblem';
  emblem.scale.set(1, 1, 0.35);
  emblem.position.set(chairX, backY + 0.13 * h, backZ + 0.102 * h);
  materials.add(emblem.material as MeshBasicMaterial);
  group.add(emblem);
  for (let point = 0; point < 4; point += 1) {
    const spike = new Mesh(new ConeGeometry(0.011 * h, 0.045 * h, 8),
      emblem.material as MeshBasicMaterial);
    spike.name = `desk-chair-emblem-point-${point}`;
    const angle = point * Math.PI / 2;
    spike.position.set(
      chairX + Math.sin(angle) * 0.038 * h,
      backY + 0.13 * h + Math.cos(angle) * 0.038 * h,
      backZ + 0.102 * h,
    );
    spike.rotation.z = -angle;
    group.add(spike);
  }
  // Headrest + lumbar pillows in violet velvet, gold-trimmed.
  const headrest = makeSphere('desk-chair-headrest', [0.105 * h, 0.055 * h, 0.04 * h],
    [chairX, 0.755 * h, backZ - 0.015 * h], chairViolet, 0.98);
  headrest.rotation.x = backTilt;
  const headrestTrim = new Mesh(new TorusGeometry(0.085 * h, 0.005 * h, 8, 32),
    material(chairGold, 0.42));
  headrestTrim.name = 'desk-chair-headrest-trim';
  headrestTrim.scale.set(1.15, 0.62, 1);
  headrestTrim.position.set(chairX, 0.755 * h, backZ - 0.045 * h);
  headrestTrim.rotation.x = backTilt;
  group.add(headrestTrim);
  const lumbar = makeSphere('desk-chair-lumbar', [0.11 * h, 0.05 * h, 0.038 * h],
    [chairX, 0.4 * h, backZ - 0.07 * h], chairViolet, 0.98);
  lumbar.rotation.x = backTilt;
  // Armrests: soft pill pads on sculpted posts with gold collars.
  for (const side of [-1, 1]) {
    makeCylinder(`desk-chair-arm-post-${side}`, 0.016 * h, 0.02 * h, 0.15 * h,
      [chairX + side * 0.2 * h, 0.345 * h, chairZ + 0.04 * h], chairMetal, 12);
    makeCylinder(`desk-chair-arm-collar-${side}`, 0.026 * h, 0.026 * h, 0.018 * h,
      [chairX + side * 0.2 * h, 0.415 * h, chairZ + 0.04 * h], chairGold, 12);
    makeSphere(`desk-chair-arm-pad-${side}`, [0.042 * h, 0.026 * h, 0.13 * h],
      [chairX + side * 0.2 * h, 0.445 * h, chairZ - 0.01 * h], chairDeep, 0.94);
    makeSphere(`desk-chair-arm-pad-top-${side}`, [0.036 * h, 0.02 * h, 0.115 * h],
      [chairX + side * 0.2 * h, 0.462 * h, chairZ - 0.01 * h], chairNavy, 0.97);
  }
  // Mechanism, chrome gas lift with bellows cover, five-star base
  // with twin-wheel casters and gold hub cap.
  makeRoundedBox('desk-chair-mechanism', [0.16 * h, 0.04 * h, 0.16 * h],
    [chairX, 0.222 * h, chairZ], chairMetal, 0.45, 0.018 * h);
  makeCylinder('desk-chair-post', 0.024 * h, 0.024 * h, 0.13 * h,
    [chairX, 0.155 * h, chairZ], chairChrome, 16);
  for (let ring = 0; ring < 3; ring += 1) {
    makeCylinder(`desk-chair-post-ring-${ring}`, (0.042 - ring * 0.004) * h,
      (0.046 - ring * 0.004) * h, 0.028 * h,
      [chairX, (0.075 + ring * 0.03) * h, chairZ], chairMetal, 16);
  }
  makeSphere('desk-chair-hub', [0.055 * h, 0.035 * h, 0.055 * h],
    [chairX, 0.062 * h, chairZ], chairMetal, 0.4);
  makeSphere('desk-chair-hub-cap', [0.03 * h, 0.018 * h, 0.03 * h],
    [chairX, 0.085 * h, chairZ], chairGold, 0.35);
  for (let spoke = 0; spoke < 5; spoke += 1) {
    const angle = spoke * Math.PI * 2 / 5 + 0.32;
    const x = Math.sin(angle);
    const z = Math.cos(angle);
    const bar = makeRoundedBox(
      `desk-chair-spoke-${spoke}`,
      [0.034 * h, 0.024 * h, 0.25 * h],
      [chairX + x * 0.115 * h, 0.052 * h, chairZ + z * 0.115 * h],
      chairMetal,
      0.38,
      0.012 * h,
    );
    bar.rotation.y = angle;
    bar.rotation.x = Math.cos(angle) * 0.06;
    bar.rotation.z = -Math.sin(angle) * 0.06;
    for (const twin of [-1, 1]) {
      const wheel = makeSphere(`desk-chair-caster-${spoke}-${twin}`,
        [0.016 * h, 0.03 * h, 0.03 * h],
        [chairX + x * 0.235 * h + Math.cos(angle) * twin * 0.02 * h,
          0.03 * h,
          chairZ + z * 0.235 * h - Math.sin(angle) * twin * 0.02 * h],
        chairDeep, 0.4);
      wheel.rotation.y = angle;
    }
  }
  // Turn the whole chair a few degrees toward the room.
  {
    const turn = -0.16;
    const cosT = Math.cos(turn);
    const sinT = Math.sin(turn);
    for (const child of [...group.children]) {
      if (!child.name.startsWith('desk-chair')) continue;
      const dx = child.position.x - chairX;
      const dz = child.position.z - chairZ;
      child.position.x = chairX + dx * cosT + dz * sinT;
      child.position.z = chairZ - dx * sinT + dz * cosT;
      child.rotation.y += turn;
    }
  }
  const keyboardX = deskX - 0.22 * h;
  makeRoundedBox('keyboard-base', [0.25 * h, 0.02 * h, 0.085 * h], [keyboardX, deskY + 0.04 * h, deskZ + 0.075 * h], 0x333a3b, 0.42, 0.012 * h);
  const keyColors = [0xb9b4a8, 0xc7c0b3, 0x9faaa7];
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 6; column += 1) {
      const key = makeRoundedBox(`keyboard-key-${row}-${column}`, [0.025 * h, 0.008 * h, 0.019 * h],
        [keyboardX + (column - 2.5) * 0.035 * h, deskY + 0.055 * h, deskZ + (row - 1) * 0.025 * h + 0.075 * h],
        keyColors[(row + column) % keyColors.length]!, 0.38, 0.004 * h);
      key.userData.restY = key.position.y;
      keyboardKeys.push(key);
    }
  }
  const monitorX = deskX + 0.2 * h;
  makeRoundedBox('desk-monitor-base', [0.18 * h, 0.02 * h, 0.09 * h], [monitorX, deskY + 0.045 * h, deskZ - 0.1 * h], darkWood, 0.7, 0.01 * h);
  makeRoundedBox('desk-monitor-stand', [0.025 * h, 0.11 * h, 0.025 * h], [monitorX, deskY + 0.105 * h, deskZ - 0.11 * h], 0x555958, 0.55, 0.009 * h);
  makeRoundedBox('desk-monitor', [0.34 * h, 0.215 * h, 0.035 * h], [monitorX, deskY + 0.225 * h, deskZ - 0.12 * h], 0x242b31, 0.3, 0.018 * h);
  const monitorCanvas = document.createElement('canvas');
  monitorCanvas.width = 512;
  monitorCanvas.height = 288;
  const monitorContext = monitorCanvas.getContext('2d');
  const monitorTexture = new CanvasTexture(monitorCanvas);
  monitorTexture.colorSpace = SRGBColorSpace;
  monitorTexture.anisotropy = 4;
  textures.add(monitorTexture);
  const monitorGlow = new MeshBasicMaterial({ color: 0xffffff, map: monitorTexture, toneMapped: false });
  materials.add(monitorGlow);
  const monitorScreen = new Mesh(new PlaneGeometry(0.315 * h, 0.19 * h), monitorGlow);
  monitorScreen.name = 'monitor-screen';
  monitorScreen.position.set(monitorX, deskY + 0.225 * h, deskZ - 0.098 * h);
  group.add(monitorScreen);
  let animateSleepZzz: ((elapsedSeconds: number) => void) | null = null;
  let previousMonitorMode: string = 'off';
  let animateLife: ((elapsedSeconds: number, activity: string | undefined) => void) | null = null;
  let lastMonitorFrame = -Infinity;
  // Invented chat for the fake stream: generic pseudos and messages,
  // no real content, no protected logo — just a violet stream vibe.
  const STREAM_CHAT: [string, string, string][] = [
    ['luna_plays', '#ff7ac6', 'salut tout le monde !'],
    ['KevDu59', '#7ac6ff', 'lets gooo'],
    ['miette', '#ffd97a', 'ce niveau est dur'],
    ['PixelNono', '#8dff9a', 'gg !'],
    ['sacha_b', '#c69aff', 'vous avez vu ce saut ??'],
    ['roro80', '#ff9a7a', 'premier live pour moi'],
    ['NinaStream', '#7affdd', 'le chat est en feu'],
    ['tomtom', '#ffb3d9', 'encore une partie'],
    ['ZoeLaGrande', '#9ad1ff', 'incroyable ce run'],
    ['bibi_casual', '#d9ff8d', 'pause café pour moi'],
    ['maxou59', '#ffa6a6', 'on y croit !'],
    ['lilirose', '#b3a6ff', 'trop bien cette musique'],
  ];
  const drawStream = (context: CanvasRenderingContext2D, t: number) => {
    const W = monitorCanvas.width;
    const H = monitorCanvas.height;
    context.fillStyle = '#0e0e12';
    context.fillRect(0, 0, W, H);
    // Top bar with a generic violet accent.
    context.fillStyle = '#18181f';
    context.fillRect(0, 0, W, 30);
    context.fillStyle = '#9146ff';
    context.beginPath();
    context.arc(18, 15, 8, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#efeff1';
    context.font = 'bold 13px system-ui, sans-serif';
    context.fillText('Stream du soir', 34, 20);
    context.fillStyle = '#adadb8';
    context.font = '11px system-ui, sans-serif';
    context.fillText('Jeu • Chill', 150, 20);
    // Video area: an abstract animated game scene (parallax hills, a
    // little hero hopping over obstacles, drifting particles).
    const vx = 10;
    const vy = 38;
    const vw = 348;
    const vh = 196;
    const skyGrad = context.createLinearGradient(0, vy, 0, vy + vh);
    const hueShift = Math.sin(t * 0.11) * 14;
    skyGrad.addColorStop(0, `hsl(${262 + hueShift}, 52%, 26%)`);
    skyGrad.addColorStop(0.65, `hsl(${288 + hueShift}, 48%, 38%)`);
    skyGrad.addColorStop(1, `hsl(${322 + hueShift}, 55%, 46%)`);
    context.fillStyle = skyGrad;
    context.fillRect(vx, vy, vw, vh);
    context.fillStyle = 'rgba(255,240,200,0.9)';
    context.beginPath();
    context.arc(vx + vw * 0.78, vy + 42, 17, 0, Math.PI * 2);
    context.fill();
    for (let star = 0; star < 26; star += 1) {
      const sx = vx + ((star * 53 + t * (6 + star % 5)) % vw);
      const sy = vy + 8 + (star * 29) % 74;
      context.fillStyle = 'rgba(255,255,255,0.65)';
      context.fillRect(sx, sy, 2, 2);
    }
    for (const [speed, base, tone] of [[14, 0.62, 'rgba(43,32,86,0.85)'], [30, 0.78, 'rgba(28,20,62,0.95)']] as const) {
      context.fillStyle = tone;
      context.beginPath();
      context.moveTo(vx, vy + vh);
      for (let x = 0; x <= vw; x += 12) {
        const y = vy + vh * base + Math.sin((x + t * speed) * 0.035) * 13;
        context.lineTo(vx + x, y);
      }
      context.lineTo(vx + vw, vy + vh);
      context.closePath();
      context.fill();
    }
    context.fillStyle = '#17102e';
    context.fillRect(vx, vy + vh - 20, vw, 20);
    context.fillStyle = '#9146ff';
    for (let x = 0; x < vw; x += 26) {
      context.fillRect(vx + ((x - t * 90) % (vw + 26) + vw + 26) % (vw + 26) - 13, vy + vh - 20, 13, 3);
    }
    // Hero blob hopping; obstacle sliding toward him.
    const heroX = vx + 86;
    const hop = Math.abs(Math.sin(t * 3.1)) * 26;
    const heroY = vy + vh - 20 - hop;
    context.fillStyle = '#ffd97a';
    context.beginPath();
    context.ellipse(heroX, heroY - 13, 13, 15, 0, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#2b2056';
    context.beginPath();
    context.arc(heroX + 5, heroY - 17, 2.6, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#ff7ac6';
    context.fillRect(heroX - 13, heroY - 31, 26, 7);
    const obstacleX = vx + vw - ((t * 90) % (vw + 40));
    context.fillStyle = '#ff5c5c';
    context.fillRect(obstacleX, vy + vh - 42, 20, 22);
    context.fillStyle = '#ffd0d0';
    context.fillRect(obstacleX + 4, vy + vh - 38, 5, 5);
    // LIVE badge + viewer count that breathes.
    context.fillStyle = '#e91916';
    context.beginPath();
    context.roundRect(vx + 8, vy + 8, 46, 19, 4);
    context.fill();
    context.fillStyle = '#ffffff';
    context.font = 'bold 12px system-ui, sans-serif';
    context.fillText('LIVE', vx + 16, vy + 22);
    const viewers = 1240 + Math.round(Math.sin(t * 0.23) * 90 + Math.sin(t * 1.7) * 14);
    context.fillStyle = 'rgba(10,10,16,0.72)';
    context.beginPath();
    context.roundRect(vx + 60, vy + 8, 86, 19, 4);
    context.fill();
    context.fillStyle = '#ff8a8a';
    context.beginPath();
    context.arc(vx + 72, vy + 17.5, 4, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#efeff1';
    context.font = 'bold 12px system-ui, sans-serif';
    context.fillText(viewers.toLocaleString('fr-FR'), vx + 82, vy + 22);
    // Title under the video.
    context.fillStyle = '#efeff1';
    context.font = 'bold 14px system-ui, sans-serif';
    context.fillText('On chill sur le nouveau niveau !', vx + 2, vy + vh + 24);
    context.fillStyle = '#adadb8';
    context.font = '11px system-ui, sans-serif';
    context.fillText('Français • Chill • Bienvenue à tous', vx + 2, vy + vh + 42);
    // Chat column: messages scroll up, a new one lands every ~1.4s.
    const chatX = vx + vw + 10;
    const chatW = W - chatX - 8;
    context.fillStyle = '#18181f';
    context.fillRect(chatX, vy, chatW, vh + 46);
    context.fillStyle = '#efeff1';
    context.font = 'bold 11px system-ui, sans-serif';
    context.fillText('Chat du stream', chatX + 8, vy + 16);
    context.strokeStyle = '#2f2f3a';
    context.beginPath();
    context.moveTo(chatX, vy + 23);
    context.lineTo(chatX + chatW, vy + 23);
    context.stroke();
    const lineH = 27;
    const scroll = (t / 1.4) % 1;
    const baseIndex = Math.floor(t / 1.4);
    context.save();
    context.beginPath();
    context.rect(chatX, vy + 24, chatW, vh + 6);
    context.clip();
    for (let row = 0; row < 9; row += 1) {
      const entry = STREAM_CHAT[(baseIndex + row) % STREAM_CHAT.length]!;
      const y = vy + 44 + row * lineH - scroll * lineH;
      context.font = 'bold 11px system-ui, sans-serif';
      context.fillStyle = entry[1];
      context.fillText(entry[0], chatX + 8, y);
      context.font = '11px system-ui, sans-serif';
      context.fillStyle = '#e6e6ea';
      context.fillText(entry[2], chatX + 8, y + 13);
    }
    context.restore();
    context.fillStyle = '#26262f';
    context.beginPath();
    context.roundRect(chatX + 6, vy + vh + 16, chatW - 12, 22, 5);
    context.fill();
    context.fillStyle = '#8b8b98';
    context.font = '11px system-ui, sans-serif';
    context.fillText('Envoyer un message', chatX + 12, vy + vh + 31);
  };
  const drawGame = (context: CanvasRenderingContext2D, t: number) => {
    const W = monitorCanvas.width;
    const H = monitorCanvas.height;
    const sky = context.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#1b2a52');
    sky.addColorStop(0.6, '#3a4a8a');
    sky.addColorStop(1, '#7a5aa8');
    context.fillStyle = sky;
    context.fillRect(0, 0, W, H);
    for (let star = 0; star < 60; star += 1) {
      context.fillStyle = star % 7 === 0 ? '#ffd97a' : 'rgba(255,255,255,0.8)';
      context.fillRect((star * 89 + 13) % W, (star * 47 + 7) % 150, 2.4, 2.4);
    }
    context.fillStyle = '#f6ead0';
    context.beginPath(); context.arc(W - 62, 46, 24, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#3a4a8a';
    context.beginPath(); context.arc(W - 50, 38, 20, 0, Math.PI * 2); context.fill();
    // Platforms scrolling, hero hopping and collecting stars.
    const groundY = H - 34;
    context.fillStyle = '#141c38';
    context.fillRect(0, groundY, W, 34);
    context.fillStyle = '#d4af5e';
    context.fillRect(0, groundY, W, 4);
    for (let i = 0; i < 5; i += 1) {
      const px = ((i * 150 - t * 70) % (W + 160) + W + 160) % (W + 160) - 80;
      const py = groundY - 52 - (i % 3) * 42;
      context.fillStyle = '#2c3d6e';
      context.beginPath(); context.roundRect(px, py, 92, 14, 7); context.fill();
      context.fillStyle = '#8fd0ff';
      context.fillRect(px + 6, py + 3, 80, 3);
      const starX = px + 46;
      const starY = py - 20 + Math.sin(t * 3 + i) * 4;
      context.fillStyle = '#ffd97a';
      context.beginPath();
      for (let point = 0; point < 10; point += 1) {
        const angle = point * Math.PI / 5 - Math.PI / 2;
        const radius = point % 2 ? 6 : 13;
        const sx = starX + Math.cos(angle) * radius;
        const sy = starY + Math.sin(angle) * radius;
        if (point === 0) context.moveTo(sx, sy); else context.lineTo(sx, sy);
      }
      context.closePath(); context.fill();
    }
    const heroX = 118;
    const hop = Math.abs(Math.sin(t * 2.6)) * 74;
    const heroY = groundY - hop;
    context.fillStyle = '#ffd9b0';
    context.beginPath(); context.ellipse(heroX, heroY - 30, 17, 19, 0, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#2b2118';
    context.beginPath(); context.ellipse(heroX, heroY - 44, 18, 10, 0, Math.PI, Math.PI * 2); context.fill();
    context.fillStyle = '#243a5e';
    context.beginPath(); context.roundRect(heroX - 15, heroY - 16, 30, 18, 8); context.fill();
    context.fillStyle = '#1c1c22';
    context.beginPath(); context.arc(heroX + 7, heroY - 32, 3, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#ff9ecb';
    context.beginPath(); context.arc(heroX + 12, heroY - 25, 4.5, 0, Math.PI * 2); context.fill();
    // HUD: score, hearts, level.
    context.fillStyle = 'rgba(10,14,30,0.72)';
    context.beginPath(); context.roundRect(12, 12, 196, 38, 10); context.fill();
    context.fillStyle = '#ffd97a';
    context.font = 'bold 19px system-ui, sans-serif';
    context.fillText(`★ ${1200 + Math.floor(t * 37) % 800}`, 24, 38);
    context.fillStyle = '#ff7a9e';
    context.font = '17px system-ui, sans-serif';
    context.fillText('♥♥♥', 128, 38);
    context.fillStyle = 'rgba(10,14,30,0.72)';
    context.beginPath(); context.roundRect(W - 132, H - 30, 120, 22, 8); context.fill();
    context.fillStyle = '#dfe8ff';
    context.font = 'bold 13px system-ui, sans-serif';
    context.fillText('NIVEAU 7', W - 112, H - 15);
  };
  const updateMonitor = (elapsedSeconds: number, mode: boolean | 'stream' | 'game' | 'off') => {
    if (!Number.isFinite(elapsedSeconds)) return;
    // Per-frame hooks (the only ones the scene gets): bob the sleep
    // Zzz and animate the window sky.
    animateSleepZzz?.(elapsedSeconds);
    tickWeather(elapsedSeconds);
    if (!monitorContext) return;
    const monitorMode = mode === true ? 'stream' : mode === false ? 'off' : mode;
    if (monitorMode === previousMonitorMode && elapsedSeconds - lastMonitorFrame < 1 / 12) return;
    previousMonitorMode = monitorMode;
    lastMonitorFrame = elapsedSeconds;
    const context = monitorContext;
    if (monitorMode === 'stream') {
      drawStream(context, elapsedSeconds);
      monitorTexture.needsUpdate = true;
      return;
    }
    if (monitorMode === 'game') {
      drawGame(context, elapsedSeconds);
      monitorTexture.needsUpdate = true;
      return;
    }
    context.fillStyle = '#263641';
    context.fillRect(0, 0, monitorCanvas.width, monitorCanvas.height);
    context.fillStyle = '#22c8c2';
    context.fillRect(20, 20, 42, 7);
    context.fillStyle = '#c8d5d7';
    context.font = 'bold 18px system-ui, sans-serif';
    context.fillText('MAXIME · BUREAU', 20, 52);
    context.fillStyle = '#82959b';
    context.font = '12px system-ui, sans-serif';
    context.fillText('Prêt quand tu veux.', 20, 72);
    context.fillStyle = '#8b9fa4';
    context.fillRect(20, 91, 472, 174);
    context.fillStyle = '#38535e';
    context.fillRect(36, 108, 440, 140);
    context.fillStyle = '#d9e3df';
    context.font = '16px system-ui, sans-serif';
    context.fillText('Espace personnel', 55, 145);
    context.fillStyle = '#85d9d0';
    context.beginPath();
    context.arc(63, 181, 8, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#c5d3d2';
    context.font = '12px system-ui, sans-serif';
    context.fillText('Activité en pause', 80, 185);
    monitorTexture.needsUpdate = true;
  };
  updateMonitor(0, 'off');

  // Desk objects add visible material contrast without crowding the working surface.
  makeRoundedBox('lamp-base', [0.12 * h, 0.025 * h, 0.1 * h], [deskX - 0.29 * h, deskY + 0.045 * h, deskZ], darkWood, 0.52, 0.012 * h);
  makeCylinder('lamp-stem', 0.012 * h, 0.02 * h, 0.17 * h,
    [deskX - 0.29 * h, deskY + 0.13 * h, deskZ], 0x9a8067, 14);
  makeCylinder('lamp-shade', 0.04 * h, 0.085 * h, 0.09 * h,
    [deskX - 0.29 * h, deskY + 0.25 * h, deskZ], 0xf2d8a7, 20);
  makeCylinder('desk-plant-pot', 0.055 * h, 0.045 * h, 0.075 * h,
    [deskX - 0.2 * h, deskY + 0.085 * h, deskZ], 0xd59b78, 16);
  for (let leaf = 0; leaf < 5; leaf += 1) {
    const angle = leaf * Math.PI * 0.4;
    const sprout = makeSphere(
      `desk-plant-leaf-${leaf}`,
      [0.018 * h, 0.08 * h, 0.026 * h],
      [deskX - 0.2 * h + Math.cos(angle) * 0.028 * h, deskY + 0.15 * h, deskZ + Math.sin(angle) * 0.028 * h],
      leaf % 2 ? 0x62806c : 0x789076,
      0.88,
    );
    sprout.rotation.z = Math.cos(angle) * 0.35;
    sprout.rotation.x = Math.sin(angle) * 0.3;
    sprout.userData.restRotationX = sprout.rotation.x;
    sprout.userData.restRotationZ = sprout.rotation.z;
    plantLeaves.push(sprout);
  }

  // Desk dressing: mousepad + mouse, mug, speakers flanking the
  // monitor, a violet LED strip behind the desk and the PC tower
  // underneath with glowing fans — a lived-in gaming corner.
  makeRoundedBox('desk-mousepad', [0.34 * h, 0.008 * h, 0.15 * h],
    [deskX - 0.14 * h, deskY + 0.032 * h, deskZ + 0.075 * h], 0x232c3d, 0.9, 0.01 * h);
  makeSphere('desk-mouse', [0.028 * h, 0.02 * h, 0.042 * h],
    [deskX + 0.02 * h, deskY + 0.05 * h, deskZ + 0.075 * h], 0x2e3d55, 0.4);
  makeBox('desk-mouse-glow', [0.006 * h, 0.006 * h, 0.05 * h],
    [deskX + 0.02 * h, deskY + 0.068 * h, deskZ + 0.075 * h], 0x8a6bff, 0.4,
    { emissive: 0x8a6bff, emissiveIntensity: 0.9 });
  makeCylinder('desk-mug', 0.032 * h, 0.028 * h, 0.07 * h,
    [deskX + 0.34 * h, deskY + 0.065 * h, deskZ + 0.06 * h], 0xb27e68, 16);
  makeBox('desk-mug-handle', [0.012 * h, 0.04 * h, 0.03 * h],
    [deskX + 0.375 * h, deskY + 0.065 * h, deskZ + 0.06 * h], 0xb27e68, 0.7);
  for (const side of [-1, 1]) {
    const speakerX = monitorX + side * 0.24 * h;
    makeRoundedBox(`desk-speaker-${side}`, [0.07 * h, 0.13 * h, 0.07 * h],
      [speakerX, deskY + 0.095 * h, deskZ - 0.1 * h], 0x242b31, 0.55, 0.015 * h);
    const cone = makeCylinder(`desk-speaker-cone-${side}`, 0.022 * h, 0.028 * h, 0.015 * h,
      [speakerX, deskY + 0.1 * h, deskZ - 0.062 * h], 0xc9a24d, 16);
    cone.rotation.x = Math.PI / 2;
  }
  makeBox('desk-led-strip', [0.72 * h, 0.014 * h, 0.014 * h],
    [deskX, deskY + 0.02 * h, deskZ - 0.175 * h], 0x8a6bff, 0.4,
    { emissive: 0x8a6bff, emissiveIntensity: 1.6 });
  const ledLight = new PointLight(0x8a6bff, 0.35, 2.2 * h, 2);
  ledLight.position.set(deskX, deskY + 0.22 * h, deskZ - 0.05 * h);
  group.add(ledLight);
  makeRoundedBox('desk-pc-tower', [0.17 * h, 0.36 * h, 0.36 * h],
    [deskX + 0.27 * h, 0.19 * h, deskZ], 0x1c232e, 0.45, 0.02 * h);
  for (const fanY of [0.11, 0.27]) {
    const fan = makeCylinder(`desk-pc-fan-${fanY}`, 0.05 * h, 0.05 * h, 0.014 * h,
      [deskX + 0.27 * h, fanY * h, deskZ + 0.185 * h], 0x2e3d55, 20);
    fan.rotation.x = Math.PI / 2;
    const fanGlow = makeCylinder(`desk-pc-fan-glow-${fanY}`, 0.032 * h, 0.032 * h, 0.016 * h,
      [deskX + 0.27 * h, fanY * h, deskZ + 0.186 * h], 0x4dc9ff, 20);
    fanGlow.rotation.x = Math.PI / 2;
    fanGlow.material = material(0x2a7ea8, 0.4, { emissive: 0x2a7ea8, emissiveIntensity: 0.45 });
  }
  // Warm pool of light from the desk lamp shade.
  const lampGlow = new Mesh(
    new SphereGeometry(0.03 * h, 12, 10),
    new MeshBasicMaterial({ color: 0xffe2b0, toneMapped: false }),
  );
  lampGlow.name = 'desk-lamp-glow';
  lampGlow.position.set(deskX - 0.29 * h, deskY + 0.235 * h, deskZ);
  materials.add(lampGlow.material as MeshBasicMaterial);
  group.add(lampGlow);
  const lampLight = new PointLight(0xffd9a0, 0.55, 2.6 * h, 2);
  lampLight.position.set(deskX - 0.29 * h, deskY + 0.26 * h, deskZ + 0.08 * h);
  group.add(lampLight);

  // Bookcase on the far right of the back wall, clear of desk and bed.
  const shelfX = LIVE_BEDROOM_BOOKCASE_X_RATIO * h;
  const shelfZ = -0.8 * h;
  makeRoundedBox('bookcase-back', [0.74 * h, 1.28 * h, 0.075 * h], [shelfX, 0.66 * h, shelfZ], 0xffffff, 0.78, 0.02 * h, woodTexture);
  for (const y of [0.06, 0.46, 0.86, 1.25]) {
    makeRoundedBox(`bookcase-shelf-${y}`, [0.82 * h, 0.06 * h, 0.34 * h], [shelfX, y * h, shelfZ + 0.16 * h], 0xffffff, 0.68, 0.018 * h, woodTexture);
  }
  for (let shelf = 0; shelf < 3; shelf += 1) {
    for (let book = 0; book < 5; book += 1) {
      const colors = [0x5f7488, 0xb08d57, 0x44586e, 0xb27e68, 0x7d8a96];
      const bh = (0.19 + (book % 2) * 0.07) * h;
      makeRoundedBox(`book-${shelf}-${book}`, [0.075 * h, bh, 0.17 * h],
        [shelfX - 0.29 * h + book * 0.13 * h, (0.07 + shelf * 0.4) * h + bh / 2, shelfZ + 0.16 * h],
        colors[(book + shelf) % colors.length]!, 0.82, 0.008 * h);
    }
  }

  // Bookcase frame: side panels, crown, a leaning book, storage box
  // and a little globe so it reads as furniture, not stacked crates.
  for (const side of [-1, 1]) {
    makeRoundedBox(`bookcase-side-${side}`, [0.05 * h, 1.28 * h, 0.34 * h],
      [shelfX + side * 0.4 * h, 0.66 * h, shelfZ + 0.16 * h], 0xffffff, 0.72, 0.015 * h, woodTexture);
  }
  makeRoundedBox('bookcase-crown', [0.86 * h, 0.06 * h, 0.38 * h],
    [shelfX, 1.33 * h, shelfZ + 0.16 * h], darkWood, 0.65, 0.015 * h);
  const leaningBook = makeRoundedBox('book-leaning', [0.07 * h, 0.24 * h, 0.17 * h],
    [shelfX + 0.31 * h, 0.99 * h, shelfZ + 0.16 * h], 0x5b4a8a, 0.82, 0.008 * h);
  leaningBook.rotation.z = -0.22;
  makeRoundedBox('bookcase-storage-box', [0.26 * h, 0.19 * h, 0.26 * h],
    [shelfX + 0.22 * h, 1.455 * h, shelfZ + 0.16 * h], 0x7d93a8, 0.9, 0.02 * h, fabricTexture);
  makeBox('bookcase-storage-lid', [0.28 * h, 0.03 * h, 0.28 * h],
    [shelfX + 0.22 * h, 1.565 * h, shelfZ + 0.16 * h], 0xc9a24d, 0.7);
  makeCylinder('bookcase-globe-stand', 0.05 * h, 0.065 * h, 0.05 * h,
    [shelfX - 0.24 * h, 1.385 * h, shelfZ + 0.16 * h], darkWood, 14);
  const globe = makeSphere('bookcase-globe', [0.11 * h, 0.11 * h, 0.11 * h],
    [shelfX - 0.24 * h, 1.52 * h, shelfZ + 0.16 * h], 0x5f8fb8, 0.6);
  globe.rotation.z = 0.41;

  // A proper bed: wooden frame with legs, headboard at the head end
  // (left), thick mattress, pillow under the head, folded duvet. Sized
  // 1.25h long so the whole body lies on it with room to spare.
  const bedX = LIVE_BEDROOM_BED_X_RATIO * h;
  const bedZ = LIVE_BEDROOM_BED_Z_RATIO * h;
  const bedL = LIVE_BEDROOM_BED_LENGTH_RATIO * h;
  const bedW = LIVE_BEDROOM_BED_WIDTH_RATIO * h;
  const frameWood = 0x6b4a33;
  makeRoundedBox('bed-frame', [bedL, 0.12 * h, bedW], [bedX, 0.09 * h, bedZ], frameWood, 0.8, 0.03 * h, woodTexture);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    makeRoundedBox(`bed-leg-${sx}-${sz}`, [0.07 * h, 0.08 * h, 0.07 * h],
      [bedX + sx * (bedL / 2 - 0.08 * h), 0.04 * h, bedZ + sz * (bedW / 2 - 0.08 * h)], frameWood, 0.8, 0.02 * h, woodTexture);
  }
  makeRoundedBox('bed-headboard', [0.08 * h, 0.68 * h, bedW], [bedX - bedL / 2 - 0.02 * h, 0.34 * h, bedZ], frameWood, 0.8, 0.03 * h, woodTexture);
  makeRoundedBox('bed-footboard', [0.06 * h, 0.3 * h, bedW], [bedX + bedL / 2 + 0.01 * h, 0.18 * h, bedZ], frameWood, 0.8, 0.025 * h, woodTexture);
  makeRoundedBox('bed-mattress', [bedL - 0.04 * h, 0.16 * h, bedW - 0.04 * h], [bedX, 0.18 * h, bedZ], 0xf3efe6, 0.98, 0.05 * h, fabricTexture);
  makeRoundedBox('bed-pillow', [0.3 * h, 0.09 * h, 0.42 * h], [bedX - 0.34 * h, 0.285 * h, bedZ], 0xf7f3ea, 0.98, 0.045 * h, fabricTexture);
  makeRoundedBox('bed-duvet', [0.82 * h, 0.05 * h, bedW - 0.02 * h], [bedX + 0.16 * h, 0.27 * h, bedZ], 0x7d93a8, 0.96, 0.035 * h, fabricTexture);
  makeRoundedBox('bed-duvet-fold', [0.14 * h, 0.06 * h, bedW - 0.02 * h], [bedX - 0.22 * h, 0.285 * h, bedZ], 0x93a9bc, 0.96, 0.04 * h, fabricTexture);
  // Two accent cushions against the headboard, behind the pillow.
  for (const [cz, color] of [[-0.15, 0xc9a24d], [0.15, 0x5b4a8a]] as const) {
    const cushion = makeRoundedBox(`bed-cushion-${cz}`, [0.09 * h, 0.26 * h, 0.26 * h],
      [bedX - 0.52 * h, 0.4 * h, bedZ + cz * h], color, 0.96, 0.045 * h, fabricTexture);
    cushion.rotation.z = 0.28;
  }
  // Sleep throw: a draped sheet over the legs only, NOT a rigid slab.
  // It runs from the waist (x=-1.60h) to just behind the ankles
  // (x=-1.10h) so the feet stick out past it and can never pierce it.
  // The surface ridges over each leg, dips between them, and its sides
  // fall past the mattress edges (front hem hangs to y=0.16h beside the
  // frame, back hem to y=0.21h), so every edge rests on the bed.
  const coverMaterial = material(0x7490a8, 0.96, { map: fabricTexture });
  coverMaterial.side = DoubleSide;
  const coverGeometry = new PlaneGeometry(1, 1, 30, 22);
  coverGeometry.rotateX(-Math.PI / 2);
  {
    const smoothstep = (edge0: number, edge1: number, value: number) => {
      const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
      return t * t * (3 - 2 * t);
    };
    // Height of the sheet above the duvet top (0.298h) along the legs:
    // waist -> thigh -> knee -> shin -> ankle edge. The lying body plane
    // is y=0.37h, so the ridge tops (~0.47h thigh, ~0.44h shin) clear
    // the legs while the edges settle onto the mattress.
    const legProfile: [number, number][] = [
      [0, 0.168], [0.18, 0.178], [0.45, 0.152], [0.75, 0.146], [1, 0.128],
    ];
    const profileAt = (u: number) => {
      for (let i = 1; i < legProfile.length; i += 1) {
        const [x1, y1] = legProfile[i]!;
        if (u <= x1) {
          const [x0, y0] = legProfile[i - 1]!;
          const t = (u - x0) / (x1 - x0);
          return y0 + (y1 - y0) * (0.5 - 0.5 * Math.cos(t * Math.PI));
        }
      }
      return legProfile[legProfile.length - 1]![1];
    };
    const positions = coverGeometry.attributes.position;
    for (let i = 0; i < positions.count; i += 1) {
      const u = positions.getX(i) + 0.5; // 0 waist .. 1 ankles
      const dz = positions.getZ(i) * 0.7; // across, +-0.35h from bed centre
      const ridge = Math.exp(-(((Math.abs(dz) - 0.085) / 0.115) ** 2));
      let y = 0.298 + profileAt(u) * (0.48 + 0.52 * ridge);
      // Soft fold roll where the throw turns down at the waist.
      y += 0.018 * Math.exp(-(((u - 0.045) / 0.05) ** 2)) * (0.35 + 0.65 * ridge);
      // Sides drape down over the mattress edges instead of floating.
      const side = smoothstep(0.2, 0.35, Math.abs(dz));
      const hangY = dz > 0 ? 0.155 : 0.205;
      y = y * (1 - side) + hangY * side;
      positions.setXYZ(i, (-0.1 + u * 0.5) * h, y * h, dz * h);
    }
    coverGeometry.computeVertexNormals();
  }
  const sleepCover = new Mesh(coverGeometry, coverMaterial);
  sleepCover.name = 'sleep-duvet';
  sleepCover.position.set(bedX, 0, bedZ);
  sleepCover.castShadow = true;
  sleepCover.receiveShadow = true;
  sleepCover.visible = false;
  group.add(sleepCover);
  // Rolled fold along the waist edge of the throw.
  const coverFold = new Mesh(
    new SphereGeometry(1, 18, 12),
    material(0x93a9bc, 0.96, { map: fabricTexture }),
  );
  coverFold.name = 'sleep-duvet-fold';
  coverFold.scale.set(0.035 * h, 0.026 * h, 0.21 * h);
  coverFold.position.set(-0.085 * h, 0.465 * h, 0);
  coverFold.castShadow = true;
  sleepCover.add(coverFold);
  // "Z z z" anchored in 3D just above the pillow/head (head centre is
  // near x=-1.90h, y=0.37h when lying), as a child of the cover so it
  // appears exactly when he is actually lying down and follows the head
  // from every camera angle. Animated in updateMonitor below.
  const zzzCanvas = document.createElement('canvas');
  zzzCanvas.width = 256;
  zzzCanvas.height = 256;
  const zzzContext = zzzCanvas.getContext('2d');
  if (zzzContext) {
    zzzContext.fillStyle = '#eef3fa';
    zzzContext.shadowColor = 'rgba(10, 18, 30, 0.65)';
    zzzContext.shadowBlur = 10;
    zzzContext.textAlign = 'center';
    zzzContext.textBaseline = 'middle';
    for (const [zx, zy, size] of [[62, 168, 54], [122, 112, 74], [188, 52, 96]] as const) {
      zzzContext.font = `700 ${size}px ui-rounded, system-ui, sans-serif`;
      zzzContext.fillText('Z', zx, zy);
    }
  }
  const zzzTexture = new CanvasTexture(zzzCanvas);
  zzzTexture.colorSpace = SRGBColorSpace;
  textures.add(zzzTexture);
  const zzzMaterial = new SpriteMaterial({
    map: zzzTexture,
    transparent: true,
    depthWrite: false,
    opacity: 0.92,
  });
  const sleepZzz = new Sprite(zzzMaterial);
  sleepZzz.name = 'sleep-zzz';
  sleepZzz.scale.set(0.44 * h, 0.44 * h, 1);
  sleepZzz.position.set(-0.32 * h, 0.74 * h, 0.1 * h);
  sleepZzz.userData.baseY = sleepZzz.position.y;
  sleepCover.add(sleepZzz);
  animateSleepZzz = (elapsedSeconds: number) => {
    if (!sleepCover.visible) return;
    const bob = Math.sin(elapsedSeconds * 1.35);
    sleepZzz.position.y = Number(sleepZzz.userData.baseY) + bob * 0.022 * h;
    zzzMaterial.opacity = 0.78 + 0.2 * (0.5 + 0.5 * Math.sin(elapsedSeconds * 1.35 - 0.7));
  };

  // Nightstand in the gap between bed foot and window, against the back
  // wall: clear of the bed approach and the window spot.
  const nightstandX = -0.56 * h;
  const nightstandZ = -0.72 * h;
  makeRoundedBox('nightstand-body', [0.3 * h, 0.3 * h, 0.24 * h],
    [nightstandX, 0.17 * h, nightstandZ], 0xffffff, 0.72, 0.02 * h, woodTexture);
  makeRoundedBox('nightstand-top', [0.34 * h, 0.035 * h, 0.28 * h],
    [nightstandX, 0.34 * h, nightstandZ], darkWood, 0.65, 0.015 * h);
  makeRoundedBox('nightstand-drawer', [0.24 * h, 0.11 * h, 0.015 * h],
    [nightstandX, 0.24 * h, nightstandZ + 0.125 * h], 0x8a6a4e, 0.68, 0.008 * h);
  makeSphere('nightstand-knob', [0.014 * h, 0.014 * h, 0.014 * h],
    [nightstandX, 0.24 * h, nightstandZ + 0.14 * h], 0xc2a66e, 0.45);
  const nightstandBook = makeRoundedBox('nightstand-book', [0.16 * h, 0.028 * h, 0.11 * h],
    [nightstandX + 0.07 * h, 0.375 * h, nightstandZ + 0.03 * h], 0xb27e68, 0.85, 0.008 * h);
  nightstandBook.rotation.y = 0.3;
  makeCylinder('nightstand-lamp-base', 0.035 * h, 0.04 * h, 0.02 * h,
    [nightstandX - 0.08 * h, 0.37 * h, nightstandZ - 0.04 * h], darkWood, 14);
  makeCylinder('nightstand-lamp-stem', 0.008 * h, 0.008 * h, 0.11 * h,
    [nightstandX - 0.08 * h, 0.43 * h, nightstandZ - 0.04 * h], 0x9a8067, 10);
  makeCylinder('nightstand-lamp-shade', 0.035 * h, 0.062 * h, 0.075 * h,
    [nightstandX - 0.08 * h, 0.515 * h, nightstandZ - 0.04 * h], 0xf2d8a7, 18);
  const nightstandLight = new PointLight(0xffd9a0, 0.4, 2.2 * h, 2);
  nightstandLight.position.set(nightstandX - 0.08 * h, 0.52 * h, nightstandZ + 0.06 * h);
  group.add(nightstandLight);
  // Little alarm clock with a glowing face on the nightstand.
  makeRoundedBox('nightstand-clock', [0.11 * h, 0.07 * h, 0.035 * h],
    [nightstandX + 0.02 * h, 0.395 * h, nightstandZ - 0.07 * h], 0x242b31, 0.5, 0.012 * h);
  makeBox('nightstand-clock-face', [0.09 * h, 0.05 * h, 0.008 * h],
    [nightstandX + 0.02 * h, 0.395 * h, nightstandZ - 0.05 * h], 0xffd97a, 0.4,
    { emissive: 0xffc46b, emissiveIntensity: 0.85 });
  // Floor plant in the empty corner left of the headboard.
  const plantX = -2.62 * h;
  const plantZ = -0.66 * h;
  makeCylinder('floor-plant-pot', 0.115 * h, 0.09 * h, 0.22 * h,
    [plantX, 0.11 * h, plantZ], 0xb27e68, 18);
  makeCylinder('floor-plant-trunk', 0.018 * h, 0.026 * h, 0.38 * h,
    [plantX, 0.4 * h, plantZ], 0x5c4633, 10);
  for (let leaf = 0; leaf < 7; leaf += 1) {
    const angle = leaf * Math.PI * 2 / 7;
    const sprout = makeSphere(
      `floor-plant-leaf-${leaf}`,
      [0.05 * h, 0.17 * h, 0.075 * h],
      [plantX + Math.cos(angle) * 0.09 * h, (0.68 + (leaf % 3) * 0.09) * h, plantZ + Math.sin(angle) * 0.09 * h],
      leaf % 2 ? 0x62806c : 0x789076,
      0.88,
    );
    sprout.rotation.z = Math.cos(angle) * 0.42;
    sprout.rotation.x = Math.sin(angle) * 0.42;
    sprout.userData.restRotationX = sprout.rotation.x;
    sprout.userData.restRotationZ = sprout.rotation.z;
    plantLeaves.push(sprout);
  }

  // Warm string lights sagging along the back wall + hanging star
  // lanterns: the room reads finished and cozy from every orbit angle.
  const bulbMaterial = new MeshBasicMaterial({ color: 0xffd9a0, toneMapped: false });
  materials.add(bulbMaterial);
  const addBulb = (x: number, y: number, z: number, r: number) => {
    const bulb = new Mesh(new SphereGeometry(r, 10, 8), bulbMaterial);
    bulb.position.set(x, y, z);
    group.add(bulb);
    return bulb;
  };
  for (let span = 0; span < 3; span += 1) {
    const x0 = (-2.1 + span * 1.9) * h;
    const x1 = x0 + 1.9 * h;
    for (let i = 0; i <= 12; i += 1) {
      const t = i / 12;
      const sag = Math.sin(t * Math.PI) * 0.16 * h;
      addBulb(x0 + (x1 - x0) * t, 2.28 * h - sag, wallZ + 0.16 * h, 0.016 * h);
    }
  }
  for (const [lx, lz, drop] of [[-1.5, 0.7, 0.55], [1.9, 0.9, 0.7], [0.4, 1.9, 0.45], [-2.3, 1.6, 0.8]] as const) {
    makeCylinder(`lantern-cord-${lx}`, 0.004 * h, 0.004 * h, drop * h,
      [lx * h, wallH - drop * h / 2, lz * h], 0x3a3f46, 6).castShadow = false;
    const shade = new Mesh(new ConeGeometry(0.11 * h, 0.1 * h, 20),
      material(0x2e3d55, 0.7));
    shade.name = `lantern-shade-${lx}`;
    shade.position.set(lx * h, wallH - drop * h, lz * h);
    group.add(shade);
    addBulb(lx * h, wallH - drop * h - 0.05 * h, lz * h, 0.045 * h);
    addBulb(lx * h, wallH - drop * h - 0.05 * h, lz * h, 0.028 * h);
  }
  // Framed night posters flanking the window wall.
  for (const [px, py, pw, ph] of [[-1.5, 1.62, 0.5, 0.66], [2.3, 1.68, 0.44, 0.5]] as const) {
    makeRoundedBox(`poster-frame-${px}-${py}`, [pw * h, ph * h, 0.04 * h],
      [px * h, py * h, wallZ + 0.08 * h], 0x8a6a4e, 0.6, 0.02 * h);
    makeBox(`poster-art-${px}-${py}`, [(pw - 0.07) * h, (ph - 0.07) * h, 0.01 * h],
      [px * h, py * h, wallZ + 0.105 * h], 0xffffff, 0.85, {}, artworkTexture);
  }

  // Textured rug under the route and a soft contact shadow that follows Maxime.
  const rugThickness = 0.018 * h;
  const rugSurfaceOffset = LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO * h;
  makeRoundedBox('bedroom-rug', [2.1 * h, rugThickness, 1.15 * h],
    [
      0.35 * h,
      LIVE_BEDROOM_FLOOR_TOP_RATIO * h - rugThickness / 2 + rugSurfaceOffset,
      0.08 * h,
    ],
    0xffffff, 0.99, 0.018 * h, rugTexture);


  // ── Mur des souvenirs: general life memories (not live moments) ────
  // Six little framed drawings of his life: a train trip, the moon,
  // a birthday cake, his cat, music, and home. Hand-drawn canvas art
  // in the blue-night/gold palette, hung between bed and window.
  const memoryArt = (motif: string) => createTexture((context, size) => {
    const sky = context.createLinearGradient(0, 0, 0, size);
    sky.addColorStop(0, '#22365c');
    sky.addColorStop(1, '#4a5a8a');
    context.fillStyle = sky;
    context.fillRect(0, 0, size, size);
    for (let star = 0; star < 40; star += 1) {
      context.fillStyle = star % 6 === 0 ? '#ffd97a' : 'rgba(255,255,255,0.75)';
      context.fillRect((star * 97 + 21) % size, (star * 61 + 13) % (size * 0.6), 4, 4);
    }
    context.fillStyle = '#f6ead0';
    context.beginPath(); context.arc(size * 0.8, size * 0.2, 34, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#2c3d6e';
    context.beginPath(); context.arc(size * 0.86, size * 0.16, 28, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#18263f';
    context.fillRect(0, size * 0.78, size, size * 0.22);
    if (motif === 'train') {
      context.fillStyle = '#d4af5e';
      context.fillRect(0, size * 0.8, size, 6);
      context.fillStyle = '#b03a48';
      context.beginPath(); context.roundRect(size * 0.16, size * 0.52, size * 0.62, size * 0.24, 26); context.fill();
      context.fillStyle = '#ffe9a8';
      for (let win = 0; win < 4; win += 1) {
        context.beginPath();
        context.roundRect(size * (0.22 + win * 0.14), size * 0.58, size * 0.09, size * 0.1, 10);
        context.fill();
      }
      context.fillStyle = '#1c1c22';
      for (const wx of [0.28, 0.66]) {
        context.beginPath(); context.arc(size * wx, size * 0.79, 22, 0, Math.PI * 2); context.fill();
      }
    } else if (motif === 'cake') {
      context.fillStyle = '#f2d8e8';
      context.beginPath(); context.roundRect(size * 0.24, size * 0.56, size * 0.52, size * 0.22, 18); context.fill();
      context.fillStyle = '#ff9ecb';
      context.beginPath(); context.roundRect(size * 0.32, size * 0.4, size * 0.36, size * 0.18, 16); context.fill();
      for (let candle = 0; candle < 3; candle += 1) {
        const cx = size * (0.4 + candle * 0.1);
        context.fillStyle = '#7ab8ff';
        context.fillRect(cx, size * 0.28, 10, size * 0.12);
        context.fillStyle = '#ffd97a';
        context.beginPath(); context.ellipse(cx + 5, size * 0.24, 9, 15, 0, 0, Math.PI * 2); context.fill();
      }
    } else if (motif === 'cat') {
      context.fillStyle = '#e8dcc4';
      context.beginPath(); context.ellipse(size * 0.5, size * 0.62, size * 0.2, size * 0.16, 0, 0, Math.PI * 2); context.fill();
      context.beginPath(); context.arc(size * 0.5, size * 0.42, size * 0.15, 0, Math.PI * 2); context.fill();
      for (const side of [-1, 1]) {
        context.beginPath();
        context.moveTo(size * (0.5 + side * 0.13), size * 0.34);
        context.lineTo(size * (0.5 + side * 0.17), size * 0.18);
        context.lineTo(size * (0.5 + side * 0.04), size * 0.29);
        context.closePath(); context.fill();
      }
      context.fillStyle = '#2b2118';
      for (const side of [-1, 1]) {
        context.beginPath(); context.arc(size * (0.5 + side * 0.055), size * 0.42, 8, 0, Math.PI * 2); context.fill();
      }
      context.fillStyle = '#ff9ecb';
      context.beginPath(); context.ellipse(size * 0.5, size * 0.47, 9, 6, 0, 0, Math.PI * 2); context.fill();
    } else if (motif === 'music') {
      context.fillStyle = '#ffd97a';
      context.font = `700 ${size * 0.52}px system-ui, sans-serif`;
      context.textAlign = 'center';
      context.fillText('♪', size * 0.42, size * 0.72);
      context.fillStyle = '#ff9ecb';
      context.font = `700 ${size * 0.34}px system-ui, sans-serif`;
      context.fillText('♫', size * 0.68, size * 0.52);
    } else if (motif === 'home') {
      context.fillStyle = '#e8dcc4';
      context.fillRect(size * 0.28, size * 0.48, size * 0.44, size * 0.3);
      context.fillStyle = '#b03a48';
      context.beginPath();
      context.moveTo(size * 0.2, size * 0.5);
      context.lineTo(size * 0.5, size * 0.26);
      context.lineTo(size * 0.8, size * 0.5);
      context.closePath(); context.fill();
      context.fillStyle = '#ffe9a8';
      context.fillRect(size * 0.44, size * 0.6, size * 0.12, size * 0.18);
    } else {
      // Moon and stars over the rooftops: his night sky.
      context.fillStyle = '#f6ead0';
      context.beginPath(); context.arc(size * 0.5, size * 0.42, size * 0.17, 0, Math.PI * 2); context.fill();
      context.fillStyle = '#33477a';
      context.beginPath(); context.arc(size * 0.59, size * 0.36, size * 0.14, 0, Math.PI * 2); context.fill();
    }
  }, [1, 1]);
  const memoryFrames: [string, number, number, number, number][] = [
    ['train', -0.56, 1.34, 0.24, 0.3],
    ['moon', -0.27, 1.4, 0.2, 0.24],
    ['cake', -0.02, 1.32, 0.22, 0.28],
    ['cat', -0.55, 0.96, 0.2, 0.24],
    ['music', -0.28, 1.0, 0.22, 0.28],
    ['home', -0.02, 0.95, 0.2, 0.24],
  ];
  for (const [motif, fx, fy, fw, fh] of memoryFrames) {
    makeRoundedBox(`memory-frame-${motif}`, [fw * h, fh * h, 0.03 * h],
      [fx * h, fy * h, wallZ + 0.07 * h], 0xc9a24d, 0.5, 0.012 * h);
    makeBox(`memory-art-${motif}`, [(fw - 0.035) * h, (fh - 0.035) * h, 0.012 * h],
      [fx * h, fy * h, wallZ + 0.09 * h], 0xffffff, 0.85, {}, memoryArt(motif));
  }
  // String of tiny warm bulbs along the memory wall.
  for (let i = 0; i <= 10; i += 1) {
    const t = i / 10;
    addBulb((-0.68 + t * 0.8) * h,
      (1.56 - Math.sin(t * Math.PI) * 0.05) * h, wallZ + 0.1 * h, 0.011 * h);
  }

  // ── Petit chat peluche on his cushion on the rug ───────────────────
  const catX = 0.08 * h;
  const catZ = 0.5 * h;
  makeCylinder('cat-cushion', 0.17 * h, 0.19 * h, 0.055 * h, [catX, 0.03 * h, catZ], 0x54458a, 24);
  const cushionTrim = new Mesh(new TorusGeometry(0.175 * h, 0.008 * h, 8, 36),
    material(0xd4af5e, 0.45));
  cushionTrim.name = 'cat-cushion-trim';
  cushionTrim.rotation.x = Math.PI / 2;
  cushionTrim.position.set(catX, 0.058 * h, catZ);
  group.add(cushionTrim);
  const catGroup = new Group();
  catGroup.name = 'plush-cat';
  catGroup.position.set(catX, 0.055 * h, catZ);
  group.add(catGroup);
  const catPart = (
    name: string, size: [number, number, number],
    pos: [number, number, number], color: number,
  ) => {
    const mesh = new Mesh(new SphereGeometry(1, 20, 16), material(color, 0.98));
    mesh.name = name;
    mesh.scale.set(...size);
    mesh.position.set(...pos);
    mesh.castShadow = true;
    catGroup.add(mesh);
    return mesh;
  };
  const catCream = 0xf0e2cc;
  const catGinger = 0xd99a5b;
  const catBody = catPart('cat-body', [0.105 * h, 0.085 * h, 0.095 * h], [0, 0.075 * h, 0], catCream);
  catPart('cat-belly', [0.075 * h, 0.06 * h, 0.04 * h], [0, 0.06 * h, 0.07 * h], 0xfaf3e4);
  const catHead = new Group();
  catHead.name = 'cat-head-group';
  catHead.position.set(0, 0.175 * h, 0.02 * h);
  catGroup.add(catHead);
  const headMesh = new Mesh(new SphereGeometry(1, 22, 18), material(catCream, 0.98));
  headMesh.name = 'cat-head';
  headMesh.scale.set(0.085 * h, 0.078 * h, 0.078 * h);
  headMesh.castShadow = true;
  catHead.add(headMesh);
  for (const side of [-1, 1]) {
    const ear = new Mesh(new ConeGeometry(0.032 * h, 0.06 * h, 12), material(catGinger, 0.98));
    ear.name = `cat-ear-${side}`;
    ear.position.set(side * 0.055 * h, 0.075 * h, 0);
    ear.rotation.z = -side * 0.25;
    catHead.add(ear);
    const innerEar = new Mesh(new ConeGeometry(0.017 * h, 0.035 * h, 10), material(0xffb3c9, 0.98));
    innerEar.name = `cat-inner-ear-${side}`;
    innerEar.position.set(side * 0.052 * h, 0.07 * h, 0.018 * h);
    innerEar.rotation.z = -side * 0.25;
    catHead.add(innerEar);
    const eye = new Mesh(new SphereGeometry(0.011 * h, 10, 8),
      new MeshBasicMaterial({ color: 0x2b2118 }));
    eye.name = `cat-eye-${side}`;
    eye.position.set(side * 0.032 * h, 0.012 * h, 0.072 * h);
    materials.add(eye.material as MeshBasicMaterial);
    catHead.add(eye);
    const cheek = new Mesh(new SphereGeometry(1, 12, 10), material(0xffc2d4, 0.98));
    cheek.name = `cat-cheek-${side}`;
    cheek.scale.set(0.02 * h, 0.013 * h, 0.008 * h);
    cheek.position.set(side * 0.052 * h, -0.018 * h, 0.066 * h);
    catHead.add(cheek);
    const paw = catPart(`cat-paw-${side}`, [0.032 * h, 0.026 * h, 0.045 * h],
      [side * 0.055 * h, 0.025 * h, 0.085 * h], catCream);
    paw.rotation.x = 0.2;
  }
  const catNose = new Mesh(new SphereGeometry(1, 10, 8), material(0xff8fab, 0.9));
  catNose.name = 'cat-nose';
  catNose.scale.set(0.013 * h, 0.009 * h, 0.008 * h);
  catNose.position.set(0, -0.012 * h, 0.078 * h);
  catHead.add(catNose);
  // Ginger patch + tail that wags, curled around the cushion.
  catPart('cat-patch', [0.05 * h, 0.04 * h, 0.05 * h], [0.06 * h, 0.12 * h, -0.03 * h], catGinger);
  const catTail = new Group();
  catTail.name = 'cat-tail-group';
  catTail.position.set(-0.09 * h, 0.04 * h, -0.05 * h);
  catGroup.add(catTail);
  for (let seg = 0; seg < 5; seg += 1) {
    const tailSeg = new Mesh(new SphereGeometry(1, 12, 10),
      material(seg === 4 ? catGinger : catCream, 0.98));
    tailSeg.name = `cat-tail-${seg}`;
    tailSeg.scale.set(0.024 * h, 0.024 * h, 0.032 * h);
    tailSeg.position.set(-seg * 0.035 * h, Math.sin(seg * 0.7) * 0.02 * h, seg * 0.028 * h);
    catTail.add(tailSeg);
  }
  // Little gold bell collar.
  const collar = new Mesh(new TorusGeometry(0.062 * h, 0.009 * h, 8, 28),
    material(0xb03a48, 0.8));
  collar.name = 'cat-collar';
  collar.rotation.x = Math.PI / 2 - 0.25;
  collar.position.set(0, 0.125 * h, 0.025 * h);
  catGroup.add(collar);
  const bell = new Mesh(new SphereGeometry(0.016 * h, 12, 10),
    new MeshBasicMaterial({ color: 0xffd97a, toneMapped: false }));
  bell.name = 'cat-bell';
  bell.position.set(0, 0.1 * h, 0.09 * h);
  materials.add(bell.material as MeshBasicMaterial);
  catGroup.add(bell);

  // ── Goûter cart: he cooks facing the viewers ───────────────────────
  const cartX = -0.2 * h;
  const cartZ = 0.68 * h;
  makeRoundedBox('snack-cart-body', [0.52 * h, 0.34 * h, 0.34 * h],
    [cartX, 0.24 * h, cartZ], 0x3d5878, 0.8, 0.03 * h, fabricTexture);
  makeRoundedBox('snack-cart-top', [0.58 * h, 0.035 * h, 0.4 * h],
    [cartX, 0.43 * h, cartZ], 0xffffff, 0.6, 0.015 * h, woodTexture);
  makeRoundedBox('snack-cart-door', [0.4 * h, 0.22 * h, 0.02 * h],
    [cartX, 0.24 * h, cartZ + 0.175 * h], 0x2c4562, 0.8, 0.015 * h);
  makeSphere('snack-cart-knob', [0.016 * h, 0.016 * h, 0.016 * h],
    [cartX + 0.15 * h, 0.24 * h, cartZ + 0.19 * h], 0xd4af5e, 0.4);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    makeSphere(`snack-cart-wheel-${sx}-${sz}`, [0.035 * h, 0.035 * h, 0.035 * h],
      [cartX + sx * 0.2 * h, 0.035 * h, cartZ + sz * 0.12 * h], 0x2c333c, 0.5);
  }
  // Kettle with steam, mugs, cookie jar and a cake stand on top.
  makeSphere('kettle-body', [0.075 * h, 0.065 * h, 0.075 * h],
    [cartX - 0.16 * h, 0.51 * h, cartZ], 0xb8c2ca, 0.3);
  makeCylinder('kettle-lid', 0.035 * h, 0.045 * h, 0.03 * h,
    [cartX - 0.16 * h, 0.575 * h, cartZ], 0x8a949c, 14);
  const spout = makeCylinder('kettle-spout', 0.014 * h, 0.022 * h, 0.09 * h,
    [cartX - 0.245 * h, 0.53 * h, cartZ], 0xb8c2ca, 10);
  spout.rotation.z = 0.8;
  const kettleHandle = new Mesh(new TorusGeometry(0.05 * h, 0.009 * h, 8, 24, Math.PI),
    material(0x2c333c, 0.6));
  kettleHandle.name = 'kettle-handle';
  kettleHandle.position.set(cartX - 0.16 * h, 0.56 * h, cartZ);
  group.add(kettleHandle);
  for (const [mx, color] of [[0.02, 0xb03a48], [0.13, 0x54458a]] as const) {
    makeCylinder(`snack-mug-${mx}`, 0.032 * h, 0.028 * h, 0.06 * h,
      [cartX + mx * h, 0.478 * h, cartZ + 0.08 * h], color, 16);
    makeCylinder(`snack-mug-drink-${mx}`, 0.028 * h, 0.028 * h, 0.008 * h,
      [cartX + mx * h, 0.508 * h, cartZ + 0.08 * h], 0x6b4226, 16);
  }
  makeCylinder('cookie-jar', 0.055 * h, 0.055 * h, 0.11 * h,
    [cartX + 0.2 * h, 0.503 * h, cartZ - 0.07 * h], 0xcfe4f2, 18);
  for (let cookie = 0; cookie < 4; cookie += 1) {
    const biscuit = makeCylinder(`cookie-${cookie}`, 0.032 * h, 0.032 * h, 0.012 * h,
      [cartX + 0.2 * h, (0.468 + cookie * 0.02) * h, cartZ - 0.07 * h], 0xc98d4e, 14);
    biscuit.rotation.y = cookie * 0.7;
  }
  makeCylinder('cookie-jar-lid', 0.06 * h, 0.06 * h, 0.02 * h,
    [cartX + 0.2 * h, 0.568 * h, cartZ - 0.07 * h], 0xd4af5e, 18);
  makeCylinder('cake-stand', 0.02 * h, 0.05 * h, 0.05 * h,
    [cartX - 0.02 * h, 0.473 * h, cartZ - 0.09 * h], 0xf3efe6, 16);
  makeCylinder('cake-plate', 0.085 * h, 0.085 * h, 0.012 * h,
    [cartX - 0.02 * h, 0.5 * h, cartZ - 0.09 * h], 0xf3efe6, 20);
  makeCylinder('snack-cake', 0.065 * h, 0.065 * h, 0.05 * h,
    [cartX - 0.02 * h, 0.53 * h, cartZ - 0.09 * h], 0xf2d8e8, 20);
  makeSphere('snack-cake-cherry', [0.018 * h, 0.018 * h, 0.018 * h],
    [cartX - 0.02 * h, 0.565 * h, cartZ - 0.09 * h], 0xd64545, 0.35);
  // Steam wisps above the kettle, animated in updateLife.
  const steamCanvas = document.createElement('canvas');
  steamCanvas.width = 128;
  steamCanvas.height = 128;
  const steamContext = steamCanvas.getContext('2d');
  if (steamContext) {
    const gradient = steamContext.createRadialGradient(64, 64, 4, 64, 64, 60);
    gradient.addColorStop(0, 'rgba(255,255,255,0.85)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    steamContext.fillStyle = gradient;
    steamContext.fillRect(0, 0, 128, 128);
  }
  const steamTexture = new CanvasTexture(steamCanvas);
  steamTexture.colorSpace = SRGBColorSpace;
  textures.add(steamTexture);
  const steamSprites: Sprite[] = [];
  for (let i = 0; i < 5; i += 1) {
    const steamMaterial = new SpriteMaterial({
      map: steamTexture, transparent: true, depthWrite: false, opacity: 0.3,
    });
    const steam = new Sprite(steamMaterial);
    steam.name = `kettle-steam-${i}`;
    steam.scale.set(0.09 * h, 0.09 * h, 1);
    steam.position.set(cartX - 0.16 * h, 0.62 * h, cartZ);
    group.add(steam);
    steamSprites.push(steam);
  }
  animateLife = (elapsedSeconds, activity) => {
    // Plush cat: breathing, tail wag, head tilt; livelier when he
    // comes to cuddle it.
    const cuddling = activity === 'cat';
    const breathe = 1 + Math.sin(elapsedSeconds * (cuddling ? 3.2 : 1.6)) * 0.02;
    catBody.scale.set(0.105 * h * breathe, 0.085 * h * breathe, 0.095 * h);
    catTail.rotation.y = Math.sin(elapsedSeconds * (cuddling ? 5 : 2.2)) * 0.35;
    catHead.rotation.z = Math.sin(elapsedSeconds * 0.9) * (cuddling ? 0.16 : 0.07);
    catHead.rotation.y = Math.sin(elapsedSeconds * 0.55) * 0.18;
    catGroup.position.y = 0.055 * h + (cuddling
      ? Math.abs(Math.sin(elapsedSeconds * 4)) * 0.012 * h : 0);
    // Kettle steam rises in a loop, stronger while he cooks.
    const cooking = activity === 'cooking';
    steamSprites.forEach((steam, index) => {
      const phase = (elapsedSeconds * (cooking ? 0.55 : 0.3) + index / steamSprites.length) % 1;
      steam.position.y = (0.62 + phase * 0.22) * h;
      steam.position.x = cartX - 0.16 * h + Math.sin(elapsedSeconds * 2 + index * 2.1) * 0.018 * h * phase;
      const scale = (0.06 + phase * 0.09) * h;
      steam.scale.set(scale, scale, 1);
      (steam.material as SpriteMaterial).opacity =
        (cooking ? 0.55 : 0.28) * Math.sin(phase * Math.PI);
    });
  };

  // ── Seasonal decorations (automatic by Europe/Paris date) ──────────
  // ?season=christmas etc. forces a season, for previews/screenshots.
  const seasonOverride = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('season') : null;
  const season: LiveSeason = (['christmas', 'halloween', 'valentine', 'spring', 'summer', 'autumn', 'none'] as const)
    .includes(seasonOverride as LiveSeason)
    ? (seasonOverride as LiveSeason) : seasonForDate();
  const glowSphere = (name: string, r: number, pos: [number, number, number], color: number) => {
    const mesh = new Mesh(new SphereGeometry(r, 12, 10),
      new MeshBasicMaterial({ color }));
    mesh.name = name;
    mesh.position.set(...pos);
    materials.add(mesh.material as MeshBasicMaterial);
    group.add(mesh);
    return mesh;
  };
  if (season === 'christmas') {
    // Dense, natural Christmas tree: layered drooping branches (many
    // small cones angled outward and down, varied greens) over a dark
    // inner core, warm string lights spiralling up, gold/red baubles
    // with caps, a glowing star, ribboned gifts and a tree skirt.
    const tx = -0.18 * h; const tz = -0.52 * h;
    makeCylinder('christmas-skirt', 0.34 * h, 0.38 * h, 0.025 * h, [tx, 0.013 * h, tz], 0x8a2432, 28);
    const skirtTrim = new Mesh(new TorusGeometry(0.36 * h, 0.01 * h, 8, 40),
      material(0xd4af5e, 0.45));
    skirtTrim.name = 'christmas-skirt-trim';
    skirtTrim.rotation.x = Math.PI / 2;
    skirtTrim.position.set(tx, 0.026 * h, tz);
    group.add(skirtTrim);
    makeCylinder('christmas-trunk', 0.032 * h, 0.05 * h, 0.3 * h, [tx, 0.15 * h, tz], 0x5a4030);
    makeCylinder('christmas-pot', 0.13 * h, 0.095 * h, 0.16 * h, [tx, 0.08 * h, tz], 0x7a2e22);
    const potRim = new Mesh(new TorusGeometry(0.128 * h, 0.014 * h, 8, 28),
      material(0xd4af5e, 0.45));
    potRim.name = 'christmas-pot-rim';
    potRim.rotation.x = Math.PI / 2;
    potRim.position.set(tx, 0.16 * h, tz);
    group.add(potRim);
    // Dark inner core so no gaps show through the branches.
    const core = new Mesh(new ConeGeometry(0.27 * h, 1.02 * h, 18), material(0x14351f, 0.98));
    core.name = 'christmas-core';
    core.position.set(tx, 0.66 * h, tz);
    group.add(core);
    const greens = [0x1e5c38, 0x256b42, 0x2c7a4a, 0x1a4f30, 0x35855a];
    // Branch tiers: each branch is a flattened cone pointing outward
    // and drooping, with a lighter tip cone. Deterministic pseudo-
    // random jitter keeps it organic but stable between frames.
    let branchIndex = 0;
    for (let tier = 0; tier < 8; tier += 1) {
      const t = tier / 7;
      const tierY = (0.3 + t * 0.78) * h;
      const tierRadius = (0.3 - t * 0.2) * h;
      const branches = 11 - Math.floor(t * 4);
      for (let b = 0; b < branches; b += 1) {
        const jitter = Math.sin(branchIndex * 12.9898) * 0.5;
        const angle = (b / branches) * Math.PI * 2 + tier * 0.42 + jitter * 0.14;
        const length = (0.3 - t * 0.13) * h * (1 + jitter * 0.12);
        const branch = new Mesh(
          new ConeGeometry(0.075 * h * (1 - t * 0.35), length, 9),
          material(greens[branchIndex % greens.length]!, 0.95),
        );
        branch.name = `christmas-branch-${branchIndex}`;
        const baseR = tierRadius * 0.45;
        branch.position.set(
          tx + Math.cos(angle) * (baseR + length * 0.32),
          tierY - length * 0.1,
          tz + Math.sin(angle) * (baseR + length * 0.32),
        );
        // Cone points +Y by default: tilt it outward and drooping.
        branch.rotation.set(Math.sin(angle) * 1.85, 0, -Math.cos(angle) * 1.85);
        branch.scale.z = 0.72;
        branch.castShadow = true;
        group.add(branch);
        const tip = new Mesh(
          new ConeGeometry(0.042 * h * (1 - t * 0.3), length * 0.45, 8),
          material(greens[(branchIndex + 2) % greens.length]!, 0.95),
        );
        tip.name = `christmas-branch-tip-${branchIndex}`;
        tip.position.set(
          tx + Math.cos(angle) * (baseR + length * 0.72),
          tierY - length * 0.24,
          tz + Math.sin(angle) * (baseR + length * 0.72),
        );
        tip.rotation.copy(branch.rotation);
        tip.scale.z = 0.7;
        group.add(tip);
        branchIndex += 1;
      }
    }
    // Warm string lights spiralling up the tree.
    for (let i = 0; i < 90; i += 1) {
      const t = i / 90;
      const angle = t * Math.PI * 9;
      const radius = (0.31 - t * 0.21) * h;
      glowSphere(`christmas-light-${i}`, 0.011 * h,
        [tx + Math.cos(angle) * radius, (0.28 + t * 0.84) * h, tz + Math.sin(angle) * radius],
        i % 5 === 0 ? 0xffb3c9 : 0xffd9a0);
    }
    // Gold and red baubles with little caps, hung on the outer branches.
    const baubleColors = [0xd4af5e, 0xc23b4e, 0xf2d38a, 0x8a2432, 0xe8e2d4];
    for (let i = 0; i < 46; i += 1) {
      const t = ((i * 37) % 100) / 100;
      const angle = i * 2.39996; // golden angle spread
      const radius = (0.3 - t * 0.2) * h;
      const bx = tx + Math.cos(angle) * radius;
      const by = (0.3 + t * 0.76) * h;
      const bz = tz + Math.sin(angle) * radius;
      const bauble = glowSphere(`christmas-bauble-${i}`, (0.02 - t * 0.006) * h,
        [bx, by, bz], baubleColors[i % baubleColors.length]!);
      bauble.material = material(baubleColors[i % baubleColors.length]!, 0.22) as unknown as MeshBasicMaterial;
      makeCylinder(`christmas-bauble-cap-${i}`, 0.007 * h, 0.007 * h, 0.014 * h,
        [bx, by + 0.022 * h, bz], 0xd4af5e, 8);
    }
    // Glowing five-point star on top.
    const starGroup = new Group();
    starGroup.name = 'christmas-star-group';
    starGroup.position.set(tx, 1.24 * h, tz);
    group.add(starGroup);
    const starMaterial = new MeshBasicMaterial({ color: 0xffd97a, toneMapped: false });
    materials.add(starMaterial);
    const starCore = new Mesh(new SphereGeometry(0.032 * h, 14, 10), starMaterial);
    starCore.name = 'christmas-star';
    starCore.scale.z = 0.45;
    starGroup.add(starCore);
    for (let point = 0; point < 5; point += 1) {
      const angle = point * Math.PI * 2 / 5 - Math.PI / 2;
      const spike = new Mesh(new ConeGeometry(0.02 * h, 0.085 * h, 8), starMaterial);
      spike.name = `christmas-star-point-${point}`;
      spike.position.set(Math.cos(angle) * 0.055 * h, -Math.sin(angle) * 0.055 * h, 0);
      spike.rotation.z = angle + Math.PI / 2;
      spike.scale.z = 0.45;
      starGroup.add(spike);
    }
    const starGlow = new PointLight(0xffd9a0, 0.5, 1.6 * h, 2);
    starGlow.position.set(tx, 1.24 * h, tz + 0.1 * h);
    group.add(starGlow);
    // Ribboned gifts on the skirt + garland along the window frame.
    const giftSpecs: [number, number, number, number, number][] = [
      [0.26, 0.12, 0.17, 0.12, 0xb03a48],
      [-0.24, 0.18, 0.13, 0.1, 0x2e6b8a],
      [0.04, 0.32, 0.11, 0.09, 0x54458a],
      [-0.05, -0.3, 0.12, 0.09, 0x256b42],
    ];
    giftSpecs.forEach(([gx, gz, gw, gh, color], i) => {
      makeRoundedBox(`gift-${i + 1}`, [gw * h, gh * h, gw * h],
        [tx + gx * h, gh * h / 2 + 0.02 * h, tz + gz * h], color, 0.7, 0.012 * h);
      makeBox(`gift-ribbon-a-${i + 1}`, [(gw + 0.006) * h, (gh + 0.006) * h, 0.028 * h],
        [tx + gx * h, gh * h / 2 + 0.02 * h, tz + gz * h], 0xd4af5e, 0.45);
      makeBox(`gift-ribbon-b-${i + 1}`, [0.028 * h, (gh + 0.006) * h, (gw + 0.006) * h],
        [tx + gx * h, gh * h / 2 + 0.02 * h, tz + gz * h], 0xd4af5e, 0.45);
      makeSphere(`gift-bow-${i + 1}`, [0.03 * h, 0.016 * h, 0.03 * h],
        [tx + gx * h, (gh + 0.035) * h, tz + gz * h], 0xffd97a, 0.5);
    });
    for (let i = 0; i < 14; i += 1) {
      const x = windowX - winW / 2 + (i / 13) * winW;
      glowSphere(`window-garland-${i}`, 0.014 * h,
        [x, winTop + 0.05 * h - Math.sin((i / 13) * Math.PI) * 0.05 * h, wallZ + 0.09 * h],
        baubleColors[i % baubleColors.length]!);
    }
  } else if (season === 'halloween') {
    const px = 1.95 * h; const pz = 0.25 * h;
    makeSphere('pumpkin', [0.16 * h, 0.13 * h, 0.16 * h], [px, 0.12 * h, pz], 0xd97a26, 0.7);
    makeCylinder('pumpkin-stem', 0.02 * h, 0.028 * h, 0.07 * h, [px, 0.27 * h, pz], 0x3d5a2a);
    glowSphere('pumpkin-glow', 0.05 * h, [px, 0.13 * h, pz + 0.13 * h], 0xffc46b);
    for (let i = 0; i < 12; i += 1) {
      glowSphere(`halloween-garland-${i}`, 0.013 * h,
        [windowX - winW / 2 + (i / 11) * winW, winTop + 0.04 * h, wallZ + 0.09 * h],
        i % 2 ? 0xff9a3d : 0x8a6bff);
    }
  } else if (season === 'valentine' || season === 'spring' || season === 'summer' || season === 'autumn') {
    const colors = season === 'valentine' ? [0xff7aa8, 0xffb3c9, 0xffffff]
      : season === 'spring' ? [0xffc2d4, 0xfff3a0, 0xb8e6a0]
        : season === 'summer' ? [0xffd97a, 0xff9a3d, 0x7ab8ff]
          : [0xd97a26, 0xb03a48, 0xc9a24d];
    for (let i = 0; i < 14; i += 1) {
      const x = windowX - winW / 2 + (i / 13) * winW;
      glowSphere(`season-garland-${i}`, 0.016 * h,
        [x, winTop + 0.05 * h - Math.sin((i / 13) * Math.PI) * 0.05 * h, wallZ + 0.09 * h],
        colors[i % colors.length]!);
    }
    // Little seasonal plant on the nightstand gap.
    makeCylinder('season-pot', 0.055 * h, 0.045 * h, 0.08 * h, [-0.56 * h, 0.34 * h, -0.55 * h], 0xb0704f);
    for (let i = 0; i < 7; i += 1) {
      glowSphere(`season-flower-${i}`, 0.024 * h,
        [(-0.56 + Math.cos(i * 2.4) * 0.045) * h, (0.42 + (i % 3) * 0.025) * h, (-0.55 + Math.sin(i * 2.4) * 0.045) * h],
        colors[i % colors.length]!);
    }
  }

  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 256;
  shadowCanvas.height = 128;
  const shadowContext = shadowCanvas.getContext('2d');
  if (shadowContext) {
    const gradient = shadowContext.createRadialGradient(128, 64, 7, 128, 64, 64);
    gradient.addColorStop(0, 'rgba(24, 27, 34, 0.46)');
    gradient.addColorStop(0.55, 'rgba(24, 27, 34, 0.24)');
    gradient.addColorStop(1, 'rgba(27, 31, 38, 0)');
    shadowContext.fillStyle = gradient;
    shadowContext.fillRect(0, 0, 256, 128);
  }
  const shadowTexture = new CanvasTexture(shadowCanvas);
  shadowTexture.colorSpace = SRGBColorSpace;
  textures.add(shadowTexture);
  const shadowMaterial = new MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
  materials.add(shadowMaterial);
  const avatarShadow = new Mesh(new PlaneGeometry(0.52 * h, 0.3 * h), shadowMaterial);
  avatarShadow.name = 'avatar-contact-shadow';
  avatarShadow.rotation.x = -Math.PI / 2;
  avatarShadow.position.set(walkStartX, (LIVE_BEDROOM_FLOOR_TOP_RATIO + LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO + 0.004) * h, walkStartZ);
  avatarShadow.renderOrder = 1;
  group.add(avatarShadow);

  return {
    group,
    keyboardKeys,
    plantLeaves,
    sleepCover,
    updateMonitor,
    updateLife: (elapsedSeconds, activity) => animateLife?.(elapsedSeconds, activity),
    setWeather,
    avatarShadow,
    dispose: () => {
      group.traverse((object) => {
        if (object instanceof Mesh) object.geometry.dispose();
      });
      zzzMaterial.dispose();
      materials.forEach((item) => item.dispose());
      textures.forEach((item) => item.dispose());
      materialCache.clear();
    },
  };
}

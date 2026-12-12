import {
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  MeshBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  SphereGeometry,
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
  updateMonitor: (elapsedSeconds: number, streamIsActive: boolean) => void;
  setWeather: (weather: LiveWeather) => void;
  avatarShadow: Mesh;
  dispose: () => void;
}

export const LIVE_BEDROOM_DESK_X_RATIO = 1.38;
export const LIVE_BEDROOM_WINDOW_DISTANCE_RATIO = 0.82;
export const LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO = 0.16;
export const LIVE_BEDROOM_DESK_STAND_Z_RATIO = -0.12;
// Chair pulled out in front-left of the desk (not beside it at desk depth),
// so the desk corner, the chair and the standing spot stay separate.
export const LIVE_BEDROOM_CHAIR_Z_RATIO = -0.4;
export const LIVE_BEDROOM_FLOOR_TOP_RATIO = -0.01;
export const LIVE_BEDROOM_WINDOW_WALL_Z_RATIO = -0.92;
export const LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO = LIVE_BEDROOM_WINDOW_WALL_Z_RATIO + 0.12;
export const LIVE_BEDROOM_WINDOW_BODY_CLEARANCE_RATIO = 0.2;
export const LIVE_BEDROOM_WINDOW_STANDOFF_RATIO = 0.35;
export const LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO =
  LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO + LIVE_BEDROOM_WINDOW_STANDOFF_RATIO;
export const LIVE_BEDROOM_CHAIR_SEAT_HEIGHT_RATIO = 0.27;
export const LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO = 0.002;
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
  const rugTexture = createTexture((context, size) => {
    context.fillStyle = '#8a7f72';
    context.fillRect(0, 0, size, size);
    context.strokeStyle = '#e8dcc42b';
    context.lineWidth = 1;
    for (let y = 0; y < size; y += 5) {
      context.beginPath();
      context.moveTo(0, y + 0.5);
      context.lineTo(size, y + 0.5);
      context.stroke();
    }
    context.strokeStyle = '#5a4f4233';
    for (let x = 0; x < size; x += 5) {
      context.beginPath();
      context.moveTo(x + 0.5, 0);
      context.lineTo(x + 0.5, size);
      context.stroke();
    }
  }, [2, 1.5]);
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
  shell(makeBox('bedroom-floor', [roomW, 0.09 * h, roomD], [0, -0.055 * h, floorCenterZ], 0xffffff, 0.88, {}, woodTexture));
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
  // Smaller upholstered chair set back from the avatar so its silhouette remains clear.
  const chairX = deskX - 0.48 * h;
  const chairZ = LIVE_BEDROOM_CHAIR_Z_RATIO * h;
  const chairSeatY = LIVE_BEDROOM_CHAIR_SEAT_HEIGHT_RATIO * h;
  const chairFabric = 0x66788a;
  makeRoundedBox('desk-chair-seat', [0.27 * h, 0.05 * h, 0.25 * h],
    [chairX, chairSeatY, chairZ], chairFabric, 0.95, 0.045 * h, fabricTexture);
  makeCylinder('desk-chair-post', 0.035 * h, 0.045 * h, 0.16 * h,
    [chairX, 0.17 * h, chairZ], 0x555a5d, 18);
  makeCylinder('desk-chair-base', 0.11 * h, 0.11 * h, 0.035 * h,
    [chairX, 0.07 * h, chairZ], 0x555a5d, 20);
  for (let spoke = 0; spoke < 5; spoke += 1) {
    const angle = spoke * Math.PI * 2 / 5;
    const x = Math.sin(angle);
    const z = Math.cos(angle);
    const bar = makeRoundedBox(
      `desk-chair-spoke-${spoke}`,
      [0.02 * h, 0.02 * h, 0.2 * h],
      [chairX + x * 0.085 * h, 0.07 * h, chairZ + z * 0.085 * h],
      0x555a5d,
      0.6,
      0.01 * h,
    );
    bar.rotation.y = angle;
    makeSphere(`desk-chair-caster-${spoke}`, [0.018 * h, 0.014 * h, 0.018 * h],
      [chairX + x * 0.18 * h, 0.03 * h, chairZ + z * 0.18 * h], 0x62696a, 0.48);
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
  let previousMonitorMode = false;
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
  const updateMonitor = (elapsedSeconds: number, streamIsActive: boolean) => {
    if (!Number.isFinite(elapsedSeconds)) return;
    // Per-frame hooks (the only ones the scene gets): bob the sleep
    // Zzz and animate the window sky.
    animateSleepZzz?.(elapsedSeconds);
    tickWeather(elapsedSeconds);
    if (!monitorContext) return;
    if (streamIsActive === previousMonitorMode && elapsedSeconds - lastMonitorFrame < 1 / 12) return;
    previousMonitorMode = streamIsActive;
    lastMonitorFrame = elapsedSeconds;
    const context = monitorContext;
    if (streamIsActive) {
      drawStream(context, elapsedSeconds);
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
  updateMonitor(0, false);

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
    addBulb(lx * h, wallH - drop * h - 0.05 * h, lz * h, 0.045 * h);
    addBulb(lx * h, wallH - drop * h - 0.05 * h, lz * h, 0.028 * h);
  }
  // Framed night posters flanking the window wall.
  for (const [px, py, pw, ph] of [[-1.5, 1.62, 0.5, 0.66], [-0.28, 1.05, 0.4, 0.52], [2.3, 1.68, 0.44, 0.5]] as const) {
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
  avatarShadow.position.set(walkStartX, LIVE_BEDROOM_FLOOR_TOP_RATIO * h + 0.004 * h, walkStartZ);
  avatarShadow.renderOrder = 1;
  group.add(avatarShadow);

  return {
    group,
    keyboardKeys,
    plantLeaves,
    sleepCover,
    updateMonitor,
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

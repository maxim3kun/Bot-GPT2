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
  Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export interface LiveBedroomScene {
  group: Group;
  keyboardKeys: Mesh[];
  plantLeaves: Mesh[];
  sleepCover: Mesh;
  updateMonitor: (elapsedSeconds: number, gameIsActive: boolean) => void;
  avatarShadow: Mesh;
  dispose: () => void;
}

export const LIVE_BEDROOM_DESK_X_RATIO = 1.38;
export const LIVE_BEDROOM_WINDOW_DISTANCE_RATIO = 0.82;
export const LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO = 0.16;
export const LIVE_BEDROOM_DESK_STAND_Z_RATIO = -0.12;
export const LIVE_BEDROOM_CHAIR_Z_RATIO = -0.52;
export const LIVE_BEDROOM_FLOOR_TOP_RATIO = -0.01;
export const LIVE_BEDROOM_WINDOW_WALL_Z_RATIO = -0.92;
export const LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO = LIVE_BEDROOM_WINDOW_WALL_Z_RATIO + 0.12;
export const LIVE_BEDROOM_WINDOW_BODY_CLEARANCE_RATIO = 0.2;
export const LIVE_BEDROOM_WINDOW_STANDOFF_RATIO = 0.35;
export const LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO =
  LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO + LIVE_BEDROOM_WINDOW_STANDOFF_RATIO;
export const LIVE_BEDROOM_CHAIR_SEAT_HEIGHT_RATIO = 0.27;
export const LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO = 0.002;
// Room layout (avatar-height units, back wall z=-0.92, window centred
// x=0.56 spanning 0.12..1.00): bed against the solid left stretch of
// back wall, window clear in the middle, desk right, bookcase far
// right. Nothing overlaps; the front lane (z>=-0.1) stays open.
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
  const deskZ = -0.52 * h;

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

  // Recessed window, frame, muntins and a quiet evening view.
  makeBox('window-night-glass', [winW - 0.08 * h, winH - 0.08 * h, 0.025 * h],
    [windowX, winY, wallZ + 0.12 * h], 0xffffff, 0.28, { emissive: 0x273c4a, emissiveIntensity: 0.28 }, artworkTexture);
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
  const monitorX = deskX + 0.23 * h;
  makeRoundedBox('desk-monitor-base', [0.18 * h, 0.02 * h, 0.09 * h], [monitorX, deskY + 0.045 * h, deskZ - 0.1 * h], darkWood, 0.7, 0.01 * h);
  makeRoundedBox('desk-monitor-stand', [0.025 * h, 0.11 * h, 0.025 * h], [monitorX, deskY + 0.105 * h, deskZ - 0.11 * h], 0x555958, 0.55, 0.009 * h);
  makeRoundedBox('desk-monitor', [0.28 * h, 0.18 * h, 0.035 * h], [monitorX, deskY + 0.21 * h, deskZ - 0.12 * h], 0x242b31, 0.3, 0.018 * h);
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
  const monitorScreen = new Mesh(new PlaneGeometry(0.25 * h, 0.15 * h), monitorGlow);
  monitorScreen.name = 'monitor-screen';
  monitorScreen.position.set(monitorX, deskY + 0.21 * h, deskZ - 0.098 * h);
  group.add(monitorScreen);
  let previousMonitorMode = false;
  let lastMonitorFrame = -Infinity;
  const updateMonitor = (elapsedSeconds: number, gameIsActive: boolean) => {
    if (!monitorContext || !Number.isFinite(elapsedSeconds)) return;
    if (gameIsActive === previousMonitorMode && elapsedSeconds - lastMonitorFrame < 1 / 12) return;
    previousMonitorMode = gameIsActive;
    lastMonitorFrame = elapsedSeconds;
    const context = monitorContext;
    context.fillStyle = gameIsActive ? '#101522' : '#263641';
    context.fillRect(0, 0, monitorCanvas.width, monitorCanvas.height);
    context.fillStyle = '#22c8c2';
    context.fillRect(20, 20, 42, 7);
    context.fillStyle = '#c8d5d7';
    context.font = 'bold 18px system-ui, sans-serif';
    context.fillText(gameIsActive ? 'PIXEL DASH' : 'MAXIME · BUREAU', 20, 52);
    context.fillStyle = '#82959b';
    context.font = '12px system-ui, sans-serif';
    context.fillText(gameIsActive ? `SCORE  ${Math.floor(elapsedSeconds * 17) % 999}` : 'Prêt quand tu veux.', 20, 72);

    if (gameIsActive) {
      const fieldTop = 91;
      context.fillStyle = '#172437';
      context.fillRect(20, fieldTop, 472, 174);
      context.strokeStyle = '#2f5364';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(20, fieldTop + 135);
      context.lineTo(492, fieldTop + 135);
      context.stroke();
      for (let star = 0; star < 14; star += 1) {
        const x = (star * 79 + 35 + elapsedSeconds * (12 + star % 4)) % 460;
        const y = fieldTop + 18 + (star * 31) % 102;
        context.fillStyle = star % 3 === 0 ? '#f5c875' : '#9ebdca';
        context.fillRect(26 + x, y, 3, 3);
      }
      const playerX = 238 + Math.sin(elapsedSeconds * 1.3) * 82;
      const playerY = fieldTop + 140;
      context.fillStyle = '#24c9c4';
      context.beginPath();
      context.moveTo(playerX, playerY - 15);
      context.lineTo(playerX - 12, playerY + 9);
      context.lineTo(playerX + 12, playerY + 9);
      context.closePath();
      context.fill();
      const obstacleX = 256 + Math.sin(elapsedSeconds * 0.85 + 1.1) * 150;
      context.fillStyle = '#f18b73';
      context.fillRect(obstacleX - 7, fieldTop + 25, 14, 14);
    } else {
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
    }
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
  const shelfZ = -0.61 * h;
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
  const sleepCover = makeRoundedBox(
    'sleep-duvet',
    [0.5 * h, 0.035 * h, bedW - 0.04 * h],
    [bedX + 0.34 * h, 0.4 * h, bedZ],
    0x7d93a8,
    0.96,
    0.045 * h,
    fabricTexture,
  );
  sleepCover.visible = false;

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
    avatarShadow,
    dispose: () => {
      group.traverse((object) => {
        if (object instanceof Mesh) object.geometry.dispose();
      });
      materials.forEach((item) => item.dispose());
      textures.forEach((item) => item.dispose());
      materialCache.clear();
    },
  };
}

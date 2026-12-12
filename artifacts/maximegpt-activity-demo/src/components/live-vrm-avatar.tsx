import { useEffect, useRef, useState } from 'react';
import {
  ACESFilmicToneMapping,
  AmbientLight,
  AnimationMixer,
  Box3,
  Color,
  DirectionalLight,
  Fog,
  Euler,
  HemisphereLight,
  LinearFilter,
  LinearMipmapLinearFilter,
  LoopRepeat,
  Mesh,
  MathUtils,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import type { AnimationAction } from 'three';
import type { LiveAvatarModelMode } from './live-avatar-model';
import {
  LIVE_BEDROOM_BED_APPROACH_X_RATIO,
  LIVE_BEDROOM_BED_APPROACH_Z_RATIO,
  LIVE_BEDROOM_BED_SLEEP_ROOT_X_RATIO,
  LIVE_BEDROOM_BED_SLEEP_Y_RATIO,
  LIVE_BEDROOM_BED_X_RATIO,
  LIVE_BEDROOM_BED_Z_RATIO,
  LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO,
  LIVE_BEDROOM_DESK_STAND_Z_RATIO,
  LIVE_BEDROOM_FLOOR_TOP_RATIO,
  createLiveBedroomScene,
  LIVE_BEDROOM_CAMERA_SPOT,
  LIVE_BEDROOM_DESK_X_RATIO,
  LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO,
  LIVE_BEDROOM_WINDOW_DISTANCE_RATIO,
  LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO,
  type LiveBedroomScene,
} from './live-bedroom-scene';
import {
  createRoomAutonomy,
  createRoomRouteMotion,
  type RoomActivity,
} from './live-room-autonomy';
import {
  capturePlantedFootStart,
  createFootLockState,
  getSwingFootTargetToLanding,
  solveGroundedLeg,
  updateFootLock,
} from './live-foot-ik';
import {
  applyRetargetedWalkAnimation,
  createQuadraticRoomRoute,
  getRoomWalkFootPhase,
  getRoomWalkPose,
  roomFootLandingPoint,
  roomRouteLength,
  roomRouteHeadingAtProgress,
  roomWalkCyclesForSegmentDistance,
  roomWalkStrideScale,
  ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO,
  roomWalkStrideLengthForSegment,
  advanceSharedWalk,
  ARM_REST_Z,
  sleepPoseAt,
  predictedSharedPosition,
  ROOM_WALK_CYCLE_SECONDS,
  roomRoutePointAtProgress,
  planRoomWalkPath,
  pushOutOfRoomObstacles,
  routeProgressFromPosition,
  type RoomObstacle,
  type RoomRoutePoint,
} from './live-room-gait';
import { retargetJointRotation, shouldRetargetIdleBone } from './live-motion-retarget';
import { fallbackWeather, fetchLiveWeather, type LiveWeather } from './live-weather';
// Served as a static asset (not bundled): the optimized VRM lives in
// artifacts/api-server/public/activity/assets/avatar.vrm so Railway ships it
// with the prebuilt Activity. VITE_AVATAR_VRM_URL can override the location.
const avatarUrl = (import.meta.env.VITE_AVATAR_VRM_URL ?? '/activity/assets/avatar.vrm').trim();
import motionPackUrl from '../assets/animations/cc0-humanoid-motions.glb?url';

export interface LiveMoveRequest { xRatio: number; yRatio: number; at: number }
/** Server-shared companion position (avatar-height units), updated by polling. */
export interface LiveSharedPosition {
  x: number; z: number; heading: number; moving: boolean; receivedAt: number;
  vx?: number; vz?: number;
  waypoint?: { x: number; z: number } | null;
  activity?: string;
  travelling?: boolean;
  sleeping?: boolean;
}
export interface LiveCameraOrbit {
  azimuth: number;
  elevation: number;
  zoom: number;
  /** Truman-Show fixed cameras: focus point in avatar-height units. */
  focusX?: number;
  focusZ?: number;
  /** 0 = follow the companion (free camera), 1 = fixed focus. */
  focusBlend?: number;
}

interface LiveVrmAvatarProps {
  mode: LiveAvatarModelMode;
  audioLevel: number;
  blinking: boolean;
  happy?: boolean;
  /** Pause wandering (sleeping, being fed/petted, talking). */
  wanderingPaused?: boolean;
  moveRequest?: LiveMoveRequest | null;
  sharedPositionRef?: { current: LiveSharedPosition | null };
  cameraOrbitRef?: { current: LiveCameraOrbit };
  onLoadedChange?: (loaded: boolean) => void;
}

type BoneName =
  | 'head'
  | 'hips'
  | 'chest'
  | 'spine'
  | 'upperChest'
  | 'neck'
  | 'leftShoulder'
  | 'rightShoulder'
  | 'leftUpperLeg'
  | 'rightUpperLeg'
  | 'leftLowerLeg'
  | 'rightLowerLeg'
  | 'leftFoot'
  | 'rightFoot'
  | 'leftUpperArm'
  | 'rightUpperArm'
  | 'leftLowerArm'
  | 'rightLowerArm'
  | 'leftHand'
  | 'rightHand';

type MotionName = 'idle';

const WALK_ANIMATED_BONES = new Set<BoneName>([
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
  'leftHand',
  'rightHand',
]);

function usesBedRoute(activity: RoomActivity): boolean {
  return activity === 'walking-to-bed'
    || activity === 'walking-from-bed'
    || activity === 'falling-asleep'
    || activity === 'sleeping'
    || activity === 'waking-up';
}

function isBedPose(activity: RoomActivity): boolean {
  return activity === 'falling-asleep' || activity === 'sleeping' || activity === 'waking-up';
}

interface MotionSource {
  mixer: AnimationMixer;
  action: AnimationAction;
  bones: Map<BoneName, Object3D>;
  restRotations: Map<BoneName, Quaternion>;
}

const MOTION_BONE_SOURCES: readonly [BoneName, string][] = [
  ['hips', 'mixamorigHips'],
  ['spine', 'mixamorigSpine'],
  ['chest', 'mixamorigSpine1'],
  ['upperChest', 'mixamorigSpine2'],
  ['neck', 'mixamorigNeck'],
  ['head', 'mixamorigHead'],
  ['leftShoulder', 'mixamorigLeftShoulder'],
  ['rightShoulder', 'mixamorigRightShoulder'],
  ['leftUpperLeg', 'mixamorigLeftUpLeg'],
  ['rightUpperLeg', 'mixamorigRightUpLeg'],
  ['leftLowerLeg', 'mixamorigLeftLeg'],
  ['rightLowerLeg', 'mixamorigRightLeg'],
  ['leftFoot', 'mixamorigLeftFoot'],
  ['rightFoot', 'mixamorigRightFoot'],
  ['leftUpperArm', 'mixamorigLeftArm'],
  ['rightUpperArm', 'mixamorigRightArm'],
  ['leftLowerArm', 'mixamorigLeftForeArm'],
  ['rightLowerArm', 'mixamorigRightForeArm'],
  ['leftHand', 'mixamorigLeftHand'],
  ['rightHand', 'mixamorigRightHand'],
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function LiveVrmAvatar({ mode, audioLevel, blinking, happy, wanderingPaused, moveRequest, sharedPositionRef, cameraOrbitRef, onLoadedChange }: LiveVrmAvatarProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode);
  const audioLevelRef = useRef(audioLevel);
  const blinkingRef = useRef(blinking);
  const happyRef = useRef(Boolean(happy));
  const wanderingPausedRef = useRef(Boolean(wanderingPaused));
  const moveRequestRef = useRef<LiveMoveRequest | null>(moveRequest ?? null);
  const [loaded, setLoaded] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [error, setError] = useState('');

  modeRef.current = mode;
  audioLevelRef.current = Number.isFinite(audioLevel) ? clamp(audioLevel, 0, 1) : 0;
  blinkingRef.current = blinking;
  happyRef.current = Boolean(happy);
  wanderingPausedRef.current = Boolean(wanderingPaused);
  moveRequestRef.current = moveRequest ?? null;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const isPhone = window.matchMedia('(max-width: 700px)').matches;
    const lowPowerDevice = isPhone && (
      (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4)
      || ('deviceMemory' in navigator && Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory) <= 4)
    );
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({
        alpha: true,
        // MSAA on: without it phone contours alias badly (pixelated look).
        // The scene is light (28k tris, static avatar) so it stays fluid.
        antialias: true,
        stencil: false,
        powerPreference: 'high-performance',
      });
    } catch {
      setError('Le rendu 3D WebGL n’est pas disponible dans ce navigateur.');
      return;
    }

    let disposed = false;
    let bedroom: LiveBedroomScene | undefined;
    // Real Picardy weather for the window sky; hour-only fallback until
    // (and unless) Open-Meteo answers, refreshed every quarter hour.
    let currentWeather: LiveWeather = fallbackWeather();
    const refreshWeather = () => {
      void fetchLiveWeather().then((weather) => {
        if (disposed) return;
        currentWeather = weather;
        bedroom?.setWeather(weather);
      });
    };
    refreshWeather();
    const weatherTimer = window.setInterval(refreshWeather, 15 * 60_000);
    let vrm: VRM | undefined;
    let motionPackScene: Object3D | undefined;
    const motionSources = new Map<MotionName, MotionSource>();
    let motionBlend = 0;
    let avatarHeight = 1;
    let lastFrame = 0;
    let elapsed = 0;
    let smoothedMouth = 0;
    let deskPositionX = 0;
    let roomFloorY = 0;
    let roomRoutePoints: RoomRoutePoint[] = [];
    let bedRoutePoints: RoomRoutePoint[] = [];
    let roomRouteLengthValue = 0;
    let bedRouteLengthValue = 0;
    let bedroomAspect = 0;
    let previousRouteX = 0;
    let previousRouteZ = 0;
    let smoothedVelocityX = 0;
    let smoothedVelocityZ = 0;
    let cameraLookX = 0;
    let cameraLookZ = 0;
    let baseCameraX = 0;
    let baseCameraZ = 0;
    // Start settled on the requested framing (e.g. ?view=bed): damping
    // from the free camera would leave the first seconds half-framed
    // between the companion and the fixed Truman-Show focus.
    let orbitAzimuth = clamp(cameraOrbitRef?.current.azimuth ?? 0, -1.05, 1.05);
    let focusBlend = clamp(cameraOrbitRef?.current.focusBlend ?? 0, 0, 1);
    let orbitElevation = clamp(cameraOrbitRef?.current.elevation ?? 0, -0.12, 0.5);
    let orbitZoom = clamp(cameraOrbitRef?.current.zoom ?? 1, 0.6, 2.1);
    let walkStartProgress = 0;
    let walkSegmentDistance = 0;
    let wasMoving = false;
    const roomAutonomy = createRoomAutonomy();
    // Gentle companion wandering: slow strolls between points of interest,
    // distance-driven leg swing (no foot sliding), smooth turns, long idles.
    let wanderTarget: { x: number; z: number; faceWindow?: boolean } | null = null;
    let wanderPath: RoomRoutePoint[] = [];
    let wanderIdleFor = 5 + Math.random() * 5;
    let wanderSpeed = 0;
    let wanderMoveHeading = 0;
    let wanderBlend = 0;
    let wanderHeading = 0;
    let sleepBlend = 0;
    let sleepBlendInit = false;
    let sharedSpeed = 0;
    let cameraApproachBlend = 0;
    let cameraArrivedAt = -1;
    // Gait phase is integrated from the forward distance actually
    // travelled each frame, with stride length scaled by amplitude, so
    // the planted foot matches body speed at every speed (start, slow
    // correction, stop) instead of surfing on full-size steps.
    let walkPhaseCycles = 0;
    let smoothedWalkSpeed = 0;
    let prevRootX = 0;
    let prevRootZ = 0;
    let prevRootInit = false;
    let lastMoveRequestAt = 0;
    const roomRouteMotion = createRoomRouteMotion();
    let nextBlink = performance.now() + 1800 + Math.random() * 1600;
    let blinkStarted = -1;
    let motionFactor = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1;
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotionPreference = () => {
      motionFactor = motionPreference.matches ? 0 : 1;
    };
    const baseRotations = new Map<BoneName, Euler>();
    const basePositions = new Map<BoneName, Vector3>();
    const baseQuaternions = new Map<BoneName, Quaternion>();
    const motionRestQuaternions = new Map<BoneName, Quaternion>();
    const footGroundHeights = new Map<string, number>();
    const footRestRootQuaternions = new Map<string, Quaternion>();
    const leftFootLock = createFootLockState();
    const rightFootLock = createFootLockState();
    const bones = new Map<BoneName, Object3D>();
    const idleRetargetedPoses = new Map<BoneName, Quaternion>();
    const walkRetargetedPoses = new Map<BoneName, Quaternion>();
    const idleRetargetRotation = new Quaternion();
    const walkRetargetRotation = new Quaternion();
    const sourceRetargetDelta = new Quaternion();
    const camera = new PerspectiveCamera(48, 1, 0.05, 100);
    const scene = new Scene();
    // Calm deep blue-night behind the room: orbiting the camera never
    // reveals a beige void or the raw edge of the set.
    scene.background = new Color(0x101826);
    scene.fog = new Fog(0x101826, 7, 16);
    const modelRoot = new Object3D();
    modelRoot.rotation.order = 'YXZ';
    const gazeTarget = new Object3D();

    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    // Real shadow maps are desktop-only; phones keep the baked contact
    // shadow from the bedroom scene, which reads the same at this size.
    renderer.shadowMap.enabled = !isPhone;
    renderer.shadowMap.type = PCFShadowMap;
    // 2.65 on phones rendered ~1.6M pixels per frame inside Discord and
    // was the main fluidity killer. 1.5 keeps the avatar crisp on a
    // phone-width canvas while cutting fragment work by ~3x.
    const maxPixelRatio = isPhone ? (lowPowerDevice ? 1.75 : 2) : 2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    renderer.setClearColor(0x101826, 1);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    host.appendChild(renderer.domElement);
    scene.add(modelRoot);
    scene.add(gazeTarget);
    motionPreference.addEventListener('change', updateMotionPreference);

    const ambient = new AmbientLight(0xd8dee8, 0.8);
    const hemisphere = new HemisphereLight(0xaebfd4, 0x5c4633, 0.9);
    const keyLight = new DirectionalLight(0xffe5c7, 2.65);
    keyLight.position.set(-3, 5, 4);
    keyLight.castShadow = !isPhone;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -4.5;
    keyLight.shadow.camera.right = 4.5;
    keyLight.shadow.camera.top = 4;
    keyLight.shadow.camera.bottom = -3.5;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.025;
    const fillLight = new DirectionalLight(0x8fb0d8, 0.45);
    fillLight.position.set(3, 2, -3);
    scene.add(ambient, hemisphere, keyLight, fillLight);

    const rebuildBedroom = () => {
      if (!vrm || !avatarHeight) return;
      const nextBedroom = createLiveBedroomScene(
        avatarHeight,
        avatarHeight * (LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_WINDOW_DISTANCE_RATIO),
      );
      if (bedroom) {
        scene.remove(bedroom.group);
        bedroom.dispose();
      }
      bedroom = nextBedroom;
      bedroom.setWeather(currentWeather);
      bedroomAspect = camera.aspect;
      scene.add(bedroom.group);
    };

    // Portrait phones need the camera much farther back, otherwise the
    // avatar is cropped (head/feet out of frame). Distance follows aspect.
    const cameraDistance = () => avatarHeight * (
      camera.aspect < 0.75 ? 3.1 : camera.aspect < 1 ? 2.55 : camera.aspect < 1.4 ? 2.05 : 1.65
    );
    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      if (vrm) camera.position.z = cameraDistance();
      if (vrm && Math.abs(camera.aspect - bedroomAspect) > 0.01) rebuildBedroom();
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    loader.load(
      avatarUrl,
      (gltf) => {
        if (disposed) {
          const lateVrm = gltf.userData.vrm as VRM | undefined;
          if (lateVrm) VRMUtils.deepDispose(lateVrm.scene);
          return;
        }

        vrm = gltf.userData.vrm as VRM | undefined;
        if (!vrm) {
          setError('Le fichier reçu ne contient pas de modèle VRM lisible.');
          return;
        }

        VRMUtils.rotateVRM0(vrm);
        const textureAnisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), isPhone ? 4 : 8);
        const avatarTextures = new Set<Texture>();
        vrm.scene.traverse((object) => {
          if (!('material' in object)) return;
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            for (const value of Object.values(material)) {
              if (value instanceof Texture) avatarTextures.add(value);
            }
          }
        });
        for (const texture of avatarTextures) {
          texture.anisotropy = textureAnisotropy;
          texture.minFilter = LinearMipmapLinearFilter;
          texture.magFilter = LinearFilter;
          texture.generateMipmaps = true;
          texture.needsUpdate = true;
        }
        vrm.scene.traverse((object) => {
          if (!(object instanceof Mesh)) return;
          object.castShadow = !isPhone;
          object.receiveShadow = !isPhone;
        });
        modelRoot.add(vrm.scene);
        vrm.scene.updateMatrixWorld(true);
        const bounds = new Box3().setFromObject(vrm.scene);
        const height = Math.max(0.1, bounds.max.y - bounds.min.y);
        avatarHeight = height;
        roomFloorY = height * LIVE_BEDROOM_FLOOR_TOP_RATIO;
        deskPositionX = height * (LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO);
        vrm.scene.position.y -= bounds.min.y;
        // The room is sized from this measured height. Keep the model at that
        // same scale so the desk, chair and floor share one physical scale.
        modelRoot.scale.setScalar(1);
        modelRoot.position.y = roomFloorY;
        modelRoot.position.x = deskPositionX;
        modelRoot.position.z = height * LIVE_BEDROOM_DESK_STAND_Z_RATIO;
        const deskPositionZ = height * LIVE_BEDROOM_DESK_STAND_Z_RATIO;
        const windowX = height * (LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_WINDOW_DISTANCE_RATIO);
        roomRoutePoints = createQuadraticRoomRoute(
          { x: deskPositionX, z: deskPositionZ },
          { x: (deskPositionX + windowX) / 2, z: height * 0.82 },
          { x: windowX, z: height * LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO },
        );
        roomRouteLengthValue = roomRouteLength(roomRoutePoints);
        const bedApproachX = height * LIVE_BEDROOM_BED_APPROACH_X_RATIO;
        const bedApproachZ = height * LIVE_BEDROOM_BED_APPROACH_Z_RATIO;
        bedRoutePoints = createQuadraticRoomRoute(
          { x: deskPositionX, z: deskPositionZ },
          { x: (deskPositionX + bedApproachX) / 2, z: height * 0.12 },
          { x: bedApproachX, z: bedApproachZ },
          36,
        );
        bedRouteLengthValue = roomRouteLength(bedRoutePoints);

        camera.position.set(deskPositionX, height * 0.82, cameraDistance());
        camera.lookAt(deskPositionX, height * 0.5, modelRoot.position.z);
        previousRouteX = deskPositionX;
        previousRouteZ = modelRoot.position.z;
        smoothedVelocityX = 0;
        smoothedVelocityZ = 0;
        cameraLookX = deskPositionX;
        cameraLookZ = modelRoot.position.z;
        rebuildBedroom();

        const humanoid = vrm.humanoid;
        for (const name of [
          'head',
          'hips',
          'chest',
          'spine',
          'upperChest',
          'neck',
          'leftShoulder',
          'rightShoulder',
          'leftUpperLeg',
          'rightUpperLeg',
          'leftLowerLeg',
          'rightLowerLeg',
          'leftFoot',
          'rightFoot',
          'leftUpperArm',
          'rightUpperArm',
          'leftLowerArm',
          'rightLowerArm',
          'leftHand',
          'rightHand',
        ] as const) {
          const bone = humanoid?.getNormalizedBoneNode(name);
          if (!bone) continue;
          bones.set(name, bone);
          baseRotations.set(name, bone.rotation.clone());
          basePositions.set(name, bone.position.clone());
          baseQuaternions.set(name, bone.quaternion.clone());
          const motionRest = bone.rotation.clone();
          if (name === 'leftUpperArm') motionRest.z += ARM_REST_Z;
          if (name === 'rightUpperArm') motionRest.z -= ARM_REST_Z;
          if (name === 'leftLowerArm') motionRest.z -= 0.04;
          if (name === 'rightLowerArm') motionRest.z += 0.04;
          motionRestQuaternions.set(name, new Quaternion().setFromEuler(motionRest));
          idleRetargetedPoses.set(name, new Quaternion());
          walkRetargetedPoses.set(name, new Quaternion());
        }

        vrm.scene.updateMatrixWorld(true);
        const inverseRootRotation = modelRoot.getWorldQuaternion(new Quaternion()).invert();
        for (const name of ['leftFoot', 'rightFoot'] as const) {
          const foot = bones.get(name);
          if (!foot) continue;
          footGroundHeights.set(name, foot.getWorldPosition(new Vector3()).y);
          footRestRootQuaternions.set(
            name,
            inverseRootRotation.clone().multiply(foot.getWorldQuaternion(new Quaternion())),
          );
        }

        vrm.lookAt && (vrm.lookAt.target = gazeTarget);
        setError('');
        setLoaded(true);
        onLoadedChange?.(true);

        const motionLoader = new GLTFLoader();
        motionLoader.load(
          motionPackUrl,
          (motionGltf) => {
            if (disposed) {
              VRMUtils.deepDispose(motionGltf.scene);
              return;
            }
            motionPackScene = motionGltf.scene;
            const diagnosticSourceNames: string[] = [];
            motionGltf.scene.traverse((object) => {
              if (object.name.startsWith('mixamorig')) diagnosticSourceNames.push(object.name);
            });
            const createMotionSource = (name: MotionName): MotionSource | undefined => {
              const clip = motionGltf.animations.find((candidate) => candidate.name.toLowerCase() === name);
              if (!clip) return undefined;
              const sourceRoot = motionGltf.scene.clone(true);
              const mixer = new AnimationMixer(sourceRoot);
              const action = mixer.clipAction(clip, sourceRoot);
              action.setLoop(LoopRepeat, Infinity);
              action.play();
              mixer.update(0);
              const sourceObjects = new Map<string, Object3D>();
              sourceRoot.traverse((object) => {
                if (object.name) sourceObjects.set(object.name, object);
              });
              const sourceBones = new Map<BoneName, Object3D>();
              const sourceRestRotations = new Map<BoneName, Quaternion>();
              for (const [boneName, sourceName] of MOTION_BONE_SOURCES) {
                const sourceBone = sourceObjects.get(sourceName);
                if (!sourceBone || !bones.has(boneName) || !baseQuaternions.has(boneName)) continue;
                sourceBones.set(boneName, sourceBone);
                sourceRestRotations.set(boneName, sourceBone.quaternion.clone());
              }
              return {
                mixer,
                action,
                bones: sourceBones,
                restRotations: sourceRestRotations,
              };
            };
            const idle = createMotionSource('idle');
            if (idle && idle.bones.size >= 12) {
              motionSources.set('idle', idle);
            } else {
              if (idle) idle.mixer.stopAllAction();
              console.warn('Le pack de repos n’a pas fourni les os attendus; le mouvement de secours reste actif.', {
                clips: motionGltf.animations.map((clip) => clip.name),
                idleBones: idle?.bones.size ?? 0,
                sourceBoneNames: diagnosticSourceNames.join(', '),
              });
            }
          },
          undefined,
          (motionError) => {
            if (!disposed) console.warn('Les animations libres n’ont pas pu être chargées.', motionError);
          },
        );
      },
      (progress) => {
        if (!disposed && progress.total > 0) {
          setLoadProgress(clamp(progress.loaded / progress.total, 0, 1));
        }
      },
      (loadError) => {
        if (!disposed) {
          setError(loadError instanceof Error
            ? `Le modèle n’a pas pu être chargé : ${loadError.message}`
            : 'Le modèle VRM n’a pas pu être chargé.');
        }
      },
    );

    // Cap the frame rate: 30 fps on phones halves GPU/CPU work in the
    // Discord webview with no visible loss for this scene, and hidden
    // tabs render nothing at all.
    const frameIntervalMs = isPhone ? 1000 / 45 : 1000 / 60;
    renderer.setAnimationLoop((time) => {
      if (document.visibilityState !== 'visible') return;
      if (lastFrame && time - lastFrame < frameIntervalMs) return;
      const delta = lastFrame ? Math.min((time - lastFrame) / 1000, 0.05) : 0;
      lastFrame = time;
      elapsed += delta;

      if (vrm) {
        const currentMode = modeRef.current;
        const speaking = currentMode === 'speaking';
        const thinking = currentMode === 'thinking';
        const listening = currentMode === 'listening';
        const energy = speaking ? clamp((audioLevelRef.current - 0.015) * 3.4, 0, 1) : 0;
        const breath = Math.sin(elapsed * (sleepBlend > 0.5 ? 0.45 : 0.9)) * (sleepBlend > 0.5 ? 0.02 : 0.013) * motionFactor;
        const idleSway = motionFactor;
        const windowPositionX = avatarHeight * (LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_WINDOW_DISTANCE_RATIO);
        const deskPositionZ = avatarHeight * LIVE_BEDROOM_DESK_STAND_Z_RATIO;
        const windowGlassZ = avatarHeight * LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO;
        const previousActivity = roomAutonomy.current().activity;
        const previousRoutePoints = usesBedRoute(previousActivity) ? bedRoutePoints : roomRoutePoints;
        const currentPositionProgress = isBedPose(previousActivity)
          ? 1
          : routeProgressFromPosition(
          modelRoot.position.x,
          modelRoot.position.z,
          previousRoutePoints,
        );
        // Walking/autonomy disabled: the retargeted gait looked broken.
        // The avatar stays in place with clean idle, breathing, blinking
        // and speech gestures instead of a bad walk around the room.
        const activity = roomAutonomy.update(delta, true, false, currentPositionProgress);
        if (activity.activity === 'walking-to-bed' && previousActivity !== 'walking-to-bed') {
          const start = { x: modelRoot.position.x, z: modelRoot.position.z };
          const bedApproach = {
            x: avatarHeight * LIVE_BEDROOM_BED_APPROACH_X_RATIO,
            z: avatarHeight * LIVE_BEDROOM_BED_APPROACH_Z_RATIO,
          };
          bedRoutePoints = createQuadraticRoomRoute(
            start,
            {
              x: (start.x + bedApproach.x) / 2,
              z: Math.max(start.z, bedApproach.z) + avatarHeight * 0.25,
            },
            bedApproach,
            36,
          );
          bedRouteLengthValue = roomRouteLength(bedRoutePoints);
        }
        if (activity.activity === 'walking-from-bed' && previousActivity !== 'walking-from-bed') {
          const start = { x: deskPositionX, z: avatarHeight * LIVE_BEDROOM_DESK_STAND_Z_RATIO };
          const bedApproach = {
            x: avatarHeight * LIVE_BEDROOM_BED_APPROACH_X_RATIO,
            z: avatarHeight * LIVE_BEDROOM_BED_APPROACH_Z_RATIO,
          };
          bedRoutePoints = createQuadraticRoomRoute(
            start,
            {
              x: (start.x + bedApproach.x) / 2,
              z: Math.max(start.z, bedApproach.z) + avatarHeight * 0.25,
            },
            bedApproach,
            36,
          );
          bedRouteLengthValue = roomRouteLength(bedRoutePoints);
        }
        const bedRouteActive = usesBedRoute(activity.activity);
        const activeRoutePoints = bedRouteActive ? bedRoutePoints : roomRoutePoints;
        const activeRouteLength = bedRouteActive ? bedRouteLengthValue : roomRouteLengthValue;
        const positionProgress = isBedPose(activity.activity)
          ? 1
          : routeProgressFromPosition(modelRoot.position.x, modelRoot.position.z, activeRoutePoints);
        const sharedActivity = sharedPositionRef?.current?.activity;
        const sharedTravelling = Boolean(sharedPositionRef?.current?.travelling);
        const walkingOut = activity.activity === 'walking-to-window';
        // Activity poses only once he is actually at the spot: a fresh page
        // load joins mid-activity and walks there first — reaching for the
        // keyboard from across the room read as a zombie walk (screenshot).
        const nearSpot = (x: number, z: number) => Math.hypot(
          modelRoot.position.x - x, modelRoot.position.z - z,
        ) < avatarHeight * 0.2;
        const atWindow = activity.activity === 'looking-out-window'
          || (sharedActivity === 'window' && !sharedTravelling
            && nearSpot(avatarHeight * 0.6, avatarHeight * -0.38));
        const walkingBack = activity.activity === 'walking-to-desk';
        const walkingToBed = activity.activity === 'walking-to-bed';
        const walkingFromBed = activity.activity === 'walking-from-bed';
        const gamingAtDesk = sharedActivity === 'gaming' && !sharedTravelling
          && nearSpot(deskPositionX, avatarHeight * LIVE_BEDROOM_DESK_STAND_Z_RATIO);
        const playingAtDesk = activity.activity === 'playing-at-desk'
          || gamingAtDesk
          || (sharedActivity === 'desk' && !sharedTravelling
            && nearSpot(deskPositionX, avatarHeight * LIVE_BEDROOM_DESK_STAND_Z_RATIO));
        // Cooking at the snack cart and cuddling the plush cat reuse
        // the gentle reach-down pose, only once actually at the spot.
        const checkingPlant = activity.activity === 'checking-plant'
          || (sharedActivity === 'cooking' && !sharedTravelling
            && nearSpot(avatarHeight * -0.2, avatarHeight * 0.34))
          || (sharedActivity === 'cat' && !sharedTravelling
            && nearSpot(avatarHeight * 0.42, avatarHeight * 0.3));
        const stretching = activity.activity === 'stretching'
          || (sharedActivity === 'stretch' && !sharedTravelling);
        const atCamera = (
          (sharedActivity === 'camera' && !sharedTravelling
            && nearSpot(avatarHeight * LIVE_BEDROOM_CAMERA_SPOT.x, avatarHeight * LIVE_BEDROOM_CAMERA_SPOT.z))
          || (!sharedPositionRef?.current && !wanderTarget
            && nearSpot(avatarHeight * LIVE_BEDROOM_CAMERA_SPOT.x, avatarHeight * LIVE_BEDROOM_CAMERA_SPOT.z))
        );
        const sharedSleeping = Boolean(sharedPositionRef?.current?.sleeping);
        const fallingAsleep = activity.activity === 'falling-asleep';
        const sleeping = activity.activity === 'sleeping' || sharedSleeping;
        const wakingUp = activity.activity === 'waking-up';
        const bedPose = fallingAsleep || sleeping || wakingUp || sleepBlend > 0.001;
        // --- Companion wandering (replaces the old broken autonomy walk) ---
        const h = avatarHeight;
        const pois = [
          { x: deskPositionX, z: deskPositionZ },
          { x: windowPositionX + h * 0.04, z: h * -0.38, faceWindow: true },
          { x: h * 0.88, z: h * 0.34 },
          { x: h * LIVE_BEDROOM_BED_APPROACH_X_RATIO, z: h * LIVE_BEDROOM_BED_APPROACH_Z_RATIO },
          { x: h * 0.85, z: h * 0.02 },
          { x: h * LIVE_BEDROOM_CAMERA_SPOT.x, z: h * LIVE_BEDROOM_CAMERA_SPOT.z },
        ];
        // Furniture footprints expanded by body radius: desk, chair (with
        // casters) and bed. Strolls are planned via the open front lane
        // whenever the direct line would cross one of them.
        const roomObstacles: RoomObstacle[] = [
          { kind: 'rect', minX: h * 0.9, maxX: h * 1.86, minZ: h * -0.78, maxZ: h * -0.26 },
          { kind: 'rect', minX: h * 1.3, maxX: h * 1.78, minZ: h * -0.4, maxZ: h * 0.06 },
          { kind: 'rect', minX: h * -2.2, maxX: h * -0.8, minZ: h * -0.95, maxZ: h * -0.15 },
          { kind: 'rect', minX: h * 1.85, maxX: h * 2.75, minZ: h * -0.95, maxZ: h * -0.2 },
          { kind: 'rect', minX: h * -0.5, maxX: h * 0.1, minZ: h * 0.48, maxZ: h * 0.88 },
        ];
        const setWanderTarget = (target: { x: number; z: number; faceWindow?: boolean }) => {
          if (wanderSpeed < h * 0.02) wanderMoveHeading = modelRoot.rotation.y;
          wanderTarget = target;
          wanderPath = planRoomWalkPath(
            { x: modelRoot.position.x, z: modelRoot.position.z },
            target,
            roomObstacles,
            h * 0.08,
          );
        };
        const req = moveRequestRef.current;
        if (req && req.at !== lastMoveRequestAt) {
          lastMoveRequestAt = req.at;
          setWanderTarget({
            x: clamp(h * 0.35 + req.xRatio * h * 1.1, h * -0.65, deskPositionX),
            z: clamp(h * (0.5 - req.yRatio * 0.55), h * -0.14, h * 0.42),
          });
        }
        const wanderPaused = wanderingPausedRef.current || currentMode !== 'ready';
        // Shared companion: the server owns the stroll, every screen
        // follows the same position (extrapolated between 2s polls).
        const shared = sharedPositionRef?.current;
        let sharedWalking = false;
        if (shared && motionFactor > 0 && sleepBlend <= 0.001 && !sleeping) {
          const age = Math.min((performance.now() - shared.receivedAt) / 1000, 2.5);
          const predicted = predictedSharedPosition(
            { x: shared.x * h, z: shared.z * h },
            { x: (shared.vx ?? 0) * h, z: (shared.vz ?? 0) * h },
            shared.waypoint ? { x: shared.waypoint.x * h, z: shared.waypoint.z * h } : null,
            shared.moving ? age : 0,
          );
          const distToPredicted = Math.hypot(
            predicted.x - modelRoot.position.x,
            predicted.z - modelRoot.position.z,
          );
          if (distToPredicted > h * 1.05) {
            // First sync (or a long-hidden tab): place him, do not walk
            // across the room to catch up. This also covers joining a
            // camera visit already in progress: he is simply there,
            // close to the viewers, waving hello.
            modelRoot.position.x = predicted.x;
            modelRoot.position.z = predicted.z;
            prevRootX = predicted.x;
            prevRootZ = predicted.z;
            sharedSpeed = 0;
          } else {
            // Speed follows the gap to the prediction smoothly: match the
            // server stroll (~0.26h/s) when on track, ease faster only
            // when genuinely behind, glide to a stop when the server
            // stops. A fixed 0.34h/s cap made him surge after every poll
            // correction, then brake — visible as surfing.
            const desiredSpeed = shared.moving
              ? clamp(h * 0.26 + (distToPredicted - h * 0.05) * 1.4, h * 0.1, h * 0.36)
              // Server already arrived (fresh page load joining mid-visit):
              // walk there briskly instead of creeping the last stretch.
              : clamp(distToPredicted * 2.4, 0, h * 0.34);
            sharedSpeed = MathUtils.damp(sharedSpeed, desiredSpeed, 3.2, delta);
            // Translate only along the actual facing (never sideways
            // relative to the body); steer facing toward the prediction
            // with a clamped correction so convergence is a gentle arc.
            const step = advanceSharedWalk(
              { x: modelRoot.position.x, z: modelRoot.position.z },
              predicted,
              modelRoot.rotation.y,
              sharedSpeed * delta,
            );
            const pushedShared = pushOutOfRoomObstacles(
              { x: step.x, z: step.z }, roomObstacles,
            );
            modelRoot.position.x = pushedShared.x;
            modelRoot.position.z = pushedShared.z;
            sharedWalking = shared.moving && step.moving;
          }
          // Aim at the prediction whenever we still have ground to cover,
          // even if the server already arrived: facing the activity
          // heading (toward the wall) while the target is sideways made
          // advanceSharedWalk refuse every step, so a fresh page load
          // left him stuck mid-room facing the window forever (verified
          // by screenshot at the desk/window spots).
          if (distToPredicted > h * 0.04) {
            const aimHeading = Math.atan2(
              predicted.x - modelRoot.position.x,
              predicted.z - modelRoot.position.z,
            );
            const correction = Math.atan2(
              Math.sin(aimHeading - shared.heading),
              Math.cos(aimHeading - shared.heading),
            );
            wanderHeading = shared.moving
              ? shared.heading + clamp(correction, -0.45, 0.45)
              : aimHeading;
          } else {
            wanderHeading = shared.heading;
          }
          wanderTarget = null;
          wanderPath = [];
        }
        if (!shared && !wanderTarget && !wanderPaused && motionFactor > 0) {
          wanderIdleFor -= delta;
          if (wanderIdleFor <= 0) {
            const far = pois.filter((poi) => Math.hypot(poi.x - modelRoot.position.x, poi.z - modelRoot.position.z) > h * 0.35);
            setWanderTarget(far[Math.floor(Math.random() * far.length)] ?? pois[2]!);
          }
        }
        let wanderWalking = sharedWalking;
        if (!shared && wanderTarget && motionFactor > 0) {
          const finalDist = Math.hypot(
            wanderTarget.x - modelRoot.position.x,
            wanderTarget.z - modelRoot.position.z,
          );
          // Advance through planned waypoints (front lane detours included).
          while (wanderPath.length > 1
            && Math.hypot(wanderPath[0]!.x - modelRoot.position.x, wanderPath[0]!.z - modelRoot.position.z) < h * 0.05) {
            wanderPath.shift();
          }
          const waypoint = wanderPath[0] ?? wanderTarget;
          const dx = waypoint.x - modelRoot.position.x;
          const dz = waypoint.z - modelRoot.position.z;
          const dist = Math.hypot(dx, dz);
          if (finalDist < h * 0.015 && wanderPath.length <= 1) {
            wanderTarget = null;
            wanderPath = [];
            wanderIdleFor = 7 + Math.random() * 8;
          } else if (!wanderPaused && dist > 1e-6) {
            wanderHeading = Math.atan2(dx, dz);
            const headingDiff = Math.atan2(Math.sin(wanderHeading - modelRoot.rotation.y), Math.cos(wanderHeading - modelRoot.rotation.y));
            const turnFactor = clamp(Math.cos(headingDiff), 0, 1);
            // Slow stroll with progressive start/stop: desired speed
            // fades to zero at the target (no speed floor, no abrupt
            // halt), and acceleration is capped both ways.
            const desiredSpeed = Math.min(h * 0.28, finalDist * 0.55) * turnFactor;
            wanderSpeed += clamp(
              desiredSpeed - wanderSpeed,
              -h * 0.3 * delta,
              h * 0.16 * delta,
            );
            // Move along a steered heading, not the raw waypoint
            // direction, so turns are arcs instead of sideways slides
            // relative to the facing.
            const steerDiff = Math.atan2(
              Math.sin(wanderHeading - wanderMoveHeading),
              Math.cos(wanderHeading - wanderMoveHeading),
            );
            wanderMoveHeading += steerDiff * (1 - Math.exp(-3 * delta));
            const step = Math.min(dist, wanderSpeed * delta);
            if (step > 0) {
              modelRoot.position.x += Math.sin(wanderMoveHeading) * step;
              modelRoot.position.z += Math.cos(wanderMoveHeading) * step;
              const pushed = pushOutOfRoomObstacles(
                { x: modelRoot.position.x, z: modelRoot.position.z },
                roomObstacles,
              );
              modelRoot.position.x = pushed.x;
              modelRoot.position.z = pushed.z;
              wanderWalking = wanderSpeed > h * 0.015;
            }
          } else {
            wanderSpeed = MathUtils.damp(wanderSpeed, 0, 4, delta);
          }
        }
        // Measure the forward distance actually travelled this frame
        // (shared step, wander step and obstacle push-out included),
        // projected on the facing. Amplitude follows real speed with
        // NO floor — the old Math.max(0.55, ...) floor kept steps at
        // 55% size while the body crawled, so the planted foot surfed
        // forwards at ~45% of body speed when slowing or correcting.
        if (!prevRootInit) {
          prevRootX = modelRoot.position.x;
          prevRootZ = modelRoot.position.z;
          prevRootInit = true;
        }
        const travelledX = modelRoot.position.x - prevRootX;
        const travelledZ = modelRoot.position.z - prevRootZ;
        prevRootX = modelRoot.position.x;
        prevRootZ = modelRoot.position.z;
        const forwardTravelled = delta > 0 && sleepBlend <= 0.001
          ? clamp(
            travelledX * Math.sin(modelRoot.rotation.y)
              + travelledZ * Math.cos(modelRoot.rotation.y),
            0,
            h * 0.5 * delta,
          )
          : 0;
        smoothedWalkSpeed = MathUtils.damp(
          smoothedWalkSpeed,
          delta > 0 ? forwardTravelled / delta : 0,
          10,
          delta,
        );
        const targetAmplitude = Math.pow(
          clamp(smoothedWalkSpeed / (h * 0.26), 0, 1),
          0.75,
        );
        wanderBlend = MathUtils.damp(wanderBlend, targetAmplitude, 9, delta);
        if (wanderBlend < 0.02 && targetAmplitude === 0) wanderBlend = 0;
        if (forwardTravelled > 0 && wanderBlend > 0.03) {
          walkPhaseCycles += forwardTravelled
            / (h * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO
              * roomWalkStrideScale(clamp(wanderBlend, 0.06, 1)));
        }
        const moving = wanderWalking;
        modelRoot.position.y = roomFloorY;
        const routeProgress = roomRouteMotion.update(
          moving ? activity.activity : 'attending',
          moving ? delta : 0,
          positionProgress,
        );
        if (moving && !wasMoving) {
          walkStartProgress = positionProgress;
          walkSegmentDistance = Math.abs(activity.targetProgress - positionProgress) * activeRouteLength;
          const leftFoot = bones.get('leftFoot');
          const rightFoot = bones.get('rightFoot');
          const leftGroundHeight = footGroundHeights.get('leftFoot');
          const rightGroundHeight = footGroundHeights.get('rightFoot');
          if (leftFoot && leftGroundHeight !== undefined) {
            capturePlantedFootStart(leftFootLock, leftFoot, leftGroundHeight);
          }
          if (rightFoot && rightGroundHeight !== undefined) {
            capturePlantedFootStart(rightFootLock, rightFoot, rightGroundHeight);
          }
        }
        wasMoving = moving;
        // Sleep transition: climb onto the bed upright first, then tip
        // over to lie along it (sleepPoseAt keyframes). Damping x/y/z
        // and rotation independently swept the body through the bed.
        if (!sleepBlendInit && sharedPositionRef?.current) {
          sleepBlendInit = true;
          if (sleeping) sleepBlend = 1;
        }
        const sleepTarget = sleeping || fallingAsleep ? 1 : 0;
        // Slow, deliberate climb in/out of bed (~3.4s each way).
        sleepBlend = clamp(
          sleepBlend + clamp(sleepTarget - sleepBlend, -delta / 3.4, delta / 3.4),
          0, 1,
        );
        if (sleepBlend > 0.001) {
          const pose = sleepPoseAt(sleepBlend);
          modelRoot.position.x = pose.x * h;
          modelRoot.position.z = pose.z * h;
          modelRoot.position.y = roomFloorY + pose.y * h;
          modelRoot.rotation.x = pose.rotX;
          modelRoot.rotation.z = pose.rotZ;
          modelRoot.rotation.y = MathUtils.damp(modelRoot.rotation.y, 0, 3.2, delta);
          prevRootX = modelRoot.position.x;
          prevRootZ = modelRoot.position.z;
        } else {
          modelRoot.rotation.x = 0;
          modelRoot.rotation.z = 0;
        }
        const walkCycles = walkPhaseCycles;
        const walkPose = getRoomWalkPose(
          walkCycles * ROOM_WALK_CYCLE_SECONDS,
          wanderBlend,
        );
        const travelProgress = moving ? routeProgress : positionProgress;
        const routeDirection: 1 | -1 = moving && activity.targetProgress < positionProgress ? -1 : 1;
        const routeTangent = roomRouteHeadingAtProgress(activeRoutePoints, travelProgress, routeDirection);
        const windowTangent = roomRouteHeadingAtProgress(activeRoutePoints, travelProgress);
        const movementHeading = Math.atan2(routeTangent.x, routeTangent.z);
        const routeHeading = Math.atan2(windowTangent.x, windowTangent.z);
        const monitorPositionX = avatarHeight * (LIVE_BEDROOM_DESK_X_RATIO + 0.23);
        const monitorPositionZ = avatarHeight * (-0.52 - 0.12);
        if (!bedPose) {
          modelRoot.position.y = roomFloorY + walkPose.bodyBob * avatarHeight;
        }
        const routeVelocityX = delta > 0 ? (modelRoot.position.x - previousRouteX) / delta : 0;
        const routeVelocityZ = delta > 0 ? (modelRoot.position.z - previousRouteZ) / delta : 0;
        previousRouteX = modelRoot.position.x;
        previousRouteZ = modelRoot.position.z;
        smoothedVelocityX = MathUtils.damp(smoothedVelocityX, routeVelocityX, 3.2, delta);
        smoothedVelocityZ = MathUtils.damp(smoothedVelocityZ, routeVelocityZ, 3.2, delta);
        // In bed the root sits at his heels (x -0.93h) while his body spans
        // -1.93h..-0.93h: aim at the bed centre (-1.43h) so the head stays
        // in frame instead of sliding off the left edge.
        const cameraRoutePosition = {
          x: modelRoot.position.x + (avatarHeight * -1.43 - modelRoot.position.x) * sleepBlend,
          z: modelRoot.position.z,
        };
        if (bedroom) {
          bedroom.avatarShadow.position.x = modelRoot.position.x;
          bedroom.avatarShadow.position.z = modelRoot.position.z;
          bedroom.avatarShadow.visible = !bedPose;
          bedroom.sleepCover.visible = sleepBlend > 0.88;
          bedroom.updateMonitor(elapsed, gamingAtDesk ? 'game'
            : playingAtDesk ? 'stream' : 'off');
          bedroom.updateLife(elapsed, sharedActivity);
          bedroom.keyboardKeys.forEach((key, index) => {
            const restY = Number(key.userData.restY);
            if (!Number.isFinite(restY)) return;
            const press = playingAtDesk
              ? Math.max(0, Math.sin(elapsed * 8 + index * 1.17)) * avatarHeight * 0.004
              : 0;
            key.position.y = restY - press;
          });
          bedroom.plantLeaves.forEach((leaf, index) => {
            const restX = Number(leaf.userData.restRotationX);
            const restZ = Number(leaf.userData.restRotationZ);
            if (!Number.isFinite(restX) || !Number.isFinite(restZ)) return;
            const reach = checkingPlant ? 1 : 0;
            const breeze = Math.sin(elapsed * (checkingPlant ? 2.2 : 0.72) + index * 1.3);
            leaf.rotation.x = restX + breeze * avatarHeight * (0.008 + reach * 0.018);
            leaf.rotation.z = restZ + breeze * avatarHeight * (0.012 + reach * 0.035);
          });
        }

        // Follow gently so the audience can see Maxime cross the room instead
        // of watching the room slide around a nearly stationary-looking avatar.
        // Keep enough of the room fixed in view to make the walk read as
        // actual travel, while still gently following Maxime across the frame.
        // Portrait phones show a narrow slice of the room: following only
        // 48% from the desk pushed him off-frame whenever he stood left of
        // it (verified by screenshot: idle at x 0.35h was cut at the edge).
        const follow = bedPose ? 0.95 : camera.aspect < 0.75 ? 0.9 : camera.aspect < 1.1 ? 0.75 : 0.6;
        const cameraTargetX = deskPositionX + (cameraRoutePosition.x - deskPositionX) * follow
          + clamp(smoothedVelocityX * 0.045, -avatarHeight * 0.045, avatarHeight * 0.045);
        // When he walks up to say hi, let him actually get closer:
        // the follow would otherwise back the camera away as fast as
        // he approaches (portrait especially), cancelling the visit.
        cameraApproachBlend = MathUtils.damp(
          cameraApproachBlend, atCamera && !bedPose ? 1 : 0, 1.1, delta,
        );
        if (atCamera && cameraArrivedAt < 0) cameraArrivedAt = elapsed;
        if (!atCamera) cameraArrivedAt = -1;
        const approachPull = cameraApproachBlend * avatarHeight
          * (camera.aspect < 0.75 ? 0.7 : camera.aspect < 1 ? 0.5 : 0.15);
        const cameraTargetZ = cameraDistance() + (cameraRoutePosition.z - deskPositionZ) * follow
          - approachPull;
        baseCameraX = MathUtils.damp(baseCameraX || cameraTargetX, cameraTargetX, 1.9, delta);
        baseCameraZ = MathUtils.damp(baseCameraZ || cameraTargetZ, cameraTargetZ, 1.9, delta);
        const lookTargetX = deskPositionX + (cameraRoutePosition.x - deskPositionX) * follow
          + clamp(smoothedVelocityX * 0.025, -avatarHeight * 0.025, avatarHeight * 0.025);
        const lookTargetZ = deskPositionZ + (cameraRoutePosition.z - deskPositionZ) * follow;
        cameraLookX = MathUtils.damp(cameraLookX, lookTargetX, 3.1, delta);
        cameraLookZ = MathUtils.damp(cameraLookZ, lookTargetZ, 3.1, delta);
        // User orbit (drag) + pinch zoom, softly damped and clamped so the
        // companion is never lost and the camera stays inside the room.
        const orbit = cameraOrbitRef?.current;
        orbitAzimuth = MathUtils.damp(orbitAzimuth, clamp(orbit?.azimuth ?? 0, -1.05, 1.05), 8, delta);
        orbitElevation = MathUtils.damp(orbitElevation, clamp(orbit?.elevation ?? 0, -0.12, 0.5), 8, delta);
        orbitZoom = MathUtils.damp(orbitZoom, clamp(orbit?.zoom ?? 1, 0.6, 2.1), 8, delta);
        const cameraLookY = avatarHeight * (bedPose ? 0.38 : 0.5);
        // Fixed Truman-Show cameras blend the look target (and the
        // camera offset) toward their focus point; the free camera
        // (focusBlend 0) keeps following the companion.
        focusBlend = MathUtils.damp(focusBlend, clamp(orbit?.focusBlend ?? 0, 0, 1), 3.2, delta);
        const fixedLookX = (orbit?.focusX ?? 0) * avatarHeight;
        const fixedLookZ = (orbit?.focusZ ?? 0) * avatarHeight;
        const camLookX = cameraLookX + (fixedLookX - cameraLookX) * focusBlend;
        const camLookZ = cameraLookZ + (fixedLookZ - cameraLookZ) * focusBlend;
        const offsetX = (baseCameraX - cameraLookX) * (1 - focusBlend);
        const offsetZ = (baseCameraZ - cameraLookZ) * (1 - focusBlend)
          + cameraDistance() * focusBlend;
        const cosA = Math.cos(orbitAzimuth);
        const sinA = Math.sin(orbitAzimuth);
        camera.position.set(
          camLookX + (offsetX * cosA + offsetZ * sinA) * orbitZoom,
          cameraLookY + avatarHeight * 0.32 + Math.sin(orbitElevation) * Math.hypot(offsetX, offsetZ) * orbitZoom,
          camLookZ + (-offsetX * sinA + offsetZ * cosA) * orbitZoom,
        );
        // Keep the camera inside the finished room volume at all times.
        camera.position.x = clamp(camera.position.x, -avatarHeight * 3.9, avatarHeight * 3.9);
        camera.position.y = clamp(camera.position.y, avatarHeight * 0.28, avatarHeight * 2.75);
        camera.position.z = clamp(camera.position.z, -avatarHeight * 0.4, avatarHeight * 5.25);
        camera.lookAt(camLookX, cameraLookY, camLookZ);

        const deskHeading = Math.atan2(
          monitorPositionX - modelRoot.position.x,
          monitorPositionZ - modelRoot.position.z,
        );
        const facingTarget = (bedPose ? 0 : moving || wanderTarget || sharedPositionRef?.current
          ? wanderHeading
          : atWindow
            ? routeHeading
            : playingAtDesk || checkingPlant
              ? deskHeading * 0.35
            : thinking
              ? Math.PI * 0.12
              : 0) * motionFactor;
        const facingDelta = Math.atan2(Math.sin(facingTarget - modelRoot.rotation.y), Math.cos(facingTarget - modelRoot.rotation.y));
        modelRoot.rotation.y += facingDelta * (1 - Math.exp(-4.5 * delta));

        const setBonePose = (name: BoneName, x: number, y: number, z: number, lambda = 3.5) => {
          const bone = bones.get(name);
          const base = baseRotations.get(name);
          if (!bone || !base) return;
          bone.rotation.set(
            MathUtils.damp(bone.rotation.x, base.x + x, lambda, delta),
            MathUtils.damp(bone.rotation.y, base.y + y, lambda, delta),
            MathUtils.damp(bone.rotation.z, base.z + z, lambda, delta),
          );
        };

        // Walk pose values already carry the speed amplitude; do not
        // scale them again here.
        setBonePose(
          'hips',
          0,
          walkPose.pelvisYaw
            + Math.sin(elapsed * 0.52) * 0.008 * idleSway * (1 - wanderBlend),
          walkPose.pelvisRoll
            + Math.sin(elapsed * 0.21) * 0.02 * idleSway * (1 - wanderBlend) * (1 - sleepBlend),
        );
        // Lateral weight shift over the stance leg (hips bone only, so
        // the planted foot does not slide with it).
        const hipsBone = bones.get('hips');
        const hipsBase = basePositions.get('hips');
        if (hipsBone && hipsBase) {
          hipsBone.position.x = hipsBase.x + walkPose.pelvisSway * avatarHeight;
        }
        // Simple procedural walk, phase-locked to forward distance
        // travelled: amplitude matched to speed and stride so feet stay
        // planted, knees bend only while that leg swings forward. The
        // authored clip read as a bizarre moonwalk on this rig, so it is
        // no longer used for the stroll.
        const legBlend = bedPose ? 0 : 1;
        const sitAmount = sleepBlend > 0.001 ? sleepPoseAt(sleepBlend).sit : 0;
        // Sitting: thigh near-horizontal, shin near-vertical so the feet
        // rest flat on the floor (hip joint 0.546h, thigh 0.221h, shin
        // 0.270h, mattress top 0.26h). Lying: legs straight, feet relaxed
        // into plantarflexion (toes away, negative).
        setBonePose('leftUpperLeg', walkPose.leftHip * legBlend + sitAmount * 1.45 + sleepBlend * 0.03, 0, 0, 42);
        setBonePose('rightUpperLeg', walkPose.rightHip * legBlend + sitAmount * 1.45 + sleepBlend * 0.03, 0, 0, 42);
        setBonePose('leftLowerLeg', -walkPose.leftKnee * 0.9 * legBlend - sitAmount * 1.42 - sleepBlend * 0.05, 0, 0, 42);
        setBonePose('rightLowerLeg', -walkPose.rightKnee * 0.9 * legBlend - sitAmount * 1.42 - sleepBlend * 0.05, 0, 0, 42);
        setBonePose('leftFoot', walkPose.leftFoot * legBlend + sitAmount * 0.02 - sleepBlend * 0.25, 0, 0, 42);
        setBonePose('rightFoot', walkPose.rightFoot * legBlend + sitAmount * 0.02 - sleepBlend * 0.25, 0, 0, 42);
        setBonePose(
          'spine',
          breath
            + (thinking ? 0.018 : speaking ? energy * 0.018 : 0)
            + (moving ? 0.008 : stretching ? Math.sin(elapsed * 1.25) * 0.018 : 0),
          // Torso twists between pelvis and shoulders (counter-rotation
          // chain: pelvis -> spine -> chest, head stays facing travel).
          walkPose.torsoTwist,
          0,
        );
        setBonePose('chest', Math.sin(elapsed * 0.9) * 0.008 * idleSway, walkPose.shoulderYaw + Math.sin(elapsed * 0.3) * 0.008 * idleSway * (1 - wanderBlend), Math.sin(elapsed * 0.4) * 0.005 * idleSway);
        // Gentle life only: no spontaneous gestures. Those read as
        // uncanny on this rig; breathing, micro-sway, blinking and a
        // slight head/gaze drift are enough.
        setBonePose('leftShoulder', 0, 0, 0);
        setBonePose('rightShoulder', 0, 0, 0);
        setBonePose(
          'head',
          (thinking ? 0.04 : 0)
            + (listening
              ? Math.sin(elapsed * 0.9) * 0.01 * idleSway
              : atWindow
                ? Math.sin(elapsed * 0.9) * 0.035 * idleSway
                : checkingPlant
                  ? 0.09 + Math.sin(elapsed * 0.9) * 0.018 * idleSway
                : Math.sin(elapsed * 0.5) * 0.012 * idleSway),
          (Math.sin(elapsed * 0.3) * 0.02 + Math.sin(elapsed * 0.13 + 1.7) * 0.045) * idleSway * (1 - sleepBlend) * (1 - wanderBlend)
            - walkPose.shoulderYaw * 0.4,
          (thinking ? -0.03 : Math.sin(elapsed * 0.4) * 0.006 * idleSway * (1 - sleepBlend))
            + cameraApproachBlend * 0.07,
        );
        const speechGesture = speaking ? motionFactor * energy * 0.3 : 0;
        // A short, gentle wave in the first seconds at the camera,
        // then he settles into a head-tilted chat with the viewers.
        const sinceCamera = cameraArrivedAt >= 0 ? elapsed - cameraArrivedAt : -1;
        const waveAmount = sinceCamera > 0.5 && sinceCamera < 3.6
          ? Math.sin(Math.min(1, (sinceCamera - 0.5) / 3.1) * Math.PI) * cameraApproachBlend
          : 0;
        // Arms (normalized space: facing -Z, left -X, T-pose palms down).
        // Upper arm Euler XYZ applies Z first: Rz(+-ARM_REST_Z) hangs the
        // arm along the body with the palm facing the thigh, then Rx
        // swings it in the sagittal plane (+X = forwards; desk/plant
        // reaches were negative, i.e. reaching backwards).
        // Elbow flexion is rotation Y on the lower arm (left -phi, right
        // +phi): the forearm points along +-X in its local space, so the
        // old rotation X merely twisted it around its own axis and the
        // elbow never actually bent — the chelou arms.
        const armSwingX = (side: 'left' | 'right') => {
          const phase = side === 'left' ? 0 : 1;
          if (stretching) return -0.1 + Math.sin(elapsed * 1.15 + phase * Math.PI) * 0.035;
          if (speaking) return 0.1 + Math.sin(elapsed * 0.9 + phase) * speechGesture * 0.12;
          if (playingAtDesk) return 0.34 + Math.sin(elapsed * 7.8 + phase * 1.4) * 0.012;
          if (checkingPlant) return (side === 'left' ? 0.3 : 0.24) + Math.sin(elapsed * 1.1 + phase) * 0.015;
          if (side === 'right' && waveAmount > 0) return 0.18 * waveAmount;
          const walkSwing = side === 'left' ? walkPose.leftArmSwing : walkPose.rightArmSwing;
          return Math.sin(elapsed * 0.6 + phase) * 0.015 * idleSway * (1 - wanderBlend)
            + walkSwing
            - sitAmount * 0.16
            + sleepBlend * 0.06;
        };
        const armHangZ = (side: 'left' | 'right') => {
          const sign = side === 'left' ? 1 : -1;
          if (speaking) return sign * (1.38 + speechGesture * 0.02);
          if (stretching) return sign * (ARM_REST_Z - 0.14 + Math.sin(elapsed * 1.15) * 0.02);
          if (playingAtDesk || checkingPlant) return sign * 1.34;
          // Right arm rises from its hang to a friendly wave height.
          if (side === 'right' && waveAmount > 0) {
            return -ARM_REST_Z + (0.62 + ARM_REST_Z) * waveAmount;
          }
          return sign * (ARM_REST_Z + Math.sin(elapsed * 0.9 + (side === 'left' ? 0 : 0.6)) * 0.008 * idleSway);
        };
        const elbowFlex = (side: 'left' | 'right') => {
          if (speaking) return 0.42 + speechGesture * 0.25;
          if (stretching) return 0.08;
          if (playingAtDesk) return 0.62;
          if (checkingPlant) return 0.52;
          if (side === 'right' && waveAmount > 0) {
            return 0.3 + Math.sin(elapsed * 6.2) * 0.22 * waveAmount;
          }
          const walkElbow = side === 'left' ? walkPose.leftElbow : walkPose.rightElbow;
          return walkElbow - sitAmount * 0.04 + sleepBlend * 0.06;
        };
        setBonePose('leftUpperArm', armSwingX('left'), 0, armHangZ('left'));
        setBonePose('rightUpperArm', armSwingX('right'), 0, armHangZ('right'));
        setBonePose('leftLowerArm', 0, -elbowFlex('left'), 0);
        setBonePose('rightLowerArm', 0, elbowFlex('right'), 0);
        setBonePose('leftHand', 0, 0, 0);
        setBonePose('rightHand', 0, 0, Math.sin(elapsed * 6.2) * 0.35 * waveAmount);
        if (false as boolean) {
          const footPhase = getRoomWalkFootPhase(walkCycles);
          const { leftStance, rightStance } = footPhase;
          const leftFoot = bones.get('leftFoot');
          const rightFoot = bones.get('rightFoot');
          const leftUpperLeg = bones.get('leftUpperLeg');
          const leftLowerLeg = bones.get('leftLowerLeg');
          const rightUpperLeg = bones.get('rightUpperLeg');
          const rightLowerLeg = bones.get('rightLowerLeg');
          const leftRestRoot = footRestRootQuaternions.get('leftFoot');
          const rightRestRoot = footRestRootQuaternions.get('rightFoot');
          const leftGroundHeight = footGroundHeights.get('leftFoot');
          const rightGroundHeight = footGroundHeights.get('rightFoot');
          const gaitForward = new Vector3(routeTangent.x, 0, routeTangent.z);
          // Each foot swings once per complete cycle, so its landing advances
          // by the same distance as the root travels during that full cycle.
          const swingLength = roomWalkStrideLengthForSegment(walkSegmentDistance, avatarHeight);
          const footLift = avatarHeight * 0.04;
          const footHalfStanceWidth = avatarHeight * 0.045;
          modelRoot.updateWorldMatrix(true, false);
          const rootRotation = modelRoot.getWorldQuaternion(new Quaternion());

          if (leftFoot && leftGroundHeight !== undefined) {
            const leftRestRotation = rootRotation.clone().multiply(leftRestRoot ?? new Quaternion());
            const leftLandingPoint = roomFootLandingPoint(
              activeRoutePoints,
              routeProgress,
              routeDirection,
              swingLength,
              leftStance ? 1 : footPhase.leftSwingProgress,
              'left',
              footHalfStanceWidth,
            );
            const leftLandingTarget = new Vector3(leftLandingPoint.x, leftGroundHeight, leftLandingPoint.z);
            updateFootLock(
              leftFootLock,
              leftStance,
              leftFoot,
              leftGroundHeight,
              leftStance && !leftFootLock.planted ? leftLandingTarget : undefined,
              leftStance && !leftFootLock.planted ? leftRestRotation : undefined,
            );
            const swingProgress = footPhase.leftSwingProgress;
            const target = leftStance
              ? leftFootLock.anchor
              : getSwingFootTargetToLanding(
                leftFootLock.anchor,
                leftLandingTarget,
                swingProgress,
                leftGroundHeight,
                footLift,
              );
            const footRotation = leftStance
              ? leftFootLock.anchorQuaternion
              : rootRotation.clone().multiply(leftRestRoot ?? new Quaternion());
            if (!leftStance) {
              footRotation.multiply(
                new Quaternion().setFromAxisAngle(
                  new Vector3(1, 0, 0),
                  Math.sin(Math.PI * swingProgress) * 0.12,
                ),
              );
            }
            if (leftUpperLeg && leftLowerLeg) {
              solveGroundedLeg({
                upperLeg: leftUpperLeg,
                lowerLeg: leftLowerLeg,
                foot: leftFoot,
                anchor: target,
                footRestWorldQuaternion: footRotation,
                kneePoleDirection: gaitForward,
              });
            }
          }

          if (rightFoot && rightGroundHeight !== undefined) {
            const rightRestRotation = rootRotation.clone().multiply(rightRestRoot ?? new Quaternion());
            const rightLandingPoint = roomFootLandingPoint(
              activeRoutePoints,
              routeProgress,
              routeDirection,
              swingLength,
              rightStance ? 1 : footPhase.rightSwingProgress,
              'right',
              footHalfStanceWidth,
            );
            const rightLandingTarget = new Vector3(rightLandingPoint.x, rightGroundHeight, rightLandingPoint.z);
            updateFootLock(
              rightFootLock,
              rightStance,
              rightFoot,
              rightGroundHeight,
              rightStance && !rightFootLock.planted ? rightLandingTarget : undefined,
              rightStance && !rightFootLock.planted ? rightRestRotation : undefined,
            );
            const swingProgress = footPhase.rightSwingProgress;
            const target = rightStance
              ? rightFootLock.anchor
              : getSwingFootTargetToLanding(
                rightFootLock.anchor,
                rightLandingTarget,
                swingProgress,
                rightGroundHeight,
                footLift,
              );
            const footRotation = rightStance
              ? rightFootLock.anchorQuaternion
              : rootRotation.clone().multiply(rightRestRoot ?? new Quaternion());
            if (!rightStance) {
              footRotation.multiply(
                new Quaternion().setFromAxisAngle(
                  new Vector3(1, 0, 0),
                  Math.sin(Math.PI * swingProgress) * 0.12,
                ),
              );
            }
            if (rightUpperLeg && rightLowerLeg) {
              solveGroundedLeg({
                upperLeg: rightUpperLeg,
                lowerLeg: rightLowerLeg,
                foot: rightFoot,
                anchor: target,
                footRestWorldQuaternion: footRotation,
                kneePoleDirection: gaitForward,
              });
            }
          }
        } else {
          leftFootLock.planted = false;
          rightFootLock.planted = false;
        }

        const lookX = Math.sin(elapsed * (thinking || atWindow ? 0.72 : 0.31))
          * (thinking ? 0.06 : playingAtDesk ? 0.02 : 0.025)
          * idleSway;
        const lookY = avatarHeight * (playingAtDesk ? 0.68 : checkingPlant ? 0.62 : listening ? 0.79 : thinking ? 0.73 : 0.76)
          + Math.sin(elapsed * 0.47) * avatarHeight * 0.008 * idleSway;
        const gazeX = atCamera
          ? camera.position.x
          : atWindow
            ? windowPositionX
          : playingAtDesk
            ? monitorPositionX
            : checkingPlant
              ? avatarHeight * (LIVE_BEDROOM_DESK_X_RATIO - 0.2)
            : modelRoot.position.x + lookX * avatarHeight;
        gazeTarget.position.set(
          gazeX,
          lookY,
          atCamera
            ? camera.position.z
            : atWindow
              ? windowGlassZ - avatarHeight * 0.22
            : playingAtDesk
              ? monitorPositionZ
              : checkingPlant
                ? avatarHeight * -0.52
              : avatarHeight * 2.6,
        );

        const expressions = vrm.expressionManager;
        if (expressions) {
          const now = performance.now();
          if (now >= nextBlink) {
            blinkStarted = now;
            nextBlink = now + 2600 + Math.random() * 2600;
          }
          const blinkElapsed = blinkStarted < 0 ? Infinity : now - blinkStarted;
          const automaticBlink = blinkElapsed < 170
            ? Math.sin((blinkElapsed / 170) * Math.PI)
            : 0;
          const blink = sleeping ? 1 : Math.max(automaticBlink, blinkingRef.current ? 1 : 0);
          const targetMouth = !sleeping && speaking ? clamp((audioLevelRef.current - 0.014) * 3.1, 0, 0.92) : 0;
          smoothedMouth = MathUtils.damp(smoothedMouth, targetMouth, 15, delta);
          const setExpression = (name: string, value: number) => {
            if (expressions.getExpression(name)) expressions.setValue(name, value);
          };
          setExpression('blink', blink);
          setExpression('aa', smoothedMouth);
          const mouthShape = 0.72 + Math.sin(elapsed * 5.3) * 0.18;
          setExpression('ih', smoothedMouth * Math.max(0, 0.45 - mouthShape));
          setExpression('ee', smoothedMouth * Math.max(0, mouthShape - 0.58));
          setExpression('ou', smoothedMouth * (1 - Math.abs(Math.sin(elapsed * 4.1))) * 0.38);
          setExpression('happy', happyRef.current ? 0.55 : atCamera ? 0.4 : speaking ? 0.08 + energy * 0.12 : 0);
        }

        // Procedural idle only: the CC0 idle retarget overwrote the
        // procedural pose with a static arms-out stance. Breathing, sway,
        // head/gaze, blinking, speech and spontaneous gestures above are
        // the living idle; no walk, no frozen clip.
        vrm.update(delta);
      }

      renderer.render(scene, camera);
    });

    return () => {
      disposed = true;
      window.clearInterval(weatherTimer);
      resizeObserver.disconnect();
      motionPreference.removeEventListener('change', updateMotionPreference);
      renderer.setAnimationLoop(null);
      renderer.dispose();
      bedroom?.dispose();
      for (const motion of motionSources.values()) motion.mixer.stopAllAction();
      if (motionPackScene) VRMUtils.deepDispose(motionPackScene);
      if (vrm) VRMUtils.deepDispose(vrm.scene);
      scene.clear();
      if (renderer.domElement.parentElement === host) host.removeChild(renderer.domElement);
    };
  }, []);

  return (
    <div className="live-vrm-avatar" data-testid="live-vrm-avatar" data-loaded={loaded}>
      <div
        ref={hostRef}
        className={`live-vrm-canvas${loaded && !error ? ' live-vrm-canvas--visible' : ''}`}
        aria-label="Personnage Maxime en 3D"
        data-testid="canvas-live-vrm"
      />
      {!loaded && !error && (
        <div className="live-vrm-placeholder" role="status" aria-live="polite">
          <span className="live-vrm-progress-track" aria-hidden="true"><i style={{ transform: `scaleX(${Math.max(0.12, loadProgress)})` }} /></span>
          <span>{loadProgress > 0 ? 'Chargement du personnage 3D…' : 'Préparation du personnage 3D…'}</span>
        </div>
      )}
      {error && <span className="live-vrm-notice live-vrm-notice--error" role="status">{error}</span>}
    </div>
  );
}

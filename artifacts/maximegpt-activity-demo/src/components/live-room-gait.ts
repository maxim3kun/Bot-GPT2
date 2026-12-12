import { Quaternion } from 'three';

export const ROOM_WALK_CYCLE_SECONDS = 1.9;

export interface RoomWalkPose {
  leftHip: number;
  rightHip: number;
  leftKnee: number;
  rightKnee: number;
  leftFoot: number;
  rightFoot: number;
  leftArmSwing: number;
  rightArmSwing: number;
  pelvisSway: number;
  pelvisYaw: number;
  pelvisRoll: number;
  shoulderYaw: number;
  leftElbow: number;
  rightElbow: number;
  bodyBob: number;
  torsoTwist: number;
}

export interface RoomWalkFootPhase {
  leftStance: boolean;
  rightStance: boolean;
  leftSwingProgress: number;
  rightSwingProgress: number;
}

export interface RoomRoutePoint {
  x: number;
  z: number;
}

export function createQuadraticRoomRoute(
  start: RoomRoutePoint,
  control: RoomRoutePoint,
  end: RoomRoutePoint,
  segments = 28,
): RoomRoutePoint[] {
  const safeSegments = Math.max(2, Math.floor(segments));
  return Array.from({ length: safeSegments + 1 }, (_, index) => {
    const t = index / safeSegments;
    const inverse = 1 - t;
    return {
      x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
      z: inverse * inverse * start.z + 2 * inverse * t * control.z + t * t * end.z,
    };
  });
}

export interface RoomRotationTrack {
  bone: string;
  values: readonly number[];
}

export interface RoomWalkClip {
  duration: number;
  times: readonly number[];
  tracks: readonly RoomRotationTrack[];
}

// One full cycle (two steps) covers 0.46 avatar heights. During stance
// (62% of the cycle) the foot must travel backwards relative to the body
// at exactly body speed, otherwise it visibly surfs/skates. With leg
// length ~0.48 heights, stance foot travel is 2*L*sin(hipAmplitude), and
// body travel during stance is stride*0.62; equating them gives
// sin(hipAmplitude) = 0.46*0.62/(2*0.48) ~= 0.297.
export const ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO = 0.46;
export const ROOM_WALK_LEG_LENGTH_RATIO = 0.48;
export const ROOM_WALK_STANCE_FRACTION = 0.62;
export const ROOM_WALK_HIP_AMPLITUDE = Math.asin(
  (ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO * ROOM_WALK_STANCE_FRACTION)
    / (2 * ROOM_WALK_LEG_LENGTH_RATIO),
);
// Upper-arm Z rotation from the normalized T-pose that hangs the arm
// along the body (~8 degrees out). 1.18 left the arms ~22 degrees out
// with palms forward: the surfer pose.
export const ARM_REST_Z = 1.42;
export const ARM_MAX_OUT_Z = 1.3;

const TWO_PI = Math.PI * 2;
const LEFT_SWING_START = 0.12;
const LEFT_SWING_END = 0.5;
const RIGHT_SWING_START = 0.62;
const RIGHT_SWING_END = 1;
export const ROOM_WALK_SWING_FRACTION = LEFT_SWING_END - LEFT_SWING_START;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function swingProgress(phase: number, start: number, end: number): number {
  return phase >= start && phase < end
    ? clamp((phase - start) / (end - start), 0, 1)
    : 0;
}

export function getRoomWalkFootPhase(cycles: number): RoomWalkFootPhase {
  const phase = ((cycles % 1) + 1) % 1;
  const leftSwingProgress = swingProgress(phase, LEFT_SWING_START, LEFT_SWING_END);
  const rightSwingProgress = swingProgress(phase, RIGHT_SWING_START, RIGHT_SWING_END);
  return {
    leftStance: leftSwingProgress === 0,
    rightStance: rightSwingProgress === 0,
    leftSwingProgress,
    rightSwingProgress,
  };
}

export function roomRouteLength(points: readonly RoomRoutePoint[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    length += Math.hypot(current.x - previous.x, current.z - previous.z);
  }
  return length;
}

/**
 * Convert real movement distance into repeated gait cycles. The cycle is
 * distance-driven so a short route does not stretch one step across the room.
 */
export function roomWalkCyclesForDistance(distance: number, avatarHeight: number): number {
  const strideLength = Math.max(avatarHeight, 0) * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO;
  if (!Number.isFinite(distance) || !Number.isFinite(strideLength) || strideLength <= 1e-8) return 0;
  return Math.max(0, distance) / strideLength;
}

/**
 * Choose a stride length for a particular walk so the avatar reaches a stable
 * step phase at the destination instead of stopping halfway through a stride.
 */
export function roomWalkStrideLengthForSegment(distance: number, avatarHeight: number): number {
  const safeHeight = Math.max(0, avatarHeight);
  const safeDistance = Math.max(0, distance);
  const nominalStrideLength = safeHeight * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO;
  if (
    !Number.isFinite(safeDistance)
    || !Number.isFinite(nominalStrideLength)
    || nominalStrideLength <= 1e-8
  ) {
    return 0;
  }
  if (safeDistance <= 1e-8) return nominalStrideLength;

  const completeCycles = Math.max(1, Math.round(safeDistance / nominalStrideLength));
  return safeDistance / completeCycles;
}

export function roomWalkCyclesForSegmentDistance(
  distance: number,
  segmentDistance: number,
  avatarHeight: number,
): number {
  if (!Number.isFinite(distance) || !Number.isFinite(segmentDistance) || segmentDistance <= 1e-8) {
    return roomWalkCyclesForDistance(distance, avatarHeight);
  }
  const nominalStrideLength = Math.max(0, avatarHeight) * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO;
  if (nominalStrideLength <= 1e-8) return 0;
  const completeCycles = Math.max(1, Math.round(segmentDistance / nominalStrideLength));
  return clamp(distance / segmentDistance, 0, 1) * completeCycles;
}

/**
 * A deliberately restrained walk cycle for this specific VRM.
 * Phase is driven by route distance, not wall-clock time, so the steps stay
 * coupled to the character's movement through the room.
 */
interface LegPose { hip: number; knee: number; foot: number }

function legPoseAt(phase: number, swingStart: number): LegPose {
  const swingFraction = 1 - ROOM_WALK_STANCE_FRACTION;
  const local = (((phase - swingStart) % 1) + 1) % 1;
  const sinAmplitude = Math.sin(ROOM_WALK_HIP_AMPLITUDE);
  if (local < swingFraction) {
    // Swing: foot leaves behind the body and lands ahead. Smoothstep in
    // foot-offset space; the knee flexes early (peak just after toe-off,
    // like a human leg folding to clear the floor) and extends again
    // before touchdown. The ankle starts plantarflexed from toe-off,
    // dorsiflexes for clearance, then levels for heel strike.
    const p = local / swingFraction;
    const eased = p * p * (3 - 2 * p);
    const hip = Math.asin(-sinAmplitude + 2 * sinAmplitude * eased);
    return {
      hip,
      knee: Math.sin(Math.PI * Math.pow(p, 0.82)) * 0.72,
      foot: -hip * 0.4 + Math.sin(Math.PI * p) * 0.2 - 0.16 * (1 - p) * (1 - p),
    };
  }
  // Stance: foot offset decreases LINEARLY with phase, so the planted
  // foot moves backwards relative to the body at exactly body speed.
  // A sinusoidal hip (the previous gait) makes stance foot speed vary
  // from zero to 1.57x body speed, which is precisely the surfing look.
  // Knee: soft loading response early, near-straight mid-stance.
  // Ankle: foot stays roughly flat, then plantarflexes into toe-off
  // (negative = toes push down/back; positive would lift the toes).
  const q = (local - swingFraction) / ROOM_WALK_STANCE_FRACTION;
  const hip = Math.asin(sinAmplitude - 2 * sinAmplitude * q);
  const toeOff = smoothstep01((q - 0.78) / 0.22);
  return {
    hip,
    knee: 0.02 + 0.07 * Math.sin(Math.PI * Math.min(1, q * 1.6)) * (1 - q * 0.55),
    foot: -hip * 0.82 - toeOff * 0.3 + 0.13 * (1 - smoothstep01(q / 0.12)),
  };
}

const smoothstep01 = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/**
 * Stride-length scale for a given gait amplitude. Step length must shrink
 * with amplitude (sin of the hip swing), otherwise the planted foot moves
 * backwards slower than the body and surfs forwards — exactly what an
 * amplitude floor at low speed used to cause. Phase advance per metre is
 * 1 / (nominalStride * roomWalkStrideScale(amplitude)).
 */
export function roomWalkStrideScale(amplitude: number): number {
  const a = clamp(Number.isFinite(amplitude) ? amplitude : 0, 0, 1);
  return Math.sin(a * ROOM_WALK_HIP_AMPLITUDE) / Math.sin(ROOM_WALK_HIP_AMPLITUDE);
}

/**
 * Walk pose at a phase, scaled by `amplitude` (0 = standing neutral,
 * 1 = full stroll stride). Amplitude follows real speed with NO floor:
 * starting, slowing and stopping shrink the steps toward neutral instead
 * of gliding on full-size steps. Pair with roomWalkStrideScale so the
 * stance foot speed matches body speed at every amplitude.
 *
 * Sign conventions (this VRM's normalized space: facing -Z, left -X):
 * hip/shoulder flexion is +X, knee bend -X, elbow flexion is rotation Y
 * (left -phi, right +phi — see live-vrm-avatar). Pelvis yaw is negative
 * when the left leg is forward (left pelvis forward), shoulders counter
 * it; both signs were previously inverted, which read as robotic.
 * leftElbow/rightElbow are total elbow flexion in radians.
 */
export function getRoomWalkPose(seconds: number, amplitude = 1): RoomWalkPose {
  const a = clamp(Number.isFinite(amplitude) ? amplitude : 1, 0, 1);
  const cycle = ((seconds % ROOM_WALK_CYCLE_SECONDS) + ROOM_WALK_CYCLE_SECONDS)
    % ROOM_WALK_CYCLE_SECONDS;
  const phase = cycle / ROOM_WALK_CYCLE_SECONDS;
  const left = legPoseAt(phase, LEFT_SWING_START);
  const right = legPoseAt(phase, RIGHT_SWING_START);
  const swing = (left.hip - right.hip) / 2;
  const leftArmSwing = -left.hip * 0.7;
  const rightArmSwing = -right.hip * 0.7;
  // Elbow flexes a little more as that arm swings forwards, relaxes as
  // it swings back; never fully straight, never folded.
  const elbow = (armSwing: number) => 0.14 + (0.13 + armSwing * 0.45) * a;
  return {
    leftHip: left.hip * a,
    rightHip: right.hip * a,
    leftKnee: left.knee * a,
    rightKnee: right.knee * a,
    leftFoot: left.foot * a,
    rightFoot: right.foot * a,
    leftArmSwing: leftArmSwing * a,
    rightArmSwing: rightArmSwing * a,
    // Lateral weight shift toward the stance leg (left swing peaks near
    // phase 0.31, weight on the right = +X in normalized space).
    pelvisSway: Math.sin(phase * TWO_PI) * 0.006 * a,
    pelvisYaw: -swing * 0.18 * a,
    // Pelvis drops slightly toward the swing side.
    pelvisRoll: Math.sin(phase * TWO_PI) * 0.035 * a,
    shoulderYaw: swing * 0.22 * a,
    leftElbow: elbow(leftArmSwing),
    rightElbow: elbow(rightArmSwing),
    // Dip at double support (phase ~0.06/0.56), level at mid-stance;
    // never a lift, so planted feet stay planted.
    bodyBob: -0.0055 * (0.5 + 0.5 * Math.cos((phase - 0.06) * TWO_PI * 2)) * a * a,
    torsoTwist: swing * 0.12 * a,
  };
}

/**
 * Sleep transition keyframes (height ratios), played forwards to lie
 * down and backwards to get up, aligned with the bedroom scene: bed
 * centre (-1.5, -0.55), length 1.25 (x -2.125..-0.875), width 0.62
 * (z -0.86..-0.24), mattress top 0.26, duvet top ~0.295, pillow centre
 * x -1.84 / top 0.33. This VRM's proportions (measured): hip joint at
 * 0.546h, hips origin 0.584h, head joint 0.879h, thigh 0.221h, shin
 * 0.270h, ankle 0.055h.
 *
 * Choreography: stand at the approach point -> sit on the bed edge
 * (hips ON the mattress at z -0.30, just inside the -0.24 edge; the
 * old sitZ -0.14 left the hips floating in front of the bed, and sitY
 * -0.19 left them ~7cm too high) with feet flat on the floor in front
 * -> tip sideways along the bed (rotZ) while the legs swing up and
 * straighten, buttocks pivoting on the mattress -> roll onto his back
 * (rotX). Tipping then rolling keeps the head arcing over the bed;
 * rotating both axes at once swung the head back toward the wall.
 * Lying: root (feet) x -0.93, so the head centre lands at x ~-1.86,
 * on the pillow; body plane y 0.38 puts the back on the duvet.
 */
export interface SleepPose {
  x: number; z: number; y: number;
  rotX: number; rotZ: number;
  /** 0 standing/lying straight, 1 sitting with bent hips and knees. */
  sit: number;
}
export const SLEEP_SIT_X = -1.08;
export const SLEEP_SIT_Z = -0.3;
export const SLEEP_SIT_Y = -0.23;
export const SLEEP_LIE_X = -0.93;
export const SLEEP_LIE_Z = -0.55;
export const SLEEP_LIE_Y = 0.38;
export function sleepPoseAt(blend: number): SleepPose {
  const t = clamp(blend, 0, 1);
  const sitIn = smoothstep01(t / 0.26);
  const tip = smoothstep01((t - 0.3) / 0.38);
  const roll = smoothstep01((t - 0.66) / 0.3);
  // Legs stay folded while the body starts tipping (swing up), then
  // straighten along the bed.
  const sit = sitIn * (1 - smoothstep01((tip - 0.25) / 0.65));
  // Root height while tipping: hips pivot on the mattress, so the root
  // rises as cos(tip) falls. On his side the body centre sits a
  // half-width above the mattress (0.35), on his back a half-thickness
  // above the duvet (0.38).
  const tipY = 0.35 - 0.584 * Math.cos(tip * Math.PI / 2);
  const y = SLEEP_SIT_Y * sitIn * (1 - tip)
    + tipY * tip
    + (SLEEP_LIE_Y - 0.35) * roll
    + Math.sin(tip * Math.PI) * 0.03;
  return {
    x: -1.05 + (SLEEP_SIT_X + 1.05) * sitIn + (SLEEP_LIE_X - SLEEP_SIT_X) * tip,
    z: 0.02 + (SLEEP_SIT_Z - 0.02) * sitIn + (SLEEP_LIE_Z - SLEEP_SIT_Z) * tip,
    y,
    // Slight lean back while seated, then roll onto his back.
    rotX: -0.07 * sitIn * (1 - tip) - roll * Math.PI / 2 + 0,
    rotZ: tip * Math.PI / 2,
    sit,
  };
}

/**
 * Retarget a source walk by applying its rotation changes relative to its
 * first pose. This preserves the VRM's own rest pose instead of copying the
 * source rig's absolute arm and leg angles.
 */
export function applyRetargetedWalkAnimation(
  clip: RoomWalkClip,
  bones: ReadonlyMap<string, { quaternion: Quaternion }>,
  baseQuaternions: ReadonlyMap<string, Quaternion>,
  seconds: number,
  intensity = 0.2,
  allowedBones?: ReadonlySet<string>,
): void {
  if (clip.duration <= 0 || clip.times.length < 2) return;
  const time = ((seconds % clip.duration) + clip.duration) % clip.duration;
  let upperFrame = 1;
  while (upperFrame < clip.times.length - 1 && clip.times[upperFrame]! <= time) {
    upperFrame += 1;
  }
  const lowerFrame = upperFrame - 1;
  const lowerTime = clip.times[lowerFrame] ?? 0;
  const upperTime = clip.times[upperFrame] ?? clip.duration;
  const frameBlend = upperTime > lowerTime
    ? clamp((time - lowerTime) / (upperTime - lowerTime), 0, 1)
    : 0;
  const sourceFirstPose = new Quaternion();
  const sourceCurrentPose = new Quaternion();
  const sourceNextPose = new Quaternion();
  const sourceDelta = new Quaternion();
  const scaledDelta = new Quaternion();
  const target = new Quaternion();

  for (const track of clip.tracks) {
    if (allowedBones && !allowedBones.has(track.bone)) continue;
    const bone = bones.get(track.bone);
    const base = baseQuaternions.get(track.bone);
    if (!bone || !base || track.values.length < clip.times.length * 4) continue;

    const readFrame = (frame: number, output: Quaternion) => {
      const offset = frame * 4;
      return output.set(
        track.values[offset] ?? 0,
        track.values[offset + 1] ?? 0,
        track.values[offset + 2] ?? 0,
        track.values[offset + 3] ?? 1,
      ).normalize();
    };

    readFrame(0, sourceFirstPose);
    readFrame(lowerFrame, sourceCurrentPose);
    readFrame(upperFrame, sourceNextPose);
    sourceCurrentPose.slerp(sourceNextPose, frameBlend);
    sourceDelta.copy(sourceFirstPose).invert().multiply(sourceCurrentPose);
    scaledDelta.identity().slerp(sourceDelta, clamp(intensity, 0, 1));
    target.copy(base).multiply(scaledDelta).normalize();
    bone.quaternion.copy(target);
  }
}

const WALK_CLIP_LEG_BONES = new Set([
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot',
]);

/**
 * Sample the Quaternius Walk_Loop clip in this VRM's normalized-bone space.
 *
 * The clip was extracted in a mirrored rig convention (character facing
 * +Z, left side +X); this VRM's normalized bones face -Z with the left
 * side at -X. Conjugating each quaternion by a half-turn about Y
 * (x, y, z, w) -> (-x, y, -z, w) maps it into the VRM convention: hip
 * flexion and knee bend get the anatomical signs, and the arms hang down
 * (+/-1.18 rad about Z at rest) instead of rising into a T-pose. Applying
 * the raw clip was what made the retargeted walk look broken.
 *
 * Leg tracks are softened toward straight-down so the slow companion
 * stroll does not read as marching; arms, hips, spine and head keep the
 * authored motion.
 */
export function sampleRoomWalkClipPose(
  clip: RoomWalkClip,
  seconds: number,
  target: Map<string, Quaternion>,
  legIntensity = 0.75,
): void {
  if (clip.duration <= 0 || clip.times.length < 2) return;
  const time = ((seconds % clip.duration) + clip.duration) % clip.duration;
  let upperFrame = 1;
  while (upperFrame < clip.times.length - 1 && clip.times[upperFrame]! <= time) {
    upperFrame += 1;
  }
  const lowerFrame = upperFrame - 1;
  const lowerTime = clip.times[lowerFrame] ?? 0;
  const upperTime = clip.times[upperFrame] ?? clip.duration;
  const frameBlend = upperTime > lowerTime
    ? clamp((time - lowerTime) / (upperTime - lowerTime), 0, 1)
    : 0;
  const identity = new Quaternion();
  for (const track of clip.tracks) {
    if (track.values.length < clip.times.length * 4) continue;
    const readFrame = (frame: number) => {
      const offset = frame * 4;
      // Mirror into VRM normalized space: (-x, y, -z, w).
      return new Quaternion(
        -(track.values[offset] ?? 0),
        track.values[offset + 1] ?? 0,
        -(track.values[offset + 2] ?? 0),
        track.values[offset + 3] ?? 1,
      ).normalize();
    };
    const pose = readFrame(lowerFrame).slerp(readFrame(upperFrame), frameBlend);
    if (WALK_CLIP_LEG_BONES.has(track.bone)) {
      pose.slerp(identity, 1 - clamp(legIntensity, 0, 1));
    }
    const existing = target.get(track.bone);
    if (existing) existing.copy(pose);
    else target.set(track.bone, pose);
  }
}

export function routeProgressFromPosition(
  x: number,
  z: number,
  points: readonly RoomRoutePoint[],
): number {
  if (points.length < 2) return 0;
  let totalLength = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    totalLength += Math.hypot(current.x - previous.x, current.z - previous.z);
  }
  if (totalLength <= 1e-8) return 0;

  let distanceBefore = 0;
  let nearestDistanceSquared = Infinity;
  let nearestProgress = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    const dx = current.x - previous.x;
    const dz = current.z - previous.z;
    const segmentLength = Math.hypot(dx, dz);
    const lengthSquared = segmentLength * segmentLength;
    if (lengthSquared <= 1e-8) continue;

    const projection = clamp(((x - previous.x) * dx + (z - previous.z) * dz) / lengthSquared, 0, 1);
    const offsetX = x - (previous.x + dx * projection);
    const offsetZ = z - (previous.z + dz * projection);
    const distanceSquared = offsetX * offsetX + offsetZ * offsetZ;
    if (distanceSquared < nearestDistanceSquared) {
      nearestDistanceSquared = distanceSquared;
      nearestProgress = (distanceBefore + segmentLength * projection) / totalLength;
    }
    distanceBefore += segmentLength;
  }
  return clamp(nearestProgress, 0, 1);
}

export function roomRoutePointAtProgress(
  points: readonly RoomRoutePoint[],
  progress: number,
): RoomRoutePoint {
  if (points.length === 0) return { x: 0, z: 0 };
  if (points.length === 1) return points[0]!;

  let totalLength = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    totalLength += Math.hypot(current.x - previous.x, current.z - previous.z);
  }
  if (totalLength <= 1e-8) return points[0]!;

  let remaining = clamp(progress, 0, 1) * totalLength;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    const segmentLength = Math.hypot(current.x - previous.x, current.z - previous.z);
    if (segmentLength <= 1e-8) continue;
    if (remaining <= segmentLength) {
      const ratio = remaining / segmentLength;
      return {
        x: previous.x + (current.x - previous.x) * ratio,
        z: previous.z + (current.z - previous.z) * ratio,
      };
    }
    remaining -= segmentLength;
  }
  return points[points.length - 1]!;
}

/** Direction of travel on the same distance-based route used by the avatar root. */
export function roomRouteTangentAtProgress(
  points: readonly RoomRoutePoint[],
  progress: number,
  direction: 1 | -1 = 1,
): RoomRoutePoint {
  if (points.length < 2) return { x: 0, z: 1 };

  let totalLength = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    totalLength += Math.hypot(current.x - previous.x, current.z - previous.z);
  }
  if (totalLength <= 1e-8) return { x: 0, z: 1 };

  let remaining = clamp(progress, 0, 1) * totalLength;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    const dx = current.x - previous.x;
    const dz = current.z - previous.z;
    const segmentLength = Math.hypot(dx, dz);
    if (segmentLength <= 1e-8) continue;
    if (remaining <= segmentLength || index === points.length - 1) {
      return {
        x: dx === 0 ? 0 : (dx / segmentLength) * direction,
        z: dz === 0 ? 0 : (dz / segmentLength) * direction,
      };
    }
    remaining -= segmentLength;
  }
  return { x: 0, z: 1 };
}

/**
 * Smooth the heading across sampled curve segments so the avatar does not
 * make tiny steering corrections at every point on the path.
 */
export function roomRouteHeadingAtProgress(
  points: readonly RoomRoutePoint[],
  progress: number,
  direction: 1 | -1 = 1,
  sampleWindow = 0.018,
): RoomRoutePoint {
  if (points.length < 2) return { x: 0, z: 1 };
  const safeProgress = clamp(progress, 0, 1);
  const window = clamp(sampleWindow, 0.001, 0.08);
  const from = roomRoutePointAtProgress(points, Math.max(0, safeProgress - window));
  const to = roomRoutePointAtProgress(points, Math.min(1, safeProgress + window));
  const dx = (to.x - from.x) * direction;
  const dz = (to.z - from.z) * direction;
  const length = Math.hypot(dx, dz);
  if (length <= 1e-8) return roomRouteTangentAtProgress(points, safeProgress, direction);
  return { x: dx / length, z: dz / length };
}

/**
 * Predict a foot's touchdown on the route and preserve its anatomical side.
 * Landing from the route centerline prevents an old world-space foot anchor
 * from carrying one leg across the other when the character turns.
 */
export function roomFootLandingPoint(
  points: readonly RoomRoutePoint[],
  progress: number,
  direction: 1 | -1,
  strideLength: number,
  swingProgress: number,
  side: 'left' | 'right',
  halfStanceWidth: number,
): RoomRoutePoint {
  const routeLength = roomRouteLength(points);
  if (routeLength <= 1e-8) return points[0] ?? { x: 0, z: 0 };

  const remainingSwingDistance = Math.max(0, strideLength)
    * ROOM_WALK_SWING_FRACTION
    * (1 - clamp(swingProgress, 0, 1));
  const landingProgress = clamp(
    progress + direction * remainingSwingDistance / routeLength,
    0,
    1,
  );
  const landing = roomRoutePointAtProgress(points, landingProgress);
  const forward = roomRouteHeadingAtProgress(points, landingProgress, direction);
  const sideSign = side === 'left' ? -1 : 1;
  const sideOffset = Math.max(0, halfStanceWidth) * sideSign;

  // With Three.js world-up +Y and forward +Z, anatomical left is -X.
  // Keep foot targets on their own side or the IK solver makes the legs cross.
  return {
    x: landing.x + forward.z * sideOffset,
    z: landing.z - forward.x * sideOffset,
  };
}

export function roomWalkTimeForProgress(progress: number, duration: number): number {
  return clamp(progress, 0, 1) * Math.max(0, duration);
}

export interface RoomObstacleRect { kind: 'rect'; minX: number; maxX: number; minZ: number; maxZ: number }
export interface RoomObstacleCircle { kind: 'circle'; x: number; z: number; radius: number }
export type RoomObstacle = RoomObstacleRect | RoomObstacleCircle;

function segmentIntersectsRect(a: RoomRoutePoint, b: RoomRoutePoint, r: RoomObstacleRect): boolean {
  // Slab test; endpoints inside also count.
  const dx = b.x - a.x; const dz = b.z - a.z;
  let tMin = 0; let tMax = 1;
  for (const [start, delta, lo, hi] of [[a.x, dx, r.minX, r.maxX], [a.z, dz, r.minZ, r.maxZ]] as const) {
    if (Math.abs(delta) < 1e-9) { if (start < lo || start > hi) return false; }
    else {
      let t1 = (lo - start) / delta; let t2 = (hi - start) / delta;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
      if (tMin > tMax) return false;
    }
  }
  return true;
}

function segmentIntersectsCircle(a: RoomRoutePoint, b: RoomRoutePoint, c: RoomObstacleCircle): boolean {
  const dx = b.x - a.x; const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 <= 1e-9 ? 0 : clamp(((c.x - a.x) * dx + (c.z - a.z) * dz) / len2, 0, 1);
  return Math.hypot(a.x + dx * t - c.x, a.z + dz * t - c.z) < c.radius;
}

export function roomSegmentBlocked(a: RoomRoutePoint, b: RoomRoutePoint, obstacles: readonly RoomObstacle[]): boolean {
  return obstacles.some((o) => o.kind === 'rect' ? segmentIntersectsRect(a, b, o) : segmentIntersectsCircle(a, b, o));
}

/**
 * Plan a stroll that never crosses furniture: direct when clear, otherwise
 * via the open front lane (laneZ, in front of desk/chair/bed), which is
 * clear of every obstacle by construction of the room layout.
 */
export function planRoomWalkPath(
  start: RoomRoutePoint,
  target: RoomRoutePoint,
  obstacles: readonly RoomObstacle[],
  laneZ: number,
): RoomRoutePoint[] {
  if (!roomSegmentBlocked(start, target, obstacles)) return [target];
  const laneStart = { x: start.x, z: laneZ };
  const laneEnd = { x: target.x, z: laneZ };
  const path: RoomRoutePoint[] = [];
  if (Math.abs(start.z - laneZ) > 1e-6) path.push(laneStart);
  if (Math.abs(target.x - start.x) > 1e-6) path.push(laneEnd);
  path.push(target);
  return path;
}

/** Push a point out of every obstacle (safety net under the planned path). */
export function pushOutOfRoomObstacles(point: RoomRoutePoint, obstacles: readonly RoomObstacle[]): RoomRoutePoint {
  let { x, z } = point;
  for (const o of obstacles) {
    if (o.kind === 'circle') {
      const dx = x - o.x; const dz = z - o.z;
      const d = Math.hypot(dx, dz);
      if (d < o.radius) {
        if (d < 1e-6) { z = o.z + o.radius; }
        else { x = o.x + (dx / d) * o.radius; z = o.z + (dz / d) * o.radius; }
      }
    } else if (x > o.minX && x < o.maxX && z > o.minZ && z < o.maxZ) {
      // Desk and chair footprints overlap (chair pulled up to the
      // desk): prefer the shortest push that also lands clear of
      // every other obstacle, else the two rects would bounce the
      // point between them frame after frame.
      const insideAny = (px: number, pz: number) => obstacles.some((other) => (
        other.kind === 'circle'
          ? Math.hypot(px - other.x, pz - other.z) < other.radius
          : px > other.minX && px < other.maxX && pz > other.minZ && pz < other.maxZ
      ));
      const pushes = [
        { d: x - o.minX, x: o.minX, z }, { d: o.maxX - x, x: o.maxX, z },
        { d: z - o.minZ, x, z: o.minZ }, { d: (o.maxZ - z) * 0.999, x, z: o.maxZ },
      ].sort((p, q) => p.d - q.d);
      const chosen = pushes.find((push) => !insideAny(push.x, push.z)) ?? pushes[0]!;
      x = chosen.x; z = chosen.z;
    }
  }
  return { x, z };
}

/**
 * Predict where the shared companion is between server polls, without ever
 * overshooting the waypoint he is walking toward. Overshooting a turn and
 * then damping back to the server position was the moonwalk: the body slid
 * backwards while the legs kept walking forwards.
 */
export function predictedSharedPosition(
  position: RoomRoutePoint,
  velocity: RoomRoutePoint,
  waypoint: RoomRoutePoint | null,
  ageSeconds: number,
): RoomRoutePoint {
  const age = clamp(Number.isFinite(ageSeconds) ? ageSeconds : 0, 0, 2.2);
  const predicted = {
    x: position.x + velocity.x * age,
    z: position.z + velocity.z * age,
  };
  if (waypoint) {
    const segX = waypoint.x - position.x;
    const segZ = waypoint.z - position.z;
    const segLength = Math.hypot(segX, segZ);
    if (segLength > 1e-9) {
      const along = ((predicted.x - position.x) * segX + (predicted.z - position.z) * segZ) / segLength;
      if (along > segLength) {
        predicted.x -= (segX / segLength) * (along - segLength);
        predicted.z -= (segZ / segLength) * (along - segLength);
      }
    }
  }
  return predicted;
}

export interface SharedWalkStep {
  x: number;
  z: number;
  /** Forward distance actually travelled; drives the gait phase (monotone). */
  forwardDistance: number;
  moving: boolean;
}

/**
 * One client step toward the predicted shared position. The step is
 * projected onto the facing direction: he only ever moves forwards (with a
 * small lateral correction), never backwards or sideways. If the target is
 * behind him (a turn, a poll correction), he waits and turns instead of
 * moonwalking back to it.
 */
export function advanceSharedWalk(
  current: RoomRoutePoint,
  predicted: RoomRoutePoint,
  heading: number,
  maxStep: number,
): SharedWalkStep {
  const dx = predicted.x - current.x;
  const dz = predicted.z - current.z;
  const dist = Math.hypot(dx, dz);
  const cap = Math.max(0, Number.isFinite(maxStep) ? maxStep : 0);
  if (dist <= 1e-9 || cap <= 0) {
    return { x: current.x, z: current.z, forwardDistance: 0, moving: false };
  }
  const stepLength = Math.min(dist, cap);
  const stepX = (dx / dist) * stepLength;
  const stepZ = (dz / dist) * stepLength;
  const faceX = Math.sin(heading);
  const faceZ = Math.cos(heading);
  const forward = stepX * faceX + stepZ * faceZ;
  if (forward <= 0) {
    return { x: current.x, z: current.z, forwardDistance: 0, moving: false };
  }
  // Lateral correction capped far below the forward motion: sideways
  // translation while the legs walk forwards is visible surfing. Path
  // convergence comes from steering the heading toward the target (the
  // caller aims facing with a clamped correction), not from sliding.
  const lateral = clamp(stepX * faceZ - stepZ * faceX, -forward * 0.12, forward * 0.12);
  return {
    x: current.x + faceX * forward + faceZ * lateral,
    z: current.z + faceZ * forward - faceX * lateral,
    forwardDistance: forward,
    moving: forward > 1e-6,
  };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion } from 'three';
import {
  createRoomAutonomy,
  createRoomRouteMotion,
  ROOM_WALK_DURATION_SECONDS,
  type RoomActivity,
} from './live-room-autonomy.ts';
import {
  LIVE_BEDROOM_BED_APPROACH_X_RATIO,
  LIVE_BEDROOM_CAMERA_SPOT,
  LIVE_BEDROOM_BED_APPROACH_Z_RATIO,
  LIVE_BEDROOM_BED_X_RATIO,
  LIVE_BEDROOM_BED_SLEEP_ROOT_X_RATIO,
  LIVE_BEDROOM_BED_Z_RATIO,
  LIVE_BEDROOM_BED_SURFACE_Y_RATIO,
  LIVE_BEDROOM_BED_SLEEP_Y_RATIO,
  LIVE_BEDROOM_BED_LENGTH_RATIO,
  LIVE_BEDROOM_BED_WIDTH_RATIO,
  LIVE_BEDROOM_CHAIR_X_RATIO,
  LIVE_BEDROOM_CHAIR_Z_RATIO,
  LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO,
  LIVE_BEDROOM_DESK_STAND_Z_RATIO,
  LIVE_BEDROOM_DESK_X_RATIO,
  LIVE_BEDROOM_FLOOR_TOP_RATIO,
  LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO,
  LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO,
  LIVE_BEDROOM_WINDOW_BODY_CLEARANCE_RATIO,
  LIVE_BEDROOM_WINDOW_DISTANCE_RATIO,
  LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO,
} from './live-bedroom-scene.ts';
import {
  createQuadraticRoomRoute,
  applyRetargetedWalkAnimation,
  getRoomWalkFootPhase,
  getRoomWalkPose,
  roomFootLandingPoint,
  roomRouteLength,
  roomRouteHeadingAtProgress,
  roomRoutePointAtProgress,
  roomRouteTangentAtProgress,
  roomWalkCyclesForDistance,
  roomWalkCyclesForSegmentDistance,
  roomWalkStrideLengthForSegment,
  ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO,
  ROOM_WALK_CYCLE_SECONDS,
  roomWalkTimeForProgress,
  sampleRoomWalkClipPose,
  planRoomWalkPath,
  pushOutOfRoomObstacles,
  roomSegmentBlocked,
  routeProgressFromPosition,
  advanceSharedWalk,
  ARM_REST_Z,
  ARM_MAX_OUT_Z,
  ROOM_WALK_HIP_AMPLITUDE,
  predictedSharedPosition,
  sleepPoseAt,
  ROOM_WALK_LEG_LENGTH_RATIO,
  ROOM_WALK_STANCE_FRACTION,
  type RoomObstacle,
} from './live-room-gait.ts';

test('repeats desk play, a continuous walk, the window, and a continuous return', () => {
  const autonomy = createRoomAutonomy(() => 0, () => new Date(2026, 10, 21, 12));
  const seen = new Set<RoomActivity>();
  let position = 0;
  let snapshot = autonomy.update(0.05, false, true, position);

  for (let frame = 0; frame < 1_200; frame += 1) {
    if (snapshot.activity.startsWith('walking-')) {
      position = snapshot.targetProgress;
    }
    snapshot = autonomy.update(0.05, false, true, position);
    seen.add(snapshot.activity);
    assert.equal(snapshot.seated, false);
  }

  assert.deepEqual(
    [...seen].sort(),
    [
      'looking-out-window',
      'walking-to-desk',
      'walking-to-window',
      'checking-plant',
      'playing-at-desk',
      'stretching',
    ].sort(),
  );
});

test('preserves the current route while the page is hidden, then resumes it in place', () => {
  const autonomy = createRoomAutonomy(() => 0, () => new Date(2026, 10, 21, 12));
  let walk = autonomy.update(0.05, false, true, 0);
  for (let frame = 0; frame < 400 && walk.activity !== 'walking-to-window'; frame += 1) {
    walk = autonomy.update(0.05, false, true, 0);
  }
  assert.equal(walk.activity, 'walking-to-window');
  const hidden = autonomy.update(0.05, true, true, 0.42);
  assert.deepEqual(hidden, { activity: 'attending', targetProgress: 0.42, seated: false });

  const resumed = autonomy.update(0.05, false, true, 0.42);
  assert.equal(resumed.activity, 'walking-to-window');
  assert.equal(resumed.targetProgress, 1);
});

test('respects reduced-motion settings and holds the current position', () => {
  const autonomy = createRoomAutonomy(() => 0.5, () => new Date(2026, 10, 21, 12));
  const snapshot = autonomy.update(0.05, false, false, 0.37);
  assert.equal(snapshot.targetProgress, 0);
  assert.equal(snapshot.activity, 'playing-at-desk');
  assert.equal(snapshot.seated, false);
});

test('chooses bed at 00:40 and wakes at the local morning time', () => {
  const localTime = new Date(2026, 10, 21, 0, 40);
  const autonomy = createRoomAutonomy(() => 0, () => new Date(localTime));
  assert.deepEqual(autonomy.current(), { activity: 'walking-to-bed', targetProgress: 1, seated: false });

  let state = autonomy.update(0.05, false, true, 1);
  assert.equal(state.activity, 'falling-asleep');
  for (let frame = 0; frame < 60 && state.activity !== 'sleeping'; frame += 1) {
    state = autonomy.update(0.05, false, true, 1);
  }
  assert.equal(state.activity, 'sleeping');

  localTime.setHours(7, 0, 0, 0);
  state = autonomy.update(0.05, false, true, 1);
  assert.equal(state.activity, 'waking-up');
});

test('finishes the current stroll at bedtime and heads straight to bed', () => {
  const localTime = new Date(2026, 10, 21, 22, 59);
  const autonomy = createRoomAutonomy(() => 0.9, () => new Date(localTime));
  let state = autonomy.current();
  for (let frame = 0; frame < 260 && state.activity === 'playing-at-desk'; frame += 1) {
    state = autonomy.update(0.05, false, true, 0);
  }
  assert.equal(state.activity, 'walking-to-window');

  localTime.setHours(23, 0, 0, 0);
  state = autonomy.update(0.05, false, true, 0);
  assert.equal(state.activity, 'walking-to-window');
  state = autonomy.update(0.05, false, true, 1);
  assert.equal(state.activity, 'walking-to-bed');

  state = autonomy.update(0.05, false, true, 1);
  assert.equal(state.activity, 'falling-asleep');
  for (let frame = 0; frame < 60 && state.activity !== 'sleeping'; frame += 1) {
    state = autonomy.update(0.05, false, true, 1);
  }
  assert.equal(state.activity, 'sleeping');
});

test('eases each walk and holds position while the page is hidden', () => {
  const route = createRoomRouteMotion();
  const firstStep = route.update('walking-to-window', 0.05, 0);
  assert.ok(firstStep > 0);
  assert.ok(firstStep < 0.01);

  let progress = firstStep;
  for (let frame = 1; frame < Math.ceil(ROOM_WALK_DURATION_SECONDS / 0.05); frame += 1) {
    progress = route.update('walking-to-window', 0.05, progress);
  }
  assert.ok(progress > 0.99);

  const paused = route.update('attending', 0.05, progress);
  assert.equal(paused, progress);
  const firstReturnStep = route.update('walking-to-desk', 0.05, 0.4);
  assert.ok(firstReturnStep < 0.4);
});

test('calculates progress along the diagonal desk-to-window path', () => {
  const route = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }];
  assert.equal(routeProgressFromPosition(5, 0, route), 0.25);
  assert.equal(routeProgressFromPosition(10, 10, route), 1);
  assert.deepEqual(roomRoutePointAtProgress(route, 0.5), { x: 10, z: 0 });
  assert.equal(roomRouteLength(route), 20);
  assert.deepEqual(roomRouteTangentAtProgress(route, 0.25), { x: 1, z: 0 });
  assert.deepEqual(roomRouteTangentAtProgress(route, 0.75), { x: 0, z: 1 });
  assert.deepEqual(roomRouteTangentAtProgress(route, 0.75, -1), { x: 0, z: -1 });
  assert.deepEqual(roomRouteTangentAtProgress([], 0.5), { x: 0, z: 1 });
  assert.equal(routeProgressFromPosition(4, 4, [{ x: 2, z: 2 }, { x: 2, z: 2 }]), 0);
  assert.equal(roomWalkTimeForProgress(0.5, 1.6), 0.8);
});

test('smooths steering through sampled route corners without changing travel direction', () => {
  const route = [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }];
  const cornerHeading = roomRouteHeadingAtProgress(route, 0.5);
  const reverseHeading = roomRouteHeadingAtProgress(route, 0.5, -1);

  assert.ok(cornerHeading.x > 0.65 && cornerHeading.z > 0.65);
  assert.ok(Math.abs(Math.hypot(cornerHeading.x, cornerHeading.z) - 1) < 1e-8);
  assert.ok(Math.abs(reverseHeading.x + cornerHeading.x) < 1e-8);
  assert.ok(Math.abs(reverseHeading.z + cornerHeading.z) < 1e-8);
});

test('keeps left and right foot landings on opposite sides through a turn', () => {
  const route = createQuadraticRoomRoute(
    { x: 0, z: 0 },
    { x: 0.8, z: 1.2 },
    { x: 1.5, z: 2 },
  );
  const progress = 0.42;
  const strideLength = 0.7;
  const halfWidth = 0.075;
  const left = roomFootLandingPoint(route, progress, 1, strideLength, 0.3, 'left', halfWidth);
  const right = roomFootLandingPoint(route, progress, 1, strideLength, 0.3, 'right', halfWidth);
  const landingProgress = Math.min(
    1,
    progress + (strideLength * 0.38 * 0.7) / roomRouteLength(route),
  );
  const landingCenter = roomRoutePointAtProgress(route, landingProgress);
  const heading = roomRouteHeadingAtProgress(route, landingProgress);
  const leftOffset = (left.x - landingCenter.x) * heading.z - (left.z - landingCenter.z) * heading.x;
  const rightOffset = (right.x - landingCenter.x) * heading.z - (right.z - landingCenter.z) * heading.x;

  assert.ok(leftOffset < 0);
  assert.ok(rightOffset > 0);
  assert.ok(Math.abs(leftOffset + halfWidth) < 1e-6);
  assert.ok(Math.abs(rightOffset - halfWidth) < 1e-6);
});

test('places the lying avatar on top of the mattress and inside its length', () => {
  const height = 1.7;
  const bedCenterX = LIVE_BEDROOM_BED_X_RATIO * height;
  const rootX = LIVE_BEDROOM_BED_SLEEP_ROOT_X_RATIO * height;
  const mattressLeft = bedCenterX - (LIVE_BEDROOM_BED_LENGTH_RATIO / 2) * height;
  const mattressRight = bedCenterX + (LIVE_BEDROOM_BED_LENGTH_RATIO / 2) * height;
  const lyingAvatarLeft = rootX - height;
  const lyingAvatarRight = rootX;
  const mattressTop = LIVE_BEDROOM_BED_SURFACE_Y_RATIO * height;

  assert.ok(lyingAvatarLeft >= mattressLeft);
  assert.ok(lyingAvatarRight <= mattressRight);
  assert.ok(Math.abs(mattressTop - 0.26 * height) < 1e-8);
  assert.ok(mattressTop > LIVE_BEDROOM_FLOOR_TOP_RATIO * height);
});

test('repeats footfalls according to distance instead of stretching one step across the route', () => {
  assert.equal(roomWalkCyclesForDistance(0, 1.7), 0);
  assert.ok(Math.abs(roomWalkCyclesForDistance(1.7 * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO, 1.7) - 1) < 1e-8);
  assert.ok(roomWalkCyclesForDistance(1.7 * 1.2, 1.7) > 1.8);
  assert.equal(roomWalkCyclesForDistance(1, 0), 0);
});

test('finishes each walk on a complete stride instead of snapping mid-step', () => {
  const height = 1.7;
  const shortWalk = height * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO * 0.78;
  const longWalk = height * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO * 2;
  const shortStride = roomWalkStrideLengthForSegment(shortWalk, height);
  const longStride = roomWalkStrideLengthForSegment(longWalk, height);

  assert.equal(Math.round(shortWalk / shortStride), 1);
  assert.equal(Math.round(longWalk / longStride), 2);
  assert.ok(Math.abs(roomWalkCyclesForSegmentDistance(shortWalk, shortWalk, height) - 1) < 1e-8);
  assert.ok(Math.abs(roomWalkCyclesForSegmentDistance(longWalk, longWalk, height) - 2) < 1e-8);
  assert.ok(Math.abs(roomWalkCyclesForSegmentDistance(longWalk / 2, longWalk, height) - 1) < 1e-8);
  assert.ok(roomWalkStrideLengthForSegment(shortWalk, height) < height * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO);
});

test('advances each foot by the full distance travelled during its gait cycle', () => {
  const height = 1.7;
  const segmentDistance = height * ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO * 2;
  const strideLength = roomWalkStrideLengthForSegment(segmentDistance, height);
  const swingLength = strideLength;
  const cycles = roomWalkCyclesForSegmentDistance(segmentDistance, segmentDistance, height);

  assert.equal(cycles, 2);
  assert.ok(Math.abs(swingLength * cycles - segmentDistance) < 1e-8);
});

test('keeps the curved room stroll clear of the desk, chair, bed, and window', () => {
  const deskPositionX = LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO;
  const windowX = LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_WINDOW_DISTANCE_RATIO;
  const route = createQuadraticRoomRoute(
    { x: deskPositionX, z: LIVE_BEDROOM_DESK_STAND_Z_RATIO },
    { x: (deskPositionX + windowX) / 2, z: 0.82 },
    { x: windowX, z: LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO },
    40,
  );
  const deskX = LIVE_BEDROOM_DESK_X_RATIO;
  const deskZ = -0.52;
  const desk = { left: deskX - 0.39, right: deskX + 0.39, front: deskZ + 0.17, back: deskZ - 0.17 };
  const chair = { x: LIVE_BEDROOM_CHAIR_X_RATIO, z: LIVE_BEDROOM_CHAIR_Z_RATIO, radiusX: 0.24, radiusZ: 0.24 };
  const bed = {
    left: windowX - 0.82 - 1.02 / 2,
    right: windowX - 0.82 + 1.02 / 2,
    back: -0.61 - 0.62 / 2,
    front: -0.61 + 0.62 / 2,
  };
  const avatarClearance = 0.15;

  for (let step = 0; step <= 40; step += 1) {
    const t = step / 40;
    const { x, z } = roomRoutePointAtProgress(route, t);
    const insideDeskClearance = x >= desk.left - avatarClearance
      && x <= desk.right + avatarClearance
      && z >= desk.back - avatarClearance
      && z <= desk.front + avatarClearance;
    const chairDistanceX = Math.max(0, Math.abs(x - chair.x) - chair.radiusX);
    const chairDistanceZ = Math.max(0, Math.abs(z - chair.z) - chair.radiusZ);
    const insideChairClearance = Math.hypot(chairDistanceX, chairDistanceZ) < avatarClearance;
    const insideBedClearance = x >= bed.left - avatarClearance
      && x <= bed.right + avatarClearance
      && z >= bed.back - avatarClearance
      && z <= bed.front + avatarClearance;
    const avatarFrontZ = z - LIVE_BEDROOM_WINDOW_BODY_CLEARANCE_RATIO;
    const entersWindowPlane = avatarFrontZ <= LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO;
    assert.equal(insideDeskClearance, false);
    assert.equal(insideChairClearance, false);
    assert.equal(insideBedClearance, false);
    assert.equal(entersWindowPlane, false);
  }

  assert.ok(
    LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO - LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO >= 0.35,
  );
  assert.ok(routeProgressFromPosition(0.35, -0.3, route) > 0.39);
  const destination = roomRoutePointAtProgress(route, 1);
  assert.ok(Math.abs(destination.x - route.at(-1)!.x) < 1e-8);
  assert.ok(Math.abs(destination.z - route.at(-1)!.z) < 1e-8);
});

test('routes Maxime to the bedside without crossing the bed or desk chair', () => {
  const height = 1.7;
  const deskX = (LIVE_BEDROOM_DESK_X_RATIO - LIVE_BEDROOM_DESK_STAND_X_OFFSET_RATIO) * height;
  const deskZ = LIVE_BEDROOM_DESK_STAND_Z_RATIO * height;
  const bedX = LIVE_BEDROOM_BED_X_RATIO * height;
  const bedZ = LIVE_BEDROOM_BED_Z_RATIO * height;
  const approachX = LIVE_BEDROOM_BED_APPROACH_X_RATIO * height;
  const approachZ = LIVE_BEDROOM_BED_APPROACH_Z_RATIO * height;
  const route = createQuadraticRoomRoute(
    { x: deskX, z: deskZ },
    { x: (deskX + approachX) / 2, z: height * 0.12 },
    { x: approachX, z: approachZ },
    36,
  );
  const chairX = LIVE_BEDROOM_CHAIR_X_RATIO * height;

  assert.equal(route.length, 37);
  for (const point of route) {
    assert.ok(Math.hypot(point.x - chairX, point.z - LIVE_BEDROOM_CHAIR_Z_RATIO * height) > 0.23);
    assert.ok(point.z > bedZ + 0.31 * height || point.x < bedX - 0.51 * height || point.x > bedX + 0.51 * height);
  }
  assert.ok(Math.abs(route[0]!.x - deskX) < 1e-8);
  assert.ok(Math.abs(route.at(-1)!.x - approachX) < 1e-8);
});

test('keeps the rug visibly above the floor to prevent flicker', () => {
  const floorTop = LIVE_BEDROOM_FLOOR_TOP_RATIO;
  const rugThickness = 0.018;
  const rugCenter = floorTop - rugThickness / 2 + LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO;
  const rugTop = rugCenter + rugThickness / 2;

  assert.ok(rugTop > floorTop);
  assert.ok(Math.abs(rugTop - floorTop - LIVE_BEDROOM_RUG_SURFACE_OFFSET_RATIO) < 1e-10);
  assert.ok(
    LIVE_BEDROOM_WINDOW_APPROACH_Z_RATIO - LIVE_BEDROOM_WINDOW_GLASS_Z_RATIO
      >= LIVE_BEDROOM_WINDOW_BODY_CLEARANCE_RATIO,
  );
});

test('alternates realistic stance and swing phases with brief double support', () => {
  const start = getRoomWalkFootPhase(0);
  const leftSwing = getRoomWalkFootPhase(0.3);
  const doubleSupport = getRoomWalkFootPhase(0.56);
  const rightSwing = getRoomWalkFootPhase(0.8);

  assert.deepEqual(start, {
    leftStance: true,
    rightStance: true,
    leftSwingProgress: 0,
    rightSwingProgress: 0,
  });
  assert.equal(leftSwing.leftStance, false);
  assert.equal(leftSwing.rightStance, true);
  assert.ok(leftSwing.leftSwingProgress > 0 && leftSwing.leftSwingProgress < 1);
  assert.equal(doubleSupport.leftStance, true);
  assert.equal(doubleSupport.rightStance, true);
  assert.equal(rightSwing.leftStance, true);
  assert.equal(rightSwing.rightStance, false);
  assert.ok(rightSwing.rightSwingProgress > 0 && rightSwing.rightSwingProgress < 1);
});

test('keeps the walk cycle balanced and alternates the feet and arms', () => {
  const start = getRoomWalkPose(0);
  const quarter = getRoomWalkPose(ROOM_WALK_CYCLE_SECONDS / 4);
  const half = getRoomWalkPose(ROOM_WALK_CYCLE_SECONDS / 2);

  // Legs are half a cycle apart; during double support both feet are
  // planted so hips need not cancel exactly, but they must oppose.
  assert.ok(start.leftHip * start.rightHip <= 0);
  assert.ok(quarter.leftHip * quarter.rightHip <= 0);
  assert.ok(Math.abs(half.leftHip - start.rightHip) < 1e-10);
  assert.ok(Math.abs(half.rightHip - start.leftHip) < 1e-10);
  assert.ok(Math.abs(quarter.leftArmSwing) <= 0.19);
  assert.ok(Math.abs(quarter.leftKnee) <= 0.7);
  assert.ok(Math.abs(start.pelvisSway) <= 0.006);
  assert.ok(Math.abs(quarter.pelvisSway) <= 0.022);
});

test('softens the source animation when retargeting it onto the VRM rest pose', () => {
  const base = new Quaternion();
  const bone = { quaternion: base.clone() };
  const excludedArm = { quaternion: base.clone() };
  const quarterTurn = new Quaternion().setFromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 2);
  applyRetargetedWalkAnimation(
    {
      duration: 1,
      times: [0, 1],
      tracks: [{
        bone: 'hips',
        values: [0, 0, 0, 1, quarterTurn.x, quarterTurn.y, quarterTurn.z, quarterTurn.w],
      }, {
        bone: 'leftUpperArm',
        values: [0, 0, 0, 1, quarterTurn.x, quarterTurn.y, quarterTurn.z, quarterTurn.w],
      }],
    },
    new Map([['hips', bone], ['leftUpperArm', excludedArm]]),
    new Map([['hips', base], ['leftUpperArm', base]]),
    0.5,
    0.34,
    new Set(['hips']),
  );

  assert.ok(bone.quaternion.angleTo(base) > 0.25);
  assert.ok(bone.quaternion.angleTo(base) < 0.3);
  assert.equal(excludedArm.quaternion.angleTo(base), 0);
});

// Furniture footprints (height ratios) mirroring live-vrm-avatar.
const ROOM_OBSTACLES: RoomObstacle[] = [
  { kind: 'rect', minX: 0.9, maxX: 1.86, minZ: -0.78, maxZ: -0.26 },
  { kind: 'rect', minX: 1.3, maxX: 1.78, minZ: -0.4, maxZ: 0.06 },
  { kind: 'rect', minX: -2.2, maxX: -0.8, minZ: -0.95, maxZ: -0.15 },
  { kind: 'rect', minX: 1.85, maxX: 2.75, minZ: -0.95, maxZ: -0.2 },
];
const ROOM_POIS = [
  { x: 1.14, z: -0.12 }, { x: 0.6, z: -0.38 }, { x: 0.88, z: 0.34 },
  { x: -1.05, z: 0.02 }, { x: 0.85, z: 0.02 },
];

test('walk bob never lifts the feet off the floor', () => {
  for (let i = 0; i <= 200; i += 1) {
    const pose = getRoomWalkPose((i / 200) * ROOM_WALK_CYCLE_SECONDS);
    assert.ok(pose.bodyBob <= 0, `bodyBob lifted at step ${i}: ${pose.bodyBob}`);
    assert.ok(pose.bodyBob >= -0.006);
  }
});

test('planned strolls between every pair of spots never cross furniture', () => {
  for (const start of ROOM_POIS) {
    for (const target of ROOM_POIS) {
      if (start === target) continue;
      const path = planRoomWalkPath(start, target, ROOM_OBSTACLES, 0.08);
      let from = start;
      for (const waypoint of path) {
        assert.equal(
          roomSegmentBlocked(from, waypoint, ROOM_OBSTACLES), false,
          `segment ${JSON.stringify(from)} -> ${JSON.stringify(waypoint)} crosses furniture`,
        );
        from = waypoint;
      }
      assert.deepEqual(path[path.length - 1], target);
    }
  }
});

test('push-out keeps the avatar outside desk, chair and bed', () => {
  for (const inside of [{ x: 1.38, z: -0.52 }, { x: 1.54, z: -0.18 }, { x: -0.26, z: -0.61 }]) {
    const pushed = pushOutOfRoomObstacles(inside, ROOM_OBSTACLES);
    for (const o of ROOM_OBSTACLES) {
      if (o.kind === 'circle') assert.ok(Math.hypot(pushed.x - o.x, pushed.z - o.z) >= o.radius - 1e-9);
      else assert.ok(pushed.x <= o.minX || pushed.x >= o.maxX || pushed.z <= o.minZ || pushed.z >= o.maxZ);
    }
  }
});

test('mirrors the Quaternius walk clip into VRM bone convention', () => {
  // Raw clip: left arm hangs at z=-0.612, hip flexes at x=-0.399, knee
  // bends at x=+0.663. In this VRM's normalized space those signs flip:
  // arms hang at +/-z, hip flexion is +x, knee bend is -x.
  const pose = new Map<string, Quaternion>();
  sampleRoomWalkClipPose({
    duration: 1,
    times: [0, 1],
    tracks: [
      { bone: 'leftUpperArm', values: [-0.01, 0.031, -0.612, 0.79, -0.01, 0.031, -0.612, 0.79] },
      { bone: 'rightUpperArm', values: [-0.009, -0.031, 0.612, 0.79, -0.009, -0.031, 0.612, 0.79] },
      { bone: 'leftUpperLeg', values: [-0.399, 0, 0.027, 0.917, -0.399, 0, 0.027, 0.917] },
      { bone: 'leftLowerLeg', values: [0.663, 0, 0, 0.749, 0.663, 0, 0, 0.749] },
    ],
  }, 0, pose);
  assert.ok(pose.get('leftUpperArm')!.z > 0.55, 'left arm hangs down, not T-pose');
  assert.ok(pose.get('rightUpperArm')!.z < -0.55, 'right arm hangs down');
  assert.ok(pose.get('leftUpperLeg')!.x > 0.25, 'hip flexion sign');
  assert.ok(pose.get('leftLowerLeg')!.x < -0.4, 'knee bends backward, not hyperextended');
});

test('shared walk never moonwalks: no backward or sideways step', () => {
  // Facing +Z (heading 0), target behind him after a turn/poll correction.
  const back = advanceSharedWalk({ x: 0, z: 0 }, { x: 0, z: -1 }, 0, 0.1);
  assert.equal(back.moving, false);
  assert.equal(back.forwardDistance, 0);
  assert.deepEqual({ x: back.x, z: back.z }, { x: 0, z: 0 });
  // Target mostly sideways: lateral drift is capped below forward motion.
  const side = advanceSharedWalk({ x: 0, z: 0 }, { x: 1, z: 0.2 }, 0, 0.1);
  assert.ok(side.forwardDistance > 0);
  assert.ok(Math.abs(side.x) <= side.forwardDistance * 0.35 + 1e-9);
  assert.ok(side.z > 0, 'still moves forwards');
  // Straight ahead: full step, phase distance equals travel.
  const ahead = advanceSharedWalk({ x: 0, z: 0 }, { x: 0, z: 1 }, 0, 0.1);
  assert.ok(Math.abs(ahead.forwardDistance - 0.1) < 1e-9);
  assert.ok(Math.abs(ahead.z - 0.1) < 1e-9);
});

test('shared prediction never overshoots the waypoint', () => {
  const predicted = predictedSharedPosition(
    { x: 0, z: 0 }, { x: 0, z: 0.26 }, { x: 0, z: 0.3 }, 2.2,
  );
  assert.ok(predicted.z <= 0.3 + 1e-9, `predicted z=${predicted.z}`);
  const free = predictedSharedPosition({ x: 0, z: 0 }, { x: 0.26, z: 0 }, null, 1);
  assert.ok(Math.abs(free.x - 0.26) < 1e-9);
});

test('arms hang along the body, never in the surfer pose', () => {
  // From the normalized T-pose, pi/2 hangs the arm straight down.
  assert.ok(Math.PI / 2 - ARM_REST_Z < 0.17, 'rest arms within ~10 degrees of the body');
  assert.ok(ARM_MAX_OUT_Z >= 1.3);
});

test('stance foot speed equals body speed at every instant (zero surfing)', () => {
  // Body speed in heights per cycle; stance foot offset derivative must
  // match it throughout stance, not just on average. A sinusoidal hip
  // fails this by up to 57%.
  const bodyPerCycle = ROOM_WALK_CYCLE_STRIDE_HEIGHT_RATIO;
  let stanceSamples = 0;
  for (let i = 0; i < 2000; i += 1) {
    const phase = i / 2000;
    const eps = 0.0005;
    const a = getRoomWalkPose(phase * ROOM_WALK_CYCLE_SECONDS);
    const b = getRoomWalkPose((phase + eps) * ROOM_WALK_CYCLE_SECONDS);
    for (const side of ['left', 'right'] as const) {
      const footPhase = getRoomWalkFootPhase(phase);
      const inStance = side === 'left' ? footPhase.leftStance : footPhase.rightStance;
      if (!inStance) continue;
      const hipA = side === 'left' ? a.leftHip : a.rightHip;
      const hipB = side === 'left' ? b.leftHip : b.rightHip;
      // Skip the stance/swing boundary sample.
      if (Math.abs(hipB - hipA) > 0.01) continue;
      const footSpeedPerCycle = -(Math.sin(hipB) - Math.sin(hipA))
        * ROOM_WALK_LEG_LENGTH_RATIO / eps;
      assert.ok(
        Math.abs(footSpeedPerCycle - bodyPerCycle) / bodyPerCycle < 0.03,
        `${side} stance foot speed ${footSpeedPerCycle} vs body ${bodyPerCycle} at phase ${phase}`,
      );
      stanceSamples += 1;
    }
  }
  assert.ok(stanceSamples > 1500, `sampled stance ${stanceSamples}`);
  assert.ok(ROOM_WALK_STANCE_FRACTION > 0.55 && ROOM_WALK_STANCE_FRACTION < 0.7);
  let maxHip = 0; let maxKnee = 0; let maxArm = 0;
  for (let i = 0; i <= 100; i += 1) {
    const pose = getRoomWalkPose((i / 100) * ROOM_WALK_CYCLE_SECONDS);
    maxHip = Math.max(maxHip, Math.abs(pose.leftHip));
    maxKnee = Math.max(maxKnee, pose.leftKnee, pose.rightKnee);
    maxArm = Math.max(maxArm, Math.abs(pose.leftArmSwing));
    assert.ok(pose.bodyBob <= 0 && pose.bodyBob >= -0.006);
    assert.ok(Math.abs(pose.pelvisSway) <= 0.006);
    assert.ok(Math.abs(pose.pelvisYaw) <= 0.06);
    assert.ok(pose.pelvisYaw * pose.shoulderYaw <= 0, 'pelvis/shoulders counter-rotate');
  }
  assert.ok(maxHip >= 0.25 && maxKnee >= 0.4 && maxArm <= 0.22);
});

test('sleep transition sits on the bed edge, then lies on his back', () => {
  const start = sleepPoseAt(0);
  assert.deepEqual(start, { x: -1.05, z: 0.02, y: 0, rotX: 0, rotZ: 0, sit: 0 });
  let sawSit = false;
  for (let i = 1; i <= 100; i += 1) {
    const pose = sleepPoseAt(i / 100);
    if (pose.sit > 0.9) sawSit = true;
    // Body plane never below the mattress top once lying (blend > 0.8):
    // back at y-0.07 must clear the duvet top (~0.30).
    if (i > 80) assert.ok(pose.y - 0.07 >= 0.29, `sunk at ${i}: y=${pose.y}`);
  }
  assert.ok(sawSit, 'passes through a sitting pose on the edge');
  const sitting = sleepPoseAt(0.3);
  assert.ok(sitting.sit > 0.95 && Math.abs(sitting.rotZ) < 0.01, 'upright while sitting');
  const lying = sleepPoseAt(1);
  assert.ok(Math.abs(lying.rotZ - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(lying.rotX + Math.PI / 2) < 1e-9, 'on his back, face up');
  assert.equal(lying.sit, 0);
  assert.ok(lying.y > LIVE_BEDROOM_BED_SURFACE_Y_RATIO);
  const headX = lying.x - 1;
  assert.ok(headX > -2.13 && lying.x < -0.87, 'whole body on the bed');
  assert.ok(Math.abs(lying.z - LIVE_BEDROOM_BED_Z_RATIO) < 1e-9, 'centred on the bed');
});

test('room layout: bed, window, desk and bookcase never overlap', () => {
  const bed = { min: LIVE_BEDROOM_BED_X_RATIO - LIVE_BEDROOM_BED_LENGTH_RATIO / 2, max: LIVE_BEDROOM_BED_X_RATIO + LIVE_BEDROOM_BED_LENGTH_RATIO / 2 };
  const win = { min: 0.56 - 0.4, max: 0.56 + 0.4 };
  const desk = { min: LIVE_BEDROOM_DESK_X_RATIO - 0.39, max: LIVE_BEDROOM_DESK_X_RATIO + 0.39 };
  const shelf = { min: 2.3 - 0.41, max: 2.3 + 0.41 };
  const spans = [bed, win, desk, shelf].sort((a, b) => a.min - b.min);
  for (let i = 1; i < spans.length; i += 1) {
    assert.ok(spans[i]!.min > spans[i - 1]!.max, `overlap: ${JSON.stringify(spans)}`);
  }
  // Bed back edge flush with the back wall, front lane open.
  assert.ok(Math.abs((LIVE_BEDROOM_BED_Z_RATIO - LIVE_BEDROOM_BED_WIDTH_RATIO / 2) + 0.92) < 0.07);
  assert.ok(LIVE_BEDROOM_BED_APPROACH_Z_RATIO > LIVE_BEDROOM_BED_Z_RATIO + LIVE_BEDROOM_BED_WIDTH_RATIO / 2);
});

test('sleeping body lies on the mattress, inside the bed, above the floor', () => {
  assert.ok(LIVE_BEDROOM_BED_SLEEP_Y_RATIO > LIVE_BEDROOM_BED_SURFACE_Y_RATIO);
  assert.ok(LIVE_BEDROOM_BED_SURFACE_Y_RATIO > 0.2);
  const feetX = LIVE_BEDROOM_BED_SLEEP_ROOT_X_RATIO;
  const headX = feetX - 1; // body extends one height from the root when lying
  const bedLeft = LIVE_BEDROOM_BED_X_RATIO - LIVE_BEDROOM_BED_LENGTH_RATIO / 2;
  const bedRight = LIVE_BEDROOM_BED_X_RATIO + LIVE_BEDROOM_BED_LENGTH_RATIO / 2;
  assert.ok(headX > bedLeft && feetX < bedRight, `head ${headX} feet ${feetX} bed ${bedLeft}..${bedRight}`);
});

import {
  fallbackWeather,
  parseOpenMeteo,
  weatherKindFromWmoCode,
  weatherThought,
} from './live-weather.ts';

test('camera visit spot is close to the viewers and clear of furniture', () => {
  const obstacles = [
    { minX: 0.9, maxX: 1.86, minZ: -0.78, maxZ: -0.26 },
    { minX: 1.3, maxX: 1.78, minZ: -0.4, maxZ: 0.06 },
    { minX: -2.2, maxX: -0.8, minZ: -0.95, maxZ: -0.15 },
    { minX: 1.85, maxX: 2.75, minZ: -0.95, maxZ: -0.2 },
  ];
  for (const o of obstacles) {
    const inside = LIVE_BEDROOM_CAMERA_SPOT.x > o.minX && LIVE_BEDROOM_CAMERA_SPOT.x < o.maxX
      && LIVE_BEDROOM_CAMERA_SPOT.z > o.minZ && LIVE_BEDROOM_CAMERA_SPOT.z < o.maxZ;
    assert.equal(inside, false);
  }
  // In front of the rug (z 0.34), centre-frame: a real approach.
  assert.ok(LIVE_BEDROOM_CAMERA_SPOT.z > 0.6);
  assert.ok(Math.abs(LIVE_BEDROOM_CAMERA_SPOT.x) < 0.6);
});

test('weather: WMO codes map to renderable skies', () => {
  assert.equal(weatherKindFromWmoCode(0), 'clear');
  assert.equal(weatherKindFromWmoCode(3), 'cloudy');
  assert.equal(weatherKindFromWmoCode(45), 'fog');
  assert.equal(weatherKindFromWmoCode(61), 'rain');
  assert.equal(weatherKindFromWmoCode(80), 'rain');
  assert.equal(weatherKindFromWmoCode(73), 'snow');
  assert.equal(weatherKindFromWmoCode(95), 'storm');
});

test('weather: Open-Meteo payload parses, garbage is rejected', () => {
  const parsed = parseOpenMeteo({
    current: { temperature_2m: 4.1, weather_code: 61, is_day: 1, cloud_cover: 100 },
  });
  assert.deepEqual(parsed, {
    kind: 'rain', isDay: true, cloudCover: 1, temperatureC: 4.1, estimated: false,
  });
  assert.equal(parseOpenMeteo(null), null);
  assert.equal(parseOpenMeteo({ current: {} }), null);
  assert.match(weatherThought(parsed!).fr, /pleut/);
});

test('weather: hour-only fallback follows Europe/Paris day and night', () => {
  // 2026-12-12 12:00 Paris = 11:00 UTC; 02:00 Paris = 01:00 UTC.
  assert.equal(fallbackWeather(new Date(Date.UTC(2026, 11, 12, 11))).isDay, true);
  assert.equal(fallbackWeather(new Date(Date.UTC(2026, 11, 12, 1))).isDay, false);
  assert.equal(fallbackWeather(new Date(Date.UTC(2026, 11, 12, 11))).estimated, true);
});

import './pause-explain.test';
import './m5-products.test';
import './m5-relay.test';
import './m5-outfield.test';
import './m5-possession.test';
import './m4b-closure.test';
import './m4b-next.test';
import './ui-transform.test';
import './m4b-actions.test';
import './m4b-metrics.test';
import './m4b-session-audit.test';
import './m4b-session.test';
import './m4b-setup.test';
import './m4b-branch.test';
import './m4b-resume.test';
import './m4b-audit.test';
import './m4b-codec.test';
import './m4b-store.test';
import './m4-pitch-extra.test';
import './m4-pitch.test';
import './m3-acceptance.test';
import type { AdvanceState } from '../src/simulation/advance';

function submitCatch(
  state: AdvanceState,
  fielderId: string,
  result: 'catch' | 'drop',
): AdvanceState {
  const pending = state.pendingCatch;
  if (!pending) throw new Error('当前没有待决策的接球机会');
  return decideCatch(state, { opportunityId: pending.id, fielderId, result });
}
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  degToRad,
  kmhToMps,
  mpsToKmh,
  normalizeAngle,
  requireFinite,
  requireInRange,
} from '../src/domain/units';
import {
  DEFAULT_FIELD,
  assertFieldGeometry,
  baseCoordinates,
  bearingOf,
  distance,
  distanceFromHome,
  pointOnBearing,
  rayCircleRoots,
  vec2,
  zoneAt,
} from '../src/domain/geometry';
import {
  buildFieldGroundRoll,
  buildGroundRoll,
  describeGroundRoll,
  durationToTravel,
  groundInitialSpeed,
  groundMotionAt,
  pointOnGroundRoll,
  sampleGroundRoll,
  speedAt,
  stopDistance,
  stopDuration,
  travelDistanceAt,
} from '../src/simulation/motion';
import { DEFAULT_SIM_CONFIG, createSimConfig } from '../src/domain/config';
import { add3, cross3, magnitude3, vec3 } from '../src/domain/vectors';
import {
  adoptPath,
  advance,
  ballStateAt,
  ballWorldPositionAt,
  commit,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createFlyingBall,
  createRunnerBody,
  earliestEvent,
  fielderEndTime,
  fielderPositionAt,
  holdRunner,
  issueBallCommand,
  issueFielderCommand,
  issueRunnerHold,
  issueRunnerResumeReturn,
  issueRunnerReturn,
  recordTraveledSegment,
  issueRunnerRetarget,
  nextCommandId,
  pauseSimulation,
  resumeSimulation,
  retargetRunner,
  returnRunner,
  runnerPositionAt,
  runnerProgressAt,
} from '../src/simulation/advance';
import { ballStopTime, ballTouchdownTime, firstBallBoundary } from '../src/simulation/ball';
import { decideCatch, firstCatchOpportunity } from '../src/simulation/catch';
import { advanceTo } from '../src/simulation/drive';
import { issueThrowCommand, planThrow, throwFlightAt, type ThrowPlanInput } from '../src/simulation/throw';
import { returnRoute, runnerBaseContext } from '../src/simulation/runnerBases';
import { buildReverseRoute } from '../src/simulation/reverseRoute';
import { findVisitedBases, returnTargetFor } from '../src/simulation/visitedBases';
import { compareArrival } from '../src/simulation/arrival';
import { scheduleThrowAtPause, setFielderTargetAtPause } from '../src/simulation/tacticalCommands';
import { basesOnPath, continueAtPause, holdAtPause, retargetToBase, stopAtNextBase } from '../src/simulation/runnerControl';
import { returnToBaseAtPause, resumeReturnAtPause } from '../src/simulation/returnCommand';
import { issueRunnerReturnToVisit } from '../src/simulation/returnCommand';
import { isReturning } from '../src/simulation/advance';
import type { AdvanceState } from '../src/simulation/advance';
import { PLANNING_INTERVAL, epochAt } from '../src/simulation/grid';
import {
  BACKUP_OFFSET_M,
  issueFielderTarget,
  planFielders,
  predictedHandlingPoint,
  setPrimaryOverride,
  setRecoveryHandler,
} from '../src/simulation/tactics';
import { advanceToNextEvent } from '../src/simulation/timeline';
import {
  buildLaunchVelocity,
  flightStateAt,
  horizontalSpeed,
  simulateFlight,
} from '../src/simulation/flight';
import {
  TIME_EPSILON_SECONDS,
  advanceByRealTime,
  advanceClock,
  createSimClock,
  nextStepTime,
  sameInstant,
  snapToStep,
  stepAlpha,
} from '../src/simulation/clock';
import {
  consumeBatch,
  createEventQueue,
  hasPendingEvents,
  nextEventBatch,
  scheduleEvent,
  type SimEvent,
} from '../src/simulation/events';
import {
  advanceProgress,
  hermitePath,
  hermitePointAt,
  linePath,
  nearestProgress,
  polylinePath,
  twoBagPath,
} from '../src/simulation/path';

function closeTo(actual: number, expected: number, tolerance: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}：期望 ${expected} ± ${tolerance}，实际 ${actual}`,
  );
}

// ---------------------------------------------------------------- 单位与几何

test('C05 界面 km/h 与内部 m/s 换算', () => {
  closeTo(kmhToMps(100), 27.777778, 1e-6, '100 km/h');
  closeTo(mpsToKmh(27.777778), 100, 1e-5, '27.777778 m/s');
  closeTo(kmhToMps(60), 16.666667, 1e-6, '60 km/h');
  closeTo(degToRad(45), Math.PI / 4, 1e-12, '45°');
});

test('单位层拒绝非有限数与越界值', () => {
  assert.throws(() => requireFinite(Number.NaN, 'x'), RangeError);
  assert.throws(() => requireFinite(Number.POSITIVE_INFINITY, 'x'), RangeError);
  assert.throws(() => requireInRange(1.5, 0, 1, 'q'), RangeError);
  assert.equal(requireInRange(1, 0, 1, 'q'), 1);
  closeTo(normalizeAngle(degToRad(370)), degToRad(10), 1e-12, '370° 归一化');
  closeTo(normalizeAngle(degToRad(-190)), degToRad(170), 1e-12, '−190° 归一化');
});

test('垒位坐标与界内扇区', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const L = DEFAULT_FIELD.baseDistance;
  closeTo(distanceFromHome(bases.first), L, 1e-9, '本垒→一垒 = L');
  closeTo(distanceFromHome(bases.second), Math.SQRT2 * L, 1e-9, '本垒→二垒 = √2L');
  closeTo(bases.second.x, 0, 1e-12, '二垒在 +y 轴上');
  closeTo(bearingOf(bases.first), Math.PI / 4, 1e-12, '一垒水平角 45°');
  closeTo(bearingOf(bases.third), -Math.PI / 4, 1e-12, '三垒水平角 −45°');

  assert.equal(zoneAt(vec2(0, 10), DEFAULT_FIELD), 'infield');
  assert.equal(zoneAt(vec2(0, 60), DEFAULT_FIELD), 'outfield');
  assert.equal(zoneAt(vec2(60, 30), DEFAULT_FIELD), 'outside', '界外');
  assert.equal(zoneAt(vec2(0, 200), DEFAULT_FIELD), 'outside', '超出外场边界');
});

test('几何参数校验与射线交点', () => {
  assert.throws(
    () => assertFieldGeometry({ baseDistance: 27.432, infieldRadius: 30, outfieldRadius: 110 }),
    RangeError,
    'R 必须大于 √2·L',
  );
  assert.throws(
    () => assertFieldGeometry({ baseDistance: 27.432, infieldRadius: 50, outfieldRadius: 40 }),
    RangeError,
    'F 必须大于 R',
  );

  const roots = rayCircleRoots(vec2(0, 0), vec2(0, 1), 50);
  assert.equal(roots.length, 1, '从圆心出发只有一个前向交点');
  closeTo(roots[0], 50, 1e-9, '交点弧长');

  closeTo(bearingOf(pointOnBearing(10, Math.PI / 4)), Math.PI / 4, 1e-12, '按角取点');
});

// ---------------------------------------------------------------- 地面减速

test('C01 地面 u0=10、a=2 的解析解', () => {
  closeTo(travelDistanceAt(10, 2, 2), 16, 1e-9, '2 s 位移');
  closeTo(speedAt(10, 2, 2), 6, 1e-9, '2 s 速度');
  closeTo(stopDuration(10, 2), 5, 1e-9, '停止时间');
  closeTo(stopDistance(10, 2), 25, 1e-9, '滑行距离');
  closeTo(travelDistanceAt(10, 2, 10), 25, 1e-9, '10 s 不倒退');
  closeTo(speedAt(10, 2, 10), 0, 1e-9, '10 s 速度为 0');
});

test('C01 buildGroundRoll 与解析分量一致', () => {
  const roll = buildGroundRoll({
    start: vec2(0, 0),
    direction: vec2(0, 1),
    initialSpeed: 10,
    decels: [2],
  });
  assert.equal(roll.pieces.length, 1);
  closeTo(roll.duration, 5, 1e-9, '总时长');
  closeTo(roll.distance, 25, 1e-9, '总距离');
  closeTo(roll.rest.y, 25, 1e-9, '停止位置');

  const atTwo = sampleGroundRoll(roll, 2);
  closeTo(atTwo.distance, 16, 1e-9, '2 s 行程');
  closeTo(atTwo.speed, 6, 1e-9, '2 s 速度');
  assert.equal(atTwo.finished, false);

  const atTen = sampleGroundRoll(roll, 10);
  closeTo(atTen.distance, 25, 1e-9, '10 s 行程');
  assert.equal(atTen.speed, 0);
  assert.equal(atTen.finished, true);

  const point = pointOnGroundRoll(roll, 2);
  closeTo(point.y, 16, 1e-9, '2 s 位置');
});

test('C02 地面初速 0 时不产生 NaN 或无限推进', () => {
  const roll = buildGroundRoll({
    start: vec2(3, 4),
    direction: vec2(1, 0),
    initialSpeed: 0,
    decels: [2],
  });
  assert.equal(roll.pieces.length, 0);
  assert.equal(roll.distance, 0);
  assert.equal(roll.duration, 0);
  const sample = sampleGroundRoll(roll, 0);
  assert.equal(sample.distance, 0);
  assert.equal(sample.speed, 0);
  assert.ok(Number.isFinite(roll.rest.x) && Number.isFinite(roll.rest.y));
});

test('C03 q 只应用一次，跨区速度连续', () => {
  closeTo(groundInitialSpeed(20, 0.6), 12, 1e-12, 'q 一次');
  assert.throws(() => groundInitialSpeed(-1, 0.6), RangeError);
  assert.throws(() => groundInitialSpeed(20, 1.2), RangeError);

  const roll = buildFieldGroundRoll({
    start: vec2(0, 0),
    direction: vec2(0, 1),
    initialSpeed: 20,
    geometry: DEFAULT_FIELD,
    infieldDecel: 2,
    outfieldDecel: 1.5,
  });

  assert.equal(roll.pieces.length, 2, '在 r=R 处分段');
  closeTo(roll.pieces[0].s1, 50, 1e-6, '第一段结束于 R');
  closeTo(roll.pieces[1].u0, Math.sqrt(400 - 2 * 2 * 50), 1e-9, '跨区速度连续');
  closeTo(roll.distance, 50 + 200 / 3, 1e-6, '分段距离等于解析解，未重复乘 q');
  closeTo(roll.initialSpeed, 20, 1e-12, 'buildGroundRoll 不再乘 q');

  const atBreak = sampleGroundRoll(roll, roll.pieces[0].duration);
  closeTo(atBreak.speed, roll.pieces[1].u0, 1e-9, '断点处速度不跳变');
  closeTo(atBreak.distance, 50, 1e-9, '断点处位置不跳变');
});

test('durationToTravel 与停止距离互逆', () => {
  closeTo(durationToTravel(10, 2, 16), 2, 1e-9, '走 16 m');
  closeTo(durationToTravel(10, 2, 25), 5, 1e-9, '走满 25 m');
  closeTo(durationToTravel(10, 2, 100), 5, 1e-9, '超过停止距离按停止时间');
  closeTo(durationToTravel(0, 2, 5), 0, 1e-12, '静止');
});

// ---------------------------------------------------------------- 空中飞行

test('C04 k=0 时退化为标准抛体', () => {
  const launch = buildLaunchVelocity(10, 0, 0);
  closeTo(launch.x, 0, 1e-12, 'vx');
  closeTo(launch.y, 10, 1e-12, 'vy');
  closeTo(launch.z, 0, 1e-12, 'vz');

  const result = simulateFlight({
    position: { x: 0, y: 0, z: 1 },
    velocity: launch,
    dragK: 0,
  });

  assert.ok(result.landing, '应触地');
  const landing = result.landing;
  if (!landing) return;
  closeTo(landing.time, 0.451524, 1e-6, '落地时间');
  closeTo(landing.position.y, 4.51524, 1e-5, '水平距离');
  closeTo(landing.position.z, 0, 1e-12, '触地高度截为 0');
  closeTo(landing.velocity.z, -Math.sqrt(2 * 9.81), 1e-6, '触地垂直速度');
});

test('C04 阻力使射程变短，插值可复现采样点', () => {
  const launch = buildLaunchVelocity(40, degToRad(30), degToRad(15));
  const vacuum = simulateFlight({ position: { x: 0, y: 0, z: 1 }, velocity: launch, dragK: 0 });
  const drag = simulateFlight({ position: { x: 0, y: 0, z: 1 }, velocity: launch, dragK: 0.006 });
  assert.ok(vacuum.landing && drag.landing);
  if (!vacuum.landing || !drag.landing) return;
  assert.ok(
    horizontalSpeed(drag.landing.velocity) < horizontalSpeed(vacuum.landing.velocity),
    '有阻力时触地水平速度更小',
  );

  const mid = flightStateAt(drag, drag.duration / 2);
  assert.ok(mid.position.z > 0, '中途仍在空中');
  const atStart = flightStateAt(drag, 0);
  closeTo(atStart.position.z, 1, 1e-12, '起点高度');
});

// ---------------------------------------------------------------- 时钟

test('时钟只由模拟时间决定，步长与插值可复现', () => {
  const clock = createSimClock();
  closeTo(clock.step, 1 / 120, 1e-15, '默认步长');
  closeTo(nextStepTime(clock), 1 / 120, 1e-12, '下一格');

  const advanced = advanceClock(clock, 0.5);
  closeTo(advanced.time, 0.5, 1e-12, '推进 0.5 s');
  closeTo(snapToStep(advanced.time), 0.5, 1e-12, '落在步长网格');
  assert.equal(stepAlpha(advanced), 0);
  assert.equal(stepAlpha(advanceClock(clock, 1 / 240)), 0.5);

  assert.equal(sameInstant(3, 3 + TIME_EPSILON_SECONDS / 2), true);
  assert.equal(sameInstant(3, 3.001), false);
  assert.throws(() => advanceClock(clock, -1), RangeError);
  assert.throws(() => advanceClock(clock, 121), RangeError, '超过 120 s 保护阈值');
});

test('C17 播放倍率不改变模拟结果', () => {
  const roll = buildGroundRoll({
    start: vec2(0, 0),
    direction: vec2(1, 0),
    initialSpeed: 10,
    decels: [2],
  });

  let slow = createSimClock();
  for (let index = 0; index < 4; index += 1) {
    slow = advanceByRealTime(slow, 1, 0.5);
  }
  const fast = advanceByRealTime(createSimClock(), 0.5, 4);
  const normal = advanceClock(createSimClock(), 2);

  closeTo(slow.time, 2, 1e-12, '0.5× 到达 2 s');
  closeTo(fast.time, 2, 1e-12, '4× 到达 2 s');
  closeTo(normal.time, 2, 1e-12, '1× 到达 2 s');

  const a = sampleGroundRoll(roll, slow.time);
  const b = sampleGroundRoll(roll, fast.time);
  const c = sampleGroundRoll(roll, normal.time);
  closeTo(a.distance, b.distance, 1e-12, '同一模拟时刻位置一致');
  closeTo(a.distance, c.distance, 1e-12, '与 1× 一致');
  closeTo(a.speed, c.speed, 1e-12, '速度一致');
});

// ---------------------------------------------------------------- 事件

function event(id: string, type: SimEvent['type'], simTime: number): SimEvent {
  return { id, type, simTime };
}

test('C18 同刻事件同批、按优先级排序', () => {
  let queue = createEventQueue();
  queue = scheduleEvent(queue, event('arrive', 'runner-arrival', 3));
  queue = scheduleEvent(queue, event('throw', 'throw-complete', 3));
  queue = scheduleEvent(queue, event('edge', 'boundary', 3 + 4e-7));
  queue = scheduleEvent(queue, event('later', 'runner-arrival', 3.001));

  const batch = nextEventBatch(queue);
  assert.ok(batch);
  if (!batch) return;
  assert.equal(batch.events.length, 3, '1e-6 s 内同批');
  assert.deepEqual(
    batch.events.map((item) => item.id),
    ['edge', 'throw', 'arrive'],
    '边界 → 传球完成 → 跑者到垒',
  );
  closeTo(batch.simTime, 3, 1e-12, '批时刻取最早');

  queue = consumeBatch(queue, batch);
  assert.equal(hasPendingEvents(queue), true);

  const second = nextEventBatch(queue);
  assert.ok(second);
  if (!second) return;
  assert.deepEqual(second.events.map((item) => item.id), ['later']);
});

test('已消费事件不会再次触发', () => {
  let queue = createEventQueue();
  queue = scheduleEvent(queue, event('catch', 'catch-candidate', 1));
  const batch = nextEventBatch(queue);
  assert.ok(batch);
  if (!batch) return;
  queue = consumeBatch(queue, batch);
  assert.equal(nextEventBatch(queue), null);
  assert.equal(hasPendingEvents(queue), false);

  queue = consumeBatch(queue, batch);
  assert.equal(queue.consumed.length, 1, '重复消费不产生重复记录');
});

test('下一批只取指定时刻之后的事件', () => {
  let queue = createEventQueue();
  queue = scheduleEvent(queue, event('old', 'touch', 1));
  queue = scheduleEvent(queue, event('new', 'touch', 5));
  const batch = nextEventBatch(queue, 2);
  assert.ok(batch);
  if (!batch) return;
  assert.deepEqual(batch.events.map((item) => item.id), ['new']);
});

test('事件 id 重复与负时刻被拒绝', () => {
  let queue = createEventQueue();
  queue = scheduleEvent(queue, event('x', 'touch', 1));
  assert.throws(() => scheduleEvent(queue, event('x', 'touch', 2)), RangeError);
  assert.throws(() => scheduleEvent(queue, event('y', 'touch', -1)), RangeError);
});

// ---------------------------------------------------------------- 路径

test('C06 直线路径按弧长推进并在终点截断', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  closeTo(path.length, 30, 1e-12, '直线长度');

  const progress = advanceProgress(path, 0, 6, 3);
  closeTo(progress, 18, 1e-12, '6 m/s × 3 s = 18 m');
  closeTo(path.pointAt(progress).x, 18, 1e-12, '反查位置');

  closeTo(advanceProgress(path, 18, 6, 3), 30, 1e-12, '到终点截断');
  closeTo(path.pointAt(1e6).x, 30, 1e-12, '超出弧长取端点');
});

test('C07 连续两垒曲线经过中间垒包', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const path = twoBagPath(bases.first, bases.second, bases.third, {
    bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
  });

  const straight = 2 * DEFAULT_FIELD.baseDistance;
  assert.ok(path.length > straight, '曲线长度大于两段直线之和');

  const nearest = nearestProgress(path, bases.second);
  assert.ok(nearest.distance < 1e-3, `应经过二垒，实际偏离 ${nearest.distance} m`);

  // 采样加密后总长度收敛
  const coarse = twoBagPath(bases.first, bases.second, bases.third, {
    bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
    samples: 64,
  });
  const fine = twoBagPath(bases.first, bases.second, bases.third, {
    bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
    samples: 1024,
  });
  assert.ok(
    Math.abs(fine.length - coarse.length) <= 0.01,
    `弧长采样差 ${Math.abs(fine.length - coarse.length)} m`,
  );
});

test('路径投影：最近点查询可把点映射回路径（不代表换线连续性）', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const path = twoBagPath(bases.first, bases.second, bases.third, {
    bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
  });

  const progress = 12;
  const actual = path.pointAt(progress);
  const switched = nearestProgress(path, actual);
  assert.ok(switched.distance < 1e-3, `投影回原路径应重合，实际偏离 ${switched.distance} m`);
  closeTo(path.pointAt(switched.progress).x, actual.x, 1e-3, '切换后 x 连续');
  closeTo(path.pointAt(switched.progress).y, actual.y, 1e-3, '切换后 y 连续');
});

test('Hermite 退化直线时长度等于两点距离', () => {
  const path = hermitePath(vec2(0, 0), vec2(1, 0), vec2(1, 0), vec2(1, 0));
  closeTo(path.length, 1, 1e-9, '直线 Hermite 长度');
  closeTo(path.pointAt(0.5).x, 0.5, 1e-9, '中点');
  closeTo(path.pointAt(0).x, 0, 1e-12, '起点');
});

test('路径输入校验', () => {
  assert.throws(() => linePath(vec2(0, 0), vec2(0, 0)), RangeError, '零长度路径');
  assert.throws(() => twoBagPath(vec2(0, 0), vec2(1, 1), vec2(2, 2), { bandwidth: 0 }), RangeError);
});
// ---------------------------------------------------------------- 向量与配置

test('三维向量基础运算', () => {
  const a = vec3(1, 2, 3);
  const b = vec3(4, 5, 6);
  closeTo(add3(a, b).z, 9, 1e-12, '加法');
  closeTo(magnitude3(vec3(3, 4, 0)), 5, 1e-12, '模长');
  const cross = cross3(vec3(1, 0, 0), vec3(0, 1, 0));
  closeTo(cross.z, 1, 1e-12, '叉积');
  assert.throws(() => vec3(Number.NaN, 0, 0), RangeError);
});

test('配置默认值符合参数基线并拒绝越界', () => {
  const config = createSimConfig();
  closeTo(config.movement.runnerSpeed, 6, 1e-12, '跑者速度');
  closeTo(config.movement.fielderSpeed, 5, 1e-12, '守备速度');
  closeTo(config.movement.curveBandwidth, 0.3 * 27.432, 1e-9, '曲线幅度 0.3L');
  closeTo(config.flight.speed, 27.777778, 1e-6, '出球 100 km/h');
  closeTo(config.throw.pitcherSpeed, 27.777778, 1e-6, '投手传球 100 km/h');
  closeTo(config.throw.otherSpeed, 16.666667, 1e-6, '其他传球 60 km/h');
  closeTo(config.recovery.minDelay, 0.35, 1e-12, '漏接拾球控球时间');
  closeTo(config.catch.maxHeight, 1.8, 1e-12, '可接高度');
  closeTo(DEFAULT_SIM_CONFIG.field.baseDistance, 27.432, 1e-12, '默认 L');

  assert.throws(() => createSimConfig({ ground: { speedRetention: 1.2 } }), RangeError);
  assert.throws(() => createSimConfig({ movement: { runnerSpeed: 0 } }), RangeError);
  assert.throws(() => createSimConfig({ field: { infieldRadius: 30 } }), RangeError);
  assert.throws(() => createSimConfig({ catch: { radius: 5 } }), RangeError);
  assert.throws(() => createSimConfig({ flight: { launchAngle: 2 } }), RangeError, '仰角超过 85°');
});

test('三个垒间距离等于配置垒间距', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const pairs: Array<[keyof typeof bases, keyof typeof bases]> = [
    ['home', 'first'],
    ['first', 'second'],
    ['second', 'third'],
    ['third', 'home'],
  ];
  for (const [from, to] of pairs) {
    const length = Math.hypot(bases[from].x - bases[to].x, bases[from].y - bases[to].y);
    closeTo(length, DEFAULT_FIELD.baseDistance, 1e-9, `${String(from)}→${String(to)}`);
  }
});

test('世界坐标只由垒间距决定，与屏幕尺寸无关', () => {
  const single = baseCoordinates(DEFAULT_FIELD);
  const doubled = baseCoordinates({
    baseDistance: 2 * DEFAULT_FIELD.baseDistance,
    infieldRadius: 2 * DEFAULT_FIELD.infieldRadius,
    outfieldRadius: 2 * DEFAULT_FIELD.outfieldRadius,
  });
  closeTo(doubled.second.y, 2 * single.second.y, 1e-9, '二垒随 L 缩放');
  closeTo(doubled.first.x, 2 * single.first.x, 1e-9, '一垒随 L 缩放');
});

// ---------------------------------------------------------------- 地面运动读数

test('地面读数包含位置、速度、距离与停止信息', () => {
  const moving = groundMotionAt({
    start: vec2(0, 0),
    direction: vec2(0, 1),
    initialSpeed: 10,
    decel: 2,
    time: 2,
  });
  closeTo(moving.position.y, 16, 1e-9, '2 s 位置');
  closeTo(moving.speed, 6, 1e-9, '2 s 速度');
  closeTo(moving.traveled, 16, 1e-9, '已移动距离');
  closeTo(moving.stopTime, 5, 1e-9, '停止时间');
  closeTo(moving.stopPosition.y, 25, 1e-9, '停止位置');
  assert.equal(moving.stopped, false);

  const stopped = groundMotionAt({
    start: vec2(0, 0),
    direction: vec2(0, 1),
    initialSpeed: 10,
    decel: 2,
    time: 9,
  });
  assert.equal(stopped.stopped, true);
  closeTo(stopped.position.y, 25, 1e-9, '停止后不倒退');
  closeTo(stopped.speed, 0, 1e-12, '停止后速度为 0');
  closeTo(stopped.traveled, 25, 1e-9, '停止后距离不再增长');
});

test('地面运动拒绝非法输入，不把 NaN 带进状态', () => {
  assert.throws(
    () => groundMotionAt({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: Number.NaN, decel: 2, time: 1 }),
    RangeError,
  );
  assert.throws(
    () => groundMotionAt({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decel: 0, time: 1 }),
    RangeError,
  );
  assert.throws(
    () => groundMotionAt({ start: vec2(0, 0), direction: vec2(0, 0), initialSpeed: 10, decel: 2, time: 1 }),
    RangeError,
  );
  assert.throws(
    () => groundMotionAt({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decel: 2, time: -1 }),
    RangeError,
  );
  // 非法调用不污染后续合法调用
  const ok = groundMotionAt({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decel: 2, time: 1 });
  assert.ok(Number.isFinite(ok.position.y) && Number.isFinite(ok.speed));
});

// ---------------------------------------------------------------- 统一推进

function syncState() {
  const ball = createBallBody({
    id: 'ball',
    roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
    startTime: 0,
  });
  const runner = createRunnerBody({ id: 'runner', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6 });
  const fielder = createFielderBody({
    id: 'fielder',
    startPosition: vec2(1, 1),
    target: vec2(1, 11),
    speed: 5,
  });
  return { ball, runner, fielder, state: createAdvanceState({ ball, runners: [runner], fielders: [fielder] }) };
}

test('球、跑者、守备在同一时间增量内同步推进', () => {
  const { ball, runner, fielder, state } = syncState();
  const first = advance(state, 1);
  closeTo(first.state.time, 1, 1e-12, '模拟时间');
  closeTo(ballStateAt(ball, 1).position.y, 9, 1e-9, '球 1 s');
  closeTo(runnerPositionAt(runner, 1).x, 6, 1e-9, '跑者 1 s');
  closeTo(fielderPositionAt(fielder, 1).y, 6, 1e-9, '守备 1 s');

  const second = advance(first.state, 0.5);
  closeTo(second.state.time, 1.5, 1e-12, '模拟时间累加');
  closeTo(ballStateAt(ball, 1.5).position.y, 12.75, 1e-9, '球 1.5 s');
  closeTo(runnerProgressAt(runner, 1.5), 9, 1e-9, '跑者 1.5 s');
  closeTo(fielderPositionAt(fielder, 1.5).y, 8.5, 1e-9, '守备 1.5 s');
});

test('暂停时不推进时间与位置，也不产生事件', () => {
  const { ball, runner, state } = syncState();
  const paused = { ...state, paused: true };
  const result = advance(paused, 5);
  assert.equal(result.state.time, 0, '时间不变');
  assert.equal(result.events.length, 0, '无事件');
  closeTo(ballStateAt(ball, 0).position.y, 0, 1e-12, '球未动');
  closeTo(runnerPositionAt(runner, 0).x, 0, 1e-12, '跑者未动');
});

test('停止与到达时刻可在步内定位，并按时间排序', () => {
  const { ball, runner, fielder, state } = syncState();
  const result = advance(state, 5.5);
  assert.deepEqual(
    result.events.map((item) => item.kind),
    ['fielderArrived', 'ballStopped', 'runnerArrived'],
  );
  closeTo(result.events[0].time, 2, 1e-9, '守备 2 s 到位');
  closeTo(result.events[1].time, 5, 1e-9, '球 5 s 停止');
  closeTo(result.events[2].time, 5, 1e-9, '跑者 5 s 到垒');
  assert.ok(result.events[0].time > 0 && result.events[0].time < 5.5, '事件落在步内');
  assert.equal(earliestEvent(result)?.kind, 'fielderArrived');
  closeTo(fielderPositionAt(fielder, 5.5).y, 11, 1e-9, '守备停在目标');
});

test('一次推进与多次分段推进结果一致', () => {
  const make = () =>
    createAdvanceState({
      ball: createBallBody({
        id: 'ball',
        roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0.6, 0.8), initialSpeed: 12, decels: [2] }),
        startTime: 0,
      }),
      runners: [createRunnerBody({ id: 'runner', path: linePath(vec2(0, 0), vec2(40, 0)), speed: 6 })],
      fielders: [
        createFielderBody({ id: 'fielder', startPosition: vec2(2, 2), target: vec2(2, 32), speed: 5 }),
      ],
    });

  const single = advance(make(), 1.2);
  let multi = make();
  for (let index = 0; index < 12; index += 1) {
    multi = advance(multi, 0.1).state;
  }

  closeTo(single.state.time, multi.time, 1e-12, '推进后时间一致');
  const singleBall = ballStateAt(single.state.ball!, single.state.time).position;
  const multiBall = ballStateAt(multi.ball!, multi.time).position;
  closeTo(singleBall.x, multiBall.x, 1e-9, '球 x 一致');
  closeTo(singleBall.y, multiBall.y, 1e-9, '球 y 一致');
  closeTo(
    runnerProgressAt(single.state.runners[0], single.state.time),
    runnerProgressAt(multi.runners[0], multi.time),
    1e-9,
    '跑者进度一致',
  );
  closeTo(
    fielderPositionAt(single.state.fielders[0], single.state.time).y,
    fielderPositionAt(multi.fielders[0], multi.time).y,
    1e-9,
    '守备位置一致',
  );
});

test('到达目标后停止，不越过目标', () => {
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(1, 0), speed: 5 });
  advance(createAdvanceState({ fielders: [fielder] }), 10);
  closeTo(fielderPositionAt(fielder, 10).x, 1, 1e-12, '守备停在目标');
  closeTo(fielderPositionAt(fielder, 100).x, 1, 1e-12, '守备不会越过');

  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(40, 0)),
    speed: 6,
    limitProgress: 10,
  });
  advance(createAdvanceState({ runners: [runner] }), 5);
  closeTo(runnerProgressAt(runner, 5), 10, 1e-12, '跑者停在停垒点');
  closeTo(runnerPositionAt(runner, 100).x, 10, 1e-12, '跑者不会越过');
});

test('停下后进度冻结，不再产生到垒事件', () => {
  const runner = createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(60, 0)), speed: 6 });
  const held = holdRunner(runner, 2, { commandId: 'hold-1' });
  closeTo(runnerProgressAt(held, 2), 12, 1e-9, '停下位置');
  closeTo(runnerProgressAt(held, 10), 12, 1e-12, '停住不再前进');
  const result = advance(createAdvanceState({ runners: [held], time: 2 }), 5);
  assert.equal(result.events.length, 0, '停住不产生事件');
});

test('沿已走路径返回时不跳点', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const path = twoBagPath(bases.first, bases.second, bases.third, {
    bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
  });
  const forward = createRunnerBody({ id: 'r', path, speed: 6, startTime: 0 });
  const before = runnerPositionAt(forward, 2);
  closeTo(runnerProgressAt(forward, 2), 12, 1e-9, '前向 12 m');

  const back = returnRunner(forward, 2, 0, { commandId: 'return-1' });
  const atSwitch = runnerPositionAt(back, 2);
  closeTo(atSwitch.x, before.x, 1e-9, '切换瞬间 x 连续');
  closeTo(atSwitch.y, before.y, 1e-9, '切换瞬间 y 连续');

  closeTo(runnerProgressAt(back, 3), 6, 1e-9, '反向 1 s 回到 6 m');
  closeTo(runnerPositionAt(back, 3).x, path.pointAt(6).x, 1e-9, '反向位置按弧长反查');
});

test('推进拒绝负时长', () => {
  assert.throws(() => advance(createAdvanceState(), -0.1), RangeError);
});
// ---------------------------------------------------------------- 修正轮：换线连续性

test('换线：直线切曲线时位置连续，并按新速度推进', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(bases.home, bases.first),
    speed: 6,
    commandId: 'run-1',
  });
  const at = 2;
  const before = runnerPositionAt(runner, at);
  const switched = retargetRunner(runner, at, {
    route: 'two-bag',
    targetBase: 'third',
    viaBase: 'second',
    speed: 7,
    commandId: 'switch-1',
  });

  const after = runnerPositionAt(switched, at);
  closeTo(after.x, before.x, 1e-12, '换线瞬间 x 不变');
  closeTo(after.y, before.y, 1e-12, '换线瞬间 y 不变');
  closeTo(runnerProgressAt(switched, at), 0, 1e-12, '新路线从 0 起步');
  assert.notEqual(switched.commandId, runner.commandId, '换线产生新指令身份');

  const expected = switched.path.pointAt(7 * 0.5);
  const moved = runnerPositionAt(switched, at + 0.5);
  closeTo(moved.x, expected.x, 1e-12, '继续后按新速度移动 x');
  closeTo(moved.y, expected.y, 1e-12, '继续后按新速度移动 y');
});

test('换线：曲线切直线时位置连续', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const runner = createRunnerBody({
    id: 'r',
    path: twoBagPath(bases.first, bases.second, bases.third, {
      bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
    }),
    speed: 6,
  });
  const at = 3;
  const before = runnerPositionAt(runner, at);
  const switched = retargetRunner(runner, at, { route: 'direct', targetBase: 'home', speed: 6, commandId: 'switch-2' });

  closeTo(runnerPositionAt(switched, at).x, before.x, 1e-12, '换线瞬间 x 不变');
  closeTo(runnerPositionAt(switched, at).y, before.y, 1e-12, '换线瞬间 y 不变');
  closeTo(switched.path.length, distance(before, bases.home), 1e-9, '直线路线长度等于两点距离');
});

test('换线：无法连续衔接的现成路线被拒绝，且不改动原状态', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const runner = createRunnerBody({ id: 'r', path: linePath(bases.home, bases.first), speed: 6 });
  const at = 2;
  const snapshot = runnerPositionAt(runner, at);
  const originalCommand = runner.commandId;
  const far = linePath(bases.second, bases.third);

  assert.throws(() => adoptPath(runner, at, far, { commandId: 'adopt-1' }), RangeError, '起点不在当前位置的路线必须拒绝');
  closeTo(runnerPositionAt(runner, at).x, snapshot.x, 0, '拒绝后位置未变 x');
  closeTo(runnerPositionAt(runner, at).y, snapshot.y, 0, '拒绝后位置未变 y');
  assert.equal(runner.commandId, originalCommand, '拒绝后指令身份未变');
});

// ---------------------------------------------------------------- 修正轮：事件身份

test('事件身份：第 5 秒到垒后继续推进不重复报告', () => {
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    commandId: 'run-1',
  });
  const first = advance(createAdvanceState({ runners: [runner] }), 5.5);
  assert.equal(first.events.length, 1, '只报告一次');
  assert.equal(first.events[0].id, 'run-1:runnerArrived');
  closeTo(first.events[0].time, 5, 1e-9, '到垒时刻');

  const second = advance(first.state, 2);
  assert.equal(second.events.length, 0, '继续推进不重复报告');
});

function eventScenario() {
  const ball = createBallBody({
    id: 'ball',
    commandId: 'ball-1',
    roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
    startTime: 0,
  });
  const runner = createRunnerBody({
    id: 'runner',
    commandId: 'run-1',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
  });
  const fielder = createFielderBody({
    id: 'fielder',
    commandId: 'field-1',
    startPosition: vec2(1, 1),
    target: vec2(1, 11),
    speed: 5,
  });
  return createAdvanceState({ ball, runners: [runner], fielders: [fielder] });
}

test('事件身份：一次推进与分段推进的事件序列一致', () => {
  const single = advance(eventScenario(), 5.5);

  let state = eventScenario();
  const ids: string[] = [];
  const times: number[] = [];
  for (let index = 0; index < 11; index += 1) {
    const step = advance(state, 0.5);
    ids.push(...step.events.map((item) => item.id));
    times.push(...step.events.map((item) => item.time));
    state = step.state;
  }

  assert.deepEqual(ids, single.events.map((item) => item.id), '事件序列一致');
  times.forEach((time, index) => {
    closeTo(time, single.events[index].time, 1e-9, `事件 ${index} 时刻一致`);
  });
});

test('事件身份：守备到位与球停止同样不会重复', () => {
  const first = advance(eventScenario(), 10);
  assert.equal(first.events.length, 3, '三个完成事件各一次');
  const second = advance(first.state, 5);
  assert.equal(second.events.length, 0, '再次推进不重复');
});

test('事件身份：新移动指令可以产生新的到达事件', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(bases.home, bases.first),
    speed: 6,
    commandId: 'run-1',
  });
  const first = advance(createAdvanceState({ runners: [runner] }), 10);
  assert.equal(first.events.length, 1);

  const retasked = issueRunnerRetarget(first.state, 'r', 10, {
    route: 'direct',
    targetBase: 'second',
    speed: 6,
  });
  const second = advance(retasked, 10);
  assert.equal(second.events.length, 1, '新指令重新产生到达事件');
  assert.equal(second.events[0].commandId, retasked.runners[0].commandId);
  assert.notEqual(second.events[0].id, first.events[0].id, '事件身份不同');
});

test('事件身份：新建即到位时零时长推进也报告一次', () => {
  const runner = createRunnerBody({
    id: 'r',
    commandId: 'run-1',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    startProgress: 5,
    limitProgress: 5,
  });
  const zero = advance(createAdvanceState({ runners: [runner] }), 0);
  assert.equal(zero.events.length, 1, '零时长推进补报已完成事件');
  closeTo(zero.events[0].time, 0, 1e-12);

  const again = advance(zero.state, 0);
  assert.equal(again.events.length, 0, '同一指令不重复');
});

test('事件身份：暂停后继续只报告一次', () => {
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    commandId: 'run-1',
  });
  const paused = { ...createAdvanceState({ runners: [runner] }), paused: true };
  const held = advance(paused, 5.5);
  assert.equal(held.events.length, 0, '暂停不产生事件');
  assert.equal(held.state.time, 0, '暂停不推进时间');

  const resumed = advance({ ...held.state, paused: false }, 5.5);
  assert.equal(resumed.events.length, 1);
  closeTo(resumed.events[0].time, 5, 1e-9);
});

// ---------------------------------------------------------------- 修正轮：方向与返回语义

test('跑者方向与目标矛盾时拒绝创建', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  assert.throws(
    () => createRunnerBody({ id: 'r', path, speed: 6, startProgress: 10, direction: 1, limitProgress: 5 }),
    RangeError,
    '前进方向但目标在后方',
  );
  assert.throws(
    () => createRunnerBody({ id: 'r', path, speed: 6, startProgress: 10, direction: -1, limitProgress: 15 }),
    RangeError,
    '返回方向但目标在前方',
  );
  assert.throws(
    () => createRunnerBody({ id: 'r', path, speed: 6, direction: 0 as unknown as 1 }),
    RangeError,
    '方向只能是 ±1',
  );
  assert.throws(
    () => createRunnerBody({ id: 'r', path, speed: 6, startProgress: -1 }),
    RangeError,
    '起始进度不能为负',
  );
  assert.throws(
    () => createRunnerBody({ id: 'r', path, speed: 6, startProgress: 31 }),
    RangeError,
    '起始进度不能越过路径长度',
  );
  assert.throws(
    () => createRunnerBody({ id: 'r', path, speed: 6, limitProgress: 31 }),
    RangeError,
    '目标进度不能越过路径长度',
  );
  assert.doesNotThrow(() =>
    createRunnerBody({ id: 'r', path, speed: 6, startProgress: 2, limitProgress: 2, direction: 1 }),
  );
});

test('返回目标在当前进度前方时拒绝', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  const runner = createRunnerBody({ id: 'r', path, speed: 6, startProgress: 5 });
  assert.throws(() => returnRunner(runner, 0, 10, { commandId: 'ret-1' }), RangeError, '不能向前返回');
  assert.doesNotThrow(() => returnRunner(runner, 0, 0, { commandId: 'ret-2' }));
});

test('目标等于当前位置时立即完成且位置不变', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  const runner = createRunnerBody({
    id: 'r',
    path,
    speed: 6,
    startProgress: 5,
    limitProgress: 5,
    commandId: 'run-x',
  });
  const result = advance(createAdvanceState({ runners: [runner] }), 1);
  assert.equal(result.events.length, 1, '立即完成只报告一次');
  closeTo(result.events[0].time, 0, 1e-12);
  closeTo(runnerPositionAt(runner, 1).x, path.pointAt(5).x, 1e-12, '位置不变');

  const again = advance(result.state, 1);
  assert.equal(again.events.length, 0);
});

test('到达事件时刻与到达位置一致', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  const runner = createRunnerBody({
    id: 'r',
    path,
    speed: 6,
    limitProgress: 10,
    commandId: 'run-1',
  });
  const result = advance(createAdvanceState({ runners: [runner] }), 5);
  assert.equal(result.events.length, 1);
  closeTo(result.events[0].time, 10 / 6, 1e-9, '到达时刻 = 距离/速度');

  const arrival = runnerPositionAt(runner, 10 / 6);
  const target = path.pointAt(10);
  closeTo(arrival.x, target.x, 1e-9, '到达位置等于目标进度位置');
  closeTo(runnerPositionAt(runner, 100).x, target.x, 1e-12, '之后不再前进');
});

// ---------------------------------------------------------------- 修正轮：公开入口校验

test('公开入口拒绝 NaN 与无穷', () => {
  assert.throws(() => kmhToMps(Number.NaN), RangeError);
  assert.throws(() => kmhToMps(Number.POSITIVE_INFINITY), RangeError);
  assert.throws(() => degToRad(Number.NEGATIVE_INFINITY), RangeError);
  assert.throws(() => linePath({ x: Number.NaN, y: 0 }, vec2(1, 1)), RangeError);
  assert.throws(() => polylinePath([vec2(0, 0), { x: 0, y: Number.NaN }]), RangeError);
  assert.throws(() => linePath(vec2(0, 0), vec2(10, 0)).pointAt(Number.NaN), RangeError);
  assert.throws(() => advance(createAdvanceState(), Number.NaN), RangeError);
  assert.throws(
    () =>
      createFielderBody({
        id: 'f',
        startPosition: { x: Number.POSITIVE_INFINITY, y: 0 },
        target: vec2(1, 1),
        speed: 5,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      createBallBody({
        id: 'b',
        roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
        startTime: Number.NaN,
      }),
    RangeError,
  );
});

test('非法调用不修改既有状态', () => {
  const runner = createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6 });
  const state = createAdvanceState({ runners: [runner] });

  assert.throws(() => advance(state, -1), RangeError);
  assert.throws(() => advance(state, Number.NaN), RangeError);

  assert.equal(state.time, 0, '时间未变');
  assert.equal(state.reportedEvents.length, 0, '已报告事件未变');
  closeTo(runnerPositionAt(state.runners[0], 0).x, 0, 1e-12, '位置未变');
  assert.equal(state.runners[0].commandId, runner.commandId, '指令身份未变');
});
// ---------------------------------------------------------------- 收尾轮：指令身份

test('指令身份：同一时刻重新安排守备仍能正常到达', () => {
  const f0 = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });
  const base = createAdvanceState({ fielders: [f0] });
  const zero = advance(base, 0);
  assert.equal(zero.events.length, 1, '零时长推进报告一次到位');
  assert.equal(zero.events[0].commandId, 'f#0');

  const retasked = issueFielderCommand(zero.state, {
    id: 'f',
    startPosition: vec2(0, 0),
    target: vec2(5, 0),
    speed: 5,
    startTime: 0,
  });
  assert.notEqual(retasked.fielders[0].commandId, 'f#0', '新指令身份必须不同');

  const arrived = advance(retasked, 1);
  assert.equal(arrived.events.length, 1, '新指令的到达事件不能被旧记录屏蔽');
  closeTo(arrived.events[0].time, 1, 1e-9, '第 1 秒到达');
  assert.equal(arrived.events[0].commandId, retasked.fielders[0].commandId);

  const again = advance(arrived.state, 1);
  assert.equal(again.events.length, 0, '旧事件仍不重复');
});

test('指令身份：极近时刻重新安排身份不同', () => {
  let state = createAdvanceState();
  state = issueFielderCommand(state, {
    id: 'f',
    startPosition: vec2(0, 0),
    target: vec2(5, 0),
    speed: 5,
    startTime: 0,
  });
  const firstId = state.fielders[0].commandId;

  state = issueFielderCommand(state, {
    id: 'f',
    startPosition: vec2(5, 0),
    target: vec2(10, 0),
    speed: 5,
    startTime: 1e-9,
  });
  const secondId = state.fielders[0].commandId;
  assert.notEqual(firstId, secondId, '1e-9 s 后的新指令身份仍然不同');

  const done = advance(state, 2);
  assert.equal(done.events.length, 1);
  closeTo(done.events[0].time, 1e-9 + 1, 1e-6, '按新指令的起点计算到达时刻');
});

test('重复实体 ID 与冲突指令身份被拒绝', () => {
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(1, 0), speed: 5 });
  const runner = createRunnerBody({ id: 'f', path: linePath(vec2(0, 0), vec2(5, 0)), speed: 6 });
  assert.throws(
    () => createAdvanceState({ fielders: [fielder], runners: [runner] }),
    RangeError,
    '重复实体 ID',
  );

  let state = createAdvanceState({ fielders: [fielder] });
  const issued = nextCommandId(state, 'f');
  const body = createFielderBody({
    id: 'f',
    startPosition: vec2(0, 0),
    target: vec2(5, 0),
    speed: 5,
    commandId: issued.commandId,
  });
  state = commit(issued.state, body);
  assert.throws(
    () => commit(state, { ...body, target: vec2(9, 0) }),
    RangeError,
    '同一指令 id 不能对应不同内容',
  );
});

test('绕过指令提交直接替换数组会被拒绝', () => {
  const runner = createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6 });
  const state = createAdvanceState({ runners: [runner] });
  const rogue = { ...runner, commandId: 'rogue#99' };
  assert.throws(() => advance({ ...state, runners: [rogue] }, 1), RangeError, '未登记的指令身份');
});

test('相同输入重放结果一致', () => {
  const run = () => {
    let state = createAdvanceState({
      ball: createBallBody({
        id: 'ball',
        roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
        startTime: 0,
      }),
      runners: [createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6 })],
      fielders: [
        createFielderBody({ id: 'f', startPosition: vec2(1, 1), target: vec2(1, 11), speed: 5 }),
      ],
    });
    const ids: string[] = [];
    for (let index = 0; index < 11; index += 1) {
      const step = advance(state, 0.5);
      ids.push(...step.events.map((item) => item.id));
      state = step.state;
    }
    return { ids, time: state.time, reported: state.reportedEvents.length, seq: state.commandSeq };
  };

  assert.deepEqual(run(), run(), '同一输入两次重放完全一致');
});

// ---------------------------------------------------------------- 收尾轮：历史事件

test('历史完成事件单独补记，不倒退模拟时间', () => {
  const roll = buildGroundRoll({
    start: vec2(0, 0),
    direction: vec2(0, 1),
    initialSpeed: 4,
    decels: [2],
  });
  const ball = createBallBody({ id: 'ball', roll, startTime: 1 });
  const state = createAdvanceState({ time: 100, ball });

  const result = advance(state, 1);
  assert.equal(result.events.length, 0, '历史事件不进入实时事件');
  assert.equal(result.historical.length, 1, '历史事件单独补记');
  closeTo(result.historical[0].time, 3, 1e-9, '保留原始完成时刻');
  closeTo(result.state.time, 101, 1e-12, '模拟时间不倒退');
  assert.ok(result.state.reportedEvents.includes(result.historical[0].id), '补记写入已报告');

  const again = advance(result.state, 1);
  assert.equal(again.historical.length, 0, '只补记一次');
});

// ---------------------------------------------------------------- 收尾轮：入口校验

test('advanceProgress 拒绝超出路径长度的初始进度', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  assert.throws(() => advanceProgress(path, 31, 6, 1), RangeError, '初始进度越界');
  assert.throws(() => advanceProgress(path, -1, 6, 1), RangeError, '初始进度为负');
  closeTo(advanceProgress(path, 29.5, 6, 1), 30, 1e-12, '正常运动到终点截断');
  closeTo(advanceProgress(path, 0, 6, 3), 18, 1e-12, '正常推进');
});

test('hermitePointAt 校验公开输入', () => {
  assert.throws(
    () => hermitePointAt(vec2(0, 0), vec2(1, 0), vec2(1, 0), vec2(1, 0), Number.NaN),
    RangeError,
    '参数非有限数',
  );
  assert.throws(
    () => hermitePointAt({ x: Number.NaN, y: 0 }, vec2(1, 0), vec2(1, 0), vec2(1, 0), 0.5),
    RangeError,
    '端点非有限数',
  );
  closeTo(hermitePointAt(vec2(0, 0), vec2(1, 0), vec2(1, 0), vec2(1, 0), 0.5).x, 0.5, 1e-12);
});
// ---------------------------------------------------------------- M2-A：提交接口

const GROUND = {
  field: DEFAULT_FIELD,
  speedRetention: 0.6,
  infieldDecel: 2,
  outfieldDecel: 1.5,
};

test('提交接口：同一指令 id 下的不同路径被拒绝', () => {
  const a = vec2(0, 0);
  const b = vec2(30, 0);
  const straight = linePath(a, b);
  const sameShapeOther = polylinePath([a, b]);

  let state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r', path: straight, speed: 6, commandId: 'r#0' })],
  });
  const issued = nextCommandId(state, 'r');
  const body = createRunnerBody({ id: 'r', path: straight, speed: 6, commandId: issued.commandId });
  state = commit(issued.state, body);

  assert.equal(sameShapeOther.length, straight.length, '同起终点、同长度');
  assert.equal(commit(state, body), state, '同一对象重复提交是幂等的');
  assert.throws(() => commit(state, { ...body, path: sameShapeOther }), RangeError, '同 id 不能换成另一条路径');

  const curved = twoBagPath(a, vec2(15, 12), b, { bandwidth: 6 });
  assert.throws(() => commit(state, { ...body, path: curved }), RangeError, '形状不同同样拒绝');
});

test('提交接口：球的分段参数不同被拒绝', () => {
  const rollA = buildGroundRoll({ start: vec2(0, 0), direction: vec2(1, 0), initialSpeed: 10, decels: [2] });
  const rollB = buildGroundRoll({ start: vec2(0, 0), direction: vec2(0.6, 0.8), initialSpeed: 10, decels: [2] });
  assert.equal(rollA.duration, rollB.duration, '总时间相同');
  assert.equal(rollA.distance, rollB.distance, '总距离相同');

  let state = createAdvanceState();
  const issued = nextCommandId(state, 'ball');
  const body = createBallBody({ id: 'ball', roll: rollA, startTime: 0, commandId: issued.commandId });
  state = commit(issued.state, body);
  assert.throws(() => commit(state, { ...body, roll: rollB }), RangeError, '同总时间/总距离仍须拒绝');
});

test('发号：手工提交已用编号后自动发号继续', () => {
  const manual = createFielderBody({
    id: 'f',
    startPosition: vec2(0, 0),
    target: vec2(5, 0),
    speed: 5,
    commandId: 'f#7',
  });
  const state = commit(createAdvanceState(), manual);
  assert.equal(state.commandSeq, 7, '提交后序号同步');

  const issued = nextCommandId(state, 'f');
  assert.equal(issued.commandId, 'f#8', '自动发号不复用手工编号');

  const restored = createAdvanceState({ fielders: [manual], commandLog: state.commandLog });
  assert.equal(nextCommandId(restored, 'f').commandId, 'f#8', '恢复状态后继续发号');
});

test('发号：相同操作序列重放 id 一致', () => {
  const run = () => {
    let state = createAdvanceState({
      fielders: [createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(1, 0), speed: 5 })],
    });
    state = issueFielderCommand(state, {
      id: 'f',
      startPosition: vec2(0, 0),
      target: vec2(6, 0),
      speed: 5,
      startTime: 0,
    });
    state = issueFielderCommand(state, {
      id: 'f',
      startPosition: vec2(6, 0),
      target: vec2(12, 0),
      speed: 5,
      startTime: 1,
    });
    return { seq: state.commandSeq, log: state.commandLog, id: state.fielders[0].commandId };
  };
  assert.deepEqual(run(), run());
});

// ---------------------------------------------------------------- M2-A：空中—地面

test('C04 出球到触地的解析值', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'b#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });

  const touchdown = ballTouchdownTime(ball);
  closeTo(touchdown, 0.451524, 1e-5, '触地时刻');
  const at = ballStateAt(ball, touchdown);
  closeTo(at.position.y, 4.51524, 1e-4, '水平距离');
  closeTo(at.height, 0, 1e-12, '触地高度归零');
  closeTo(ball.roll.initialSpeed, 6, 1e-9, 'q 只乘一次');
  closeTo(ballStopTime(ball) - touchdown, 3, 1e-9, '地面滑行 3 s');
});

test('触地位置连续、速度折减只发生一次', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'b#0',
    startTime: 0,
    launch: {
      speed: 20,
      launchAngle: degToRad(20),
      horizontalAngle: 0,
      contactHeight: 1,
      dragK: 0.006,
    },
    ground: GROUND,
  });

  const touchdown = ballTouchdownTime(ball);
  const before = ballStateAt(ball, touchdown - 1e-5);
  const at = ballStateAt(ball, touchdown);
  closeTo(at.position.x, before.position.x, 1e-3, '触地前后 x 连续');
  closeTo(at.position.y, before.position.y, 1e-3, '触地前后 y 连续');
  closeTo(at.height, 0, 1e-9, '高度归零');
  closeTo(at.speed / before.speed, 0.6, 1e-2, '速度保留系数 q=0.6');

  const later = ballStateAt(ball, touchdown + 0.5);
  assert.ok(later.speed < at.speed, '触地后按地面减速度继续减小');
  assert.ok(later.position.y > at.position.y, '触地后继续前滚');
});

test('单次推进跨越触地与分段推进一致', () => {
  const make = () =>
    createAdvanceState({
      ball: createFlyingBall({
        id: 'ball',
        commandId: 'b#0',
        startTime: 0,
        launch: { speed: 20, launchAngle: degToRad(20), horizontalAngle: degToRad(10), contactHeight: 1, dragK: 0.006 },
        ground: GROUND,
      }),
    });

  const single = advance(make(), 1);
  let multi = make();
  for (let index = 0; index < 10; index += 1) {
    multi = advance(multi, 0.1).state;
  }

  const a = ballStateAt(single.state.ball!, 1);
  const b = ballStateAt(multi.ball!, multi.time);
  closeTo(a.position.x, b.position.x, 1e-9, 'x 一致');
  closeTo(a.position.y, b.position.y, 1e-9, 'y 一致');
  closeTo(a.speed, b.speed, 1e-9, '速度一致');
});

test('触地只报告一次，之后继续滚动', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'b#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });

  const first = advance(createAdvanceState({ ball }), 0.5);
  assert.equal(first.events.filter((item) => item.kind === 'ballTouchedDown').length, 1, '触地一次');

  const second = advance(first.state, 0.2);
  assert.equal(second.events.filter((item) => item.kind === 'ballTouchedDown').length, 0, '不重复');

  assert.equal(ballStateAt(ball, 0.7).phase, 'rolling');
});

// ---------------------------------------------------------------- M2-A：推进到下一事件

test('下一事件：跑者先到，球与守备停在该时刻', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 3,
  });
  // 守备放在球的轨迹之外，避免在跑者到垒前形成接球机会
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(6, 1),
    target: vec2(6, 11),
    speed: 5,
  });
  const state = createAdvanceState({ ball, runners: [runner], fielders: [fielder] });

  const next = advanceToNextEvent(state);
  assert.equal(next.reason, 'runnerArrived');
  closeTo(next.time, 0.5, 1e-9, '停在跑者到垒时刻');
  assert.equal(next.registered.length, 1, '触地只登记不暂停');
  assert.equal(next.registered[0].kind, 'ballTouchedDown');

  closeTo(runnerPositionAt(runner, next.time).x, 3, 1e-9, '跑者位置');
  const ballNow = ballStateAt(ball, next.time);
  assert.ok(ballNow.position.y > 4.5 && ballNow.position.y < 6, '球已开始滚动');
  closeTo(fielderPositionAt(fielder, next.time).y, 3.5, 1e-9, '守备同步停在 0.5 s 位置');
});

test('下一事件：不提前消费未来事件', () => {
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 6,
  });
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(0, 0),
    target: vec2(0, 10),
    speed: 5,
  });
  const state = createAdvanceState({ runners: [runner], fielders: [fielder] });

  const next = advanceToNextEvent(state);
  closeTo(next.time, 1, 1e-9);
  assert.equal(next.state.paused, true, '暂停事件必须进入暂停状态');
  assert.ok(!next.state.reportedEvents.includes('f#0:fielderArrived'), '守备事件未被提前消费');

  const second = advanceToNextEvent(resumeSimulation(next.state));
  assert.equal(second.reason, 'fielderArrived');
  closeTo(second.time, 2, 1e-9);
});

test('下一事件：同刻事件同批返回，继续后不重复', () => {
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 6,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(5, 0), speed: 5 });
  const state = createAdvanceState({ runners: [runner], fielders: [fielder] });

  const next = advanceToNextEvent(state);
  closeTo(next.time, 1, 1e-9);
  assert.equal(next.pauseEvents.length, 2, '到垒与到位同批');
  assert.equal(next.state.paused, true);

  const again = advanceToNextEvent(resumeSimulation(next.state));
  assert.equal(again.reason, 'noAction');
  assert.equal(again.pauseEvents.length, 0, '不重复触发');
});

test('下一事件：历史事件只补记，不倒退时间', () => {
  const roll = buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 4, decels: [2] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 1 });
  const state = createAdvanceState({ time: 100, ball });

  const next = advanceToNextEvent(state);
  assert.equal(next.historical.length, 1, '历史事件补记');
  closeTo(next.time, 100, 1e-12, '时间不倒退');
  assert.equal(next.reason, 'noAction');
  assert.equal(next.pauseEvents.length, 0);
});

test('下一事件：没有可执行行动时返回 noAction', () => {
  const next = advanceToNextEvent(createAdvanceState());
  assert.equal(next.reason, 'noAction');
  closeTo(next.time, 0, 1e-12);
});

test('播放倍率不改变下一事件结果', () => {
  const build = () =>
    createAdvanceState({
      runners: [createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6, limitProgress: 6 })],
      fielders: [createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 10), speed: 5 })],
    });

  const slow = advanceToNextEvent(advance(build(), 0.1).state);
  const fast = advanceToNextEvent(build());
  closeTo(slow.time, fast.time, 1e-12, '事件时刻相同');
  assert.deepEqual(slow.state.reportedEvents, fast.state.reportedEvents);
});

// ---------------------------------------------------------------- M2-A：球场边界

test('边界：高速球在一次推进内穿越外场边界仍能检出', () => {
  const roll = buildGroundRoll({ start: vec2(0, 100), direction: vec2(0, 1), initialSpeed: 40, decels: [1.5] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });
  const state = createAdvanceState({ ball });

  const result = advance(state, 0.5);
  const boundary = result.events.find((item) => item.kind === 'boundary');
  assert.ok(boundary, '步内检出边界');

  const expected = durationToTravel(40, 1.5, 10);
  closeTo(boundary!.time, expected, 1e-6, '交点时刻');
  closeTo(distanceFromHome(ballStateAt(ball, boundary!.time).position), DEFAULT_FIELD.outfieldRadius, 1e-6);

  const hit = firstBallBoundary(ball, DEFAULT_FIELD);
  assert.ok(hit);
  closeTo(distanceFromHome(hit.position), DEFAULT_FIELD.outfieldRadius, 1e-6, '交点位置在边界上');
});

test('边界：本垒沿界线出发不误判为立即出界', () => {
  const direction = vec2(Math.SQRT1_2, Math.SQRT1_2);
  const roll = buildGroundRoll({ start: vec2(0, 0), direction, initialSpeed: 30, decels: [2] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });

  const next = advanceToNextEvent(createAdvanceState({ ball }));
  assert.equal(next.reason, 'boundary');
  assert.ok(next.time > 1, '不是立即出界');
  closeTo(next.time, durationToTravel(30, 2, 110), 1e-6, '到达 r=F 的时刻');
  closeTo(distanceFromHome(ballStateAt(ball, next.time).position), 110, 1e-6);
});

test('边界：站在边界上向外立即出界、向内不出界', () => {
  const outward = buildGroundRoll({
    start: pointOnBearing(110, Math.PI / 4),
    direction: vec2(Math.SQRT1_2, Math.SQRT1_2),
    initialSpeed: 10,
    decels: [2],
  });
  const outwardBall = createBallBody({ id: 'ball', roll: outward, startTime: 0 });
  const outNext = advanceToNextEvent(createAdvanceState({ ball: outwardBall }));
  assert.equal(outNext.reason, 'boundary');
  closeTo(outNext.time, 0, 1e-9, '向外立刻暂停');

  const inward = buildGroundRoll({
    start: pointOnBearing(110, 0),
    direction: vec2(0, -1),
    initialSpeed: 10,
    decels: [2],
  });
  const inwardBall = createBallBody({ id: 'ball', roll: inward, startTime: 0 });
  const inNext = advanceToNextEvent(createAdvanceState({ ball: inwardBall }));
  assert.equal(inNext.reason, 'ballStopped', '向内直到停下都不出界');
});

test('边界：空中段穿越边界按真实交点暂停', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 60, launchAngle: degToRad(30), horizontalAngle: 0, contactHeight: 1, dragK: 0.006 },
    ground: GROUND,
  });

  const next = advanceToNextEvent(createAdvanceState({ ball }));
  assert.equal(next.reason, 'boundary');
  assert.ok(next.time < ballTouchdownTime(ball), '边界先于触地');
  closeTo(distanceFromHome(ballStateAt(ball, next.time).position), 110, 1e-3);
});
// ---------------------------------------------------------------- M2-A 修正：暂停状态

test('暂停：到垒后进入暂停，未继续不推进', () => {
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 3,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 10), speed: 5 });
  const state = createAdvanceState({ runners: [runner], fielders: [fielder] });

  const first = advanceToNextEvent(state);
  closeTo(first.time, 0.5, 1e-9, '停在跑者到垒时刻');
  assert.equal(first.reason, 'runnerArrived');
  assert.equal(first.state.paused, true, '必须进入暂停状态');

  const frozenAdvance = advance(first.state, 1);
  closeTo(frozenAdvance.state.time, 0.5, 1e-12, '未继续时区间推进不动');
  assert.equal(frozenAdvance.events.length, 0, '未继续时不消费新事件');

  const frozenNext = advanceToNextEvent(first.state);
  closeTo(frozenNext.time, 0.5, 1e-12, '未继续时下一事件不动');
  assert.equal(frozenNext.reason, 'paused');
  assert.equal(frozenNext.pauseEvents.length, 0);

  const resumed = resumeSimulation(first.state);
  assert.equal(resumed.paused, false);
  closeTo(resumed.time, 0.5, 1e-12, '继续不改变时间');
  closeTo(runnerPositionAt(resumed.runners[0], 0.5).x, 3, 1e-12, '继续不改变位置');

  const second = advanceToNextEvent(resumed);
  closeTo(second.time, 2, 1e-9, '显式继续后才发生下一事件');
  assert.equal(second.reason, 'fielderArrived');
  assert.equal(second.state.paused, true);
  assert.equal(
    second.state.reportedEvents.filter((id) => id.endsWith('runnerArrived')).length,
    1,
    '刚处理的事件不重复消费',
  );
});

test('暂停：同批多个事件只需一次继续', () => {
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 6,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(5, 0), speed: 5 });
  const state = createAdvanceState({ runners: [runner], fielders: [fielder] });

  const first = advanceToNextEvent(state);
  closeTo(first.time, 1, 1e-9);
  assert.equal(first.pauseEvents.length, 2);
  assert.equal(first.state.paused, true);

  const resumed = resumeSimulation(first.state);
  const after = advanceToNextEvent(resumed);
  assert.equal(after.reason, 'noAction', '一次继续即可越过整批');
  assert.equal(after.pauseEvents.length, 0, '不重复弹出');
});

// ---------------------------------------------------------------- M2-A 修正：边界静止与到达

test('边界：边界上的静止球不产生出界事件', () => {
  const start = pointOnBearing(DEFAULT_FIELD.outfieldRadius, 0);
  const roll = buildGroundRoll({ start, direction: vec2(0, 1), initialSpeed: 0, decels: [1.5] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });

  assert.equal(firstBallBoundary(ball, DEFAULT_FIELD), null, '静止球不出界');
  const next = advanceToNextEvent(createAdvanceState({ ball }));
  assert.equal(next.reason, 'ballStopped', '只报停止');
  closeTo(next.time, 0, 1e-12);
});

test('边界：恰好停在边界报停止而非出界', () => {
  const decel = 1.5;
  const u0 = Math.sqrt(2 * decel * 10);
  const roll = buildGroundRoll({ start: vec2(0, 100), direction: vec2(0, 1), initialSpeed: u0, decels: [decel] });
  closeTo(roll.distance, 10, 1e-9, '恰好滑行 10 m');

  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });
  assert.equal(firstBallBoundary(ball, DEFAULT_FIELD), null, '停在边界算到达，不算越界');
  const next = advanceToNextEvent(createAdvanceState({ ball }));
  assert.equal(next.reason, 'ballStopped');
  closeTo(distanceFromHome(ballStateAt(ball, next.time).position), 110, 1e-6);
});

test('边界：非常短距离后停止不出界', () => {
  const roll = buildGroundRoll({ start: vec2(0, 109.999), direction: vec2(0, 1), initialSpeed: 0.01, decels: [1.5] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });

  assert.equal(firstBallBoundary(ball, DEFAULT_FIELD), null);
  const next = advanceToNextEvent(createAdvanceState({ ball }));
  assert.equal(next.reason, 'ballStopped');
  assert.ok(distanceFromHome(ballStateAt(ball, next.time).position) < 110);
});

test('边界：从界线中点沿界线运动仍按真实交点暂停', () => {
  const direction = vec2(Math.SQRT1_2, Math.SQRT1_2);
  const roll = buildGroundRoll({
    start: pointOnBearing(50, Math.PI / 4),
    direction,
    initialSpeed: 20,
    decels: [2],
  });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });

  const next = advanceToNextEvent(createAdvanceState({ ball }));
  assert.equal(next.reason, 'boundary');
  closeTo(next.time, durationToTravel(20, 2, 60), 1e-6);
  closeTo(distanceFromHome(ballStateAt(ball, next.time).position), 110, 1e-6);
});

// ---------------------------------------------------------------- M2-A 修正：同批优先级

test('同批优先级：边界优先于守备到位，且不依赖 id 字母序', () => {
  const makeState = (ballId: string, fielderId: string) => {
    const roll = buildGroundRoll({
      start: vec2(0, 100),
      direction: vec2(0, 1),
      initialSpeed: 10.75,
      decels: [1.5],
    });
    const ball = createBallBody({ id: ballId, roll, startTime: 0 });
    const fielder = createFielderBody({ id: fielderId, startPosition: vec2(0, 0), target: vec2(5, 0), speed: 5 });
    return createAdvanceState({ ball, fielders: [fielder] });
  };

  const normal = advanceToNextEvent(makeState('ball', 'f'));
  closeTo(normal.time, 1, 1e-9, '同刻');
  assert.equal(normal.pauseEvents.length, 2);
  assert.equal(normal.reason, 'boundary', '边界优先');
  assert.equal(normal.pauseEvents[0].kind, 'boundary');

  const renamed = advanceToNextEvent(makeState('z', 'a'));
  assert.equal(renamed.reason, 'boundary', '换名后主暂停原因不变');
  assert.equal(renamed.pauseEvents[0].kind, 'boundary');
});

test('同批优先级：边界优先于跑者到垒', () => {
  const roll = buildGroundRoll({ start: vec2(0, 100), direction: vec2(0, 1), initialSpeed: 10.75, decels: [1.5] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 6,
  });

  const next = advanceToNextEvent(createAdvanceState({ ball, runners: [runner] }));
  closeTo(next.time, 1, 1e-9);
  assert.equal(next.pauseEvents.length, 2);
  assert.equal(next.reason, 'boundary');
});

test('同批：触地只登记，到垒触发暂停', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1.22625, dragK: 0 },
    ground: GROUND,
  });
  closeTo(ballTouchdownTime(ball), 0.5, 1e-9, '触地与到垒同刻');

  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(30, 0)),
    speed: 6,
    limitProgress: 3,
  });
  const next = advanceToNextEvent(createAdvanceState({ ball, runners: [runner] }));
  closeTo(next.time, 0.5, 1e-9);
  assert.equal(next.reason, 'runnerArrived');
  assert.equal(next.registered.length, 1);
  assert.equal(next.registered[0].kind, 'ballTouchedDown');
  assert.equal(next.pauseEvents.length, 1);
});

test('同批：同类型才按稳定 id 排序', () => {
  const path = linePath(vec2(0, 0), vec2(30, 0));
  const second = createRunnerBody({ id: 'b', path, speed: 6, limitProgress: 6 });
  const first = createRunnerBody({ id: 'a', path, speed: 6, limitProgress: 6 });

  const next = advanceToNextEvent(createAdvanceState({ runners: [second, first] }));
  assert.equal(next.pauseEvents.length, 2);
  assert.equal(next.pauseEvents[0].entityId, 'a', '同类型按 id 稳定排序');
  assert.equal(next.pauseEvents[1].entityId, 'b');
});
// ---------------------------------------------------------------- M2-B：接球机会检测

function rollingBall(options: {
  start: Vec2;
  direction: Vec2;
  speed: number;
  decel?: number;
  startTime?: number;
  commandId?: string;
}) {
  const roll = buildGroundRoll({
    start: options.start,
    direction: options.direction,
    initialSpeed: options.speed,
    decels: [options.decel === undefined ? 2 : options.decel],
  });
  return createBallBody({
    id: 'ball',
    roll,
    startTime: options.startTime === undefined ? 0 : options.startTime,
    commandId: options.commandId === undefined ? 'ball#0' : options.commandId,
  });
}

test('接球：水平在范围内但高度过高，不触发', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 40, launchAngle: degToRad(60), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });

  assert.equal(firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] })), null);
});

test('接球：高度符合但水平范围外，不触发', () => {
  const ball = rollingBall({ start: vec2(0, 10), direction: vec2(0, 1), speed: 0 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 });

  assert.equal(firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] })), null);
});

test('接球：两个条件分别满足但没有共同时间区间，不触发', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 });

  // 球经过 (0,5) 时高度约 3.55 m（过高）；高度降到 1.8 m 时已在 9 m 之外
  assert.equal(firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] })), null);
});

test('接球：高速球一步穿过接球圆仍能检出', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 50 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });
  const state = createAdvanceState({ ball, fielders: [fielder] });

  const expected = (50 - Math.sqrt(2500 - 36)) / 2;
  const opportunity = firstCatchOpportunity(state);
  assert.ok(opportunity);
  closeTo(opportunity.time, expected, 1e-3, '首次满足条件的时刻');
  assert.deepEqual(opportunity.candidates, ['f']);

  const next = advanceToNextEvent(state);
  assert.equal(next.reason, 'catchChoice');
  closeTo(next.time, expected, 1e-3);
  assert.equal(next.state.paused, true);
  assert.deepEqual(next.state.pendingCatch?.candidates, ['f']);
});

test('接球：移动守备与球的相对运动', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 6, decel: 0.5 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, -4), target: vec2(0, 10), speed: 8 });
  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));

  // 8t − 4 − (6t − 0.25t²) = −1 时相对距离刚好 1 m
  const expected = (-2 + Math.sqrt(4 + 3)) / 0.5;
  assert.ok(opportunity);
  closeTo(opportunity.time, expected, 0.01);
});

test('接球：球已停止，守备走近后产生机会', () => {
  const ball = rollingBall({ start: vec2(0, 10), direction: vec2(0, 1), speed: 0 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 10), speed: 5 });
  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));

  assert.ok(opportunity);
  closeTo(opportunity.time, 1.8, 1e-3, '距离 10 − 5t = 1');
  assert.equal(opportunity.ballHasTouchedGround, true);
});

test('接球：两名守备同刻可接，候选完整', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 0 });
  const left = createFielderBody({ id: 'left', startPosition: vec2(-0.5, 0), target: vec2(-0.5, 0), speed: 5 });
  const right = createFielderBody({ id: 'right', startPosition: vec2(0.5, 0), target: vec2(0.5, 0), speed: 5 });

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [left, right] }));
  assert.ok(opportunity);
  assert.deepEqual([...opportunity.candidates].sort(), ['left', 'right']);
  closeTo(opportunity.time, 0, 1e-9);

  const next = advanceToNextEvent(createAdvanceState({ ball, fielders: [left, right] }));
  assert.equal(next.reason, 'catchChoice');
  assert.deepEqual([...(next.state.pendingCatch?.candidates ?? [])].sort(), ['left', 'right']);
});

test('接球：成功后只有一个持球者，自由球轨迹停止', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 0 });
  const left = createFielderBody({ id: 'left', startPosition: vec2(-0.5, 0), target: vec2(-0.5, 0), speed: 5 });
  const right = createFielderBody({ id: 'right', startPosition: vec2(0.5, 0), target: vec2(0.5, 0), speed: 5 });

  const paused = advanceToNextEvent(createAdvanceState({ ball, fielders: [left, right] }));
  const caught = submitCatch(paused.state, 'left', 'catch');

  assert.equal(caught.ballOwner, 'left');
  assert.equal(caught.pendingCatch, null);
  assert.equal(caught.paused, true, '接住后仍暂停等待战术安排');
  assert.equal(caught.lastCatch?.type, 'ground');
  assert.equal(firstCatchOpportunity(caught), null, '自由球检测停止');
  closeTo(ballWorldPositionAt(caught, 0).x, -0.5, 1e-12, '球随持球者');

  const resumed = advanceToNextEvent(resumeSimulation(caught));
  assert.equal(resumed.reason, 'noAction', '球不再产生停止/边界事件');
});

test('接球：空中接住与落地处理记录不同', () => {
  const airBall = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const airFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 2), target: vec2(0, 2), speed: 5 });
  const airPaused = advanceToNextEvent(createAdvanceState({ ball: airBall, fielders: [airFielder] }));
  assert.equal(airPaused.reason, 'catchChoice');
  assert.equal(airPaused.state.pendingCatch?.ballHasTouchedGround, false);
  const airCaught = submitCatch(airPaused.state, 'f', 'catch');
  assert.equal(airCaught.lastCatch?.type, 'air');

  const groundBall = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const groundFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });
  const groundPaused = advanceToNextEvent(createAdvanceState({ ball: groundBall, fielders: [groundFielder] }));
  assert.equal(groundPaused.reason, 'catchChoice');
  assert.equal(groundPaused.state.pendingCatch?.ballHasTouchedGround, true);
  const groundCaught = submitCatch(groundPaused.state, 'f', 'catch');
  assert.equal(groundCaught.lastCatch?.type, 'ground');
});

test('接球：漏接后球连续运动，不重复提示同一球员', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });
  const state = createAdvanceState({ ball, fielders: [fielder] });

  const paused = advanceToNextEvent(state);
  assert.equal(paused.reason, 'catchChoice');
  closeTo(paused.time, 1, 1e-3, '10t − t² = 9');

  const before = ballStateAt(ball, paused.time).position;
  const dropped = submitCatch(paused.state, 'f', 'drop');
  const after = ballStateAt(ball, dropped.time).position;
  closeTo(after.x, before.x, 0, '漏接不改变球的位置');
  closeTo(after.y, before.y, 0, '漏接不改变球的位置');
  assert.deepEqual([...dropped.excludedCatch], ['f']);
  assert.equal(dropped.pendingCatch, null);
  assert.equal(dropped.pauseReason, 'catchDropped');

  const resumed = advanceToNextEvent(resumeSimulation(dropped));
  assert.equal(resumed.reason, 'ballStopped', '同一球员不再弹出接球机会');
  closeTo(resumed.time, 5, 1e-9, '10 m/s、减速度 2 的停止时刻');
});

test('接球：漏接后其他守备仍可接球', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 0 });
  const left = createFielderBody({ id: 'left', startPosition: vec2(-0.5, 0), target: vec2(-0.5, 0), speed: 5 });
  const right = createFielderBody({ id: 'right', startPosition: vec2(0.5, 0), target: vec2(0.5, 0), speed: 5 });

  const paused = advanceToNextEvent(createAdvanceState({ ball, fielders: [left, right] }));
  const dropped = submitCatch(paused.state, 'left', 'drop');
  assert.deepEqual([...(dropped.pendingCatch?.candidates ?? [])], ['right'], '仍有候选时保持待决策');
  assert.equal(dropped.paused, true);
  assert.throws(() => resumeSimulation(dropped), RangeError, '有候选时不能继续');

  const caught = submitCatch(dropped, 'right', 'catch');
  assert.equal(caught.ballOwner, 'right');
});

test('接球：未决策时不能继续推进', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });
  const paused = advanceToNextEvent(createAdvanceState({ ball, fielders: [fielder] }));

  assert.throws(() => resumeSimulation(paused.state), RangeError);
  closeTo(advance(paused.state, 1).state.time, paused.time, 1e-12, '区间推进不动');
  assert.equal(advanceToNextEvent(paused.state).reason, 'paused');
});

test('接球：重复提交、过期决策、非候选球员被拒绝且状态不变', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 0 });
  const left = createFielderBody({ id: 'left', startPosition: vec2(-0.5, 0), target: vec2(-0.5, 0), speed: 5 });
  const right = createFielderBody({ id: 'right', startPosition: vec2(0.5, 0), target: vec2(0.5, 0), speed: 5 });
  const paused = advanceToNextEvent(createAdvanceState({ ball, fielders: [left, right] }));

  assert.throws(() => decideCatch(paused.state, { opportunityId: paused.state.pendingCatch!.id, fielderId: 'ghost', result: 'catch' }), RangeError);
  assert.throws(
    () => decideCatch(paused.state, { opportunityId: paused.state.pendingCatch!.id, fielderId: 'left', result: 'timeout' as unknown as 'catch' }),
    RangeError,
  );

  const caught = submitCatch(paused.state, 'left', 'catch');
  assert.throws(() => decideCatch(caught, { opportunityId: 'x', fielderId: 'left', result: 'catch' }), RangeError, '重复提交');

  const expired = createAdvanceState({
    ball,
    fielders: [left],
    time: 0,
    pendingCatch: {
      id: 'old:catch',
      ballCommandId: 'ball#0',
      time: 1,
      candidates: ['left'],
      ballHasTouchedGround: true,
    },
  });
  assert.throws(() => decideCatch(expired, { opportunityId: 'old:catch', fielderId: 'left', result: 'catch' }), RangeError, '过期决策');
  assert.equal(expired.ballOwner, null, '拒绝后状态不变');
});

test('接球：单次搜索与分段搜索得到一致的首次机会', () => {
  const make = () =>
    createAdvanceState({
      ball: rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 }),
      fielders: [createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 })],
    });

  const single = advanceToNextEvent(make());
  const partway = advance(make(), 0.1).state;
  const split = advanceToNextEvent(resumeSimulation(partway));

  closeTo(single.time, split.time, 1e-6, '首次机会时刻一致');
  assert.equal(single.reason, 'catchChoice');
  assert.equal(split.reason, 'catchChoice');
});

test('接球：边界先暂停，继续后才处理接球机会', () => {
  const ball = rollingBall({ start: vec2(0, 90), direction: vec2(0, 1), speed: 20, decel: 1.5 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 120), target: vec2(0, 120), speed: 5 });
  const state = createAdvanceState({ ball, fielders: [fielder] });

  const boundaryPause = advanceToNextEvent(state);
  assert.equal(boundaryPause.reason, 'boundary', '边界优先');
  closeTo(boundaryPause.time, durationToTravel(20, 1.5, 20), 1e-6);
  assert.equal(boundaryPause.state.pendingCatch, null);

  // 新规范：地面球到边界截断并停在边界内，不会继续滚到 119 m 再产生接球机会。
  const after = advanceToNextEvent(resumeSimulation(boundaryPause.state));
  assert.equal(after.reason, 'noAction');
  assert.equal(after.state.pendingCatch, null);
  const stopped = ballStateAt(after.state.ball!, after.state.time);
  assert.ok(Math.hypot(stopped.position.x, stopped.position.y) <= DEFAULT_FIELD.outfieldRadius + 1e-6);
  assert.ok(ballStopTime(after.state.ball!) <= boundaryPause.time + 1e-6);
});
// ---------------------------------------------------------------- M2-B：同批排序（严格时间分批）

test('同批排序：0.9999995 s 到位与 1 s 越界同批，主原因是边界', () => {
  const roll = buildGroundRoll({ start: vec2(0, 100), direction: vec2(0, 1), initialSpeed: 10.75, decels: [1.5] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0.9999995, 0), speed: 1 });

  const next = advanceToNextEvent(createAdvanceState({ ball, fielders: [fielder] }));
  assert.equal(next.pauseEvents.length, 2, '两次事件同批');
  assert.equal(next.reason, 'boundary', '主原因按类型优先级，不按时间微差');
  closeTo(next.time, 0.9999995, 1e-12, '暂停时刻取批次最早');
  assert.equal(next.pauseEvents[0].kind, 'boundary');
});

test('同批排序：超过容差的事件不并入、不提前消费', () => {
  const roll = buildGroundRoll({ start: vec2(0, 100), direction: vec2(0, 1), initialSpeed: 10.75, decels: [1.5] });
  const ball = createBallBody({ id: 'ball', roll, startTime: 0 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0.998, 0), speed: 1 });

  const state = createAdvanceState({ ball, fielders: [fielder] });
  const first = advanceToNextEvent(state);
  assert.equal(first.reason, 'fielderArrived');
  closeTo(first.time, 0.998, 1e-9);
  assert.equal(first.pauseEvents.length, 1, '边界事件不在本批');
  assert.ok(
    !first.state.reportedEvents.some((id) => id.endsWith('boundary')),
    '边界事件未被提前消费',
  );

  const second = advanceToNextEvent(resumeSimulation(first.state));
  assert.equal(second.reason, 'boundary');
  closeTo(second.time, 1, 1e-9, '边界仍在自己的时刻发生');
});
// ---------------------------------------------------------------- M2-B 修正：连续检测

test('接球反例：0.101 s 的擦边进入必须检出', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(0.999999, 0.999799),
    target: vec2(0.999999, 0.999799),
    speed: 5,
  });

  const distanceAt = (time: number): number => {
    const b = ballStateAt(ball, time).position;
    return Math.hypot(b.x - 0.999999, b.y - 0.999799);
  };

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity, '固定采样会漏掉这个约 0.0003 s 的窗口');
  assert.ok(opportunity.time <= 0.101 + 1e-12, '机会不晚于 0.101 s');
  closeTo(distanceAt(opportunity.time), 1, 1e-6, '机会时刻恰在半径上');
  assert.ok(distanceAt(0.101) <= 1, '0.101 s 确实满足接球条件');
  assert.ok(distanceAt(opportunity.time - 1e-4) > 1, '进入前在圆外');
});

test('接球：两端都在圆外、区间内部进入圆内', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 });
  const distanceAt = (time: number): number => {
    const b = ballStateAt(ball, time).position;
    const f = fielderPositionAt(fielder, time);
    return Math.hypot(b.x - f.x, b.y - f.y);
  };

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity);
  const expected = (10 - Math.sqrt(100 - 16)) / 2;
  closeTo(opportunity.time, expected, 1e-6);
  assert.ok(distanceAt(0.3) > 1, '区间前在圆外');
  assert.ok(distanceAt(0.5) <= 1, '区间内在圆内');
  assert.ok(distanceAt(0.7) > 1, '区间后在圆外');
});

test('接球：擦边进入与略微擦边未进入', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const grazing = createFielderBody({ id: 'f', startPosition: vec2(0.999, 5), target: vec2(0.999, 5), speed: 5 });
  const justOutside = createFielderBody({ id: 'f', startPosition: vec2(1.001, 5), target: vec2(1.001, 5), speed: 5 });

  const inside = firstCatchOpportunity(createAdvanceState({ ball, fielders: [grazing] }));
  assert.ok(inside, '擦边进入应检出');

  const outside = firstCatchOpportunity(createAdvanceState({ ball, fielders: [justOutside] }));
  assert.equal(outside, null, '最小距离 1.001 m 不进入');
});

test('接球：水平有效区间与高度有效区间短暂相交', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  // 下降穿过 1.8 m 的时刻与位置
  const vz = 10 * Math.SQRT1_2;
  const tHeight = (vz + Math.sqrt(vz * vz - 2 * 9.81 * 0.8)) / 9.81;
  const yAtHeight = 10 * Math.SQRT1_2 * tHeight;
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(0.9, yAtHeight),
    target: vec2(0.9, yAtHeight),
    speed: 5,
  });

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity);
  closeTo(opportunity.time, tHeight, 1e-3, '高度刚满足时即可接');
  const at = ballStateAt(ball, opportunity.time);
  closeTo(at.height, 1.8, 1e-3, '机会时刻高度在可接上限');
});

test('接球：改变搜索起点，首次机会仍一致', () => {
  const make = () =>
    createAdvanceState({
      ball: rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 }),
      fielders: [createFielderBody({ id: 'f', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 })],
    });

  const full = advanceToNextEvent(make());
  const later = advanceToNextEvent(resumeSimulation(advance(make(), 0.2).state));
  closeTo(later.time, full.time, 1e-6, '同一绝对时刻');
});

// ---------------------------------------------------------------- M2-B 修正：同批暂停与决策

function batchScenario(): { state: AdvanceState; catchTime: number } {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const catchTime = 0.5000005;
  const yBall = 10 * catchTime - catchTime * catchTime;
  const x = 0.999999;
  const dy = Math.sqrt(1 - x * x);
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(x, yBall + dy),
    target: vec2(x, yBall + dy),
    speed: 5,
  });
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(1, 0)),
    speed: 1,
    limitProgress: 0.5,
  });
  return { state: createAdvanceState({ ball, runners: [runner], fielders: [fielder] }), catchTime };
}

test('同批：跑者 0.5 s 到垒、接球约 0.5000005 s，成功与漏接都能提交', () => {
  const { state, catchTime } = batchScenario();
  const next = advanceToNextEvent(state);

  assert.equal(next.reason, 'catchChoice', '同批内接球优先于普通到垒');
  closeTo(next.time, 0.5, 1e-9, '暂停时刻取批次最早');
  assert.equal(next.state.paused, true);
  closeTo(next.state.pendingCatch!.time, catchTime, 1e-6, '机会时刻晚于暂停时刻但在容差内');

  const caught = submitCatch(next.state, 'f', 'catch');
  assert.equal(caught.ballOwner, 'f');

  const { state: state2 } = batchScenario();
  const dropped = submitCatch(advanceToNextEvent(state2).state, 'f', 'drop');
  assert.equal(dropped.pendingCatch, null);
  assert.deepEqual([...dropped.excludedCatch], ['f']);
});

test('同批：超过容差的接球机会不能被提前处理', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 10 });
  const catchTime = 0.51;
  const yBall = 10 * catchTime - catchTime * catchTime;
  const x = 0.999999;
  const dy = Math.sqrt(1 - x * x);
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(x, yBall + dy),
    target: vec2(x, yBall + dy),
    speed: 5,
  });
  const runner = createRunnerBody({
    id: 'r',
    path: linePath(vec2(0, 0), vec2(1, 0)),
    speed: 1,
    limitProgress: 0.5,
  });

  const first = advanceToNextEvent(createAdvanceState({ ball, runners: [runner], fielders: [fielder] }));
  assert.equal(first.reason, 'runnerArrived');
  assert.equal(first.state.pendingCatch, null, '接球机会不在本批');

  const second = advanceToNextEvent(resumeSimulation(first.state));
  assert.equal(second.reason, 'catchChoice');
  closeTo(second.state.pendingCatch!.time, catchTime, 1e-3);
});

test('同批：触地瞬间的接球按落地处理', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const touchdown = ballTouchdownTime(ball);
  const landing = ballStateAt(ball, touchdown).position;
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(0, landing.y + 1),
    target: vec2(0, landing.y + 1),
    speed: 5,
  });

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity);
  closeTo(opportunity.time, touchdown, 1e-3);
  assert.equal(opportunity.ballHasTouchedGround, true, '机会与触地同刻按落地处理');

  const paused = advanceToNextEvent(createAdvanceState({ ball, fielders: [fielder] }));
  const caught = submitCatch(paused.state, 'f', 'catch');
  assert.equal(caught.lastCatch?.type, 'ground');
});

test('接球：多人候选逐一漏接后可以正常继续', () => {
  const ball = rollingBall({ start: vec2(0, 0), direction: vec2(0, 1), speed: 0 });
  const a = createFielderBody({ id: 'a', startPosition: vec2(-0.5, 0), target: vec2(-0.5, 0), speed: 5 });
  const b = createFielderBody({ id: 'b', startPosition: vec2(0, 0.5), target: vec2(0, 0.5), speed: 5 });
  const c = createFielderBody({ id: 'c', startPosition: vec2(0.5, 0), target: vec2(0.5, 0), speed: 5 });

  let state = advanceToNextEvent(createAdvanceState({ ball, fielders: [a, b, c] })).state;
  assert.deepEqual([...(state.pendingCatch?.candidates ?? [])].sort(), ['a', 'b', 'c']);

  state = submitCatch(state, 'a', 'drop');
  assert.deepEqual([...(state.pendingCatch?.candidates ?? [])], ['b', 'c']);
  state = submitCatch(state, 'b', 'drop');
  assert.deepEqual([...(state.pendingCatch?.candidates ?? [])], ['c']);
  state = submitCatch(state, 'c', 'drop');
  assert.equal(state.pendingCatch, null);

  const resumed = resumeSimulation(state);
  assert.equal(resumed.paused, false);
  assert.equal(advanceToNextEvent(resumed).reason, 'noAction');
});

test('接球：旧机会与旧球的决策被拒绝', () => {
  const { state } = batchScenario();
  const paused = advanceToNextEvent(state);
  const currentId = paused.state.pendingCatch!.id;

  const other = createAdvanceState({
    ball: paused.state.ball,
    fielders: paused.state.fielders,
    time: 0.5,
    pendingCatch: {
      id: 'other:catch',
      ballCommandId: paused.state.ball!.commandId,
      time: 0.5,
      candidates: ['f'],
      ballHasTouchedGround: true,
    },
  });
  assert.throws(
    () => decideCatch(other, { opportunityId: currentId, fielderId: 'f', result: 'catch' }),
    RangeError,
    '旧机会 id 不能作用于新机会',
  );

  const oldBall = createBallBody({
    id: 'ball',
    roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
    startTime: 0,
    commandId: 'ball#9',
  });
  const stale = createAdvanceState({
    ball: oldBall,
    fielders: paused.state.fielders,
    time: 0.5,
    pendingCatch: {
      id: 'ball#0:catch:0.500000500',
      ballCommandId: 'ball#0',
      time: 0.5,
      candidates: ['f'],
      ballHasTouchedGround: true,
    },
  });
  assert.throws(
    () => decideCatch(stale, { opportunityId: 'ball#0:catch:0.500000500', fielderId: 'f', result: 'catch' }),
    RangeError,
    '旧球的决策被拒绝',
  );
});
// ---------------------------------------------------------------- M2-B 收尾：高度窗口完整性

test('高度边界：初始高度恰为 H、向上运动，机会在 0 s', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 1, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity);
  closeTo(opportunity.time, 0, 1e-9, '闭区间端点必须参与判断');
  closeTo(ballStateAt(ball, 0).height, 1.8, 1e-12, '初始高度等于上限');
});

test('高度边界：初始高度恰为 H、向上运动（30°）', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 1, launchAngle: degToRad(30), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity);
  closeTo(opportunity.time, 0, 1e-9);
});

test('高度边界：初始高度恰为 H、向下运动', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 1, launchAngle: degToRad(-45), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });

  const opportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));
  assert.ok(opportunity);
  closeTo(opportunity.time, 0, 1e-9);
});

test('高度边界：穿越点恰好落在采样节点上仍可接', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const node = ball.flight!.samples[48];
  const maxHeight = node.position.z;
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(node.position.x + 1, node.position.y),
    target: vec2(node.position.x + 1, node.position.y),
    speed: 5,
  });
  const state = createAdvanceState({
    ball,
    fielders: [fielder],
    catchConfig: { radius: 1, maxHeight },
  });

  const opportunity = firstCatchOpportunity(state);
  assert.ok(opportunity, '节点恰好等于 H 时窗口必须包含该时刻');
  assert.ok(opportunity.time <= node.time + 1e-7, '机会不晚于该节点');

  // 节点时刻本身必须同时满足高度（闭区间端点）与水平条件
  const at = ballStateAt(ball, node.time);
  closeTo(at.height, maxHeight, 1e-9, '节点高度恰为上限');
  const gap = Math.hypot(at.position.x - (node.position.x + 1), at.position.y - node.position.y);
  assert.ok(gap <= 1 + 1e-9, '节点时刻水平距离在上限内');
});

test('高度边界：从合法边界时刻重新开始搜索，结果一致', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const node = ball.flight!.samples[48];
  const maxHeight = node.position.z;
  const fielder = createFielderBody({
    id: 'f',
    startPosition: vec2(node.position.x + 1, node.position.y),
    target: vec2(node.position.x + 1, node.position.y),
    speed: 5,
  });

  const restarted = firstCatchOpportunity(
    createAdvanceState({
      ball,
      fielders: [fielder],
      time: node.time,
      catchConfig: { radius: 1, maxHeight },
    }),
  );
  assert.ok(restarted);
  closeTo(restarted.time, node.time, 1e-9);
});

test('高度边界：情景整体平移到较晚开始时间，机会时刻同步平移', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 10,
    launch: { speed: 1, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });

  const opportunity = firstCatchOpportunity(
    createAdvanceState({ ball, fielders: [fielder], time: 10 }),
  );
  assert.ok(opportunity);
  closeTo(opportunity.time, 10, 1e-9, '球指令 startTime 与状态时刻都非零');
});

test('高度边界：高度略高于 H 且水平机会已结束，不误报', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 10, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground: GROUND,
  });
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 });
  const state = createAdvanceState({ ball, fielders: [fielder], catchConfig: { radius: 1, maxHeight: 3 } });

  const closest = ((): number => {
    // 水平最近点：y = 5 → t = 5 / (10 cos45°)
    return 5 / (10 * Math.SQRT1_2);
  })();
  assert.ok(ballStateAt(ball, closest).height > 3, '最近时高度略高于上限');

  assert.equal(firstCatchOpportunity(state), null, '水平与高度没有共同区间');
});
// ---------------------------------------------------------------- M2-B 第二部分：外野

function flyBall(speed: number, angleDeg: number, height: number, dragK: number, horizontalDeg = 0) {
  return createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: {
      speed,
      launchAngle: degToRad(angleDeg),
      horizontalAngle: degToRad(horizontalDeg),
      contactHeight: height,
      dragK,
    },
    ground: GROUND,
  });
}

function rollBall(start: Vec2, speed: number, decel = 2) {
  return createBallBody({
    id: 'ball',
    roll: buildGroundRoll({ start, direction: vec2(0, 1), initialSpeed: speed, decels: [decel] }),
    startTime: 0,
  });
}

function autoFielder(id: string, position: PositionId, at: Vec2, speed = 6) {
  return createFielderBody({
    id,
    position,
    startPosition: at,
    target: at,
    speed,
    targetKind: 'auto',
  });
}

test('外野分工：重叠区按时长选主接、稳定、用户指定优先', () => {
  const ball = flyBall(40, 30, 1, 0.006, -15);
  const landing = vec2(ball.flight!.landing!.position.x, ball.flight!.landing!.position.y);
  const cfFar = autoFielder('cf', 'CF', vec2(landing.x + 8, landing.y));
  const lfAtPoint = autoFielder('lf', 'LF', landing);

  const planned = planFielders(createAdvanceState({ ball, fielders: [lfAtPoint, cfFar] }));
  assert.equal(planned.fielders.find((f) => f.id === 'lf')!.assignment, 'primary', '更快到位者主接');
  assert.equal(planned.fielders.find((f) => f.id === 'cf')!.assignment, 'backup');

  const lfNear = lfAtPoint;
  const cf = autoFielder('cf', 'CF', landing);
  const replanned = planFielders(createAdvanceState({ ball, fielders: [lfNear, cf] }));
  assert.equal(replanned.fielders.find((f) => f.id === 'cf')!.assignment, 'primary', '更近者改为主接');

  const again = planFielders(createAdvanceState({ ball, fielders: [lfNear, cf] }));
  assert.deepEqual(
    replanned.fielders.map((f) => f.assignment),
    again.fielders.map((f) => f.assignment),
    '同输入重演一致',
  );

  const forced = planFielders(
    setPrimaryOverride(createAdvanceState({ ball, fielders: [lfNear, cf] }), 'cf'),
  );
  assert.equal(forced.fielders.find((f) => f.id === 'cf')!.assignment, 'primary', '用户指定优先');
});

test('外野追球：高飞球追落点、提前到达后等待', () => {
  const ball = flyBall(20, 60, 1, 0);
  const landing = vec2(ball.flight!.landing!.position.x, ball.flight!.landing!.position.y);
  const lf = autoFielder('lf', 'LF', vec2(0, 10), 20);

  const planned = planFielders(createAdvanceState({ ball, fielders: [lf] }));
  const target = planned.fielders[0].target;
  assert.ok(Math.hypot(target.x - landing.x, target.y - landing.y) < 1e-6, '目标为预计落点');

  const arrived = advance(planned, 2).state;
  const waited = advance(arrived, 1).state;
  const at2 = fielderPositionAt(waited.fielders[0], 2);
  const at3 = fielderPositionAt(waited.fielders[0], 3);
  closeTo(Math.hypot(at2.x - landing.x, at2.y - landing.y), 0, 1e-6);
  closeTo(Math.hypot(at3.x - landing.x, at3.y - landing.y), 0, 1e-6, '到达后等待，不越过');
});

test('外野追球：途中满足接球条件时提前触发机会', () => {
  const ball = flyBall(10, 15, 1, 0);
  const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 });

  const next = advanceToNextEvent(createAdvanceState({ ball, fielders: [fielder] }));
  assert.equal(next.reason, 'catchChoice');
  assert.ok(next.time < ballTouchdownTime(ball), '早于触地');
});

test('外野地滚球：CF在补位途中先接触，不能等待RF主接或CF目标到位', () => {
  const ball = rollBall(vec2(0, 70), 8, 2);
  const cf = {...autoFielder('cf', 'CF', vec2(0, 75), 2),
    target: vec2(0, 100), assignment: 'backup' as const, reason: 'protect:fly'};
  const rf = {...autoFielder('rf', 'RF', vec2(15, 60), 5),
    target: vec2(0, 86), assignment: 'primary' as const};
  const state = createAdvanceState({ball, fielders: [cf, rf], catchConfig: {radius: 1, maxHeight: 1.8}});
  const next = advanceToNextEvent(state, {plan: false});
  assert.equal(next.reason, 'catchChoice');
  assert.deepEqual(next.state.pendingCatch!.candidates, ['cf']);
  // 8t-t² - (5+2t) = -1, hence t=3-sqrt(5).
  closeTo(next.time, 3 - Math.sqrt(5), 1e-7);
  assert.ok(next.time < fielderEndTime(cf));
  assert.equal(next.state.pendingCatch!.ballHasTouchedGround, true);
  const caught = submitCatch(next.state, 'cf', 'catch');
  assert.equal(caught.ballOwner, 'cf');
  assert.equal(caught.lastCatch!.type, 'ground');
});

test('自动守备到位只登记，继续到途中接球；手动到位仍暂停', () => {
  const ball = rollBall(vec2(0, 70), 8, 2);
  const cf = {...autoFielder('cf', 'CF', vec2(0, 75), 2), target: vec2(0, 100)};
  const lf = {...autoFielder('lf', 'LF', vec2(-30, 70), 5), target: vec2(-30, 71)};
  const state = createAdvanceState({ball, fielders: [cf, lf]});
  const next = advanceToNextEvent(state, {plan: false});
  assert.equal(next.reason, 'catchChoice');
  assert.ok(next.registered.some(e => e.kind === 'fielderArrived' && e.entityId === 'lf'));
  assert.deepEqual(next.state.pendingCatch!.candidates, ['cf']);
  const manual = advanceToNextEvent({...state, fielders: [cf, {...lf, targetKind: 'manual'}]}, {plan: false});
  assert.equal(manual.reason, 'fielderArrived');
  closeTo(manual.time, .2, 1e-9);
});

test('外野追球：滚地球可拦截与只能追停止点', () => {
  const ball = rollBall(vec2(0, 10), 5, 1);
  const near = autoFielder('lf', 'LF', vec2(0, 12), 5);
  const intercept = predictedHandlingPoint(createAdvanceState({ ball, fielders: [near] }));
  const stop = predictedHandlingPoint(
    createAdvanceState({ ball, fielders: [autoFielder('lf', 'LF', vec2(0, -50), 1)] }),
  );

  assert.ok(intercept && stop);
  assert.equal(intercept.kind, 'ground');
  assert.ok(intercept.point.y < stop.point.y, '可拦截点早于停止点');
  closeTo(stop.point.y, 22.5, 1e-6, '拦不到时追停止点');
});

test('外野：补位目标不瞬移、目标生成依据可解释', () => {
  const ball = flyBall(40, 30, 1, 0.006, 0);
  const landing = vec2(ball.flight!.landing!.position.x, ball.flight!.landing!.position.y);
  const lf = autoFielder('lf', 'LF', vec2(landing.x - 30, landing.y + 10));
  const primary = autoFielder('cf', 'CF', landing);
  const planned = planFielders(createAdvanceState({ ball, fielders: [lf, primary] }));
  const backup = planned.fielders.find((f) => f.id === 'lf')!;

  assert.equal(backup.assignment, 'backup');
  assert.equal(backup.reason, 'protect:fly');
  const gap = Math.hypot(backup.target.x - landing.x, backup.target.y - landing.y);
  assert.ok(gap >= 12 && gap <= 28, '保护点保持12–28m纵深，不贴近主接');

  // 手工改目标：同一时刻位置不变，之后按速度移动
  const before = fielderPositionAt(backup, 0);
  const issued = issueFielderTarget(planned, 'lf', vec2(landing.x, landing.y - 20));
  const after = fielderPositionAt(issued.fielders[0], 0);
  closeTo(after.x, before.x, 1e-12, '改目标不瞬移');
  closeTo(after.y, before.y, 1e-12);
  assert.equal(issued.fielders[0].targetKind, 'manual');
});

test('外野：内野漏接后外野从实际位置连续补位', () => {
  const ball = rollBall(vec2(0, 10), 10, 2);
  const second = createFielderBody({ id: 'second', position: '2B', startPosition: vec2(0, 12), target: vec2(0, 12), speed: 5 });
  const lf = autoFielder('lf', 'LF', vec2(-15, 25));
  const cf = autoFielder('cf', 'CF', vec2(5, 15));
  const state = createAdvanceState({ ball, fielders: [second, lf, cf] });

  const planned = planFielders(state);
  const lfPlanned = planned.fielders.find((f) => f.id === 'lf')!;
  closeTo(fielderPositionAt(lfPlanned, 0).x, -15, 1e-12, '规划不瞬移');
  assert.equal(lfPlanned.assignment, 'backup');
  assert.equal(lfPlanned.reason, 'protect:fly');
});

test('恢复：处理者 1 秒到位并持续在范围内，3 秒才持球', () => {
  const ball = rollBall(vec2(0, 20), 0);
  const lf = autoFielder('lf', 'LF', vec2(0, 20));
  let state = createAdvanceState({
    ball,
    fielders: [lf],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
  });

  state = resumeSimulation(state);
  const next = advanceToNextEvent(state);
  assert.equal(next.reason, 'recoveryComplete');
  closeTo(next.time, 3, 1e-6, '最低延迟 3 s');
  assert.equal(next.state.ballOwner, 'lf');
  assert.equal(next.state.recovery, null);
});

test('恢复：处理者 4 秒到位，第 3 秒不能持球', () => {
  const ball = rollBall(vec2(0, 20), 0);
  const lf = autoFielder('lf', 'LF', vec2(0, 15), 1);
  let state = createAdvanceState({
    ball,
    fielders: [lf],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
  });

  state = resumeSimulation(state);
  const next = advanceToNextEvent(state);
  assert.equal(next.reason, 'recoveryComplete');
  closeTo(next.time, 4, 1e-3, '到位后（> 3 s）才持球');
});

test('恢复：曾进入范围但随后离开，第 3 秒不能远距离持球', () => {
  const ball = rollBall(vec2(0, 0), 15, 1);
  const lf = autoFielder('lf', 'LF', vec2(0, 10), 5);
  let state = createAdvanceState({
    ball,
    fielders: [lf],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
  });

  state = resumeSimulation(state);
  const atThree = advance(state, 3).state;
  assert.equal(atThree.ballOwner, null, '3 s 时不得持球');
  const ballAt3 = ballStateAt(ball, 3).position;
  const handlerAt3 = fielderPositionAt(atThree.fielders[0], 3);
  assert.ok(
    Math.hypot(ballAt3.x - handlerAt3.x, ballAt3.y - handlerAt3.y) > 1,
    '3 s 时处理者不在范围内',
  );

  let current = atThree;
  let hold = advanceToNextEvent(current);
  for (let guard = 0; guard < 4 && hold.reason !== 'recoveryComplete'; guard += 1) {
    current = resumeSimulation(hold.state);
    hold = advanceToNextEvent(current);
  }
  assert.equal(hold.reason, 'recoveryComplete');
  assert.ok(hold.time > 15, '球停止后追到才持球');
});

test('恢复：跑者同步运动、暂停与换人不破坏计时', () => {
  const ball = rollBall(vec2(0, 20), 0);
  const lf = autoFielder('lf', 'LF', vec2(0, 20));
  const other = autoFielder('cf', 'CF', vec2(10, 20));
  const runner = createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6 });
  let state = createAdvanceState({
    ball,
    fielders: [lf, other],
    runners: [runner],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
  });

  state = resumeSimulation(state);
  state = advance(state, 1).state;
  closeTo(runnerPositionAt(state.runners[0], state.time).x, 6, 1e-9, '恢复期间跑者继续');

  state = setRecoveryHandler(state, 'cf');
  assert.equal(state.recovery!.startedAt, 0, '换人不重置已累计延迟');

  let next = advanceToNextEvent(state);
  for (let guard = 0; guard < 4 && next.reason !== 'recoveryComplete'; guard += 1) {
    next = advanceToNextEvent(resumeSimulation(next.state));
  }
  assert.equal(next.reason, 'recoveryComplete');
  closeTo(next.time, 3, 1e-6, '换人后仍在 3 s 结算');
});

test('恢复：新球清除旧状态，边界仍优先', () => {
  const ball = rollBall(vec2(0, 20), 0);
  const lf = autoFielder('lf', 'LF', vec2(0, 20));
  const state = createAdvanceState({
    ball,
    fielders: [lf],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
  });

  const newBall = rollBall(vec2(0, 0), 10);
  const cleared = issueBallCommand(state, { id: 'ball', roll: newBall.roll, startTime: 0 });
  assert.equal(cleared.recovery, null, '新球不继承恢复状态');

  const boundaryBall = rollBall(vec2(0, 100), 40, 1.5);
  const boundaryState = resumeSimulation(
    createAdvanceState({
      ball: boundaryBall,
      fielders: [autoFielder('lf', 'LF', vec2(0, 60), 1)],
      recovery: { ballCommandId: boundaryBall.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
    }),
  );
  const next = advanceToNextEvent(boundaryState);
  assert.equal(next.reason, 'boundary', '边界中断恢复');
});

test('外野：自动规划不写指令日志、不重复更新', () => {
  const ball = flyBall(30, 40, 1, 0);
  const lf = autoFielder('lf', 'LF', vec2(-20, 20));
  const state = createAdvanceState({ ball, fielders: [lf] });

  const planned = planFielders(state);
  assert.equal(planned.commandLog.length, state.commandLog.length, '自动规划不进日志');
  assert.ok(planned.planUpdates >= 1);

  const again = planFielders(planned);
  assert.equal(again.planUpdates, planned.planUpdates, '目标未变时不重复更新');
});

// ---------------------------------------------------------------- M2-B 第二部分修正

test('恢复处理者优先于旧主接指定：球在 (0,60)，LF 旧主接，CF 处理者', () => {
  const ball = rollBall(vec2(0, 60), 0);
  const lf = autoFielder('lf', 'LF', vec2(0, 60));
  const cf = autoFielder('cf', 'CF', vec2(10, 60));

  let state = createAdvanceState({
    ball,
    fielders: [lf, cf],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'cf', minDelay: 3, startedAt: 0 },
  });
  state = setPrimaryOverride(resumeSimulation(state), 'lf');

  let next = advanceToNextEvent(state);
  for (let guard = 0; guard < 4 && next.reason !== 'recoveryComplete'; guard += 1) {
    next = advanceToNextEvent(resumeSimulation(next.state));
  }
  assert.equal(next.reason, 'recoveryComplete', '不能派去补位后返回 noAction');
  assert.equal(next.state.ballOwner, 'cf', '由恢复处理者 CF 持球');
  closeTo(next.time, 3, 1e-6, '满足 3 s 延迟');
  const cfPos = fielderPositionAt(next.state.fielders.find((f) => f.id === 'cf')!, next.time);
  closeTo(cfPos.x, 0, 1e-6);
  closeTo(cfPos.y, 60, 1e-6);
});

test('恢复处理者为手工目标时只标注不可自动执行，不强制持球', () => {
  const ball = rollBall(vec2(0, 60), 0);
  const lf = createFielderBody({
    id: 'lf',
    position: 'LF',
    startPosition: vec2(0, 60),
    target: vec2(0, 60),
    speed: 6,
    targetKind: 'manual',
  });
  const state = createAdvanceState({
    ball,
    fielders: [lf],
    paused: true,
    reportedEvents: [`${ball.commandId}:ballStopped`],
    recovery: { ballCommandId: ball.commandId, handlerId: 'lf', minDelay: 3, startedAt: 0 },
  });

  const planned = planFielders(resumeSimulation(state));
  const handler = planned.fielders.find((f) => f.id === 'lf')!;
  assert.equal(handler.assignment, 'none');
  assert.equal(handler.reason, 'recovery:manual-target', '明确标注不可自动执行');
  closeTo(handler.target.x, 0, 1e-12, '不覆盖手工目标');
  closeTo(handler.target.y, 60, 1e-12);
});

test('外野保护点不依赖垒间距，且仍在界内', () => {
  const makeState = (baseDistance: number) => {
    const ball = rollBall(vec2(0, 60), 0);
    const primary = autoFielder('cf', 'CF', vec2(0, 60));
    const lf = autoFielder('lf', 'LF', vec2(-20, 60));
    return createAdvanceState({
      ball,
      fielders: [primary, lf],
      field: { baseDistance, infieldRadius: 60, outfieldRadius: 120 },
    });
  };
  const smallLf = planFielders(makeState(20)).fielders.find((f) => f.id === 'lf')!;
  const largeLf = planFielders(makeState(30)).fielders.find((f) => f.id === 'lf')!;
  assert.equal(smallLf.reason, 'protect:fly');
  assert.equal(largeLf.reason, 'protect:fly');
  closeTo(smallLf.target.x, largeLf.target.x, 1e-9);
  closeTo(smallLf.target.y, largeLf.target.y, 1e-9);
  assert.ok(Math.hypot(smallLf.target.x, smallLf.target.y) <= 120);
});

test('移动版本：到达旧目标消费后，改目标再到达能报告新事件', () => {
  const ball = rollBall(vec2(0, 0), 8, 0.5);
  const cf = autoFielder('cf', 'CF', vec2(0, 50), 5);
  const lf = autoFielder('lf', 'LF', vec2(-40, 60), 10);

  let state = planFielders(createAdvanceState({ ball, fielders: [cf, lf] }));
  const first = state.fielders.find((f) => f.id === 'lf')!;
  const firstId = `lf#0:m${first.movementRevision}:fielderArrived`;
  const leg1 = advance(state, fielderEndTime(first));
  assert.ok(leg1.events.some((e) => e.id === firstId), '旧阶段到位一次');
  assert.equal(leg1.events.filter((e) => e.kind === 'fielderArrived' && e.entityId === 'lf').length, 1);

  state = planFielders(leg1.state);
  const second = state.fielders.find((f) => f.id === 'lf')!;
  assert.ok(second.movementRevision > first.movementRevision, '目标改变产生新版本');
  const secondId = `lf#0:m${second.movementRevision}:fielderArrived`;
  assert.notEqual(secondId, firstId);

  const leg2 = advance(state, fielderEndTime(second) + 1);
  assert.ok(leg2.events.some((e) => e.id === secondId), '新阶段到位报告');
  assert.ok(!leg2.events.some((e) => e.id === firstId), '旧阶段不重复报告');
});

test('移动版本：未到旧目标就改目标，旧到位事件不再出现', () => {
  const f = createFielderBody({
    id: 'lf',
    position: 'LF',
    startPosition: vec2(0, 0),
    target: vec2(0, 30),
    speed: 5,
    targetKind: 'auto',
    movementRevision: 1,
  });
  const changed = {
    ...f,
    startPosition: vec2(0, 10),
    startTime: 2,
    target: vec2(0, 40),
    movementRevision: 2,
  };
  const state = createAdvanceState({ fielders: [changed], time: 2 });

  const result = advance(state, 20);
  assert.ok(!result.events.some((e) => e.id === 'lf#0:m1:fielderArrived'), '旧阶段不报告');
  assert.ok(result.events.some((e) => e.id === 'lf#0:m2:fielderArrived'), '新阶段报告');
});

test('移动版本：目标未变与仅改角色都不增加版本', () => {
  const ball = flyBall(40, 30, 1, 0.006, 0);
  const lf = autoFielder('lf', 'LF', vec2(-20, 20));
  const cf = autoFielder('cf', 'CF', vec2(0, 20));
  const planned = planFielders(createAdvanceState({ ball, fielders: [lf, cf] }));
  const revision = planned.fielders.find((f) => f.id === 'lf')!.movementRevision;

  const again = planFielders(planned);
  assert.equal(again.fielders.find((f) => f.id === 'lf')!.movementRevision, revision, '目标未变不加版本');

  // 仅角色说明变化：同一目标、不同 assignment
  const roleOnly = {
    ...planned,
    fielders: planned.fielders.map((f) =>
      f.id === 'lf' ? { ...f, assignment: 'none' as const, reason: 'role-only' } : f,
    ),
  };
  const replanned = planFielders(roleOnly);
  assert.equal(
    replanned.fielders.find((f) => f.id === 'lf')!.movementRevision,
    revision,
    '仅改角色不加版本',
  );
});

test('移动版本：两个推进入口使用相同事件身份', () => {
  const f = createFielderBody({
    id: 'lf',
    position: 'LF',
    startPosition: vec2(0, 0),
    target: vec2(0, 10),
    speed: 5,
    targetKind: 'auto',
    movementRevision: 3,
  });
  const state = createAdvanceState({ fielders: [f] });

  const viaAdvance = advance(state, 10).events.find((e) => e.kind === 'fielderArrived')!;
  const viaNext = advanceToNextEvent(state);
  assert.equal(viaNext.reason, 'noAction');
  assert.equal(viaNext.registered[0].id, viaAdvance.id, '自动到位只登记，同一移动阶段同一 id');
  assert.equal(viaAdvance.id, 'lf#0:m3:fielderArrived');
});

test('移动版本：暂停与继续不增加版本', () => {
  const ball = flyBall(40, 30, 1, 0.006, 0);
  const lf = autoFielder('lf', 'LF', vec2(-20, 20));
  const planned = planFielders(createAdvanceState({ ball, fielders: [lf] }));
  const revision = planned.fielders[0].movementRevision;

  const paused = { ...planned, paused: true };
  const resumed = resumeSimulation(paused);
  assert.equal(resumed.fielders[0].movementRevision, revision);
  assert.equal(planFielders(resumed).fielders[0].movementRevision, revision);
});

test('移动版本：相同输入重演得到相同版本与事件序列', () => {
  const run = () => {
    const ball = rollBall(vec2(0, 0), 8, 0.5);
    const cf = autoFielder('cf', 'CF', vec2(0, 50), 5);
    const lf = autoFielder('lf', 'LF', vec2(-40, 60), 10);
    let state = planFielders(createAdvanceState({ ball, fielders: [cf, lf] }));
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const step = advance(state, 5);
      ids.push(...step.events.map((e) => e.id));
      state = planFielders(step.state);
    }
    return {
      ids,
      revisions: state.fielders.map((f) => f.movementRevision),
      log: state.commandLog.length,
    };
  };
  assert.deepEqual(run(), run());
});
// ---------------------------------------------------------------- 规划分段一致性（最小闭环）

function catchSnapshot(pause: ReturnType<typeof advanceTo>['pause']) {
  if (!pause) return null;
  const state = pause.state;
  const cf = state.fielders.find((f) => f.id === 'cf')!;
  const ball = state.ball!;
  return {
    time: Number(pause.time.toFixed(9)),
    reason: pause.reason,
    candidates: [...(state.pendingCatch?.candidates ?? [])].sort(),
    ball: {
      x: Number(ballStateAt(ball, pause.time).position.x.toFixed(6)),
      y: Number(ballStateAt(ball, pause.time).position.y.toFixed(6)),
    },
    fielder: {
      x: Number(fielderPositionAt(cf, pause.time).x.toFixed(6)),
      y: Number(fielderPositionAt(cf, pause.time).y.toFixed(6)),
    },
    target: { x: Number(cf.target.x.toFixed(6)), y: Number(cf.target.y.toFixed(6)) },
    revision: cf.movementRevision,
    epoch: state.planEpoch,
    ids: pause.pauseEvents.map((e) => e.id).sort(),
  };
}

function groundCase() {
  const ball = rollBall(vec2(0, 20), 6, 0.5);
  const cf = autoFielder('cf', 'CF', vec2(0, 60), 5);
  const lf = autoFielder('lf', 'LF', vec2(-30, 50), 6);
  return createAdvanceState({ ball, fielders: [cf, lf] });
}

function driveUntilPause(
  nextTarget: (time: number, step: number) => number,
  until = 5,
): ReturnType<typeof advanceTo>['pause'] {
  let state = groundCase();
  for (let step = 0; step < 400; step += 1) {
    if (state.paused) state = resumeSimulation(state);
    const target = Math.min(nextTarget(state.time, step), until);
    const result = advanceTo(state, target);
    if (result.pause && result.pause.reason !== 'paused') return result.pause;
    state = result.state;
    if (state.time >= until - 1e-9) return null;
  }
  throw new Error('未在保护步数内完成');
}

test('分段一致性：连续/0.1s/不规则/非网格暂停四种推进结果一致', () => {
  const continuous = catchSnapshot(driveUntilPause(() => 5));
  const fixed = catchSnapshot(driveUntilPause((time) => time + 0.1));
  const irregularSteps = [0.07, 0.13, 0.4, 0.05, 0.6, 0.2, 0.9];
  const irregular = catchSnapshot(
    driveUntilPause((time, step) => time + irregularSteps[step % irregularSteps.length]),
  );
  const pausedAt = catchSnapshot(
    driveUntilPause((time) => {
      if (Math.abs(time - 1.1) < 1e-9) return 2.2; // 在非网格时刻停一次再继续
      return time + 0.35;
    }),
  );

  assert.ok(continuous && fixed && irregular && pausedAt, '四种方式都应在接球机会处暂停');
  assert.deepEqual(fixed, continuous, '0.1 s 分段与连续推进一致');
  assert.deepEqual(irregular, continuous, '不规则分段一致');
  assert.deepEqual(pausedAt, continuous, '非网格暂停不改变结果');
  assert.equal(continuous!.reason, 'catchChoice');
  assert.ok(continuous!.time > 0);
});

test('分段一致性：接球机会早于下一规划时刻时先停在机会', () => {
  const ball = rollBall(vec2(0, 0), 20, 1);
  const cf = autoFielder('cf', 'CF', vec2(0, 3), 5);
  const state = createAdvanceState({ ball, fielders: [cf] });

  const result = advanceTo(state, 2);
  assert.ok(result.pause);
  assert.equal(result.pause.reason, 'catchChoice');
  assert.ok(result.pause.time < PLANNING_INTERVAL, '早于首个规划网格');
  assert.equal(result.state.planEpoch, 0, '未提前执行规划');
});

test('分段一致性：事件与规划同刻，继续后不重复处理', () => {
  const f = createFielderBody({
    id: 'lf',
    position: 'LF',
    startPosition: vec2(0, 0),
    target: vec2(0, 5),
    speed: 20,
    targetKind: 'manual',
  });
  const state = createAdvanceState({ fielders: [f] });

  const first = advanceTo(state, 2);
  assert.ok(first.pause);
  assert.equal(first.pause.reason, 'fielderArrived');
  closeTo(first.pause.time, PLANNING_INTERVAL, 1e-9, '事件与网格同刻');

  const resumed = advanceTo(resumeSimulation(first.state), 2);
  assert.ok(resumed.state.planEpoch >= 1, '继续后补做该网格规划');
  assert.ok(
    !(resumed.pause && resumed.pause.reason === 'fielderArrived'),
    '不重复处理同刻事件',
  );
});
// ---------------------------------------------------------------- 网格初始化与真实暂停

function driveToCatchFrom(start: ReturnType<typeof groundCase>) {
  let state = start;
  for (let step = 0; step < 200; step += 1) {
    if (state.paused) state = resumeSimulation(state);
    const result = advanceTo(state, 5);
    if (result.pause && result.pause.reason !== 'paused') return result.pause;
    state = result.state;
    if (state.time >= 5 - 1e-9) return null;
  }
  return null;
}

test('网格初始化：1 s 与 1.1 s 起始状态不倒退时间', () => {
  for (const time of [1, 1.1]) {
    const ball = rollBall(vec2(0, 20), 0);
    const cf = autoFielder('cf', 'CF', vec2(0, 20));
    const state = createAdvanceState({ ball, fielders: [cf], time });
    assert.equal(state.planEpoch, Math.floor(time / PLANNING_INTERVAL), '默认网格与当前时刻一致');
    const result = advanceTo(state, time + 1);
    assert.ok(result.state.time >= time - 1e-9, '返回时间不早于输入时间');
    if (result.pause && result.pause.reason !== 'paused') {
      assert.ok(result.pause.time >= time - 1e-9, '暂停时刻不早于输入时间');
    }
    const opportunity = result.pause?.state.pendingCatch;
    if (opportunity) {
      assert.ok(opportunity.time >= time - 1e-9, '接球机会不得回放到过去');
    }
  }
});

test('网格初始化：非零时刻提交新球后网格定锚正确', () => {
  const state = createAdvanceState({
    fielders: [autoFielder('cf', 'CF', vec2(0, 10))],
    time: 1,
  });
  const source = rollBall(vec2(0, 20), 5);
  const issued = issueBallCommand(state, { id: 'ball', roll: source.roll, startTime: 1 });
  assert.equal(issued.planEpoch, 4, '新球按当前时刻定锚');

  const result = advanceTo(issued, 2);
  assert.equal(result.pause, null);
  closeTo(result.state.time, 2, 1e-9);
  assert.equal(result.state.planEpoch, 7, '执行 1.25/1.5/1.75 三个网格');
});

test('网格初始化：事件与网格同刻暂停后该网格只执行一次', () => {
  const f = createFielderBody({
    id: 'lf',
    position: 'LF',
    startPosition: vec2(0, 0),
    target: vec2(0, 5),
    speed: 20,
    targetKind: 'manual',
  });
  const first = advanceTo(createAdvanceState({ fielders: [f] }), 2);
  assert.ok(first.pause);
  assert.equal(first.pause.reason, 'fielderArrived');
  assert.equal(first.state.planPending, true, '标记同刻网格待执行');

  const resumed = advanceTo(resumeSimulation(first.state), 0.5);
  assert.equal(resumed.state.planEpoch, 1, '该网格只补做一次');
  assert.equal(resumed.state.planPending, true, '0.5 s 网格尚未执行（截止恰在网格上）');
  assert.ok(!(resumed.pause && resumed.pause.reason === 'fielderArrived'), '事件不重复');
});

test('网格初始化：非法或过期网格状态被拒绝', () => {
  assert.throws(() => createAdvanceState({ time: 1, planEpoch: 0 }), /落后/);
  assert.throws(() => createAdvanceState({ time: 1, planEpoch: 8 }), /超前/);
  assert.throws(() => createAdvanceState({ time: 1, planEpoch: 4.5 }), /安全整数/);
  assert.throws(() => createAdvanceState({ time: 0, planEpoch: -1 }), /安全整数/);
  assert.throws(
    () => createAdvanceState({ time: 1, planEpoch: 4, planPending: true }),
    /planPending/,
  );
});

test('推进不允许倒退：每次返回时间都在 [输入时间, 截止] 内', () => {
  const steps = [0.07, 0.3, 1.1, 0.4, 2.05, 0.13, 3.9, 0.1];
  let state = groundCase();
  let previous = state.time;
  for (let step = 0; step < 40; step += 1) {
    const until = Math.min(previous + steps[step % steps.length], 5);
    const result = advanceTo(state, until);
    assert.ok(result.state.time >= state.time - 1e-9, '不早于输入时间');
    assert.ok(result.state.time <= until + 1e-9, '不超过截止');
    if (result.pause && result.pause.reason !== 'paused') {
      assert.ok(result.pause.time <= until + 1e-9, '暂停不超过截止');
      return;
    }
    state = result.state;
    previous = state.time;
    if (state.time >= 5 - 1e-9) return;
  }
  throw new Error('推进未在保护步数内到达接球机会');
});

test('分段推进：1.1 s / 3.9 s / 4.01 s 分段调用结果一致（非真实暂停）', () => {
  const continuous = catchSnapshot(driveUntilPause(() => 5));

  for (const pauseAt of [1.1, 3.9, 4.01]) {
    let state = groundCase();
    const leg = advanceTo(state, pauseAt);
    if (leg.pause && leg.pause.reason !== 'paused') {
      throw new Error(`暂停点 ${pauseAt} 之前不应有比赛事件`);
    }
    state = leg.state;

    const frozen = { ...state, paused: true };
    const during = advanceTo(frozen, 5);
    assert.equal(during.pause?.reason, 'paused');
    assert.equal(during.state.time, state.time, '暂停不改时间');
    assert.equal(during.state.planEpoch, state.planEpoch, '暂停不改网格序号');
    assert.deepEqual(during.state.reportedEvents, state.reportedEvents, '暂停不消费事件');

    const resumed = resumeSimulation(during.state);
    const pausedRun = catchSnapshot(driveToCatchFrom(resumed));
    assert.deepEqual(pausedRun, continuous, `在 ${pauseAt} s 暂停后结果与连续推进一致`);
  }
});
// ---------------------------------------------------------------- 网格状态衔接（新球 / 重建 / 4.0 s 暂停）

function rebuildState(state: AdvanceState): AdvanceState {
  return createAdvanceState({
    time: state.time,
    ball: state.ball,
    runners: state.runners,
    fielders: state.fielders,
    field: state.field,
    reportedEvents: state.reportedEvents,
    commandLog: state.commandLog,
    commandSeq: state.commandSeq,
    catchConfig: state.catchConfig,
    ballOwner: state.ballOwner,
    excludedCatch: state.excludedCatch,
    pendingCatch: state.pendingCatch,
    pauseReason: state.pauseReason,
    lastCatch: state.lastCatch,
    primaryOverride: state.primaryOverride,
    recovery: state.recovery,
    planUpdates: state.planUpdates,
    planEpoch: state.planEpoch,
    planPending: state.planPending,
  });
}

function heldFielder() {
  return createFielderBody({
    id: 'lf',
    position: 'LF',
    startPosition: vec2(0, 0),
    target: vec2(0, 5),
    speed: 20,
    targetKind: 'manual',
  });
}

test('网格衔接：同刻事件暂停时提交新球，清除待执行网格且不倒退', () => {
  const first = advanceTo(createAdvanceState({ fielders: [heldFielder()] }), 2);
  assert.equal(first.pause?.reason, 'fielderArrived');
  assert.equal(first.state.planPending, true);

  const source = rollBall(vec2(0, 10), 0);
  const withBall = issueBallCommand(first.state, { id: 'ball', roll: source.roll, startTime: 0.25 });
  assert.equal(withBall.planPending, false, '旧球的待执行网格作废');
  assert.equal(withBall.planEpoch, epochAt(0.25), '按当前时刻重新定锚');

  const resumed = advanceTo(resumeSimulation(withBall), 1);
  assert.ok(resumed.state.time >= 0.25 - 1e-9, '不倒退');
  assert.ok(resumed.state.planEpoch >= epochAt(0.25), '不补做旧球规划');
});

test('网格衔接：截止恰在网格上时保留待执行状态并可重建', () => {
  const stopped = advanceTo(groundCase(), 1).state;
  assert.equal(stopped.time, 1);
  assert.equal(stopped.planEpoch, 3, '不提高序号跳过规划');
  assert.equal(stopped.planPending, true, '保留尚未执行的信息');

  const rebuilt = rebuildState(stopped);
  assert.equal(rebuilt.planPending, true);
  assert.deepEqual(catchSnapshot(driveToCatchFrom(rebuilt)), catchSnapshot(driveToCatchFrom(stopped)));
});

test('网格衔接：同刻事件暂停后重建，待执行网格只执行一次', () => {
  const first = advanceTo(createAdvanceState({ fielders: [heldFielder()] }), 2);
  assert.equal(first.state.planPending, true);

  const rebuilt = rebuildState(first.state);
  const resumed = advanceTo(resumeSimulation(rebuilt), 0.5);
  assert.equal(resumed.state.planEpoch, 1);
  assert.equal(resumed.state.planPending, true, '0.5 s 网格尚未执行');
  assert.ok(!(resumed.pause && resumed.pause.reason === 'fielderArrived'), '事件不重复');
});

test('真实暂停（4.0 s 网格）：暂停状态不变，恢复后与连续推进一致', () => {
  const continuous = catchSnapshot(driveUntilPause(() => 5));

  const leg = advanceTo(groundCase(), 4);
  assert.equal(leg.pause, null, '4.0 s 处没有比赛事件');
  assert.equal(leg.state.planPending, true, '4.0 s 网格待执行');

  const frozen = { ...leg.state, paused: true };
  const snapshot = (s: AdvanceState) => ({
    time: s.time,
    epoch: s.planEpoch,
    pending: s.planPending,
    targets: s.fielders.map((f) => `${f.id}:${f.target.x.toFixed(6)},${f.target.y.toFixed(6)}:${f.movementRevision}`),
    reported: [...s.reportedEvents],
  });
  const before = snapshot(frozen);

  const during = advanceTo(frozen, 5);
  assert.equal(during.pause?.reason, 'paused');
  assert.deepEqual(snapshot(during.state), before, '暂停期间状态不变');

  const resumed = driveToCatchFrom(resumeSimulation(during.state));
  assert.deepEqual(catchSnapshot(resumed), continuous, '恢复后与连续推进一致');
});
// ---------------------------------------------------------------- M2-B 完整流程（产品入口 + 决策接口）

interface FlowEntry {
  time: number;
  reason: string;
  candidates: string[];
  pick: string | null;
  result: string | null;
}

interface FlowRun {
  state: AdvanceState;
  log: FlowEntry[];
  pausedAt: number | null;
}

const round6 = (value: number) => Number(value.toFixed(6));

function infieldFlow() {
  const ball = rollBall(vec2(0, 20), 8, 0.5);
  const ss = createFielderBody({
    id: 'ss',
    position: 'SS',
    startPosition: vec2(0, 34),
    target: vec2(0, 34),
    speed: 6,
  });
  const lf = autoFielder('lf', 'LF', vec2(-20, 50), 6);
  const cf = autoFielder('cf', 'CF', vec2(0, 60), 6);
  const rf = autoFielder('rf', 'RF', vec2(20, 50), 6);
  const runner = createRunnerBody({
    id: 'batter',
    path: linePath(vec2(0, 0), vec2(27.4, 0)),
    speed: 7,
  });
  return createAdvanceState({ ball, fielders: [ss, lf, cf, rf], runners: [runner] });
}

/** 内野漏接→外野接住；三种推进方式共用，接住即返回（不再推进到位事件）。 */
function runInfield(mode: 'continuous' | 'stepped' | 'paused'): FlowRun {
  let state = infieldFlow();
  const log: FlowEntry[] = [];
  let pausedAt: number | null = null;

  for (let guard = 0; guard < 800; guard += 1) {
    if (state.paused) state = resumeSimulation(state);

    if (mode === 'paused' && pausedAt === null && state.time >= 2.5 - 1e-9) {
      const frozen = { ...state, paused: true };
      const check = advanceTo(frozen, 3);
      assert.equal(check.pause?.reason, 'paused', '暂停确实执行');
      assert.equal(check.state.time, 2.5, '准确停在 2.5 s');
      assert.equal(check.state.ballOwner, null, '2.5 s 尚未持球');
      assert.deepEqual(check.state, frozen, '暂停期间完整状态不变');
      pausedAt = 2.5;
      state = resumeSimulation(check.state);
    }

    const target =
      mode === 'stepped'
        ? state.time + 0.3
        : mode === 'paused' && pausedAt === null
          ? Math.min(state.time + 1, 2.5)
          : 25;
    const result = advanceTo(state, Math.min(target, 25));

    if (result.pause && result.pause.reason !== 'paused') {
      const pause = result.pause;
      const pending = pause.state.pendingCatch;
      if (pause.reason === 'catchChoice' && pending) {
        const first = log.every((entry) => entry.reason !== 'catchChoice');
        const pick = first ? 'ss' : pending.candidates[0];
        const decision = first ? 'drop' : 'catch';
        log.push({
          time: round6(pause.time),
          reason: 'catchChoice',
          candidates: [...pending.candidates].sort(),
          pick,
          result: decision,
        });
        const decided = decideCatch(pause.state, {
          opportunityId: pending.id,
          fielderId: pick,
          result: decision,
        });
        if (decision === 'catch') return { state: decided, log, pausedAt };
        state = decided;
        continue;
      }
      log.push({ time: round6(pause.time), reason: pause.reason, candidates: [], pick: null, result: null });
      state = pause.state;
      if (state.ballOwner) return { state, log, pausedAt };
      continue;
    }

    state = result.state;
    if (state.time >= 25 - 1e-9) return { state, log, pausedAt };
  }
  throw new Error('流程未在保护步数内结束');
}

test('完整流程：内野漏接 → 外野补位 → 再次接球（接住即结束）', () => {
  const { state, log } = runInfield('continuous');
  const catches = log.filter((entry) => entry.reason === 'catchChoice');

  assert.equal(catches.length, 2);
  assert.ok(catches[0].candidates.includes('ss'));
  assert.equal(catches[0].result, 'drop');
  assert.ok(!catches[1].candidates.includes('ss'), '漏接者被排除');
  assert.equal(catches[1].result, 'catch');
  assert.equal(state.ballOwner, catches[1].pick);
  closeTo(state.time, catches[1].time, 1e-6, '停在接球时刻，不额外推进');
});

test('完整流程：2.5 s 真实暂停状态不变，继续后与连续推进一致', () => {
  const continuous = runInfield('continuous');
  const paused = runInfield('paused');
  assert.equal(paused.pausedAt, 2.5, '暂停时刻被真实执行');

  const snapshot = (run: FlowRun) => ({
    log: run.log,
    owner: run.state.ballOwner,
    time: round6(run.state.time),
    ball: {
      x: round6(ballStateAt(run.state.ball!, run.state.time).position.x),
      y: round6(ballStateAt(run.state.ball!, run.state.time).position.y),
    },
    fielders: run.state.fielders.map((f) => ({
      id: f.id,
      x: round6(fielderPositionAt(f, run.state.time).x),
      y: round6(fielderPositionAt(f, run.state.time).y),
      rev: f.movementRevision,
    })),
    runner: round6(runnerPositionAt(run.state.runners[0], run.state.time).x),
    reported: [...run.state.reportedEvents].sort(),
  });

  assert.deepEqual(snapshot(paused), snapshot(continuous), '暂停后结果一致');

  const stepped = runInfield('stepped');
  assert.deepEqual(snapshot(stepped), snapshot(continuous), '0.3 s 分段一致');
});

test('完整流程：决策前后按 ID 位置连续，自动重规划也不瞬移', () => {
  const first = advanceTo(infieldFlow(), 3);
  assert.equal(first.pause?.reason, 'catchChoice');
  const pending = first.pause!.state.pendingCatch!;

  const before = new Map(
    first.pause!.state.fielders.map((f) => [f.id, fielderPositionAt(f, first.pause!.time)]),
  );
  const dropped = decideCatch(first.pause!.state, {
    opportunityId: pending.id,
    fielderId: 'ss',
    result: 'drop',
  });
  for (const fielder of dropped.fielders) {
    const prior = before.get(fielder.id)!;
    const now = fielderPositionAt(fielder, dropped.time);
    closeTo(now.x, prior.x, 1e-12, `${fielder.id} 决策后 x 连续`);
    closeTo(now.y, prior.y, 1e-12, `${fielder.id} 决策后 y 连续`);
  }
  assert.ok(dropped.excludedCatch.includes('ss'));
  assert.equal(dropped.recovery, null, '内野漏接不进入外野恢复');

  // 自动重规划：1.75 s 网格
  const atGrid = advanceTo(resumeSimulation(dropped), 1.75).state;
  assert.equal(atGrid.planPending, true);
  const beforePlan = new Map(
    atGrid.fielders.map((f) => [f.id, fielderPositionAt(f, atGrid.time)]),
  );
  const afterPlan = advanceTo(resumeSimulation(atGrid), 1.76).state;
  assert.equal(afterPlan.planPending, false);
  for (const fielder of afterPlan.fielders) {
    const prior = beforePlan.get(fielder.id)!;
    const now = fielderPositionAt(fielder, atGrid.time);
    closeTo(now.x, prior.x, 1e-9, `${fielder.id} 重规划后 x 连续`);
    closeTo(now.y, prior.y, 1e-9, `${fielder.id} 重规划后 y 连续`);
  }
});

function movingRecoveryFlow() {
  const ball = rollBall(vec2(0, 20), 10, 0.8);
  const cf = autoFielder('cf', 'CF', vec2(0, 70), 5);
  const lf = autoFielder('lf', 'LF', vec2(-30, 60), 6);
  const runner = createRunnerBody({
    id: 'batter',
    path: linePath(vec2(0, 0), vec2(27.4, 0)),
    speed: 7,
  });
  return setPrimaryOverride(
    createAdvanceState({ ball, fielders: [cf, lf], runners: [runner] }),
    'lf',
  );
}

interface RecoveryRun {
  dropTime: number;
  pausedAt: number | null;
  completeTime: number;
  owner: string | null;
  state: AdvanceState;
  log: FlowEntry[];
}

function runMovingRecovery(mode: 'continuous' | 'stepped' | 'paused'): RecoveryRun {
  let state = movingRecoveryFlow();
  const log: FlowEntry[] = [];
  let drop: number | null = null;
  let pausedAt: number | null = null;

  for (let guard = 0; guard < 1200; guard += 1) {
    if (state.paused) state = resumeSimulation(state);

    if (mode === 'paused' && pausedAt === null && drop !== null && state.time >= drop + 0.2) {
      const frozen = { ...state, paused: true };
      const check = advanceTo(frozen, frozen.time + 0.5);
      assert.equal(check.pause?.reason, 'paused', '恢复中暂停确实执行');
      assert.ok(check.pause!, '返回暂停结果');
      assert.deepEqual(check.state, frozen, '恢复暂停期间完整状态不变');
      pausedAt = round6(check.state.time);
      state = resumeSimulation(check.state);
    }

    const target = mode === 'stepped' ? state.time + 0.3
      : mode === 'paused' && pausedAt === null && drop !== null ? drop + 0.2 : 80;
    const result = advanceTo(state, Math.min(target, 80));

    if (result.pause && result.pause.reason !== 'paused') {
      const pause = result.pause;
      const pending = pause.state.pendingCatch;
      if (pause.reason === 'catchChoice' && pending) {
        if (drop !== null) throw new Error('恢复期间不应出现普通接球选择');
        log.push({ time: round6(pause.time), reason: 'catchChoice', candidates: [...pending.candidates].sort(), pick: pending.candidates[0], result: 'drop' });
        const decided = decideCatch(pause.state, {
          opportunityId: pending.id,
          fielderId: pending.candidates[0],
          result: 'drop',
        });
        assert.ok(decided.recovery);
        drop = round6(decided.time);
        log.push({ time: drop, reason: 'recoveryStart', candidates: [], pick: decided.recovery.handlerId, result: null });
        state = decided;
        continue;
      }
      if (pause.reason === 'recoveryComplete') {
        return { dropTime: drop!, pausedAt, completeTime: round6(pause.time), owner: pause.state.ballOwner, state: pause.state, log };
      }
      log.push({ time: round6(pause.time), reason: pause.reason, candidates: [], pick: null, result: null });
      state = pause.state;
      continue;
    }

    state = result.state;
    if (state.time >= 80 - 1e-9) break;
  }
  throw new Error('恢复流程未在保护步数内完成');
}

test('完整流程：移动中的外野恢复（处理者优先、无接球选择、三种推进一致）', () => {
  const continuous = runMovingRecovery('continuous');
  assert.ok(continuous.completeTime > continuous.dropTime, '恢复需要真实追球时间，不是 0');
  assert.equal(continuous.owner, 'cf');

  const handler = continuous.state.fielders.find((f) => f.id === 'cf')!;
  const ball = ballStateAt(continuous.state.ball!, continuous.completeTime).position;
  const handlerPos = fielderPositionAt(handler, continuous.completeTime);
  assert.ok(
    Math.hypot(ball.x - handlerPos.x, ball.y - handlerPos.y) <= 1 + 1e-6,
    '完成时必须实际在接球范围内',
  );

  const recoverySnapshot = (run: RecoveryRun) => ({
    log: run.log,
    owner: run.owner,
    completeTime: run.completeTime,
    ball: {
      x: round6(ballStateAt(run.state.ball!, run.state.time).position.x),
      y: round6(ballStateAt(run.state.ball!, run.state.time).position.y),
    },
    fielders: run.state.fielders.map((f) => ({
      id: f.id,
      x: round6(fielderPositionAt(f, run.state.time).x),
      y: round6(fielderPositionAt(f, run.state.time).y),
      rev: f.movementRevision,
    })),
    runner: round6(runnerPositionAt(run.state.runners[0], run.state.time).x),
  });

  for (const mode of ['stepped', 'paused'] as const) {
    const run = runMovingRecovery(mode);
    assert.deepEqual(recoverySnapshot(run), recoverySnapshot(continuous), `${mode} 结果一致`);
    if (mode === 'paused') {
      assert.ok(run.pausedAt !== null, '恢复中确实暂停');
      assert.ok(run.dropTime < run.pausedAt!, '暂停发生在漏接之后');
      assert.ok(run.pausedAt! < run.completeTime, '暂停发生在恢复完成之前');
    }
  }
  assert.equal(recoverySnapshot(continuous).runner, 27.4, '跑者到达一垒后停在垒上');
});

// ---------------------------------------------------------------- M3-A1 传球纯计算

function throwBase(overrides: Partial<ThrowPlanInput> = {}) {
  return planThrow({
    throwerPosition: vec2(0, 0),
    receiverPosition: vec2(0, 20),
    receivePoint: vec2(0, 20),
    startTime: 0,
    throwerSpeed: 5,
    receiverSpeed: 5,
    throwSpeed: 20,
    hasReceived: false,
    ...overrides,
  });
}

test('传球计算：静止接应者，释放=准备+出手，飞行=D/V', () => {
  const plan = throwBase();
  closeTo(plan.throwerMoveTime, 0, 1e-12);
  closeTo(plan.receiverMoveTime, 0, 1e-12);
  closeTo(plan.prepTime, 0.3, 1e-12);
  closeTo(plan.releaseTime, 0.6, 1e-12);
  closeTo(plan.flightDuration, 1, 1e-12);
  closeTo(plan.arriveTime, 1.6, 1e-12);
});

test('传球计算：接应者较晚到位时释放被推迟', () => {
  const plan = throwBase({ receiverPosition: vec2(0, 0) });
  closeTo(plan.receiverMoveTime, 4, 1e-12);
  closeTo(plan.releaseTime, 4.3, 1e-12);
  closeTo(plan.arriveTime, 5.3, 1e-12);
});

test('传球计算：持球者需要先到位时收取 Tm 并从新出手点起算', () => {
  const plan = throwBase({ throwerMoveTarget: vec2(0, 6), throwerSpeed: 3 });
  closeTo(plan.throwerMoveTime, 2, 1e-12);
  closeTo(plan.releaseTime, 2.6, 1e-12);
  closeTo(plan.releasePosition.x, 0, 1e-12);
  closeTo(plan.releasePosition.y, 6, 1e-12);
  closeTo(plan.flightDuration, 0.7, 1e-12);
  closeTo(plan.arriveTime, 3.3, 1e-12);
});

test('传球计算：首传收取接稳换手时间', () => {
  const first = throwBase({ hasReceived: true });
  const later = throwBase({ hasReceived: false });
  closeTo(first.releaseTime - later.releaseTime, 0.2, 1e-12);
  closeTo(first.prepTime, 0.5, 1e-12);
  closeTo(first.arriveTime, 1.8, 1e-12);
});

test('传球飞行查询：释放前随持球者、飞行中插值、到达后停在接应点', () => {
  const plan = throwBase();
  const beforeRelease = throwFlightAt(plan, 0.599);
  assert.equal(beforeRelease.phase, 'ready');
  closeTo(beforeRelease.position.x, 0, 1e-12);
  closeTo(beforeRelease.position.y, 0, 1e-12);

  const released = throwFlightAt(plan, 0.6);
  assert.equal(released.phase, 'flight');
  closeTo(released.progress, 0, 1e-12);

  const middle = throwFlightAt(plan, 1.1);
  assert.equal(middle.phase, 'flight');
  closeTo(middle.position.y, 10, 1e-9);

  const beforeArrive = throwFlightAt(plan, 1.599);
  assert.equal(beforeArrive.phase, 'flight');
  assert.ok(beforeArrive.position.y < 20);

  const arrived = throwFlightAt(plan, 1.6);
  assert.equal(arrived.phase, 'arrived');
  closeTo(arrived.position.y, 20, 1e-12);
});

test('传球计算：零距离传球飞行时长为 0，到达=释放', () => {
  const plan = throwBase({
    throwerPosition: vec2(0, 5),
    receiverPosition: vec2(0, 5),
    receivePoint: vec2(0, 5),
  });
  closeTo(plan.flightDuration, 0, 1e-12);
  closeTo(plan.arriveTime, plan.releaseTime, 1e-12);
  const at = throwFlightAt(plan, plan.releaseTime);
  assert.equal(at.phase, 'arrived');
  closeTo(at.position.y, 5, 1e-12);
});

test('传球计算：非法输入被拒绝', () => {
  assert.throws(() => throwBase({ throwerPosition: vec2(Number.NaN, 0) }), /有限数/);
  assert.throws(() => throwBase({ startTime: -1 }), RangeError);
  assert.throws(() => throwBase({ throwerSpeed: 0 }), RangeError);
  assert.throws(() => throwBase({ receiverSpeed: 0 }), RangeError);
  assert.throws(() => throwBase({ throwSpeed: 1 }), RangeError);
  assert.throws(() => throwBase({ throwSpeed: 60 }), RangeError);
  assert.throws(() => throwBase({ timing: { turnTime: 4 } }), RangeError);
});
test('传球飞行查询：移动阶段球随持球者匀速移动', () => {
  const plan = throwBase({ throwerMoveTarget: vec2(0, 6), throwerSpeed: 3 });
  const at0 = throwFlightAt(plan, 0);
  assert.equal(at0.phase, 'moving');
  closeTo(at0.position.y, 0, 1e-12);

  const at1 = throwFlightAt(plan, 1);
  assert.equal(at1.phase, 'moving');
  closeTo(at1.position.y, 3, 1e-12);

  const at2 = throwFlightAt(plan, 2);
  assert.equal(at2.phase, 'ready');
  closeTo(at2.position.y, 6, 1e-12);

  const at23 = throwFlightAt(plan, 2.3);
  assert.equal(at23.phase, 'ready');
  closeTo(at23.position.y, 6, 1e-12);
});

test('传球飞行查询：早于开始时刻被拒绝，非零开始时刻按绝对时刻查询', () => {
  const plan = throwBase({ startTime: 5 });
  assert.throws(() => throwFlightAt(plan, 4.9), RangeError);
  const atStart = throwFlightAt(plan, 5);
  assert.equal(atStart.phase, 'ready');
  closeTo(atStart.position.y, 0, 1e-12);
});

test('传球飞行查询：零移动距离没有移动阶段，释放边界切换正确', () => {
  const still = throwBase({ throwerMoveTarget: vec2(0, 0) });
  closeTo(still.throwerMoveTime, 0, 1e-12);
  assert.equal(throwFlightAt(still, 0).phase, 'ready');

  const plan = throwBase();
  assert.equal(throwFlightAt(plan, plan.releaseTime - 1e-9).phase, 'ready');
  assert.equal(throwFlightAt(plan, plan.releaseTime).phase, 'flight');
  assert.equal(throwFlightAt(plan, plan.arriveTime).phase, 'arrived');
});
// ---------------------------------------------------------------- M3-A2 传球接入

function catchState() {
  const ball = rollBall(vec2(0, 20), 0);
  const cf = autoFielder('cf', 'CF', vec2(0, 20), 5);
  const ss = autoFielder('ss', 'SS', vec2(10, 10), 6);
  const state = createAdvanceState({ ball, fielders: [cf, ss] });
  let current = state;
  for (let guard = 0; guard < 20; guard += 1) {
    const result = advanceTo(resumeSimulation(current), 5);
    const pending = result.pause?.state.pendingCatch ?? null;
    if (pending) {
      return decideCatch(result.pause!.state, {
        opportunityId: pending.id,
        fielderId: 'cf',
        result: 'catch',
      });
    }
    if (!result.pause) return result.state;
    current = result.state;
  }
  throw new Error('未出现接球机会');
}

test('传球接入：从真实接球成功状态安排一段传球，独立时间预期', () => {
  const base = catchState();
  assert.equal(base.ballOwner, 'cf');

  const thrown = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const plan = thrown.throw!.plan;
  const tr = Math.hypot(10, 10) / 6;
  closeTo(plan.receiverMoveTime, tr, 1e-9);
  closeTo(plan.releaseTime, base.time + Math.max(0.2 + 0.3, tr) + 0.3, 1e-9);
  closeTo(plan.flightDuration, 20 / (60 / 3.6), 1e-9);
  closeTo(plan.arriveTime, plan.releaseTime + plan.flightDuration, 1e-9);

  const done = advanceTo(thrown, 10);
  assert.equal(done.pause?.reason, 'throwComplete', '传球完成触发暂停');
  closeTo(done.pause!.time, plan.arriveTime, 1e-9);
  assert.equal(done.state.ballOwner, 'ss', '到达后归属接应者');
  assert.equal(done.state.throw, null);
  const ballPos = ballStateAt(done.state.ball!, done.pause!.time).position;
  closeTo(ballPos.x, 0, 1e-9);
  closeTo(ballPos.y, 0, 1e-9);
});

test('传球接入：连续 / 0.1 s 分段一致（不含暂停）', () => {
  const run = (mode: 'continuous' | 'small') => {
    let state = catchState();
    state = issueThrowCommand(state, { receiverId: 'ss', receivePoint: vec2(0, 0) });
    for (let guard = 0; guard < 400; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const target = mode === 'small' ? state.time + 0.1 : 10;
      const result = advanceTo(state, Math.min(target, 10));
      if (result.pause && result.pause.reason === 'throwComplete') {
        return { time: round6(result.pause.time), owner: result.state.ballOwner };
      }
      state = result.state;
      if (state.time >= 10 - 1e-9) break;
    }
    return null;
  };

  const continuous = run('continuous');
  assert.ok(continuous);
  assert.deepEqual(run('small'), continuous);
});

test('传球接入：无持球者、重复安排与非法参数被拒绝', () => {
  const empty = createAdvanceState({ fielders: [autoFielder('cf', 'CF', vec2(0, 20))] });
  assert.throws(() => issueThrowCommand(empty, { receiverId: 'cf', receivePoint: vec2(0, 0) }), /没有持球者/);

  const base = catchState();
  const thrown = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  assert.throws(
    () => issueThrowCommand(thrown, { receiverId: 'cf', receivePoint: vec2(0, 0) }),
    /已有进行中的传球/,
  );
  assert.throws(
    () => issueThrowCommand(base, { receiverId: 'cf', receivePoint: vec2(0, 0) }),
    /不能相同/,
  );
  assert.throws(
    () => issueThrowCommand(base, { receiverId: 'nobody', receivePoint: vec2(0, 0) }),
    /找不到接应者/,
  );

});
test('传球接入：归属在释放、飞行与到达处正确切换', () => {
  const base = catchState();
  const thrown = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const plan = thrown.throw!.plan;

  assert.equal(advanceTo(thrown, plan.releaseTime - 1e-6).state.ballOwner, 'cf', '释放前属于出手者');
  assert.equal(advanceTo(thrown, plan.releaseTime).state.ballOwner, null, '恰好释放即无人持球');
  const mid = advanceTo(thrown, (plan.releaseTime + plan.arriveTime) / 2).state;
  assert.equal(mid.ballOwner, null, '飞行中无人持球');
  const arrived = advanceTo(thrown, plan.arriveTime);
  assert.equal(arrived.pause?.reason, 'throwComplete');
  assert.equal(arrived.state.ballOwner, 'ss', '到达后属于接应者');
});

test('传球接入：默认速度按位置区分（P 100 km/h、其他 60 km/h）', () => {
  const base = catchState();
  const cfThrow = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  closeTo(cfThrow.throw!.plan.throwSpeed, 60 / 3.6, 1e-9, '其他球员默认 60 km/h');

  const withPitcher = {
    ...base,
    ballOwner: 'p',
    fielders: [
      ...base.fielders,
      createFielderBody({ id: 'p', position: 'P', startPosition: vec2(0, 5), target: vec2(0, 5), speed: 5 }),
    ],
  };
  const pThrow = issueThrowCommand(withPitcher, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  closeTo(pThrow.throw!.plan.throwSpeed, 100 / 3.6, 1e-9, '投手默认 100 km/h');
});

test('传球接入：出手者移动时锁定动作，球在释放前与持球者同位置', () => {
  const base = catchState();
  const thrown = issueThrowCommand(base, {
    receiverId: 'ss',
    receivePoint: vec2(0, 0),
    throwerMoveTarget: vec2(0, 30),
  });
  const sample = advanceTo(thrown, thrown.time + 0.5).state;
  const cf = sample.fielders.find((f) => f.id === 'cf')!;
  closeTo(cf.target.x, 0, 1e-9, '规划未覆盖出手者目标');
  closeTo(cf.target.y, 30, 1e-9);

  const ballPos = ballStateAt(sample.ball!, sample.time).position;
  const cfPos = fielderPositionAt(cf, sample.time);
  closeTo(ballPos.x, cfPos.x, 1e-9, '释放前球随持球者');
  closeTo(ballPos.y, cfPos.y, 1e-9);
});
test('传球接入：飞行中真实暂停状态不变，完成事件不重复', () => {
  const base = catchState();
  const thrown = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const plan = thrown.throw!.plan;

  const midState = advanceTo(thrown, (plan.releaseTime + plan.arriveTime) / 2).state;
  assert.equal(midState.ballOwner, null);
  const frozen = { ...midState, paused: true };
  const during = advanceTo(frozen, frozen.time + 1);
  assert.equal(during.pause?.reason, 'paused');
  assert.deepEqual(during.state, frozen, '暂停期间完整状态不变');

  const done = advanceTo(resumeSimulation(during.state), 10);
  assert.equal(done.pause?.reason, 'throwComplete');
  assert.equal(done.state.ballOwner, 'ss');

  const again = advanceTo(resumeSimulation(done.state), 20);
  assert.ok(!(again.pause && again.pause.reason === 'throwComplete'), '完成事件不重复');
  assert.ok(!(again.state.reportedEvents.includes(`${done.state.ball!.commandId}:throwComplete`) === false), '完成事件已消费');
});
test('传球接入：issueThrowCommand 返回即归属出手者', () => {
  const thrown = issueThrowCommand(catchState(), { receiverId: 'ss', receivePoint: vec2(0, 0) });
  assert.equal(thrown.ballOwner, 'cf');
  assert.equal(thrown.throw!.throwerId, 'cf');
});

test('传球接入：暂停返回的 result.state 与 pause.state 一致', () => {
  const thrown = issueThrowCommand(catchState(), { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const plan = thrown.throw!.plan;
  const done = advanceTo(thrown, plan.arriveTime);
  assert.ok(done.pause);
  assert.deepEqual(done.state, done.pause!.state, '外层与暂停状态一致');
});

test('传球接入：移动 / 等待 / 飞行三阶段真实暂停，恢复后与连续推进一致', () => {
  const make = () =>
    issueThrowCommand(catchStateRich(), {
      receiverId: 'ss',
      receivePoint: vec2(0, 0),
      throwerMoveTarget: vec2(0, 30),
    });
  let continuous = advanceTo(make(), 12);
  for (let guard = 0; guard < 20 && continuous.pause?.reason !== 'throwComplete'; guard += 1) {
    continuous = advanceTo(resumeSimulation(continuous.state), 12);
  }
  assert.equal(continuous.pause?.reason, 'throwComplete');
  const plan = make().throw!.plan;

  const points = [
    plan.startTime + plan.throwerMoveTime / 2,
    (plan.startTime + plan.throwerMoveTime + plan.releaseTime) / 2,
    (plan.releaseTime + plan.arriveTime) / 2,
  ];

  for (const point of points) {
    const arrived = advanceTo(make(), point);
    assert.equal(arrived.pause, null, `暂停点 ${point} 之前不应有事件`);
    closeTo(arrived.state.time, point, 1e-9, '精确到达暂停点');

    const frozen = { ...arrived.state, paused: true };
    const during = advanceTo(frozen, frozen.time + 1);
    assert.equal(during.pause?.reason, 'paused');
    assert.deepEqual(during.state, frozen, '暂停期间完整状态不变');
    assert.deepEqual(during.pause!.state, during.state);

    let resumed = advanceTo(resumeSimulation(during.state), 12);
    for (let guard = 0; guard < 20 && resumed.pause?.reason !== 'throwComplete'; guard += 1) {
      resumed = advanceTo(resumeSimulation(resumed.state), 12);
    }
    assert.equal(resumed.pause?.reason, 'throwComplete');
    assert.equal(resumed.state.ballOwner, 'ss', '恢复后归属接应者');
    closeTo(resumed.pause!.time, continuous.pause!.time, 1e-9, '完成时刻一致');
    const lf = resumed.state.fielders.find((f) => f.id === 'lf')!;
    const lfContinuous = continuous.state.fielders.find((f) => f.id === 'lf')!;
    closeTo(fielderPositionAt(lf, resumed.pause!.time).x, fielderPositionAt(lfContinuous, resumed.pause!.time).x, 1e-6);
    closeTo(fielderPositionAt(lf, resumed.pause!.time).y, fielderPositionAt(lfContinuous, resumed.pause!.time).y, 1e-6);
  }
});
test('传球接入：含跑者与非传球守备，释放前/飞行中暂停一致，旧球事件被隔离', () => {
  const base = catchState();
  const runner = createRunnerBody({
    id: 'batter',
    path: linePath(vec2(0, 0), vec2(27.4, 0)),
    speed: 7,
  });
  const extra = autoFielder('1b', '1B', vec2(15, 25), 5);
  const withCrew = createAdvanceState({
    ball: base.ball,
    fielders: [...base.fielders, extra],
    runners: [runner],
    time: base.time,
    ballOwner: 'cf',
    lastCatch: base.lastCatch,
  });

  const thrown = issueThrowCommand(withCrew, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const plan = thrown.throw!.plan;

  const preRelease = advanceTo(thrown, plan.releaseTime - 1e-3).state;
  assert.equal(preRelease.ballOwner, 'cf');
  const runnerAtPre = runnerPositionAt(preRelease.runners[0], preRelease.time).x;
  closeTo(runnerAtPre, 7 * preRelease.time, 1e-6, '跑者按共享时钟运动');

  const midFlight = advanceTo(thrown, (plan.releaseTime + plan.arriveTime) / 2).state;
  assert.equal(midFlight.ballOwner, null);
  const extraAtMid = midFlight.fielders.find((f) => f.id === '1b')!;
  assert.ok(extraAtMid.movementRevision >= 0, '非传球守备仍可被规划');

  // 旧球事件隔离：传球期间不出现旧击球的接球/触地/停止/边界暂停
  const forbidden = new Set(['catchChoice', 'ballTouchedDown', 'ballStopped', 'boundary']);
  let state = thrown;
  let reached = false;
  for (let guard = 0; guard < 50; guard += 1) {
    const step = advanceTo(state, plan.arriveTime);
    if (step.pause?.reason === 'throwComplete') {
      reached = true;
      break;
    }
    assert.ok(
      !step.pause || !forbidden.has(step.pause.reason),
      `传球期间不应出现 ${step.pause?.reason}`,
    );
    state = resumeSimulation(step.state);
  }
  assert.ok(reached, '传球必须到达 throwComplete，循环耗尽算失败');
});
function catchStateRich() {
  const ball = rollBall(vec2(0, 20), 0);
  const cf = autoFielder('cf', 'CF', vec2(0, 20), 5);
  const ss = autoFielder('ss', 'SS', vec2(10, 10), 6);
  const lf = autoFielder('lf', 'LF', vec2(-30, 50), 6);
  const runner = createRunnerBody({
    id: 'batter',
    path: linePath(vec2(0, 0), vec2(27.4, 0)),
    speed: 7,
  });
  const state = createAdvanceState({ ball, fielders: [cf, ss, lf], runners: [runner] });
  let current = state;
  for (let guard = 0; guard < 20; guard += 1) {
    const result = advanceTo(resumeSimulation(current), 5);
    const pending = result.pause?.state.pendingCatch ?? null;
    if (pending) {
      return decideCatch(result.pause!.state, {
        opportunityId: pending.id,
        fielderId: 'cf',
        result: 'catch',
      });
    }
    if (!result.pause) return result.state;
    current = result.state;
  }
  throw new Error('未出现接球机会');
}

test('传球接入回归：自动 LF(-30,50) 下连续与 0.1 s 推进结果一致', () => {
  const run = (small: boolean) => {
    let state = catchStateRich();
    state = issueThrowCommand(state, { receiverId: 'ss', receivePoint: vec2(0, 0) });
    const events: string[] = [];
    for (let guard = 0; guard < 2000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const target = small ? Math.min(state.time + 0.1, 30) : 30;
      const result = advanceTo(state, target);
      if (result.pause && result.pause.reason !== 'paused') {
        events.push(`${round6(result.pause.time)}:${result.pause.reason}`);
      }
      state = result.state;
      if (result.pause?.reason === 'throwComplete') break;
      if (state.time >= 30 - 1e-9) break;
    }
    const ball = ballStateAt(state.ball!, state.time).position;
    return {
      time: round6(state.time),
      owner: state.ballOwner,
      ball: [round6(ball.x), round6(ball.y)],
      fielders: state.fielders.map((f) => {
        const p = fielderPositionAt(f, state.time);
        return [f.id, round6(p.x), round6(p.y), f.movementRevision, round6(f.target.x), round6(f.target.y)];
      }),
      runner: round6(runnerPositionAt(state.runners[0], state.time).x),
      events,
    };
  };

  const continuous = run(false);
  assert.equal(continuous.owner, 'ss', '到达 throwComplete 并归属接应者');
  assert.ok(continuous.events.includes(`${continuous.time}:throwComplete`));
  assert.deepEqual(run(true), continuous, '分段推进结果一致');
});
// ---------------------------------------------------------------- M3-B1a 跑垒目标纯计算

function runnerOnly(pathPoints: Vec2[], progress: number, speed = 5) {
  const path = polylinePath(pathPoints);
  const runner = createRunnerBody({ id: 'r1', path, speed });
  const state = createAdvanceState({ runners: [runner] });
  if (progress <= 0) return state;
  const at = progress / speed;
  return { ...state, time: at };
}

test('跑垒目标：提前离垒与两垒之间停下的上一垒/下一垒', () => {
  const bases = baseCoordinates(undefined as never);
  const home = bases.home;
  const first = bases.first;

  const early = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: linePath(home, first), speed: 5 })],
    time: 2,
  });
  const earlyCtx = runnerBaseContext(early, 'r1', 2);
  assert.equal(earlyCtx.previousBase, 'home');
  assert.equal(earlyCtx.nextBase, 'first');
  closeTo(distance(earlyCtx.position, home), 10, 1e-9);

  const held = issueRunnerHold(early, 'r1', 2);
  const heldCtx = runnerBaseContext(held, 'r1', 2);
  assert.equal(heldCtx.previousBase, 'home');
  assert.equal(heldCtx.nextBase, 'first');
  assert.deepEqual(heldCtx.passedBases, ['home']);
});

test('跑垒目标：恰好到垒时上一垒为该垒、下一垒为相邻垒', () => {
  const bases = baseCoordinates(undefined as never);
  const path = polylinePath([bases.home, bases.first, bases.second]);
  const runner = createRunnerBody({ id: 'r1', path, speed: 5 });
  const state = createAdvanceState({ runners: [runner] });
  const firstProgress = nearestProgress(path, bases.first).progress;
  const at = firstProgress / 5 + 1e-9;

  const ctx = runnerBaseContext(state, 'r1', at);
  assert.equal(ctx.previousBase, 'first');
  assert.equal(ctx.nextBase, 'second');
});

test('跑垒目标：返回路线从实际位置出发、终点精确到上一垒', () => {
  const bases = baseCoordinates(undefined as never);
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: polylinePath([bases.home, bases.first]), speed: 5 })],
    time: 2,
  });
  const route = returnRoute(state, 'r1', 2);
  assert.ok(route);
  assert.equal(route!.targetBase, 'home');
  closeTo(distance(route!.start, runnerBaseContext(state, 'r1', 2).position), 0, 1e-9, '起点为实际位置');
  closeTo(distance(route!.end, bases.home), 0, 1e-9, '终点精确到垒包');
  closeTo(route!.path.length, distance(route!.start, bases.home), 1e-9);
});

test('跑垒目标：曲线路线不冒充返回垒包，明确返回不支持', () => {
  const bases = baseCoordinates(undefined as never);
  const curved = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: curved, speed: 5 })],
    time: 2,
  });
  const ctx = runnerBaseContext(state, 'r1', 2);
  assert.ok(ctx.unsupported, '曲线路线应明确标注不支持');
  assert.equal(returnRoute(state, 'r1', 2), null);
});
// ---------------------------------------------------------------- M3-B1a-1 换线前保存已走片段

test('换线记录：直线途中换线，旧片段终点=换线位置，新路径起点相同', () => {
  const bases = baseCoordinates(undefined as never);
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 })],
    time: 2,
  });
  const switched = issueRunnerRetarget(state, 'r1', 2, { targetBase: 'second', route: 'direct' });
  const runner = switched.runners[0];
  const segment = runner.traveledSegments[0];

  assert.equal(runner.traveledSegments.length, 1);
  closeTo(segment.fromProgress, 0, 1e-9);
  closeTo(segment.toProgress, 10, 1e-9, '旧片段终点为换线位置');
  closeTo(runner.path.pointAt(0).x, runnerPositionAt(runner, 2).x, 1e-9, '新路径起点=当前位置');
  closeTo(runner.path.pointAt(0).y, runnerPositionAt(runner, 2).y, 1e-9);
});

test('换线记录：曲线途中换线保留原曲线与弧长区间', () => {
  const bases = baseCoordinates(undefined as never);
  const curved = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: curved, speed: 5 })],
    time: 2,
  });
  const switched = issueRunnerRetarget(state, 'r1', 2, { targetBase: 'third', route: 'direct' });
  const segment = switched.runners[0].traveledSegments[0];
  assert.ok(segment.path.descriptor.kind !== 'line', '保留原曲线，不转成直线');
  closeTo(segment.path.length, curved.length, 1e-12);
  closeTo(segment.toProgress, 10, 1e-9);
});

test('换线记录：连续换线两次，片段顺序正确且不丢失', () => {
  const bases = baseCoordinates(undefined as never);
  let state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 })],
    time: 2,
  });
  state = issueRunnerRetarget(state, 'r1', 2, { targetBase: 'second', route: 'direct' });
  const first = state.runners[0].traveledSegments[0];
  state = issueRunnerRetarget(state, 'r1', 3, { targetBase: 'third', route: 'direct' });
  const runner = state.runners[0];
  assert.equal(runner.traveledSegments.length, 2);
  closeTo(runner.traveledSegments[0].toProgress, first.toProgress, 1e-12);
  assert.ok(runner.traveledSegments[1].path.length > 0);
});

test('换线记录：同一时刻重复记录不追加片段', () => {
  const bases = baseCoordinates(undefined as never);
  const runner = createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 });
  const once = recordTraveledSegment(runner, 2);
  const twice = recordTraveledSegment(once, 2);
  assert.equal(twice.traveledSegments.length, 1);
  const still = recordTraveledSegment(runner, 0);
  assert.equal(still.traveledSegments.length, 0, '零位移不产生片段');
});

test('换线记录：不同推进分段后同一时刻换线得到等价历史', () => {
  const bases = baseCoordinates(undefined as never);
  const make = () =>
    createAdvanceState({
      runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 })],
    });
  const direct = issueRunnerRetarget(make(), 'r1', 2, { targetBase: 'second', route: 'direct' });

  const stepped = advance(make(), 1).state;
  const viaAdvance = issueRunnerRetarget(stepped, 'r1', 2, { targetBase: 'second', route: 'direct' });

  const a = direct.runners[0].traveledSegments[0];
  const b = viaAdvance.runners[0].traveledSegments[0];
  closeTo(b.fromProgress, a.fromProgress, 1e-12);
  closeTo(b.toProgress, a.toProgress, 1e-12);
  closeTo(b.path.length, a.path.length, 1e-12);
});
// ---------------------------------------------------------------- M3-B1a-1 修复：合并与阶段身份

test('换线记录修复：1 秒记录后 2 秒再记录合并为一段', () => {
  const bases = baseCoordinates(undefined as never);
  const runner = createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 });
  const at1 = recordTraveledSegment(runner, 1);
  const at2 = recordTraveledSegment(at1, 2);
  assert.equal(at2.traveledSegments.length, 1, '同一阶段不重复追加');
  closeTo(at2.traveledSegments[0].fromProgress, 0, 1e-12);
  closeTo(at2.traveledSegments[0].toProgress, 10, 1e-12);
});

test('换线记录修复：较早时刻的请求不回退历史', () => {
  const bases = baseCoordinates(undefined as never);
  const runner = createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 });
  const at2 = recordTraveledSegment(runner, 2);
  const earlier = recordTraveledSegment(at2, 1);
  assert.equal(earlier.traveledSegments.length, 1);
  closeTo(earlier.traveledSegments[0].toProgress, 10, 1e-12, '不因较早请求而缩短');
});

test('换线记录修复：记录后换线，旧阶段封口、新阶段另起一段', () => {
  const bases = baseCoordinates(undefined as never);
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 })],
  });
  const recorded = { ...state, runners: [recordTraveledSegment(state.runners[0], 1)] };
  const switched = issueRunnerRetarget(recorded, 'r1', 1, { targetBase: 'second', route: 'direct' });
  assert.equal(switched.runners[0].traveledSegments.length, 1);
  closeTo(switched.runners[0].traveledSegments[0].toProgress, 5, 1e-9);

  const after = recordTraveledSegment(switched.runners[0], 2);
  assert.equal(after.traveledSegments.length, 2, '新阶段另起片段');
  assert.notEqual(
    after.traveledSegments[0].stageCommandId,
    after.traveledSegments[1].stageCommandId,
    '阶段身份不同',
  );
});

test('换线记录修复：不同阶段使用相同几何路径不合并', () => {
  const bases = baseCoordinates(undefined as never);
  const line = linePath(bases.home, bases.first);
  const prior = { stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 5 };
  const runner = createRunnerBody({
    id: 'r1',
    path: line,
    speed: 5,
    commandId: 'r1#1',
    traveledSegments: [prior],
  });
  const recorded = recordTraveledSegment(runner, 1);
  assert.equal(recorded.traveledSegments.length, 2, '几何相同但阶段不同，必须分成两段');
});

test('换线记录修复：同指令 ID、历史长度相同但内容不同应报冲突', () => {
  const bases = baseCoordinates(undefined as never);
  const line = linePath(bases.home, bases.first);
  const a = createRunnerBody({
    id: 'r1',
    path: line,
    speed: 5,
    commandId: 'r1#2',
    traveledSegments: [{ stageCommandId: 'r1#2', path: line, fromProgress: 0, toProgress: 5 }],
  });
  const b = createRunnerBody({
    id: 'r1',
    path: line,
    speed: 5,
    commandId: 'r1#2',
    traveledSegments: [{ stageCommandId: 'r1#2', path: line, fromProgress: 0, toProgress: 6 }],
  });
  const state = createAdvanceState({ runners: [a] });
  assert.throws(() => commit(state, b), RangeError, '历史内容不同必须冲突');
});
// ---------------------------------------------------------------- M3-B1a-2 反向路线纯计算

test('反向路线：单一直线的部分区间，用原弧长验证位置', () => {
  const bases = baseCoordinates(undefined as never);
  const line = linePath(bases.home, bases.first);
  const L = line.length;
  const route = buildReverseRoute(
    [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 0.6 * L }],
    { segmentIndex: 0, progress: 0.2 * L },
  );

  closeTo(route.length, 0.4 * L, 1e-9);
  closeTo(distance(route.start, line.pointAt(0.6 * L)), 0, 1e-9, '起点为最后片段实际终点');
  closeTo(distance(route.end, line.pointAt(0.2 * L)), 0, 1e-9, '终点为指定弧长位置');
  const probe = route.pointAt(0.1 * L);
  closeTo(distance(probe, line.pointAt(0.5 * L)), 0, 1e-9, '反向位置与原路径弧长一致');
});

test('反向路线：单一曲线的部分区间保持原曲线，不退化成直线', () => {
  const bases = baseCoordinates(undefined as never);
  const curved = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const M = curved.length;
  const route = buildReverseRoute(
    [{ stageCommandId: 'r1#0', path: curved, fromProgress: 0.3 * M, toProgress: 0.8 * M }],
    { segmentIndex: 0, progress: 0.4 * M },
  );

  closeTo(route.length, 0.4 * M, 1e-9);
  const probe = route.pointAt(0.2 * M);
  closeTo(distance(probe, curved.pointAt(0.6 * M)), 0, 1e-9, '按原曲线弧长反向');
  const chord = linePath(route.start, route.end);
  assert.ok(
    distance(probe, chord.pointAt(0.5 * route.length)) > 1e-3,
    '不是起终点直线',
  );
});

test('反向路线：换线后跨两个片段返回', () => {
  const bases = baseCoordinates(undefined as never);
  const lineA = linePath(bases.home, bases.first);
  const L1 = lineA.length;
  const joint = lineA.pointAt(0.5 * L1);
  const lineB = linePath(joint, bases.second);
  const L2 = lineB.length;

  const route = buildReverseRoute(
    [
      { stageCommandId: 'r1#0', path: lineA, fromProgress: 0, toProgress: 0.5 * L1 },
      { stageCommandId: 'r1#1', path: lineB, fromProgress: 0, toProgress: 0.3 * L2 },
    ],
    { segmentIndex: 0, progress: 0.2 * L1 },
  );

  closeTo(route.length, 0.3 * L2 + 0.3 * L1, 1e-9);
  closeTo(distance(route.start, lineB.pointAt(0.3 * L2)), 0, 1e-9);
  const probe = route.pointAt(0.3 * L2 + 0.1 * L1);
  closeTo(distance(probe, lineA.pointAt(0.4 * L1)), 0, 1e-9, '跨片段后回到第一段弧长');
});

test('反向路线：目标恰在片段连接点', () => {
  const bases = baseCoordinates(undefined as never);
  const lineA = linePath(bases.home, bases.first);
  const L1 = lineA.length;
  const joint = lineA.pointAt(0.5 * L1);
  const lineB = linePath(joint, bases.second);
  const L2 = lineB.length;

  const route = buildReverseRoute(
    [
      { stageCommandId: 'r1#0', path: lineA, fromProgress: 0, toProgress: 0.5 * L1 },
      { stageCommandId: 'r1#1', path: lineB, fromProgress: 0, toProgress: 0.3 * L2 },
    ],
    { segmentIndex: 0, progress: 0.5 * L1 },
  );

  closeTo(route.length, 0.3 * L2, 1e-9, '只走第二段');
  closeTo(distance(route.end, joint), 0, 1e-9);
});

test('反向路线：零距离与非法输入', () => {
  const bases = baseCoordinates(undefined as never);
  const line = linePath(bases.home, bases.first);
  const zero = buildReverseRoute(
    [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 0.5 * line.length }],
    { segmentIndex: 0, progress: 0.5 * line.length },
  );
  closeTo(zero.length, 0, 1e-12);
  closeTo(distance(zero.pointAt(0), zero.start), 0, 1e-12);

  assert.throws(() => buildReverseRoute([], { segmentIndex: 0, progress: 0 }), RangeError);
  assert.throws(
    () => buildReverseRoute([{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 5 }], {
      segmentIndex: 0,
      progress: 9,
    }),
    RangeError,
  );
  assert.throws(
    () => buildReverseRoute([{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 5 }], {
      segmentIndex: 1,
      progress: 1,
    }),
    RangeError,
  );

  const displaced = linePath(vec2(1, 1), bases.second);
  assert.throws(
    () =>
      buildReverseRoute(
        [
          { stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 5 },
          { stageCommandId: 'r1#1', path: displaced, fromProgress: 0, toProgress: 3 },
        ],
        { segmentIndex: 0, progress: 1 },
      ),
    /不连续/,
  );
});
// ---------------------------------------------------------------- M3-B1a-3 可返回垒包纯计算

function fieldOf() {
  return { baseDistance: 27.432, infieldRadius: 50, outfieldRadius: 110 };
}

test('可返回垒包：直线途中只记录已走过的垒包', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const report = findVisitedBases(
    [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 0.6 * line.length }],
    field,
  );
  const names = report.visits.map((visit) => visit.base);
  assert.deepEqual(names, ['home'], '只经过本垒，尚未到达一垒');
  closeTo(report.visits[0].progress, 0, 1e-6);
});

test('可返回垒包：曲线经过中间垒包', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const curved = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const report = findVisitedBases(
    [{ stageCommandId: 'r1#0', path: curved, fromProgress: 0, toProgress: 0.9 * curved.length }],
    field,
  );
  const names = report.visits.map((visit) => visit.base);
  assert.ok(names.includes('home'));
  assert.ok(names.includes('first'), '两垒曲线必须识别中间垒');
  const firstVisit = report.visits.find((visit) => visit.base === 'first')!;
  closeTo(distance(firstVisit.position, bases.first), 0, 1e-6);
});

test('可返回垒包：换线后保留旧垒记录且顺序正确', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const lineA = linePath(bases.home, bases.first);
  const lineB = linePath(bases.first, bases.second);
  const report = findVisitedBases(
    [
      { stageCommandId: 'r1#0', path: lineA, fromProgress: 0, toProgress: lineA.length },
      { stageCommandId: 'r1#1', path: lineB, fromProgress: 0, toProgress: 0.5 * lineB.length },
    ],
    field,
  );
  const names = report.visits.map((visit) => visit.base);
  assert.deepEqual(names, ['home', 'first'], '跨片段保留旧记录；连接点只记一次');
  assert.equal(report.visits[1].segmentIndex, 0, '一垒记在第一段终点');
});

test('可返回垒包：未经过的垒不得返回，恰好到垒要识别', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);

  const partial = findVisitedBases(
    [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 0.95 * line.length }],
    field,
  );
  assert.ok(!partial.visits.some((visit) => visit.base === 'first'), '未到一垒不得记为已访问');

  const exact = findVisitedBases(
    [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: line.length }],
    field,
  );
  assert.deepEqual(exact.visits.map((visit) => visit.base), ['home', 'first']);
});

test('可返回垒包：初始提前离垒明确所属垒与路线依据', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  // 从本垒出发、已提前离垒 5 m：用初始片段 [0,5] 表达，而不是"推进几秒"
  const report = findVisitedBases(
    [{ stageCommandId: 'r1#init', path: line, fromProgress: 0, toProgress: 5 }],
    field,
  );
  assert.equal(report.visits[0].base, 'home');
  closeTo(distance(report.visits[0].position, bases.home), 0, 1e-6);
  closeTo(distance(line.pointAt(0), bases.home), 0, 1e-12, '路线依据：片段起点在本垒');
});

test('可返回垒包：生成返回目标并校验终点落在垒包上', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const segments = [
    { stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: line.length },
  ];
  const report = findVisitedBases(segments, field);
  const visit = report.visits.find((entry) => entry.base === 'home')!;
  const target = returnTargetFor(segments, visit);
  closeTo(distance(target.end, bases.home), 0, 1e-6);
  assert.equal(target.target.segmentIndex, visit.segmentIndex);
});
// ---------------------------------------------------------------- M3-B1a-3 修复：连接点去重

test('访问记录修复：本垒出发 5 米再返回，保留两次本垒记录', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const out = linePath(bases.home, bases.first);
  const back = linePath(bases.first, bases.home);
  const report = findVisitedBases(
    [
      { stageCommandId: 'r1#0', path: out, fromProgress: 0, toProgress: 5 },
      { stageCommandId: 'r1#1', path: back, fromProgress: back.length - 5, toProgress: back.length },
    ],
    field,
  );
  const homes = report.visits.filter((visit) => visit.base === 'home');
  assert.equal(homes.length, 2, '离开后再次经过本垒要保留两条记录');
});

test('访问记录修复：连续片段在一垒衔接只记一次', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const a = linePath(bases.home, bases.first);
  const b = linePath(bases.first, bases.second);
  const report = findVisitedBases(
    [
      { stageCommandId: 'r1#0', path: a, fromProgress: 0, toProgress: a.length },
      { stageCommandId: 'r1#1', path: b, fromProgress: 0, toProgress: 10 },
    ],
    field,
  );
  const firsts = report.visits.filter((visit) => visit.base === 'first');
  assert.equal(firsts.length, 1, '连接点同一次经过只记一次');
  assert.equal(firsts[0].segmentIndex, 0);
});

test('访问记录修复：多次离开并返回同一垒，顺序与次数正确', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const out = linePath(bases.home, bases.first);
  const back = linePath(bases.first, bases.home);
  const report = findVisitedBases(
    [
      { stageCommandId: 'r1#0', path: out, fromProgress: 0, toProgress: 5 },
      { stageCommandId: 'r1#1', path: back, fromProgress: back.length - 5, toProgress: back.length },
      { stageCommandId: 'r1#2', path: out, fromProgress: 0, toProgress: 5 },
      { stageCommandId: 'r1#3', path: back, fromProgress: back.length - 5, toProgress: back.length },
    ],
    field,
  );
  const homes = report.visits.filter((visit) => visit.base === 'home');
  // 第 1 段出发记一次；第 2 段回到本垒与第 3 段出发是同一次连接点访问（合并）；第 4 段再回本垒记第三次
  assert.equal(homes.length, 3);
  assert.deepEqual(
    homes.map((visit) => visit.segmentIndex),
    [0, 1, 3],
    '按经过顺序记录，连接点合并',
  );
});

test('访问记录修复：选最新访问生成返回目标，已回到垒上时距离为零', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const out = linePath(bases.home, bases.first);
  const back = linePath(bases.first, bases.home);
  const segments = [
    { stageCommandId: 'r1#0', path: out, fromProgress: 0, toProgress: 5 },
    { stageCommandId: 'r1#1', path: back, fromProgress: back.length - 5, toProgress: back.length },
  ];
  const report = findVisitedBases(segments, field);
  const latest = report.visits[report.visits.length - 1];
  assert.equal(latest.base, 'home');
  const target = returnTargetFor(segments, latest, field);
  const route = buildReverseRoute(segments, target.target);
  closeTo(route.length, 0, 1e-9, '已回到垒上时返回距离为零');
  closeTo(distance(route.end, bases.home), 0, 1e-6);
});
// ---------------------------------------------------------------- M3-B1b 一次返回指令

function returnState(segments: TraveledSegment[], path: ArcPath, time: number, speed = 5, commandId?: string) {
  const runner = createRunnerBody({ id: 'r1', path, speed, commandId, traveledSegments: segments });
  return createAdvanceState({ runners: [runner], time });
}

test('返回指令：直线返回，沿原路线反向到垒后停止', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const segments = [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 10 }];
  const state = returnState(segments, line, 2);
  const visit = findVisitedBases(segments, field).visits.find((v) => v.base === 'home')!;

  const issued = issueRunnerReturnToVisit(state, 'r1', visit);
  closeTo(issued.arriveTime, 4, 1e-9);
  const mid = advance(issued.state, 1).state;
  closeTo(distance(runnerPositionAt(mid.runners[0], 3), line.pointAt(5)), 0, 1e-9);

  const done = advanceTo(issued.state, 10);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(done.pause!.time, 4, 1e-9);
  closeTo(distance(runnerPositionAt(done.state.runners[0], 4), bases.home), 0, 1e-6);
});

test('返回指令：曲线返回保留原曲线', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const curved = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const travelled = 0.6 * curved.length;
  const segments = [{ stageCommandId: 'r1#0', path: curved, fromProgress: 0, toProgress: travelled }];
  const state = returnState(segments, curved, travelled / 5);
  const visit = findVisitedBases(segments, field).visits[0];

  const issued = issueRunnerReturnToVisit(state, 'r1', visit);
  const probe = advance(issued.state, 1).state;
  const position = runnerPositionAt(probe.runners[0], probe.time);
  closeTo(distance(position, curved.pointAt(travelled - 5)), 0, 1e-6, '按原曲线反向推进');
});

test('返回指令：换线后跨片段返回，终点在第一段终点', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const lineA = linePath(bases.home, bases.first);
  const lineB = linePath(bases.first, bases.second);
  const travelledB = 0.3 * lineB.length;
  const segments = [
    { stageCommandId: 'r1#0', path: lineA, fromProgress: 0, toProgress: lineA.length },
    { stageCommandId: 'r1#1', path: lineB, fromProgress: 0, toProgress: travelledB },
  ];
  const state = returnState(segments, lineB, travelledB / 5, 5, 'r1#1');
  const visit = findVisitedBases(segments, field).visits.find((v) => v.base === 'first')!;

  const issued = issueRunnerReturnToVisit(state, 'r1', visit);
  const done = advanceTo(issued.state, 40);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.first), 0, 1e-6);
});

test('返回指令：初始提前离垒返回本垒', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const segments = [{ stageCommandId: 'r1#init', path: line, fromProgress: 0, toProgress: 5 }];
  const state = returnState(segments, line, 1, 5, 'r1#init');
  const visit = findVisitedBases(segments, field).visits[0];

  const issued = issueRunnerReturnToVisit(state, 'r1', visit);
  closeTo(issued.arriveTime, 2, 1e-9);
  const done = advanceTo(issued.state, 10);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.home), 0, 1e-6);
});

test('返回指令：已在目标垒上零距离与返回途中再次返回都被拒绝', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const segments = [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 0 }];
  const atBase = returnState(segments, line, 0);
  const visit = { base: 'home' as const, segmentIndex: 0, progress: 0, stageCommandId: 'r1#0', position: bases.home };
  assert.throws(() => issueRunnerReturnToVisit(atBase, 'r1', visit), RangeError);

  const moving = returnState(
    [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 10 }],
    line,
    2,
  );
  const target = findVisitedBases(moving.runners[0].traveledSegments, field).visits[0];
  const issued = issueRunnerReturnToVisit(moving, 'r1', target);
  assert.throws(
    () => issueRunnerReturnToVisit(issued.state, 'r1', target, 2),
    /已在返回途中/,
  );
});
// ---------------------------------------------------------------- M3-B1b 收尾

test('返回收尾：旧 retarget 入口不能绕过返回限制', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const segments = [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 10 }];
  const state = returnState(segments, line, 2);
  const visit = findVisitedBases(segments, field).visits[0];
  const issued = issueRunnerReturnToVisit(state, 'r1', visit);

  assert.throws(
    () => issueRunnerRetarget(issued.state, 'r1', 2, { targetBase: 'second', route: 'direct' }),
    /返回途中/,
  );
  const held = issueRunnerHold(issued.state, 'r1', 2);
  assert.equal(held.runners[0].command, 'hold', '返回途中允许停下');
  assert.equal(held.runners[0].returnLimit, issued.runner.path.length, '保留返回目标');
  assert.throws(() => issueRunnerReturn(issued.state, 'r1', 2, 0), /返回途中/);

  const resumed = resumeSimulation({ ...issued.state, paused: true });
  assert.ok(resumed.runners[0].returning, '暂停后继续原返回仍可用');
});

test('返回收尾：反向描述精确表达原路径与区间', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const segments = [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 10 }];
  const state = returnState(segments, line, 2);
  const visit = findVisitedBases(segments, field).visits[0];
  const issued = issueRunnerReturnToVisit(state, 'r1', visit);
  const descriptor = issued.runner.path.descriptor;
  assert.equal(descriptor.kind, 'reverse');
  if (descriptor.kind !== 'reverse') return;
  assert.equal(descriptor.segments.length, 1);
  assert.equal(descriptor.segments[0].descriptor.kind, 'line');
  closeTo(descriptor.segments[0].to, 10, 1e-9);
  closeTo(descriptor.segments[0].from, 0, 1e-9);
});

test('返回收尾：连续 / 0.1 s / 真实暂停三种推进一致，到垒后不再移动', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);

  const build = () => {
    const segments = [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 10 }];
    const r1 = createRunnerBody({ id: 'r1', path: line, speed: 5, traveledSegments: segments });
    const r2 = createRunnerBody({
      id: 'r2',
      path: linePath(vec2(-40, 0), vec2(-40, 40)),
      speed: 1,
    });
    const f = createFielderBody({
      id: 'lf',
      position: 'LF',
      startPosition: vec2(-30, 50),
      target: vec2(-18, 62),
      speed: 5,
    });
    return createAdvanceState({ runners: [r1, r2], fielders: [f], time: 2 });
  };

  const run = (mode: 'continuous' | 'small' | 'paused') => {
    let state = build();
    const visit = findVisitedBases(state.runners[0].traveledSegments, field).visits[0];
    state = issueRunnerReturnToVisit(state, 'r1', visit).state;

    const events: string[] = [];
    let pausedOnce = false;
    let done = false;

    for (let guard = 0; guard < 800; guard += 1) {
      if (state.paused) state = resumeSimulation(state);

      if (mode === 'paused' && !pausedOnce) {
        const leg = advanceTo(state, Math.min(state.time + 1, 2.5));
        assert.equal(leg.pause, null, '2.5 s 前不应有比赛事件');
        state = leg.state;
        closeTo(state.time, 2.5, 1e-9, '准确到达 2.5 s');
        const runnerNow = state.runners[0];
        assert.ok(
          distance(runnerPositionAt(runnerNow, state.time), bases.home) > 1e-6,
          '2.5 s 时尚未到垒',
        );

        const frozen = { ...state, paused: true };
        const lfBefore = fielderPositionAt(frozen.fielders[0], frozen.time);
        const during = advanceTo(frozen, 10);
        assert.equal(during.pause?.reason, 'paused', '暂停确实执行');
        assert.deepEqual(during.state, frozen, '暂停中完整状态不变');
        closeTo(
          distance(fielderPositionAt(during.state.fielders[0], during.state.time), lfBefore),
          0,
          1e-12,
          '暂停中非参与守备不动',
        );
        pausedOnce = true;
        state = resumeSimulation(during.state);
        continue;
      }

      const target = mode === 'small' ? Math.min(state.time + 0.1, 10) : 10;
      const result = advanceTo(state, target);
      if (result.pause && result.pause.reason !== 'paused') {
        events.push(`${round6(result.pause.time)}:${result.pause.reason}`);
      }
      state = result.state;
      if (result.pause?.reason === 'runnerArrived') {
        done = true;
        break;
      }
      if (state.time >= 10 - 1e-9) break;
    }
    if (!done) throw new Error('未在保护步数内到达垒包');

    const snapshot = {
      time: round6(state.time),
      events,
      reported: [...state.reportedEvents].sort(),
      runners: state.runners.map((runner) => {
        const p = runnerPositionAt(runner, state.time);
        return [runner.id, round6(p.x), round6(p.y), runner.command];
      }),
      fielders: state.fielders.map((fielder) => {
        const p = fielderPositionAt(fielder, state.time);
        return [fielder.id, round6(p.x), round6(p.y), fielder.movementRevision];
      }),
      target: round6(state.runners[0].limitProgress),
    };

    const after = advanceTo(resumeSimulation(state), state.time + 1).state;
    const r1After = runnerPositionAt(after.runners[0], after.time);
    const r2After = runnerPositionAt(after.runners[1], after.time);
    closeTo(distance(r1After, bases.home), 0, 1e-6, '到垒后保持原位');
    assert.ok(
      distance(r2After, runnerPositionAt(state.runners[1], state.time)) > 1e-9,
      '其他跑者继续运动',
    );
    const repeat = advanceTo(resumeSimulation(after), after.time + 1);
    assert.ok(
      !(repeat.pause && repeat.pause.reason === 'runnerArrived'),
      '到垒事件不重复',
    );

    return snapshot;
  };

  const continuous = run('continuous');
  assert.deepEqual(run('small'), continuous, '0.1 s 分段一致');
  assert.deepEqual(run('paused'), continuous, '返回中暂停后一致');
  closeTo(continuous.time, 4, 1e-9);
});
test('返回收尾：时间 0 提前离垒返回与跨两片段返回', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);

  // 时间 0、已提前离垒 5 m
  const lead = createAdvanceState({
    runners: [
      createRunnerBody({
        id: 'r1',
        path: line,
        speed: 5,
        startProgress: 5,
        traveledSegments: [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 5 }],
      }),
    ],
    time: 0,
  });
  const leadVisit = findVisitedBases(lead.runners[0].traveledSegments, field).visits[0];
  const leadReturn = issueRunnerReturnToVisit(lead, 'r1', leadVisit);
  closeTo(leadReturn.length, 5, 1e-9);
  closeTo(leadReturn.arriveTime, 1, 1e-9);

  // 跨两个片段：A 全程 + B 0.6
  const lineB = linePath(bases.first, bases.second);
  const travelledB = 0.6 * lineB.length;
  const segments = [
    { stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: line.length },
    { stageCommandId: 'r1#1', path: lineB, fromProgress: 0, toProgress: travelledB },
  ];
  const state = createAdvanceState({
    runners: [
      createRunnerBody({ id: 'r1', path: lineB, speed: 5, commandId: 'r1#1', traveledSegments: segments }),
    ],
    time: travelledB / 5,
  });
  const visit = findVisitedBases(segments, field).visits.find((v) => v.base === 'home')!;
  const issued = issueRunnerReturnToVisit(state, 'r1', visit);
  closeTo(issued.length, travelledB + line.length, 1e-9);
  const done = advanceTo(issued.state, 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.home), 0, 1e-6);
});

// ---------------------------------------------------------------- M3-B2 停下后继续或返回

function runnerPauseState() {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const ball = rollBall(vec2(0, 10), 5, 0.5);
  const cf = autoFielder('cf', 'CF', vec2(0, 20), 5);
  const ss = autoFielder('ss', 'SS', vec2(20, 20), 6);
  const runner = createRunnerBody({
    id: 'batter',
    path: linePath(bases.home, bases.first),
    speed: 7,
  });
  const state = createAdvanceState({ ball, fielders: [cf, ss], runners: [runner] });
  const first = advanceTo(state, 10);
  const pending = first.pause!.state.pendingCatch!;
  return {
    bases,
    paused: decideCatch(first.pause!.state, {
      opportunityId: pending.id,
      fielderId: 'cf',
      result: 'catch',
    }),
  };
}

const segmentKey = (segment: { stageCommandId: string; path: { descriptor: unknown; length: number }; fromProgress: number; toProgress: number }) =>
  `${segment.stageCommandId}|${JSON.stringify(segment.path.descriptor)}|${segment.fromProgress.toFixed(6)}|${segment.toProgress.toFixed(6)}`;

function runStopFlow(action: 'continue' | 'return', drive: 'continuous' | 'small' | 'paused') {
  const { bases, paused } = runnerPauseState();
  const pauseTime = paused.time;
  const expectedPoint = action === 'continue' ? bases.first : bases.home;

  let state = issueRunnerHold(paused, 'batter', pauseTime);
  const historyAtHold = state.runners[0].traveledSegments.map(segmentKey);
  state = resumeSimulation(state);

  const events: string[] = [];
  let pausedOnce = false;
  let pauseAt: number | null = null;

  const pump = (target: number) => {
    for (let guard = 0; guard < 800; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const step = drive === 'small' ? 0.1 : Math.max(0, target - state.time);
      const result = advanceTo(state, Math.min(state.time + step, target));
      if (result.pause && result.pause.reason !== 'paused') {
        events.push(
          `${round6(result.pause.time)}:${result.pause.reason}:${result.pause.pauseEvents[0]?.entityId ?? ''}`,
        );
        state = result.state;
        if (result.pause.reason === 'runnerArrived') return;
        continue;
      }
      state = result.state;
      if (state.time >= target - 1e-9) return;
    }
    throw new Error('推进未在保护步数内完成');
  };

  // 等待 2 秒
  pump(pauseTime + 2);
  assert.equal(state.time, pauseTime + 2, '等待满 2 秒');
  assert.deepEqual(
    state.runners[0].traveledSegments.map(segmentKey),
    historyAtHold,
    '等待期间历史不增长',
  );
  closeTo(
    distance(runnerPositionAt(state.runners[0], state.time), runnerPositionAt(paused.runners[0], pauseTime)),
    0,
    1e-9,
    '等待期间位置不变',
  );

  // 再次安排
  const arrangeTime = state.time;
  let arriveEstimate: number;
  if (action === 'continue') {
    const current = runnerPositionAt(state.runners[0], arrangeTime);
    state = issueRunnerRetarget(state, 'batter', arrangeTime, { targetBase: 'first', route: 'direct' });
    arriveEstimate = arrangeTime + distance(current, bases.first) / state.runners[0].speed;
  } else {
    const visit = findVisitedBases(state.runners[0].traveledSegments, state.field).visits.find(
      (entry) => entry.base === 'home',
    );
    assert.ok(visit, '历史中有本垒');
    const issued = issueRunnerReturnToVisit(state, 'batter', visit!, arrangeTime);
    state = issued.state;
    arriveEstimate = issued.arriveTime;
  }
  const startPoint = state.runners[0].path.pointAt(0);
  closeTo(distance(startPoint, runnerPositionAt(state.runners[0], state.time)), 0, 1e-9, '新路径起点=实际位置');
  assert.ok(state.runners[0].traveledSegments.length >= historyAtHold.length, '旧历史不丢失');
  state = resumeSimulation(state);

  if (drive === 'paused') {
    pauseAt = (arrangeTime + arriveEstimate) / 2;
    assert.ok(pauseAt < arriveEstimate, '暂停时刻严格早于到达');
    pump(pauseAt);
    closeTo(state.time, pauseAt, 1e-9, '精确到达暂停点');
    assert.ok(
      distance(runnerPositionAt(state.runners[0], state.time), expectedPoint) > 1e-6,
      '暂停时尚未到垒',
    );
    const frozen = { ...state, paused: true };
    const during = advanceTo(frozen, frozen.time + 5);
    assert.equal(during.pause?.reason, 'paused', '暂停确实执行');
    assert.deepEqual(during.state, frozen, '暂停中完整状态不变');
    pausedOnce = true;
    state = resumeSimulation(during.state);
  }

  pump(arriveEstimate + 30);
  assert.equal(pausedOnce, drive === 'paused', '暂停分支必须执行（非暂停模式为 false）');
  if (drive === 'paused') {
    assert.ok(pauseAt !== null && pauseAt < state.time, '暂停时刻严格早于到达');
  }
  const arrival = events.filter((event) => event.endsWith('runnerArrived:batter'));
  assert.equal(arrival.length, 1, '到达事件属于 batter 且只一次');
  closeTo(distance(runnerPositionAt(state.runners[0], state.time), expectedPoint), 0, 1e-6, '到达正确垒包');

  const after = advanceTo(resumeSimulation(state), state.time + 1).state;
  closeTo(distance(runnerPositionAt(after.runners[0], after.time), expectedPoint), 0, 1e-6, '到垒后保持原位');

  return {
    arrangeTime: round6(arrangeTime),
    pauseAt: pauseAt === null ? null : round6(pauseAt),
    arrivalTime: round6(state.time),
    time: round6(state.time),
    position: [round6(runnerPositionAt(state.runners[0], state.time).x), round6(runnerPositionAt(state.runners[0], state.time).y)],
    history: state.runners[0].traveledSegments.map(segmentKey),
    events,
    reported: [...state.reportedEvents].sort(),
    fielders: state.fielders.map((f) => {
      const p = fielderPositionAt(f, state.time);
      return [f.id, round6(p.x), round6(p.y)];
    }),
  };
}
test('停下后继续：真实暂停 → 停下 → 等待 2 s → 继续到一垒', () => {
  const result = runStopFlow('continue', 'continuous');
  assert.ok(result.history.length >= 1);
});

test('停下后返回：真实暂停 → 停下 → 等待 2 s → 返回本垒', () => {
  const result = runStopFlow('return', 'continuous');
  assert.ok(result.history.length >= 1);
});

test('停下流程：连续 / 0.1 s / 中途暂停结果一致', () => {
  for (const action of ['continue', 'return'] as const) {
    const strip = ({ pauseAt, ...rest }: ReturnType<typeof runStopFlow>) => rest;
    const continuous = runStopFlow(action, 'continuous');
    assert.deepEqual(strip(runStopFlow(action, 'small')), strip(continuous), `${action} 0.1 s 一致`);
    assert.deepEqual(strip(runStopFlow(action, 'paused')), strip(continuous), `${action} 中途暂停一致`);
  }
});

interface ReturnCase {
  name: string;
  state: ReturnType<typeof createAdvanceState>;
  visit: ReturnType<typeof findVisitedBases>['visits'][number];
  originalTraveled: number;
}

function buildReturnCase(name: '直线' | '曲线' | '跨片段'): ReturnCase {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const lineB = linePath(bases.first, bases.second);
  let path = line;
  let segments = [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 10 }];
  let time = 2;

  if (name === '曲线') {
    path = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
    const travelled = 0.5 * path.length;
    segments = [{ stageCommandId: 'r1#0', path, fromProgress: 0, toProgress: travelled }];
    time = travelled / 5;
  } else if (name === '跨片段') {
    const travelledB = 0.4 * lineB.length;
    path = lineB;
    segments = [
      { stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: line.length },
      { stageCommandId: 'r1#1', path: lineB, fromProgress: 0, toProgress: travelledB },
    ];
    time = travelledB / 5;
  }

  const state = createAdvanceState({
    runners: [
      createRunnerBody({
        id: 'r1',
        path,
        speed: 5,
        commandId: segments[segments.length - 1].stageCommandId,
        traveledSegments: segments,
      }),
    ],
    time,
  });
  const visit = findVisitedBases(segments, field).visits.find((entry) => entry.base === 'home')!;
  const originalTraveled = segments.reduce(
    (sum, segment) => sum + Math.abs(segment.toProgress - segment.fromProgress),
    0,
  );
  return { name, state, visit, originalTraveled };
}

function runReturnStop(item: ReturnCase, drive: 'continuous' | 'small' | 'paused') {
  const bases = baseCoordinates(fieldOf());
  const issued = issueRunnerReturnToVisit(item.state, 'r1', item.visit);
  const total = issued.length;
  const speed = issued.runner.speed;
  const startTime = item.state.time;
  const stopTime = startTime + (total / speed) * 0.4;
  const pauseAt = stopTime + 1;
  let state = resumeSimulation(issued.state);
  const events: string[] = [];
  let pauseReached = false;

  const pump = (target: number) => {
    for (let guard = 0; guard < 2000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const step = drive === 'small' ? 0.1 : Math.max(0, target - state.time);
      const result = advanceTo(state, Math.min(state.time + step, target));
      if (result.pause && result.pause.reason !== 'paused') {
        events.push(
          `${round6(result.pause.time)}:${result.pause.reason}:${result.pause.pauseEvents[0]?.entityId ?? ''}`,
        );
        state = result.state;
        if (result.pause.reason === 'runnerArrived') return true;
        continue;
      }
      state = result.state;
      if (state.time >= target - 1e-9) return false;
    }
    throw new Error('推进未在保护步数内完成');
  };

  pump(stopTime);
  closeTo(state.time, stopTime, 1e-9, `${item.name}: 到达 40% 停下点`);
  const held = issueRunnerHold(state, 'r1', state.time);
  state = resumeSimulation(held);

  if (drive === 'paused') {
    pump(pauseAt);
    closeTo(state.time, pauseAt, 1e-9, `${item.name}: 准确到达人工暂停点`);
    const frozen = { ...state, paused: true };
    const during = advanceTo(frozen, frozen.time + 5);
    assert.equal(during.pause?.reason, 'paused', `${item.name}: 暂停确实执行`);
    assert.deepEqual(during.state, frozen, `${item.name}: 暂停中完整状态不变`);
    pauseReached = true;
    state = resumeSimulation(during.state);
  }
  pump(stopTime + 2);
  assert.equal(pauseReached, drive === 'paused', `${item.name}: 暂停分支必须执行`);
  closeTo(state.time, stopTime + 2, 1e-9, `${item.name}: 等待满 2 秒`);

  const continued = issueRunnerResumeReturn(state, 'r1', state.time);
  state = resumeSimulation(continued);
  const arrival = pump(startTime + 100);
  if (!arrival) throw new Error(`${item.name}: 未到达垒包`);
  assert.equal(pauseReached, drive === 'paused');

  closeTo(distance(runnerPositionAt(state.runners[0], state.time), bases.home), 0, 1e-6);
  const remaining = total - (total * 0.4);
  closeTo(state.time - (stopTime + 2), remaining / speed, 1e-6, `${item.name}: 完成时间=剩余/速度`);

  // 历史区间连续 + 累计距离
  const segments = state.runners[0].traveledSegments;
  for (let index = 1; index < segments.length; index += 1) {
    const previous = segments[index - 1];
    const current = segments[index];
    if (JSON.stringify(previous.path.descriptor) === JSON.stringify(current.path.descriptor)) {
      closeTo(current.fromProgress, previous.toProgress, 1e-6, `${item.name}: 历史区间连续`);
    }
  }
  const cumulative = segments.reduce(
    (sum, segment) => sum + Math.abs(segment.toProgress - segment.fromProgress),
    0,
  );
  closeTo(cumulative, item.originalTraveled + total * 0.4, 1e-6, `${item.name}: 累计距离不重复`);

  const after = advanceTo(resumeSimulation(state), state.time + 1).state;
  closeTo(distance(runnerPositionAt(after.runners[0], after.time), bases.home), 0, 1e-6, `${item.name}: 到垒后不动`);
  const repeat = advanceTo(resumeSimulation(after), after.time + 1);
  assert.ok(!(repeat.pause && repeat.pause.reason === 'runnerArrived'), `${item.name}: 到达事件不重复`);

  return {
    time: round6(state.time),
    position: [round6(runnerPositionAt(state.runners[0], state.time).x), round6(runnerPositionAt(state.runners[0], state.time).y)],
    history: segments.map(segmentKey),
    cumulative: round6(cumulative),
    events,
  };
}

test('返回中停下：返回到垒后 hold 再前进，不被误判为返回途中', () => {
  const bases = baseCoordinates(fieldOf());
  const item = buildReturnCase('直线');
  const issued = issueRunnerReturnToVisit(item.state, 'r1', item.visit);
  let state = advanceTo(issued.state, 100);
  for (let guard = 0; guard < 20 && state.pause?.reason !== 'runnerArrived'; guard += 1) {
    state = advanceTo(resumeSimulation(state.state), 100);
  }
  closeTo(distance(runnerPositionAt(state.state.runners[0], state.pause!.time), bases.home), 0, 1e-6);

  const held = issueRunnerHold(state.state, 'r1', state.pause!.time);
  const resumed = issueRunnerRetarget(held, 'r1', held.time, { targetBase: 'first', route: 'direct' });
  assert.ok(resumed.runners[0].command === 'run', '到垒后可安排下一段前进');
  const moved = advanceTo(resumeSimulation(resumed), held.time + 1).state;
  assert.ok(distance(runnerPositionAt(moved.runners[0], moved.time), bases.home) > 1e-6, '到垒后可正常前进');
});

test('返回中停下：未到目标时停下仍属未完成返回，不能换目标', () => {
  const item = buildReturnCase('直线');
  const issued = issueRunnerReturnToVisit(item.state, 'r1', item.visit);
  const stopTime = item.state.time + (issued.length / 5) * 0.4;
  const partial = advanceTo(issued.state, stopTime).state;
  const held = issueRunnerHold(partial, 'r1', partial.time);
  assert.throws(
    () => issueRunnerRetarget(held, 'r1', held.time, { targetBase: 'second', route: 'direct' }),
    /返回途中/,
  );
});

test('返回中停下：三种推进方式在直线/曲线/跨片段上一致', () => {
  for (const name of ['直线', '曲线', '跨片段'] as const) {
    const continuous = runReturnStop(buildReturnCase(name), 'continuous');
    assert.deepEqual(runReturnStop(buildReturnCase(name), 'small'), continuous, `${name} 0.1 s`);
    assert.deepEqual(runReturnStop(buildReturnCase(name), 'paused'), continuous, `${name} 人工暂停`);
  }
});
// ---------------------------------------------------------------- M3-B 两段传球

function twoThrowBase() {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const ball = rollBall(vec2(0, 20), 0);
  const cf = autoFielder('cf', 'CF', vec2(0, 20), 5);
  const ss = autoFielder('ss', 'SS', vec2(10, 10), 6);
  const fb = autoFielder('1b', '1B', vec2(20, 10), 6);
  const sb = autoFielder('2b', '2B', vec2(12, 26), 6);
  const runner = createRunnerBody({
    id: 'batter',
    path: linePath(bases.home, bases.first),
    speed: 7,
  });
  const state = createAdvanceState({ ball, fielders: [cf, ss, fb, sb], runners: [runner], field });
  let current = state;
  for (let guard = 0; guard < 20; guard += 1) {
    const result = advanceTo(resumeSimulation(current), 5);
    const pending = result.pause?.state.pendingCatch ?? null;
    if (pending) {
      return decideCatch(result.pause!.state, {
        opportunityId: pending.id,
        fielderId: 'cf',
        result: 'catch',
      });
    }
    if (!result.pause) return result.state;
    current = result.state;
  }
  throw new Error('未出现接球机会');
}

test('两段传球：从真实接球出发，第二段由新持球者安排并收换手时间', () => {
  const base = twoThrowBase();
  const first = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const plan1 = first.throw!.plan;
  const tr1 = Math.hypot(10, 10) / 6;
  closeTo(plan1.releaseTime, base.time + Math.max(0.2 + 0.3, tr1) + 0.3, 1e-9);
  closeTo(plan1.arriveTime, plan1.releaseTime + 20 / (60 / 3.6), 1e-9);

  let done1 = advanceTo(first, 10);
  for (let guard = 0; guard < 20 && done1.pause?.reason !== 'throwComplete'; guard += 1) {
    done1 = advanceTo(resumeSimulation(done1.state), 10);
  }
  assert.equal(done1.pause?.reason, 'throwComplete');
  assert.equal(done1.state.ballOwner, 'ss');
  assert.equal(done1.state.receivedThrow, true);

  // 第二段：改变接应点
  const second = issueThrowCommand(done1.state, { receiverId: '1b', receivePoint: vec2(30, 0) });
  const plan2 = second.throw!.plan;
  const tr2 = Math.hypot(30 - 20, 0 - 10) / 6;
  closeTo(plan2.releaseTime, plan1.arriveTime + Math.max(0.2 + 0.3, tr2) + 0.3, 1e-9, '第二段收取换手与出手');
  closeTo(plan2.arriveTime, plan2.releaseTime + 30 / (60 / 3.6), 1e-9);

  let done2 = advanceTo(second, 20);
  for (let guard = 0; guard < 20 && done2.pause?.reason !== 'throwComplete'; guard += 1) {
    done2 = advanceTo(resumeSimulation(done2.state), 20);
  }
  assert.equal(done2.pause?.reason, 'throwComplete');
  assert.equal(done2.state.ballOwner, '1b');
  closeTo(done2.pause!.time, plan2.arriveTime, 1e-9);
});

test('两段传球：暂停点安排跑者返回，且两种推进方式一致', () => {
  const run = (small: boolean) => {
    let state = twoThrowBase();
    state = issueThrowCommand(state, { receiverId: 'ss', receivePoint: vec2(0, 0) });
    const first = advanceTo(state, 10);
    assert.equal(first.pause?.reason, 'throwComplete');

    // 传球暂停点：跑者返回本垒（正式接口；本垒为初始片段起点）
    const basesHome = baseCoordinates(first.state.field).home;
    const homeVisit = {
      base: 'home' as const,
      segmentIndex: 0,
      progress: 0,
      stageCommandId: first.state.runners[0].commandId,
      position: basesHome,
    };
    const withReturn = issueRunnerReturnToVisit(first.state, 'batter', homeVisit, first.state.time);
    assert.ok(withReturn.state.runners[0].returning);

    const second = issueThrowCommand(withReturn.state, { receiverId: '1b', receivePoint: vec2(30, 0) });
    state = second;

    for (let guard = 0; guard < 4000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const target = small ? Math.min(state.time + 0.1, 40) : 40;
      const result = advanceTo(state, target);
      state = result.state;
      if (result.pause?.reason === 'throwComplete' && state.ballOwner === '1b') break;
      if (state.time >= 40 - 1e-9) break;
    }
    const ball = ballStateAt(state.ball!, state.time).position;
    return {
      time: round6(state.time),
      owner: state.ballOwner,
      ball: [round6(ball.x), round6(ball.y)],
      runners: state.runners.map((runner) => {
        const p = runnerPositionAt(runner, state.time);
        return [round6(p.x), round6(p.y), runner.command];
      }),
      fielders: state.fielders.map((fielder) => {
        const p = fielderPositionAt(fielder, state.time);
        return [fielder.id, round6(p.x), round6(p.y)];
      }),
      reported: [...state.reportedEvents].sort(),
    };
  };

  const continuous = run(false);
  assert.equal(continuous.owner, '1b');
  assert.deepEqual(run(true), continuous, '0.1 s 分段一致');
});
// ---------------------------------------------------------------- M3-C 两段传球：释放延迟

test('两段传球：接应者已到位、原地传球时释放延迟为 0.8 s', () => {
  const base = twoThrowBase();
  const t0 = base.time;
  const first = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(10, 10) });
  const plan1 = first.throw!.plan;
  closeTo(plan1.releaseTime, t0 + 0.8, 1e-9, '准备 0.2+0.3+0.3');
  closeTo(plan1.arriveTime, plan1.releaseTime + Math.hypot(10, 10) / (60 / 3.6), 1e-9);

  let done1 = advanceTo(first, 10);
  for (let guard = 0; guard < 20 && done1.pause?.reason !== 'throwComplete'; guard += 1) {
    done1 = advanceTo(resumeSimulation(done1.state), 10);
  }
  assert.equal(done1.state.ballOwner, 'ss');
  const arrive1 = done1.pause!.time;

  const second = issueThrowCommand(done1.state, { receiverId: '1b', receivePoint: vec2(20, 10) });
  const plan2 = second.throw!.plan;
  closeTo(plan2.releaseTime, arrive1 + 0.8, 1e-9, '第二段同样收取换手与准备');
  closeTo(plan2.arriveTime, plan2.releaseTime + 10 / (60 / 3.6), 1e-9);
});
// ---------------------------------------------------------------- M3-C 两段完整流程

interface TwoSegSnapshot {
  time: number;
  owner: string | null;
  ball: [number, number];
  fielders: [string, number, number, number, number, number][];
  runners: [string, number, number, string, boolean][];
  events: string[];
  reported: string[];
  seg2Arrive: number;
  pauseAt: number | null;
}

function serializableState(state: AdvanceState) {
  return JSON.parse(JSON.stringify(state)) as unknown;
}

function collectDiffs(a: unknown, b: unknown, path: string, out: string[]): void {
  if (typeof a === 'number' && typeof b === 'number') {
    if (!(Math.abs(a - b) <= 1e-9)) out.push(`${path}: ${a} vs ${b} (Δ ${Math.abs(a - b)})`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      out.push(`${path}: array shape differs`);
      return;
    }
    if (a.length !== b.length) out.push(`${path}: length ${a.length} vs ${b.length}`);
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      collectDiffs(a[index], b[index], `${path}[${index}]`, out);
    }
    return;
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      collectDiffs(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
        out,
      );
    }
    return;
  }
  if (a !== b) out.push(`${path}: ${String(a)} vs ${String(b)}`);
}

function runTwoSegment(drive: 'continuous' | 'small' | 'paused') {
  let state = twoThrowBase();
  const events: string[] = [];
  let pausedOnce = false;
  let pauseAt: number | null = null;
  let seg2Arrive = 0;
  let otherStart: Vec2 | null = null;

  const recordRegistered = (result: ReturnType<typeof advanceTo>) => {
    for (const event of result.registered) {
      events.push(`registered|${event.kind}|${event.entityId}|${round6(event.time)}|${event.id}`);
    }
  };
  const recordPause = (pause: NonNullable<ReturnType<typeof advanceTo>['pause']>) => {
    for (const event of pause.pauseEvents) {
      events.push(`pause|${event.kind}|${event.entityId}|${round6(event.time)}|${event.id}`);
    }
  };
  const pump = (target: number, stopOn: 'throwComplete') => {
    for (let guard = 0; guard < 4000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const step = drive === 'small' ? 0.1 : Math.max(0, target - state.time);
      const result = advanceTo(state, Math.min(state.time + step, target));
      recordRegistered(result);
      if (result.pause && result.pause.reason !== 'paused') {
        recordPause(result.pause);
        state = result.state;
        if (result.pause.reason === stopOn) return true;
        continue;
      }
      state = result.state;
      if (state.time >= target - 1e-9) return false;
    }
    throw new Error('推进未在保护步数内完成');
  };

  state = issueThrowCommand(state, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  if (!pump(10, 'throwComplete')) throw new Error('第一段未完成');
  const seg1State = serializableState(state);

  // 段间：调整第四守备 2b 的未来目标（1b 留给第二段接应）
  const t1 = state.time;
  const positionsBefore = state.fielders.map((fielder) => fielderPositionAt(fielder, state.time));
  state = issueFielderTarget(state, '2b', vec2(18, 30));
  assert.equal(state.time, t1, '安排守备不改时间');
  collectDiffs(
    state.fielders.map((fielder) => fielderPositionAt(fielder, state.time)),
    positionsBefore,
    'fielderPositions',
    [],
  );
  otherStart = fielderPositionAt(state.fielders.find((fielder) => fielder.id === '2b')!, state.time);

  // 段间：跑者返回（访问记录，真实本垒）
  const traveled = recordTraveledSegment(state.runners[0], state.time).traveledSegments;
  const visit = findVisitedBases(traveled, state.field).visits.find((entry) => entry.base === 'home');
  assert.ok(visit, '访问记录中应有本垒');
  const runnerBefore = runnerPositionAt(state.runners[0], state.time);
  state = issueRunnerReturnToVisit(state, 'batter', visit!, state.time).state;
  assert.equal(state.time, t1, '安排返回不改时间');
  closeTo(distance(runnerPositionAt(state.runners[0], state.time), runnerBefore), 0, 1e-12);

  // 段间：指定第二段接应点
  const second = issueThrowCommand(state, { receiverId: '1b', receivePoint: vec2(30, 0) });
  seg2Arrive = second.throw!.plan.arriveTime;
  assert.equal(second.time, t1, '安排第二段不改时间');
  state = second;

  if (drive === 'paused') {
    pauseAt = seg2Arrive - 0.05;
    pump(pauseAt, 'throwComplete');
    closeTo(state.time, pauseAt, 1e-9, '准确到达预定暂停时刻');
    assert.notEqual(state.ballOwner, '1b', '暂停时传球尚未完成');
    const frozen = { ...state, paused: true };
    const during = advanceTo(frozen, frozen.time + 5);
    assert.equal(during.pause?.reason, 'paused', '暂停确实执行');
    assert.deepEqual(during.state, frozen, '暂停中完整状态不变');
    pausedOnce = true;
    state = resumeSimulation(during.state);
  }
  if (!pump(seg2Arrive + 30, 'throwComplete')) throw new Error('第二段未完成');
  assert.equal(pausedOnce, drive === 'paused', '暂停分支必须执行');
  assert.equal(state.ballOwner, '1b');

  const ids = events.map((event) => event.split('|')[4]);
  assert.equal(new Set(ids).size, ids.length, '原始事件列表不重复');
  const throwEvents = events.filter((event) => event.startsWith('pause|throwComplete|') || event.startsWith('registered|throwComplete|'));
  assert.equal(throwEvents.length, 2, '两段各完成一次');
  assert.notEqual(throwEvents[0].split('|')[4], throwEvents[1].split('|')[4], '事件 ID 不同');

  // 第二段期间第四守备按速度移动
  const other = state.fielders.find((fielder) => fielder.id === '2b')!;
  const otherNow = fielderPositionAt(other, state.time);
  assert.ok(distance(otherNow, otherStart!) > 1e-6, '第四守备在第二段期间移动');

  return {
    seg1State,
    state: serializableState(state),
    events,
    seg2Arrive: round6(seg2Arrive),
    pauseAt: pauseAt === null ? null : round6(pauseAt),
  };
}

test('两段完整流程：完整状态与事件在三种驱动下逐字段一致', () => {
  const strip = ({ pauseAt, ...rest }: ReturnType<typeof runTwoSegment>) => rest;
  const continuous = runTwoSegment('continuous');
  for (const drive of ['small', 'paused'] as const) {
    const other = runTwoSegment(drive);
    const diffs: string[] = [];
    collectDiffs(strip(other), strip(continuous), 'run', diffs);
    assert.deepEqual(diffs, [], `${drive} 与连续推进差异：\n${diffs.join('\n')}`);
  }
});
// ---------------------------------------------------------------- M3-D1 产品跑者入口

function pausedRunner(path: ArcPath, time: number, field = fieldOf()) {
  const runner = createRunnerBody({ id: 'r1', path, speed: 5 });
  return createAdvanceState({ runners: [runner], field, paused: true, time });
}

test('跑者入口：曲线到中间垒前安排下一垒停，精确停垒后继续到第二垒', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const curve = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const hits = basesOnPath(curve, field);
  const firstHit = hits.find((hit) => hit.base === 'first')!;
  assert.ok(firstHit, '曲线必须经过中间垒');

  let state = pausedRunner(curve, 0);
  state = stopAtNextBase(state, 'r1');
  closeTo(state.runners[0].limitProgress, firstHit.progress, 1e-6, '截断到中间垒');
  assert.equal(state.runners[0].path.length, curve.length, '保留原曲线几何');

  const leg1 = advanceTo(resumeSimulation(state), 100);
  assert.equal(leg1.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(leg1.state.runners[0], leg1.pause!.time), bases.first), 0, 1e-6);
  closeTo(leg1.pause!.time, firstHit.progress / 5, 1e-6);

  const continued = continueAtPause(leg1.state, 'r1');
  closeTo(continued.runners[0].limitProgress, curve.length, 1e-9, '继续到原终点');
  const leg2 = advanceTo(resumeSimulation(continued), 200);
  assert.equal(leg2.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(leg2.state.runners[0], leg2.pause!.time), bases.second), 0, 1e-6);

  const repeat = advanceTo(resumeSimulation(leg2.state), leg2.pause!.time + 1);
  const arrivals = repeat.pause?.pauseEvents.filter((event) => event.kind === 'runnerArrived') ?? [];
  assert.equal(arrivals.length, 0, '到垒事件不重复');
});

test('跑者入口：中途 hold → 等待不动 → continue 沿剩余路线到一垒', () => {
  let state = twoThrowBase();
  state = issueThrowCommand(state, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  let pause = advanceTo(state, 10);
  for (let guard = 0; guard < 20 && pause.pause?.reason !== 'throwComplete'; guard += 1) {
    pause = advanceTo(resumeSimulation(pause.state), 10);
  }
  const t = pause.state.time;
  const progress = runnerProgressAt(pause.state.runners[0], t);
  let held = holdAtPause(pause.state, 'batter');
  assert.equal(held.runners[0].command, 'hold');

  const waited = advanceTo(resumeSimulation(held), t + 2).state;
  closeTo(runnerProgressAt(waited.runners[0], waited.time), progress, 1e-9, '等待不加路程');

  const continued = continueAtPause(pauseSimulation(waited), 'batter');
  assert.equal(continued.runners[0].command, 'run');
  const done = advanceTo(resumeSimulation(continued), t + 20);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), baseCoordinates(fieldOf()).first), 0, 1e-6);
});

test('跑者入口：曲线切换合法直线不瞬移，非法操作被拒绝', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const curve = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });
  const state = pausedRunner(curve, 1);
  const before = runnerPositionAt(state.runners[0], state.time);

  const switched = retargetToBase(state, 'r1', 'first', 'direct');
  closeTo(distance(runnerPositionAt(switched.runners[0], switched.time), before), 0, 1e-12, '换线不瞬移');
  closeTo(distance(switched.runners[0].path.pointAt(0), before), 0, 1e-12);

  const done = advanceTo(resumeSimulation(switched), 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.first), 0, 1e-6);

  assert.throws(() => retargetToBase(state, 'r1', 'second', 'direct'), /只能冲向下一垒/);
  assert.throws(() => retargetToBase(state, 'r1', 'third', 'twoBag'), RangeError);
  assert.throws(() => retargetToBase(state, 'r1', 'first', 'weird' as never), /未知的换线路线/);
  const running = { ...state, paused: false };
  assert.throws(() => stopAtNextBase(running, 'r1'), /只能在暂停时安排/);
  assert.throws(() => holdAtPause(running, 'r1'), /只能在暂停时安排/);
  assert.throws(() => continueAtPause(state, 'r1'), /未停下/);
});

test('跑者入口：两垒曲线经过中间垒产生一次 runnerPassedBase，不暂停', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: line, speed: 5 })],
    field,
    paused: true,
    time: 0,
  });
  const twoBag = retargetToBase(state, 'r1', 'second', 'twoBag');
  const drive = advanceTo(resumeSimulation(twoBag), 200);
  assert.equal(drive.pause?.reason, 'runnerArrived');
  const passed = drive.registered.filter((event) => event.kind === 'runnerPassedBase');
  assert.equal(passed.length, 1, '中间垒只记一次');
  closeTo(
    distance(runnerPositionAt(drive.state.runners[0], drive.pause!.time), bases.second),
    0,
    1e-6,
  );
  const again = advanceTo(resumeSimulation(drive.state), drive.pause!.time + 0.001);
  assert.equal(again.registered.filter((event) => event.kind === 'runnerPassedBase').length, 0, '不重复');
});

test('跑者入口：截止在中间垒之前时 registered 不含未来通过事件', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: line, speed: 5 })],
    field,
    paused: true,
    time: 0,
  });
  const twoBag = retargetToBase(state, 'r1', 'second', 'twoBag');
  const hit = basesOnPath(twoBag.runners[0].path, field).find((entry) => entry.base === 'first')!;
  const beforeTime = (hit.progress / 5) * 0.5;

  const early = advanceTo(resumeSimulation(twoBag), beforeTime);
  assert.equal(
    early.registered.filter((event) => event.kind === 'runnerPassedBase').length,
    0,
    '尚未经过中间垒，不得提前报告',
  );

  const crossed = advanceTo(resumeSimulation(early.state), (hit.progress / 5) + 0.001);
  assert.equal(
    crossed.registered.filter((event) => event.kind === 'runnerPassedBase').length,
    1,
    '刚越过只报一次',
  );
});
test('跑者入口：runnerPassedBase 在三种驱动下合并后一致', () => {
  const run = (mode: 'continuous' | 'small' | 'paused') => {
    const field = fieldOf();
    const line = linePath(baseCoordinates(field).home, baseCoordinates(field).first);
    let state = createAdvanceState({
      runners: [createRunnerBody({ id: 'r1', path: line, speed: 5 })],
      field,
      paused: true,
      time: 0,
    });
    state = retargetToBase(state, 'r1', 'second', 'twoBag');
    state = resumeSimulation(state);

    const seen = new Map<string, string>();
    let pauseTime = 0;
    let pausedOnce = false;

    if (mode === 'paused') {
      const mid = advanceTo(state, 1);
      assert.equal(mid.pause, null);
      closeTo(mid.state.time, 1, 1e-9);
      const frozen = { ...mid.state, paused: true };
      const during = advanceTo(frozen, frozen.time + 1);
      assert.equal(during.pause?.reason, 'paused');
      assert.deepEqual(during.state, frozen);
      pausedOnce = true;
      state = resumeSimulation(during.state);
    }
    assert.equal(pausedOnce, mode === 'paused');

    for (let guard = 0; guard < 4000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const target = mode === 'small' ? Math.min(state.time + 0.1, 200) : 200;
      const result = advanceTo(state, target);
      for (const event of result.registered) {
        if (event.kind === 'runnerPassedBase') seen.set(event.id, `${event.entityId}|${round6(event.time)}`);
      }
      state = result.state;
      if (result.pause?.reason === 'runnerArrived') {
        pauseTime = round6(result.pause.time);
        break;
      }
      if (state.time >= 200 - 1e-9) break;
    }
    return { pauseTime, passed: [...seen.entries()].sort() };
  };

  const continuous = run('continuous');
  assert.equal(continuous.passed.length, 1, '恰有一次中间垒通过');
  assert.deepEqual(run('small'), continuous);
  assert.deepEqual(run('paused'), continuous);
});
test('跑者入口：中间垒通过与他跑者到达同刻时，registered 与 pauseEvents 各一次', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);

  // 先算出中间垒通过时刻
  const probe = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: line, speed: 5 })],
    field,
    paused: true,
    time: 0,
  });
  const twoBag = retargetToBase(probe, 'r1', 'second', 'twoBag');
  const hit = basesOnPath(twoBag.runners[0].path, field).find((entry) => entry.base === 'first')!;
  const passTime = hit.progress / 5;

  // 第二跑者恰好同一刻到达
  const otherPath = linePath(vec2(-40, 0), vec2(-40, 40));
  const other = createRunnerBody({
    id: 'r2',
    path: otherPath,
    speed: otherPath.length / passTime,
  });

  const state = createAdvanceState({
    runners: [twoBag.runners[0], other],
    field,
    paused: true,
    time: 0,
  });
  const drive = advanceTo(resumeSimulation({ ...state, runners: [twoBag.runners[0], other], paused: false }), passTime + 0.5);

  assert.ok(drive.pause, '应有到达暂停');
  closeTo(drive.pause!.time, passTime, 1e-6);
  const passed = drive.registered.filter((event) => event.kind === 'runnerPassedBase');
  const arrivals = drive.pause!.pauseEvents.filter((event) => event.kind === 'runnerArrived');
  assert.equal(passed.length, 1, '通过事件各一次');
  assert.equal(arrivals.length, 1, '到达事件各一次');
  assert.equal(arrivals[0].entityId, 'r2');
});

test('跑者入口：停垒后 continue 恢复剩余路线，真正终点才拒绝', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const curve = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 5 });

  let state = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path: curve, speed: 5 })],
    field,
    paused: true,
    time: 0,
  });
  state = stopAtNextBase(state, 'r1');
  const leg = advanceTo(resumeSimulation(state), 100);
  assert.equal(leg.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(leg.state.runners[0], leg.pause!.time), bases.first), 0, 1e-6);

  // 到中间垒（计划 limit）但原路线还有剩余：continue 应继续到终点
  const held = holdAtPause(leg.state, 'r1');
  const continued = continueAtPause(held, 'r1');
  closeTo(continued.runners[0].limitProgress, curve.length, 1e-9);
  const done = advanceTo(resumeSimulation(continued), 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.second), 0, 1e-6);

  // 真正到达原路线终点后：continue 拒绝，retarget 合法
  const atEnd = holdAtPause(done.state, 'r1');
  assert.throws(() => continueAtPause(atEnd, 'r1'), /已到原路线终点/);
  const retargeted = retargetToBase(atEnd, 'r1', 'third', 'direct');
  const reach = advanceTo(resumeSimulation(retargeted), 100);
  assert.equal(reach.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(reach.state.runners[0], reach.pause!.time), bases.third), 0, 1e-6);
});
// ---------------------------------------------------------------- M3-D2 返回中改目标

const B = fieldOf().baseDistance;

function straightChain() {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const a = linePath(bases.home, bases.first);
  const b = linePath(bases.first, bases.second);
  return {
    field,
    bases,
    chain: [
      { stageCommandId: 'r1#0', path: a, fromProgress: 0, toProgress: a.length },
      { stageCommandId: 'r1#1', path: b, fromProgress: 0, toProgress: b.length },
    ],
    path: b,
  };
}

test('返回改目标：二垒回一垒途中改回本垒，时间按原弧长', () => {
  const { field, bases, chain, path } = straightChain();
  const atSecond = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path, speed: 5, startProgress: path.length, limitProgress: path.length, commandId: 'r1#1', traveledSegments: chain })],
    field,
    paused: true,
    time: 0,
  });

  let state = returnToBaseAtPause(atSecond, 'r1', 'first');
  closeTo(state.runners[0].limitProgress, B, 1e-6, '回一垒长度 = 垒间距');
  const half = advanceTo(resumeSimulation(state), B / 5 / 2).state;
  const beforePos = runnerPositionAt(half.runners[0], half.time);

  const changed = returnToBaseAtPause(pauseSimulation(half), 'r1', 'home');
  closeTo(distance(runnerPositionAt(changed.runners[0], changed.time), beforePos), 0, 1e-12, '改目标不瞬移');
  closeTo(changed.runners[0].limitProgress, B / 2 + B, 1e-6, '剩余 = 半段 + 一垒到本垒');

  const done = advanceTo(resumeSimulation(changed), 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.home), 0, 1e-6);
  closeTo(done.pause!.time - changed.time, (B / 2 + B) / 5, 1e-6, '按弧长/原速度');
});

test('返回改目标：回本垒途中改停一垒；越过一垒后选一垒拒绝', () => {
  const { field, bases, chain, path } = straightChain();
  const atSecond = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path, speed: 5, startProgress: path.length, limitProgress: path.length, commandId: 'r1#1', traveledSegments: chain })],
    field,
    paused: true,
    time: 0,
  });

  let state = returnToBaseAtPause(atSecond, 'r1', 'home');
  // 走到距本垒 B/2 处（已越过一垒）
  const passedFirstTime = (B + B / 2) / 5;
  const mid = advanceTo(resumeSimulation(state), passedFirstTime).state;
  assert.ok(distance(runnerPositionAt(mid.runners[0], mid.time), bases.first) > 1e-6, '已越过一垒');

  assert.throws(() => returnToBaseAtPause(pauseSimulation(mid), 'r1', 'first'), /已越过|未访问过/);

  // 未越过时改停一垒
  const early = advanceTo(resumeSimulation(state), (B / 2) / 5).state;
  const changed = returnToBaseAtPause(pauseSimulation(early), 'r1', 'first');
  closeTo(changed.runners[0].limitProgress, B / 2, 1e-6, '回到一垒剩余半段');
  const done = advanceTo(resumeSimulation(changed), 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.first), 0, 1e-6);
});

test('返回改目标：返回中 hold 后改目标；完成后可重新前进', () => {
  const { field, bases, chain, path } = straightChain();
  const atSecond = createAdvanceState({
    runners: [createRunnerBody({ id: 'r1', path, speed: 5, startProgress: path.length, limitProgress: path.length, commandId: 'r1#1', traveledSegments: chain })],
    field,
    paused: true,
    time: 0,
  });

  let state = returnToBaseAtPause(atSecond, 'r1', 'first');
  const part = advanceTo(resumeSimulation(state), B / 10).state;
  const held = holdAtPause(pauseSimulation(part), 'r1');
  assert.equal(held.runners[0].command, 'hold');

  const changed = returnToBaseAtPause(held, 'r1', 'home');
  assert.equal(changed.runners[0].returning, true);
  const done = advanceTo(resumeSimulation(changed), 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.home), 0, 1e-6);

  // 完成后重新前进
  const next = retargetToBase({ ...done.state, paused: true }, 'r1', 'first', 'direct');
  const walk = advanceTo(resumeSimulation(next), 100);
  assert.equal(walk.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(walk.state.runners[0], walk.pause!.time), bases.first), 0, 1e-6);
});

test('返回改目标：提前离垒首次返回；非法目标与运行中拒绝且状态不变', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const state = createAdvanceState({
    runners: [
      createRunnerBody({
        id: 'r1',
        path: line,
        speed: 5,
        startProgress: 5,
        limitProgress: line.length,
        traveledSegments: [{ stageCommandId: 'r1#0', path: line, fromProgress: 0, toProgress: 5 }],
      }),
    ],
    field,
    paused: true,
    time: 0,
  });

  const returned = returnToBaseAtPause(state, 'r1', 'home');
  closeTo(returned.runners[0].limitProgress, 5, 1e-6);
  const done = advanceTo(resumeSimulation(returned), 100);
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.home), 0, 1e-6);
  closeTo(done.pause!.time, 1, 1e-6);

  const snapshot = JSON.parse(JSON.stringify(state));
  assert.throws(() => returnToBaseAtPause({ ...state, paused: false }, 'r1', 'home'), /暂停时/);
  assert.throws(() => returnToBaseAtPause(state, 'r1', 'second'), /未访问过/);
  assert.throws(() => returnToBaseAtPause(state, 'r1', 'unknown' as never), RangeError);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), snapshot, '拒绝后状态完整不变');
});

test('返回改目标：三驱动（连续/0.1/真实暂停）一致', () => {
  const run = (drive: 'continuous' | 'small' | 'paused') => {
    const { field, chain, path } = straightChain();
    const atSecond = createAdvanceState({
      runners: [createRunnerBody({ id: 'r1', path, speed: 5, startProgress: path.length, limitProgress: path.length, commandId: 'r1#1', traveledSegments: chain })],
      field,
      paused: true,
      time: 0,
    });
    let state = resumeSimulation(returnToBaseAtPause(atSecond, 'r1', 'home'));
    let pausedOnce = false;

    if (drive === 'paused') {
      const mid = advanceTo(state, 0.3);
      assert.equal(mid.pause, null);
      closeTo(mid.state.time, 0.3, 1e-9);
      const frozen = { ...mid.state, paused: true };
      const during = advanceTo(frozen, frozen.time + 1);
      assert.equal(during.pause?.reason, 'paused');
      assert.deepEqual(during.state, frozen);
      pausedOnce = true;
      state = resumeSimulation(during.state);
    }

    for (let guard = 0; guard < 4000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      const target = drive === 'small' ? Math.min(state.time + 0.1, 100) : 100;
      const result = advanceTo(state, target);
      if (result.pause?.reason === 'runnerArrived') {
        return {
          pausedOnce,
          time: round6(result.pause.time),
          position: [round6(runnerPositionAt(result.state.runners[0], result.pause.time).x), round6(runnerPositionAt(result.state.runners[0], result.pause.time).y)],
        };
      }
      state = result.state;
      if (state.time >= 100 - 1e-9) break;
    }
    throw new Error('未到达垒包');
  };

  const strip = ({ pausedOnce, ...rest }: ReturnType<typeof run>) => rest;
  const continuous = run('continuous');
  closeTo(continuous.time, (B * 2) / 5, 1e-6, '二垒到本垒 = 2B/5');
  assert.deepEqual(strip(run('small')), strip(continuous));
  assert.deepEqual(strip(run('paused')), strip(continuous));
});

test('返回改目标：提前离垒首次返回使用准备期记录（3 m，t=0 直接返回）', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const runner = createRunnerBody({
    id: 'r1',
    path: line,
    speed: 5,
    startProgress: 3,
    recordLeadOff: true,
  });
  assert.equal(runner.traveledSegments.length, 1, '准备期离垒段自动记录');
  closeTo(runner.traveledSegments[0].toProgress, 3, 1e-9);

  const state = createAdvanceState({ runners: [runner], field, paused: true, time: 0 });
  const returned = returnToBaseAtPause(state, 'r1', 'home');
  closeTo(returned.runners[0].limitProgress, 3, 1e-9);
  const done = advanceTo(resumeSimulation(returned), 100);
  assert.equal(done.pause?.reason, 'runnerArrived');
  closeTo(done.pause!.time, 3 / 5, 1e-6, '耗时 = 离垒距离 / 速度');
  closeTo(distance(runnerPositionAt(done.state.runners[0], done.pause!.time), bases.home), 0, 1e-6);
});
test('返回改目标回归：返回后再前进 5 m，再返回本垒的剩余弧长正确', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const curve = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 0.3 * field.baseDistance });
  const firstHit = basesOnPath(curve, field).find((entry) => entry.base === 'first')!;
  const curveToFirst = firstHit.progress;

  const atSecond = createAdvanceState({
    runners: [
      createRunnerBody({
        id: 'r1',
        path: curve,
        speed: 5,
        startProgress: curve.length,
        limitProgress: curve.length,
        traveledSegments: [{ stageCommandId: 'r1#0', path: curve, fromProgress: 0, toProgress: curve.length }],
      }),
    ],
    field,
    paused: true,
    time: curve.length / 5,
  });

  let state = returnToBaseAtPause(atSecond, 'r1', 'first');
  const backToFirst = advanceTo(resumeSimulation(state), 100);
  assert.equal(backToFirst.pause?.reason, 'runnerArrived');
  closeTo(distance(runnerPositionAt(backToFirst.state.runners[0], backToFirst.pause!.time), bases.first), 0, 1e-6);

  let forward = retargetToBase(pauseSimulation(backToFirst.state), 'r1', 'second', 'direct');
  forward = advanceTo(resumeSimulation(forward), backToFirst.pause!.time + 1).state;
  closeTo(
    distance(runnerPositionAt(forward.runners[0], forward.time), bases.first),
    5,
    1e-6,
    '前进 1 秒 = 5 m',
  );

  const again = returnToBaseAtPause(pauseSimulation(forward), 'r1', 'home');
  closeTo(again.runners[0].limitProgress, 5 + curveToFirst, 1e-6, '剩余 = 5 m + 曲线到一垒弧长');
});

test('返回改目标：前进→返回→中途改目标→到垒，三驱动完整状态与事件一致', () => {
  const run = (drive: 'continuous' | 'small' | 'paused') => {
    const field = fieldOf();
    const bases = baseCoordinates(field);
    const curve = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 0.3 * field.baseDistance });
    const atSecond = createAdvanceState({
      runners: [
        createRunnerBody({
          id: 'r1',
          path: curve,
          speed: 5,
          startProgress: curve.length,
          limitProgress: curve.length,
          traveledSegments: [{ stageCommandId: 'r1#0', path: curve, fromProgress: 0, toProgress: curve.length }],
        }),
      ],
      field,
      paused: true,
      time: curve.length / 5,
    });

    let state = returnToBaseAtPause(atSecond, 'r1', 'first');
    state = resumeSimulation(state);
    const events: string[] = [];
    let pausedOnce = false;

    const pump = (target: number) => {
      for (let guard = 0; guard < 4000; guard += 1) {
        if (state.paused) state = resumeSimulation(state);
        const step = drive === 'small' ? 0.1 : Math.max(0, target - state.time);
        const result = advanceTo(state, Math.min(state.time + step, target));
        for (const event of result.registered) {
          events.push(`registered|${event.kind}|${event.entityId}|${round6(event.time)}|${event.id}`);
        }
        if (result.pause && result.pause.reason !== 'paused') {
          for (const event of result.pause.pauseEvents) {
            events.push(`pause|${event.kind}|${event.entityId}|${round6(event.time)}|${event.id}`);
          }
          state = result.state;
          if (result.pause.reason === 'runnerArrived') return;
          continue;
        }
        state = result.state;
        if (state.time >= target - 1e-9) return;
      }
      throw new Error('推进未完成');
    };

    pump(state.time + 1); // 返回途中先走 1 s
    if (drive === 'paused') {
      const frozen = { ...state, paused: true };
      const during = advanceTo(frozen, frozen.time + 1);
      assert.equal(during.pause?.reason, 'paused', '人工暂停确实执行');
      assert.deepEqual(during.state, frozen);
      pausedOnce = true;
      state = resumeSimulation(during.state);
    }
    assert.equal(pausedOnce, drive === 'paused');

    state = returnToBaseAtPause(pauseSimulation(state), 'r1', 'home');
    state = resumeSimulation(state);
    pump(curve.length / 5 + 100);

    return {
      state: JSON.parse(JSON.stringify(state)) as unknown,
      events,
      time: round6(state.time),
    };
  };

  const continuous = run('continuous');
  for (const drive of ['small', 'paused'] as const) {
    const other = run(drive);
    const diffs: string[] = [];
    collectDiffs(other, continuous, 'run', diffs);
    assert.deepEqual(diffs, [], `${drive} 与连续差异：\n${diffs.join('\n')}`);
  }
});
// ---------------------------------------------------------------- M3-E1 到达时间差

function arrivalSetup(options: {
  time?: number;
  progress?: number;
  limit?: number;
  speed?: number;
  startTime?: number;
  command?: 'run' | 'hold';
  ballEta?: number | null;
  receivePoint?: Vec2;
}) {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const speed = options.speed ?? 5;
  const runner = createRunnerBody({
    id: 'r1',
    path: line,
    speed,
    startTime: options.startTime ?? 0,
    startProgress: options.progress ?? 0,
    limitProgress: options.limit ?? line.length,
    command: options.command ?? 'run',
  });
  const throwState =
    options.ballEta === null || options.ballEta === undefined
      ? null
      : {
          throwerId: 'cf',
          receiverId: 'ss',
          plan: {
            startTime: 0,
            throwerMoveTime: 0,
            receiverMoveTime: 0,
            prepTime: 0.5,
            releaseTime: options.ballEta - 0.2,
            flightDuration: 0.2,
            arriveTime: options.ballEta,
            releasePosition: { x: 0, y: 20 },
            receivePoint: options.receivePoint ?? bases.first,
            throwSpeed: 15,
          },
        };
  const state = createAdvanceState({
    runners: [runner],
    field,
    time: options.time ?? 0,
    throw: throwState,
  });
  return { state, bases, lineLength: line.length };
}

test('到达时间差：正负零与起跑延迟独立计算', () => {
  const L = fieldOf().baseDistance;
  const eta = L / 5;

  const positive = compareArrival(arrivalSetup({ ballEta: eta - 1 }).state, 'r1', 'first');
  assert.equal(positive.status, 'ok');
  closeTo(positive.runnerEta!, eta, 1e-9);
  closeTo(positive.delta!, 1, 1e-9, '球先到 delta>0');

  const negative = compareArrival(arrivalSetup({ ballEta: eta + 1 }).state, 'r1', 'first');
  closeTo(negative.delta!, -1, 1e-9, '跑者先到 delta<0');

  const zero = compareArrival(arrivalSetup({ ballEta: eta }).state, 'r1', 'first');
  closeTo(zero.delta!, 0, 1e-9);

  const delayed = compareArrival(arrivalSetup({ startTime: 10, ballEta: 100 }).state, 'r1', 'first');
  closeTo(delayed.runnerEta!, 10 + eta, 1e-9, '含起跑延迟');
});

test('到达时间差：hold / 限停 / 非垒包接应 / 已到垒 / 未知输入', () => {
  const { state, lineLength, bases } = arrivalSetup({ ballEta: 100 });
  assert.equal(compareArrival(state, 'r1', 'second').status, 'route-misses-base');
  assert.equal(compareArrival(state, 'nobody', 'first').status, 'unknown-runner');
  assert.equal(compareArrival(state, 'r1', 'unknown' as never).status, 'invalid-base');

  const held = arrivalSetup({ command: 'hold', ballEta: 100 });
  assert.equal(compareArrival(held.state, 'r1', 'first').status, 'hold-not-at-base');

  const limited = arrivalSetup({ limit: lineLength / 2, ballEta: 100 });
  assert.equal(compareArrival(limited.state, 'r1', 'first').status, 'limit-before-base');

  const mismatch = arrivalSetup({ ballEta: 100, receivePoint: bases.second });
  assert.equal(compareArrival(mismatch.state, 'r1', 'first').status, 'receive-point-mismatch');

  const noThrow = arrivalSetup({ ballEta: null });
  assert.equal(compareArrival(noThrow.state, 'r1', 'first').status, 'no-throw');

  const atBase = arrivalSetup({ progress: lineLength, limit: lineLength, ballEta: 100 });
  const already = compareArrival(atBase.state, 'r1', 'first');
  assert.equal(already.status, 'already-at-base');
  closeTo(already.runnerEta!, 0, 1e-12);
  assert.equal(already.delta, null);
});
test('传球参数来自状态：改变配置影响真实释放/到达，非法值拒绝且外部修改不污染', () => {
  const base = catchState();
  const normal = issueThrowCommand(base, { receiverId: 'ss', receivePoint: vec2(0, 0) });
  const customConfig = { turnTime: 0.3, releaseTime: 0.5, receiveTime: 0.2, pitcherSpeed: 20, otherSpeed: 18 };
  const custom = issueThrowCommand(
    { ...base, throwConfig: { ...base.throwConfig, ...customConfig } },
    { receiverId: 'ss', receivePoint: vec2(0, 0) },
  );
  closeTo(
    custom.throw!.plan.releaseTime - normal.throw!.plan.releaseTime,
    0.2,
    1e-9,
    '出手时间从 0.3 改到 0.5',
  );
  closeTo(custom.throw!.plan.throwSpeed, 18, 1e-9, '其他球员默认速度来自状态');

  assert.throws(
    () => createAdvanceState({ throwConfig: { pitcherSpeed: 100 } }),
    RangeError,
  );
  assert.throws(
    () => createAdvanceState({ curveBandwidth: 1000 }),
    RangeError,
  );

  const source = { ...base.throwConfig };
  const state = createAdvanceState({ throwConfig: source });
  source.turnTime = 2;
  closeTo(state.throwConfig.turnTime, base.throwConfig.turnTime, 1e-12, '独立拷贝');
});
test('到达时间差：同一计划下 ETA 不随当前时刻变化', () => {
  const L = fieldOf().baseDistance;
  const eta = L / 5;
  for (const now of [0, 1, 2, 3]) {
    const result = compareArrival(arrivalSetup({ time: now, ballEta: 100 }).state, 'r1', 'first');
    assert.equal(result.status, 'ok');
    closeTo(result.runnerEta!, eta, 1e-9, `now=${now} ETA 不应变早`);
  }

  for (const now of [1, 4]) {
    const delayed = compareArrival(
      arrivalSetup({ time: now, startTime: 3, ballEta: 100 }).state,
      'r1',
      'first',
    );
    closeTo(delayed.runnerEta!, 3 + eta, 1e-9, `startTime=3, now=${now}`);
  }
});
// ---------------------------------------------------------------- M3-E C18 与产品战术入口

function c18Base(throwConfig?: Record<string, number>) {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const ball = rollBall(vec2(bases.first.x - 3, 0), 0);
  const cf = autoFielder('cf', 'CF', vec2(bases.first.x - 3, 0), 5);
  const ss = autoFielder('ss', 'SS', bases.first, 15);
  const runner = createRunnerBody({
    id: 'batter',
    path: line,
    speed: 5,
    startProgress: line.length - 5,
    limitProgress: line.length,
  });
  const state = createAdvanceState({
    ball,
    fielders: [cf, ss],
    runners: [runner],
    field,
    throwConfig: { otherSpeed: 15, ...(throwConfig ?? {}) },
  });
  let current = state;
  for (let guard = 0; guard < 20; guard += 1) {
    const result = advanceTo(resumeSimulation(current), 5);
    const pending = result.pause?.state.pendingCatch ?? null;
    if (pending) {
      return decideCatch(result.pause!.state, {
        opportunityId: pending.id,
        fielderId: 'cf',
        result: 'catch',
      });
    }
    if (!result.pause) return result.state;
    current = result.state;
  }
  throw new Error('未出现接球机会');
}

test('C18：连续 / 0.1 s / 中途真暂停结果一致', () => {
  const run = (drive: 'continuous' | 'small' | 'paused') => {
    let state = c18Base();
    state = scheduleThrowAtPause(state, { receiverId: 'ss', receivePoint: baseCoordinates(fieldOf()).first });
    state = resumeSimulation(state);
    const events: string[] = [];
    let pausedOnce = false;

    const pump = (target: number) => {
      for (let guard = 0; guard < 2000; guard += 1) {
        if (state.paused) state = resumeSimulation(state);
        const step = drive === 'small' ? 0.1 : Math.max(0, target - state.time);
        const result = advanceTo(state, Math.min(state.time + step, target));
        for (const event of result.registered) {
          events.push(`registered|${event.kind}|${event.entityId}|${round6(event.time)}|${event.id}`);
        }
        if (result.pause && result.pause.reason !== 'paused') {
          for (const event of result.pause.pauseEvents) {
            events.push(`pause|${event.kind}|${event.entityId}|${round6(event.time)}|${event.id}`);
          }
          state = result.state;
          if (result.pause.reason === 'runnerArrived') return;
          continue;
        }
        state = result.state;
        if (state.time >= target - 1e-9) return;
      }
      throw new Error('推进未完成');
    };

    if (drive === 'paused') {
      pump(0.5);
      const frozen = { ...state, paused: true };
      const during = advanceTo(frozen, frozen.time + 1);
      assert.equal(during.pause?.reason, 'paused', '人工暂停确实执行');
      assert.deepEqual(during.state, frozen);
      pausedOnce = true;
      state = resumeSimulation(during.state);
    }
    assert.equal(pausedOnce, drive === 'paused');
    pump(5);
    return { state: JSON.parse(JSON.stringify(state)) as unknown, events };
  };

  const continuous = run('continuous');
  for (const drive of ['small', 'paused'] as const) {
    const other = run(drive);
    const diffs: string[] = [];
    collectDiffs(other, continuous, 'run', diffs);
    assert.deepEqual(diffs, [], `${drive} 与连续差异：\n${diffs.join('\n')}`);
  }
});

test('产品入口：传球期间锁定参与者目标，其他守备可安排；非法输入不改状态', () => {
  let state = c18Base();
  state = scheduleThrowAtPause(state, { receiverId: 'ss', receivePoint: baseCoordinates(fieldOf()).first });
  const snapshot = JSON.parse(JSON.stringify(state));

  assert.throws(() => scheduleThrowAtPause(state, { receiverId: 'cf', receivePoint: baseCoordinates(fieldOf()).first }), /进行中的传球/);
  assert.throws(() => setFielderTargetAtPause(state, 'ss', vec2(10, 10)), /锁定/);
  assert.throws(() => setFielderTargetAtPause(state, 'cf', vec2(10, 10)), /锁定/);
  assert.throws(() => setFielderTargetAtPause(state, 'nobody', vec2(1, 1)), /找不到守备/);
  assert.throws(() => setFielderTargetAtPause(state, 'ss', vec2(Number.NaN, 0)), RangeError);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), snapshot, '拒绝后状态不变');

  const running = { ...state, paused: false };
  assert.throws(() => scheduleThrowAtPause(running, { receiverId: 'ss', receivePoint: baseCoordinates(fieldOf()).first }), /暂停时/);
  assert.throws(() => setFielderTargetAtPause(running, 'ss', vec2(1, 1)), /暂停时/);
});
test('跑者入口：传球完成恰在 0.25 网格时 planPending 正确且网格只做一次', () => {
  const field = fieldOf();
  const ball = rollBall(vec2(0, 0), 0);
  const cf = autoFielder('cf', 'CF', vec2(0, 0), 5);
  const ss = autoFielder('ss', 'SS', vec2(0, 0), 15);
  const state = createAdvanceState({
    ball,
    fielders: [cf, ss],
    field,
    time: 0,
    ballOwner: 'cf',
    receivedThrow: true,
    throwConfig: { otherSpeed: 15 },
  });

  // 接应 3 m / 15 m/s = 0.2；准备 0.5；出手 0.3 → 释放 0.8；飞行 0.2 → 恰 1.0
  const thrown = issueThrowCommand(state, { receiverId: 'ss', receivePoint: vec2(3, 0) });
  closeTo(thrown.throw!.plan.releaseTime, 0.8, 1e-9);
  closeTo(thrown.throw!.plan.arriveTime, 1.0, 1e-9);

  let done = advanceTo(thrown, 5);
  for (let guard = 0; guard < 20 && done.pause?.reason !== 'throwComplete'; guard += 1) {
    done = advanceTo(resumeSimulation(done.state), 5);
  }
  assert.equal(done.pause?.reason, 'throwComplete');
  closeTo(done.pause!.time, 1.0, 1e-9);
  assert.equal(done.state.planPending, true);
  assert.equal(done.state.planEpoch, 3);

  const after = advanceTo(resumeSimulation(done.state), 1.001);
  assert.equal(after.state.planPending, false);
  assert.equal(after.state.planEpoch, 4);
  assert.notEqual(after.pause?.reason, 'throwComplete');
});

test('C18：runnerArrived 与 throwComplete 同刻同批，不自动判出局', () => {
  const field = fieldOf();
  const bases = baseCoordinates(field);
  const line = linePath(bases.home, bases.first);
  const cfPos = vec2(bases.first.x - 3, 0);
  const ssPos = bases.first;
  const speed = 15;

  // 独立预期：Tr = |ss−first|/V，释放 = max(Th+Tt, Tr)+Tw，飞行 = |cf−first|/V
  const tr = distance(ssPos, bases.first) / speed;
  const release = Math.max(0.2 + 0.3, tr) + 0.3;
  const arrive = release + distance(cfPos, bases.first) / speed;
  const runnerSpeed = 5;

  const ball = rollBall(cfPos, 0);
  const cf = autoFielder('cf', 'CF', cfPos, 5);
  const ss = autoFielder('ss', 'SS', ssPos, speed);
  const runner = createRunnerBody({
    id: 'batter',
    path: line,
    speed: runnerSpeed,
    startProgress: line.length - runnerSpeed * arrive,
    limitProgress: line.length,
  });
  const initial = createAdvanceState({
    ball,
    fielders: [cf, ss],
    runners: [runner],
    field,
    throwConfig: { otherSpeed: speed },
  });

  let current = initial;
  let caught: AdvanceState | null = null;
  for (let guard = 0; guard < 20 && caught === null; guard += 1) {
    const result = advanceTo(resumeSimulation(current), 5);
    const pending = result.pause?.state.pendingCatch ?? null;
    if (pending) {
      caught = decideCatch(result.pause!.state, {
        opportunityId: pending.id,
        fielderId: 'cf',
        result: 'catch',
      });
      break;
    }
    if (!result.pause) break;
    current = result.state;
  }
  assert.ok(caught, '必须出现接球机会');

  const scheduled = scheduleThrowAtPause(caught, { receiverId: 'ss', receivePoint: bases.first });
  closeTo(scheduled.throw!.plan.arriveTime, arrive, 1e-9, '独立预期到达时刻');
  assert.equal(scheduled.paused, true);

  const comparison = compareArrival(scheduled, 'batter', 'first');
  assert.equal(comparison.status, 'ok');
  closeTo(comparison.delta!, 0, 1e-9);

  const done = advanceTo(resumeSimulation(scheduled), 5);
  closeTo(done.pause!.time, arrive, 1e-9);
  assert.deepEqual(done.pause!.pauseEvents.map((event) => event.kind), ['throwComplete']);
  assert.ok(done.registered.some((event) => event.kind === 'runnerArrived'), '跑者到位仍登记');
  assert.equal(done.state.ballOwner, 'ss');
  assert.equal(done.state.throw, null);
  closeTo(distance(runnerPositionAt(done.state.runners[0], arrive), bases.first), 0, 1e-6);
});
test('内野有人可处理时外野不向中央收缩，漏接后恢复追球', () => {
  const ball = rollBall(vec2(0,20),0);
  const infielder = createFielderBody({id:'ss',position:'SS',startPosition:vec2(0,20),target:vec2(0,20),speed:5});
  const cf = autoFielder('cf','CF',vec2(0,70));
  const lf = autoFielder('lf','LF',vec2(-30,60));
  const state = createAdvanceState({ball,fielders:[infielder,cf,lf]});
  const planned = planFielders(state);
  assert.deepEqual(planned.fielders.find(f=>f.id==='cf')!.target,vec2(0,70));
  assert.deepEqual(planned.fielders.find(f=>f.id==='lf')!.target,vec2(-30,60));
  const missed = planFielders({...planned,excludedCatch:['ss']});
  assert.ok(missed.fielders.some(f=>f.assignment==='primary'));
});
test('保护手保持球路后方纵深，远侧外野不聚集', () => {
  const ball = rollBall(vec2(-20,55),0);
  const lf = autoFielder('lf','LF',vec2(-22,55));
  const cf = autoFielder('cf','CF',vec2(0,80));
  const rf = autoFielder('rf','RF',vec2(35,65));
  const planned = planFielders(createAdvanceState({ball,fielders:[lf,cf,rf]}));
  const protector = planned.fielders.find(f=>f.id==='cf')!;
  assert.equal(protector.reason,'protect:fly');
  assert.ok(Math.hypot(protector.target.x,protector.target.y)>=79.9);
  assert.ok(protector.target.x < -20 && protector.target.y > 55);
  assert.deepEqual(planned.fielders.find(f=>f.id==='rf')!.target,vec2(35,65));
  assert.deepEqual(fielderPositionAt(protector,0),vec2(0,80));
});

test('长传衰减：解析时间、半程位置与关掉衰减一致', () => {
  const input = {throwerPosition:vec2(0,0),receiverPosition:vec2(0,60),receivePoint:vec2(0,60),startTime:0,throwerSpeed:5,receiverSpeed:5,throwSpeed:20,hasReceived:true,decayStart:20,decayRate:.05};
  const plan = planThrow(input);
  // 0–20m=1秒，20–60m的平均逆速为2/20，因此额外4秒。
  closeTo(plan.flightDuration,5,1e-10);
  closeTo(throwFlightAt(plan,plan.releaseTime+2.5).position.y,40,1e-9);
  closeTo(throwFlightAt(plan,plan.arriveTime).position.y,60,1e-9);
  closeTo(planThrow({...input,decayRate:0}).flightDuration,3,1e-10);
  assert.throws(()=>planThrow({...input,decayRate:-.01}),RangeError);
  const leg=planThrow({...input,receiverPosition:vec2(0,30),receivePoint:vec2(0,30)});
  assert.ok(2*(leg.arriveTime-leg.startTime)<plan.arriveTime-plan.startTime,'该长传案例两段含额外处理仍更快');
});
test('传二垒投手后方保护，二传一捕手补位，不瞬移且保留手工目标', () => {
  const field=fieldOf(), bases=baseCoordinates(field);
  const cf=autoFielder('cf','CF',vec2(0,80)), ss=autoFielder('ss','SS',bases.second);
  const pitcher=createFielderBody({id:'p',position:'P',targetKind:'auto',startPosition:vec2(0,18),target:vec2(0,18),speed:5});
  let state=createAdvanceState({field,ball:rollBall(vec2(0,80),0),ballOwner:'cf',fielders:[cf,ss,pitcher]});
  const first=issueThrowCommand(state,{receiverId:'ss',receivePoint:bases.second});
  const backup=first.fielders.find(f=>f.id==='p')!;
  assert.equal(backup.reason,'throw:backup');assert.ok(backup.target.y<bases.second.y);
  assert.deepEqual(fielderPositionAt(backup,0),vec2(0,18));
  state={...state,fielders:[cf,ss,{...pitcher,targetKind:'manual'}]};
  assert.deepEqual(issueThrowCommand(state,{receiverId:'ss',receivePoint:bases.second}).fielders[2].target,pitcher.target);
  const catcher=createFielderBody({id:'c',position:'C',targetKind:'auto',startPosition:vec2(0,-2),target:vec2(0,-2),speed:5});
  const firstBase=createFielderBody({id:'1b',position:'1B',startPosition:bases.first,target:bases.first,speed:5});
  const second=createAdvanceState({field,ball:rollBall(bases.second,0),ballOwner:'ss',fielders:[ss,firstBase,catcher]});
  const next=issueThrowCommand(second,{receiverId:'1b',receivePoint:bases.first});
  assert.equal(next.fielders[2].reason,'throw:backup');assert.ok(next.fielders[2].target.x>bases.first.x);
  assert.deepEqual(fielderPositionAt(next.fielders[2],0),vec2(0,-2));
});

import './training-rules.test';
import './play-status.test';
import './rundown-beta31.test';
import './rundown-beta32.test';
import './phase-a-tactics.test';
import './bounce-model.test';

// M3 核心独立验收用例（由 simulation.test.ts 引入，随 npm run test:sim 执行）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates, distance } from '../src/domain/geometry';
import {
  ballWorldPositionAt,
  createAdvanceState,
  createFielderBody,
  createRunnerBody,
  fielderPositionAt,
  resumeSimulation,
  runnerPositionAt,
  type AdvanceState,
} from '../src/simulation/advance';
import { linePath, twoBagPath } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { returnToBaseAtPause } from '../src/simulation/returnCommand';
import {
  basesOnPath,
  continueAtPause,
  holdAtPause,
  retargetToBase,
  stopAtNextBase,
} from '../src/simulation/runnerControl';
import { buildGroundRoll } from '../src/simulation/motion';
import { createGroundBall } from '../src/simulation/ball';
import { decideCatch } from '../src/simulation/catch';
import { compareArrival } from '../src/simulation/arrival';
import { scheduleThrowAtPause, setFielderTargetAtPause } from '../src/simulation/tacticalCommands';

const bases = baseCoordinates(DEFAULT_FIELD);
const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const pausedState = (state: AdvanceState): AdvanceState => ({
  ...state,
  paused: true,
  pauseReason: 'manual',
});
const driveToArrival = (state: AdvanceState): AdvanceState => {
  let current = state;
  for (let guard = 0; guard < 100; guard += 1) {
    const result = advanceTo(resumeSimulation(current), current.time + 100);
    current = result.state;
    if (result.pause?.reason === 'runnerArrived') return current;
  }
  throw new Error('arrival timeout');
};

const curve = twoBagPath(bases.home, bases.first, bases.second, {
  bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
});
const firstCurveProgress = basesOnPath(curve, DEFAULT_FIELD).find((hit) => hit.base === 'first')!.progress;
const curveArrival = firstCurveProgress / 5;

test('M3 验收：同刻事件消费 ID 唯一', () => {
  const r2 = createRunnerBody({
    id: 'r2',
    path: linePath(bases.home, bases.first),
    speed: DEFAULT_FIELD.baseDistance / curveArrival,
  });
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    runners: [createRunnerBody({ id: 'r1', path: curve, speed: 5 }), r2],
  });
  const result = advanceTo(state, curveArrival + 0.1);
  assert.equal(new Set(result.state.reportedEvents).size, result.state.reportedEvents.length);
});

test('M3 验收：中间垒通过事件只报一次（不预先去重）', () => {
  for (const step of [0.1, 100]) {
    let state = createAdvanceState({
      field: DEFAULT_FIELD,
      runners: [createRunnerBody({ id: 'r1', path: curve, speed: 5 })],
    });
    const events: { kind: string; id: string }[] = [];
    for (let guard = 0; guard < 1000; guard += 1) {
      const result = advanceTo(state, state.time + step);
      events.push(...result.registered);
      state = result.state;
      if (result.pause?.reason === 'runnerArrived') break;
      if (state.paused) state = resumeSimulation(state);
      assert.ok(guard < 999);
    }
    assert.equal(events.filter((event) => event.kind === 'runnerPassedBase').length, 1);
    assert.equal(new Set(state.reportedEvents).size, state.reportedEvents.length);
  }
});

test('M3 验收：停在中间垒后 hold→continue 继续推进', () => {
  let state = stopAtNextBase(
    pausedState(
      createAdvanceState({
        field: DEFAULT_FIELD,
        runners: [createRunnerBody({ id: 'r1', path: curve, speed: 5 })],
      }),
    ),
    'r1',
  );
  state = driveToArrival(state);
  state = holdAtPause(state, 'r1');
  state = continueAtPause(state, 'r1');
  const result = advanceTo(resumeSimulation(state), state.time + 0.2);
  const position = runnerPositionAt(result.state.runners[0], result.state.time);
  assert.ok(Math.hypot(position.x - bases.first.x, position.y - bases.first.y) > 0.1);
});

test('M3 验收：曲线返回改目标保持真实弧长', () => {
  let state = createAdvanceState({
    field: DEFAULT_FIELD,
    runners: [createRunnerBody({ id: 'r', path: curve, speed: 5 })],
  });
  state = driveToArrival(state);
  const originalTime = state.time;
  state = returnToBaseAtPause(state, 'r', 'first');
  state = advanceTo(resumeSimulation(state), state.time + 0.4).state;
  const before = runnerPositionAt(state.runners[0], state.time);
  state = returnToBaseAtPause(pausedState(state), 'r', 'home');
  near(distance(before, runnerPositionAt(state.runners[0], state.time)), 0);
  near(state.runners[0].path.length, curve.length - 2);
  const full = driveToArrival(state);
  near(full.time, originalTime + curve.length / 5);
  near(distance(runnerPositionAt(full.runners[0], full.time), bases.home), 0);
});

test('M3 验收：返回完成后再前进再返回不会倒放旧折返点', () => {
  let state = createAdvanceState({
    field: DEFAULT_FIELD,
    runners: [createRunnerBody({ id: 'r', path: curve, speed: 5 })],
  });
  state = driveToArrival(state);
  state = driveToArrival(returnToBaseAtPause(state, 'r', 'first'));
  state = retargetToBase(state, 'r', 'second', 'direct');
  state = advanceTo(resumeSimulation(state), state.time + 1).state;
  state = returnToBaseAtPause(pausedState(state), 'r', 'home');
  near(state.runners[0].path.length, 5 + firstCurveProgress);
});

function throwSetup(): AdvanceState {
  const sender = { x: bases.first.x - 3, y: bases.first.y };
  const ball = createGroundBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    roll: buildGroundRoll({ start: sender, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
  });
  const fielder = (id: string, at: { x: number; y: number }) =>
    createFielderBody({ id, startPosition: at, target: at, speed: 5 });
  const state = createAdvanceState({
    ball,
    fielders: [fielder('sender', sender), fielder('receiver', bases.first), fielder('other', { x: 0, y: 30 })],
    runners: [
      createRunnerBody({
        id: 'runner',
        path: linePath(bases.home, bases.first),
        speed: 5,
        startProgress: DEFAULT_FIELD.baseDistance - 5,
        recordLeadOff: true,
      }),
    ],
    throwConfig: { otherSpeed: 15 },
  });
  const first = advanceTo(state, 0.1);
  assert.equal(first.pause?.reason, 'catchChoice');
  return decideCatch(first.state, {
    opportunityId: first.state.pendingCatch!.id,
    fielderId: 'sender',
    result: 'catch',
  });
}

type ThrowRun = { state: unknown; events: { id: string }[] };

function runThrowFlow(mode: 'continuous' | 'small' | 'paused'): ThrowRun {
  let state = throwSetup();
  const before = json(state);
  const events: { id: string }[] = [];
  state = scheduleThrowAtPause(state, { receiverId: 'receiver', receivePoint: bases.first });
  assert.ok(state.paused);
  near(state.time, (before as AdvanceState).time);
  near(state.throw!.plan.arriveTime, 1);
  const frozen = advanceTo(state, 10);
  assert.deepEqual(frozen.state, state);
  const query = compareArrival(state, 'runner', 'first');
  assert.equal(query.status, 'ok');
  near(query.delta!, 0);
  assert.throws(() => setFielderTargetAtPause(state, 'receiver', bases.second), RangeError);

  state = resumeSimulation(state);
  let pausedOnce = false;
  let arrived = false;
  for (let guard = 0; guard < 1000; guard += 1) {
    let target = mode === 'small' ? state.time + 0.1 : 2;
    if (mode === 'paused' && !pausedOnce) target = Math.min(target, 0.4);
    const result = advanceTo(state, target);
    events.push(...result.registered, ...(result.pause?.pauseEvents ?? []));
    state = result.state;
    if (mode === 'paused' && !pausedOnce && Math.abs(state.time - 0.4) < 1e-8) {
      assert.equal(result.pause, null);
      const held = pausedState(state);
      assert.deepEqual(advanceTo(held, 10).state, held);
      pausedOnce = true;
      state = resumeSimulation(held);
      continue;
    }
    if (result.pause?.pauseEvents.some((event) => event.kind === 'throwComplete')) {
      assert.equal(
        events.filter((event) => event.kind === 'runnerArrived').length,
        1,
        '跑者到位仍登记，只是不额外暂停',
      );
      arrived = true;
      break;
    }
    if (state.paused) state = resumeSimulation(state);
  }
  assert.ok(arrived);
  assert.equal(pausedOnce, mode === 'paused');
  near(state.time, 1);
  assert.equal(state.ballOwner, 'receiver');
  assert.equal(state.throw, null);
  assert.equal(state.planPending, true);
  near(distance(runnerPositionAt(state.runners[0], state.time), bases.first), 0);
  near(distance(ballWorldPositionAt(state, state.time), bases.first), 0);
  assert.equal(new Set(state.reportedEvents).size, state.reportedEvents.length);
  assert.equal(new Set(events.map((event) => event.id)).size, events.length);
  const again = advanceTo(resumeSimulation(state), 1.1);
  assert.ok(
    !again.pause?.pauseEvents.some(
      (event) => event.kind === 'throwComplete' || event.kind === 'runnerArrived',
    ),
  );
  return { state: json(state), events };
}

test('M3 验收：真实接球 + C18 三驱动 + 冻结安排 + 参与者锁定', () => {
  const compareDeep = (a: unknown, b: unknown): void => {
    if (typeof a === 'number' && typeof b === 'number') {
      near(a, b, 1e-7);
      return;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      assert.deepEqual(Object.keys(a), Object.keys(b));
      for (const key of Object.keys(a as Record<string, unknown>)) {
        compareDeep(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        );
      }
      return;
    }
    assert.deepEqual(a, b);
  };
  const continuous = runThrowFlow('continuous');
  compareDeep(runThrowFlow('small'), continuous);
  compareDeep(runThrowFlow('paused'), continuous);
});

test('M3 验收：持球者已计划移动进入 Tm 且安排不移动当前球', () => {
  const sender = { x: bases.first.x - 3, y: bases.first.y };
  let state = throwSetup();
  state = setFielderTargetAtPause(state, 'sender', { x: sender.x, y: sender.y + 5 });
  const oldBall = ballWorldPositionAt(state, state.time);
  state = scheduleThrowAtPause(state, { receiverId: 'receiver', receivePoint: bases.first });
  near(state.throw!.plan.throwerMoveTime, 1);
  near(state.throw!.plan.releaseTime, 1.8);
  near(distance(oldBall, ballWorldPositionAt(state, state.time)), 0);
  const mid = advanceTo(resumeSimulation(state), 0.5);
  near(distance(sender, fielderPositionAt(mid.state.fielders[0], mid.state.time)), 2.5);
});

test('M3 验收：运行中或中途改速度被拒绝', () => {
  const state = throwSetup();
  assert.throws(
    () =>
      scheduleThrowAtPause(state, {
        receiverId: 'receiver',
        receivePoint: bases.first,
        throwSpeed: 30,
      } as never),
    RangeError,
  );
  assert.throws(
    () => scheduleThrowAtPause({ ...state, paused: false }, { receiverId: 'receiver', receivePoint: bases.first }),
    RangeError,
  );
});

test('M3 验收：曲线/返回 ETA 与配置曲线几何', () => {
  const hit = basesOnPath(curve, DEFAULT_FIELD).find((entry) => entry.base === 'first')!;
  for (const now of [0, 1, 2]) {
    const state = createAdvanceState({
      time: now,
      runners: [createRunnerBody({ id: 'r', path: curve, speed: 5 })],
    });
    const snapshot = json(state);
    near(compareArrival(state, 'r', 'first').runnerEta!, hit.progress / 5);
    assert.deepEqual(json(state), snapshot);
  }
  const atSecond = createAdvanceState({
    time: curve.length / 5,
    paused: true,
    runners: [createRunnerBody({ id: 'r', path: curve, speed: 5 })],
  });
  const returning = returnToBaseAtPause(atSecond, 'r', 'home');
  near(compareArrival(returning, 'r', 'home').runnerEta!, (2 * curve.length) / 5);

  const narrow = createAdvanceState({
    paused: true,
    curveBandwidth: 0.1 * DEFAULT_FIELD.baseDistance,
    runners: [createRunnerBody({ id: 'r', path: linePath(bases.home, bases.first), speed: 5 })],
  });
  const wide = createAdvanceState({
    paused: true,
    curveBandwidth: 0.5 * DEFAULT_FIELD.baseDistance,
    runners: narrow.runners,
  });
  const a = retargetToBase(narrow, 'r', 'second', 'twoBag');
  const z = retargetToBase(wide, 'r', 'second', 'twoBag');
  assert.ok(Math.abs(a.runners[0].path.length - z.runners[0].path.length) > 0.01);
});

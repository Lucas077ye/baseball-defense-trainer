// M4-A 投球补充验收：球权、冻结、原子拒绝、同刻消费（由 simulation.test.ts 引入）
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
  type AdvanceState,
} from '../src/simulation/advance';
import { linePath } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { startPitchAtPause } from '../src/simulation/pitch';
import { createGroundBall } from '../src/simulation/ball';
import { buildGroundRoll } from '../src/simulation/motion';

const bases = baseCoordinates(DEFAULT_FIELD);
const near = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);

function prepared(overrides: { catcherTarget?: { x: number; y: number } } = {}): AdvanceState {
  return createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    pitchReady: true,
    ballOwner: 'P',
    ball: createGroundBall({
      id: 'ball',
      commandId: 'ball#0',
      startTime: 0,
      roll: buildGroundRoll({ start: bases.home, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
    }),
    fielders: [
      createFielderBody({ id: 'P', startPosition: bases.home, target: bases.home, speed: 5, position: 'P' }),
      createFielderBody({
        id: 'C',
        startPosition: { x: 0, y: 3 },
        target: overrides.catcherTarget ?? { x: 0, y: 3 },
        speed: 5,
        position: 'C',
      }),
      createFielderBody({ id: 'other', startPosition: { x: 0, y: 30 }, target: { x: 0, y: 31 }, speed: 5 }),
    ],
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.second), speed: 6 })],
    pitchConfig: { runDelay: 0, pitchDuration: 0.5 },
  });
}

test('M4-A 补充：飞行期间无人持球，到达后交捕手', () => {
  const started = startPitchAtPause(prepared());
  assert.equal(started.ballOwner, null);
  near(distance(ballWorldPositionAt(started, 0), bases.home), 0, 1e-9);
  const quarter = ballWorldPositionAt(started, 0.25);
  const caught = ballWorldPositionAt(started, 0.5);
  assert.ok(distance(quarter, bases.home) > 1e-9);
  near(distance(caught, { x: 0, y: 3 }), 0, 1e-9);
  let end = advanceTo(resumeSimulation(started), 2);
  for (let guard = 0; guard < 20 && end.pause?.reason !== 'pitchCaught'; guard += 1) {
    end = advanceTo(resumeSimulation(end.state), 2);
  }
  assert.equal(end.pause?.reason, 'pitchCaught');
  assert.equal(end.state.ballOwner, 'C');
  assert.equal(end.state.pitch, null);
});

test('M4-A 补充：捕手原有目标不会造成接收瞬移（审阅反例）', () => {
  const started = startPitchAtPause(prepared({ catcherTarget: { x: 5, y: 0 } }));
  const catcher = started.fielders.find((fielder) => fielder.position === 'C')!;
  near(distance(fielderPositionAt(catcher, 0.5), { x: 0, y: 3 }), 0, 1e-9, '捕手全程在原位');
  const other = started.fielders.find((fielder) => fielder.position !== 'P' && fielder.position !== 'C')!;
  assert.ok(distance(fielderPositionAt(other, 0.5), { x: 0, y: 30 }) > 0.5, '其他人保留移动');
  let end = advanceTo(resumeSimulation(started), 2);
  for (let guard = 0; guard < 20 && end.pause?.reason !== 'pitchCaught'; guard += 1) {
    end = advanceTo(resumeSimulation(end.state), 2);
  }
  near(distance(ballWorldPositionAt(end.state, 0.5), fielderPositionAt(catcher, 0.5)), 0, 1e-9);
});

test('M4-A 补充：无球/未准备/比赛中暂停不能开球，且状态不变', () => {
  const noBall = { ...prepared(), ball: null };
  const snapshot = JSON.parse(JSON.stringify(noBall)) as unknown;
  assert.throws(() => startPitchAtPause(noBall), /缺少球/);
  assert.deepEqual(JSON.parse(JSON.stringify(noBall)), snapshot);

  assert.throws(() => startPitchAtPause({ ...prepared(), pitchReady: false }), /已准备的投球/);

  const played = advanceTo(resumeSimulation(startPitchAtPause(prepared())), 2).state;
  assert.throws(() => startPitchAtPause(played), /已准备的投球|已有进行中的投球/);
});

test('M4-A 补充：同刻两事件均消费，恢复后不重报', () => {
  const path = linePath(bases.home, bases.first);
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    pitchReady: true,
    ballOwner: 'P',
    ball: createGroundBall({
      id: 'ball',
      commandId: 'ball#0',
      startTime: 0,
      roll: buildGroundRoll({ start: bases.home, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
    }),
    fielders: [
      createFielderBody({ id: 'P', startPosition: bases.home, target: bases.home, speed: 5, position: 'P' }),
      createFielderBody({ id: 'C', startPosition: { x: 0, y: 3 }, target: { x: 0, y: 3 }, speed: 5, position: 'C' }),
    ],
    runners: [
      createRunnerBody({ id: 'r1', path, speed: 6, startProgress: path.length - 3, limitProgress: path.length }),
    ],
    pitchConfig: { runDelay: 0, pitchDuration: 0.5 },
  });
  const result = advanceTo(startPitchAtPause(state), 2);
  assert.equal(result.pause?.reason, 'pitchCaught');
  const kinds = (result.pause?.pauseEvents ?? []).map((event) => event.kind).sort();
  assert.deepEqual(kinds, ['pitchCaught', 'runnerArrived']);
  const ids = (result.pause?.pauseEvents ?? []).map((event) => event.id);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.ok(result.state.reportedEvents.includes(id), '两个 ID 都已消费');
  const again = advanceTo(resumeSimulation(result.state), 2);
  assert.equal(again.pause?.pauseEvents.length ?? 0, 0);
});

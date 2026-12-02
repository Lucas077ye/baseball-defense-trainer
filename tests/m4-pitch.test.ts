// M4-A 投球阶段测试（由 simulation.test.ts 引入）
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
import { linePath } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { startPitchAtPause } from '../src/simulation/pitch';
import { retargetToBase } from '../src/simulation/runnerControl';
import { scheduleThrowAtPause } from '../src/simulation/tacticalCommands';
import { createGroundBall } from '../src/simulation/ball';
import { setFielderTargetAtPause } from '../src/simulation/tacticalCommands';
import { buildGroundRoll } from '../src/simulation/motion';

const bases = baseCoordinates(DEFAULT_FIELD);
const near = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

interface PitchOptions {
  time?: number;
  runDelay?: number;
  pitchDuration?: number;
  runnerSpeed?: number;
  runnerStartProgress?: number;
}

function pitchSetup(options: PitchOptions = {}): AdvanceState {
  const time = options.time ?? 0;
  const speed = options.runnerSpeed ?? 6;
  const path = linePath(bases.home, bases.second);
  const runner = createRunnerBody({
    id: 'r1',
    path,
    speed,
    startTime: time,
    startProgress: options.runnerStartProgress ?? 0,
    limitProgress: path.length,
  });
  return createAdvanceState({
    field: DEFAULT_FIELD,
    time,
    paused: true,
    ballOwner: 'P',
    ball: createGroundBall({
      id: 'ball',
      commandId: 'ball#0',
      startTime: time,
      roll: buildGroundRoll({ start: bases.home, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
    }),
    fielders: [
      createFielderBody({ id: 'P', startPosition: bases.home, target: bases.home, speed: 5, position: 'P' }),
      createFielderBody({ id: 'C', startPosition: { x: 0, y: 3 }, target: { x: 0, y: 3 }, speed: 5, position: 'C' }),
      createFielderBody({ id: '1b', startPosition: bases.first, target: bases.first, speed: 5, position: '1B' }),
    ],
    runners: [runner],
    pitchReady: true,
    pitchConfig: {
      runDelay: options.runDelay ?? 0.2,
      pitchDuration: options.pitchDuration ?? 0.5,
    },
  });
}

function pumpToPause(state: AdvanceState, until = 50): { state: AdvanceState; events: { id: string; kind: string; time: number }[] } {
  const events: { id: string; kind: string; time: number }[] = [];
  let current = state;
  for (let guard = 0; guard < 2000; guard += 1) {
    if (current.paused) current = resumeSimulation(current);
    const result = advanceTo(current, until);
    events.push(...result.registered, ...(result.pause?.pauseEvents ?? []));
    current = result.state;
    if (result.pause && result.pause.reason !== 'paused') return { state: current, events };
  }
  throw new Error('未达到事件暂停');
}

test('M4-A C16：0.5 s 投球、0.2 s 延迟、6 m/s → 1.8 m', () => {
  const state = startPitchAtPause(pitchSetup(), { stealingRunnerIds: ['r1'] });
  const result = pumpToPause(state, 2);
  assert.equal(result.state.pauseReason, 'pitchCaught');
  near(result.state.time, 0.5);
  const expected = linePath(bases.home, bases.second).pointAt(1.8);
  near(distance(runnerPositionAt(result.state.runners[0], result.state.time), expected), 0, 1e-6);
});

test('M4-A：起跑延迟晚于捕手接球，接球后继续仍按绝对时刻计算', () => {
  const state = startPitchAtPause(pitchSetup({ runDelay: 1 }), { stealingRunnerIds: ['r1'] });
  const caught = pumpToPause(state, 2);
  assert.equal(caught.state.pauseReason, 'pitchCaught');
  near(caught.state.time, 0.5);
  near(distance(runnerPositionAt(caught.state.runners[0], caught.state.time), bases.home), 0, 1e-6);

  const later = advanceTo(resumeSimulation(caught.state), 1.5);
  near(later.state.time, 1.5);
  near(distance(runnerPositionAt(later.state.runners[0], 1.5), linePath(bases.home, bases.second).pointAt(3)), 0, 1e-6);
});

test('M4-A：零延迟与非零开始时间', () => {
  const zero = startPitchAtPause(pitchSetup({ runDelay: 0 }), { stealingRunnerIds: ['r1'] });
  const caughtZero = pumpToPause(zero, 2);
  near(caughtZero.state.time, 0.5);
  near(distance(runnerPositionAt(caughtZero.state.runners[0], 0.5), linePath(bases.home, bases.second).pointAt(3)), 0, 1e-6);

  const late = pitchSetup({ time: 2 });
  late.runners = late.runners.map((runner) => ({ ...runner, startTime: 2 }));
  const started = startPitchAtPause(late, { stealingRunnerIds: ['r1'] });
  const caughtLate = pumpToPause(started, 5);
  near(caughtLate.state.time, 2.5);
  near(distance(runnerPositionAt(caughtLate.state.runners[0], 2.5), linePath(bases.home, bases.second).pointAt(1.8)), 0, 1e-6);
});

test('M4-A：投球中手动暂停不耗时，恢复后照常接球', () => {
  let state = resumeSimulation(startPitchAtPause(pitchSetup(), { stealingRunnerIds: ['r1'] }));
  state = advanceTo(state, 0.2).state;
  const held = { ...state, paused: true };
  const frozen = advanceTo(held, 10);
  assert.deepEqual(frozen.state, held);
  const after = pumpToPause(resumeSimulation(frozen.state), 5);
  assert.equal(after.state.pauseReason, 'pitchCaught');
  near(after.state.time, 0.5);
});

test('M4-A：同刻跑者到垒与捕手接球正确消费', () => {
  const path = linePath(bases.home, bases.first);
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    fielders: [
      createFielderBody({ id: 'P', startPosition: bases.home, target: bases.home, speed: 5, position: 'P' }),
      createFielderBody({ id: 'C', startPosition: { x: 0, y: 3 }, target: { x: 0, y: 3 }, speed: 5, position: 'C' }),
    ],
    runners: [
      createRunnerBody({ id: 'r1', path, speed: 6, startProgress: path.length - 3, limitProgress: path.length }),
    ],
    pitchConfig: { runDelay: 0, pitchDuration: 0.5 },
    pitchReady: true,
    ballOwner: 'P',
    ball: createGroundBall({ id: 'ball', commandId: 'ball#0', startTime: 0, roll: buildGroundRoll({ start: bases.home, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }) }),
  });
  const started = startPitchAtPause(state, { stealingRunnerIds: ['r1'] });
  const result = advanceTo(started, 2);
  const kinds = (result.pause?.pauseEvents ?? []).map((event) => event.kind).sort();
  assert.deepEqual(kinds, ['pitchCaught', 'runnerArrived'], '同刻两事件都在');
  assert.equal(new Set((result.pause?.pauseEvents ?? []).map((event) => event.id)).size, kinds.length);
  assert.equal(result.state.ballOwner, 'C');
});

test('M4-A：捕手接球后改跑者线路并安排传球闭环', () => {
  const caught = pumpToPause(startPitchAtPause(pitchSetup(), { stealingRunnerIds: ['r1'] }), 2).state;
  assert.equal(caught.paused, true);
  const changed = retargetToBase(caught, 'r1', 'second', 'direct');
  const thrown = scheduleThrowAtPause(changed, { receiverId: '1b', receivePoint: bases.first });
  assert.equal(thrown.paused, true);
  assert.equal(thrown.ballOwner, 'C');
  const result = advanceTo(resumeSimulation(thrown), 10);
  assert.equal(result.pause?.reason, 'throwComplete');
  assert.equal(result.state.ballOwner, '1b');
});

test('M4-A：连续 / 0.1 s / 中途真暂停完整状态与事件一致', () => {
  const run = (mode: 'continuous' | 'small' | 'paused') => {
    let state = resumeSimulation(startPitchAtPause(pitchSetup(), { stealingRunnerIds: ['r1'] }));
    const events: { id: string; kind: string; time: number }[] = [];
    let pausedOnce = false;
    for (let guard = 0; guard < 2000; guard += 1) {
      if (state.paused) state = resumeSimulation(state);
      let target = mode === 'small' ? state.time + 0.1 : 2;
      if (mode === 'paused' && !pausedOnce) target = Math.min(target, 0.2);
      const result = advanceTo(state, target);
      events.push(...result.registered, ...(result.pause?.pauseEvents ?? []));
      state = result.state;
      if (mode === 'paused' && !pausedOnce && Math.abs(state.time - 0.2) < 1e-9) {
        assert.equal(result.pause, null);
        pausedOnce = true;
        state = resumeSimulation({ ...state, paused: true });
        continue;
      }
      if (result.pause?.reason === 'pitchCaught') break;
      if (state.time >= 2) break;
    }
    assert.equal(state.pauseReason, 'pitchCaught');
    near(state.time, 0.5);
    return { state: json(state), events };
  };
  const continuous = run('continuous');
  assert.deepEqual(run('small').events, continuous.events);
  assert.deepEqual(run('paused').events, continuous.events);
  assert.deepEqual(run('small').state, continuous.state);
  assert.deepEqual(run('paused').state, continuous.state);
});

test('M4-A：重复投球/错误阶段/缺 P 或 C/非法参数拒绝且不改状态', () => {
  const paused = pitchSetup();
  const started = startPitchAtPause(paused, { stealingRunnerIds: ['r1'] });
  const snapshot = json(started);
  assert.throws(() => startPitchAtPause({ ...started, paused: true }, {}), /已有进行中的投球/);
  assert.deepEqual(json(started), snapshot);

  const running = { ...paused, paused: false };
  assert.throws(() => startPitchAtPause(running, {}), /暂停/);

  const noCatcher = { ...paused, fielders: paused.fielders.filter((f) => f.position !== 'C') };
  assert.throws(() => startPitchAtPause(noCatcher, {}), /缺少捕手/);

  const noPitcher = { ...paused, fielders: paused.fielders.filter((f) => f.position !== 'P') };
  assert.throws(() => startPitchAtPause(noPitcher, {}), /缺少投手/);

  assert.throws(() => createAdvanceState({ pitchConfig: { pitchDuration: 0.1 } }), RangeError);
  assert.throws(() => createAdvanceState({ pitchConfig: { runDelay: 6 } }), RangeError);
  assert.throws(() => createAdvanceState({ pitchConfig: { pitchDuration: Number.NaN } }), RangeError);
});
test('M4-A：投球过程中球从释放点连续移动到固定接应点', () => {
  const state = startPitchAtPause(pitchSetup(), { stealingRunnerIds: ['r1'] });
  const start = state.time;
  const release = ballWorldPositionAt(state, start);
  const mid = ballWorldPositionAt(state, start + 0.25);
  const late = ballWorldPositionAt(state, start + 0.5);
  assert.ok(distance(release, mid) > 1e-9, '半程球已离开释放点');
  assert.ok(distance(mid, late) > 1e-9, '到达前仍在移动');
  const catcher = state.fielders.find((fielder) => fielder.position === 'C')!;
  near(distance(late, fielderPositionAt(catcher, start)), 0, 1e-6, '接应点在捕手处');
});

test('M4-A：投球期间拒绝冲突传球与投手/捕手改目标', () => {
  const state = startPitchAtPause(pitchSetup(), { stealingRunnerIds: ['r1'] });
  const resumed = resumeSimulation(state);
  const snapshot = json(resumed);
  assert.throws(
    () => scheduleThrowAtPause({ ...resumed, paused: true }, { receiverId: '1b', receivePoint: bases.first }),
    RangeError,
  );
  assert.throws(() => setFielderTargetAtPause({ ...resumed, paused: true }, 'P', bases.first), RangeError);
  assert.throws(() => setFielderTargetAtPause({ ...resumed, paused: true }, 'C', bases.first), RangeError);
  assert.deepEqual(json(resumed), snapshot);
});
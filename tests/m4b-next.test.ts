// 下一事件 / 跑者选项 / 返回中继续（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates } from '../src/domain/geometry';
import {
  createAdvanceState,
  createFielderBody,
  createRunnerBody,
} from '../src/simulation/advance';
import { linePath, twoBagPath } from '../src/simulation/path';
import { makeSetup, prepareScenario, startScenario } from '../src/state/setup';
import { holdAtPause } from '../src/simulation/runnerControl';
import { returnToBaseAtPause } from '../src/simulation/returnCommand';
import {
  advanceSession,
  applyScenarioCommand,
  createScenario,
  endScenario,
  nextSessionEvent,
  pauseSession,
  previousPauseSession,
  runnerMoveOptions,
} from '../src/state/scenario';

const bases = baseCoordinates(DEFAULT_FIELD);

function stationary() {
  return [
    createFielderBody({ id: 'P', startPosition: bases.home, target: bases.home, speed: 5, position: 'P' }),
    createFielderBody({ id: 'C', startPosition: bases.first, target: bases.first, speed: 5, position: 'C' }),
  ];
}

test('M4-B3 下一事件：>3 秒的真实事件也能到达', () => {
  const slow = createRunnerBody({
    id: 'slow',
    path: linePath(bases.home, bases.first),
    speed: 0.5,
  });
  const state = createAdvanceState({ field: DEFAULT_FIELD, paused: true, runners: [slow], fielders: stationary() });
  const session = createScenario({
    id: 'next-slow',
    name: '慢跑者',
    mode: 'steal',
    situation: { outs: 0, strikes: 0 },
    state,
  });
  const outcome = nextSessionEvent(session, { maxSeconds: 120 });
  assert.equal(outcome.result, 'event');
  assert.equal(outcome.session.state.pauseReason, 'runnerArrived');
  assert.ok(outcome.session.state.time > 3, `事件时刻 ${outcome.session.state.time} 应大于 3 秒`);
});

test('M4-B3 下一事件：无活动时原时刻 noAction，时间不前进', () => {
  const state = createAdvanceState({ field: DEFAULT_FIELD, paused: true, fielders: stationary() });
  const session = createScenario({
    id: 'next-idle',
    name: '静止',
    mode: 'steal',
    situation: { outs: 0, strikes: 0 },
    state,
  });
  const outcome = nextSessionEvent(session);
  assert.equal(outcome.result, 'noAction');
  assert.equal(outcome.session.status, 'paused');
  assert.ok(Math.abs(outcome.session.state.time - state.time) < 1e-9);
});

test('M4-B3 跑者选项：一垒连续两垒给出三垒，直线给出下一垒', () => {
  const path = twoBagPath(bases.first, bases.second, bases.third, { bandwidth: 5 });
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    runners: [createRunnerBody({ id: 'r1', path, speed: 6 })],
  });
  const options = runnerMoveOptions(state, 'r1');
  assert.deepEqual([...options.direct], ['second']);
  assert.deepEqual([...options.twoBag], ['third']);
  assert.deepEqual([...options.returns], []);
});

test('M4-B3 返回中停下后继续走 resumeReturnAtPause', () => {
  const path = linePath(bases.home, bases.second);
  const base = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    time: path.length / 5,
    runners: [
      createRunnerBody({
        id: 'r1',
        path,
        speed: 5,
        startProgress: path.length,
        limitProgress: path.length,
        traveledSegments: [{ stageCommandId: 'r1#0', path, fromProgress: 0, toProgress: path.length }],
      }),
    ],
  });
  const returning = returnToBaseAtPause(base, 'r1', 'home');
  const held = holdAtPause(returning, 'r1');
  const session = createScenario({
    id: 'resume-return',
    name: '返回继续',
    mode: 'steal',
    situation: { outs: 0, strikes: 0 },
    state: held,
  });
  const continued = applyScenarioCommand(session, { kind: 'continue', runnerId: 'r1' });
  assert.equal(continued.state.runners[0].returning, true);
  assert.equal(continued.state.runners[0].command, 'run');
});

test('M4-B3 暂停中不允许 nextSessionEvent 直接跳过接球决策', () => {
  const state = createAdvanceState({ field: DEFAULT_FIELD, paused: true, fielders: stationary() });
  const session = pauseSession(
    createScenario({
      id: 'pending',
      name: '接球',
      mode: 'steal',
      situation: { outs: 0, strikes: 0 },
      state,
    }),
  );
  const withCatch = {
    ...session,
    state: {
      ...session.state,
      pendingCatch: {
        id: 'c1',
        ballCommandId: 'ball#0',
        time: 0,
        candidates: ['C'],
        ballHasTouchedGround: false,
      },
    },
  };
  assert.throws(() => nextSessionEvent(withCatch), /接球决策/);
});
test('M4-B3 跑者选项：换线前的已访垒仍可返回', () => {
  const homeFirst = linePath(bases.home, bases.first);
  const firstSecond = linePath(bases.first, bases.second);
  const secondThird = linePath(bases.second, bases.third);
  const history = [
    { stageCommandId: 'r1#0', path: homeFirst, fromProgress: 0, toProgress: homeFirst.length },
    { stageCommandId: 'r1#1', path: firstSecond, fromProgress: 0, toProgress: firstSecond.length },
  ];
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    runners: [
      createRunnerBody({
        id: 'r1',
        path: secondThird,
        speed: 6,
        startProgress: 0,
        limitProgress: secondThird.length,
        traveledSegments: history,
        rollback: history,
      }),
    ],
  });
  const options = runnerMoveOptions(state, 'r1');
  assert.deepEqual([...options.direct], ['third']);
  assert.ok(options.returns.includes('home'), '换线前的本垒仍可返回');
  assert.ok(options.returns.includes('first'), '换线前的一垒仍可返回');
});

test('M4-B3 下一事件：maxSeconds 非法直接拒绝', () => {
  const state = createAdvanceState({ field: DEFAULT_FIELD, paused: true, fielders: stationary() });
  const session = createScenario({
    id: 'bad-max',
    name: '非法上限',
    mode: 'steal',
    situation: { outs: 0, strikes: 0 },
    state,
  });
  assert.throws(() => nextSessionEvent(session, { maxSeconds: 0 }), RangeError);
  assert.throws(() => nextSessionEvent(session, { maxSeconds: Number.NaN }), RangeError);
});
test('M4-B3 审计：盗垒跑者 hold 到 pitchCaught 后 nextSessionEvent 原时刻 noAction', () => {
  const setup = makeSetup({
    mode: 'steal',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
  });
  const created = startScenario(setup, { id: 'audit-next' });
  const caught = advanceSession(created, 1);
  assert.equal(caught.status, 'paused');
  assert.equal(caught.state.pauseReason, 'pitchCaught');
  assert.ok(Math.abs(caught.state.time - 0.5) < 1e-9);
  assert.equal(caught.state.planPending, true);
  const outcome = nextSessionEvent(caught);
  assert.equal(outcome.result, 'noAction');
  assert.ok(Math.abs(outcome.session.state.time - 0.5) < 1e-9, `时间应保持 0.5，实际 ${outcome.session.state.time}`);
});

test('M4-B3 审计：prepareScenario 盗垒草稿可直接推进到 pitchCaught', () => {
  const setup = makeSetup({
    mode: 'steal',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
    stealingRunnerIds: ['runner1'],
  });
  const draft = prepareScenario(setup, { id: 'audit-draft', name: '草稿' });
  const outcome = nextSessionEvent(draft);
  assert.equal(outcome.result, 'event');
  assert.equal(outcome.session.state.pauseReason, 'pitchCaught');
  assert.ok(Math.abs(outcome.session.state.time - 0.5) < 1e-9);
});
test('M4-B3 上一暂停点：最新快照等于当前时取前一个，命令后取最近', () => {
  const created = startScenario(makeSetup({
    mode: 'steal',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
    stealingRunnerIds: ['runner1'],
  }), { id: 'prev-pause' });
  const caught = advanceSession(created, 1);
  assert.equal(caught.state.pauseReason, 'pitchCaught');
  const beforeCommands = previousPauseSession(caught);
  assert.equal(beforeCommands.snapshotId, 's0', '最新快照与当前一致时应取更早的 s0');
  assert.ok(Math.abs(beforeCommands.session.state.time - 0.5) < 1e-9);

  const changed = applyScenarioCommand(caught, { kind: 'hold', runnerId: 'runner1' });
  const afterCommands = previousPauseSession(changed);
  const ids = changed.branches[changed.currentBranch].snapshotIds;
  assert.equal(afterCommands.snapshotId, ids[ids.length - 1], '暂停后已下命令应回最近快照');

  const ended = endScenario(changed);
  const endedPrev = previousPauseSession(ended);
  assert.ok(endedPrev.snapshotId !== undefined, 'ended 不得抛错');
});
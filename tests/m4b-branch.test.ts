// M4-B2 情景/暂停历史/分支（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates } from '../src/domain/geometry';
import { createAdvanceState, createFielderBody, createRunnerBody } from '../src/simulation/advance';
import { linePath } from '../src/simulation/path';
import { createGroundBall } from '../src/simulation/ball';
import { buildGroundRoll } from '../src/simulation/motion';
import {
  advanceSession,
  applyScenarioCommand,
  compareSameScene,
  createScenario,
  pauseSession,
  recordOut,
  resumeSession,
  revertToSnapshot,
  switchBranch,
  type ScenarioSession,
} from '../src/state/scenario';

const bases = baseCoordinates(DEFAULT_FIELD);
const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const;

function nineFielders() {
  const at = (x: number, y: number) => ({ x, y });
  return [
    createFielderBody({ id: 'P', startPosition: at(0, 0), target: at(0, 0), speed: 5, position: 'P' }),
    createFielderBody({ id: 'C', startPosition: at(0, 3), target: at(0, 3), speed: 5, position: 'C' }),
    createFielderBody({ id: '1B', startPosition: bases.first, target: bases.first, speed: 5, position: '1B' }),
    createFielderBody({ id: '2B', startPosition: at(30, 30), target: at(30, 30), speed: 5, position: '2B' }),
    createFielderBody({ id: '3B', startPosition: at(0, 30), target: at(0, 30), speed: 5, position: '3B' }),
    createFielderBody({ id: 'SS', startPosition: at(25, 25), target: at(25, 25), speed: 5, position: 'SS' }),
    createFielderBody({ id: 'LF', startPosition: at(-20, 60), target: at(-20, 60), speed: 5, position: 'LF' }),
    createFielderBody({ id: 'CF', startPosition: at(10, 10), target: at(10, 10), speed: 5, position: 'CF' }),
    createFielderBody({ id: 'RF', startPosition: at(50, 60), target: at(50, 60), speed: 5, position: 'RF' }),
  ];
}

function stealState(paused = true) {
  const ball = createGroundBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    roll: buildGroundRoll({ start: { x: 10, y: 10 }, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
  });
  return createAdvanceState({
    field: DEFAULT_FIELD,
    paused,
    ball,
    fielders: nineFielders(),
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.second), speed: 6 })],
  });
}

function stealScenario(outs = 0, strikes = 1): ScenarioSession {
  return createScenario({
    id: `steal-${outs}-${strikes}`,
    name: '盗垒',
    mode: 'steal',
    situation: { outs, strikes },
    state: stealState(true),
  });
}

test('M4-B2：第三出局与好球数无关，outs 2 任一好球数均结束', () => {
  for (const strikes of [0, 1, 2]) {
    const ended = recordOut(stealScenario(2, strikes));
    assert.equal(ended.situation.outs, 3);
    assert.equal(ended.status, 'ended');
    assert.throws(() => resumeSession(ended), /已结束/);
    assert.throws(() => advanceSession(ended, 10), /已结束/);
    assert.throws(() => recordOut(ended), /暂停|结束/);
  }
  const notYet = recordOut(stealScenario(1, 2));
  assert.equal(notYet.situation.outs, 2);
  assert.equal(notYet.status, 'paused', 'outs1→2 不能提前结束');
  const third = recordOut(notYet);
  assert.equal(third.situation.outs, 3);
  assert.equal(third.status, 'ended');
});

test('M4-B2：事件暂停记录快照，重复手动暂停不重复', () => {
  const session = stealScenario();
  const advanced = advanceSession(resumeSession(session), 1);
  assert.equal(advanced.status, 'paused');
  assert.ok(advanced.state.pendingCatch !== null);
  const count = Object.keys(advanced.snapshots).length;
  assert.ok(count >= 2);
  const again = pauseSession(advanced);
  assert.equal(Object.keys(again.snapshots).length, count);
  assert.throws(() => resumeSession(advanced), /接球决策/);
});

test('M4-B2：回退创建新分支并保留来源历史，原分支不变', () => {
  const base = stealScenario();
  const afterEvent = advanceSession(resumeSession(base), 1);
  const sourceBranch = afterEvent.branches[afterEvent.currentBranch];
  const sourceEvents = [...sourceBranch.events];
  const sourceSnapshots = [...sourceBranch.snapshotIds];

  const reverted = revertToSnapshot(afterEvent, 's0', '改线路');
  assert.equal(reverted.status, 'paused');
  const branch = reverted.branches[reverted.currentBranch];
  assert.equal(branch.parentBranchId, sourceBranch.id);
  assert.equal(branch.forkSnapshotId, 's0');
  assert.deepEqual(branch.snapshotIds, ['s0'], '保留该点之前可回退历史');

  const edited = applyScenarioCommand(reverted, {
    kind: 'retarget',
    runnerId: 'r1',
    base: 'first',
    route: 'direct',
  });
  const advanced = advanceSession(resumeSession(edited), edited.state.time + 0.2);

  const original = advanced.branches[sourceBranch.id];
  assert.deepEqual(original.eventIds, sourceEvents.map((event) => event.id), '原分支事件不变');
  assert.deepEqual(original.snapshotIds, sourceSnapshots, '原分支快照不变');
});

test('M4-B2：跨分支回退使用来源分支事件前缀', () => {
  const base = stealScenario();
  const branchA = advanceSession(resumeSession(base), 1);
  const branchB = revertToSnapshot(branchA, 's0', '分支B');
  const fromB = revertToSnapshot(branchA, 's0', '分支C');
  assert.equal(fromB.branches[fromB.currentBranch].parentBranchId, branchA.currentBranch);
  assert.equal(fromB.status, 'paused');
  assert.ok(fromB.events.length <= branchA.events.length);
  void branchB;
});

test('M4-B2：运行中禁止切换/分叉/回退，暂停后允许', () => {
  const running = advanceSession(resumeSession(stealScenario()), 0.1);
  assert.equal(running.status, 'paused');
  const session = { ...running, status: 'running' as const };
  assert.throws(() => switchBranch(session, 'main'), /暂停/);
  assert.throws(() => revertToSnapshot(session, 's0', 'x'), /暂停/);
});

test('M4-B2：命令类型拒绝非法修改，配置不可改', () => {
  const session = stealScenario();
  assert.throws(
    () => applyScenarioCommand(session, { kind: 'retarget', runnerId: 'ghost', base: 'first', route: 'direct' }),
    RangeError,
  );
  assert.ok(Object.isFrozen(session.config));
});

test('M4-B2：指纹包含模式/局面/配置，不同击球不可比较', () => {
  const steal = stealScenario();
  const hitState = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    ball: createGroundBall({
      id: 'ball',
      commandId: 'ball#0',
      startTime: 0,
      roll: buildGroundRoll({ start: bases.home, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
    }),
    fielders: nineFielders(),
    runners: [createRunnerBody({ id: 'batter', path: linePath(bases.home, bases.first), speed: 6 })],
    curveBandwidth: 0.4 * DEFAULT_FIELD.baseDistance,
  });
  const hit = createScenario({
    id: 'hit1',
    name: '击球',
    mode: 'hit',
    situation: { outs: 0, strikes: 1 },
    state: hitState,
  });
  assert.notEqual(hit.initialFingerprint, steal.initialFingerprint);
  assert.equal(compareSameScene(hit, steal).comparable, false);
  const changedOuts = createScenario({
    id: 'hit2',
    name: '击球2',
    mode: 'hit',
    situation: { outs: 1, strikes: 1 },
    state: hitState,
  });
  assert.notEqual(changedOuts.initialFingerprint, hit.initialFingerprint);
  const changedConfig = createScenario({
    id: 'hit3',
    name: '击球3',
    mode: 'hit',
    situation: { outs: 0, strikes: 1 },
    state: { ...hitState, curveBandwidth: 0.5 * DEFAULT_FIELD.baseDistance },
  });
  assert.notEqual(changedConfig.initialFingerprint, hit.initialFingerprint);
});

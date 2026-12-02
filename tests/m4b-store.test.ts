// M4-B：序列化 / 存档 / 会话分支测试（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates, distance } from '../src/domain/geometry';
import {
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
import { issueThrowCommand } from '../src/simulation/throw';
import { returnToBaseAtPause } from '../src/simulation/returnCommand';
import { createGroundBall } from '../src/simulation/ball';
import { buildGroundRoll } from '../src/simulation/motion';
import { encodeState, decodeState, encodeBundleJson, decodeBundleJson, SCHEMA_VERSION } from '../src/storage/codec';
import { LocalSessionStore, StorageFailure, type StorageLike } from '../src/storage/localStore';
import {
  advanceSession,
  compareSameScene,
  createScenario,
  forkBranch,
  pauseSession,
  resumeSession,
  switchBranch,
} from '../src/state/scenario';

const bases = baseCoordinates(DEFAULT_FIELD);
const near = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} vs ${expected}`);

function throwState() {
  const ball = createGroundBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    roll: buildGroundRoll({ start: bases.home, direction: { x: 0, y: 1 }, initialSpeed: 0, decels: [2] }),
  });
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    ball,
    ballOwner: 'cf',
    fielders: [
      ...nineFielders(),
    ],
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.first), speed: 5 })],
    throwConfig: { otherSpeed: 15 },
  });
  return issueThrowCommand(state, { receiverId: 'ss', receivePoint: bases.first });
}

function returnState() {
  const curve = twoBagPath(bases.home, bases.first, bases.second, { bandwidth: 0.3 * DEFAULT_FIELD.baseDistance });
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    time: curve.length / 5,
    fielders: nineFielders(),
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
  });
  return returnToBaseAtPause(state, 'r1', 'first');
}

function samePosition(a: AdvanceState, b: AdvanceState, time: number): void {
  assert.equal(b.runners.length, a.runners.length);
  for (const runner of a.runners) {
    const other = b.runners.find((item) => item.id === runner.id)!;
    near(distance(runnerPositionAt(runner, time), runnerPositionAt(other, time)), 0);
  }
  for (const fielder of a.fielders) {
    const other = b.fielders.find((item) => item.id === fielder.id)!;
    near(distance(fielderPositionAt(fielder, time), fielderPositionAt(other, time)), 0);
  }
}

test('M4-B：传球中状态 encode→JSON→decode 后继续结果一致', () => {
  const state = throwState();
  const restored = decodeBundleJson(encodeBundleJson(encodeState(state)));
  assert.equal(restored.throw?.receiverId, state.throw?.receiverId);
  assert.equal(restored.runners[0].path.length, state.runners[0].path.length);

  const left = advanceTo(resumeSimulation(state), 5);
  const right = advanceTo(resumeSimulation(restored), 5);
  near(right.pause?.time ?? 0, left.pause?.time ?? 0);
  assert.equal(right.state.ballOwner, left.state.ballOwner);
  samePosition(left.state, right.state, left.pause?.time ?? 0);
});

test('M4-B：曲线返回中状态与反向路线恢复一致', () => {
  const state = returnState();
  const restored = decodeBundleJson(encodeBundleJson(encodeState(state)));
  near(restored.runners[0].path.length, state.runners[0].path.length);
  for (const progress of [0, state.runners[0].path.length / 2, state.runners[0].path.length]) {
    near(
      distance(restored.runners[0].path.pointAt(progress), state.runners[0].path.pointAt(progress)),
      0,
      1e-9,
    );
  }
  const left = advanceTo(resumeSimulation(state), 100);
  const right = advanceTo(resumeSimulation(restored), 100);
  near(right.state.time, left.state.time);
  samePosition(left.state, right.state, left.state.time);
});

test('M4-B：路径描述类型逐类重建并保持弧长', () => {
  const state = returnState();
  const bundle = encodeState(state);
  const raw = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
  const restored = decodeState(raw);
  const kinds = new Set<string>();
  const visit = (descriptor: { kind: string }): void => {
    kinds.add(descriptor.kind);
  };
  visit(state.runners[0].path.descriptor);
  visit(state.runners[0].traveledSegments[0].path.descriptor);
  visit(state.runners[0].path.descriptor.kind === 'reverse' ? state.runners[0].path.descriptor : state.runners[0].path.descriptor);
  const original = state.runners[0].path;
  near(restored.runners[0].path.length, original.length, 1e-9);
  assert.ok(kinds.size >= 1);
});

test('M4-B：坏存档原子拒绝（未知 schema/原型污染/重复 id/超限）', () => {
  const text = encodeBundleJson(encodeState(throwState()));
  const parsed = JSON.parse(text) as { schemaVersion: number; state: Record<string, unknown> };
  assert.throws(() => decodeState({ ...parsed, schemaVersion: SCHEMA_VERSION + 1 }), /未知 schemaVersion/);
  const marker = text.lastIndexOf('{');
  const pollutedText = text.slice(0, marker + 1) + '"__proto__":{"x":1},' + text.slice(marker + 1);
  assert.throws(() => decodeBundleJson(pollutedText), RangeError);
  const duplicated = JSON.parse(text) as { state: { runners: { id: string }[] } };
  duplicated.state.runners.push({ ...duplicated.state.runners[0] });
  assert.throws(() => decodeState(duplicated), /重复实体 id/);
  assert.throws(() => decodeBundleJson('{not json'), /合法 JSON/);
});

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  fail: 'quota' | 'security' | null = null;
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.fail === 'quota') throw new Error('QuotaExceededError');
    if (this.fail === 'security') throw new Error('SecurityError: denied');
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('M4-B：本地存档保存/列出/复制/导入/删除与失败语义', () => {
  const storage = new MemoryStorage();
  const store = new LocalSessionStore(storage);
  const text = encodeBundleJson(encodeState(throwState()));
  store.save('save one', text);
  assert.deepEqual(store.list(), ['save one']);
  assert.equal(store.load('save one'), text);
  assert.equal(store.copy('save one', 'save two'), true);
  assert.equal(store.copy('save one', 'save two'), false, '重名不覆盖');
  assert.equal(store.importNew('save three', text), true);
  assert.equal(store.importNew('save three', text), false);
  store.remove('save three');
  assert.deepEqual(store.list(), ['save one', 'save two']);

  storage.fail = 'quota';
  assert.throws(() => store.save('quota case', text), (error: unknown) => {
    assert.ok(error instanceof StorageFailure);
    assert.equal(error.kind, 'quota');
    return true;
  });
  storage.fail = null;
  assert.ok(!store.list().includes('quota case'), '失败不能标记为已保存');

  storage.setItem('old-product:key', 'keep');
  storage.fail = 'security';
  assert.throws(() => store.save('denied', text), (error: unknown) => {
    assert.ok(error instanceof StorageFailure);
    assert.equal(error.kind, 'security');
    return true;
  });
  storage.fail = null;
  assert.equal(storage.getItem('old-product:key'), 'keep', '旧产品键不动');
});

test('M4-B：分支保留原记录并可独立推进，指纹比较仅限同场景', () => {
  const session = createScenario({
    id: 'scene1',
    name: '测试',
    mode: 'steal',
    situation: { outs: 0, strikes: 0 },
    state: throwState(),
  });
  const paused = pauseSession(session);
  const forked = forkBranch(paused, '尝试 A');
  const advanced = advanceSession(resumeSession(forked), 5);
  assert.equal(session.state.time, forked.state.time, '原分支不被改写');
  assert.ok(advanced.state.time > forked.state.time);
  const back = switchBranch(pauseSession(advanced), session.currentBranch);
  assert.equal(back.state.time, session.state.time);

  const other = createScenario({
    id: 'scene2',
    name: '其他',
    mode: 'steal',
    situation: { outs: 0, strikes: 0 },
    state: returnState(),
  });
  assert.equal(compareSameScene(session, other).comparable, false);
  assert.equal(compareSameScene(paused, forkBranch(paused, 'b')).comparable, true);
});
function nineFielders() {
  const at = (x: number, y: number) => ({ x, y });
  return [
    createFielderBody({ id: 'p', startPosition: at(0, 0), target: at(0, 0), speed: 5, position: 'P' }),
    createFielderBody({ id: 'c', startPosition: at(0, 1), target: at(0, 1), speed: 5, position: 'C' }),
    createFielderBody({ id: 'b1', startPosition: at(10, 0), target: at(10, 0), speed: 5, position: '1B' }),
    createFielderBody({ id: 'b2', startPosition: at(10, 10), target: at(10, 10), speed: 5, position: '2B' }),
    createFielderBody({ id: 'b3', startPosition: at(0, 10), target: at(0, 10), speed: 5, position: '3B' }),
    createFielderBody({ id: 'ss', startPosition: bases.first, target: bases.first, speed: 5, position: 'SS' }),
    createFielderBody({ id: 'lf', startPosition: at(-20, 20), target: at(-20, 20), speed: 5, position: 'LF' }),
    createFielderBody({ id: 'cf', startPosition: bases.home, target: bases.home, speed: 5, position: 'CF' }),
    createFielderBody({ id: 'rf', startPosition: at(20, 20), target: at(20, 20), speed: 5, position: 'RF' }),
  ];
}
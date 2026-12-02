// M4-B1 补充：版本/NaN/损坏导入/反向切向（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates } from '../src/domain/geometry';
import { createAdvanceState, createFielderBody, createRunnerBody } from '../src/simulation/advance';
import { twoBagPath } from '../src/simulation/path';
import { returnToBaseAtPause } from '../src/simulation/returnCommand';
import { LocalSessionStore, StorageFailure, type StorageLike } from '../src/storage/localStore';
import { createFlyingBall } from '../src/simulation/ball';
import { ENGINE_VERSION, decodeBundleJson, decodeState, encodeBundleJson, encodeState } from '../src/storage/codec';

const bases = baseCoordinates(DEFAULT_FIELD);

function curveState() {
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
  return { state, curve };
}

test('M4-B1：不同 engineVersion 只读拒绝继续', () => {
  const { state } = curveState();
  const bundle = encodeState(state, { engineVersion: '0.0.9' });
  assert.throws(() => decodeState(bundle), /只读/);
  const same = encodeState(state, { engineVersion: ENGINE_VERSION });
  assert.equal(decodeBundleJson(encodeBundleJson(same)).time, state.time);
});

test('M4-B1：encodeBundleJson 拒绝 NaN，不静默变 null', () => {
  const { state } = curveState();
  assert.throws(() => encodeState({ ...state, curveBandwidth: Number.NaN }), /非有限数字/);
  assert.throws(
    () => encodeBundleJson({ ...encodeState(state), state: { ...encodeState(state).state as object, curveBandwidth: Number.NaN } }),
    /非有限数字/,
  );
});

test('M4-B1：反向路线切向与前进方向相反', () => {
  const { state, curve } = curveState();
  const returning = returnToBaseAtPause(state, 'r1', 'first');
  const reverse = returning.runners[0].path;
  const forward = curve.tangentAt(curve.length);
  const backward = reverse.tangentAt(0);
  const dot = forward.x * backward.x + forward.y * backward.y;
  assert.ok(dot < 0, `切向应相反，实际 dot=${dot}`);
});

test('M4-B1：损坏存档在 load/import 时拒绝且不写入', () => {
  class Memory implements StorageLike {
    readonly map = new Map<string, string>();
    get length(): number {
      return this.map.size;
    }
    key(index: number): string | null {
      return [...this.map.keys()][index] ?? null;
    }
    getItem(key: string): string | null {
      return this.map.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
      this.map.set(key, value);
    }
    removeItem(key: string): void {
      this.map.delete(key);
    }
  }
  const storage = new Memory();
  const store = new LocalSessionStore(storage);
  const validate = (text: string) => decodeBundleJson(text);
  const good = encodeBundleJson(encodeState(curveState().state));
  store.save('good', good);
  assert.equal(store.load('good', validate), good);

  storage.setItem('baseball-tactics:v1:bad', '{"schemaVersion":999}');
  assert.throws(() => store.load('bad', validate), (error: unknown) => {
    assert.ok(error instanceof StorageFailure);
    assert.equal(error.kind, 'corrupt');
    return true;
  });
  assert.throws(() => store.importNew('bad2', '{"schemaVersion":999}', validate), /导入数据非法/);
  assert.ok(!store.list().includes('bad2'), '非法导入不得写入');
  assert.equal(store.load('good'), good, '损坏记录不影响其他存档');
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
test('M4-B1：真实飞球存档 roundtrip', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 30, launchAngle: (30 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0.006 },
    ground: { field: DEFAULT_FIELD, speedRetention: 0.5, infieldDecel: 2, outfieldDecel: 1 },
  });
  const state = createAdvanceState({ field: DEFAULT_FIELD, time: 0.5, fielders: nineFielders(), ball });
  const restored = decodeBundleJson(encodeBundleJson(encodeState(state)));
  assert.equal(restored.ball?.flight?.samples.length, state.ball?.flight?.samples.length);
  assert.ok((restored.ball?.flight?.samples.length ?? 0) > 0);
  assert.equal(restored.ball?.flight?.landing !== null, state.ball?.flight?.landing !== null);
});

test('M4-B1：planPending 位于下一网格的合法状态可 roundtrip', () => {
  const state = createAdvanceState({
    field: DEFAULT_FIELD,
    time: 0.25,
    paused: true,
    planEpoch: 0,
    planPending: true,
    fielders: nineFielders(),
  });
  const restored = decodeBundleJson(encodeBundleJson(encodeState(state)));
  assert.equal(restored.planPending, true);
  assert.equal(restored.planEpoch, 0);
  assert.equal(restored.time, 0.25);
});
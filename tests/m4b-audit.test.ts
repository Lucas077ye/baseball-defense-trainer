// Codex audit-codec 8 例迁移 + 合法存档不误拒绝（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD } from '../src/domain/geometry';
import { createAdvanceState, createFielderBody, createRunnerBody } from '../src/simulation/advance';
import { linePath } from '../src/simulation/path';
import { encodeState, decodeState } from '../src/storage/codec';
import { createFlyingBall } from '../src/simulation/ball';
import { LocalSessionStore, StorageFailure, type StorageLike } from '../src/storage/localStore';

const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const;

function baseState() {
  return createAdvanceState({
    field: DEFAULT_FIELD,
    fielders: POSITIONS.map((position, index) =>
      createFielderBody({
        id: position,
        position,
        startPosition: { x: index, y: 20 },
        target: { x: index, y: 20 },
        speed: 5,
      }),
    ),
    runners: [
      createRunnerBody({ id: 'r', path: linePath({ x: 0, y: 0 }, { x: 20, y: 0 }), speed: 6 }),
    ],
  });
}

function mutated(edit: (state: Record<string, unknown>) => void): unknown {
  const bundle = JSON.parse(JSON.stringify(encodeState(baseState()))) as {
    state: Record<string, unknown>;
  };
  edit(bundle.state);
  return bundle;
}

const cases: { name: string; edit: (state: Record<string, unknown>) => void }[] = [
  { name: 'missing runner rollback', edit: (state) => {
      delete (state.runners as Record<string, unknown>[])[0].rollback;
    } },
  { name: 'missing runner returnChain', edit: (state) => {
      delete (state.runners as Record<string, unknown>[])[0].returnChain;
    } },
  { name: 'owner without ball', edit: (state) => {
      state.ballOwner = 'P';
    } },
  { name: 'negative movementRevision', edit: (state) => {
      (state.fielders as Record<string, unknown>[])[0].movementRevision = -1;
    } },
  { name: 'runner speed beyond preset range', edit: (state) => {
      (state.runners as Record<string, unknown>[])[0].speed = 1000;
    } },
  { name: 'stale grid', edit: (state) => {
      state.time = 10;
    } },
  { name: 'pendingCatch with owner', edit: (state) => {
      state.ballOwner = 'P';
      state.pendingCatch = {
        id: 'x',
        ballCommandId: 'not-a-ball',
        time: 0,
        candidates: ['C'],
        ballHasTouchedGround: false,
      };
    } },
  { name: 'discontinuous composite', edit: (state) => {
      (state.runners as Record<string, unknown>[])[0].path = {
        kind: 'composite',
        parts: [
          { kind: 'line', from: { x: 0, y: 0 }, to: { x: 20, y: 0 } },
          { kind: 'line', from: { x: 50, y: 0 }, to: { x: 60, y: 0 } },
        ],
      };
    } },
];

test('M4-B1 审计：8 个坏存档全部拒绝', () => {
  const results: { name: string; rejected: boolean }[] = [];
  for (const item of cases) {
    let rejected = false;
    try {
      decodeState(mutated(item.edit));
    } catch {
      rejected = true;
    }
    results.push({ name: item.name, rejected });
  }
  const accepted = results.filter((result) => !result.rejected).map((result) => result.name);
  assert.deepEqual(accepted, [], `被错误接受：${accepted.join(', ')}`);
});

test('M4-B1 审计：合法飞球与网格暂停存档不被误拒绝', () => {
  const ball = createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: { speed: 30, launchAngle: (30 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0.006 },
    ground: { field: DEFAULT_FIELD, speedRetention: 0.5, infieldDecel: 2, outfieldDecel: 1 },
  });
  const flying = createAdvanceState({
    field: DEFAULT_FIELD,
    time: 0.5,
    fielders: baseState().fielders,
    ball,
  });
  const restoredFlying = decodeState(JSON.parse(JSON.stringify(encodeState(flying))));
  assert.ok((restoredFlying.ball?.flight?.samples.length ?? 0) > 0);

  const paused = createAdvanceState({
    field: DEFAULT_FIELD,
    time: 0.25,
    paused: true,
    planEpoch: 0,
    planPending: true,
    fielders: baseState().fielders,
  });
  const restoredPaused = decodeState(JSON.parse(JSON.stringify(encodeState(paused))));
  assert.equal(restoredPaused.planPending, true);
  assert.equal(restoredPaused.time, 0.25);
});

test('M4-B1 审计：load/import 默认严格校验', () => {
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
  const good = JSON.stringify(encodeState(baseState()));
  store.save('合法', good);
  assert.equal(store.load('合法'), good, '中文显示名可用');

  storage.setItem('baseball-tactics:v1:坏档', '{"schemaVersion":2,"engineVersion":"0.1.0-b","state":{}}');
  assert.throws(() => store.load('坏档'), (error: unknown) => {
    assert.ok(error instanceof StorageFailure);
    assert.equal(error.kind, 'corrupt');
    return true;
  });
  assert.throws(() => store.importNew('坏档2', '{"schemaVersion":2}'), /导入数据非法/);
  assert.ok(!store.list().includes('坏档2'));
});

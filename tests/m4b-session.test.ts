// M4-B3 会话持久化测试（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SIM_CONFIG } from '../src/domain/config';
import { makeSetup, startScenario } from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  pauseSession,
  recordOut,
  resumeSession,
  revertToSnapshot,
  switchBranch,
  type ScenarioSession,
} from '../src/state/scenario';
import {
  SESSION_ENGINE_VERSION,
  SESSION_SCHEMA_VERSION,
  SessionRepository,
  SessionStorageError,
  decodeSession,
  decodeSessionJson,
  encodeSession,
  encodeSessionJson,
  inspectSession,
  type StorageLike,
} from '../src/state/sessionCodec';

function stealSession(): ScenarioSession {
  const setup = makeSetup({
    mode: 'steal',
    config: {
      ...DEFAULT_SIM_CONFIG,
      steal: { pitchDuration: 0.5, runDelay: 0.2 },
      movement: { ...DEFAULT_SIM_CONFIG.movement, runnerSpeed: 6 },
    },
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
    stealingRunnerIds: ['runner1'],
  });
  return startScenario(setup, { id: 'sess-1' });
}

function advancedSession(): ScenarioSession {
  let session = stealSession();
  session = advanceSession(session, 1); // pitchCaught 暂停
  session = applyScenarioCommand(session, {
    kind: 'throw',
    receiverId: 'SS',
    receivePoint: { x: 0, y: 0 },
  });
  session = pauseSession(session);
  session = resumeSession(session);
  session = advanceSession(session, session.state.time + 0.1);
  return pauseSession(session);
}

class Memory implements StorageLike {
  readonly map = new Map<string, string>();
  fail: 'quota' | 'security' | null = null;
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
    if (this.fail === 'quota') throw new Error('QuotaExceededError');
    if (this.fail === 'security') throw new Error('SecurityError');
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('M4-B3：两分支 + 多暂停会话导出导入后历史与状态一致', () => {
  let session = advancedSession();
  const firstSnapshot = session.branches[session.currentBranch].snapshotIds[0];
  session = revertToSnapshot(session, firstSnapshot, '回退分支', 'branch-b');
  session = applyScenarioCommand(session, { kind: 'hold', runnerId: 'runner1' });
  const final = pauseSession(session);

  const json = encodeSessionJson(encodeSession(final));
  const restored = decodeSessionJson(json);
  assert.equal(restored.events.length, final.events.length);
  assert.deepEqual(restored.events, final.events);
  assert.equal(restored.currentBranch, final.currentBranch);
  assert.deepEqual(
    Object.keys(restored.branches).sort(),
    Object.keys(final.branches).sort(),
  );
  assert.ok(restored.setup !== undefined);

  // 切换、回退、继续都可用
  const main = switchBranch(restored, 'main');
  assert.equal(main.currentBranch, 'main');
  const again = revertToSnapshot(restored, firstSnapshot, '再开分支', 'branch-c');
  const resumed = resumeSession(again);
  const advanced = advanceSession(resumed, resumed.state.time + 0.1);
  assert.ok(advanced.events.length >= again.events.length);
});

test('M4-B3：仓储保存/打开/复制/导入/重命名，同名并存', () => {
  const storage = new Memory();
  let counter = 0;
  const repo = new SessionRepository(storage, {
    idFactory: () => `id-${(counter += 1)}`,
    timeFactory: () => '2026-12-01T00:00:00Z',
  });
  const session = advancedSession();
  repo.save(session);
  const opened = repo.open(session.id);
  assert.equal(opened.name, session.name);
  assert.deepEqual(repo.list().map((item) => item.id), [session.id]);

  const copyId = repo.copy(session.id, session.name);
  assert.notEqual(copyId, session.id);
  assert.equal(repo.list().length, 2, '同名可并存');

  const exported = repo.export(session.id);
  const importId = repo.importNew(exported);
  assert.notEqual(importId, session.id);
  assert.equal(repo.open(importId).name, session.name);

  repo.rename(session.id, '改过的名字');
  assert.equal(repo.open(session.id).name, '改过的名字');
});

test('M4-B3：ended 会话可存档与复盘，未知版本只读', () => {
  let session = stealSession();
  session = advanceSession(session, 1);
  session = recordOut(session);
  session = recordOut(session);
  session = recordOut(session);
  assert.equal(session.status, 'ended');
  const json = encodeSessionJson(encodeSession(session));
  const restored = decodeSessionJson(json);
  assert.equal(restored.status, 'ended');
  assert.throws(() => advanceSession(restored, 10), /已结束/);

  const bad = JSON.parse(json) as { engineVersion: string };
  bad.engineVersion = '9.9.9';
  const meta = inspectSession(bad);
  assert.equal(meta.readOnly, true);
  assert.throws(() => decodeSession(bad), /只读/);
});

test('M4-B3：坏引用/循环/游标/顶层矛盾/超限原子拒绝', () => {
  const session = advancedSession();
  const base = JSON.parse(encodeSessionJson(encodeSession(session))) as {
    scenario: Record<string, unknown>;
  };

  const badRef = JSON.parse(JSON.stringify(base)) as typeof base;
  (badRef.scenario.branches as Record<string, { parentBranchId: string | null }>).branchX = {
    ...(badRef.scenario.branches as Record<string, object>)[Object.keys(badRef.scenario.branches)[0]],
    id: 'branchX',
    parentBranchId: 'ghost',
  } as never;
  assert.throws(() => decodeSession(badRef), RangeError);

  const cycle = JSON.parse(JSON.stringify(base)) as typeof base;
  const branches = cycle.scenario.branches as Record<string, { parentBranchId: string | null }>;
  for (const branch of Object.values(branches)) branch.parentBranchId = 'main';
  (branches.main as { parentBranchId: string | null }).parentBranchId = 'main';
  assert.throws(() => decodeSession(cycle), RangeError);

  const cursor = JSON.parse(JSON.stringify(base)) as typeof base;
  const snaps = cursor.scenario.snapshots as Record<string, { eventCursor: number }>;
  Object.values(snaps)[0].eventCursor = 99999;
  assert.throws(() => decodeSession(cursor), RangeError);

  const mismatch = JSON.parse(JSON.stringify(base)) as typeof base;
  (mismatch.scenario as { currentBranch: string }).currentBranch = 'ghost';
  assert.throws(() => decodeSession(mismatch), RangeError);

  const version = JSON.parse(JSON.stringify(base)) as { schemaVersion: number };
  version.schemaVersion = SESSION_SCHEMA_VERSION + 1;
  assert.throws(() => decodeSession(version), /未知/);

  const huge = JSON.stringify({ ...base, big: 'x'.repeat(11 * 1024 * 1024) });
  assert.throws(() => decodeSessionJson(huge), /10 MB/);
});

test('M4-B3：quota/security 失败不写入且保留其他会话', () => {
  const storage = new Memory();
  let counter = 100;
  const repo = new SessionRepository(storage, {
    idFactory: () => `id-${(counter += 1)}`,
    timeFactory: () => '2026-12-01T00:00:00Z',
  });
  const session = advancedSession();
  repo.save(session);
  storage.setItem('old-product:keep', 'ok');

  storage.fail = 'quota';
  assert.throws(() => repo.save({ ...session, id: 'quota-1' }), (error: unknown) => {
    assert.ok(error instanceof SessionStorageError);
    assert.equal(error.kind, 'quota');
    return true;
  });
  storage.fail = 'security';
  assert.throws(() => repo.save({ ...session, id: 'denied-1' }), (error: unknown) => {
    assert.ok(error instanceof SessionStorageError);
    assert.equal(error.kind, 'security');
    return true;
  });
  storage.fail = null;
  assert.equal(repo.open(session.id).id, session.id);
  assert.ok(!repo.list().some((item) => item.id === 'quota-1'));
  assert.equal(storage.getItem('old-product:keep'), 'ok');
});

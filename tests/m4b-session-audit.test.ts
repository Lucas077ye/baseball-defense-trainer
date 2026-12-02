// M4-B3 审计反例：pitchCaught 网格、准备态 resume、严格会话校验（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SIM_CONFIG } from '../src/domain/config';
import { makeSetup, prepareScenario, startScenario } from '../src/state/setup';
import {
  advanceSession,
  endScenario,
  pauseSession,
  resumeSession,
  revertToSnapshot,
  type ScenarioSession,
} from '../src/state/scenario';
import {
  SessionRepository,
  SessionStorageError,
  decodeSession,
  decodeSessionJson,
  encodeSession,
  encodeSessionJson,
  type StorageLike,
} from '../src/state/sessionCodec';

function stealSession(): ScenarioSession {
  return startScenario(
    makeSetup({
      mode: 'steal',
      config: {
        ...DEFAULT_SIM_CONFIG,
        steal: { pitchDuration: 0.5, runDelay: 0.2 },
        movement: { ...DEFAULT_SIM_CONFIG.movement, runnerSpeed: 6 },
      },
      runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
      stealingRunnerIds: ['runner1'],
    }),
    { id: 'audit-steal' },
  );
}

test('M4-B3 审计：pitchCaught 边界 planPending=true，保存后恢复推进一致', () => {
  const caught = advanceSession(stealSession(), 1);
  assert.equal(caught.state.pauseReason, 'pitchCaught');
  assert.ok(Math.abs(caught.state.time - 0.5) < 1e-9);
  assert.equal(caught.state.planPending, true, '0.5 恰在网格');

  const json = encodeSessionJson(encodeSession(caught));
  const restored = decodeSessionJson(json);
  assert.equal(restored.state.planPending, true);
  assert.equal(restored.state.planEpoch, caught.state.planEpoch);

  const left = advanceSession(resumeSession(caught), 2);
  const right = advanceSession(resumeSession(restored), 2);
  assert.deepEqual(JSON.parse(JSON.stringify(encodeSession(right))), JSON.parse(JSON.stringify(encodeSession(left))));
});

test('M4-B3 审计：回退 s0 后 resume 重新投球，不把球留在 P', () => {
  const started = stealSession();
  const later = advanceSession(started, 1);
  const reverted = revertToSnapshot(later, 's0', '准备态重开');
  assert.equal(reverted.status, 'paused');
  const resumed = resumeSession(reverted);
  assert.ok(resumed.state.pitch !== null, 'resume 后重新开始投球');
  assert.equal(resumed.state.ballOwner, null);
  const caught = advanceSession(resumed, 1);
  assert.equal(caught.state.pauseReason, 'pitchCaught');
  assert.ok(Math.abs(caught.state.time - 0.5) < 1e-9);
});

test('M4-B3 审计：顶层局面/状态/事件与当前分支不一致时拒绝', () => {
  const session = stealSession();
  const base = JSON.parse(encodeSessionJson(encodeSession(session))) as {
    scenario: Record<string, unknown>;
  };
  const outsMismatch = JSON.parse(JSON.stringify(base)) as typeof base;
  outsMismatch.scenario.outs = 1;
  assert.throws(() => decodeSession(outsMismatch), RangeError);

  const statusMismatch = JSON.parse(JSON.stringify(base)) as typeof base;
  statusMismatch.scenario.status = 'paused';
  assert.throws(() => decodeSession(statusMismatch), RangeError);

  const missingName = JSON.parse(JSON.stringify(base)) as { scenario: Record<string, unknown> };
  delete missingName.scenario.name;
  assert.throws(() => decodeSession(missingName), /name/);

  const eventsMismatch = JSON.parse(JSON.stringify(base)) as { scenario: Record<string, unknown> };
  eventsMismatch.scenario.events = [{ id: 'x', kind: 'y', time: 0, entityId: 'a', commandId: 'b' }];
  assert.throws(() => decodeSession(eventsMismatch), RangeError);
});

test('M4-B3 审计：__proto__ 键与指纹伪造拒绝', () => {
  const session = stealSession();
  const text = encodeSessionJson(encodeSession(session));
  const marker = text.lastIndexOf('{');
  const polluted = text.slice(0, marker + 1) + '"__proto__":{"x":1},' + text.slice(marker + 1);
  assert.throws(() => decodeSessionJson(polluted), RangeError);

  const tampered = JSON.parse(text) as { scenario: Record<string, unknown> };
  tampered.scenario.initialFingerprint = 'fp2-deadbeef';
  assert.throws(() => decodeSession(tampered), /指纹/);
});

class Memory implements StorageLike {
  readonly map = new Map<string, string>();
  fail: 'quota' | 'security' | null = null;
  get length(): number {
    if (this.fail === 'security') throw new Error('SecurityError');
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    if (this.fail === 'security') throw new Error('SecurityError');
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.fail === 'quota') throw new Error('QuotaExceededError');
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('M4-B3 审计：仓储保存前校验，权限错误不伪装损坏', () => {
  const storage = new Memory();
  const repo = new SessionRepository(storage, {
    idFactory: () => 'new-id',
    timeFactory: () => '2026-12-01T00:00:00Z',
  });
  const session = stealSession();
  const corrupted = { ...session, initialFingerprint: 'fp2-bad' };
  assert.throws(() => repo.save(corrupted), RangeError);
  assert.equal(storage.map.size, 0, '非法会话不写入');

  repo.save(session);
  storage.fail = 'security';
  assert.throws(() => repo.list(), (error: unknown) => {
    assert.ok(error instanceof SessionStorageError);
    assert.equal(error.kind, 'security');
    return true;
  });
});
test('M4-B3 审计：主动结束情景可导出导入并保持复盘状态', () => {
  const paused = pauseSession(stealSession());
  const ended = endScenario(paused);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.endReason, 'manual');
  assert.ok(ended.situation.outs < 3, '不必到三出局也可结束');

  const restored = decodeSessionJson(encodeSessionJson(encodeSession(ended)));
  assert.equal(restored.status, 'ended');
  assert.equal(restored.endReason, 'manual');
  assert.throws(() => advanceSession(restored, 10), /已结束/);

  const back = revertToSnapshot(restored, 's0', '结束前复盘');
  assert.equal(back.status, 'paused');
  assert.equal(back.endReason, null);
});
test('M4-B3 审计：准备局面可保存为暂停草稿并恢复', () => {
  const draft = prepareScenario(makeSetup({ mode: 'hit', name: '准备草稿' }), { id: 'draft-1', name: '准备草稿' });
  assert.equal(draft.status, 'paused');
  assert.equal(draft.state.time, 0);
  assert.ok(draft.setup);
  const restored = decodeSessionJson(encodeSessionJson(encodeSession(draft)));
  assert.equal(restored.status, 'paused');
  assert.equal(restored.mode, 'hit');
  assert.ok(restored.setup);
  assert.equal(restored.setup?.name, '准备草稿');
  assert.equal(restored.state.paused, true);
});
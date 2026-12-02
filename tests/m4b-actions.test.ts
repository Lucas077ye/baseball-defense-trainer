// M4-B3 ActionRecord 与历史指标（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SIM_CONFIG } from '../src/domain/config';
import { makeSetup, startScenario } from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  compareSameScene,
  forkBranch,
  pauseSession,
  resumeSession,
  type ScenarioSession,
} from '../src/state/scenario';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';

function stealSession(): ScenarioSession {
  return startScenario(
    makeSetup({
      mode: 'steal',
      config: {
        ...DEFAULT_SIM_CONFIG,
        steal: { pitchDuration: 0.5, runDelay: 0 },
        movement: { ...DEFAULT_SIM_CONFIG.movement, runnerSpeed: 6 },
      },
      runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
      stealingRunnerIds: ['runner1'],
    }),
    { id: 'actions-1' },
  );
}

test('M4-B3 actions：成功命令记录、失败不记录、同刻唯一', () => {
  let session = advanceSession(stealSession(), 0.5); // pitchCaught 暂停
  const before = session.actions.length;
  assert.equal(session.actions.length, 0);

  session = applyScenarioCommand(session, { kind: 'hold', runnerId: 'runner1' });
  session = applyScenarioCommand(session, { kind: 'fielderTarget', fielderId: 'SS', target: { x: 1, y: 1 } });
  session = applyScenarioCommand(session, {
    kind: 'throw',
    receiverId: '1B',
    receivePoint: { x: 0, y: 0 },
  });
  assert.equal(session.actions.length, before + 3);
  const ids = session.actions.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length, 'action id 唯一');

  const snapshot = session.actions.length;
  assert.throws(() =>
    applyScenarioCommand(session, { kind: 'retarget', runnerId: 'ghost', base: 'first', route: 'direct' }),
  );
  assert.equal(session.actions.length, snapshot, '失败命令不写 action');
});

test('M4-B3 actions：已完成传球在 throw 为 null 后仍可算完整耗时并带状态', () => {
  let session = advanceSession(stealSession(), 0.5);
  session = applyScenarioCommand(session, {
    kind: 'throw',
    receiverId: '1B',
    receivePoint: { x: 0, y: 0 },
  });
  const planned = compareSameScene(session, session).throwDurations[0];
  assert.equal(planned.leftStatus, 'planned');

  let advanced = resumeSession(session);
  for (let guard = 0; guard < 50 && advanced.state.throw !== null; guard += 1) {
    advanced = advanceSession(advanced, advanced.state.time + 0.5);
    if (advanced.state.pendingCatch) break;
    if (advanced.status === 'paused') advanced = resumeSession(advanced);
  }
  assert.equal(advanced.state.throw, null, '传球已完成');
  const completed = compareSameScene(advanced, advanced).throwDurations[0];
  assert.equal(completed.leftStatus, 'completed');
  assert.ok(completed.left !== null && completed.left > 0);

  const possession = compareSameScene(advanced, advanced).possessionTime;
  assert.ok(possession.left !== null);
  assert.equal(possession.delta, 0);
});

test('M4-B3 actions：不同接应点分支 delta 与回退/JSON 恢复一致', () => {
  let base = advanceSession(stealSession(), 0.5);
  const paused = pauseSession(base);
  const branchA = forkBranch(paused, 'A', 'branch-a');
  const branchB = forkBranch(paused, 'B', 'branch-b');
  const a = applyScenarioCommand(branchA, { kind: 'throw', receiverId: '1B', receivePoint: { x: 0, y: 0 } });
  const b = applyScenarioCommand(branchB, { kind: 'throw', receiverId: 'CF', receivePoint: { x: 10, y: 70 } });

  const comparison = compareSameScene(a, b);
  const entry = comparison.throwDurations[0];
  assert.ok(entry.left !== null && entry.right !== null && entry.delta !== null);
  assert.ok(Math.abs(entry.delta - (entry.right - entry.left)) < 1e-9);

  const backup = decodeSessionJson(encodeSessionJson(encodeSession(b)));
  const restored = compareSameScene(a, backup);
  assert.deepEqual(restored.throwDurations, comparison.throwDurations);
  assert.deepEqual(restored.runners, comparison.runners);

  const reverted = forkBranch(paused, 'C', 'branch-c');
  assert.deepEqual(reverted.actions, paused.actions, '回退仅继承该点前 action');
});

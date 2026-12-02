// M4-B3 真实分支指标（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SIM_CONFIG } from '../src/domain/config';
import { baseCoordinates, distance } from '../src/domain/geometry';
import {
  advanceSession,
  applyScenarioCommand,
  compareSameScene,
  forkBranch,
  pauseSession,
  resumeSession,
  type ScenarioSession,
} from '../src/state/scenario';
import { makeSetup, previewHit, startScenario } from '../src/state/setup';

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
    { id: 'metrics-1' },
  );
}

test('M4-B3 指标：两分支真实已走距离含当前段，delta 正确', () => {
  let base = stealSession();
  base = advanceSession(base, 0.5);
  const paused = pauseSession(base);
  const branchA = forkBranch(paused, 'A', 'branch-a');
  const branchB = forkBranch(paused, 'B', 'branch-b');

  const advancedA = advanceSession(resumeSession(branchA), 1.0);
  const advancedB = advanceSession(resumeSession(branchB), 2.0);
  const comparison = compareSameScene(pauseSession(advancedA), pauseSession(advancedB));
  assert.equal(comparison.comparable, true);
  const runner = comparison.runners.find((item) => item.runnerId === 'runner1')!;
  assert.ok(runner.left !== null && runner.right !== null);
  assert.ok(Math.abs((runner.right! - runner.left!) - 6) < 1e-6, `1 s × 6 m/s，实际 ${runner.right! - runner.left!}`);
});

test('M4-B3 指标：传球完整耗时按分支比较，缺数据给 null 与原因', () => {
  let base = stealSession();
  base = advanceSession(base, 0.5);
  const paused = pauseSession(base);
  const branchA = forkBranch(paused, 'A', 'branch-a');
  const branchB = forkBranch(paused, 'B', 'branch-b');
  const short = applyScenarioCommand(branchA, {
    kind: 'throw',
    receiverId: 'SS',
    receivePoint: { x: 0, y: 0 },
  });
  const long = applyScenarioCommand(branchB, {
    kind: 'throw',
    receiverId: 'CF',
    receivePoint: { x: 10, y: 70 },
  });
  const comparison = compareSameScene(short, long);
  assert.ok(comparison.throwDurations.length >= 1);
  const full = comparison.throwDurations[0];
  assert.ok(full.left !== null && full.right !== null && full.delta !== null);
  assert.ok(Math.abs(full.delta! - (full.right! - full.left!)) < 1e-9);

  const noPossession = compareSameScene(branchA, branchB);
  if (noPossession.possessionTime.left === null || noPossession.possessionTime.right === null) {
    assert.ok(noPossession.possessionTime.reason !== null, '缺数据必须给出原因');
  }
});

test('M4-B3 指标：不同初始指纹拒绝比较', () => {
  const a = stealSession();
  const b = startScenario(
    makeSetup({
      mode: 'steal',
      config: { ...DEFAULT_SIM_CONFIG, ground: { ...DEFAULT_SIM_CONFIG.ground, speedRetention: 0.2 } },
      runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
      stealingRunnerIds: ['runner1'],
    }),
    { id: 'metrics-2' },
  );
  const comparison = compareSameScene(a, b);
  assert.equal(comparison.comparable, false);
  assert.ok(comparison.reason !== null);
});

test('M4-B3：preview 与实际飞行逐样本位置一致', () => {
  const setup = makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, launchAngle: (28 * Math.PI) / 180 } });
  const preview = previewHit(setup);
  const session = startScenario(setup, { id: 'preview-samples' });
  const samples = session.state.ball?.flight?.samples ?? [];
  assert.equal(samples.length, preview.flight?.samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    assert.ok(Math.abs(samples[index].time - preview.flight!.samples[index].time) < 1e-9);
    assert.ok(distance(samples[index].position, preview.flight!.samples[index].position) < 1e-9);
  }
  const bases = baseCoordinates(session.state.field);
  if (preview.landing) {
    assert.ok(distance(preview.landing, session.state.ball!.flight!.landing!.position) < 1e-9);
  }
  void bases;

});

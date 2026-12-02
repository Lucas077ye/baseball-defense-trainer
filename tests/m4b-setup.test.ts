// M4-B2 setup 工厂测试（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SIM_CONFIG } from '../src/domain/config';
import { baseCoordinates, distance } from '../src/domain/geometry';
import { fielderPositionAt } from '../src/simulation/advance';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';
import { runnerProgressAt } from '../src/simulation/advance';
import { advanceSession, applyScenarioCommand, pauseSession, resumeSession } from '../src/state/scenario';
import {
  makeSetup,
  previewHit,
  startScenario,
  validateSetup,
  type SetupState,
} from '../src/state/setup';

function hitSetup(overrides: Partial<SetupState> = {}): SetupState {
  return makeSetup({ name: '默认击球', mode: 'hit', ...overrides });
}

test('M4-B2 setup：默认 9 人、hit 唯一 batter、steal 无 batter 且投球已开始', () => {
  const hit = startScenario(hitSetup(), { id: 'hit-a' });
  assert.equal(hit.state.fielders.length, 9);
  assert.equal(hit.state.runners.filter((runner) => runner.id === 'batter').length, 1);
  assert.ok(hit.state.ball !== null);
  assert.equal(hit.state.time, 0);
  assert.equal(hit.status, 'running');

  const step = advanceSession(hit, 0.1);
  if (step.status === 'paused') {
    assert.ok(step.state.time > 0 || step.state.pauseReason !== 'catchChoice', '默认球不在 t0 被接');
  }

  const steal = startScenario(
    makeSetup({
      mode: 'steal',
      runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
      stealingRunnerIds: ['runner1'],
    }),
    { id: 'steal-a' },
  );
  assert.equal(steal.state.runners.some((runner) => runner.id === 'batter'), false);
  assert.equal(steal.state.ballOwner, null);
  assert.ok(steal.state.pitch !== null);
});

test('M4-B2 setup：C16 只经 setup/startScenario/advanceSession', () => {
  const setup = makeSetup({
    mode: 'steal',
    config: {
      ...DEFAULT_SIM_CONFIG,
      steal: { pitchDuration: 0.5, runDelay: 0.2 },
      movement: { ...DEFAULT_SIM_CONFIG.movement, runnerSpeed: 6 },
    },
    runners: [
      { originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' },
      { originBase: 'second', leadOff: 0, route: 'direct', targetBase: 'third' },
    ],
    stealingRunnerIds: ['runner1'],
  });
  const session = startScenario(setup, { id: 'c16' });
  assert.equal(session.status, 'running');
  const caught = advanceSession(session, 2);
  assert.equal(caught.state.pauseReason, 'pitchCaught');
  assert.ok(Math.abs(caught.state.time - 0.5) < 1e-9);
  const stealing = caught.state.runners.find((runner) => runner.id === 'runner1')!;
  const waiting = caught.state.runners.find((runner) => runner.id === 'runner2')!;
  assert.ok(Math.abs(runnerProgressAt(stealing, 0.5) - 1.8) < 1e-6);
  assert.equal(waiting.command, 'hold');
  assert.ok(Math.abs(runnerProgressAt(waiting, 0.5)) < 1e-9);
});

test('M4-B2 setup：两垒曲线经过中间垒，提前离垒可从中间垒返回', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 3, route: 'twoBag', targetBase: 'third' }],
  });
  const session = startScenario(setup, { id: 'twobag' });
  const path = session.state.runners.find((runner) => runner.id === 'runner1')!.path;
  const second = baseCoordinates(session.state.field).second;
  let closest = Number.POSITIVE_INFINITY;
  for (let index = 0; index <= 1000; index += 1) {
    const point = path.pointAt((path.length * index) / 1000);
    closest = Math.min(closest, distance(point, second));
  }
  assert.ok(closest < 1e-3, `两垒曲线经过二垒（最近 ${closest}）`);

  const advanced = advanceSession(session, 8);
  const paused = pauseSession(advanced);
  const returning = applyScenarioCommand(paused, {
    kind: 'return',
    runnerId: 'runner1',
    base: 'first',
  });
  assert.ok(returning.state.runners.some((runner) => runner.returning));
});

test('M4-B2 setup：previewHit 与实际出球一致，开始不耗时', () => {
  const setup = hitSetup({ hit: { ...makeSetup().hit, launchAngle: (25 * Math.PI) / 180 } });
  const preview = previewHit(setup);
  const session = startScenario(setup, { id: 'preview' });
  assert.ok(preview.flight !== null);
  assert.equal(session.state.ball?.flight?.samples.length, preview.flight?.samples.length);
  assert.ok(
    Math.abs((session.state.ball?.flight?.duration ?? 0) - (preview.flight?.duration ?? 0)) < 1e-9,
  );
  assert.equal(session.state.time, 0);
});

test('M4-B2 setup：开始后修改原 setup/config 不污染会话', () => {
  const setup = hitSetup();
  const session = startScenario(setup, { id: 'freeze' });
  const beforeConfig = session.config.sim.ground.speedRetention;
  const beforeX = session.state.fielders[0].startPosition.x;
  setup.config.ground.speedRetention = 0.99;
  setup.fielders[0].x = 99;
  assert.equal(session.config.sim.ground.speedRetention, beforeConfig);
  assert.equal(session.state.fielders[0].startPosition.x, beforeX);
  assert.ok(Object.isFrozen(session.config.sim.ground));
});

test('M4-B2 setup：指纹随地面/恢复/出球角变化，仅改名字不变', () => {
  const base = startScenario(hitSetup(), { id: 'fp-a' });
  const renamed = startScenario(hitSetup({ name: '另一个名字' }), { id: 'fp-b' });
  assert.equal(renamed.initialFingerprint, base.initialFingerprint);
  const ground = startScenario(
    hitSetup({ config: { ...DEFAULT_SIM_CONFIG, ground: { ...DEFAULT_SIM_CONFIG.ground, speedRetention: 0.3 } } }),
    { id: 'fp-c' },
  );
  assert.notEqual(ground.initialFingerprint, base.initialFingerprint);
  const recovery = startScenario(
    hitSetup({ config: { ...DEFAULT_SIM_CONFIG, recovery: { minDelay: 5 } } }),
    { id: 'fp-d' },
  );
  assert.notEqual(recovery.initialFingerprint, base.initialFingerprint);
  const angle = startScenario(
    hitSetup({ hit: { ...makeSetup().hit, launchAngle: (35 * Math.PI) / 180 } }),
    { id: 'fp-e' },
  );
  assert.notEqual(angle.initialFingerprint, base.initialFingerprint);
});

test('M4-B2 setup：非法参数原子拒绝', () => {
  const duplicatePosition = hitSetup();
  duplicatePosition.fielders[1] = { ...duplicatePosition.fielders[0] };
  assert.throws(() => validateSetup(duplicatePosition), /重复守备位置/);
  assert.throws(() => validateSetup(makeSetup({ outs: 3 as never })), /outs/);
  assert.throws(
    () =>
      validateSetup(
        makeSetup({
          mode: 'steal',
          runners: [
            { originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' },
            { originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' },
          ],
        }),
      ),
    /重复起跑垒/,
  );
  assert.throws(
    () =>
      validateSetup(
        makeSetup({ runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'third' }] }),
      ),
    /目标垒与路线不符/,
  );
});
test('M4-B2 setup：默认击球外野自动追球并出现接球机会，存档恢复保持', () => {
  const started = startScenario(makeSetup({ mode: 'hit' }), { id: 'auto-of' });
  const outfield = started.state.fielders.filter((fielder) => ['LF', 'CF', 'RF'].includes(fielder.position ?? ''));
  assert.equal(outfield.length, 3);
  for (const fielder of outfield) {
    assert.equal(fielder.targetKind, 'auto', `${fielder.position} 应为自动追球`);
  }
  const starts = new Map(outfield.map((fielder) => [fielder.id, fielder.startPosition]));

  let current = started;
  let caught = false;
  for (let guard = 0; guard < 120; guard += 1) {
    if (current.status === 'paused') {
      if (current.state.pendingCatch) {
        caught = true;
        break;
      }
      current = resumeSession(current);
    }
    current = advanceSession(current, current.state.time + 0.2);
  }
  assert.ok(caught, '默认击球应出现接球机会');
  const moved = current.state.fielders.some((fielder) => {
    const start = starts.get(fielder.id);
    return start && distance(fielderPositionAt(fielder, current.state.time), start) > 1;
  });
  assert.ok(moved, '至少一名外野手实际移动追球');

  const backup = decodeSessionJson(encodeSessionJson(encodeSession(current)));
  for (const fielder of backup.state.fielders.filter((item) => ['LF', 'CF', 'RF'].includes(item.position ?? ''))) {
    assert.equal(fielder.targetKind, 'auto');
  }
});
// 局面结束判断：打者出局 != 局面结束；球/跑者仍在运动时不得显示自然完成。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSetup, startScenario } from '../src/state/setup';
import { pauseSession, type ScenarioSession } from '../src/state/scenario';
import { describePlayStatus } from '../src/state/playStatus';

function pausedSession(id: string, outs = 0): ScenarioSession {
  return pauseSession(
    startScenario(
      makeSetup({
        mode: 'hit',
        outs,
        runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
      }),
      { id },
    ),
  );
}

function withState(session: ScenarioSession, patch: Partial<ScenarioSession['state']>): ScenarioSession {
  return { ...session, state: { ...session.state, ...patch } };
}

test('打者已出局但垒上跑者仍在推进：不显示完成，仍可提前结束', () => {
  const base = pausedSession('play-batter-out', 1);
  const batter = base.state.runners.find((runner) => runner.id === 'batter')!;
  const state = withState(base, {
    ball: null,
    ballOwner: 'LF',
    pendingCatch: null,
    throw: null,
    recovery: null,
    outRunners: [{ runnerId: 'batter', time: 0, reason: 'force', position: { x: 0, y: 0 }, runner: batter, distance: 0 }],
  });
  const status = describePlayStatus(state);
  assert.equal(status.batterOut, true);
  assert.equal(status.flow, 'live');
  assert.equal(status.natural, false);
  assert.equal(status.canOpenNextBatter, true);
  assert.ok(!status.title.includes('完成'), '不得把打者出局当成整局面完成');
  assert.ok(status.detail.includes('提前结束'));
});

test('球仍在空中/滚动时不宣称完成；持稳且跑者停止后才是自然完成', () => {
  const base = pausedSession('play-ball-live');
  const airborne = withState(base, { ballOwner: null, pendingCatch: null, throw: null, recovery: null });
  assert.equal(describePlayStatus(airborne).flow, 'live');

  const runnersStopped = base.state.runners.map((runner) => ({
    ...runner,
    command: 'hold' as const,
    startProgress: runner.limitProgress,
    startTime: base.state.time,
    returning: false,
  }));
  const settled = withState(base, {
    ball: null,
    ballOwner: 'SS',
    runners: runnersStopped,
    pendingCatch: null,
    throw: null,
    recovery: null,
  });
  const status = describePlayStatus(settled);
  assert.equal(status.flow, 'settled');
  assert.equal(status.natural, true);
  assert.equal(status.canOpenNextBatter, true);
  assert.ok(status.title.includes('自然完成'));
});

test('返垒已到达目标垒：remaining=0 时按已到垒处理，不误报仍在返垒', () => {
  const base = pausedSession('play-return-arrived');
  const runners = base.state.runners.map((runner) => ({
    ...runner,
    command: 'run' as const,
    startProgress: runner.limitProgress,
    startTime: base.state.time,
    returning: true,
  }));
  const settled = withState(base, {
    ball: null,
    ballOwner: 'SS',
    runners,
    pendingCatch: null,
    throw: null,
    recovery: null,
  });
  const status = describePlayStatus(settled);
  assert.equal(status.flow, 'settled');
  assert.ok(!status.detail.includes('返垒'));
});

test('接球机会/传球/恢复待处理时不能打开下一打者', () => {
  const base = pausedSession('play-pending');
  const pending = withState(base, {
    pendingCatch: { id: 'catch-x' } as unknown as ScenarioSession['state']['pendingCatch'],
  });
  const status = describePlayStatus(pending);
  assert.equal(status.flow, 'pending');
  assert.equal(status.natural, false);
  assert.equal(status.canOpenNextBatter, false);
});

test('第三出局提示半局结束，不引导下一打者', () => {
  const base = pausedSession('play-third-out', 2);
  const state = withState(base, {
    ball: null,
    ballOwner: 'SS',
    pendingCatch: null,
    throw: null,
    recovery: null,
  });
  const status = describePlayStatus({ ...state, situation: { ...state.situation, outs: 3 } });
  assert.equal(status.flow, 'thirdOut');
  assert.equal(status.canOpenNextBatter, false);
  assert.ok(status.title.includes('半局结束'));
  assert.ok(status.detail.includes('新半局'));
});

// 暂停说明纯函数测试（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAdvanceState, createFielderBody, createRunnerBody } from '../src/simulation/advance';
import { baseCoordinates } from '../src/domain/geometry';
import { linePath } from '../src/simulation/path';
import { explainPause } from '../src/state/pauseExplain';

test('P1 接球机会：落地状态与全部候选，同刻事件不丢', () => {
  const base = createAdvanceState({ paused: true, time: 3 });
  const state = {
    ...base,
    pendingCatch: {
      id: 'c1',
      ballCommandId: 'ball#0',
      time: 3,
      candidates: ['CF', 'LF'],
      ballHasTouchedGround: true,
    },
  } as typeof base;
  const events = [
    { time: 3, kind: 'runnerArrived', entityId: 'runner1' },
    { time: 3, kind: 'fielderArrived', entityId: 'CF' },
    { time: 3, kind: 'catchOpportunity', entityId: 'catch' },
    { time: 3, kind: 'runnerPassedBase', entityId: 'runner1' },
    { time: 3, kind: 'ballTouchedDown', entityId: 'ball' },
  ];
  const explanation = explainPause({ state, situation: { outs: 0, strikes: 0 }, status: 'paused', endReason: null }, events);
  assert.match(explanation.title, /接球机会/);
  assert.match(explanation.title, /落地/);
  assert.ok(explanation.points.some((point) => point.includes('CF、LF')));
  for (const expected of ['跑者1', 'CF', 'catch', 'ball']) {
    assert.ok(explanation.points.some((point) => point.includes(expected)), `缺少事件实体 ${expected}`);
  }
});

test('P2 恢复：最低延迟、处理者与到位要求', () => {
  const base = createAdvanceState({ paused: true, time: 5 });
  const state = {
    ...base,
    recovery: { ballCommandId: 'ball#0', handlerId: 'CF', minDelay: 3, startedAt: 1 },
  } as typeof base;
  const explanation = explainPause({ state, situation: { outs: 0, strikes: 0 }, status: 'paused', endReason: null }, []);
  assert.equal(explanation.title, '漏接恢复');
  assert.ok(explanation.points.some((point) => point.includes('最低 3.0 s')));
  assert.ok(explanation.points.some((point) => point.includes('实际到球旁')));
});

test('P3 边界不谎称停在界内；球停无持球者建议守备接近', () => {
  const boundary = explainPause({ state: { ...createAdvanceState({ paused: true, time: 4 }), pauseReason: 'boundary' }, situation: { outs: 0, strikes: 0 }, status: 'paused', endReason: null }, []);
  assert.ok(!boundary.points.some((point) => point.includes('停在边界内')));
  assert.ok(boundary.points.some((point) => point.includes('地面球到界') || point.includes('空中越界')));
  const stopped = explainPause({ state: { ...createAdvanceState({ paused: true, time: 4, ballOwner: null }), pauseReason: 'ballStopped' }, situation: { outs: 0, strikes: 0 }, status: 'paused', endReason: null }, []);
  assert.ok(stopped.points.some((point) => point.includes('安排守备移动到球旁')));
  const noAction = explainPause({ state: { ...createAdvanceState({ paused: true, time: 4 }), pauseReason: 'noAction' }, situation: { outs: 0, strikes: 0 }, status: 'paused', endReason: null }, []);
  assert.equal(noAction.title, '暂无后续行动');
  assert.ok(!noAction.points.some((point) => point.includes('窗口') || point.includes('上限')));
});

test('P4 running/setup 用对应标题，不显示暂停', () => {
  const running = explainPause({ state: createAdvanceState({ paused: false, time: 2 }), situation: { outs: 0, strikes: 0 }, status: 'running', endReason: null }, []);
  assert.equal(running.title, '进行中');
  const setup = explainPause({ state: createAdvanceState({ paused: true, time: 0 }), situation: { outs: 0, strikes: 0 }, status: 'setup', endReason: null }, []);
  assert.equal(setup.title, '准备局面');
});


test('P5 传球完成：目标垒名/剩余路程/hold 原地', () => {
  const bases = baseCoordinates(createAdvanceState().field);
  const path = linePath(bases.home, bases.first);
  const runner = createRunnerBody({ id: 'runner1', path, speed: 2, command: 'hold' });
  const catcher = createFielderBody({ id: 'C', startPosition: bases.home, target: bases.home, speed: 5, position: 'C' });
  const state = {
    ...createAdvanceState({ paused: true, time: 2, ballOwner: 'C', runners: [runner], fielders: [catcher] }),
    pauseReason: 'throwComplete',
  };
  const explanation = explainPause({ state, situation: { outs: 0, strikes: 0 }, status: 'paused', endReason: null }, []);
  assert.equal(explanation.title, '传球完成');
  assert.ok(explanation.points.some((point) => point.includes('一垒')));
  assert.ok(explanation.points.some((point) => point.includes('原地停留') && point.includes('剩余')));
  assert.ok(!explanation.points.some((point) => point.includes('目标进度')));
  assert.ok(explanation.points.some((point) => point.includes('持球者 C')));
});

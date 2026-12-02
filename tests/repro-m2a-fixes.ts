// M2-A 修正轮：三个问题的修复前后对照（不是测试）
//   node node_modules\esbuild\bin\esbuild tests/repro-m2a-fixes.ts --bundle --format=cjs --platform=node --outfile=tests/.repro-fixes.cjs
//   node tests/.repro-fixes.cjs

import { DEFAULT_FIELD, pointOnBearing, vec2 } from '../src/domain/geometry';
import { isOutsideField } from '../src/simulation/ball';
import { buildGroundRoll } from '../src/simulation/motion';
import { linePath } from '../src/simulation/path';
import {
  advance,
  ballStateAt,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createRunnerBody,
  resumeSimulation,
  runnerPositionAt,
} from '../src/simulation/advance';
import { advanceToNextEvent } from '../src/simulation/timeline';

function line(label: string, value: string): void {
  console.log(`${label}：${value}`);
}

// ---------------------------------------------------------------- 1. 暂停状态

const runner = createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6, limitProgress: 3 });
const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 10), speed: 5 });
const pausedState = createAdvanceState({ runners: [runner], fielders: [fielder] });

const first = advanceToNextEvent(pausedState);
const oldStyleState = { ...first.state, paused: false };
const oldStyleAdvance = advance(oldStyleState, 1);

console.log('=== 1. 事件暂停 ===');
line('暂停原因 / 时刻', `${first.reason} / ${first.time.toFixed(6)} s`);
line('修复后 state.paused', String(first.state.paused));
line('修复前形态（paused=false）再 advance 1 s 的时间', `${oldStyleAdvance.state.time.toFixed(6)} s`);
line('暂停中 advance 的时间', `${advance(first.state, 1).state.time.toFixed(6)} s`);
line('暂停中 advanceToNextEvent 的原因', advanceToNextEvent(first.state).reason);

const resumed = resumeSimulation(first.state);
line('显式继续后的 paused / 时间', `${resumed.paused} / ${resumed.time.toFixed(6)} s`);
line('继续后跑者位置', `(${runnerPositionAt(resumed.runners[0], resumed.time).x.toFixed(6)}, ${runnerPositionAt(resumed.runners[0], resumed.time).y.toFixed(6)})`);

const second = advanceToNextEvent(resumed);
line('继续后的下一事件', `${second.reason} @ ${second.time.toFixed(6)} s`);

// ---------------------------------------------------------------- 2. 边界静止

const stationaryRoll = buildGroundRoll({
  start: pointOnBearing(DEFAULT_FIELD.outfieldRadius, 0),
  direction: vec2(0, 1),
  initialSpeed: 0,
  decels: [1.5],
});
const stationaryBall = createBallBody({ id: 'ball', roll: stationaryRoll, startTime: 0 });
const probe = {
  x: stationaryRoll.start.x + stationaryRoll.direction.x * 1e-6,
  y: stationaryRoll.start.y + stationaryRoll.direction.y * 1e-6,
};
const stationaryNext = advanceToNextEvent(createAdvanceState({ ball: stationaryBall }));

const exactRoll = buildGroundRoll({
  start: vec2(0, 100),
  direction: vec2(0, 1),
  initialSpeed: Math.sqrt(2 * 1.5 * 10),
  decels: [1.5],
});
const exactBall = createBallBody({ id: 'ball', roll: exactRoll, startTime: 0 });
const exactNext = advanceToNextEvent(createAdvanceState({ ball: exactBall }));

console.log('');
console.log('=== 2. 边界静止 / 恰好停在边界 ===');
line('静止球可移动距离', `${stationaryRoll.distance.toFixed(6)} m`);
line('旧逻辑无条件向前探测', isOutsideField(probe, DEFAULT_FIELD) ? '判为出界（误判）' : '判为界内');
line('修复后静止球的事件', stationaryNext.reason);
line('恰好停在边界的滑行距离', `${exactRoll.distance.toFixed(6)} m`);
line('恰好停在边界的事件 / 位置到本垒', `${exactNext.reason} / ${requireDistance(exactBall, exactNext.time).toFixed(6)} m`);

function requireDistance(ball: ReturnType<typeof createBallBody>, time: number): number {
  const point = ballStateAt(ball, time).position;
  return Math.hypot(point.x, point.y);
}

// ---------------------------------------------------------------- 3. 同批优先级

const priorityRoll = buildGroundRoll({
  start: vec2(0, 100),
  direction: vec2(0, 1),
  initialSpeed: 10.75,
  decels: [1.5],
});
const priorityBall = createBallBody({ id: 'z', roll: priorityRoll, startTime: 0 });
const priorityFielder = createFielderBody({ id: 'a', startPosition: vec2(0, 0), target: vec2(5, 0), speed: 5 });
const priorityNext = advanceToNextEvent(
  createAdvanceState({ ball: priorityBall, fielders: [priorityFielder] }),
);
const byId = [...priorityNext.pauseEvents].sort((left, right) =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
);

console.log('');
console.log('=== 3. 同批优先级 ===');
line('同批事件', priorityNext.pauseEvents.map((item) => item.kind).join(', '));
line('修复后主暂停原因', priorityNext.reason);
line('修复前按 id 排序的主原因', byId[0].kind);
line('暂停时刻是否统一', `${priorityNext.time.toFixed(6)} s`);

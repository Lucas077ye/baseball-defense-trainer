// M2-B 第一部分数值复现（不是测试）
//   node node_modules\esbuild\bin\esbuild tests/repro-m2b.ts --bundle --format=cjs --platform=node --outfile=tests/.repro-m2b.cjs
//   node tests/.repro-m2b.cjs

import { DEFAULT_FIELD, vec2 } from '../src/domain/geometry';
import { buildGroundRoll } from '../src/simulation/motion';
import { linePath } from '../src/simulation/path';
import {
  advance,
  ballStateAt,
  ballWorldPositionAt,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  fielderPositionAt,
  resumeSimulation,
  runnerPositionAt,
} from '../src/simulation/advance';
import { decideCatch, firstCatchOpportunity } from '../src/simulation/catch';
import { advanceToNextEvent } from '../src/simulation/timeline';
import { durationToTravel } from '../src/simulation/motion';

function line(label: string, value: string): void {
  console.log(`${label}：${value}`);
}

function roll(start: { x: number; y: number }, speed: number, decel = 2) {
  return buildGroundRoll({ start, direction: vec2(0, 1), initialSpeed: speed, decels: [decel] });
}

// ---------------------------------------------------------------- 1. 高速球穿过接球圆

const fastBall = createBallBody({ id: 'ball', roll: roll(vec2(0, 0), 50), startTime: 0 });
const fastFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });
const fastState = createAdvanceState({ ball: fastBall, fielders: [fastFielder] });
const fastOpportunity = firstCatchOpportunity(fastState);

console.log('=== 1. 高速球（50 m/s）穿过接球圆 ===');
line('首次机会时刻', fastOpportunity ? `${fastOpportunity.time.toFixed(6)} s` : '（无）');
line('独立解析值', `${((50 - Math.sqrt(2500 - 36)) / 2).toFixed(6)} s`);
line('机会时球位置', fastOpportunity ? `(0, ${ballStateAt(fastBall, fastOpportunity.time).position.y.toFixed(6)})` : '—');
line('候选', fastOpportunity ? fastOpportunity.candidates.join(', ') : '—');
line('是否已触地', fastOpportunity ? String(fastOpportunity.ballHasTouchedGround) : '—');

// ---------------------------------------------------------------- 2. 移动守备追上球

const chaseBall = createBallBody({ id: 'ball', roll: roll(vec2(0, 0), 6, 0.5), startTime: 0 });
const chaseFielder = createFielderBody({ id: 'f', startPosition: vec2(0, -4), target: vec2(0, 10), speed: 8 });
const chaseOpportunity = firstCatchOpportunity(createAdvanceState({ ball: chaseBall, fielders: [chaseFielder] }));

console.log('');
console.log('=== 2. 移动守备追上滚地球 ===');
line('首次机会时刻', chaseOpportunity ? `${chaseOpportunity.time.toFixed(6)} s` : '（无）');
line('独立解析值', `${((-2 + Math.sqrt(4 + 3)) / 0.5).toFixed(6)} s`);
if (chaseOpportunity) {
  const ballAt = ballStateAt(chaseBall, chaseOpportunity.time).position;
  const fielderAt = fielderPositionAt(chaseFielder, chaseOpportunity.time);
  line('球 / 守备位置', `(0, ${ballAt.y.toFixed(6)}) / (0, ${fielderAt.y.toFixed(6)})`);
  line('相对距离', Math.abs(ballAt.y - fielderAt.y).toFixed(6));
}

// ---------------------------------------------------------------- 3. 球停后守备走近

const stillBall = createBallBody({ id: 'ball', roll: roll(vec2(0, 10), 0), startTime: 0 });
const walkFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 10), speed: 5 });
const walkOpportunity = firstCatchOpportunity(createAdvanceState({ ball: stillBall, fielders: [walkFielder] }));

console.log('');
console.log('=== 3. 球已停止，守备走近 ===');
line('首次机会时刻', walkOpportunity ? `${walkOpportunity.time.toFixed(6)} s` : '（无）');
line('独立解析值（10 − 5t = 1）', '1.800000 s');

// ---------------------------------------------------------------- 4. 双人候选 + 成功

const sharedBall = createBallBody({ id: 'ball', roll: roll(vec2(0, 0), 0), startTime: 0 });
const left = createFielderBody({ id: 'left', startPosition: vec2(-0.5, 0), target: vec2(-0.5, 0), speed: 5 });
const right = createFielderBody({ id: 'right', startPosition: vec2(0.5, 0), target: vec2(0.5, 0), speed: 5 });
const paused = advanceToNextEvent(createAdvanceState({ ball: sharedBall, fielders: [left, right] }));

console.log('');
console.log('=== 4. 两名守备同刻可接 ===');
line('暂停原因 / 时刻', `${paused.reason} / ${paused.time.toFixed(6)} s`);
line('候选', [...(paused.state.pendingCatch?.candidates ?? [])].join(', '));
line('已触地', String(paused.state.pendingCatch?.ballHasTouchedGround));
line('暂停状态', String(paused.state.paused));

const caught = decideCatch(paused.state, { fielderId: 'left', result: 'catch' });
console.log('');
console.log('=== 5. 人工接球（成功） ===');
line('持球者', String(caught.ballOwner));
line('接球类型', String(caught.lastCatch?.type));
line('待决策清空', String(caught.pendingCatch === null));
line('球位置（跟随持球者）', `(${ballWorldPositionAt(caught, 0).x.toFixed(6)}, ${ballWorldPositionAt(caught, 0).y.toFixed(6)})`);
line('再次搜索自由球机会', String(firstCatchOpportunity(caught)));

// ---------------------------------------------------------------- 6. 漏接

const dropBall = createBallBody({ id: 'ball', roll: roll(vec2(0, 0), 10), startTime: 0 });
const dropFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 10), target: vec2(0, 10), speed: 5 });
const dropPaused = advanceToNextEvent(createAdvanceState({ ball: dropBall, fielders: [dropFielder] }));
const before = ballStateAt(dropBall, dropPaused.time).position;
const dropped = decideCatch(dropPaused.state, { fielderId: 'f', result: 'drop' });
const after = ballStateAt(dropBall, dropped.time).position;
const nextAfterDrop = advanceToNextEvent(resumeSimulation(dropped));

console.log('');
console.log('=== 6. 人工接球（漏接） ===');
line('暂停时刻', `${dropPaused.time.toFixed(6)} s`);
line('漏接前后球位置', `(${before.x.toFixed(6)}, ${before.y.toFixed(6)}) → (${after.x.toFixed(6)}, ${after.y.toFixed(6)})`);
line('排除名单', dropped.excludedCatch.join(', '));
line('继续后的下一事件', `${nextAfterDrop.reason} @ ${nextAfterDrop.time.toFixed(6)} s`);

// ---------------------------------------------------------------- 7. 同批排序

const orderRoll = buildGroundRoll({ start: vec2(0, 100), direction: vec2(0, 1), initialSpeed: 10.75, decels: [1.5] });
const orderBall = createBallBody({ id: 'ball', roll: orderRoll, startTime: 0 });
const orderFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0.9999995, 0), speed: 1 });
const orderNext = advanceToNextEvent(createAdvanceState({ ball: orderBall, fielders: [orderFielder] }));

console.log('');
console.log('=== 7. 同批排序（0.9999995 到位 / 1 s 越界） ===');
line('批内事件', orderNext.pauseEvents.map((item) => `${item.kind}@${item.time.toFixed(9)}`).join(', '));
line('主暂停原因', orderNext.reason);
line('暂停时刻', `${orderNext.time.toFixed(9)} s`);

// ---------------------------------------------------------------- 8. 边界先暂停，继续后接球

const sequenceBall = createBallBody({
  id: 'ball',
  roll: buildGroundRoll({ start: vec2(0, 90), direction: vec2(0, 1), initialSpeed: 20, decels: [1.5] }),
  startTime: 0,
});
const sequenceFielder = createFielderBody({ id: 'f', startPosition: vec2(0, 120), target: vec2(0, 120), speed: 5 });
const boundaryPause = advanceToNextEvent(createAdvanceState({ ball: sequenceBall, fielders: [sequenceFielder] }));
const catchPause = advanceToNextEvent(resumeSimulation(boundaryPause.state));

console.log('');
console.log('=== 8. 边界与接球相邻 ===');
line('第一次暂停', `${boundaryPause.reason} @ ${boundaryPause.time.toFixed(6)} s`);
line('第二次暂停', `${catchPause.reason} @ ${catchPause.time.toFixed(6)} s`);
line('接球时是否已触地', String(catchPause.state.pendingCatch?.ballHasTouchedGround));
line('越界解析值 / 接球解析值', `${durationToTravel(20, 1.5, 20).toFixed(6)} / ${durationToTravel(20, 1.5, 29).toFixed(6)} s`);

// 防止未使用告警
void advance;
void runnerPositionAt;
void linePath;
void DEFAULT_FIELD;

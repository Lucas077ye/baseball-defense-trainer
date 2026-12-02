// M2-B 第一部分修正轮：检测与同批决策的修复前后对照（不是测试）
//   node node_modules\esbuild\bin\esbuild tests/repro-m2b-fixes.ts --bundle --format=cjs --platform=node --outfile=tests/.repro-m2b-fixes.cjs
//   node tests/.repro-m2b-fixes.cjs

import { DEFAULT_FIELD, vec2 } from '../src/domain/geometry';
import { buildGroundRoll } from '../src/simulation/motion';
import { linePath } from '../src/simulation/path';
import {
  advanceToNextEvent,
} from '../src/simulation/timeline';
import {
  ballStateAt,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createRunnerBody,
  fielderPositionAt,
  resumeSimulation,
} from '../src/simulation/advance';
import { decideCatch, firstCatchOpportunity } from '../src/simulation/catch';

function line(label: string, value: string): void {
  console.log(`${label}：${value}`);
}

const ball = createBallBody({
  id: 'ball',
  roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
  startTime: 0,
});
const fielder = createFielderBody({
  id: 'f',
  startPosition: vec2(0.999999, 0.999799),
  target: vec2(0.999999, 0.999799),
  speed: 5,
});

function distanceAt(time: number): number {
  const b = ballStateAt(ball, time).position;
  const f = fielderPositionAt(fielder, time);
  return Math.hypot(b.x - f.x, b.y - f.y);
}

// 旧实现：固定 1/480 s 采样，命中即返回
function oldSamplingScan(): number | null {
  const step = 1 / 480;
  for (let time = 0; time <= 5; time += step) {
    if (distanceAt(time) <= 1) return time;
  }
  return null;
}

const newOpportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [fielder] }));

console.log('=== 1. 反例：0.101 s 的擦边进入 ===');
line('旧固定采样（1/480 s）', oldSamplingScan() === null ? '未检出' : `检出 @ ${oldSamplingScan()!.toFixed(6)} s`);
line('新连续检测', newOpportunity ? `检出 @ ${newOpportunity.time.toFixed(6)} s` : '未检出');
line('机会时刻距离（应 = 1）', newOpportunity ? distanceAt(newOpportunity.time).toFixed(9) : '—');
line('0.101 s 距离', distanceAt(0.101).toFixed(9));
line('进入前 1e-4 s 距离', distanceAt(0.1007556).toFixed(6));

// 精确擦边 / 略微未进入
const tangent = createFielderBody({
  id: 'f',
  startPosition: vec2(1, 4.75),
  target: vec2(1, 4.75),
  speed: 5,
});
const tangentOpportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [tangent] }));
const outside = createFielderBody({
  id: 'f',
  startPosition: vec2(1.000001, 4.75),
  target: vec2(1.000001, 4.75),
  speed: 5,
});
const outsideOpportunity = firstCatchOpportunity(createAdvanceState({ ball, fielders: [outside] }));

console.log('');
console.log('=== 2. 擦边 ===');
line('恰好相切（最小距离 1.000000 m）', tangentOpportunity ? `检出 @ ${tangentOpportunity.time.toFixed(6)} s` : '未检出');
line('略微未进入（最小距离 1.000001 m）', outsideOpportunity ? '误检出' : '未检出');

// 同批：暂停时刻 0.5，机会时刻 0.5000005
const catchTime = 0.5000005;
const yBall = 10 * catchTime - catchTime * catchTime;
const x = 0.999999;
const dy = Math.sqrt(1 - x * x);
const batchBall = createBallBody({
  id: 'ball',
  roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 10, decels: [2] }),
  startTime: 0,
});
const batchFielder = createFielderBody({
  id: 'f',
  startPosition: vec2(x, yBall + dy),
  target: vec2(x, yBall + dy),
  speed: 5,
});
const runner = createRunnerBody({
  id: 'r',
  path: linePath(vec2(0, 0), vec2(1, 0)),
  speed: 1,
  limitProgress: 0.5,
});
const paused = advanceToNextEvent(
  createAdvanceState({ ball: batchBall, runners: [runner], fielders: [batchFielder] }),
);
const pending = paused.state.pendingCatch;

console.log('');
console.log('=== 3. 同批暂停时刻与机会时刻 ===');
line('暂停原因 / 时刻', `${paused.reason} / ${paused.state.time.toFixed(9)} s`);
line('机会时刻', pending ? `${pending.time.toFixed(9)} s` : '无');
line('两者差', pending ? Math.abs(paused.state.time - pending.time).toFixed(9) : '—');
line('旧的 1e-9 时间相等校验', pending && Math.abs(paused.state.time - pending.time) > 1e-9 ? '会判定过期（无法决策）' : '通过');

const caught = pending ? decideCatch(paused.state, { opportunityId: pending.id, fielderId: 'f', result: 'catch' }) : null;
console.log('');
line('新校验下的成功决策', caught ? `持球者 ${caught.ballOwner}` : '失败');
line('机会 id', pending ? pending.id : '—');

const paused2 = advanceToNextEvent(
  createAdvanceState({ ball: batchBall, runners: [runner], fielders: [batchFielder] }),
);
const dropped = paused2.state.pendingCatch
  ? decideCatch(paused2.state, {
      opportunityId: paused2.state.pendingCatch.id,
      fielderId: 'f',
      result: 'drop',
    })
  : null;
line('新校验下的漏接决策', dropped ? `排除 ${dropped.excludedCatch.join(', ')}` : '失败');

const resumed = dropped ? resumeSimulation(dropped) : null;
console.log('');
line('漏接后可继续', resumed ? `resume → paused=${resumed.paused}` : '失败');

// 桌面字段占位，避免未使用告警
void DEFAULT_FIELD;

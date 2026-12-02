// 修正轮复现脚本（不是测试，不进入 npm test）
//
// 覆盖：换线瞬移、事件重复、指令身份冲突、历史事件、入口校验。
// 运行：
//   node node_modules\esbuild\bin\esbuild tests/repro-corrections.ts --bundle --format=cjs --platform=node --outfile=tests/.repro.cjs
//   node tests/.repro.cjs

import { DEFAULT_FIELD, baseCoordinates, distance, vec2 } from '../src/domain/geometry';
import { advanceProgress, linePath, nearestProgress, twoBagPath } from '../src/simulation/path';
import {
  advance,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createRunnerBody,
  issueFielderCommand,
  retargetRunner,
  runnerPositionAt,
} from '../src/simulation/advance';
import { buildGroundRoll } from '../src/simulation/motion';

function line(label: string, value: string): void {
  console.log(`${label}：${value}`);
}

// ------------------------------------------------------------------ 1. 换线瞬移

const bases = baseCoordinates(DEFAULT_FIELD);
const curve = twoBagPath(bases.first, bases.second, bases.third, {
  bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
});
const runner = createRunnerBody({ id: 'r', commandId: 'run-1', path: curve, speed: 6 });
const at = 2.5;
const current = runnerPositionAt(runner, at);

const newPath = linePath(bases.home, bases.second);
const coarse = nearestProgress(newPath, current, 128);
const fine = nearestProgress(newPath, current, 20000);
const snapped = newPath.pointAt(coarse.progress);
const denseSnapped = newPath.pointAt(fine.progress);

console.log('=== 换线瞬移 ===');
line('当前位置', `(${current.x.toFixed(3)}, ${current.y.toFixed(3)})`);
line('旧实现吸附位移', `${distance(current, snapped).toFixed(3)} m`);
line('128 点扫描与高密度扫描的点差', `${distance(snapped, denseSnapped).toFixed(6)} m`);

const rebuilt = retargetRunner(runner, at, {
  route: 'direct',
  targetBase: 'second',
  speed: 6,
  commandId: 'switch-1',
});
const rebuiltPosition = runnerPositionAt(rebuilt, at);
line('新实现换线位移', `${distance(current, rebuiltPosition).toFixed(9)} m`);
line('新路线起点与当前位置差', `${distance(current, rebuilt.path.pointAt(0)).toFixed(9)} m`);

// ------------------------------------------------------------------ 2. 事件重复

function oldReports(from: number, to: number, end: number): boolean {
  return end >= from - 1e-12 && end <= to + 1e-12;
}

const sprinter = createRunnerBody({
  id: 's',
  commandId: 'run-1',
  path: linePath({ x: 0, y: 0 }, { x: 30, y: 0 }),
  speed: 6,
});
const first = advance(createAdvanceState({ runners: [sprinter] }), 5);
const second = advance(first.state, 1);

console.log('');
console.log('=== 事件重复 ===');
line('旧规则 step(0→5) 报告 / step(5→6) 重复报告', `${oldReports(0, 5, 5)} / ${oldReports(5, 6, 5)}`);
line('新实现 step(0→5) / step(5→6) 事件数', `${first.events.length} / ${second.events.length}`);
line('已报告事件', JSON.stringify(first.state.reportedEvents));

// ------------------------------------------------------------------ 3. 指令身份冲突

const f0 = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });
const base = createAdvanceState({ fielders: [f0] });
const zero = advance(base, 0);
const oldIdBefore = `${f0.id}@${f0.startTime.toFixed(6)}`;
const oldIdAfter = `${f0.id}@${(0).toFixed(6)}`;

const retasked = issueFielderCommand(zero.state, {
  id: 'f',
  startPosition: vec2(0, 0),
  target: vec2(5, 0),
  speed: 5,
  startTime: 0,
});
const arrived = advance(retasked, 1);

console.log('');
console.log('=== 指令身份冲突 ===');
line('旧默认 id（新指令仍复用）', `${oldIdBefore} == ${oldIdAfter}`);
line('新实现指令 id', `${zero.events[0].commandId} → ${retasked.fielders[0].commandId}`);
line('第 0 秒到位事件次数', String(zero.events.length));
line('第 1 秒到达事件次数', String(arrived.events.length));
line('第 1 秒到达时刻', String(arrived.events[0] ? arrived.events[0].time.toFixed(6) : '（被屏蔽）'));

// ------------------------------------------------------------------ 4. 历史事件

const roll = buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 4, decels: [2] });
const ball = createBallBody({ id: 'ball', roll, startTime: 1 });
const historicalState = advance(createAdvanceState({ time: 100, ball }), 1);

console.log('');
console.log('=== 历史事件 ===');
line('当前时刻 100，球完成于', '3 s');
line('实时事件数 / 历史事件数', `${historicalState.events.length} / ${historicalState.historical.length}`);
line('历史事件时刻 / 推进后时间', `${historicalState.historical[0].time} / ${historicalState.state.time}`);

// ------------------------------------------------------------------ 5. 入口校验

let progressRejected = false;
try {
  advanceProgress(linePath(vec2(0, 0), vec2(30, 0)), 31, 6, 1);
} catch (error) {
  progressRejected = error instanceof RangeError;
}

console.log('');
console.log('=== 入口校验 ===');
line('advanceProgress(初始进度 31 / 路径 30)', progressRejected ? '抛 RangeError' : '未拒绝');
line('advanceProgress(29.5, 6 m/s, 1 s)', String(advanceProgress(linePath(vec2(0, 0), vec2(30, 0)), 29.5, 6, 1)));

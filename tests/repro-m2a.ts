// M2-A 数值复现（不是测试，不进入 npm test）
//   node node_modules\esbuild\bin\esbuild tests/repro-m2a.ts --bundle --format=cjs --platform=node --outfile=tests/.repro-m2a.cjs
//   node tests/.repro-m2a.cjs

import { DEFAULT_FIELD, distanceFromHome, pointOnBearing, vec2 } from '../src/domain/geometry';
import { degToRad } from '../src/domain/units';
import { buildGroundRoll, durationToTravel } from '../src/simulation/motion';
import { linePath } from '../src/simulation/path';
import {
  advance,
  ballStateAt,
  commit,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createFlyingBall,
  createRunnerBody,
  fielderPositionAt,
  nextCommandId,
  resumeSimulation,
  runnerPositionAt,
} from '../src/simulation/advance';
import { ballStopTime, ballTouchdownTime, firstBallBoundary } from '../src/simulation/ball';
import { advanceToNextEvent } from '../src/simulation/timeline';

const ground = {
  field: DEFAULT_FIELD,
  speedRetention: 0.6,
  infieldDecel: 2,
  outfieldDecel: 1.5,
};

function line(label: string, value: string): void {
  console.log(`${label}：${value}`);
}

// ---------------------------------------------------------------- 空中—触地—滚动

const ball = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
  ground,
});
const touchdown = ballTouchdownTime(ball);

console.log('=== C04 无阻力抛体 ===');
line('触地时刻', `${touchdown.toFixed(6)} s`);
line('触地水平距离', `${ballStateAt(ball, touchdown).position.y.toFixed(6)} m`);
line('触地后地面初速 u0', `${ball.roll.initialSpeed.toFixed(6)} m/s`);
line('滚动停止时刻', `${ballStopTime(ball).toFixed(6)} s`);
line('滚动总距离', `${ball.roll.distance.toFixed(6)} m`);

const before = ballStateAt(ball, touchdown - 1e-6);
const at = ballStateAt(ball, touchdown);

console.log('');
console.log('=== 触地连续性 ===');
line('触地前 1e-6 s 位置', `(${before.position.x.toFixed(6)}, ${before.position.y.toFixed(6)}) h=${before.height.toFixed(6)}`);
line('触地时刻位置', `(${at.position.x.toFixed(6)}, ${at.position.y.toFixed(6)}) h=${at.height.toFixed(6)}`);
line('水平位置差', `${Math.hypot(at.position.x - before.position.x, at.position.y - before.position.y).toExponential(3)} m`);
line('速度比（应≈q=0.6）', `${(at.speed / before.speed).toFixed(6)}`);

// ---------------------------------------------------------------- 事件暂停

const runnerBall = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 10, launchAngle: 0, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
  ground,
});
const runner = createRunnerBody({
  id: 'r',
  path: linePath(vec2(0, 0), vec2(30, 0)),
  speed: 6,
  limitProgress: 3,
});
const fielder = createFielderBody({
  id: 'f',
  startPosition: vec2(6, 1),
  target: vec2(6, 11),
  speed: 5,
});
const state = createAdvanceState({ ball: runnerBall, runners: [runner], fielders: [fielder] });
const next = advanceToNextEvent(state);
const ballAt = ballStateAt(runnerBall, next.time);

console.log('');
console.log('=== 事件暂停（跑者先到） ===');
line('暂停原因', next.reason);
line('暂停时刻', `${next.time.toFixed(6)} s`);
line('登记但不暂停的事件', next.registered.map((item) => `${item.kind}@${item.time.toFixed(6)}`).join(', ') || '无');
line('跑者位置', `(${runnerPositionAt(runner, next.time).x.toFixed(6)}, ${runnerPositionAt(runner, next.time).y.toFixed(6)})`);
line('球位置 / 高度 / 速度', `(${ballAt.position.x.toFixed(6)}, ${ballAt.position.y.toFixed(6)}) h=${ballAt.height.toFixed(6)} v=${ballAt.speed.toFixed(6)}`);
line('守备位置', `(${fielderPositionAt(fielder, next.time).x.toFixed(6)}, ${fielderPositionAt(fielder, next.time).y.toFixed(6)})`);

const second = advanceToNextEvent(resumeSimulation(next.state));
console.log('');
line('继续后的下一事件', `${second.reason} @ ${second.time.toFixed(6)} s`);

// ---------------------------------------------------------------- 边界

const groundRoll = buildGroundRoll({
  start: vec2(0, 100),
  direction: vec2(0, 1),
  initialSpeed: 40,
  decels: [1.5],
});
const groundBall = createBallBody({ id: 'ball', roll: groundRoll, startTime: 0 });
const groundBoundary = firstBallBoundary(groundBall, DEFAULT_FIELD);

console.log('');
console.log('=== 边界（地面） ===');
line('高速球（40 m/s）越界时刻', groundBoundary ? `${groundBoundary.time.toFixed(6)} s` : '（无）');
line('解析预期时刻', `${durationToTravel(40, 1.5, 10).toFixed(6)} s`);
line('越界位置到本垒距离', groundBoundary ? `${distanceFromHome(groundBoundary.position).toFixed(6)} m` : '—');

const airBall = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 60, launchAngle: degToRad(30), horizontalAngle: 0, contactHeight: 1, dragK: 0.006 },
  ground,
});
const airBoundary = firstBallBoundary(airBall, DEFAULT_FIELD);
console.log('');
console.log('=== 边界（空中） ===');
line('越界时刻 / 触地时刻', airBoundary ? `${airBoundary.time.toFixed(6)} / ${ballTouchdownTime(airBall).toFixed(6)} s` : '（无）');
line('越界点距离本垒', airBoundary ? `${distanceFromHome(airBoundary.position).toFixed(6)} m` : '—');

const alongLine = buildGroundRoll({
  start: vec2(0, 0),
  direction: vec2(Math.SQRT1_2, Math.SQRT1_2),
  initialSpeed: 30,
  decels: [2],
});
const alongBall = createBallBody({ id: 'ball', roll: alongLine, startTime: 0 });
const alongBoundary = firstBallBoundary(alongBall, DEFAULT_FIELD);
console.log('');
line('本垒沿界线出发的越界时刻（不应为 0）', alongBoundary ? `${alongBoundary.time.toFixed(6)} s` : '（无）');

// ---------------------------------------------------------------- 提交接口

let submitState = createAdvanceState({
  runners: [createRunnerBody({ id: 'r', path: linePath(vec2(0, 0), vec2(30, 0)), speed: 6, commandId: 'r#0' })],
});
const issued = nextCommandId(submitState, 'r');
const submitted = createRunnerBody({
  id: 'r',
  path: linePath(vec2(0, 0), vec2(30, 0)),
  speed: 6,
  commandId: issued.commandId,
});
submitState = commit(issued.state, submitted);

let conflict = false;
try {
  commit(submitState, { ...submitted, path: linePath(vec2(0, 0), vec2(30, 1)) });
} catch (error) {
  conflict = error instanceof RangeError;
}

const manual = createFielderBody({
  id: 'f',
  startPosition: vec2(0, 0),
  target: vec2(5, 0),
  speed: 5,
  commandId: 'f#7',
});
const manualState = commit(createAdvanceState(), manual);

console.log('');
console.log('=== 提交接口 ===');
line('同 id 不同路径被拒绝', conflict ? '是（RangeError）' : '否');
line('手工提交 f#7 后 commandSeq', String(manualState.commandSeq));
line('随后自动发号', nextCommandId(manualState, 'f').commandId);

// 保证文件内变量被使用
void advance;
void pointOnBearing;

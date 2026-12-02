// M2-B 第二部分：九名守备代表性性能案例（不是测试）
//   node node_modules\esbuild\bin\esbuild tests/perf-m2b2.ts --bundle --format=cjs --platform=node --outfile=tests/.perf-m2b2.cjs
//   node tests/.perf-m2b2.cjs

import { vec2 } from '../src/domain/geometry';
import { degToRad } from '../src/domain/units';
import {
  createAdvanceState,
  createFielderBody,
  createFlyingBall,
  createRunnerBody,
} from '../src/simulation/advance';
import { linePath } from '../src/simulation/path';
import { resumeSimulation } from '../src/simulation/advance';
import { advanceToNextEvent } from '../src/simulation/timeline';
import { decideCatch } from '../src/simulation/catch';

const GROUND = {
  field: { baseDistance: 27.432, infieldRadius: 50, outfieldRadius: 110 },
  speedRetention: 0.6,
  infieldDecel: 2,
  outfieldDecel: 1.5,
};

const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const;
const COORDS: Record<(typeof POSITIONS)[number], { x: number; y: number }> = {
  P: { x: 0, y: 18 },
  C: { x: 0, y: -3 },
  '1B': { x: 19, y: 19 },
  '2B': { x: 8, y: 34 },
  '3B': { x: -19, y: 19 },
  SS: { x: -8, y: 34 },
  LF: { x: -30, y: 55 },
  CF: { x: 0, y: 62 },
  RF: { x: 30, y: 55 },
};

const ball = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 60, launchAngle: degToRad(30), horizontalAngle: degToRad(-10), contactHeight: 1, dragK: 0.006 },
  ground: GROUND,
});

const fielders = POSITIONS.map((position) =>
  createFielderBody({
    id: position.toLowerCase(),
    position,
    startPosition: vec2(COORDS[position].x, COORDS[position].y),
    target: vec2(COORDS[position].x, COORDS[position].y),
    speed: 5,
    targetKind: position === 'LF' || position === 'CF' || position === 'RF' ? 'auto' : 'manual',
  }),
);

const runner = createRunnerBody({
  id: 'batter',
  path: linePath(vec2(0, 0), vec2(27.4, 0)),
  speed: 7,
});

let state = createAdvanceState({ ball, fielders, runners: [runner] });
const started = performance.now();
let iterations = 0;
let lastReason = '';

for (; iterations < 200; iterations += 1) {
  const next = advanceToNextEvent(state);
  lastReason = next.reason;
  state = next.state;
  if (next.reason === 'noAction') break;
  if (state.pendingCatch) {
    state = decideCatch(state, {
      opportunityId: state.pendingCatch.id,
      fielderId: state.pendingCatch.candidates[0],
      result: 'catch',
    });
  }
  state = resumeSimulation(state);
}
const finished = performance.now();

console.log('=== 九名守备性能案例 ===');
console.log(`Node 版本：${process.version}`);
console.log(`平台：${process.platform}`);
console.log(`模拟时长：${state.time.toFixed(3)} s`);
console.log(`推进次数：${iterations}（最后原因 ${lastReason}）`);
console.log(`规划更新次数：${state.planUpdates}`);
console.log(`指令日志长度：${state.commandLog.length}`);
console.log(`已报告事件：${state.reportedEvents.length}`);
console.log(`计算耗时：${(finished - started).toFixed(3)} ms`);
console.log(`平均每次推进：${((finished - started) / Math.max(1, iterations)).toFixed(3)} ms`);
console.log(`球位置：(${state.ball ? state.ball.id : '无'})，持球者：${state.ballOwner ?? '无'}`);

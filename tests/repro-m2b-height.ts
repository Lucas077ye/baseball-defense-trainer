// M2-B 收尾：高度窗口端点修复的前后对照（不是测试）
//   node node_modules\esbuild\bin\esbuild tests/repro-m2b-height.ts --bundle --format=cjs --platform=node --outfile=tests/.repro-m2b-height.cjs
//   node tests/.repro-m2b-height.cjs

import { vec2 } from '../src/domain/geometry';
import { degToRad } from '../src/domain/units';
import {
  ballStateAt,
  createAdvanceState,
  createFielderBody,
  createFlyingBall,
  fielderPositionAt,
} from '../src/simulation/advance';
import { firstCatchOpportunity } from '../src/simulation/catch';

const GROUND = {
  field: { baseDistance: 27.432, infieldRadius: 50, outfieldRadius: 110 },
  speedRetention: 0.6,
  infieldDecel: 2,
  outfieldDecel: 1.5,
};

function line(label: string, value: string): void {
  console.log(`${label}：${value}`);
}

// ---------------------------------------------------------------- 反例

const ball = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 1, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
  ground: GROUND,
});
const fielder = createFielderBody({ id: 'f', startPosition: vec2(0, 0), target: vec2(0, 0), speed: 5 });
const state = createAdvanceState({ ball, fielders: [fielder] });
const opportunity = firstCatchOpportunity(state);

// 旧实现只从"下降到 H 的穿越点"开始算窗口：z = H 的下降解为 t = vz / g
const vz = 1 * Math.SQRT1_2;
const oldAnswer = vz / 4.905;

const atZero = ballStateAt(ball, 0);
const fielderAtZero = fielderPositionAt(fielder, 0);

console.log('=== 高度边界反例 ===');
line('初始高度 / 速度 / 角度', '1.8 m / 1 m/s / 45°');
line('守备位置 / 半径 / 高度上限', '(0, 0) / 1 m / 1.8 m');
line('修复前首次机会（下降穿越点）', `${oldAnswer.toFixed(6)} s`);
line('修复后首次机会', opportunity ? `${opportunity.time.toFixed(6)} s` : '（无）');
line('0 s 球高度 / 水平距离', `${atZero.height.toFixed(6)} / ${Math.hypot(atZero.position.x - fielderAtZero.x, atZero.position.y - fielderAtZero.y).toFixed(6)}`);

// ---------------------------------------------------------------- 其它边界

const upBall = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 1, launchAngle: degToRad(30), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
  ground: GROUND,
});
const upOpportunity = firstCatchOpportunity(createAdvanceState({ ball: upBall, fielders: [fielder] }));

const downBall = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 1, launchAngle: degToRad(-45), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
  ground: GROUND,
});
const downOpportunity = firstCatchOpportunity(createAdvanceState({ ball: downBall, fielders: [fielder] }));

const nodeBall = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 0,
  launch: { speed: 10, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1, dragK: 0 },
  ground: GROUND,
});
const node = nodeBall.flight!.samples[48];
const nodeFielder = createFielderBody({
  id: 'f',
  startPosition: vec2(node.position.x + 1, node.position.y),
  target: vec2(node.position.x + 1, node.position.y),
  speed: 5,
});
const nodeState = createAdvanceState({
  ball: nodeBall,
  fielders: [nodeFielder],
  catchConfig: { radius: 1, maxHeight: node.position.z },
});
const nodeOpportunity = firstCatchOpportunity(nodeState);
const restarted = firstCatchOpportunity({ ...nodeState, time: node.time });

const shiftedBall = createFlyingBall({
  id: 'ball',
  commandId: 'ball#0',
  startTime: 10,
  launch: { speed: 1, launchAngle: degToRad(45), horizontalAngle: 0, contactHeight: 1.8, dragK: 0 },
  ground: GROUND,
});
const shiftedOpportunity = firstCatchOpportunity(
  createAdvanceState({ ball: shiftedBall, fielders: [fielder], time: 10 }),
);

console.log('');
console.log('=== 其它高度边界 ===');
line('初始 = H、向上 30°', upOpportunity ? `${upOpportunity.time.toFixed(6)} s` : '（无）');
line('初始 = H、向下 45°', downOpportunity ? `${downOpportunity.time.toFixed(6)} s` : '（无）');
line('穿越点恰好落在采样节点（节点时刻）', `${node.time.toFixed(6)} s`);
line('  → 首次机会', nodeOpportunity ? `${nodeOpportunity.time.toFixed(6)} s` : '（无）');
line('  → 从该边界时刻重新搜索', restarted ? `${restarted.time.toFixed(6)} s` : '（无）');
line('情景整体平移到 10 s 开始', shiftedOpportunity ? `${shiftedOpportunity.time.toFixed(6)} s` : '（无）');

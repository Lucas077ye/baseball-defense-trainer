// 自动移动阶段版本：实际到达时间与事件 id（不是测试）
import { vec2 } from '../src/domain/geometry';
import {
  advance,
  createAdvanceState,
  createFielderBody,
  createBallBody,
  fielderEndTime,
} from '../src/simulation/advance';
import { buildGroundRoll } from '../src/simulation/motion';
import { planFielders } from '../src/simulation/tactics';

const ball = createBallBody({
  id: 'ball',
  roll: buildGroundRoll({ start: vec2(0, 0), direction: vec2(0, 1), initialSpeed: 8, decels: [0.5] }),
  startTime: 0,
});

const cf = createFielderBody({
  id: 'cf', position: 'CF', startPosition: vec2(0, 50), target: vec2(0, 50), speed: 5, targetKind: 'auto',
});
const lf = createFielderBody({
  id: 'lf', position: 'LF', startPosition: vec2(-40, 60), target: vec2(-40, 60), speed: 10, targetKind: 'auto',
});

let state = planFielders(createAdvanceState({ ball, fielders: [cf, lf] }));
let f = state.fielders.find((item) => item.id === 'lf')!;
const t1 = fielderEndTime(f);
const leg1 = advance(state, t1);

state = planFielders(leg1.state);
f = state.fielders.find((item) => item.id === 'lf')!;
const t2 = fielderEndTime(f);
const leg2 = advance(state, t2 - state.time + 1);

console.log(`旧阶段：revision=${leg1.state.fielders.find((item) => item.id === 'lf')!.movementRevision}`);
console.log(`旧阶段到达时刻：${t1.toFixed(6)} s`);
console.log(`旧阶段事件 id：${leg1.events.filter((e) => e.entityId === 'lf').map((e) => e.id).join(', ') || '（无）'}`);
console.log(`新阶段：revision=${f.movementRevision}`);
console.log(`新阶段到达时刻：${t2.toFixed(6)} s`);
console.log(`新阶段事件 id：${leg2.events.filter((e) => e.entityId === 'lf').map((e) => e.id).join(', ') || '（无）'}`);

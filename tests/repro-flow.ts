// 完整流程实测输出（不是测试）：接住即停 + 移动中的外野恢复
import { vec2 } from '../src/domain/geometry';
import {
  ballStateAt,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createRunnerBody,
  fielderPositionAt,
  resumeSimulation,
  runnerPositionAt,
} from '../src/simulation/advance';
import { buildGroundRoll } from '../src/simulation/motion';
import { linePath } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { decideCatch } from '../src/simulation/catch';
import { setPrimaryOverride } from '../src/simulation/tactics';

const r6 = (v: number) => Number(v.toFixed(6));

// ---- A：内野漏接 → 外野接住
let state = createAdvanceState({
  ball: createBallBody({
    id: 'ball',
    roll: buildGroundRoll({ start: vec2(0, 20), direction: vec2(0, 1), initialSpeed: 8, decels: [0.5] }),
    startTime: 0,
  }),
  fielders: [
    createFielderBody({ id: 'ss', position: 'SS', startPosition: vec2(0, 34), target: vec2(0, 34), speed: 6 }),
    createFielderBody({ id: 'lf', position: 'LF', startPosition: vec2(-20, 50), target: vec2(-20, 50), speed: 6, targetKind: 'auto' }),
    createFielderBody({ id: 'cf', position: 'CF', startPosition: vec2(0, 60), target: vec2(0, 60), speed: 6, targetKind: 'auto' }),
    createFielderBody({ id: 'rf', position: 'RF', startPosition: vec2(20, 50), target: vec2(20, 50), speed: 6, targetKind: 'auto' }),
  ],
  runners: [
    createRunnerBody({ id: 'batter', path: linePath(vec2(0, 0), vec2(27.4, 0)), speed: 7 }),
  ],
});

for (let guard = 0; guard < 100; guard += 1) {
  if (state.paused) state = resumeSimulation(state);
  const result = advanceTo(state, 20);
  const pause = result.pause;
  if (!pause || pause.reason !== 'catchChoice') {
    state = result.state;
    continue;
  }
  const pending = pause.state.pendingCatch!;
  const first = pending.candidates.includes('ss');
  const pick = first ? 'ss' : pending.candidates[0];
  console.log(
    `A 机会 t=${r6(pause.time)} 候选=${[...pending.candidates].sort().join(',')} 选择=${pick} ${first ? '(漏接)' : '(接住)'}`,
  );
  state = decideCatch(pause.state, {
    opportunityId: pending.id,
    fielderId: pick,
    result: first ? 'drop' : 'catch',
  });
  if (!first) {
    const ball = ballStateAt(state.ball!, state.time).position;
    console.log(`  接住后：owner=${state.ballOwner} t=${r6(state.time)} 球=(${r6(ball.x)},${r6(ball.y)}) 跑者 x=${r6(runnerPositionAt(state.runners[0], state.time).x)}`);
    for (const id of ['ss', 'lf', 'cf', 'rf']) {
      const f = state.fielders.find((item) => item.id === id)!;
      const p = fielderPositionAt(f, state.time);
      console.log(`    ${id} (${r6(p.x)}, ${r6(p.y)}) rev=${f.movementRevision} 目标=(${r6(f.target.x)}, ${r6(f.target.y)})`);
    }
    break;
  }
}

// ---- B：移动中的外野恢复（旧主接指定 LF，处理者 CF）
let rec = setPrimaryOverride(
  createAdvanceState({
    ball: createBallBody({
      id: 'ball',
      roll: buildGroundRoll({ start: vec2(0, 20), direction: vec2(0, 1), initialSpeed: 10, decels: [0.8] }),
      startTime: 0,
    }),
    fielders: [
      createFielderBody({ id: 'cf', position: 'CF', startPosition: vec2(0, 70), target: vec2(0, 70), speed: 5, targetKind: 'auto' }),
      createFielderBody({ id: 'lf', position: 'LF', startPosition: vec2(-30, 60), target: vec2(-30, 60), speed: 6, targetKind: 'auto' }),
    ],
  }),
  'lf',
);

let dropTime = 0;
for (let guard = 0; guard < 500; guard += 1) {
  if (rec.paused) rec = resumeSimulation(rec);
  const result = advanceTo(rec, 80);
  const pause = result.pause;
  if (pause && pause.reason === 'catchChoice') {
    const pending = pause.state.pendingCatch!;
    console.log(`B 机会 t=${r6(pause.time)} 候选=${[...pending.candidates].sort().join(',')} 选择=${pending.candidates[0]} (漏接)`);
    const decided = decideCatch(pause.state, {
      opportunityId: pending.id,
      fielderId: pending.candidates[0],
      result: 'drop',
    });
    dropTime = r6(decided.time);
    console.log(`  恢复开始：处理者=${decided.recovery!.handlerId} 延迟=${decided.recovery!.minDelay}`);
    rec = decided;
    continue;
  }
  if (pause && pause.reason === 'recoveryComplete') {
    const ball = ballStateAt(pause.state.ball!, pause.time).position;
    const handler = pause.state.fielders.find((f) => f.id === 'cf')!;
    const pos = fielderPositionAt(handler, pause.time);
    console.log(
      `  恢复完成 t=${r6(pause.time)}（漏接后 ${r6(pause.time - dropTime)} s）owner=${pause.state.ballOwner} ` +
        `处理者=(${r6(pos.x)},${r6(pos.y)}) 球=(${r6(ball.x)},${r6(ball.y)}) 距离=${r6(Math.hypot(ball.x - pos.x, ball.y - pos.y))}`,
    );
    break;
  }
  if (pause && pause.reason !== 'paused') {
    console.log(`  B 事件 t=${r6(pause.time)} ${pause.reason}`);
    rec = pause.state;
    continue;
  }
  rec = result.state;
  if (rec.time >= 80 - 1e-9) break;
}

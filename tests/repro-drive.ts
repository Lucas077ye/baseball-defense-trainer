// 分段一致性数值对照：滚地球追截 → 首次接球机会（不是测试）
import { vec2 } from '../src/domain/geometry';
import {
  ballStateAt,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  fielderPositionAt,
  resumeSimulation,
} from '../src/simulation/advance';
import { buildGroundRoll } from '../src/simulation/motion';
import { advanceTo } from '../src/simulation/drive';

function build() {
  const ball = createBallBody({
    id: 'ball',
    roll: buildGroundRoll({ start: vec2(0, 20), direction: vec2(0, 1), initialSpeed: 6, decels: [0.5] }),
    startTime: 0,
  });
  const cf = createFielderBody({
    id: 'cf', position: 'CF', startPosition: vec2(0, 60), target: vec2(0, 60), speed: 5, targetKind: 'auto',
  });
  const lf = createFielderBody({
    id: 'lf', position: 'LF', startPosition: vec2(-30, 50), target: vec2(-30, 50), speed: 6, targetKind: 'auto',
  });
  return createAdvanceState({ ball, fielders: [cf, lf] });
}

function driveToPause(nextTarget: (time: number, step: number) => number, until = 5) {
  let state = build();
  for (let step = 0; step < 400; step += 1) {
    if (state.paused) state = resumeSimulation(state);
    const result = advanceTo(state, Math.min(nextTarget(state.time, step), until));
    if (result.pause && result.pause.reason !== 'paused') return result.pause;
    state = result.state;
    if (state.time >= until - 1e-9) return null;
  }
  return null;
}

const irregular = [0.07, 0.13, 0.4, 0.05, 0.6, 0.2, 0.9];

for (const [label, driver] of [
  ['连续推进', () => driveToPause(() => 5)],
  ['0.1 s 分段', () => driveToPause((time) => time + 0.1)],
  ['不规则分段', () => driveToPause((time, step) => time + irregular[step % irregular.length])],
  ['非网格暂停后继续', () => driveToPause((time) => (Math.abs(time - 1.1) < 1e-9 ? 2.2 : time + 0.35))],
] as const) {
  const pause = driver();
  if (!pause) {
    console.log(`${label}：未找到接球机会`);
    continue;
  }
  const state = pause.state;
  const cf = state.fielders.find((f) => f.id === 'cf')!;
  const ballPos = ballStateAt(state.ball!, pause.time).position;
  const cfPos = fielderPositionAt(cf, pause.time);
  console.log(
    `${label}：t=${pause.time.toFixed(6)} 原因=${pause.reason} 候选=${(state.pendingCatch?.candidates ?? []).join(',')} ` +
      `球=(${ballPos.x.toFixed(3)},${ballPos.y.toFixed(3)}) 守备=(${cfPos.x.toFixed(3)},${cfPos.y.toFixed(3)}) ` +
      `目标=(${cf.target.x.toFixed(3)},${cf.target.y.toFixed(3)}) rev=${cf.movementRevision} epoch=${state.planEpoch} ` +
      `事件=${pause.pauseEvents.map((e) => e.id).join(',')}`,
  );
}

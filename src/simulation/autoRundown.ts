// 自动夹杀防守：只在共享规划网格上判断是否追击/传球，不在渲染帧或暂停中下令。
//
// 触发逻辑优先真实时间：跑者按当前运动模型到逃向垒的剩余时间，与
// 转身/出手/飞行/接球者到位总时间 + 训练余量比较；能先触杀则不白传。
// 自动传球复用 issueThrowCommand；每次实际下达只写一条有界日志。

import {distance, dot, type Vec2} from '../domain/geometry';
import {rundownConfigOf} from '../domain/config';
import {
  fielderPositionAt,
  runnerEndTime,
  runnerPositionAt,
  runnerProgressAt,
  runnerSpeedAt,
  type AdvanceState,
} from './advance';
import {issueThrowCommand} from './throw';
import {chooseRundownReceiver, rundownEnds} from './rundown';
import type {AutoRundownLogEntry} from './rules';

const TAG_REACH = 0.35;
const MAX_LOG = 50;
const MIN_RETRY_SECONDS = 0.3;

function normalize(vector: Vec2): Vec2 {
  const length = Math.hypot(vector.x, vector.y);
  return length > 1e-9 ? {x: vector.x / length, y: vector.y / length} : {x: 0, y: 1};
}

/**
 * 在 planRundown 之后调用；只返回新状态，不直接改 UI。
 * 自动传球必须满足：自动夹杀开启、本次未被手动接管、有持球者、无飞行/接球待办。
 */
export function autoRundownPlan(state: AdvanceState, time = state.time): AdvanceState {
  const rules = state.rules;
  if (state.paused) return state;
  if (!rules?.enabled || !rules.autoRundown || rules.rundownManual) return state;
  if (!rules.chaseRunnerId || state.throw || state.pitch || state.pendingCatch || state.recovery) return state;
  const runner = state.runners.find((item) => item.id === rules.chaseRunnerId);
  const owner = state.fielders.find((item) => item.id === state.ballOwner);
  if (!runner || !owner) return state;
  // 接稳后还未建立本轮夹杀时，从真实接球状态开始；旧档没有 receivedThrow/lastCatch 则不启动。
  if (rules.rundownStarted !== true && state.receivedThrow !== true && state.lastCatch === null) return state;
  if (runner.command !== 'run' || runner.speed <= 0) return state;

  const ends = rundownEnds(state, runner.id);
  const escaping = runner.returning ? ends.back : ends.front;
  const arrival = runnerEndTime(runner);
  if (!Number.isFinite(arrival)) return state;
  const remaining = arrival - time;
  if (remaining <= 0.02) return state;

  const ownerPoint = fielderPositionAt(owner, time);
  const runnerPoint = runnerPositionAt(runner, time);
  const config = rundownConfigOf(state.rundownConfig);
  const away = normalize({x: runnerPoint.x - ownerPoint.x, y: runnerPoint.y - ownerPoint.y});
  const tangent = runner.path.tangentAt(runnerProgressAt(runner, time));
  const runnerVelocity = {x: tangent.x * runnerSpeedAt(runner, time) * runner.direction, y: tangent.y * runnerSpeedAt(runner, time) * runner.direction};
  const closing = owner.speed - dot(runnerVelocity, away);
  if (closing > 0.1) {
    const tagEta = Math.max(0, distance(ownerPoint, runnerPoint) - TAG_REACH) / closing;
    // 持球者能先真实接触跑者时不白传；留 0.1 s 训练余量。
    if (tagEta + 0.1 < remaining) return state;
  }

  const receiver = chooseRundownReceiver(state, escaping);
  if (!receiver) return state;
  if (distance(ownerPoint, receiver.receivePoint) < config.autoMinThrowDistance) return state;

  let trial: AdvanceState;
  try {
    trial = issueThrowCommand(state, {
      receiverId: receiver.fielderId,
      receivePoint: receiver.receivePoint,
    });
  } catch {
    return state;
  }
  const plan = trial.throw?.plan;
  if (!plan) return state;
  const defenseTime = plan.arriveTime - time;
  // 真实时间估计：现在传，球在跑者到垒前留出训练余量到达才出手。
  if (remaining > defenseTime + config.autoThrowMargin) return state;
  const last = rules.autoRundownLog?.[rules.autoRundownLog.length - 1];
  if (last && time - last.time < MIN_RETRY_SECONDS) return state;

  const endLabel = escaping === 'first' ? '一垒' : escaping === 'second' ? '二垒' : '三垒';
  const entry: AutoRundownLogEntry = {
    time,
    kind: 'throw',
    throwerId: owner.id,
    receiverId: receiver.fielderId,
    endpoint: escaping,
    reason: `跑者距${endLabel}端 ${remaining.toFixed(2)}s，计划接球 ${defenseTime.toFixed(2)}s`,
  };
  const log = [...(rules.autoRundownLog ?? []), entry].slice(-MAX_LOG);
  return {
    ...trial,
    rules: {...trial.rules!, autoRundownLog: log},
  };
}

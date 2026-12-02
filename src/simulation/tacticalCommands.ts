// 产品级战术入口（M3-E3）：只允许在战术暂停时安排，安排后仍保持暂停。
//
// 与低层函数的区别：
//   · 校验当前是否暂停、是否已有进行中的传球、是否触碰传球锁定参与者；
//   · 不改模拟时间、不改当前球/守备/跑者位置；
//   · 不开放速度、球场参数或时间参数（只来自状态里的准备配置）；
//   · UI 必须经这些入口，避免绕过暂停与锁定规则。

import { assertFinitePoint, type Vec2 } from '../domain/geometry';
import { fielderPositionAt, type AdvanceState } from './advance';
import { issueThrowCommand, type IssueThrowInput } from './throw';
import { issueFielderTarget } from './tactics';

export interface ScheduleThrowInput {
  readonly receiverId: string;
  readonly receivePoint: Vec2;
  /** 省略时沿用持球者当前计划的未来目标。 */
  readonly throwerMoveTarget?: Vec2;
}

const ALLOWED_KEYS = new Set(['receiverId', 'receivePoint', 'throwerMoveTarget']);

function requirePaused(state: AdvanceState, action: string): void {
  if (!state.paused) throw new RangeError(`${action}只能在暂停时安排`);
}

/** 暂停时安排一段传球；安排后仍 paused，恢复后才推进。 */
export function scheduleThrowAtPause(
  state: AdvanceState,
  input: ScheduleThrowInput,
): AdvanceState {
  requirePaused(state, '安排传球');
  if (state.throw) throw new RangeError('已有进行中的传球，不能同时安排另一段');
  if (state.pendingCatch) throw new RangeError('有未完成的接球决策，不能安排传球');
  if (state.pitch) throw new RangeError('投球进行中不能安排传球');
  for (const key of Object.keys(input as unknown as Record<string, unknown>)) {
    if (!ALLOWED_KEYS.has(key)) throw new RangeError('未知的传球安排参数：' + key);
  }
  if (typeof input.receiverId !== 'string' || input.receiverId.length === 0) {
    throw new RangeError('接应者 id 必须是非空字符串');
  }
  if (!state.fielders.some((fielder) => fielder.id === input.receiverId)) {
    throw new RangeError('找不到接应者：' + input.receiverId);
  }
  assertFinitePoint(input.receivePoint, '接应点');

  // 尊重持球者先前计划的未来目标：未显式给出时取现有 target
  const thrower = state.fielders.find((fielder) => fielder.id === state.ballOwner);
  const impliedTarget = thrower && thrower.targetKind === 'manual' && !samePoint(thrower.target, fielderPositionAt(thrower, state.time))
    ? thrower.target
    : undefined;
  const moveTarget = input.throwerMoveTarget ?? impliedTarget;
  if (moveTarget) assertFinitePoint(moveTarget, '出手者移动目标');

  const planned = issueThrowCommand(state, {
    receiverId: input.receiverId,
    receivePoint: input.receivePoint,
    throwerMoveTarget: moveTarget,
  } as IssueThrowInput);

  return {
    ...planned,
    paused: true,
    pauseReason: state.pauseReason ?? 'manual',
  };
}

/** 暂停时设置某守备的未来移动目标；安排后仍 paused，时间与位置不变。 */
export function setFielderTargetAtPause(
  state: AdvanceState,
  fielderId: string,
  target: Vec2,
): AdvanceState {
  requirePaused(state, '设置守备目标');
  assertFinitePoint(target, '守备目标');
  const fielder = state.fielders.find((item) => item.id === fielderId);
  if (!fielder) throw new RangeError(`找不到守备：${fielderId}`);
  if (state.throw && (fielderId === state.throw.throwerId || fielderId === state.throw.receiverId)) {
    throw new RangeError('传球参与者的目标在本次传球期间锁定');
  }
  if (state.pitch && (fielderId === state.pitch.pitcherId || fielderId === state.pitch.catcherId)) {
    throw new RangeError('投球期间投手/捕手目标锁定');
  }
  const updated = issueFielderTarget(state, fielderId, target);
  return { ...updated, paused: true, pauseReason: state.pauseReason ?? 'manual' };
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) <= 1e-9 && Math.abs(a.y - b.y) <= 1e-9;
}

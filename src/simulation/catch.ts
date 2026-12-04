// 接球机会检测与人工接球决策（docs/SIMULATION.md §5）
//
// 检测方法：
// 1) 高度窗口：直接使用飞行采样节点之间 flightStateAt 的线性插值定义，
//    逐段求 0 ≤ z ≤ H 的子区间（闭区间，z 恰好等于 H 的端点保留），
//    再合并相邻窗口并去重；地面段从触地时刻开始。相对飞行时间按 ball.startTime 转成绝对时间。
// 2) 水平条件：在高度窗口内对 g(t) = 水平距离 − r 做带 Lipschitz 上界的剪枝搜索：
//    |g'(t)| ≤ 球水平速度上界 + 守备速度（记作 L）；若 g(a) − L·(b−a) > 0，
//    整段可证明无进入，安全剪枝；否则二分继续，最后把机会时刻收敛到 1e-9 s。
//
// 已显式分段：飞行采样段（高度窗口）、触地（地面段起点）。
// 未显式分段：地面减速度分段、守备启动/停止 —— 这些由 ballStateAt / fielderPositionAt
// 的解析取点与统一的 Lipschitz 上界覆盖，不另建窗口。
//
// 已验证反例：0.101 s 擦边进入（旧固定采样漏检）。
// 数值误差目标：机会时刻 1e-9 s；接触判定容差 1e-9 m（最小距离与半径之差）。
// 完整性依据：剪枝只使用可证明的 Lipschitz 界；不依赖任何采样点命中。
// 限制：Lipschitz 界取水平速度上界，偏保守；最小距离与半径之差小于 1e-9 m 时按进入处理。

import { stopAutoChaseOnPossession } from './advance';
import {
  fielderEndTime,
  fielderPositionAt,
  type AdvanceState,
  type BallBody,
  type CatchOpportunity,
  type FielderBody,
} from './advance';
import { ballRollStartTime, ballStateAt, ballStopTime, ballTouchdownTime } from './ball';
import { isOutfieldPosition } from './tactics';
import { horizontalSpeed } from './flight';

/** 同批容差（与 timeline 的 1e-6 s 一致）。 */
export const CATCH_BATCH_TOLERANCE = 1e-6;
const SEARCH_EPSILON = 1e-9;
/** 接触容差（m）：恰好在半径上（擦边）也视为进入。 */
const CONTACT_EPSILON = 1e-9;
const MAX_DEPTH = 80;

interface Window {
  readonly from: number;
  readonly to: number;
}

export function firstCatchOpportunity(state: AdvanceState): CatchOpportunity | null {
  if (state.ballOwner) return null;
  // 外野恢复阶段不重复弹出普通接球选择；传球期间屏蔽接球机会
  if (state.recovery) return null;
  if (state.throw) return null;
  if (state.pitch) return null;
  const ball = state.ball;
  if (!ball) return null;

  const considered = state.fielders.filter((item) => !state.excludedCatch.includes(item.id));
  if (considered.length === 0) return null;

  const radius = state.catchConfig.radius;
  const maxHeight = state.catchConfig.maxHeight;
  const start = state.time;
  const horizon = Math.max(
    start,
    ballStopTime(ball),
    ...considered.map((fielder) => fielderEndTime(fielder)).filter((time) => Number.isFinite(time)),
  );

  const windows = heightWindows(ball, maxHeight, start, horizon);
  if (windows.length === 0) return null;

  const found: Array<{ readonly id: string; readonly time: number }> = [];
  for (const fielder of considered) {
    let earliest: number | null = null;
    for (const window of windows) {
      const time = earliestDistanceEntry(ball, fielder, window.from, window.to, radius);
      if (time !== null && (earliest === null || time < earliest)) {
        earliest = time;
        break;
      }
    }
    if (earliest !== null) found.push({ id: fielder.id, time: earliest });
  }
  if (found.length === 0) return null;

  let earliest = Number.POSITIVE_INFINITY;
  for (const item of found) {
    if (item.time < earliest) earliest = item.time;
  }

  const ballCommandId = ball.commandId;
  return {
    id: `${ballCommandId}:catch:${earliest.toFixed(9)}`,
    ballCommandId,
    time: earliest,
    candidates: found
      .filter((item) => item.time <= earliest + CATCH_BATCH_TOLERANCE)
      .map((item) => item.id),
    ballHasTouchedGround: earliest >= ballTouchdownTime(ball) - 1e-9,
  };
}

/** 恢复阶段：指定处理者最早满足"延迟已满且实际在可处理范围"的时刻。 */
export function earliestHandlerContact(
  state: AdvanceState,
  handler: FielderBody,
  from: number,
): number | null {
  const ball = state.ball;
  if (!ball || state.ballOwner) return null;

  const horizon = Math.max(
    from,
    ballStopTime(ball),
    Number.isFinite(fielderEndTime(handler)) ? fielderEndTime(handler) : from,
  );
  const windows = heightWindows(ball, state.catchConfig.maxHeight, from, horizon);
  for (const window of windows) {
    const time = earliestDistanceEntry(ball, handler, window.from, window.to, state.catchConfig.radius);
    if (time !== null) return time;
  }
  return null;
}

/** 区间内最早满足 水平距离 ≤ r 的时刻；不存在返回 null。 */
function earliestDistanceEntry(
  ball: BallBody,
  fielder: FielderBody,
  from: number,
  to: number,
  radius: number,
): number | null {
  if (!(to > from)) {
    return distanceAt(ball, fielder, from) <= radius ? from : null;
  }

  const limit = ballSpeedBound(ball) + fielder.speed;
  const g = (time: number): number => distanceAt(ball, fielder, time) - radius;

  if (g(from) <= 0) return from;

  const search = (a: number, b: number, depth: number): number | null => {
    const ga = g(a);
    if (ga <= 0) return a;
    if (ga - limit * (b - a) > 0) return null;
    if (b - a <= SEARCH_EPSILON || depth >= MAX_DEPTH) {
      const gb = g(b);
      if (gb <= 0) return bisectEntry(g, a, b);
      const middle = (a + b) / 2;
      const gm = g(middle);
      if (gm <= 0) return bisectEntry(g, a, middle);
      // 擦边：最小距离恰好落在半径上（数值上 g≈0），按进入处理。
      if (gm <= CONTACT_EPSILON) return middle;
      return null;
    }
    const middle = (a + b) / 2;
    const left = search(a, middle, depth + 1);
    if (left !== null) return left;
    return search(middle, b, depth + 1);
  };

  return search(from, to, 0);
}

function bisectEntry(g: (time: number) => number, a: number, b: number): number {
  let low = a;
  let high = b;
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const middle = (low + high) / 2;
    if (g(middle) <= 0) high = middle;
    else low = middle;
  }
  return high;
}

function distanceAt(ball: BallBody, fielder: FielderBody, time: number): number {
  const ballState = ballStateAt(ball, time);
  const fielderState = fielderPositionAt(fielder, time);
  return Math.hypot(ballState.position.x - fielderState.x, ballState.position.y - fielderState.y);
}

/** 球的水平速度上界（阻力只会让它变小，触地后按地面初速；弹跳段单独取上界）。 */
function ballSpeedBound(ball: BallBody): number {
  const ground = ball.roll.initialSpeed;
  if (!ball.flight) return ground;
  const first = ball.flight.samples[0];
  const launch = Math.hypot(first.velocity.x, first.velocity.y);
  let bound = Math.max(ground, launch);
  for (const bounce of ball.bounces ?? []) {
    const sample = bounce.flight.samples[0];
    bound = Math.max(bound, horizontalSpeed(sample.velocity));
  }
  return bound;
}

/**
 * 高度条件 0 ≤ z ≤ H 的有效窗口（绝对时间），按时间顺序返回，闭区间、保留合法端点。
 * 空中段逐采样段用线性插值求子区间；地面段从触地时刻开始。
 */
function heightWindows(
  ball: BallBody,
  maxHeight: number,
  start: number,
  horizon: number,
): Window[] {
  const windows: Window[] = [];

  if (ball.flight) {
    for (const relative of flightValidIntervals(ball.flight, maxHeight)) {
      windows.push({ from: ball.startTime + relative.from, to: ball.startTime + relative.to });
    }
  }

  // 弹跳段仍是空中球：每段弧线单独取高度窗口；不能把首次触地后的整段时间当 z=0。
  for (const bounce of ball.bounces ?? []) {
    for (const relative of flightValidIntervals(bounce.flight, maxHeight)) {
      windows.push({
        from: ball.startTime + bounce.startOffset + relative.from,
        to: ball.startTime + bounce.startOffset + relative.to,
      });
    }
  }

  // 地面段（z = 0）只从最终滚动开始时刻起；弹跳期间不按滚地球处理。
  const rollStart = ballRollStartTime(ball);
  if (rollStart <= horizon + 1e-12) {
    windows.push({ from: rollStart, to: horizon });
  }

  const clipped = windows
    .map((window) => ({
      from: Math.max(window.from, start),
      to: Math.min(window.to, horizon),
    }))
    .filter((window) => window.to >= window.from - 1e-12)
    .sort((left, right) => left.from - right.from);

  const merged: Window[] = [];
  for (const window of clipped) {
    const last = merged[merged.length - 1];
    if (last && window.from <= last.to + 1e-12) {
      merged[merged.length - 1] = { from: last.from, to: Math.max(last.to, window.to) };
    } else {
      merged.push(window);
    }
  }
  return merged;
}

/** 飞行段内 0 ≤ z ≤ H 的相对时间窗口，按采样段逐段线性插值。 */
function flightValidIntervals(
  flight: { readonly samples: readonly { readonly time: number; readonly position: { readonly z: number } }[] },
  maxHeight: number,
): Window[] {
  const intervals: Window[] = [];
  const samples = flight.samples;
  for (let index = 0; index + 1 < samples.length; index += 1) {
    const left = samples[index];
    const right = samples[index + 1];
    const segment = linearValidInterval(
      left.time,
      left.position.z,
      right.time,
      right.position.z,
      maxHeight,
    );
    if (!segment) continue;
    const last = intervals[intervals.length - 1];
    if (last && segment.from <= last.to + 1e-12) {
      intervals[intervals.length - 1] = { from: last.from, to: Math.max(last.to, segment.to) };
    } else {
      intervals.push(segment);
    }
  }
  return intervals;
}

/** 线性插值下 z ≤ H 的子区间；端点等于 H 时保留该端点（闭区间）。 */
function linearValidInterval(
  t0: number,
  z0: number,
  t1: number,
  z1: number,
  maxHeight: number,
): Window | null {
  const inside0 = z0 <= maxHeight + 1e-12;
  const inside1 = z1 <= maxHeight + 1e-12;
  if (inside0 && inside1) return { from: t0, to: t1 };
  if (!inside0 && !inside1) return null;

  const span = z1 - z0;
  if (span === 0) return inside0 ? { from: t0, to: t1 } : null;
  const crossing = t0 + ((maxHeight - z0) / span) * (t1 - t0);
  const clamped = Math.min(Math.max(crossing, t0), t1);
  return inside0 ? { from: t0, to: clamped } : { from: clamped, to: t1 };
}

export interface CatchDecision {
  readonly opportunityId: string;
  readonly fielderId: string;
  readonly result: 'catch' | 'drop';
  /** 旧存档语义：漏接后的最低延迟（秒），缺省 0.35。 */
  readonly recoveryMinDelay?: number;
  /** 新恢复流程：实际接触后的拾球控球耗时（秒）。 */
  readonly recoveryPickupTime?: number;
}

/**
 * 人工接球决策。
 * 校验：必须存在待决策；机会 id 与所属球指令必须一致；当前时刻与机会时刻之差不超过同批容差。
 * 成功：唯一持球者、记录空中/落地、保持暂停、不自动加出局。
 * 漏接：球位置/速度/时刻不变；排除该球员；仍有候选则保留待决策，否则清空并允许继续。
 */
export function decideCatch(state: AdvanceState, decision: CatchDecision): AdvanceState {
  const pending = state.pendingCatch;
  if (!pending) {
    throw new RangeError('没有待处理的接球机会');
  }
  if (pending.id !== decision.opportunityId) {
    throw new RangeError(`接球机会已过期：当前机会 ${pending.id}，提交 ${decision.opportunityId}`);
  }
  if (pending.ballCommandId !== (state.ball ? state.ball.commandId : '')) {
    throw new RangeError('该决策属于旧球的接球机会，不能作用于当前状态');
  }
  if (Math.abs(state.time - pending.time) > CATCH_BATCH_TOLERANCE) {
    throw new RangeError(
      `接球决策已过期：当前时刻 ${state.time.toFixed(9)} s，机会时刻 ${pending.time.toFixed(9)} s`,
    );
  }
  if (!pending.candidates.includes(decision.fielderId)) {
    throw new RangeError(`球员 ${decision.fielderId} 不是当前接球候选`);
  }
  if (decision.result !== 'catch' && decision.result !== 'drop') {
    throw new RangeError(`接球决策只能是 catch 或 drop，收到 ${String(decision.result)}`);
  }

  if (decision.result === 'catch') {
    const fielder = state.fielders.find((item) => item.id === decision.fielderId);
    if (!fielder) {
      throw new RangeError(`找不到守备：${decision.fielderId}`);
    }
    return stopAutoChaseOnPossession({
      ...state,
      ballOwner: decision.fielderId,
      pendingCatch: null,
      pauseReason: 'catchComplete',
      paused: true,
      lastCatch: {
        fielderId: decision.fielderId,
        type: pending.ballHasTouchedGround ? 'ground' : 'air',
        time: pending.time,
      },
    });
  }

  const fielder = state.fielders.find((item) => item.id === decision.fielderId);
  if (fielder && isOutfieldPosition(fielder.position)) {
    // 漏接：优先让已预定的 auto 保护者转主处理，仍按实际追球与最短延迟。
    const protector = state.fielders.find(
      (item) => item.targetKind === 'auto' && item.reason === 'protect:fly' && item.id !== decision.fielderId,
    );
    return {
      ...state,
      pendingCatch: null,
      paused: true,
      pauseReason: 'catchDropped',
      recovery: {
        ballCommandId: pending.ballCommandId,
        handlerId: protector?.id ?? decision.fielderId,
        minDelay: decision.recoveryMinDelay ?? 0.35,
        // 旧调用/旧存档未提供 pickupTime 时保持旧恢复语义（最低等待+实际接触）。
        ...(decision.recoveryPickupTime !== undefined ? { pickupTime: decision.recoveryPickupTime } : {}),
        startedAt: state.time,
      },
    };
  }

  const remaining = pending.candidates.filter((id) => id !== decision.fielderId);
  const excludedCatch = [...state.excludedCatch, decision.fielderId];
  if (remaining.length > 0) {
    return {
      ...state,
      excludedCatch,
      pendingCatch: { ...pending, candidates: remaining },
      pauseReason: 'catchChoice',
      paused: true,
    };
  }
  return {
    ...state,
    excludedCatch,
    pendingCatch: null,
    pauseReason: 'catchDropped',
    paused: true,
  };
}

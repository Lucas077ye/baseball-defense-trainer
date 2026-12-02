// 一次返回指令：从暂停时刻实际位置沿已走路线反向返回（M3-B1b）
//
// 规则：
//   · 安排时不移动跑者：新路径起点=当前位置，startTime=安排时刻；
//   · 目标垒来自已走片段识别（findVisitedBases / returnTargetFor），不投影到最新路径；
//   · 反向路线复用 buildReverseRoute，保留原曲线，不再重新采样成折线；
//   · 到达目标垒后由既有 runnerArrived 事件停止；
//   · 已在目标垒（零距离）或返回途中再次返回，明确拒绝，不静默生成路线。

import { distance, type Vec2 } from '../domain/geometry';
import {
  adoptPath,
  commit,
  nextCommandId,
  recordTraveledSegment,
  rollbackAt,
  activeReturn,
  issueRunnerResumeReturn,
  runnerProgressAt,
  runnerPositionAt,
  type AdvanceState,
  type RunnerBody,
  type TraveledSegment,
} from './advance';
import { buildReverseRoute, type ReverseRoute, type ReverseTarget } from './reverseRoute';
import { findVisitedBases } from './visitedBases';
import type { ArcPath } from './path';
import { returnTargetFor, type BaseVisit } from './visitedBases';

export interface ReturnCommandResult {
  readonly state: AdvanceState;
  readonly runner: RunnerBody;
  readonly target: ReverseTarget;
  readonly length: number;
  readonly arriveTime: number;
}

export function issueRunnerReturnToVisit(
  state: AdvanceState,
  runnerId: string,
  visit: BaseVisit,
  atTime = state.time,
): ReturnCommandResult {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);
  if (activeReturn(runner, atTime)) {
    throw new RangeError('该跑者已在返回途中，暂不支持再次返回或更换目标');
  }

  // 补齐当前阶段已走部分，避免遗漏最新进度
  const recorded = recordTraveledSegment(runner, atTime);
  const segments = rollbackAt(runner, atTime);
  if (segments.length === 0) throw new RangeError('没有已走片段，无法返回');

  const target = returnTargetFor(segments, visit, state.field);
  const route = buildReverseRoute(segments, target.target);
  if (route.length <= 1e-9) {
    throw new RangeError('已在目标垒上，返回距离为零，不安排返回指令');
  }

  const path = reversePathOf(route, segments, target.target.segmentIndex);
  const issued = nextCommandId(state, runnerId);
  const returned = adoptPath(recorded, atTime, path, { commandId: issued.commandId });
  const withFlag: RunnerBody = {
    ...returned,
    returning: true,
    returnLimit: path.length,
    returnChain: segments,
    rollback: segments,
  };
  const committed = commit(issued.state, withFlag);

  return {
    state: committed,
    runner: committed.runners.find((item) => item.id === runnerId)!,
    target: target.target,
    length: route.length,
    arriveTime: atTime + route.length / withFlag.speed,
  };
}

/** 反向路线作为 ArcPath 使用：几何仍由 buildReverseRoute 给出，不重新采样成折线。 */
function reversePathOf(
  route: ReverseRoute,
  segments: readonly TraveledSegment[],
  targetIndex: number,
): ArcPath {
  void segments;
  void targetIndex;
  return {
    length: route.length,
    descriptor: {
      kind: 'reverse',
      segments: route.parts.map((part) => ({
        descriptor: part.path.descriptor,
        from: part.toProgress,
        to: part.fromProgress,
      })),
    },
    pointAt: (s: number) => route.pointAt(s),
    tangentAt: (s: number) => {
      const delta = 1e-4;
      const from = route.pointAt(Math.max(0, s - delta));
      const to = route.pointAt(Math.min(route.length, s + delta));
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      if (length <= 1e-12) return { x: 0, y: 1 };
      return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    },
  };
}

/** 供测试/界面查询：返回完成时跑者应到达的位置。 */
export function returnDestination(
  state: AdvanceState,
  runnerId: string,
  visit: BaseVisit,
): Vec2 {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);
  const recorded = recordTraveledSegment(runner, state.time);
  const target = returnTargetFor(recorded.traveledSegments, visit, state.field);
  const route = buildReverseRoute(recorded.traveledSegments, target.target);
  return route.end;
}

/** 便于调用方计算的辅助：从当前位置到目标垒的距离（用于零距离判断）。 */
export function distanceToVisit(
  state: AdvanceState,
  runnerId: string,
  visit: BaseVisit,
): number {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);
  return distance(runnerPositionAt(runner, state.time), visit.position);
}
/**
 * 产品入口：暂停时把返回目标改为已访问垒（首次返回 / 返回中换目标 / 返回后 hold 换目标）。
 * 沿实际原路径反向，当前位置与时间不变、速度不变；不逆向"最近返回片段"。
 */
export function returnToBaseAtPause(
  state: AdvanceState,
  runnerId: string,
  base: 'home' | 'first' | 'second' | 'third',
): AdvanceState {
  if (!state.paused) throw new RangeError('返回改目标只能在暂停时安排');
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);
  if (activeReturn(runner, state.time) && !runner.returning) {
    throw new RangeError('跑者不在可返回状态');
  }

  let chain = runner.traveledSegments;
  if (runner.returning && runner.returnChain) {
    const progress = runnerProgressAt(runner, state.time);
    const total = runner.returnChain.reduce(
      (sum, segment) => sum + Math.abs(segment.toProgress - segment.fromProgress),
      0,
    );
    // progress 是从链尾往回走的距离：原始位置 = 链全长 − 已返回
    const used = Math.max(0, Math.min(total, total - progress));
    chain = truncateChain(runner.returnChain, used);
  } else {
    chain = rollbackAt(runner, state.time);
  }
  if (chain.length === 0) throw new RangeError('没有已走片段，无法返回');

  const visits = findVisitedBases(chain, state.field).visits.filter((visit) => visit.base === base);
  if (visits.length === 0) throw new RangeError(`未访问过 ${base} 或已越过，不能作为回退目标`);
  const target = visits[visits.length - 1];
  const route = buildReverseRoute(chain, { segmentIndex: target.segmentIndex, progress: target.progress });
  if (route.length <= 1e-9) throw new RangeError(`已位于 ${base}，无需返回`);

  const path = reversePath(route);
  const issued = nextCommandId(state, runnerId);
  const adopted = adoptPath(recordTraveledSegment(runner, state.time), state.time, path, {
    commandId: issued.commandId,
  });
  return commit(issued.state, {
    ...adopted,
    returning: true,
    returnLimit: route.length,
    returnChain: chain,
    rollback: chain,
  });
}

/** 暂停包装：继续被 hold 打断的返回。 */
export function resumeReturnAtPause(state: AdvanceState, runnerId: string): AdvanceState {
  if (!state.paused) throw new RangeError('继续返回只能在暂停时安排');
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);
  if (!runner.returning) throw new RangeError('该跑者不在返回途中');
  if (runner.command !== 'hold') throw new RangeError('跑者未停下，不需要继续返回');
  return issueRunnerResumeReturn(state, runnerId, state.time);
}

function truncateChain(chain: readonly TraveledSegment[], upto: number): TraveledSegment[] {
  const result: TraveledSegment[] = [];
  let remaining = upto;
  for (const segment of chain) {
    const length = Math.abs(segment.toProgress - segment.fromProgress);
    if (remaining >= length - 1e-12) {
      result.push(segment);
      remaining -= length;
      continue;
    }
    if (remaining > 1e-12) {
      const direction = segment.toProgress >= segment.fromProgress ? 1 : -1;
      result.push({
        ...segment,
        toProgress: segment.fromProgress + direction * remaining,
      });
    }
    break;
  }
  return result;
}

function reversePath(route: ReturnType<typeof buildReverseRoute>): ArcPath {
  return {
    length: route.length,
    descriptor: {
      kind: 'reverse',
      segments: route.parts.map((part) => ({
        descriptor: part.path.descriptor,
        from: part.toProgress,
        to: part.fromProgress,
      })),
    },
    pointAt: (s: number) => route.pointAt(s),
    tangentAt: (s: number) => {
      const delta = 1e-4;
      const from = route.pointAt(Math.max(0, s - delta));
      const to = route.pointAt(Math.min(route.length, s + delta));
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      return length <= 1e-12 ? { x: 0, y: 1 } : { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    },
  };
}
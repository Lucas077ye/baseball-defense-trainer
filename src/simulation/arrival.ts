import {runnerTimeAtProgress} from './advance';
// 到达时间差查询（M3-E1，纯查询，不改变状态）
//
// 语义：delta = 跑者绝对 ETA − 球绝对 ETA；正值表示球先到。只做参考，不判出局。
// 仅在"接应点与目标垒坐标吻合、双方都有计划到达时间"时给出数值；否则返回明确 status 与 null。

import { baseCoordinates, distance } from '../domain/geometry';
import {
  runnerProgressAt,
  type AdvanceState,
} from './advance';
import { basesOnPath, type RunnerBaseName } from './pathBases';

export type ArrivalStatus =
  | 'ok'
  | 'unknown-runner'
  | 'invalid-base'
  | 'route-misses-base'
  | 'limit-before-base'
  | 'hold-not-at-base'
  | 'already-at-base'
  | 'no-throw'
  | 'receive-point-mismatch';

export interface ArrivalComparison {
  readonly status: ArrivalStatus;
  /** 跑者到垒的绝对时刻；不可判定时为 null。 */
  readonly runnerEta: number | null;
  /** 球到同一垒的绝对时刻；不可判定时为 null。 */
  readonly ballEta: number | null;
  /** runnerEta − ballEta；正值 = 球先到；不可判定时为 null。 */
  readonly delta: number | null;
}

const BASES: readonly RunnerBaseName[] = ['home', 'first', 'second', 'third'];
const MATCH_TOLERANCE = 1e-6;

export function compareArrival(
  state: AdvanceState,
  runnerId: string,
  base: RunnerBaseName,
): ArrivalComparison {
  if (!BASES.includes(base)) {
    return { status: 'invalid-base', runnerEta: null, ballEta: null, delta: null };
  }
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) {
    return { status: 'unknown-runner', runnerEta: null, ballEta: null, delta: null };
  }

  const bases = baseCoordinates(state.field);
  const hit = basesOnPath(runner.path, state.field).find((entry) => entry.base === base);
  if (!hit) {
    return { status: 'route-misses-base', runnerEta: null, ballEta: null, delta: null };
  }

  const now = state.time;
  const progress = runnerProgressAt(runner, now);
  if (Math.abs(progress - hit.progress) <= MATCH_TOLERANCE) {
    return { status: 'already-at-base', runnerEta: now, ballEta: null, delta: null };
  }

  const ahead =
    runner.direction === 1 ? hit.progress > progress : hit.progress < progress;
  if (!ahead) {
    return { status: 'route-misses-base', runnerEta: null, ballEta: null, delta: null };
  }
  const limitReached =
    runner.direction === 1 ? hit.progress > runner.limitProgress + MATCH_TOLERANCE : hit.progress < runner.limitProgress - MATCH_TOLERANCE;
  if (limitReached) {
    return { status: 'limit-before-base', runnerEta: null, ballEta: null, delta: null };
  }
  if (runner.command === 'hold') {
    return { status: 'hold-not-at-base', runnerEta: null, ballEta: null, delta: null };
  }

  // 绝对到达 = 本阶段起跑时刻 + 从起点弧长到垒包的耗时（与"当前时刻"无关）
  const runnerEta =
    runner.startTime + (runnerTimeAtProgress(runner,hit.progress)-runner.startTime);

  const throwState = state.throw;
  if (!throwState) {
    return { status: 'no-throw', runnerEta, ballEta: null, delta: null };
  }
  if (distance(throwState.plan.receivePoint, bases[base]) > MATCH_TOLERANCE) {
    return { status: 'receive-point-mismatch', runnerEta, ballEta: null, delta: null };
  }
  const ballEta = throwState.plan.arriveTime;
  return { status: 'ok', runnerEta, ballEta, delta: runnerEta - ballEta };
}

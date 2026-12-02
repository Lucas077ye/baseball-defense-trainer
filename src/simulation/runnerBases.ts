// 跑垒目标与返回路线（M3-B1a，纯计算）
//
// 语义（见 docs/SIMULATION.md §9）：
//   · "经过垒包"是几何判定：路线上的采样点与垒包坐标重合（1e-6 m）。
//   · 首版不判断"合法触垒"（提前离垒是否合规由裁判决定，本轮不做）。
//   · 上一垒 / 下一垒依据跑者当前路线与已走进度，不依据最近一次临时路径。
//   · 仅支持由直线/折线描述且经过垒包的路线；曲线（hermite）与换线后的返回路线
//     规范未定义，返回 unsupported，不制造第三种任意路径。

import { baseCoordinates, distance, type Vec2 } from '../domain/geometry';
import { nearestProgress, polylinePath, type ArcPath } from './path';
import { runnerPositionAt, runnerProgressAt, type AdvanceState } from './advance';

export type RunnerBaseId = 'first' | 'second' | 'third' | 'home';

export interface RunnerBaseContext {
  readonly position: Vec2;
  readonly progress: number;
  /** 几何上经过的垒包（不等于裁判确认的合法触垒）。 */
  readonly passedBases: readonly RunnerBaseId[];
  readonly nextBase: RunnerBaseId | null;
  readonly previousBase: RunnerBaseId | null;
  /** 无法判定时的原因；可判定时为 null。 */
  readonly unsupported: string | null;
}

export interface ReturnRoute {
  readonly targetBase: RunnerBaseId;
  readonly path: ArcPath;
  readonly start: Vec2;
  readonly end: Vec2;
}

const MATCH_TOLERANCE = 1e-6;

export function runnerBaseContext(
  state: AdvanceState,
  runnerId: string,
  time = state.time,
): RunnerBaseContext {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);

  const position = runnerPositionAt(runner, time);
  const progress = runnerProgressAt(runner, time);
  const points = pathPoints(runner.path);
  if (!points) {
    return {
      position,
      progress,
      passedBases: [],
      nextBase: null,
      previousBase: null,
      unsupported: '路线由曲线描述，规范未定义该情形下的上一垒/返回路线',
    };
  }

  const bases = baseCoordinates(state.field);
  const entries: { base: RunnerBaseId; progress: number }[] = [];
  for (const [base, point] of Object.entries(bases) as [RunnerBaseId, Vec2][]) {
    const matched = points.some((candidate) => distance(candidate, point) <= MATCH_TOLERANCE);
    if (!matched) continue;
    entries.push({ base, progress: nearestProgress(runner.path, point).progress });
  }
  entries.sort((left, right) => left.progress - right.progress);

  const passed = entries.filter((entry) => entry.progress <= progress + MATCH_TOLERANCE);
  const previous = passed.length > 0 ? passed[passed.length - 1].base : null;
  const next = entries.find((entry) => entry.progress > progress + MATCH_TOLERANCE)?.base ?? null;

  return {
    position,
    progress,
    passedBases: passed.map((entry) => entry.base),
    nextBase: next,
    previousBase: previous,
    unsupported: null,
  };
}

/** 返回上一垒的路线：从实际位置出发，沿原路线折返到上一垒，终点精确。 */
export function returnRoute(
  state: AdvanceState,
  runnerId: string,
  time = state.time,
): ReturnRoute | null {
  const context = runnerBaseContext(state, runnerId, time);
  if (context.unsupported || !context.previousBase) return null;

  const runner = state.runners.find((item) => item.id === runnerId)!;
  const points = pathPoints(runner.path);
  if (!points) return null;

  const bases = baseCoordinates(state.field);
  const targetPoint = bases[context.previousBase];
  const targetProgress = nearestProgress(runner.path, targetPoint).progress;
  const startProgress = Math.min(targetProgress, context.progress);
  const endProgress = Math.max(targetProgress, context.progress);

  const intermediates = points
    .map((point) => ({ point, progress: nearestProgress(runner.path, point).progress }))
    .filter(
      (entry) =>
        entry.progress > startProgress + MATCH_TOLERANCE &&
        entry.progress < endProgress - MATCH_TOLERANCE &&
        distance(entry.point, context.position) > MATCH_TOLERANCE,
    )
    .sort((left, right) => right.progress - left.progress)
    .map((entry) => entry.point);

  const path = polylinePath([context.position, ...intermediates, targetPoint]);
  return { targetBase: context.previousBase, path, start: context.position, end: targetPoint };
}

function pathPoints(path: ArcPath): Vec2[] | null {
  const descriptor = path.descriptor;
  if (descriptor.kind === 'line') return [descriptor.from, descriptor.to];
  if (descriptor.kind === 'polyline') return [...descriptor.points];
  return null;
}

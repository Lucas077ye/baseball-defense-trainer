// 从已走片段识别几何上经过的垒包（M3-B1a-3，纯计算）
//
// 输入：已走片段（含当前阶段实际已走部分）+ 球场坐标。
// 输出：按经过顺序排列的垒包访问记录（片段索引 + 原路径弧长），以及可直接用于
//       buildReverseRoute 的目标。
//
// 规则：
//   · 只统计片段区间内实际走过的部分；未走到的垒包不记。
//   · 识别依据是整条路径（直线 / 折线 / 两垒曲线），不是只查顶点。
//   · 连接点处同一次经过只记一次；不同时间再次经过同一垒保留两条记录。
//   · 没有可靠记录时返回 null / 明确原因，不猜测。

import { DEFAULT_FIELD, baseCoordinates, distance, type FieldGeometry, type Vec2 } from '../domain/geometry';
import type { TraveledSegment } from './advance';
import { buildReverseRoute, type ReverseTarget } from './reverseRoute';

export type RunnerBaseId = 'first' | 'second' | 'third' | 'home';

export interface BaseVisit {
  readonly base: RunnerBaseId;
  readonly segmentIndex: number;
  /** 原路径弧长。 */
  readonly progress: number;
  readonly stageCommandId: string;
  /** 该时刻的位置（用于校验终点确实落在垒包上）。 */
  readonly position: Vec2;
}

export interface BaseVisitReport {
  readonly visits: readonly BaseVisit[];
  readonly unsupported: string | null;
}

export interface BaseReturnTarget {
  readonly visit: BaseVisit;
  readonly target: ReverseTarget;
  readonly end: Vec2;
}

const HIT_TOLERANCE = 1e-6;
const SAMPLES = 512;

export function findVisitedBases(
  segments: readonly TraveledSegment[],
  field: FieldGeometry,
): BaseVisitReport {
  const bases = baseCoordinates(field);
  const points = Object.entries(bases) as [RunnerBaseId, Vec2][];
  const visits: BaseVisit[] = [];

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const low = Math.min(segment.fromProgress, segment.toProgress);
    const high = Math.max(segment.fromProgress, segment.toProgress);
    if (!(high > low)) continue;
    const ascending = segment.toProgress > segment.fromProgress;

    const found: { base: RunnerBaseId; progress: number }[] = [];
    for (const [base, point] of points) {
      const hit = findClosestProgress(segment.path, point, low, high);
      if (hit !== null && hit.distance <= HIT_TOLERANCE) {
        found.push({ base, progress: hit.progress });
      }
    }

    found.sort((left, right) =>
      ascending ? left.progress - right.progress : right.progress - left.progress,
    );
    for (const entry of found) {
      visits.push({
        base: entry.base,
        segmentIndex: index,
        progress: entry.progress,
        stageCommandId: segment.stageCommandId,
        position: segment.path.pointAt(entry.progress),
      });
    }
  }

  if (visits.length === 0) {
    return { visits: [], unsupported: '已走片段没有经过任何垒包，无法判定可返回垒包' };
  }
  return { visits: dedupeJoints(visits, segments), unsupported: null };
}

/** 为某次经过生成反向目标，并校验返回终点确实落在那座垒包上。 */
export function returnTargetFor(
  segments: readonly TraveledSegment[],
  visit: BaseVisit,
  field: FieldGeometry = DEFAULT_FIELD,
): BaseReturnTarget {
  const bases = baseCoordinates(field);
  const point = bases[visit.base];
  const target: ReverseTarget = { segmentIndex: visit.segmentIndex, progress: visit.progress };
  const route = buildReverseRoute(segments, target);
  if (distance(route.end, point) > 1e-6) {
    throw new RangeError(`返回终点不在垒包 ${visit.base} 上`);
  }
  return { visit, target, end: route.end };
}

/** 在 [low, high] 弧长区间内找离目标点最近的位置（先粗采样，再三分细化）。 */
function findClosestProgress(
  path: TraveledSegment['path'],
  point: Vec2,
  low: number,
  high: number,
): { progress: number; distance: number } | null {
  let bestProgress = low;
  let bestDistance = Number.POSITIVE_INFINITY;
  const step = (high - low) / SAMPLES;

  for (let index = 0; index <= SAMPLES; index += 1) {
    const progress = low + step * index;
    const current = distance(path.pointAt(progress), point);
    if (current < bestDistance) {
      bestDistance = current;
      bestProgress = progress;
    }
  }
  if (!Number.isFinite(bestDistance)) return null;

  let left = Math.max(low, bestProgress - step);
  let right = Math.min(high, bestProgress + step);
  for (let iteration = 0; iteration < 80; iteration += 1) {
    const m1 = left + (right - left) / 3;
    const m2 = right - (right - left) / 3;
    const d1 = distance(path.pointAt(m1), point);
    const d2 = distance(path.pointAt(m2), point);
    if (d1 < d2) {
      right = m2;
    } else {
      left = m1;
    }
  }
  const progress = (left + right) / 2;
  return { progress, distance: distance(path.pointAt(progress), point) };
}

/**
 * 只合并"同一次连接点访问"：
 * 前一片段终点与后一片段起点都在该垒包，且两条记录之间没有实际行走距离。
 * 离开后再次经过同一垒（哪怕期间没经过其他垒）保留为两条记录。
 */
function dedupeJoints(
  visits: BaseVisit[],
  segments: readonly TraveledSegment[],
): BaseVisit[] {
  const result: BaseVisit[] = [];
  for (const visit of visits) {
    const previous = result[result.length - 1];
    if (previous && previous.base === visit.base && isJointVisit(previous, visit, segments)) {
      continue;
    }
    result.push(visit);
  }
  return result;
}

function isJointVisit(
  previous: BaseVisit,
  current: BaseVisit,
  segments: readonly TraveledSegment[],
): boolean {
  if (current.segmentIndex !== previous.segmentIndex + 1) return false;
  if (distance(previous.position, current.position) > HIT_TOLERANCE) return false;

  const previousSegment = segments[previous.segmentIndex];
  const currentSegment = segments[current.segmentIndex];
  const previousAtEnd =
    Math.abs(previous.progress - previousSegment.toProgress) <= HIT_TOLERANCE;
  const currentAtStart =
    Math.abs(current.progress - currentSegment.fromProgress) <= HIT_TOLERANCE;
  return previousAtEnd && currentAtStart;
}

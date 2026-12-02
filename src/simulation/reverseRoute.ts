// 指定路径片段的反向查询（M3-B1a-2，纯计算）
//
// 输入：已走片段（TraveledSegment[]，按时间顺序）与明确的返回终点（片段索引 + 原路径弧长）。
// 输出：从最后片段的实际终点开始、逆序经过片段的查询能力。
//
// 规则：
//   · 全程使用原 ArcPath 的弧长查询，部分区间 [a,b] 反向即按原弧长从 b 走到 a，
//     不能写成 pointAt(length - s)，也不重新采样成折线。
//   · 反向总长度 = 实际反向经过的各区间长度之和。
//   · 片段必须首尾相接（前一片段终点位置 = 后一片段起点位置）。
//   · 目标必须位于某个片段的已走区间内。
//   · 零距离允许：目标恰为最后片段的实际终点时长度为 0。

import { distance, type Vec2 } from '../domain/geometry';
import type { ArcPath } from './path';
import type { TraveledSegment } from './advance';

export interface ReverseTarget {
  readonly segmentIndex: number;
  /** 原路径弧长，必须落在该片段的 [fromProgress, toProgress] 内。 */
  readonly progress: number;
}

export interface ReverseRoute {
  /** 反向经过的总长度（各区间长度之和）。 */
  readonly length: number;
  /** 最后片段的实际终点。 */
  readonly start: Vec2;
  /** 返回终点位置。 */
  readonly end: Vec2;
  /** s ∈ [0, length]；s=0 为起点，s=length 为终点。 */
  pointAt(s: number): Vec2;
  /** 反向经过的各段（原路径 + 原弧长区间，entry → exit 为反向方向）。 */
  readonly parts: readonly { path: ArcPath; fromProgress: number; toProgress: number }[];
}

const POSITION_TOLERANCE = 1e-6;
const PROGRESS_TOLERANCE = 1e-9;

interface Piece {
  readonly path: ArcPath;
  readonly entry: number;
  readonly exit: number;
  readonly length: number;
}

export function buildReverseRoute(
  segments: readonly TraveledSegment[],
  target: ReverseTarget,
): ReverseRoute {
  if (segments.length === 0) throw new RangeError('没有已走片段，无法构造返回路线');
  assertProgress(target.progress, '目标弧长');
  if (!Number.isInteger(target.segmentIndex) || target.segmentIndex < 0 || target.segmentIndex >= segments.length) {
    throw new RangeError(`目标片段索引越界：${String(target.segmentIndex)}`);
  }

  for (const segment of segments) {
    assertProgress(segment.fromProgress, '片段起点弧长');
    assertProgress(segment.toProgress, '片段终点弧长');
    if (segment.fromProgress > segment.path.length + PROGRESS_TOLERANCE) {
      throw new RangeError('片段起点弧长超出路径长度');
    }
    if (segment.toProgress > segment.path.length + PROGRESS_TOLERANCE) {
      throw new RangeError('片段终点弧长超出路径长度');
    }
  }

  // 片段连接连续：前一片段终点位置 = 后一片段起点位置
  for (let index = 1; index < segments.length; index += 1) {
    const previous = segments[index - 1];
    const current = segments[index];
    const previousEnd = previous.path.pointAt(previous.toProgress);
    const currentStart = current.path.pointAt(current.fromProgress);
    if (distance(previousEnd, currentStart) > POSITION_TOLERANCE) {
      throw new RangeError(`片段 ${index - 1} 与 ${index} 不连续`);
    }
  }

  const targetSegment = segments[target.segmentIndex];
  const low = Math.min(targetSegment.fromProgress, targetSegment.toProgress);
  const high = Math.max(targetSegment.fromProgress, targetSegment.toProgress);
  if (target.progress < low - PROGRESS_TOLERANCE || target.progress > high + PROGRESS_TOLERANCE) {
    throw new RangeError('目标弧长不在该片段的已走区间内');
  }

  const pieces: Piece[] = [];
  let start: Vec2 = segments[segments.length - 1].path.pointAt(
    segments[segments.length - 1].toProgress,
  );

  for (let index = segments.length - 1; index >= target.segmentIndex; index -= 1) {
    const segment = segments[index];
    const entry = segment.toProgress;
    const exit = index === target.segmentIndex ? target.progress : segment.fromProgress;
    const length = Math.abs(entry - exit);
    if (length > PROGRESS_TOLERANCE) {
      pieces.push({ path: segment.path, entry, exit, length });
    }
  }

  const length = pieces.reduce((sum, piece) => sum + piece.length, 0);
  const end = segments[target.segmentIndex].path.pointAt(target.progress);

  return {
    length,
    start,
    end,
    parts: pieces.map((piece) => ({ path: piece.path, fromProgress: piece.entry, toProgress: piece.exit })),
    pointAt(s: number): Vec2 {
      if (!Number.isFinite(s)) throw new RangeError(`反向距离必须是有限数，收到 ${String(s)}`);
      if (s <= 0) return start;
      if (s >= length) return end;
      let remaining = s;
      for (const piece of pieces) {
        if (remaining <= piece.length) {
          const ratio = piece.length <= PROGRESS_TOLERANCE ? 1 : remaining / piece.length;
          const progress = piece.entry + (piece.exit - piece.entry) * ratio;
          return piece.path.pointAt(progress);
        }
        remaining -= piece.length;
      }
      return end;
    },
  };
}

function assertProgress(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${label} 必须是有限数，收到 ${String(value)}`);
  if (value < 0) throw new RangeError(`${label} 不能为负，收到 ${String(value)}`);
}

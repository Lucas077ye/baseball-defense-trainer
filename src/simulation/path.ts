// 路径弧长（docs/SIMULATION.md §7）
//
// 跑者进度以弧长 s 存储：s += speed·dt，再由 s 反查位置。
// 直线模式是两点折线；连续两垒模式是共享中间垒切向的两段三次 Hermite 曲线，
// 曲线必须经过中间垒包（终点即中间垒），不能像圆角那样抄近路。
// 曲线用预采样弧长表，采样加密后总长度变化应 ≤ 0.01 m。

import {
  assertFinitePoint,
  distance,
  lerpVec,
  normalizeVector,
  scale,
  subtract,
  type Vec2,
} from '../domain/geometry';
import { clamp, requireFinite, requireNonNegative, requirePositive } from '../domain/units';

/** 路径的显式描述数据；用于判定"同一运动内容"，不依赖采样点。 */
export type PathDescriptor =
  | { readonly kind: 'line'; readonly from: Vec2; readonly to: Vec2 }
  | { readonly kind: 'polyline'; readonly points: readonly Vec2[] }
  | {
      readonly kind: 'hermite';
      readonly from: Vec2;
      readonly to: Vec2;
      readonly fromTangent: Vec2;
      readonly toTangent: Vec2;
      readonly samples: number;
    }
  | { readonly kind: 'composite'; readonly parts: readonly PathDescriptor[] }
  | {
      /** 反向使用原路线：每段保留原描述与原弧长区间（from → to 为原行走方向）。 */
      readonly kind: 'reverse';
      readonly segments: readonly {
        readonly descriptor: PathDescriptor;
        readonly from: number;
        readonly to: number;
      }[];
    };

export function samePathDescriptor(a: PathDescriptor, b: PathDescriptor): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface ArcPath {
  /** 总弧长（m）。 */
  readonly length: number;
  /** 构造参数；同一描述视为同一路线。 */
  readonly descriptor: PathDescriptor;
  /** 弧长 → 位置；s 超出 [0, length] 时取端点。 */
  pointAt(s: number): Vec2;
  /** 弧长 → 单位切向。 */
  tangentAt(s: number): Vec2;
}

interface PathSegment {
  readonly length: number;
  pointAt(s: number): Vec2;
  tangentAt(s: number): Vec2;
}

const MIN_SEGMENT_LENGTH = 1e-9;

function straightSegment(from: Vec2, to: Vec2): PathSegment {
  const length = distance(from, to);
  const direction =
    length > MIN_SEGMENT_LENGTH
      ? normalizeVector(subtract(to, from))
      : { x: 1, y: 0 };
  return {
    length,
    pointAt: (s) => lerpVec(from, to, length > MIN_SEGMENT_LENGTH ? clamp(s / length, 0, 1) : 0),
    tangentAt: () => direction,
  };
}

function segmentIndexAt(offsets: readonly number[], s: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (offsets[middle] <= s + 1e-9) low = middle;
    else high = middle - 1;
  }
  return low;
}

function composePath(segments: readonly PathSegment[], descriptor: PathDescriptor): ArcPath {
  const usable = segments.filter((segment) => segment.length > MIN_SEGMENT_LENGTH);
  if (usable.length === 0) {
    throw new RangeError('路径长度必须大于 0');
  }

  const offsets: number[] = [];
  let total = 0;
  for (const segment of usable) {
    offsets.push(total);
    total += segment.length;
  }

  return {
    length: total,
    descriptor,
    pointAt: (s) => {
      const clamped = clamp(requireFinite(s, '弧长'), 0, total);
      const index = segmentIndexAt(offsets, clamped);
      const segment = usable[index];
      return segment.pointAt(Math.min(clamped - offsets[index], segment.length));
    },
    tangentAt: (s) => {
      const clamped = clamp(requireFinite(s, '弧长'), 0, total);
      const index = segmentIndexAt(offsets, clamped);
      const segment = usable[index];
      return segment.tangentAt(Math.min(clamped - offsets[index], segment.length));
    },
  };
}

/** 两点直线路径。 */
export function linePath(from: Vec2, to: Vec2): ArcPath {
  assertFinitePoint(from, '起点');
  assertFinitePoint(to, '终点');
  return composePath([straightSegment(from, to)], { kind: 'line', from, to });
}

/** 折线路径（如“直线冲垒”经过已访问垒包）。 */
export function polylinePath(points: readonly Vec2[]): ArcPath {
  if (points.length < 2) {
    throw new RangeError(`折线至少需要 2 个点，收到 ${points.length} 个`);
  }
  points.forEach((point, index) => assertFinitePoint(point, `第 ${index + 1} 个点`));
  const segments: PathSegment[] = [];
  for (let index = 1; index < points.length; index += 1) {
    segments.push(straightSegment(points[index - 1], points[index]));
  }
  return composePath(segments, { kind: 'polyline', points: points.map((point) => ({ x: point.x, y: point.y })) });
}

/** 三次 Hermite 基函数插值。 */
export function hermitePointAt(
  from: Vec2,
  to: Vec2,
  fromTangent: Vec2,
  toTangent: Vec2,
  u: number,
): Vec2 {
  assertFinitePoint(from, '曲线起点');
  assertFinitePoint(to, '曲线终点');
  assertFinitePoint(fromTangent, '起点切向');
  assertFinitePoint(toTangent, '终点切向');
  const t = requireFinite(u, '曲线参数');
  const u2 = t * t;
  const u3 = u2 * t;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + t;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return {
    x: h00 * from.x + h10 * fromTangent.x + h01 * to.x + h11 * toTangent.x,
    y: h00 * from.y + h10 * fromTangent.y + h01 * to.y + h11 * toTangent.y,
  };
}

/**
 * 把参数曲线展开成带弧长表的路径段；段内按采样折线取点，
 * 因此 pointAt(s) 与 length 自洽（长度是折线弧长）。
 */
function sampledSegment(
  pointAtParameter: (u: number) => Vec2,
  samples: number,
): PathSegment {
  const count = Math.max(8, Math.floor(samples));
  const points: Vec2[] = [];
  for (let index = 0; index <= count; index += 1) {
    points.push(pointAtParameter(index / count));
  }

  const cumulative: number[] = [0];
  for (let index = 1; index <= count; index += 1) {
    cumulative.push(cumulative[index - 1] + distance(points[index - 1], points[index]));
  }

  const length = cumulative[count];
  if (!(length > MIN_SEGMENT_LENGTH)) {
    throw new RangeError('曲线长度为 0，请检查端点与切向');
  }

  const at = (s: number): { index: number; ratio: number } => {
    const clamped = clamp(requireFinite(s, '弧长'), 0, length);
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (cumulative[middle] <= clamped + 1e-12) low = middle;
      else high = middle - 1;
    }
    const index = Math.min(low, count - 1);
    const span = cumulative[index + 1] - cumulative[index];
    return { index, ratio: span > 0 ? clamp((clamped - cumulative[index]) / span, 0, 1) : 0 };
  };

  return {
    length,
    pointAt: (s) => {
      const { index, ratio } = at(s);
      return lerpVec(points[index], points[index + 1], ratio);
    },
    tangentAt: (s) => {
      const { index } = at(s);
      const start = points[index];
      const end = points[index + 1];
      return distance(start, end) > MIN_SEGMENT_LENGTH
        ? normalizeVector(subtract(end, start))
        : { x: 1, y: 0 };
    },
  };
}

/** 单段三次 Hermite 曲线路径。 */
export function hermitePath(
  from: Vec2,
  to: Vec2,
  fromTangent: Vec2,
  toTangent: Vec2,
  samples = 128,
): ArcPath {
  assertFinitePoint(from, '曲线起点');
  assertFinitePoint(to, '曲线终点');
  assertFinitePoint(fromTangent, '起点切向');
  assertFinitePoint(toTangent, '终点切向');
  const sampleCount = requirePositive(samples, '弧长采样数');
  return composePath(
    [
      sampledSegment(
        (u) => hermitePointAt(from, to, fromTangent, toTangent, u),
        sampleCount,
      ),
    ],
    { kind: 'hermite', from, to, fromTangent, toTangent, samples: sampleCount },
  );
}

export interface TwoBagPathOptions {
  /** 中间垒处的共享切向幅度（m），默认 0.3L。 */
  readonly bandwidth: number;
  readonly samples?: number;
}

/**
 * 连续两垒预设路线：from → through（中间垒包）→ to。
 * 中间垒处两段共享切向，幅度 bandwidth 控制弯曲；路径严格经过 through。
 */
export function twoBagPath(
  from: Vec2,
  through: Vec2,
  to: Vec2,
  options: TwoBagPathOptions,
): ArcPath {
  assertFinitePoint(from, '曲线起点');
  assertFinitePoint(through, '中间垒');
  assertFinitePoint(to, '曲线终点');
  const bandwidth = requirePositive(options.bandwidth, '曲线切向幅度');
  const samples = options.samples === undefined ? 128 : requirePositive(options.samples, '弧长采样数');
  const incoming = scale(normalizeVector(subtract(through, from)), bandwidth);
  const middle = scale(normalizeVector(subtract(to, from)), bandwidth);
  const outgoing = scale(normalizeVector(subtract(to, through)), bandwidth);

  const first = sampledSegment(
    (u) => hermitePointAt(from, through, incoming, middle, u),
    samples,
  );
  const second = sampledSegment(
    (u) => hermitePointAt(through, to, middle, outgoing, u),
    samples,
  );
  return composePath([first, second], {
    kind: 'composite',
    parts: [
      { kind: 'hermite', from, to: through, fromTangent: incoming, toTangent: middle, samples },
      { kind: 'hermite', from: through, to, fromTangent: middle, toTangent: outgoing, samples },
    ],
  });
}

/** 沿路径推进弧长：到终点截断，不越界。 */
export function advanceProgress(
  path: ArcPath,
  progress: number,
  speed: number,
  deltaSeconds: number,
): number {
  const start = requireNonNegative(progress, '路径进度');
  if (start > path.length) {
    throw new RangeError(`路径进度 ${start} 超出路径长度 ${path.length}`);
  }
  const v = requireNonNegative(speed, '速度');
  const dt = requireNonNegative(deltaSeconds, '时长');
  return Math.min(path.length, start + v * dt);
}

/**
 * 最近点投影：先均匀采样，再在最优区间内细化。
 * 路线切换时用它把实际位置接到新路径上，保证位置连续。
 */
export function nearestProgress(
  path: ArcPath,
  point: Vec2,
  samples = 256,
): { progress: number; distance: number } {
  assertFinitePoint(point, '查询点');
  const count = Math.max(16, Math.floor(requirePositive(samples, '采样数')));
  let bestProgress = 0;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index <= count; index += 1) {
    const progress = (path.length * index) / count;
    const candidate = distance(path.pointAt(progress), point);
    if (candidate < bestDistance) {
      bestDistance = candidate;
      bestProgress = progress;
    }
  }

  const step = path.length / count;
  let low = Math.max(0, bestProgress - step);
  let high = Math.min(path.length, bestProgress + step);
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const left = low + (high - low) / 3;
    const right = high - (high - low) / 3;
    if (distance(path.pointAt(left), point) <= distance(path.pointAt(right), point)) {
      high = right;
    } else {
      low = left;
    }
  }

  const progress = (low + high) / 2;
  const refined = distance(path.pointAt(progress), point);
  return refined < bestDistance
    ? { progress, distance: refined }
    : { progress: bestProgress, distance: bestDistance };
}

// 球场坐标与几何（docs/SIMULATION.md §1）
//
// 本垒 (0,0)，朝中外野为 +y，朝一垒侧为 +x，地面 z = 0，单位 m。
// 水平角 θ 从 +y 朝 +x 为正，界内方向为 [-45°, 45°]。
// 这些是世界坐标：与屏幕像素、SVG viewBox 无关，渲染层单独做变换。

import type { BaseId } from '../types';
import {
  normalizeAngle,
  requireFinite,
  requireNonNegative,
  requirePositive,
} from './units';
import { dot, type Vec2 } from './vectors';

export type { Vec2 };
export {
  add,
  directionBetween,
  distance,
  dot,
  lerpVec,
  magnitude,
  normalizeVector,
  scale,
  subtract,
  vec2,
} from './vectors';

/** 球场几何参数；L 为垒间距，R 为内野半径，F 为外场边界半径（均以本垒为圆心）。 */
export interface FieldGeometry {
  readonly baseDistance: number;
  readonly infieldRadius: number;
  readonly outfieldRadius: number;
}

export type FieldZone = 'infield' | 'outfield' | 'outside';

/** 参数基线（SIMULATION.md §9）：L = 27.432 m，R = 50 m，F = 110 m，满足 F > R > √2·L。 */
export const DEFAULT_FIELD: FieldGeometry = {
  baseDistance: 27.432,
  infieldRadius: 50,
  outfieldRadius: 110,
};

/** 水平角：从 +y 朝 +x 为正，返回 (-π, π]。 */
export function bearingOf(point: Vec2): number {
  requireFinite(point.x, '坐标 x');
  requireFinite(point.y, '坐标 y');
  return normalizeAngle(Math.atan2(point.x, point.y));
}

/** 从本垒按水平角与距离取点。 */
export function pointOnBearing(distanceMeters: number, bearingRad: number): Vec2 {
  const d = requireNonNegative(distanceMeters, '距离');
  const angle = normalizeAngle(bearingRad);
  return { x: d * Math.sin(angle), y: d * Math.cos(angle) };
}

export function distanceFromHome(point: Vec2): number {
  requireFinite(point.x, '坐标 x');
  requireFinite(point.y, '坐标 y');
  return Math.hypot(point.x, point.y);
}

/** 方向是否在界内扇区 [-45°, 45°]。 */
export function isFairBearing(bearingRad: number): boolean {
  return Math.abs(normalizeAngle(bearingRad)) <= Math.PI / 4 + 1e-12;
}

/** 地面区域：界内且 r ≤ R 为内野；界内且 R < r ≤ F 为外野；其余为界外。 */
export function zoneAt(point: Vec2, geometry: FieldGeometry = DEFAULT_FIELD): FieldZone {
  const radius = distanceFromHome(point);
  if (radius > geometry.outfieldRadius) return 'outside';
  if (!isFairBearing(bearingOf(point))) return 'outside';
  return radius <= geometry.infieldRadius ? 'infield' : 'outfield';
}

export function assertFieldGeometry(geometry: FieldGeometry): FieldGeometry {
  const baseDistance = requirePositive(geometry.baseDistance, '垒间距 L');
  const infieldRadius = requirePositive(geometry.infieldRadius, '内野半径 R');
  const outfieldRadius = requirePositive(geometry.outfieldRadius, '外场边界 F');
  if (!(outfieldRadius > infieldRadius)) {
    throw new RangeError(
      `需要 F > R，收到 F=${outfieldRadius}、R=${infieldRadius}`,
    );
  }
  const minimumInfield = Math.SQRT2 * baseDistance;
  if (!(infieldRadius > minimumInfield)) {
    throw new RangeError(
      `需要 R > √2·L，收到 R=${infieldRadius}、√2·L=${minimumInfield}`,
    );
  }
  return { baseDistance, infieldRadius, outfieldRadius };
}

/** 四个垒包的世界坐标；二垒在 (0, √2·L)。 */
export function baseCoordinates(
  geometry: FieldGeometry = DEFAULT_FIELD,
): Record<BaseId, Vec2> {
  const baseDistance = requirePositive(geometry.baseDistance, '垒间距 L');
  const half = baseDistance / Math.SQRT2;
  return {
    home: { x: 0, y: 0 },
    first: { x: half, y: half },
    second: { x: 0, y: Math.SQRT2 * baseDistance },
    third: { x: -half, y: half },
  };
}

/**
 * 射线 origin + s·direction 与以本垒为圆心、radius 为半径的圆的交点弧长 s > 0，升序。
 * 用于地面滚动跨内野/外野区域时分段。
 */
export function rayCircleRoots(
  origin: Vec2,
  direction: Vec2,
  radius: number,
): number[] {
  assertFinitePoint(origin, '射线起点');
  assertFinitePoint(direction, '射线方向');
  const r = requirePositive(radius, '半径');
  const od = dot(origin, direction);
  const c = dot(origin, origin) - r * r;
  const discriminant = od * od - c;
  if (discriminant < 0) return [];
  const root = Math.sqrt(discriminant);
  const candidates = [-od - root, -od + root].filter((s) => s > 1e-9);
  candidates.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const s of candidates) {
    if (unique.length === 0 || Math.abs(s - unique[unique.length - 1]) > 1e-9) {
      unique.push(s);
    }
  }
  return unique;
}

/**
 * 射线与两条界线（y = x、y = −x）在身前（y ≥ 0）的交点弧长 s > 0，升序。
 * 界内外地面参数不同，跨线时要分段。
 */
export function rayFoulLineRoots(origin: Vec2, direction: Vec2): number[] {
  assertFinitePoint(origin, '射线起点');
  assertFinitePoint(direction, '射线方向');
  const roots: number[] = [];

  // 线 y = x：origin.y + s·dir.y = origin.x + s·dir.x
  const denomA = direction.y - direction.x;
  if (Math.abs(denomA) > 1e-12) {
    const s = (origin.x - origin.y) / denomA;
    if (s > 1e-9) roots.push(s);
  }

  // 线 y = −x：origin.y + s·dir.y = −(origin.x + s·dir.x)
  const denomB = direction.x + direction.y;
  if (Math.abs(denomB) > 1e-12) {
    const s = -(origin.x + origin.y) / denomB;
    if (s > 1e-9) roots.push(s);
  }

  return roots
    .filter((s) => origin.y + direction.y * s >= -1e-9)
    .sort((a, b) => a - b);
}

/** 校验用：点是否有限。 */
export function assertFinitePoint(point: Vec2, label: string): Vec2 {
  requireFinite(point.x, `${label}.x`);
  requireFinite(point.y, `${label}.y`);
  return point;
}

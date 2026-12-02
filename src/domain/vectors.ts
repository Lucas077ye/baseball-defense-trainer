// 二维/三维向量（docs/SIMULATION.md §1）
//
// 纯数据与纯函数，不含球场语义：球场坐标（本垒、垒包、区域）在 geometry.ts。
// 二维向量按 (x, y) 存储，三维向量按 (x, y, z) 存储；所有构造器拒绝非有限数。

import { requireFinite } from './units';

export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// ------------------------------------------------------------------ 二维

export function vec2(x: number, y: number): Vec2 {
  return { x: requireFinite(x, 'x'), y: requireFinite(y, 'y') };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function subtract(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Vec2, factor: number): Vec2 {
  return { x: a.x * factor, y: a.y * factor };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function magnitude(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** 单位方向；起点终点重合时抛错，避免把零向量当成方向继续算。 */
export function directionBetween(from: Vec2, to: Vec2): Vec2 {
  requireFinite(from.x, 'from.x');
  requireFinite(from.y, 'from.y');
  requireFinite(to.x, 'to.x');
  requireFinite(to.y, 'to.y');
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) {
    throw new RangeError('两点重合，无法确定方向');
  }
  return { x: dx / length, y: dy / length };
}

export function normalizeVector(a: Vec2): Vec2 {
  requireFinite(a.x, 'x');
  requireFinite(a.y, 'y');
  const length = magnitude(a);
  if (!(length > 0)) {
    throw new RangeError('零向量无法归一化');
  }
  return { x: a.x / length, y: a.y / length };
}

// ------------------------------------------------------------------ 三维

export function vec3(x: number, y: number, z: number): Vec3 {
  return {
    x: requireFinite(x, 'x'),
    y: requireFinite(y, 'y'),
    z: requireFinite(z, 'z'),
  };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subtract3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(a: Vec3, factor: number): Vec3 {
  return { x: a.x * factor, y: a.y * factor, z: a.z * factor };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function magnitude3(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function distance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

export function normalizeVector3(a: Vec3): Vec3 {
  requireFinite(a.x, 'x');
  requireFinite(a.y, 'y');
  requireFinite(a.z, 'z');
  const length = magnitude3(a);
  if (!(length > 0)) {
    throw new RangeError('零向量无法归一化');
  }
  return { x: a.x / length, y: a.y / length, z: a.z / length };
}

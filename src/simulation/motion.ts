// 地面减速直线运动（docs/SIMULATION.md §3，M1 优先实现）
//
// 模型：触地（或进入新地面区域）后沿固定方向直线滑行，匀减速 a > 0。
//   ts = u0 / a；s(τ) = u0·τ − ½aτ²；speed(τ) = max(0, u0 − aτ)；最大滑行距离 u0²/(2a)。
// 速度不会变负，位移到停止距离为止。
//
// 跨内野/外野区域时按交点分段：每段以相同的位置与速度开始下一段，
// 只在首次触地应用一次速度保留系数 q（见 groundInitialSpeed），分段不得重复乘 q。

import {
  add,
  assertFieldGeometry,
  assertFinitePoint,
  normalizeVector,
  rayCircleRoots,
  rayFoulLineRoots,
  scale,
  vec2,
  zoneAt,
  type FieldGeometry,
  type Vec2,
} from '../domain/geometry';
import { requireFinite, requireInRange, requireNonNegative, requirePositive } from '../domain/units';

/** 一段匀减速阶段；t0/s0/u0 为该段起点，s1/u1 为该段终点。 */
export interface RollPiece {
  readonly t0: number;
  readonly s0: number;
  readonly u0: number;
  readonly a: number;
  readonly duration: number;
  readonly s1: number;
  readonly u1: number;
}

/** 一次地面滚动的完整解析结果（分段线性匀减速）。 */
export interface GroundRoll {
  readonly start: Vec2;
  readonly direction: Vec2;
  /** 地面初速 u0 = q·u，q 已在调用前应用一次。 */
  readonly initialSpeed: number;
  readonly pieces: readonly RollPiece[];
  /** 总滑行距离（m）。 */
  readonly distance: number;
  /** 从开始到停止的总时长（s）。 */
  readonly duration: number;
  /** 停止位置。 */
  readonly rest: Vec2;
}

export interface GroundRollOptions {
  readonly start: Vec2;
  readonly direction: Vec2;
  /** 地面初速 u0（已乘 q）。 */
  readonly initialSpeed: number;
  /** 分段距离断点（m），升序；与 decels 配合，长度须为 breaks.length + 1。 */
  readonly breaks?: readonly number[];
  readonly decels: readonly number[];
}

export interface FieldGroundRollOptions {
  readonly start: Vec2;
  readonly direction: Vec2;
  /** 地面初速 u0（已乘 q）。 */
  readonly initialSpeed: number;
  readonly geometry: FieldGeometry;
  readonly infieldDecel: number;
  readonly outfieldDecel: number;
}

/** 只在这里乘 q：首次触地，之后跨区不再重复。 */
export function groundInitialSpeed(horizontalSpeed: number, retention: number): number {
  const u = requireNonNegative(horizontalSpeed, '触地水平速度');
  const q = requireInRange(retention, 0, 1, '地面速度保留系数 q');
  return u * q;
}

export function stopDuration(initialSpeed: number, decel: number): number {
  const u0 = requireNonNegative(initialSpeed, '地面初速 u0');
  const a = requirePositive(decel, '地面减速度');
  return u0 / a;
}

export function stopDistance(initialSpeed: number, decel: number): number {
  const u0 = requireNonNegative(initialSpeed, '地面初速 u0');
  const a = requirePositive(decel, '地面减速度');
  return (u0 * u0) / (2 * a);
}

/** s(τ)，到停止时刻后截断，不倒退。 */
export function travelDistanceAt(initialSpeed: number, decel: number, time: number): number {
  const u0 = requireNonNegative(initialSpeed, '地面初速 u0');
  const a = requirePositive(decel, '地面减速度');
  const t = requireNonNegative(time, '时间 τ');
  const ts = u0 / a;
  const clamped = Math.min(t, ts);
  return Math.min(stopDistance(u0, a), u0 * clamped - 0.5 * a * clamped * clamped);
}

export function speedAt(initialSpeed: number, decel: number, time: number): number {
  const u0 = requireNonNegative(initialSpeed, '地面初速 u0');
  const a = requirePositive(decel, '地面减速度');
  const t = requireNonNegative(time, '时间 τ');
  return Math.max(0, u0 - a * t);
}

/**
 * 滑行到 distance 所需时间；distance ≥ 最大滑行距离时返回停止时间。
 * 用 2d / (u0 + √(u0² − 2ad)) 形式，避免短距离时的浮点抵消。
 */
export function durationToTravel(
  initialSpeed: number,
  decel: number,
  travelDistance: number,
): number {
  const u0 = requireNonNegative(initialSpeed, '地面初速 u0');
  const a = requirePositive(decel, '地面减速度');
  const d = requireNonNegative(travelDistance, '距离');
  if (u0 === 0) return 0;
  const maxDistance = (u0 * u0) / (2 * a);
  if (d >= maxDistance) return u0 / a;
  const root = Math.sqrt(Math.max(0, u0 * u0 - 2 * a * d));
  return (2 * d) / (u0 + root);
}

/** 已知已滑行距离，反查时间；超过总距离返回总时长。 */
/**
 * 严格截断地面滚动：同时更新 distance、duration、pieces 与 rest。
 * 边界前的解析轨迹保持不变；截断处速度降为 0（碰撞/停止，而非继续减速外推）。
 */
export function truncateGroundRoll(roll: GroundRoll, limit: number): GroundRoll {
  const travel = Math.min(roll.distance, Math.max(0, limit));
  if (travel >= roll.distance - 1e-12) return roll;
  if (travel <= 1e-12) {
    return { ...roll, pieces: [], distance: 0, duration: 0, rest: roll.start };
  }
  const pieces: RollPiece[] = [];
  let remaining = travel;
  for (const piece of roll.pieces) {
    const span = piece.s1 - piece.s0;
    if (remaining > span + 1e-12) {
      pieces.push(piece);
      remaining -= span;
      continue;
    }
    const local = Math.max(0, remaining);
    const duration = durationToTravel(piece.u0, piece.a, local);
    pieces.push({
      ...piece,
      duration,
      s1: piece.s0 + local,
      u1: 0,
    });
    return {
      ...roll,
      pieces,
      distance: travel,
      duration: piece.t0 + duration,
      rest: add(roll.start, scale(roll.direction, travel)),
    };
  }
  return { ...roll, pieces, distance: travel, duration: roll.duration, rest: add(roll.start, scale(roll.direction, travel)) };
}
export function timeAtGroundDistance(roll: GroundRoll, travel: number): number {
  const target = requireNonNegative(travel, '距离');
  let accumulated = 0;
  for (const piece of roll.pieces) {
    const span = piece.s1 - piece.s0;
    if (target <= accumulated + span + 1e-12) {
      const local = Math.max(0, target - accumulated);
      return piece.t0 + durationToTravel(piece.u0, piece.a, local);
    }
    accumulated += span;
  }
  return roll.duration;
}

export function buildGroundRoll(options: GroundRollOptions): GroundRoll {
  const start = assertFinitePoint(options.start, '滚动起点');
  const direction = normalizeVector(options.direction);
  const initialSpeed = requireNonNegative(options.initialSpeed, '地面初速 u0');
  const breaks = normalizeBreaks(options.breaks ?? []);
  const decels = options.decels.map((decel, index) =>
    requirePositive(decel, `第 ${index + 1} 段地面减速度`),
  );

  if (decels.length !== breaks.length + 1) {
    throw new RangeError(
      `减速段数应为断点数 + 1，收到 ${decels.length} 段、${breaks.length} 个断点`,
    );
  }

  const pieces: RollPiece[] = [];
  let s = 0;
  let u = initialSpeed;
  let t = 0;

  for (let index = 0; index < decels.length && u > 0; index += 1) {
    const a = decels[index];
    const limit = index < breaks.length ? breaks[index] : Number.POSITIVE_INFINITY;
    const available = limit - s;
    if (!(available > 0)) continue;

    const pieceStopDistance = (u * u) / (2 * a);
    if (pieceStopDistance <= available) {
      const duration = u / a;
      pieces.push({ t0: t, s0: s, u0: u, a, duration, s1: s + pieceStopDistance, u1: 0 });
      t += duration;
      s += pieceStopDistance;
      u = 0;
    } else {
      const nextSpeed = Math.sqrt(Math.max(0, u * u - 2 * a * available));
      const duration = (u - nextSpeed) / a;
      pieces.push({ t0: t, s0: s, u0: u, a, duration, s1: s + available, u1: nextSpeed });
      t += duration;
      s += available;
      u = nextSpeed;
    }
  }

  return {
    start,
    direction,
    initialSpeed,
    pieces,
    distance: s,
    duration: t,
    rest: add(start, scale(direction, s)),
  };
}

export interface GroundRollSample {
  readonly distance: number;
  readonly speed: number;
  readonly finished: boolean;
}

export function sampleGroundRoll(roll: GroundRoll, time: number): GroundRollSample {
  const t = requireFinite(time, '模拟时刻');
  if (roll.duration <= 0) {
    return { distance: 0, speed: 0, finished: true };
  }
  if (t <= 0) {
    const finished = roll.pieces.length === 0;
    return { distance: 0, speed: finished ? 0 : roll.initialSpeed, finished };
  }

  // 截断后的球段（如外野边界）在总时长处即停止，不能继续按原 piece 外推。
  if (t >= roll.duration) {
    return { distance: roll.distance, speed: 0, finished: true };
  }

  for (const piece of roll.pieces) {
    const end = piece.t0 + piece.duration;
    if (t < end) {
      const elapsed = Math.max(0, t - piece.t0);
      const raw = piece.u0 * elapsed - 0.5 * piece.a * elapsed * elapsed;
      return {
        distance: Math.min(piece.s1, Math.max(piece.s0, raw + piece.s0)),
        speed: Math.max(0, piece.u0 - piece.a * elapsed),
        finished: false,
      };
    }
  }

  return { distance: roll.distance, speed: 0, finished: true };
}

export function pointOnGroundRoll(roll: GroundRoll, time: number): Vec2 {
  const sample = sampleGroundRoll(roll, time);
  return add(roll.start, scale(roll.direction, sample.distance));
}

/**
 * 球场上的地面滚动：内野扇区用 infieldDecel，界外与外野用 outfieldDecel，
 * 在 r = R 圆与本垒界线处按解析交点分段。
 */
export function buildFieldGroundRoll(options: FieldGroundRollOptions): GroundRoll {
  const geometry = assertFieldGeometry(options.geometry);
  const direction = normalizeVector(options.direction);
  const infieldDecel = requirePositive(options.infieldDecel, '内野地面减速度');
  const outfieldDecel = requirePositive(options.outfieldDecel, '外野地面减速度');

  const breaks = fieldBreakpoints(options.start, direction, geometry);
  const decels: number[] = [];
  for (let index = 0; index <= breaks.length; index += 1) {
    const from = index === 0 ? 0 : breaks[index - 1];
    const to = index < breaks.length ? breaks[index] : from + 1;
    const midpoint = pointOnBearingAt(options.start, direction, (from + to) / 2);
    decels.push(zoneAt(midpoint, geometry) === 'infield' ? infieldDecel : outfieldDecel);
  }

  return buildGroundRoll({
    start: options.start,
    direction,
    initialSpeed: options.initialSpeed,
    breaks,
    decels,
  });
}

function pointOnBearingAt(origin: Vec2, direction: Vec2, travel: number): Vec2 {
  return add(origin, scale(direction, travel));
}

/** 收集射线在本场内改变地面类型的距离断点（升序、去重）。 */
function fieldBreakpoints(origin: Vec2, direction: Vec2, geometry: FieldGeometry): number[] {
  const candidates = [
    ...rayCircleRoots(origin, direction, geometry.infieldRadius),
    ...rayFoulLineRoots(origin, direction),
  ].filter((s) => s > 1e-6);

  candidates.sort((a, b) => a - b);

  const breaks: number[] = [];
  for (const candidate of candidates) {
    if (breaks.length === 0 || candidate - breaks[breaks.length - 1] > 1e-6) {
      breaks.push(candidate);
    }
  }
  return breaks;
}

function normalizeBreaks(breaks: readonly number[]): number[] {
  const cleaned = breaks
    .map((value, index) => requireFinite(value, `第 ${index + 1} 个地面断点`))
    .filter((value) => value > 1e-9)
    .sort((a, b) => a - b);

  const result: number[] = [];
  for (const value of cleaned) {
    if (result.length === 0 || value - result[result.length - 1] > 1e-9) {
      result.push(value);
    }
  }
  return result;
}

/** 供预览/测试使用：按 (距离, 方向) 直接取点。 */
export function pointAtRange(origin: Vec2, direction: Vec2, travel: number): Vec2 {
  assertFinitePoint(origin, '起点');
  assertFinitePoint(direction, '方向');
  const distanceTraveled = requireNonNegative(travel, '距离');
  return vec2(origin.x + direction.x * distanceTraveled, origin.y + direction.y * distanceTraveled);
}
/** 一次地面运动的完整读数（位置、速度、距离、停止时刻与停止位置）。 */
export interface GroundMotionState {
  readonly position: Vec2;
  readonly speed: number;
  readonly traveled: number;
  /** 相对运动开始时刻的停止时间（s）。 */
  readonly stopTime: number;
  readonly stopPosition: Vec2;
  readonly stopped: boolean;
}

/** 单段均匀地面的便捷入口：给定起点、方向、初速度、减速度与经过时间。 */
export function groundMotionAt(options: {
  readonly start: Vec2;
  readonly direction: Vec2;
  readonly initialSpeed: number;
  readonly decel: number;
  readonly time: number;
}): GroundMotionState {
  const roll = buildGroundRoll({
    start: options.start,
    direction: options.direction,
    initialSpeed: options.initialSpeed,
    decels: [options.decel],
  });
  return describeGroundRoll(roll, options.time);
}

/** 从已建好的滚动结果取某一时刻的读数；时间相对滚动开始时刻。 */
export function describeGroundRoll(roll: GroundRoll, time: number): GroundMotionState {
  const t = requireNonNegative(time, '模拟时刻');
  const sample = sampleGroundRoll(roll, t);
  return {
    position: pointOnGroundRoll(roll, t),
    speed: sample.speed,
    traveled: sample.distance,
    stopTime: roll.duration,
    stopPosition: roll.rest,
    stopped: t >= roll.duration,
  };
}
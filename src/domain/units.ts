// 单位与数值校验（docs/SIMULATION.md §1）
//
// 内部一律使用 SI：长度 m、时间 s、速度 m/s、角度 rad。
// km/h 只出现在界面边界，换算统一走本文件的函数，避免各处各写一遍。

/** 1 m/s = 3.6 km/h */
export const KMH_PER_MPS = 3.6;
/** 1 km/h = 1/3.6 m/s */
export const MPS_PER_KMH = 1 / KMH_PER_MPS;
/** 1° = π/180 rad */
export const RAD_PER_DEG = Math.PI / 180;
/** 1 rad = 180/π ° */
export const DEG_PER_RAD = 180 / Math.PI;

export function kmhToMps(value: number): number {
  return requireFinite(value, '速度（km/h）') * MPS_PER_KMH;
}

export function mpsToKmh(value: number): number {
  return requireFinite(value, '速度（m/s）') * KMH_PER_MPS;
}

export function degToRad(value: number): number {
  return requireFinite(value, '角度（度）') * RAD_PER_DEG;
}

export function radToDeg(value: number): number {
  return requireFinite(value, '角度（rad）') * DEG_PER_RAD;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 所有对外入口都必须先过这一层：非有限数抛 RangeError，不把 NaN 带进模拟。 */
export function requireFinite(value: number, label: string): number {
  if (!isFiniteNumber(value)) {
    throw new RangeError(`${label} 必须是有限数，收到 ${String(value)}`);
  }
  return value;
}

export function requireInRange(
  value: number,
  min: number,
  max: number,
  label: string,
): number {
  requireFinite(value, label);
  if (value < min || value > max) {
    throw new RangeError(`${label} 必须在 ${min}–${max} 之间，收到 ${value}`);
  }
  return value;
}

export function requirePositive(value: number, label: string): number {
  requireFinite(value, label);
  if (!(value > 0)) {
    throw new RangeError(`${label} 必须大于 0，收到 ${value}`);
  }
  return value;
}

export function requireNonNegative(value: number, label: string): number {
  requireFinite(value, label);
  if (value < 0) {
    throw new RangeError(`${label} 不能为负，收到 ${value}`);
  }
  return value;
}

/** 归一化到 (-π, π]，与 SIMULATION.md 的水平角定义一致：从 +y 朝 +x 为正。 */
export function normalizeAngle(rad: number): number {
  requireFinite(rad, '角度');
  const twoPi = Math.PI * 2;
  let angle = rad % twoPi;
  if (angle <= -Math.PI) angle += twoPi;
  if (angle > Math.PI) angle -= twoPi;
  return angle;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

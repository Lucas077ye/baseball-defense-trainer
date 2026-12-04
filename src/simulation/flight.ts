// 空中飞行与首次触地（docs/SIMULATION.md §2）
//
// 首版二次阻力模型：a = −k|v|v + (0, 0, −g)，k = 0 退化为标准抛体。
// 用 RK4 积分；首次 z = 0 向下穿越时按本步内的二次插值定位触地时刻，
// z 截为 0，并保留已触地标记（不模拟弹跳）。

import { requireFinite, requireNonNegative, requirePositive } from '../domain/units';
import type { Vec3 } from '../domain/vectors';

export type { Vec3 };

export interface FlightSample {
  readonly time: number;
  readonly position: Vec3;
  readonly velocity: Vec3;
}

export interface FlightLanding {
  readonly time: number;
  readonly position: Vec3;
  readonly velocity: Vec3;
}

export interface FlightResult {
  readonly samples: readonly FlightSample[];
  readonly landing: FlightLanding | null;
  /** 模拟到触地或 maxTime 为止的时长（s）。 */
  readonly duration: number;
}

export interface FlightOptions {
  readonly position: Vec3;
  readonly velocity: Vec3;
  /** 阻力系数 k（1/m），默认 0.006。 */
  readonly dragK?: number;
  /** 重力加速度 g（m/s²），默认 9.81。 */
  readonly gravity?: number;
  /** 保护上限，默认 30 s。 */
  readonly maxTime?: number;
  /** 积分步长，默认 1/240 s。 */
  readonly step?: number;
}

export const GRAVITY = 9.81;
export const DEFAULT_DRAG_K = 0.006;
export const DEFAULT_FLIGHT_STEP = 1 / 240;
export const DEFAULT_MAX_FLIGHT_TIME = 30;

/** 出球速度（m/s）、仰角 α、水平角 θ → 初速度分量。θ 从 +y 朝 +x 为正。 */
export function buildLaunchVelocity(
  speed: number,
  launchAngleRad: number,
  horizontalAngleRad: number,
): Vec3 {
  const v = requireNonNegative(speed, '出球速度');
  const alpha = requireFinite(launchAngleRad, '仰角');
  const theta = requireFinite(horizontalAngleRad, '水平角');
  const horizontal = v * Math.cos(alpha);
  return {
    x: horizontal * Math.sin(theta),
    y: horizontal * Math.cos(theta),
    z: v * Math.sin(alpha),
  };
}

export function horizontalSpeed(velocity: Vec3): number {
  return Math.hypot(velocity.x, velocity.y);
}

function acceleration(velocity: Vec3, dragK: number, gravity: number): Vec3 {
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  return {
    x: -dragK * speed * velocity.x,
    y: -dragK * speed * velocity.y,
    z: -dragK * speed * velocity.z - gravity,
  };
}

interface State {
  readonly position: Vec3;
  readonly velocity: Vec3;
}

function rk4Step(state: State, h: number, dragK: number, gravity: number): State {
  const { position, velocity } = state;

  const a1 = acceleration(velocity, dragK, gravity);
  const v1: Vec3 = { x: velocity.x, y: velocity.y, z: velocity.z };

  const v2: Vec3 = {
    x: velocity.x + (a1.x * h) / 2,
    y: velocity.y + (a1.y * h) / 2,
    z: velocity.z + (a1.z * h) / 2,
  };
  const a2 = acceleration(v2, dragK, gravity);

  const v3: Vec3 = {
    x: velocity.x + (a2.x * h) / 2,
    y: velocity.y + (a2.y * h) / 2,
    z: velocity.z + (a2.z * h) / 2,
  };
  const a3 = acceleration(v3, dragK, gravity);

  const v4: Vec3 = {
    x: velocity.x + a3.x * h,
    y: velocity.y + a3.y * h,
    z: velocity.z + a3.z * h,
  };
  const a4 = acceleration(v4, dragK, gravity);

  return {
    position: {
      x: position.x + (h / 6) * (v1.x + 2 * v2.x + 2 * v3.x + v4.x),
      y: position.y + (h / 6) * (v1.y + 2 * v2.y + 2 * v3.y + v4.y),
      z: position.z + (h / 6) * (v1.z + 2 * v2.z + 2 * v3.z + v4.z),
    },
    velocity: {
      x: velocity.x + (h / 6) * (a1.x + 2 * a2.x + 2 * a3.x + a4.x),
      y: velocity.y + (h / 6) * (a1.y + 2 * a2.y + 2 * a3.y + a4.y),
      z: velocity.z + (h / 6) * (a1.z + 2 * a2.z + 2 * a3.z + a4.z),
    },
  };
}

/** 本步内 z(t) = 0 的向下穿越时刻（0 < s ≤ h），无则返回 null。 */
function landingOffset(state: State, h: number, dragK: number, gravity: number): number | null {
  // z=0 且上升：不能直接返回 null，必须求本步内的下降正根（微小起跳也要落地）。
  // 只忽略 t=0 的起跳根；z<0 或 z=0 且向下时立即触地。
  if (state.position.z < 0) return 0;
  if (state.position.z === 0 && state.velocity.z <= 0) return 0;
  const a0 = acceleration(state.velocity, dragK, gravity);
  const z0 = state.position.z;
  const vz = state.velocity.z;
  const az = a0.z;
  if (Math.abs(az) < 1e-12) {
    if (vz >= 0) return null;
    const s = -z0 / vz;
    return s >= 0 && s <= h ? s : null;
  }
  const discriminant = vz * vz - 2 * az * z0;
  if (discriminant < 0) return null;
  const root = Math.sqrt(discriminant);
  const candidates = [(-vz - root) / az, (-vz + root) / az]
    .filter((s) => Number.isFinite(s) && s > 1e-12 && s <= h)
    .sort((a, b) => a - b);
  return candidates.length > 0 ? candidates[0] : null;
}

export function simulateFlight(options: FlightOptions): FlightResult {
  const position = options.position;
  const velocity = options.velocity;
  const dragK = options.dragK === undefined ? DEFAULT_DRAG_K : requireNonNegative(options.dragK, '阻力系数 k');
  const gravity = options.gravity === undefined ? GRAVITY : requirePositive(options.gravity, '重力加速度 g');
  const maxTime = options.maxTime === undefined ? DEFAULT_MAX_FLIGHT_TIME : requirePositive(options.maxTime, '最长飞行时间');
  const step = options.step === undefined ? DEFAULT_FLIGHT_STEP : requirePositive(options.step, '飞行步长');

  const samples: FlightSample[] = [];
  let state: State = { position, velocity };
  let time = 0;

  samples.push({ time: 0, position: state.position, velocity: state.velocity });

  if (position.z <= 0 && velocity.z <= 0) {
    return {
      samples,
      landing: { time: 0, position: { ...position, z: 0 }, velocity },
      duration: 0,
    };
  }

  while (time < maxTime) {
    const h = Math.min(step, maxTime - time);
    const offset = landingOffset(state, h, dragK, gravity);
    if (offset !== null) {
      const a0 = acceleration(state.velocity, dragK, gravity);
      const landingPosition: Vec3 = {
        x: state.position.x + state.velocity.x * offset + 0.5 * a0.x * offset * offset,
        y: state.position.y + state.velocity.y * offset + 0.5 * a0.y * offset * offset,
        z: 0,
      };
      const landingVelocity: Vec3 = {
        x: state.velocity.x + a0.x * offset,
        y: state.velocity.y + a0.y * offset,
        z: state.velocity.z + a0.z * offset,
      };
      const landingTime = time + offset;
      if (offset > 0) {
        samples.push({ time: landingTime, position: landingPosition, velocity: landingVelocity });
      }
      return {
        samples,
        landing: { time: landingTime, position: landingPosition, velocity: landingVelocity },
        duration: landingTime,
      };
    }

    const next = rk4Step(state, h, dragK, gravity);
    time += h;
    samples.push({ time, position: next.position, velocity: next.velocity });
    state = next;
  }

  return { samples, landing: null, duration: time };
}

/** 按时间在采样点之间线性插值（渲染与预览用）；超出范围取端点。 */
export function flightStateAt(result: FlightResult, time: number): FlightSample {
  const t = requireFinite(time, '模拟时刻');
  const samples = result.samples;
  if (samples.length === 0) {
    throw new RangeError('飞行结果没有采样点');
  }
  if (t <= samples[0].time) return samples[0];
  const last = samples[samples.length - 1];
  if (t >= last.time) return last;

  let low = 0;
  let high = samples.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (samples[middle].time <= t) low = middle;
    else high = middle;
  }
  const a = samples[low];
  const b = samples[high];
  const span = b.time - a.time;
  const ratio = span > 0 ? (t - a.time) / span : 0;
  return {
    time: t,
    position: {
      x: a.position.x + (b.position.x - a.position.x) * ratio,
      y: a.position.y + (b.position.y - a.position.y) * ratio,
      z: a.position.z + (b.position.z - a.position.z) * ratio,
    },
    velocity: {
      x: a.velocity.x + (b.velocity.x - a.velocity.x) * ratio,
      y: a.velocity.y + (b.velocity.y - a.velocity.y) * ratio,
      z: a.velocity.z + (b.velocity.z - a.velocity.z) * ratio,
    },
  };
}

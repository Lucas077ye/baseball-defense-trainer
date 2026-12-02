// 空中—地面连续运动（docs/SIMULATION.md §2、§3）
//
// 出球速度/仰角/水平角/接触高度 → 二次阻力 RK4 飞行 → 首次触地 →
// 水平速度乘一次保留系数 q → 接入地面减速直线运动。
// 触地只做速度折减与高度归零，位置连续（不跳变）。
//
// 边界：界内扇区 ±45° 与半径 F。边界上的点算界内；从本垒沿界线出发不会被判成立即出界。

import {
  DEFAULT_FIELD,
  assertFinitePoint,
  rayCircleRoots,
  rayFoulLineRoots,
  type FieldGeometry,
  type Vec2,
} from '../domain/geometry';
import { requireNonNegative, requirePositive } from '../domain/units';
import { throwFlightAt, throwSpeedAt, type ThrowPlan } from './throw';
import {
  buildLaunchVelocity,
  flightStateAt,
  horizontalSpeed,
  simulateFlight,
  type FlightResult,
} from './flight';
import {
  buildFieldGroundRoll,
  buildGroundRoll,
  truncateGroundRoll,
  groundInitialSpeed,
  pointOnGroundRoll,
  sampleGroundRoll,
  timeAtGroundDistance,
  type GroundRoll,
} from './motion';

export interface BallBody {
  readonly id: string;
  readonly commandId: string;
  /** 出球（或开始滚动）的绝对模拟时刻。 */
  readonly startTime: number;
  /** 空中段；null 表示从地面开始。 */
  readonly flight: FlightResult | null;
  readonly roll: GroundRoll;
  /** 传球计划；非空时位置由 throwFlightAt 给出，忽略 flight/roll。 */
  readonly throwPlan: ThrowPlan | null;
}

export type BallPhase = 'air' | 'rolling' | 'stopped';

export interface BallState {
  readonly position: Vec2;
  readonly height: number;
  readonly speed: number;
  readonly phase: BallPhase;
  readonly stopped: boolean;
}

export interface BallLaunch {
  readonly speed: number;
  readonly launchAngle: number;
  readonly horizontalAngle: number;
  readonly contactHeight: number;
  readonly dragK: number;
  /** 默认本垒 (0,0)。 */
  readonly position?: Vec2;
}

export interface BallGround {
  readonly field: FieldGeometry;
  readonly speedRetention: number;
  readonly infieldDecel: number;
  readonly outfieldDecel: number;
}

export interface BallBoundary {
  /** 绝对模拟时刻。 */
  readonly time: number;
  readonly position: Vec2;
}

const BOUNDARY_TOLERANCE = 1e-9;

export function createGroundBall(input: {
  readonly id: string;
  readonly commandId: string;
  readonly startTime: number;
  readonly roll: GroundRoll;
}): BallBody {
  if (typeof input.id !== 'string' || input.id.length === 0) {
    throw new RangeError('球 id 必须是非空字符串');
  }
  assertGroundRoll(input.roll);
  return {
    id: input.id,
    commandId: requireCommandId(input.commandId),
    startTime: requireNonNegative(input.startTime, '球开始时刻'),
    flight: null,
    roll: input.roll,
    throwPlan: null,
  };
}

/** 传球球体：位置完全由传球计划决定（A1 查询规则）。 */
export function createThrowBall(input: {
  readonly id: string;
  readonly commandId: string;
  readonly plan: ThrowPlan;
}): BallBody {
  if (typeof input.id !== 'string' || input.id.length === 0) {
    throw new RangeError('球 id 必须是非空字符串');
  }
  return {
    id: input.id,
    commandId: requireCommandId(input.commandId),
    startTime: input.plan.startTime,
    flight: null,
    roll: buildGroundRoll({
      start: input.plan.receivePoint,
      direction: { x: 0, y: 1 },
      initialSpeed: 0,
      decels: [1],
    }),
    throwPlan: input.plan,
  };
}

/**
 * 从出球参数生成空中 + 地面连续运动。
 * 触地水平速度只在这里乘一次 q；之后的地面分段不再重复折减。
 */
export function createFlyingBall(input: {
  readonly id: string;
  readonly commandId: string;
  readonly startTime: number;
  readonly launch: BallLaunch;
  readonly ground: BallGround;
}): BallBody {
  const { launch, ground } = input;
  const origin = launch.position ?? { x: 0, y: 0 };
  assertFinitePoint(origin, '出球点');
  const velocity = buildLaunchVelocity(launch.speed, launch.launchAngle, launch.horizontalAngle);
  const flight = simulateFlight({
    position: { x: origin.x, y: origin.y, z: requirePositive(launch.contactHeight, '接触高度') },
    velocity,
    dragK: launch.dragK,
  });

  if (!flight.landing) {
    throw new RangeError('出球在保护时间内没有落地');
  }
  const landing = flight.landing;
  const landingSpeed = horizontalSpeed(landing.velocity);
  const u0 = groundInitialSpeed(landingSpeed, ground.speedRetention);
  const direction =
    landingSpeed > 1e-9
      ? { x: landing.velocity.x / landingSpeed, y: landing.velocity.y / landingSpeed }
      : { x: 0, y: 1 };

  const roll = buildFieldGroundRoll({
    start: { x: landing.position.x, y: landing.position.y },
    direction,
    initialSpeed: u0,
    geometry: ground.field,
    infieldDecel: ground.infieldDecel,
    outfieldDecel: ground.outfieldDecel,
  });

  return {
    id: input.id,
    commandId: requireCommandId(input.commandId),
    startTime: requireNonNegative(input.startTime, '出球时刻'),
    flight,
    roll,
    throwPlan: null,
  };
}

export function ballTouchdownTime(ball: BallBody): number {
  // 传球没有触地概念：返回 +∞，避免与传球完成事件重复。
  if (ball.throwPlan) return Number.POSITIVE_INFINITY;
  return ball.startTime + (ball.flight ? ball.flight.duration : 0);
}

export function ballStopTime(ball: BallBody): number {
  if (ball.throwPlan) return ball.throwPlan.arriveTime;
  return ballTouchdownTime(ball) + ball.roll.duration;
}

export function ballStateAt(ball: BallBody, time: number): BallState {
  const t = requireNonNegative(time, '模拟时刻');
  if (ball.throwPlan) {
    const flight = throwFlightAt(ball.throwPlan, t);
    const arrived = flight.phase === 'arrived';
    return {
      position: flight.position,
      height: 1.8,
      speed: flight.phase === 'flight' ? throwSpeedAt(ball.throwPlan, t) : 0,
      phase: arrived ? 'stopped' : 'air',
      stopped: arrived,
    };
  }
  const elapsed = Math.max(0, t - ball.startTime);
  const flightDuration = ball.flight ? ball.flight.duration : 0;

  if (ball.flight && elapsed < flightDuration - 1e-12) {
    const sample = flightStateAt(ball.flight, elapsed);
    return {
      position: { x: sample.position.x, y: sample.position.y },
      height: sample.position.z,
      speed: horizontalSpeed(sample.velocity),
      phase: 'air',
      stopped: false,
    };
  }

  const groundElapsed = Math.max(0, elapsed - flightDuration);
  const ground = sampleGroundRoll(ball.roll, groundElapsed);
  return {
    position: pointOnGroundRoll(ball.roll, groundElapsed),
    height: 0,
    speed: ground.speed,
    phase: ground.finished ? 'stopped' : 'rolling',
    stopped: ground.finished,
  };
}

export function ballPositionAt(ball: BallBody, time: number): Vec2 {
  return ballStateAt(ball, time).position;
}

/** 点是否严格在界内扇区与半径 F 之外（边界上算界内）。 */
export function isOutsideField(point: Vec2, field: FieldGeometry = DEFAULT_FIELD): boolean {
  assertFinitePoint(point, '边界查询点');
  const radius = Math.hypot(point.x, point.y);
  if (radius > field.outfieldRadius + BOUNDARY_TOLERANCE) return true;
  const bearing = Math.atan2(point.x, point.y);
  return Math.abs(bearing) > Math.PI / 4 + 1e-12;
}

/**
 * 首次出界：返回真实交点时刻与位置；不出界返回 null。
 * 空中段按采样逐段二分（误差 ≤1e-6 s），地面段用直线与边界圆的解析交点。
 */
/** 把地面滚动限制到外野圆周/foul line 内；返回新的 GroundRoll（rest/pieces/duration 一致）。 */
export function clampRollToField(roll: GroundRoll, field: FieldGeometry = DEFAULT_FIELD): GroundRoll {
  const candidates = [
    ...rayCircleRoots(roll.start, roll.direction, field.outfieldRadius),
    ...rayFoulLineRoots(roll.start, roll.direction),
  ].filter((value) => value > 1e-9);
  if (candidates.length === 0) return roll;
  const travel = Math.min(...candidates);
  if (travel >= roll.distance - 1e-9) return roll;
  return truncateGroundRoll(roll, travel);
}
export function firstBallBoundary(
  ball: BallBody,
  field: FieldGeometry = DEFAULT_FIELD,
): BallBoundary | null {
  // 首版传球不做出界判定（接应点由用户给定，见审查包）。
  if (ball.throwPlan) return null;
  if (ball.flight) {
    const samples = ball.flight.samples;
    for (let index = 0; index < samples.length; index += 1) {
      const sample = samples[index];
      const point = { x: sample.position.x, y: sample.position.y };
      if (!isOutsideField(point, field)) continue;
      if (index === 0) {
        return { time: ball.startTime, position: point };
      }
      // 在上一个采样点与本点之间二分
      let low = samples[index - 1].time;
      let high = sample.time;
      for (let iteration = 0; iteration < 60; iteration += 1) {
        const middle = (low + high) / 2;
        const probe = flightStateAt(ball.flight, middle);
        if (isOutsideField({ x: probe.position.x, y: probe.position.y }, field)) high = middle;
        else low = middle;
      }
      const hit = flightStateAt(ball.flight, high);
      return { time: ball.startTime + high, position: { x: hit.position.x, y: hit.position.y } };
    }
  }

  const touchdown = ballTouchdownTime(ball);
  const start = ball.roll.start;
  if (isOutsideField(start, field)) {
    return { time: touchdown, position: start };
  }

  // 静止球没有可发生的运动，一律不报出界（边界上的静止球只报停止）。
  const travelLimit = ball.roll.distance;
  if (!(travelLimit > 1e-9)) return null;

  // 从边界上向外出发：向前探极小一步即可判定，避免把"立即出界"漏掉。
  const probe = {
    x: start.x + ball.roll.direction.x * 1e-6,
    y: start.y + ball.roll.direction.y * 1e-6,
  };
  if (isOutsideField(probe, field)) {
    return { time: touchdown, position: start };
  }

  const candidates = [
    ...rayCircleRoots(start, ball.roll.direction, field.outfieldRadius),
    ...rayFoulLineRoots(start, ball.roll.direction),
  ].filter((value) => value > 1e-9);

  if (candidates.length === 0) return null;
  const travel = Math.min(...candidates);
  // 恰好停在边界算"到达"，只报停止；只有真正越过才报出界。
  if (travel >= travelLimit - 1e-9) return null;

  const groundTime = timeAtGroundDistance(ball.roll, travel);
  return {
    time: touchdown + groundTime,
    position: pointOnGroundRoll(ball.roll, groundTime),
  };
}

function assertGroundRoll(roll: GroundRoll): void {
  assertFinitePoint(roll.start, '滚动起点');
  assertFinitePoint(roll.direction, '滚动方向');
  requireNonNegative(roll.initialSpeed, '球初速');
  requireNonNegative(roll.distance, '滑行距离');
  requireNonNegative(roll.duration, '滑行时间');
}

function requireCommandId(commandId: string): string {
  if (typeof commandId !== 'string' || commandId.length === 0) {
    throw new RangeError('指令 id 必须是非空字符串');
  }
  return commandId;
}

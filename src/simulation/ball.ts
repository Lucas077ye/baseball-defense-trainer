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
  zoneAt,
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

export interface BallBounce {
  /** 本段弧线起点（上一次触地）相对球开始时刻的偏移 s。 */
  readonly startOffset: number;
  /** 从触地点到下一次触地的飞行弧线（z=0 起点，z=0 终点）。 */
  readonly flight: FlightResult;
}

export interface BallControl {
  /** 实际接触/控球时刻（绝对模拟时间）；此前的轨迹与触地时间保持原样。 */
  readonly atTime: number;
  readonly position: Vec2;
  readonly height: number;
  /** pickup = 拾球收稳；boundary = 反弹越界后的球路冻结（不模拟反射）。 */
  readonly kind?: 'pickup' | 'boundary';
}

export interface BallBody {
  readonly id: string;
  readonly commandId: string;
  /** 出球（或开始滚动）的绝对模拟时刻。 */
  readonly startTime: number;
  /** 空中段；null 表示从地面开始。 */
  readonly flight: FlightResult | null;
  /** 首次触地后的连续弹跳段（按时间顺序）；旧存档缺省为空。 */
  readonly bounces?: readonly BallBounce[];
  /** 最终地面滚动开始时刻相对球开始时刻的偏移；旧存档缺省为首段飞行时长。 */
  readonly rollStartOffset?: number;
  /** 被拾球者控住：之后位置/高度冻结，但不删除此前飞行与弹跳轨迹。 */
  readonly control?: BallControl;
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
  /** 缺省 0：保持旧 API 首次触地后直接滚动。 */
  readonly maxBounces?: number;
  readonly infieldBounceRestitution?: number;
  readonly outfieldBounceRestitution?: number;
  readonly infieldBounceRetention?: number;
  readonly outfieldBounceRetention?: number;
  readonly minBounceVerticalSpeed?: number;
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
  const direction =
    landingSpeed > 1e-9
      ? { x: landing.velocity.x / landingSpeed, y: landing.velocity.y / landingSpeed }
      : { x: 0, y: 1 };

  // 连续弹跳：首次触地水平速度乘一次 q；之后每次触地乘对应地面的水平保留（摩擦），
  // 竖直速度反向乘反弹系数；竖直速度过小、反弹系数为 0 或达到上限后转入减速滚动。
  // 最终滚动速度就是最后一次触地后的水平速度，不额外跳变。
  const maxBounces = Math.max(0, Math.min(8, Math.floor(ground.maxBounces ?? 0)));
  const infieldE = ground.infieldBounceRestitution ?? 0.42;
  const outfieldE = ground.outfieldBounceRestitution ?? 0.34;
  const infieldRet = ground.infieldBounceRetention ?? 0.78;
  const outfieldRet = ground.outfieldBounceRetention ?? 0.72;
  const minVertical = ground.minBounceVerticalSpeed ?? 1.6;
  const bounces: BallBounce[] = [];
  let contactOffset = flight.duration;
  let contactPosition = landing.position;
  let horizontal = groundInitialSpeed(landingSpeed, ground.speedRetention);
  let vertical = Math.abs(landing.velocity.z);
  let rollDirection = direction;
  let rollOffset = contactOffset;
  let rollSpeed = horizontal;
  let rollPosition = contactPosition;
  for (let index = 0; index < maxBounces; index += 1) {
    const zone = zoneAt({ x: contactPosition.x, y: contactPosition.y }, ground.field);
    const restitution = zone === 'infield' ? infieldE : outfieldE;
    const retention = zone === 'infield' ? infieldRet : outfieldRet;
    if (restitution <= 0 || vertical < minVertical) break;
    const arc = simulateFlight({
      // 从 z=0 向上起跳；flight 支持零高度向上初速，不会返回零时长。
      position: { x: contactPosition.x, y: contactPosition.y, z: 0 },
      velocity: { x: rollDirection.x * horizontal, y: rollDirection.y * horizontal, z: vertical * restitution },
      dragK: launch.dragK,
    });
    if (!arc.landing || arc.duration <= 0) break;
    bounces.push({ startOffset: contactOffset, flight: arc });
    contactOffset += arc.duration;
    contactPosition = arc.landing.position;
    const landingHorizontal = horizontalSpeed(arc.landing.velocity);
    if (landingHorizontal > 1e-9) {
      rollDirection = {
        x: arc.landing.velocity.x / landingHorizontal,
        y: arc.landing.velocity.y / landingHorizontal,
      };
    }
    // 这次触地的摩擦损失只应用一次；最后一次触地后直接作为滚动初速。
    horizontal = landingHorizontal * retention;
    vertical = Math.abs(arc.landing.velocity.z);
    rollOffset = contactOffset;
    rollPosition = contactPosition;
    rollSpeed = horizontal;
  }

  const roll = buildFieldGroundRoll({
    start: { x: rollPosition.x, y: rollPosition.y },
    direction: rollDirection,
    initialSpeed: rollSpeed,
    geometry: ground.field,
    infieldDecel: ground.infieldDecel,
    outfieldDecel: ground.outfieldDecel,
  });

  return {
    id: input.id,
    commandId: requireCommandId(input.commandId),
    startTime: requireNonNegative(input.startTime, '出球时刻'),
    flight,
    bounces,
    rollStartOffset: rollOffset,
    roll,
    throwPlan: null,
  };
}

export function ballTouchdownTime(ball: BallBody): number {
  // 传球没有触地概念：返回 +∞，避免与传球完成事件重复。
  if (ball.throwPlan) return Number.POSITIVE_INFINITY;
  return ball.startTime + (ball.flight ? ball.flight.duration : 0);
}

/** 最终地面滚动开始时刻（首次触地 + 全部弹跳段）；旧存档回退到首次触地。 */
export function ballRollStartTime(ball: BallBody): number {
  if (ball.throwPlan) return Number.POSITIVE_INFINITY;
  const fallback = ball.startTime + (ball.flight ? ball.flight.duration : 0);
  if (ball.rollStartOffset === undefined) return fallback;
  return ball.startTime + requireNonNegative(ball.rollStartOffset, '滚动开始偏移');
}

export function ballStopTime(ball: BallBody): number {
  if (ball.throwPlan) return ball.throwPlan.arriveTime;
  if (ball.control) return ball.control.atTime;
  return ballRollStartTime(ball) + ball.roll.duration;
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
  // 接触/控球后冻结在真实接触点；此前时刻仍按原飞行/弹跳/滚动轨迹。
  if (ball.control && t >= ball.control.atTime - 1e-12) {
    return {
      position: ball.control.position,
      height: ball.control.height,
      speed: 0,
      phase: 'stopped',
      stopped: true,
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

  // 弹跳段仍是空中球：高度不能当作 z=0，否则会被错误接杀/漏接。
  for (const bounce of ball.bounces ?? []) {
    const end = bounce.startOffset + bounce.flight.duration;
    if (elapsed < end - 1e-12) {
      const sample = flightStateAt(bounce.flight, Math.max(0, elapsed - bounce.startOffset));
      return {
        position: { x: sample.position.x, y: sample.position.y },
        height: sample.position.z,
        speed: horizontalSpeed(sample.velocity),
        phase: 'air',
        stopped: false,
      };
    }
  }

  const groundElapsed = Math.max(0, t - ballRollStartTime(ball));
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
  // 已被控住的球不再继续越界；接触前的越界会先产生边界暂停。
  if (ball.control) return null;
  if (ball.flight) {
    const first = flightBoundary(ball.flight, ball.startTime, field);
    if (first) return first;
  }
  for (const bounce of ball.bounces ?? []) {
    const hit = flightBoundary(bounce.flight, ball.startTime + bounce.startOffset, field);
    if (hit) return hit;
  }

  const rollStart = ballRollStartTime(ball);
  const start = ball.roll.start;
  if (isOutsideField(start, field)) {
    return { time: rollStart, position: start };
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
    return { time: rollStart, position: start };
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
    time: rollStart + groundTime,
    position: pointOnGroundRoll(ball.roll, groundTime),
  };
}

/** 单段飞行（首段或弹跳）的首次出界；绝对时间由 startAbs 提供。 */
function flightBoundary(
  flight: FlightResult,
  startAbs: number,
  field: FieldGeometry,
): BallBoundary | null {
  const samples = flight.samples;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const point = { x: sample.position.x, y: sample.position.y };
    if (!isOutsideField(point, field)) continue;
    if (index === 0) {
      return { time: startAbs, position: point };
    }
    let low = samples[index - 1].time;
    let high = sample.time;
    for (let iteration = 0; iteration < 60; iteration += 1) {
      const middle = (low + high) / 2;
      const probe = flightStateAt(flight, middle);
      if (isOutsideField({ x: probe.position.x, y: probe.position.y }, field)) high = middle;
      else low = middle;
    }
    const hit = flightStateAt(flight, high);
    return { time: startAbs + high, position: { x: hit.position.x, y: hit.position.y } };
  }
  return null;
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

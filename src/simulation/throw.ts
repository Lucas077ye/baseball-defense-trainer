import {postThrowFielders} from './postThrow';
import {planThrowDefense} from './throwDefense';
import {throwDecay,positionThrowSpeed} from '../domain/config';
// 传球运动数据与纯计算（M3-A1）
//
// 本模块只做计算，不接触推进状态、不产生事件、不改变持球归属。
// 时间字段命名约定（逐字段标注）：`startTime` / `releaseTime` / `arriveTime` 是绝对模拟时刻；
//
// 规范来源：docs/SIMULATION.md §8
//   释放时刻 = 开始时刻 + max(Tm + Th + Tt, Tr) + Tw
//   飞行时间 = (D + k max(0,D-d0)^2/2) / V；k=0 为匀速。不模拟抛物与失误。
//   `throwerMoveTime` / `receiverMoveTime` / `prepTime` / `flightDuration` 是持续时间。

import { baseCoordinates, distance, type Vec2 } from '../domain/geometry';
import {endpointOfPosition, prepareRundownRoles, rundownEnds} from './rundown';
import {
  commit,
  fielderPositionAt,
  nextCommandId,
  type AdvanceState,
} from './advance';
import { createThrowBall } from './ball';
import {
  kmhToMps,
  requireFinite,
  requireInRange,
  requireNonNegative,
  requirePositive,
} from '../domain/units';

/** 传球速度范围（界面保护范围，不是运动学结论）：10–180 km/h。 */
export const THROW_SPEED_MIN = kmhToMps(10);
export const THROW_SPEED_MAX = kmhToMps(180);

/** 工程初值（待校准），与 DEFAULT_SIM_CONFIG.throw 保持一致。 */
export interface ThrowTiming {
  /** Tt 转身时间（持续时间）。 */
  readonly turnTime: number;
  /** Tw 出手时间（持续时间）。 */
  readonly releaseTime: number;
  /** Th 接稳换手时间（持续时间，仅本次持球首传收取）。 */
  readonly receiveTime: number;
}

export const DEFAULT_THROW_TIMING: ThrowTiming = {
  turnTime: 0.3,
  releaseTime: 0.3,
  receiveTime: 0.2,
};

export interface ThrowPlanInput {
  readonly anticipateReceiver?: boolean;
  readonly receiverReadyMargin?: number;
  readonly decayStart?: number;
  readonly decayRate?: number;
  /** 出手者当前位置。 */
  readonly throwerPosition: Vec2;
  /** 接应者当前位置。 */
  readonly receiverPosition: Vec2;
  /** 固定接应点（首版由用户显式指定，引擎不自动选点）。 */
  readonly receivePoint: Vec2;
  /** 开始安排传球的绝对模拟时刻。 */
  readonly startTime: number;
  /** 出手者移动速度（m/s），用于 Tm。 */
  readonly throwerSpeed: number;
  /** 接应者移动速度（m/s），用于 Tr。 */
  readonly receiverSpeed: number;
  /** 传球速度 V（m/s）。 */
  readonly throwSpeed: number;
  /** 本次持球是否刚接球：为 true 时收取接稳换手 Th。 */
  readonly hasReceived: boolean;
  /** 出手者需要先移动到的位置（Tm）；省略表示原地出手。 */
  readonly throwerMoveTarget?: Vec2;
  /** 覆盖默认时间参数（缺省用 DEFAULT_THROW_TIMING）。 */
  readonly timing?: Partial<ThrowTiming>;
}

export interface ThrowPlan {
  readonly anticipateReceiver?: boolean;
  readonly receiverReadyMargin?: number;
  readonly decayStart?: number;
  readonly decayRate?: number;
  readonly startTime: number;
  /** Tm：出手者移动到出手位置的持续时间。 */
  readonly throwerMoveTime: number;
  /** Tr：接应者移动到接应点的持续时间。 */
  readonly receiverMoveTime: number;
  /** Th + Tt：准备阶段的持续时间（不含 Tw）。 */
  readonly prepTime: number;
  /** 释放（出手）的绝对时刻。 */
  readonly releaseTime: number;
  /** D / V：飞行持续时间。 */
  readonly flightDuration: number;
  /** 到达（接应点）的绝对时刻。 */
  readonly arriveTime: number;
  /** 持球者起始位置（移动阶段的起点）。 */
  readonly throwerStart: Vec2;
  /** 持球者移动目标；null 表示原地出手。 */
  readonly throwerMoveTarget: Vec2 | null;
  /** 出手者移动速度（m/s）。 */
  readonly throwerSpeed: number;
  /** 出手点：持球者到位后的位置。 */
  readonly releasePosition: Vec2;
  readonly receivePoint: Vec2;
  readonly throwSpeed: number;
}

export type ThrowPhase = 'moving' | 'ready' | 'flight' | 'arrived';

export interface ThrowFlightState {
  readonly position: Vec2;
  readonly phase: ThrowPhase;
  /** 相对飞行段的进度：0 表示刚释放，1 表示到达。 */
  readonly progress: number;
}

export function planThrow(input: ThrowPlanInput): ThrowPlan {
  const startTime = requireNonNegative(input.startTime, '传球开始时刻');
  const throwerSpeed = requirePositive(input.throwerSpeed, '出手者速度');
  const receiverSpeed = requirePositive(input.receiverSpeed, '接应者速度');
  const throwSpeed = requireInRange(input.throwSpeed, THROW_SPEED_MIN, THROW_SPEED_MAX, '传球速度');

  assertPoint(input.throwerPosition, '出手者位置');
  assertPoint(input.receiverPosition, '接应者位置');
  assertPoint(input.receivePoint, '接应点');

  const timing: ThrowTiming = {
    turnTime: requireInRange(input.timing?.turnTime ?? DEFAULT_THROW_TIMING.turnTime, 0, 3, '转身时间'),
    releaseTime: requireInRange(
      input.timing?.releaseTime ?? DEFAULT_THROW_TIMING.releaseTime,
      0,
      3,
      '出手时间',
    ),
    receiveTime: requireInRange(
      input.timing?.receiveTime ?? DEFAULT_THROW_TIMING.receiveTime,
      0,
      3,
      '接稳换手时间',
    ),
  };

  const releasePosition = input.throwerMoveTarget ?? input.throwerPosition;
  if (input.throwerMoveTarget) assertPoint(input.throwerMoveTarget, '出手者移动目标');

  const throwerMoveTime =
    distance(input.throwerPosition, releasePosition) / throwerSpeed;
  const receiverMoveTime =
    distance(input.receiverPosition, input.receivePoint) / receiverSpeed;
  const prepTime = (input.hasReceived ? timing.receiveTime : 0) + timing.turnTime;


  const flightDistance = distance(releasePosition, input.receivePoint);
  const decayStart = requireInRange(input.decayStart ?? 25, 0, 100, '衰减起始距离');
  const decayRate = requireInRange(input.decayRate ?? 0, 0, .1, '距离衰减强度');
  const flightDuration = (flightDistance + decayRate * Math.max(0, flightDistance - decayStart) ** 2 / 2) / throwSpeed;

  const margin=requireInRange(input.receiverReadyMargin??.15,0,1,'接应准备余量');
  if(input.anticipateReceiver!==undefined&&typeof input.anticipateReceiver!=='boolean')throw new RangeError('提前传球开关非法');
  const ready=throwerMoveTime+prepTime+timing.releaseTime;
  const releaseTime=startTime+(input.anticipateReceiver
    ?Math.max(ready,receiverMoveTime+margin-flightDuration)
    :Math.max(throwerMoveTime+prepTime,receiverMoveTime)+timing.releaseTime);
  return {
    ...(input.anticipateReceiver?{anticipateReceiver:true,receiverReadyMargin:margin}:{}),
    startTime,
    throwerMoveTime,
    receiverMoveTime,
    prepTime,
    releaseTime,
    flightDuration,
    arriveTime: releaseTime + flightDuration,
    throwerStart: input.throwerPosition,
    throwerMoveTarget: input.throwerMoveTarget ?? null,
    throwerSpeed,
    releasePosition,
    receivePoint: input.receivePoint,
    throwSpeed,
    ...(decayRate > 0 ? { decayStart, decayRate } : {}),
  };
}

/**
 * 传球飞行段的球位置查询。
 *
 * 释放前球随持球者：规范要求转身与出手期间不能移动，因此位置固定为出手点。
 * 零距离传球（出手点与接应点重合）允许：飞行时长 0，到达时刻等于释放时刻。
 */
export function throwFlightAt(plan: ThrowPlan, time: number): ThrowFlightState {
  const t = requireFinite(time, '查询时刻');
  if (t < plan.startTime - 1e-12) {
    throw new RangeError(`查询时刻 ${t} 早于传球开始时刻 ${plan.startTime}`);
  }

  const moveEnd = plan.startTime + plan.throwerMoveTime;
  if (plan.throwerMoveTime > 1e-12 && t < moveEnd - 1e-12) {
    const progress = (t - plan.startTime) / plan.throwerMoveTime;
    return {
      position: {
        x: plan.throwerStart.x + (plan.releasePosition.x - plan.throwerStart.x) * progress,
        y: plan.throwerStart.y + (plan.releasePosition.y - plan.throwerStart.y) * progress,
      },
      phase: 'moving',
      progress,
    };
  }

  if (t < plan.releaseTime - 1e-12) {
    return { position: plan.releasePosition, phase: 'ready', progress: 0 };
  }

  if (plan.flightDuration > 1e-12 && t < plan.arriveTime - 1e-12) {
    const d = distance(plan.releasePosition, plan.receivePoint);
    const progress = d > 0 ? throwDistanceAt(plan, t) / d : 1;
    return {
      position: {
        x: plan.releasePosition.x + (plan.receivePoint.x - plan.releasePosition.x) * progress,
        y: plan.releasePosition.y + (plan.receivePoint.y - plan.releasePosition.y) * progress,
      },
      phase: 'flight',
      progress,
    };
  }
  if (plan.flightDuration > 1e-12 && t < plan.arriveTime) {
    return { position: plan.receivePoint, phase: 'flight', progress: 1 };
  }
  return { position: plan.receivePoint, phase: 'arrived', progress: 1 };
}

/** Spatial decay preset v(s)=v0/(1+k max(0,s-d0)); exact integral and stable inverse. */
export function throwDistanceAt(plan: ThrowPlan, time: number): number {
  const total = distance(plan.releasePosition, plan.receivePoint);
  const u = Math.max(0, time - plan.releaseTime) * plan.throwSpeed;
  const k = plan.decayRate ?? 0, d0 = plan.decayStart ?? 25;
  if (k === 0 || u <= d0) return Math.min(total, u);
  const q = u - d0;
  return Math.min(total, d0 + 2*q/(1+Math.sqrt(1+2*k*q)));
}
export function throwSpeedAt(plan: ThrowPlan, time: number): number {
  return plan.throwSpeed/(1+(plan.decayRate ?? 0)*Math.max(0,throwDistanceAt(plan,time)-(plan.decayStart ?? 25)));
}

function assertPoint(point: Vec2, label: string): void {
  requireFinite(point.x, `${label} x`);
  requireFinite(point.y, `${label} y`);
}
export interface IssueThrowInput {
  readonly timing?: Partial<ThrowTiming>;
  readonly receiverId: string;
  /** 固定接应点（用户显式指定）。 */
  readonly receivePoint: Vec2;
  /** 传球速度（m/s）；缺省用规范默认的"其他位置"速度。 */
  readonly throwSpeed?: number;
  /** 出手者需要先移动到的位置；缺省原地出手。 */
  readonly throwerMoveTarget?: Vec2;
}

/** 传球期间某个时刻的持球归属：释放前出手者、飞行中无人、到达后接应者。 */
export function throwOwnerAt(state: AdvanceState, time: number): string | null {
  if (!state.throw) return null;
  const plan = state.throw.plan;
  if (time < plan.releaseTime) return state.throw.throwerId;
  if (time < plan.arriveTime) return null;
  return state.throw.receiverId;
}

/** 从真实持球状态安排一段传球（单段，不支持多段接力）。 */
export function issueThrowCommand(state: AdvanceState, input: IssueThrowInput): AdvanceState {
  if (state.pendingCatch) throw new RangeError('有未完成的接球决策，不能安排传球');
  if (state.throw) throw new RangeError('已有进行中的传球，暂不支持多段传球');
  if (!state.ballOwner) throw new RangeError('没有持球者，不能安排传球');

  const ball = state.ball;
  if (!ball) throw new RangeError('没有球，不能安排传球');

  const thrower = state.fielders.find((f) => f.id === state.ballOwner);
  if (!thrower) throw new RangeError(`持球者不在守备名单：${state.ballOwner}`);
  const receiver = state.fielders.find((f) => f.id === input.receiverId);
  if (!receiver) throw new RangeError(`找不到接应者：${input.receiverId}`);
  if (receiver.id === thrower.id) throw new RangeError('出手者与接应者不能相同');

  const rundownChase = Boolean(state.rules?.chaseRunnerId);
  const plan = planThrow({
    throwerPosition: fielderPositionAt(thrower, state.time),
    receiverPosition: fielderPositionAt(receiver, state.time),
    receivePoint: input.receivePoint,
    startTime: state.time,
    throwerSpeed: thrower.speed,
    receiverSpeed: receiver.speed,
    throwSpeed:
      input.throwSpeed ??
      positionThrowSpeed(state.throwConfig,thrower.position),
    ...throwDecay(state.throwConfig,thrower.position),
    hasReceived: state.lastCatch !== null || state.receivedThrow,
    timing: { ...state.throwConfig, turnTime:relayTurnTime(state,thrower.id,input.receivePoint),...input.timing },
    anticipateReceiver:state.throwConfig.anticipateReceiver,
    receiverReadyMargin:state.throwConfig.receiverReadyMargin,
    // 夹杀中“随时传球”必须从点击时的真实位置出手；不能继承旧追球目标让出手者先跑过去。
    throwerMoveTarget: rundownChase ? undefined : input.throwerMoveTarget,
  });

  const issued = nextCommandId(state, thrower.id);
  const throwBall = createThrowBall({ id: ball.id, commandId: issued.commandId, plan });

  const fielders = issued.state.fielders.map((fielder) => {
    if (fielder.id === thrower.id || fielder.id === receiver.id) {
      return {
        ...fielder,
        startPosition: fielderPositionAt(fielder, state.time),
        startTime: state.time,
        target: fielder.id === thrower.id ? plan.releasePosition : plan.receivePoint,
        movementRevision: fielder.movementRevision + 1,
      };
    }
    return fielder;
  });

  const coordinated = planThrowDefense(state,fielders,thrower.id,receiver.id,plan.releasePosition,plan.receivePoint);
  const committed = commit({ ...issued.state, fielders:postThrowFielders(state,coordinated,thrower.id,receiver.id,plan) }, throwBall);
  let withThrow: AdvanceState = {
    ...committed,
    throw: { throwerId: thrower.id, receiverId: receiver.id, plan },
    paused: false,
    pauseReason: null,
  };
    // 初始 P 牵制传球不进入轮转；真正开始的夹杀（含普通击球接住后的首传）都按
    // 传球者固定原端轮转。旧档若已有轮转，也继续沿旧记录行动。
    if(state.rules?.chaseRunnerId &&
      (state.rules.rundownStarted || state.receivedThrow || state.lastCatch !== null || state.rules.rundownRotations)) {
      const ends=rundownEnds(state,state.rules.chaseRunnerId);
      const bases=baseCoordinates(state.field);
      const fallback=endpointOfPosition(thrower.position,ends);
      const assigned=state.rules.rundownRoles?.[thrower.id]?.base;
      const base=assigned??fallback;
      if(base!==null&&base!==undefined){
        const dx=(bases[ends.front].x-bases[ends.back].x)/state.field.baseDistance;
        const dy=(bases[ends.front].y-bases[ends.back].y)/state.field.baseDistance;
        const side={x:-dy,y:dx};
        const signed=(plan.releasePosition.x-bases[ends.back].x)*side.x+(plan.releasePosition.y-bases[ends.back].y)*side.y;
        // 保持出手位置所在一侧，先退出跑垒线通道，再从原端后方补位，避免横穿跑者。
        const direction=signed<0?-1:1;
        const exit={x:plan.releasePosition.x+side.x*2*direction,y:plan.releasePosition.y+side.y*2*direction};
        const roles=state.rules.rundownRoles??prepareRundownRoles(state,state.rules.chaseRunnerId);
        withThrow={...withThrow,rules:{...state.rules,
          rundownRoles:roles,
          rundownRotations:{...state.rules.rundownRotations,[thrower.id]:{base,exit,phase:'exit',releaseTime:plan.releaseTime}}}};
      }
    }
    // 返回时就按当前时刻所属阶段给出归属（通常为释放前 → 出手者）
  return { ...withThrow, ballOwner: throwOwnerAt(withThrow, withThrow.time) };
}
/** Prepared relay preset: an onward throw within 60 degrees uses half the normal turn allowance. */
function relayTurnTime(state:AdvanceState,throwerId:string,target:Vec2):number {
 const standard=state.throwConfig.turnTime,prior=state.ball?.throwPlan;
 const f=state.fielders.find(f=>f.id===throwerId);
 if(!state.throwConfig.preparedRelay||!state.receivedThrow||!prior||!f)return standard;
 const point=fielderPositionAt(f,state.time);if(distance(point,prior.receivePoint)>.5)return standard;
 const a={x:prior.receivePoint.x-prior.releasePosition.x,y:prior.receivePoint.y-prior.releasePosition.y},b={x:target.x-point.x,y:target.y-point.y};
 const product=Math.hypot(a.x,a.y)*Math.hypot(b.x,b.y);
 return product>1e-9&&(a.x*b.x+a.y*b.y)/product>=.5?standard*.5:standard;
}

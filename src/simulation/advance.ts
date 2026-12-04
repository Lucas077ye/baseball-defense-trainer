import {validateAutoRun,type AutoRunState} from './autoRunState';
import {validateFakeReadDelay} from './fakeRead';
import {validateThrowExtras} from '../domain/config';
import {runDistanceAt,runTimeAt,runSpeedAt,runPreset,validateRunProfile,type RunProfile} from './runMotion';
// 统一推进与状态（docs/SIMULATION.md §4）
//
// 区间语义：advance(state, dt) 把状态推进到 time + dt，**返回的状态对应区间终点**。
// 返回事件分两类：events（本区间实时事件，含零行程立即完成）与 historical（早于当前时刻的补记）。
// 需要"停在事件时刻"时用 timeline.ts 的 advanceToNextEvent，而不是本文件的区间推进。
//
// 指令身份：状态内递增序号 commandSeq + 已提交日志 commandLog；commit 拒绝重复实体 ID、
// 已用过的指令 id、同一 id 对应不同运动内容。事件的 id = `${commandId}:${kind}`，
// 同时包含实体（commandId 前缀是实体 id）、指令序号与事件类型。

import type { BaseId, PositionId } from '../types';
import {
  DEFAULT_FIELD,
  assertFieldGeometry,
  assertFinitePoint,
  baseCoordinates,
  distance,
  lerpVec,
  type FieldGeometry,
  type Vec2,
} from '../domain/geometry';
import { DEFAULT_SIM_CONFIG, validateRundownConfig, type CatchConfig, type ThrowConfig } from '../domain/config';
import { epochAt, gridTime } from './grid';
import type { ThrowPlan } from './throw';
import { basesOnPath } from './pathBases';
import { clamp, kmhToMps, requireFinite, requireInRange, requireNonNegative, requirePositive } from '../domain/units';
import {
  ballStateAt,
  ballStopTime,
  ballTouchdownTime,
  createGroundBall,
  firstBallBoundary,
  type BallBody,
} from './ball';
import type { GroundRoll } from './motion';
import { linePath, samePathDescriptor, twoBagPath, type ArcPath } from './path';

export type { BallBody } from './ball';
export { createFlyingBall, isOutsideField } from './ball';

/** 已走过的路径片段：原 ArcPath + 实际走过的起止弧长（方向由 from→to 表示）。 */
export interface TraveledSegment {
  /** 所属运动阶段（该阶段的指令身份）；同一路径几何但阶段不同不得合并。 */
  readonly stageCommandId: string;
  readonly path: ArcPath;
  readonly fromProgress: number;
  readonly toProgress: number;
}

export interface RunnerBody {
  readonly runProfile?: RunProfile;
  /** 夹杀折返训练的紧凑体力状态（0–1）；旧档缺省按 1 处理。 */
  readonly stamina?: number;
  /** 本轮夹杀开始前的原始最高速度；反复转向只按它重算，不永久缩水。 */
  readonly baseSpeed?: number;
  readonly id: string;
  readonly commandId: string;
  readonly path: ArcPath;
  readonly startTime: number;
  readonly startProgress: number;
  readonly speed: number;
  readonly direction: 1 | -1;
  readonly limitProgress: number;
  readonly command: 'run' | 'hold';
  /** 换线前记录的已走片段（按时间顺序，仅实际走过的部分）。 */
  readonly traveledSegments: readonly TraveledSegment[];
  /** 是否处于返回指令中；返回完成或换线后复位。 */
  readonly returning: boolean;
  /** 返回目标弧长（保留到停下/继续期间）；非返回时为 null。 */
  readonly returnLimit: number | null;
  /** 本次返回所用的已走片段链（供中途更改目标时沿真实路径回退）。 */
  readonly returnChain: readonly TraveledSegment[] | null;

  /** 当前可回退路线（已裁掉返回走过的后缀）；与完整审计 traveledSegments 分开。 */
  readonly rollback: readonly TraveledSegment[];
}

export interface FielderBody {
  readonly id: string;
  readonly commandId: string;
  readonly startPosition: Vec2;
  readonly target: Vec2;
  readonly speed: number;
  readonly startTime: number;
  /** 位置名称（P、C、1B、2B、3B、SS、LF、CF、RF），与实体 id 分开表达。 */
  readonly position?: PositionId;
  /** 目标来源：manual = 用户战术指令；auto = 自动规划。 */
  readonly targetKind: 'manual' | 'auto';
  /** 当前战术角色（自动规划写入）。 */
  readonly assignment: 'none' | 'primary' | 'backup';
  /** 目标生成依据（可解释文本）。 */
  readonly reason?: string;
  /**
   * 自动移动阶段版本：目标真正改变时 +1。
   * 仅角色说明变化不递增；到位事件 id 由它区分新旧移动阶段。
   */
  readonly movementRevision: number;
}

export type SimBody = BallBody | RunnerBody | FielderBody;

export interface RunnerOutRecord {
  readonly runnerId: string;
  readonly time: number;
  readonly reason: 'force' | 'tag' | 'catch' | 'appeal';
  readonly position: Vec2;
  /** 出局当刻完整跑者（保留已走路线/距离），供复盘灰色绘制与比较。 */
  readonly runner: RunnerBody;
  /** 出局前累计已走距离（m）。 */
  readonly distance: number;
}

export interface AdvanceState {
  readonly autoRun?: AutoRunState;
  readonly buntDefense?: {readonly readDelay?:number;readonly play?: 'wheel'|'fakeHit'|'fakeTake';readonly outs:number;readonly occupied:readonly ('first'|'second'|'third')[]};
  readonly rules?: import('./rules').RulesState;
  readonly time: number;
  readonly paused: boolean;
  readonly field: FieldGeometry;
  readonly ball: BallBody | null;
  /** 刚接到一次传球（用于第二段传球收取换手时间）；新球指令复位。 */
  readonly receivedThrow: boolean;
  /** 进行中的单段传球；非空时屏蔽接球机会与旧球事件。 */
  readonly throw: ThrowState | null;
  readonly runners: readonly RunnerBody[];
  /** 已确认出局的跑者（位置保留供灰色绘制；不再参与推进/事件）。 */
  readonly outRunners: readonly RunnerOutRecord[];
  readonly fielders: readonly FielderBody[];
  readonly reportedEvents: readonly string[];
  readonly commandSeq: number;
  readonly commandLog: readonly string[];
  /** 接球参数（半径、可接高度）。 */
  readonly catchConfig: CatchConfig;
  /** 持球者；非空时球随该守备移动，自由球检测停止。 */
  readonly ballOwner: string | null;
  /** 本次自由球阶段因漏接被排除的球员。 */
  readonly excludedCatch: readonly string[];
  /** 待人工决策的接球机会；非空时普通"继续"被拒绝。 */
  readonly pendingCatch: CatchOpportunity | null;
  /** 当前暂停原因，随状态保存。 */
  readonly pauseReason: PauseReason | null;
  readonly lastCatch: CatchRecord | null;
  /** 用户指定的主接者（优先于自动分配）。 */
  readonly primaryOverride: string | null;
  /** 外野漏接后的恢复状态。 */
  readonly recovery: RecoveryState | null;
  /** 自动规划更新次数（性能观测用）。 */
  readonly planUpdates: number;
  /** 传球准备参数（独立拷贝，创建后不随外部配置变化）。 */
  readonly throwConfig: ThrowConfig;
  /** 夹杀折返训练参数（独立拷贝）；旧档缺省时由 rundownConfigOf 回退。 */
  readonly rundownConfig?: import('../domain/config').RundownConfig;
  /** 两垒曲线切向幅度（米），来自准备配置（默认 0.3L）。 */
  readonly curveBandwidth: number;
  /**
   * 已完成的最后一个规划网格序号（整数）。
   * 网格时刻 = planEpoch × PLANNING_INTERVAL；新球指令按当前时刻重新定锚。
   */
  readonly planEpoch: number;
  /**
   * 当前时刻所在的网格是否尚未执行。
   * 两种合法情形会置 true：①比赛事件与网格同刻、先处理事件；②推进截止恰好停在网格上。
   * 此时 nextEpoch 的网格正好停在当前时刻，继续后应先补做该网格（且只补一次）；
   * 其余情形必须为 false。
   */
  readonly planPending: boolean;
  /** 进行中的投球；非空时关闭接球检测与击球追球规划。 */
  readonly pitch: PitchState | null;
  /** 投球准备参数（独立拷贝）。 */
  readonly pitchConfig: PitchConfig;
  /** 是否为已验证的一次投球准备状态（只允许在该状态开球）。 */
  readonly pitchReady: boolean;
}

/** 外野漏接后的恢复状态。 */
/** 投球准备参数：投球耗时与盗垒起跑延迟（绝对秒）。 */
export interface PitchConfig {
  readonly pitchDuration: number;
  readonly runDelay: number;
}

/** 进行中的投球：投手、捕手、开始时刻与耗时。 */
export interface PitchState {
  /** 投球命令身份（唯一，供存档与事件 id 使用）。 */
  readonly commandId: string;
  readonly pitcherId: string;
  readonly catcherId: string;
  readonly startTime: number;
  readonly duration: number;
  /** 释放点（投手出手位置）。 */
  readonly releasePoint: Vec2;
  /** 固定捕手接应点（投球开始时的捕手位置）。 */
  readonly receivePoint: Vec2;
  readonly releaseTime: number;
  readonly arriveTime: number;
}

/** 进行中的单段传球：出手者、接应者与 A1 计划。 */
export interface ThrowState {
  readonly throwerId: string;
  readonly receiverId: string;
  readonly plan: ThrowPlan;
}

export interface RecoveryState {
  readonly ballCommandId: string;
  readonly handlerId: string;
  /** 旧存档语义：从 startedAt 起的最短等待；新流程不使用。 */
  readonly minDelay: number;
  /** 恢复开始（显式继续）的模拟时刻。 */
  readonly startedAt: number;
  /** 新流程：实际拦截/接触后的拾球控球耗时；缺省表示旧存档恢复流程。 */
  readonly pickupTime?: number;
  /** 已发生的实际接触时刻（绝对模拟时间）；接触后球停在 contactPosition。 */
  readonly contactAt?: number;
  readonly contactPosition?: Vec2;
}

export type AdvanceEventKind =
  | 'autoOut'
  | 'ballTouchedDown'
  | 'ballStopped'
  | 'boundary'
  | 'catchOpportunity'
  | 'recoveryContact'
  | 'recoveryComplete'
  | 'pitchCaught'
  | 'throwComplete'
  | 'runnerArrived'
  | 'runnerPassedBase'
  | 'fielderArrived';

/** 暂停原因（同时写入状态，供界面恢复）。 */
export type PauseReason =
  | 'autoOut'
  | 'runnerArrived'
  | 'runnerPassedBase'
  | 'fielderArrived'
  | 'ballStopped'
  | 'boundary'
  | 'catchChoice'
  | 'catchComplete'
  | 'catchDropped'
  | 'recoveryComplete'
  | 'throwComplete'
  | 'pitchCaught'
  | 'manual'
  | 'noAction'
  | 'paused';

/** 一次接球机会：候选球员、时刻、球是否已触地。 */
export interface CatchOpportunity {
  /** 稳定机会 id：`${ballCommandId}:catch:${time}`，决策提交必须携带。 */
  readonly id: string;
  /** 所属球指令；旧球的决策会被拒绝。 */
  readonly ballCommandId: string;
  readonly time: number;
  readonly candidates: readonly string[];
  readonly ballHasTouchedGround: boolean;
}

/** 已完成的接球记录。 */
export interface CatchRecord {
  readonly fielderId: string;
  readonly type: 'air' | 'ground';
  readonly time: number;
}

export interface AdvanceEvent {
  readonly id: string;
  readonly entityId: string;
  readonly commandId: string;
  readonly kind: AdvanceEventKind;
  readonly time: number;
}

/**
 * 事件类型处理优先级（docs/SIMULATION.md §4）：边界最先，其次球停止与普通到位；
 * 触地只登记，不作为主暂停原因。同类型才按稳定 id 排序。
 */
export const EVENT_PRIORITY: Record<AdvanceEventKind, number> = {
  autoOut: -1,
  boundary: 0,
  catchOpportunity: 1,
  recoveryContact: 2,
  recoveryComplete: 2,
  pitchCaught: 3,
  throwComplete: 4,
  ballStopped: 5,
  runnerArrived: 6,
  runnerPassedBase: 7,
  fielderArrived: 8,
  ballTouchedDown: 9,
};

/** 批内稳定排序：时刻 → 事件类型优先级 → id。 */
export function compareEvents(a: AdvanceEvent, b: AdvanceEvent): number {
  if (a.time !== b.time) return a.time - b.time;
  const priority = EVENT_PRIORITY[a.kind] - EVENT_PRIORITY[b.kind];
  if (priority !== 0) return priority;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 同一批内排序：只按事件类型优先级与稳定 id，不比较时刻（时刻已在分批时判定）。 */
export function compareEventsInBatch(a: AdvanceEvent, b: AdvanceEvent): number {
  const priority = EVENT_PRIORITY[a.kind] - EVENT_PRIORITY[b.kind];
  if (priority !== 0) return priority;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface AdvanceResult {
  readonly state: AdvanceState;
  readonly events: readonly AdvanceEvent[];
  readonly historical: readonly AdvanceEvent[];
}

export const CONTINUITY_TOLERANCE = 1e-6;
const RETURN_TOLERANCE = 1e-9;
const TIME_SLACK = 1e-9;

// ------------------------------------------------------------------ 构造

export function createBallBody(input: {
  readonly id: string;
  readonly roll: GroundRoll;
  readonly startTime: number;
  readonly commandId?: string;
}): BallBody {
  return createGroundBall({
    id: input.id,
    commandId: input.commandId === undefined ? `${input.id}#0` : input.commandId,
    startTime: input.startTime,
    roll: input.roll,
  });
}

export function createRunnerBody(input: {
  readonly runProfile?: RunProfile;
  readonly id: string;
  readonly path: ArcPath;
  readonly speed: number;
  readonly startTime?: number;
  readonly startProgress?: number;
  readonly direction?: 1 | -1;
  readonly limitProgress?: number;
  readonly command?: 'run' | 'hold';
  readonly commandId?: string;
  readonly traveledSegments?: readonly TraveledSegment[];
  readonly returning?: boolean;
  readonly returnLimit?: number | null;
  /** 是否把提前离垒（0 → startProgress）记为准备期已走片段。 */
  readonly recordLeadOff?: boolean;
  readonly returnChain?: readonly TraveledSegment[] | null;
  readonly rollback?: readonly TraveledSegment[];
  readonly stamina?: number;
  readonly baseSpeed?: number;
}): RunnerBody {
  const id = requireId(input.id);
  const length = requirePathLength(input.path);
  const startTime =
    input.startTime === undefined ? 0 : requireNonNegative(input.startTime, '跑者开始时刻');
  const startProgress =
    input.startProgress === undefined
      ? 0
      : requireProgress(input.startProgress, length, '起始进度');

  const direction = input.direction === undefined ? 1 : input.direction;
  if (direction !== 1 && direction !== -1) {
    throw new RangeError(`跑者方向必须为 1 或 -1，收到 ${String(direction)}`);
  }

  const limitProgress =
    input.limitProgress === undefined
      ? direction === 1
        ? length
        : 0
      : requireProgress(input.limitProgress, length, '目标进度');

  if (direction === 1 && limitProgress < startProgress) {
    throw new RangeError(
      `前进方向与目标进度矛盾：目标 ${limitProgress} 在起点 ${startProgress} 后方`,
    );
  }
  if (direction === -1 && limitProgress > startProgress) {
    throw new RangeError(
      `返回方向与目标进度矛盾：目标 ${limitProgress} 在起点 ${startProgress} 前方`,
    );
  }

  const command = input.command === undefined ? 'run' : input.command;
  if (command !== 'run' && command !== 'hold') {
    throw new RangeError(`跑者指令必须为 run 或 hold，收到 ${String(command)}`);
  }
  const speed =
    command === 'hold'
      ? requireNonNegative(input.speed, '跑者速度')
      : requirePositive(input.speed, '跑者速度');

  if(input.runProfile)validateRunProfile(input.runProfile,speed);
  const stamina = input.stamina === undefined ? undefined : requireInRange(input.stamina, 0, 1, '跑者体力');
  const baseSpeed = input.baseSpeed === undefined ? undefined : requireInRange(input.baseSpeed, 0.5, 12, '跑者基础速度');
  return {
    ...(input.runProfile?{runProfile:{...input.runProfile}}:{}),
    ...(stamina !== undefined ? {stamina} : {}),
    ...(baseSpeed !== undefined ? {baseSpeed} : {}),
    id,
    commandId: input.commandId === undefined ? `${id}#0` : requireCommandId(input.commandId),
    path: input.path,
    startTime,
    startProgress,
    speed,
    direction,
    limitProgress,
    command,
    traveledSegments: input.traveledSegments
      ? [...input.traveledSegments]
      : input.recordLeadOff && startProgress > 0
        ? [
            {
              stageCommandId: input.commandId === undefined ? `${id}#0` : input.commandId,
              path: input.path,
              fromProgress: 0,
              toProgress: startProgress,
            },
          ]
        : [],
    returning: input.returning ?? false,
    returnLimit: input.returnLimit ?? null,
    returnChain: input.returnChain ?? null,
    rollback: input.rollback
      ? [...input.rollback]
      : input.traveledSegments
        ? [...input.traveledSegments]
        : input.recordLeadOff && startProgress > 0
          ? [
              {
                stageCommandId: input.commandId === undefined ? `${id}#0` : input.commandId,
                path: input.path,
                fromProgress: 0,
                toProgress: startProgress,
              },
            ]
          : [],
  };
}

export function createFielderBody(input: {
  readonly id: string;
  readonly startPosition: Vec2;
  readonly target: Vec2;
  readonly speed: number;
  readonly startTime?: number;
  readonly commandId?: string;
  readonly position?: PositionId;
  readonly targetKind?: 'manual' | 'auto';
  readonly assignment?: 'none' | 'primary' | 'backup';
  readonly reason?: string;
  readonly movementRevision?: number;
}): FielderBody {
  const id = requireId(input.id);
  assertFinitePoint(input.startPosition, '守备起点');
  assertFinitePoint(input.target, '守备目标');
  const startTime =
    input.startTime === undefined ? 0 : requireNonNegative(input.startTime, '守备开始时刻');
  return {
    id,
    commandId: input.commandId === undefined ? `${id}#0` : requireCommandId(input.commandId),
    startPosition: input.startPosition,
    target: input.target,
    speed: requirePositive(input.speed, '守备速度'),
    startTime,
    position: input.position,
    targetKind: input.targetKind === undefined ? 'manual' : input.targetKind,
    assignment: input.assignment === undefined ? 'none' : input.assignment,
    reason: input.reason,
    movementRevision:
      input.movementRevision === undefined
        ? 0
        : requireNonNegative(input.movementRevision, '移动阶段版本'),
  };
}

export function createAdvanceState(
  input: {
    readonly time?: number;
    readonly paused?: boolean;
    readonly field?: FieldGeometry;
    readonly ball?: BallBody | null;
    readonly throw?: ThrowState | null;
    readonly receivedThrow?: boolean;
    readonly runners?: readonly RunnerBody[];
    readonly outRunners?: readonly RunnerOutRecord[];
    readonly fielders?: readonly FielderBody[];
    readonly reportedEvents?: readonly string[];
    readonly commandSeq?: number;
    readonly commandLog?: readonly string[];
    readonly catchConfig?: CatchConfig;
    readonly ballOwner?: string | null;
    readonly excludedCatch?: readonly string[];
    readonly pendingCatch?: CatchOpportunity | null;
    readonly pauseReason?: PauseReason | null;
    readonly lastCatch?: CatchRecord | null;
    readonly autoRun?: AutoRunState;
    readonly buntDefense?: AdvanceState['buntDefense'];
    readonly primaryOverride?: string | null;
    readonly recovery?: RecoveryState | null;
    readonly planUpdates?: number;
    readonly planEpoch?: number;
    readonly planPending?: boolean;
    readonly throwConfig?: Partial<ThrowConfig>;
    readonly curveBandwidth?: number;
    readonly pitch?: PitchState | null;
    readonly pitchReady?: boolean;
    readonly pitchConfig?: Partial<PitchConfig>;
    readonly rundownConfig?: import('../domain/config').RundownConfig;
  } = {},
): AdvanceState {
  const ball = input.ball ?? null;
  const runners = input.runners ?? [];
  const fielders = input.fielders ?? [];
  const bodies: SimBody[] = [...(ball ? [ball] : []), ...runners, ...fielders];

  const entityIds = new Set<string>();
  for (const body of bodies) {
    if (entityIds.has(body.id)) {
      throw new RangeError(`重复实体 ID：${body.id}`);
    }
    entityIds.add(body.id);
  }

  const commandLog: string[] = [];
  for (const body of bodies) {
    if (commandLog.includes(body.commandId)) {
      throw new RangeError(`重复指令身份：${body.commandId}`);
    }
    commandLog.push(body.commandId);
  }
  for (const id of input.commandLog ?? []) {
    if (!commandLog.includes(id)) commandLog.push(id);
  }

  const providedSeq = input.commandSeq === undefined ? 0 : requireNonNegative(input.commandSeq, '指令序号');

  const time = input.time === undefined ? 0 : requireNonNegative(input.time, '模拟时刻');
  validateAutoRun(input.autoRun);
  if(input.buntDefense){const b=input.buntDefense;validateFakeReadDelay(b.readDelay);if(b.play!==undefined&&!['wheel','fakeHit','fakeTake'].includes(b.play))throw new RangeError('触击预案非法');if(!Number.isInteger(b.outs)||b.outs<0||b.outs>2||!Array.isArray(b.occupied)||b.occupied.length>3||new Set(b.occupied).size!==b.occupied.length||b.occupied.some(x=>!['first','second','third'].includes(x)))throw new RangeError('触击防守配置非法');}
  const planEpoch =
    input.planEpoch === undefined
      ? epochAt(time)
      : requireGridEpoch(input.planEpoch, '规划网格序号');
  const planPending = input.planPending ?? false;
  if (planPending) {
    if (Math.abs(gridTime(planEpoch + 1) - time) > 1e-9) {
      throw new RangeError(
        `planPending 要求下一网格正好在当前时刻：epoch=${planEpoch}，time=${time}`,
      );
    }
  } else if (planEpoch > epochAt(time)) {
    // 超前：声称执行了未来网格，会提前改写轨迹
    throw new RangeError(
      `规划网格序号超前于当前时刻：epoch=${planEpoch}，time=${time}`,
    );
  } else if (planEpoch < epochAt(time)) {
    // 落后：中间网格未执行；回放历史规划会改写当前轨迹，必须拒绝
    throw new RangeError(
      `规划网格序号落后于当前时刻（不能回放历史规划）：epoch=${planEpoch}，time=${time}`,
    );
  }

  const ballOwner = input.ballOwner ?? null;
  if (ballOwner !== null && !fielders.some((item) => item.id === ballOwner)) {
    throw new RangeError(`持球者不存在：${ballOwner}`);
  }

  const fieldGeometry = assertFieldGeometry(input.field ?? DEFAULT_FIELD);
  const throwConfig: ThrowConfig = { ...DEFAULT_SIM_CONFIG.throw, ...(input.throwConfig ?? {}) };
  for (const key of ['pitcherSpeed', 'otherSpeed'] as const) {
    requireInRange(throwConfig[key], kmhToMps(10), kmhToMps(180), `throwConfig.${key}`);
  }
  for (const key of ['turnTime', 'releaseTime', 'receiveTime'] as const) {
    requireInRange(throwConfig[key], 0, 3, `throwConfig.${key}`);
  }
  requireInRange(throwConfig.decayStart ?? 25, 0, 100, 'throwConfig.decayStart');
  requireInRange(throwConfig.decayRate ?? 0, 0, .1, 'throwConfig.decayRate');
  validateThrowExtras(throwConfig);
  const pitchConfig: PitchConfig = {
    pitchDuration: input.pitchConfig?.pitchDuration ?? DEFAULT_SIM_CONFIG.steal.pitchDuration,
    runDelay: input.pitchConfig?.runDelay ?? DEFAULT_SIM_CONFIG.steal.runDelay,
  };
  requireInRange(pitchConfig.pitchDuration, 0.2, 3, 'pitchConfig.pitchDuration');
  requireInRange(pitchConfig.runDelay, 0, 5, 'pitchConfig.runDelay');
  if (input.pitch) {
    const pitch = input.pitch;
    requireId(pitch.commandId);
    requireInRange(pitch.duration, 0.2, 3, 'pitch.duration');
    for (const [label, value] of [
      ['startTime', pitch.startTime],
      ['releaseTime', pitch.releaseTime],
      ['arriveTime', pitch.arriveTime],
    ] as const) {
      requireFinite(value, 'pitch.' + label);
      if (value < 0) throw new RangeError('pitch.' + label + ' 不能为负');
    }
    if (Math.abs(pitch.releaseTime - pitch.startTime) > 1e-9) {
      throw new RangeError('pitch 释放时刻必须等于开始时刻');
    }
    if (pitch.arriveTime <= pitch.releaseTime) {
      throw new RangeError('pitch 到达时刻必须晚于释放时刻');
    }
    if (Math.abs(pitch.arriveTime - pitch.startTime - pitch.duration) > 1e-9) {
      throw new RangeError('pitch 到达时刻与耗时不一致');
    }
    if (input.throw) throw new RangeError('pitch 与传球不能同时存在');
    if (input.recovery) throw new RangeError('pitch 与漏接恢复不能同时存在');
    if (input.pitchReady === true) throw new RangeError('pitch 不能与准备态同时存在');
    if (input.ballOwner !== null && input.ballOwner !== undefined) {
      throw new RangeError('投球飞行期间不能有人持球');
    }
    requireFinite(pitch.releasePoint.x, 'pitch.releasePoint.x');
    requireFinite(pitch.releasePoint.y, 'pitch.releasePoint.y');
    requireFinite(pitch.receivePoint.x, 'pitch.receivePoint.x');
    requireFinite(pitch.receivePoint.y, 'pitch.receivePoint.y');
  }
  const curveBandwidth = input.curveBandwidth ?? 0.3 * fieldGeometry.baseDistance;
  requireInRange(
    curveBandwidth,
    0.1 * fieldGeometry.baseDistance,
    0.5 * fieldGeometry.baseDistance,
    'curveBandwidth',
  );
  return {
    time,
    paused: input.paused === true,
    field: assertFieldGeometry(input.field ?? DEFAULT_FIELD),
    ball,
    runners,
    outRunners: input.outRunners ? [...input.outRunners] : [],
    fielders,
    throwConfig,
    ...(input.rundownConfig ? {rundownConfig: validateRundownConfig(input.rundownConfig)} : {}),
    curveBandwidth,
    pitch: input.pitch ?? null,
    pitchConfig,
    pitchReady: input.pitchReady === true,
    reportedEvents: input.reportedEvents ? [...input.reportedEvents] : [],
    commandSeq: Math.max(providedSeq, highestCommandSeq(commandLog)),
    commandLog,
    catchConfig: {
      radius: requirePositive(
        (input.catchConfig ?? DEFAULT_SIM_CONFIG.catch).radius,
        '接球半径',
      ),
      maxHeight: requirePositive(
        (input.catchConfig ?? DEFAULT_SIM_CONFIG.catch).maxHeight,
        '可接高度',
      ),
    },
    ballOwner,
    throw: input.throw ?? null,
    receivedThrow: input.receivedThrow ?? false,
    excludedCatch: input.excludedCatch ? [...input.excludedCatch] : [],
    pendingCatch: input.pendingCatch ?? null,
    pauseReason: input.pauseReason ?? null,
    lastCatch: input.lastCatch ?? null,
    ...(input.autoRun?{autoRun:{manualIds:[...input.autoRun.manualIds],reasons:{...input.autoRun.reasons},lastBases:{...input.autoRun.lastBases}}}:{}),
    ...(input.buntDefense?{buntDefense:{...(input.buntDefense.readDelay!==undefined?{readDelay:input.buntDefense.readDelay}:{}),...(input.buntDefense.play?{play:input.buntDefense.play}:{}),outs:input.buntDefense.outs,occupied:[...input.buntDefense.occupied]}}:{}),
    primaryOverride: input.primaryOverride ?? null,
    recovery: input.recovery ?? null,
    planUpdates: input.planUpdates === undefined ? 0 : requireNonNegative(input.planUpdates, '规划更新次数'),
    planEpoch,
    planPending,
  };
}

/** 规划网格序号：非负安全整数（不能用普通非负数代替）。 */
function requireGridEpoch(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} 必须是有限数，收到 ${String(value)}`);
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} 必须是非负安全整数，收到 ${String(value)}`);
  }
  return value;
}
/** 显式继续：只清除暂停标记；时间、位置与已消费事件都不变。 */
/** 进入战术暂停（不改变时间、位置与已消费事件）。 */
export function pauseSimulation(state: AdvanceState, reason: PauseReason = 'manual'): AdvanceState {
  if (state.paused) return state;
  return { ...state, paused: true, pauseReason: reason };
}

export function resumeSimulation(state: AdvanceState): AdvanceState {
  if (state.pendingCatch) {
    throw new RangeError('有未完成的接球决策，不能直接继续');
  }
  if (!state.paused) return state;
  return { ...state, paused: false, pauseReason: null };
}

// ------------------------------------------------------------------ 指令身份

export function nextCommandId(
  state: AdvanceState,
  entityId: string,
): { readonly state: AdvanceState; readonly commandId: string } {
  const id = requireId(entityId);
  const seq = requireNonNegative(state.commandSeq, '指令序号') + 1;
  return {
    state: { ...state, commandSeq: seq },
    commandId: `${id}#${seq}`,
  };
}

export function commit(state: AdvanceState, body: SimBody): AdvanceState {
  const existing = findBody(state, body.id);
  if (existing && existing.commandId === body.commandId) {
    if (sameBody(existing, body)) return state;
    throw new RangeError(`指令身份冲突：${body.commandId} 已对应另一条运动内容`);
  }
  if (state.commandLog.includes(body.commandId)) {
    throw new RangeError(`指令身份冲突：${body.commandId} 已被其他指令使用`);
  }
  if (existing && bodyKind(existing) !== bodyKind(body)) {
    throw new RangeError(`实体 ${body.id} 的类型冲突：${bodyKind(existing)} → ${bodyKind(body)}`);
  }

  const commandLog = [...state.commandLog, body.commandId];
  const commandSeq = Math.max(state.commandSeq, highestCommandSeq([body.commandId]));
  const kind = bodyKind(body);
  if (kind === 'ball') {
    if (state.ball && state.ball.id !== body.id) {
      throw new RangeError(`已有其他球实体：${state.ball.id}`);
    }
    return {
      ...state,
      commandLog,
      commandSeq,
      ball: body as BallBody,
      ballOwner: null,
      excludedCatch: [],
      pendingCatch: null,
      pauseReason: null,
      lastCatch: null,
      recovery: null,
      primaryOverride: null,
      // 新球重新定锚：下一规划网格严格晚于当前时刻
      planEpoch: epochAt(state.time),
      planPending: false,
      throw: null,
      receivedThrow: false,
      pitch: null,
    };
  }
  if (kind === 'runner') {
    return { ...state, commandLog, commandSeq, runners: replaceOrAppend(state.runners, body as RunnerBody) };
  }
  return { ...state, commandLog, commandSeq, fielders: replaceOrAppend(state.fielders, body as FielderBody) };
}

export function issueBallCommand(
  state: AdvanceState,
  input: { readonly id: string; readonly roll: GroundRoll; readonly startTime: number },
): AdvanceState {
  const issued = nextCommandId(state, input.id);
  return commit(issued.state, createBallBody({ ...input, commandId: issued.commandId }));
}

export function issueFielderCommand(
  state: AdvanceState,
  input: {
    readonly id: string;
    readonly startPosition: Vec2;
    readonly target: Vec2;
    readonly speed: number;
    readonly startTime: number;
  },
): AdvanceState {
  const issued = nextCommandId(state, input.id);
  return commit(issued.state, createFielderBody({ ...input, commandId: issued.commandId }));
}

/**
 * 取得球权时终止自动持球者的旧追球/补位目标：停在当前真实位置，不瞬移；
 * 手工（manual）未来目标保留，其他按有效未来计划移动的守备不受影响。
 */
export function stopAutoChaseOnPossession(state: AdvanceState, atTime = state.time): AdvanceState {
  const ownerId = state.ballOwner;
  if (!ownerId) return state;
  const fielders = state.fielders.map((fielder) => {
    const isOwner = fielder.id === ownerId;
    const isProtect = fielder.reason?.startsWith('protect:') || fielder.reason === 'read:charge';
    if (!isOwner && !isProtect && fielder.assignment!=='primary') return fielder;
    if (fielder.targetKind !== 'auto') return fielder;
    const position = fielderPositionAt(fielder, atTime);
    const targetChanged = distance(position, fielder.target) > 1e-6;
    const stateChanged =
      targetChanged ||
      fielder.assignment !== 'none' ||
      fielder.reason !== 'possession:stop' ||
      Math.abs(fielder.startTime - atTime) > 1e-12 ||
      distance(fielder.startPosition, position) > 1e-9;
    if (!stateChanged) return fielder;
    return {
      ...fielder,
      startPosition: position,
      startTime: atTime,
      target: position,
      assignment: 'none' as const,
      reason: 'possession:stop',
      movementRevision: fielder.movementRevision + (targetChanged ? 1 : 0),
    };
  });
  return fielders.some((fielder, index) => fielder !== state.fielders[index]) ? { ...state, fielders } : state;
}

export function issueRunnerCommand(
  state: AdvanceState,
  input: {
    readonly id: string;
    readonly path: ArcPath;
    readonly speed: number;
    readonly startTime: number;
    readonly startProgress?: number;
    readonly direction?: 1 | -1;
    readonly limitProgress?: number;
    readonly command?: 'run' | 'hold';
  },
): AdvanceState {
  const issued = nextCommandId(state, input.id);
  return commit(issued.state, createRunnerBody({ ...input, commandId: issued.commandId }));
}

// ------------------------------------------------------------------ 位置读数

export { ballStateAt };

/** 球的世界坐标：被持有时跟随持球者，否则按自由球轨迹。 */
export function ballWorldPositionAt(state: AdvanceState, time: number): Vec2 {
  if (state.pitch && time >= state.pitch.releaseTime - 1e-12) {
    const pitch = state.pitch;
    const span = pitch.arriveTime - pitch.releaseTime;
    const ratio = span <= 1e-12 ? 1 : Math.min(1, Math.max(0, (time - pitch.releaseTime) / span));
    return {
      x: pitch.releasePoint.x + (pitch.receivePoint.x - pitch.releasePoint.x) * ratio,
      y: pitch.releasePoint.y + (pitch.receivePoint.y - pitch.releasePoint.y) * ratio,
    };
  }
  if (state.ballOwner) {
    const fielder = state.fielders.find((item) => item.id === state.ballOwner);
    if (fielder) return fielderPositionAt(fielder, time);
  }
  if (!state.ball) throw new RangeError('状态中没有球');
  return ballStateAt(state.ball, time).position;
}

export function runnerProgressAt(runner: RunnerBody, time: number): number {
  const t = requireFinite(time, '模拟时刻');
  if (runner.command === 'hold' || runner.speed === 0) return runner.startProgress;
  const elapsed = Math.max(0, t - runner.startTime);
  const travel=usesRunProfile(runner)?runDistanceAt(elapsed,Math.abs(runner.limitProgress-runner.startProgress),runner.speed,runner.runProfile!):runner.speed*elapsed;
  const raw = runner.startProgress + runner.direction * travel;
  const low = Math.min(runner.startProgress, runner.limitProgress);
  const high = Math.max(runner.startProgress, runner.limitProgress);
  return clamp(raw, low, high);
}

function usesRunProfile(runner:RunnerBody){return Boolean(runner.runProfile)&&!runner.returning&&runner.direction===1;}
export function runnerTimeAtProgress(runner:RunnerBody,progress:number):number {
 if(runner.command==='hold'||runner.speed===0)return Infinity;
 const distance=Math.abs(progress-runner.startProgress),length=Math.abs(runner.limitProgress-runner.startProgress);
 return runner.startTime+(usesRunProfile(runner)?runTimeAt(distance,length,runner.speed,runner.runProfile!):distance/runner.speed);
}
export function runnerSpeedAt(runner:RunnerBody,time:number):number {
 if(runner.command==='hold'||time<runner.startTime||time>=runnerEndTime(runner)-1e-9)return 0;
 return usesRunProfile(runner)?runSpeedAt(time-runner.startTime,Math.abs(runner.limitProgress-runner.startProgress),runner.speed,runner.runProfile!):runner.speed;
}
export function nextRunProfile(runner:RunnerBody,time:number,brake=runner.runProfile?.brake??true):RunProfile|undefined {
 const active=runner.command==='run'&&!runner.returning&&time<runnerEndTime(runner);
 return runner.runProfile?{...runPreset(false,brake),acceleration:active?runner.runProfile.acceleration:5,delay:active?Math.max(0,runner.startTime+runner.runProfile.delay-time):0,initialSpeed:runnerSpeedAt(runner,time)}:undefined;
}
export function runnerPositionAt(runner: RunnerBody, time: number): Vec2 {
  return runner.path.pointAt(runnerProgressAt(runner, time));
}

export function fielderPositionAt(fielder: FielderBody, time: number): Vec2 {
  const t = requireFinite(time, '模拟时刻');
  const total = distance(fielder.startPosition, fielder.target);
  if (!(total > 0)) return fielder.startPosition;
  const traveled = Math.min(fielder.speed * Math.max(0, t - fielder.startTime), total);
  return lerpVec(fielder.startPosition, fielder.target, traveled / total);
}

// ------------------------------------------------------------------ 结束时刻

export function ballEndTime(ball: BallBody): number {
  return ballStopTime(ball);
}

export function runnerEndTime(runner: RunnerBody): number {
  if (runner.command === 'hold' || runner.speed === 0) return Number.POSITIVE_INFINITY;
  return runnerTimeAtProgress(runner,runner.limitProgress);
}

export function fielderEndTime(fielder: FielderBody): number {
  return fielder.startTime + distance(fielder.startPosition, fielder.target) / fielder.speed;
}

/** 守备是否真的需要移动（零距离指令不产生暂停）。 */
export function fielderHasToMove(fielder: FielderBody): boolean {
  return distance(fielder.startPosition, fielder.target) > 0;
}

export function eventIdOf(commandId: string, kind: AdvanceEventKind): string {
  return `${commandId}:${kind}`;
}

/**
 * 守备到位事件的唯一 id：由"指令 + 自动移动阶段版本"决定。
 * advance 与 advanceToNextEvent 共用这一个函数，避免两套身份规则。
 */
export function fielderArrivalEventId(fielder: FielderBody): string {
  return `${fielder.commandId}:m${fielder.movementRevision}:fielderArrived`;
}

// ------------------------------------------------------------------ 区间推进

export function advance(state: AdvanceState, deltaSeconds: number): AdvanceResult {
  const delta = requireNonNegative(deltaSeconds, '推进时长');
  const from = requireNonNegative(state.time, '当前模拟时刻');
  assertRegistered(state);

  if (state.paused) {
    return { state, events: [], historical: [] };
  }

  const to = from + delta;
  const reported = new Set(state.reportedEvents);
  const events: AdvanceEvent[] = [];
  const historical: AdvanceEvent[] = [];

  const consider = (
    entityId: string,
    commandId: string,
    kind: AdvanceEventKind,
    end: number,
    explicitId?: string,
  ): void => {
    if (!Number.isFinite(end)) return;
    const id = explicitId ?? eventIdOf(commandId, kind);
    if (reported.has(id)) return;
    if (end > to + TIME_SLACK) return;
    reported.add(id);
    if (end < from - TIME_SLACK) {
      historical.push({ id, entityId, commandId, kind, time: end });
    } else {
      events.push({ id, entityId, commandId, kind, time: Math.max(end, from) });
    }
  };

  if (state.ball && !state.ballOwner && !state.throw && !state.ball.throwPlan) {
    const ball = state.ball;
    if (ball.flight) {
      consider(ball.id, ball.commandId, 'ballTouchedDown', ballTouchdownTime(ball));
    }
    const boundary = firstBallBoundary(ball, state.field);
    if (boundary) {
      consider(ball.id, ball.commandId, 'boundary', boundary.time);
    }
    consider(ball.id, ball.commandId, 'ballStopped', ballStopTime(ball));
  }
  if (state.throw && state.ball) {
    consider(
      state.throw.receiverId,
      state.ball.commandId,
      'throwComplete',
      state.throw.plan.arriveTime,
    );
  }  for (const runner of state.runners) {
    consider(runner.id, runner.commandId, 'runnerArrived', runnerEndTime(runner));

    // 连续两垒经过中间垒：记录独立事件（不暂停、不改变运动）
    if (runner.command !== 'run') continue;
    const low = Math.min(runner.startProgress, runner.limitProgress);
    const high = Math.max(runner.startProgress, runner.limitProgress);
    if (runner.speed > 0 && high > low) {
      for (const hit of basesOnPath(runner.path, state.field)) {
        if (hit.progress <= low + 1e-9 || hit.progress >= high - 1e-9) continue;
        const travel = runnerTimeAtProgress(runner,hit.progress)-runner.startTime;
        consider(
          runner.id,
          runner.commandId,
          'runnerPassedBase',
          runner.startTime + travel,
          `${runner.commandId}:passed:${hit.base}`,
        );
      }
    }
  }
  for (const fielder of state.fielders) {
    consider(
      fielder.id,
      fielder.commandId,
      'fielderArrived',
      fielderEndTime(fielder),
      fielderArrivalEventId(fielder),
    );
  }

  events.sort(compareEvents);
  historical.sort(compareEvents);

  return {
    state: {
      ...state,
      time: to,
      reportedEvents: [
        ...state.reportedEvents,
        ...events.map((item) => item.id),
        ...historical.map((item) => item.id),
      ],
    },
    events,
    historical,
  };
}

export function earliestEvent(result: AdvanceResult): AdvanceEvent | null {
  return result.events.length > 0 ? result.events[0] : null;
}

// ------------------------------------------------------------------ 跑者指令

export function holdRunner(
  runner: RunnerBody,
  atTime: number,
  options: { readonly commandId: string },
): RunnerBody {
  const t = requireNonNegative(atTime, '停下时刻');
  const progress = runnerProgressAt(runner, t);
  return {
    ...runner,
    commandId: requireCommandId(options.commandId),
    startTime: t,
    startProgress: progress,
    ...(runner.runProfile?{runProfile:runPreset(false,runner.runProfile.brake)}:{}),
    // 保留原目标与方向：停下后可沿剩余路线继续
    limitProgress: runner.limitProgress,
    direction: runner.direction,
    command: 'hold',
  };
}

export function returnRunner(
  runner: RunnerBody,
  atTime: number,
  targetProgress: number,
  options: { readonly commandId: string },
): RunnerBody {
  const t = requireNonNegative(atTime, '返回时刻');
  const progress = runnerProgressAt(runner, t);
  const target = requireProgress(targetProgress, runner.path.length, '返回目标');
  if (target > progress + RETURN_TOLERANCE) {
    throw new RangeError(
      `返回目标 ${target} 在当前进度 ${progress.toFixed(3)} 前方，只能沿已走路径返回`,
    );
  }
  return {
    ...runner,
    commandId: requireCommandId(options.commandId),
    startTime: t,
    startProgress: progress,
    limitProgress: target,
    direction: -1,
    command: 'run',
  };
}

export type RunnerRouteKind = 'direct' | 'two-bag';

export interface RetargetOptions {
  readonly route: RunnerRouteKind;
  readonly targetBase: BaseId;
  readonly viaBase?: BaseId;
  readonly geometry?: FieldGeometry;
  readonly bandwidth?: number;
  readonly speed?: number;
  readonly commandId: string;
}

export function retargetRunner(
  runner: RunnerBody,
  atTime: number,
  options: RetargetOptions,
): RunnerBody {
  const t = requireNonNegative(atTime, '换线时刻');
  const current = runnerPositionAt(runner, t);
  const geometry = options.geometry ?? DEFAULT_FIELD;
  const bases = baseCoordinates(geometry);

  const target = bases[options.targetBase];
  if (!target) {
    throw new RangeError(`未知的目标垒：${String(options.targetBase)}`);
  }
  if (!(distance(current, target) > 1e-9)) {
    throw new RangeError('当前位置已在目标垒，无法构造换线路线');
  }

  const path =
    options.route === 'direct'
      ? linePath(current, target)
      : buildTwoBagRoute(current, options, bases, geometry);

  return adoptPath(runner, t, path, {
    speed: options.speed,
    commandId: options.commandId,
  });
}

/**
 * 纯函数：在指定时刻记录当前运动阶段已走过的部分。
 * 不追加未来计划；零位移不产生片段；同一路径同一区间重复调用不重复追加。
 */
export function recordTraveledSegment(runner: RunnerBody, atTime: number): RunnerBody {
  const progress = runnerProgressAt(runner, atTime);
  const from = runner.startProgress;
  const to = progress;
  if (Math.abs(to - from) <= 1e-9) return runner;

  const last = runner.traveledSegments[runner.traveledSegments.length - 1];
  const sameStage =
    last !== undefined &&
    last.stageCommandId === runner.commandId &&
    samePathDescriptor(last.path.descriptor, runner.path.descriptor) &&
    Math.abs(last.path.length - runner.path.length) <= 1e-12;

  if (sameStage) {
    // 同一阶段：只处理比已记录区间更靠前（沿运动方向）的部分
    const delta = (to - last.toProgress) * runner.direction;
    if (delta <= 1e-9) return runner;
    const merged: TraveledSegment = { ...last, toProgress: to };
    return {
      ...runner,
      traveledSegments: [...runner.traveledSegments.slice(0, -1), merged],
    };
  }

  return {
    ...runner,
    traveledSegments: [
      ...runner.traveledSegments,
      { stageCommandId: runner.commandId, path: runner.path, fromProgress: from, toProgress: to },
    ],
  };
}
export function adoptPath(
  runner: RunnerBody,
  atTime: number,
  path: ArcPath,
  options: { readonly speed?: number; readonly commandId: string },
): RunnerBody {
  const t = requireNonNegative(atTime, '换线时刻');
  const length = requirePathLength(path);
  const current = runnerPositionAt(runner, t);
  const start = path.pointAt(0);
  const gap = distance(start, current);
  if (gap > CONTINUITY_TOLERANCE) {
    throw new RangeError(
      `新路线起点与当前位置相差 ${gap.toFixed(3)} m，拒绝吸附；请按当前位置重新构造路线`,
    );
  }

  const speed =
    options.speed === undefined
      ? requirePositive(runner.speed, '跑者速度')
      : requirePositive(options.speed, '跑者速度');

  return {
    ...runner,
    commandId: requireCommandId(options.commandId),
    runProfile:nextRunProfile(runner,t),
    traveledSegments: recordTraveledSegment(runner, t).traveledSegments,
    returning: false,
    returnLimit: null,
    returnChain: null,
    rollback: [],
    path,
    startTime: t,
    startProgress: 0,
    direction: 1,
    limitProgress: length,
    speed,
    command: 'run',
  };
}

// ------------------------------------------------------------------ 状态层快捷指令

/** 可回退链总弧长。 */
export function chainLength(chain: readonly TraveledSegment[]): number {
  return chain.reduce((sum, segment) => sum + Math.abs(segment.toProgress - segment.fromProgress), 0);
}

/** 把链截断到从链首起的前 upto 弧长。 */
export function truncateChain(chain: readonly TraveledSegment[], upto: number): TraveledSegment[] {
  const result: TraveledSegment[] = [];
  let remaining = Math.max(0, upto);
  for (const segment of chain) {
    const length = Math.abs(segment.toProgress - segment.fromProgress);
    if (remaining >= length - 1e-12) {
      result.push(segment);
      remaining -= length;
      continue;
    }
    if (remaining > 1e-12) {
      const direction = segment.toProgress >= segment.fromProgress ? 1 : -1;
      result.push({ ...segment, toProgress: segment.fromProgress + direction * remaining });
    }
    break;
  }
  return result;
}

/**
 * 当前可回退路线（不含已返回走过的后缀）：
 *   · 返回中：从 returnChain 去掉"本次已返回弧长"；
 *   · 前进中：在 rollback 前缀后追加本阶段新走的部分。
 * 永久审计历史是 traveledSegments，与这里分开维护。
 */
export function rollbackAt(runner: RunnerBody, time: number): TraveledSegment[] {
  if (runner.returning && runner.returnChain) {
    const total = chainLength(runner.returnChain);
    const progress = runnerProgressAt(runner, time);
    return truncateChain(runner.returnChain, total - progress);
  }
  const progress = runnerProgressAt(runner, time);
  if (runner.command === 'run' && Math.abs(progress - runner.startProgress) > 1e-9) {
    const last = runner.rollback[runner.rollback.length - 1];
    const already =
      last !== undefined &&
      samePathDescriptor(last.path.descriptor, runner.path.descriptor) &&
      Math.abs(last.fromProgress - runner.startProgress) <= 1e-9 &&
      Math.abs(last.toProgress - progress) <= 1e-9;
    if (already) return [...runner.rollback];
    return [
      ...runner.rollback,
      {
        stageCommandId: runner.commandId,
        path: runner.path,
        fromProgress: runner.startProgress,
        toProgress: progress,
      },
    ];
  }
  return [...runner.rollback];
}
/** 返回进行中：标记为 returning 且尚未到达目标弧长。到垒后自动视为已结束。 */
export function isReturning(runner: RunnerBody, time: number): boolean {
  if (!runner.returning) return false;
  const progress = runnerProgressAt(runner, time);
  return Math.abs(progress - runner.limitProgress) > 1e-9;
}
/** 返回尚未完成：返回标记为真，且（仍在跑或已停下但未到 returnLimit）。 */
export function activeReturn(runner: RunnerBody, time: number): boolean {
  if (!runner.returning) return false;
  // 无论跑动还是停下，只看实际进度是否到达返回目标
  if (runner.returnLimit === null) return isReturning(runner, time);
  return runnerProgressAt(runner, time) < runner.returnLimit - 1e-9;
}

/** 停在返回途中的跑者继续剩余返回路线。 */
export function issueRunnerResumeReturn(
  state: AdvanceState,
  runnerId: string,
  atTime: number,
): AdvanceState {
  const runner = requireRunner(state, runnerId);
  if (!runner.returning) throw new RangeError('该跑者不在返回途中');
  if (runner.command !== 'hold') throw new RangeError('跑者未停下，不需要继续返回');
  if (runner.returnLimit === null) throw new RangeError('缺少返回目标，无法继续');
  const t = requireNonNegative(atTime, '继续返回时刻');
  const progress = runnerProgressAt(runner, t);
  const issued = nextCommandId(state, runnerId);
  return commit(issued.state, {
    ...runner,
    commandId: issued.commandId,
    startTime: t,
    startProgress: progress,
    limitProgress: runner.returnLimit,
    direction: 1,
    command: 'run',
    returning: true,
  });
}
export function issueRunnerHold(
  state: AdvanceState,
  runnerId: string,
  atTime: number,
): AdvanceState {
  const runner = requireRunner(state, runnerId);
  // 返回途中也允许在战术暂停点停下：保留 returnLimit 以便继续剩余路线
  // 停下前先把本阶段已走部分记入历史，等待期间不增加路程
  const recorded = recordTraveledSegment(runner, atTime);
  const rollback = rollbackAt(runner, atTime);
  const issued = nextCommandId(state, runnerId);
  return commit(issued.state, {
    ...holdRunner(recorded, atTime, { commandId: issued.commandId }),
    rollback,
  });
}

export function issueRunnerReturn(
  state: AdvanceState,
  runnerId: string,
  atTime: number,
  targetProgress: number,
): AdvanceState {
  const runner = requireRunner(state, runnerId);
  if (activeReturn(runner, atTime)) throw new RangeError('返回途中暂不支持再次返回');
  const issued = nextCommandId(state, runnerId);
  return commit(
    issued.state,
    returnRunner(runner, atTime, targetProgress, { commandId: issued.commandId }),
  );
}

export function issueRunnerRetarget(
  state: AdvanceState,
  runnerId: string,
  atTime: number,
  options: Omit<RetargetOptions, 'commandId'>,
): AdvanceState {
  const runner = requireRunner(state, runnerId);
  if (activeReturn(runner, atTime)) throw new RangeError('返回途中暂不支持换线或更换目标');
  const issued = nextCommandId(state, runnerId);
  return commit(
    issued.state,
    retargetRunner(runner, atTime, { ...options, commandId: issued.commandId }),
  );
}

// ------------------------------------------------------------------ 内部工具

function buildTwoBagRoute(
  current: Vec2,
  options: RetargetOptions,
  bases: Record<BaseId, Vec2>,
  geometry: FieldGeometry,
): ArcPath {
  if (!options.viaBase) {
    throw new RangeError('连续两垒路线必须指定中间垒（viaBase）');
  }
  if (options.viaBase === options.targetBase) {
    throw new RangeError('中间垒不能等于目标垒');
  }
  const via = bases[options.viaBase];
  if (!via) {
    throw new RangeError(`未知的中间垒：${String(options.viaBase)}`);
  }
  if (!(distance(current, via) > 1e-9)) {
    throw new RangeError('当前位置已在中间垒，无法构造连续两垒路线');
  }
  const bandwidth = options.bandwidth ?? 0.3 * geometry.baseDistance;
  return twoBagPath(current, via, bases[options.targetBase], { bandwidth });
}

/** 同一指令身份下，运动内容必须完全一致才算重复提交。 */
function sameBody(a: SimBody, b: SimBody): boolean {
  const kind = bodyKind(a);
  if (kind !== bodyKind(b)) return false;

  if (kind === 'ball') {
    const left = a as BallBody;
    const right = b as BallBody;
    if (left.flight !== right.flight) return false;
    return sameRoll(left.roll, right.roll);
  }
  if (kind === 'runner') {
    const left = a as RunnerBody;
    const right = b as RunnerBody;
    return (
      samePathDescriptor(left.path.descriptor, right.path.descriptor) &&
      left.path.length === right.path.length &&
      left.startTime === right.startTime &&
      left.startProgress === right.startProgress &&
      left.limitProgress === right.limitProgress &&
      JSON.stringify(left.runProfile) === JSON.stringify(right.runProfile) &&
      left.speed === right.speed &&
      left.direction === right.direction &&
      left.command === right.command &&
      left.returning === right.returning &&
      left.returnLimit === right.returnLimit &&
      (left.returnChain?.length ?? 0) === (right.returnChain?.length ?? 0) &&
      left.rollback.length === right.rollback.length &&
      left.traveledSegments.length === right.traveledSegments.length &&
      left.traveledSegments.every((segment, index) => {
        const other = right.traveledSegments[index];
        return (
          segment.stageCommandId === other.stageCommandId &&
          samePathDescriptor(segment.path.descriptor, other.path.descriptor) &&
          Math.abs(segment.path.length - other.path.length) <= 1e-12 &&
          Math.abs(segment.fromProgress - other.fromProgress) <= 1e-12 &&
          Math.abs(segment.toProgress - other.toProgress) <= 1e-12
        );
      })
    );
  }
  const left = a as FielderBody;
  const right = b as FielderBody;
  return (
    left.startTime === right.startTime &&
    left.speed === right.speed &&
    left.startPosition.x === right.startPosition.x &&
    left.startPosition.y === right.startPosition.y &&
    left.target.x === right.target.x &&
    left.target.y === right.target.y &&
    left.movementRevision === right.movementRevision
  );
}

/** 地面分段参数逐项比较，不能只看总时间/总距离。 */
function sameRoll(a: GroundRoll, b: GroundRoll): boolean {
  if (a.distance !== b.distance || a.duration !== b.duration) return false;
  if (a.initialSpeed !== b.initialSpeed) return false;
  if (a.start.x !== b.start.x || a.start.y !== b.start.y) return false;
  if (a.direction.x !== b.direction.x || a.direction.y !== b.direction.y) return false;
  if (a.pieces.length !== b.pieces.length) return false;
  for (let index = 0; index < a.pieces.length; index += 1) {
    const left = a.pieces[index];
    const right = b.pieces[index];
    if (
      left.t0 !== right.t0 ||
      left.s0 !== right.s0 ||
      left.u0 !== right.u0 ||
      left.a !== right.a ||
      left.duration !== right.duration ||
      left.s1 !== right.s1 ||
      left.u1 !== right.u1
    ) {
      return false;
    }
  }
  return true;
}

function bodyKind(body: SimBody): 'ball' | 'runner' | 'fielder' {
  if ('roll' in body) return 'ball';
  if ('path' in body) return 'runner';
  return 'fielder';
}

function findBody(state: AdvanceState, id: string): SimBody | null {
  if (state.ball && state.ball.id === id) return state.ball;
  const runner = state.runners.find((item) => item.id === id);
  if (runner) return runner;
  const fielder = state.fielders.find((item) => item.id === id);
  return fielder ?? null;
}

function replaceOrAppend<T extends { readonly id: string }>(items: readonly T[], body: T): T[] {
  const index = items.findIndex((item) => item.id === body.id);
  if (index < 0) return [...items, body];
  const next = [...items];
  next[index] = body;
  return next;
}

function requireRunner(state: AdvanceState, runnerId: string): RunnerBody {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) {
    throw new RangeError(`找不到跑者：${runnerId}`);
  }
  return runner;
}

function assertRegistered(state: AdvanceState): void {
  const bodies: SimBody[] = [...(state.ball ? [state.ball] : []), ...state.runners, ...state.fielders];
  for (const body of bodies) {
    if (!state.commandLog.includes(body.commandId)) {
      throw new RangeError(
        `未登记的指令身份：${body.commandId}；请通过 issue* 或 commit 提交，不要直接替换数组`,
      );
    }
  }
}

function highestCommandSeq(commandLog: readonly string[]): number {
  let highest = 0;
  for (const id of commandLog) {
    const match = /#(\d+)$/.exec(id);
    if (match) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value) && value > highest) highest = value;
    }
  }
  return highest;
}

function requireId(id: string): string {
  if (typeof id !== 'string' || id.length === 0) {
    throw new RangeError('对象 id 必须是非空字符串');
  }
  return id;
}

function requireCommandId(commandId: string): string {
  if (typeof commandId !== 'string' || commandId.length === 0) {
    throw new RangeError('指令 id 必须是非空字符串');
  }
  return commandId;
}

function requirePathLength(path: ArcPath): number {
  const length = path.length;
  if (!Number.isFinite(length) || !(length > 0)) {
    throw new RangeError(`路径长度无效：${String(length)}`);
  }
  return length;
}

function requireProgress(value: number, length: number, label: string): number {
  requireFinite(value, label);
  if (value < 0 || value > length) {
    throw new RangeError(`${label} 必须在 0–${length} 之间，收到 ${value}`);
  }
  return value;
}

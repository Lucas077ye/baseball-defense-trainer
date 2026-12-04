import type {PositionId} from '../types';
// 模拟配置与参数校验（docs/SIMULATION.md §9）
//
// 内部一律 SI 单位；界面上的 km/h、度在构造配置时换算一次。
// 范围来自验收规范 §9 的参数基线，是界面保护范围，不是运动学结论。

import {
  DEFAULT_FIELD,
  assertFieldGeometry,
  type FieldGeometry,
} from './geometry';
import { degToRad, kmhToMps, requireInRange } from './units';

export interface GroundConfig {
  /** 首次触地速度保留系数 q。 */
  readonly speedRetention: number;
  readonly infieldDecel: number;
  readonly outfieldDecel: number;
  /** 多次弹跳：竖直速度反弹系数（内野/外野训练预设）。缺省表示旧存档，按默认兼容。 */
  readonly infieldBounceRestitution?: number;
  readonly outfieldBounceRestitution?: number;
  /** 每次触地的水平速度保留（摩擦损失）。 */
  readonly infieldBounceRetention?: number;
  readonly outfieldBounceRetention?: number;
  /** 最多连续弹跳次数；0 表示首次触地后直接滚动（旧行为）。 */
  readonly maxBounces?: number;
  /** 竖直反弹速度低于该值时转入减速滚动（m/s）。 */
  readonly minBounceVerticalSpeed?: number;
}

/** 训练预设弹跳参数；旧存档/直接构造配置缺省时不弹跳，保持旧 API 数值。 */
export const DEFAULT_BOUNCE_CONFIG = {
  infieldBounceRestitution: 0.42,
  outfieldBounceRestitution: 0.34,
  infieldBounceRetention: 0.78,
  outfieldBounceRetention: 0.72,
  maxBounces: 4,
  minBounceVerticalSpeed: 1.6,
} as const;

export interface MovementConfig {
  readonly runnerSpeed: number;
  readonly fielderSpeed: number;
  /** 连续两垒曲线的切向幅度（m），默认 0.3·L。 */
  readonly curveBandwidth: number;
}

export interface CatchConfig {
  readonly radius: number;
  readonly maxHeight: number;
}

export interface FlightConfig {
  readonly speed: number;
  readonly horizontalAngle: number;
  readonly launchAngle: number;
  readonly contactHeight: number;
  readonly dragK: number;
}

export interface ThrowConfig {
  readonly outfieldDecayStart?: number;
  readonly outfieldDecayRate?: number;
  readonly positionSpeeds?: Partial<Record<PositionId,number>>;
  readonly anticipateReceiver?: boolean;
  readonly receiverReadyMargin?: number;
  readonly preparedRelay?: boolean;
  readonly decayStart?: number;
  readonly decayRate?: number;
  readonly pitcherSpeed: number;
  readonly otherSpeed: number;
  readonly turnTime: number;
  readonly releaseTime: number;
  readonly receiveTime: number;
}

export interface StealConfig {
  readonly runDelay: number;
  readonly pitchDuration: number;
}

/**
 * 夹杀反复折返训练预设（未校准）。
 *
 * 只在 rules.chaseRunnerId 生效的夹杀中使用；普通跑垒不扣这份体力，
 * 避免把训练预设误当成比赛体能模型。方向真正反转才收转身延迟与较大体力，
 * 同方向继续/停下再走不会重复扣。普通移动按实际弧长小幅消耗。
 */
export interface RundownConfig {
  readonly fatigueEnabled: boolean;
  /** 每次真实反向额外等待时间（秒）。 */
  readonly turnDelay: number;
  /** 每次真实反向扣除的体力（0–1）。 */
  readonly turnStaminaCost: number;
  /** 每米实际移动扣除的体力（0–1/m）。 */
  readonly moveStaminaCost: number;
  /** 体力耗尽时的最低速度比例，保证速度不会被扣到 0 或负数。 */
  readonly minSpeedFactor: number;
  /** 两次真实反向之间的最短间隔（秒），防止自动跑者在阈值附近振荡。 */
  readonly minTurnInterval: number;
  /** 自动夹杀：计划接球总时间相对跑者到垒剩余的提前余量（秒）。 */
  readonly autoThrowMargin: number;
  /** 自动夹杀：低于该距离不做同端短传（米）。 */
  readonly autoMinThrowDistance: number;
}

/** 未校准的训练预设；方向真正反转才生效，速度随体力有下限。 */
export const DEFAULT_RUNDOWN_CONFIG: RundownConfig = {
  fatigueEnabled: true,
  turnDelay: 0.18,
  turnStaminaCost: 0.15,
  moveStaminaCost: 0.002,
  minSpeedFactor: 0.55,
  minTurnInterval: 0.6,
  autoThrowMargin: 0.25,
  autoMinThrowDistance: 4,
};

export interface RecoveryConfig {
  /** 旧存档语义：漏接后的最低等待（s）。新恢复流程改用 pickupTime。 */
  readonly minDelay: number;
  /** 实际接触/拦截后的拾球控球耗时（s）；缺省 0.35。 */
  readonly pickupTime?: number;
}

export interface SimConfig {
  readonly field: FieldGeometry;
  readonly ground: GroundConfig;
  readonly movement: MovementConfig;
  readonly catch: CatchConfig;
  readonly flight: FlightConfig;
  readonly throw: ThrowConfig;
  readonly steal: StealConfig;
  readonly recovery: RecoveryConfig;
  /** 旧档可能缺少；通过 rundownConfigOf 取默认。 */
  readonly rundown?: RundownConfig;
}

export interface SimConfigOverrides {
  readonly field?: Partial<FieldGeometry>;
  readonly ground?: Partial<GroundConfig>;
  readonly movement?: Partial<MovementConfig>;
  readonly catch?: Partial<CatchConfig>;
  readonly flight?: Partial<FlightConfig>;
  readonly throw?: Partial<ThrowConfig>;
  readonly steal?: Partial<StealConfig>;
  readonly recovery?: Partial<RecoveryConfig>;
  readonly rundown?: Partial<RundownConfig>;
}

const BASE_DISTANCE = 27.432;
const CURVE_BANDWIDTH = 0.3 * BASE_DISTANCE;

export const DEFAULT_SIM_CONFIG: SimConfig = {
  field: { baseDistance: BASE_DISTANCE, infieldRadius: 50, outfieldRadius: 110 },
  ground: { speedRetention: 0.6, infieldDecel: 2, outfieldDecel: 1.5 },
  movement: {
    runnerSpeed: 6,
    fielderSpeed: 5,
    curveBandwidth: CURVE_BANDWIDTH,
  },
  catch: { radius: 1, maxHeight: 1.8 },
  flight: {
    speed: kmhToMps(100),
    horizontalAngle: 0,
    launchAngle: degToRad(15),
    contactHeight: 1,
    dragK: 0.006,
  },
  throw: {
    pitcherSpeed: kmhToMps(100),
    otherSpeed: kmhToMps(60),
    turnTime: 0.3,
    releaseTime: 0.3,
    receiveTime: 0.2,
  },
  steal: { runDelay: 0, pitchDuration: 0.5 },
  recovery: { minDelay: 0.35, pickupTime: 0.35 },
  rundown: DEFAULT_RUNDOWN_CONFIG,
};

/** 合并默认值并校验；任何越界或非有限数都抛 RangeError，附带字段路径。 */
export function createSimConfig(overrides: SimConfigOverrides = {}): SimConfig {
  const config: SimConfig = {
    field: { ...DEFAULT_FIELD, ...overrides.field },
    ground: { ...DEFAULT_SIM_CONFIG.ground, ...overrides.ground },
    movement: { ...DEFAULT_SIM_CONFIG.movement, ...overrides.movement },
    catch: { ...DEFAULT_SIM_CONFIG.catch, ...overrides.catch },
    flight: { ...DEFAULT_SIM_CONFIG.flight, ...overrides.flight },
    throw: { ...DEFAULT_SIM_CONFIG.throw, ...overrides.throw },
    steal: { ...DEFAULT_SIM_CONFIG.steal, ...overrides.steal },
    recovery: { ...DEFAULT_SIM_CONFIG.recovery, ...overrides.recovery },
    rundown: { ...DEFAULT_RUNDOWN_CONFIG, ...overrides.rundown },
  };
  return validateSimConfig(config);
}

export function validateSimConfig(config: SimConfig): SimConfig {
  const field = assertFieldGeometry(config.field);
  const minBandwidth = 0.1 * field.baseDistance;
  const maxBandwidth = 0.5 * field.baseDistance;

  return {
    field,
    ground: {
      speedRetention: requireInRange(config.ground.speedRetention, 0, 1, 'ground.speedRetention'),
      infieldDecel: requireInRange(config.ground.infieldDecel, 0.1, 10, 'ground.infieldDecel'),
      outfieldDecel: requireInRange(config.ground.outfieldDecel, 0.1, 10, 'ground.outfieldDecel'),
      ...validateBounce(config.ground),
    },
    movement: {
      runnerSpeed: requireInRange(config.movement.runnerSpeed, 0.5, 12, 'movement.runnerSpeed'),
      fielderSpeed: requireInRange(config.movement.fielderSpeed, 0.5, 12, 'movement.fielderSpeed'),
      curveBandwidth: requireInRange(
        config.movement.curveBandwidth,
        minBandwidth,
        maxBandwidth,
        'movement.curveBandwidth',
      ),
    },
    catch: {
      radius: requireInRange(config.catch.radius, 0.2, 3, 'catch.radius'),
      maxHeight: requireInRange(config.catch.maxHeight, 0.5, 3, 'catch.maxHeight'),
    },
    flight: {
      speed: requireInRange(config.flight.speed, kmhToMps(1), kmhToMps(200), 'flight.speed'),
      horizontalAngle: requireInRange(
        config.flight.horizontalAngle,
        degToRad(-45),
        degToRad(45),
        'flight.horizontalAngle',
      ),
      launchAngle: requireInRange(
        config.flight.launchAngle,
        degToRad(-30),
        degToRad(85),
        'flight.launchAngle',
      ),
      contactHeight: requireInRange(config.flight.contactHeight, 0.1, 2, 'flight.contactHeight'),
      dragK: requireInRange(config.flight.dragK, 0, 0.03, 'flight.dragK'),
    },
    throw: {
      ...validateThrowExtras(config.throw),
      pitcherSpeed: requireInRange(
        config.throw.pitcherSpeed,
        kmhToMps(10),
        kmhToMps(180),
        'throw.pitcherSpeed',
      ),
      otherSpeed: requireInRange(
        config.throw.otherSpeed,
        kmhToMps(10),
        kmhToMps(180),
        'throw.otherSpeed',
      ),
      decayStart: requireInRange(config.throw.decayStart ?? 25, 0, 100, 'throw.decayStart'),
      decayRate: requireInRange(config.throw.decayRate ?? 0, 0, .1, 'throw.decayRate'),
      turnTime: requireInRange(config.throw.turnTime, 0, 3, 'throw.turnTime'),
      releaseTime: requireInRange(config.throw.releaseTime, 0, 3, 'throw.releaseTime'),
      receiveTime: requireInRange(config.throw.receiveTime, 0, 3, 'throw.receiveTime'),
    },
    steal: {
      runDelay: requireInRange(config.steal.runDelay, 0, 5, 'steal.runDelay'),
      pitchDuration: requireInRange(config.steal.pitchDuration, 0.2, 3, 'steal.pitchDuration'),
    },
    recovery: {
      minDelay: requireInRange(config.recovery.minDelay, 0, 10, 'recovery.minDelay'),
      ...(config.recovery.pickupTime !== undefined
        ? { pickupTime: requireInRange(config.recovery.pickupTime, 0, 10, 'recovery.pickupTime') }
        : {}),
    },
    // 旧配置缺省时保持缺省，避免旧档回放悄悄启用新耗时/体力；新准备显式带默认值。
    ...(config.rundown !== undefined ? {rundown: validateRundownConfig(config.rundown)} : {}),
  };
}

/** 夹杀折返训练预设校验；旧档缺省时补默认，不改写历史状态。 */
export function validateRundownConfig(value: unknown): RundownConfig {
  if (value === undefined) return DEFAULT_RUNDOWN_CONFIG;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new RangeError('rundown 配置必须是对象');
  }
  const raw = value as Record<string, unknown>;
  const allowed = new Set([
    'fatigueEnabled', 'turnDelay', 'turnStaminaCost', 'moveStaminaCost',
    'minSpeedFactor', 'minTurnInterval', 'autoThrowMargin', 'autoMinThrowDistance',
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw new RangeError(`未知夹杀训练参数：${key}`);
  }
  if (typeof raw.fatigueEnabled !== 'boolean') throw new RangeError('夹杀体力开关必须是布尔值');
  // beta31 的 rundown 配置没有 auto 两个字段：缺省补默认，旧档仍可读。
  const merged = {...DEFAULT_RUNDOWN_CONFIG, ...raw};
  return {
    fatigueEnabled: raw.fatigueEnabled,
    turnDelay: requireInRange(Number(merged.turnDelay), 0, 3, 'rundown.turnDelay'),
    turnStaminaCost: requireInRange(Number(merged.turnStaminaCost), 0, 0.8, 'rundown.turnStaminaCost'),
    moveStaminaCost: requireInRange(Number(merged.moveStaminaCost), 0, 0.05, 'rundown.moveStaminaCost'),
    minSpeedFactor: requireInRange(Number(merged.minSpeedFactor), 0.2, 1, 'rundown.minSpeedFactor'),
    minTurnInterval: requireInRange(Number(merged.minTurnInterval), 0.1, 3, 'rundown.minTurnInterval'),
    autoThrowMargin: requireInRange(Number(merged.autoThrowMargin), 0, 2, 'rundown.autoThrowMargin'),
    autoMinThrowDistance: requireInRange(Number(merged.autoMinThrowDistance), 0, 20, 'rundown.autoMinThrowDistance'),
  };
}

/**
 * 旧仿真状态/旧配置没有 rundown 字段时按旧语义回放：关闭新增转身耗时与体力。
 * 新建准备/训练会显式写入 rundown 默认值，因此只有旧档走这里。
 */
export function rundownConfigOf(
  source: { readonly rundown?: RundownConfig } | RundownConfig | undefined | null,
): RundownConfig {
  // 旧档/旧配置完全按旧语义：既不扣体力，也不新增转身等待。
  const legacy: RundownConfig = {
    ...DEFAULT_RUNDOWN_CONFIG,
    fatigueEnabled: false,
    turnDelay: 0,
    turnStaminaCost: 0,
    moveStaminaCost: 0,
    minSpeedFactor: 1,
  };
  if (!source) return legacy;
  if ('fatigueEnabled' in source) return {...DEFAULT_RUNDOWN_CONFIG, ...(source as RundownConfig)};
  const configured = (source as {rundown?: RundownConfig}).rundown;
  return configured ? {...DEFAULT_RUNDOWN_CONFIG, ...configured} : legacy;
}

/** 弹跳字段全部可选：缺省不写入，球模型按默认兼容；出现即校验范围。 */
export function validateBounce(ground: GroundConfig): Partial<GroundConfig> {
  const out: Partial<GroundConfig> = {};
  const add = (key: keyof typeof DEFAULT_BOUNCE_CONFIG, min: number, max: number) => {
    const value = ground[key as keyof GroundConfig];
    if (value === undefined) return;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`ground.${key} 必须是有限数字`);
    requireInRange(value, min, max, `ground.${key}`);
    (out as Record<string, number>)[key] = value;
  };
  add('infieldBounceRestitution', 0, 0.95);
  add('outfieldBounceRestitution', 0, 0.95);
  add('infieldBounceRetention', 0, 1);
  add('outfieldBounceRetention', 0, 1);
  add('maxBounces', 0, 8);
  add('minBounceVerticalSpeed', 0, 5);
  if (out.maxBounces !== undefined && !Number.isInteger(out.maxBounces)) throw new RangeError('ground.maxBounces 必须是整数');
  return out;
}

/** 训练预设：给旧配置补上弹跳参数（不改变显式值）。 */
export function trainingGroundConfig(ground: GroundConfig): GroundConfig {
  return { ...DEFAULT_BOUNCE_CONFIG, ...ground };
}

export const THROW_POSITIONS:readonly PositionId[]=['P','C','1B','2B','3B','SS','LF','CF','RF'];export function positionThrowSpeed(config:ThrowConfig,position?:PositionId):number {
 return (position&&config.positionSpeeds?.[position])??(position==='P'?config.pitcherSpeed:config.otherSpeed);
}
export function trainingThrowConfig(config:ThrowConfig):ThrowConfig {
 return {...config,outfieldDecayStart:config.outfieldDecayStart??35,outfieldDecayRate:config.outfieldDecayRate??.04,positionSpeeds:{P:100/3.6,C:75/3.6,'1B':75/3.6,'2B':75/3.6,'3B':75/3.6,SS:75/3.6,LF:60/3.6,CF:60/3.6,RF:60/3.6},anticipateReceiver:true,receiverReadyMargin:.15,preparedRelay:true};
}
export function validateThrowExtras(config:ThrowConfig):Partial<ThrowConfig>{
 if(config.outfieldDecayStart!==undefined)requireInRange(config.outfieldDecayStart,0,100,'外野减速起点');
 if(config.outfieldDecayRate!==undefined)requireInRange(config.outfieldDecayRate,0,.1,'外野减速强度');
 if(config.positionSpeeds!==undefined){
  if(!config.positionSpeeds||typeof config.positionSpeeds!=='object'||Array.isArray(config.positionSpeeds))throw new RangeError('逐位置传速非法');
  for(const [key,value] of Object.entries(config.positionSpeeds)){if(!THROW_POSITIONS.includes(key as PositionId))throw new RangeError('未知传球位置');requireInRange(value,10/3.6,180/3.6,'逐位置传速');}
 }
 for(const key of ['anticipateReceiver','preparedRelay'] as const)if(config[key]!==undefined&&typeof config[key]!=='boolean')throw new RangeError('传球策略开关非法');
 if(config.receiverReadyMargin!==undefined)requireInRange(config.receiverReadyMargin,0,1,'接应准备余量');
 return {...(config.outfieldDecayStart!==undefined?{outfieldDecayStart:config.outfieldDecayStart}:{}),...(config.outfieldDecayRate!==undefined?{outfieldDecayRate:config.outfieldDecayRate}:{}),...(config.positionSpeeds?{positionSpeeds:{...config.positionSpeeds}}:{}),...(config.anticipateReceiver!==undefined?{anticipateReceiver:config.anticipateReceiver}:{}),...(config.preparedRelay!==undefined?{preparedRelay:config.preparedRelay}:{}),...(config.receiverReadyMargin!==undefined?{receiverReadyMargin:config.receiverReadyMargin}:{})};
}

/** Each throw uses the current thrower's position; an infielder relay is not an outfield throw. */
export function throwDecay(config:ThrowConfig,position?:PositionId){
 return position&&['LF','CF','RF'].includes(position)&&config.outfieldDecayStart!==undefined
  ? {decayStart:config.outfieldDecayStart,decayRate:config.outfieldDecayRate??.04}
  : {decayStart:config.decayStart,decayRate:config.decayRate};
}

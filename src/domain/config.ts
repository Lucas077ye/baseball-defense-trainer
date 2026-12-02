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
}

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

export interface RecoveryConfig {
  readonly minDelay: number;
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
  recovery: { minDelay: 3 },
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
    },
  };
}

export const THROW_POSITIONS:readonly PositionId[]=['P','C','1B','2B','3B','SS','LF','CF','RF'];
export function positionThrowSpeed(config:ThrowConfig,position?:PositionId):number {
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

import {planFielders} from '../simulation/tactics';
import {validateFakeReadDelay} from '../simulation/fakeRead';
import {DEFENSE_PRESETS,type DefensePreset} from './defensePresets';
import {runPreset} from '../simulation/runMotion';
// 情景准备与开始（M4-B2 setup 工厂）：UI 只操作 Setup，不手拼 AdvanceState。
//
// 约束：
//   · 准备阶段可修改；startScenario 后冻结，修改原 setup/config 引用不污染会话；
//   · hit 生成自定义出球与 batter（本垒→一垒）；steal 由 P 持球、pitchReady、无 batter；
//   · 垒上跑者从提前离垒开始（recordLeadOff），两垒曲线经过中间垒；
//   · previewHit 只做物理预览，不启动比赛。

import {issueThrowCommand} from '../simulation/throw';
import {returnToBaseAtPause} from '../simulation/returnCommand';
import type {RulesState,RuleBase} from '../simulation/rules';
import { DEFAULT_SIM_CONFIG, validateSimConfig, type SimConfig } from '../domain/config';
import { baseCoordinates, distance as geomDistance, type Vec2, type FieldGeometry } from '../domain/geometry';
import {
  createAdvanceState,
  createFielderBody,
  createRunnerBody,
  type FielderBody,
} from '../simulation/advance';
import { linePath, twoBagPath } from '../simulation/path';
import { ballStateAt, ballStopTime, clampRollToField, createFlyingBall, firstBallBoundary } from '../simulation/ball';
import { createGroundBall } from '../simulation/ball';
import { buildGroundRoll } from '../simulation/motion';
import { startPitchAtPause } from '../simulation/pitch';
import {
  createScenario,
  type BranchRecord,
  type PauseSnapshot,
  type ScenarioMode,
  type ScenarioSession,
} from './scenario';
import type { PositionId } from '../types';

const POSITIONS: readonly PositionId[] = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'];
const BASES = ['home', 'first', 'second', 'third'] as const;
type BaseName = (typeof BASES)[number];

export interface FielderSetup {
  readonly position: PositionId;
  readonly x: number;
  readonly y: number;
  readonly speed?: number;
}

export interface RunnerSetup {
  readonly flyPlan?: 'observe' | 'tag' | 'advance';
  /** 起跑所在垒。 */
  readonly originBase: Exclude<BaseName, 'home'>;
  /** 提前离垒距离（m），0 表示站在垒上。 */
  readonly leadOff: number;
  readonly route: 'direct' | 'twoBag';
  /** 目标垒；twoBag 时为目标为再下一垒。 */
  readonly targetBase: BaseName;
}

export interface HitSetup {
  readonly speed: number;
  readonly launchAngle: number;
  readonly horizontalAngle: number;
  readonly contactHeight: number;
  readonly dragK: number;
}

export interface SetupState {
  readonly autoRunning?: boolean;
  /** 自动夹杀防守：与自动跑垒独立；旧准备缺省按人工传球。 */
  readonly autoRundown?: boolean;
  readonly fakeReadDelay?: number;
  readonly defensePreset?: DefensePreset;
  readonly automaticOuts?: boolean;
  readonly runningDynamics?: boolean;
  readonly pitcherHand?: 'left' | 'right';
  readonly pickoffReaction?: 'return' | 'advance' | 'hold';
  readonly reactionDelay?: number;
  readonly pickoffDiveSpeed?: number;
  readonly name: string;
  readonly mode: ScenarioMode;
  readonly outs: number;
  readonly strikes: number;
  readonly config: SimConfig;
  readonly fielders: readonly FielderSetup[];
  readonly runners: readonly RunnerSetup[];
  readonly hit: HitSetup;
  /** 打者跑垒计划：direct=一垒停（默认），twoBag=连续两垒。 */
  readonly batterRoute: 'direct' | 'twoBag';
  /** 盗垒者 id（对应 fielders 之外由 setup 生成的跑者 id）。 */
  readonly stealingRunnerIds: readonly string[];
}

export function makeSetup(overrides: Partial<SetupState> = {}): SetupState {
  const defaults: SetupState = {
    name: '新情景',
    mode: 'hit',
    autoRundown: true,
    outs: 0,
    strikes: 0,
    config: cloneConfig(DEFAULT_SIM_CONFIG),
    fielders: defaultFielders(overrides.config?.field ?? DEFAULT_SIM_CONFIG.field),
    runners: [],
    batterRoute: 'direct',
    hit: {
      speed: 38,
      launchAngle: (26 * Math.PI) / 180,
      horizontalAngle: 0,
      contactHeight: 1,
      dragK: DEFAULT_SIM_CONFIG.flight.dragK,
    },
    stealingRunnerIds: [],
  };
  return { ...defaults, ...overrides, config: cloneConfig(overrides.config ?? defaults.config) };
}

/**
 * 训练预设外野基线（F=110, R=50）：LF(-32,64), CF(0,75), RF(32,64)。
 * 径向深度按 F/110 缩放并夹在 R+0.25(F-R) 与 F-0.1(F-R) 之间；左右角度固定 ±atan(0.5)。
 * 仅用于新建/显式恢复默认；旧存档与自定义坐标不会被自动缩放。
 */
export function defaultOutfield(field: FieldGeometry = DEFAULT_SIM_CONFIG.field): FielderSetup[] {
  const radius = field.outfieldRadius;
  const infield = field.infieldRadius;
  const gap = radius - infield;
  if (!(gap > 0)) throw new RangeError('外野半径必须大于内野半径');
  const minDepth = infield + 0.25 * gap;
  const maxDepth = radius - 0.1 * gap;
  const scale = radius / 110;
  const baseline: { position: 'LF' | 'CF' | 'RF'; x: number; y: number }[] = [
    { position: 'LF', x: -32, y: 64 },
    { position: 'CF', x: 0, y: 75 },
    { position: 'RF', x: 32, y: 64 },
  ];
  return baseline.map((point) => {
    const rawDepth = Math.hypot(point.x, point.y) * scale;
    const clamped = Math.min(maxDepth, Math.max(minDepth, rawDepth));
    const angle = Math.atan2(point.x, point.y);
    return {
      position: point.position,
      x: Math.sin(angle) * clamped,
      y: Math.cos(angle) * clamped,
    };
  });
}
export function defaultFielders(field: FieldGeometry = DEFAULT_SIM_CONFIG.field): FielderSetup[] {
  const bases = baseCoordinates(field);
  const b = field.baseDistance;
  const toSecond = {
    x: bases.second.x - bases.home.x,
    y: bases.second.y - bases.home.y,
  };
  const length = Math.hypot(toSecond.x, toSecond.y);
  const pitcherDistance = Math.min(18.44, 0.67 * b);
  const pitcher = {
    x: bases.home.x + (toSecond.x / length) * pitcherDistance,
    y: bases.home.y + (toSecond.y / length) * pitcherDistance,
  };
  const midpoint = (a: Vec2, c: Vec2) => ({ x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 });
  const secondShort = midpoint(bases.second, bases.third);
  return [
    { position: 'P', x: pitcher.x, y: pitcher.y },
    { position: 'C', x: bases.home.x, y: bases.home.y - 2 },
    { position: '1B', x: bases.first.x + 1.5, y: bases.first.y },
    { position: '2B', x: midpoint(bases.first, bases.second).x, y: midpoint(bases.first, bases.second).y },
    { position: '3B', x: bases.third.x - 1.5, y: bases.third.y },
    { position: 'SS', x: secondShort.x, y: secondShort.y },
    ...defaultOutfield(field),
  ];
}

export function validateSetup(setup: SetupState): void {
  validateFakeReadDelay(setup.fakeReadDelay);
  if(setup.defensePreset!==undefined&&!DEFENSE_PRESETS.includes(setup.defensePreset))throw new RangeError('守备预设非法');
  if (typeof setup.name !== 'string' || setup.name.trim().length === 0) {
    throw new RangeError('情景名不能为空');
  }
  if(setup.autoRunning!==undefined&&typeof setup.autoRunning!=='boolean')throw new RangeError('自动跑垒开关非法');
  if(setup.autoRundown!==undefined&&typeof setup.autoRundown!=='boolean')throw new RangeError('自动夹杀开关非法');
  if(setup.autoRunning&&!setup.automaticOuts)throw new RangeError('自动跑垒需要开启规则辅助判定');
  if(setup.automaticOuts !== undefined && typeof setup.automaticOuts !== 'boolean')throw new RangeError('自动判定开关非法');
  if(setup.pitcherHand!==undefined&&!['left','right'].includes(setup.pitcherHand))throw new RangeError('投手投球手非法');
  if(setup.runningDynamics!==undefined&&typeof setup.runningDynamics!=='boolean')throw new RangeError('跑垒起减速开关非法');
  if(setup.pickoffDiveSpeed !== undefined && (!Number.isFinite(setup.pickoffDiveSpeed)||setup.pickoffDiveSpeed<2||setup.pickoffDiveSpeed>12))throw new RangeError('扑垒速度需为2–12米/秒');
  if(setup.reactionDelay !== undefined && (!Number.isFinite(setup.reactionDelay)||setup.reactionDelay<0||setup.reactionDelay>2))throw new RangeError('反应延迟需为0–2秒');
  if(setup.pickoffReaction !== undefined && !['return','advance','hold'].includes(setup.pickoffReaction))throw new RangeError('牵制跑者策略非法');
  if(setup.automaticOuts && setup.mode==='hit' && setup.runners.some(r=>r.flyPlan==='tag'&&r.leadOff>0))throw new RangeError('守垒起跑策略需要离垒距离为0');
  if(setup.runners.some(r=>r.flyPlan!==undefined&&!['observe','tag','advance'].includes(r.flyPlan)))throw new RangeError('高飞策略非法');
  if(setup.mode==='pickoff' && (setup.runners.length!==1||!['first','second'].includes(setup.runners[0].originBase)))throw new RangeError('牵制训练首版需要一垒或二垒的一名跑者');
  if (setup.mode !== 'hit' && setup.mode !== 'steal' && setup.mode !== 'pickoff') throw new RangeError('非法模式');
  if (setup.batterRoute !== undefined && setup.batterRoute !== 'direct' && setup.batterRoute !== 'twoBag') {
    throw new RangeError('batterRoute 非法');
  }
  if (!Number.isInteger(setup.outs) || setup.outs < 0 || setup.outs > 2) {
    throw new RangeError('outs 必须是 0–2 的整数');
  }
  if (!Number.isInteger(setup.strikes) || setup.strikes < 0 || setup.strikes > 2) {
    throw new RangeError('strikes 必须是 0–2 的整数');
  }
  if (!Array.isArray(setup.fielders) || setup.fielders.length !== POSITIONS.length) {
    throw new RangeError('必须恰好 9 名守备');
  }
  const positions = new Set<string>();
  for (const fielder of setup.fielders) {
    if (!POSITIONS.includes(fielder.position)) throw new RangeError(`非法守备位置：${fielder.position}`);
    if (positions.has(fielder.position)) throw new RangeError(`重复守备位置：${fielder.position}`);
    positions.add(fielder.position);
    finite(fielder.x, 'fielder.x');
    finite(fielder.y, 'fielder.y');
    if (fielder.speed !== undefined) {
      positive(fielder.speed, 'fielder.speed');
      if (fielder.speed < 0.5 || fielder.speed > 12) throw new RangeError('fielder.speed 超出 0.5–12');
    }
  }
  const bases = new Set<string>();
  for (const runner of setup.runners) {
    if (!['first', 'second', 'third'].includes(runner.originBase)) {
      throw new RangeError('垒上跑者 originBase 非法');
    }
    if (bases.has(runner.originBase)) throw new RangeError(`重复起跑垒：${runner.originBase}`);
    bases.add(runner.originBase);
    finite(runner.leadOff, 'runner.leadOff');
    if (runner.leadOff < 0) throw new RangeError('提前离垒不能为负');
    if (runner.route !== 'direct' && runner.route !== 'twoBag') throw new RangeError('route 非法');
    if (!BASES.includes(runner.targetBase)) throw new RangeError('targetBase 非法');
    if (!nextBase(runner.originBase, runner.route === 'twoBag' ? 2 : 1, runner.targetBase)) {
      throw new RangeError(`目标垒与路线不符：${runner.originBase} → ${runner.targetBase}`);
    }
  }
  if (setup.mode === 'steal' && setup.runners.length === 0 && setup.stealingRunnerIds.length === 0) {
    throw new RangeError('steal 模式至少需要一名垒上跑者');
  }
  if (new Set(setup.stealingRunnerIds).size !== setup.stealingRunnerIds.length) {
    throw new RangeError('盗垒者 id 不能重复');
  }
  for (const id of setup.stealingRunnerIds) {
    if (typeof id !== 'string' || !/^runner[0-9]+$/.test(id)) throw new RangeError('盗垒者 id 非法');
    const index = Number(id.slice(6));
    if (index < 1 || index > setup.runners.length) throw new RangeError('盗垒者不存在：' + id);
  }
  const hit = setup.hit;
  finite(hit.speed, 'hit.speed');
  finite(hit.launchAngle, 'hit.launchAngle');
  finite(hit.horizontalAngle, 'hit.horizontalAngle');
  finite(hit.contactHeight, 'hit.contactHeight');
  finite(hit.dragK, 'hit.dragK');
  if (!(hit.speed > 0 && hit.speed <= 50)) throw new RangeError('hit.speed 超出 0–50 m/s');
  if (hit.horizontalAngle < -Math.PI / 4 || hit.horizontalAngle > Math.PI / 4) throw new RangeError('hit.horizontalAngle 超出 ±45°');
  if (hit.launchAngle < -Math.PI / 6 || hit.launchAngle > (85 * Math.PI) / 180) throw new RangeError('hit.launchAngle 超出 -30–85°');
  if (hit.contactHeight < 0.1 || hit.contactHeight > 2) throw new RangeError('hit.contactHeight 超出 0.1–2 m');
  if (hit.dragK < 0 || hit.dragK > 0.03) throw new RangeError('hit.dragK 超出 0–0.03');
  validateSimConfig(setup.config);
  const geometry = baseCoordinates(setup.config.field);
  for (const runner of setup.runners) {
    const path = runnerPath(runner, geometry, setup.config);
    const bound =
      runner.route === 'twoBag'
        ? geomDistance(
            geometry[runner.originBase],
            geometry[nextBaseName(runner.originBase)],
          )
        : path.length;
    if (runner.leadOff > bound + 1e-9) {
      throw new RangeError(runner.route === 'twoBag' ? '提前离垒超过中间垒弧长' : '提前离垒超过目标垒弧长');
    }
  }
  finite(setup.config.recovery.minDelay, 'recovery.minDelay');
  if (setup.config.recovery.minDelay < 0 || setup.config.recovery.minDelay > 10) {
    throw new RangeError('recovery.minDelay 超出 0–10');
  }
  if (!(hit.speed > 0 && hit.speed <= 50)) throw new RangeError('hit.speed 超出 0–50');
  if (Math.abs(hit.horizontalAngle) > Math.PI / 4) throw new RangeError('hit.horizontalAngle 必须在 ±45° 内');
  if (hit.contactHeight < 0 || hit.contactHeight > 3) throw new RangeError('hit.contactHeight 范围非法');
  if (hit.dragK < 0 || hit.dragK > 0.1) throw new RangeError('hit.dragK 范围非法');
}

/** 只做物理预览：返回轨迹/落点/滚动，不创建会话。 */
export function previewHit(setup: SetupState): {
  readonly flight: { samples: readonly { time: number; position: Vec2 & { z: number } }[]; duration: number } | null;
  readonly landing: Vec2 | null;
  readonly roll: { start: Vec2; rest: Vec2; distance: number; duration: number } | null;
  /** 同一球模型的完整采样：首次飞行 → 弹跳 → 滚动停止。 */
  readonly trajectory: readonly { time: number; position: Vec2 & { z: number } }[];
  readonly stop: Vec2 | null;
  /** 轨迹到达球场边界（首段直接越墙或落地后弹出）。 */
  readonly boundary: boolean;
} {
  validateSetup(setup);
  const ball = buildHitBall(setup);
  const previewRoll = clampRollToField(ball.roll, setup.config.field);
  const stopTime = ballStopTime(ball);
  const boundary = firstBallBoundary(ball, setup.config.field);
  const clipTime = boundary ? Math.min(boundary.time, stopTime) : stopTime;
  const trajectory: { time: number; position: Vec2 & { z: number } }[] = [];
  const step = 1 / 60;
  for (let time = 0; time < clipTime - 1e-9 && trajectory.length < 4000; time += step) {
    const sample = ballStateAt(ball, time);
    trajectory.push({ time, position: { x: sample.position.x, y: sample.position.y, z: sample.height } });
  }
  const final = boundary ? ballStateAt(ball, clipTime) : ballStateAt(ball, stopTime);
  trajectory.push({ time: clipTime, position: { x: final.position.x, y: final.position.y, z: final.height } });
  return {
    flight: ball.flight
      ? {
          samples: ball.flight.samples.map((sample) => ({
            time: sample.time,
            position: { x: sample.position.x, y: sample.position.y, z: sample.position.z },
          })),
          duration: ball.flight.duration,
        }
      : null,
    landing: ball.flight?.landing
      ? { x: ball.flight.landing.position.x, y: ball.flight.landing.position.y }
      : null,
    roll: ball.flight
      ? {
          start: previewRoll.start,
          rest: previewRoll.rest,
          distance: previewRoll.distance,
          duration: previewRoll.duration,
        }
      : null,
    trajectory,
    stop: { x: final.position.x, y: final.position.y },
    boundary: boundary !== null,
  };
}

export function prepareScenario(
  setup: SetupState,
  meta: { readonly id: string; readonly name?: string },
): ScenarioSession {
  validateSetup(setup);
  const config = cloneConfig(setup.config);
  const synced: SimConfig = {
    ...config,
    flight: {
      ...config.flight,
      speed: setup.hit.speed,
      launchAngle: setup.hit.launchAngle,
      horizontalAngle: setup.hit.horizontalAngle,
      contactHeight: setup.hit.contactHeight,
      dragK: setup.hit.dragK,
    },
  };
  const prepared = createAdvanceState({
    field: synced.field,
    paused: true,
    throwConfig: synced.throw,
    pitchConfig: synced.steal,
    catchConfig: synced.catch,
    ...(synced.rundown ? {rundownConfig: synced.rundown} : {}),
    curveBandwidth: synced.movement.curveBandwidth,
    ball: buildHitOrPitchBall(setup, synced),
    ballOwner: setup.mode === 'hit' ? null : 'P',
    fielders: buildFielders(setup, synced),
    runners: buildRunners(setup, synced, setup.stealingRunnerIds),
    ...(setup.autoRunning?{autoRun:{manualIds:[],reasons:{},lastBases:{...initialRules(setup).origins}}}:{}),
    ...(setup.mode!=='pickoff'&&['bunt','wheel','fakeHit','fakeTake'].includes(setup.defensePreset??'')?{buntDefense:{...(setup.fakeReadDelay!==undefined?{readDelay:setup.fakeReadDelay}:{}),...(setup.defensePreset!=='bunt'?{play:setup.defensePreset as 'wheel'|'fakeHit'|'fakeTake'}:{}),outs:setup.outs,occupied:setup.runners.map(r=>r.originBase)}}:{}),
    pitchReady: setup.mode === 'steal',
  });
  return createScenario({
    id: meta.id,
    name: meta.name ?? setup.name,
    mode: setup.mode,
    situation: { outs: setup.outs, strikes: setup.strikes },
    state: setup.automaticOuts || setup.mode === 'pickoff' ? {...prepared,rules:initialRules(setup)} : prepared,
    simConfig: synced,
    setup: cloneSetup(setup),
  });
}

export function startScenario(
  setup: SetupState,
  meta: { readonly id: string; readonly name?: string },
): ScenarioSession {
  const session = prepareScenario(setup, meta);
  const prepared = session.state;
  let started =
    setup.mode === 'hit'
      ? { ...prepared, paused: false, pauseReason: null }
      : setup.mode === 'pickoff' ? startPickoff(prepared,setup) : startPitchAtPause(prepared, { stealingRunnerIds: setup.stealingRunnerIds });
  if(['fakeHit','fakeTake'].includes(setup.defensePreset??'')&&(setup.fakeReadDelay??0)>0)started=planFielders(started);
  return {
    ...session,
    state: started,
    status: 'running',
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state: started,
        status: 'running',
      },
    },
  };
}
function buildFielders(setup: SetupState, config: SimConfig): FielderBody[] {
  return setup.fielders.map((fielder) =>
    createFielderBody({
      id: fielder.position,
      position: fielder.position,
      startPosition: { x: fielder.x, y: fielder.y },
      target: { x: fielder.x, y: fielder.y },
      targetKind: 'auto',
      speed: fielder.speed ?? config.movement.fielderSpeed,
    }),
  );
}

/**
 * 重演准备态编辑：仅 setup 状态，用新的 setup 重建当前准备分支的 initial/config/state/指纹/s0，
 * 保留其它历史分支；不新增分支、不进入 running。
 */
export function updateReplaySetup(
  session: ScenarioSession,
  setup: SetupState,
): { readonly session: ScenarioSession } {
  if (session.status !== 'setup') throw new RangeError('只有重演准备态可以更新准备参数');
  if (!session.setup) throw new RangeError('当前会话缺少初始准备 Setup');
  if (setup.mode !== session.mode) throw new RangeError('重演保持原模式，切换模式请新建情景');
  const branch = session.branches[session.currentBranch];
  if (!branch || branch.status !== 'setup') throw new RangeError('当前分支不是重演准备分支');
  const prepared = prepareScenario(setup, { id: session.id, name: session.name });
  const snapshotId = branch.snapshotIds[0];
  const snapshot: PauseSnapshot = {
    id: snapshotId,
    branchId: branch.id,
    state: prepared.state,
    situation: { ...prepared.situation },
    status: 'setup',
    eventCursor: 0,
    actionCursor: 0,
    endReason: null,
  };
  const updatedBranch: BranchRecord = {
    ...branch,
    initialFingerprint: prepared.initialFingerprint,
    snapshotIds: [snapshotId],
    eventIds: [],
    state: prepared.state,
    situation: { ...prepared.situation },
    status: 'setup',
    endReason: null,
    events: [],
    actions: [],
    setup: cloneSetup(setup),
    config: prepared.config,
    initial: prepared.initial,
  };
  return {
    session: {
      ...session,
      setup: cloneSetup(setup),
      config: prepared.config,
      initial: prepared.initial,
      initialFingerprint: prepared.initialFingerprint,
      state: prepared.state,
      situation: { ...prepared.situation },
      status: 'setup',
      endReason: null,
      events: [],
      actions: [],
      branches: { ...session.branches, [branch.id]: updatedBranch },
      snapshots: { ...session.snapshots, [snapshotId]: snapshot },
    },
  };
}

export interface NextBatterAssignment {
  readonly runnerId: string;
  readonly base: 'first' | 'second' | 'third' | 'score';
}

/**
 * 下一打席：暂停且 batter 已出局、非第三出局时，按人工确认的跑者落点生成新的 setup 分支。
 * 旧分支/历史完整保留；出局数保留、好球清零、守备回到 setup 初始站位、清除旧球/传球/追球。
 */
export function startNextBatter(
  session: ScenarioSession,
  assignments: readonly NextBatterAssignment[],
): { readonly session: ScenarioSession; readonly branchId: string } {
  if (session.mode !== 'hit') throw new RangeError('盗垒训练请新建击球情景，不跨模式延续打席');
  if (session.situation.outs >= 3) throw new RangeError('第三出局后不能进入下一打席；请结束半局');
  if (!['paused', 'ended'].includes(session.status) || !session.state.paused) throw new RangeError('只有暂停或局面结束时才能进入下一打席');
  if (session.state.pendingCatch || session.state.recovery || session.state.throw) {
    throw new RangeError('请先完成当前接球/恢复/传球，再进入下一打席');
  }
  if (!session.setup) throw new RangeError('当前存档缺少准备 Setup，无法进入下一打席');
  const alive = session.state.runners;
  const aliveIds = new Set(alive.map((runner) => runner.id));
  if (assignments.some((item) => !aliveIds.has(item.runnerId))) throw new RangeError('确认了不存在的跑者');
  const byId = new Map(assignments.map((item) => [item.runnerId, item.base]));
  if (byId.size !== assignments.length || assignments.length !== alive.length) {
    throw new RangeError('必须为每位存活跑者确认一个结果');
  }
  const usedBases = new Set<string>();
  for (const runner of alive) {
    const base = byId.get(runner.id);
    if (base === undefined) throw new RangeError(`缺少跑者落点：${runner.id}`);
    if (base === 'score') continue;
    if (!['first', 'second', 'third'].includes(base)) throw new RangeError('跑者落点非法');
    if (usedBases.has(base)) throw new RangeError('两名跑者不能落在同一个垒');
    usedBases.add(base);
  }
  const nextSetup: SetupState = {
    ...cloneSetup(session.setup),
    outs: session.situation.outs,
    strikes: 0,
    fielders: cloneSetup(session.setup).fielders.map((fielder) => ({ ...fielder })),
    runners: assignments
      .filter((item) => item.base !== 'score')
      .map((item) => {
        const originBase = item.base as Exclude<BaseName, 'home'>;
        const target = nextBaseName(originBase) ?? 'home';
        return { originBase, leadOff: 0, route: 'direct' as const, targetBase: target };
      }),
    stealingRunnerIds: [],
  };
  const prepared = prepareScenario(nextSetup, { id: session.id, name: session.name });
  const source = prepared.branches.main;
  const branchId = nextBranchId(session, 'batter');
  const snapshotId = `${branchId}-s0`;
  const snapshot: PauseSnapshot = {
    id: snapshotId,
    branchId,
    state: source.state,
    situation: { ...source.situation },
    status: 'setup',
    eventCursor: 0,
    actionCursor: 0,
    endReason: null,
  };
  const branch: BranchRecord = {
    id: branchId,
    name: `下一打席 ${branchId}`,
    parentBranchId: session.currentBranch,
    forkSnapshotId: null,
    initialFingerprint: prepared.initialFingerprint,
    snapshotIds: [snapshotId],
    eventIds: [],
    state: source.state,
    situation: { ...source.situation },
    status: 'setup',
    endReason: null,
    events: [],
    actions: [],
    setup: cloneSetup(nextSetup),
    config: prepared.config,
    initial: prepared.initial,
  };
  const branches: Record<string, BranchRecord> = {};
  for (const [id, existing] of Object.entries(session.branches)) branches[id] = upgradeBranchConfig(existing, session);
  branches[branchId] = branch;
  const previous = branches[session.currentBranch];
  branches[session.currentBranch] = { ...previous, status: 'ended', endReason: previous.endReason ?? 'manual', actions: [...previous.actions, { id: session.currentBranch + '#a' + (previous.actions.length + 1), time: session.state.time, kind: 'plateAppearanceEnd', payload: { assignments: assignments.map(item => ({ ...item })), runs: assignments.filter(item => item.base === 'score').length } }] };
  return {
    session: {
      ...session,
      setup: cloneSetup(nextSetup),
      config: prepared.config,
      initial: prepared.initial,
      initialFingerprint: prepared.initialFingerprint,
      currentBranch: branchId,
      state: source.state,
      situation: { ...source.situation },
      status: 'setup',
      endReason: null,
      events: [],
      actions: [],
      branches,
      snapshots: { ...session.snapshots, [snapshotId]: snapshot },
    },
    branchId,
  };
}

function nextBranchId(session: ScenarioSession, prefix: string): string {
  let index = Object.keys(session.branches).length + 1;
  let id = `${prefix}-${index}`;
  while (session.branches[id]) {
    index += 1;
    id = `${prefix}-${index}`;
  }
  return id;
}

function upgradeBranchConfig(
  branch: BranchRecord,
  fallback: ScenarioSession,
): BranchRecord {
  return {
    ...branch,
    config: branch.config ?? fallback.config,
    initial: branch.initial ?? fallback.initial,
    setup: branch.setup ?? fallback.setup,
  };
}

/**
 * 一键重演纯入口：以当前会话保存的原始 setup 生成新的 setup 分支（时间 0），
 * 保留原分支/历史；不修改原分支。无 setup 的旧存档明确拒绝。
 */
export function replaySession(
  session: ScenarioSession,
  options: { readonly branchId?: string; readonly name?: string } = {},
): { readonly session: ScenarioSession; readonly branchId: string } {
  if (!session.setup) throw new RangeError('当前存档缺少初始准备 Setup，无法重演');
  if (session.status === 'running') throw new RangeError('请先暂停再重演');
  if (session.setup.mode !== session.mode) throw new RangeError('重演保持原模式，切换模式请新建情景');
  const prepared = prepareScenario(session.setup, { id: session.id, name: session.name });
  const source = prepared.branches.main;
  const branchId = options.branchId ?? nextBranchId(session, 'replay');
  if (session.branches[branchId]) throw new RangeError(`分支已存在：${branchId}`);
  const snapshotId = `${branchId}-s0`;
  const snapshot: PauseSnapshot = {
    id: snapshotId,
    branchId,
    state: source.state,
    situation: { ...source.situation },
    status: 'setup',
    eventCursor: 0,
    actionCursor: 0,
    endReason: null,
  };
  const branch: BranchRecord = {
    id: branchId,
    name: options.name ?? `重演 ${branchId}`,
    parentBranchId: session.currentBranch,
    forkSnapshotId: null,
    initialFingerprint: prepared.initialFingerprint,
    snapshotIds: [snapshotId],
    eventIds: [],
    state: source.state,
    situation: { ...source.situation },
    status: 'setup',
    endReason: null,
    events: [],
    actions: [],
    setup: session.setup,
    config: prepared.config,
    initial: prepared.initial,
  };
  const branches: Record<string, BranchRecord> = {};
  for (const [id, existing] of Object.entries(session.branches)) {
    branches[id] = upgradeBranchConfig(existing, session);
  }
  branches[branchId] = branch;
  return {
    session: {
      ...session,
      setup: session.setup,
      config: prepared.config,
      initial: prepared.initial,
      initialFingerprint: prepared.initialFingerprint,
      currentBranch: branchId,
      state: source.state,
      situation: { ...source.situation },
      status: 'setup',
      endReason: null,
      events: [],
      actions: [],
      branches,
      snapshots: { ...session.snapshots, [snapshotId]: snapshot },
    },
    branchId,
  };
}

/**
 * 从重演准备分支开始：保留所有旧分支，使用（可微调的）setup 新建 running 分支。
 */
export function startReplayBranch(
  session: ScenarioSession,
  setup: SetupState,
  options: { readonly branchId?: string; readonly name?: string } = {},
): { readonly session: ScenarioSession; readonly branchId: string } {
  if (session.status !== 'setup') throw new RangeError('只有准备态分支可以开始');
  if (setup.mode !== session.mode) throw new RangeError('重演保持原模式，切换模式请新建情景');
  const started = startScenario(setup, { id: session.id, name: session.name });
  const source = started.branches.main;
  const branchId = options.branchId ?? nextBranchId(session, 'run');
  if (session.branches[branchId]) throw new RangeError(`分支已存在：${branchId}`);
  const snapshotId = `${branchId}-s0`;
  const snapshot: PauseSnapshot = {
    id: snapshotId,
    branchId,
    state: started.initial,
    situation: { ...started.situation },
    status: 'paused',
    eventCursor: 0,
    actionCursor: 0,
    endReason: null,
  };
  const branch: BranchRecord = {
    id: branchId,
    name: options.name ?? `重演运行 ${branchId}`,
    parentBranchId: session.currentBranch,
    forkSnapshotId: null,
    initialFingerprint: started.initialFingerprint,
    snapshotIds: [snapshotId],
    eventIds: [],
    state: started.state,
    situation: { ...started.situation },
    status: 'running',
    endReason: null,
    events: [],
    actions: [],
    setup: cloneSetup(setup),
    config: started.config,
    initial: started.initial,
  };
  const branches: Record<string, BranchRecord> = {};
  for (const [id, existing] of Object.entries(session.branches)) {
    branches[id] = upgradeBranchConfig(existing, session);
  }
  branches[branchId] = branch;
  return {
    session: {
      ...session,
      setup: cloneSetup(setup),
      config: started.config,
      initial: started.initial,
      initialFingerprint: started.initialFingerprint,
      currentBranch: branchId,
      state: source.state,
      situation: { ...source.situation },
      status: 'running',
      endReason: null,
      events: [],
      actions: [],
      branches,
      snapshots: { ...session.snapshots, [snapshotId]: snapshot },
    },
    branchId,
  };
}

function buildRunners(setup: SetupState, config: SimConfig, stealing: readonly string[]) {
  const base = basePositions(config.field);
  const runners = [] as ReturnType<typeof createRunnerBody>[];
  if (setup.mode === 'hit') {
    const route = setup.batterRoute ?? 'direct';
    if (route === 'direct') {
      const path = linePath(base.home, base.first);
      runners.push(
        createRunnerBody({
          id: 'batter',
          path,
          speed: config.movement.runnerSpeed,
          startProgress: 0,
          limitProgress: path.length,
        }),
      );
    } else {
      const path = twoBagPath(base.home, base.first, base.second, {
        bandwidth: config.movement.curveBandwidth,
      });
      runners.push(
        createRunnerBody({
          id: 'batter',
          path,
          speed: config.movement.runnerSpeed,
          startProgress: 0,
          limitProgress: path.length,
        }),
      );
    }
  }
  setup.runners.forEach((runner, index) => {
    const start = base[runner.originBase];
    const path = runnerPath(runner, base, config);
    const flyHold=setup.automaticOuts && setup.mode==='hit' && setup.outs<2 && setup.hit.launchAngle>10*Math.PI/180;
    const startProgress = runner.leadOff;
    runners.push(
      createRunnerBody({
        id: `runner${index + 1}`,
        path,
        speed: config.movement.runnerSpeed,
        startProgress,
        limitProgress: flyHold && runner.flyPlan==='observe' ? Math.max(startProgress,Math.min(path.length,config.field.baseDistance/2)) : path.length,
        command:
          setup.mode==='pickoff' || (flyHold && runner.flyPlan==='tag') ? 'hold' : setup.mode === 'steal' && !stealing.includes('runner' + (index + 1))
            ? 'hold'
            : 'run',
        recordLeadOff: true,
      }),
    );
    void start;
  });
  return setup.runningDynamics&&setup.mode==='hit'?runners.map(r=>({...r,runProfile:runPreset(r.id==='batter',r.id!=='batter'||setup.batterRoute==='twoBag')})):runners;
}

function runnerPath(
  runner: RunnerSetup,
  base: Record<BaseName, Vec2>,
  config: SimConfig,
) {
  const start = base[runner.originBase];
  if (runner.route === 'direct') {
    return linePath(start, base[runner.targetBase]);
  }
  const middle = nextBaseName(runner.originBase);
  return twoBagPath(start, base[middle], base[runner.targetBase], {
    bandwidth: config.movement.curveBandwidth,
  });
}

function buildHitBall(setup: SetupState) {
  return createFlyingBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    launch: {
      speed: setup.hit.speed,
      launchAngle: setup.hit.launchAngle,
      horizontalAngle: setup.hit.horizontalAngle,
      contactHeight: setup.hit.contactHeight,
      dragK: setup.hit.dragK,
    },
    ground: {
      field: setup.config.field,
      speedRetention: setup.config.ground.speedRetention,
      infieldDecel: setup.config.ground.infieldDecel,
      outfieldDecel: setup.config.ground.outfieldDecel,
      ...(setup.config.ground.maxBounces !== undefined ? { maxBounces: setup.config.ground.maxBounces } : {}),
      ...(setup.config.ground.infieldBounceRestitution !== undefined ? { infieldBounceRestitution: setup.config.ground.infieldBounceRestitution } : {}),
      ...(setup.config.ground.outfieldBounceRestitution !== undefined ? { outfieldBounceRestitution: setup.config.ground.outfieldBounceRestitution } : {}),
      ...(setup.config.ground.infieldBounceRetention !== undefined ? { infieldBounceRetention: setup.config.ground.infieldBounceRetention } : {}),
      ...(setup.config.ground.outfieldBounceRetention !== undefined ? { outfieldBounceRetention: setup.config.ground.outfieldBounceRetention } : {}),
      ...(setup.config.ground.minBounceVerticalSpeed !== undefined ? { minBounceVerticalSpeed: setup.config.ground.minBounceVerticalSpeed } : {}),
    },
  });
}

function buildHitOrPitchBall(setup: SetupState, config: SimConfig) {
  if (setup.mode === 'hit') return buildHitBall(setup);
  const pitcher = setup.fielders.find((fielder) => fielder.position === 'P')!;
  return createGroundBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    roll: buildGroundRoll({
      start: { x: pitcher.x, y: pitcher.y },
      direction: { x: 0, y: 1 },
      initialSpeed: 0,
      decels: [config.ground.infieldDecel],
    }),
  });
}

function basePositions(field: FieldGeometry): Record<BaseName, Vec2> {
  return baseCoordinates(field);
}

function nextBaseName(base: BaseName): BaseName {
  const index = BASES.indexOf(base);
  return BASES[(index + 1) % 4];
}

function nextBase(origin: BaseName, steps: number, target: BaseName): boolean {
  let current = origin;
  for (let count = 0; count < steps; count += 1) current = nextBaseName(current);
  return current === target;
}



function cloneSetup(setup: SetupState): SetupState {
  return JSON.parse(JSON.stringify(setup)) as SetupState;
}

function cloneConfig(config: SimConfig): SimConfig {
  return JSON.parse(JSON.stringify(config)) as SimConfig;
}

function finite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`${label} 必须是有限数字`);
}

function positive(value: number, label: string): void {
  finite(value, label);
  if (value <= 0) throw new RangeError(`${label} 必须大于 0`);
}

export type { BaseName };

function initialRules(setup:SetupState):RulesState {
 const origins:Record<string,RuleBase>={},forces:Record<string,RuleBase>={},flyPlans:RulesState['flyPlans']={};
 if(setup.mode==='hit')origins.batter='home';setup.runners.forEach((r,i)=>{origins['runner'+(i+1)]=r.originBase;flyPlans['runner'+(i+1)]=r.flyPlan??'advance';});
 if(setup.mode==='hit'){forces.batter='first';let linked=true;for(const base of ['first','second','third'] as const){const id=Object.keys(origins).find(id=>origins[id]===base);if(!id)linked=false;if(id&&linked)forces[id]=nextBaseName(base);}}
 return {enabled:true,mode:setup.mode,origins,forces,flyPlans,completedForces:[],retouch:{},caughtAir:false,chaseRunnerId:setup.mode==='pickoff'?'runner1':null,autoRundown:setup.autoRundown===true,rundownManual:false,pendingOut:null};
}
export function startPickoff(prepared:ReturnType<typeof createAdvanceState>,setup:SetupState){
 const base=setup.runners[0].originBase;let state=prepared;const reaction=setup.pickoffReaction??'return';
 if(reaction==='return'&&setup.runners[0].leadOff>0){state=returnToBaseAtPause(state,'runner1',base);state={...state,runners:state.runners.map(r=>({...r,speed:setup.pickoffDiveSpeed??r.speed,startTime:state.time+(setup.reactionDelay??.2)}))};}
 if(reaction==='advance')state={...state,runners:state.runners.map(r=>({...r,command:'run' as const,startTime:state.time+(setup.reactionDelay??.2)}))};
 return issueThrowCommand(state,{receiverId:base==='first'?'1B':'SS',receivePoint:baseCoordinates(state.field)[base],timing:{turnTime:state.throwConfig.turnTime*(base==='first'&&setup.pitcherHand==='left'?.5:1)}});
}

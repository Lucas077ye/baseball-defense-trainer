import {planFielders} from '../simulation/tactics';
import {nextRunProfile} from '../simulation/advance';
// 情景/会话（M4-B2）：模式、局面、事件、暂停快照与分支历史。
//
// 原则：
//   · 只通过既有产品 API 修改状态；UI 不直接改 state；
//   · 每次暂停（手动或自动事件）记录一个不可变快照；
//   · 回退到历史快照继续时创建新分支，原分支记录不变；
//   · resume 走 resumeSimulation，不允许绕过 pendingCatch；
//   · 出局/结束只在暂停时确认；第三出局 ended 不可继续、切分支不复活；
//   · 指标按跑者真实已走距离/事件时间计算，缺数据返回 null 与原因。

import {findRuleOut,settleRules,planRundown} from '../simulation/rules';
import {applyRundownTurn, applyRundownWait, clearRundown, rundownEnds, rundownThrowOption, startRundown, type RundownThrowOption} from '../simulation/rundown';
import {baseCoordinates,distance} from '../domain/geometry';
import {nextCommandId,commit,recordTraveledSegment, resumeSimulation, runnerPositionAt, runnerProgressAt, type AdvanceEvent, type AdvanceState } from '../simulation/advance';
import { advanceTo } from '../simulation/drive';
import { startPitchAtPause } from '../simulation/pitch';
import { basesOnPath } from '../simulation/pathBases';
import { chainLength, fielderPositionAt, rollbackAt, truncateChain, type RunnerBody } from '../simulation/advance';
import { collectCandidates } from '../simulation/timeline';
import { findVisitedBases } from '../simulation/visitedBases';
import { compareArrival, type ArrivalComparison } from '../simulation/arrival';
import { DEFAULT_SIM_CONFIG, type SimConfig } from '../domain/config';
import {startPickoff,type SetupState} from './setup';
import { continueAtPause, holdAtPause, retargetToBase, stopAtNextBase } from '../simulation/runnerControl';
import { returnToBaseAtPause, resumeReturnAtPause } from '../simulation/returnCommand';
import { scheduleThrowAtPause, setFielderTargetAtPause } from '../simulation/tacticalCommands';
import { decideCatch } from '../simulation/catch';
import type { Vec2 } from '../domain/geometry';

export type ScenarioStatus = 'setup' | 'running' | 'paused' | 'ended';
export type EndReason = 'thirdOut' | 'manual';
export type ScenarioMode = 'hit' | 'steal' | 'pickoff';

export interface Situation {
  readonly outs: number;
  readonly strikes: number;
}

export interface ScenarioConfig {
  readonly sim: SimConfig;
  readonly curveBandwidth: number;
}

export interface ActionRecord {
  readonly id: string;
  readonly time: number;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
}

export interface PauseSnapshot {
  readonly id: string;
  readonly branchId: string;
  readonly state: AdvanceState;
  readonly situation: Situation;
  readonly status: ScenarioStatus;
  readonly eventCursor: number;
  readonly actionCursor: number;
  readonly endReason: EndReason | null;
}

export interface ScenarioEvent {
  readonly id: string;
  readonly kind: string;
  readonly time: number;
  readonly entityId: string;
  readonly commandId: string;
}

export interface BranchRecord {
  readonly id: string;
  readonly name: string;
  readonly parentBranchId: string | null;
  readonly forkSnapshotId: string | null;
  readonly initialFingerprint: string;
  readonly snapshotIds: readonly string[];
  readonly eventIds: readonly string[];
  readonly state: AdvanceState;
  readonly situation: Situation;
  readonly status: ScenarioStatus;
  readonly endReason: EndReason | null;
  readonly actions: readonly ActionRecord[];
  readonly events: readonly ScenarioEvent[];
  /** 保存完整准备 Setup，供重启/回退准备态使用。 */
  readonly setup?: SetupState;
  /** 本分支自己的初始配置/状态；旧档缺失时回退会话顶层。 */
  readonly config?: ScenarioConfig;
  readonly initial?: AdvanceState;
}

export interface ScenarioSession {
  readonly id: string;
  readonly name: string;
  readonly mode: ScenarioMode;
  readonly situation: Situation;
  readonly config: ScenarioConfig;
  readonly initial: AdvanceState;
  readonly initialFingerprint: string;
  readonly snapshots: Readonly<Record<string, PauseSnapshot>>;
  readonly branches: Readonly<Record<string, BranchRecord>>;
  readonly currentBranch: string;
  readonly state: AdvanceState;
  readonly status: ScenarioStatus;
  readonly endReason: EndReason | null;
  readonly actions: readonly ActionRecord[];
  readonly events: readonly ScenarioEvent[];
  /** 保存完整准备 Setup，供重启/回退准备态使用。 */
  readonly setup?: SetupState;
}

export function createScenario(input: {
  readonly id: string;
  readonly name: string;
  readonly mode: ScenarioMode;
  readonly situation: Situation;
  readonly state: AdvanceState;
  readonly simConfig?: SimConfig;
  readonly setup?: SetupState;
}): ScenarioSession {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.id)) throw new RangeError('情景 id 非法');
  if (input.mode !== 'hit' && input.mode !== 'steal' && input.mode !== 'pickoff') throw new RangeError('非法模式');
  validateSituation(input.situation);
  if (input.mode === 'hit') {
    if (!input.state.runners.some((runner) => runner.id === 'batter')) {
      throw new RangeError('hit 模式必须有打者跑者 batter');
    }
    if (!input.state.ball) throw new RangeError('hit 模式必须有球');
  } else if (input.state.runners.some((runner) => runner.id === 'batter')) {
    throw new RangeError('steal 模式不能有打者跑者');
  }
  const config = freezeConfig(input.state, input.simConfig);
  const fingerprint = fingerprintOf(input.mode, input.situation, config, input.state);
  const status: ScenarioStatus = input.state.paused ? 'paused' : 'running';
  const snap: PauseSnapshot = {
    id: 's0',
    branchId: 'main',
    state: input.state,
    situation: { ...input.situation },
    status,
    eventCursor: 0,
    actionCursor: 0,
    endReason: null,
  };
  const branch: BranchRecord = {
    id: 'main',
    name: '初始分支',
    parentBranchId: null,
    forkSnapshotId: null,
    initialFingerprint: fingerprint,
    snapshotIds: ['s0'],
    eventIds: [],
    state: input.state,
    situation: { ...input.situation },
    status,
    endReason: null,
    events: [],
    actions: [],
    config,
    initial: input.state,
    setup: input.setup,
  };
  return {
    id: input.id,
    name: input.name,
    mode: input.mode,
    situation: { ...input.situation },
    config,
    initial: input.state,
    initialFingerprint: fingerprint,
    snapshots: { s0: snap },
    branches: { main: branch },
    currentBranch: 'main',
    state: input.state,
    status,
    endReason: null,
    events: [],
    actions: [],
    setup: input.setup,
  };
}

export function snapshotOf(session: ScenarioSession): PauseSnapshot | null {
  const branch = session.branches[session.currentBranch];
  const id = branch.snapshotIds[branch.snapshotIds.length - 1];
  return id && session.snapshots[id] ? session.snapshots[id] : null;
}

/** 暂停：记录快照；同一时刻/原因/事件游标的重复暂停不新增。 */
export function pauseSession(
  session: ScenarioSession,
  reason: AdvanceState['pauseReason'] = 'manual',
): ScenarioSession {
  if (session.status === 'ended') throw new RangeError('已结束的情景不能暂停');
  if (session.status === 'paused' && session.state.paused) return session;
  const state = { ...session.state, paused: true, pauseReason: reason };
  return recordPause(session, state, 'paused', reason);
}

/** 恢复：必须走 resumeSimulation；pendingCatch 时拒绝，不能绕过决策。 */
export function resumeSession(session: ScenarioSession): ScenarioSession {
  if (session.status === 'ended') throw new RangeError('已结束的情景不能继续');
  if (session.state.pendingCatch) throw new RangeError('有待处理的接球决策，不能直接恢复');
  if (!session.state.paused) throw new RangeError('当前未暂停，无需恢复');
  const branch = session.branches[session.currentBranch];
  const preparing = branch.forkSnapshotId === 's0' || branch.id === 'main';
  let state: AdvanceState;
  if(session.mode==='pickoff' && session.setup && session.state.time===0 && !session.state.throw && session.state.ballOwner==='P') {
    state=startPickoff(session.state,session.setup);
  } else if (
    preparing &&
    session.setup &&
    session.setup.mode === 'steal' &&
    session.state.pitchReady &&
    session.state.pitch === null
  ) {
    state = startPitchAtPause(session.state, {
      stealingRunnerIds: session.setup.stealingRunnerIds,
    });
  } else {
    state = resumeSimulation(session.state);
  }
  return {
    ...session,
    state,
    status: 'running',
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state,
        status: 'running',
      },
    },
  };
}

/** 推进：暂停中明确报错（必须先 resume）。 */
export function advanceSession(session: ScenarioSession, until: number): ScenarioSession {
  if (session.status === 'ended') throw new RangeError('已结束的情景不能推进');
  if (session.status === 'paused' || session.state.paused) {
    throw new RangeError('暂停中不能推进，请先 resume');
  }
  const result = advanceTo(session.state, until);
  const events = collectEvents(session.events, result.registered, result.pause?.pauseEvents ?? []);
  const status: ScenarioStatus = result.pause ? 'paused' : 'running';
  const next: ScenarioSession = {
    ...session,
    state: result.state,
    status,
    events,
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state: result.state,
        status,
        events,
        eventIds: events.map((event) => event.id),
      },
    },
  };
  let resolved=next;
  if(resolved.state.rules?.enabled){
    const state=settleRules(resolved.state);resolved=replaceRuleState(resolved,state);
    const out=state.rules?.pendingOut??(result.pause?findRuleOut(state,state.time):null);
    if(out){resolved=replaceRuleState(resolved,{...state,paused:true,pauseReason:'autoOut',rules:{...state.rules!,pendingOut:null}});resolved={...resolved,status:'paused'};resolved=recordRunnerOut(resolved,out.runnerId,out.reason);return recordPause(resolved,resolved.state,resolved.status,resolved.state.pauseReason);}
  }
  const pauseReason = result.pause ? (result.pause.reason === 'recoveryContact' ? 'manual' : result.pause.reason) : null;
  return result.pause ? recordPause(resolved, resolved.state, resolved.status, pauseReason) : resolved;
}

export type ScenarioCommand =
  | { readonly kind: 'runnerAuto'; readonly runnerId: string }
  | { readonly kind: 'hold'; readonly runnerId: string }
  | { readonly kind: 'continue'; readonly runnerId: string }
  | { readonly kind: 'stopAtNextBase'; readonly runnerId: string }
  | { readonly kind: 'retarget'; readonly runnerId: string; readonly base: 'home' | 'first' | 'second' | 'third'; readonly route: 'direct' | 'twoBag' }
  | { readonly kind: 'return'; readonly runnerId: string; readonly base: 'home' | 'first' | 'second' | 'third' }
  | { readonly kind: 'fielderAuto'; readonly fielderId: string }
  | { readonly kind: 'fielderTarget'; readonly fielderId: string; readonly target: Vec2 }
  | { readonly kind: 'rundownAuto'; readonly enabled: boolean }
  | { readonly kind: 'throw'; readonly receiverId: string; readonly receivePoint: Vec2; readonly throwerMoveTarget?: Vec2 }
  | { readonly kind: 'catch'; readonly opportunityId: string; readonly fielderId: string; readonly result: 'catch' | 'drop' };

/** 战术修改：明确的命令联合类型，dispatch 到既有产品入口。 */
export function applyScenarioCommand(
  session: ScenarioSession,
  command: ScenarioCommand,
): ScenarioSession {
  if (session.status !== 'paused' || !session.state.paused) {
    throw new RangeError('战术修改只能在暂停时进行');
  }
  const state = settleRules(session.state);
  if('runnerId' in command && state.rules?.retouch[command.runnerId] && (command.kind==='retarget'||(command.kind==='return'&&command.base!==state.rules.retouch[command.runnerId])))throw new RangeError('接杀后必须先回原垒完成返垒');
  let next: AdvanceState;
  switch (command.kind) {
    case 'runnerAuto':
      if(!state.autoRun||!state.runners.some(r=>r.id===command.runnerId))throw new RangeError('当前未启用自动跑垒或跑者不存在');
      next={...state,autoRun:{...state.autoRun,manualIds:state.autoRun.manualIds.filter(id=>id!==command.runnerId),reasons:{...state.autoRun.reasons,[command.runnerId]:'已恢复自动，继续后评估'}}};
      break;
    case 'hold':
      next = holdAtPause(state, command.runnerId);
      break;
    case 'continue':
      if (state.runners.find((item) => item.id === command.runnerId)?.returning) {
        const runner = state.runners.find((item) => item.id === command.runnerId);
        if (runner?.command === 'hold') {
          next = resumeReturnAtPause(state, command.runnerId);
          break;
        }
      }
      next = continueAtPause(state, command.runnerId);
      break;
    case 'stopAtNextBase':
      next = stopAtNextBase(state, command.runnerId);
      break;
    case 'retarget':
      next = retargetToBase(state, command.runnerId, command.base, command.route);
      break;
    case 'return':
      next = returnToBaseAtPause(state, command.runnerId, command.base);
      break;
    case 'fielderAuto': {
      const f=state.fielders.find(f=>f.id===command.fielderId);
      if(!f)throw new RangeError('找不到守备');
      next=setFielderTargetAtPause(state,f.id,fielderPositionAt(f,state.time));
      next={...next,fielders:next.fielders.map(item=>item.id===f.id?{...item,targetKind:'auto' as const,reason:'auto:restored'}:item)};
      break;
    }
    case 'fielderTarget':
      next = setFielderTargetAtPause(state, command.fielderId, command.target);
      break;
    case 'rundownAuto':
      if (!state.rules?.enabled) throw new RangeError('规则辅助未启用，不能恢复自动夹杀');
      next = {
        ...state,
        rules: {
          ...state.rules,
          autoRundown: command.enabled,
          ...(command.enabled ? {rundownManual: false} : {rundownManual: true}),
        },
      };
      break;
    case 'throw':
      next = scheduleThrowAtPause(state, {
        receiverId: command.receiverId,
        receivePoint: command.receivePoint,
        throwerMoveTarget: command.throwerMoveTarget,
      });
      break;
    case 'catch':
      next = decideCatch(state, {
        opportunityId: command.opportunityId,
        fielderId: command.fielderId,
        result: command.result,
        recoveryMinDelay: session.config.sim.recovery.minDelay,
        recoveryPickupTime: session.config.sim.recovery.pickupTime,
      });
      break;
    default:
      throw new RangeError('未知战术命令');
  }
  // 夹杀中手动反向/继续使用与自动跑者相同的转身体力入口；同方向重复操作不扣。
  if('runnerId' in command&&state.rules?.chaseRunnerId===command.runnerId&&(command.kind==='return'||command.kind==='retarget')){
    const ends=rundownEnds(state,command.runnerId);
    const direction:1|-1=command.base===ends.back?-1:1;
    next=applyRundownTurn(next,command.runnerId,direction,state.time);
  }
  // hold/continue/改目标不能取消尚未完成的转身等待。
  if('runnerId' in command&&state.rules?.chaseRunnerId===command.runnerId){
    next=applyRundownWait(next,command.runnerId,state.time);
  }
  if(state.autoRun&&'runnerId' in command&&command.kind!=='runnerAuto')next={...next,autoRun:{...next.autoRun!,manualIds:[...new Set([...state.autoRun.manualIds,command.runnerId])],reasons:{...next.autoRun!.reasons,[command.runnerId]:'用户手动安排'}}};
  // 非夹杀牵制保留扑垒速度；夹杀期间速度只由体力基准统一决定，不能被再次覆盖。
  if(session.mode==='pickoff' && (command.kind==='return'||command.kind==='retarget') && !state.rules?.rundownStarted){
    const speed=command.kind==='return' ? session.setup?.pickoffDiveSpeed??session.config.sim.movement.runnerSpeed : session.config.sim.movement.runnerSpeed;
    next={...next,runners:next.runners.map(r=>r.id===command.runnerId?{...r,speed}:r)};
  }
  if (next.time !== state.time) throw new RangeError('战术命令不能改变模拟时刻');
  // 用户主动传球/改持球者目标即接管本次夹杀防守；跑者指令不连带关闭守备自动。
  if(state.rules?.chaseRunnerId&&command.kind==='throw'&&next.rules)next={...next,rules:{...next.rules,rundownManual:true}};
  if(command.kind==='fielderTarget'&&command.fielderId===state.ballOwner&&next.rules)next={...next,rules:{...next.rules,chaseRunnerId:null,rundownManual:true}};
  if(command.kind==='fielderTarget'||command.kind==='fielderAuto')next=next.rules?.chaseRunnerId?planRundown(next,next.time):planFielders(next);
  const action = buildAction(session, command, state, next);
  const updated:ScenarioSession = {
    ...session,
    state: next,
    actions: [...session.actions, action],
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state: next,
        actions: [...session.branches[session.currentBranch].actions, action],
      },
    },
  };
  return command.kind==='catch' ? command.result==='catch' ? applyCaughtBallRules(updated) : releaseFlyObservation(updated) : updated;
}

function buildAction(
  session: ScenarioSession,
  command: ScenarioCommand,
  before: AdvanceState,
  after: AdvanceState,
): ActionRecord {
  const branchId = session.currentBranch;
  const id = branchId + '#a' + (session.actions.length + 1);
  const base = { id, time: before.time };
  switch (command.kind) {
    case 'throw':
      return {
        ...base,
        kind: 'throw',
        payload: {
          receiverId: command.receiverId,
          receivePoint: command.receivePoint,
          plan: after.throw ? { ...after.throw.plan } : null,
          throwerId: after.throw?.throwerId ?? null,
        },
      };
    case 'catch':
      return {
        ...base,
        kind: command.result === 'catch' ? 'catch' : 'drop',
        payload: {
          fielderId: command.fielderId,
          opportunityId: command.opportunityId,
          result: command.result,
        },
      };
    case 'retarget':
      return { ...base, kind: command.kind, payload: { runnerId: command.runnerId, base: command.base, route: command.route } };
    case 'return':
      return { ...base, kind: command.kind, payload: { runnerId: command.runnerId, base: command.base } };
    case 'fielderAuto':
      return {...base,kind:command.kind,payload:{fielderId:command.fielderId}};
    case 'fielderTarget':
      return { ...base, kind: command.kind, payload: { fielderId: command.fielderId, target: command.target } };
    case 'rundownAuto':
      return { ...base, kind: command.kind, payload: { enabled: command.enabled } };
    default:
      return { ...base, kind: command.kind, payload: { runnerId: 'runnerId' in command ? command.runnerId : null } };
  }
}

/** 出局确认：只在暂停时；第三出局 ended，不可继续。 */
export function recordOut(session: ScenarioSession): ScenarioSession {
  if (session.status !== 'paused') throw new RangeError('出局只能在暂停时确认');
  const outs = session.situation.outs + 1;
  if (outs > 3) throw new RangeError('比赛已结束（outs=3），不能继续记出局');
  const ended = outs === 3;
  const state = ended
    ? { ...session.state, paused: true, pauseReason: 'manual' as const }
    : session.state;
  const status: ScenarioStatus = ended ? 'ended' : 'paused';
  const endReason: EndReason | null = ended ? 'thirdOut' : null;
  return {
    ...session,
    situation: { ...session.situation, outs },
    state,
    status,
    endReason,
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state,
        situation: { ...session.situation, outs },
        status,
        endReason,
      },
    },
  };
}

/** 回退到历史暂停点并继续：创建新分支，原分支不变。 */
export type RunnerOutReason = 'force' | 'tag' | 'catch' | 'appeal';

/**
 * 指定跑者人工确认出局：仅暂停时；停在当前真实位置并保留灰色记录；
 * outs +1，第三出局 ended；出局者从活动跑者移除，后续不再产生其事件。
 */
export function recordRunnerOut(
  session: ScenarioSession,
  runnerId: string,
  reason: RunnerOutReason,
): ScenarioSession {
  if (session.status !== 'paused' || !session.state.paused) {
    throw new RangeError('指定跑者出局只能在暂停时确认');
  }
  if (!['force','tag','catch','appeal'].includes(reason)) throw new RangeError('出局原因必须是 force 或 tag');
  const runner = session.state.runners.find((item) => item.id === runnerId);
  if (!runner) {
    if ((session.state.outRunners ?? []).some((item) => item.runnerId === runnerId)) {
      throw new RangeError('该跑者已出局');
    }
    throw new RangeError(`找不到跑者：${runnerId}`);
  }
  const outs = session.situation.outs + 1;
  if (outs > 3) throw new RangeError('outs 不能超过 3');
  const ended = outs === 3;
  const position = runnerPositionAt(runner, session.state.time);
  const record = {
    runnerId,
    time: session.state.time,
    reason,
    position: { x: position.x, y: position.y },
    runner,
    distance: walkedDistance(session.state, runner),
  };
  const action: ActionRecord = {
    id: session.currentBranch + '#a' + (session.actions.length + 1),
    time: session.state.time,
    kind: 'runnerOut',
    payload: { runnerId, reason, time: session.state.time, position: record.position, distance: record.distance },
  };
  let state: AdvanceState = {
    ...session.state,
    runners: session.state.runners.filter((item) => item.id !== runnerId),
    outRunners: [...(session.state.outRunners ?? []), record],
    paused: true,
    pauseReason: ended ? 'manual' : session.state.pauseReason,
  };
  // 被夹跑者出局后，立即清理当次两端轮转与旧追击目标，不把上一段路线留到下一打席。
  if (state.rules?.chaseRunnerId === runnerId) state = clearRundown(state, runnerId);
  const status: ScenarioStatus = ended ? 'ended' : 'paused';
  const endReason: EndReason | null = ended ? 'thirdOut' : null;
  return {
    ...session,
    situation: { ...session.situation, outs },
    state,
    status,
    endReason,
    actions: [...session.actions, action],
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state,
        situation: { ...session.situation, outs },
        status,
        endReason,
        actions: [...session.branches[session.currentBranch].actions, action],
      },
    },
  };
}
export function revertToSnapshot(
  session: ScenarioSession,
  snapshotId: string,
  name: string,
  branchId?: string,
): ScenarioSession {
  if (session.status !== 'paused' && session.status !== 'ended') throw new RangeError('回退只能在暂停或结束复盘时进行');
  const snapshot = session.snapshots[snapshotId];
  if (!snapshot) throw new RangeError(`快照不存在：${snapshotId}`);
  if (snapshot.status === 'ended') throw new RangeError('不能从已结束快照复活分支');
  const sourceBranch = session.branches[snapshot.branchId];
  if (!sourceBranch) throw new RangeError('快照所属分支不存在');
  const id = branchId ?? `b${Object.keys(session.branches).length + 1}`;
  if (session.branches[id]) throw new RangeError(`分支已存在：${id}`);
  const events = sourceBranch.events.slice(0, snapshot.eventCursor);
  const snapshotIndex = sourceBranch.snapshotIds.indexOf(snapshotId);
  const inherited = sourceBranch.snapshotIds.slice(0, snapshotIndex + 1);
  const branch: BranchRecord = {
    id,
    name,
    parentBranchId: sourceBranch.id,
    forkSnapshotId: snapshotId,
    initialFingerprint: sourceBranch.initialFingerprint ?? session.initialFingerprint,
    snapshotIds: inherited,
    eventIds: events.map((event) => event.id),
    actions: sourceBranch.actions.slice(0, snapshot.actionCursor),
    state: snapshot.state,
    situation: snapshot.situation,
    status: snapshot.status,
    endReason: snapshot.endReason,
    events,
    config: sourceBranch.config ?? session.config,
    initial: sourceBranch.initial ?? session.initial,
    setup: sourceBranch.setup ?? session.setup,
  };
  return {
    ...session,
    situation: snapshot.situation,
    state: snapshot.state,
    status: snapshot.status,
    endReason: snapshot.endReason,
    events,
    actions: branch.actions,
    branches: { ...session.branches, [id]: branch },
    currentBranch: id,
    config: branch.config ?? session.config,
    initial: branch.initial ?? session.initial,
    initialFingerprint: branch.initialFingerprint ?? session.initialFingerprint,
    setup: branch.setup ?? session.setup,
  };
}

/** 从当前状态创建新分支（保留 parent/fork 引用）。 */
/** 主动结束情景：仅在暂停时；ended 保留复盘。 */
export function endScenario(session: ScenarioSession): ScenarioSession {
  if (session.status !== 'paused' || !session.state.paused) {
    throw new RangeError('只能在暂停时结束情景');
  }
  const state = { ...session.state, paused: true };
  return {
    ...session,
    state,
    status: 'ended',
    endReason: 'manual',
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...session.branches[session.currentBranch],
        state,
        status: 'ended',
        endReason: 'manual',
      },
    },
  };
}

export function forkBranch(session: ScenarioSession, name: string, id?: string): ScenarioSession {
  if (session.status !== 'paused') throw new RangeError('分叉只能在暂停时进行');
  const snapshot = snapshotOf(session);
  const snapshotId = snapshot?.id ?? 's0';
  const branchId = id ?? `b${Object.keys(session.branches).length + 1}`;
  if (session.branches[branchId]) throw new RangeError(`分支已存在：${branchId}`);
  const branch: BranchRecord = {
    id: branchId,
    name,
    parentBranchId: session.currentBranch,
    forkSnapshotId: snapshotId,
    initialFingerprint: session.initialFingerprint,
    snapshotIds: [...session.branches[session.currentBranch].snapshotIds],
    eventIds: session.events.map((event) => event.id),
    state: session.state,
    situation: { ...session.situation },
    status: session.status,
    endReason: session.endReason,
    events: session.events,
    actions: session.actions,
    config: session.config,
    initial: session.initial,
    setup: session.setup,
  };
  return { ...session, branches: { ...session.branches, [branchId]: branch }, currentBranch: branchId };
}

/** 切换分支：恢复状态、局面、结束标记与事件。 */
export function switchBranch(session: ScenarioSession, branchId: string): ScenarioSession {
  if (session.status !== 'paused' && session.status !== 'ended' && session.status !== 'setup') {
    throw new RangeError('切换分支只能在暂停、准备或结束复盘时进行');
  }
  const branch = session.branches[branchId];
  if (!branch) throw new RangeError(`分支不存在：${branchId}`);
  return {
    ...session,
    currentBranch: branchId,
    state: branch.state,
    situation: branch.situation,
    status: branch.status,
    endReason: branch.endReason,
    events: branch.events,
    actions: branch.actions,
    config: branch.config ?? session.config,
    initial: branch.initial ?? session.initial,
    initialFingerprint: branch.initialFingerprint ?? session.initialFingerprint,
    setup: branch.setup ?? session.setup,
  };
}

export interface MetricValue {
  readonly left: number | null;
  readonly right: number | null;
  readonly delta: number | null;
  readonly reason: string | null;
  readonly leftStatus?: 'completed' | 'planned' | 'pending';
  readonly rightStatus?: 'completed' | 'planned' | 'pending';
}

export interface RunnerMetric extends MetricValue {
  readonly runnerId: string;
}

export interface RunnerArrival {
  readonly runnerId: string;
  readonly left: ArrivalComparison | null;
  readonly right: ArrivalComparison | null;
}

export interface BranchComparison {
  readonly comparable: boolean;
  readonly reason: string | null;
  readonly runners: readonly RunnerMetric[];
  readonly possessionTime: MetricValue;
  readonly throwDurations: readonly MetricValue[];
  readonly arrival: readonly RunnerArrival[];
}

export function compareSameScene(
  left: ScenarioSession,
  right: ScenarioSession,
  base: 'home' | 'first' | 'second' | 'third' = 'home',
): BranchComparison {
  const empty: MetricValue = { left: null, right: null, delta: null, reason: '初始指纹不同' };
  if (left.initialFingerprint !== right.initialFingerprint) {
    return {
      comparable: false,
      reason: '初始指纹不同',
      runners: [],
      possessionTime: empty,
      throwDurations: [],
      arrival: [],
    };
  }
  const leftOut = new Map((left.state.outRunners ?? []).map((item) => [item.runnerId, item]));
  const rightOut = new Map((right.state.outRunners ?? []).map((item) => [item.runnerId, item]));
  const leftRunners = [...left.state.runners, ...[...leftOut.values()].map((item) => item.runner)];
  const rightRunners = [...right.state.runners, ...[...rightOut.values()].map((item) => item.runner)];
  const runners: RunnerMetric[] = leftRunners.map((runner) => {
    const other = rightRunners.find((item) => item.id === runner.id);
    const leftDistance = leftOut.get(runner.id)?.distance ?? walkedDistance(left.state, runner);
    if (!other) {
      return {
        runnerId: runner.id,
        left: leftDistance,
        right: null,
        delta: null,
        reason: '另一分支缺少该跑者',
      };
    }
    const rightDistance = rightOut.get(other.id)?.distance ?? walkedDistance(right.state, other);
    return { runnerId: runner.id, left: leftDistance, right: rightDistance, delta: rightDistance - leftDistance, reason: null };
  });
  const arrival: RunnerArrival[] = left.state.runners.map((runner) => ({
    runnerId: runner.id,
    left: compareArrival(left.state, runner.id, base),
    right: right.state.runners.some((item) => item.id === runner.id)
      ? compareArrival(right.state, runner.id, base)
      : null,
  }));
  return {
    comparable: true,
    reason: null,
    runners,
    possessionTime: possessionTimeOf(left, right),
    throwDurations: throwDurationsOf(left, right),
    arrival,
  };
}

/** 真实已走距离：已记录片段 + 当前阶段进行段（不重复累计）。 */
function walkedDistance(sessionState: AdvanceState, runner: AdvanceState['runners'][number]): number {
  const recorded = runner.traveledSegments.reduce(
    (sum, segment) => sum + Math.abs(segment.toProgress - segment.fromProgress),
    0,
  );
  const active = Math.abs(runnerProgressAt(runner, sessionState.time) - runner.startProgress);
  const last = runner.traveledSegments[runner.traveledSegments.length - 1];
  const activeAlready =
    last &&
    last.path.descriptor === runner.path.descriptor &&
    Math.abs(last.fromProgress - runner.startProgress) < 1e-9;
  return recorded + (activeAlready ? 0 : active);
}

function possessionTimeOf(left: ScenarioSession, right: ScenarioSession): MetricValue {
  const firstPossession = (session: ScenarioSession): number | null => {
    const catchAction = session.actions.find((action) => action.kind === 'catch');
    if (catchAction) return catchAction.time;
    const event = session.events.find((item) =>
      ['pitchCaught', 'throwComplete', 'recoveryComplete'].includes(item.kind),
    );
    return event ? event.time : null;
  };
  const a = firstPossession(left);
  const b = firstPossession(right);
  if (a === null || b === null) {
    return { left: a, right: b, delta: null, reason: '缺少持球记录（action/事件）' };
  }
  return { left: a, right: b, delta: b - a, reason: null };
}

interface ThrowEntry {
  readonly duration: number;
  readonly flight: number;
  readonly status: 'completed' | 'planned' | 'pending';
}

function throwDurationsOf(left: ScenarioSession, right: ScenarioSession): MetricValue[] {
  const entries = (session: ScenarioSession): ThrowEntry[] =>
    session.actions
      .filter((action) => action.kind === 'throw')
      .map((action) => {
        const plan = action.payload.plan as
          | { startTime: number; arriveTime: number; flightDuration: number }
          | null;
        if (!plan) return { duration: 0, flight: 0, status: 'pending' as const };
        const completed = session.events.find(
          (event) =>
            event.kind === 'throwComplete' && Math.abs(event.time - plan.arriveTime) < 1e-6,
        );
        return {
          duration: (completed ? completed.time : plan.arriveTime) - plan.startTime,
          flight: plan.flightDuration,
          status: completed ? ('completed' as const) : ('planned' as const),
        };
      });
  const a = entries(left);
  const b = entries(right);
  const count = Math.max(a.length, b.length);
  return Array.from({ length: count }, (_, index) => {
    const l = a[index];
    const r = b[index];
    if (!l || !r) {
      return {
        left: l?.duration ?? null,
        right: r?.duration ?? null,
        delta: null,
        reason: '一侧缺少该次传球记录',
        leftStatus: l?.status,
        rightStatus: r?.status,
      };
    }
    return {
      left: l.duration,
      right: r.duration,
      delta: r.duration - l.duration,
      reason: l.status !== 'completed' || r.status !== 'completed' ? '存在未完成传球（planned）' : null,
      leftStatus: l.status,
      rightStatus: r.status,
    };
  });
}

function collectEvents(
  existing: readonly ScenarioEvent[],
  registered: readonly AdvanceEvent[],
  pauseEvents: readonly AdvanceEvent[],
): ScenarioEvent[] {
  const result = [...existing];
  const seen = new Set(result.map((event) => event.id));
  for (const event of [...registered, ...pauseEvents]) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    result.push({
      id: event.id,
      kind: event.kind,
      time: event.time,
      entityId: event.entityId,
      commandId: event.commandId,
    });
  }
  return result;
}

function recordPause(
  session: ScenarioSession,
  state: AdvanceState,
  status: ScenarioStatus,
  reason: AdvanceState['pauseReason'],
): ScenarioSession {
  const branch = session.branches[session.currentBranch];
  const lastId = branch.snapshotIds[branch.snapshotIds.length - 1];
  const last = lastId ? session.snapshots[lastId] : null;
  if (
    last &&
    last.state.time === state.time &&
    last.state.pauseReason === reason &&
    last.eventCursor === session.events.length &&
    last.actionCursor === session.actions.length &&
    last.state.commandLog.length === state.commandLog.length &&
    last.situation.outs === session.situation.outs &&
    last.situation.strikes === session.situation.strikes
  ) {
    return {
      ...session,
      state,
      status,
      branches: { ...session.branches, [session.currentBranch]: { ...branch, state, status } },
    };
  }
  const id = `s${Object.keys(session.snapshots).length + 1}`;
  const snapshot: PauseSnapshot = {
    id,
    branchId: session.currentBranch,
    state,
    situation: { ...session.situation },
    status,
    eventCursor: session.events.length,
    actionCursor: session.actions.length,
    endReason: session.endReason,
  };
  return {
    ...session,
    state,
    status,
    snapshots: { ...session.snapshots, [id]: snapshot },
    branches: {
      ...session.branches,
      [session.currentBranch]: {
        ...branch,
        state,
        status,
        snapshotIds: [...branch.snapshotIds, id],
      },
    },
  };
}

function freezeConfig(state: AdvanceState, sim?: SimConfig): ScenarioConfig {
  const merged: SimConfig = sim
    ? (JSON.parse(JSON.stringify(sim)) as SimConfig)
    : {
        ...DEFAULT_SIM_CONFIG,
        field: { ...state.field },
        throw: { ...state.throwConfig },
        steal: { ...state.pitchConfig },
        catch: { ...state.catchConfig },
        movement: { ...DEFAULT_SIM_CONFIG.movement, curveBandwidth: state.curveBandwidth },
      };
  deepFreeze(merged);
  return Object.freeze({ sim: merged, curveBandwidth: state.curveBandwidth });
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  Object.freeze(value);
  for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
}

export function fingerprintOf(
  mode: ScenarioMode,
  situation: Situation,
  config: ScenarioConfig,
  state: AdvanceState,
): string {
  const canonical = stableJson({
    ...(state.autoRun?{autoRunning:true}:{}),
    ...(state.buntDefense?{buntDefense:state.buntDefense}:{}),
    mode,
    situation: { outs: situation.outs, strikes: situation.strikes },
    config,
    ball: state.ball
      ? {
          id: state.ball.id,
          startTime: state.ball.startTime,
          flight: state.ball.flight
            ? {
                duration: state.ball.flight.duration,
                samples: state.ball.flight.samples.map((sample) => ({
                  time: sample.time,
                  position: sample.position,
                  velocity: sample.velocity,
                })),
              }
            : null,
          roll: {
            start: state.ball.roll.start,
            direction: state.ball.roll.direction,
            initialSpeed: state.ball.roll.initialSpeed,
            distance: state.ball.roll.distance,
            duration: state.ball.roll.duration,
          },
        }
      : null,
    runners: state.runners.map((runner) => ({
      id: runner.id,
      ...(runner.runProfile?{runProfile:runner.runProfile}:{}),
      speed: runner.speed,
      startTime: runner.startTime,
      startProgress: runner.startProgress,
      direction: runner.direction,
      limitProgress: runner.limitProgress,
      path: runner.path.descriptor,
    })),
    fielders: state.fielders.map((fielder) => ({
      id: fielder.id,
      position: fielder.position ?? null,
      startPosition: fielder.startPosition,
      target: fielder.target,
      speed: fielder.speed,
      startTime: fielder.startTime,
    })),
  });
  let hash = 0;
  for (let index = 0; index < canonical.length; index += 1) {
    hash = (hash * 31 + canonical.charCodeAt(index)) | 0;
  }
  return `fp2-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + stableJson(record[key])).join(',') + '}';
}

function validateSituation(situation: Situation): void {
  for (const key of ['outs', 'strikes'] as const) {
    const value = situation[key];
    if (!Number.isInteger(value) || value < 0 || value > 2) {
      throw new RangeError(`${key} 必须是 0–2 的整数`);
    }
  }
}
/** 正式“下一事件”：有界推进到首个真实暂停；无活动则原时刻 noAction，超上限则明确 limit。 */
export function nextSessionEvent(
  session: ScenarioSession,
  options: { readonly maxSeconds?: number } = {},
): { readonly session: ScenarioSession; readonly result: 'event' | 'noAction' | 'limit' } {
  if (session.status === 'ended') throw new RangeError('已结束的情景不能推进');
  if (session.state.pendingCatch) throw new RangeError('有待处理的接球决策，不能跳过');
  if (session.status === 'running' && !session.state.paused) {
    throw new RangeError('请先暂停再推进到下一事件');
  }
  const maxSeconds = options.maxSeconds ?? 120;
  if (typeof maxSeconds !== 'number' || !Number.isFinite(maxSeconds) || maxSeconds <= 0) {
    throw new RangeError('maxSeconds 必须是有限正数');
  }

  let working = session;
  // 准备态投球：先真正开始投球（时间不变），再由正常事件流推进。
  if (working.state.pitchReady && !working.state.pitch && working.state.ballOwner) {
    const started = startPitchAtPause(working.state, {
      stealingRunnerIds: working.setup?.stealingRunnerIds ?? [],
    });
    working = { ...working, state: started, status: 'running', branches: { ...working.branches, [working.currentBranch]: { ...working.branches[working.currentBranch], state: started, status: 'running' } } };
  }

  const started = working.state.time;
  const upcoming = collectCandidates(working.state).some(
    (candidate) =>
      candidate.pause &&
      !working.state.reportedEvents.includes(candidate.event.id) &&
      candidate.event.time >= started - 1e-9 &&
      candidate.event.time <= started + maxSeconds + 1e-9,
  );
  if (!upcoming && !findRuleOut(working.state,started) && !hasPendingActivity(working.state)) {
    return { session: recordPause(working,{...working.state,paused:true,pauseReason:'noAction'},'paused','noAction'), result: 'noAction' };
  }

  const resumed = working.state.paused ? resumeSession(working) : working;
  const advanced = advanceSession(resumed, started + maxSeconds);
  if (advanced.status === 'paused' || advanced.status === 'ended') {
    return {
      session: advanced,
      result: advanced.state.pauseReason === 'noAction' ? 'noAction' : 'event',
    };
  }
  const paused = pauseSession(advanced, 'manual');
  return { session: paused, result: 'limit' };
}
function hasPendingActivity(state: AdvanceState): boolean {
  if(state.rules?.chaseRunnerId && state.runners.some(r=>r.id===state.rules!.chaseRunnerId))return true;
  if (state.throw || state.pitch || state.recovery) return true;
  if (state.ball && !state.ballOwner) {
    const flightEnd = state.ball.flight
      ? state.ball.startTime + state.ball.flight.duration + 1e-9
      : -Infinity;
    const rollEnd = state.ball.startTime + state.ball.roll.duration + 1e-9;
    if (state.time < Math.max(flightEnd, rollEnd)) return true;
  }
  for (const runner of state.runners) {
    if (runner.speed <= 0) continue;
    if (runner.command === 'run') {
      const progress = runnerProgressAt(runner, state.time);
      if (Math.abs(progress - runner.limitProgress) > 1e-6) return true;
    }
    if (runner.startTime > state.time + 1e-9) return true;
  }
  for (const fielder of state.fielders) {
    if (fielder.startTime > state.time + 1e-9) return true;
    const position = fielderPositionAt(fielder, state.time);
    // 目标移动中（守备未来目标不是当前点）
    if (Math.hypot(fielder.target.x - position.x, fielder.target.y - position.y) > 0.01) return true;
  }
  return false;
}

export interface RunnerMoveOptions {
  readonly direct: readonly ('home' | 'first' | 'second' | 'third')[];
  readonly twoBag: readonly ('home' | 'first' | 'second' | 'third')[];
  readonly returns: readonly ('home' | 'first' | 'second' | 'third')[];
}

/** 依据当前路线与已过垒包给出合法换线/返回选项，用于 UI 禁用非法项。 */
export function runnerMoveOptions(
  state: AdvanceState,
  runnerId: string,
): RunnerMoveOptions {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError('找不到跑者');
  const bases = basesOnPath(runner.path, state.field);
  const progress = runnerProgressAt(runner, state.time);
  const order = ['home', 'first', 'second', 'third'] as const;
  const successor = (base: (typeof order)[number]) => order[(order.indexOf(base) + 1) % 4];
  const at = bases.find((hit) => Math.abs(hit.progress - progress) <= 1e-6);
  const next = bases.find((hit) => hit.progress > progress + 1e-6);
  const direct = at ? [successor(at.base)] : next ? [next.base] : [];
  const twoBag = direct.length === 1 && direct[0] !== 'home' ? [successor(direct[0])] : [];

  // 返回目标使用真实可回退历史（rollback/returnChain），而不是仅当前临时路径。
  const chain = returnChainAt(runner, state.time);
  const total = chainLength(chain);
  const visits = findVisitedBases(chain, state.field).visits;
  const returns: ('home' | 'first' | 'second' | 'third')[] = [];
  for (const visit of visits) {
    const absolute = arcForVisit(chain, visit.segmentIndex, visit.progress);
    const base = visit.base as (typeof order)[number];
    if (absolute < total - 1e-6 && !returns.includes(base)) {
      returns.push(base);
    }
  }
  return { direct, twoBag, returns };
}

function returnChainAt(runner: RunnerBody, time: number) {
  if (runner.returning && runner.returnChain) {
    const total = chainLength(runner.returnChain);
    return truncateChain(runner.returnChain, total - runnerProgressAt(runner, time));
  }
  return rollbackAt(runner, time);
}

function arcForVisit(
  chain: { readonly fromProgress: number; readonly toProgress: number }[],
  segmentIndex: number,
  progress: number,
): number {
  let prefix = 0;
  for (let index = 0; index < segmentIndex; index += 1) {
    prefix += Math.abs(chain[index].toProgress - chain[index].fromProgress);
  }
  return prefix + Math.abs(progress - chain[segmentIndex].fromProgress);
}
/**
 * 计算“上一暂停点”：running 先暂停；若最新快照与当前状态一致则取前一个，
 * 若暂停后已有命令改变状态则取最近快照；ended 不暂停。
 */
export function previousPauseSession(session: ScenarioSession): {
  readonly session: ScenarioSession;
  readonly snapshotId: string | null;
} {
  let from = session;
  if (from.status === 'running' && !from.state.paused) from = pauseSession(from);
  const ids = from.branches[from.currentBranch].snapshotIds;
  if (ids.length === 0) return { session: from, snapshotId: null };
  const lastId = ids[ids.length - 1];
  const last = from.snapshots[lastId];
  const same = last !== undefined && stableJson(last.state) === stableJson(from.state);
  if (!same) return { session: from, snapshotId: lastId };
  return { session: from, snapshotId: ids.length >= 2 ? ids[ids.length - 2] : null };
}
function replaceRuleState(session:ScenarioSession,state:AdvanceState):ScenarioSession {
 return {...session,state,branches:{...session.branches,[session.currentBranch]:{...session.branches[session.currentBranch],state}}};
}
function applyCaughtBallRules(session:ScenarioSession):ScenarioSession {
 if(!session.state.rules?.enabled||session.mode!=='hit'||session.state.lastCatch?.type!=='air'||session.state.rules.caughtAir)return session;
 let result=replaceRuleState(session,{...session.state,rules:{...session.state.rules,caughtAir:true}});
 if(result.state.runners.some(r=>r.id==='batter'))result=recordRunnerOut(result,'batter','catch');
 if(result.status==='ended')return result;
 let state=result.state;const rules=state.rules!;const retouch={...rules.retouch};const bases=baseCoordinates(state.field);
 for(const runner of state.runners){const origin=rules.origins[runner.id];if(!origin||distance(runnerPositionAt(runner,state.time),bases[origin])<=.15)continue;retouch[runner.id]=origin;if(!runner.returning)state=returnToBaseAtPause(state,runner.id,origin);}
 state={...state,rules:{...rules,retouch}};return replaceRuleState(result,state);
}
export function beginChase(session:ScenarioSession,runnerId:string):ScenarioSession {
 if(session.status!=='paused'||!session.state.ballOwner||session.state.throw||!session.state.rules?.enabled)throw new RangeError('请先暂停持球并开启自动判定');
 if(!session.state.runners.some(r=>r.id===runnerId))throw new RangeError('跑者不存在');
 // 同一轮夹杀再次继续追击不重置体力；新跑者/新一轮才初始化端点职责。
 const started=startRundown(session.state,runnerId);
 const state=planRundown({...started,rules:{...started.rules!,rundownManual:true}},session.state.time);
 const action:ActionRecord={id:session.currentBranch+'#a'+(session.actions.length+1),kind:'chase',time:state.time,payload:{runnerId,fielderId:state.ballOwner}};
 const next=replaceRuleState(session,state);return {...next,actions:[...next.actions,action],branches:{...next.branches,[next.currentBranch]:{...next.branches[next.currentBranch],actions:[...next.branches[next.currentBranch].actions,action]}}};
}

/**
 * 夹杀中随时传向某一端：目标队员按当前实际准备位置选择，接应点固定在本端准备点。
 * 只允许暂停时下达；运行中的 UI 先原子暂停再调用本函数。返回新会话与目标信息。
 */
export function throwToRundownEnd(
 session:ScenarioSession,
 kind:'next'|'back',
): {session:ScenarioSession;option:RundownThrowOption} {
 if(session.status!=='paused'||!session.state.paused)throw new RangeError('夹杀传球只能在暂停时下达');
 const option=rundownThrowOption(session.state,kind);
 if(!option)throw new RangeError('当前没有可用的夹杀接球队员');
 const state=session.state;
 if(state.throw)throw new RangeError('球正在飞行中，不能再次传球');
 if(state.pendingCatch)throw new RangeError('有未完成的接球决策');
 if(!state.ballOwner)throw new RangeError('当前无人持球');
 const next=applyScenarioCommand(session,{kind:'throw',receiverId:option.receiverId,receivePoint:option.receivePoint});
 return {session:next,option};
}
export function appealRetouch(session:ScenarioSession,runnerId:string):ScenarioSession {
 const state=settleRules(session.state),base=state.rules?.retouch[runnerId],fielder=state.fielders.find(f=>f.id===state.ballOwner);
 if(session.status!=='paused'||!base||!fielder||state.throw||distance(fielderPositionAt(fielder,state.time),baseCoordinates(state.field)[base])>.15)throw new RangeError('需在跑者返垒完成前，持球触及其原垒包后申诉');
 return recordRunnerOut(replaceRuleState(session,state),runnerId,'appeal');
}

export function stopChase(session:ScenarioSession):ScenarioSession {
 if(session.status!=='paused'||session.state.throw||!session.state.rules)throw new RangeError('请在持球暂停时停止追击');
 const state=clearRundown(session.state);
 const action:ActionRecord={id:session.currentBranch+'#a'+(session.actions.length+1),time:state.time,kind:'stopChase',payload:{}};
 const next=replaceRuleState(session,state);return {...next,actions:[...next.actions,action],branches:{...next.branches,[next.currentBranch]:{...next.branches[next.currentBranch],actions:[...next.branches[next.currentBranch].actions,action]}}};
}

function releaseFlyObservation(session:ScenarioSession):ScenarioSession {
 if(!session.state.rules?.enabled||session.state.rules.caughtAir)return session;
 let state=session.state;
 for(const original of state.runners){if(!['observe','tag'].includes(state.rules!.flyPlans[original.id])||original.returning)continue;
 const runner=recordTraveledSegment(original,state.time),issued=nextCommandId(state,runner.id);
 state=commit(issued.state,{...runner,runProfile:nextRunProfile(original,state.time),commandId:issued.commandId,startTime:state.time,startProgress:runnerProgressAt(original,state.time),limitProgress:runner.path.length,command:'run',rollback:rollbackAt(original,state.time)});
 }
 return replaceRuleState(session,state);
}

// 一二垒（及二三垒）夹杀的两端职责、接替接球者与折返体力。
//
// 设计边界（beta.31）：
//   · 端点职责按守备 position 稳定到本次夹杀结束，不按出手瞬间距离最近垒推断；
//     1B/P 负责一垒端，2B/SS 负责二垒端；P/SS 接替后沿用同一端。
//   · 接球者按当前真实位置/预计到位时间选择，位置编号不强制唯一；
//   · 方向真正反转才扣转身体力并增加延迟；同方向继续、hold/resume 不重复扣。
//   · 普通移动按共享网格上的实际位移小幅消耗，不按渲染帧。
//   · 原始 baseSpeed 保存不变；每次转向从 baseSpeed 重算，速度有下限，不永久缩水。
//
// 数值均为未校准训练预设，不是唯一棒球战术，也不是实测体能模型。

import {baseCoordinates, distance, type Vec2} from '../domain/geometry';
import {rundownConfigOf} from '../domain/config';
import {
  fielderPositionAt,
  nextRunProfile,
  recordTraveledSegment,
  rollbackAt,
  runnerPositionAt,
  runnerProgressAt,
  type AdvanceState,
  type FielderBody,
  type RunnerBody,
} from './advance';
import type {RuleBase, RundownRole, RundownTurnState} from './rules';

export const RUNDOWN_READY_OFFSET = 2.2;
export const RUNDOWN_RESERVE_OFFSET = 5.2;
const SLOT_GAP = 3;
const EPS = 1e-9;

export interface RundownEnds {
  readonly back: RuleBase;
  readonly front: RuleBase;
}

export interface RundownThrowOption {
  readonly endpoint: RuleBase;
  readonly receiverId: string;
  readonly receivePoint: Vec2;
  readonly eta: number;
  /** next = 朝前位垒，back = 朝后位垒。 */
  readonly kind: 'next' | 'back';
}

/** 夹杀两端：跑者原垒所在端为 back，相邻前位垒为 front。 */
export function rundownEnds(state: AdvanceState, runnerId?: string): RundownEnds {
  const id = runnerId ?? state.rules?.chaseRunnerId ?? null;
  const origin = id ? state.rules?.origins[id] : undefined;
  const back: RuleBase = origin === 'second' ? 'second' : 'first';
  const front: RuleBase = back === 'first' ? 'second' : 'third';
  return {back, front};
}

/** 按守备位置给出固定端点；这是职责而非“离哪端近”。 */
export function endpointOfPosition(
  position: FielderBody['position'],
  ends: RundownEnds,
): RuleBase | null {
  // 一二垒夹杀只使用一垒端/二垒端；3B 留在三垒，不因“离二垒近”被拉走。
  if (position === '1B') return ends.back === 'first' ? 'first' : null;
  if (position === '3B') return ends.front === 'third' ? 'third' : null;
  if (position === '2B' || position === 'SS') return 'second';
  if (position === 'P') return ends.back === 'first' ? 'first' : ends.front;
  return null;
}

/** 初始职责：角位主接、P/SS 备份；之后 P/SS 接替仍沿用同一端。 */
export function prepareRundownRoles(state: AdvanceState, runnerId?: string): Record<string, RundownRole> {
  const ends = rundownEnds(state, runnerId);
  const order: Record<string, number> = {'1B': 1, P: 2, '2B': 3, SS: 4, '3B': 5};
  const roles: Record<string, RundownRole> = {};
  for (const fielder of state.fielders) {
    const base = endpointOfPosition(fielder.position, ends);
    if (base === null) continue;
    const primary = fielder.position === '1B' || fielder.position === '2B' || fielder.position === '3B';
    roles[fielder.id] = {
      base,
      slot: primary ? 'ready' : 'reserve',
      order: order[fielder.position ?? ''] ?? 20,
    };
  }
  return roles;
}

/** 一二垒夹杀开始时初始化职责/体力/追踪；重复 beginChase 不清空已有体力。 */
export function startRundown(state: AdvanceState, runnerId: string): AdvanceState {
  const rules = state.rules;
  if (!rules?.enabled) return state;
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) return state;
  const fresh = rules.chaseRunnerId !== runnerId || rules.rundownStarted !== true;
  const baseSpeed = runner.baseSpeed ?? runner.speed;
  const stamina = fresh ? 1 : runner.stamina ?? 1;
  const point = runnerPositionAt(runner, state.time);
  const {rundownRotations: _staleRotations, ...freshRules} = rules;
  void _staleRotations;
  const nextRules = fresh ? {
    ...freshRules,
    chaseRunnerId: runnerId,
    rundownStarted: true,
    rundownRoles: prepareRundownRoles(state, runnerId),
    rundownTurn: {[runnerId]: {direction: (runner.returning ? -1 : 1) as 1 | -1, at: state.time}},
    rundownTrace: {[runnerId]: {x: point.x, y: point.y, time: state.time}},
  } : {
    ...rules,
    chaseRunnerId: runnerId,
    rundownStarted: true,
    rundownRoles: rules.rundownRoles ?? prepareRundownRoles(state, runnerId),
    rundownTurn: rules.rundownTurn ?? {[runnerId]: {direction: (runner.returning ? -1 : 1) as 1 | -1, at: state.time}},
    rundownTrace: rules.rundownTrace ?? {[runnerId]: {x: point.x, y: point.y, time: state.time}},
  };
  // 先用旧速度记录当前位置/历史并重基，再写入新速度与体力；顺序反了会改变过去位移。
  const rebased = fresh ? rebaseRunnerSpeed(state, runnerId, baseSpeed, state.time) : state;
  return {
    ...rebased,
    runners: rebased.runners.map((item) => item.id !== runnerId ? item : {
      ...item,
      baseSpeed,
      stamina,
      ...(fresh ? {speed: baseSpeed} : {}),
    }),
    rules: nextRules,
  };
}

/**
 * 以当前真实进度重基跑者速度；不改变当前点、已走片段与返回路径。
 *
 * 关键顺序：先用旧速度计算当前进度与可回退链，再写入新速度；
 * 非返回状态必须把刚走过的片段并入 rollback，否则之后反向会缺一段而“片段不连续”。
 * delay 只保留到当前时刻为止尚未完成的绝对等待，不用旧 profile.delay 整段复制。
 */
export function rebaseRunnerSpeed(
  state: AdvanceState,
  runnerId: string,
  speed: number,
  at = state.time,
): AdvanceState {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) return state;
  // 旧速度下的当前位置、已走片段与（非返回）可回退链必须在改 speed 前取得。
  const progress = runnerProgressAt(runner, at);
  const recorded = recordTraveledSegment(runner, at);
  const rollback = runner.returning ? runner.rollback : rollbackAt(runner, at);
  // nextRunProfile 读取旧速度/旧时间参数下的实际速度与剩余 delay；再按新上限夹住。
  const nextProfile = nextRunProfile(runner, at);
  const profile = nextProfile && !runner.returning
    ? {...nextProfile, initialSpeed: Math.min(nextProfile.initialSpeed, speed)}
    : undefined;
  return {
    ...state,
    runners: state.runners.map((item) => item.id === runnerId ? {
      ...recorded,
      speed,
      startTime: recorded.returning ? Math.max(at, runner.startTime) : at,
      startProgress: progress,
      rollback,
      ...(profile ? {runProfile: profile} : {}),
    } : item),
  };
}

/** 旧档/中途读档补齐新字段；不改变当前时刻的位置与历史轨迹。 */
export function ensureRundownState(state: AdvanceState, runnerId?: string): AdvanceState {
  const rules = state.rules;
  const id = runnerId ?? rules?.chaseRunnerId ?? null;
  if (!rules?.enabled || !id) return state;
  const runner = state.runners.find((item) => item.id === id);
  if (!runner) return state;
  if (rules.rundownRoles && rules.rundownTurn && rules.rundownTrace && runner.stamina !== undefined && runner.baseSpeed !== undefined) {
    return state;
  }
  const point = runnerPositionAt(runner, state.time);
  const roles = rules.rundownRoles ?? prepareRundownRoles(state, id);
  const turn = rules.rundownTurn ?? {[id]: {direction: (runner.returning ? -1 : 1) as 1 | -1, at: state.time}};
  const trace = rules.rundownTrace ?? {[id]: {x: point.x, y: point.y, time: state.time}};
  return {
    ...state,
    runners: state.runners.map((item) => item.id === id ? {
      ...item,
      stamina: item.stamina ?? 1,
      baseSpeed: item.baseSpeed ?? item.speed,
    } : item),
    rules: {
      ...rules,
      rundownStarted: rules.rundownStarted ?? Boolean(rules.rundownRotations),
      rundownRoles: roles,
      rundownTurn: turn,
      rundownTrace: trace,
    },
  };
}

/** 端点准备点：内场一侧、离垒包有间隔；slot 越大越靠后，避免重叠。 */
export function rundownReadyPoint(state: AdvanceState, base: RuleBase, slot = 0): Vec2 {
  const ends = rundownEnds(state);
  const bases = baseCoordinates(state.field);
  const bag = bases[base];
  const from = bases[ends.back];
  const to = bases[ends.front];
  const length = state.field.baseDistance || 1;
  const dx = (to.x - from.x) / length;
  const dy = (to.y - from.y) / length;
  const side = {x: -dy, y: dx};
  const offset = slot <= 0 ? RUNDOWN_READY_OFFSET : RUNDOWN_RESERVE_OFFSET + (slot - 1) * SLOT_GAP;
  return {x: bag.x + side.x * offset, y: bag.y + side.y * offset};
}

/** 接球者按实际位置/预计到位时间选择；优先本端职责，再看所有内野接替。 */
export function chooseRundownReceiver(
  state: AdvanceState,
  endpoint: RuleBase,
  excluded: readonly string[] = [],
): {fielderId: string; receivePoint: Vec2; eta: number} | null {
  const point = rundownReadyPoint(state, endpoint, 0);
  const roles = state.rules?.rundownRoles;
  const hasRoles = roles !== undefined && Object.keys(roles).length > 0;
  const candidates = state.fielders
    .filter((fielder) => fielder.id !== state.ballOwner)
    .filter((fielder) => fielder.targetKind !== 'manual')
    .filter((fielder) => !excluded.includes(fielder.id))
    .filter((fielder) => !['LF', 'CF', 'RF'].includes(fielder.position ?? ''))
    // 已有端点职责时只从实际两端接替组选；不把三垒/捕手拉进夹杀。
    .filter((fielder) => !hasRoles || roles![fielder.id] !== undefined)
    .map((fielder) => {
      const eta = distance(fielderPositionAt(fielder, state.time), point) / fielder.speed;
      const role = roles?.[fielder.id];
      return {
        fielder,
        eta,
        readyRank: role?.base === endpoint ? (role.slot === 'ready' ? 0 : 1) : 2,
      };
    })
    .sort((left, right) => {
      if (left.readyRank !== right.readyRank) return left.readyRank - right.readyRank;
      const delta = left.eta - right.eta;
      if (Math.abs(delta) > 1e-6) return delta;
      return left.fielder.id < right.fielder.id ? -1 : 1;
    });
  const best = candidates[0];
  return best ? {fielderId: best.fielder.id, receivePoint: point, eta: best.eta} : null;
}

/** 当前端的“随时传球”选项，供 UI 显示端点与目标队员。 */
export function rundownThrowOption(
  state: AdvanceState,
  kind: 'next' | 'back',
): RundownThrowOption | null {
  if (!state.rules?.chaseRunnerId || !state.ballOwner) return null;
  const ends = rundownEnds(state);
  const endpoint = kind === 'next' ? ends.front : ends.back;
  const receiver = chooseRundownReceiver(state, endpoint);
  if (!receiver) return null;
  return {endpoint, receiverId: receiver.fielderId, receivePoint: receiver.receivePoint, eta: receiver.eta, kind};
}

/** 按实际移动距离消耗体力（只在共享网格或明确指令时刻调用）。 */
export function consumeRundownTravel(state: AdvanceState, runnerId: string, at = state.time): AdvanceState {
  const rules = state.rules;
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!rules?.enabled || !runner || rules.chaseRunnerId !== runnerId) return state;
  const config = rundownConfigOf(state.rundownConfig);
  if (!config.fatigueEnabled) return state;
  const point = runnerPositionAt(runner, at);
  const prior = rules.rundownTrace?.[runnerId];
  if (!prior) {
    return {...state, rules: {...rules, rundownTrace: {...rules.rundownTrace, [runnerId]: {x: point.x, y: point.y, time: at}}}};
  }
  if (at < prior.time - EPS) return state;
  const moved = Math.hypot(point.x - prior.x, point.y - prior.y);
  if (moved <= EPS) {
    return at <= prior.time + EPS ? state : {...state, rules: {...rules, rundownTrace: {...rules.rundownTrace, [runnerId]: {x: point.x, y: point.y, time: at}}}};
  }
  const stamina = Math.max(0, (runner.stamina ?? 1) - config.moveStaminaCost * moved);
  return {
    ...state,
    runners: state.runners.map((item) => item.id === runnerId ? {...item, stamina} : item),
    rules: {...rules, rundownTrace: {...rules.rundownTrace, [runnerId]: {x: point.x, y: point.y, time: at}}},
  };
}

/** 把绝对等待结束时刻落实到跑者运动参数上；不叠加旧 profile.delay。 */
function applyWait(runner: RunnerBody, waitUntil: number, at: number): RunnerBody {
  const remaining = Math.max(0, waitUntil - at);
  if (remaining <= EPS) return runner;
  if (runner.runProfile && !runner.returning) {
    return {
      ...runner,
      runProfile: {
        ...runner.runProfile,
        delay: Math.min(2, remaining),
        initialSpeed: Math.min(runner.runProfile.initialSpeed, runner.speed),
      },
    };
  }
  return {...runner, startTime: at + remaining};
}

/**
 * 保留尚未完成的转身等待（同方向继续、hold 后 resume、改目标都调用）。
 * 只读取绝对 waitUntil，不会把旧 profile.delay 再累积一次。
 */
export function applyRundownWait(state: AdvanceState, runnerId: string, at = state.time): AdvanceState {
  const rules = state.rules;
  const runner = state.runners.find((item) => item.id === runnerId);
  const waitUntil = rules?.rundownTurn?.[runnerId]?.waitUntil;
  if (!rules?.enabled || !runner || rules.chaseRunnerId !== runnerId || waitUntil === undefined) return state;
  const updated = applyWait(runner, waitUntil, at);
  if (updated === runner) return state;
  return {...state, runners: state.runners.map((item) => item.id === runnerId ? updated : item)};
}

/**
 * 跑者方向真正反转时统一入口（自动/手动共用）。
 *
 * direction = +1 朝前位垒、-1 朝后位垒。只有上一次记录的方向不同才收：
 *   · 转身延迟（绝对 waitUntil；runProfile.delay 或 startTime 实现，hold/resume 保留）；
 *   · 较大体力损失，并从 baseSpeed 重算速度，保证下限。
 * 同方向重复命令不扣；每次真实反转都收，快速交替不能借最短间隔免费反转。
 */
export function applyRundownTurn(
  state: AdvanceState,
  runnerId: string,
  direction: 1 | -1,
  at = state.time,
): AdvanceState {
  const rules = state.rules;
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!rules?.enabled || !runner || rules.chaseRunnerId !== runnerId) return state;
  const config = rundownConfigOf(state.rundownConfig);
  const prepared = ensureRundownState(consumeRundownTravel(state, runnerId, at), runnerId);
  const current = prepared.runners.find((item) => item.id === runnerId);
  if (!current) return prepared;
  const previous: RundownTurnState | undefined = prepared.rules?.rundownTurn?.[runnerId];
  const reversal = previous !== undefined && previous.direction !== direction;
  if (!reversal) {
    const waited = previous ? applyRundownWait(prepared, runnerId, at) : prepared;
    return {
      ...waited,
      rules: {
        ...waited.rules!,
        rundownTurn: {
          ...waited.rules!.rundownTurn,
          [runnerId]: {
            direction,
            at: previous?.at ?? at,
            ...(previous?.waitUntil !== undefined ? {waitUntil: previous.waitUntil} : {}),
          },
        },
      },
    };
  }
  const baseWait = Math.max(at, previous.waitUntil ?? at);
  const waitUntil = Math.min(at + 2, baseWait + config.turnDelay);
  const cost = config.fatigueEnabled ? config.turnStaminaCost : 0;
  const baseSpeed = current.baseSpeed ?? current.speed;
  const stamina = Math.max(0, (current.stamina ?? 1) - cost);
  const speed = cost > 0
    ? Math.max(baseSpeed * config.minSpeedFactor, baseSpeed * (config.minSpeedFactor + (1 - config.minSpeedFactor) * stamina))
    : current.speed;
  const exhausted: RunnerBody = {
    ...current,
    speed,
    baseSpeed,
    stamina,
  };
  const updated = applyWait(exhausted, waitUntil, at);
  return {
    ...prepared,
    runners: prepared.runners.map((item) => item.id === runnerId ? updated : item),
    rules: {
      ...prepared.rules!,
      rundownTurn: {...prepared.rules!.rundownTurn, [runnerId]: {direction, at, ...(waitUntil > at + EPS ? {waitUntil} : {})}},
    },
  };
}

/** 结束/停止/出局：结算最后一段实际位移，清除当次轮转，停住旧追击目标。 */
export function clearRundown(state: AdvanceState, runnerId?: string): AdvanceState {
  const rules = state.rules;
  if (!rules) return state;
  const chased = runnerId ?? rules.chaseRunnerId ?? undefined;
  // 最终停下前先按当前时刻结算实际移动，避免漏掉最后一段体力消耗。
  const settled = chased ? consumeRundownTravel(state, chased, state.time) : state;
  const settledRules = settled.rules!;
  const {rundownRotations, rundownStarted, rundownRoles, rundownTurn, rundownTrace, rundownManual, ...rest} = settledRules;
  void rundownRotations; void rundownStarted; void rundownRoles; void rundownTurn; void rundownTrace; void rundownManual;
  const fielders = settled.fielders.map((fielder) => {
    if (settled.throw && (fielder.id === settled.throw.throwerId || fielder.id === settled.throw.receiverId)) return fielder;
    const shouldStop = fielder.id === settled.ballOwner ||
      (fielder.targetKind === 'auto' && (fielder.reason?.startsWith('夹杀') || fielder.reason === '持球追击'));
    if (!shouldStop) return fielder;
    const position = fielderPositionAt(fielder, settled.time);
    return {...fielder, startPosition: position, startTime: settled.time, target: position, movementRevision: fielder.movementRevision + 1};
  });
  const cleared: AdvanceState = {
    ...settled,
    fielders,
    rules: {
      ...rest,
      chaseRunnerId: rest.chaseRunnerId === chased ? null : rest.chaseRunnerId,
    },
  };
  const runner = chased ? settled.runners.find((item) => item.id === chased) : undefined;
  if (!runner) return cleared;
  // 恢复原始最高速度也必须按当前时刻重基，不能改变当前位置/已走路径。
  const baseSpeed = runner.baseSpeed ?? runner.speed;
  return Math.abs(baseSpeed - runner.speed) <= EPS ? cleared : rebaseRunnerSpeed(cleared, chased!, baseSpeed, settled.time);
}

/** 供测试/界面读取的紧凑体力（旧档缺省 100%）。 */
export function rundownStamina(runner: RunnerBody): number {
  return Math.max(0, Math.min(1, runner.stamina ?? 1));
}

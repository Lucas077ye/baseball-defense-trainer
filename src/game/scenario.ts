import { BASE_NAMES, POSITION_COORDS } from '../constants';
import type { BaseId, PositionId } from '../types';
import { initGame } from './engine';
import type { BatterState, DefensivePlan, GameState, HitData, Runner } from './types';

/**
 * 结构化场景：用于构造「击球已经发生、某队员已接到球、跑者正在推进」等中间局面。
 * 所有字段显式给出；构造时做一致性校验，状态矛盾直接抛错（错误信息带题目 ID）。
 */
export interface ScenarioRunnerSpec {
  id: number;
  base: BaseId | null;
  from: BaseId | null;
  to: BaseId | null;
  progress: number;
  /** 到达 to 的绝对时间（从本球开始计） */
  arrivalTime: number;
  out?: boolean;
  scored?: boolean;
  forced?: boolean;
}

export interface DefensivePlanSpec extends DefensivePlan {}

export interface ScenarioSpec {
  id: string;
  playerPosition: PositionId;
  outs: number;
  balls?: number;
  strikes?: number;
  playTime: number;
  ball: { kind: 'held'; by: PositionId } | { kind: 'loose'; near: PositionId };
  runners: ScenarioRunnerSpec[];
  batter?: { status: 'undecided' | 'running' | 'out'; to: BaseId; arrivalTime: number } | null;
  /** 封杀点；不提供时按「被迫推进的跑者目标」推导 */
  forceBases?: BaseId[];
  hit?: HitData | null;
  seed: number;
  drawIndex?: number;
  fielders?: Partial<Record<PositionId, [number, number]>>;
  /** 防守计划：接应/接力/补位分工，写入守备员任务 */
  plan?: DefensivePlan;
}

function defaultFielders(): GameState['fielders'] {
  const f = {} as GameState['fielders'];
  for (const [id, pos] of Object.entries(POSITION_COORDS)) {
    f[id as PositionId] = { pos, task: '守备' };
  }
  return f;
}

/** 从跑者链推导当前封杀点：被迫推进的跑者目标 + 跑向一垒的打者 */
export function deriveForceBases(runners: ScenarioRunnerSpec[], batterRunning: boolean, firstEmpty: boolean): BaseId[] {
  const set = new Set<BaseId>();
  for (const r of runners) if (r.forced && r.to && !r.out && !r.scored) set.add(r.to);
  if (batterRunning && firstEmpty) set.add('first');
  return [...set];
}

/** 构造场景；状态矛盾时抛错，错误信息带题目 ID 与字段名 */
export function buildScenario(spec: ScenarioSpec): GameState {
  const fail = (field: string, msg: string): never => { throw new Error(`[${spec.id}] ${field}: ${msg}`); };
  if (spec.outs < 0 || spec.outs > 2) fail('outs', `出局数非法 ${spec.outs}`);
  if (spec.playTime < 0) fail('playTime', '累计时间不能为负');

  const seenIds = new Set<number>();
  const occupied = new Set<BaseId>();
  let maxId = 0;
  for (const r of spec.runners) {
    if (seenIds.has(r.id)) fail('runners.id', `跑者 ID ${r.id} 重复`);
    seenIds.add(r.id);
    maxId = Math.max(maxId, r.id);
    if (r.base && r.to) fail(`runners[${r.id}]`, '同时占垒与推进');
    if (!r.base && !r.to) fail(`runners[${r.id}]`, '既不在垒上也不在推进');
    if (r.base) {
      if (occupied.has(r.base)) fail(`runners[${r.id}].base`, `垒位 ${r.base} 被重复占据`);
      occupied.add(r.base);
    }
    if (r.to) {
      if (r.out && r.scored) fail(`runners[${r.id}]`, '不能同时出局与得分');
      if (r.arrivalTime < spec.playTime) fail(`runners[${r.id}].arrivalTime`, '到达时间早于当前时间');
      if (r.progress < 0 || r.progress > 1) fail(`runners[${r.id}].progress`, '进度越界');
      if (r.progress === 1 && !r.out && !r.scored) fail(`runners[${r.id}]`, '进度为 1 却未到垒');
    }
    if (r.out && r.base) fail(`runners[${r.id}]`, '出局跑者不应仍占垒');
  }

  const batterRunning = spec.batter?.status === 'running';
  const firstEmpty = !occupied.has('first');
  const forceBases = spec.forceBases ?? deriveForceBases(spec.runners, batterRunning, firstEmpty);

  // 打者与跑者身份关联：优先复用「本垒→目标垒」的跑者 ID，否则新分配
  const batterRunner = spec.batter
    ? spec.runners.find((r) => r.from === 'home' && r.to === spec.batter!.to && !r.out && !r.scored)
    : undefined;
  const batterId = batterRunner?.id ?? maxId + 1;
  const runnerSeq = Math.max(maxId, batterId) + 1;

  const base = initGame(spec.id, spec.playerPosition, spec.seed);
  const runners: Runner[] = spec.runners.map((r) => ({
    id: r.id,
    base: r.base,
    from: r.from,
    to: r.to,
    progress: r.progress,
    arrivalTime: r.arrivalTime,
    forced: !!r.forced,
    out: !!r.out,
    scored: !!r.scored,
  }));
  const fielders = defaultFielders();
  for (const [id, pos] of Object.entries(spec.fielders ?? {})) {
    fielders[id as PositionId] = { pos: pos as [number, number], task: '守备' };
  }
  if (spec.plan) {
    const p = spec.plan;
    const label = BASE_NAMES[p.target];
    fielders[p.holder] = { ...fielders[p.holder], task: `持球→${label}`, role: 'hold', roleTarget: p.target };
    fielders[p.cover] = { ...fielders[p.cover], task: `守${label}`, role: 'cover', roleTarget: p.target };
    if (p.relay) fielders[p.relay] = { ...fielders[p.relay], task: `接力→${label}`, role: 'relay', roleTarget: p.target };
    for (const b of p.backups ?? []) {
      if (b === p.holder || b === p.cover || b === p.relay) continue; // 不重复安排不兼容职责
      fielders[b] = { ...fielders[b], task: `补位${label}`, role: 'backup', roleTarget: p.target };
    }
  }
  const batter: BatterState | null = spec.batter
    ? { id: batterId, to: spec.batter.to, arrivalTime: spec.batter.arrivalTime, status: spec.batter.status }
    : null;

  return {
    ...base,
    outs: spec.outs,
    balls: spec.balls ?? 0,
    strikes: spec.strikes ?? 0,
    playTime: spec.playTime,
    ball: spec.ball.kind === 'held' ? { kind: 'held', by: spec.ball.by } : { kind: 'loose', near: spec.ball.near },
    runners,
    batter,
    forceBases,
    planTarget: spec.plan?.target ?? null,
    plan: spec.plan ?? null,
    hit: spec.hit ?? null,
    drawIndex: spec.drawIndex ?? 0,
    fielders,
    runnerSeq,
    playId: `${spec.id}-p0`,
    phase: 'decision',
    decision: null,
    decisionId: null,
  };
}

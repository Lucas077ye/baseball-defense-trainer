import { BASE_COORDS } from '../constants';
import type { BaseId } from '../types';
import { CONFIG, FEET_PER_UNIT } from './config';
import { forcedTarget } from './rules';
import type { HitData, Runner } from './types';

const BASE_IDX: Record<BaseId, number> = { home: 0, first: 1, second: 2, third: 3 };
const IDX_BASE: BaseId[] = ['home', 'first', 'second', 'third'];

/** 从某垒推进 amount 个垒；越过三垒视为「冲本垒」途中（to='home'），未得分 */
export function advanceTo(base: BaseId, amount: number): BaseId {
  const j = BASE_IDX[base] + amount;
  if (j >= 4) return 'home';
  return IDX_BASE[j];
}

export function distFeetBase(a: BaseId, b: BaseId): number {
  const [ax, ay] = BASE_COORDS[a];
  const [bx, by] = BASE_COORDS[b];
  return Math.hypot(ax - bx, ay - by) * FEET_PER_UNIT;
}

export function hitAdvanceAmount(hit: HitData): number {
  if (hit.type === 'fly') return hit.depth === 'deep' ? 2 : 0;
  return 1;
}

export function batterTarget(hit: HitData): BaseId {
  return hit.type === 'fly' && hit.depth === 'deep' ? 'second' : 'first';
}

/**
 * 击球后跑者进入推进中（不立即得分）。统一推进量、前位先处理，避免重复占垒。
 */
export function advanceRunnersOnHit(runners: Runner[], hit: HitData): Runner[] {
  const occ = new Set<BaseId>(
    runners.filter((r) => !r.out && !r.scored && r.base).map((r) => r.base as BaseId),
  );
  const sorted = [...runners]
    .filter((r) => !r.out && !r.scored && r.base)
    .sort((a, b) => BASE_IDX[b.base as BaseId] - BASE_IDX[a.base as BaseId]);

  return sorted.map((r) => {
    const base = r.base as BaseId;
    let amount: number;
    if (hit.type === 'fly') {
      amount = hit.depth === 'deep' ? 2 : 1;
    } else if (base === 'third') {
      amount = forcedTarget('third', occ) === 'home' ? 1 : 0;
    } else {
      amount = 1;
    }
    if (amount === 0) return r;
    const to = advanceTo(base, amount);
    const arrival = CONFIG.runnerReadTime + distFeetBase(base, to) / CONFIG.runnerSpeedFtPerSec;
    const forced = forcedTarget(base, occ) === to;
    return { ...r, base: null, from: base, to, progress: 0, arrivalTime: arrival, forced };
  });
}

/** 推进中的跑者抵达终点（to='home' 时记为得分） */
export function arriveRunner(r: Runner): Runner {
  if (r.out || r.scored) return r;
  if (r.to) {
    if (r.to === 'home') return { ...r, base: null, from: null, to: null, progress: 1, scored: true };
    return { ...r, base: r.to, from: null, to: null, forced: false, progress: 1 };
  }
  return r;
}

export function validateRunners(runners: Runner[], expectedIds: Set<number>): string[] {
  const errs: string[] = [];
  const seen = new Set<BaseId>();
  const allIds = new Set(runners.map((r) => r.id));
  for (const r of runners) {
    if (r.out || r.scored) continue;
    if (r.base) {
      if (seen.has(r.base)) errs.push(`垒位 ${r.base} 被重复占据`);
      seen.add(r.base);
    }
  }
  for (const id of expectedIds) {
    if (!allIds.has(id)) errs.push(`跑者 #${id} 凭空消失`);
  }
  return errs;
}

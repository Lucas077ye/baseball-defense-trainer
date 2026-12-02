import type { BaseId } from '../types';

/** 两好球后普通界外球不再增加好球数；否则好球 +1 */
export function foulStrike(strikes: number): number {
  return strikes < 2 ? strikes + 1 : strikes;
}

/** 触击界外：两好球前算一好球；两好球后触击界外 = 三振 */
export function buntFoulStrike(strikes: number): number {
  return strikes < 2 ? strikes + 1 : 3;
}

export function isWalk(balls: number): boolean {
  return balls >= 4;
}

export function isStrikeout(strikes: number): boolean {
  return strikes >= 3;
}

/** 给定「跑者所在垒」与「当前被占据的垒」，返回其是否被迫进垒及目标 */
export function forcedTarget(base: BaseId, occupied: ReadonlySet<BaseId>): BaseId | null {
  if (base === 'first') return 'second';
  if (base === 'second') return occupied.has('first') ? 'third' : null;
  if (base === 'third') return occupied.has('first') && occupied.has('second') ? 'home' : null;
  return null;
}

/** 内野高飞球条件：少于两出局，且一二垒有人或满垒（触击腾空球除外） */
export function isInfieldFlySituation(outs: number, occupied: ReadonlySet<BaseId>): boolean {
  return outs < 2 && occupied.has('first') && occupied.has('second');
}

/** 第三出局是否计分 */
export function runCountsOnThirdOut(
  kind: 'force' | 'batter-before-first' | 'tag',
  scoredBeforeOut: boolean,
): boolean {
  if (kind === 'force' || kind === 'batter-before-first') return false;
  return scoredBeforeOut;
}

/** 四坏球推进：只推动被迫进垒的跑者；满垒挤回一分 */
export function walkAdvance(
  runners: BaseId[],
): { advanced: BaseId[]; scoredRun: boolean } {
  const occupied = new Set(runners);
  const next: BaseId[] = [];
  let scoredRun = false;
  for (const b of runners) {
    const t = forcedTarget(b, occupied);
    if (t === 'home') {
      scoredRun = true;
    } else if (t) {
      next.push(t);
    } else {
      next.push(b);
    }
  }
  return { advanced: next, scoredRun };
}

/**
 * 不死三振：打者能否在第三好球未被接住时成为跑者。
 * - 两出局：无论一垒是否有人，都可跑。
 * - 少于两出局：一垒无人时可跑；一垒有人时打者出局。
 */
export function droppedThirdStrikeBatterRuns(outs: number, firstOccupied: boolean): boolean {
  if (outs >= 2) return true;
  return !firstOccupied;
}

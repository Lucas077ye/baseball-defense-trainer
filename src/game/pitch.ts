import { POSITION_NAMES } from '../constants';
import type { PositionId } from '../types';
import { CONFIG } from './config';
import type { Rng } from './rng';
import type { BattedType, Depth, HitData, PitchKind, PitchOutcome } from './types';

const INFIELD: PositionId[] = ['P', 'C', '1B', '2B', '3B', 'SS'];
const OUTFIELD: PositionId[] = ['LF', 'CF', 'RF'];

function weightedPick<T>(rng: Rng, entries: [T, number][]): T {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng.next() * total;
  for (const [v, w] of entries) {
    r -= w;
    if (r < 0) return v;
  }
  return entries[entries.length - 1][0];
}

/** 生成一次投球结果（含界内球） */
export function generatePitch(rng: Rng): PitchOutcome {
  const w = CONFIG.pitchWeights;
  const kind = weightedPick<PitchKind>(rng, [
    ['ball', w.ball],
    ['called-strike', w.calledStrike],
    ['swing-miss', w.swingMiss],
    ['foul', w.foul],
    ['in-play', w.inPlay],
  ]);

  if (kind !== 'in-play') {
    const text =
      kind === 'ball'
        ? '坏球'
        : kind === 'foul'
          ? '界外球'
          : kind === 'called-strike'
            ? '看好球'
            : '挥空好球';
    return { kind, hit: null, text };
  }

  const hit = generateHit(rng);
  return { kind, hit, text: describeHit(hit) };
}

export function generateHit(rng: Rng): HitData {
  const tw = CONFIG.battedTypeWeights;
  const type = weightedPick<BattedType>(rng, [
    ['grounder', tw.grounder],
    ['fly', tw.fly],
    ['line', tw.line],
  ]);

  let fielder: PositionId;
  if (type === 'grounder') {
    fielder = rng.pick(INFIELD);
  } else if (type === 'fly') {
    // 高飞球主要落向外野，也有内野小高飞
    fielder = weightedPick<PositionId>(rng, [
      ['LF', 3],
      ['CF', 3],
      ['RF', 3],
      ['P', 1],
      ['C', 1],
      ['1B', 1],
      ['2B', 1],
      ['3B', 1],
      ['SS', 1],
    ]);
  } else {
    fielder = rng.pick([...INFIELD, ...OUTFIELD]);
  }

  const depth: Depth =
    type === 'grounder'
      ? 'shallow'
      : type === 'fly'
        ? weightedPick<Depth>(rng, [
            ['shallow', 3],
            ['medium', 4],
            ['deep', 3],
          ])
        : weightedPick<Depth>(rng, [
            ['shallow', 3],
            ['medium', 3],
          ]);

  const reachable = type !== 'fly' || depth !== 'deep';

  return { type, fielder, depth, reachable };
}

export function describeHit(hit: HitData): string {
  const player = POSITION_NAMES[hit.fielder];
  if (hit.bunt && hit.buntPop) return `打者触击，球腾起形成${player}附近的小高飞。`;
  if (hit.bunt) {
    const dir = hit.bunt.direction === 'first' ? '沿一垒线' : hit.bunt.direction === 'third' ? '沿三垒线' : '在本垒附近';
    return `打者触击，球${dir}滚动，由${player}处理。`;
  }
  if (hit.type === 'grounder') return `打者打出地滚球，球沿地面滚向${player}。`;
  if (hit.type === 'line') return `打者打出平飞球，球较低、较快地飞向${player}。`;
  return `打者把球打高，落点在${player}负责的区域${hit.depth === 'deep' ? '后方较远处' : '附近'}。${hit.reachable ? '有队员能赶到落点，球还没有接住。' : '队员来不及在落地前接住，需要追球。'}`;
}

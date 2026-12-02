import { BASE_NAMES, POSITION_COORDS, POSITION_NAMES, POSITIONS } from '../constants';
import type { BaseId, FieldNode, PositionId } from '../types';
import { advanceRunnersOnHit, arriveRunner, batterTarget, distFeetBase } from './advance';
import { CONFIG, FEET_PER_UNIT, throwSuccessProb, throwTimeSec } from './config';
import { distFeet } from './field';
import { describeHit, generatePitch } from './pitch';
import { createRngAt, type Rng } from './rng';
import { buntFoulStrike, droppedThirdStrikeBatterRuns, forcedTarget, foulStrike, isInfieldFlySituation, isStrikeout, isWalk } from './rules';
import type {
  BatterState,
  Decision,
  DecisionAction,
  DecisionOption,
  DecisionStats,
  Feedback,
  FielderState,
  GameState,
  HitData,
  PitchOutcome,
  Rating,
  RouteSegment,
  Runner,
  Settlement,
} from './types';

const INFIELD: PositionId[] = ['P', 'C', '1B', '2B', '3B', 'SS'];
const OUTFIELD: PositionId[] = ['LF', 'CF', 'RF'];

function emptyStats(): DecisionStats {
  return { decisions: 0, participations: 0, recommended: 0, reasonable: 0, risky: 0, wrong: 0, timeout: 0, fieldFailures: 0 };
}

function defaultFielders(): Record<PositionId, FielderState> {
  const f = {} as Record<PositionId, FielderState>;
  for (const p of POSITIONS) f[p.id] = { pos: POSITION_COORDS[p.id], task: '守备' };
  return f;
}

function addLog(state: GameState, text: string): GameState {
  return { ...state, log: [...state.log, { n: state.log.length + 1, text }] };
}

function occupiedBases(runners: Runner[]): Set<BaseId> {
  const s = new Set<BaseId>();
  for (const r of runners) if (!r.out && !r.scored && r.base) s.add(r.base);
  return s;
}

function forceBases(preHitOccupied: Set<BaseId>): BaseId[] {
  const f: BaseId[] = ['first'];
  if (preHitOccupied.has('first')) f.push('second');
  if (preHitOccupied.has('first') && preHitOccupied.has('second')) f.push('third');
  if (preHitOccupied.has('first') && preHitOccupied.has('second') && preHitOccupied.has('third')) f.push('home');
  return f;
}

function fieldTime(hit: HitData): number {
  return CONFIG.pickupTime + (hit.reachable ? 0 : CONFIG.chaseTime);
}

function runnerArrival(r: Runner): number {
  return r.arrivalTime;
}

function isBase(n: FieldNode): n is BaseId {
  return n === 'home' || n === 'first' || n === 'second' || n === 'third';
}

function baseCoverer(base: BaseId): PositionId {
  return base === 'first' ? '1B' : base === 'second' ? '2B' : base === 'third' ? '3B' : 'C';
}

function posOf(base: BaseId): [number, number] {
  const p: Record<BaseId, [number, number]> = { home: [200, 415], first: [330, 280], second: [200, 150], third: [70, 280] };
  return p[base];
}

function resolveFielding(rng: Rng, hit: HitData): { fielded: boolean; caught: boolean } {
  if (!hit.reachable) return { fielded: false, caught: false };
  if (hit.type === 'fly') {
    const caught = rng.chance(CONFIG.flyCatchProb);
    return { fielded: caught, caught };
  }
  if (hit.type === 'line') {
    const caught = rng.chance(CONFIG.lineFieldProb);
    return { fielded: caught, caught };
  }
  const fielded = rng.chance(CONFIG.groundFieldProb);
  return { fielded, caught: false };
}

export function initGame(halfInningId: string, playerPosition: PositionId, seed: number): GameState {
  return {
    halfInningId,
    seed,
    drawIndex: 0,
    outs: 0,
    balls: 0,
    strikes: 0,
    runs: 0,
    pendingRuns: 0,
    thirdOutKind: null,
    battersFaced: 1,
    pitchCount: 0,
    runners: [],
    ball: { kind: 'pitcher' },
    fielders: defaultFielders(),
    playTime: 0,
    batter: null,
    playerPosition,
    phase: 'prepitch',
    playId: null,
    decisionId: null,
    pitch: null,
    hit: null,
    decision: null,
    feedback: null,
    catcherCall: null,
    log: [],
    stats: emptyStats(),
    runnerSeq: 0,
    playSeq: 0,
    decisionSeq: 0,
    followUps: 0,
    forceBases: [],
    pendingFly: null,
    pendingSteal: null,
    relay: null,
    pendingDropThird: false,
    settlement: null,
  };
}

export function submitCatcherCall(state: GameState, call: string): GameState {
  return { ...state, catcherCall: call };
}

// ============ 投球 ============
export function throwPitch(state: GameState): GameState {
  const rng = createRngAt(state.seed, state.drawIndex);

  // 盗垒（发生在投球过程中，与挥棒/触击协调）
  const steal = pickSteal(state, rng);
  if (steal) return setupSteal(state, steal, rng);

  // 触击
  if (rng.chance(CONFIG.buntProb)) return setupBunt(state, rng);

  let pitch = generatePitch(rng);
  // 保底安排不同职责的地滚球场景；高飞球仍由普通随机分布生成。
  if (state.stats.decisions < 2) {
    const player = state.playerPosition;
    const first = state.stats.decisions === 0;
    const partner: Record<PositionId, PositionId> = { P:'1B', C:'SS', '1B':'SS', '2B':'SS', SS:'2B', '3B':'SS', LF:'CF', CF:'RF', RF:'CF' };
    const primary = player === 'C' ? (first ? 'SS' : '3B') : first ? partner[player] : player;
    const hit: HitData = { type:'grounder',fielder:primary,depth:'shallow',reachable:true };
    pitch = {kind:'in-play',hit,text:describeHit(hit)};
  }
  let s: GameState = { ...state, pitch, drawIndex: rng.index(), pitchCount: state.pitchCount + 1, followUps: 0, feedback: null, decision: null, decisionId: null };
  if (pitch.kind === 'in-play') {
    return applyHit(s, pitch.hit!, createRngAt(s.seed, s.drawIndex));
  }
  return applyCount(s, pitch, createRngAt(s.seed, s.drawIndex));
}

interface StealInfo { runnerId: number; from: BaseId; to: BaseId; playHome: boolean; thirdStrategy: 'stay' | 'go-on-throw' | 'go-now' | null; observed: boolean; resolved: boolean }

function pickSteal(state: GameState, rng: Rng): StealInfo | null {
  const first = state.runners.find((r) => r.base === 'first' && !r.out && !r.scored);
  const second = state.runners.find((r) => r.base === 'second' && !r.out && !r.scored);
  const secondOcc = !!second || state.runners.some((r) => r.base === 'second' && !r.out && !r.scored);
  const thirdOcc = state.runners.some((r) => r.base === 'third' && !r.out && !r.scored);
  const targets: { runner: Runner; to: BaseId }[] = [];
  if (first && !secondOcc) targets.push({ runner: first, to: 'second' });
  if (second && !thirdOcc) targets.push({ runner: second, to: 'third' });
  if (targets.length === 0) return null;
  if (!rng.chance(CONFIG.stealProb)) return null;
  const pick = rng.pick(targets);
  const playHome = pick.to === 'second' && thirdOcc;
  return { runnerId: pick.runner.id, from: pick.runner.base as BaseId, to: pick.to, playHome, thirdStrategy: null, observed: false, resolved: false };
}

function setupSteal(state: GameState, steal: StealInfo, rng: Rng): GameState {
  const playId = `${state.halfInningId}-p${state.playSeq}`;
  const runners = state.runners.map((r) => {
    if (r.id === steal.runnerId) {
      const arrival = CONFIG.runnerReadTime + distFeetBase(steal.from, steal.to) / CONFIG.runnerSpeedFtPerSec;
      return { ...r, base: null, from: steal.from, to: steal.to, progress: 0, arrivalTime: arrival, forced: false };
    }
    return r;
  });
  const balls = state.balls + 1;
  // 第四坏球：盗垒伴随保送，必须进入完整保送结算，不能只加数字
  if (isWalk(balls)) {
    return resolveWalkWithSteal({ ...state, balls, runners, pitchCount: state.pitchCount + 1 }, steal, rng);
  }
  // 三垒跑者策略在事件生成时抽取并保存，不在观察时重抽
  const thirdStrategy = steal.playHome ? rng.pick(['stay', 'go-on-throw', 'go-now'] as const) : null;
  const withStrategy: StealInfo = { ...steal, thirdStrategy, observed: false, resolved: false };
  const st: GameState = {
    ...state, balls, runners, playId, playSeq: state.playSeq + 1, drawIndex: rng.index(),
    pitchCount: state.pitchCount + 1, followUps: 0, feedback: null, decision: null, decisionId: null,
    pendingSteal: withStrategy, ball: { kind: 'held', by: 'C' }, pitch: { kind: 'ball', hit: null, text: '投球（坏球），跑者起跑盗垒' },
  };
  const dec = stealDecision(st);
  if (dec) return { ...st, decision: dec, decisionId: `${playId}-d${st.decisionSeq}`, decisionSeq: st.decisionSeq + 1, phase: 'decision' };
  return autoResolveSteal(st);
}

/** 盗垒伴随第四坏球：打者保送上一垒、盗垒跑者到位、其他被迫跑者推进 */
function resolveWalkWithSteal(state: GameState, steal: StealInfo, rng: Rng): GameState {
  const arrived = state.runners.map((r) => (r.id === steal.runnerId ? arriveRunner(r) : r));
  const occ = occupiedBases(arrived);
  let scored = false;
  const advanced = arrived.map((r) => {
    if (r.out || r.scored) return r;
    const t = forcedTarget(r.base as BaseId, occ);
    if (t === 'home') { scored = true; return { ...r, base: null, from: null, to: null, progress: 1, scored: true }; }
    if (t) return { ...r, base: t, from: null, to: null, progress: 1 };
    return r;
  });
  const batterRunner: Runner = { id: state.runnerSeq, base: 'first', from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false };
  const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: '盗垒伴随四坏球，打者保送', changes: scored ? ['盗垒跑者到垒', '打者保送上一垒', '满垒挤回一分'] : ['盗垒跑者到垒', '打者保送上一垒'], reason: '第四坏球，打者保送；盗垒跑者按其目标垒落位。', route: [], playContinues: false };
  return settleIfDone(startNewBatter({ ...state, runs: state.runs + (scored ? 1 : 0), runners: [...advanced, batterRunner], runnerSeq: state.runnerSeq + 1, balls: 0, strikes: 0, pendingSteal: null, drawIndex: rng.index() }, fb));
}

function stealDecision(st: GameState): Decision | null {
  const p = st.playerPosition;
  const steal = st.pendingSteal!;
  const target = steal.to;
  const thirdRisk = steal.playHome;
  if (p === 'C') {
    if (!steal.observed) {
      const opts: DecisionOption[] = [];
      if (thirdRisk) opts.push({ id: 'observe-third', text: '先观察三垒跑者', rating: 'recommended', action: { type: 'observe-third' } });
      opts.push({ id: 'throw', text: `直接传${BASE_NAMES[target]}抓盗垒`, rating: 'recommended', action: { type: 'throw', to: target } });
      opts.push({ id: 'hold', text: '控球不冒险，让跑者上垒', rating: 'risky', action: { type: 'hold' } });
      return { kind: 'ball-handling', prompt: `${BASE_NAMES[steal.from]}跑者盗${BASE_NAMES[steal.to]}${thirdRisk ? '，三垒有人' : ''}。你（捕手）先怎么做？`, options: opts };
    }
    const thirdGone = st.runners.some((r) => r.from === 'third' && r.to === 'home' && !r.out && !r.scored);
    if (thirdGone) {
      return { kind: 'ball-handling', prompt: '观察结果：三垒跑者已启动冲本。你（捕手）如何处理？', options: [
        { id: 'tag-home', text: '持球保护本垒，准备触杀冲本跑者', rating: 'recommended', action: { type: 'tag-home' } },
        { id: 'throw', text: `传${BASE_NAMES[target]}争取触杀，承担本垒失分风险`, rating: 'risky', action: { type: 'throw', to: target } },
      ] };
    }
    return { kind: 'ball-handling', prompt: '观察结果：三垒跑者仍留垒。你（捕手）如何处理？', options: [
      { id: 'throw', text: `传${BASE_NAMES[target]}争取触杀盗垒跑者`, rating: 'recommended', action: { type: 'throw', to: target } },
      { id: 'hold', text: '控球保护本垒，让盗垒跑者到二垒', rating: 'reasonable', action: { type: 'hold' } },
    ] };
  }
  // 二垒手 / 游击手：按约定谁补二垒（默认游击手补二垒接球，二垒手补位）
  if (target === 'second') {
    if (p === 'SS') {
      return { kind: 'off-ball', prompt: '一垒跑者盗二垒，球队约定游击手补二垒接球。你（游击手）应如何接应？', options: [
        { id: 'cover', text: '到二垒接球并触杀跑者', rating: 'recommended', action: { type: 'cover', base: 'second' } },
        { id: 'stay', text: '留在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ] };
    }
    if (p === '2B') {
      return { kind: 'off-ball', prompt: '一垒跑者盗二垒，球队约定游击手补二垒接球。你（二垒手）应如何配合？', options: [
        { id: 'backup', text: '到二垒后方补位，防止漏接', rating: 'recommended', action: { type: 'backup', where: 'second' } },
        { id: 'cover', text: '也去二垒争接球', rating: 'risky', action: { type: 'cover', base: 'second' } },
        { id: 'stay', text: '留在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ] };
    }
  }
  if (target === 'third' && p === '3B') {
    return { kind: 'off-ball', prompt: '二垒跑者盗三垒。你（三垒手）应如何接应？', options: [
      { id: 'cover', text: '到三垒接球并触杀跑者', rating: 'recommended', action: { type: 'cover', base: 'third' } },
      { id: 'stay', text: '留在原地不动', rating: 'wrong', action: { type: 'stay' } },
    ] };
  }
  return null;
}

function autoResolveSteal(st: GameState): GameState {
  const steal = st.pendingSteal!;
  const rng = createRngAt(st.seed, st.drawIndex);
  const catcherThrow = rng.chance(throwSuccessProb(distFeet('C', steal.to)));
  const runner = st.runners.find((r) => r.id === steal.runnerId);
  const arrival = CONFIG.transferTime + throwTimeSec(distFeet('C', steal.to)) + CONFIG.receiveTime + CONFIG.tagTime;
  const out = catcherThrow && runner && arrival < runnerArrival(runner);
  const outs = st.outs + (out ? 1 : 0);
  const runners = st.runners.map((r) => (out && r.id === runner?.id ? { ...r, out: true, base: null, to: null } : r));
  const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: out ? `捕手传球${BASE_NAMES[steal.to]}，盗垒者出局` : '盗垒成功', changes: out ? [`出局数 ${outs}`] : [], reason: '队友按分工处理盗垒。', route: [{ from: 'C', to: steal.to, kind: 'throw' }], playContinues: false };
  return settleIfDone(endPlaySameAtBat({ ...st, runners, outs, pendingSteal: null, drawIndex: rng.index() }, fb));
}

function setupBunt(state: GameState, rng: Rng): GameState {
  const direction = rng.pick(['first', 'third', 'home'] as const);
  const isFoul = rng.chance(0.25);
  if (isFoul) {
    const strikes = buntFoulStrike(state.strikes);
    if (strikes >= 3) {
      const outs = state.outs + 1;
      const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: '两好球后触击界外', changes: ['打者三振出局', `出局数 ${outs}`], reason: '两好球后触击界外按三振处理。', route: [], playContinues: false };
      return settleIfDone(startNewBatter({ ...state, outs, strikes, drawIndex: rng.index() }, fb));
    }
    return addLog({ ...state, strikes, drawIndex: rng.index(), pitch: { kind: 'foul', hit: null, text: '触击界外' }, phase: 'pitch-result' }, `触击界外，球数 ${state.balls}-${strikes}`);
  }
  const isPop = rng.chance(CONFIG.buntPopProb);
  const fielder: PositionId = direction === 'first' ? '1B' : direction === 'third' ? '3B' : 'C';
  const hit: HitData = isPop
    ? { type: 'fly', fielder, depth: 'shallow', reachable: true, bunt: { direction }, buntPop: true }
    : { type: 'grounder', fielder, depth: 'shallow', reachable: true, bunt: { direction } };
  const pitch: PitchOutcome = { kind: 'in-play', hit, text: isPop ? `打者触击，球腾起形成${POSITION_NAMES[fielder]}附近的小高飞。` : `打者触击，球沿${direction === 'first' ? '一垒线' : direction === 'third' ? '三垒线' : '本垒附近'}滚动。` };
  let s: GameState = { ...state, pitch, drawIndex: rng.index(), pitchCount: state.pitchCount + 1, followUps: 0, feedback: null, decision: null, decisionId: null };
  return applyHit(s, hit, createRngAt(s.seed, s.drawIndex));
}

function applyCount(s: GameState, pitch: PitchOutcome, rng: Rng): GameState {
  let balls = s.balls;
  let strikes = s.strikes;
  if (pitch.kind === 'ball') balls += 1;
  else if (pitch.kind === 'called-strike' || pitch.kind === 'swing-miss') strikes += 1;
  else if (pitch.kind === 'foul') strikes = foulStrike(strikes);

  if (isWalk(balls)) {
    const occ = occupiedBases(s.runners);
    let scored = false;
    const runners = s.runners.map((r) => {
      if (r.out || r.scored) return r;
      const t = forcedTarget(r.base as BaseId, occ);
      if (t === 'home') { scored = true; return { ...r, base: null, from: null, to: null, progress: 1, scored: true }; }
      if (t) return { ...r, base: t, from: null, to: null, progress: 1 };
      return r;
    });
    const batterRunner: Runner = { id: s.runnerSeq, base: 'first', from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false };
    const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: '四坏球保送', changes: scored ? ['打者保送上一垒', '满垒挤回一分'] : ['打者保送上一垒'], reason: '四坏球，打者保送；只有被迫进垒的跑者前进。', route: [], playContinues: false };
    return startNewBatter({ ...s, runs: s.runs + (scored ? 1 : 0), runners: [...runners, batterRunner], runnerSeq: s.runnerSeq + 1 }, fb);
  }

  if (isStrikeout(strikes)) {
    const firstOcc = occupiedBases(s.runners).has('first');
    const batterRuns = droppedThirdStrikeBatterRuns(s.outs, firstOcc);
    if (rng.chance(CONFIG.droppedThirdStrikeProb)) {
      return droppedThirdStrike(s, batterRuns, rng);
    }
    const outs = s.outs + 1;
    const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: '三振出局', changes: ['打者三振出局', `出局数 ${outs}`], reason: '第三好球被接住，打者三振出局。', route: [], playContinues: false };
    return settleIfDone(startNewBatter({ ...s, outs, drawIndex: rng.index() }, fb));
  }

  return addLog({ ...s, balls, strikes, phase: 'pitch-result' }, `${pitch.text}，球数 ${balls}-${strikes}`);
}

// ============ 不死三振 ============
function droppedThirdStrike(s: GameState, batterRuns: boolean, rng: Rng): GameState {
  const playId = `${s.halfInningId}-p${s.playSeq}`;
  let batter: BatterState;
  let runners = s.runners;
  let outs = s.outs;
  if (batterRuns) {
    const arrival = CONFIG.runnerReadTime + distFeetBase('home', 'first') / CONFIG.runnerSpeedFtPerSec;
    batter = { id: s.runnerSeq, to: 'first', arrivalTime: arrival, status: 'running' };
    runners = [...s.runners, { id: s.runnerSeq, base: null, from: 'home', to: 'first', progress: 0, arrivalTime: arrival, forced: true, out: false, scored: false }];
  } else {
    batter = { id: s.runnerSeq, to: 'first', arrivalTime: 0, status: 'out' };
    outs += 1;
  }
  const st: GameState = {
    ...s, runners, batter, runnerSeq: s.runnerSeq + 1, outs, playId, playSeq: s.playSeq + 1,
    ball: { kind: 'loose', near: 'C' }, pendingDropThird: true, drawIndex: rng.index(),
    forceBases: batterRuns ? forceBases(new Set(occupiedBases(s.runners))) : [],
    pitch: { kind: 'swing-miss', hit: null, text: '第三好球捕手漏接' },
  };
  const dec = dropThirdDecision(st);
  if (dec) return { ...st, decision: dec, decisionId: `${playId}-d${st.decisionSeq}`, decisionSeq: st.decisionSeq + 1, phase: 'decision' };
  return autoResolveDropThird(st);
}

function dropThirdDecision(st: GameState): Decision | null {
  const p = st.playerPosition;
  const batterRuns = st.batter!.status === 'running';
  if (p === 'C') {
    if (batterRuns) {
      return { kind: 'ball-handling', prompt: '第三好球漏接，打者冲向一垒。你（捕手）如何处理？', options: [
        { id: 'tag', text: '就近触杀打者跑者', rating: 'recommended', action: { type: 'tag' } },
        { id: 'throw', text: '捡球传一垒封杀', rating: 'reasonable', action: { type: 'throw', to: 'first' } },
        { id: 'hold', text: '球已偏离、没有机会时控制住球', rating: 'risky', action: { type: 'hold' } },
      ] };
    }
    // 打者已出局（少于两出局且一垒有人）：球活，但不能处理打者
    return { kind: 'off-ball', prompt: '第三好球漏接，但一垒有人、少于两出局，打者已出局，球仍是活球。你（捕手）应如何做？', options: [
      { id: 'hold', text: '控球并观察其他跑者', rating: 'recommended', action: { type: 'hold' } },
      { id: 'backup', text: '到本垒准备处理冲本的跑者', rating: 'reasonable', action: { type: 'backup', where: 'home' } },
      { id: 'stay', text: '留在原地不动', rating: 'wrong', action: { type: 'stay' } },
    ] };
  }
  if (p === '1B') {
    if (!batterRuns) return null; // 打者已出局，一垒手无「处理打者」职责
    return { kind: 'off-ball', prompt: '第三好球漏接，打者冲向一垒。你（一垒手）应如何配合？', options: [
      { id: 'cover', text: '到一垒接球准备封杀', rating: 'recommended', action: { type: 'cover', base: 'first' } },
      { id: 'stay', text: '留在原地不动', rating: 'wrong', action: { type: 'stay' } },
    ] };
  }
  if (p === 'P') {
    return { kind: 'off-ball', prompt: '第三好球漏接，捕手可能传一垒。你（投手）应如何配合？', options: [
      { id: 'backup', text: '到本垒后方补位，防止偏传', rating: 'recommended', action: { type: 'backup', where: 'home' } },
      { id: 'stay', text: '留在投手丘不动', rating: 'wrong', action: { type: 'stay' } },
    ] };
  }
  return null;
}

function autoResolveDropThird(st: GameState): GameState {
  const batter = st.runners.find((r) => r.forced && r.to === 'first' && !r.out && !r.scored);
  const rng = createRngAt(st.seed, st.drawIndex);
  let next: GameState;
  if (batter) {
    const success = rng.chance(throwSuccessProb(distFeet('C', 'first')));
    const arrival = CONFIG.pickupTime + CONFIG.transferTime + throwTimeSec(distFeet('C', 'first')) + CONFIG.receiveTime;
    const out = success && arrival < runnerArrival(batter);
    const outs = st.outs + (out ? 1 : 0);
    const runners = st.runners.map((r) => (out && r.id === batter.id ? { ...r, out: true, base: null, to: null } : r));
    const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: out ? '捕手传一垒，打者跑者出局' : '打者跑者安全上垒', changes: out ? [`出局数 ${outs}`] : [], reason: '队友按分工处理不死三振。', route: [{ from: 'C', to: 'first', kind: 'throw' }], playContinues: false };
    next = { ...st, runners, outs, drawIndex: rng.index() };
    return settleIfDone(startNewBatter(next, fb));
  }
  const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: '打者已出局（一垒有人、少于两出局），球仍活', changes: [], reason: '队友控球，其他跑者按规则处理。', route: [], playContinues: false };
  return settleIfDone(startNewBatter({ ...st, pendingDropThird: false, drawIndex: rng.index() }, fb));
}

/** 捕手先观察三垒跑者：消耗观察时间；三垒跑者是否冲本由种子决定（不是「观察」本身造成）。
 *  冲本 → 捕手在本垒触杀（不产生 C→home 自我传球）；留垒 → 捕手控球。 */
function resolveCheckThrow(state: GameState, to: BaseId, opt: DecisionOption, rng: Rng): GameState {
  const delayed = { ...state, playTime: state.playTime + CONFIG.observeTime };
  const third = state.runners.find((r) => r.base === 'third' && !r.out && !r.scored);
  if (!third) return resolveThrow(delayed, to, opt, rng);
  const goes = rng.chance(0.5);
  if (!goes) {
    return endPlaySameAtBat(delayed, { choice: opt.text, rating: opt.rating, resultText: '三垒跑者留垒，捕手控球观察', changes: [], reason: '观察到三垒跑者未启动，捕手控球；盗垒跑者停稳。', route: [], playContinues: false });
  }
  const homeArrival = delayed.playTime + CONFIG.runnerReadTime + distFeetBase('third', 'home') / CONFIG.runnerSpeedFtPerSec;
  const runners: Runner[] = delayed.runners.map((r) => (r.id === third.id ? { ...r, base: null, from: 'third' as const, to: 'home' as const, progress: 0, arrivalTime: homeArrival } : r));
  return resolveTagAtHome({ ...delayed, runners }, third.id, opt);
}

/** 捕手已持球在本垒等待/触杀指定冲本跑者。
 *  触杀模型：守备员就位时刻 readyAt = playTime + tagTime；跑者到达本垒时刻 = runnerArrival。
 *  - readyAt <= runnerArrival：守备员先就位，等跑者到达本垒时才触杀（接触时刻 = runnerArrival，平手判守备方胜）；
 *  - readyAt >  runnerArrival：跑者先到，安全得分。
 *  两者都先把比赛时间推进到接触时刻、跑者进度置 1，再结算，避免「跑者尚未接近本垒就提前判出局」。 */
function resolveTagAtHome(state: GameState, runnerId: number, opt: DecisionOption): GameState {
  const runner = state.runners.find((r) => r.id === runnerId && !r.out && !r.scored);
  if (!runner) {
    return endPlaySameAtBat(state, { choice: opt.text, rating: opt.rating, resultText: '本垒无人可处理', changes: [], reason: '冲本跑者已不在场上。', route: [], playContinues: false });
  }
  const readyAt = state.playTime + CONFIG.tagTime;
  const contactAt = Math.max(readyAt, runnerArrival(runner));
  if (readyAt <= runnerArrival(runner)) {
    const outs = state.outs + 1;
    const outState: GameState = { ...state, playTime: contactAt, outs, thirdOutKind: outs === 3 ? 'tag' : null, runners: state.runners.map((r) => (r.id === runnerId ? { ...r, out: true, base: null, to: null, progress: 1 } : r)) };
    return settleIfDone(continueAfterOut(outState, opt, '捕手在本垒触杀冲本跑者', [`出局数 ${outs}`], `捕手已就位，等跑者到达本垒（第 ${contactAt.toFixed(1)} 秒）时触杀出局。`, [{ from: 'C', to: 'home', kind: 'run' }]));
  }
  return endPlaySameAtBat({ ...state, playTime: contactAt, runs: state.runs + 1, runners: state.runners.map((r) => (r.id === runnerId ? { ...r, base: null, from: null, to: null, progress: 1, scored: true } : r)) }, { choice: opt.text, rating: opt.rating, resultText: '冲本跑者先到本垒，安全得分', changes: ['失分 +1'], reason: `跑者第 ${contactAt.toFixed(1)} 秒先到本垒，捕手触杀不及，安全得分。`, route: [], playContinues: false });
}

/** 观察三垒跑者：消耗观察时间，按已保存策略更新跑者，然后交还第二次选择（不直接收尾） */
function resolveObserve(state: GameState, opt: DecisionOption, rng: Rng): GameState {
  const steal = state.pendingSteal!;
  const observedAt = state.playTime + CONFIG.observeTime;
  let runners = state.runners;
  if (steal.thirdStrategy === 'go-now') {
    const third = state.runners.find((r) => r.base === 'third' && !r.out && !r.scored);
    if (third) {
      const homeArrival = observedAt + CONFIG.runnerReadTime + distFeetBase('third', 'home') / CONFIG.runnerSpeedFtPerSec;
      runners = state.runners.map((r) => (r.id === third.id ? { ...r, base: null, from: 'third' as const, to: 'home' as const, progress: 0, arrivalTime: homeArrival } : r));
    }
  }
  const st: GameState = { ...state, runners, playTime: observedAt, drawIndex: rng.index(), pendingSteal: { ...steal, observed: true } };
  const dec = stealDecision(st)!;
  return { ...st, decision: dec, decisionId: `${state.playId}-d${state.decisionSeq}`, decisionSeq: state.decisionSeq + 1, phase: 'decision', feedback: { choice: opt.text, rating: opt.rating, resultText: '观察完成', changes: [], reason: '已观察三垒跑者当前动作，请据此决定下一步。', route: [], playContinues: true } };
}

/** 捕手按“tag-home”动作：持球在本垒触杀已冲本的三垒跑者 */
function resolveTagHomeAction(state: GameState, opt: DecisionOption): GameState {
  const third = state.runners.find((r) => r.from === 'third' && r.to === 'home' && !r.out && !r.scored);
  if (!third) {
    return endPlaySameAtBat(state, { choice: opt.text, rating: opt.rating, resultText: '本垒没有冲本跑者', changes: [], reason: '三垒跑者未冲本，捕手控球。', route: [], playContinues: false });
  }
  return resolveTagAtHome(state, third.id, opt);
}

/** 盗垒传球：若策略为“趁传冲本”，球一离手三垒跑者启动；其能否得分交由统一推进/第三出局计分逻辑 */
function resolveStealThrow(state: GameState, to: BaseId, opt: DecisionOption, rng: Rng): GameState {
  const steal = state.pendingSteal!;
  let st = startGoNow(state);
  if (steal.thirdStrategy === 'go-on-throw') {
    const third = st.runners.find((r) => r.base === 'third' && !r.out && !r.scored);
    if (third) {
      const homeArrival = st.playTime + CONFIG.runnerReadTime + distFeetBase('third', 'home') / CONFIG.runnerSpeedFtPerSec;
      st = { ...st, runners: st.runners.map((r) => (r.id === third.id ? { ...r, base: null, from: 'third' as const, to: 'home' as const, progress: 0, arrivalTime: homeArrival } : r)) };
    }
  }
  return resolveThrow(st, to, opt, rng);
}

function resolveTag(state: GameState, opt: DecisionOption): GameState {
  const batter = state.runners.find((r) => r.forced && r.to === 'first' && !r.out && !r.scored);  if (batter) {
    const tagTime = CONFIG.pickupTime + CONFIG.tagTime;
    if (tagTime < runnerArrival(batter)) {
      const outs = state.outs + 1;
      const outState: GameState = { ...state, outs, thirdOutKind: outs === 3 ? 'tag' : null, runners: state.runners.map((r) => (r.id === batter.id ? { ...r, out: true, base: null, to: null } : r)), pendingDropThird: false, decisionId: null, decision: null };
      return continueAfterOut(outState, opt, '触杀打者跑者出局', [`出局数 ${outs}`], '捕手就近触杀，打者跑者出局。', [{ from: state.playerPosition, to: 'first', kind: 'run' }]);
    }
  }
  return endPlay({ ...state, pendingDropThird: false }, opt, '触杀未成，打者安全上垒', ['打者安全'], '触杀太慢，打者跑者安全上垒。');
}

function finalizeRuns(state: GameState): Pick<GameState, 'runs' | 'pendingRuns' | 'thirdOutKind'> {
  const cancel = state.thirdOutKind === 'force' || state.thirdOutKind === 'batter';
  return { runs: state.runs + (cancel ? 0 : state.pendingRuns), pendingRuns: 0, thirdOutKind: null };
}

function startNewBatter(state: GameState, feedback: Feedback): GameState {
  return {
    ...state,
    ...finalizeRuns(state),
    battersFaced: state.battersFaced + 1,
    balls: 0,
    strikes: 0,
    playId: null,
    hit: null,
    decision: null,
    decisionId: null,
    pendingFly: null,
    pendingSteal: null,
    relay: null,
    pendingDropThird: false,
    followUps: 0,
    forceBases: [],
    ball: state.ball,
    playTime: state.playTime,
    batter: null,
    phase: 'feedback',
    feedback,
  };
}

/** go-now：按事件保存的策略，到时间就启动三垒跑者（不依赖观察按钮） */
function startGoNow(state: GameState): GameState {
  const steal = state.pendingSteal;
  if (!steal || steal.thirdStrategy !== 'go-now') return state;
  const third = state.runners.find((r) => r.base === 'third' && !r.out && !r.scored);
  if (!third) return state;
  const homeArrival = state.playTime + CONFIG.runnerReadTime + distFeetBase('third', 'home') / CONFIG.runnerSpeedFtPerSec;
  return { ...state, runners: state.runners.map((r) => (r.id === third.id ? { ...r, base: null, from: 'third' as const, to: 'home' as const, progress: 0, arrivalTime: homeArrival } : r)) };
}

/** 结束本次动作但打者仍在打席（盗垒等不结束打席的事件）：
 *  - 第三出局 → 结束半局；
 *  - 仍有活动跑者 → 活球继续（保留球权/时间/事件，交队友继续处理）；
 *  - 无活动跑者 → 活球结束、同一打席继续（球回投手）。 */
function endPlaySameAtBat(state: GameState, feedback: Feedback): GameState {
  const st = startGoNow(state);
  // 盗垒以「盗垒跑者到达目标垒」为结算时刻：把时间推进到该时刻，跑者才真正到垒
  const stealRunner = st.pendingSteal ? st.runners.find((r) => r.id === st.pendingSteal!.runnerId) : null;
  const resolvedAt = stealRunner && stealRunner.to && !stealRunner.out && !stealRunner.scored
    ? Math.max(st.playTime, stealRunner.arrivalTime)
    : st.playTime;
  const arrived = updateAtTime({ ...st, playTime: resolvedAt });
  if (arrived.outs >= 3) {
    return settleIfDone({ ...arrived, playId: null, hit: null, decision: null, decisionId: null, pendingFly: null, pendingSteal: null, relay: null, pendingDropThird: false, followUps: 0, forceBases: [], batter: null, phase: 'feedback', feedback: { ...feedback, playContinues: false } });
  }
  const active = arrived.runners.filter((r) => !r.out && !r.scored && r.to);
  if (active.length > 0) {
    // 活球继续：保留事件身份（盗垒已处理但打席未结束）、球权、累计时间与跑者状态
    const steal = arrived.pendingSteal ? { ...arrived.pendingSteal, resolved: true } : null;
    return { ...arrived, pendingSteal: steal, decision: null, decisionId: null, pendingFly: null, relay: null, pendingDropThird: false, followUps: 0, forceBases: [], phase: 'feedback', feedback: { ...feedback, playContinues: true } };
  }
  // 活球结束、同一打席继续：把本次已到本垒的得分统一入账
  const finalized = { ...arrived, ...finalizeRuns(arrived) };
  return {
    ...finalized,
    playId: null,
    hit: null,
    decision: null,
    decisionId: null,
    pendingFly: null,
    pendingSteal: null,
    relay: null,
    pendingDropThird: false,
    followUps: 0,
    forceBases: [],
    ball: { kind: 'pitcher' },
    batter: null,
    phase: 'feedback',
    feedback,
  };
}

function arrivedRunners(state: GameState): GameState {
  const before = state.runners.filter((r) => r.scored).length;
  const runners = state.runners.map(arriveRunner);
  const after = runners.filter((r) => r.scored).length;
  return { ...state, runners, pendingRuns: state.pendingRuns + Math.max(0, after - before) };
}

// ============ 界内球 ============
function applyHit(s: GameState, hit: HitData, rng: Rng): GameState {
  const occBefore = occupiedBases(s.runners);
  const infieldFly = hit.type === 'fly' && hit.reachable && INFIELD.includes(hit.fielder) && isInfieldFlySituation(s.outs, occBefore) && !hit.buntPop;
  const force = forceBases(occBefore);
  const playId = `${s.halfInningId}-p${s.playSeq}`;
  const canBeCaught = (hit.type === 'fly' || hit.type === 'line') && hit.reachable;

  const batterTo = batterTarget(hit);
  const batterArrival = CONFIG.runnerReadTime + distFeetBase('home', batterTo) / CONFIG.runnerSpeedFtPerSec;
  const batter: BatterState = { id: s.runnerSeq, to: batterTo, arrivalTime: batterArrival, status: canBeCaught ? 'undecided' : 'running' };

  // 可被接住的球：跑者先原地（接住→原地；漏接→被迫推进）
  const advanced = canBeCaught ? s.runners.filter((r) => !r.out && !r.scored) : advanceRunnersOnHit(s.runners, hit);
  const batterRunner: Runner | null = batter.status === 'running'
    ? { id: batter.id, base: null, from: 'home', to: batterTo, progress: 0, arrivalTime: batterArrival, forced: true, out: false, scored: false }
    : null;
  const allRunners = batterRunner ? [...advanced, batterRunner] : advanced;

  let st: GameState = {
    ...s,
    runners: allRunners,
    batter,
    runnerSeq: s.runnerSeq + 1,
    playId,
    playSeq: s.playSeq + 1,
    hit,
    forceBases: force,
    playTime: fieldTime(hit),
    drawIndex: rng.index(),
    followUps: 0,
    feedback: null,
    decision: null,
    decisionId: null,
    pendingFly: null,
  };

  if (infieldFly) {
    const outs = st.outs + 1;
    const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: '内野高飞球，打者出局（活球）', changes: ['打者因内野高飞球规则出局'], reason: '内野高飞球：少于两出局且一二垒或满垒，裁判宣告后打者出局，球不死。', route: [], playContinues: false };
    return startNewBatter({ ...st, outs, batter: { ...batter, status: 'out' }, runners: advanced }, fb);
  }

  if (hit.type === 'fly' && hit.reachable) {
    const candidates = flyCandidates(hit.fielder);
    if (candidates.includes(st.playerPosition)) {
      return { ...st, pendingFly: { candidates }, decision: callDecision(st), decisionId: `${playId}-d${st.decisionSeq}`, decisionSeq: st.decisionSeq + 1, phase: 'decision' };
    }
    return resolveFlyCatch(st, hit.fielder, rng, null);
  }

  if (hit.type === 'line' && hit.reachable) {
    // 内野手对飞向外野的平飞球：先给补位/接力决策，再由队友处理接球
    if (OUTFIELD.includes(hit.fielder) && INFIELD.includes(st.playerPosition) && st.playerPosition !== hit.fielder) {
      const dec = offBallDecision({ ...st, ball: { kind: 'held', by: hit.fielder } }, hit);
      if (dec) {
        return { ...st, ball: { kind: 'held', by: hit.fielder }, decision: dec, decisionId: `${playId}-d${st.decisionSeq}`, decisionSeq: st.decisionSeq + 1, phase: 'decision', feedback: { choice: '', rating: 'reasonable', resultText: '', changes: [], reason: '', route: [], playContinues: true } };
      }
    }
    const { caught } = resolveFielding(rng, hit);
    st = { ...st, drawIndex: rng.index() };
    if (caught) {
      const outs = st.outs + 1;
      const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: `${POSITION_NAMES[hit.fielder]} 接杀平飞球`, changes: ['打者接杀出局'], reason: '平飞球被空中接住，打者出局，跑者原地。', route: [], playContinues: false };
      return startNewBatter({ ...st, outs, batter: { ...batter, status: 'out' }, runners: advanced }, fb);
    }
    return activateBatterOnDrop(st);
  }

  if (hit.type === 'grounder' && !hit.bunt && st.stats.decisions < 2) {
    const own = st.playerPosition === hit.fielder;
    const dec: Decision = own ? { kind:'ball-handling',prompt:'地滚球正向你滚来。先怎样处理这颗球？',options:[
      {id:'field',text:'迎球并挡在球后，接稳后再判断传球',rating:'recommended',action:{type:'chase'}},
      {id:'wait',text:'留在原地等球，准备接球',rating:'risky',action:{type:'stay'}}
    ] } : offBallDecision(st, hit)!;
    return {...st,pendingGround:true,ball:{kind:'loose',near:hit.fielder},decision:dec,decisionId:`${playId}-d${st.decisionSeq}`,decisionSeq:st.decisionSeq+1,phase:'decision'};
  }
  if (hit.type === 'grounder') {
    const { fielded } = resolveFielding(rng, hit);
    st = { ...st, drawIndex: rng.index() };
    if (!fielded) return handleLoose(st, hit.fielder);
    st = { ...st, ball: { kind: 'held', by: hit.fielder } };
    const dec = generateDecision(st, hit);
    if (dec) return { ...st, decision: dec, decisionId: `${playId}-d${st.decisionSeq}`, decisionSeq: st.decisionSeq + 1, phase: 'decision' };
    return autoResolve(st, hit);
  }

  // 深远高飞球（不可达）
  return handleLoose(st, hit.fielder);
}

function activateBatterOnDrop(st: GameState): GameState {
  const batter = st.batter!;
  const batterRunner: Runner = { id: batter.id, base: null, from: 'home', to: batter.to, progress: 0, arrivalTime: batter.arrivalTime, forced: true, out: false, scored: false };
  const advanced = advanceRunnersOnHit(st.runners, st.hit!);
  return handleLoose({ ...st, batter: { ...batter, status: 'running' }, runners: [...advanced, batterRunner] }, st.hit!.fielder);
}

function flyCandidates(primary: PositionId): PositionId[] {
  if (OUTFIELD.includes(primary)) return OUTFIELD.filter((p) => p === primary || adjacentOutfield(primary, p));
  return [primary];
}

function adjacentOutfield(a: PositionId, b: PositionId): boolean {
  if (a === b) return true;
  const order: PositionId[] = ['LF', 'CF', 'RF'];
  return Math.abs(order.indexOf(a) - order.indexOf(b)) === 1;
}

function callDecision(st: GameState): Decision {
  const p = st.playerPosition;
  const primary = st.hit!.fielder;
  // 球队约定：队友已明确认领、接球责任清楚时，不再喊「你来」；自己安静并做好补位。
  if (p === primary) {
    return {
      kind: 'communication',
      prompt: `${POSITION_NAMES[primary]} 负责的区域落下高飞球，尚无人认领。你应如何做？`,
      options: [
        { id: 'mine', text: '清楚喊「我来」，并接球', rating: 'recommended', action: { type: 'call-mine' } },
        { id: 'yours', text: '喊「你的」，让给队友', rating: 'wrong', action: { type: 'call-yours' } },
        { id: 'stay', text: '不喊，站在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ],
    };
  }
  return {
    kind: 'communication',
    prompt: `${POSITION_NAMES[primary]} 已负责该区域的高飞球。你（${POSITION_NAMES[p]}）应如何做？`,
    options: [
      { id: 'backup', text: '不重复喊声，让开接球路线，到队友身后补位', rating: 'recommended', action: { type: 'backup', where: primary } },
      { id: 'mine', text: '喊「我来」，与队友争接球', rating: 'risky', action: { type: 'call-mine' } },
      { id: 'stay', text: '不喊，站在原地不动', rating: 'wrong', action: { type: 'stay' } },
    ],
  };
}

function resolveFlyCatch(st: GameState, catcher: PositionId, rng: Rng, opt: DecisionOption | null): GameState {
  const caught = rng.chance(CONFIG.flyCatchProb);
  let s2: GameState = { ...st, drawIndex: rng.index(), pendingFly: null, decisionId: null, decision: null };
  if (caught) {
    const outs = s2.outs + 1;
    s2 = { ...s2, outs, batter: { ...s2.batter!, status: 'out' }, ball: { kind: 'held', by: catcher } };
    const fb: Feedback = opt
      ? { choice: opt.text, rating: opt.rating, resultText: `${POSITION_NAMES[catcher]} 接杀`, changes: [`出局数 ${outs}`], reason: '认领/让球后接住高飞球，打者出局。', route: [{ from: catcher, to: catcher, kind: 'run' }], playContinues: false }
      : { choice: '—', rating: 'reasonable', resultText: `${POSITION_NAMES[catcher]} 接杀`, changes: [`出局数 ${outs}`], reason: '接住高飞球，打者出局。', route: [], playContinues: false };
    return afterCaught(s2, fb);
  }
  return activateBatterOnDrop(addLog(s2, `${POSITION_NAMES[catcher]} 漏接高飞球`));
}

function afterCaught(st: GameState, fb: Feedback): GameState {
  st = { ...st, forceBases: [] };
  const third = st.runners.find((r) => r.base === 'third' && !r.out && !r.scored);
  if (third && st.outs < 3) {
    st = { ...st, runners: st.runners.map(r => r.id === third.id ? { ...r, base: null, from: 'third', to: 'home', progress: 0, forced: false, arrivalTime: st.playTime + CONFIG.runnerReadTime + 90 / CONFIG.runnerSpeedFtPerSec } : r) };
    const dec = tagUpDecision(st);
    if (dec) return { ...st, decision: dec, decisionId: `${st.playId}-d${st.decisionSeq}`, decisionSeq: st.decisionSeq + 1, phase: 'decision' };
  }
  if (third && st.outs < 3) return autoResolve(st, st.hit!);
  return startNewBatter(st, fb);
}

function tagUpDecision(st: GameState): Decision | null {
  const p = st.playerPosition;
  const holder = st.ball.kind === 'held' ? st.ball.by : null;
  if (p === 'C') {
    return {
      kind: 'off-ball',
      prompt: '高飞球已被接住，三垒跑者在接球后离垒，正在冲本垒，你（捕手）应如何处理？',
      options: [
        { id: 'cover', text: '守在本垒前，接回传后触杀', rating: 'recommended', action: { type: 'cover', base: 'home' } },
        { id: 'call', text: '指挥外野直传本垒', rating: 'reasonable', action: { type: 'call-throw', target: 'home' } },
        { id: 'stay', text: '站在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ],
    };
  }
  if (p === holder) {
    return {
      kind: 'ball-handling',
      prompt: '高飞球已被接住，三垒跑者在接球后离垒，正在冲本垒，你应如何处理？',
      options: [
        { id: 'home', text: '直传本垒，争取触杀', rating: 'recommended', action: { type: 'throw', to: 'home' } },
        { id: 'hold', text: '拿住球让跑者得分', rating: 'risky', action: { type: 'hold' } },
      ],
    };
  }
  return null;
}

// ============ 漏接/失误/失败后的连续处理 ============
function currentPos(st: GameState, node: FieldNode): [number, number] {
  return isBase(node) ? posOf(node) : st.fielders[node].pos;
}
function distance(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0]-b[0], a[1]-b[1]) * FEET_PER_UNIT;
}
function handleLoose(st: GameState, near: FieldNode): GameState {
  const origin = currentPos(st, near);
  const landing: [number, number] = [origin[0] + 24, origin[1] + 20];
  const chaser = [...POSITIONS].sort((a,b) => distance(st.fielders[a.id].pos, landing)-distance(st.fielders[b.id].pos, landing))[0].id;
  return { ...st, ball: { kind: 'loose', near: chaser, pos: landing }, followUps: st.followUps + 1,
    decision: null, decisionId: null, phase: 'feedback', feedback: {
      // 保留上一步的具体原因（如「接应者未到位」），不要一律改成「未被控制」
      choice: st.feedback?.choice ?? '处理球',
      rating: st.feedback?.rating ?? 'reasonable',
      resultText: st.feedback?.resultText ?? '球未被控制，继续追球',
      changes: st.feedback?.changes ?? [],
      reason: st.feedback?.reason ?? '球仍活着；下一步按实际站位追球。',
      route: st.feedback?.route ?? [],
      playContinues: true,
    } };
}
function recoverByTeammate(st: GameState, text: string): GameState {
  return recoverLoose(st, st.ball.kind === 'loose' ? st.ball.near : st.playerPosition, text);
}
function recoverLoose(st: GameState, who: PositionId, text: string): GameState {
  if (st.ball.kind !== 'loose') return st;
  const target = st.ball.pos ?? st.fielders[st.ball.near].pos;
  const elapsed = distance(st.fielders[who].pos, target) / CONFIG.runnerSpeedFtPerSec + CONFIG.pickupTime;
  const next = { ...st, playTime: st.playTime + elapsed, fielders: { ...st.fielders, [who]: { pos: target, task: '控球' } }, ball: { kind: 'held' as const, by: who } };
  const timed = updateAtTime(next);
  return { ...timed, phase: 'feedback', decision: null, decisionId: null,
    feedback: { choice: text, rating: 'reasonable', resultText: `${POSITION_NAMES[who]}追到球（${elapsed.toFixed(2)}秒）`, changes: [], reason: '已恢复控球，继续判断回传机会。', route: [], playContinues: true } };
}
/** 某守备员在时刻 t 的实际位置（移动途中按时间插值） */
function fielderPosAt(st: GameState, id: PositionId, t: number): [number, number] {
  const f = st.fielders[id];
  if (!f.move) return f.pos;
  if (t >= f.move.arrive) return f.move.to;
  if (t <= f.move.start) return f.move.from;
  const k = (t - f.move.start) / (f.move.arrive - f.move.start);
  return [f.move.from[0] + (f.move.to[0] - f.move.from[0]) * k, f.move.from[1] + (f.move.to[1] - f.move.from[1]) * k];
}

/** 开始一次守备移动：只登记，不立即改坐标 */
function startMove(fielders: GameState['fielders'], p: PositionId, dest: [number, number], playTime: number, task: string, role?: GameState['fielders'][PositionId]['role'], roleTarget?: BaseId | PositionId): void {
  const from = fielders[p].pos;
  const d = distance(from, dest);
  const travel = d / CONFIG.fielderSpeedFtPerSec;
  fielders[p] = { ...fielders[p], task, role, roleTarget, move: { from, to: dest, start: playTime, arrive: playTime + travel } };
}

function updateAtTime(st: GameState): GameState {
  const before = st.runners.filter(r => r.scored).length;
  const runners = st.runners.map(r => !r.out && !r.scored && r.to && r.arrivalTime <= st.playTime ? arriveRunner(r) : r);
  const fielders = { ...st.fielders };
  for (const id of Object.keys(fielders) as PositionId[]) {
    const f = fielders[id];
    if (f.move && st.playTime >= f.move.arrive) {
      fielders[id] = { ...f, pos: f.move.to, move: undefined };
    }
  }
  return { ...st, runners, fielders, pendingRuns: st.pendingRuns + runners.filter(r => r.scored).length - before };
}

function looseBallDecision(st: GameState): Decision | null {
  const p = st.playerPosition;
  const near = st.ball.kind === 'loose' ? st.ball.near : null;
  if (near !== p) return null;
  return {
    kind: 'off-ball',
    prompt: '球落地未接住，你应如何处理？',
    options: [
      { id: 'chase', text: '自己追球并控制住', rating: 'recommended', action: { type: 'chase' } },
      { id: 'yours', text: '让队友追，自己回防补位', rating: 'reasonable', action: { type: 'call-yours' } },
    ],
  };
}

// ============ 决策生成 ============
function generateDecision(st: GameState, hit: HitData): Decision | null {
  const p = st.playerPosition;
  if (hit.fielder === p) return ballHandlingDecision(st);
  return offBallDecision(st, hit);
}

function ballHandlingDecision(st: GameState): Decision {
  const p = st.playerPosition;
  const force = new Set(st.forceBases);
  const outs = st.outs;
  const opts: DecisionOption[] = [];
  const lead = (['home', 'third', 'second', 'first'] as BaseId[]).find((b) => force.has(b));
  const primary: BaseId = lead ?? 'first';

  if (p === '1B' && force.has('first')) {
    opts.push({ id: 'step-first', text: '自己踩一垒封杀打者', rating: 'recommended', action: { type: 'step', base: 'first' } });
  }
  opts.push({ id: `throw-${primary}`, text: primary === 'first' ? '传一垒封杀打者' : `传${BASE_NAMES[primary]}封杀前位跑者`, rating: 'recommended', action: { type: 'throw', to: primary } });
  if (force.has('second') && primary !== 'second') opts.push({ id: 'throw-second', text: '传二垒（双杀中转）', rating: 'reasonable', action: { type: 'throw', to: 'second' } });
  const nonForce = (['third', 'second'] as BaseId[]).find((b) => !force.has(b) && b !== primary);
  if (nonForce) opts.push({ id: `throw-${nonForce}`, text: `传${BASE_NAMES[nonForce]}`, rating: 'wrong', action: { type: 'throw', to: nonForce } });
  opts.push({ id: 'hold', text: '拿住球不再处理', rating: force.size > 1 || outs < 2 ? 'risky' : 'reasonable', action: { type: 'hold' } });
  return { kind: 'ball-handling', prompt: `你（${POSITION_NAMES[p]}）已控制住球，出局数 ${outs}。你应如何处理？`, options: opts.slice(0, 4) };
}

function offBallDecision(st: GameState, hit: HitData): Decision | null {
  const p = st.playerPosition;
  const occ = occupiedBases(st.runners);
  if (p === 'P' && hit.type === 'grounder' && hit.fielder === '1B') {
    return {kind:'off-ball',prompt:'一垒手离开垒包，向内场接地滚球。一垒目前无人接应。你是投手，现在该做什么？',options:[
      {id:'cover-first',text:'跑到一垒补位，准备接一垒手的传球',rating:'recommended',action:{type:'cover',base:'first'}},
      {id:'stay',text:'留在投手丘不动',rating:'wrong',action:{type:'stay'}}
    ]};
  }
  if (p === 'C' && hit.type === 'grounder' && INFIELD.includes(hit.fielder) && hit.fielder !== 'C' && !st.runners.some(r => !r.out && !r.scored && (r.base === 'third' || r.to === 'home'))) {
    return {kind:'off-ball',prompt: st.forceBases.includes('second') ? '内野准备二垒转一垒双杀，本垒没有迫近的跑者。你作为捕手怎样配合？' : '内野手处理地滚球，准备传一垒，本垒没有迫近的跑者。你作为捕手怎样配合？',options:[
      {id:'backup-first',text:'沿一垒线跟进，到一垒后方补位，防止暴传',rating:'recommended',action:{type:'backup',where:'first'}},
      {id:'stay',text:'留在本垒后方不参与补位',rating:'risky',action:{type:'stay'}}
    ]};
  }
  if (p === 'C') {
    return {
      kind: 'off-ball',
      prompt: `球由${POSITION_NAMES[hit.fielder]}处理，你作为捕手应去哪里接应？`,
      options: [
        { id: 'home', text: '守在本垒前准备接回传', rating: 'recommended', action: { type: 'cover', base: 'home' } },
        { id: 'stay', text: '留在本垒后不动', rating: 'risky', action: { type: 'stay' } },
      ],
    };
  }
  if (OUTFIELD.includes(p) && OUTFIELD.includes(hit.fielder) && p !== hit.fielder) {
    return {
      kind: 'off-ball',
      prompt: `球到${POSITION_NAMES[hit.fielder]}，你（${POSITION_NAMES[p]}）应如何补位？`,
      options: [
        { id: 'backup', text: `到${POSITION_NAMES[hit.fielder]}身后补位`, rating: 'recommended', action: { type: 'backup', where: hit.fielder } },
        { id: 'stay', text: '站在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ],
    };
  }
  if (p !== 'P' && INFIELD.includes(p) && OUTFIELD.includes(hit.fielder)) {
    const coverBase = coverBaseFor(p, occ);
    return {
      kind: 'off-ball',
      prompt: `球到${POSITION_NAMES[hit.fielder]}，你（${POSITION_NAMES[p]}）应如何补位？`,
      options: [
        { id: 'cover', text: `补${BASE_NAMES[coverBase]}`, rating: 'recommended', action: { type: 'cover', base: coverBase } },
        { id: 'relay', text: '进入接力位置', rating: 'reasonable', action: { type: 'relay', target: coverBase } },
        { id: 'stay', text: '站在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ],
    };
  }
  if (p !== 'P' && INFIELD.includes(p) && INFIELD.includes(hit.fielder) && p !== hit.fielder) {
    const coverBase = p === '1B' ? 'first' : p === '3B' ? 'third' : 'second';
    return {
      kind: 'off-ball',
      prompt: `球到${POSITION_NAMES[hit.fielder]}，你（${POSITION_NAMES[p]}）应如何补位？`,
      options: [
        { id: 'cover', text: `补${BASE_NAMES[coverBase]}`, rating: 'recommended', action: { type: 'cover', base: coverBase } },
        { id: 'backup', text: '到接球队员身后补位', rating: 'reasonable', action: { type: 'backup', where: hit.fielder } },
        { id: 'stay', text: '站在原地不动', rating: 'wrong', action: { type: 'stay' } },
      ],
    };
  }
  if (p === 'P') {
    // 根据本次回传目标决定补位方向（回本垒 → 本垒后方；回三垒 → 三垒后方）
    const target: BaseId = occ.has('third') ? 'home' : occ.has('first') ? 'third' : 'third';
    const other: BaseId = target === 'home' ? 'third' : 'home';
    return {
      kind: 'off-ball',
      prompt: `外野回传目标为${BASE_NAMES[target]}。你（投手）应如何补位？`,
      options: [
        { id: 'backup', text: `到${BASE_NAMES[target]}后方沿传球线补位，防偏传`, rating: 'recommended', action: { type: 'backup', where: target } },
        { id: 'backup-other', text: `到${BASE_NAMES[other]}后方补位`, rating: 'wrong', action: { type: 'backup', where: other } },
        { id: 'cut', text: '留在内场准备截球', rating: 'reasonable', action: { type: 'relay', target } },
        { id: 'stay', text: '留在投手丘不动', rating: 'wrong', action: { type: 'stay' } },
      ],
    };
  }
  return null;
}

function coverBaseFor(p: PositionId, occ: Set<BaseId>): BaseId {
  if (occ.has('third')) return 'home';
  if (p === '3B') return 'third';
  return 'second';
}

// ============ 执行 ============
export function chooseOption(state: GameState, decisionId: string, optionId: string): GameState {
  if (state.phase !== 'decision' || !state.decision || state.decisionId !== decisionId) return state;
  const opt = state.decision.options.find((o) => o.id === optionId);
  if (!opt) return state;
  const rng = createRngAt(state.seed, state.drawIndex);
  let res = resolveAction(state, opt, rng);
  res = recordRating(res, opt.rating);
  const useful = opt.rating !== 'wrong' && opt.rating !== 'risky' && !['stay','hold','call-yours'].includes(opt.action.type);
  if (useful) res = { ...res, stats: {...res.stats, participations: (state.stats.participations ?? 0) + 1} };
  // 玩家反馈始终解释自己的职责，不用队友的后续动作代替。
  if (state.decision.kind === 'off-ball' && res.feedback) {
    const expected = state.decision.options.find(o => o.rating === 'recommended');
    const reason = opt.action.type === 'stay'
      ? `你是${POSITION_NAMES[state.playerPosition]}。本题需要你${expected?.text ?? '参与接应'}；留在原地没有完成这项任务，不计有效参与。`
      : `你是${POSITION_NAMES[state.playerPosition]}，本次任务是${opt.text}。队友的接球、传球会在后续步骤单独显示。`;
    res = {...res,feedback:{...res.feedback,choice:opt.text,rating:opt.rating,reason}};
  }
  return settleIfDone(res);
}

export function timeoutDecision(state: GameState, decisionId: string): GameState {
  if (state.phase !== 'decision' || state.decisionId !== decisionId) return state;
  const delayed = { ...state, playTime: state.playTime + 1, stats: { ...state.stats, decisions: state.stats.decisions + 1, timeout: state.stats.timeout + 1 } };
  const opt: DecisionOption = { id: 'timeout', text: '超时：迟疑一秒', rating: 'wrong', action: { type: 'stay' } };
  let result: GameState;
  if (state.pendingGround) result = resolveAction(delayed,opt,createRngAt(state.seed,state.drawIndex));
  else if (state.pendingFly) result = resolveFlyCatch(delayed, state.hit!.fielder, createRngAt(state.seed, state.drawIndex), opt);
  else if (state.ball.kind === 'loose') result = recoverByTeammate(delayed, opt.text);
  else result = autoResolve(delayed, state.hit!);
  return settleIfDone({ ...result, feedback: result.feedback ? { ...result.feedback, choice: opt.text, rating: 'wrong' } : null });
}

function recordRating(state: GameState, rating: Rating): GameState {
  const stats = { ...state.stats, decisions: state.stats.decisions + 1 };
  if (rating === 'recommended') stats.recommended += 1;
  else if (rating === 'reasonable') stats.reasonable += 1;
  else if (rating === 'risky') stats.risky += 1;
  else stats.wrong += 1;
  return { ...state, stats };
}

function settleIfDone(state: GameState): GameState {
  if (state.outs >= 3 && state.phase !== 'settlement') {
    const fin = { ...state, ...finalizeRuns(state) };
    return { ...fin, phase: 'settlement', settlement: buildSettlement(fin) };
  }
  return state;
}

function resolveAction(state: GameState, opt: DecisionOption, rng: Rng): GameState {
  const action = opt.action;
  if (state.pendingGround) {
    let st: GameState = {...state,pendingGround:false,decision:null,decisionId:null,ball:{kind:'held',by:state.hit!.fielder}};
    if (state.playerPosition !== state.hit!.fielder) st=resolveOffBall(st,action,opt);
    const result=resolveFielding(rng,state.hit!);
    st={...st,drawIndex:rng.index()};
    if (!result.fielded) return handleLoose(st,state.hit!.fielder);
    return {...st,phase:'feedback',feedback:{choice:opt.text,rating:opt.rating,resultText:POSITION_NAMES[state.hit!.fielder]+'接稳了地滚球',changes:[],reason:'接下来由持球人处理，其他队员继续接应和补位。',route:st.feedback?.route ?? [],playContinues:true}};
  }
  if (state.pendingFly) {
    if (action.type === 'call-mine') return resolveFlyCatch(state, state.playerPosition, rng, opt);
    if (action.type === 'call-yours') return resolveFlyCatch(state, state.hit!.fielder, rng, opt);
    if (action.type === 'backup') {
      const p = state.playerPosition;
      const fielders = { ...state.fielders, [p]: { pos: backupPos(state.hit!.fielder), task: '身后补位' } };
      return resolveFlyCatch({ ...state, fielders }, state.hit!.fielder, rng, opt);
    }
  }
  switch (action.type) {
    case 'throw':
      if (state.pendingSteal && action.to === state.pendingSteal.to) return resolveStealThrow(state, action.to as BaseId, opt, rng);
      return resolveThrow(state, action.to, opt, rng);
    case 'check-throw': return resolveCheckThrow(state, action.to, opt, rng);
    case 'observe-third': return resolveObserve(state, opt, rng);
    case 'tag-home': return resolveTagHomeAction(state, opt);
    case 'step': return resolveStep(state, action.base, opt);
    case 'tag': return resolveTag(state, opt);
    case 'hold': {
      if (state.pendingSteal) {
        const fb: Feedback = { choice: opt.text, rating: opt.rating, resultText: '拿住球，盗垒跑者停稳', changes: [], reason: '控球观察，本次盗垒结束，打席继续。', route: [], playContinues: false };
        return endPlaySameAtBat(state, fb);
      }
      // 普通控球：保持球权、按时间推进跑者，不换打者、不把球交给投手
      const arrived = updateAtTime(state);
      return {
        ...arrived,
        decision: null,
        decisionId: null,
        phase: 'feedback',
        feedback: {
          choice: opt.text,
          rating: opt.rating,
          resultText: '控球观察，未继续传球',
          changes: ['球仍由当前持球者控制'],
          reason: '保持球权、按时间推进跑者；本题作答结束，但实际比赛仍是活球。',
          route: [],
          playContinues: true,
        },
      };
    }
    case 'chase': return resolveChase(state, opt);
    case 'move': return resolveMove(state, action.to, opt);
    default: return resolveOffBall(state, action, opt);
  }
}

function endPlay(state: GameState, opt: DecisionOption, resultText: string, changes: string[], reason: string, route: RouteSegment[] = []): GameState {
  const arrived = arrivedRunners(state);
  return startNewBatter({ ...arrived, ball: { kind: 'pitcher' } }, { choice: opt.text, rating: opt.rating, resultText, changes, reason, route, playContinues: false });
}

function resolveThrow(state: GameState, to: PositionId | BaseId, opt: DecisionOption, rng: Rng): GameState {
  const holder = state.ball.kind === 'held' ? state.ball.by : state.playerPosition;
  const d = distance(currentPos(state, holder), currentPos(state, to));
  const success = rng.chance(throwSuccessProb(d));
  const startTime = state.playTime;
  const arrival = startTime + CONFIG.transferTime + throwTimeSec(d) + CONFIG.receiveTime;
  let st: GameState = { ...state, drawIndex: rng.index() };

  if (!success) {
    return handleLoose(addLog({ ...st, playTime: arrival, stats: { ...st.stats, fieldFailures: st.stats.fieldFailures + 1 }, feedback: { choice: opt.text, rating: opt.rating, resultText: '传球失败', changes: [], reason: '球偏向目标附近', route: [{ from: holder, to, kind: 'throw' }], playContinues: true } }, '传球失败，球仍活着'), to);
  }


  const receiver: PositionId = isBase(to)
    ? (POSITIONS.find((p) => st.fielders[p.id].role === 'cover' && st.fielders[p.id].roleTarget === to)?.id
        ?? POSITIONS.find((p) => st.fielders[p.id].task === `守${BASE_NAMES[to]}`)?.id
        ?? baseCoverer(to))
    : (to as PositionId);
  const runner = st.runners.find((r) => r.to === to && !r.out && !r.scored);
  const forced = to === 'first' || st.forceBases.includes(to as BaseId);
  const tArrive = arrival + (forced ? 0 : CONFIG.tagTime);

  // 球到达时刻核对接应者位置：只有「正在移动」的接应者才可能赶不到
  if (isBase(to)) {
    const b = to as BaseId;
    const recMove = st.fielders[receiver].move;
    const recAt = recMove ? fielderPosAt(st, receiver, tArrive) : null;
    if (recMove && recAt && distance(recAt, recMove.to) > CONFIG.catchRangeFt) {
      const fb: Feedback = {
        choice: opt.text,
        rating: opt.rating,
        resultText: `接应者未到位，球落在${BASE_NAMES[b]}附近`,
        changes: ['无人接应'],
        reason: '球到达时接应者仍在移动中，没有进入接球范围；这不是传球偏出。',
        route: [{ from: holder, to, kind: 'throw' }],
        playContinues: true,
      };
      return handleLoose(addLog({ ...st, playTime: tArrive, feedback: fb }, '无人接应，球仍活着'), baseCoverer(b));
    }
  }

  const newState: GameState = {
    ...st,
    playTime: tArrive,
    ball: { kind: 'held', by: receiver },
    fielders: { ...st.fielders, [receiver]: { pos: isBase(to) ? posOf(to as BaseId) : st.fielders[receiver].pos, task: '接球' } },
    decisionId: null,
    decision: null,
  };

  if (runner && tArrive < runnerArrival(runner)) {
    const outs = newState.outs + 1;
    const kind = forced ? '封杀' : '触杀';
    const outState: GameState = { ...newState, outs, thirdOutKind: outs === 3 ? (forced ? 'force' : 'tag') : null, runners: newState.runners.map((r) => (r.id === runner.id ? { ...r, out: true, base: null, to: null } : r)) };
    return continueAfterOut(outState, opt, `传球成功，${BASE_NAMES[to as BaseId] ?? ''}${kind}出局`, [`出局数 ${outs}`], `传球按时到达${forced ? '（封杀）' : '（触杀）'}，跑者出局。`, [{ from: holder, to, kind: 'throw' }]);
  }

  // 目标垒没有跑者：这是「回传控制」，不制造出局、不换打者、不宣称跑者上垒
  if (!runner) {
    const fb: Feedback = {
      choice: opt.text,
      rating: opt.rating,
      resultText: `${BASE_NAMES[to as BaseId] ?? ''}无人推进，回传到位，接应者控球`,
      changes: ['无出局机会'],
      reason: '球按计划回到接应者；目标垒当前没有跑者，因此没有出局机会，比赛仍是活球。',
      route: [{ from: holder, to, kind: 'throw' }],
      playContinues: true,
    };
    // 与球到达时刻同步跑者，避免时间前进但跑者停在原地
    const synced = updateAtTime(newState);
    return { ...synced, phase: 'feedback', feedback: fb };
  }

  const safe = arrivedRunners(newState);
  const fb: Feedback = { choice: opt.text, rating: opt.rating, resultText: '传球成功，但跑者安全上垒', changes: ['跑者安全'], reason: '传球准确到达，但跑者已先到垒（传球成功 ≠ 出局）。', route: [{ from: holder, to, kind: 'throw' }], playContinues: false };
  return state.pendingSteal ? endPlaySameAtBat(safe, fb) : startNewBatter(safe, fb);
}

function resolveStep(state: GameState, base: BaseId, opt: DecisionOption): GameState {
  const p = state.playerPosition;
  const runner = state.runners.find((r) => r.to === base && !r.out && !r.scored);
  const forced = base === 'first' || state.forceBases.includes(base);
  const stepArrival = state.playTime + distance(currentPos(state, p), posOf(base)) / CONFIG.runnerSpeedFtPerSec;
  if (runner && forced && stepArrival < runnerArrival(runner)) {
    const outs = state.outs + 1;
    const outState: GameState = { ...state, outs, thirdOutKind: outs === 3 ? 'force' : null, playTime: stepArrival, runners: state.runners.map((r) => (r.id === runner.id ? { ...r, out: true, base: null, to: null } : r)), decisionId: null, decision: null };
    return continueAfterOut(outState, opt, `踩${BASE_NAMES[base]}封杀出局`, [`出局数 ${outs}`], `${BASE_NAMES[base]}是封杀点，踩垒完成封杀。`, [{ from: p, to: base, kind: 'run' }]);
  }
  return endPlay(state, opt, '踩垒无效或跑者先到', [], `${BASE_NAMES[base]}无封杀关系或跑者已到，不能封杀。`);
}

function continueAfterOut(state: GameState, opt: DecisionOption, resultText: string, changes: string[], reason: string, route: RouteSegment[]): GameState {
  if (state.pendingSteal) {
    // 盗垒触杀后回到同一打席，不换打者、不重置球数
    return endPlaySameAtBat(state, { choice: opt.text, rating: opt.rating, resultText, changes, reason, route, playContinues: false });
  }
  if (state.outs >= 3) {
    return startNewBatter(arrivedRunners(state), { choice: opt.text, rating: opt.rating, resultText, changes, reason, route, playContinues: false });
  }
  const batter = state.runners.find((r) => r.forced && r.to === 'first' && !r.out && !r.scored);
  if (batter && state.forceBases.includes('first')) {
    const holder = state.ball.kind === 'held' ? state.ball.by : state.playerPosition;
    const t = state.playTime + CONFIG.transferTime + throwTimeSec(distFeet(holder, 'first')) + CONFIG.receiveTime;
    if (t < runnerArrival(batter)) {
      const dec: Decision = {
        kind: 'ball-handling',
        prompt: `还有机会双杀，是否由${POSITION_NAMES[holder]}转传一垒？`,
        options: [
          { id: 'dp-1b', text: '传一垒完成双杀', rating: 'recommended', action: { type: 'throw', to: 'first' } },
          { id: 'hold', text: '拿住球不再处理', rating: 'reasonable', action: { type: 'hold' } },
        ],
      };
      const st2 = addLog(state, resultText);
      if (holder !== state.playerPosition) return { ...st2, decision: null, decisionId: null, phase: 'feedback', feedback: { choice: opt.text, rating: opt.rating, resultText, changes, reason: reason + ' 接应队友将按预案继续处理。', route, playContinues: true } };
      return { ...st2, decision: dec, decisionId: `${state.playId}-d${state.decisionSeq}`, decisionSeq: state.decisionSeq + 1, phase: 'decision', feedback: { choice: opt.text, rating: opt.rating, resultText, changes, reason, route, playContinues: true } };
    }
  }
  return startNewBatter(arrivedRunners(state), { choice: opt.text, rating: opt.rating, resultText, changes, reason, route, playContinues: false });
}

function resolveChase(state: GameState, opt: DecisionOption): GameState {
  return recoverLoose(state, state.playerPosition, opt.text);
}

/** 持球移动：球仍由原持球者持有，只改变其位置、经过时间与跑者推进，不把球交给投手 */
function resolveMove(state: GameState, to: BaseId | PositionId, opt: DecisionOption): GameState {
  const holder = state.ball.kind === 'held' ? state.ball.by : state.playerPosition;
  const from = currentPos(state, holder);
  const dest = currentPos(state, to);
  const travel = distance(from, dest) / CONFIG.runnerSpeedFtPerSec;
  const label = isBase(to) ? BASE_NAMES[to] : POSITION_NAMES[to];
  const moved: GameState = {
    ...state,
    playTime: state.playTime + travel,
    fielders: { ...state.fielders, [holder]: { pos: dest, task: `持球移动→${label}` } },
  };
  const arrived = updateAtTime(moved);
  return {
    ...arrived,
    decision: null,
    decisionId: null,
    phase: 'feedback',
    feedback: {
      choice: opt.text,
      rating: opt.rating,
      resultText: `持球移向${label}，球仍由${POSITION_NAMES[holder]}持有`,
      changes: [`移动耗时 ${travel.toFixed(1)} 秒`, '球权未转移'],
      reason: '保持球权并靠近内野，避免暴传；本题作答结束，但实际比赛仍是活球。',
      route: [{ from: holder, to, kind: 'run' }],
      playContinues: true,
    },
  };
}

function resolveOffBall(state: GameState, action: DecisionAction, opt: DecisionOption): GameState {
  const p = state.playerPosition;
  const fielders = { ...state.fielders };
  let relay = state.relay;
  let resultText: string;
  let reason: string;
  let route: RouteSegment[] = [];

  switch (action.type) {
    case 'cover': {
      startMove(fielders, p, posOf(action.base), state.playTime, `守${BASE_NAMES[action.base]}`, 'cover', action.base);
      const mv = fielders[p].move!;
      resultText = `前往${BASE_NAMES[action.base]}接应，约 ${(mv.arrive - mv.start).toFixed(1)} 秒到位`;
      reason = `守${BASE_NAMES[action.base]}需要先移动到位，不是瞬间到垒。`;
      route = [{ from: p, to: action.base, kind: 'run' }];
      break;
    }
    case 'relay': {
      startMove(fielders, p, relayPos(p), state.playTime, `接力→${BASE_NAMES[action.target]}`, 'relay', action.target);
      const mv = fielders[p].move!;
      relay = { by: p, target: action.target };
      resultText = `前往接力位置，约 ${(mv.arrive - mv.start).toFixed(1)} 秒到位`;
      reason = `进入接力位置需要移动时间，准备转传${BASE_NAMES[action.target]}。`;
      route = [{ from: p, to: action.target, kind: 'run' }];
      break;
    }
    case 'backup': {
      startMove(fielders, p, backupPos(action.where), state.playTime, '身后补位', 'backup', action.where);
      const mv = fielders[p].move!;
      resultText = `前往队友身后补位，约 ${(mv.arrive - mv.start).toFixed(1)} 秒到位`;
      reason = '补位需要移动时间，偏传或漏接可更快恢复。';
      route = [{ from: p, to: action.where, kind: 'run' }];
      break;
    }
    case 'call-throw': resultText = '已提醒传球目标'; reason = '指挥队友将球传向目标垒。'; break;
    case 'stay': resultText = '留在原地'; reason = '保持原位，未参与补位。'; break;
    default: resultText = '已处理'; reason = '处理完成。';
  }

  const updated: GameState = { ...state, fielders, relay, decisionId: null, decision: null, feedback: { choice: opt.text, rating: opt.rating, resultText, changes: [], reason, route, playContinues: true } };
  // 无球动作后继续队友持球/追球处理
  if (updated.ball.kind === 'held') return { ...updated, phase: 'feedback' };
  if (updated.ball.kind === 'loose') return recoverByTeammate(updated, '队友追球控球');
  return endPlay(updated, opt, resultText, [], reason, route);
}

function backupPos(where: PositionId | BaseId): [number, number] {
  const [x, y] = isBase(where) ? posOf(where) : POSITION_COORDS[where as PositionId];
  return [x + 12, y + 10];
}

function relayPos(p: PositionId): [number, number] {
  const mid: Partial<Record<PositionId, [number, number]>> = { SS: [125, 170], '2B': [275, 185], '3B': [120, 200], '1B': [250, 250] };
  return mid[p] ?? POSITION_COORDS[p];
}

// ============ 队友自动处理（与玩家同一套逻辑） ============
function autoResolve(st: GameState, _hit: HitData): GameState {
  const plan = st.plan ?? null;
  const heldBy = st.ball.kind === 'held' ? st.ball.by : null;
  const target = plan?.target ?? st.planTarget ?? null;
  const planRelay = plan?.relay ?? null;
  const playerRelayChosen = st.relay?.by === st.playerPosition;
  const relayer = planRelay ?? st.relay?.by ?? null;
  const relayDone = !!st.relay && heldBy === st.relay.by;
  // 计划里的接力者若是玩家本人，只有玩家真的选了接力才执行；否则视为放弃，不偷偷跑原路线
  const planRelayAllowed = !!planRelay && (planRelay !== st.playerPosition || playerRelayChosen);

  // 计划驱动的第一段接力：球确实在计划持球者手里，且尚未接力
  if (plan && relayer && planRelayAllowed && heldBy === plan.holder && !relayDone) {
    const r = relayResolve(st, relayer, plan.target);
    return { ...r, plan: null, planTarget: null };
  }

  st = updateAtTime(st);
  const targets = st.runners.filter(r => !r.out && !r.scored && r.to);
  if (st.ball.kind !== 'held' || (targets.length === 0 && !target)) {
    return endPlay(st, { id: 'control', text: '球已受控', rating: 'reasonable', action: { type: 'hold' } }, '球受控，跑者停稳', [], '本次击球结束。');
  }
  const holder = st.ball.by;
  targets.sort((a,b) => distance(currentPos(st, holder), posOf(a.to!))-distance(currentPos(st, holder), posOf(b.to!)));
  // 计划目标优先，其次最近跑者目标
  const finalTarget = target ?? targets[0].to!;
  // 捕手已持球、目标为本垒：就地触杀冲本跑者，不产生 C→home 自我传球
  if (holder === 'C' && finalTarget === 'home') {
    const runner = st.runners.find((r) => r.to === 'home' && !r.out && !r.scored);
    if (runner) return resolveTagAtHome(st, runner.id, { id: 'auto-tag-home', text: '捕手在本垒处理冲本跑者', rating: 'reasonable', action: { type: 'tag-home' } });
  }
  if (st.relay && st.relay.by !== holder) {
    const r = relayResolve(st, st.relay.by, finalTarget);
    return { ...r, plan: null, planTarget: null };
  }
  if (baseCoverer(finalTarget) === holder && (finalTarget === 'first' || st.forceBases.includes(finalTarget))) {
    const result = resolveStep({ ...st, playerPosition: holder }, finalTarget, { id: 'auto-step', text: POSITION_NAMES[holder] + '持球踩垒', rating: 'reasonable', action: { type: 'step', base: finalTarget } });
    return { ...result, plan: null, planTarget: null, relay: null, playerPosition: st.playerPosition, feedback: result.feedback ? {...result.feedback, actor:'teammate'} : null };
  }
  const result = resolveThrow(st, finalTarget, { id: 'auto', text: `${POSITION_NAMES[holder]}传${BASE_NAMES[finalTarget]}`, rating: 'reasonable', action: { type: 'throw', to: finalTarget } }, createRngAt(st.seed, st.drawIndex));
  return { ...result, plan: null, planTarget: null, relay: null, feedback: result.feedback ? {...result.feedback, actor:'teammate'} : null };
}

/** 外野接力：持球人 → 接力手 → 目标垒（两段分别计距离/耗时/成功率；接力手是玩家时停在第一段） */
function relayResolve(st: GameState, relayBy: PositionId, finalTarget: BaseId): GameState {
  const holder: PositionId = st.ball.kind === 'held' ? st.ball.by : st.playerPosition;
  const rng = createRngAt(st.seed, st.drawIndex);
  // 第一段：持球人实际位置 → 接力手实际站位
  const d1 = distance(currentPos(st, holder), currentPos(st, relayBy));
  const flight1 = throwTimeSec(d1);
  const ok1 = rng.chance(throwSuccessProb(d1));
  const firstRoute: NonNullable<Feedback['route']> = [{ from: holder, to: relayBy, kind: 'throw' }];
  if (!ok1) {
    // 第一段失败：不得继续第二段；球落在接力手附近，保持活球
    const t1 = CONFIG.transferTime + flight1;
    const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: `${POSITION_NAMES[holder]}传向接力手${POSITION_NAMES[relayBy]}但偏出`, changes: [], reason: '第一段传球失败，需追球恢复控球；第二段未执行。', route: firstRoute, playContinues: true };
    const landing = [currentPos(st, relayBy)[0] + 22, currentPos(st, relayBy)[1] + 18] as [number, number];
    return { ...st, relay: null, plan: null, planTarget: null, drawIndex: rng.index(), playTime: st.playTime + t1, ball: { kind: 'loose', near: relayBy, pos: landing }, phase: 'feedback', feedback: fb };
  }
  const t1 = CONFIG.transferTime + flight1 + CONFIG.receiveTime;
  // 第一段也核对接力者到位：球到时接力者没到 → 无人接应，不执行第二段
  const relayMove = st.fielders[relayBy].move;
  const relayDest = relayMove ? relayMove.to : POSITION_COORDS[relayBy];
  const relayerAt = relayMove ? fielderPosAt(st, relayBy, st.playTime + CONFIG.transferTime + flight1) : null;
  if (relayMove && relayerAt && distance(relayerAt, relayDest) > CONFIG.catchRangeFt) {
    const fb: Feedback = {
      choice: '—',
      rating: 'reasonable',
      resultText: `接力手${POSITION_NAMES[relayBy]}未到位，第一段无人接应`,
      changes: ['无人接应'],
      reason: '球到达时接力手仍在移动中，没有进入接球范围；第二段未执行。',
      route: firstRoute,
      playContinues: true,
    };
    const landing = [relayDest[0] + 22, relayDest[1] + 18] as [number, number];
    return { ...st, relay: null, plan: null, planTarget: null, drawIndex: rng.index(), playTime: st.playTime + t1, ball: { kind: 'loose', near: relayBy, pos: landing }, phase: 'feedback', feedback: fb };
  }
  const relayed: GameState = { ...st, ball: { kind: 'held', by: relayBy }, playTime: st.playTime + t1, drawIndex: rng.index(), relay: null };
  // 接力手是玩家：本题到此结束，球停在玩家手里；是否转传留给下一道独立题
  if (relayBy === st.playerPosition) {
    const fb: Feedback = { choice: '—', rating: 'reasonable', resultText: `${POSITION_NAMES[holder]}传到${POSITION_NAMES[relayBy]}，球在你手里`, changes: [], reason: '第一段接力完成；是否转传由下一题决定。', route: firstRoute, playContinues: true };
    return { ...relayed, phase: 'feedback', feedback: fb };
  }
  // 队友接力：从接力手位置与累计时间出发执行第二段
  const result = resolveThrow(relayed, finalTarget, { id: 'auto-relay', text: `${POSITION_NAMES[relayBy]}转传${BASE_NAMES[finalTarget]}`, rating: 'reasonable', action: { type: 'throw', to: finalTarget } }, createRngAt(relayed.seed, relayed.drawIndex));
  const merged = result.feedback?.route ? [...firstRoute, ...result.feedback.route] : firstRoute;
  return { ...result, plan: null, planTarget: null, relay: null, feedback: result.feedback ? { ...result.feedback, actor: 'teammate', route: merged } : null };
}

export function relayDecision(st: GameState, finalTarget: BaseId): Decision {
  const opts: DecisionOption[] = [
    { id: 'throw', text: `转传${BASE_NAMES[finalTarget]}`, rating: 'recommended', action: { type: 'throw', to: finalTarget } },
    { id: 'hold', text: '控制球，观察其他跑者', rating: 'reasonable', action: { type: 'hold' } },
  ];
  return { kind: 'ball-handling', prompt: `你（${POSITION_NAMES[st.playerPosition]}）接到接力球，应如何转传？`, options: opts };
}



// ============ 继续 / 结算 ============
export function advance(state: GameState): GameState {
  if (state.outs < 3 && state.feedback?.playContinues) {
    if (state.ball.kind === 'loose') {
      const dec = looseBallDecision(state);
      if (dec) return { ...state, phase: 'decision', decision: dec, decisionId: `${state.playId}-d${state.decisionSeq}`, decisionSeq: state.decisionSeq + 1 };
      return recoverByTeammate(state, '队友追球');
    }
    if (state.ball.kind === 'held' && state.ball.by === state.playerPosition && state.runners.some(r=>r.to&&!r.out&&!r.scored)) {
      return {...state,phase:'decision',decision:ballHandlingDecision(state),decisionId:`${state.playId}-d${state.decisionSeq}`,decisionSeq:state.decisionSeq+1};
    }
    if (state.pendingSteal && !state.pendingSteal.resolved) return autoResolveSteal(state);
    return settleIfDone(autoResolve(state, state.hit!));
  }
  if (state.outs >= 3) {
    const fin = { ...state, ...finalizeRuns(state) };
    return { ...fin, phase: 'settlement', settlement: buildSettlement(fin) };
  }
  return { ...state, ball: { kind: 'pitcher' }, fielders: defaultFielders(), phase: 'prepitch', pitch: null, decision: null, decisionId: null, feedback: null, catcherCall: null };
}

function buildSettlement(st: GameState): Settlement {
  return {
    halfInningId: st.halfInningId,
    seed: st.seed,
    playerPosition: st.playerPosition,
    runs: st.runs,
    battersFaced: st.battersFaced,
    pitchCount: st.pitchCount,
    decisions: st.stats.decisions,
    recommended: st.stats.recommended,
    reasonable: st.stats.reasonable,
    risky: st.stats.risky,
    wrong: st.stats.wrong,
    timeout: st.stats.timeout,
    fieldFailures: st.stats.fieldFailures,
    timeline: st.log.map((l) => l.text),
  };
}

/** 捕手口令：只基于投球前信息 */
export function referenceCall(state: GameState): string {
  const bases = [...occupiedBases(state.runners)].filter((b) => b !== 'home');
  const baseText = bases.length === 0 ? '无人上垒' : bases.map((b) => BASE_NAMES[b]).join('、') + '有人';
  const occ = new Set(bases);
  const dpPossible = state.outs < 2 && occ.has('first');
  let plan: string;
  if (dpPossible) plan = '内野准备双杀';
  else if (bases.includes('third')) plan = '注意保本垒';
  else plan = '常规守备';
  return `${state.outs}出！${baseText}！${plan}！`;
}

/**
 * 测试注入：只注入「击球结果」与可控种子，跑者/打者/接球均复用正式逻辑。
 */
export function setupInPlay(opts: {
  halfInningId: string;
  playerPosition: PositionId;
  outs: number;
  bases: BaseId[];
  hit: HitData;
  seed: number;
  fielderHoldsBall?: PositionId;
  stats?: Partial<DecisionStats>;
}): GameState {
  let s = initGame(opts.halfInningId, opts.playerPosition, opts.seed);
  s = { ...s, outs: opts.outs, stats: { ...s.stats, ...(opts.stats ?? {}) } };
  // 复用正式逻辑：构造跑者与打者（与 applyHit 一致）
  const runners: Runner[] = opts.bases.map((b, i) => ({ id: i, base: b, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false }));
  const hit = opts.hit;
  const canBeCaught = (hit.type === 'fly' || hit.type === 'line') && hit.reachable;
  const batterTo = batterTarget(hit);
  const batterArrival = CONFIG.runnerReadTime + distFeetBase('home', batterTo) / CONFIG.runnerSpeedFtPerSec;
  const batter: BatterState = { id: 1000, to: batterTo, arrivalTime: batterArrival, status: canBeCaught ? 'undecided' : 'running' };
  const advanced = canBeCaught ? runners : advanceRunnersOnHit(runners, hit);
  const batterRunner: Runner | null = batter.status === 'running' ? { id: batter.id, base: null, from: 'home', to: batterTo, progress: 0, arrivalTime: batterArrival, forced: true, out: false, scored: false } : null;
  const allRunners = batterRunner ? [...advanced, batterRunner] : advanced;
  s = { ...s, runners: allRunners, batter, runnerSeq: 1001, hit, playId: `${opts.halfInningId}-p0`, playSeq: 1, forceBases: forceBases(new Set(opts.bases)), playTime: fieldTime(hit), ball: { kind: 'held', by: opts.fielderHoldsBall ?? hit.fielder }, phase: 'decision', pendingFly: null };
  if (hit.type === 'fly' && hit.reachable) {
    const candidates = flyCandidates(hit.fielder);
    if (candidates.includes(opts.playerPosition)) {
      s = { ...s, pendingFly: { candidates }, decision: callDecision(s), decisionId: `${s.playId}-d0`, decisionSeq: 1 };
      return s;
    }
  }
  const dec = generateDecision(s, hit);
  s = { ...s, decision: dec, decisionId: `${s.playId}-d0`, decisionSeq: 1 };
  return s;
}

/** 单题模式：执行题库里的自定义选项（不依赖 state.decision） */
export function executeOption(state: GameState, option: DecisionOption): GameState {
  const rng = createRngAt(state.seed, state.drawIndex);
  const res = resolveAction(state, option, rng);
  return recordRating(res, option.rating);
}


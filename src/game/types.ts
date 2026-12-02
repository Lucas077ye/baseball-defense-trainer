import type { BaseId, PositionId } from '../types';

export type GamePhase = 'prepitch' | 'pitch-result' | 'decision' | 'feedback' | 'settlement';

export type PitchKind = 'ball' | 'called-strike' | 'swing-miss' | 'foul' | 'in-play';
export type BattedType = 'grounder' | 'fly' | 'line';
export type Depth = 'shallow' | 'medium' | 'deep';

export interface HitData {
  type: BattedType;
  /** 主要落点守备区 */
  fielder: PositionId;
  depth: Depth;
  /** 是否有守备员能及时到位（到不了不能靠抽签接住） */
  reachable: boolean;
  /** 触击：方向（沿一垒线 / 沿三垒线 / 本垒附近） */
  bunt?: { direction: 'first' | 'third' | 'home' };
  /** 触击腾空小高飞（可被接杀，不适用内野高飞球） */
  buntPop?: boolean;
}

export interface PitchOutcome {
  kind: PitchKind;
  hit: HitData | null;
  text: string;
}

export type BallState =
  | { kind: 'pitcher' }
  | { kind: 'held'; by: PositionId }
  | { kind: 'loose'; near: PositionId; pos?: [number, number] };

export interface BatterState {
  id: number;
  /** 目标垒 */
  to: BaseId;
  arrivalTime: number;
  status: 'undecided' | 'running' | 'out';
}

export interface Runner {
  id: number;
  /** 静止垒位；推进中为 null */
  base: BaseId | null;
  from: BaseId | null;
  /** 推进终点（可为 'home'，表示冲本垒途中） */
  to: BaseId | null;
  progress: number;
  /** 到达 to 的相对时间（秒） */
  arrivalTime: number;
  /** 是否被迫进垒 */
  forced: boolean;
  out: boolean;
  scored: boolean;
}

export interface FielderMove {
  from: [number, number];
  to: [number, number];
  start: number;
  arrive: number;
}

export interface FielderState {
  /** 当前坐标（SVG 单位） */
  pos: [number, number];
  task: string;
  /** 结构化职责（业务逻辑用它判断，不依赖 task 文案） */
  role?: 'hold' | 'cover' | 'relay' | 'backup' | 'field';
  roleTarget?: BaseId | PositionId;
  /** 正在进行的守备移动（到位后清除） */
  move?: FielderMove;
}

/** 本球防守计划：驱动接力/接应/补位的真实执行 */
export interface DefensivePlan {
  /** 初始持球者 */
  holder: PositionId;
  /** 最终回传目标垒 */
  target: BaseId;
  /** 接力者（可空） */
  relay?: PositionId;
  /** 目标垒接应者 */
  cover: PositionId;
  /** 补位者 */
  backups?: PositionId[];
}

export type Rating = 'recommended' | 'reasonable' | 'risky' | 'wrong';

export type DecisionAction =
  | { type: 'throw'; to: PositionId | BaseId; via?: PositionId }
  | { type: 'check-throw'; to: BaseId }
  | { type: 'observe-third' }
  | { type: 'tag-home' }
  | { type: 'move'; to: BaseId | PositionId }
  | { type: 'step'; base: BaseId }
  | { type: 'tag' }
  | { type: 'hold' }
  | { type: 'cover'; base: BaseId }
  | { type: 'relay'; target: BaseId }
  | { type: 'backup'; where: PositionId | BaseId }
  | { type: 'chase' }
  | { type: 'call-mine' }
  | { type: 'call-yours' }
  | { type: 'call-throw'; target: BaseId }
  | { type: 'stay' };

export type DecisionKind = 'ball-handling' | 'off-ball' | 'communication';

export interface DecisionOption {
  id: string;
  text: string;
  rating: Rating;
  action: DecisionAction;
}

export interface Decision {
  kind: DecisionKind;
  prompt: string;
  options: DecisionOption[];
}

export interface RouteSegment {
  from: PositionId | BaseId;
  to: PositionId | BaseId;
  kind: 'throw' | 'run';
}

export interface Feedback {
  actor?: 'teammate';
  choice: string;
  rating: Rating;
  resultText: string;
  changes: string[];
  reason: string;
  route: RouteSegment[];
  /** 本次击球是否继续（还有待处理动作） */
  playContinues: boolean;
}

export interface LogEntry {
  n: number;
  text: string;
}

export interface DecisionStats {
  participations?: number;
  decisions: number;
  recommended: number;
  reasonable: number;
  risky: number;
  wrong: number;
  timeout: number;
  fieldFailures: number;
}

export interface GameState {
  halfInningId: string;
  seed: number;
  drawIndex: number;
  outs: number;
  balls: number;
  strikes: number;
  /** 已确认得分 */
  runs: number;
  /** 本次击球待确认得分 */
  pendingRuns: number;
  thirdOutKind: 'force' | 'batter' | 'tag' | null;
  battersFaced: number;
  pitchCount: number;
  runners: Runner[];
  ball: BallState;
  fielders: Record<PositionId, FielderState>;
  /** 本球累计比赛时间（自击球起，秒） */
  playTime: number;
  /** 当前打者（未决/成为跑者/出局） */
  batter: BatterState | null;
  playerPosition: PositionId;
  phase: GamePhase;
  playId: string | null;
  decisionId: string | null;
  pitch: PitchOutcome | null;
  hit: HitData | null;
  decision: Decision | null;
  feedback: Feedback | null;
  catcherCall: string | null;
  log: LogEntry[];
  stats: DecisionStats;
  runnerSeq: number;
  playSeq: number;
  decisionSeq: number;
  followUps: number;
  /** 当前封杀点 */
  forceBases: BaseId[];
  /** 本球防守计划的回传目标垒：有则自动处理优先按计划执行 */
  planTarget?: BaseId | null;
  /** 本球完整防守计划（持球者/接力者/目标/接应者/补位） */
  plan?: DefensivePlan | null;
  /** 待认领高飞球（先认领，再抽接球结果） */
  pendingGround?: boolean;
  pendingFly: { candidates: PositionId[] } | null;
  /** 盗垒进行中：跑者正在盗向目标垒（触杀局面） */
  pendingSteal: {
    runnerId: number;
    from: BaseId;
    to: BaseId;
    playHome: boolean;
    /** 三垒跑者策略：事件生成时保存，不在观察时重抽 */
    thirdStrategy: 'stay' | 'go-on-throw' | 'go-now' | null;
    /** 捕手是否已观察三垒 */
    observed: boolean;
    /** 盗垒本身是否已处理完（活球可能仍在继续，用于保留“同一打席”身份） */
    resolved: boolean;
  } | null;
  /** 外野接力：接力手与目标垒（两段回传） */
  relay: { by: PositionId; target: BaseId } | null;
  /** 不死三振进行中：第三好球未接住，待处理 */
  pendingDropThird: boolean;
  settlement: Settlement | null;
}

export interface Settlement {
  halfInningId: string;
  seed: number;
  playerPosition: PositionId;
  runs: number;
  battersFaced: number;
  pitchCount: number;
  decisions: number;
  recommended: number;
  reasonable: number;
  risky: number;
  wrong: number;
  timeout: number;
  fieldFailures: number;
  timeline: string[];
}


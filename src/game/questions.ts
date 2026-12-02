import type { BaseId, PositionId } from '../types';
import type { DecisionAction, DecisionKind, HitData, Rating } from './types';
import type { ScenarioSpec } from './scenario';

/** 结构化题目：场景由题库定义，动作由引擎执行 */
export interface QuestionOption {
  id: string;
  text: string;
  action: DecisionAction;
  rating: Rating;
  /** 判题解释：引用玩家可见的信息 */
  explanation: string;
}

export interface QuestionDef {
  id: string;
  version: number;
  title: string;
  position: PositionId;
  /** 训练职责标签（展示用） */
  tag: string;
  /** 决策类型（引擎使用；决定反馈与筛选） */
  kind: DecisionKind;
  outs: number;
  bases: BaseId[];
  hit: HitData;
  seed: number;
  fielderHoldsBall?: PositionId;
  /** 局面阅读要点（中文，对应玩家可见信息） */
  reads: string[];
  /** 结构化中间局面；存在时优先于 setupInPlay */
  scenario?: ScenarioSpec;
  options: QuestionOption[];
  enabled: boolean;
}

const GR = (fielder: PositionId): HitData => ({ type: 'grounder', fielder, depth: 'shallow', reachable: true });
const BUNT = (direction: 'first' | 'third' | 'home'): HitData => ({ type: 'grounder', fielder: direction === 'first' ? '1B' : direction === 'third' ? '3B' : 'C', depth: 'shallow', reachable: true, bunt: { direction } });
const FLY = (fielder: PositionId): HitData => ({ type: 'fly', fielder, depth: 'medium', reachable: true });

export const QUESTIONS: QuestionDef[] = [
  {
    id: 'ss-grounder-first',
    version: 1,
    title: '游击手处理地滚球：一垒还是二垒',
    position: 'SS',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 0,
    bases: ['first'],
    hit: GR('SS'),
    seed: 1,
    reads: ['零出局，一垒有人。', '打者把地滚球打向游击手。', '你（游击手）已经控制住球。'],
    options: [
      { id: 'throw-first', text: '传一垒封杀打者', action: { type: 'throw', to: 'first' }, rating: 'recommended', explanation: '一垒跑者是被迫进垒，传一垒是稳当的封杀；先拿到出局数。' },
      { id: 'throw-second', text: '传二垒争取双杀', action: { type: 'throw', to: 'second' }, rating: 'reasonable', explanation: '二垒有人可争双杀，但需要二垒接应到位并及时转传；风险更高。' },
      { id: 'hold', text: '拿住球不再处理', action: { type: 'hold' }, rating: 'risky', explanation: '拿住球放弃了这次出局机会，跑者可能安全上垒。' },
    ],
    enabled: true,
  },
  {
    id: '1b-hold-base',
    version: 1,
    title: '一垒手守垒等待接应',
    position: '1B',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: ['first'],
    hit: GR('SS'),
    seed: 3,
    fielderHoldsBall: 'SS',
    reads: ['零出局，一垒有人。', '打者把地滚球打向游击手，游击手已控制住球。', '你（一垒手）的一垒垒包暂时无人处理。'],
    options: [
      { id: 'cover-first', text: '守住一垒，准备接传球', action: { type: 'cover', base: 'first' }, rating: 'recommended', explanation: '游击手最可能传一垒封杀，一垒手留垒接应是最佳站位；站着接应同样有效。' },
      { id: 'backup', text: '到游击手身后补位', action: { type: 'backup', where: 'SS' }, rating: 'reasonable', explanation: '补位有价值，但一垒会空着，可能让封杀落空。' },
      { id: 'chase', text: '上前争接地滚球', action: { type: 'chase' }, rating: 'wrong', explanation: '球已由游击手控制，一垒手离开垒包会造成无人接应一垒。' },
    ],
    enabled: true,
  },
  {
    id: 'cf-fly-call',
    version: 1,
    title: '中坚手高飞球：认领还是让球',
    position: 'CF',
    tag: '喊声沟通',
    kind: 'communication',
    outs: 0,
    bases: [],
    hit: FLY('CF'),
    seed: 2,
    reads: ['无人上垒。', '打者把球打向中坚方向，球还在空中。', '这片高飞球区域由中坚手负责，尚无队友认领。'],
    options: [
      { id: 'mine', text: '清楚喊「我来」，并接球', action: { type: 'call-mine' }, rating: 'recommended', explanation: '你负责这片区域且无人认领，应先喊声再接手，避免与队友相撞。' },
      { id: 'yours', text: '喊「你的」，让给队友', action: { type: 'call-yours' }, rating: 'wrong', explanation: '这是你的区域，让球会错过更稳的接杀机会。' },
      { id: 'backup', text: '不说话，到队友身后补位', action: { type: 'backup', where: 'CF' }, rating: 'reasonable', explanation: '若队友已明确认领，安静补位是合理的；但本题无人认领，先喊声更稳。' },
    ],
    enabled: true,
  },
  {
    id: '3b-bunt-first',
    version: 1,
    title: '三垒手处理沿三垒线触击',
    position: '3B',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 0,
    bases: [],
    hit: BUNT('third'),
    seed: 4,
    reads: ['无人上垒。', '打者沿三垒线触击，球滚向你（三垒手）的防区。', '你已上前控制住球。'],
    options: [
      { id: 'throw-first', text: '传一垒封杀打者', action: { type: 'throw', to: 'first' }, rating: 'recommended', explanation: '无人上垒时，稳妥拿下一个出局；一垒是最直接的封杀目标。' },
      { id: 'step-third', text: '踩三垒', action: { type: 'step', base: 'third' }, rating: 'wrong', explanation: '三垒无人跑者、也不是封杀点，踩垒没有出局效果。' },
      { id: 'hold', text: '控球观察', action: { type: 'hold' }, rating: 'risky', explanation: '放弃这次出局机会；无推进威胁时可以，但本题有更稳的出局可拿。' },
    ],
    enabled: true,
  },
  {
    id: 'p-cover-first',
    version: 1,
    title: '投手补一垒',
    position: 'P',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: ['first'],
    hit: GR('1B'),
    seed: 5,
    fielderHoldsBall: '1B',
    reads: ['零出局，一垒有人。', '一垒手离开垒包去处理地滚球，一垒暂时无人。', '你（投手）在投手丘上。'],
    options: [
      { id: 'cover-first', text: '跑到一垒补位，准备接传球', action: { type: 'cover', base: 'first' }, rating: 'recommended', explanation: '一垒手离垒，一垒无人接应；投手补一垒是明确的补位职责。' },
      { id: 'chase', text: '去追一垒手正在处理的球', action: { type: 'chase' }, rating: 'wrong', explanation: '球已由一垒手处理，投手再追会造成一垒无人补位。' },
      { id: 'stay', text: '留在投手丘不动', action: { type: 'stay' }, rating: 'wrong', explanation: '一垒无人补位，封杀可能落空。' },
    ],
    enabled: true,
  },
  {
    id: 'c-backup-first',
    version: 1,
    title: '捕手沿一垒线跟进补位',
    position: 'C',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: [],
    hit: GR('SS'),
    seed: 6,
    fielderHoldsBall: 'SS',
    reads: ['零出局，无人上垒。', '游击手处理地滚球，准备传一垒。', '本垒没有迫近的跑者。'],
    options: [
      { id: 'backup-first', text: '沿一垒线跟进，到一垒后方补位', action: { type: 'backup', where: 'first' }, rating: 'recommended', explanation: '本垒无威胁时，捕手沿一垒线补位可防止暴传。' },
      { id: 'stay', text: '留在本垒后方不参与补位', action: { type: 'stay' }, rating: 'risky', explanation: '留在本垒不算错，但失去防暴传的补位价值。' },
      { id: 'cover-first', text: '自己跑到一垒接球', action: { type: 'cover', base: 'first' }, rating: 'wrong', explanation: '一垒应由一垒手接应，捕手跑一垒会与本垒职责冲突。' },
    ],
    enabled: true,
  },
  {
    id: '2b-cover-second',
    version: 1,
    title: '二垒手补二垒',
    position: '2B',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: ['first'],
    hit: GR('SS'),
    seed: 7,
    fielderHoldsBall: 'SS',
    reads: ['零出局，一垒有人。', '游击手处理地滚球，可能传二垒转双杀。', '你（二垒手）在二垒右侧。'],
    options: [
      { id: 'cover-second', text: '到二垒准备接球', action: { type: 'cover', base: 'second' }, rating: 'recommended', explanation: '游击手可能要传二垒转双杀，二垒手补二垒是明确的接应职责。' },
      { id: 'backup', text: '到游击手身后补位', action: { type: 'backup', where: 'SS' }, rating: 'reasonable', explanation: '补位有价值，但二垒会空着，双杀中转可能落空。' },
      { id: 'chase', text: '上前争接地滚球', action: { type: 'chase' }, rating: 'wrong', explanation: '球已由游击手控制，二垒手离开垒包会造成无人接应二垒。' },
    ],
    enabled: true,
  },
  {
    id: 'lf-backup-cf',
    version: 1,
    title: '左外野到中坚身后补位',
    position: 'LF',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: [],
    hit: FLY('CF'),
    seed: 8,
    reads: ['无人上垒。', '打者把球打向中坚方向，中坚手负责这片区域。', '球还在空中，尚无队友认领。'],
    options: [
      { id: 'backup-cf', text: '到中坚手身后补位', action: { type: 'backup', where: 'CF' }, rating: 'recommended', explanation: '邻居外野手到中坚身后补位，可防止漏接后跑者多进一个垒。' },
      { id: 'call-mine', text: '喊「我来」抢接', action: { type: 'call-mine' }, rating: 'wrong', explanation: '这是中坚手负责的区域，抢接容易与队友相撞。' },
      { id: 'stay', text: '保持原位观察', action: { type: 'stay' }, rating: 'wrong', explanation: '中坚手接球时身后无人，漏接后无人补位。' },
    ],
    enabled: true,
  },
  {
    id: 'rf-backup-cf',
    version: 1,
    title: '右外野到中坚身后补位',
    position: 'RF',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: [],
    hit: FLY('CF'),
    seed: 9,
    reads: ['无人上垒。', '打者把球打向中坚方向，中坚手负责这片区域。', '球还在空中，尚无队友认领。'],
    options: [
      { id: 'backup-cf', text: '到中坚手身后补位', action: { type: 'backup', where: 'CF' }, rating: 'recommended', explanation: '邻居外野手到中坚身后补位，可防止漏接后跑者多进一个垒。' },
      { id: 'call-yours', text: '喊「你的」让中坚手接', action: { type: 'call-yours' }, rating: 'reasonable', explanation: '中坚手本来就负责这片区域，让球合理；但应先补位而不是只喊。' },
      { id: 'stay', text: '保持原位观察', action: { type: 'stay' }, rating: 'wrong', explanation: '中坚手接球时身后无人，漏接后无人补位。' },
    ],
    enabled: true,
  },
  {
    id: 'dp-follow-up-2b',
    version: 1,
    title: '双杀后续：二垒手已取得一个出局',
    position: '2B',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 1,
    bases: [],
    hit: GR('SS'),
    seed: 11,
    fielderHoldsBall: '2B',
    scenario: { id: 'dp-follow-up-2b', playerPosition: '2B', outs: 1, playTime: 2.0, ball: { kind: 'held', by: '2B' }, runners: [{ id: 1, base: null, from: 'home', to: 'first', progress: 0.55, arrivalTime: 3.6, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.6 }, forceBases: [], hit: GR('SS'), seed: 11 },
    reads: ['一出局。', '游击手把球传到你（二垒手）这里，二垒封杀已经完成。', '打者正在跑向一垒，一垒手已就位。'],
    options: [
      { id: 'throw-first', text: '继续传一垒完成双杀', action: { type: 'throw', to: 'first' }, rating: 'recommended', explanation: '打者还没到一垒、一垒手已就位，继续传一垒有机会再拿一个出局。' },
      { id: 'hold', text: '控球不再冒险转传', action: { type: 'hold' }, rating: 'reasonable', explanation: '已经拿到一个出局，控球可以避免暴传；但会放过可能的双杀。' },
    ],
    enabled: true,
  },
  {
    id: 'dp-cover-second',
    version: 1,
    title: '双杀接应：二垒手补二垒',
    position: '2B',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: ['first'],
    hit: GR('SS'),
    seed: 12,
    fielderHoldsBall: 'SS',
    reads: ['零出局，一垒有人。', '游击手处理地滚球，可能传二垒转双杀。', '你（二垒手）在二垒右侧，二垒目前无人。'],
    options: [
      { id: 'cover-second', text: '到二垒准备接球', action: { type: 'cover', base: 'second' }, rating: 'recommended', explanation: '游击手最可能传二垒，二垒手补二垒是明确的接应职责。' },
      { id: 'relay', text: '出内野到外野接力位置', action: { type: 'relay', target: 'second' }, rating: 'wrong', explanation: '这是内野地滚球，不需要外野接力；离开二垒会让双杀中转落空。' },
      { id: 'backup', text: '到游击手身后补位', action: { type: 'backup', where: 'SS' }, rating: 'reasonable', explanation: '补位有价值，但二垒会空着。' },
    ],
    enabled: true,
  },
  {
    id: 'outfield-relay-ss',
    version: 1,
    title: '外野接力：游击手出内野还是守垒',
    position: 'SS',
    tag: '无球跑位',
    kind: 'off-ball',
    outs: 0,
    bases: [],
    hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false },
    seed: 13,
    fielderHoldsBall: 'LF',
    reads: ['零出局，无人上垒。', '左外野手已控制住球，打者正跑向一垒。', '你（游击手）在二垒左侧，二垒目前无人。'],
    options: [
      { id: 'relay', text: '出内野到左外与二垒的传球线上接力', action: { type: 'relay', target: 'second' }, rating: 'recommended', explanation: '外野回传距离长，游击手出内野接力能缩短回传时间；二垒由二垒手补。' },
      { id: 'cover', text: '守二垒，让二垒手去接力', action: { type: 'cover', base: 'second' }, rating: 'reasonable', explanation: '也可以由二垒手接力、游击守二垒；取决于球队约定。' },
      { id: 'backup', text: '到左外野手身后补位', action: { type: 'backup', where: 'LF' }, rating: 'wrong', explanation: '补位过深会放弃内野接应，回传仍会落空。' },
    ],
    enabled: true,
  },
  {
    id: 'p-backup-home',
    version: 1,
    title: '外野回本：投手补本垒后方',
    position: 'P',
    tag: '无球补位',
    kind: 'off-ball',
    outs: 0,
    bases: ['third'],
    hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false },
    seed: 14,
    fielderHoldsBall: 'LF',
    reads: ['零出局，三垒有人。', '左外野手已控制住球，准备回传本垒。', '你（投手）在投手丘上。'],
    options: [
      { id: 'backup-home', text: '到本垒后方沿传球线补位', action: { type: 'backup', where: 'home' }, rating: 'recommended', explanation: '回传目标是本垒，投手补本垒后方可防偏传，这是明确的补位职责。' },
      { id: 'backup-third', text: '到三垒后方补位', action: { type: 'backup', where: 'third' }, rating: 'wrong', explanation: '本题回传目标是本垒，补三垒方向错误。' },
      { id: 'stay', text: '留在投手丘不动', action: { type: 'stay' }, rating: 'wrong', explanation: '本垒后方无人补位，偏传会让跑者多进垒。' },
    ],
    enabled: true,
  },
  {
    id: 'fly-quiet-backup',
    version: 1,
    title: '高飞球已被队友认领：安静补位',
    position: 'LF',
    tag: '喊声沟通',
    kind: 'communication',
    outs: 0,
    bases: [],
    hit: FLY('CF'),
    seed: 15,
    reads: ['无人上垒。', '中坚手已经喊「我来」，明确认领了这记高飞球。', '你（左外野手）在中坚手左侧。'],
    options: [
      { id: 'backup', text: '不重复喊声，让开路线到中坚手身后补位', action: { type: 'backup', where: 'CF' }, rating: 'recommended', explanation: '队友已明确认领，安静让开并补位是正确处理，避免相撞或重复喊声。' },
      { id: 'call-mine', text: '喊「我来」抢接', action: { type: 'call-mine' }, rating: 'wrong', explanation: '队友已认领，抢接容易相撞并失去更稳的接杀机会。' },
      { id: 'stay', text: '不说话，保持原位', action: { type: 'stay' }, rating: 'wrong', explanation: '中坚手身后无人补位，漏接后无人接应。' },
    ],
    enabled: true,
  },
  // ===== 对照题组 A：两出满垒，不同出局目标 =====
  {
    id: 'A-twoout-loaded-first',
    version: 1,
    title: '两出满垒：传一垒还是传本垒',
    position: 'SS',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 2,
    bases: ['first', 'second', 'third'],
    hit: GR('SS'),
    seed: 21,
    fielderHoldsBall: 'SS',
    scenario: { id: 'A-twoout-loaded-first', playerPosition: 'SS', outs: 2, playTime: 1.2, ball: { kind: 'held', by: 'SS' }, runners: [{ id: 1, base: null, from: 'first', to: 'second', progress: 0.5, arrivalTime: 3.2, forced: true }, { id: 2, base: null, from: 'second', to: 'third', progress: 0.5, arrivalTime: 3.0, forced: true }, { id: 3, base: null, from: 'third', to: 'home', progress: 0.5, arrivalTime: 3.5, forced: true }, { id: 4, base: null, from: 'home', to: 'first', progress: 0.6, arrivalTime: 3.4, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.4 }, hit: GR('SS'), seed: 21 },
    reads: ['两出局，满垒。', '打者地滚球打向游击手，你（游击手）已控制住球。', '打者正跑向一垒，一垒手已就位。'],
    options: [
      { id: 'throw-first', text: '传一垒封杀打者', action: { type: 'throw', to: 'first' }, rating: 'recommended', explanation: '一垒有被迫的跑者（打者），一垒手已就位；两出局时拿到这个出局最稳。' },
      { id: 'throw-second', text: '传二垒封杀前位跑者', action: { type: 'throw', to: 'second' }, rating: 'reasonable', explanation: '二垒也有被迫跑者，但距离更远、风险更高。' },
      { id: 'hold', text: '拿住球不再处理', action: { type: 'hold' }, rating: 'wrong', explanation: '两出局拿住球等于放弃第三出局，跑者会安全上垒。' },
    ],
    enabled: true,
  },
  {
    id: 'A-twoout-loaded-third',
    version: 1,
    title: '两出满垒：就近处理三垒',
    position: '3B',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 2,
    bases: ['first', 'second', 'third'],
    hit: GR('3B'),
    seed: 22,
    fielderHoldsBall: '3B',
    scenario: { id: 'A-twoout-loaded-third', playerPosition: '3B', outs: 2, playTime: 1.5, ball: { kind: 'held', by: '3B' }, runners: [{ id: 1, base: null, from: 'first', to: 'second', progress: 0.4, arrivalTime: 3.2, forced: true }, { id: 2, base: null, from: 'second', to: 'third', progress: 0.85, arrivalTime: 2.2, forced: true }, { id: 3, base: null, from: 'third', to: 'home', progress: 0.4, arrivalTime: 3.8, forced: true }, { id: 4, base: null, from: 'home', to: 'first', progress: 0.5, arrivalTime: 3.6, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.6 }, hit: GR('3B'), seed: 22 },
    reads: ['两出局，满垒。', '打者把球打向你（三垒手）的防区，你已控制住球。', '二垒跑者正冲向三垒，离三垒只差两步；打者刚起步。'],
    options: [
      { id: 'step-third', text: '踩三垒封杀二垒跑者', action: { type: 'step', base: 'third' }, rating: 'recommended', explanation: '二垒跑者离三垒很近，踩三垒封杀最及时；打者才刚起步。' },
      { id: 'throw-first', text: '传一垒封杀打者', action: { type: 'throw', to: 'first' }, rating: 'reasonable', explanation: '传一垒也能拿出局，但距离更远、风险更高；二垒跑者已接近三垒。' },
      { id: 'hold', text: '拿住球不再处理', action: { type: 'hold' }, rating: 'wrong', explanation: '两出局拿住球等于放弃出局。' },
    ],
    enabled: true,
  },
  // ===== 对照题组 B：双杀转传继续还是控球（B1 见 dp-follow-up-2b） =====
  {
    id: 'B-dp-hold',
    version: 1,
    title: '双杀后续：打者已接近一垒',
    position: '2B',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 1,
    bases: [],
    hit: GR('SS'),
    seed: 23,
    fielderHoldsBall: '2B',
    scenario: { id: 'B-dp-hold', playerPosition: '2B', outs: 1, playTime: 2.9, ball: { kind: 'held', by: '2B' }, runners: [{ id: 1, base: null, from: 'home', to: 'first', progress: 0.95, arrivalTime: 3.0, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.0 }, forceBases: [], hit: GR('SS'), seed: 23 },
    reads: ['一出局。', '游击手把球传到你（二垒手）这里，二垒封杀已经完成。', '打者已经接近一垒，只剩最后一步。'],
    options: [
      { id: 'hold', text: '控球不再转传', action: { type: 'hold' }, rating: 'recommended', explanation: '打者几乎到一垒，转传已经没有足够机会；控球避免暴传更稳。' },
      { id: 'throw-first', text: '继续传一垒争取双杀', action: { type: 'throw', to: 'first' }, rating: 'risky', explanation: '打者已经接近一垒，转传来不及，可能白白浪费体力并给跑者机会。' },
    ],
    enabled: true,
  },
  // ===== 对照题组 C：外野回传争取出局还是控球 =====
  {
    id: 'C-outfield-throw',
    version: 1,
    title: '外野回传：跑者尚远，争取出局',
    position: 'LF',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 1,
    bases: ['third'],
    hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false },
    seed: 24,
    fielderHoldsBall: 'LF',
    scenario: { id: 'C-outfield-throw', playerPosition: 'LF', outs: 1, playTime: 1.0, ball: { kind: 'held', by: 'LF' }, runners: [{ id: 1, base: null, from: 'third', to: 'home', progress: 0.15, arrivalTime: 4.6 }], batter: { status: 'out', to: 'first', arrivalTime: 4.0 }, forceBases: [], hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false }, seed: 24 },
    reads: ['一出局。', '打者已经出局，三垒跑者正在回本垒，离本垒还很远。', '你（左外野手）已控制住球。'],
    options: [
      { id: 'throw-home', text: '回传本垒争取触杀', action: { type: 'throw', to: 'home' }, rating: 'recommended', explanation: '跑者离本垒还很远，回传有真实的出局机会。' },
      { id: 'hold', text: '控球并靠近内野', action: { type: 'move', to: 'P' }, rating: 'risky', explanation: '跑者还在远处，放弃回传等于白送一分。' },
    ],
    enabled: true,
  },
  {
    id: 'C-outfield-control',
    version: 1,
    title: '外野回传：跑者稳上垒，控球更合理',
    position: 'LF',
    tag: '持球处理',
    kind: 'ball-handling',
    outs: 1,
    bases: ['third'],
    hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false },
    seed: 25,
    fielderHoldsBall: 'LF',
    scenario: { id: 'C-outfield-control', playerPosition: 'LF', outs: 1, playTime: 2.6, ball: { kind: 'held', by: 'LF' }, runners: [{ id: 1, base: null, from: 'third', to: 'home', progress: 0.95, arrivalTime: 3.0 }], batter: { status: 'out', to: 'first', arrivalTime: 4.0 }, forceBases: [], hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false }, seed: 25 },
    reads: ['一出局。', '打者已经出局，三垒跑者已经接近本垒、几乎稳得分。', '你（左外野手）已控制住球。'],
    options: [
      { id: 'hold', text: '控球并靠近内野', action: { type: 'move', to: 'P' }, rating: 'recommended', explanation: '跑者几乎到本垒，回传已没有出局机会；控球避免暴传更合理。' },
      { id: 'throw-home', text: '仍回传本垒', action: { type: 'throw', to: 'home' }, rating: 'risky', explanation: '跑者已接近本垒，回传来不及，可能让球偏出。' },
    ],
    enabled: true,
  },
  // ===== 对照题组 D：接力分工 =====
  {
    id: 'D-relay-ss',
    version: 1,
    title: '接力分工：游击手出内野',
    position: 'SS',
    tag: '无球跑位',
    kind: 'off-ball',
    outs: 0,
    bases: [],
    hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false },
    seed: 26,
    fielderHoldsBall: 'LF',
    scenario: { id: 'D-relay-ss', playerPosition: 'SS', outs: 0, playTime: 1.0, ball: { kind: 'held', by: 'LF' }, runners: [{ id: 1, base: null, from: 'home', to: 'first', progress: 0.4, arrivalTime: 3.8, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.8 }, forceBases: ['first'], hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false }, seed: 26, plan: { holder: 'LF', target: 'second', relay: 'SS', cover: '2B' } },
    reads: ['零出局。', '左外野手已控制住球，打者正跑向一垒。', '球队约定：游击手出内野接力，二垒由二垒手补。'],
    options: [
      { id: 'relay', text: '出内野到传球线上接力', action: { type: 'relay', target: 'second' }, rating: 'recommended', explanation: '按球队约定，游击手出内野接力能缩短回传时间。' },
      { id: 'cover', text: '守二垒', action: { type: 'cover', base: 'second' }, rating: 'wrong', explanation: '本约定是二垒手补二垒，游击守二垒会让接力无人。' },
    ],
    enabled: true,
  },
  {
    id: 'D-cover-2b',
    version: 1,
    title: '接力分工：二垒手留守二垒',
    position: '2B',
    tag: '无球跑位',
    kind: 'off-ball',
    outs: 0,
    bases: [],
    hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false },
    seed: 27,
    fielderHoldsBall: 'LF',
    scenario: { id: 'D-cover-2b', playerPosition: '2B', outs: 0, playTime: 1.0, ball: { kind: 'held', by: 'LF' }, runners: [{ id: 1, base: null, from: 'home', to: 'first', progress: 0.4, arrivalTime: 3.8, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.8 }, forceBases: ['first'], hit: { type: 'fly', fielder: 'LF', depth: 'shallow', reachable: false }, seed: 27, plan: { holder: 'LF', target: 'second', relay: 'SS', cover: '2B' } },
    reads: ['零出局。', '左外野手已控制住球，打者正跑向一垒。', '球队约定：游击手出内野接力，二垒由你（二垒手）补。'],
    options: [
      { id: 'cover', text: '留守二垒准备接回传', action: { type: 'cover', base: 'second' }, rating: 'recommended', explanation: '按球队约定，二垒手留守二垒接应回传，游击手负责接力。' },
      { id: 'relay', text: '也去接力', action: { type: 'relay', target: 'second' }, rating: 'wrong', explanation: '游击手已负责接力，二垒手再去会让二垒无人接应。' },
    ],
    enabled: true,
  },
];

export function getQuestion(id: string): QuestionDef | undefined {
  return QUESTIONS.find((q) => q.id === id);
}

/** 供单题运行器构建初始状态 */
export function questionToSetup(q: QuestionDef) {
  return {
    halfInningId: `Q-${q.id}-v${q.version}`,
    playerPosition: q.position,
    outs: q.outs,
    bases: q.bases,
    hit: q.hit,
    seed: q.seed,
    fielderHoldsBall: q.fielderHoldsBall,
    stats: { decisions: 2 } as const,
  };
}










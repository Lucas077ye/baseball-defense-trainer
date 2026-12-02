// 游戏设计参数（可调整的模拟参数，不是业余棒球真实统计）。
// 所有概率与时间都集中在此，便于调参。

/** 垒间距（英尺），业余场地同样按标准 90 英尺 */
export const BASE_DISTANCE_FT = 90;

/** SVG 坐标 → 英尺 的缩放（由 本垒→一垒 坐标距离反推） */
export const FEET_PER_UNIT = 90 / 187.4;

export const CONFIG = {
  // —— 概率（游戏设计参数）——
  /** 高飞球在「守备员能及时到位」时接住概率 */
  flyCatchProb: 0.5,
  /** 地滚球被干净处理概率（能到位时） */
  groundFieldProb: 0.75,
  /** 平飞球被干净处理概率（能到位时） */
  lineFieldProb: 0.6,

  /** 短距离传球基准成功率 */
  throwBaseProb: 0.9,
  /** 传球成功率下限 */
  throwMinProb: 0.3,
  /** 传球成功率随距离的衰减系数（每英尺） */
  throwDecayPerFt: 0.004,
  /** 视为「短距离」的基准距离（英尺） */
  throwShortFt: 30,

  // —— 时间（秒，业余水平）——
  pickupTime: 0.6, // 捡球/接球处理时间
  transferTime: 0.4, // 转身、出手时间
  receiveTime: 0.4, // 接应后转传时间
  tagTime: 0.6, // 触杀所需额外时间
  observeTime: 0.5, // 捕手观察三垒跑者后再传球的额外耗时
  chaseTime: 2.0, // 深远球无人到位后追球时间
  throwSpeedFtPerSec: 90, // 传球球速（英尺/秒）
  runnerSpeedFtPerSec: 27, // 跑者速度（英尺/秒）
  fielderSpeedFtPerSec: 24, // 守备员移动速度（英尺/秒，业余冲刺）
  catchRangeFt: 12, // 接球范围（英尺）：球到达时接应者需在此范围内
  runnerReadTime: 0.3, // 跑者对击球的反应时间

  // —— 击球结果权重（游戏设计参数，保证界内球足够频繁）——
  pitchWeights: {
    ball: 18,
    calledStrike: 14,
    swingMiss: 8,
    foul: 12,
    inPlay: 48,
  } as const,

  // 界内球类型权重
  battedTypeWeights: {
    grounder: 0.45,
    fly: 0.35,
    line: 0.2,
  } as const,

  // 决策阶段限时（毫秒）
  decisionMs: 5000,

  // —— 新事件概率（游戏设计参数，非真实统计）——
  /** 垒上有人时发生盗垒尝试的概率 */
  stealProb: 0.12,
  /** 触击尝试概率 */
  buntProb: 0.12,
  /** 第三好球未被捕手接住的概率（不死三振触发） */
  droppedThirdStrikeProb: 0.25,
  /** 触击形成腾空小高飞（可被接杀）的概率 */
  buntPopProb: 0.3,

  // 模拟异常保护阈值：单次击球最多允许的连续后续决策次数（超过则强制球回内野受控，并标记）
  maxFollowUpsPerPlay: 4,
};

/** 传球成功率：随距离单调递减、有上下限 */
export function throwSuccessProb(distanceFt: number): number {
  const d = Math.max(0, distanceFt);
  const p =
    CONFIG.throwBaseProb - CONFIG.throwDecayPerFt * (d - CONFIG.throwShortFt);
  return Math.max(CONFIG.throwMinProb, Math.min(CONFIG.throwBaseProb, p));
}

/** 传球飞行时间（秒） */
export function throwTimeSec(distanceFt: number): number {
  return distanceFt / CONFIG.throwSpeedFtPerSec;
}


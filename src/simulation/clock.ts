// 共享模拟时钟（docs/SIMULATION.md §4）
//
// 所有对象读同一个模拟时间；推进只改模拟时间，不读系统时间、不用 requestAnimationFrame 的时间差。
// 建议固定步长 1/120 s，渲染层在相邻步之间插值；播放倍率只改变观看速度，不改变模拟结果。

import { requireFinite, requireNonNegative, requirePositive } from '../domain/units';

/** 建议计算步长：1/120 s。 */
export const DEFAULT_STEP_SECONDS = 1 / 120;

/** 同一时刻判定阈值：相差不超过 1e-6 s 的事件同批显示。 */
export const TIME_EPSILON_SECONDS = 1e-6;

/** 单次推进的保护阈值：超过 120 s 的推进应暂停诊断，不强行改写比赛结果。 */
export const MAX_ADVANCE_SECONDS = 120;

export interface SimClock {
  /** 模拟时间（s），单调不减。 */
  readonly time: number;
  /** 计算步长（s）。 */
  readonly step: number;
}

export function createSimClock(
  options: { start?: number; step?: number } = {},
): SimClock {
  const step =
    options.step === undefined
      ? DEFAULT_STEP_SECONDS
      : requirePositive(options.step, '计算步长');
  const start =
    options.start === undefined ? 0 : requireNonNegative(options.start, '起始模拟时刻');
  return { time: start, step };
}

export function advanceClock(clock: SimClock, seconds: number): SimClock {
  const delta = requireNonNegative(seconds, '推进时长');
  if (delta > MAX_ADVANCE_SECONDS) {
    throw new RangeError(
      `单次推进 ${delta} s 超过保护阈值 ${MAX_ADVANCE_SECONDS} s，应先暂停诊断`,
    );
  }
  return { time: clock.time + delta, step: clock.step };
}

/** 播放倍率映射：真实经过时间 × 倍率 = 模拟推进量；倍率不进入模拟状态。 */
export function advanceByRealTime(
  clock: SimClock,
  realSeconds: number,
  rate = 1,
): SimClock {
  const real = requireNonNegative(realSeconds, '真实经过时间');
  const playback = requirePositive(rate, '播放倍率');
  return advanceClock(clock, real * playback);
}

/** 下一个固定步长网格时刻（严格大于当前时刻）。 */
export function nextStepTime(clock: SimClock): number {
  return Math.floor(clock.time / clock.step + 1e-9) * clock.step + clock.step;
}

/** 向下对齐到固定步长网格。 */
export function snapToStep(time: number, step: number = DEFAULT_STEP_SECONDS): number {
  const t = requireFinite(time, '模拟时刻');
  const s = requirePositive(step, '计算步长');
  return Math.floor(t / s + 1e-9) * s;
}

/** 渲染插值比例：当前时刻位于上一步与下一步之间的位置，0 ≤ α < 1。 */
export function stepAlpha(clock: SimClock): number {
  const snapped = snapToStep(clock.time, clock.step);
  const alpha = (clock.time - snapped) / clock.step;
  return alpha < 0 ? 0 : alpha >= 1 ? 0 : alpha;
}

export function sameInstant(a: number, b: number): boolean {
  return Math.abs(requireFinite(a, '模拟时刻') - requireFinite(b, '模拟时刻')) <= TIME_EPSILON_SECONDS;
}

export function elapsedSince(clock: SimClock, time: number): number {
  const from = requireFinite(time, '起始时刻');
  return Math.max(0, clock.time - from);
}

export function timeUntil(clock: SimClock, time: number): number {
  const target = requireFinite(time, '目标时刻');
  return Math.max(0, target - clock.time);
}

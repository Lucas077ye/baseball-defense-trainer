// 计时相关的纯逻辑，便于单元测试。

/** 决策阶段限时（毫秒） */
export const DECISION_MS = 5000;

/** 判断当前时刻是否已经到达/超过截止时间 */
export function isDeadlineReached(nowMs: number, deadlineMs: number): boolean {
  return nowMs >= deadlineMs;
}

/** 计算有效反应时间（扣除后台/暂停时长），并限制为非负 */
export function reactionMs(startMs: number, nowMs: number, pausedMs: number): number {
  return Math.max(0, nowMs - startMs - pausedMs);
}

/** 计算本次作答是否应记为超时（elapsed 达到/超过限时） */
export function isTimeoutByElapsed(elapsedMs: number, limitMs: number = DECISION_MS): boolean {
  return elapsedMs >= limitMs;
}

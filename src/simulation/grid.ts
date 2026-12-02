// 自动规划网格（产品级推进入口使用）
//
// 间隔 0.25 s 是**待校准的工程预设**：取值参考"人工观察 + 起步"的粗粒度，
// 尚无球队样例校准；调整时需同步分段一致性测试与性能记录。

/** 规划网格间隔（模拟秒），待校准工程预设。 */
export const PLANNING_INTERVAL = 0.25;

/** 网格序号 → 模拟时刻（整数序号，避免浮点累加误差）。 */
export function gridTime(epoch: number): number {
  return epoch * PLANNING_INTERVAL;
}

/** 时刻 → 当前所在网格序号（向下取整）。 */
export function epochAt(time: number): number {
  return Math.floor(time / PLANNING_INTERVAL + 1e-12);
}

/** 下一个尚未执行的规划网格序号。 */
export function nextEpoch(epoch: number): number {
  return epoch + 1;
}

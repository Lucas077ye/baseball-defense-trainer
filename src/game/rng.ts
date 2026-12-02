// 可复现伪随机数生成器（mulberry32）。
// 通过「种子 + 抽签序号」生成确定性序列：同一种子、同一抽签顺序 → 同样结果，
// 因此 React 重渲染不会重新抽签，也可复现整局。

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 纯函数：给定种子与抽签序号，返回 [0,1) 的确定值 */
export function randAt(seed: number, index: number): number {
  // 用与 mulberry32 相同的递推，但按 index 前进
  let a = (seed >>> 0) + Math.imul(index, 0x9e3779b9);
  a |= 0;
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export interface Rng {
  next(): number;
  nextInt(maxExclusive: number): number;
  pick<T>(arr: T[]): T;
  chance(p: number): boolean;
  /** 当前已消耗的抽签次数（用于写回 state.drawIndex） */
  index(): number;
}

/** 有状态的 RNG，index 递增；index() 返回已消耗次数以便回写 state.drawIndex */
export function createRngAt(seed: number, index: number): Rng {
  let i = index;
  return {
    next: () => randAt(seed, i++),
    nextInt: (n) => Math.floor(randAt(seed, i++) * n),
    pick: (arr) => arr[Math.floor(randAt(seed, i++) * arr.length)],
    chance: (p) => randAt(seed, i++) < p,
    index: () => i,
  };
}

export function createRng(seed: number): Rng {
  return createRngAt(seed, 0);
}

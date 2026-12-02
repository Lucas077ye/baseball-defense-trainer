/**
 * 作答会话控制器：正式作答与错题重练共用。
 * - 单一单调时钟（默认 performance.now）决定开始、截止与答题耗时；
 * - Date.now 只用于记录真实日期时间，不参与耗时计算；
 * - 提交时先冻结结果（attemptId / picked / submissionKind / elapsedMs / at），再交给调用方执行引擎。
 */
export interface FrozenSubmission {
  attemptId: string;
  picked: string | null;
  submissionKind: 'choice' | 'timeout';
  /** 答题耗时；超时固定为 limitMs，不因回调晚执行而变长 */
  elapsedMs: number;
  /** 真实提交日期时间（Date.now） */
  at: number;
  /** 仅超时：提交处理晚于截止的毫秒数，单独记录，不影响 elapsedMs */
  lateByMs?: number;
}

export interface AnswerSession {
  /** 选项变为可操作时调用；重复调用不延长截止时间 */
  start(): void;
  hasStarted(): boolean;
  /** 剩余毫秒；未开始返回 limitMs */
  remainingMs(): number;
  isExpired(): boolean;
  /** 统一提交入口；首次提交后锁定，后续返回 null */
  submit(picked: string | null): FrozenSubmission | null;
  locked(): boolean;
}

export interface AnswerSessionOptions {
  attemptId: string;
  limitMs?: number;
  /** 单调时钟，默认 performance.now */
  now?: () => number;
  /** 真实墙钟，默认 Date.now，仅用于 at */
  dateNow?: () => number;
}

export const ANSWER_LIMIT_MS = 5000;

export function createAnswerSession(opts: AnswerSessionOptions): AnswerSession {
  const limit = opts.limitMs ?? ANSWER_LIMIT_MS;
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const dateNow = opts.dateNow ?? (() => Date.now());

  let t0: number | null = null;
  let deadline = 0;
  let locked = false;

  return {
    start() {
      if (t0 !== null) return; // 只开始一次，不延长
      t0 = now();
      deadline = t0 + limit;
    },
    hasStarted() { return t0 !== null; },
    remainingMs() { return t0 === null ? limit : Math.max(0, deadline - now()); },
    isExpired() { return t0 !== null && now() >= deadline; },
    locked() { return locked; },
    submit(picked: string | null) {
      if (locked) return null;
      if (t0 === null) return null;
      const at = dateNow();
      const t = now();
      if (t >= deadline) {
        // 到达截止时间：生成超时，不保留迟到点击的选项
        locked = true;
        return { attemptId: opts.attemptId, picked: null, submissionKind: 'timeout', elapsedMs: limit, at, lateByMs: t - deadline };
      }
      // 截止前没有选项（例如倒计时检查）：不提交、不锁定
      if (picked === null) return null;
      locked = true;
      return { attemptId: opts.attemptId, picked, submissionKind: 'choice', elapsedMs: t - t0, at };
    },
  };
}

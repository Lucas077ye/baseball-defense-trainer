import type { GameState, Settlement } from './types';

// ===== 版本 =====
export const ENGINE_VERSION = '3.4.0';
export const SNAPSHOT_VERSION = 3;

// ===== 可注入存储（便于单元测试，无需 localStorage）=====
export interface StorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): boolean;
  remove(key: string): void;
}

export function memoryStorage(): StorageAdapter {
  const m = new Map<string, string>();
  return {
    get: (k) => (m.has(k) ? (m.get(k) as string) : null),
    set: (k, v) => { m.set(k, v); return true; },
    remove: (k) => { m.delete(k); },
  };
}

function browserStorage(): StorageAdapter {
  return {
    // 不吞异常：由 readArr 区分为 unavailable，避免把读取失败当成空列表
    get: (k) => localStorage.getItem(k),
    set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } },
    remove: (k) => { try { localStorage.removeItem(k); } catch { /* 忽略 */ } },
  };
}

let adapter: StorageAdapter = typeof localStorage !== 'undefined' ? browserStorage() : memoryStorage();
export function setStorage(a: StorageAdapter): void { adapter = a; }
export function getStorage(): StorageAdapter { return adapter; }

// ===== 键与容量 =====
const HISTORY_KEY = 'bbt.game.history.v2';
const DECISIONS_KEY = 'bbt.game.decisions.v2';
const WRONG_KEY = 'bbt.wrong.v1';
const REPORTS_KEY = 'bbt.reports.v1';
const HISTORY_CAP = 20;
const DECISION_CAP = 100;
export const WRONG_CAP = 200;
const REPORT_CAP = 200;

export type StoreStatus = 'ok' | 'empty' | 'unavailable' | 'corrupt';

// ===== 结构 =====
export interface SnapshotRunner {
  id: number; base: string | null; from: string | null; to: string | null; progress: number; out: boolean; scored: boolean;
}

export interface DecisionSnapshot {
  version: number;
  engineVersion: string;
  halfInningId: string;
  playId: string;
  decisionId: string;
  /** 稳定场景标识（用于聚合/修订），如 steal:first-second */
  scenario: string;
  playerPosition: string;
  outs: number;
  balls: number;
  strikes: number;
  runners: SnapshotRunner[];
  ball: { kind: string; by?: string; near?: string };
  prompt: string;
  kind: string;
  options: { id: string; text: string; rating: string; action: unknown; explanation?: string }[];
  seed: number;
  drawIndex: number;
  /** 题目身份与版本（重练按快照还原，不从当前题库猜测） */
  questionId?: string;
  questionVersion?: number | null;
  /** 提交方式：选择 / 超时（与评级分开） */
  submissionKind?: 'choice' | 'timeout';
  /** 作答前完整比赛状态（JSON 可还原） */
  gameState: GameState;
}

export interface StoredDecision {
  version?: number;
  halfInningId: string;
  playId: string;
  decisionId: string;
  rating: string;
  choice: string;
  resultText: string;
  at: number;
  snapshot?: DecisionSnapshot;
}

export interface PracticeRecord {
  /** 每次尝试唯一 ID，用于幂等保存与换题隔离 */
  attemptId: string;
  at: number;
  picked: string | null;
  rating: string;
  reason: string;
  resultText: string;
  engineVersion: string;
  /** 提交方式：选择 / 超时（与评级分开） */
  submissionKind: 'choice' | 'timeout';
  /** 本次重练的实际答题耗时（毫秒，不含阅读阶段） */
  elapsedMs?: number;
}

export interface WrongAnswer {
  id: string;
  halfInningId: string;
  decisionId: string;
  scenario: string;
  rating: string;
  at: number;
  /** 作答前完整快照；旧版迁移记录可能为 null（只读查看） */
  snapshot: DecisionSnapshot | null;
  practice: PracticeRecord[];
  /** 首次作答（准确保存，不按评级反推） */
  firstPickId: string | null;
  firstPickText: string | null;
  firstRating: string;
  /** 决策理由（为什么该选择是最佳/合理/冒险/错误） */
  firstReason: string;
  /** 执行结果（实际传球/接球/推进/随机失败） */
  firstResultText: string;
  /** 提交方式：选择 / 超时（与评级分开） */
  submissionKind: 'choice' | 'timeout';
  /** 旧版迁移记录：数据不完整时禁用重练 */
  legacy?: boolean;
}

export type ReportCategory =
  | 'prompt' | 'rating' | 'explain' | 'action' | 'state' | 'diagram' | 'other';
export type ReportStatus = 'pending' | 'confirmed' | 'fixed' | 'wontfix';

export interface Report {
  id: string;
  scenario: string;
  halfInningId: string;
  decisionId: string;
  position: string;
  category: ReportCategory;
  note: string;
  status: ReportStatus;
  at: number;
  /** 同一浏览器对同一题目的重复提交合并为一条，计数累加 */
  count: number;
  snapshot: DecisionSnapshot | null;
  adminNote?: string;
}

// ===== 读取能力 =====
export interface ReadResult<T> { status: StoreStatus; items: T[]; partial: number }

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function readArr<T>(key: string, validate: (v: unknown) => v is T): ReadResult<T> {
  let raw: string | null;
  try { raw = adapter.get(key); } catch { return { status: 'unavailable', items: [], partial: 0 }; }
  if (raw === null) return { status: 'empty', items: [], partial: 0 };
  let arr: unknown;
  try { arr = JSON.parse(raw); } catch { return { status: 'corrupt', items: [], partial: 0 }; }
  if (!Array.isArray(arr)) return { status: 'corrupt', items: [], partial: 0 };
  const items = arr.filter(validate);
  return { status: items.length === 0 && arr.length > 0 ? 'corrupt' : items.length === 0 ? 'empty' : 'ok', items, partial: arr.length - items.length };
}

function writeArr<T>(key: string, list: T[], cap: number): { ok: boolean; kept: number; dropped: number } {
  const kept = list.slice(-cap);
  const ok = adapter.set(key, JSON.stringify(kept));
  return { ok, kept: kept.length, dropped: Math.max(0, list.length - kept.length) };
}

function isSettlement(v: unknown): v is Settlement {
  return isObj(v) && typeof v.halfInningId === 'string' && typeof v.seed === 'number';
}
function isStoredDecision(v: unknown): v is StoredDecision {
  return isObj(v) && typeof v.halfInningId === 'string' && typeof v.rating === 'string';
}
function isWrongAnswerRecord(v: unknown): v is WrongAnswer {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.rating !== 'string' || typeof v.decisionId !== 'string') return false;
  if (v.snapshot !== null && v.snapshot !== undefined) {
    if (!isObj(v.snapshot)) return false;
    if (typeof v.snapshot.decisionId !== 'string') return false;
    if (!Array.isArray(v.snapshot.options)) return false;
    if (typeof v.snapshot.version !== 'number') return false;
  }
  if (v.practice !== undefined && !Array.isArray(v.practice)) return false;
  return true;
}
function isReport(v: unknown): v is Report {
  return isObj(v) && typeof v.id === 'string' && typeof v.category === 'string';
}

// ===== 半局历史 =====
export function loadHistory(): Settlement[] { return readArr(HISTORY_KEY, isSettlement).items; }
export function saveHistory(list: Settlement[]): boolean { return writeArr(HISTORY_KEY, list, HISTORY_CAP).ok; }

// ===== 普通决策日志（轮换，不能影响错题）=====
export function loadDecisions(): StoredDecision[] { return readArr(DECISIONS_KEY, isStoredDecision).items; }
export function saveDecisions(list: StoredDecision[]): boolean { return writeArr(DECISIONS_KEY, list, DECISION_CAP).ok; }

// ===== 错题（独立存储，不随决策日志轮换）=====
export function readWrongAnswers(): ReadResult<WrongAnswer> { return readArr(WRONG_KEY, isWrongAnswerRecord); }
export function loadWrongAnswers(): WrongAnswer[] { return readWrongAnswers().items; }
/** 保存错题：达到容量上限时拒绝写入，保留已有数据（不静默截断） */
export function saveWrongAnswers(list: WrongAnswer[]): { ok: boolean; reason?: 'full' | 'unavailable'; dropped: number } {
  if (list.length > WRONG_CAP) return { ok: false, reason: 'full', dropped: 0 };
  const ok = adapter.set(WRONG_KEY, JSON.stringify(list));
  return { ok, reason: ok ? undefined : 'unavailable', dropped: 0 };
}
/** 清空错题（只删错题，不碰半局历史、决策日志、问题报告） */
export function clearWrongAnswers(): boolean {
  try { adapter.remove(WRONG_KEY); } catch { return false; }
  try { return adapter.get(WRONG_KEY) === null; } catch { return false; }
}
export function removeWrongAnswer(id: string): { ok: boolean } {
  const { items } = readWrongAnswers();
  return { ok: saveWrongAnswers(items.filter((w) => w.id !== id)).ok };
}

// ===== 错题收录规则 =====
export function isWrongRating(rating: string): boolean {
  return rating === 'wrong' || rating === 'risky' || rating === 'timeout';
}
/** 兼容旧接口 */
export function isWrongAnswer(rec: StoredDecision): boolean {
  return isWrongRating(rec.rating);
}

// ===== 问题报告（本机演示）=====
export function readReports(): ReadResult<Report> { return readArr(REPORTS_KEY, isReport); }
export function loadReports(): Report[] { return readReports().items; }
export function saveReports(list: Report[]): { ok: boolean } { return { ok: writeArr(REPORTS_KEY, list, REPORT_CAP).ok }; }
export function clearReports(): boolean { adapter.remove(REPORTS_KEY); return true; }

// ===== 答案修订（本机演示；仅影响评级/解释文字，不改引擎状态）=====
const REVISIONS_KEY = 'bbt.revisions.v1';
export type RevisionStatus = 'draft' | 'published' | 'rolledback';

export interface AnswerRevision {
  id: string;
  scenario: string;
  engineVersion: string;
  position: string;
  optionId: string;
  /** 修订后的评级（recommended/reasonable/risky/wrong） */
  rating: string;
  explanation: string;
  promptClarify: string;
  status: RevisionStatus;
  at: number;
}

function isRevision(v: unknown): v is AnswerRevision {
  return isObj(v) && typeof v.id === 'string' && typeof v.scenario === 'string';
}

export function loadRevisions(): AnswerRevision[] { return readArr(REVISIONS_KEY, isRevision).items; }
export function saveRevisions(list: AnswerRevision[]): { ok: boolean } { return { ok: writeArr(REVISIONS_KEY, list, 200).ok }; }

/** 找到适用的已发布修订：场景 + 引擎版本 + 位置 + 选项 ID 全部匹配，取最新 */
export function findRevision(scenario: string, engineVersion: string, position: string, optionId: string): AnswerRevision | null {
  const hits = loadRevisions().filter((r) => r.status === 'published' && r.scenario === scenario && r.engineVersion === engineVersion && r.position === position && r.optionId === optionId);
  return hits.length > 0 ? hits[hits.length - 1] : null;
}

// ===== 旧数据迁移（可重复执行，失败不删除旧数据）=====
export const MIGRATION_KEY = 'bbt.wrong.migrated';

export function migrateLegacy(): { status: 'ok' | 'skipped' | 'failed'; moved: number; reason?: string } {
  let done: string | null;
  try { done = adapter.get(MIGRATION_KEY); } catch { return { status: 'failed', moved: 0, reason: '读取迁移标记失败' }; }
  if (done === '1') return { status: 'skipped', moved: 0 };
  const old = readArr(DECISIONS_KEY, isStoredDecision);
  if (old.status === 'unavailable') return { status: 'failed', moved: 0, reason: '存储不可用' };
  if (old.status === 'corrupt') return { status: 'failed', moved: 0, reason: '旧决策日志损坏' };
  const wrongOld = old.items.filter((d) => isWrongRating(d.rating));
  if (wrongOld.length === 0) {
    return adapter.set(MIGRATION_KEY, '1') ? { status: 'ok', moved: 0 } : { status: 'failed', moved: 0, reason: '迁移标记保存失败' };
  }
  const existing = readWrongAnswers();
  const ids = new Set(existing.items.map((w) => w.id));
  const toAdd: WrongAnswer[] = [];
  for (const d of wrongOld) {
    const id = `${d.halfInningId}:${d.decisionId}`;
    if (ids.has(id)) continue;
    const snap = d.snapshot ?? null;
    toAdd.push({
      id,
      halfInningId: d.halfInningId,
      decisionId: d.decisionId,
      scenario: snap?.scenario ?? 'legacy',
      rating: d.rating,
      at: d.at,
      snapshot: snap,
      practice: [],
      firstPickId: null,
      firstPickText: d.choice,
      firstRating: d.rating,
      firstReason: '',
      firstResultText: d.resultText,
      submissionKind: d.rating === 'timeout' ? 'timeout' : 'choice',
      legacy: !snap,
    });
    ids.add(id);
  }
  if (toAdd.length === 0) {
    return adapter.set(MIGRATION_KEY, '1') ? { status: 'ok', moved: 0 } : { status: 'failed', moved: 0, reason: '迁移标记保存失败' };
  }
  const saved = saveWrongAnswers([...existing.items, ...toAdd]);
  if (!saved.ok) return { status: 'failed', moved: 0, reason: saved.reason === 'full' ? '错题容量已满' : '错题写入失败' };
  // 错题已写入，但迁移标记失败：下次会按 id 去重重试，不会重复生成；仍如实返回失败以便界面提示
  if (!adapter.set(MIGRATION_KEY, '1')) return { status: 'failed', moved: toAdd.length, reason: '错题已保存，但迁移标记写入失败（可重试）' };
  return { status: 'ok', moved: toAdd.length };
}

/** 重练前校验：版本、决策、选项一致性（新旧记录都走这一处） */
export function validateSnapshot(snapshot: DecisionSnapshot | null): { ok: true } | { ok: false; reason: string } {
  if (!snapshot) return { ok: false, reason: '旧记录缺少完整快照' };
  if (snapshot.version !== 3) return { ok: false, reason: '快照版本不兼容' };
  if (snapshot.engineVersion !== ENGINE_VERSION) return { ok: false, reason: '引擎版本不兼容' };
  const gs = snapshot.gameState;
  if (!gs || typeof gs !== 'object') return { ok: false, reason: '缺少比赛状态' };
  if (!gs.decisionId || !gs.decision) return { ok: false, reason: '缺少决策定义' };
  if (gs.decisionId !== snapshot.decisionId) return { ok: false, reason: '决策 ID 与快照不一致' };
  for (const o of snapshot.options ?? []) {
    const d = gs.decision.options.find((x) => x.id === o.id);
    if (!d) return { ok: false, reason: `选项 ${o.id} 不在原始决策中` };
    if (JSON.stringify(d.action) !== JSON.stringify(o.action)) return { ok: false, reason: `选项 ${o.id} 动作不一致` };
    if (d.rating !== o.rating) return { ok: false, reason: `选项 ${o.id} 评级不一致` };
  }
  return { ok: true };
}

// ===== 完整作答记录（含最佳选择；错题只是其中一部分）=====
const ATTEMPTS_KEY = 'bbt.attempts.v1';
const ATTEMPT_CAP = 500;

export interface AttemptRecord {
  attemptId: string;
  questionId: string;
  /** 已知版本为数字；历史缺失为 null（不伪造） */
  questionVersion: number | null;
  engineVersion: string;
  position: string;
  tag: string;
  contrastGroup?: string;
  mode: 'formal' | 'replay';
  optionOrder: string[];
  picked: string | null;
  submissionKind: 'choice' | 'timeout';
  rating: string;
  resultText: string;
  elapsedMs: number;
  usedHint: boolean;
  at: number;
  /** 重练记录关联的原错题 ID */
  sourceWrongId?: string;
  snapshot: DecisionSnapshot | null;
}

function isAttempt(v: unknown): v is AttemptRecord {
  return isObj(v) && typeof v.attemptId === 'string' && typeof v.questionId === 'string';
}

export function readAttempts(): ReadResult<AttemptRecord> { return readArr(ATTEMPTS_KEY, isAttempt); }
export function loadAttempts(): AttemptRecord[] { return readAttempts().items; }
export function saveAttempts(list: AttemptRecord[]): { ok: boolean; reason?: 'full' | 'unavailable' } {
  if (list.length > ATTEMPT_CAP) return { ok: false, reason: 'full' };
  const ok = adapter.set(ATTEMPTS_KEY, JSON.stringify(list.slice(-ATTEMPT_CAP)));
  return { ok, reason: ok ? undefined : 'unavailable' };
}
export function clearAttempts(): boolean {
  try { adapter.remove(ATTEMPTS_KEY); } catch { return false; }
  try { return adapter.get(ATTEMPTS_KEY) === null; } catch { return false; }
}




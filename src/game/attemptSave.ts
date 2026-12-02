import {
  readAttempts,
  readWrongAnswers,
  saveAttempts,
  saveWrongAnswers,
  type AttemptRecord,
  type DecisionSnapshot,
  type PracticeRecord,
  type WrongAnswer,
} from './storage';

/** 一次作答的完整待保存对象（只生成一次，重试复用） */
export interface PendingAttempt {
  attemptId: string;
  mode: 'formal' | 'replay';
  questionId: string;
  /** 未知历史版本用 null 表示，不伪造为 1 */
  questionVersion: number | null;
  engineVersion: string;
  position: string;
  tag: string;
  contrastGroup?: string;
  optionOrder: string[];
  picked: string | null;
  submissionKind: 'choice' | 'timeout';
  rating: string;
  resultText: string;
  elapsedMs: number;
  usedHint: boolean;
  at: number;
  snapshot: DecisionSnapshot | null;
  /** 是否需要进入错题集（最佳选择为 false） */
  needWrong: boolean;
  /** needWrong 时的错题记录 */
  wrongRecord: WrongAnswer | null;
  /** 重练：关联的原错题 ID */
  sourceWrongId?: string;
  /** 重练：本次练习记录 */
  practiceRec?: PracticeRecord | null;
}

export type SaveFailure = 'attempt' | 'wrong' | 'practice';
export type SaveDetail =
  | 'full'
  | 'unavailable'
  | 'corrupt'
  | 'partial'
  | 'conflict'
  | 'source-missing'
  | 'invalid-pending';

export type SaveResult =
  | { ok: true }
  | { ok: false; reason: SaveFailure; detail: SaveDetail };

function fail(reason: SaveFailure, detail: SaveDetail): SaveResult {
  return { ok: false, reason, detail };
}

/** 读取状态不健康时停止写入，避免覆盖原始数据 */
function readProblem(status: string, partial: number): SaveDetail | null {
  if (status === 'unavailable') return 'unavailable';
  if (status === 'corrupt') return 'corrupt';
  if (partial > 0) return 'partial';
  return null;
}

/** 稳定结构比较：对象属性顺序无关，数组顺序有意义 */
export function stableEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => stableEqual(v, b[i]));
  }
  if (typeof a === 'object') {
    // undefined 视为「字段不存在」（JSON 序列化会丢弃），null 是真实值、与缺失不同
    const keys = (o: object) => Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined).sort();
    const ka = keys(a as object);
    const kb = keys(b as object);
    if (ka.length !== kb.length || !ka.every((k, i) => k === kb[i])) return false;
    return ka.every((k) => stableEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/** 写入前校验：缺少必要关联数据时拒绝，避免“成功”却没有记录 */
function validatePending(p: PendingAttempt): boolean {
  if (p.needWrong) {
    if (!p.wrongRecord) return false;
    const w = p.wrongRecord;
    if (w.firstPickId !== p.picked) return false;
    if (w.submissionKind !== p.submissionKind) return false;
    if (w.firstRating !== p.rating) return false;
    if (w.firstResultText !== p.resultText) return false;
    if (w.at !== p.at) return false;
    if ((w.snapshot?.questionId ?? null) !== (p.snapshot?.questionId ?? null)) return false;
  }
  if (p.mode === 'replay') {
    if (!p.sourceWrongId || !p.practiceRec) return false;
    const r = p.practiceRec;
    if (r.attemptId !== p.attemptId) return false;
    if (r.picked !== p.picked) return false;
    if (r.submissionKind !== p.submissionKind) return false;
    if (r.rating !== p.rating) return false;
    if (r.resultText !== p.resultText) return false;
    if (r.engineVersion !== p.engineVersion) return false;
    if (r.elapsedMs !== p.elapsedMs) return false;
    if (r.at !== p.at) return false;
  }
  return true;
}

function toAttemptRecord(p: PendingAttempt): AttemptRecord {
  return {
    attemptId: p.attemptId,
    questionId: p.questionId,
    questionVersion: p.questionVersion,
    engineVersion: p.engineVersion,
    position: p.position,
    tag: p.tag,
    contrastGroup: p.contrastGroup,
    mode: p.mode,
    optionOrder: p.optionOrder,
    picked: p.picked,
    submissionKind: p.submissionKind,
    rating: p.rating,
    resultText: p.resultText,
    elapsedMs: p.elapsedMs,
    usedHint: p.usedHint,
    at: p.at,
    sourceWrongId: p.sourceWrongId,
    snapshot: p.snapshot,
  };
}

/** 完整记录的不可变内容：任一字段不同即视为另一次作答 */
function sameAttempt(a: AttemptRecord, b: AttemptRecord): boolean {
  return a.attemptId === b.attemptId
    && a.mode === b.mode
    && a.questionId === b.questionId
    && (a.questionVersion ?? null) === (b.questionVersion ?? null)
    && a.engineVersion === b.engineVersion
    && a.position === b.position
    && a.tag === b.tag
    && (a.contrastGroup ?? null) === (b.contrastGroup ?? null)
    && a.usedHint === b.usedHint
    && (a.sourceWrongId ?? null) === (b.sourceWrongId ?? null)
    && a.picked === b.picked
    && a.submissionKind === b.submissionKind
    && a.rating === b.rating
    && a.resultText === b.resultText
    && a.elapsedMs === b.elapsedMs
    && a.at === b.at
    && stableEqual(a.optionOrder, b.optionOrder)
    && stableEqual(a.snapshot, b.snapshot);
}

/** 错题的首次作答内容（不含后续追加的 practice） */
function sameFirstAnswer(a: WrongAnswer, b: WrongAnswer): boolean {
  return a.firstPickId === b.firstPickId
    && a.firstPickText === b.firstPickText
    && a.firstRating === b.firstRating
    && a.firstReason === b.firstReason
    && a.firstResultText === b.firstResultText
    && (a.submissionKind ?? null) === (b.submissionKind ?? null)
    && a.rating === b.rating
    && a.scenario === b.scenario
    && stableEqual(a.snapshot, b.snapshot);
}

function samePractice(a: PracticeRecord, b: PracticeRecord): boolean {
  return a.attemptId === b.attemptId
    && a.picked === b.picked
    && a.rating === b.rating
    && a.submissionKind === b.submissionKind
    && a.resultText === b.resultText
    && a.reason === b.reason
    && a.engineVersion === b.engineVersion
    && a.elapsedMs === b.elapsedMs
    && a.at === b.at;
}

function upsertAttempt(rec: AttemptRecord): SaveResult {
  const read = readAttempts();
  const problem = readProblem(read.status, read.partial);
  if (problem) return fail('attempt', problem);
  const idx = read.items.findIndex((a) => a.attemptId === rec.attemptId);
  if (idx < 0) {
    const r = saveAttempts([...read.items, rec]);
    return r.ok ? { ok: true } : fail('attempt', r.reason === 'full' ? 'full' : 'unavailable');
  }
  return sameAttempt(read.items[idx], rec) ? { ok: true } : fail('attempt', 'conflict');
}

function upsertWrong(rec: WrongAnswer): SaveResult {
  const read = readWrongAnswers();
  const problem = readProblem(read.status, read.partial);
  if (problem) return fail('wrong', problem);
  const idx = read.items.findIndex((w) => w.id === rec.id);
  if (idx < 0) {
    const r = saveWrongAnswers([...read.items, rec]);
    return r.ok ? { ok: true } : fail('wrong', r.reason === 'full' ? 'full' : 'unavailable');
  }
  // 同一次首次作答重复保存：保留现有（含后续练习历史）；内容不同则冲突
  return sameFirstAnswer(read.items[idx], rec) ? { ok: true } : fail('wrong', 'conflict');
}

function upsertPractice(sourceWrongId: string, rec: PracticeRecord): SaveResult {
  const read = readWrongAnswers();
  const problem = readProblem(read.status, read.partial);
  if (problem) return fail('practice', problem);
  const idx = read.items.findIndex((w) => w.id === sourceWrongId);
  if (idx < 0) return fail('practice', 'source-missing');
  const w = read.items[idx];
  const existing = w.practice.find((p) => p.attemptId === rec.attemptId);
  if (existing) return samePractice(existing, rec) ? { ok: true } : fail('practice', 'conflict');
  const next = read.items.map((x, i) => (i === idx ? { ...x, practice: [...x.practice, rec] } : x));
  const r = saveWrongAnswers(next);
  return r.ok ? { ok: true } : fail('practice', r.reason === 'full' ? 'full' : 'unavailable');
}

/**
 * 统一保存入口：正式作答与错题重练都调用它。
 * 幂等：同一 attemptId 重复调用不会产生重复记录；部分失败时原待保存对象仍可重试。
 */
export function saveAttempt(pending: PendingAttempt): SaveResult {
  if (!validatePending(pending)) return fail('attempt', 'invalid-pending');

  const a = upsertAttempt(toAttemptRecord(pending));
  if (!a.ok) return a;

  if (pending.needWrong && pending.wrongRecord) {
    const w = upsertWrong(pending.wrongRecord);
    if (!w.ok) return w;
  }

  if (pending.mode === 'replay' && pending.practiceRec && pending.sourceWrongId) {
    const p = upsertPractice(pending.sourceWrongId, pending.practiceRec);
    if (!p.ok) return p;
  }

  return { ok: true };
}

/** 页面与测试共用的重练待保存对象构造：题目身份来自原始快照，缺失时为 null */
export function buildReplayPending(
  rec: WrongAnswer,
  practiceRec: PracticeRecord,
  engineVersion: string,
): PendingAttempt {
  return {
    attemptId: practiceRec.attemptId,
    mode: 'replay',
    questionId: rec.snapshot?.questionId ?? rec.scenario.replace('question:', ''),
    questionVersion: rec.snapshot?.questionVersion ?? null,
    engineVersion,
    position: rec.snapshot?.playerPosition ?? '—',
    tag: rec.snapshot?.kind ?? '—',
    optionOrder: (rec.snapshot?.options ?? []).map((o) => o.id),
    picked: practiceRec.picked,
    submissionKind: practiceRec.submissionKind,
    rating: practiceRec.rating,
    resultText: practiceRec.resultText,
    elapsedMs: practiceRec.elapsedMs ?? 0,
    usedHint: false,
    at: practiceRec.at,
    snapshot: rec.snapshot,
    needWrong: false,
    wrongRecord: null,
    sourceWrongId: rec.id,
    practiceRec,
  };
}

/** 供界面显示的统一失败文案 */
export function describeSaveFailure(r: SaveResult & { ok: false }): string {
  const where = r.reason === 'attempt' ? '完整作答记录' : r.reason === 'wrong' ? '错题记录' : '重练历史';
  const why = r.detail === 'full' ? '容量已满'
    : r.detail === 'corrupt' ? '数据损坏，已停止写入以保护原数据'
    : r.detail === 'partial' ? '部分条目无法解析，已停止写入以保护原数据'
    : r.detail === 'conflict' ? '与已保存内容冲突，未覆盖原记录'
    : r.detail === 'source-missing' ? '原错题不存在'
    : r.detail === 'invalid-pending' ? '待保存内容不完整（缺少关联记录或字段不一致）'
    : '浏览器存储不可用';
  return `${where}保存失败：${why}`;
}

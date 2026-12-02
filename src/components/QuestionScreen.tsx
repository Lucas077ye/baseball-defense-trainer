import { useEffect, useRef, useState } from 'react';
import { POSITION_NAMES } from '../constants';
import { createQuestionAttempt, type QuestionAttempt } from '../game/questionAttempt';
import { executeQuestionAnswer } from '../game/questionExecution';
import type { QuestionDef, QuestionOption } from '../game/questions';
import {
  ENGINE_VERSION,
  type WrongAnswer,
} from '../game/storage';
import { describeSaveFailure, saveAttempt, type PendingAttempt } from '../game/attemptSave';
import { createAnswerSession, ANSWER_LIMIT_MS, type AnswerSession } from '../game/answerSession';
import { buildQuestionSnapshot as buildSnapshot } from '../game/snapshot';


interface Props {
  q: QuestionDef;
  onNext: () => void;
  onExit: () => void;
}

const RATING_LABEL: Record<string, string> = {
  recommended: '最佳', reasonable: '合理但非最佳', risky: '冒险', wrong: '错误', timeout: '超时',
};

function buildRecord(attempt: QuestionAttempt, picked: QuestionOption | null, result: { rating: string; resultText: string; reason: string }, submissionKind: 'choice' | 'timeout', at: number): WrongAnswer {
  const q = attempt.question;
  return {
    id: `${q.id}:v${q.version}:${attempt.attemptId}:${picked?.id ?? 'timeout'}`,
    halfInningId: `Q-${q.id}`,
    decisionId: attempt.decisionId,
    scenario: `question:${q.id}`,
    rating: result.rating,
    at,
    snapshot: buildSnapshot(attempt, attempt.state, submissionKind),
    practice: [],
    firstPickId: picked?.id ?? null,
    firstPickText: picked?.text ?? '超时未作答',
    firstRating: result.rating,
    firstReason: result.reason,
    firstResultText: result.resultText,
    submissionKind,
  };
}

/** 独立单题运行器：每题从题库初始状态重新加载，不继承上一题 */
export default function QuestionScreen({ q, onNext, onExit }: Props) {
  const attemptRef = useRef<QuestionAttempt | null>(null);
  const sessionRef = useRef<AnswerSession | null>(null);
  if (!attemptRef.current) {
    // attemptId 是身份标识；耗时由会话的单调时钟计算，与 Date.now 无关
    const attemptId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    attemptRef.current = createQuestionAttempt(q, attemptId);
    sessionRef.current = createAnswerSession({ attemptId });
  }
  const attempt = attemptRef.current;
  const session = sessionRef.current!;

  const [started, setStarted] = useState(false);
  const [locked, setLocked] = useState(false);
  const [picked, setPicked] = useState<QuestionOption | null>(null);
  const [result, setResult] = useState<{ rating: string; resultText: string; reason: string; route?: { from: string; to: string; kind: string }[] } | null>(null);
  const [submissionKind, setSubmissionKind] = useState<'choice' | 'timeout'>('choice');
  const [saveState, setSaveState] = useState<'none' | 'pending' | 'saved' | 'failed'>('none');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(ANSWER_LIMIT_MS);
  const recordRef = useRef<WrongAnswer | null>(null);
  const pendingRef = useRef<PendingAttempt | null>(null);

  const trySave = () => {
    if (!pendingRef.current) return;
    setSaveState('pending');
    const r = saveAttempt(pendingRef.current);
    if (r.ok) { setSaveState('saved'); setSaveError(null); setNotice(null); }
    else { setSaveState('failed'); setSaveError(describeSaveFailure(r)); }
  };

  /** 统一提交入口：先冻结提交信息，再执行引擎与保存 */
  const handleSubmit = (pickedId: string | null) => {
    const frozen = session.submit(pickedId);
    if (!frozen) return; // 已锁定：不重复执行引擎
    setLocked(true);
    const opt = frozen.picked ? q.options.find((o) => o.id === frozen.picked) ?? null : null;
    // 统一执行入口：玩家动作 + 必要的队友动作；页面不再自行 advance
    const exec = executeQuestionAnswer(attempt.state, attempt.decisionId, frozen.picked);
    const kind = frozen.submissionKind;
    const r = {
      rating: kind === 'timeout' ? 'timeout' : (exec.playerRating ?? opt!.rating),
      resultText: exec.resultText || (kind === 'timeout' ? '超时未作答' : ''),
      reason: opt?.explanation ?? exec.playerReason ?? '五秒内未做选择。',
      route: exec.route,
    };
    setSubmissionKind(kind);
    setResult(r);
    setPicked(opt);
    const isBest = kind === 'choice' && r.rating === 'recommended';
    const needWrong = !isBest;
    recordRef.current = needWrong ? buildRecord(attempt, opt, r, kind, frozen.at) : null;
    // 固定待保存对象：只生成一次，重试复用，不再取时间
    pendingRef.current = {
      attemptId: frozen.attemptId,
      mode: 'formal',
      questionId: q.id,
      questionVersion: q.version,
      engineVersion: ENGINE_VERSION,
      position: q.position,
      tag: q.tag,
      contrastGroup: (q as { contrastGroup?: string }).contrastGroup,
      optionOrder: q.options.map((o) => o.id),
      picked: frozen.picked,
      submissionKind: kind,
      rating: r.rating,
      resultText: r.resultText,
      elapsedMs: frozen.elapsedMs,
      usedHint: false,
      at: frozen.at,
      snapshot: buildSnapshot(attempt, attempt.state, kind),
      needWrong,
      wrongRecord: recordRef.current,
    };
    trySave();
  };

  useEffect(() => {
    if (!started || locked) return;
    setRemaining(session.remainingMs());
    const timer = setInterval(() => {
      setRemaining(session.remainingMs());
      if (session.isExpired()) { clearInterval(timer); handleSubmit(null); }
    }, 100);
    return () => clearInterval(timer);
  }, [started, locked]);

  // 所有离开路径统一检查未保存状态（下一题 / 返回）
  const guardUnsaved = (fn: () => void) => () => {
    if (saveState === 'failed' || saveState === 'pending') {
      if (!window.confirm('本次作答尚未完整保存，离开将丢失未保存内容。确定离开吗？')) return;
    }
    fn();
  };

  const recommendedText = q.options.find((o) => o.rating === 'recommended')?.text ?? '—';

  return (
    <div className="screen">
      <h1>{q.title}</h1>
      <div className="muted">{POSITION_NAMES[q.position]} · {q.outs}出局 · {q.tag} · 题目 {q.id} v{q.version}</div>

      {notice && <div className="card explain-card" style={{ borderColor: '#f59e0b' }}>{notice}<button className="btn btn-ghost btn-sm" onClick={() => setNotice(null)}>知道了</button></div>}

      <div className="card detail-card">
        <h3>局面</h3>
        <ul className="rules-list">
          {q.reads.map((r, i) => <li key={i}>{r}</li>)}
        </ul>
        {!started && <button className="btn btn-primary" onClick={() => { session.start(); setStarted(true); }}>看懂局面了，开始选择</button>}
        {started && !locked && <div className="muted">剩余 {Math.ceil(remaining / 1000)} 秒</div>}
      </div>

      {started && (
        <div className="card detail-card">
          <h3>你（{POSITION_NAMES[q.position]}）会选择</h3>
          <div className="practice-options">
            {q.options.map((o) => (
              <button key={o.id} className="btn btn-ghost" disabled={locked} onClick={() => handleSubmit(o.id)}>
                {o.text}
                <span className="muted"> · 动作：{actionLabel(o)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {result && (
        <div className="card explain-card">
          <div className={`tag tag-${result.rating === 'recommended' ? 'recommended' : result.rating === 'wrong' ? 'wrong' : result.rating === 'risky' ? 'risky' : result.rating === 'timeout' ? 'timeout' : 'reasonable'}`}>
            {RATING_LABEL[result.rating] ?? result.rating}
          </div>
          <div className="muted">决策理由：{result.reason || '—'}</div>
          <div className="muted">执行结果：{result.resultText || '—'}</div>
          {result.route && result.route.length > 0 && (
            <div className="muted">实际路线：{result.route.map((x) => `${x.from}→${x.to}`).join(' → ')}</div>
          )}
          {picked && picked.rating !== 'recommended' && <div className="muted">最佳选择：{recommendedText}</div>}

          {saveState === 'saved' && (
            <div className="muted">
              {result.rating === 'recommended' && submissionKind === 'choice'
                ? '最佳选择，不收录错题；完整作答已保存。'
                : '已收录到错题集；完整作答已保存。'}
            </div>
          )}
          {saveState === 'pending' && <div className="muted">正在保存…</div>}
          {saveState === 'none' && <div className="muted">本次作答尚未提交保存。</div>}
          {saveState === 'failed' && (
            <div className="card explain-card" style={{ borderColor: '#f59e0b' }}>
              {saveError}。本次结果已保留，可用原记录重试保存。
              <button className="btn btn-primary btn-sm" onClick={trySave}>重试保存</button>
            </div>
          )}

          <div className="detail-actions">
            <button className="btn btn-primary" onClick={guardUnsaved(onNext)}>下一题</button>
            <button className="btn btn-ghost" onClick={guardUnsaved(onExit)}>返回</button>
          </div>
          <div className="muted">提交方式：{submissionKind === 'timeout' ? '超时' : '选择'}</div>
        </div>
      )}
    </div>
  );
}

function actionLabel(o: QuestionOption): string {
  const a = o.action;
  switch (a.type) {
    case 'throw': return `传球 → ${a.to}`;
    case 'check-throw': return `观察后传 → ${a.to}`;
    case 'observe-third': return '观察三垒';
    case 'tag-home': return '本垒触杀';
    case 'step': return `踩垒 ${a.base}`;
    case 'tag': return '触杀';
    case 'hold': return '控球';
    case 'cover': return `守 ${a.base}`;
    case 'relay': return `接力 → ${a.target}`;
    case 'backup': return `补位 ${a.where}`;
    case 'chase': return '追球';
    case 'call-mine': return '喊「我来」';
    case 'call-yours': return '喊「你的」';
    case 'call-throw': return `喊传球 → ${a.target}`;
    case 'stay': return '保持位置';
    default: return '—';
  }
}








import { useEffect, useMemo, useRef, useState } from 'react';
import { POSITION_NAMES } from '../constants';
import { buildReplayPending, describeSaveFailure, saveAttempt } from '../game/attemptSave';
import { executeQuestionAnswer } from '../game/questionExecution';
import { createAnswerSession, ANSWER_LIMIT_MS, type AnswerSession, type FrozenSubmission } from '../game/answerSession';
import {
  ENGINE_VERSION,
  WRONG_CAP,
  clearWrongAnswers,
  readWrongAnswers,
  removeWrongAnswer,
  validateSnapshot,
  type PracticeRecord,
  type WrongAnswer,
} from '../game/storage';
import type { GameState } from '../game/types';
import type { PositionId } from '../types';

interface Props {
  onBack: () => void;
  halfInningId?: string;
}

const RATING_LABEL: Record<string, string> = {
  wrong: '错误', risky: '冒险', timeout: '超时', recommended: '推荐', reasonable: '合理',
};
const KIND_LABEL: Record<string, string> = {
  'ball-handling': '持球处理', 'off-ball': '无球跑位', communication: '喊声沟通',
};

function incompatibleReason(snapshot: WrongAnswer['snapshot']): string | null {
  const v = validateSnapshot(snapshot);
  return v.ok ? null : v.reason;
}

function replay(snapshot: NonNullable<WrongAnswer['snapshot']>, optionId: string | null): { rating: string; resultText: string; reason: string; phase: string } {
  const st = JSON.parse(JSON.stringify(snapshot.gameState)) as GameState;
  const id = st.decisionId;
  if (!id || !st.decision) throw new Error('快照缺少决策定义（不兼容记录）');
  if (optionId !== null && !st.decision.options.some((o) => o.id === optionId)) {
    throw new Error('该选项不在原始决策中（不兼容记录）');
  }
  // 与正式作答共用同一执行入口（含队友随后的动作）
  const exec = executeQuestionAnswer(st, id, optionId);
  const pickedOpt = optionId === null ? null : snapshot.options.find((o) => o.id === optionId);
  const reason = optionId === null ? exec.playerReason : (pickedOpt?.explanation ?? exec.playerReason);
  return { rating: exec.playerRating, resultText: exec.resultText, reason, phase: exec.finalState.phase };
}

export default function WrongAnswersScreen({ onBack, halfInningId }: Props) {
  const [snapshot, setSnapshot] = useState(() => readWrongAnswers());
  const [scopeAll, setScopeAll] = useState(!halfInningId);
  const [posFilter, setPosFilter] = useState('all');
  const [catFilter, setCatFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = useMemo(() => snapshot.items.find((w) => w.id === detailId) ?? null, [snapshot, detailId]);
  const [practice, setPractice] = useState<{
    rec: WrongAnswer;
    attemptId: string;
    result: { rating: string; resultText: string; reason: string } | null;
    practiceRec: PracticeRecord | null;
    saveState: 'pending' | 'saved' | 'failed';
    saveError: string | null;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const status = snapshot.status;

  const reload = () => setSnapshot(readWrongAnswers());

  const filtered = useMemo(() => {
    return snapshot.items
      .filter((w) => (scopeAll || w.halfInningId === halfInningId))
      .filter((w) => posFilter === 'all' || w.snapshot?.playerPosition === posFilter)
      .filter((w) => catFilter === 'all' || (catFilter === 'timeout' ? (w.submissionKind === 'timeout' || w.rating === 'timeout') : w.rating === catFilter))
      .filter((w) => kindFilter === 'all' || w.snapshot?.kind === kindFilter)
      .sort((a, b) => b.at - a.at);
  }, [snapshot, scopeAll, halfInningId, posFilter, catFilter, kindFilter]);

  const posName = (p?: string) => (p ? POSITION_NAMES[p as PositionId] ?? p : '—');

  const deleteOne = (rec: WrongAnswer) => {
    if (!window.confirm('确认删除这条错题？半局历史与问题报告不受影响。')) return;
    const r = removeWrongAnswer(rec.id);
    if (!r.ok) { setNotice('删除失败：存储不可用或写入失败。'); return; }
    reload();
    setDetailId(null);
    setPractice(null);
  };

  const clearAll = () => {
    if (!window.confirm(`确认清空全部错题？（仅错题，共 ${snapshot.items.length} 条；半局历史与问题报告保留）`)) return;
    if (!clearWrongAnswers()) { setNotice('清空失败：存储不可用。'); return; }
    reload();
    setDetailId(null);
    setPractice(null);
    setNotice('已清空错题，半局历史与问题报告未删除。');
  };

  /** 只负责写已有结果，走统一保存服务；不重新调用引擎、不重新抽随机数 */
  const attemptSavePractice = (rec: WrongAnswer, practiceRec: PracticeRecord) => {
    const pending = buildReplayPending(rec, practiceRec, ENGINE_VERSION);
    const r = saveAttempt(pending);
    if (r.ok) { setSnapshot(readWrongAnswers()); setPractice((p) => (p ? { ...p, saveState: 'saved', saveError: null } : p)); }
    else setPractice((p) => (p ? { ...p, saveState: 'failed', saveError: describeSaveFailure(r) } : p));
  };

  const doPractice = (rec: WrongAnswer, frozen: FrozenSubmission) => {
    const why = incompatibleReason(rec.snapshot);
    if (why) { setNotice(`无法重练：${why}`); return; }
    const cur = snapshot.items.find((w) => w.id === rec.id);
    if (cur && cur.practice.some((p) => p.attemptId === frozen.attemptId)) return; // 幂等：同一次尝试只保存一次
    try {
      const result = replay(rec.snapshot!, frozen.picked);
      // 提交信息已冻结：at / elapsedMs / submissionKind 全部来自会话，不重新取时间
      const practiceRec: PracticeRecord = { attemptId: frozen.attemptId, at: frozen.at, picked: frozen.picked, rating: result.rating, reason: result.reason, resultText: result.resultText, engineVersion: ENGINE_VERSION, submissionKind: frozen.submissionKind, elapsedMs: frozen.elapsedMs };
      // 先展示结果，再尝试保存：保存失败也不能丢失本次结果
      setPractice({ rec, attemptId: frozen.attemptId, result, practiceRec, saveState: 'pending', saveError: null });
      attemptSavePractice(rec, practiceRec);
    } catch (e) {
      setNotice(`重练失败：${(e as Error).message}`);
    }
  };

  // ===== 独立重练视图：不显示列表和原答案 =====
  if (practice) {
    return (
      <PracticeView
        key={practice.attemptId}
        rec={practice.rec}
        attemptId={practice.attemptId}
        result={practice.result}
        saveState={practice.saveState}
        saveError={practice.saveError}
        onSubmit={(frozen) => doPractice(practice.rec, frozen)}
        onRetry={() => practice.practiceRec && attemptSavePractice(practice.rec, practice.practiceRec)}
        onExit={() => setPractice(null)}
        onBack={onBack}
      />
    );
  }

  return (
    <div className="screen">
      <h1>错题集</h1>
      <p className="muted">收录所有非最佳选择：合理但非最佳 / 冒险 / 错误 / 超时；最佳选择不收录。数据仅保存在本机浏览器。</p>

      {status === 'corrupt' && <div className="card explain-card">部分错题记录损坏，已跳过无法解析的条目。</div>}
      {status === 'unavailable' && <div className="card explain-card">存储不可用，无法读取错题。</div>}
      {notice && <div className="card explain-card">{notice}<button className="btn btn-ghost btn-sm" onClick={() => setNotice(null)}>知道了</button></div>}
      {status === 'empty' && <div className="card explain-card">还没有错题。完成一次半局后，错误/冒险/超时的决策会自动收录。</div>}

      <div className="card">
        <div className="filters">
          {halfInningId && (
            <label>范围
              <select value={scopeAll ? 'all' : 'this'} onChange={(e) => setScopeAll(e.target.value === 'all')}>
                <option value="this">本局</option>
                <option value="all">全部</option>
              </select>
            </label>
          )}
          <label>位置
            <select value={posFilter} onChange={(e) => setPosFilter(e.target.value)}>
              <option value="all">全部</option>
              {Object.entries(POSITION_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label>类别
            <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
              <option value="all">全部</option>
              <option value="wrong">错误</option>
              <option value="risky">冒险</option>
              <option value="timeout">超时</option>
            </select>
          </label>
          <label>任务
            <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
              <option value="all">全部</option>
              {Object.entries(KIND_LABEL).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        </div>
        <div className="muted">共 {filtered.length} 条（容量上限 {WRONG_CAP}）</div>
      </div>

      <div className="wrong-list">
        {filtered.map((rec) => (
          <button key={rec.id} className="card wrong-item" onClick={() => setDetailId(rec.id)}>
            <div className="wrong-head">
              <b>{posName(rec.snapshot?.playerPosition)}</b>
              <span className={`tag tag-${rec.rating}`}>{RATING_LABEL[rec.rating] ?? rec.rating}</span>
              <span className="muted">{KIND_LABEL[rec.snapshot?.kind ?? ''] ?? rec.snapshot?.kind ?? '—'}</span>
              <span className="muted">{new Date(rec.at).toLocaleString()}</span>
              {rec.legacy && <span className="tag tag-timeout">旧版记录</span>}
            </div>
            <div className="wrong-prompt">{rec.snapshot?.prompt ?? '（旧版记录，缺少题干）'}</div>
            <div className="muted">你选择：{rec.firstPickText ?? '旧记录未保存'}</div>
          </button>
        ))}
      </div>

      {detail && (
        <div className="card detail-card">
          <h3>错题详情</h3>
          {detail.snapshot ? (
            <>
              <div className="muted">{posName(detail.snapshot.playerPosition)} · {detail.snapshot.outs}出局 · 球数 {detail.snapshot.balls}-{detail.snapshot.strikes}</div>
              <p className="wrong-prompt">{detail.snapshot.prompt}</p>
              <h4>当时选项</h4>
              <ul className="rules-list">
                {detail.snapshot.options.map((o) => (
                  <li key={o.id} className={o.id === detail.firstPickId ? 'opt-chosen' : ''}>
                    <span>{o.text}</span> <span className={`tag tag-${o.rating}`}>{RATING_LABEL[o.rating] ?? o.rating}</span>
                    {o.id === detail.firstPickId && <b>（你的选择）</b>}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="muted">旧版记录，缺少完整局面，仅可查看已有信息。</div>
          )}
          <div className="muted">首次选择：{detail.firstPickText ?? '旧记录未保存'}</div>
          <div className="muted">首次评级：{RATING_LABEL[detail.firstRating] ?? detail.firstRating}</div>
          <div className="muted">提交方式：{detail.submissionKind === 'timeout' ? '超时' : '选择'}</div>
          <div className="muted">决策理由：{detail.firstReason || '旧记录未保存'}</div>
          <div className="muted">执行结果：{detail.firstResultText || '旧记录未保存'}</div>
          <div className="detail-actions">
            {incompatibleReason(detail.snapshot) === null
              ? <button className="btn btn-primary" onClick={() => setPractice({ rec: detail, attemptId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, result: null, practiceRec: null, saveState: 'pending', saveError: null })}>重新练习</button>
              : <button className="btn btn-ghost" disabled>无法重练：{incompatibleReason(detail.snapshot)}</button>}
            <button className="btn btn-ghost" onClick={() => deleteOne(detail)}>删除此条</button>
          </div>
          {detail.practice.length > 0 && (
            <div className="muted">已重练 {detail.practice.length} 次，最近：{RATING_LABEL[detail.practice[detail.practice.length - 1].rating] ?? ''}</div>
          )}
        </div>
      )}

      <div className="round-foot">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>返回</button>
        <button className="btn btn-ghost btn-sm" onClick={reload}>刷新</button>
        <button className="btn btn-ghost btn-sm" onClick={clearAll}>清空错题</button>
      </div>
    </div>
  );
}

/** 独立重练视图：与正式作答共用同一作答会话控制器 */
function PracticeView({ rec, attemptId, result, saveState, saveError, onSubmit, onRetry, onExit, onBack }: {
  rec: WrongAnswer;
  attemptId: string;
  result: { rating: string; resultText: string; reason: string } | null;
  saveState: 'pending' | 'saved' | 'failed';
  saveError: string | null;
  onSubmit: (frozen: FrozenSubmission) => void;
  onRetry: () => void;
  onExit: () => void;
  onBack: () => void;
}) {
  const [started, setStarted] = useState(false);
  const [locked, setLocked] = useState(false);
  const [remaining, setRemaining] = useState(ANSWER_LIMIT_MS);
  const sessionRef = useRef<AnswerSession | null>(null);
  if (!sessionRef.current) sessionRef.current = createAnswerSession({ attemptId });
  const session = sessionRef.current;

  const submit = (pickedId: string | null) => {
    const frozen = session.submit(pickedId);
    if (!frozen) return; // 已锁定：不重复执行
    setLocked(true);
    onSubmit(frozen);
  };

  useEffect(() => {
    if (!started || locked) return;
    setRemaining(session.remainingMs());
    const timer = setInterval(() => {
      setRemaining(session.remainingMs());
      if (session.isExpired()) { clearInterval(timer); submit(null); }
    }, 100);
    return () => clearInterval(timer);
  }, [started, locked]);

  // 所有退出路径统一检查未保存状态
  const guard = (fn: () => void) => () => {
    if (result !== null && (saveState === 'failed' || saveState === 'pending')) {
      if (!window.confirm('本次练习结果还没有保存成功，确定放弃并离开吗？')) return;
    }
    fn();
  };

  return (
    <div className="screen">
      <h1>重新练习</h1>
      <div className="muted">这是历史错题的独立重练，不计入正式统计，也不会覆盖首次作答。</div>
      {!started ? (
        <div className="card detail-card">
          <p className="wrong-prompt">{rec.snapshot?.prompt}</p>
          <div className="muted">
            {POSITION_NAMES[rec.snapshot?.playerPosition as PositionId] ?? '—'} · {rec.snapshot?.outs}出局 · 球数 {rec.snapshot?.balls}-{rec.snapshot?.strikes}
          </div>
          <button className="btn btn-primary" onClick={() => { session.start(); setStarted(true); }}>看懂局面了，开始选择</button>
          <button className="btn btn-ghost" onClick={guard(onExit)}>返回详情</button>
        </div>
      ) : (
        <div className="card detail-card">
          <div className="muted">剩余 {Math.ceil(remaining / 1000)} 秒</div>
          <div className="practice-options">
            {rec.snapshot?.options.map((o) => (
              <button key={o.id} className="btn btn-ghost" disabled={locked} onClick={() => submit(o.id)}>{o.text}</button>
            ))}
          </div>
          {result && (
            <div className="card explain-card">
              <div>本次评级：{RATING_LABEL[result.rating] ?? result.rating}</div>
              <div className="muted">实际结果：{result.resultText || '—'}</div>
              <div className="muted">依据：{result.reason || '—'}</div>
              {saveState === 'saved' && <div className="muted">练习记录已保存。</div>}
              {saveState === 'failed' && (
                <div className="card explain-card" style={{ borderColor: '#f59e0b' }}>
                  练习记录保存失败：{saveError}。本次结果已保留，可重试保存。
                  <button className="btn btn-primary btn-sm" onClick={onRetry}>重试保存</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div className="round-foot">
        <button className="btn btn-ghost btn-sm" onClick={guard(onExit)}>返回详情</button>
        <button className="btn btn-ghost btn-sm" onClick={guard(onBack)}>退出错题集</button>
      </div>
    </div>
  );
}








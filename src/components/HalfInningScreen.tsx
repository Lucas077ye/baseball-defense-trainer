import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { BASE_NAMES, POSITION_NAMES } from '../constants';
import type { BaseId, DiagramArrow, DiagramState, FieldNode, FieldRunner, PositionId } from '../types';
import { describeHit } from '../game/pitch';
import { DECISION_MS } from '../logic/timer';
import { advance, chooseOption, initGame, referenceCall, submitCatcherCall, throwPitch, timeoutDecision } from '../game/engine';
import {
  ENGINE_VERSION,
  SNAPSHOT_VERSION,
  WRONG_CAP,
  isWrongRating,
  loadDecisions,
  loadHistory,
  loadWrongAnswers,
  saveDecisions,
  saveHistory,
  saveWrongAnswers,
  type DecisionSnapshot,
  type StoredDecision,
} from '../game/storage';
import type { Decision, GameState } from '../game/types';
import BaseballField from './BaseballField';
import SettlementScreen from './SettlementScreen';
import WrongAnswersScreen from './WrongAnswersScreen';

interface Props {
  halfInningId: string;
  position: PositionId;
  seed: number;
  onExit: () => void;
  onRestart: () => void;
}

type Action =
  | { type: 'pitch' }
  | { type: 'catcher-call'; call: string }
  | { type: 'choose'; id: string; decisionId: string }
  | { type: 'timeout'; decisionId: string }
  | { type: 'advance' };

function reducer(state: GameState, action: Action): GameState {
  switch (action.type) {
    case 'pitch':
      return throwPitch(state);
    case 'catcher-call':
      return submitCatcherCall(state, action.call);
    case 'choose':
      return chooseOption(state, action.decisionId, action.id);
    case 'timeout':
      return timeoutDecision(state, action.decisionId);
    case 'advance':
      return advance(state);
    default:
      return state;
  }
}

function occupiedBases(state: GameState): BaseId[] {
  return state.runners.filter((r) => !r.out && !r.scored && r.base).map((r) => r.base as BaseId);
}

function toFieldRunners(state: GameState): FieldRunner[] {
  return state.runners
    .filter((r) => !r.out && !r.scored)
    .map((r) => ({ base: r.base ?? undefined, from: r.from ?? undefined, to: r.to ?? undefined, progress: r.progress }));
}

function ballNode(state: GameState): FieldNode | null {
  if (state.ball.kind === 'pitcher') return 'P';
  if (state.ball.kind === 'held') return state.ball.by;
  if (state.ball.kind === 'loose') return state.ball.near;
  return null;
}

function routeArrows(state: GameState): DiagramArrow[] {
  return (state.feedback?.route ?? []).map((seg) => ({
    from: seg.from,
    to: seg.to,
    kind: seg.kind,
  }));
}

function toDiagram(state: GameState): DiagramState {
  return {
    runners: toFieldRunners(state),
    ballAt: ballNode(state),
    arrows: state.phase === 'feedback' ? routeArrows(state) : [],
    highlight: state.playerPosition,
    positions: Object.fromEntries(Object.entries(state.fielders).map(([id, f]) => [id, f.pos])),
  };
}

function DecisionPanel({
  decision,
  onChoose,
  onTimeout,
}: {
  decision: Decision;
  onChoose: (id: string) => void;
  onTimeout: () => void;
}) {
  const [remaining, setRemaining] = useState(DECISION_MS);
  const [paused, setPaused] = useState(false);
  const lockedRef = useRef(false);
  const deadlineRef = useRef(0);
  const pausedRemainingRef = useRef(DECISION_MS);
  const pauseStartRef = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const resumeRef = useRef<HTMLButtonElement>(null);
  const onTimeoutRef = useRef(onTimeout);
  onTimeoutRef.current = onTimeout;

  useEffect(() => {
    const now = performance.now();
    deadlineRef.current = now + DECISION_MS;
    lockedRef.current = false;
    pausedRemainingRef.current = DECISION_MS;
    setRemaining(DECISION_MS);
    setPaused(false);
  }, [decision]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (lockedRef.current || paused) return;
      const rem = deadlineRef.current - performance.now();
      setRemaining(Math.max(0, rem));
      if (rem <= 0) {
        lockedRef.current = true;
        onTimeoutRef.current();
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [decision, paused]);

  useEffect(() => {
    const onVis = () => {
      if (document.hidden && !lockedRef.current && !paused) {
        pauseStartRef.current = performance.now();
        pausedRemainingRef.current = Math.max(0, deadlineRef.current - performance.now());
        setPaused(true);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [decision, paused]);

  useEffect(() => {
    const el = contentRef.current;
    if (el) {
      if (paused) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    }
    if (paused) resumeRef.current?.focus();
  }, [paused]);

  const handleResume = () => {
    if (lockedRef.current) return;
    const now = performance.now();
    if (pausedRemainingRef.current <= 0) {
      lockedRef.current = true;
      onTimeoutRef.current();
      return;
    }
    deadlineRef.current = now + pausedRemainingRef.current;
    setRemaining(pausedRemainingRef.current);
    setPaused(false);
  };

  const handleChoose = (id: string) => {
    if (lockedRef.current || paused) return;
    if (performance.now() >= deadlineRef.current) {
      lockedRef.current = true;
      onTimeoutRef.current();
      return;
    }
    lockedRef.current = true;
    onChoose(id);
  };

  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const pct = Math.max(0, Math.min(100, (remaining / DECISION_MS) * 100));
  const urgent = remaining <= 2000;

  return (
    <div className="phase">
      <div ref={contentRef} className="decision-content">
        <div className="timer-row">
          <div className={`timer ${urgent ? 'timer-urgent' : ''}`}>
            <span className="timer-num">{seconds}</span>
            <span className="timer-unit">秒</span>
          </div>
          <div className="timer-bar">
            <div className="timer-bar-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className="batted-box">
          <span className="batted-tag">
            {decision.kind === 'ball-handling' ? '持球处理' : decision.kind === 'off-ball' ? '无球跑位' : '喊声沟通'}
          </span>
          <p className="batted-text">{decision.prompt}</p>
        </div>
        <div className="options">
          {decision.options.map((o) => (
            <button key={o.id} className="option-btn" disabled={paused} onClick={() => handleChoose(o.id)}>
              {o.text}
            </button>
          ))}
        </div>
      </div>
      {paused && (
        <div className="pause-overlay" role="dialog" aria-modal="true" aria-label="题目已暂停">
          <div className="pause-card">
            <p>页面切到后台，已暂停并遮住。</p>
            <button ref={resumeRef} className="btn btn-primary" onClick={handleResume}>
              继续作答
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function HalfInningScreen({ halfInningId, position, seed, onExit, onRestart }: Props) {
  const [state, dispatch] = useReducer(reducer, undefined, () => initGame(halfInningId, position, seed));
  const [catcherInput, setCatcherInput] = useState('');
  const [catcherDone, setCatcherDone] = useState(false);
  const pendingRef = useRef<{ playId: string; decisionId: string; rating: string; choice: string; pickId: string | null; snapshot: DecisionSnapshot } | null>(null);
  const savedRef = useRef(false);
  const [readyDecision, setReadyDecision] = useState<string | null>(null);
  const [showWrong, setShowWrong] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => { setCatcherDone(false); setCatcherInput(''); }, [state.battersFaced]);

  const buildSnapshot = (st: typeof state): DecisionSnapshot => ({
    version: SNAPSHOT_VERSION,
    engineVersion: ENGINE_VERSION,
    halfInningId,
    playId: st.playId ?? '',
    decisionId: st.decisionId ?? '',
    scenario: `${st.decision?.kind ?? 'other'}:${st.playerPosition}:${(st.decision?.prompt ?? '').slice(0, 40)}`,
    playerPosition: st.playerPosition,
    outs: st.outs,
    balls: st.balls,
    strikes: st.strikes,
    runners: st.runners.map((r) => ({ id: r.id, base: r.base, from: r.from, to: r.to, progress: r.progress, out: r.out, scored: r.scored })),
    ball: { kind: st.ball.kind, by: st.ball.kind === 'held' ? st.ball.by : undefined, near: st.ball.kind === 'loose' ? st.ball.near : undefined },
    prompt: st.decision?.prompt ?? '',
    kind: st.decision?.kind ?? '',
    options: (st.decision?.options ?? []).map((o) => ({ id: o.id, text: o.text, rating: o.rating, action: o.action })),
    seed: st.seed,
    drawIndex: st.drawIndex,
    gameState: st,
  });

  const handleChoose = useCallback(
    (id: string) => {
      const opt = state.decision?.options.find((o) => o.id === id);
      if (opt) {
        pendingRef.current = {
          playId: state.playId ?? '',
          decisionId: state.decisionId ?? '',
          rating: opt.rating,
          choice: opt.text,
          pickId: id,
          snapshot: buildSnapshot(state),
        };
      }
      dispatch({ type: 'choose', id, decisionId: state.decisionId ?? '' });
    },
    [state],
  );

  const handleTimeout = useCallback(() => {
    pendingRef.current = {
      playId: state.playId ?? '',
      decisionId: state.decisionId ?? '',
      rating: 'timeout',
      choice: '超时未作答',
      pickId: null,
      snapshot: buildSnapshot(state),
    };
    dispatch({ type: 'timeout', decisionId: state.decisionId ?? '' });
  }, [state]);

  // 每次决策执行完成后立即保存（带实际 resultText，不提前存空）
  useEffect(() => {
    const fb = state.feedback;
    if (fb && fb.resultText && pendingRef.current) {
      const p = pendingRef.current;
      const rec: StoredDecision = {
        version: 3,
        halfInningId,
        playId: p.playId,
        decisionId: p.decisionId,
        rating: p.rating,
        choice: p.choice,
        resultText: fb.resultText,
        at: Date.now(),
        snapshot: p.snapshot,
      };
      const ok = saveDecisions([...loadDecisions(), rec]);
      if (!ok) setSaveError('决策保存失败：浏览器存储不可用或空间不足，本条记录未保存。');
      if (isWrongRating(p.rating)) {
        const list = loadWrongAnswers();
        const id = `${halfInningId}:${p.decisionId}`;
        if (!list.some((w) => w.id === id)) {
          const r = saveWrongAnswers([...list, {
            id, halfInningId, decisionId: p.decisionId, scenario: p.snapshot.scenario, rating: p.rating, at: rec.at,
            snapshot: p.snapshot, practice: [],
            firstPickId: p.pickId, firstPickText: p.choice, firstRating: p.rating,
            firstReason: fb.reason, firstResultText: fb.resultText,
            submissionKind: p.pickId ? 'choice' : 'timeout',
          }]);
          if (!r.ok) setSaveError('错题保存失败：浏览器存储不可用或空间不足。');
          else if (r.dropped > 0) setSaveError(`错题已满（上限 ${WRONG_CAP} 条），已丢弃最旧的 ${r.dropped} 条。`);
        }
      }
      pendingRef.current = null;
    }
  }, [state.feedback, halfInningId]);

  // 结算时保存半局摘要
  useEffect(() => {
    if (state.phase === 'settlement' && state.settlement && !savedRef.current) {
      savedRef.current = true;
      saveHistory([...loadHistory(), state.settlement]);
    }
  }, [state.phase, state.settlement]);

  if (state.phase === 'settlement' && state.settlement) {
    const s = state.settlement;
    if (showWrong) return <WrongAnswersScreen halfInningId={halfInningId} onBack={() => setShowWrong(false)} />;
    return <SettlementScreen settlement={s} onRestart={onRestart} onExit={onExit} onViewWrong={() => setShowWrong(true)} />;
  }

  const isCatcher = position === 'C';
  const bases = occupiedBases(state);
  const baseText = bases.length === 0 ? '无人上垒' : bases.map((b) => BASE_NAMES[b]).join('、') + '有人';

  return (
    <div className="screen half-inning-screen">
      {saveError && (
        <div className="card explain-card" style={{ borderColor: '#f59e0b' }}>
          {saveError}
          <button className="btn btn-ghost btn-sm" onClick={() => setSaveError(null)}>知道了</button>
        </div>
      )}
      <div className="basebar">
        <div className="basebar-left">
          <span className="badge">防守半局</span>
          <span className="position-name">{POSITION_NAMES[position]}</span>
        </div>
        <div className="basebar-right">
          <span className="outs-chip">出局 {state.outs}</span>
          <span className="progress-chip">{state.balls} 坏球 · {state.strikes} 好球</span>
          <span className="bases-chip">{baseText}</span>
          <span className="outs-chip">失分 {state.runs}</span>
          <span className="progress-chip">有效参与 {state.stats.participations ?? 0} 次</span>
        </div>
      </div>

      {(state.phase === 'decision' || state.phase === 'feedback') && state.hit && (
        <div className="card explain-card" aria-label="当前场上情况">
          <h3>刚刚发生了什么？</h3>
          <p>{describeHit(state.hit)}</p>
          <p><b>现在球在哪：</b>{state.pendingGround ? '地滚球还在滚动，接球人准备处理，队友准备补位。' : state.pendingFly ? '球还在空中，需要确定谁来接。' : state.ball.kind === 'held' ? `${POSITION_NAMES[state.ball.by]}已经拿到球。` : state.ball.kind === 'loose' ? '球落在地上，还没有人控制住，需要追球。' : '球已回到投手手中。'}</p>
          <p><b>跑者情况：</b>{state.runners.filter(r => !r.out && !r.scored).length === 0 ? '垒上没有跑者。' : state.runners.filter(r => !r.out && !r.scored).map(r => r.to ? `${r.from === 'home' ? '打者' : (r.from ? BASE_NAMES[r.from] : '') + '跑者'}正在跑向${BASE_NAMES[r.to]}` : `${r.base ? BASE_NAMES[r.base] : ''}有跑者停留`).join('；') + '。'}</p>
          <p><b>你的位置：</b>{POSITION_NAMES[position]}。{state.decision?.kind === 'communication' ? '这次需要判断怎么喊、谁来接球。' : state.decision?.kind === 'off-ball' ? '球不在你手里，这次判断跑位或提醒队友。' : state.decision ? (state.pendingGround ? '这次判断如何接好地滚球。' : '这次判断如何处理手中的球。') : ''}</p>
        </div>
      )}

      <BaseballField state={toDiagram(state)} showLegend compact={state.phase === 'decision'} />

      {state.phase === 'prepitch' && (
        <div className="phase">
          <div className="call-box">
            {isCatcher ? (
              !catcherDone ? (
                <>
                  <span className="call-tag">新打者上场：捕手喊口令（每名打者一次）</span>
                  <p className="hint">说清：几人出局、哪些垒有人、这次准备怎么防守。同一打者的后续投球不用重复填写。</p>
                  <textarea
                    className="call-input"
                    value={catcherInput}
                    onChange={(e) => setCatcherInput(e.target.value)}
                    placeholder="例：零出！垒上没人！地滚球传一！"
                    rows={2}
                  />
                  <button
                    className="btn btn-secondary"
                    disabled={!catcherInput.trim()}
                    onClick={() => {
                      dispatch({ type: 'catcher-call', call: catcherInput });
                      setCatcherDone(true);
                    }}
                  >
                    提交口令
                  </button>
                </>
              ) : (
                <div className="call-compare">
                  <div className="call-block">
                    <span className="call-tag">本打席已喊口令，无需重复</span>
                    <p className="call-text">{catcherInput}</p>
                  </div>
                  <div className="call-block">
                    <span className="call-tag">参考口令</span>
                    <p className="call-text ref">{referenceCall(state)}</p>
                  </div>
                </div>
              )
            ) : (
              <>
                <span className="call-tag">捕手口令</span>
                <p className="call-text ref">{referenceCall(state)}</p>
              </>
            )}
          </div>
          {(!isCatcher || catcherDone) && (
            <button className="btn btn-primary btn-big" onClick={() => dispatch({ type: 'pitch' })}>
              投球
            </button>
          )}
        </div>
      )}

      {state.phase === 'pitch-result' && (
        <div className="phase">
          <div className="batted-box">
            <span className="batted-tag">投球结果</span>
            <p className="batted-text">
              {state.pitch?.text ?? ''}，现在{state.balls} 坏球 · {state.strikes} 好球
            </p>
          </div>
          <button className="btn btn-primary btn-big" onClick={() => dispatch({ type: 'advance' })}>
            下一球
          </button>
        </div>
      )}

      {state.phase === 'decision' && state.decision && (
        readyDecision === state.decisionId ? (
          <DecisionPanel key={state.decisionId} decision={state.decision} onChoose={handleChoose} onTimeout={handleTimeout} />
        ) : (
          <div className="phase">
            <p className="hint">先看清上面的球和跑者情况。点击后显示选项，开始 5 秒计时。</p>
            <button className="btn btn-primary btn-big" onClick={() => setReadyDecision(state.decisionId)}>看懂局面了，开始选择</button>
          </div>
        )
      )}

      {state.phase === 'feedback' && state.feedback && (
        <div className="phase">
          <div className={`verdict verdict-${state.feedback.rating === 'wrong' ? 'wrong' : state.feedback.rating === 'risky' ? 'timeout' : 'correct'}`}>
            <span className="verdict-text">
              {state.feedback.actor === 'teammate' ? '队友后续处理（不评价你的选择）' : state.feedback.rating === 'recommended' ? '推荐' : state.feedback.rating === 'reasonable' ? '合理' : state.feedback.rating === 'risky' ? '高风险' : '错误'}
            </span>
          </div>
          <div className="answer-line"><span>{state.feedback.actor === 'teammate' ? '队友动作：' : '你的选择：'}</span><b>{state.feedback.choice}</b></div>
          <div className="card explain-card">
            <h3>执行结果</h3>
            <p>{state.feedback.resultText}</p>
          </div>
          {state.feedback.changes.length > 0 && (
            <div className="card explain-card">
              <h3>局面变化</h3>
              <ul className="rules-list">
                {state.feedback.changes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="card explain-card">
            <h3>原因</h3>
            <p>{state.feedback.reason}</p>
          </div>
          <button className="btn btn-primary btn-big" onClick={() => dispatch({ type: 'advance' })}>
            继续
          </button>
        </div>
      )}

      <div className="round-foot">
        <button className="btn btn-ghost btn-sm" onClick={onExit}>退出</button>
      </div>
    </div>
  );
}

import { ENGINE_VERSION, SNAPSHOT_VERSION, type DecisionSnapshot } from './storage';
import type { QuestionAttempt } from './questionAttempt';
import type { GameState } from './types';

/**
 * 页面与测试共用的快照构造函数：题目身份（id/version）直接从真实 QuestionDef 写入，
 * 不从当前题库反查，也不默认填 1。
 */
export function buildQuestionSnapshot(
  attempt: QuestionAttempt,
  st: GameState,
  kind: 'choice' | 'timeout',
): DecisionSnapshot {
  const q = attempt.question;
  return {
    version: SNAPSHOT_VERSION,
    engineVersion: ENGINE_VERSION,
    halfInningId: `Q-${q.id}`,
    playId: st.playId ?? '',
    decisionId: attempt.decisionId,
    scenario: `question:${q.id}`,
    playerPosition: q.position,
    outs: st.outs,
    balls: st.balls,
    strikes: st.strikes,
    runners: st.runners.map((r) => ({ id: r.id, base: r.base, from: r.from, to: r.to, progress: r.progress, out: r.out, scored: r.scored })),
    ball: { kind: st.ball.kind, by: st.ball.kind === 'held' ? st.ball.by : undefined, near: st.ball.kind === 'loose' ? st.ball.near : undefined },
    prompt: q.reads.join(' '),
    kind: q.kind,
    options: q.options.map((o) => ({ id: o.id, text: o.text, rating: o.rating, action: o.action, explanation: o.explanation })),
    seed: st.seed,
    drawIndex: st.drawIndex,
    questionId: q.id,
    questionVersion: q.version,
    submissionKind: kind,
    gameState: st,
  };
}

import { advance, chooseOption } from './engine';
import type { GameState, Rating } from './types';

export interface ExecutedRoute {
  from: string;
  to: string;
  kind: string;
}

export type StopReason =
  | 'plan-complete'
  | 'next-player-decision'
  | 'loose-ball'
  | 'play-ended'
  | 'timeout'
  | 'invalid-state';

export interface QuestionExecution {
  playerRating: string;
  playerReason: string;
  resultText: string;
  /** 本次执行真正发生的动作（按发生顺序，去重合并） */
  route: ExecutedRoute[];
  finalState: GameState;
  /** 当前题是否已结束（到达下一次判断也算结束） */
  questionEnded: boolean;
  liveBall: boolean;
  stopReason: StopReason;
}

const MAX_STEPS = 4; // 仅防死循环的安全上限，触发时返回 invalid-state

const TIMEOUT_STATE = (state: GameState): GameState => ({
  ...state,
  decision: null,
  decisionId: null,
  phase: 'feedback',
  feedback: {
    choice: '超时未作答',
    rating: 'timeout' as Rating,
    resultText: '超时未作答',
    changes: [],
    reason: '五秒内未做选择，本题按超时处理。',
    route: [],
    playContinues: false,
  },
  stats: { ...state.stats, timeout: state.stats.timeout + 1 },
});

function pushRoute(acc: ExecutedRoute[], segs?: ExecutedRoute[] | null): void {
  if (!segs) return;
  for (const s of segs) {
    const dup = acc.some((a) => a.from === s.from && a.to === s.to && a.kind === s.kind);
    if (!dup) acc.push(s);
  }
}

/**
 * 独立单题的统一执行入口：正式训练与错题重练都调用它。
 * 执行玩家动作后，按战术边界继续队友动作，直到明确的停止原因。
 */
export function executeQuestionAnswer(
  state: GameState,
  decisionId: string,
  picked: string | null,
): QuestionExecution {
  if (picked === null) {
    const timeoutState = TIMEOUT_STATE(state);
    return {
      playerRating: 'timeout',
      playerReason: timeoutState.feedback!.reason ?? '',
      resultText: '超时未作答',
      route: [],
      finalState: timeoutState,
      questionEnded: true,
      liveBall: false,
      stopReason: 'timeout',
    };
  }

  const playerState = chooseOption(state, decisionId, picked);
  if (playerState === state) {
    // 无效决策：不推进、不伪造结果
    return {
      playerRating: 'wrong',
      playerReason: '',
      resultText: '无效决策，未执行',
      route: [],
      finalState: state,
      questionEnded: true,
      liveBall: false,
      stopReason: 'invalid-state',
    };
  }

  const playerRating = playerState.feedback?.rating ?? 'reasonable';
  const playerReason = playerState.feedback?.reason ?? '';

  const actions: ExecutedRoute[] = [];
  pushRoute(actions, playerState.feedback?.route as ExecutedRoute[] | undefined);

  let final = playerState;
  let stop: StopReason | null = null;
  let lastSig = '';

  for (let step = 0; step < MAX_STEPS; step++) {
    if (final.phase === 'settlement') { stop = 'play-ended'; break; }
    if (final.phase === 'decision') { stop = 'next-player-decision'; break; }
    if (!final.feedback?.playContinues) { stop = 'play-ended'; break; }
    if (final.ball.kind === 'loose') { stop = 'loose-ball'; break; }
    if (final.ball.kind === 'held' && final.ball.by === final.playerPosition) { stop = 'plan-complete'; break; }

    const next = advance(final);
    const sig = `${next.playTime}|${next.ball.kind}|${next.phase}|${next.outs}|${next.ball.kind === 'held' ? next.ball.by : ''}`;
    if (sig === lastSig || (next === final)) { stop = 'invalid-state'; break; }
    lastSig = sig;
    pushRoute(actions, next.feedback?.route as ExecutedRoute[] | undefined);
    final = next;
  }
  // 用尽安全上限仍未到达任何战术边界：明确报异常，不伪装成完成
  if (stop === null) stop = 'invalid-state';

  const resultFeedback = final.feedback ?? playerState.feedback;
  return {
    playerRating,
    playerReason,
    resultText: resultFeedback?.resultText ?? playerState.feedback?.resultText ?? '',
    route: actions,
    finalState: final,
    questionEnded: true,
    liveBall: final.phase !== 'settlement' && final.phase !== 'prepitch' && !!resultFeedback?.playContinues,
    stopReason: stop,
  };
}

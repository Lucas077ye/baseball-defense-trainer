import { chooseOption, setupInPlay } from './engine';
import { questionToSetup, type QuestionDef } from './questions';
import { buildScenario } from './scenario';
import type { Decision, GameState, Rating } from './types';

/** 一次正式单题作答的完整上下文 */
export interface QuestionAttempt {
  attemptId: string;
  question: QuestionDef;
  decisionId: string;
  /** 作答前的完整状态：decision 已安装为「题目自己的选项」，是唯一可执行来源 */
  state: GameState;
}

function installDecision(base: GameState, question: QuestionDef, decisionId: string): GameState {
  const decision: Decision = {
    kind: question.kind,
    prompt: question.reads.join(' '),
    options: question.options.map((o) => ({ id: o.id, text: o.text, rating: o.rating, action: o.action })),
  };
  return { ...base, decision, decisionId, phase: 'decision', decisionSeq: base.decisionSeq + 1 };
}

/**
 * 统一初始化入口：正式训练、错题快照、重练都从这里拿到同一个可执行状态。
 * 题目选项会被安装到 state.decision，之后只能用 chooseOption / timeoutDecision 执行。
 */
export function createQuestionAttempt(question: QuestionDef, attemptId: string): QuestionAttempt {
  const base = question.scenario ? buildScenario(question.scenario) : setupInPlay(questionToSetup(question) as never);
  const decisionId = `${question.id}-v${question.version}-${attemptId}`;
  const state = installDecision(base, question, decisionId);
  return { attemptId, question, decisionId, state };
}

/** 统一提交入口：校验 decisionId 后由引擎执行，返回执行后的状态 */
export function submitQuestionAnswer(attempt: QuestionAttempt, optionId: string): GameState {
  return chooseOption(attempt.state, attempt.decisionId, optionId);
}

/** 统一超时入口：单题超时不应执行任何动作，只记录超时 */
export function submitQuestionTimeout(attempt: QuestionAttempt): GameState {
  const st = attempt.state;
  return {
    ...st,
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
    stats: { ...st.stats, timeout: st.stats.timeout + 1 },
  };
}

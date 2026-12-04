import { ballStateAt, ballTouchdownTime } from '../simulation/ball';
import { endScenario, type ScenarioSession } from './scenario';

/** 2 m 围栏是训练预设；仅提示候选，由用户确认，不自动裁判。 */
export const TRAINING_FENCE_HEIGHT = 2;
export function isHomeRunCandidate(session: ScenarioSession): boolean {
  const { state } = session;
  if (session.mode !== 'hit' || session.status !== 'paused' || !state.paused || state.pauseReason !== 'boundary' || !state.ball || state.ball.throwPlan || state.ballOwner || state.pendingCatch || state.recovery || state.throw) return false;
  if (!state.runners.some(runner => runner.id === 'batter')) return false;
  // 已落地后的弹跳越界不是全垒打；只有首段飞行直接越墙才算候选。
  if (state.time > ballTouchdownTime(state.ball) + 1e-9) return false;
  const ball = ballStateAt(state.ball, state.time);
  const { x, y } = ball.position;
  return ball.phase === 'air' && ball.height >= TRAINING_FENCE_HEIGHT && Math.abs(Math.hypot(x, y) - state.field.outfieldRadius) < 0.01 && y >= Math.abs(x) - 0.001;
}

export function confirmHomeRun(session: ScenarioSession): ScenarioSession {
  if (!isHomeRunCandidate(session)) throw new RangeError('当前不是界内越过围栏的高飞球');
  const runnerIds = session.state.runners.map(runner => runner.id);
  const action = { id: session.currentBranch + '#a' + (session.actions.length + 1), time: session.state.time, kind: 'homeRun', payload: { runnerIds, runs: runnerIds.length, fenceHeight: TRAINING_FENCE_HEIGHT } };
  const ended = endScenario(session);
  const state = { ...ended.state, runners: [] };
  const actions = [...ended.actions, action];
  return { ...ended, state, actions, branches: { ...ended.branches, [ended.currentBranch]: { ...ended.branches[ended.currentBranch], name: '全垒打 · ' + runnerIds.length + ' 分', state, actions } } };
}

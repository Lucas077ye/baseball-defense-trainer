// 局面结束状态：区分“自然行动完成”和“用户提前结束”，供固定结束入口与测试共用。
//
// 只读纯函数：不推进时钟、不改变状态、不自动截断。
// - 打者出局只是一名跑者出局，不等于整个攻防结束；
// - 球仍在飞行/弹跳/滚动，或跑者仍在推进时，不得显示为“完成”；
// - 三出局只提示半局结束，不引导下一打者。
import { runnerProgressAt } from '../simulation/advance';
import { ballStateAt } from '../simulation/ball';
import type { ScenarioSession } from './scenario';

export type PlayFlow = 'setup' | 'thirdOut' | 'pending' | 'live' | 'settled';

export interface PlayStatus {
  readonly flow: PlayFlow;
  /** 自然行动完成（球已持稳、跑者停止、无待处理决策），不是人工提前结束。 */
  readonly natural: boolean;
  /** 是否允许打开“确认跑者落位 / 下一打者”流程（第三出局时为 false）。 */
  readonly canOpenNextBatter: boolean;
  /** 卡住自然完成的原因；为空表示自然完成。 */
  readonly pending: readonly string[];
  readonly live: readonly string[];
  readonly batterOut: boolean;
  readonly title: string;
  readonly detail: string;
}

export function describePlayStatus(session: ScenarioSession): PlayStatus {
  const state = session.state;
  const outs = session.situation.outs;
  const pending: string[] = [];
  const live: string[] = [];
  const batterOut = (state.outRunners ?? []).some((record) => record.runnerId === 'batter');

  if (session.status === 'setup') {
    return {
      flow: 'setup', natural: false, canOpenNextBatter: false, pending: [], live: [], batterOut,
      title: '准备中', detail: '开始后才会产生攻防结果。',
    };
  }

  if (state.pendingCatch) pending.push('接球机会待选择');
  if (state.recovery) pending.push('漏接恢复未完成');
  if (state.throw) pending.push('传球仍在进行');
  if (state.pitch) pending.push('投球仍在进行');

  if (state.ball && !state.ballOwner && !state.pitch && !state.throw) {
    const ball = ballStateAt(state.ball, state.time);
    if (ball.phase === 'air') live.push('球仍在空中');
    else if (ball.phase === 'rolling') live.push('球仍在地面滚动');
    else if (!ball.stopped) live.push('球仍在运动');
    else live.push('球已停止但尚无守备持球');
  }
  for (const runner of state.runners) {
    if (runner.command !== 'run') continue;
    const remaining = Math.abs(runner.limitProgress - runnerProgressAt(runner, state.time));
    if (remaining > 1e-6) {
      live.push(`${runner.id === 'batter' ? '打者' : runner.id}${runner.returning ? '仍在返垒' : '仍在推进'}`);
    }
  }

  if (outs >= 3) {
    return {
      flow: 'thirdOut', natural: true, canOpenNextBatter: false, pending, live, batterOut,
      title: '三出局 · 半局结束',
      detail: '本半局结束；不会进入下一打者，请准备新半局或复盘。',
    };
  }

  const flow: PlayFlow = pending.length > 0 ? 'pending' : live.length > 0 ? 'live' : 'settled';
  const canOpenNextBatter = pending.length === 0;
  let title: string;
  let detail: string;
  if (flow === 'pending') {
    title = '本次攻防尚未结束';
    detail = `待处理：${pending.join('、')}。处理完后再确认跑者落位。`;
  } else if (flow === 'live') {
    title = '本次攻防进行中';
    detail = `${live.join('、')}；仍可提前结束，但会按你确认的落位继续，不代表自然完成。`;
  } else {
    title = batterOut ? '打者已出局 · 本次攻防已自然完成' : '本次攻防已自然完成';
    detail = '球已持稳、跑者已停止或无待处理动作；请确认每位跑者的落位或得分。';
  }
  return {
    flow,
    natural: flow === 'settled',
    canOpenNextBatter,
    pending,
    live,
    batterOut,
    title,
    detail,
  };
}

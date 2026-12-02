// 暂停说明纯函数：按快照状态与同分支事件生成当前原因、要点与下一步。
import { runnerProgressAt, type AdvanceState } from '../simulation/advance';
import { ballStateAt } from '../simulation/ball';
import { baseCoordinates, distance } from '../domain/geometry';
import type { Situation } from './scenario';

export interface PauseExplainInput {
  readonly state: AdvanceState;
  readonly situation: Situation;
  readonly status: 'setup' | 'running' | 'paused' | 'ended';
  readonly endReason: 'thirdOut' | 'manual' | null;
}

export interface PauseExplanation {
  readonly title: string;
  readonly points: readonly string[];
  readonly next: string;
}

const KIND_LABEL: Record<string, string> = {
  runnerArrived: '跑者到垒',
  runnerPassedBase: '跑者过垒',
  fielderArrived: '守备到位',
  ballStopped: '球停止',
  boundary: '球出界',
  catchOpportunity: '接球机会',
  recoveryComplete: '恢复完成',
  throwComplete: '传球完成',
  pitchCaught: '捕手接球',
  catchComplete: '接球完成',
  catchDropped: '漏接',
};

const humanRunner = (id: string) => {
  if (id === 'batter') return '打者跑者';
  const match = /^runner([0-9]+)$/.exec(id);
  return match ? `跑者${match[1]}` : id;
};

const BASE_LABEL: Record<string, string> = { home: '本垒', first: '一垒', second: '二垒', third: '三垒' };

export function runnerTargetText(runner: AdvanceState['runners'][number], state: AdvanceState): string {
  const progress = runnerProgressAt(runner, state.time);
  const remaining = Math.max(0, Math.abs(runner.limitProgress - progress));
  const targetPoint = runner.path.pointAt(runner.limitProgress);
  const bases = baseCoordinates(state.field);
  const target = (Object.keys(BASE_LABEL) as (keyof typeof bases)[]).find(
    (name) => distance(bases[name], targetPoint) < 0.5,
  );
  const label = target ? BASE_LABEL[target] : '自定义位置';
  if (remaining <= 1e-6) return `已到达${label}`;
  if (runner.command === 'hold') return `原地停留（目标${label}，剩余${remaining.toFixed(1)} m）`;
  return `目标${label}，剩余${remaining.toFixed(1)} m`;
}

export function explainPause(
  snapshot: PauseExplainInput,
  events: readonly { readonly time: number; readonly kind: string; readonly entityId: string }[],
): PauseExplanation {
  const state = snapshot.state;
  const sameTime = events.filter((event) => Math.abs(event.time - state.time) <= 1e-6);
  const eventPoints = sameTime.map((event) => `${KIND_LABEL[event.kind] ?? event.kind}：${humanRunner(event.entityId)}`);
  const outPoints = (state.outRunners ?? [])
    .filter((record) => Math.abs(record.time - state.time) <= 1e-6)
    .map((record) => `${humanRunner(record.runnerId)} 因${({force:'封杀',tag:'触杀',catch:'接杀',appeal:'返垒申诉'}[record.reason])}出局`);
  const merge = (base: readonly string[]) => [...new Set([...base, ...eventPoints, ...outPoints])];

  if (snapshot.status === 'setup') {
    return {
      title: '准备局面',
      points: merge([`初始局面 ${snapshot.situation.outs} 出局 / ${snapshot.situation.strikes} 好球`]),
      next: '调整站位/参数后从底栏开始。',
    };
  }
  if (snapshot.status === 'running') {
    return {
      title: '进行中',
      points: merge([
        `时刻 ${state.time.toFixed(2)} s`,
        state.ballOwner ? `持球者 ${state.ballOwner}` : '球不在守备手中',
      ]),
      next: '可暂停安排战术，或等待事件。',
    };
  }
  if (snapshot.status === 'ended') {
    return {
      title: snapshot.endReason === 'thirdOut' ? '第三出局 · 情景结束' : '情景结束',
      points: merge([
        `结束时刻 ${state.time.toFixed(2)} s`,
        `${snapshot.situation.outs} 出局 / ${snapshot.situation.strikes} 好球`,
      ]),
      next: '可在复盘回看暂停点或切换分支。',
    };
  }
  if (state.pendingCatch) {
    const opportunity = state.pendingCatch;
    return {
      title: `接球机会 · ${opportunity.ballHasTouchedGround ? '球已落地' : '空中球'}`,
      points: merge([
        `候选：${opportunity.candidates.map((id) => humanRunner(id)).join('、')}`,
        `时刻 ${opportunity.time.toFixed(2)} s`,
      ]),
      next: '选择候选后按“接住”或“漏接”，确认前不能推进。',
    };
  }
  if (state.recovery) {
    const elapsed = Math.max(0, state.time - state.recovery.startedAt);
    return {
      title: '漏接恢复',
      points: merge([
        `处理者 ${state.recovery.handlerId}`,
        `已过 ${elapsed.toFixed(2)} s / 最低 ${state.recovery.minDelay.toFixed(1)} s`,
        '恢复完成需要最低延迟结束且处理者实际到球旁',
      ]),
      next: '点击继续/下一事件推进，处理者到球旁后取得球权。',
    };
  }
  if (state.pauseReason === 'throwComplete') {
    const runners = state.runners.map((runner) => `${humanRunner(runner.id)}：${runnerTargetText(runner, state)}`);
    return {
      title: '传球完成',
      points: merge([
        `持球者 ${state.ballOwner ?? '无'}`,
        ...runners,
      ]),
      next: '可继续安排下一段传球/跑者，或继续推进。',
    };
  }
  if (state.throw) {
    const reasonTitle = state.pauseReason === 'manual' ? '手动暂停 · 传球进行中' : '传球进行中';
    return {
      title: reasonTitle,
      points: merge([
        `${state.throw.throwerId} → ${state.throw.receiverId}`,
        `总耗时 ${(state.throw.plan.arriveTime - state.throw.plan.startTime).toFixed(2)} s`,
        `当前持球者 ${state.ballOwner ?? '无'}`,
      ]),
      next: '点击继续/下一事件推进传球。',
    };
  }
  const lastOut=state.outRunners[state.outRunners.length-1];
  if(lastOut && Math.abs(lastOut.time-state.time)<1e-8 && (lastOut.reason==='catch'||lastOut.reason==='appeal'))return {title:lastOut.reason==='catch'?'接杀 · 打者出局':'未返垒申诉成立 · 跑者出局',points:[`${humanRunner(lastOut.runnerId)}已移出活动跑者`,lastOut.reason==='catch'?'提前离垒的跑者须先回原垒；返垒完成后可再进垒。':'这是返垒申诉出局，不是封杀。'],next:'确认跑者计划后继续；也可回退复盘。'};
  if(state.pauseReason==='autoOut'){
    const out=state.outRunners[state.outRunners.length-1];return {title:out?`${humanRunner(out.runnerId)} · 自动${out.reason==='force'?'封杀':'触杀'}出局`:'自动判定出局',points:out?[`发生时刻 ${out.time.toFixed(3)} s`,out.reason==='force'?'被迫进垒关系成立，守备持球先触及目标垒。':'持球队员进入触杀接触范围，跑者未受垒包保护。']:[],next:'可回退检查；确认局面结束后进入下一打者。'};
  }
  if (state.pauseReason === 'boundary') {
    const ball = state.ball ? ballStateAt(state.ball, state.time) : null;
    const aerial = ball !== null && ball.height > 1e-6 && ball.phase === 'air';
    return {
      title: '球到达球场边界',
      points: merge([
        aerial ? '空中越界：等待人工确认结果' : '地面球到界：等待人工确认结果',
        '界内越过 2 米训练围栏时，可在打席流程确认全垒打；滚地球不算全垒打',
      ]),
      next: '检查打席流程中的全垒打提示，或确认跑者落点后进入下一打者。',
    };
  }
  if (state.pauseReason === 'ballStopped') {
    return {
      title: '球停止',
      points: merge([
        `停止时刻 ${state.time.toFixed(2)} s`,
        state.ballOwner ? `持球者 ${state.ballOwner}` : '球已停止且暂无持球者，可安排守备移动到球旁',
      ]),
      next: state.ballOwner ? '可安排传球或继续推进。' : '安排守备接近球，或在合适时机结束。',
    };
  }
  if (state.pauseReason === 'noAction') {
    return {
      title: '暂无后续行动',
      points: merge(['可安排战术、结束情景或回退到暂停点']),
      next: '结合当前局面决定下一步。',
    };
  }
  if (state.pauseReason === 'manual') {
    return {
      title: '手动暂停',
      points: merge([`暂停时刻 ${state.time.toFixed(2)} s`]),
      next: '可调整跑者/守备/传球，或继续播放。',
    };
  }
  if (state.pauseReason === 'runnerArrived') {
    return {
      title: '跑者到垒',
      points: merge([`时刻 ${state.time.toFixed(2)} s`]),
      next: '可调整跑者计划或继续推进。',
    };
  }
  if (state.pauseReason === 'fielderArrived') {
    return {
      title: '守备到位',
      points: merge([`时刻 ${state.time.toFixed(2)} s`]),
      next: '可安排传球/跑者，或继续推进。',
    };
  }
  return {
    title: state.ballOwner ? '持球暂停' : '暂停',
    points: merge(
      state.ballOwner
        ? [`持球者 ${state.ballOwner}`, `时刻 ${state.time.toFixed(2)} s`]
        : [`暂停时刻 ${state.time.toFixed(2)} s`],
    ),
    next: '可安排下一步或继续播放。',
  };
}

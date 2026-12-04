import {planAutomaticRunners} from './autoRunning';
// 产品级推进入口：按固定模拟网格协调自动规划与比赛事件（M2-B 分段一致性最小实现）
//
// 职责划分：
//   · advance(state, dt)：底层区间推进工具，只把对象按解析式推进到 dt，不做任何规划；
//   · advanceToNextEvent(state)：比赛事件暂停查询，默认在入口做一次规划（兼容旧用法）；
//   · advanceTo(state, untilTime)：产品推进——按网格先规划、再处理事件，暂停时不越过事件。
//
// 规则（每一步只做一件事，绝不先规划到未来再回头找更早的事件）：
//   1. 下一规划时刻 g = (planEpoch + 1) × 0.25；
//   2. 若 g 早于"下一比赛事件"和截止时间，就推进到 g 并更新目标（不产生暂停）；
//   3. 若比赛事件先到或与 g 同刻，先按旧运动阶段处理事件并暂停，规划留到继续后再补；
//   4. 截止时间落在两个网格之间时，直接停到截止时刻，不规划截止时刻本身。
// 规划只发生在网格上，因此不同调用分段、暂停次数得到相同结果。

import {
  advanceToNextEvent,
  type NextEventResult,
} from './timeline';
import {findRuleOut,planRundown,settleRules} from './rules';
import { gridTime } from './grid';
import { planFielders } from './tactics';
import { throwOwnerAt } from './throw';
import { startRundown } from './rundown';
import { autoRundownPlan } from './autoRundown';
import type { AdvanceEvent, AdvanceState } from './advance';

/** 单次 advanceTo 的迭代保护（含规划与事件交替）。 */
export const DRIVE_STEP_LIMIT = 2048;
const TIME_EPS = 1e-9;

export interface DriveResult {
  readonly state: AdvanceState;
  /** 本次推进中登记的（不一定暂停的）比赛事件，例如 runnerPassedBase。 */
  readonly registered: readonly AdvanceEvent[];
  /** 非空表示在到达截止时间前遇到了比赛事件暂停。 */
  readonly pause: NextEventResult | null;
  /** 本次推进执行的规划网格数（观测用）。 */
  readonly planned: number;
}

/** 产品入口返回的状态必须满足传球归属：释放前出手者、飞行中空、到达后接应者。 */
function normalizeOwnership(state: AdvanceState): AdvanceState {
  if (!state.throw) return state;
  const owner = throwOwnerAt(state, state.time);
  return state.ballOwner === owner ? state : { ...state, ballOwner: owner };
}
export function advanceTo(state: AdvanceState, untilTime: number): DriveResult {
  if (!Number.isFinite(untilTime)) {
    throw new RangeError(`截止时间必须是有限数，收到 ${String(untilTime)}`);
  }
  if (untilTime < state.time - TIME_EPS) {
    throw new RangeError(
      `截止时间 ${untilTime} 早于当前模拟时刻 ${state.time}，不能倒退`,
    );
  }
  if (state.paused) {
    return {
      state,
      registered: [],
      pause: {
        state,
        time: state.time,
        reason: 'paused',
        pauseEvents: [],
        registered: [],
        historical: [],
      },
      planned: 0,
    };
  }

  let current = state;
  let planned = 0;
  const registeredIds = new Set<string>();
  const registered: AdvanceEvent[] = [];

  /** 只消费实际到达时刻以内的登记事件，并把 id 写入返回状态。 */
  const consume = (
    base: AdvanceState,
    events: readonly AdvanceEvent[],
    upto: number,
    already: readonly string[] = current.reportedEvents,
  ) => {
    // 以"调用前"的已消费集合判断，避免同批事件因 next.state 已登记而被误删
    const due = events.filter(
      (event) => event.time <= upto + TIME_EPS && !registeredIds.has(event.id) && !already.includes(event.id),
    );
    if (due.length === 0) return base;
    for (const event of due) {
      registeredIds.add(event.id);
      registered.push(event);
    }
    // 输出与状态写入分开去重：状态里已有的 id 不再追加
    const fresh = due
      .map((event) => event.id)
      .filter((id) => !base.reportedEvents.includes(id));
    return fresh.length === 0 ? base : { ...base, reportedEvents: [...base.reportedEvents, ...fresh] };
  };


  for (let step = 0; step < DRIVE_STEP_LIMIT; step += 1) {
    // 同刻待执行的网格：只允许"正好停在当前时刻"的那一个
    if (current.planPending) {
      const pendingTime = gridTime(current.planEpoch + 1);
      if (Math.abs(pendingTime - current.time) > TIME_EPS) {
        throw new RangeError(
          `planPending 与当前时刻不一致：grid=${pendingTime}，time=${current.time}`,
        );
      }
      current = applyGrid(current, current.planEpoch + 1);
      planned += 1;
      continue;
    }

    const grid = gridTime(current.planEpoch + 1);
    if (grid < current.time - TIME_EPS) {
      throw new RangeError(
        `下一规划网格早于当前时刻（不能回放历史规划）：grid=${grid}，time=${current.time}`,
      );
    }

    // 只看当前运动阶段能产生的比赛事件，不做未来规划
    current = settleRules(current);
    const next = advanceToNextEvent(current, { plan: false });
    const limit = Math.min(grid, untilTime);
    const out=findRuleOut(current,Math.min(grid,untilTime,next.reason==='noAction'?Infinity:next.time));
    if(out){
      const event:AdvanceEvent={id:`auto:${out.runnerId}:${out.reason}:${out.time.toFixed(9)}`,kind:'autoOut',entityId:out.runnerId,commandId:current.ball?.commandId??'rules',time:out.time};
      const stopped={...withTime(consume(current,next.registered,out.time),out.time),paused:true,pauseReason:'autoOut' as const,rules:{...current.rules!,pendingOut:out}};
      return {state:stopped,registered,pause:{state:stopped,time:out.time,reason:'autoOut',pauseEvents:[event],registered:[],historical:[]},planned};
    }
    if (next.reason === 'recoveryContact') {
      // 只在本次截止/网格范围内采纳接触；未来接触继续走下面的通用事件/网格流程。
      if (next.time <= limit + TIME_EPS) {
        current = consume(next.state, next.registered, next.time, current.reportedEvents);
        continue;
      }
    }
    const eventTime = next.reason === 'noAction' ? Number.POSITIVE_INFINITY : next.time;

    // 事件发生在网格之前（或同刻）：先处理事件
    if (eventTime <= Math.min(grid, untilTime) + TIME_EPS) {
      if (eventTime > untilTime + TIME_EPS) {
        return {
          state: normalizeOwnership(withTime(consume(current, next.registered, untilTime), untilTime)),
          registered,
          pause: null,
          planned,
        };
      }
      const pausedState = normalizeOwnership(consume(next.state, next.registered, next.time, current.reportedEvents));
      return { state: pausedState, registered, pause: { ...next, state: pausedState }, planned };
    }

    // 网格早于事件：只在网格严格早于截止时执行
    if (grid < untilTime - TIME_EPS) {
      current = applyGrid(consume(current, next.registered, grid), current.planEpoch + 1);
      planned += 1;
      continue;
    }

    // 截止时间落在网格之间：停到截止时刻，不规划截止时刻
    return {
      state: normalizeOwnership(withTime(consume(current, next.registered, untilTime), untilTime)),
      registered,
      pause: null,
      planned,
    };
  }

  throw new RangeError(`advanceTo 超过 ${DRIVE_STEP_LIMIT} 步保护，可能陷入零时间循环`);
}

/** 在网格时刻更新目标：位置与计划都从该时刻开始。 */
function applyGrid(state: AdvanceState, epoch: number): AdvanceState {
  const time = gridTime(epoch);
  if (time < state.time - TIME_EPS) {
    throw new RangeError(
      `applyGrid 不能把时间改到过去：grid=${time}，time=${state.time}`,
    );
  }
  let runners=planAutomaticRunners({...state,time});
  // 自动夹杀只在新接稳/新追球且未手动接管时建立本轮；旧档 autoRundown 缺省为 false。
  const chaseId=runners.rules?.chaseRunnerId;
  if(chaseId&&runners.rules?.autoRundown&&!runners.rules.rundownManual&&runners.rules.rundownStarted!==true&&
    (runners.receivedThrow||runners.lastCatch!==null)) runners=startRundown(runners,chaseId);
  let planned = runners.rules?.chaseRunnerId ? planRundown(runners,time) : planFielders(runners, time);
  // 自动传球必须在共享网格、planRundown 之后，暂停时不会进入这里。
  if(planned.rules?.chaseRunnerId&&planned.rules.autoRundown&&!planned.rules.rundownManual) planned=autoRundownPlan(planned,time);
  return { ...planned, time, planEpoch: epoch, planPending: false };
}

function withTime(state: AdvanceState, time: number): AdvanceState {
  if (time <= state.time + TIME_EPS) return state;
  // 截止恰好落在下一网格：保留"该网格尚未执行"的信息，不提高 planEpoch 跳过规划
  const pending = Math.abs(gridTime(state.planEpoch + 1) - time) <= TIME_EPS;
  return { ...state, time, planPending: pending };
}

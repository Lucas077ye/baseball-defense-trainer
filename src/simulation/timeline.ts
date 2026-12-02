import {isSecondBaseFly,hasInfieldTeamPlan} from './tactics';
import {runnerTimeAtProgress} from './advance';
// 推进到下一事件（docs/SIMULATION.md §4）
//
// 与 advance() 的区间推进不同：本入口把状态**停在事件时刻**，所有对象同步在该时刻，
// 返回的状态一定是 paused=true（除非没有问题可推进），并且把暂停原因与待决策信息写进状态。
//
// 分批规则：先按 1e-6 s 容差取最早一批（超过容差的事件不并入、不消费）；
// 批内再按事件类型优先级、最后按稳定 id 排序决定主暂停原因。
// 全局排序比较器按严格时刻，不在比较器里做模糊相等判断。
//
// 事件分类：
//   · pause：边界、接球机会、球停止、跑者到垒、守备到位；
//   · register：触地 —— 只登记，继续推进。
// 没有可推进事件时返回 reason='noAction'，不会无限循环。

import {
  compareEventsInBatch,
  eventIdOf,
  fielderArrivalEventId,
  fielderEndTime,
  fielderHasToMove,
  runnerEndTime,
  type AdvanceEvent,
  type AdvanceEventKind,
  type AdvanceState,
  type CatchOpportunity,
  type PauseReason,
} from './advance';
import { ballStopTime, ballTouchdownTime, firstBallBoundary } from './ball';
import { distance } from '../domain/geometry';
import { truncateGroundRoll } from './motion';
import { earliestHandlerContact, firstCatchOpportunity } from './catch';
import { planFielders } from './tactics';
import { stopAutoChaseOnPossession } from './advance';
import { TIME_EPSILON_SECONDS } from './clock';
import { gridTime } from './grid';
import { basesOnPath } from './pathBases';

export type SimPauseReason = PauseReason;

export interface NextEventResult {
  /** 停在事件时刻的状态；暂停时 paused=true，pendingCatch 记录待决策信息。 */
  readonly state: AdvanceState;
  readonly time: number;
  readonly reason: SimPauseReason;
  /** 触发暂停的事件（同刻一批，按事件类型优先级排序）。 */
  readonly pauseEvents: readonly AdvanceEvent[];
  /** 期间登记但不暂停的事件（触地）。 */
  readonly registered: readonly AdvanceEvent[];
  /** 完成时刻早于当前时刻、只补记的历史事件。 */
  readonly historical: readonly AdvanceEvent[];
}

interface Candidate {
  readonly event: AdvanceEvent;
  readonly pause: boolean;
  readonly catch?: CatchOpportunity;
}

const MAX_HOPS = 64;

export interface NextEventOptions {
  /**
   * 入口是否执行一次自动规划。默认 true（独立使用时的行为）；
   * 产品级推进入口 advanceTo 会传 false，由网格统一驱动规划。
   */
  readonly plan?: boolean;
}

export function advanceToNextEvent(
  state: AdvanceState,
  options: NextEventOptions = {},
): NextEventResult {
  if (state.paused) {
    return {
      state,
      time: state.time,
      reason: 'paused',
      pauseEvents: [],
      registered: [],
      historical: [],
    };
  }

  let current = options.plan === false ? state : planFielders(state);
  const registered: AdvanceEvent[] = [];
  const historical: AdvanceEvent[] = [];

  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const reported = new Set(current.reportedEvents);
    const pending: Candidate[] = collectCandidates(current).filter(
      (item) => !reported.has(item.event.id),
    );

    if (current.throw && current.ball) {
      const throwId = eventIdOf(current.ball.commandId, 'throwComplete');
      if (!reported.has(throwId)) {
        pending.push({
          event: {
            id: throwId,
            entityId: current.throw.receiverId,
            commandId: current.ball.commandId,
            kind: 'throwComplete',
            time: current.throw.plan.arriveTime,
          },
          pause: true,
        });
      }
    }
  if (current.pitch) {
    const pitch = current.pitch;
    const pitchId = `${pitch.pitcherId}:pitch:${pitch.startTime.toFixed(6)}`;
    if (!reported.has(pitchId)) {
      pending.push({
        event: {
          id: pitchId,
          entityId: pitch.catcherId,
          commandId: current.ball ? current.ball.commandId : pitch.pitcherId,
          kind: 'pitchCaught',
          time: pitch.startTime + pitch.duration,
        },
        pause: true,
      });
    }
  }
  const catchOpportunity = firstCatchOpportunity(current);
    if (catchOpportunity) {
      pending.push({
        event: {
          id: `catch:${catchOpportunity.time.toFixed(6)}`,
          entityId: 'catch',
          commandId: current.ball ? current.ball.commandId : 'catch',
          kind: 'catchOpportunity',
          time: catchOpportunity.time,
        },
        pause: true,
        catch: catchOpportunity,
      });
    }

    const recovery = current.recovery;
    if (recovery && current.ball && !current.ballOwner) {
      const handler = current.fielders.find((item) => item.id === recovery.handlerId);
      if (handler) {
        const from = Math.max(current.time, recovery.startedAt + recovery.minDelay);
        const time = earliestHandlerContact(current, handler, from);
        if (time !== null) {
          pending.push({
            event: {
              id: `${current.ball.commandId}:recovery:${handler.id}`,
              entityId: handler.id,
              commandId: current.ball.commandId,
              kind: 'recoveryComplete',
              time,
            },
            pause: true,
          });
        }
      }
    }

    const past = pending.filter((item) => item.event.time < current.time - TIME_EPSILON_SECONDS);
    if (past.length > 0) {
      historical.push(...past.map((item) => item.event));
      current = markReported(current, past.map((item) => item.event.id), current.time);
      continue;
    }

    const live = pending.filter((item) => item.event.time >= current.time - TIME_EPSILON_SECONDS);
    if (live.length === 0) {
      return {
        state: current,
        time: current.time,
        reason: 'noAction',
        pauseEvents: [],
        registered,
        historical,
      };
    }

    let earliest = Number.POSITIVE_INFINITY;
    for (const item of live) {
      if (item.event.time < earliest) earliest = item.event.time;
    }

    // 分批只看时间容差；超过容差的事件不并入本批。
    const batch = live.filter(
      (item) => Math.abs(item.event.time - earliest) <= TIME_EPSILON_SECONDS,
    );
    const time = Math.max(earliest, current.time);
    const consumed = batch
      .filter(
        (item) =>
          item.event.kind !== 'catchOpportunity' && item.event.kind !== 'recoveryComplete',
      )
      .map((item) => item.event.id);
    current = markReported(current, consumed, time);

    const pauseBatch = batch
      .filter((item) => item.pause)
      .map((item) => item.event)
      .sort(compareEventsInBatch);

    if (pauseBatch.length > 0) {
      const primary = pauseBatch[0];
      const chosenCatch =
        primary.kind === 'catchOpportunity'
          ? (batch.find((item) => item.catch && item.event.id === primary.id)?.catch ?? null)
          : null;
      const reason: PauseReason = chosenCatch ? 'catchChoice' : pauseReasonOf(primary);
      const planPending = Math.abs(gridTime(current.planEpoch + 1) - time) <= 1e-9;
      registered.push(...batch.filter((item) => !item.pause).map((item) => item.event));
      const pitchEvent = batch.find((item) => item.event.kind === 'pitchCaught');
      if (pitchEvent && current.pitch) {
        return {
          state: {
            ...current,
            paused: true,
            pauseReason: 'pitchCaught',
            pendingCatch: null,
            planPending: Math.abs(gridTime(current.planEpoch + 1) - time) <= 1e-9,
            ballOwner: current.pitch.catcherId,
            pitch: null,
            receivedThrow: true,
          },
          time,
          reason: 'pitchCaught',
          pauseEvents: pauseBatch,
          registered,
          historical,
        };
      }
      if (primary.kind === 'throwComplete' && current.throw) {
        return {
          state: {
            ...current,
            paused: true,
            pauseReason: 'throwComplete',
            pendingCatch: null,
            planPending: Math.abs(gridTime(current.planEpoch + 1) - time) <= 1e-9,
            ballOwner: current.throw.receiverId,
            throw: null,
            receivedThrow: true,
          },
          time,
          reason: 'throwComplete',
          pauseEvents: pauseBatch,
          registered,
          historical,
        };
      }
      if (primary.kind === 'recoveryComplete') {
        return {
          state: stopAutoChaseOnPossession({
            ...current,
            paused: true,
            pauseReason: 'recoveryComplete',
            pendingCatch: null,
            planPending,
            ballOwner: primary.entityId,
            recovery: null,
          }, time),
          time,
          reason: 'recoveryComplete',
          pauseEvents: pauseBatch,
          registered,
          historical,
        };
      }
      let ball = current.ball;
      let reportedEvents = current.reportedEvents;
      if (primary.kind === 'boundary' && ball?.roll) {
        const boundary = firstBallBoundary(ball, current.field);
        if (boundary) {
          const touchdown = ballTouchdownTime(ball);
          if (boundary.time >= touchdown - TIME_EPSILON_SECONDS) {
            // 地面球在圆周/边线处严格截断：pieces/rest/distance/duration 同步，停在边界上。
            const travel = distance(ball.roll.start, boundary.position);
            ball = { ...ball, roll: truncateGroundRoll(ball.roll, travel) };
            if (ballStopTime(ball) <= time + TIME_EPSILON_SECONDS) {
              const stoppedId = eventIdOf(ball.commandId, 'ballStopped');
              if (!reportedEvents.includes(stoppedId)) reportedEvents = [...reportedEvents, stoppedId];
            }
          } else {
            // 空中越界：保留飞行与边界暂停供人工确认；落地后不再向外滚动。
            ball = { ...ball, roll: truncateGroundRoll(ball.roll, 0) };
          }
        }
      }
      return {
        state: {
          ...current,
          ball,
          reportedEvents,
          paused: true,
          pauseReason: reason,
          pendingCatch: chosenCatch,
          planPending,
        },
        time,
        reason,
        pauseEvents: pauseBatch,
        registered,
        historical,
      };
    }

    registered.push(...batch.map((item) => item.event));
  }

  return {
    state: current,
    time: current.time,
    reason: 'noAction',
    pauseEvents: [],
    registered,
    historical,
  };
}

/** 收集当前状态下的候选事件（不判重，调用方负责过滤已消费）。 */
export function collectCandidates(state: AdvanceState): Candidate[] {
  const candidates: Candidate[] = [];
  const ball = state.ball;

  // 传球球体不产生自由球事件：停止/触地/出界由 throwComplete 表达
  if (ball && !state.ballOwner && !state.throw && !state.pitch && !ball.throwPlan) {
    if (ball.flight) {
      candidates.push({
        event: makeEvent(ball.id, ball.commandId, 'ballTouchedDown', ballTouchdownTime(ball)),
        pause: false,
      });
    }
    const boundary = firstBallBoundary(ball, state.field);
    if (boundary) {
      candidates.push({
        event: makeEvent(ball.id, ball.commandId, 'boundary', boundary.time),
        pause: true,
      });
    }
    candidates.push({
      event: makeEvent(ball.id, ball.commandId, 'ballStopped', ballStopTime(ball)),
      pause: true,
    });
  }

  const outIds = new Set((state.outRunners ?? []).map((item) => item.runnerId));
  for (const runner of state.runners) {
    if (outIds.has(runner.id)) continue;
    candidates.push({
      event: makeEvent(runner.id, runner.commandId, 'runnerArrived', runnerEndTime(runner)),
      pause: !state.throw,
    });
  }
  for (const runner of state.runners) {
    if (outIds.has(runner.id)) continue;
    if (runner.command !== 'run') continue;
    const low = Math.min(runner.startProgress, runner.limitProgress);
    const high = Math.max(runner.startProgress, runner.limitProgress);
    if (runner.speed > 0 && high > low) {
      for (const hit of basesOnPath(runner.path, state.field)) {
        if (hit.progress <= low + 1e-9 || hit.progress >= high - 1e-9) continue;
        const travel = (runnerTimeAtProgress(runner,hit.progress)-runner.startTime);
        candidates.push({
          event: {
            id: `${runner.commandId}:passed:${hit.base}`,
            entityId: runner.id,
            commandId: runner.commandId,
            kind: 'runnerPassedBase',
            time: runner.startTime + travel,
          },
          pause: false,
        });
      }
    }
  }
  for (const fielder of state.fielders) {
    candidates.push({
      event: {
        id: fielderArrivalEventId(fielder),
        entityId: fielder.id,
        commandId: fielder.commandId,
        kind: 'fielderArrived',
        time: fielderEndTime(fielder),
      },
      // 原地不动的守备只登记，不打断推进；传球参与者到位也不打断（传球完成才暂停）。
      pause: !(fielder.targetKind==='auto' && !state.ballOwner && (isSecondBaseFly(state)||hasInfieldTeamPlan(state))) && fielderHasToMove(fielder) && !state.throw && !state.rules?.chaseRunnerId && state.rules?.mode!=='pickoff' && !(fielder.targetKind==='auto'&&fielder.assignment==='primary'&&['P','C','1B','2B','3B','SS'].includes(fielder.position??'')&&!state.ballOwner),
    });
  }

  return candidates.filter((item) => Number.isFinite(item.event.time));
}

function makeEvent(
  entityId: string,
  commandId: string,
  kind: AdvanceEventKind,
  time: number,
): AdvanceEvent {
  return { id: eventIdOf(commandId, kind), entityId, commandId, kind, time };
}

function markReported(state: AdvanceState, ids: readonly string[], time: number): AdvanceState {
  return {
    ...state,
    time,
    reportedEvents: [...state.reportedEvents, ...ids],
  };
}

function pauseReasonOf(event: AdvanceEvent): PauseReason {
  switch (event.kind) {
    case 'boundary':
      return 'boundary';
    case 'catchOpportunity':
      return 'catchChoice';
    case 'recoveryComplete':
      return 'recoveryComplete';
    case 'autoOut':
      return 'autoOut';
    case 'throwComplete':
      return 'throwComplete';
    case 'pitchCaught':
      return 'pitchCaught';
    case 'ballStopped':
      return 'ballStopped';
    case 'runnerArrived':
      return 'runnerArrived';
    case 'fielderArrived':
      return 'fielderArrived';
    default:
      return 'noAction';
  }
}

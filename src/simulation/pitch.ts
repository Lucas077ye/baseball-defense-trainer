// 投球阶段（M4-A）：只有"已准备"的一次投球状态可以开球。
//
// 规则：
//   · 仅暂停、投手本人持球、state.ball 存在、pitchReady === true 时可用；
//   · 投球耗时与起跑延迟来自 state.pitchConfig（默认 0.5 s / 0 s，范围 0.2–3 / 0–5）；
//   · 开球时投手与捕手在各自实际位置停下（新移动身份），保留其他球员既定移动；
//   · 飞行期间 ballOwner 为空，球按 releasePoint → receivePoint 连续移动；
//   · 捕手接球暂停时球权交给捕手；之后可改跑者线路、守备目标或安排传球；
//   · 所有校验在任何状态修改之前完成（原子拒绝）。

import {
  commit,
  fielderPositionAt,
  nextCommandId,
  recordTraveledSegment,
  rollbackAt,
  runnerProgressAt,
  type AdvanceState,
} from './advance';
import { issueFielderTarget } from './tactics';

export interface StartPitchInput {
  /** 需要按 runDelay 起跑的跑者 id（盗垒者）。 */
  readonly stealingRunnerIds?: readonly string[];
}

export function startPitchAtPause(state: AdvanceState, input: StartPitchInput = {}): AdvanceState {
  if (!state.paused) throw new RangeError('投球只能在暂停时开始');
  if (state.pitch) throw new RangeError('已有进行中的投球');
  if (state.throw) throw new RangeError('传球进行中不能开始投球');
  if (state.pendingCatch) throw new RangeError('有未完成的接球决策，不能开始投球');
  if (state.recovery) throw new RangeError('漏接恢复中不能开始投球');
  if (!state.pitchReady) throw new RangeError('只有已准备的投球状态才能开球');
  if (!state.ball) throw new RangeError('缺少球，不能开始投球');

  const pitcher = state.fielders.find((fielder) => fielder.position === 'P');
  const catcher = state.fielders.find((fielder) => fielder.position === 'C');
  if (!pitcher) throw new RangeError('缺少投手（P）');
  if (!catcher) throw new RangeError('缺少捕手（C）');
  if (state.ballOwner !== pitcher.id) {
    throw new RangeError('只有投手持球时才能开始投球');
  }

  const stealing = [...(input.stealingRunnerIds ?? [])];
  if (new Set(stealing).size !== stealing.length) {
    throw new RangeError('盗垒跑者 id 不能重复');
  }
  for (const id of stealing) {
    if (!state.runners.some((runner) => runner.id === id)) {
      throw new RangeError(`找不到跑者：${id}`);
    }
  }

  const start = state.time;
  const startTime = start + state.pitchConfig.runDelay;
  const releasePoint = fielderPositionAt(pitcher, start);
  const receivePoint = fielderPositionAt(catcher, start);

  let working = state;
  // 投手与捕手在各自实际位置停下：新移动身份，避免接球时瞬移
  working = issueFielderTarget(working, pitcher.id, releasePoint);
  working = issueFielderTarget(working, catcher.id, receivePoint);

  for (const id of stealing) {
    const runner = working.runners.find((item) => item.id === id)!;
    // 保留已走路线历史，用新命令身份重新起跑
    const recorded = recordTraveledSegment(runner, start);
    const rollback = rollbackAt(runner, start);
    const issued = nextCommandId(working, id);
    working = commit(issued.state, {
      ...recorded,
      commandId: issued.commandId,
      command: 'run' as const,
      startTime,
      startProgress: runnerProgressAt(runner, start),
      rollback,
    });
  }

  const pitchIssued = nextCommandId(working, 'pitch');
  working = pitchIssued.state;
  const duration = state.pitchConfig.pitchDuration;

  return {
    ...working,
    pitch: {
      commandId: pitchIssued.commandId,
      pitcherId: pitcher.id,
      catcherId: catcher.id,
      startTime: start,
      duration,
      releasePoint,
      receivePoint,
      releaseTime: start,
      arriveTime: start + duration,
    },
    ballOwner: null,
    pitchReady: false,
    paused: false,
    pauseReason: null,
  };
}

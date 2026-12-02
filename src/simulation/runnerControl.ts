import {nextRunProfile} from './advance';
// 产品层跑者控制入口（M3-D1）
//
// 约定：所有入口只在**战术暂停**（state.paused === true）时可用；运行中一律拒绝。
// 低层数学函数（holdRunner / retargetRunner / returnRunner）仍可被引擎内部使用，
// 产品层必须经这里的入口，以便统一校验与历史记录。
//
// 支持：
//   · holdAtPause：原地停下（先记录实际已走片段）
//   · continueAtPause：沿原路线剩余段继续（停下后；或已到截断垒包后继续到原终点）
//   · stopAtNextBase：保留当前路径几何，把 limitProgress 截断到前进方向第一个未来垒包
//     （含两垒曲线的中间垒）
//   · retargetToBase：只接受相邻顺序的直线冲垒或连续两垒，拒绝跳垒/未知路线

import { baseCoordinates } from '../domain/geometry';
import {
  adoptPath,
  activeReturn,
  commit,
  holdRunner,
  nextCommandId,
  recordTraveledSegment,
  rollbackAt,
  runnerPositionAt,
  runnerProgressAt,
  type AdvanceState,
} from './advance';
import { linePath, twoBagPath, type ArcPath } from './path';
import { basesOnPath, type RunnerBaseName } from './pathBases';
export { basesOnPath } from './pathBases';
export type { RunnerBaseName, BaseHit } from './pathBases';

const PROGRESS_TOLERANCE = 1e-9;

function requireRunner(state: AdvanceState, runnerId: string) {
  const runner = state.runners.find((item) => item.id === runnerId);
  if (!runner) throw new RangeError(`找不到跑者：${runnerId}`);
  return runner;
}

const BASE_ORDER: readonly RunnerBaseName[] = ['home', 'first', 'second', 'third'];

function successor(base: RunnerBaseName): RunnerBaseName {
  return BASE_ORDER[(BASE_ORDER.indexOf(base) + 1) % BASE_ORDER.length];
}
function requirePaused(state: AdvanceState): void {
  if (!state.paused) throw new RangeError('跑者控制只能在暂停时安排');
}

/** 原地停下：先记录本阶段已走部分，再切换为 hold。 */
export function holdAtPause(state: AdvanceState, runnerId: string): AdvanceState {
  requirePaused(state);
  const runner = requireRunner(state, runnerId);
  if (runner.command === 'hold') return state;
  const recorded = recordTraveledSegment(runner, state.time);
  const rollback = rollbackAt(runner, state.time);
  const issued = nextCommandId(state, runnerId);
  return commit(issued.state, {
    ...holdRunner(recorded, state.time, { commandId: issued.commandId }),
    rollback,
  });
}

/**
 * 沿原路线剩余段继续：
 *   · hold 后：恢复原目标与方向；
 *   · 已停在截断垒包上（progress == limit）：把目标恢复为路线终点。
 */
export function continueAtPause(state: AdvanceState, runnerId: string): AdvanceState {
  requirePaused(state);
  const runner = requireRunner(state, runnerId);
  if (runner.returning) throw new RangeError('返回途中请使用继续返回入口');

  const progress = runnerProgressAt(runner, state.time);
  const stoppedAtBase =
    runner.command === 'run' && Math.abs(progress - runner.limitProgress) <= PROGRESS_TOLERANCE;
  if (runner.command !== 'hold' && !stoppedAtBase) {
    throw new RangeError('跑者未停下，不能安排继续');
  }

  const routeEnd = runner.direction === 1 ? runner.path.length : 0;
  if (Math.abs(progress - routeEnd) <= PROGRESS_TOLERANCE) {
    throw new RangeError('已到原路线终点，请使用换线或返回入口，不能制造零距离继续');
  }
  // 已到计划 limit（例如停垒点）但原路线还有剩余段：恢复为路线终点
  const limit =
    Math.abs(progress - runner.limitProgress) <= PROGRESS_TOLERANCE
      ? routeEnd
      : runner.limitProgress;

  const recorded = recordTraveledSegment(runner, state.time);
  const rollback = rollbackAt(runner, state.time);
  const issued = nextCommandId(state, runnerId);
  return commit(issued.state, {
    ...recorded,
    commandId: issued.commandId,
    runProfile:nextRunProfile(runner,state.time),
    startTime: state.time,
    startProgress: progress,
    limitProgress: limit,
    command: 'run',
    rollback,
  });
}

/**
 * 下一垒停：保留当前路径几何，把目标截断到前进方向第一个未来垒包。
 * 包含两垒曲线的中间垒；恰好位于垒包时取下一座。
 */
export function stopAtNextBase(state: AdvanceState, runnerId: string): AdvanceState {
  requirePaused(state);
  const runner = requireRunner(state, runnerId);
  if (runner.returning) throw new RangeError('返回途中不能安排下一垒停');
  if (runner.command === 'hold') throw new RangeError('跑者已停下，不能安排下一垒停');

  const progress = runnerProgressAt(runner, state.time);
  const ahead = basesOnPath(runner.path, state.field).filter((hit) =>
    runner.direction === 1
      ? hit.progress > progress + PROGRESS_TOLERANCE
      : hit.progress < progress - PROGRESS_TOLERANCE,
  );
  const target = runner.direction === 1 ? ahead[0] : ahead[ahead.length - 1];
  if (!target) throw new RangeError('前进方向上没有可停的垒包');

  const recorded = recordTraveledSegment(runner, state.time);
  const rollback = rollbackAt(runner, state.time);
  const issued = nextCommandId(state, runnerId);
  return commit(issued.state, {
    ...recorded,
    commandId: issued.commandId,
    runProfile:nextRunProfile(runner,state.time),
    startTime: state.time,
    startProgress: progress,
    limitProgress: target.progress,
    command: 'run',
    rollback,
  });
}

/**
 * 合法换线：
 *   · direct：目标必须是路径上第一个未来垒包，从实际位置直线冲垒；
 *   · twoBag：经过第一个未来垒包（中间垒），终点为其后相邻垒包。
 * 非法跳垒、未知路线、返回途中一律拒绝。
 */
export function retargetToBase(
  state: AdvanceState,
  runnerId: string,
  targetBase: RunnerBaseName,
  route: 'direct' | 'twoBag',
): AdvanceState {
  requirePaused(state);
  const runner = requireRunner(state, runnerId);
  if (activeReturn(runner, state.time)) throw new RangeError('返回途中不能更换目标');
  if (route !== 'direct' && route !== 'twoBag') {
    throw new RangeError(`未知的换线路线：${String(route)}`);
  }

  const progress = runnerProgressAt(runner, state.time);
  const hits = basesOnPath(runner.path, state.field);
  const bases = baseCoordinates(state.field);

  // 当前所在垒：优先取"进度正好在该垒"的命中；否则取路径上第一个未来垒包
  const atBase = hits.find((hit) => Math.abs(hit.progress - progress) <= PROGRESS_TOLERANCE);
  const nextBase = atBase
    ? successor(atBase.base)
    : hits.filter((hit) => hit.progress > progress + PROGRESS_TOLERANCE)[0]?.base;
  if (!nextBase) throw new RangeError('无法确定下一垒（前方没有垒包且不在垒上）');

  const position = runnerPositionAt(runner, state.time);
  let path: ArcPath;
  if (route === 'direct') {
    if (targetBase !== nextBase) {
      throw new RangeError(`只能冲向下一垒 ${nextBase}`);
    }
    path = linePath(position, bases[targetBase]);
  } else {
    const finalBase = successor(nextBase);
    if (targetBase !== finalBase) {
      throw new RangeError(`连续两垒必须是 ${nextBase} → ${finalBase}`);
    }
    path = twoBagPath(position, bases[nextBase], bases[targetBase], {
      bandwidth: state.curveBandwidth,
    });
  }

  const recorded = recordTraveledSegment(runner, state.time);
  const rollback = rollbackAt(runner, state.time);
  const issued = nextCommandId(state, runnerId);
  return commit(issued.state, {
    ...adoptPath(recorded, state.time, path, { commandId: issued.commandId }),
    runProfile:nextRunProfile(runner,state.time,targetBase!=='first'||route==='twoBag'),
    rollback,
  });
}


// 传球指令卡草稿：只保存 UI 临时接力计划，不进入存档。
//
// 第一段发出时锁定最终目标（队员 + 位置 + 目标垒）；第二段只执行这一目标，
// 不读取可能已变化的界面选择。首段完成前不能重复安排接应；失效必须明确报错。
import { distance, type Vec2 } from '../domain/geometry';
import type { ScenarioSession } from '../state/scenario';

export type RelayTargetBase = 'first' | 'second' | 'third' | 'home';

export interface RelayDraft {
  readonly sessionId: string;
  readonly branchId: string;
  readonly relayFielderId: string;
  readonly targetFielderId: string;
  readonly targetBase: RelayTargetBase;
  readonly relayPoint: Vec2;
  readonly finalPoint: Vec2;
  /** 第一段实际发出的 throw.commandId；第二段仅匹配它完成。 */
  readonly firstThrowCommandId: string;
  readonly firstIssuedTime: number;
}

export type RelayMatch = 'awaitingSecond' | 'stale' | 'notReady';

export function createRelayDraft(input: {
  readonly session: ScenarioSession;
  readonly relayFielderId: string;
  readonly targetFielderId: string;
  readonly targetBase: RelayTargetBase;
  readonly relayPoint: Vec2;
  readonly finalPoint: Vec2;
  readonly firstThrowCommandId: string;
  readonly firstIssuedTime: number;
}): RelayDraft {
  if (input.relayFielderId === input.targetFielderId) throw new RangeError('接应队员不能是目标队员');
  if (input.relayFielderId === input.session.state.ballOwner) throw new RangeError('接应队员不能是持球者');
  if (input.targetFielderId === input.session.state.ballOwner) throw new RangeError('目标队员不能是最初持球者');
  return {
    sessionId: input.session.id,
    branchId: input.session.currentBranch,
    relayFielderId: input.relayFielderId,
    targetFielderId: input.targetFielderId,
    targetBase: input.targetBase,
    relayPoint: { x: input.relayPoint.x, y: input.relayPoint.y },
    finalPoint: { x: input.finalPoint.x, y: input.finalPoint.y },
    firstThrowCommandId: input.firstThrowCommandId,
    firstIssuedTime: input.firstIssuedTime,
  };
}

/**
 * 第二段可用性：
 * - 首段仍在飞行 → notReady（不能重复安排接应）；
 * - 首段接稳且球权在中转者 → awaitingSecond；
 * - 球权已离开中转者、分支/会话改变或首段后已有另一段传球 → stale。
 */
export function matchRelayCompletion(draft: RelayDraft, session: ScenarioSession): RelayMatch {
  if (draft.sessionId !== session.id || draft.branchId !== session.currentBranch) return 'stale';
  if (session.state.time < draft.firstIssuedTime - 1e-9) return 'stale';
  const firstIndex = session.actions.findIndex((action) => action.id === draft.firstThrowCommandId);
  if (firstIndex < 0) return 'stale';
  if (session.actions.slice(firstIndex + 1).some((action) => action.kind === 'throw')) return 'stale';
  if (session.state.throw) return 'notReady';
  if (session.state.ballOwner !== draft.relayFielderId) return 'stale';
  if (session.state.pauseReason !== 'throwComplete') return 'notReady';
  return 'awaitingSecond';
}

/** 跨 session/branch、回退或读档后草稿必须失效。 */
export function isRelayDraftForSession(draft: RelayDraft, session: ScenarioSession): boolean {
  return draft.sessionId === session.id && draft.branchId === session.currentBranch;
}

export interface RelaySecondTarget {
  readonly receiverId: string;
  readonly receivePoint: Vec2;
  readonly targetBase: RelayTargetBase;
}

/**
 * 解析第二段的真实目标。默认执行草稿锁定的队员与位置；
 * 暂停后用户手动改选了最终目标时，可由调用方传入新选择覆盖。
 */
export function resolveRelaySecond(
  draft: RelayDraft,
  session: ScenarioSession,
  override?: { readonly receiverId?: string; readonly receivePoint?: Vec2; readonly targetBase?: RelayTargetBase },
): RelaySecondTarget {
  const match = matchRelayCompletion(draft, session);
  if (match === 'stale') {
    throw new RangeError('接应计划已失效：首段球权已改变或已有其他传球，请取消后重新安排。');
  }
  if (match === 'notReady') {
    throw new RangeError('首段尚未接稳或有传球进行中，暂不能继续第二段。');
  }
  const receiverId = override?.receiverId ?? draft.targetFielderId;
  const receivePoint = override?.receivePoint ?? draft.finalPoint;
  const targetBase = override?.targetBase ?? draft.targetBase;
  const receiver = session.state.fielders.find((fielder) => fielder.id === receiverId);
  if (!receiver) throw new RangeError(`接应计划的目标队员 ${receiverId} 已不存在。`);
  if (receiverId === session.state.ballOwner) throw new RangeError('目标队员是当前持球者，收球即回传无效，请改选其他队员。');
  if (!Number.isFinite(receivePoint.x) || !Number.isFinite(receivePoint.y)) {
    throw new RangeError('接应计划的目标位置非法。');
  }
  return { receiverId, receivePoint: { x: receivePoint.x, y: receivePoint.y }, targetBase };
}

/** 首段完成后用户手动改最终目标：保留首段身份，只更新锁定目标。 */
export function retargetRelayDraft(
  draft: RelayDraft,
  session: ScenarioSession,
  next: { readonly receiverId: string; readonly receivePoint: Vec2; readonly targetBase: RelayTargetBase },
): RelayDraft {
  if (matchRelayCompletion(draft, session) !== 'awaitingSecond') {
    throw new RangeError('首段尚未接稳或计划已失效，不能修改最终目标。');
  }
  if (next.receiverId === session.state.ballOwner) throw new RangeError('目标队员是当前持球者，请改选其他队员。');
  if (!session.state.fielders.some((fielder) => fielder.id === next.receiverId)) {
    throw new RangeError(`找不到目标队员：${next.receiverId}`);
  }
  return { ...draft, targetFielderId: next.receiverId, finalPoint: { x: next.receivePoint.x, y: next.receivePoint.y }, targetBase: next.targetBase };
}

/** 界面目标卡：接应计划存在时以锁定的最终点为准，避免“目标位置请选择”与继续按钮不一致。 */
export function relayFinalPoint(draft: RelayDraft | null, fallback: Vec2 | null): Vec2 | null {
  return draft ? draft.finalPoint : fallback;
}

export function relayTargetBaseAt(point: Vec2 | null, bases: Record<RelayTargetBase, Vec2>, fallback: RelayTargetBase): RelayTargetBase {
  if (!point) return fallback;
  return (Object.keys(bases) as RelayTargetBase[]).find((base) => distance(bases[base], point) < 0.01) ?? fallback;
}

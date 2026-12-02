// 传球指令卡草稿：只保存 UI 临时接力计划，不进入存档。
import type { Vec2 } from '../domain/geometry';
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

/** 第二段只在该草稿的首段完成、且球权确为中转者时可用。 */
export function matchRelayCompletion(draft: RelayDraft, session: ScenarioSession): RelayMatch {
  if (draft.sessionId !== session.id || draft.branchId !== session.currentBranch) return 'stale';
  if (session.state.time < draft.firstIssuedTime - 1e-9) return 'stale';
  if (session.state.throw || session.state.ballOwner !== draft.relayFielderId) return 'notReady';
  if (session.state.pauseReason !== 'throwComplete') return 'notReady';
  if (session.actions.length === 0) return 'notReady';
  const lastThrow = [...session.actions].reverse().find((action) => action.kind === 'throw');
  if (!lastThrow || lastThrow.id !== draft.firstThrowCommandId) return 'notReady';
  return 'awaitingSecond';
}

/** 跨 session/branch、回退或读档后草稿必须失效。 */
export function isRelayDraftForSession(draft: RelayDraft, session: ScenarioSession): boolean {
  return draft.sessionId === session.id && draft.branchId === session.currentBranch;
}

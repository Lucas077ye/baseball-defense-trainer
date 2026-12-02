// 会话持久化（M4-B3）：完整 session JSON（单一状态以既有单 state codec 重建）与本地仓储。
//
// 根：{ schemaVersion, engineVersion, scenario }
// scenario：id/name/mode/outs/strikes/setup/simConfig/initial/state/status/currentBranch/
//           branches/snapshots/events。
// 不同 engine 只提供 inspectSession 只读元信息，decodeSession 拒绝继续。

import { decodeState, encodeState, ENGINE_VERSION, SCHEMA_VERSION } from '../storage/codec';
import { validateSimConfig, type SimConfig } from '../domain/config';
import type { AdvanceState } from '../simulation/advance';
import { validateSetup, type SetupState } from './setup';
import { fingerprintOf, type ActionRecord } from './scenario';
import type {
  BranchRecord,
  PauseSnapshot,
  ScenarioEvent,
  ScenarioSession,
  ScenarioStatus,
} from './scenario';

export const SESSION_SCHEMA_VERSION = 2;
export const SESSION_ENGINE_VERSION = '0.1.0-b3';
const STATE_ENGINE_VERSION = ENGINE_VERSION;

export interface SessionBundle {
  readonly schemaVersion: number;
  readonly engineVersion: string;
  readonly scenario: unknown;
}

export interface SessionMeta {
  readonly schemaVersion: number;
  readonly engineVersion: string;
  readonly compatible: boolean;
  readonly readOnly: boolean;
  readonly id: string;
  readonly name: string;
  readonly mode: string;
  readonly branches: readonly string[];
}

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_ARRAY = 5000;

export function encodeSession(session: ScenarioSession): SessionBundle {
  const paths: unknown[] = [];
  const pathIndex = new Map<string, number>();
  const balls: unknown[] = [];
  const ballIndex = new Map<string, number>();
  const states: unknown[] = [];
  const stateIndex = new Map<string, number>();

  const encodeStateForSession = (state: ScenarioSession['state']): unknown => {
    const encoded = encodeState(state).state as unknown;
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (value === null || typeof value !== 'object') return value;
      const record = value as Record<string, unknown>;
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(record)) {
        if (key === 'ball' && item !== null && typeof item === 'object') {
          const ballKey = JSON.stringify(item);
          let index = ballIndex.get(ballKey);
          if (index === undefined) {
            index = balls.length;
            balls.push(item);
            ballIndex.set(ballKey, index);
          }
          output[key] = { __ballRef: index };
        } else if (key === 'path' && item !== null && typeof item === 'object') {
          const pathKey = JSON.stringify(item);
          let index = pathIndex.get(pathKey);
          if (index === undefined) {
            index = paths.length;
            paths.push(item);
            pathIndex.set(pathKey, index);
          }
          output[key] = { __pathRef: index };
        } else {
          output[key] = walk(item);
        }
      }
      return output;
    };
    return walk(encoded);
  };

  const internState = (state: ScenarioSession['state']): unknown => {
    const encoded = encodeStateForSession(state);
    const key = JSON.stringify(encoded);
    const existing = stateIndex.get(key);
    if (existing !== undefined) return { __stateRef: existing };
    const index = states.length;
    states.push(encoded);
    stateIndex.set(key, index);
    return { __stateRef: index };
  };

  const snapshots: Record<string, unknown> = {};
  for (const [id, snapshot] of Object.entries(session.snapshots)) {
    snapshots[id] = { ...snapshot, state: internState(snapshot.state) };
  }
  const branches: Record<string, unknown> = {};
  for (const [id, branch] of Object.entries(session.branches)) {
    branches[id] = {
      ...branch,
      state: internState(branch.state),
      initial: branch.initial ? internState(branch.initial) : undefined,
    };
  }
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    engineVersion: SESSION_ENGINE_VERSION,
    scenario: {
      id: session.id,
      name: session.name,
      mode: session.mode,
      outs: session.situation.outs,
      strikes: session.situation.strikes,
      setup: session.setup ?? null,
      simConfig: session.config.sim,
      curveBandwidth: session.config.curveBandwidth,
      initial: internState(session.initial),
      state: internState(session.state),
      status: session.status,
      endReason: session.endReason,
      currentBranch: session.currentBranch,
      initialFingerprint: session.initialFingerprint,
      branches,
      snapshots,
      events: session.events,
      actions: session.actions,
      pathPool: paths,
      ballPool: balls,
      statePool: states,
    },
  };
}

export function encodeSessionJson(bundle: SessionBundle): string {
  const text = JSON.stringify(bundle, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new RangeError('会话包含非有限数字');
    }
    return value;
  });
  if (utf8Bytes(text) > MAX_BYTES) throw new RangeError('会话超过 10 MB（UTF-8）');
  return text;
}

export function decodeSessionJson(text: string): ScenarioSession {
  if (typeof text !== 'string') throw new RangeError('会话必须是字符串');
  if (utf8Bytes(text) > MAX_BYTES) throw new RangeError('会话超过 10 MB（UTF-8）');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new RangeError('会话不是合法 JSON');
  }
  return decodeSession(parsed);
}

function resolveSessionRefs(scenario: Record<string, unknown>): Record<string, unknown> {
  const pathPool = scenario.pathPool;
  const statePool = scenario.statePool;
  const ballPool = scenario.ballPool;
  if (pathPool === undefined && statePool === undefined && ballPool === undefined) return scenario;
  if (ballPool !== undefined && !Array.isArray(ballPool)) throw new RangeError('ballPool 非法');
  if ((ballPool?.length ?? 0) > MAX_ARRAY) throw new RangeError('会话池数组过大');
  if (pathPool !== undefined && !Array.isArray(pathPool)) throw new RangeError('pathPool 非法');
  if (statePool !== undefined && !Array.isArray(statePool)) throw new RangeError('statePool 非法');
  if ((pathPool?.length ?? 0) > MAX_ARRAY || (statePool?.length ?? 0) > MAX_ARRAY) {
    throw new RangeError('会话池数组过大');
  }
  let expansionBudget = 0;
  const pathCache = new Map<number, unknown>();
  const ballCache = new Map<number, unknown>();
  const stateCache = new Map<number, unknown>();
  const pathInProgress = new Set<number>();
  const ballInProgress = new Set<number>();
  const stateInProgress = new Set<number>();
  const singleRef = (record: Record<string, unknown>, key: string, pool: unknown[] | undefined): number | null => {
    if (!(key in record)) return null;
    if (!pool) throw new RangeError(`${key} 缺少对应池`);
    if (Object.keys(record).length !== 1) throw new RangeError(`${key} 引用对象必须只有一个字段`);
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= pool.length) {
      throw new RangeError(`${key} 引用非法`);
    }
    return value;
  };
  const consume = () => {
    expansionBudget += 1;
    if (expansionBudget > MAX_NODES * 2) throw new RangeError('会话展开节点过多');
  };
  const resolvePaths = (value: unknown): unknown => {
    consume();
    if (Array.isArray(value)) return value.map(resolvePaths);
    if (value === null || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const stateRef = singleRef(record, '__stateRef', undefined);
    if (stateRef !== null) throw new RangeError('非法嵌套状态引用');
    const pathRef = singleRef(record, '__pathRef', pathPool);
    if (pathRef !== null) {
      if (pathInProgress.has(pathRef)) throw new RangeError('路径池存在循环引用');
      const cached = pathCache.get(pathRef);
      if (cached !== undefined) return cached;
      pathInProgress.add(pathRef);
      const resolvedPath = resolvePaths((pathPool as unknown[])[pathRef]);
      pathInProgress.delete(pathRef);
      pathCache.set(pathRef, resolvedPath);
      return resolvedPath;
    }
    const ballRef = singleRef(record, '__ballRef', ballPool);
    if (ballRef !== null) {
      if (ballInProgress.has(ballRef)) throw new RangeError('球池存在循环引用');
      const cached = ballCache.get(ballRef);
      if (cached !== undefined) return cached;
      ballInProgress.add(ballRef);
      const resolvedBall = resolvePaths((ballPool as unknown[])[ballRef]);
      ballInProgress.delete(ballRef);
      ballCache.set(ballRef, resolvedBall);
      return resolvedBall;
    }
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) output[key] = resolvePaths(item);
    return output;
  };
  const resolveState = (value: unknown): unknown => {
    const stateRef = value !== null && typeof value === 'object' ? singleRef(value as Record<string, unknown>, '__stateRef', statePool) : null;
    if (stateRef !== null) {
      const index = stateRef;
      if (stateInProgress.has(index)) throw new RangeError('状态池存在循环引用');
      const cached = stateCache.get(index);
      if (cached !== undefined) return cached;
      stateInProgress.add(index);
      const pooled = (statePool as unknown[])[index];
      if (pooled !== null && typeof pooled === 'object' && '__stateRef' in (pooled as Record<string, unknown>)) {
        throw new RangeError('状态池存在循环引用');
      }
      const resolvedPooled = resolvePaths(pooled);
      stateInProgress.delete(index);
      stateCache.set(index, resolvedPooled);
      return resolvedPooled;
    }
    return resolvePaths(value);
  };
  const resolved: Record<string, unknown> = { ...scenario, state: resolveState(scenario.state), initial: resolveState(scenario.initial) };
  for (const key of ['snapshots', 'branches'] as const) {
    const source = scenario[key];
    if (source === null || typeof source !== 'object') continue;
    const copy: Record<string, unknown> = {};
    for (const [id, item] of Object.entries(source as Record<string, unknown>)) {
      if (item === null || typeof item !== 'object') { copy[id] = item; continue; }
      const entry = { ...(item as Record<string, unknown>) };
      if ('state' in entry) entry.state = resolveState(entry.state);
      if ('initial' in entry) entry.initial = resolveState(entry.initial);
      copy[id] = entry;
    }
    resolved[key] = copy;
  }
  return resolved;
}

export function decodeSession(bundle: unknown): ScenarioSession {
  const raw = requireObject(bundle, 'bundle');
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) {
    throw new RangeError(`未知 session schema：${String(raw.schemaVersion)}`);
  }
  if (raw.engineVersion !== SESSION_ENGINE_VERSION) {
    throw new RangeError(`会话引擎版本不兼容（只读）：${String(raw.engineVersion)}`);
  }
  let scenario = requireObject(raw.scenario, 'scenario');
  nodeBudget = 0;
  decodedStateCache = new WeakMap();
  guardDepth(scenario, 0);
  scenario = resolveSessionRefs(scenario);

  const setup = scenario.setup === null ? undefined : parseSetup(scenario.setup);
  const simConfig = parseSimConfig(scenario.simConfig);
  const state = parseState(scenario.state, 'scenario.state');
  const initial = parseState(scenario.initial, 'scenario.initial');
  const outs = integer(scenario.outs, 'outs', 0, 3);
  const strikes = integer(scenario.strikes, 'strikes', 0, 2);
  const mode = scenario.mode;
  if (mode !== 'hit' && mode !== 'steal' && mode !== 'pickoff') throw new RangeError('会话模式非法');
  if (!setup) throw new RangeError('会话缺少准备 Setup');
  if (setup.mode !== mode) throw new RangeError('Setup 模式与会话模式不一致');

  const snapshots = parseSnapshots(scenario.snapshots);
  const branches = parseBranches(scenario.branches, snapshots);
  const currentBranch = requireString(scenario.currentBranch, 'currentBranch');
  const branch = branches[currentBranch];
  if (!branch) throw new RangeError(`当前分支不存在：${currentBranch}`);
  const status = requireStatus(scenario.status);
  const endReason = parseEndReason(scenario.endReason);

  if (status === 'running' && state.paused) throw new RangeError('running 状态不能是 paused');
  if ((status === 'paused' || status === 'setup') && !state.paused) throw new RangeError('paused/setup 状态必须暂停');
  if (outs === 3 && status !== 'ended') throw new RangeError('outs=3 必须是 ended');
  if (status === 'ended' && endReason === 'thirdOut' && outs !== 3) {
    throw new RangeError('thirdOut 必须对应 outs=3');
  }
  if (status !== 'ended' && endReason !== null) throw new RangeError('非 ended 不能有结束原因');
  if (status === 'ended' && endReason === null) throw new RangeError('ended 必须记录结束原因');
  if (json(state) !== json(branch.state)) throw new RangeError('顶层状态与当前分支不一致');

  const events = parseEvents(scenario.events);
  const actions = parseActions(scenario.actions);
  if (json(events) !== json(branch.events)) throw new RangeError('顶层事件与当前分支不一致');
  if (branch.situation.outs !== outs || branch.situation.strikes !== strikes) {
    throw new RangeError('顶层局面与当前分支不一致');
  }
  if (branch.status !== status) throw new RangeError('顶层状态与当前分支不一致');
  const initialSituation = (() => {
    const current = branches[currentBranch] ?? branches.main ?? branches[session_initialBranch(branches)];
    const snapshotId = current.snapshotIds[0];
    return snapshots[snapshotId]?.situation ?? { outs, strikes };
  })();
  const expectedFingerprint = fingerprintOf(
    mode,
    initialSituation,
    {
      sim: scenario.simConfig as SimConfig,
      curveBandwidth: number(scenario.curveBandwidth, 'curveBandwidth'),
    },
    initial,
  );
  if (requireString(scenario.initialFingerprint, 'initialFingerprint') !== expectedFingerprint) {
    throw new RangeError('初始指纹与内容不一致');
  }
  const session: ScenarioSession = {
    id: requireString(scenario.id, 'id'),
    name: requireString(scenario.name, 'name'),
    mode,
    situation: { outs, strikes },
    config: { sim: simConfig, curveBandwidth: number(scenario.curveBandwidth, 'curveBandwidth') },
    initial,
    initialFingerprint: String(scenario.initialFingerprint),
    setup,
    snapshots,
    branches,
    currentBranch,
    state,
    status,
    endReason,
    events,
    actions,
  };
  validateSessionRefs(session);
  return session;
}

export function inspectSession(bundle: unknown): SessionMeta {
  const raw = requireObject(bundle, 'bundle');
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) {
    throw new RangeError(`未知 session schema：${String(raw.schemaVersion)}`);
  }
  let scenario = requireObject(raw.scenario, 'scenario');
  const engineVersion = raw.engineVersion;
  if (typeof engineVersion !== 'string') throw new RangeError('engineVersion 非法');
  const compatible = engineVersion === SESSION_ENGINE_VERSION;
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    engineVersion,
    compatible,
    readOnly: !compatible,
    id: requireString(scenario.id, 'id'),
    name: requireString(scenario.name, 'name'),
    mode: String(scenario.mode),
    branches: Object.keys(requireObject(scenario.branches, 'branches')),
  };
}

// ---------------------------------------------------------------- validation

function validateSessionRefs(session: ScenarioSession): void {
  const snapshotIds = new Set(Object.keys(session.snapshots));
  const branches = session.branches;
  for (const [id, branch] of Object.entries(branches)) {
    if (branch.id !== id) throw new RangeError(`分支键与 id 不一致：${id}`);
    if (branch.parentBranchId !== null) {
      if (!branches[branch.parentBranchId]) throw new RangeError(`父分支不存在：${branch.parentBranchId}`);
    }
    const seen = new Set<string>([id]);
    let parent = branch.parentBranchId;
    while (parent !== null) {
      if (seen.has(parent)) throw new RangeError('分支 parent 存在循环');
      seen.add(parent);
      const next = branches[parent];
      if (!next) throw new RangeError(`父分支不存在：${parent}`);
      parent = next.parentBranchId;
    }
    for (const snapshotId of branch.snapshotIds) {
      if (!snapshotIds.has(snapshotId)) throw new RangeError(`分支引用不存在快照：${snapshotId}`);
    }
    if (branch.status === 'running' && branch.state.paused) throw new RangeError('分支 running 但状态暂停');
    if ((branch.status === 'paused' || branch.status === 'setup') && !branch.state.paused) {
      throw new RangeError('分支 paused/setup 但状态未暂停');
    }
    if (branch.actions.length !== new Set(branch.actions.map((action) => action.id)).size) {
      throw new RangeError('分支 action id 重复');
    }
    if (branch.eventIds.length !== branch.events.length) {
      throw new RangeError('分支 eventIds 与事件数量不一致');
    }
    for (let index = 0; index < branch.eventIds.length; index += 1) {
      if (branch.eventIds[index] !== branch.events[index].id) {
        throw new RangeError('分支 eventIds 与事件顺序不一致');
      }
    }
  }
  for (const [id, snapshot] of Object.entries(session.snapshots)) {
    if (snapshot.id !== id) throw new RangeError(`快照键与 id 不一致：${id}`);
    const branch = branches[snapshot.branchId];
    if (!branch) throw new RangeError(`快照来源分支不存在：${snapshot.branchId}`);
    if (snapshot.eventCursor < 0 || snapshot.eventCursor > branch.events.length) {
      throw new RangeError('快照 eventCursor 超出分支事件范围');
    }
    if (snapshot.actionCursor < 0 || snapshot.actionCursor > branch.actions.length) {
      throw new RangeError('快照 actionCursor 超出分支 action 范围');
    }
    if (!branch.snapshotIds.includes(id)) throw new RangeError('快照未被其分支引用');
    if (snapshot.status === 'running' && snapshot.state.paused) throw new RangeError('快照 running 但状态暂停');
    if ((snapshot.status === 'paused' || snapshot.status === 'setup') && !snapshot.state.paused) {
      throw new RangeError('快照 paused/setup 但状态未暂停');
    }
    if (snapshot.status === 'ended') {
      if (snapshot.endReason === null) throw new RangeError('ended 快照缺少结束原因');
      if (snapshot.endReason === 'thirdOut' && snapshot.situation.outs !== 3) {
        throw new RangeError('thirdOut 快照必须 outs=3');
      }
    } else if (snapshot.endReason !== null) {
      throw new RangeError('非 ended 快照不能有结束原因');
    }
  }
  const situation = session.situation;
  if (situation.outs === 3 && session.status !== 'ended') throw new RangeError('outs=3 必须是 ended');
  if (session.status !== 'ended' && session.endReason !== null) throw new RangeError('非 ended 不能有结束原因');
  if (session.status === 'ended' && session.endReason === null) throw new RangeError('ended 缺少结束原因');
  if (session.endReason === 'thirdOut' && situation.outs !== 3) throw new RangeError('thirdOut 必须 outs=3');
}

function parseSetup(value: unknown): SetupState {
  if (value === null || typeof value !== 'object') throw new RangeError('Setup 不是对象');
  const setup = value as SetupState;
  const normalized = { ...setup, batterRoute: setup.batterRoute ?? 'direct' } as SetupState;
  validateSetup(normalized);
  return normalized;
}

function parseSimConfig(value: unknown): SimConfig {
  if (value === null || typeof value !== 'object') throw new RangeError('simConfig 不是对象');
  validateSimConfig(value as SimConfig);
  return value as SimConfig;
}

function parseState(value: unknown, label: string): AdvanceState {
  if (value !== null && typeof value === 'object') {
    const cached = decodedStateCache.get(value);
    if (cached) return cached;
  }
  try {
    const decoded = decodeState({ schemaVersion: SCHEMA_VERSION, engineVersion: STATE_ENGINE_VERSION, state: value });
    if (value !== null && typeof value === 'object') decodedStateCache.set(value, decoded);
    return decoded;
  } catch (error) {
    throw new RangeError(`${label} 非法：${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseSnapshots(value: unknown): Record<string, PauseSnapshot> {
  const record = requireObject(value, 'snapshots');
  const result: Record<string, PauseSnapshot> = {};
  for (const [id, raw] of Object.entries(record)) {
    const snapshot = requireObject(raw, `snapshot ${id}`);
    result[id] = {
      id: requireString(snapshot.id, 'snapshot.id'),
      branchId: requireString(snapshot.branchId, 'snapshot.branchId'),
      state: parseState(snapshot.state, `snapshot ${id}.state`),
      situation: {
        outs: integer((snapshot.situation as Record<string, unknown>)?.outs, 'outs', 0, 3),
        strikes: integer((snapshot.situation as Record<string, unknown>)?.strikes, 'strikes', 0, 2),
      },
      status: requireStatus(snapshot.status),
      endReason: parseEndReason(snapshot.endReason),
      eventCursor: integer(snapshot.eventCursor, 'eventCursor', 0, Number.MAX_SAFE_INTEGER),
      actionCursor: integer(snapshot.actionCursor, 'actionCursor', 0, Number.MAX_SAFE_INTEGER),
    };
  }
  return result;
}

function parseBranches(
  value: unknown,
  snapshots: Record<string, PauseSnapshot>,
): Record<string, BranchRecord> {
  const record = requireObject(value, 'branches');
  const result: Record<string, BranchRecord> = {};
  for (const [id, raw] of Object.entries(record)) {
    const branch = requireObject(raw, `branch ${id}`);
    result[id] = {
      id: requireString(branch.id, 'branch.id'),
      name: requireString(branch.name, 'branch.name'),
      parentBranchId: branch.parentBranchId === null ? null : String(branch.parentBranchId),
      forkSnapshotId: branch.forkSnapshotId === null ? null : String(branch.forkSnapshotId),
      initialFingerprint: requireString(branch.initialFingerprint, 'branch.initialFingerprint'),
      snapshotIds: stringArray(branch.snapshotIds, 'snapshotIds'),
      eventIds: stringArray(branch.eventIds, 'eventIds'),
      state: parseState(branch.state, `branch ${id}.state`),
      situation: {
        outs: integer((branch.situation as Record<string, unknown>)?.outs, 'outs', 0, 3),
        strikes: integer((branch.situation as Record<string, unknown>)?.strikes, 'strikes', 0, 2),
      },
      status: requireStatus(branch.status),
      endReason: parseEndReason(branch.endReason),
      events: parseEvents(branch.events),
      actions: parseActions(branch.actions),
      config: branch.config === undefined ? undefined : {
        sim: parseSimConfig((branch.config as Record<string, unknown>).sim),
        curveBandwidth: number((branch.config as Record<string, unknown>).curveBandwidth, 'branch.curveBandwidth'),
      },
      initial: branch.initial === undefined ? undefined : parseState(branch.initial, `branch ${id}.initial`),
      setup: branch.setup === undefined || branch.setup === null ? undefined : parseSetup(branch.setup),
    };
    const fork = result[id].forkSnapshotId;
    if (fork !== null && !snapshots[fork]) throw new RangeError(`forkSnapshotId 不存在：${fork}`);
  }
  return result;
}

function parseActions(value: unknown): ActionRecord[] {
  const items = array(value, 'actions');
  return items.map((item, index) => {
    const action = requireObject(item, 'actions[' + index + ']');
    return {
      id: requireString(action.id, 'action.id'),
      time: number(action.time, 'action.time'),
      kind: requireString(action.kind, 'action.kind'),
      payload: requireObject(action.payload, 'action.payload'),
    };
  });
}

function parseEndReason(value: unknown): 'thirdOut' | 'manual' | null {
  if (value === null) return null;
  if (value !== 'thirdOut' && value !== 'manual') throw new RangeError('结束原因非法');
  return value;
}

function parseEvents(value: unknown): ScenarioEvent[] {
  const items = array(value, 'events');
  return items.map((item, index) => {
    const event = requireObject(item, `events[${index}]`);
    return {
      id: String(event.id),
      kind: String(event.kind),
      time: number(event.time, 'event.time'),
      entityId: String(event.entityId),
      commandId: String(event.commandId),
    };
  });
}

// ---------------------------------------------------------------- repository

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type StorageFailureKind = 'quota' | 'security' | 'corrupt' | 'io';

export class SessionStorageError extends Error {
  readonly kind: StorageFailureKind;
  constructor(kind: StorageFailureKind, message: string) {
    super(message);
    this.name = 'SessionStorageError';
    this.kind = kind;
  }
}

export interface RepositoryDeps {
  readonly idFactory: () => string;
  readonly timeFactory: () => string;
}

const REPO_NAMESPACE = 'baseball-tactics:v1:sessions';

export class SessionRepository {
  private readonly storage: StorageLike;
  private readonly deps: RepositoryDeps;

  constructor(storage: StorageLike, deps: RepositoryDeps) {
    this.storage = storage;
    this.deps = deps;
  }

  private key(id: string): string {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new SessionStorageError('corrupt', `会话 id 非法：${id}`);
    return `${REPO_NAMESPACE}:${id}`;
  }

  private guard<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof SessionStorageError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const lower = message.toLowerCase();
      if (lower.includes('quota') || lower.includes('space')) {
        throw new SessionStorageError('quota', '存储空间不足：' + message);
      }
      if (lower.includes('security') || lower.includes('denied') || lower.includes('permission')) {
        throw new SessionStorageError('security', '存储无权限：' + message);
      }
      throw new SessionStorageError('io', '存储失败：' + message);
    }
  }

  save(session: ScenarioSession): void {
    const json = encodeSessionJson(encodeSession(session));
    decodeSessionJson(json);
    this.guard(() => this.storage.setItem(this.key(session.id), json));
  }

  open(id: string): ScenarioSession {
    const json = this.guard(() => this.storage.getItem(this.key(id)));
    if (json === null) throw new SessionStorageError('corrupt', `会话不存在：${id}`);
    try {
      return decodeSessionJson(json);
    } catch (error) {
      throw new SessionStorageError('corrupt', '会话损坏：' + (error instanceof Error ? error.message : String(error)));
    }
  }

  list(): { id: string; name: string }[] {
    const prefix = `${REPO_NAMESPACE}:`;
    const result: { id: string; name: string }[] = [];
    const length = this.guard(() => this.storage.length);
    for (let index = 0; index < length; index += 1) {
      const key = this.guard(() => this.storage.key(index));
      if (!key || !key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      const raw = this.guard(() => this.storage.getItem(key));
      try {
        const meta = inspectSession(JSON.parse(raw ?? 'null') as unknown);
        result.push({ id, name: meta.name });
      } catch {
        result.push({ id, name: '(损坏)' });
      }
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }

  rename(id: string, name: string): void {
    const session = this.open(id);
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new SessionStorageError('corrupt', '名称不能为空');
    }
    this.save({ ...session, name });
  }

  copy(id: string, name?: string): string {
    const session = this.open(id);
    const newId = this.deps.idFactory();
    if (this.has(newId)) throw new SessionStorageError('corrupt', `会话 id 已存在：${newId}`);
    this.save({ ...session, id: newId, name: name ?? session.name });
    return newId;
  }

  remove(id: string): void {
    this.guard(() => this.storage.removeItem(this.key(id)));
  }

  export(id: string): string {
    return encodeSessionJson(encodeSession(this.open(id)));
  }

  importNew(json: string): string {
    const session = decodeSessionJson(json);
    const newId = this.deps.idFactory();
    if (this.has(newId)) throw new SessionStorageError('corrupt', `会话 id 已存在：${newId}`);
    this.save({ ...session, id: newId });
    return newId;
  }

  has(id: string): boolean {
    return this.guard(() => this.storage.getItem(this.key(id))) !== null;
  }
}

// ---------------------------------------------------------------- helpers

function utf8Bytes(text: string): number {
  return typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new RangeError(`${label} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new RangeError(`${label} 必须是数组`);
  if (value.length > MAX_ARRAY) throw new RangeError(`${label} 过大`);
  return value;
}

function stringArray(value: unknown, label: string): string[] {
  return array(value, label).map((item) => String(item));
}

function session_initialBranch(branches: Record<string, BranchRecord>): string {
  return Object.keys(branches)[0];
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new RangeError(label + ' 必须是非空字符串');
  return value;
}

function requireStatus(value: unknown): ScenarioStatus {
  if (value !== 'setup' && value !== 'running' && value !== 'paused' && value !== 'ended') {
    throw new RangeError('会话状态非法');
  }
  return value;
}

function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`${label} 必须是有限数字`);
  return value;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  const result = number(value, label);
  if (!Number.isInteger(result) || result < min || result > max) {
    throw new RangeError(`${label} 超出范围`);
  }
  return result;
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
let nodeBudget = 0;
let decodedStateCache = new WeakMap<object, import('../simulation/advance').AdvanceState>();
const MAX_NODES = 200000;
function guardDepth(value: unknown, depth: number): void {
  nodeBudget += 1;
  if (nodeBudget > MAX_NODES) throw new RangeError('会话节点数量过大');
  if (depth > MAX_DEPTH) throw new RangeError('会话嵌套过深');
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) throw new RangeError('会话数组过大');
    for (const item of value) guardDepth(item, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN.has(key)) throw new RangeError('会话包含非法字段：' + key);
    guardDepth(item, depth + 1);
  }
}

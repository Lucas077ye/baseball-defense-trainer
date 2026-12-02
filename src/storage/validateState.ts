import {validateAutoRun} from '../simulation/autoRunState';
import {validateFakeReadDelay} from '../simulation/fakeRead';
import {validateThrowExtras,type ThrowConfig} from '../domain/config';
import {validateRunProfile,type RunProfile} from '../simulation/runMotion';
// 存档状态逐字段校验（M4-B1）：decode 的唯一校验入口。
//
// 原则：不补默认、不改变合法输入、返回原对象；任何缺失/错类型/越界/悬空引用/互斥冲突
// 都以 RangeError 拒绝。九人守备只在此存档边界强制（模拟内部允许少人 fixture）。

import type {
  AdvanceState,
  FielderBody,
  RunnerBody,
  RunnerOutRecord,
  TraveledSegment,
} from '../simulation/advance';
import type { ArcPath } from '../simulation/path';
import { runnerPositionAt } from '../simulation/advance';
import type { PositionId } from '../types';

const POSITIONS: readonly PositionId[] = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'];
const GRID = 0.25;
const REQUIRED = [
  'time', 'paused', 'field', 'ball', 'runners', 'fielders', 'throw', 'receivedThrow',
  'recovery', 'pendingCatch', 'ballOwner', 'pauseReason', 'planEpoch', 'planPending',
  'planUpdates', 'throwConfig', 'curveBandwidth', 'pitch', 'pitchConfig', 'pitchReady',
  'reportedEvents', 'commandSeq', 'commandLog', 'catchConfig', 'excludedCatch', 'lastCatch',
  'primaryOverride',
] as const;

const PAUSE_REASONS = new Set([
  'runnerArrived', 'runnerPassedBase', 'fielderArrived', 'ballStopped', 'boundary',
  'autoOut', 'catchChoice', 'catchComplete', 'catchDropped', 'recoveryComplete', 'throwComplete',
  'pitchCaught', 'manual', 'noAction', 'paused',
]);

export function validateState(state: AdvanceState): AdvanceState {
  const record = state as unknown as Record<string, unknown>;
  for (const key of REQUIRED) {
    if (!(key in record)) throw new RangeError(`state 缺少字段：${key}`);
  }

  validateAutoRun(record.autoRun);
  const time = number(record.time, 'time', 0);
  boolean(record.paused, 'paused');
  boolean(record.receivedThrow, 'receivedThrow');
  boolean(record.pitchReady, 'pitchReady');
  if (record.pauseReason !== null) {
    if (typeof record.pauseReason !== 'string' || !PAUSE_REASONS.has(record.pauseReason)) {
      throw new RangeError(`非法暂停原因：${String(record.pauseReason)}`);
    }
  }

  if(record.buntDefense!==undefined){const b=object(record.buntDefense,'buntDefense');validateFakeReadDelay(b.readDelay);if(b.play!==undefined&&!['wheel','fakeHit','fakeTake'].includes(String(b.play)))throw new RangeError('触击预案非法');if(integer(b.outs,'触击出局数',0)>2)throw new RangeError('触击出局数非法');const occupied=array(b.occupied,'触击占垒');if(occupied.length>3||new Set(occupied).size!==occupied.length||occupied.some(x=>!['first','second','third'].includes(String(x))))throw new RangeError('触击占垒非法');}
  if(record.rules!==undefined){
    const rules=object(record.rules,'rules');boolean(rules.enabled,'rules.enabled');boolean(rules.caughtAir,'rules.caughtAir');
    if(!['hit','steal','pickoff'].includes(String(rules.mode)))throw new RangeError('规则模式非法');
    for(const key of ['origins','forces','retouch'])for(const base of Object.values(object(rules[key],key)))if(!['home','first','second','third'].includes(String(base)))throw new RangeError('规则垒包非法');
    for(const plan of Object.values(object(rules.flyPlans,'flyPlans')))if(!['observe','tag','advance'].includes(String(plan)))throw new RangeError('高飞策略非法');
    for(const id of array(rules.completedForces,'completedForces'))string(id,'force runner');
    if(rules.chaseRunnerId!==null)string(rules.chaseRunnerId,'chaseRunnerId');
    if(rules.rundownRotations!==undefined){
      for(const [id,value] of Object.entries(object(rules.rundownRotations,'夹杀轮转'))){
        if(!array(record.fielders,'fielders').some(f=>object(f,'fielder').id===id))throw new RangeError('夹杀轮转守备不存在');
        const r=object(value,'夹杀轮转项');
        if(!['first','second','third'].includes(String(r.base))||!['exit','cover'].includes(String(r.phase)))throw new RangeError('夹杀轮转目标或阶段非法');
        point(r.exit,'夹杀退出点');number(r.releaseTime,'夹杀释放时间',0);
      }
    }
    if(rules.pendingOut!==null){const out=object(rules.pendingOut,'pendingOut');string(out.runnerId,'out.runnerId');string(out.fielderId,'out.fielderId');if(!['force','tag'].includes(String(out.reason)))throw new RangeError('自动出局原因非法');}
  }
  validateField(record.field);
  const baseDistance = (record.field as { baseDistance: number }).baseDistance;

  const fielders = validateFielders(record.fielders);
  const runners = validateRunners(record.runners);
  const outRunners = validateOutRunners(record.outRunners, time);

  const fielderIds = new Set(fielders.map((fielder) => fielder.id));
  const ids = new Set<string>();
  for (const item of [...runners, ...fielders]) {
    if (ids.has(item.id)) throw new RangeError(`重复实体 id：${item.id}`);
    ids.add(item.id);
  }

  if (record.ball !== null) validateBall(record.ball);
  if (record.throw !== null) validateThrow(record.throw, fielderIds);
  if (record.pitch !== null) validatePitch(record.pitch, fielderIds);
  if (record.recovery !== null) validateRecovery(record.recovery, fielderIds);
  if (record.pendingCatch !== null) validatePendingCatch(record.pendingCatch, fielderIds);
  if (record.lastCatch !== null) validateLastCatch(record.lastCatch, fielderIds);

  const ballOwner = record.ballOwner === null ? null : string(record.ballOwner, 'ballOwner');
  if (ballOwner !== null && record.ball === null) {
    throw new RangeError('有持球者但缺少球对象');
  }
  if (ballOwner !== null && !fielderIds.has(ballOwner)) {
    throw new RangeError(`持球者不存在：${ballOwner}`);
  }
  if (record.primaryOverride !== null) {
    const override = string(record.primaryOverride, 'primaryOverride');
    if (!fielderIds.has(override)) throw new RangeError('primaryOverride 不存在');
  }

  validateThrowConfig(record.throwConfig);
  validatePitchConfig(record.pitchConfig);
  validateCatchConfig(record.catchConfig);
  const bandwidth = number(record.curveBandwidth, 'curveBandwidth', 0);
  inRange(bandwidth, 0.1 * baseDistance, 0.5 * baseDistance, 'curveBandwidth');

  const commandLog = stringArray(record.commandLog, 'commandLog');
  const reportedEvents = stringArray(record.reportedEvents, 'reportedEvents');
  const excludedCatch = stringArray(record.excludedCatch, 'excludedCatch');
  if (new Set(commandLog).size !== commandLog.length) throw new RangeError('commandLog 有重复 id');
  if (new Set(reportedEvents).size !== reportedEvents.length) throw new RangeError('reportedEvents 有重复 id');
  for (const id of excludedCatch) {
    if (!fielderIds.has(id)) throw new RangeError(`excludedCatch 引用不存在：${id}`);
  }

  integer(record.commandSeq, 'commandSeq', 0);
  const planEpoch = integer(record.planEpoch, 'planEpoch', 0);
  const planPending = boolean(record.planPending, 'planPending');
  integer(record.planUpdates, 'planUpdates', 0);
  if (time < planEpoch * GRID - 1e-9) throw new RangeError('planEpoch 超前于 time');
  if (planPending && Math.abs(time - (planEpoch + 1) * GRID) > 1e-9) {
    throw new RangeError('planPending 应位于下一网格时刻');
  }
  // 允许投球/传球期间暂停规划导致的网格滞后，但不得超过 1 s；planPending 必须位于下一网格。
  if (time - planEpoch * GRID > 1 + 1e-9) {
    throw new RangeError(`planEpoch 落后 time 超过 1 s：time=${time}, epoch=${planEpoch}`);
  }

  // 阶段互斥
  assertExclusive(record, ballOwner, fielderIds);
  const activeIds = new Set(runners.map((runner) => runner.id));
  const outIds = new Set<string>();
  for (const out of outRunners) {
    if (activeIds.has(out.runnerId)) throw new RangeError('出局跑者仍在活动列表');
    if (outIds.has(out.runnerId)) throw new RangeError('出局跑者重复');
    outIds.add(out.runnerId);
  }
  for (const runner of runners) validateSegments(runner.traveledSegments);
  for (const runner of runners) validateSegments(runner.rollback);
  for (const runner of runners) if (runner.returnChain) validateSegments(runner.returnChain);

  return state;
}

function assertExclusive(
  record: Record<string, unknown>,
  ballOwner: string | null,
  fielderIds: Set<string>,
): void {
  const hasThrow = record.throw !== null;
  const hasPitch = record.pitch !== null;
  const hasRecovery = record.recovery !== null;
  const hasPending = record.pendingCatch !== null;
  if (hasThrow && hasPitch) throw new RangeError('传球与投球不能同时存在');
  if (hasPitch && ballOwner !== null) throw new RangeError('投球飞行期间不能有人持球');
  if (hasRecovery && (hasThrow || hasPitch)) throw new RangeError('恢复中不能传球或投球');
  if (hasPending && (hasThrow || hasPitch)) throw new RangeError('接球决策与传球/投球冲突');
  if (hasPending) {
    if (ballOwner !== null) throw new RangeError('接球决策期间不能有人持球');
    if (record.paused !== true) throw new RangeError('接球决策必须处于暂停');
    if (record.pauseReason !== 'catchChoice') throw new RangeError('接球决策的暂停原因必须是 catchChoice');
    const pending = record.pendingCatch as Record<string, unknown>;
    const ball = record.ball as Record<string, unknown> | null;
    if (ball === null || pending.ballCommandId !== ball.commandId) {
      throw new RangeError('接球决策的球命令与当前球不一致');
    }
  }
  void hasRecovery;
  if (hasPitch && record.pitchReady === true) throw new RangeError('投球与准备态冲突');
  void fielderIds;
}

function validateRunners(value: unknown): RunnerBody[] {
  const items = array(value, 'runners');
  const seen = new Set<string>();
  return items.map((item, index) => {
    const runner = object(item, `runners[${index}]`);
    const id = string(runner.id, 'runner.id');
    if (seen.has(id)) throw new RangeError(`重复跑者 id：${id}`);
    seen.add(id);
    string(runner.commandId, 'runner.commandId');
    const path = pathValue(runner.path, `runners[${index}].path`);
    const speed = number(runner.speed, 'runner.speed', 0);
    inRange(speed, 0.5, 12, 'runner.speed');
    if(runner.runProfile!==undefined)validateRunProfile(runner.runProfile as RunProfile,speed);
    for (const key of ['traveledSegments', 'rollback', 'returnChain']) {
      if (!(key in runner)) throw new RangeError('跑者缺少 ' + key + ' 字段');
    }
    number(runner.startTime, 'runner.startTime', 0);
    const startProgress = number(runner.startProgress, 'runner.startProgress', 0);
    const limitProgress = number(runner.limitProgress, 'runner.limitProgress', 0);
    inRange(startProgress, 0, path.length, 'runner.startProgress');
    inRange(limitProgress, 0, path.length, 'runner.limitProgress');
    if (runner.direction !== 1 && runner.direction !== -1) throw new RangeError('runner.direction 非法');
    if (runner.command !== 'run' && runner.command !== 'hold') throw new RangeError('runner.command 非法');
    const returning = boolean(runner.returning, 'runner.returning');
    if (returning) {
      const limit = number(runner.returnLimit, 'runner.returnLimit', 0);
      inRange(limit, 0, path.length, 'runner.returnLimit');
      if (runner.returnChain === null) throw new RangeError('返回中缺少 returnChain');
    } else if (runner.returnLimit !== null) {
      throw new RangeError('非返回状态 returnLimit 必须为 null');
    }
    return item as unknown as RunnerBody;
  });
}

function validateOutRunners(value: unknown, stateTime: number): RunnerOutRecord[] {
  if (value === undefined) return [];
  const items = array(value, 'outRunners');
  return items.map((item, index) => {
    const record = object(item, `outRunners[${index}]`);
    if (typeof record.runnerId !== 'string' || record.runnerId.length === 0) {
      throw new RangeError('出局跑者 id 非法');
    }
    if (!['force','tag','catch','appeal'].includes(String(record.reason))) {
      throw new RangeError('出局原因非法');
    }
    const time = number(record.time, `outRunners[${index}].time`);
    if (time < 0) throw new RangeError('出局时刻不能为负');
    const distance = number(record.distance, `outRunners[${index}].distance`);
    if (distance < 0) throw new RangeError('出局距离不能为负');
    const position = record.position as { x?: unknown; y?: unknown } | null;
    if (!position || typeof position.x !== 'number' || typeof position.y !== 'number' || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
      throw new RangeError('出局位置非法');
    }
    if (time > stateTime + 1e-9) throw new RangeError('出局时刻晚于当前状态时刻');
    if (!record.runner) throw new RangeError('出局跑者记录缺少对应 runner');
    const runner = validateRunners([record.runner])[0];
    if (runner.id !== record.runnerId) throw new RangeError('出局跑者 runner.id 不一致');
    const actual = runnerPositionAt(runner, time);
    if (Math.hypot(actual.x - position.x, actual.y - position.y) > 1e-6) {
      throw new RangeError('出局位置与该跑者历史位置不一致');
    }
    return { runnerId: record.runnerId, time, reason: record.reason as RunnerOutRecord['reason'], position: { x: position.x, y: position.y }, runner, distance };
  });
}
function validateFielders(value: unknown): FielderBody[] {
  const items = array(value, 'fielders');
  if (items.length !== POSITIONS.length) {
    throw new RangeError(`必须恰好 ${POSITIONS.length} 名守备，实际 ${items.length}`);
  }
  const ids = new Set<string>();
  const positions = new Set<string>();
  return items.map((item, index) => {
    const fielder = object(item, `fielders[${index}]`);
    const id = string(fielder.id, 'fielder.id');
    if (ids.has(id)) throw new RangeError(`重复守备 id：${id}`);
    ids.add(id);
    string(fielder.commandId, 'fielder.commandId');
    point(fielder.startPosition, 'fielder.startPosition');
    point(fielder.target, 'fielder.target');
    const speed = number(fielder.speed, 'fielder.speed', 0);
    inRange(speed, 0.5, 12, 'fielder.speed');
    number(fielder.startTime, 'fielder.startTime', 0);
    const position = fielder.position;
    if (typeof position !== 'string' || !POSITIONS.includes(position as PositionId)) {
      throw new RangeError(`非法守备位置：${String(position)}`);
    }
    if (positions.has(position)) throw new RangeError(`重复守备位置：${position}`);
    positions.add(position);
    if (fielder.targetKind !== 'manual' && fielder.targetKind !== 'auto') {
      throw new RangeError('fielder.targetKind 非法');
    }
    if (!['none', 'primary', 'backup'].includes(String(fielder.assignment))) {
      throw new RangeError('fielder.assignment 非法');
    }
    integer(fielder.movementRevision, 'fielder.movementRevision', 0);
    return item as unknown as FielderBody;
  });
}

function validateBall(value: unknown): void {
  const ball = object(value, 'ball');
  string(ball.id, 'ball.id');
  string(ball.commandId, 'ball.commandId');
  number(ball.startTime, 'ball.startTime', 0);
  const roll = object(ball.roll, 'ball.roll');
  point(roll.start, 'ball.roll.start');
  point(roll.direction, 'ball.roll.direction');
  number(roll.initialSpeed, 'ball.roll.initialSpeed', 0);
  number(roll.distance, 'ball.roll.distance', 0);
  number(roll.duration, 'ball.roll.duration', 0);
  point(roll.rest, 'ball.roll.rest');
  const pieces = array(roll.pieces, 'ball.roll.pieces');
  pieces.forEach((item, index) => {
    const piece = object(item, `ball.roll.pieces[${index}]`);
    for (const key of ['t0', 's0', 'u0', 'a', 'duration', 's1', 'u1']) {
      number(piece[key], 'piece.' + key);
    }
  });
  if (ball.flight !== null) {
    const flight = object(ball.flight, 'ball.flight');
    number(flight.duration, 'ball.flight.duration', 0);
    const samples = array(flight.samples, 'ball.flight.samples', 1);
    for (const [index, sample] of samples.entries()) {
      const item = object(sample, `ball.flight.samples[${index}]`);
      number(item.time, 'flight.sample.time', 0);
      vec3(item.position, 'flight.sample.position');
      vec3(item.velocity, 'flight.sample.velocity');
    }
    if (flight.landing !== null) {
      const landing = object(flight.landing, 'ball.flight.landing');
      number(landing.time, 'flight.landing.time', 0);
      vec3(landing.position, 'flight.landing.position');
      vec3(landing.velocity, 'flight.landing.velocity');
    }
  }
  if (ball.throwPlan !== null) validateThrowPlan(ball.throwPlan);
}

function validateThrow(value: unknown, fielderIds: Set<string>): void {
  const throwState = object(value, 'throw');
  const throwerId = string(throwState.throwerId, 'throw.throwerId');
  const receiverId = string(throwState.receiverId, 'throw.receiverId');
  if (!fielderIds.has(throwerId) || !fielderIds.has(receiverId)) {
    throw new RangeError('传球参与者不存在');
  }
  validateThrowPlan(throwState.plan);
}

function validateThrowPlan(value: unknown): void {
  const plan = object(value, 'throw.plan');
  for (const key of ['startTime', 'throwerMoveTime', 'receiverMoveTime', 'prepTime', 'releaseTime', 'flightDuration', 'arriveTime', 'throwSpeed']) {
    number(plan[key], `throw.plan.${key}`, 0);
  }
  if (plan.decayStart !== undefined) inRange(number(plan.decayStart, 'decayStart', 0),0,100,'decayStart');
  if (plan.decayRate !== undefined) inRange(number(plan.decayRate, 'decayRate', 0),0,.1,'decayRate');
  if(plan.anticipateReceiver!==undefined)boolean(plan.anticipateReceiver,'提前传球开关');
  if(plan.receiverReadyMargin!==undefined)inRange(number(plan.receiverReadyMargin,'接应准备余量'),0,1,'接应准备余量');
  if(plan.anticipateReceiver===true&&Number(plan.arriveTime)+1e-8<Number(plan.startTime)+Number(plan.receiverMoveTime)+Number(plan.receiverReadyMargin??.15))throw new RangeError('接球者未准备好球已到达');
  point(plan.throwerStart, 'throw.plan.throwerStart');
  if (plan.throwerMoveTarget !== null) point(plan.throwerMoveTarget, 'throw.plan.throwerMoveTarget');
  number(plan.throwerSpeed, 'throw.plan.throwerSpeed', 0.1);
  point(plan.releasePosition, 'throw.plan.releasePosition');
  point(plan.receivePoint, 'throw.plan.receivePoint');
  if (Number(plan.arriveTime) < Number(plan.releaseTime) - 1e-9) {
    throw new RangeError('传球到达早于释放');
  }
}

function validatePitch(value: unknown, fielderIds: Set<string>): void {
  const pitch = object(value, 'pitch');
  string(pitch.commandId, 'pitch.commandId');
  const pitcherId = string(pitch.pitcherId, 'pitch.pitcherId');
  const catcherId = string(pitch.catcherId, 'pitch.catcherId');
  if (!fielderIds.has(pitcherId) || !fielderIds.has(catcherId)) {
    throw new RangeError('投球参与者不存在');
  }
  const startTime = number(pitch.startTime, 'pitch.startTime', 0);
  const releaseTime = number(pitch.releaseTime, 'pitch.releaseTime', 0);
  const arriveTime = number(pitch.arriveTime, 'pitch.arriveTime', 0);
  const duration = number(pitch.duration, 'pitch.duration', 0.2);
  inRange(duration, 0.2, 3, 'pitch.duration');
  if (Math.abs(releaseTime - startTime) > 1e-9) throw new RangeError('投球释放时刻必须等于开始');
  if (arriveTime <= releaseTime) throw new RangeError('投球到达必须晚于释放');
  if (Math.abs(arriveTime - startTime - duration) > 1e-9) throw new RangeError('投球到达与时长不一致');
  point(pitch.releasePoint, 'pitch.releasePoint');
  point(pitch.receivePoint, 'pitch.receivePoint');
}

function validateRecovery(value: unknown, fielderIds: Set<string>): void {
  const recovery = object(value, 'recovery');
  string(recovery.ballCommandId, 'recovery.ballCommandId');
  const handlerId = string(recovery.handlerId, 'recovery.handlerId');
  if (!fielderIds.has(handlerId)) throw new RangeError('恢复处理者不存在');
  number(recovery.minDelay, 'recovery.minDelay', 0);
  number(recovery.startedAt, 'recovery.startedAt', 0);
}

function validatePendingCatch(value: unknown, fielderIds: Set<string>): void {
  const pending = object(value, 'pendingCatch');
  string(pending.id, 'pendingCatch.id');
  string(pending.ballCommandId, 'pendingCatch.ballCommandId');
  number(pending.time, 'pendingCatch.time', 0);
  boolean(pending.ballHasTouchedGround, 'pendingCatch.ballHasTouchedGround');
  const candidates = stringArray(pending.candidates, 'pendingCatch.candidates');
  if (candidates.length === 0) throw new RangeError('pendingCatch 候选不能为空');
  if (new Set(candidates).size !== candidates.length) throw new RangeError('pendingCatch 候选重复');
  for (const candidate of candidates) {
    if (!fielderIds.has(candidate)) throw new RangeError(`接球候选不存在：${candidate}`);
  }
}

function validateLastCatch(value: unknown, fielderIds: Set<string>): void {
  const last = object(value, 'lastCatch');
  const fielderId = string(last.fielderId, 'lastCatch.fielderId');
  if (!fielderIds.has(fielderId)) throw new RangeError('lastCatch 引用不存在');
  if (last.type !== 'air' && last.type !== 'ground') throw new RangeError('lastCatch.type 非法');
  number(last.time, 'lastCatch.time', 0);
}

function validateField(value: unknown): void {
  const field = object(value, 'field');
  const baseDistance = number(field.baseDistance, 'field.baseDistance', 1e-6);
  const infield = number(field.infieldRadius, 'field.infieldRadius', 1e-6);
  const outfield = number(field.outfieldRadius, 'field.outfieldRadius', 1e-6);
  if (outfield < infield) throw new RangeError('外野半径不能小于内野半径');
  void baseDistance;
}

function validateThrowConfig(value: unknown): void {
  const config = object(value, 'throwConfig');
  validateThrowExtras(config as unknown as ThrowConfig);
  if(config.decayRate !== undefined) inRange(number(config.decayRate,'decayRate',0),0,.1,'decayRate');
  if(config.decayStart !== undefined) inRange(number(config.decayStart,'decayStart',0),0,100,'decayStart');
  inRange(number(config.pitcherSpeed, 'throwConfig.pitcherSpeed'), 10 / 3.6, 180 / 3.6, 'pitcherSpeed');
  inRange(number(config.otherSpeed, 'throwConfig.otherSpeed'), 10 / 3.6, 180 / 3.6, 'otherSpeed');
  for (const key of ['turnTime', 'releaseTime', 'receiveTime']) {
    inRange(number(config[key], `throwConfig.${key}`), 0, 3, key);
  }
}

function validatePitchConfig(value: unknown): void {
  const config = object(value, 'pitchConfig');
  inRange(number(config.pitchDuration, 'pitchConfig.pitchDuration'), 0.2, 3, 'pitchDuration');
  inRange(number(config.runDelay, 'pitchConfig.runDelay'), 0, 5, 'runDelay');
}

function validateCatchConfig(value: unknown): void {
  const config = object(value, 'catchConfig');
  number(config.radius, 'catchConfig.radius', 0);
  number(config.maxHeight, 'catchConfig.maxHeight', 0);
}

function validateSegments(chain: readonly TraveledSegment[]): void {
  chain.forEach((segment, index) => {
    if (typeof segment.stageCommandId !== 'string' || segment.stageCommandId.length === 0) {
      throw new RangeError('片段缺少 stageCommandId');
    }
    if (segment.path.length <= 0) throw new RangeError('片段路线长度为 0');
    inRange(segment.fromProgress, 0, segment.path.length, 'segment.fromProgress');
    inRange(segment.toProgress, 0, segment.path.length, 'segment.toProgress');
    if (index > 0) {
      const previous = chain[index - 1];
      const end = previous.path.pointAt(previous.toProgress);
      const start = segment.path.pointAt(segment.fromProgress);
      if (Math.hypot(end.x - start.x, end.y - start.y) > 1e-6) {
        throw new RangeError(`已走片段不连续（第 ${index} 段）`);
      }
    }
  });
}

function pathValue(value: unknown, label: string): ArcPath {
  const path = object(value, label);
  if (typeof path.pointAt !== 'function' || typeof path.tangentAt !== 'function') {
    throw new RangeError(`${label} 不是重建后的 ArcPath`);
  }
  if (typeof path.length !== 'number' || !Number.isFinite(path.length) || path.length <= 0) {
    throw new RangeError(`${label}.length 非法`);
  }
  return path as unknown as ArcPath;
}

// ---------------------------------------------------------------- primitives

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new RangeError(`${label} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, label: string, min = 0): unknown[] {
  if (!Array.isArray(value)) throw new RangeError(`${label} 必须是数组`);
  if (value.length < min) throw new RangeError(`${label} 至少 ${min} 项`);
  if (value.length > 5000) throw new RangeError(`${label} 过大`);
  return value;
}

function stringArray(value: unknown, label: string): string[] {
  return array(value, label).map((item, index) => string(item, `${label}[${index}]`));
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new RangeError(`${label} 必须是非空字符串`);
  if (value.length > 1024 * 1024) throw new RangeError(`${label} 过长`);
  return value;
}

function number(value: unknown, label: string, min?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} 必须是有限数字`);
  }
  if (min !== undefined && value < min) throw new RangeError(`${label} 不能小于 ${min}`);
  return value;
}

function integer(value: unknown, label: string, min: number): number {
  const result = number(value, label, min);
  if (!Number.isInteger(result)) throw new RangeError(`${label} 必须是整数`);
  return result;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new RangeError(`${label} 必须是布尔值`);
  return value;
}

function vec3(value: unknown, label: string): void {
  const record = object(value, label);
  number(record.x, `${label}.x`);
  number(record.y, `${label}.y`);
  number(record.z, `${label}.z`);
}

function point(value: unknown, label: string): void {
  const record = object(value, label);
  number(record.x, `${label}.x`);
  number(record.y, `${label}.y`);
}

function inRange(value: number, min: number, max: number, label: string): number {
  if (value < min - 1e-9 || value > max + 1e-9) {
    throw new RangeError(`${label} 超出范围 [${min}, ${max}]`);
  }
  return value;
}

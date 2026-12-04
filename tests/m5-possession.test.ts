// 取得球权终止自动追球 + 传球目标继承规则（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCoordinates, distance } from '../src/domain/geometry';
import { fielderPositionAt } from '../src/simulation/advance';
import { makeSetup, startScenario } from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  pauseSession,
  resumeSession,
  type ScenarioSession,
} from '../src/state/scenario';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';
import { createRelayDraft, matchRelayCompletion } from '../src/ui/throwRelay';

const bases = baseCoordinates(makeSetup().config.field);

function untilCatch(): ScenarioSession {
  let current = startScenario(makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed: 45, launchAngle: (10 * Math.PI) / 180, horizontalAngle: (-25 * Math.PI) / 180 } }), { id: 'possession-catch' });
  for (let guard = 0; guard < 400; guard += 1) {
    current = advanceSession(current, current.state.time + 0.05);
    if (current.state.pendingCatch) return current;
    if (current.status === 'paused') current = resumeSession(current);
  }
  throw new Error('未到达接球机会');
}

function catchNow(): ScenarioSession {
  const caught = untilCatch();
  return applyScenarioCommand(caught, {
    kind: 'catch',
    opportunityId: caught.state.pendingCatch!.id,
    fielderId: caught.state.pendingCatch!.candidates[0],
    result: 'catch',
  });
}

test('M5-P1 接球只停 auto 持球者；其他 auto 补位者完整状态不变并继续移动', () => {
  const pre = untilCatch();
  const ownerCandidate = pre.state.pendingCatch!.candidates[0];
  const caught = applyScenarioCommand(pre, {
    kind: 'catch',
    opportunityId: pre.state.pendingCatch!.id,
    fielderId: ownerCandidate,
    result: 'catch',
  });
  assert.ok(Math.abs(caught.state.time - pre.state.time) < 1e-12, '接球不改变共享时钟');
  const ownerBefore = pre.state.fielders.find((item) => item.id === caught.state.ballOwner)!;
  const ownerAfter = caught.state.fielders.find((item) => item.id === caught.state.ballOwner)!;
  assert.ok(distance(ownerAfter.target, fielderPositionAt(ownerAfter, caught.state.time)) < 1e-9);
  assert.equal(ownerAfter.commandId, ownerBefore.commandId, '不使用伪用户 commandId');
  assert.ok(ownerAfter.movementRevision >= ownerBefore.movementRevision);

  const movers = pre.state.fielders.filter((fielder) =>
    fielder.targetKind === 'auto' &&
    fielder.id !== caught.state.ballOwner &&
    distance(fielder.target, fielderPositionAt(fielder, caught.state.time)) > 0.01,
  );
  assert.ok(movers.length > 0, '应存在仍在移动的 auto 补位者');
  for (const before of movers) {
    const after = caught.state.fielders.find((item) => item.id === before.id)!;
    assert.deepEqual(after, before, `${before.id} 非持球者应完全不变`);
  }
  const resumed = resumeSession(caught);
  const advanced = advanceSession(resumed, resumed.state.time + 1);
  for (const before of movers) {
    const after = advanced.state.fielders.find((item) => item.id === before.id)!;
    const start = fielderPositionAt(before, caught.state.time);
    const now = fielderPositionAt(after, advanced.state.time);
    assert.ok(distance(start, now) > 0.01, `${before.id} 应继续实际移动`);
    assert.deepEqual(after.target, before.target, `${before.id} 目标不得被接球改写`);
  }
});
test('M5-P2 接球后安排传球：moveTime=0，只计处理/飞行，不瞬移', () => {
  const caught = catchNow();
  const before = caught.state.fielders.find((item) => item.id === caught.state.ballOwner)!;
  const positionBefore = fielderPositionAt(before, caught.state.time);
  const thrown = applyScenarioCommand(caught, { kind: 'throw', receiverId: 'C', receivePoint: bases.home });
  const plan = thrown.state.throw!.plan;
  assert.ok(Math.abs(plan.throwerMoveTime) < 1e-9, `moveTime=${plan.throwerMoveTime}`);
  const resumed = resumeSession(thrown);
  const advanced = advanceSession(resumed, resumed.state.time + 0.5);
  const after = advanced.state.fielders.find((item) => item.id === thrown.state.throw!.throwerId)!;
  assert.ok(distance(fielderPositionAt(after, advanced.state.time), positionBefore) < 1e-9, '出手者不得瞬移');
});

test('M5-P3 手工未来目标与显式 throwerMoveTarget 保留并正确计时', () => {
  const caught = catchNow();
  const throwerId = caught.state.ballOwner!;
  const thrower = caught.state.fielders.find((item) => item.id === throwerId)!;
  const position = fielderPositionAt(thrower, caught.state.time);
  const manualTarget = { x: position.x + 12, y: position.y };
  const manual = applyScenarioCommand(caught, { kind: 'fielderTarget', fielderId: throwerId, target: manualTarget });
  const thrownManual = applyScenarioCommand(manual, { kind: 'throw', receiverId: 'C', receivePoint: bases.home });
  assert.ok(thrownManual.state.throw!.plan.throwerMoveTime > 0, 'manual 目标应产生移动时间');

  const explicit = applyScenarioCommand(caught, {
    kind: 'throw',
    receiverId: 'C',
    receivePoint: bases.home,
    throwerMoveTarget: { x: position.x - 10, y: position.y },
  });
  assert.ok(explicit.state.throw!.plan.throwerMoveTime > 0, '显式目标优先并计时');
});

test('M5-P4 旧 auto 目标残留不会作为省略目标被继承', () => {
  const caught = catchNow();
  const throwerId = caught.state.ballOwner!;
  const stale = {
    ...caught,
    state: {
      ...caught.state,
      fielders: caught.state.fielders.map((fielder) =>
        fielder.id === throwerId
          ? { ...fielder, targetKind: 'auto' as const, target: { x: fielder.target.x + 40, y: fielder.target.y } }
          : fielder,
      ),
    },
  };
  const thrown = applyScenarioCommand(stale, { kind: 'throw', receiverId: 'C', receivePoint: bases.home });
  assert.ok(Math.abs(thrown.state.throw!.plan.throwerMoveTime) < 1e-9);
});

test('M5-P5 漏接未取得球权仍追球，恢复完成才停止；读档一致', () => {
  const caught = untilCatch();
  const dropped = applyScenarioCommand(caught, {
    kind: 'catch',
    opportunityId: caught.state.pendingCatch!.id,
    fielderId: caught.state.pendingCatch!.candidates[0],
    result: 'drop',
  });
  assert.ok(dropped.state.recovery);
  const handlerId = dropped.state.recovery!.handlerId;
  const handler = dropped.state.fielders.find((item) => item.id === handlerId)!;
  const handlerStart = fielderPositionAt(handler, dropped.state.time);

  let current = resumeSession(dropped);
  current = advanceSession(current, current.state.time + 0.2);
  const moving = current.state.fielders.find((item) => item.id === handlerId)!;
  if (current.state.recovery?.contactAt !== undefined) {
    // 已实际接触：拾球者从接触点停下完成控球，不能再被旧目标带走。
    assert.deepEqual(moving.target, fielderPositionAt(moving, current.state.time));
    assert.ok(current.state.ball?.control, '接触后球应被控住');
    assert.equal(current.state.ballOwner, null, '拾球控球完成前不持球');
  } else {
    assert.ok(distance(fielderPositionAt(moving, current.state.time), handlerStart) > 0.01, '漏接恢复中应继续移动');
  }

  for (let guard = 0; guard < 300; guard += 1) {
    if (current.state.pauseReason === 'recoveryComplete') break;
    if (current.status === 'paused') current = resumeSession(current);
    current = advanceSession(current, current.state.time + 0.2);
  }
  assert.equal(current.state.pauseReason, 'recoveryComplete');
  const owner = current.state.fielders.find((item) => item.id === current.state.ballOwner)!;
  assert.ok(distance(owner.target, fielderPositionAt(owner, current.state.time)) < 1e-9, '恢复完成持球者停在实际位置');

  const recoveredRoundtrip = decodeSessionJson(encodeSessionJson(encodeSession(current)));
  assert.ok(Math.abs(recoveredRoundtrip.state.time - current.state.time) < 1e-12);
  const thrown = applyScenarioCommand(recoveredRoundtrip, { kind: 'throw', receiverId: 'C', receivePoint: bases.home });
  assert.ok(Math.abs(thrown.state.throw!.plan.throwerMoveTime) < 1e-9);
});

test('M5-P6 接球后推进不产生重复到位事件', () => {
  const caught = catchNow();
  const throwerId = caught.state.ballOwner!;
  const advanced = advanceSession(resumeSession(caught), caught.state.time + 3);
  const ids = advanced.state.reportedEvents.filter((id) => id.includes(throwerId) && id.endsWith('fielderArrived'));
  assert.equal(new Set(ids).size, ids.length);
});


test('M5-P7 传球自动推进至 throwComplete，不被到位事件打断', () => {
  const caught = catchNow();
  const thrown = applyScenarioCommand(caught, {
    kind: 'throw',
    receiverId: '2B',
    receivePoint: bases.second,
  });
  let current = resumeSession(thrown);
  const limit = current.state.time + 20;
  while (current.state.time < limit) {
    current = advanceSession(current, current.state.time + 0.05);
    if (current.state.pauseReason === 'throwComplete') break;
    if (current.status === 'paused') {
      assert.fail(`传球期间不应因 ${String(current.state.pauseReason)} 暂停`);
    }
  }
  assert.equal(current.state.pauseReason, 'throwComplete');
  assert.equal(current.state.ballOwner, '2B');
  assert.equal(current.state.throw, null);

  const manual = pauseSession(resumeSession(thrown));
  assert.equal(manual.state.pauseReason, 'manual');
  assert.throws(() => advanceSession(manual, manual.state.time + 1), /暂停中不能推进/);
});


test('M5-P8 两段接应：LF→SS→2B 每段在 throwComplete 暂停，草稿严格匹配首段', () => {
  const caught = catchNow();
  const relayId = 'SS';
  const targetId = '2B';
  const relayFielder = caught.state.fielders.find((fielder) => fielder.id === relayId)!;
  const relayPoint = fielderPositionAt(relayFielder, caught.state.time);
  const first = applyScenarioCommand(caught, { kind: 'throw', receiverId: relayId, receivePoint: relayPoint });
  const firstActionId = first.actions[first.actions.length - 1].id;
  const draft = createRelayDraft({
    session: first,
    relayFielderId: relayId,
    targetFielderId: targetId,
    targetBase: 'second',
    relayPoint,
    finalPoint: bases.second,
    firstThrowCommandId: firstActionId,
    firstIssuedTime: first.state.time,
  });
  assert.throws(() => createRelayDraft({ ...draft, session: first, relayFielderId: first.state.ballOwner!, targetFielderId: targetId, targetBase: 'second', relayPoint, finalPoint: bases.second, firstThrowCommandId: firstActionId }), RangeError);
  let current = resumeSession(first);
  for (let guard = 0; guard < 400; guard += 1) {
    current = advanceSession(current, current.state.time + 0.05);
    if (current.state.pauseReason === 'throwComplete') break;
    if (current.status === 'paused') assert.fail(`第一段异常暂停 ${String(current.state.pauseReason)}`);
  }
  assert.equal(current.state.ballOwner, relayId);
  assert.equal(matchRelayCompletion(draft, current), 'awaitingSecond');
  assert.equal(matchRelayCompletion(draft, { ...current, currentBranch: 'other' }), 'stale');
  assert.equal(matchRelayCompletion(draft, { ...current, state: { ...current.state, time: first.state.time - 1 } }), 'stale');

  const second = applyScenarioCommand(current, { kind: 'throw', receiverId: targetId, receivePoint: bases.second });
  let done = resumeSession(second);
  for (let guard = 0; guard < 400; guard += 1) {
    done = advanceSession(done, done.state.time + 0.05);
    if (done.state.pauseReason === 'throwComplete') break;
    if (done.status === 'paused') assert.fail(`第二段异常暂停 ${String(done.state.pauseReason)}`);
  }
  assert.equal(done.state.ballOwner, targetId);
  assert.equal(done.state.throw, null);
  assert.equal(done.state.pauseReason, 'throwComplete');
});

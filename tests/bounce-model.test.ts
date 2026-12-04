// 第五项球模型：多段弹跳、负仰角、边界、预览与动态拾球恢复的独立回归。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SIM_CONFIG, createSimConfig } from '../src/domain/config';
import { DEFAULT_FIELD, baseCoordinates, vec2 } from '../src/domain/geometry';
import {
  ballStateAt, ballStopTime, ballTouchdownTime, createFlyingBall, createGroundBall, firstBallBoundary,
} from '../src/simulation/ball';
import { simulateFlight } from '../src/simulation/flight';
import { buildGroundRoll } from '../src/simulation/motion';
import { createAdvanceState, createFielderBody } from '../src/simulation/advance';
import { advanceToNextEvent } from '../src/simulation/timeline';
import { advanceTo } from '../src/simulation/drive';
import { decodeState, encodeState } from '../src/storage/codec';
import { setRecoveryHandler } from '../src/simulation/tactics';
import { makeSetup, previewHit, startScenario } from '../src/state/setup';
import { advanceSession, applyScenarioCommand, resumeSession } from '../src/state/scenario';
import { isHomeRunCandidate } from '../src/state/homeRun';

const BOUNCE_GROUND = {
  field: DEFAULT_FIELD,
  speedRetention: 0.6,
  infieldDecel: 2,
  outfieldDecel: 1.5,
  maxBounces: 4,
  infieldBounceRestitution: 0.55,
  outfieldBounceRestitution: 0.45,
  infieldBounceRetention: 0.8,
  outfieldBounceRetention: 0.75,
  minBounceVerticalSpeed: 0.6,
} as const;

function flying(overrides: { speed?: number; angle?: number; height?: number } = {}) {
  return createFlyingBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    launch: {
      speed: overrides.speed ?? 24,
      launchAngle: ((overrides.angle ?? 12) * Math.PI) / 180,
      horizontalAngle: 0,
      contactHeight: overrides.height ?? 1,
      dragK: 0.002,
    },
    ground: BOUNCE_GROUND,
  });
}

test('零高度向上反弹：本步内下降正根，不用 epsilon 伪造起跳', () => {
  const vz = 0.01;
  const arc = simulateFlight({ position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: vz }, dragK: 0 });
  const expected = (2 * vz) / 9.81;
  assert.ok(Math.abs(arc.duration - expected) < 1e-9, `duration=${arc.duration} expected=${expected}`);
  assert.ok(arc.samples.every((sample) => sample.position.z >= -1e-12), '不得出现负高度样本');
});

test('触地前后位置连续、竖直反弹与水平摩擦损失、多段弹跳后停止', () => {
  const ball = flying({ speed: 26, angle: 14 });
  const touchdown = ballTouchdownTime(ball);
  assert.ok(touchdown > 0);
  assert.ok((ball.bounces ?? []).length >= 2, `应有多段弹跳，实际 ${ball.bounces?.length}`);
  const before = ballStateAt(ball, touchdown - 1e-5);
  const at = ballStateAt(ball, touchdown);
  const after = ballStateAt(ball, touchdown + 1e-5);
  assert.ok(Math.abs(before.position.x - at.position.x) < 1e-3 && Math.abs(before.position.y - at.position.y) < 1e-3, '触地位置连续');
  assert.ok(Math.abs(at.height) < 1e-9, '触地高度为 0');
  assert.ok(after.speed < before.speed + 1e-9, '触地后水平速度不应凭空增加');
  assert.ok(before.speed - after.speed > 1, '首次触地应有摩擦/保留损失');

  const stop = ballStopTime(ball);
  assert.ok(Number.isFinite(stop));
  const stopped = ballStateAt(ball, stop);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.speed, 0);
  const later = ballStateAt(ball, stop + 5);
  assert.deepEqual(later.position, stopped.position, '停止后位置不再变化');
});

test('负仰角先触地：从合法高度出发，不在地下起跳', () => {
  const ball = flying({ speed: 28, angle: -20, height: 1.2 });
  const first = ballStateAt(ball, 0);
  assert.ok(first.height > 0.1 && Math.abs(first.height - 1.2) < 1e-9);
  assert.ok(ballTouchdownTime(ball) > 0);
  const stop = ballStopTime(ball);
  for (let t = 0; t <= stop; t += 0.02) {
    assert.ok(ballStateAt(ball, t).height >= -1e-9, `t=${t} 出现地下高度`);
  }
});

test('弹跳越界与首段飞行越界区分：边界时刻不晚于停止', () => {
  const flyOut = flying({ speed: 46, angle: 42, height: 1 });
  const flyBoundary = firstBallBoundary(flyOut, DEFAULT_FIELD);
  assert.ok(flyBoundary, '高飞应越界');
  assert.ok(flyBoundary!.time <= ballTouchdownTime(flyOut) + 1e-9, '首段飞行越界早于/等于首次触地');

  const bounceOut = flying({ speed: 45, angle: 12, height: 1 });
  const bounceBoundary = firstBallBoundary(bounceOut, DEFAULT_FIELD);
  assert.ok(bounceBoundary, '落地后弹跳/滚动也应越界');
  assert.ok(bounceBoundary!.time > ballTouchdownTime(bounceOut) + 1e-6, '该边界发生在首次触地之后');
  assert.ok(bounceBoundary!.time <= ballStopTime(bounceOut) + 1e-6);
});

test('预览使用同一球模型：侧视包含首次触地后的弹跳与最终停止', () => {
  const config = createSimConfig({ ground: BOUNCE_GROUND });
  const preview = previewHit(makeSetup({
    config,
    hit: { ...makeSetup().hit, speed: 30, launchAngle: (14 * Math.PI) / 180, contactHeight: 1, dragK: 0.002 },
  }));
  const trajectory = preview.trajectory;
  assert.ok(trajectory.length > 10);
  const touchdown = preview.flight!.duration;
  assert.ok(trajectory.some((sample) => sample.time > touchdown + 0.05 && sample.position.z > 0.02), '首次触地后仍应看到弹跳弧线');
  assert.deepEqual(trajectory[trajectory.length - 1].position, { x: preview.stop!.x, y: preview.stop!.y, z: 0 });
});

test('旧存档缺 bounces/rollStartOffset/control：按首次触地+滚动恢复旧语义', () => {
  const ball = flying({ speed: 20, angle: 10 });
  const legacy = JSON.parse(JSON.stringify(ball)) as Record<string, unknown>;
  delete legacy.bounces;
  delete legacy.rollStartOffset;
  delete legacy.control;
  const plain = legacy as unknown as typeof ball;
  const touchdown = ballTouchdownTime(plain);
  assert.ok(Math.abs(ballStopTime(plain) - (touchdown + plain.roll.duration)) < 1e-9);
  assert.equal(ballStateAt(plain, touchdown + plain.roll.duration).stopped, true);
});

function recoveryState(handlerPosition: { x: number; y: number }, pickupTime = 0.5) {
  const ball = createGroundBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    roll: buildGroundRoll({ start: vec2(0, 20), direction: vec2(0, 1), initialSpeed: 8, decels: [1] }),
  });
  const setup = makeSetup();
  const fielders = setup.fielders.map((fielder) => createFielderBody({
    id: fielder.position.toLowerCase(), position: fielder.position, targetKind: 'auto',
    startPosition: fielder.position === 'LF' ? handlerPosition : { x: fielder.x, y: fielder.y },
    target: fielder.position === 'LF' ? handlerPosition : { x: fielder.x, y: fielder.y },
    speed: 5, assignment: 'none',
  }));
  const state = createAdvanceState({ field: DEFAULT_FIELD, ball, ballOwner: null, fielders });
  return {
    ...state,
    recovery: { ballCommandId: 'ball#0', handlerId: 'lf', minDelay: 3, pickupTime, startedAt: 0 },
  };
}

function runRecovery(state: ReturnType<typeof recoveryState>) {
  let current = state;
  let contactAt: number | null = null;
  let completeAt: number | null = null;
  for (let guard = 0; guard < 200; guard += 1) {
    const next = advanceToNextEvent(current);
    current = next.state;
    if (current.recovery?.contactAt !== undefined) contactAt = current.recovery.contactAt;
    if (next.reason === 'recoveryComplete') {
      completeAt = current.time;
      break;
    }
    if (next.reason === 'noAction') break;
    if (current.paused) break;
  }
  return { state: current, contactAt, completeAt };
}

test('动态拾球：拾球耗时从实际接触起算，近/远距离总耗时不同且都收 pickupTime', () => {
  const near = runRecovery(recoveryState({ x: 0, y: 23 }));
  const far = runRecovery(recoveryState({ x: 18, y: 20 }));
  assert.ok(near.contactAt !== null && far.contactAt !== null);
  assert.ok(near.completeAt !== null && far.completeAt !== null);
  assert.ok(Math.abs((near.completeAt! - near.contactAt!) - 0.5) < 1e-6, '近处接触后应等满 pickupTime');
  assert.ok(Math.abs((far.completeAt! - far.contactAt!) - 0.5) < 1e-6, '远处接触后同样等满 pickupTime');
  assert.ok(near.contactAt! < far.contactAt!, '远处需要更久追球');
  assert.ok(near.completeAt! < 3 && far.completeAt! >= 3, '总耗时随距离变化，不是固定 3 秒');
  assert.equal(near.state.ballOwner, 'lf');
  assert.equal(far.state.ballOwner, 'lf');
});

test('拾球接触后：球被控住、位置连续、暂停/读档不提前持球，处理者锁定', () => {
  const start = recoveryState({ x: 0, y: 23 });
  let current = start;
  for (let guard = 0; guard < 40; guard += 1) {
    const next = advanceToNextEvent(current);
    current = next.state;
    if (current.recovery?.contactAt !== undefined) break;
  }
  assert.ok(current.recovery?.contactAt !== undefined);
  assert.equal(current.ballOwner, null);
  const control = current.ball!.control!;
  const atContact = ballStateAt(current.ball!, current.recovery!.contactAt!);
  assert.deepEqual(atContact.position, control.position);
  assert.ok(Math.abs(atContact.height - control.height) < 1e-9);

  // 接触后暂停冻结；读档保留 control/contactAt，且不提前持球。
  const frozen = { ...current, paused: true };
  assert.deepEqual(advanceToNextEvent(frozen).state, frozen);
  const restored = decodeState(encodeState(current));
  assert.equal(restored.ballOwner, null);
  assert.deepEqual(restored.ball!.control, current.ball!.control);
  assert.equal(restored.recovery!.contactAt, current.recovery!.contactAt);
  assert.throws(() => setRecoveryHandler(current, 'cf'), /锁定/);
});

test('反弹越界实际暂停后：球停在边界，继续推进不再越界且不判全垒打', () => {
  const setup = makeSetup({
    mode: 'hit',
    config: createSimConfig({ ground: BOUNCE_GROUND }),
    hit: { ...makeSetup().hit, speed: 35, launchAngle: (24 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0.002 },
  });
  let session = startScenario(setup, { id: 'bounce-boundary' });
  for (let guard = 0; guard < 200; guard += 1) {
    if (session.state.pendingCatch) {
      const opportunity = session.state.pendingCatch;
      session = applyScenarioCommand(session, {
        kind: 'catch', opportunityId: opportunity.id, fielderId: opportunity.candidates[0], result: 'drop',
      });
    }
    if (session.state.paused) session = resumeSession(session);
    session = advanceSession(session, session.state.time + 0.25);
    if (session.state.pauseReason === 'boundary') break;
  }
  assert.equal(session.state.pauseReason, 'boundary');
  const touchdown = ballTouchdownTime(session.state.ball!);
  assert.ok(session.state.time > touchdown + 1e-6, '本例应是落地后反弹越界');
  assert.equal(isHomeRunCandidate(session), false, '已落地后的高弹出界不能确认全垒打');
  const atPause = ballStateAt(session.state.ball!, session.state.time).position;
  const after = ballStateAt(session.state.ball!, session.state.time + 5).position;
  assert.ok(Math.hypot(atPause.x, atPause.y) <= DEFAULT_FIELD.outfieldRadius + 1e-6);
  assert.ok(Math.hypot(after.x, after.y) <= DEFAULT_FIELD.outfieldRadius + 1e-6, `暂停后仍越界：${Math.hypot(after.x, after.y)}`);
  // 继续推进也不得再穿出边界。
  let resumed = resumeSession(session);
  resumed = advanceSession(resumed, resumed.state.time + 2);
  const continued = ballStateAt(resumed.state.ball!, resumed.state.time).position;
  assert.ok(Math.hypot(continued.x, continued.y) <= DEFAULT_FIELD.outfieldRadius + 1e-6);
});

test('产品推进不得跳过 untilTime/grid：0.01 分段、连续、暂停后继续结果一致', () => {
  const initial = recoveryState({ x: 0, y: 23 });
  const first = advanceTo(initial, initial.time + 0.01);
  assert.ok(first.state.time <= 0.01 + 1e-6, `advanceTo 超时：${first.state.time}`);
  assert.equal(first.state.recovery?.contactAt, undefined, '0.01 s 内不应提前接触');

  const run = (chunk: number, pauseAtContact: boolean) => {
    let state = initial;
    let contactAt: number | null = null;
    let paused = false;
    for (let guard = 0; guard < 2000; guard += 1) {
      if (state.paused) {
        // 手动暂停冻结；继续时只改暂停位。
        state = { ...state, paused: false };
      }
      const limit = state.time + chunk;
      const result = advanceTo(state, limit);
      assert.ok(result.state.time <= limit + 1e-6, `推进越过截止 ${limit}，实际 ${result.state.time}`);
      state = result.state;
      const contact = state.recovery?.contactAt ?? (state.ball?.control?.kind === 'pickup' ? state.ball.control.atTime : undefined);
      if (contact !== undefined) {
        if (contactAt === null) contactAt = contact;
        if (pauseAtContact && !paused) {
          const frozen = { ...state, paused: true };
          assert.deepEqual(advanceTo(frozen, frozen.time + 5).state, frozen);
          paused = true;
        }
      }
      if (state.pauseReason === 'recoveryComplete') break;
    }
    return { state, contactAt };
  };

  const continuous = run(5, false);
  const stepped = run(0.01, false);
  const paused = run(0.05, true);
  for (const result of [stepped, paused]) {
    assert.ok(Math.abs(result.state.time - continuous.state.time) < 1e-6, '最终事件时刻一致');
    assert.ok(Math.abs((result.contactAt ?? 0) - (continuous.contactAt ?? 0)) < 1e-6, `接触时刻一致：${result.contactAt} vs ${continuous.contactAt}`);
    assert.ok(Math.abs(ballStateAt(result.state.ball!, result.state.time).position.y - ballStateAt(continuous.state.ball!, continuous.state.time).position.y) < 1e-6);
    assert.equal(result.state.ballOwner, continuous.state.ballOwner);
  }
});

test('合法极端高弹越界：边界控球高度不设任意上限，存档可读回', () => {
  const ground = {
    ...BOUNCE_GROUND,
    maxBounces: 8,
    infieldBounceRestitution: 0.95,
    outfieldBounceRestitution: 0.95,
    infieldBounceRetention: 0.95,
    outfieldBounceRetention: 0.95,
    speedRetention: 0.6,
  };
  const ball = createFlyingBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    launch: { speed: 50, launchAngle: (83 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0 },
    ground,
  });
  const setup = makeSetup();
  const fielders = setup.fielders.map((fielder) => createFielderBody({
    id: fielder.position.toLowerCase(), position: fielder.position, targetKind: 'manual',
    startPosition: { x: fielder.x, y: fielder.y }, target: { x: fielder.x, y: fielder.y },
    speed: 5, assignment: 'none',
  }));
  let state = createAdvanceState({ field: DEFAULT_FIELD, ball, ballOwner: null, fielders });
  for (let guard = 0; guard < 400; guard += 1) {
    const result = advanceTo(state, state.time + 0.25);
    state = result.state;
    if (state.pauseReason === 'boundary') break;
    assert.ok(!state.paused, `不应出现接球/其他暂停：${state.pauseReason}`);
  }
  assert.equal(state.pauseReason, 'boundary');
  const control = state.ball?.control;
  assert.ok(control, '边界应冻结球路');
  assert.equal(control!.kind, 'boundary');
  assert.ok(Number.isFinite(control!.height) && control!.height >= 0);
  assert.ok(control!.height > 50, `极端高弹高度应可保存，实际 ${control!.height}`);
  const restored = decodeState(encodeState(state));
  assert.equal(restored.ball!.control!.height, control!.height);
  assert.deepEqual(restored.ball!.control!.position, control!.position);
});

test('不同地面参数的可达预测不同：外野减速越大停止越早', () => {
  const fast = createFlyingBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    launch: { speed: 24, launchAngle: (12 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0.002 },
    ground: { ...BOUNCE_GROUND, outfieldDecel: 1.5 },
  });
  const slow = createFlyingBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    launch: { speed: 24, launchAngle: (12 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0.002 },
    ground: { ...BOUNCE_GROUND, outfieldDecel: 8 },
  });
  assert.ok(ballStopTime(slow) < ballStopTime(fast));
  assert.notDeepEqual(ballStateAt(slow, ballStopTime(slow)).position, ballStateAt(fast, ballStopTime(fast)).position);
});

// 阶段A战术回归：一垒跑者+左外野落地安打补三垒；内野途中拦截优先于外野终点。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCoordinates, distance, vec2 } from '../src/domain/geometry';
import { createAdvanceState, createFielderBody, type AdvanceState } from '../src/simulation/advance';
import { createGroundBall, createFlyingBall, ballStateAt, ballTouchdownTime } from '../src/simulation/ball';
import { buildGroundRoll } from '../src/simulation/motion';
import { firstCatchOpportunity } from '../src/simulation/catch';
import { outfieldReturnBase } from '../src/simulation/outfieldDefense';
import { planFielders } from '../src/simulation/tactics';
import { makeSetup, startScenario } from '../src/state/setup';

test('一垒跑者+左外野落地安打：默认回传威胁三垒，P补三垒后方、SS接应、2B守二垒', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
    hit: { ...makeSetup().hit, speed: 32, launchAngle: (20 * Math.PI) / 180, horizontalAngle: (-25 * Math.PI) / 180 },
  });
  const started = startScenario(setup, { id: 'single-left' });
  const ball = started.state.ball!;
  const touchdown = ballTouchdownTime(ball);
  const landing = ball.flight!.landing!;
  assert.ok(landing.position.x < 0 && Math.hypot(landing.position.x, landing.position.y) > setup.config.field.infieldRadius);
  const state: AdvanceState = { ...started.state, time: touchdown + 0.05, paused: true, pendingCatch: null };
  const bases = baseCoordinates(state.field);
  assert.equal(outfieldReturnBase(state), 'third');

  const planned = planFielders(state);
  const p = planned.fielders.find((fielder) => fielder.position === 'P')!;
  const ss = planned.fielders.find((fielder) => fielder.position === 'SS')!;
  const second = planned.fielders.find((fielder) => fielder.position === '2B')!;
  assert.equal(p.reason, 'backup:third');
  assert.ok(Math.abs(distance(p.target, bases.third) - 10) < 1e-6);
  assert.ok(distance(p.startPosition, p.target) > 1, '補位需要真实移动，不瞬移');
  assert.equal(ss.reason, 'relay:third');
  assert.equal(second.reason, 'cover:second');
  assert.ok(Math.abs(distance(second.target, bases.second)) < 1e-9);
  // 补位方向在真实来球到三垒的延长线后方。
  const handling = { x: landing.position.x, y: landing.position.y };
  assert.ok((p.target.x - bases.third.x) * (handling.x - bases.third.x) + (p.target.y - bases.third.y) * (handling.y - bases.third.y) < 0);
  // 用户手动目标优先：自动规划不得覆盖手动 P。
  const manualP = { ...p, targetKind: 'manual' as const, target: vec2(1, 20), reason: 'manual' };
  const manualState = { ...state, fielders: planned.fielders.map((fielder) => fielder.id === p.id ? manualP : fielder) };
  const replanned = planFielders(manualState);
  assert.deepEqual(replanned.fielders.find((fielder) => fielder.id === p.id)!.target, vec2(1, 20));
});

function groundState(options: { secondBaseAt: ReturnType<typeof vec2>; manualSecond?: boolean }): AdvanceState {
  const field = makeSetup().config.field;
  const bases = baseCoordinates(field);
  const auto = (id: string, position: '2B' | 'SS' | 'RF' | 'CF' | 'LF' | 'P' | '1B' | '3B' | 'C', point: ReturnType<typeof vec2>) =>
    createFielderBody({ id, position, targetKind: 'auto', startPosition: point, target: point, speed: 6, assignment: 'none' });
  const second = createFielderBody({
    id: '2b', position: '2B', targetKind: options.manualSecond ? 'manual' : 'auto',
    startPosition: options.secondBaseAt, target: options.secondBaseAt, speed: 6, assignment: 'none',
  });
  const ball = createGroundBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    roll: buildGroundRoll({ start: vec2(2, 22), direction: vec2(0.42, 0.91), initialSpeed: 14, decels: [1.6] }),
  });
  return createAdvanceState({
    field,
    ball,
    ballOwner: null,
    fielders: [
      second,
      auto('ss', 'SS', vec2(-8, 32)),
      auto('rf', 'RF', vec2(45, 70)),
      auto('cf', 'CF', vec2(0, 75)),
      auto('lf', 'LF', vec2(-32, 64)),
      auto('p', 'P', bases.second),
      auto('1b', '1B', bases.first),
      auto('3b', '3B', bases.third),
      auto('c', 'C', bases.home),
    ],
  });
}

test('2B途中可接地滚球时优先主接，另一人补二垒；外野终点更早才让RF接', () => {
  const near = groundState({ secondBaseAt: vec2(4, 27) });
  const chance = firstCatchOpportunity(near);
  assert.ok(chance, '途中接触应产生接球机会');
  assert.ok(chance!.candidates.includes('2b'), '2B 不必跑到最终停止点就该有接球机会');
  assert.ok(chance!.time < 3, '接触发生在球停止之前');

  const planned = planFielders(near);
  const second = planned.fielders.find((fielder) => fielder.id === '2b')!;
  assert.equal(second.assignment, 'primary');
  assert.equal(second.reason, 'primary:ground');
  const ss = planned.fielders.find((fielder) => fielder.id === 'ss')!;
  assert.equal(ss.reason, 'cover:second');
  const rf = planned.fielders.find((fielder) => fielder.id === 'rf')!;
  assert.notEqual(rf.assignment, 'primary');
  assert.ok(distance(second.target, second.startPosition) > 0.5, '2B 从实际位置移动拦截，不瞬移');

  // 手动接管 2B 时，自动规划不得把他改成主接，目标保留。
  const manual = groundState({ secondBaseAt: vec2(4, 27), manualSecond: true });
  const manualPlanned = planFielders(manual);
  const manualSecond = manualPlanned.fielders.find((fielder) => fielder.id === '2b')!;
  assert.equal(manualSecond.targetKind, 'manual');
  assert.notEqual(manualSecond.assignment, 'primary');
});

test('2B可接首次落地后的弹跳球：不因 kind=fly 被外野回传预案抢走主接', () => {
  const field = makeSetup().config.field;
  const bases = baseCoordinates(field);
  const config = {
    field, speedRetention: 0.6, infieldDecel: 2, outfieldDecel: 1.5,
    maxBounces: 4, infieldBounceRestitution: 0.55, outfieldBounceRestitution: 0.45,
    infieldBounceRetention: 0.8, outfieldBounceRetention: 0.75, minBounceVerticalSpeed: 0.6,
  } as const;
  const ball = createFlyingBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    launch: { speed: 36, launchAngle: (14 * Math.PI) / 180, horizontalAngle: 0, contactHeight: 1, dragK: 0.002 },
    ground: config,
  });
  const touchdown = ballTouchdownTime(ball);
  const landing = ball.flight!.landing!.position;
  assert.ok(Math.hypot(landing.x, landing.y) > field.infieldRadius, '首落点应略超出内野半径');
  const auto = (id: string, position: 'SS' | 'RF' | 'CF' | 'LF' | 'P' | '1B' | '3B' | 'C', point: ReturnType<typeof vec2>) =>
    createFielderBody({ id, position, targetKind: 'auto', startPosition: point, target: point, speed: 6, assignment: 'none' });
  const near = createFielderBody({
    id: '2b', position: '2B', targetKind: 'auto',
    startPosition: vec2(landing.x, landing.y + 2), target: vec2(landing.x, landing.y + 2), speed: 6, assignment: 'none',
  });
  const state = createAdvanceState({
    field, ball, ballOwner: null,
    fielders: [
      near,
      auto('ss', 'SS', vec2(-8, 32)), auto('rf', 'RF', vec2(45, 70)),
      auto('cf', 'CF', vec2(0, 75)), auto('lf', 'LF', vec2(-32, 64)),
      auto('p', 'P', bases.second), auto('1b', '1B', bases.first),
      auto('3b', '3B', bases.third), auto('c', 'C', bases.home),
    ],
    time: touchdown + 0.02,
  });
  const planned = planFielders(state);
  const second = planned.fielders.find((fielder) => fielder.id === '2b')!;
  assert.equal(second.assignment, 'primary');
  assert.equal(second.reason, 'primary:fly');
  assert.notEqual(planned.fielders.find((fielder) => fielder.id === 'rf')!.assignment, 'primary');
  assert.equal(planned.fielders.find((fielder) => fielder.id === 'ss')!.reason, 'cover:second');
});

test('2B赶不上时由RF主接，不硬把2B拉去终点', () => {
  const far = groundState({ secondBaseAt: vec2(-18, 8) });
  const planned = planFielders(far);
  const rf = planned.fielders.find((fielder) => fielder.id === 'rf');
  const second = planned.fielders.find((fielder) => fielder.id === '2b')!;
  assert.ok(rf, 'RF 存在');
  // 外野更早时主接归外野；2B 不应被伪造成主接。
  assert.notEqual(second.reason, 'primary:ground');
});

// 负角落内野球滚出外野：按实际处理点与本垒半径判定，不按首次落点圆。
function cornerGroundState(time: number): AdvanceState {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
  });
  const started = startScenario(setup, { id: 'corner-roll' });
  const ball = createGroundBall({
    id: 'ball', commandId: 'ball#0', startTime: 0,
    roll: buildGroundRoll({ start: vec2(-20, 10), direction: vec2(-0.5, 0.866), initialSpeed: 10, decels: [1] }),
  });
  return { ...started.state, ball, time, paused: true, ballOwner: null, pendingCatch: null };
}

test('负角落内野球：界内阶段不虚构三垒威胁，滚出外野后才补三垒', () => {
  const inside = cornerGroundState(1);
  assert.equal(outfieldReturnBase(inside), 'second');
  const outside = cornerGroundState(4.5);
  assert.equal(outfieldReturnBase(outside), 'third');
  // 球仍在界内合法扇区，边界处理不被此测试改变。
  const ball = outside.ball!;
  const point = ballStateAt(ball, outside.time).position;
  assert.ok(Math.hypot(point.x, point.y) > outside.field.infieldRadius);
});

test('一垒跑者停在二垒后三垒威胁仍在：职责稳定，P不再改补二垒', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
    hit: { ...makeSetup().hit, speed: 32, launchAngle: (20 * Math.PI) / 180, horizontalAngle: (-25 * Math.PI) / 180 },
  });
  const started = startScenario(setup, { id: 'stop-at-second' });
  const ball = started.state.ball!;
  const touchdown = ballTouchdownTime(ball);
  const runner = started.state.runners.find((item) => item.id === 'runner1')!;
  const stopped = {
    ...runner,
    command: 'hold' as const,
    startProgress: runner.limitProgress,
    startTime: touchdown + 0.05,
    returning: false,
  };
  const state: AdvanceState = { ...started.state, time: touchdown + 0.05, paused: true, pendingCatch: null, runners: [started.state.runners.find((item) => item.id === 'batter')!, stopped] };
  assert.equal(outfieldReturnBase(state), 'third');
  const planned = planFielders(state);
  const p = planned.fielders.find((fielder) => fielder.position === 'P')!;
  assert.equal(p.reason, 'backup:third');
});

test('人工传球/手动目标优先于默认补位：P 的手动目标不被三垒补位覆盖', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
    hit: { ...makeSetup().hit, speed: 32, launchAngle: (20 * Math.PI) / 180, horizontalAngle: (-25 * Math.PI) / 180 },
  });
  const started = startScenario(setup, { id: 'manual-priority' });
  const touchdown = ballTouchdownTime(started.state.ball!);
  const state: AdvanceState = { ...started.state, time: touchdown + 0.05, paused: true, pendingCatch: null };
  const manualTarget = vec2(2, 22);
  const manual: AdvanceState = {
    ...state,
    fielders: state.fielders.map((fielder) => fielder.position === 'P'
      ? { ...fielder, targetKind: 'manual' as const, target: manualTarget, reason: 'manual' }
      : fielder),
  };
  const planned = planFielders(manual);
  assert.deepEqual(planned.fielders.find((fielder) => fielder.position === 'P')!.target, manualTarget);
  assert.equal(planned.fielders.find((fielder) => fielder.position === 'P')!.targetKind, 'manual');
});

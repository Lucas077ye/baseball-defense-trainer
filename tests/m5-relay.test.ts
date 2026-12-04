// 2B/SS 提前守二垒/接应（第 3 步，训练预设）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayPoint } from '../src/simulation/tactics';
import { baseCoordinates, distance } from '../src/domain/geometry';
import { fielderPositionAt } from '../src/simulation/advance';
import { makeSetup, startScenario } from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  nextSessionEvent,
  pauseSession,
  resumeSession,
  type ScenarioSession,
} from '../src/state/scenario';
import { createRelayDraft, matchRelayCompletion, resolveRelaySecond, retargetRelayDraft } from '../src/ui/throwRelay';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';

const FIELD = makeSetup().config.field;
const bases = baseCoordinates(FIELD);

function hitSession(horizontalDeg: number, speed = 30, angle = 20): ScenarioSession {
  return startScenario(
    makeSetup({
      mode: 'hit',
      hit: { ...makeSetup().hit, speed, launchAngle: (angle * Math.PI) / 180, horizontalAngle: (horizontalDeg * Math.PI) / 180 },
    }),
    { id: `relay-${horizontalDeg}` },
  );
}

function fielder(session: ScenarioSession, position: string) {
  return session.state.fielders.find((item) => item.position === position)!;
}

function advance(session: ScenarioSession, time: number): ScenarioSession {
  let current = session;
  for (let guard = 0; guard < 50; guard += 1) {
    if (current.status === 'paused') current = resumeSession(current);
    current = advanceSession(current, time);
    if (current.state.time >= time - 1e-9) break;
  }
  return current;
}

test('M5-R1 左/右/正中路：2B/SS 守二垒与接应分工', () => {
  const cases = [
    { deg: -25, cover: '2B', relay: 'SS' },
    { deg: 25, cover: 'SS', relay: '2B' },
    { deg: 0, cover: 'SS', relay: '2B' },
  ] as const;
  for (const item of cases) {
    const start = hitSession(item.deg);
    const start2B = fielderPositionAt(fielder(start, '2B'), 0);
    const startSS = fielderPositionAt(fielder(start, 'SS'), 0);
    const session = advance(start, 0.5);
    const cover = fielder(session, item.cover);
    const relay = fielder(session, item.relay);
    assert.equal(cover.reason, 'cover:second', `${item.deg}° cover`);
    assert.ok(distance(cover.target, bases.second) < 1e-9);
    assert.equal(relay.reason, 'relay:second', `${item.deg}° relay`);
    const secondToPoint = distance(bases.second, relay.target);
    assert.ok(secondToPoint > 0 && secondToPoint <= FIELD.outfieldRadius / 2);
    // 独立验证近距离取中点、远距离同样取中段以形成接力。
    assert.deepEqual(relayPoint({ x: 0, y: 0 }, { x: 12, y: 16 }), { x: 6, y: 8 });
    const far = relayPoint({ x: 0, y: 0 }, { x: 30, y: 40 });
    assert.ok(distance(far, { x: 15, y: 20 }) < 1e-9);
    // 规划不改变起始位置，当前位移不得超过速度乘共享时钟。
    const atZero2B = fielderPositionAt(fielder(session, '2B'), 0);
    const atZeroSS = fielderPositionAt(fielder(session, 'SS'), 0);
    assert.ok(distance(atZero2B, start2B) < 1e-9);
    assert.ok(distance(atZeroSS, startSS) < 1e-9);
    for (const position of ['2B', 'SS']) {
      const current = fielder(session, position);
      const startPoint = position === '2B' ? start2B : startSS;
      const displacement = distance(fielderPositionAt(current, session.state.time), startPoint);
      assert.ok(displacement <= current.speed * session.state.time + 1e-9, `${position} 不得瞬移`);
    }
  }
});

test('M5-R2 manual 目标完全不被提前接应覆盖', () => {
  const start = hitSession(-25);
  const paused = pauseSession(advance(start, 0.25));
  const custom = { x: 5, y: 55 };
  const manual = applyScenarioCommand(paused, { kind: 'fielderTarget', fielderId: '2B', target: custom });
  const updated = fielder(manual, '2B');
  assert.equal(updated.targetKind, 'manual');
  assert.deepEqual(updated.target, custom);
  const next = advance(manual, 0.5);
  assert.deepEqual(fielder(next, '2B').target, custom);
});

test('M5-R3 steal 不引入自由球追球；内野处理点改为守垒/保护而非外野接应', () => {
  const steal = startScenario(makeSetup({ mode: 'steal', runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }] }), { id: 'relay-steal' });
  for (const position of ['2B', 'SS']) {
    assert.equal(fielder(steal, position).targetKind, 'auto');
  }
  const advanced = advance(steal, 0.5);
  for (const position of ['2B', 'SS']) {
    assert.deepEqual(fielder(advanced, position).target, fielder(steal, position).target);
  }

  const infield = startScenario(
    makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed: 12, launchAngle: (45 * Math.PI) / 180, horizontalAngle: 0 } }),
    { id: 'relay-infield' },
  );
  const after = advance(infield, 0.5);
  for (const position of ['2B', 'SS']) {
    assert.notEqual(fielder(after, position).reason, 'relay:second');
    assert.equal(fielder(after, position).reason, position === 'SS' ? 'cover:second' : 'protect:near');
    if (position === 'SS') assert.deepEqual(fielder(after, position).target, bases.second);
  }
});

test('M5-R4 连续/分段/JSON 读回一致；接球后非持球接应者继续', () => {
  const start = hitSession(-25);
  const one = advance(start, 0.5);
  let stepped = start;
  stepped = advance(stepped, 0.25);
  stepped = advance(stepped, 0.5);
  assert.equal(stepped.state.time, one.state.time);
  for (const position of ['2B', 'SS']) {
    assert.deepEqual(fielder(stepped, position), fielder(one, position));
  }
  const restored = decodeSessionJson(encodeSessionJson(encodeSession(one)));
  for (const position of ['2B', 'SS']) {
    assert.deepEqual(fielder(restored, position), fielder(one, position));
  }

  // 单独构造“接球时接应者尚未到位”的反例，证明接球不会强制停掉非持球者。
  let caught = hitSession(-25, 45, 10);
  for (let guard = 0; guard < 600; guard += 1) {
    if (caught.status === 'paused') caught = resumeSession(caught);
    caught = advanceSession(caught, caught.state.time + 0.05);
    if (caught.state.pendingCatch) break;
  }
  assert.ok(caught.state.pendingCatch);
  const opportunity = caught.state.pendingCatch!;
  const resolved = applyScenarioCommand(caught, {
    kind: 'catch',
    opportunityId: opportunity.id,
    fielderId: opportunity.candidates[0],
    result: 'catch',
  });
  const nonOwner = ['2B', 'SS']
    .filter((id) => id !== resolved.state.ballOwner)
    .map((id) => fielder(resolved, id))
    .find((item) => distance(item.target, fielderPositionAt(item, resolved.state.time)) > 0.05);
  assert.ok(nonOwner, '应存在尚未到位的非持球接应者');
  const beforeTarget = nonOwner.target;
  const beforePosition = fielderPositionAt(nonOwner, resolved.state.time);
  const next = advance(resumeSession(resolved), resolved.state.time + 0.3);
  const afterNonOwner = next.state.fielders.find((item) => item.id === nonOwner.id)!;
  assert.deepEqual(afterNonOwner.target, beforeTarget, '非持球接应者目标不应被接球改写');
  assert.ok(distance(fielderPositionAt(afterNonOwner, next.state.time), beforePosition) > 0.001, '非持球接应者应继续移动');
});
test('M5-R5 三垒跑者可继续按预定路线回本垒（无二垒上限）', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'third', leadOff: 0, route: 'direct', targetBase: 'home' }],
  });
  const session = startScenario(setup, { id: 'relay-runner' });
  const runner = session.state.runners.find((item) => item.id === 'runner1')!;
  const home = bases.home;
  const end = runner.path.pointAt(runner.limitProgress);
  assert.ok(distance(end, home) < 1e-6);
  assert.ok(runner.limitProgress > distance(bases.third, bases.second) * 0.9, '不被二垒上限截断');
});

test('高飞中路：2B在球落地前向中转线中点实际移动，SS守二垒',()=>{
  const start=hitSession(0,45,35);
  const before=fielderPositionAt(fielder(start,'2B'),0);
  const next=advance(start,.5);
  const relay=fielder(next,'2B');
  assert.equal(relay.reason,'relay:second');
  assert.ok(distance(relay.target,bases.second)>18,'深远飞球中转不再限制在18m');
  assert.ok(distance(fielderPositionAt(relay,.5),before)>1,'球仍在空中时已经移动');
  assert.ok(next.state.ball!.flight!.duration>.5);
});

// 接应第二段：锁定最终目标，不重复给接应；首段完成后默认续传、手动改目标、完成后新传球。
function lfHolding(id: string): ScenarioSession {
  const paused = pauseSession(startScenario(makeSetup({ mode: 'hit' }), { id }));
  return {
    ...paused,
    state: { ...paused.state, ballOwner: 'LF', pendingCatch: null, paused: true, pauseReason: 'catchComplete' },
  };
}

function relayFixture(id: string) {
  const session = lfHolding(id);
  const first = applyScenarioCommand(session, { kind: 'throw', receiverId: 'SS', receivePoint: bases.second });
  const actionId = first.actions[first.actions.length - 1]!.id;
  const draft = createRelayDraft({
    session: first,
    relayFielderId: 'SS',
    targetFielderId: 'P',
    targetBase: 'first',
    relayPoint: bases.second,
    finalPoint: bases.first,
    firstThrowCommandId: actionId,
    firstIssuedTime: first.state.time,
  });
  return { first, draft };
}

function completeFirstLeg(session: ScenarioSession, receiver = 'SS'): ScenarioSession {
  const result = nextSessionEvent(session);
  assert.equal(result.result, 'event');
  assert.equal(result.session.state.pauseReason, 'throwComplete');
  assert.equal(result.session.state.ballOwner, receiver);
  return result.session;
}

test('接应第二段：默认锁定首段最终目标（P/一垒），不丢自定义点也不重复接应', () => {
  const { first, draft } = relayFixture('relay-second-default');
  const completed = completeFirstLeg(first);
  assert.equal(matchRelayCompletion(draft, completed), 'awaitingSecond');
  const target = resolveRelaySecond(draft, completed);
  assert.equal(target.receiverId, 'P');
  assert.deepEqual(target.receivePoint, bases.first);
  assert.equal(target.targetBase, 'first');

  // 自定义最终点（非垒包）也不能被 bases[selectedBase] 覆盖。
  const custom = { ...draft, finalPoint: { x: 3, y: 40 } };
  assert.deepEqual(resolveRelaySecond(custom, completed).receivePoint, { x: 3, y: 40 });

  // 首段完成后手动改最终目标：更新草稿后第二段只执行新目标。
  const changed = retargetRelayDraft(draft, completed, { receiverId: '1B', receivePoint: bases.third, targetBase: 'third' });
  const manual = resolveRelaySecond(changed, completed);
  assert.equal(manual.receiverId, '1B');
  assert.deepEqual(manual.receivePoint, bases.third);
  const second = applyScenarioCommand(completed, { kind: 'throw', receiverId: manual.receiverId, receivePoint: manual.receivePoint });
  assert.equal(second.actions[second.actions.length - 1]!.payload.receiverId, '1B');
  const done = completeFirstLeg(second, '1B');
  assert.equal(done.state.ballOwner, '1B');
  // 第二段完成后旧接应计划失效，不能再次继续；新直传必须可用。
  assert.notEqual(matchRelayCompletion(draft, done), 'awaitingSecond');
  assert.throws(() => resolveRelaySecond(draft, done), RangeError);
  const fresh = applyScenarioCommand(done, { kind: 'throw', receiverId: 'C', receivePoint: bases.home });
  assert.equal(fresh.state.throw!.receiverId, 'C');
  assert.notEqual(fresh.state.throw!.receiverId, 'SS');
});

test('接应首段在飞行中不能重复安排第二段/接应；失效提示明确', () => {
  const { first, draft } = relayFixture('relay-second-flight');
  assert.equal(matchRelayCompletion(draft, first), 'notReady');
  assert.throws(() => resolveRelaySecond(draft, first), /首段尚未接稳/);
  // 首段完成后把球权改走（模拟用户另传或读档回退），旧计划必须失效。
  const completed = completeFirstLeg(first);
  const moved = { ...completed, state: { ...completed.state, ballOwner: '1B' } };
  assert.equal(matchRelayCompletion(draft, moved), 'stale');
  assert.throws(() => resolveRelaySecond(draft, moved), /已失效/);
});

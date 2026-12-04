// 产品闭环回归：外野边界截断、高飞追球/接球、漏接恢复（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { distance } from '../src/domain/geometry';
import { ballStateAt, ballStopTime } from '../src/simulation/ball';
import { buildGroundRoll, sampleGroundRoll, truncateGroundRoll } from '../src/simulation/motion';
import { fielderPositionAt } from '../src/simulation/advance';
import { makeSetup, prepareScenario, previewHit, startScenario, validateSetup } from '../src/state/setup';
import { advanceSession, applyScenarioCommand, pauseSession, resumeSession } from '../src/state/scenario';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';

function untilPause(start: ReturnType<typeof startScenario>, reason: string) {
  let current = start;
  for (let guard = 0; guard < 200; guard += 1) {
    current = advanceSession(current, current.state.time + 0.25);
    if (current.status === 'paused') {
      if (current.state.pauseReason === reason) return current;
      if (current.state.pendingCatch) return current;
      current = resumeSession(current);
    }
  }
  throw new Error(`未到达暂停：${reason}`);
}

test('M4-C1 地面球越界截断：停在边界内，继续推进不穿出', () => {
  const base = makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed: 40, launchAngle: 0 } });
  const setup = { ...base, fielders: base.fielders.map((fielder) => ({ ...fielder, x: -60, y: 65, speed: 0.5 })) };
  const start = startScenario(setup, { id: 'boundary-clamp' });
  const atBoundary = untilPause(start, 'boundary');
  assert.equal(atBoundary.state.pauseReason, 'boundary');
  const ball = atBoundary.state.ball!;
  const atBoundaryPoint = ballStateAt(ball, atBoundary.state.time);
  const stopPoint = ballStateAt(ball, ballStopTime(ball)).position;
  assert.ok(distance(stopPoint, ball.roll.rest) < 1e-9, 'rest 与停止采样一致');
  assert.ok(distance(atBoundaryPoint.position, { x: 0, y: 0 }) <= setup.config.field.outfieldRadius + 1e-6, '边界暂停位置在场地内');

  const continued = advanceSession(resumeSession(atBoundary), atBoundary.state.time + 2);
  const after = ballStateAt(continued.state.ball!, continued.state.time);
  assert.ok(distance(after.position, { x: 0, y: 0 }) <= setup.config.field.outfieldRadius + 1e-6, '继续后不得滚出边界');
  assert.ok(ballStopTime(continued.state.ball!) <= atBoundary.state.time + 1e-6, '截断后停止时间等于边界时刻');
});

test('M4-C2 高飞球（40°/38 m/s）外野实际移动并出现接球机会', () => {
  const setup = makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed: 38, launchAngle: (40 * Math.PI) / 180 } });
  const start = startScenario(setup, { id: 'high-fly' });
  const cfStart = start.state.fielders.find((fielder) => fielder.position === 'CF')!;
  const origin = fielderPositionAt(cfStart, 0);
  const caught = untilPause(start, 'catchChoice');
  assert.ok(caught.state.pendingCatch, '应有接球机会');
  const cf = caught.state.fielders.find((fielder) => fielder.position === 'CF')!;
  const moved = distance(fielderPositionAt(cf, caught.state.time), origin);
  assert.ok(moved > 1, `CF 应实际移动，实际 ${moved.toFixed(2)} m`);
  assert.equal(cf.targetKind, 'auto');
});

test('M4-C3 漏接恢复：短拾球控球 + 追到球旁后取球（不再固定 3 秒）', () => {
  const setup = makeSetup({ mode: 'hit' });
  const start = startScenario(setup, { id: 'drop-recovery' });
  const caught = untilPause(start, 'catchChoice');
  const opportunity = caught.state.pendingCatch!;
  assert.ok(opportunity.candidates.length > 0);
  const dropped = applyScenarioCommand(caught, {
    kind: 'catch',
    opportunityId: opportunity.id,
    fielderId: opportunity.candidates[0],
    result: 'drop',
  });
  assert.ok(dropped.state.recovery, '漏接后进入恢复状态');
  const startedAt = dropped.state.recovery!.startedAt;
  const minDelay = dropped.state.recovery!.minDelay;
  assert.ok(minDelay < 3, '拾球控球耗时是短预设，不再固定 3 秒');

  let current = dropped;
  for (let guard = 0; guard < 400; guard += 1) {
    if (current.status === 'paused') current = resumeSession(current);
    current = advanceSession(current, current.state.time + 0.25);
    if (current.state.pauseReason === 'recoveryComplete') break;
  }
  assert.equal(current.state.pauseReason, 'recoveryComplete');
  assert.ok(current.state.time - startedAt >= minDelay - 1e-9, '恢复不得早于最短处理时间');
  assert.ok(current.state.ballOwner, '恢复完成后持球');
  if (current.state.ball) {
    const ball = ballStateAt(current.state.ball, current.state.time);
    const handler = current.state.fielders.find((fielder) => fielder.id === current.state.ballOwner);
    assert.ok(handler, '处理者存在');
    assert.ok(distance(fielderPositionAt(handler!, current.state.time), ball.position) <= setup.config.catch.radius + 0.5, '处理者应到球旁');
  }
});

test('M4-C4 连续推进与分段推进在边界处一致', () => {
  const base = makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed: 40, launchAngle: 0 } });
  const setup = { ...base, fielders: base.fielders.map((fielder) => ({ ...fielder, x: -60, y: 65, speed: 0.5 })) };
  const one = untilPause(startScenario(setup, { id: 'single' }), 'boundary');
  let stepped = startScenario(setup, { id: 'stepped' });
  for (let guard = 0; guard < 200; guard += 1) {
    stepped = advanceSession(stepped, stepped.state.time + 0.05);
    if (stepped.state.pauseReason === 'boundary') break;
    if (stepped.status === 'paused') stepped = resumeSession(stepped);
  }
  assert.equal(stepped.state.pauseReason, 'boundary');
  assert.ok(Math.abs(one.state.time - stepped.state.time) < 1e-9);
  const a = ballStateAt(one.state.ball!, one.state.time);
  const b = ballStateAt(stepped.state.ball!, stepped.state.time);
  assert.ok(distance(a.position, b.position) < 0.6, '连续与分段边界位置应接近');
});
test('M4-C5 边界截断存档读回后仍不越界', () => {
  const base = makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed: 40, launchAngle: 0 } });
  const setup = { ...base, fielders: base.fielders.map((fielder) => ({ ...fielder, x: -60, y: 65, speed: 0.5 })) };
  const atBoundary = untilPause(startScenario(setup, { id: 'boundary-save' }), 'boundary');
  const restored = decodeSessionJson(encodeSessionJson(encodeSession(atBoundary)));
  const continued = advanceSession(resumeSession(restored), restored.state.time + 3);
  const point = ballStateAt(continued.state.ball!, continued.state.time);
  assert.ok(distance(point.position, { x: 0, y: 0 }) <= setup.config.field.outfieldRadius + 1e-6);
  assert.equal(point.phase, 'stopped');
  assert.ok(distance(restored.state.ball!.roll.rest, continued.state.ball!.roll.rest) < 1e-9);
  assert.equal(restored.state.ball!.roll.duration, atBoundary.state.ball!.roll.duration);
});

test('M4-C6 默认击球（38 m/s / 26°）仍在 CF 接球机会暂停', () => {
  const caught = untilPause(startScenario(makeSetup({ mode: 'hit' }), { id: 'default-catch' }), 'catchChoice');
  assert.ok(caught.state.pendingCatch);
  assert.ok(Math.abs(caught.state.time - 3.0800800246370907) < 1e-6, `默认接球时刻 ${caught.state.time}`);
});
test('M4-C7 准备预览的预计滚动终点在场地内', () => {
  for (const [speed, deg] of [[38, 26], [38, 40], [40, 0]] as const) {
    const setup = makeSetup({ mode: 'hit', hit: { ...makeSetup().hit, speed, launchAngle: (deg * Math.PI) / 180 } });
    const preview = previewHit(setup);
    assert.ok(preview.roll, '应产生滚动');
    const radius = Math.hypot(preview.roll!.rest.x, preview.roll!.rest.y);
    assert.ok(radius <= setup.config.field.outfieldRadius + 1e-6, `${speed}/${deg} 终点 ${radius} 超出 ${setup.config.field.outfieldRadius}`);
  }
});

test('M4-C8 零时长滚动从 t=0 即停止，不返回旧初速', () => {
  const roll = buildGroundRoll({ start: { x: 0, y: 0 }, direction: { x: 0, y: 1 }, initialSpeed: 10, decels: [1] });
  const cut = truncateGroundRoll(roll, 0);
  assert.equal(cut.duration, 0);
  assert.equal(cut.pieces.length, 0);
  const sample = sampleGroundRoll(cut, 0);
  assert.equal(sample.speed, 0);
  assert.equal(sample.distance, 0);
  assert.equal(sample.finished, true);
});
test('M4-C9 击球参数端点可完成 prepare→start→encode/decode', () => {
  let index = 0;
  for (const speedKmh of [1, 180]) {
    for (const launchDeg of [0, 85]) {
      for (const horizontalDeg of [-45, 45]) {
        for (const contactHeight of [0.1, 2]) {
          const setup = makeSetup({
            mode: 'hit',
            hit: {
              ...makeSetup().hit,
              speed: speedKmh / 3.6,
              launchAngle: (launchDeg * Math.PI) / 180,
              horizontalAngle: (horizontalDeg * Math.PI) / 180,
              contactHeight,
            },
          });
          validateSetup(setup);
          index += 1;
          const draft = prepareScenario(setup, { id: `endpoint-${index}` });
          const draftBack = decodeSessionJson(encodeSessionJson(encodeSession(draft)));
          assert.equal(draftBack.status, 'paused');
          const started = startScenario(setup, { id: `start-${index}` });
          const back = decodeSessionJson(encodeSessionJson(encodeSession(started)));
          assert.equal(back.mode, 'hit');
        }
      }
    }
  }
});
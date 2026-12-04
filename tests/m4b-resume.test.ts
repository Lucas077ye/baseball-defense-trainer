// M4-B1 真实恢复流程：四类场景存档→恢复→继续到目标事件（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates, distance } from '../src/domain/geometry';
import {
  createAdvanceState,
  createFielderBody,
  createRunnerBody,
  fielderPositionAt,
  resumeSimulation,
  runnerPositionAt,
  type AdvanceEvent,
  type AdvanceState,
} from '../src/simulation/advance';
import { linePath, twoBagPath, type ArcPath, type PathDescriptor } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { decideCatch } from '../src/simulation/catch';
import { startPitchAtPause } from '../src/simulation/pitch';
import { retargetToBase } from '../src/simulation/runnerControl';
import { returnToBaseAtPause } from '../src/simulation/returnCommand';
import { scheduleThrowAtPause } from '../src/simulation/tacticalCommands';
import { createGroundBall } from '../src/simulation/ball';
import { buildGroundRoll } from '../src/simulation/motion';
import { decodeBundleJson, encodeBundleJson, encodeState } from '../src/storage/codec';

const bases = baseCoordinates(DEFAULT_FIELD);
const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const;

function nineFielders() {
  const at = (x: number, y: number) => ({ x, y });
  return [
    createFielderBody({ id: 'P', startPosition: at(0, 0), target: at(0, 0), speed: 5, position: 'P' }),
    createFielderBody({ id: 'C', startPosition: at(0, 3), target: at(0, 3), speed: 5, position: 'C' }),
    createFielderBody({ id: '1B', startPosition: bases.first, target: bases.first, speed: 5, position: '1B' }),
    createFielderBody({ id: '2B', startPosition: at(30, 30), target: at(30, 30), speed: 5, position: '2B' }),
    createFielderBody({ id: '3B', startPosition: at(0, 30), target: at(0, 30), speed: 5, position: '3B' }),
    createFielderBody({ id: 'SS', startPosition: at(25, 25), target: at(25, 25), speed: 5, position: 'SS' }),
    createFielderBody({ id: 'LF', startPosition: at(-20, 60), target: at(-20, 60), speed: 5, position: 'LF' }),
    createFielderBody({ id: 'CF', startPosition: at(10, 10), target: at(10, 10), speed: 5, position: 'CF' }),
    createFielderBody({ id: 'RF', startPosition: at(50, 60), target: at(50, 60), speed: 5, position: 'RF' }),
  ];
}

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const saveAndRestore = (state: AdvanceState): AdvanceState =>
  decodeBundleJson(encodeBundleJson(encodeState(state)));

interface RunResult {
  readonly state: AdvanceState;
  readonly events: AdvanceEvent[];
}

/** 推进到目标事件；push 原始 registered 与 pauseEvents（不去重），guard 耗尽即失败。 */
function advanceToEvent(state: AdvanceState, target: string, until = 30): RunResult {
  const events: AdvanceEvent[] = [];
  let current = state;
  for (let guard = 0; guard < 200; guard += 1) {
    const step = advanceTo(resumeSimulation(current), until);
    events.push(...step.registered, ...(step.pause?.pauseEvents ?? []));
    current = step.state;
    if (step.pause?.reason === target) return { state: current, events };
    if (step.pause?.pauseEvents.some((event) => event.kind === target)) {
      return { state: current, events };
    }
    if (!step.pause) break;
  }
  assert.fail(`未达到目标事件 ${target}（guard 耗尽即失败）`);
}

function eventIds(events: readonly AdvanceEvent[]): string[] {
  return events.map((event) => event.id);
}

function assertEventsEqual(left: RunResult, right: RunResult): void {
  assert.deepEqual(eventIds(right.events), eventIds(left.events));
  for (const ids of [eventIds(left.events), eventIds(right.events)]) {
    assert.equal(new Set(ids).size, ids.length, '事件 ID 不唯一');
  }
}

function pathBoundaries(path: ArcPath): number[] {
  const result = new Set<number>([0, path.length]);
  const visit = (descriptor: PathDescriptor): void => {
    if (descriptor.kind === 'reverse') {
      let offset = 0;
      for (const segment of descriptor.segments) {
        result.add(offset);
        offset += Math.abs(segment.to - segment.from);
      }
      result.add(offset);
      return;
    }
    if (descriptor.kind === 'composite') {
      for (const part of descriptor.parts) visit(part);
    }
  };
  visit(path.descriptor);
  return [...result].sort((a, b) => a - b);
}

function assertSamePath(left: ArcPath, right: ArcPath): void {
  assert.ok(Math.abs(left.length - right.length) < 1e-9, '路线弧长一致');
  const points = new Set<number>(pathBoundaries(left));
  for (let index = 0; index <= 32; index += 1) points.add((left.length * index) / 32);
  for (const progress of points) {
    const a = left.pointAt(progress);
    const b = right.pointAt(progress);
    assert.ok(distance(a, b) < 1e-9, `pointAt(${progress}) 不一致`);
  }
}

function assertSameFinal(left: RunResult, right: RunResult): void {
  assert.deepEqual(json(encodeState(right.state)), json(encodeState(left.state)));
  assertEventsEqual(left, right);
  assert.equal(left.state.ballOwner, right.state.ballOwner);
  for (const runner of left.state.runners) {
    const other = right.state.runners.find((item) => item.id === runner.id)!;
    assert.ok(
      distance(
        runnerPositionAt(runner, left.state.time),
        runnerPositionAt(other, right.state.time),
      ) < 1e-9,
      `跑者 ${runner.id} 位置一致`,
    );
  }
  for (const fielder of left.state.fielders) {
    const other = right.state.fielders.find((item) => item.id === fielder.id)!;
    assert.ok(
      distance(
        fielderPositionAt(fielder, left.state.time),
        fielderPositionAt(other, right.state.time),
      ) < 1e-9,
      `守备 ${fielder.id} 位置一致`,
    );
  }
}

function freeBallState(): AdvanceState {
  const ball = createGroundBall({
    id: 'ball',
    commandId: 'ball#0',
    startTime: 0,
    roll: buildGroundRoll({
      start: { x: 10, y: 10 },
      direction: { x: 0, y: 1 },
      initialSpeed: 0,
      decels: [2],
    }),
  });
  return createAdvanceState({ field: DEFAULT_FIELD, ball, fielders: nineFielders() });
}

test('恢复：自由球接球→传球，准备中与飞行中各保存一次→throwComplete', () => {
  const opportunity = advanceTo(freeBallState(), 1);
  assert.equal(opportunity.pause?.reason, 'catchChoice');
  const caught = decideCatch(opportunity.state, {
    opportunityId: opportunity.state.pendingCatch!.id,
    fielderId: 'CF',
    result: 'catch',
  });
  const thrown = scheduleThrowAtPause(caught, { receiverId: 'SS', receivePoint: bases.first });
  const plan = thrown.throw!.plan;
  assert.ok(plan.releaseTime > thrown.time, '释放时刻晚于安排时刻');
  assert.ok(plan.arriveTime > plan.releaseTime, '到达晚于释放');

  const prepTime = (thrown.time + plan.releaseTime) / 2;
  const flightTime = plan.releaseTime + plan.flightDuration / 2;
  assert.ok(prepTime < plan.releaseTime);
  assert.ok(flightTime > plan.releaseTime && flightTime < plan.arriveTime);

  for (const [label, saveTime] of [
    ['准备中', prepTime],
    ['飞行中', flightTime],
  ] as const) {
    const before = advanceTo(resumeSimulation(thrown), saveTime).state;
    assert.ok(before.throw !== null, `${label}保存点应存在传球`);
    assert.ok(Math.abs(before.time - saveTime) < 1e-9, `${label}保存时刻准确`);
    const restored = saveAndRestore(before);
    assert.deepEqual(json(encodeState(restored)), json(encodeState(before)));
    const left = advanceToEvent(before, 'throwComplete');
    const right = advanceToEvent(restored, 'throwComplete');
    assertSameFinal(left, right);
  }
});

test('恢复：外野漏接 → 0.1 s 后保存（recovery 未完成）→ recoveryComplete', () => {
  const opportunity = advanceTo(freeBallState(), 1);
  const dropped = decideCatch(opportunity.state, {
    opportunityId: opportunity.state.pendingCatch!.id,
    fielderId: 'CF',
    result: 'drop',
  });
  const before = advanceTo(resumeSimulation(dropped), dropped.time + 0.1).state;
  assert.ok(before.recovery !== null, '保存时恢复存在且未完成');
  const frozen = { ...before, paused: true };
  const during = advanceTo(frozen, frozen.time + 10);
  assert.deepEqual(json(during.state), json(frozen), '手动暂停冻结状态');

  const restored = saveAndRestore(before);
  assert.deepEqual(json(encodeState(restored)), json(encodeState(before)));
  const left = advanceToEvent(before, 'recoveryComplete');
  const right = advanceToEvent(restored, 'recoveryComplete');
  assertSameFinal(left, right);
});

test('恢复：投球中保存 → pitchCaught（球权交 C）', () => {
  const prepared = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    pitchReady: true,
    ballOwner: 'P',
    ball: createGroundBall({
      id: 'ball',
      commandId: 'ball#0',
      startTime: 0,
      roll: buildGroundRoll({
        start: bases.home,
        direction: { x: 0, y: 1 },
        initialSpeed: 0,
        decels: [2],
      }),
    }),
    fielders: nineFielders(),
    runners: [createRunnerBody({ id: 'r1', path: linePath(bases.home, bases.second), speed: 6 })],
    pitchConfig: { runDelay: 0, pitchDuration: 0.5 },
  });
  const started = startPitchAtPause(prepared);
  const before = advanceTo(resumeSimulation(started), started.time + 0.2).state;
  assert.ok(before.pitch !== null, '保存时投球进行中');
  const restored = saveAndRestore(before);
  assert.deepEqual(json(encodeState(restored)), json(encodeState(before)));
  const left = advanceToEvent(before, 'pitchCaught');
  const right = advanceToEvent(restored, 'pitchCaught');
  assertSameFinal(left, right);
  assert.equal(left.state.ballOwner, 'C');
  assert.ok(Math.abs(left.state.time - 0.5) < 1e-9);
});

test('恢复：曲线换线→返回途中保存→pointAt 与最终位置一致', () => {
  const curve = twoBagPath(bases.home, bases.first, bases.second, {
    bandwidth: 0.3 * DEFAULT_FIELD.baseDistance,
  });
  const initial = createAdvanceState({
    field: DEFAULT_FIELD,
    paused: true,
    time: curve.length / 5,
    fielders: nineFielders(),
    runners: [
      createRunnerBody({
        id: 'r1',
        path: curve,
        speed: 5,
        startProgress: curve.length,
        limitProgress: curve.length,
        traveledSegments: [{ stageCommandId: 'r1#0', path: curve, fromProgress: 0, toProgress: curve.length }],
      }),
    ],
  });
  const rerouted = retargetToBase(initial, 'r1', 'third', 'direct');
  const moved = advanceTo(resumeSimulation(rerouted), initial.time + 0.4).state;
  const returning = returnToBaseAtPause({ ...moved, paused: true }, 'r1', 'home');
  const before = advanceTo(resumeSimulation(returning), returning.time + 0.2).state;
  assert.ok(before.runners[0].returning, '保存时仍在返回途中');

  const restored = saveAndRestore(before);
  assert.deepEqual(json(encodeState(restored)), json(encodeState(before)));
  assertSamePath(before.runners[0].path, restored.runners[0].path);

  const left = advanceToEvent(before, 'runnerArrived');
  const right = advanceToEvent(restored, 'runnerArrived');
  assertSameFinal(left, right);
  assert.ok(
    distance(runnerPositionAt(left.state.runners[0], left.state.time), bases.home) < 1e-6,
    '左侧到达本垒',
  );
  assert.ok(
    distance(runnerPositionAt(right.state.runners[0], right.state.time), bases.home) < 1e-6,
    '恢复后到达本垒',
  );
});

test('恢复：pendingCatch 暂停恢复后决策继续', () => {
  const opportunity = advanceTo(freeBallState(), 1);
  assert.equal(opportunity.pause?.reason, 'catchChoice');
  const restored = saveAndRestore(opportunity.state);
  assert.deepEqual(json(encodeState(restored)), json(encodeState(opportunity.state)));
  const decided = decideCatch(restored, {
    opportunityId: restored.pendingCatch!.id,
    fielderId: 'CF',
    result: 'catch',
  });
  assert.equal(decided.ballOwner, 'CF');
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {caseSetup} from '../src/state/trainingCases';
import {startScenario, type SetupState} from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  nextSessionEvent,
  pauseSession,
  resumeSession,
  stopChase,
} from '../src/state/scenario';
import {distance} from '../src/domain/geometry';
import {fielderPositionAt, runnerPositionAt} from '../src/simulation/advance';
import {rundownThrowOption} from '../src/simulation/rundown';
import {encodeSession, decodeSessionJson} from '../src/state/sessionCodec';
import {encodeState} from '../src/storage/codec';

function assertNear(actual: unknown, expected: unknown, path = '$'): void {
  if (typeof actual === 'number' && typeof expected === 'number') {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${path}: ${actual} vs ${expected}`);
    return;
  }
  if (Array.isArray(actual) || Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && Array.isArray(expected), `${path}: array 类型不一致`);
    assert.equal(actual.length, expected.length, `${path}: 数组长度`);
    for (let i = 0; i < actual.length; i += 1) assertNear(actual[i], expected[i], `${path}[${i}]`);
    return;
  }
  if (actual !== null && expected !== null && typeof actual === 'object' && typeof expected === 'object') {
    const a = JSON.parse(JSON.stringify(actual)) as Record<string, unknown>;
    const b = JSON.parse(JSON.stringify(expected)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${path}: 键集合`);
    for (const key of Object.keys(a)) assertNear(a[key], b[key], `${path}.${key}`);
    return;
  }
  assert.deepEqual(actual, expected, path);
}

function catchPause(id = 'b32-auto') {
  const s = nextSessionEvent(pauseSession(startScenario(caseSetup('rundown'), {id}))).session;
  assert.equal(s.state.pauseReason, 'throwComplete');
  assert.equal(s.state.ballOwner, '1B');
  return s;
}

function advanceToNextPause(s: ReturnType<typeof startScenario>, maxSeconds = 12) {
  let current = s;
  const end = s.state.time + maxSeconds;
  while (current.state.time < end - 1e-9) {
    if (current.status === 'paused') return current;
    current = advanceSession(current, Math.min(end, current.state.time + 0.05));
    if (current.status === 'paused') return current;
  }
  return current;
}

/** 只点“继续”后的真实自动循环：捕获自动传球 plan，直到接稳/出局/安全。 */
function runOneAutoCatch(s: ReturnType<typeof startScenario>) {
  let current = resumeSession(s);
  let plan: NonNullable<ReturnType<typeof startScenario>['state']['throw']> | null = null;
  const start = current.state.time;
  while (current.state.time < start + 12) {
    current = advanceSession(current, current.state.time + 0.05);
    if (current.state.throw && plan === null) plan = current.state.throw;
    if (current.status === 'paused') {
      if (current.state.pauseReason === 'throwComplete' || current.state.outRunners.length > 0 || !current.state.rules?.chaseRunnerId) break;
      current = resumeSession(current);
    }
    if (!current.state.rules?.chaseRunnerId) break;
  }
  return {session: current, plan};
}

test('beta32 默认自动夹杀：只点继续，首接后自动追传至少三段', () => {
  let s = catchPause('b32-default-auto');
  assert.equal(s.state.rules?.autoRundown, true);
  assert.equal(s.state.rules?.rundownManual ?? false, false);
  const firstOwner = s.state.ballOwner;
  const logs: {thrower: string; receiver: string; endpoint: string}[] = [];
  let reverse = false;
  for (let leg = 0; leg < 3; leg += 1) {
    assert.equal(s.state.pauseReason, 'throwComplete', `leg ${leg} 从接稳暂停继续`);
    const before = s.state.rules?.autoRundownLog?.length ?? 0;
    const result = runOneAutoCatch(s);
    s = result.session;
    assert.equal(s.state.pauseReason, 'throwComplete', `leg ${leg} 自动传球后接稳暂停`);
    assert.ok(s.state.rules?.chaseRunnerId, `leg ${leg} 接稳后仍追同一跑者`);
    assert.ok(result.plan, `leg ${leg} 实际发出自动传球`);
    const log = s.state.rules?.autoRundownLog ?? [];
    assert.equal(log.length, before + 1, '每次接稳只记一条自动传球');
    const entry = log[log.length - 1]!;
    assert.equal(entry.throwerId, result.plan.throwerId);
    assert.equal(entry.receiverId, result.plan.receiverId);
    assert.equal(s.state.ballOwner, entry.receiverId);
    assert.ok(entry.reason.includes('跑者距'));
    assert.match(entry.reason, /一垒|二垒/);
    assert.ok(!entry.reason.includes('first') && !entry.reason.includes('second'));
    assert.ok(entry.time <= s.state.time);
    logs.push(entry);
    if (entry.endpoint === 'first') reverse = true;
  }
  assert.ok(logs.length >= 3);
  assert.ok(logs.some((x) => x.endpoint === 'second'), '向二垒端逃时传二垒');
  assert.ok(reverse, '反向回一垒时传一垒端，不能固定只传二垒');
  assert.notEqual(firstOwner, s.state.ballOwner);
  assert.ok(s.state.rules?.autoRundownLog!.length <= 3);
});

test('beta32 能先真实触杀时不白传', () => {
  const setup = {...caseSetup('rundown'), pickoffReaction: 'hold' as const};
  let s = nextSessionEvent(pauseSession(startScenario(setup, {id: 'b32-no-free-throw'}))).session;
  assert.equal(s.state.rules?.autoRundown, true);
  s = resumeSession(s);
  const end = s.state.time + 10;
  while (s.state.time < end && s.state.outRunners.length === 0) {
    s = advanceSession(s, s.state.time + 0.1);
    if (s.status === 'paused' && s.state.outRunners.length === 0) s = resumeSession(s);
  }
  assert.equal(s.state.pauseReason, 'autoOut');
  assert.equal(s.state.outRunners[0]!.reason, 'tag');
  assert.equal(s.state.rules?.autoRundownLog?.length ?? 0, 0, '可直接触杀时不得自动白传');
  assert.equal(s.state.rules?.chaseRunnerId, null);
});

test('beta32 接球队员未就位：自动传球等待真实移动，不瞬移', () => {
  let s = catchPause('b32-wait-receiver');
  // 把二垒端两人放到很远；仍由真实速度跑到接应点。
  const state = {
    ...s.state,
    fielders: s.state.fielders.map((f) => ['2B', 'SS'].includes(f.id)
      ? {...f, startPosition: {x: 0, y: 26}, target: {x: 0, y: 26}, startTime: s.state.time, movementRevision: f.movementRevision + 1}
      : f),
  };
  s = {...s, state, branches: {...s.branches, [s.currentBranch]: {...s.branches[s.currentBranch], state}}};
  const result = runOneAutoCatch(s);
  assert.ok(result.plan, '仍然发出自动传球');
  assert.ok(result.plan!.plan.receiverMoveTime > 0.5, '接球者移动时间被真实计入');
  const complete = result.session;
  assert.equal(complete.state.pauseReason, 'throwComplete');
  assert.ok(distance(fielderPositionAt(complete.state.fielders.find((f) => f.id === result.plan!.receiverId)!, complete.state.time), result.plan!.plan.receivePoint) < 1e-6, '接稳位置就是计划接应点');
});

test('beta32 跑者手动只接管跑者；防守传球/持球目标才转手动', () => {
  let s = catchPause('b32-manual-separation');
  s = applyScenarioCommand(s, {kind: 'return', runnerId: 'runner1', base: 'first'});
  assert.equal(s.state.rules?.rundownManual ?? false, false, '跑者手动不关闭守备自动');
  assert.equal(s.state.rules?.autoRundown, true);

  let manual = catchPause('b32-manual-defense');
  const option = rundownThrowOption(manual.state, 'next');
  assert.ok(option);
  manual = applyScenarioCommand(manual, {kind: 'throw', receiverId: option!.receiverId, receivePoint: option!.receivePoint});
  assert.equal(manual.state.rules?.rundownManual, true, '用户主动传球后本次夹杀转手动');
  manual = nextSessionEvent(manual).session;
  assert.equal(manual.state.pauseReason, 'throwComplete');
  const logAfterManual = manual.state.rules?.autoRundownLog?.length ?? 0;
  assert.equal(logAfterManual, 0, '手动传球不能被标成自动');
  manual = resumeSession(manual);
  manual = advanceSession(manual, manual.state.time + 0.6);
  manual = pauseSession(manual);
  assert.equal(manual.state.rules?.autoRundownLog?.length ?? 0, logAfterManual, '手动期间自动不得抢改');
  manual = applyScenarioCommand(manual, {kind: 'rundownAuto', enabled: true});
  assert.equal(manual.state.rules?.rundownManual, false);
  const result = runOneAutoCatch(manual);
  assert.ok((result.session.state.rules?.autoRundownLog?.length ?? 0) > logAfterManual, '恢复自动后继续自动传球');
});

test('beta32 手动停止追击后不残留自动意图，暂停时可恢复自动', () => {
  let s = catchPause('b32-stop');
  s = resumeSession(s);
  s = advanceSession(s, s.state.time + 0.3);
  s = pauseSession(s);
  s = stopChase(s);
  assert.equal(s.state.rules?.chaseRunnerId, null);
  assert.equal(s.state.rules?.rundownRotations, undefined);
  assert.equal(s.state.rules?.rundownRoles, undefined);
  const logAfterStop = s.state.rules?.autoRundownLog?.length ?? 0;
  s = resumeSession(s);
  s = advanceSession(s, s.state.time + 1);
  s = pauseSession(s);
  assert.equal(s.state.rules?.autoRundownLog?.length ?? 0, logAfterStop, '停止后不得继续自动传球');
  assert.equal(s.state.throw, null);
  s = applyScenarioCommand(s, {kind: 'rundownAuto', enabled: true});
  assert.equal(s.state.rules?.autoRundown, true);
  assert.equal(s.state.rules?.rundownManual, false);
});

test('beta32 手动其他队员目标保留，自动选接者不覆盖', () => {
  let s = catchPause('b32-manual-other');
  const manualTarget = {x: 12, y: 42};
  s = applyScenarioCommand(s, {kind: 'fielderTarget', fielderId: 'SS', target: manualTarget});
  assert.equal(s.state.fielders.find((f) => f.id === 'SS')!.targetKind, 'manual');
  const result = runOneAutoCatch(s);
  assert.ok(result.plan);
  assert.notEqual(result.plan!.receiverId, 'SS', '自动不能选择已手动接管的目标');
  assert.deepEqual(result.session.state.fielders.find((f) => f.id === 'SS')!.target, manualTarget);
});

test('beta32 自动三段：整段与0.1秒分段+中途读档一致', () => {
  const run = (split: boolean, readBack: boolean) => {
    let s = catchPause(split ? 'b32-split' : 'b32-whole');
    for (let leg = 0; leg < 3; leg += 1) {
      s = resumeSession(s);
      const target = s.state.time + 5;
      if (split) {
        while (s.state.time < target - 1e-9) {
          if (s.status === 'paused') break;
          s = advanceSession(s, Math.min(target, s.state.time + 0.1));
          if (s.status !== 'running') break;
        }
      } else {
        s = advanceSession(s, target);
      }
      if (s.status !== 'paused') s = pauseSession(s);
      if (s.state.pauseReason !== 'throwComplete' || !s.state.rules?.chaseRunnerId) break;
      if (readBack && leg === 1) s = decodeSessionJson(JSON.stringify(encodeSession(s)));
      console.log('DEBUG', split ? 'split' : 'whole', leg, s.state.time, JSON.stringify(s.state.rules?.autoRundownLog));
    }
    return s;
  };
  const whole = run(false, false);
  const split = run(true, true);
  assert.equal(whole.state.time, split.state.time);
  assert.deepEqual(whole.state.rules?.autoRundownLog, split.state.rules?.autoRundownLog);
  assert.deepEqual(whole.events.map((e) => e.id), split.events.map((e) => e.id));
  for (const f of whole.state.fielders) {
    const other = split.state.fielders.find((x) => x.id === f.id)!;
    assert.ok(distance(fielderPositionAt(f, whole.state.time), fielderPositionAt(other, split.state.time)) < 1e-9);
  }
  for (const r of whole.state.runners) {
    const other = split.state.runners.find((x) => x.id === r.id)!;
    assert.ok(distance(runnerPositionAt(r, whole.state.time), runnerPositionAt(other, split.state.time)) < 1e-9);
  }
});

test('beta32 自动三段：0.016/0.05/0.1/随机步长与整段完整状态一致（RAF无关）', () => {
  const run = (step: number | 'whole', readBack: boolean) => {
    let s = catchPause(`b32-step-${String(step).replace(/[^a-z0-9_-]/gi, '_')}`);
    for (let leg = 0; leg < 3; leg += 1) {
      s = resumeSession(s);
      let guard = 0;
      while (s.status === 'running' && guard < 400) {
        guard += 1;
        const delta = step === 'whole' ? 10 : step;
        s = advanceSession(s, s.state.time + delta);
        if (s.status !== 'running') break;
        if (step === 'whole') break;
      }
      if (s.status !== 'paused') s = pauseSession(s);
      if (s.state.pauseReason !== 'throwComplete' || !s.state.rules?.chaseRunnerId) break;
      if (readBack && leg === 1) s = decodeSessionJson(JSON.stringify(encodeSession(s)));
    }
    return s;
  };
  const whole = run('whole', false);
  const fixtures: {label: string; step: number | 'whole'; readBack: boolean}[] = [
    {label: '0.016', step: 0.016, readBack: false},
    {label: '0.05', step: 0.05, readBack: true},
    {label: '0.1', step: 0.1, readBack: false},
    {label: '0.25', step: 0.25, readBack: true},
    {label: 'random', step: 0.037, readBack: true},
  ];
  for (const item of fixtures) {
    const other = run(item.step, item.readBack);
    assert.ok(Math.abs(other.state.time - whole.state.time) < 1e-9, `${item.label} 时间 ${other.state.time} vs ${whole.state.time}`);
    assert.deepEqual(other.events.map((e) => e.id), whole.events.map((e) => e.id), `${item.label} 事件`);
    assertNear(encodeState(other.state).state, encodeState(whole.state).state, `${item.label} state`);
  }
});

test('beta32 旧准备缺自动字段：保留人工传球语义，不注入自动指令', () => {
  const setup = caseSetup('rundown');
  const {autoRundown: _omit, ...oldSetup} = setup;
  let s = nextSessionEvent(pauseSession(startScenario(oldSetup as SetupState, {id: 'b32-old-manual'}))).session;
  assert.equal(s.state.rules?.autoRundown, false);
  const owner = s.state.ballOwner;
  s = resumeSession(s);
  for (let i = 0; i < 50; i += 1) {
    s = advanceSession(s, s.state.time + 0.1);
    if (s.status === 'paused') {
      if (s.state.outRunners.length > 0 || !s.state.rules?.chaseRunnerId) break;
      s = resumeSession(s);
    }
  }
  assert.equal(s.state.rules?.autoRundownLog?.length ?? 0, 0);
  assert.equal(s.state.throw, null);
  assert.equal(s.state.ballOwner, owner);
});

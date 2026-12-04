import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {caseSetup} from '../src/state/trainingCases';
import {startScenario} from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  beginChase,
  nextSessionEvent,
  pauseSession,
  resumeSession,
  stopChase,
  throwToRundownEnd,
} from '../src/state/scenario';
import {decodeSession, encodeSession, encodeSessionJson, decodeSessionJson} from '../src/state/sessionCodec';
import {encodeState} from '../src/storage/codec';
import {rundownConfigOf} from '../src/domain/config';
import {baseCoordinates, distance} from '../src/domain/geometry';
import {fielderPositionAt, runnerPositionAt} from '../src/simulation/advance';
import {applyRundownTurn, applyRundownWait, rundownStamina} from '../src/simulation/rundown';
import {holdAtPause, continueAtPause} from '../src/simulation/runnerControl';
import {issueThrowCommand} from '../src/simulation/throw';

const roundtrip = (s: ReturnType<typeof startScenario>) =>
  decodeSessionJson(encodeSessionJson(encodeSession(s)));

/** 结构/字符串精确，数字 1e-9 容差；undefined 字段按 JSON 语义忽略。 */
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
    const normalize = (value: Record<string, unknown>) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
    const a = normalize(actual as Record<string, unknown>);
    const b = normalize(expected as Record<string, unknown>);
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${path}: 键集合`);
    for (const key of Object.keys(a)) assertNear(a[key], b[key], `${path}.${key}`);
    return;
  }
  assert.deepEqual(actual, expected, path);
}

function firstCatch() {
  let s = nextSessionEvent(pauseSession(startScenario(caseSetup('rundown'), {id: 'b31-fixture'}))).session;
  assert.equal(s.state.ballOwner, '1B');
  assert.equal(s.state.pauseReason, 'throwComplete');
  return s;
}

function chaseAtPause() {
  let s = firstCatch();
  s = beginChase(s, 'runner1');
  assert.equal(s.status, 'paused');
  assert.equal(s.state.rules?.chaseRunnerId, 'runner1');
  return s;
}

function advanceRunning(s: ReturnType<typeof startScenario>, until: number) {
  let current = s;
  while (current.state.time < until - 1e-9) {
    if (current.status === 'paused') current = resumeSession(current);
    current = advanceSession(current, Math.min(until, current.state.time + 0.05));
    if (current.status !== 'running') break;
  }
  return current;
}

function completeThrow(s: ReturnType<typeof startScenario>) {
  let current = s;
  for (let i = 0; i < 120; i += 1) {
    if (current.state.pauseReason === 'throwComplete' || !current.state.rules?.chaseRunnerId) return current;
    current = nextSessionEvent(current.status === 'paused' ? current : pauseSession(current)).session;
  }
  return current;
}

test('beta31 真实四段往返：每段接稳暂停、实际队员两端接替且不重叠', () => {
  let s = firstCatch();
  const completed: {leg: number; from: string; to: string; endpoint: string}[] = [];
  for (let leg = 0; leg < 4; leg += 1) {
    assert.ok(s.state.rules?.chaseRunnerId, `leg ${leg} 仍有夹杀目标`);
    s = resumeSession(beginChase(s, 'runner1'));
    s = advanceRunning(s, s.state.time + 0.95);
    assert.ok(s.state.rules?.chaseRunnerId, `leg ${leg} 跑者未被自动安全结束`);
    const from = s.state.ballOwner!;
    const fromPoint = fielderPositionAt(s.state.fielders.find((f) => f.id === from)!, s.state.time);
    const sent = throwToRundownEnd(pauseSession(s), leg % 2 === 0 ? 'next' : 'back');
    const plan = sent.session.state.throw!.plan;
    assert.equal(plan.throwerMoveTime, 0, '随时传球从当前真实位置出手，不先跑旧目标');
    assert.ok(distance(plan.releasePosition, fromPoint) < 1e-9, '出手点就是点击时位置');
    assert.equal(sent.session.state.ballOwner, from, '出手前仍由原持球者持球');
    const expectedBase = from === '1B' || from === 'P' ? 'first' : 'second';
    assert.equal(sent.session.state.rules!.rundownRotations![from]!.base, expectedBase, `${from} 退出后回原负责端`);
    s = completeThrow(sent.session);
    assert.equal(s.state.pauseReason, 'throwComplete', `leg ${leg} 接稳暂停`);
    assert.equal(s.state.ballOwner, sent.option.receiverId, '实际接球队员接稳');
    assert.ok(s.state.rules?.chaseRunnerId, `leg ${leg} 接稳后仍可继续追同一跑者`);
    completed.push({leg, from, to: sent.option.receiverId, endpoint: sent.option.endpoint});
    const near = s.state.fielders.filter((f) => ['1B', 'P', '2B', 'SS'].includes(f.id));
    for (let i = 0; i < near.length; i += 1) {
      for (let j = i + 1; j < near.length; j += 1) {
        const a = fielderPositionAt(near[i]!, s.state.time);
        const b = fielderPositionAt(near[j]!, s.state.time);
        assert.ok(distance(a, b) > 1.5, `${near[i]!.id}/${near[j]!.id} 在 leg ${leg} 不得重叠`);
      }
    }
  }
  assert.ok(completed.length >= 3, '至少完成三段真实交球');
  assert.ok(completed.some((item) => item.from === '1B'));
  assert.ok(completed.some((item) => item.from === '2B' || item.from === 'SS' || item.from === 'P'));
  assert.deepEqual(roundtrip(s).state.rules, s.state.rules);
});

test('beta31 初始P牵制不轮转；普通接球后的夹杀首传仍按固定端轮转', () => {
  // 初始 P→1B 是牵制动作，不应生成夹杀轮转。
  const initial = startScenario(caseSetup('rundown'), {id: 'b31-pickoff-first'}).state;
  assert.equal(initial.rules?.rundownStarted, undefined);
  assert.equal(initial.rules?.rundownRotations, undefined);

  // 模拟普通击球接住后的状态：没有 receivedThrow/rundownStarted，但有 lastCatch。
  let s = chaseAtPause();
  const state = {
    ...s.state,
    receivedThrow: false,
    rundownStarted: false,
    rules: {...s.state.rules!, rundownStarted: false, rundownRotations: undefined},
    lastCatch: {fielderId: '1B', type: 'ground' as const, time: s.state.time},
  };
  const thrown = issueThrowCommand(state, {
    receiverId: '2B',
    receivePoint: baseCoordinates(state.field).second,
  });
  assert.equal(thrown.rules?.rundownRotations?.['1B']?.base, 'first', '普通接球后的首传也按 1B 原端轮转');
});

test('beta31 反向才扣体力与转身，重复同向/hold/resume 不刷扣，速度有下限', () => {
  const s = chaseAtPause();
  const config = rundownConfigOf(s.state.rundownConfig);
  assert.equal(config.fatigueEnabled, true);
  const base = s.state.runners[0]!;
  const baseSpeed = base.baseSpeed ?? base.speed;
  let state = applyRundownTurn(s.state, 'runner1', 1, s.state.time);
  const stamina0 = state.runners[0]!.stamina!;
  state = applyRundownTurn(state, 'runner1', -1, s.state.time);
  const stamina1 = state.runners[0]!.stamina!;
  assert.ok(stamina1 < stamina0 - 1e-9, '真实反向扣体力');
  assert.equal(state.rules!.rundownTurn!.runner1!.waitUntil, s.state.time + config.turnDelay);
  assert.ok(state.runners[0]!.speed >= baseSpeed * config.minSpeedFactor - 1e-9);
  assert.ok(state.runners[0]!.speed > 0);

  const same = applyRundownTurn(state, 'runner1', -1, s.state.time + 0.001);
  assert.equal(same.runners[0]!.stamina, stamina1, '同一方向重复点击不重复扣');
  assert.equal(same.rules!.rundownTurn!.runner1!.waitUntil, s.state.time + config.turnDelay);

  const held = holdAtPause(state, 'runner1');
  const waited = applyRundownWait(held, 'runner1', s.state.time);
  assert.ok(waited.runners[0]!.startTime! >= s.state.time + config.turnDelay - 1e-9, 'hold 不取消未完成转身等待');
  const resumed = continueAtPause(waited, 'runner1');
  const waitedAgain = applyRundownWait(resumed, 'runner1', s.state.time);
  assert.ok(waitedAgain.runners[0]!.startTime! >= s.state.time + config.turnDelay - 1e-9, 'resume 不取消未完成等待');

  // 快速连续反转到另一方向：真实反转仍要付费，不能借最短间隔免费。
  let many = waitedAgain;
  for (let i = 0; i < 12; i += 1) {
    many = applyRundownTurn(many, 'runner1', i % 2 === 0 ? 1 : -1, s.state.time + 0.01);
  }
  assert.ok(rundownStamina(many.runners[0]!) < 0.05, '反复折返体力下降');
  assert.ok(many.runners[0]!.speed >= baseSpeed * config.minSpeedFactor - 1e-9, '速度不低于训练下限');
  assert.ok(many.runners[0]!.speed > 0, '速度不会变成 0 或负数');
});

test('beta31 停止追击先重基：当前位置/历史不跳变，轮转清理，可再次开始', () => {
  let s = chaseAtPause();
  s = resumeSession(s);
  s = advanceRunning(s, s.state.time + 0.5);
  s = pauseSession(s);
  const before = runnerPositionAt(s.state.runners[0]!, s.state.time);
  const beforeRound = roundtrip(s);
  s = stopChase(s);
  assert.equal(s.state.rules?.chaseRunnerId, null);
  assert.equal(s.state.rules?.rundownRotations, undefined);
  assert.equal(s.state.rules?.rundownRoles, undefined);
  assert.equal(s.state.rules?.rundownTurn, undefined);
  assert.equal(s.state.rules?.rundownTrace, undefined);
  assert.deepEqual(runnerPositionAt(s.state.runners[0]!, s.state.time), before, '停止恢复速度不得改变当前位置');
  assert.deepEqual(roundtrip(s).state.rules, s.state.rules);
  assert.ok(beforeRound.state.time <= s.state.time + 1e-9);

  const restarted = beginChase(s, 'runner1');
  assert.deepEqual(runnerPositionAt(restarted.state.runners[0]!, restarted.state.time), before, '再次开始也不能改变过去位移');
  assert.equal(restarted.state.runners[0]!.speed, restarted.state.runners[0]!.baseSpeed);
});

test('beta31 安全回垒与真实触杀出局都会清理追击和轮转', () => {
  // 真实返垒反应：防守仍在初始牵制传球中，跑者实际跑回一垒，不靠人工判定安全。
  const safeSetup = {...caseSetup('rundown'), pickoffReaction: 'return' as const};
  let safe = nextSessionEvent(pauseSession(startScenario(safeSetup, {id: 'b31-safe'}))).session;
  assert.equal(safe.state.pauseReason, 'throwComplete');
  assert.ok(distance(runnerPositionAt(safe.state.runners[0]!, safe.state.time), baseCoordinates(safe.state.field).first) < 0.2, '跑者真实回到一垒');
  assert.equal(safe.state.rules?.chaseRunnerId, null, '安全回到一垒后停止追击');
  assert.equal(safe.state.rules?.rundownRotations, undefined);
  assert.equal(safe.state.rules?.rundownRoles, undefined);

  // 真实追击触杀：跑者停在垒间，持球者接触后自动出局，不是手工点“确认出局”。
  const outSetup = {...caseSetup('rundown'), pickoffReaction: 'hold' as const};
  let out = nextSessionEvent(pauseSession(startScenario(outSetup, {id: 'b31-tag'}))).session;
  assert.equal(out.state.pauseReason, 'throwComplete');
  out = beginChase(out, 'runner1');
  const chaseStart = out.state.time;
  out = resumeSession(out);
  // 共享时钟继续推进；遇到其他暂停按语义恢复，直到真实触杀或 10 s 上限。
  for (let i = 0; i < 100 && out.state.outRunners.length === 0; i += 1) {
    out = advanceSession(out, out.state.time + 0.1);
    if (out.status === 'paused' && out.state.outRunners.length === 0) out = resumeSession(out);
  }
  assert.equal(out.state.pauseReason, 'autoOut', '真实追击应自动触杀暂停');
  assert.equal(out.state.outRunners[0]!.reason, 'tag');
  assert.ok(out.state.time > chaseStart);
  const holder = out.state.fielders.find((f) => f.id === out.state.ballOwner);
  assert.ok(holder, '触杀时仍有人持球');
  assert.ok(distance(fielderPositionAt(holder!, out.state.time), out.state.outRunners[0]!.position) <= 0.350001, '触碰距离内才出局');
  assert.equal(out.state.rules?.chaseRunnerId, null, '触杀出局后清理追击');
  assert.equal(out.state.rules?.rundownRotations, undefined);
  assert.equal(out.state.rules?.rundownRoles, undefined);
});

test('beta31 三段追传：整段推进与0.1秒分段/中途读档一致', () => {
  const run = (source: ReturnType<typeof startScenario>, split: boolean, readBack: boolean) => {
    let s = source;
    let throws = 0;
    for (let leg = 0; leg < 3; leg += 1) {
      s = resumeSession(beginChase(s, 'runner1'));
      const target = s.state.time + 0.95;
      if (split) {
        while (s.state.time < target - 1e-9) {
          if (s.status === 'paused') s = resumeSession(s);
          s = advanceSession(s, Math.min(target, s.state.time + 0.1));
          if (s.status !== 'running') break;
        }
      } else {
        s = advanceSession(s, target);
      }
      if (!s.state.rules?.chaseRunnerId) break;
      s = throwToRundownEnd(pauseSession(s), leg % 2 === 0 ? 'next' : 'back').session;
      s = completeThrow(s);
      throws += 1;
      if (readBack && leg === 1) {
        s = roundtrip(s);
      }
      if (!s.state.rules?.chaseRunnerId || s.state.pauseReason !== 'throwComplete') break;
    }
    return {session: s, throws};
  };
  const whole = run(firstCatch(), false, false);
  const split = run(firstCatch(), true, true);
  assert.ok(whole.throws >= 3, '整段至少完成三段交球');
  assert.ok(split.throws >= 3, '分段至少完成三段交球');
  assert.ok(Math.abs(whole.session.state.time - split.session.state.time) < 1e-9);
  assert.deepEqual(split.session.events.map((e) => e.id), whole.session.events.map((e) => e.id));
  assertNear(encodeState(split.session.state).state, encodeState(whole.session.state).state, 'state');
  for (const f of whole.session.state.fielders) {
    const other = split.session.state.fielders.find((x) => x.id === f.id)!;
    const gap = distance(fielderPositionAt(f, whole.session.state.time), fielderPositionAt(other, split.session.state.time));
    assert.ok(gap < 1e-9, `${f.id} 分段位置差 ${gap}`);
  }
  for (const r of whole.session.state.runners) {
    const other = split.session.state.runners.find((x) => x.id === r.id)!;
    const gap = distance(runnerPositionAt(r, whole.session.state.time), runnerPositionAt(other, split.session.state.time));
    assert.ok(gap < 1e-9, `${r.id} 分段位置差 ${gap}`);
  }
});

test('beta31 非法新增体力/职责/配置/等待字段被拒绝', () => {
  const base = JSON.parse(encodeSessionJson(encodeSession(chaseAtPause())));
  const cases: {label: string; mutate: (data: any) => void; pattern: RegExp}[] = [
    {label: 'stamina', mutate: (data) => { data.scenario.statePool.find((x: any) => x.runners?.length).runners[0].stamina = 2; }, pattern: /runner\.stamina/},
    {label: 'roles', mutate: (data) => { const state = data.scenario.statePool.find((x: any) => x.rules?.rundownRoles); state.rules.rundownRoles['1B'].base = 'bogus'; }, pattern: /夹杀端点职责/},
    {label: 'turnWait', mutate: (data) => { const state = data.scenario.statePool.find((x: any) => x.rules?.rundownTurn); state.rules.rundownTurn.runner1.waitUntil = 'later'; }, pattern: /夹杀转身等待结束/},
    {label: 'config', mutate: (data) => { data.scenario.simConfig.rundown.turnDelay = -1; }, pattern: /turnDelay/},
  ];
  for (const item of cases) {
    const data = JSON.parse(JSON.stringify(base));
    item.mutate(data);
    assert.throws(() => decodeSessionJson(JSON.stringify(data)), item.pattern, item.label);
  }
});

test('beta31 真实beta30旧档按旧语义导入回放，不注入延迟或体力', () => {
  const raw = JSON.parse(fs.readFileSync('tests/fixtures/legacy-beta30-rundown.json', 'utf8'));
  const legacy = decodeSession(raw);
  assert.equal(legacy.config.sim.rundown, undefined);
  assert.equal(legacy.state.rundownConfig, undefined);
  assert.equal(rundownConfigOf(undefined).turnDelay, 0);
  assert.equal(rundownConfigOf({}).turnDelay, 0);
  const before = runnerPositionAt(legacy.state.runners[0]!, legacy.state.time);
  const restored = decodeSession(encodeSession(legacy));
  assert.deepEqual(restored.actions, legacy.actions);
  assert.deepEqual(restored.events, legacy.events);
  assert.deepEqual(runnerPositionAt(restored.state.runners[0]!, restored.state.time), before);
  let state = legacy.state;
  state = applyRundownTurn(state, 'runner1', 1, state.time);
  state = applyRundownTurn(state, 'runner1', -1, state.time);
  assert.equal(state.rules?.rundownTurn?.runner1?.waitUntil, undefined, '旧档不注入转身等待');
  assert.equal(state.runners[0]!.stamina, 1, '旧档不注入体力消耗');
  assert.equal(state.runners[0]!.speed, state.runners[0]!.baseSpeed, '旧档速度不被新语义改写');
});

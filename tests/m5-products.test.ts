// 第 3 阶段数据层：打者跑垒、指定跑者出局、一键重演。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCoordinates, distance } from '../src/domain/geometry';
import { basesOnPath } from '../src/simulation/pathBases';
import { runnerPositionAt } from '../src/simulation/advance';
import { makeSetup, prepareScenario, replaySession, startNextBatter, startReplayBranch, startScenario, updateReplaySetup } from '../src/state/setup';
import {
  advanceSession,
  applyScenarioCommand,
  compareSameScene,
  pauseSession,
  recordRunnerOut,
  revertToSnapshot,
  resumeSession,
  switchBranch,
} from '../src/state/scenario';
import { decodeSessionJson, encodeSession, encodeSessionJson } from '../src/state/sessionCodec';

const bases = baseCoordinates(makeSetup().config.field);

test('M5-C10 打者默认一垒停；twoBag 走既有弧线经过一垒到二垒', () => {
  const direct = startScenario(makeSetup({ mode: 'hit' }), { id: 'batter-direct' });
  const directBatter = direct.state.runners.find((runner) => runner.id === 'batter')!;
  assert.ok(distance(directBatter.path.pointAt(directBatter.limitProgress), bases.first) < 1e-6);

  const setup = makeSetup({ mode: 'hit', batterRoute: 'twoBag' });
  const two = startScenario(setup, { id: 'batter-two' });
  const batter = two.state.runners.find((runner) => runner.id === 'batter')!;
  assert.ok(distance(batter.path.pointAt(batter.limitProgress), bases.second) < 1e-6);
  const visits = basesOnPath(batter.path, setup.config.field).map((hit) => hit.base);
  assert.ok(visits.includes('first'));
  assert.ok(visits.includes('second'));
  const pathMid = batter.path.pointAt(basesOnPath(batter.path, setup.config.field).find((hit) => hit.base === 'first')!.progress);
  assert.ok(distance(pathMid, bases.first) < 1e-6);
  assert.equal(batter.speed, setup.config.movement.runnerSpeed);
});

test('M5-C11 打者路线旧档缺字段默认 direct，非法枚举拒绝', () => {
  const setup = makeSetup({ mode: 'hit' });
  const legacy = { ...setup } as Record<string, unknown>;
  delete legacy.batterRoute;
  const prepared = prepareScenario(legacy as typeof setup, { id: 'batter-legacy' });
  const back = decodeSessionJson(encodeSessionJson(encodeSession(prepared)));
  assert.equal(back.setup?.batterRoute, 'direct');
  assert.throws(
    () => prepareScenario({ ...setup, batterRoute: 'three' as unknown as 'direct' }, { id: 'batter-bad' }),
    RangeError,
  );
});

test('M5-C12 指定跑者出局：位置/距离/动作保留，重复/未知/运行中拒绝', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 2, route: 'direct', targetBase: 'second' }],
  });
  const running = startScenario(setup, { id: 'out-run' });
  assert.throws(() => recordRunnerOut(running, 'runner1', 'tag'), /暂停/);
  const paused = pauseSession(running);
  const runner = paused.state.runners.find((item) => item.id === 'runner1')!;
  const expectedPosition = runnerPositionAt(runner, paused.state.time);
  const out = recordRunnerOut(paused, 'runner1', 'tag');
  assert.equal(out.situation.outs, paused.situation.outs + 1);
  assert.ok(!out.state.runners.some((item) => item.id === 'runner1'));
  const record = out.state.outRunners!.find((item) => item.runnerId === 'runner1')!;
  assert.deepEqual(record.position, expectedPosition);
  assert.equal(record.runner.id, 'runner1');
  assert.ok(record.distance >= 0);
  assert.equal(out.actions.at(-1)?.kind, 'runnerOut');
  assert.equal(out.actions.at(-1)?.payload.runnerId, 'runner1');
  assert.throws(() => recordRunnerOut(out, 'runner1', 'tag'), /已出局/);
  assert.throws(() => recordRunnerOut(out, 'nobody', 'tag'), /找不到/);
  assert.throws(() => applyScenarioCommand(out, { kind: 'continue', runnerId: 'runner1' }), /找不到/);
  const roundtrip = decodeSessionJson(encodeSessionJson(encodeSession(out)));
  assert.equal(roundtrip.state.outRunners?.[0].runnerId, 'runner1');
  assert.ok(roundtrip.state.outRunners?.[0].distance === record.distance);
  assert.equal(roundtrip.actions.at(-1)?.kind, 'runnerOut');
  const back = revertToSnapshot(paused, out.branches[paused.currentBranch].snapshotIds[0], '回退出局');
  assert.ok(back.state.runners.some((item) => item.id === 'runner1'));
});

test('M5-C13 出局后不产生其到垒事件；第三出局 ended', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
  });
  const paused = pauseSession(startScenario(setup, { id: 'out-event' }));
  const out = recordRunnerOut(paused, 'runner1', 'force');
  const advanced = advanceSession(resumeSession(out), out.state.time + 5);
  assert.ok(!advanced.events.some((event) => event.entityId === 'runner1'));

  const thirdSetup = makeSetup({
    mode: 'hit',
    outs: 2,
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
  });
  const third = recordRunnerOut(pauseSession(startScenario(thirdSetup, { id: 'out-third' })), 'runner1', 'force');
  assert.equal(third.status, 'ended');
  assert.equal(third.endReason, 'thirdOut');
  assert.equal(third.situation.outs, 3);
});

test('M5-C14 重演保留原分支/历史，自定义 setup 与打者路线恢复', () => {
  const setup = makeSetup({
    mode: 'hit',
    outs: 1,
    batterRoute: 'twoBag',
    hit: { ...makeSetup().hit, speed: 45, horizontalAngle: (-20 * Math.PI) / 180 },
    fielders: makeSetup().fielders.map((fielder) => fielder.position === 'LF' ? { ...fielder, x: 10, y: 80 } : fielder),
  });
  const original = pauseSession(startScenario(setup, { id: 'replay-base' }));
  const oldBranchIds = Object.keys(original.branches);
  const oldStateTime = original.branches.main.state.time;
  const replayed = replaySession(original, { name: '重演测试' });
  assert.equal(replayed.session.status, 'setup');
  assert.ok(Math.abs(replayed.session.state.time) < 1e-12);
  assert.deepEqual(replayed.session.setup?.fielders.find((fielder) => fielder.position === 'LF'), { position: 'LF', x: 10, y: 80 });
  assert.equal(replayed.session.setup?.batterRoute, 'twoBag');
  for (const id of oldBranchIds) {
    assert.ok(replayed.session.branches[id]);
    assert.equal(replayed.session.branches[id].state.time, original.branches[id].state.time);
  }
  assert.equal(replayed.session.branches.main.state.time, oldStateTime);
  assert.equal(replayed.session.setup?.hit.speed, 45);
});

test('M5-C15 重演微调后开始保留分支；JSON 往返；切回 main；再次重演', () => {
  const setup = makeSetup({ mode: 'hit', outs: 1 });
  const original = pauseSession(startScenario(setup, { id: 'replay-run-base' }));
  const replay = replaySession(original);
  const edited = {
    ...replay.session.setup!,
    outs: 2,
    hit: { ...replay.session.setup!.hit, speed: 40 },
    config: { ...replay.session.setup!.config, movement: { ...replay.session.setup!.config.movement, runnerSpeed: 5 } },
  };
  const started = startReplayBranch(replay.session, edited);
  assert.equal(started.session.status, 'running');
  assert.equal(started.session.situation.outs, 2);
  assert.equal(started.session.setup?.hit.speed, 40);
  assert.ok(started.session.branches.main);
  assert.ok(started.session.branches[replay.branchId]);
  const roundtrip = decodeSessionJson(encodeSessionJson(encodeSession(started.session)));
  assert.equal(roundtrip.status, 'running');
  assert.equal(roundtrip.setup?.hit.speed, 40);
  assert.ok(roundtrip.branches[replay.branchId]);

  const pausedRoundtrip = pauseSession(roundtrip);
  const main = switchBranch(pausedRoundtrip, 'main');
  assert.equal(main.setup?.hit.speed, setup.hit.speed);
  assert.equal(main.situation.outs, 1);
  const again = replaySession(main);
  assert.notEqual(again.session.initialFingerprint, started.session.initialFingerprint);

  const left = switchBranch(pausedRoundtrip, 'main');
  const right = switchBranch(pausedRoundtrip, started.branchId);
  const comparison = compareSameScene(left, right, 'second');
  assert.equal(comparison.comparable, false);
});

test('M5-C16 无 setup 的旧会话明确拒绝重演且不改变', () => {
  const session = startScenario(makeSetup({ mode: 'hit' }), { id: 'replay-missing' });
  const noSetup = { ...session, setup: undefined };
  const beforeBranches = Object.keys(noSetup.branches);
  assert.throws(() => replaySession(noSetup), /缺少初始准备/);
  assert.deepEqual(Object.keys(noSetup.branches), beforeBranches);
});


test('M5-C17 跨分支重演回退恢复源分支 setup/config/initialFingerprint', () => {
  const originalSetup = makeSetup({ mode: 'hit', outs: 1 });
  const original = pauseSession(startScenario(originalSetup, { id: 'replay-revert' }));
  const replay = replaySession(original);
  const edited = {
    ...replay.session.setup!,
    outs: 0,
    hit: { ...replay.session.setup!.hit, speed: 25 },
    config: { ...replay.session.setup!.config, movement: { ...replay.session.setup!.config.movement, runnerSpeed: 5 } },
  };
  const started = startReplayBranch(replay.session, edited);
  const pausedRun = pauseSession(started.session);
  const decoded = decodeSessionJson(encodeSessionJson(encodeSession(pausedRun)));
  const mainSnapshot = decoded.branches.main.snapshotIds[0];
  const rewound = revertToSnapshot(decoded, mainSnapshot, 'rewind original');
  assert.equal(rewound.setup?.hit.speed, originalSetup.hit.speed);
  assert.equal(rewound.situation.outs, 1);
  assert.equal(rewound.config.sim.movement.runnerSpeed, originalSetup.config.movement.runnerSpeed);
  assert.equal(rewound.initialFingerprint, decoded.branches.main.initialFingerprint);
  const roundtrip = decodeSessionJson(encodeSessionJson(encodeSession(rewound)));
  assert.equal(roundtrip.setup?.hit.speed, originalSetup.hit.speed);
});

test('M5-C18 出局跑者在复数比较中使用冻结距离，不随时间增长', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 2, route: 'direct', targetBase: 'second' }],
  });
  const paused = pauseSession(startScenario(setup, { id: 'out-distance' }));
  const out = recordRunnerOut(paused, 'runner1', 'tag');
  const distanceAtOut = out.state.outRunners![0].distance;
  const advanced = advanceSession(resumeSession(out), out.state.time + 3);
  const metric = compareSameScene(advanced, advanced, 'second').runners.find((item) => item.runnerId === 'runner1');
  assert.ok(metric);
  assert.ok(Math.abs(metric!.left! - distanceAtOut) < 1e-9);
});

test('M5-C19 出局记录 codec 拒绝非法 runner/time/位置', () => {
  const setup = makeSetup({
    mode: 'hit',
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
  });
  const out = recordRunnerOut(pauseSession(startScenario(setup, { id: 'out-invalid' })), 'runner1', 'force');
  const good = encodeSession(out);
  const mutate = (apply: (record: Record<string, any>) => void) => {
    const clone = JSON.parse(JSON.stringify(good)) as any;
    const pooled = clone.scenario.statePool as Record<string, any>[];
    const entry = pooled.find((item) => Array.isArray(item.outRunners) && item.outRunners.length > 0);
    assert.ok(entry);
    apply(entry.outRunners[0]);
    assert.throws(() => decodeSessionJson(JSON.stringify(clone)), RangeError);
  };

  mutate((record) => { record.runner.speed = -1; });
  mutate((record) => { record.time += 100; });
  mutate((record) => { record.position.x += 5; });
});

test('M5-C20 重演保持原模式，跨模式明确拒绝', () => {
  const hit = startScenario(makeSetup({ mode: 'hit' }), { id: 'replay-mode' });
  const hitPaused = pauseSession(hit);
  const stealSetup = { ...hitPaused.setup!, mode: 'steal' as const };
  assert.throws(() => startReplayBranch({ ...hitPaused, status: 'setup' }, stealSetup), /保持原模式/);
  assert.throws(() => replaySession({ ...hitPaused, setup: stealSetup }), /保持原模式/);
});


test('M5-C21 重演准备参数编辑写回 session/branch，保存读回仍是最新值', () => {
  const original = pauseSession(startScenario(makeSetup({ mode: 'hit', outs: 1 }), { id: 'replay-edit' }));
  const replay = replaySession(original);
  const edited = {
    ...replay.session.setup!,
    batterRoute: 'twoBag' as const,
    hit: { ...replay.session.setup!.hit, speed: 25 },
    fielders: replay.session.setup!.fielders.map((fielder) => fielder.position === 'LF' ? { ...fielder, x: 4, y: 70 } : fielder),
  };
  const updated = updateReplaySetup(replay.session, edited).session;
  assert.equal(updated.status, 'setup');
  assert.equal(updated.setup?.hit.speed, 25);
  assert.equal(updated.setup?.batterRoute, 'twoBag');
  assert.deepEqual(updated.setup?.fielders.find((fielder) => fielder.position === 'LF'), { position: 'LF', x: 4, y: 70 });
  assert.equal(updated.branches[replay.branchId].setup?.hit.speed, 25);
  assert.equal(updated.branches[updated.currentBranch].initialFingerprint, updated.initialFingerprint);
  assert.equal(updated.branches.main.setup?.hit.speed, original.setup?.hit.speed);
  const roundtrip = decodeSessionJson(encodeSessionJson(encodeSession(updated)));
  assert.equal(roundtrip.setup?.hit.speed, 25);
  assert.equal(roundtrip.setup?.batterRoute, 'twoBag');
  assert.deepEqual(roundtrip.setup?.fielders.find((fielder) => fielder.position === 'LF'), { position: 'LF', x: 4, y: 70 });
  assert.equal(roundtrip.branches[replay.branchId].setup?.hit.speed, 25);
  assert.ok(roundtrip.branches.main);
});


test('M5-C22 连续 15 次重演保存读回保留历史且不触发节点上限', () => {
  let session = pauseSession(startScenario(makeSetup({ mode: 'hit' }), { id: 'replay-chain' }));
  const initialBranches = Object.keys(session.branches).length;
  for (let i = 0; i < 15; i += 1) {
    const replayed = replaySession(session);
    const bundle = encodeSession(replayed.session);
    const text = encodeSessionJson(bundle);
    assert.ok(text.length < 10 * 1024 * 1024);
    session = decodeSessionJson(text);
    assert.equal(session.status, 'setup');
    assert.ok(session.branches.main);
  }
  assert.equal(Object.keys(session.branches).length, initialBranches + 15);
  assert.ok(session.setup);
});


test('M5-C23 下一打席：人工落垒、保留出局/历史、清球并生成独立准备分支', () => {
  const setup = makeSetup({
    mode: 'hit',
    outs: 1,
    runners: [{ originBase: 'first', leadOff: 0, route: 'direct', targetBase: 'second' }],
  });
  const paused = pauseSession(startScenario(setup, { id: 'next-batter' }));
  const out = recordRunnerOut(paused, 'batter', 'tag');
  const next = startNextBatter(out, [{ runnerId: 'runner1', base: 'second' }]);
  assert.equal(next.session.status, 'setup');
  assert.equal(next.session.situation.outs, 2);
  assert.equal(next.session.situation.strikes, 0);
  assert.ok(next.session.branches.main);
  assert.ok(next.session.branches[next.branchId]);
  assert.deepEqual(next.session.setup?.runners, [{ originBase: 'second', leadOff: 0, route: 'direct', targetBase: 'third' }]);
  assert.equal(next.session.state.runners.filter((runner) => runner.id === 'batter').length, 1);
  assert.equal(next.session.state.ballOwner, null);
  assert.equal(next.session.state.throw, null);
  assert.deepEqual(next.session.setup?.fielders, setup.fielders);
  assert.throws(() => startNextBatter(out, [{ runnerId: 'runner1', base: 'second' }, { runnerId: 'runner1', base: 'third' }]), RangeError);
  assert.throws(() => startNextBatter(out, []), RangeError);
  assert.throws(() => startNextBatter(out, [{ runnerId: 'ghost', base: 'third' }] as never), /不存在的跑者/);
  const third = recordRunnerOut(out, 'runner1', 'force');
  assert.throws(() => startNextBatter(third, []), /第三出局/);
  const roundtrip = decodeSessionJson(encodeSessionJson(encodeSession(next.session)));
  assert.equal(roundtrip.status, 'setup');
  assert.ok(roundtrip.branches[next.branchId]);
});


import { confirmHomeRun, isHomeRunCandidate } from '../src/state/homeRun';
import { nextSessionEvent } from '../src/state/scenario';

test('全垒打：真实高飞越界、满垒四分、保留历史和出局、禁止重复、存档后下一打者', () => {
  const setup = makeSetup({ outs: 1, runners: [
    {originBase:'first',leadOff:0,route:'direct',targetBase:'second'},
    {originBase:'second',leadOff:0,route:'direct',targetBase:'third'},
    {originBase:'third',leadOff:0,route:'direct',targetBase:'home'},
  ], hit: {speed:50,launchAngle:Math.PI/4,horizontalAngle:0,contactHeight:1,dragK:0} });
  let session = pauseSession(startScenario(setup,{id:'hr-test'}));
  for(let i=0;i<30 && session.state.pauseReason!=='boundary';i++) session=nextSessionEvent(session).session;
  assert.equal(session.state.pauseReason,'boundary');
  assert.equal(isHomeRunCandidate(session),true);
  const ended=confirmHomeRun(session);
  assert.equal(ended.status,'ended');assert.equal(ended.situation.outs,1);
  assert.equal(ended.actions.at(-1)?.payload.runs,4);assert.equal(ended.state.runners.length,0);
  assert.equal(session.state.runners.length,4,'原状态不被修改');
  assert.throws(()=>confirmHomeRun(ended),RangeError);
  assert.throws(()=>resumeSession(ended),RangeError);
  const decoded=decodeSessionJson(encodeSessionJson(encodeSession(ended)));
  assert.equal(decoded.actions.at(-1)?.kind,'homeRun');
  const next=startNextBatter(decoded,[]).session;
  assert.equal(next.situation.outs,1);assert.equal(next.setup?.runners.length,0);
  assert.equal(next.state.runners.length,1);assert.equal(next.status,'setup');
  assert.equal(next.branches.main.actions.find(a=>a.kind==='homeRun')?.payload.runs,4);
  assert.equal(decodeSessionJson(encodeSessionJson(encodeSession(next))).status,'setup');
});

test('全垒打：地滚球、内野高飞和普通暂停均不误判', () => {
  for (const [angle,direction] of [[0,0],[85*Math.PI/180,0]]) {
    let session=pauseSession(startScenario(makeSetup({hit:{speed:50,launchAngle:angle,horizontalAngle:direction,contactHeight:1,dragK:0}}),{id:'not-hr'}));
    assert.equal(isHomeRunCandidate(session),false);
    for(let i=0;i<30 && session.state.pauseReason!=='boundary';i++) {
      session=nextSessionEvent(session).session;
      if(session.state.pendingCatch) break;
    }
    assert.equal(isHomeRunCandidate(session),false);
    assert.throws(()=>confirmHomeRun(session),RangeError);
  }
});

test('打者未出局也可确认局面结束：必须安排打者落点、旧分支结束且保留得分记录', () => {
  const session=pauseSession(startScenario(makeSetup(),{id:'safe-batter'}));
  assert.throws(()=>startNextBatter(session,[]),/每位存活/);
  const next=startNextBatter(session,[{runnerId:'batter',base:'second'}]).session;
  assert.equal(next.setup?.runners[0].originBase,'second');assert.equal(next.situation.outs,0);
  assert.equal(next.branches.main.status,'ended');
  assert.equal(next.branches.main.actions.at(-1)?.kind,'plateAppearanceEnd');
  assert.equal(decodeSessionJson(encodeSessionJson(encodeSession(next))).setup?.runners[0].originBase,'second');
});


test('衰减传球：产品接球流程、默认投手补位、JSON保留参数与分段终点一致', () => {
  const base=makeSetup();
  const setup=makeSetup({config:{...base.config,throw:{...base.config.throw,decayStart:25,decayRate:.04}}});
  let session=pauseSession(startScenario(setup,{id:'decay-product'}));
  for(let i=0;i<30&&!session.state.pendingCatch;i++) session=nextSessionEvent(session).session;
  const opportunity=session.state.pendingCatch!;assert.ok(opportunity);
  session=applyScenarioCommand(session,{kind:'catch',opportunityId:opportunity.id,fielderId:opportunity.candidates[0],result:'catch'});
  const issued=applyScenarioCommand(session,{kind:'throw',receiverId:'SS',receivePoint:baseCoordinates(session.state.field).second});
  assert.equal(issued.state.fielders.find(f=>f.id==='P')?.reason,'throw:backup');
  assert.equal(issued.state.throw?.plan.decayRate,.04);
  const decoded=decodeSessionJson(encodeSessionJson(encodeSession(issued)));
  assert.equal(decoded.state.throw?.plan.decayRate,.04);
  const end=issued.state.throw!.plan.arriveTime;
  const finish=(initial:typeof session,step:number)=>{let s=initial;for(let i=0;i<1000&&s.state.time<end-1e-8;i++){s=advanceSession(resumeSession(s),Math.min(end,s.state.time+step));if(s.status==='running')s=pauseSession(s);}return s;};
  const whole=finish(issued,100),parts=finish(decoded,.1);
  assert.equal(whole.state.ballOwner,'SS');assert.equal(parts.state.ballOwner,'SS');
  assert.equal(whole.state.time,parts.state.time);
  assert.deepEqual(JSON.parse(JSON.stringify(whole.state.fielders)),JSON.parse(JSON.stringify(parts.state.fielders)));
  assert.deepEqual(JSON.parse(JSON.stringify(whole.state.runners)),JSON.parse(JSON.stringify(parts.state.runners)));
  whole.state.runners.forEach((runner,index)=>assert.deepEqual(runnerPositionAt(runner,end),runnerPositionAt(parts.state.runners[index],end)));
});


test('回退后重演：操作历史与快照游标一致，原分支不变，连续20次可存取', () => {
  let s=pauseSession(startScenario(makeSetup(),{id:'replay-regression'}));
  for(let i=0;i<20;i++) {
    s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});
    s=applyScenarioCommand(s,{kind:'continue',runnerId:'batter'});
    const source=s.currentBranch, before=s.branches[source];
    s=revertToSnapshot(s,s.branches[source].snapshotIds[0],'回退');
    assert.deepEqual(s.actions,s.branches[s.currentBranch].actions);
    assert.deepEqual(s.branches[source],before);
    s=pauseSession(advanceSession(resumeSession(s),.1));
    s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});
    s=pauseSession(advanceSession(resumeSession(s),.2));
    for(const snapshot of Object.values(s.snapshots)) assert.ok(snapshot.actionCursor<=s.branches[snapshot.branchId].actions.length);
    s=decodeSessionJson(encodeSessionJson(encodeSession(replaySession(s).session)));
    s=pauseSession(startReplayBranch(s,s.setup!).session);
  }
});

test('回退到已有动作快照：只保留该点动作，新动作接续编号，读档重演不串分支', () => {
  let s=pauseSession(startScenario(makeSetup(),{id:'replay-prefix'}));
  s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});
  s=pauseSession(advanceSession(resumeSession(s),.1));
  const point=s.branches.main.snapshotIds.at(-1)!;
  s=applyScenarioCommand(s,{kind:'continue',runnerId:'batter'});
  s=revertToSnapshot(s,point,'保留一个动作');
  assert.equal(s.actions.length,1);assert.equal(s.actions[0].kind,'hold');
  s=applyScenarioCommand(s,{kind:'continue',runnerId:'batter'});
  assert.equal(s.actions.at(-1)?.id,s.currentBranch+'#a2');
  s=pauseSession(advanceSession(resumeSession(s),.2));
  const decoded=decodeSessionJson(encodeSessionJson(encodeSession(s)));
  assert.equal(switchBranch(decoded,'main').actions.length,2);
  assert.equal(replaySession(decoded).session.status,'setup');
});

import {TRAINING_CASES,caseSetup} from '../src/state/trainingCases';
import {problemBundle} from '../src/state/problemBundle';
import {planAutomaticRunners} from '../src/simulation/autoRunning';
import {frontBaseForRunner,frontThrowTarget} from '../src/simulation/frontBase';
import {throwSpeedAt,throwDistanceAt} from '../src/simulation/throw';
import {createRunnerBody} from '../src/simulation/advance';
import {linePath} from '../src/simulation/path';
import {doubleRelayTasks,doubleRelayOption,outfieldReturnBase} from '../src/simulation/outfieldDefense';
import {applyDefensePreset,defenseAdvice,DEFENSE_PRESETS} from '../src/state/defensePresets';
import {startNextBatter} from '../src/state/setup';
import {planFielders,predictedHandlingPoint} from '../src/simulation/tactics';
import {createFielderBody} from '../src/simulation/advance';
import {createGroundBall} from '../src/simulation/ball';
import {buildGroundRoll} from '../src/simulation/motion';
import {planThrow,issueThrowCommand} from '../src/simulation/throw';
import {trainingThrowConfig,DEFAULT_SIM_CONFIG,createSimConfig,positionThrowSpeed,THROW_POSITIONS} from '../src/domain/config';
import {compareArrival} from '../src/simulation/arrival';
import {createAdvanceState,advance,resumeSimulation} from '../src/simulation/advance';
import {advanceToNextEvent} from '../src/simulation/timeline';
import {advanceTo} from '../src/simulation/drive';
import {runnerProgressAt,runnerSpeedAt,runnerEndTime,runnerTimeAtProgress} from '../src/simulation/advance';
import {basesOnPath} from '../src/simulation/pathBases';
import {runPreset,runTimeAt,runDistanceAt} from '../src/simulation/runMotion';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeSetup,startScenario,replaySession,startReplayBranch,prepareScenario} from '../src/state/setup';
import {pauseSession,nextSessionEvent,advanceSession,resumeSession,applyScenarioCommand,beginChase,recordRunnerOut,appealRetouch,revertToSnapshot,switchBranch} from '../src/state/scenario';
import {baseCoordinates,distance} from '../src/domain/geometry';
import {fielderPositionAt,runnerPositionAt} from '../src/simulation/advance';
import {findRuleOut,forceTarget,settleRules,planRundown} from '../src/simulation/rules';
import {encodeSession,encodeSessionJson,decodeSessionJson} from '../src/state/sessionCodec';
const roundtrip=(s:ReturnType<typeof startScenario>)=>decodeSessionJson(encodeSessionJson(encodeSession(s)));
function pick(reaction:'hold'|'return'|'advance'='hold',base:'first'|'second'='first',outs=0){return pauseSession(startScenario(makeSetup({mode:'pickoff',outs,pickoffReaction:reaction,runners:[{originBase:base,leadOff:5,route:'direct',targetBase:base==='first'?'second':'third'}]}),{id:'pick-'+reaction+'-'+base}));}
test('牵制：先真实传球暂停，再追击触杀，P/SS两端补位，读档重演可用',()=>{
 let s=pick();const start=s; s=nextSessionEvent(s).session;
 assert.equal(s.state.pauseReason,'throwComplete');assert.equal(s.state.ballOwner,'1B');assert.equal(s.situation.outs,0);
 // 接稳后、触杀前：两端已经有人真实准备（不是出局清理后的停住位置）。
 const endP=s.state.fielders.find(f=>f.id==='P')!,endSS=s.state.fielders.find(f=>f.id==='SS')!;
 assert.match(endP.reason!,/夹杀接替|夹杀后方保护/);assert.match(endSS.reason!,/夹杀接替|夹杀后方保护/);
 assert.ok(distance(endP.target,baseCoordinates(s.state.field).first)<=8);
 assert.ok(distance(endSS.target,baseCoordinates(s.state.field).second)<=8);
 const time=s.state.time;s=nextSessionEvent(s).session;
 assert.equal(s.state.pauseReason,'autoOut');assert.equal(s.situation.outs,1);assert.equal(s.state.outRunners[0].reason,'tag');assert.ok(s.state.time>time);
 assert.ok(distance(fielderPositionAt(s.state.fielders.find(f=>f.id==='1B')!,s.state.time),s.state.outRunners[0].position)<=.350001);
 assert.equal(start.state.runners.length,1);assert.equal(roundtrip(s).situation.outs,1);
 const replay=replaySession(roundtrip(s)).session;assert.equal(replay.setup?.mode,'pickoff');assert.equal(startReplayBranch(replay,replay.setup!).session.state.throw?.receiverId,'1B');
});
test('牵制：返垒在传球飞行期间发生，持球踩原垒不误判封杀',()=>{
 let s=pick('return');s=nextSessionEvent(s).session;assert.equal(s.situation.outs,0);assert.ok(distance(runnerPositionAt(s.state.runners[0],s.state.time),baseCoordinates(s.state.field).first)<1e-6);assert.equal(s.state.rules?.chaseRunnerId,null);
 assert.equal(findRuleOut(s.state,s.state.time+1),null);
 // 传球期间已启动的非夹杀接替可能仍在收尾；推进期间不得误判出局。
 s=pauseSession(advanceSession(resumeSession(s),s.state.time+10));
 s=nextSessionEvent(s).session;assert.equal(s.state.pauseReason,'noAction');assert.equal(s.situation.outs,0);
});
test('二垒牵制：SS接球，夹杀在二三垒之间，第三出局结束且不能继续',()=>{
 let s=pick('hold','second',2);s=nextSessionEvent(s).session;assert.equal(s.state.ballOwner,'SS');s=nextSessionEvent(s).session;assert.equal(s.situation.outs,3);assert.equal(s.status,'ended');assert.equal(s.endReason,'thirdOut');assert.throws(()=>resumeSession(s));assert.equal(roundtrip(s).status,'ended');
});
test('自动触杀：连续/0.1秒分段到达时刻与位置一致',()=>{
 let start=nextSessionEvent(pick()).session;const whole=nextSessionEvent(start).session;let parts=start;
 for(let i=0;i<100&&parts.situation.outs===0;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
 assert.equal(parts.situation.outs,1);assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);assert.ok(distance(parts.state.outRunners[0].position,whole.state.outRunners[0].position)<1e-6);
});
test('夹杀：持球者暂停位置不瞬移，传给另一端后球权与共享时钟正确',()=>{
 let s=nextSessionEvent(pick('advance')).session;const point=fielderPositionAt(s.state.fielders.find(f=>f.id==='1B')!,s.state.time);s=beginChase(s,'runner1');assert.deepEqual(fielderPositionAt(s.state.fielders.find(f=>f.id==='1B')!,s.state.time),point);
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:baseCoordinates(s.state.field).second});s=nextSessionEvent(s).session;assert.equal(s.state.ballOwner,'2B');assert.equal(s.state.pauseReason,'throwComplete');assert.equal(s.situation.outs,0);
});
function fly(outs=0){let s=pauseSession(startScenario(makeSetup({automaticOuts:true,outs,runners:[{originBase:'first',leadOff:2,route:'direct',targetBase:'second',flyPlan:'observe'}]}),{id:'fly-rules'}));for(let i=0;i<30&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;assert.ok(s.state.pendingCatch);const c=s.state.pendingCatch!;return applyScenarioCommand(s,{kind:'catch',opportunityId:c.id,fielderId:c.candidates[0],result:'catch'});}

test('夹杀入门案例：牵制接稳后可追击、传二垒并安排返垒，存档保持局面',()=>{
 let s=nextSessionEvent(pauseSession(startScenario({...caseSetup('rundown'),autoRundown:false},{id:'case-rundown-flow'}))).session;
 assert.equal(s.state.ballOwner,'1B');assert.equal(s.state.pauseReason,'throwComplete');assert.equal(s.situation.outs,0);
 const bases=baseCoordinates(s.state.field),at=runnerPositionAt(s.state.runners[0],s.state.time);
 assert.ok(distance(at,bases.first)>1&&distance(at,bases.second)>1);
 s=beginChase(s,'runner1');
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:bases.second});
 s=nextSessionEvent(s).session;
 assert.equal(s.state.ballOwner,'2B');assert.equal(s.state.pauseReason,'throwComplete');assert.equal(s.situation.outs,0);
 s=applyScenarioCommand(s,{kind:'return',runnerId:'runner1',base:'first'});
 assert.equal(s.state.runners[0].returning,true);
 assert.deepEqual(roundtrip(s).state.autoRun,s.state.autoRun);
});

test('夹杀阵形：二垒端提前准备，传球中补位且不覆盖接球路线或出手冻结',()=>{
 const setup=caseSetup('rundown'),bases=baseCoordinates(setup.config.field);
 const second=setup.fielders.find(f=>f.position==='2B')!,short=setup.fielders.find(f=>f.position==='SS')!;
 assert.ok(Math.abs(distance(second,bases.second)-1)<1e-7);
 assert.ok(Math.abs(distance(short,bases.second)-8)<1e-7);
 const initial=startScenario(setup,{id:'rundown-cover'}).state,release=initial.throw!.plan.releaseTime;
 const prior=planRundown(initial,Math.max(0,release-.01));
 assert.deepEqual(prior.fielders.find(f=>f.id==='P'),initial.fielders.find(f=>f.id==='P'));
 assert.deepEqual(prior.fielders.find(f=>f.id==='1B'),initial.fielders.find(f=>f.id==='1B'));
 assert.ok(distance(prior.fielders.find(f=>f.id==='2B')!.target,bases.second)<=2.3,'2B 在二垒端准备点，不在垒包中心');
 const after=planRundown(initial,release+.01),p=after.fielders.find(f=>f.id==='P')!;
 assert.match(p.reason!,/夹杀接替|夹杀后方保护/);
 assert.deepEqual(fielderPositionAt(p,release+.01),fielderPositionAt(initial.fielders.find(f=>f.id==='P')!,release+.01));
 assert.ok(distance(fielderPositionAt(p,release+.11),fielderPositionAt(p,release+.01))<=p.speed*.1+1e-7);
 const manual={...initial,fielders:initial.fielders.map(f=>f.id==='SS'?{...f,targetKind:'manual' as const}:f)};
 assert.deepEqual(planRundown(manual,release+.01).fielders.find(f=>f.id==='SS'),manual.fielders.find(f=>f.id==='SS'));
});

test('夹杀连续交球：1B传后回一垒端，2B传后回二垒端；实际移动不瞬移且分段一致',()=>{
 let s=nextSessionEvent(pauseSession(startScenario({...caseSetup('rundown'),autoRundown:false},{id:'rundown-rotation'}))).session;
 s=pauseSession(advanceSession(resumeSession(s),s.state.time+1));
 const bases=baseCoordinates(s.state.field);
 const firstRelease=fielderPositionAt(s.state.fielders.find(f=>f.id==='1B')!,s.state.time);
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:bases.second});
 // 1B 的原负责端是一垒端，不是接应点最近的二垒端。
 assert.equal(s.state.rules!.rundownRotations!['1B'].base,'first');
 assert.ok(distance(fielderPositionAt(s.state.fielders.find(f=>f.id==='1B')!,s.state.time),firstRelease)<1e-9,'出手前不得先跑位');
 assert.deepEqual(roundtrip(s).state.rules,s.state.rules);
 s=nextSessionEvent(s).session;assert.equal(s.state.ballOwner,'2B');
 const at=s.state.time,initial=s;
 s=pauseSession(advanceSession(resumeSession(s),at+.51));
 assert.equal(s.situation.outs,0);assert.equal(s.state.runners[0].returning,true);
 assert.equal(s.state.fielders.find(f=>f.id==='2B')!.reason,'持球追击');
 const firstReturner=s.state.fielders.find(f=>f.id==='1B')!;
 assert.match(firstReturner.reason!,/夹杀退出通道|夹杀轮转接替/);
 const firstMoved=distance(fielderPositionAt(firstReturner,at),firstRelease);
 assert.ok(firstMoved>1e-6,'1B 在传球飞行期间真实移动，不瞬移');
 assert.ok(distance(firstReturner.target,bases.first)<distance(firstReturner.target,bases.second),'1B 的目标在原端一侧，不是去二垒');
 assert.ok(distance(s.state.fielders.find(f=>f.id==='P')!.target,bases.first)<=2.3);
 let parts=initial;for(const delta of [.1,.2,.3,.4,.51])parts=pauseSession(advanceSession(resumeSession(roundtrip(parts)),at+delta));
 assert.deepEqual(parts.state.rules,s.state.rules);
 assert.deepEqual(runnerPositionAt(parts.state.runners[0],parts.state.time),runnerPositionAt(s.state.runners[0],s.state.time));
 for(const f of s.state.fielders)assert.deepEqual(fielderPositionAt(f,s.state.time),fielderPositionAt(parts.state.fielders.find(x=>x.id===f.id)!,parts.state.time));
 const secondRelease=fielderPositionAt(s.state.fielders.find(f=>f.id==='2B')!,s.state.time);
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'P',receivePoint:bases.first});
 assert.equal(s.state.rules!.rundownRotations!['2B'].base,'second','2B 传后回二垒端');
 assert.ok(distance(fielderPositionAt(s.state.fielders.find(f=>f.id==='2B')!,s.state.time),secondRelease)<1e-9);
 s=nextSessionEvent(s).session;assert.equal(s.state.ballOwner,'P');assert.equal(s.situation.outs,0);
 const secondAtComplete=s.state.time,secondReturnerAtComplete=s.state.fielders.find(f=>f.id==='2B')!;
 assert.ok(distance(fielderPositionAt(secondReturnerAtComplete,secondAtComplete),secondRelease)>1e-6,'2B 在传球飞行期间真实移动，不瞬移');
 s=pauseSession(advanceSession(resumeSession(s),secondAtComplete+.51));
 assert.equal(s.state.runners[0].returning,false);assert.equal(s.state.fielders.find(f=>f.id==='P')!.reason,'持球追击');
 const secondReturner=s.state.fielders.find(f=>f.id==='2B')!;
 assert.ok(distance(secondReturner.target,bases.second)<distance(secondReturner.target,bases.first),'2B 的目标在原端一侧，不是去一垒');
 assert.deepEqual(roundtrip(s).state.rules,s.state.rules);
 const replayed=replaySession(s);assert.ok(replayed);
});

test('夹杀自动反应尊重手动跑垒，坏轮转存档拒绝',()=>{
 let s=nextSessionEvent(pauseSession(startScenario({...caseSetup('rundown'),autoRundown:false},{id:'rundown-manual'}))).session;
 s=applyScenarioCommand(s,{kind:'hold',runnerId:'runner1'});
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:baseCoordinates(s.state.field).second});
 s=nextSessionEvent(s).session;
 const before=runnerPositionAt(s.state.runners[0],s.state.time);
 s=pauseSession(advanceSession(resumeSession(s),s.state.time+.51));
 assert.deepEqual(runnerPositionAt(s.state.runners[0],s.state.time),before);
 const data=JSON.parse(encodeSessionJson(encodeSession(s)));
 for(const state of data.scenario.statePool)if(state.rules?.rundownRotations)state.rules.rundownRotations['1B'].phase='teleport';
 assert.throws(()=>decodeSessionJson(JSON.stringify(data)),/夹杀轮转/);
});
test('接杀：打者自动出局，离垒跑者必须返垒，完成后可再进垒',()=>{
 let s=fly();assert.equal(s.state.lastCatch?.type,'air');assert.equal(s.situation.outs,1);assert.equal(s.state.outRunners[0].reason,'catch');assert.equal(s.state.rules?.retouch.runner1,'first');assert.ok(s.state.runners[0].returning);
 assert.throws(()=>applyScenarioCommand(s,{kind:'retarget',runnerId:'runner1',base:'second',route:'direct'}),/必须先回/);
 for(let i=0;i<30&&s.state.rules?.retouch.runner1;i++)s=nextSessionEvent(s).session;
 assert.equal(s.state.rules?.retouch.runner1,undefined);assert.ok(distance(runnerPositionAt(s.state.runners[0],s.state.time),baseCoordinates(s.state.field).first)<1e-6);
 s=applyScenarioCommand(s,{kind:'retarget',runnerId:'runner1',base:'second',route:'direct'});assert.equal(s.state.runners[0].command,'run');assert.equal(roundtrip(s).situation.outs,1);
});
test('两出局接杀：立即结束，不继续自动返垒',()=>{const s=fly(2);assert.equal(s.status,'ended');assert.equal(s.situation.outs,3);assert.equal(s.state.rules?.retouch.runner1,undefined);});
test('封杀链：垒包持球在先才封杀，后位出局解除前位的被迫进垒',()=>{
 let s=pauseSession(startScenario(makeSetup({automaticOuts:true,runners:[{originBase:'first',leadOff:0,route:'direct',targetBase:'second'}]}),{id:'force'}));
 assert.equal(forceTarget(s.state,'runner1'),'second');const bases=baseCoordinates(s.state.field);
 const state={...s.state,ballOwner:'2B',fielders:s.state.fielders.map(f=>f.id==='2B'?{...f,startPosition:bases.second,target:bases.second}:f)};
 assert.equal(findRuleOut(state,0)?.reason,'force');
 s=recordRunnerOut(s,'batter','force');assert.equal(forceTarget(s.state,'runner1'),null);
 assert.equal(forceTarget(pick().state,'runner1'),null);
});
test('连续两垒经过一垒后：不可再在一垒封杀打者',()=>{
 let s=pauseSession(startScenario(makeSetup({automaticOuts:true,batterRoute:'twoBag',hit:{...makeSetup().hit,speed:50,launchAngle:Math.PI/3,dragK:0}}),{id:'two-bag-force'}));
 for(let i=0;i<30&&s.state.time<5;i++){s=advanceSession(resumeSession(s),5);if(s.status==='running')s=pauseSession(s);}
 assert.equal(forceTarget(s.state,'batter'),null);
});
test('半程观察/守垒：仅少于两出局时启用，旧档默认人工',()=>{
 const make=(plan:'observe'|'tag',outs=0)=>prepareScenario(makeSetup({automaticOuts:true,outs,runners:[{originBase:'first',leadOff:plan==='tag'?0:2,route:'direct',targetBase:'second',flyPlan:plan}]}),{id:'strategy'});
 assert.equal(make('observe').state.runners[1].limitProgress,make('observe').state.field.baseDistance/2);assert.equal(make('tag').state.runners[1].command,'hold');assert.equal(make('observe',2).state.runners[1].limitProgress,make('observe',2).state.runners[1].path.length);
 assert.equal(startScenario(makeSetup(),{id:'legacy'}).state.rules,undefined);
});
test('规则存档非法垒名拒绝、回退不继承未来出局',()=>{
 let s=nextSessionEvent(nextSessionEvent(pick()).session).session;const back=revertToSnapshot(s,'s0','before');assert.equal(back.situation.outs,0);assert.equal(back.state.outRunners.length,0);roundtrip(back);
 const bundle=JSON.parse(encodeSessionJson(encodeSession(s)));bundle.scenario.statePool.find((x:any)=>x.rules).rules.origins.runner1='bogus';assert.throws(()=>decodeSessionJson(JSON.stringify(bundle)),/规则垒包/);
});

test('产品流程自动封杀：停下的打者，投手传一垒完成即出局',()=>{
 let s=pauseSession(startScenario(makeSetup({automaticOuts:true}),{id:'actual-force'}));
 s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});
 const state={...s.state,ballOwner:'P'};s={...s,state,branches:{...s.branches,[s.currentBranch]:{...s.branches[s.currentBranch],state}}};
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'1B',receivePoint:baseCoordinates(s.state.field).first});
 s=nextSessionEvent(s).session;assert.equal(s.situation.outs,1);assert.equal(s.state.outRunners[0].reason,'force');assert.equal(s.state.pauseReason,'autoOut');assert.equal(roundtrip(s).situation.outs,1);
});
test('申诉：接杀后的未返垒须持球在原垒提出，返垒完成后不能再申诉',()=>{
 let s=fly();assert.throws(()=>appealRetouch(s,'runner1'));
 const base=baseCoordinates(s.state.field).first;const state={...s.state,ballOwner:'1B',fielders:s.state.fielders.map(f=>f.id==='1B'?{...f,startPosition:base,target:base,startTime:s.state.time}:f)};s={...s,state,branches:{...s.branches,[s.currentBranch]:{...s.branches[s.currentBranch],state}}};
 s=appealRetouch(s,'runner1');assert.equal(s.situation.outs,2);assert.equal(s.state.outRunners[1].reason,'appeal');assert.equal(roundtrip(s).situation.outs,2);
});

test('牵制回退最初快照：重新执行牵制传球，不让投手直接追人',()=>{
 let s=nextSessionEvent(pick('hold')).session;s=revertToSnapshot(s,'s0','restart-pick');s=nextSessionEvent(s).session;assert.equal(s.state.pauseReason,'throwComplete');assert.equal(s.state.ballOwner,'1B');assert.equal(s.situation.outs,0);roundtrip(s);
});
test('高飞漏接：观察跑者继续前进，不停留在半程',()=>{
 let s=pauseSession(startScenario(makeSetup({automaticOuts:true,runners:[{originBase:'first',leadOff:0,route:'direct',targetBase:'second',flyPlan:'observe'}]}),{id:'drop-observe'}));
 for(let i=0;i<30&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
 const c=s.state.pendingCatch!;assert.ok(c);s=applyScenarioCommand(s,{kind:'catch',opportunityId:c.id,fielderId:c.candidates[0],result:'drop'});assert.equal(s.situation.outs,0);const r=s.state.runners.find(r=>r.id==='runner1')!;assert.equal(r.limitProgress,r.path.length);assert.equal(r.command,'run');roundtrip(s);
});

test('扑垒：独立速度、反应延迟、读档与再次进垒恢复正常速度',()=>{
 const setup=makeSetup({mode:'pickoff',pickoffReaction:'return',reactionDelay:.2,pickoffDiveSpeed:10,runners:[{originBase:'first',leadOff:5,route:'direct',targetBase:'second'}]});
 let s=pauseSession(startScenario(setup,{id:'dive'}));const r=s.state.runners[0],base=baseCoordinates(s.state.field).first;
 assert.equal(r.speed,10);assert.ok(Math.abs(distance(runnerPositionAt(r,.2),base)-5)<1e-6);assert.ok(Math.abs(distance(runnerPositionAt(r,.45),base)-2.5)<1e-6);assert.ok(distance(runnerPositionAt(r,.7),base)<1e-6);
 s=roundtrip(s);assert.equal(s.setup?.pickoffDiveSpeed,10);s=nextSessionEvent(s).session;const before=runnerPositionAt(s.state.runners[0],s.state.time);
 s=applyScenarioCommand(s,{kind:'retarget',runnerId:'runner1',base:'second',route:'direct'});assert.equal(s.state.runners[0].speed,setup.config.movement.runnerSpeed);assert.deepEqual(runnerPositionAt(s.state.runners[0],s.state.time),before);
 assert.throws(()=>startScenario({...setup,pickoffDiveSpeed:99},{id:'bad-dive'}));
});


test('跑垒起减速：打者挥棒延迟、直冲一垒无提前减速、垒上跑者起步更快',()=>{
 const s=startScenario(makeSetup({runningDynamics:true,runners:[{originBase:'first',leadOff:0,route:'direct',targetBase:'second'}]}),{id:'pace'});
 const [b,r]=s.state.runners;assert.ok(b.runProfile);assert.ok(r.runProfile);
 assert.equal(runnerProgressAt(b,.25),0);assert.ok(Math.abs(runnerProgressAt(b,1.25)-1.5)<1e-8);assert.ok(runnerProgressAt(r,1.25)>runnerProgressAt(b,1.25));
 const end=runnerEndTime(b);assert.ok(Math.abs(end-(.25+1+b.path.length/b.speed))<1e-7);assert.equal(runnerSpeedAt(b,end-.01),b.speed);
 assert.ok(runnerSpeedAt(r,runnerEndTime(r)-.1)<.31);assert.ok(Math.abs(runnerProgressAt(r,runnerEndTime(r))-r.limitProgress)<1e-7);
});
test('连续两垒：一垒不停速，二垒前减速，到垒事件与积分反解一致',()=>{
 const s=startScenario(makeSetup({runningDynamics:true,batterRoute:'twoBag'}),{id:'curve-pace'}),b=s.state.runners[0];
 const first=basesOnPath(b.path,s.state.field).find(x=>x.base==='first')!;
 const t=runnerTimeAtProgress(b,first.progress);assert.ok(Math.abs(runnerProgressAt(b,t)-first.progress)<1e-7);assert.equal(runnerSpeedAt(b,t),b.speed);assert.ok(runnerSpeedAt(b,runnerEndTime(b)-.1)<.31);
});
test('起减速：暂停换线位置/速度连续，停下继续重新起速，返回沿历史且不污染扑垒',()=>{
 let s=pauseSession(startScenario(makeSetup({runningDynamics:true}),{id:'pace-command'}));
 s=advanceSession(resumeSession(s),1);if(s.status==='running')s=pauseSession(s);
 const p=runnerPositionAt(s.state.runners[0],s.state.time),v=runnerSpeedAt(s.state.runners[0],s.state.time);
 s=applyScenarioCommand(s,{kind:'retarget',runnerId:'batter',base:'second',route:'twoBag'});assert.deepEqual(runnerPositionAt(s.state.runners[0],s.state.time),p);assert.ok(Math.abs(runnerSpeedAt(s.state.runners[0],s.state.time)-v)<1e-7);
 s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});s=applyScenarioCommand(s,{kind:'continue',runnerId:'batter'});assert.equal(runnerSpeedAt(s.state.runners[0],s.state.time),0);assert.deepEqual(runnerPositionAt(s.state.runners[0],s.state.time),p);roundtrip(s);
 assert.equal(pick('return').state.runners[0].runProfile,undefined);
});
test('起减速：连续/分段/存档恢复一致，旧档仍匀速，非法曲线参数拒绝',()=>{
 const initial=pauseSession(startScenario(makeSetup({runningDynamics:true,batterRoute:'twoBag'}),{id:'pace-split'}));
 const go=(s:typeof initial,t:number)=>{for(let i=0;i<60&&s.state.time<t-1e-9;i++){s=advanceSession(resumeSession(s),t);if(s.status==='running')s=pauseSession(s);if(s.state.pendingCatch)break;}return s;};
 const whole=go(initial,2);let split=initial;for(let i=1;i<=20;i++)split=go(split,i*.1);
 assert.ok(distance(runnerPositionAt(whole.state.runners[0],2),runnerPositionAt(split.state.runners[0],2))<1e-8);assert.equal(runnerEndTime(roundtrip(split).state.runners[0]),runnerEndTime(whole.state.runners[0]));
 const old=startScenario(makeSetup(),{id:'old-pace'}).state.runners[0];assert.equal(old.runProfile,undefined);assert.equal(runnerProgressAt(old,1),old.speed);
 const data=JSON.parse(encodeSessionJson(encodeSession(split)));const state=data.scenario.statePool.find((x:any)=>x.runners?.some((r:any)=>r.runProfile));state.runners[0].runProfile.acceleration=-1;assert.throws(()=>decodeSessionJson(JSON.stringify(data)),/起减速/);
});
test('极短距离制动：解析位置单调、有限时间到垒，不超出目标',()=>{
 const p={...runPreset(false,true),initialSpeed:6};const L=.1,end=runTimeAt(L,L,6,p);assert.ok(Number.isFinite(end));let previous=0;
 for(let i=0;i<=100;i++){const d=runDistanceAt(i*end/100,L,6,p);assert.ok(d>=previous-1e-9&&d<=L+1e-9);previous=d;}assert.ok(Math.abs(previous-L)<1e-9);
});

test('起减速事件时钟：长推进、分段、下一事件均在同一时刻经过一垒/到二垒',()=>{
 const source=startScenario(makeSetup({runningDynamics:true,batterRoute:'twoBag'}),{id:'clock-pace'}),b=source.state.runners[0];
 const initial=createAdvanceState({runners:[b],field:source.state.field});const whole=advance(initial,20);
 let state=initial;const events=[];for(let i=0;i<200;i++){const step=advance(state,.1);state=step.state;events.push(...step.events);}
 const expected=whole.events.filter(e=>e.kind==='runnerArrived'||e.kind==='runnerPassedBase');assert.equal(expected.length,2);assert.deepEqual(events.filter(e=>e.kind==='runnerArrived'||e.kind==='runnerPassedBase'),expected);
 const next=advanceToNextEvent(resumeSimulation(initial));assert.ok(Math.abs(next.state.time-runnerEndTime(b))<1e-7);assert.ok(distance(runnerPositionAt(b,next.state.time),baseCoordinates(source.state.field).second)<1e-7);
});
test('挥棒起步延迟：中途重排路线保留剩余延迟，不因操作跳过挥棒',()=>{
 let s=pauseSession(startScenario(makeSetup({runningDynamics:true}),{id:'delay-pace'}));s=advanceSession(resumeSession(s),.1);if(s.status==='running')s=pauseSession(s);s=applyScenarioCommand(s,{kind:'retarget',runnerId:'batter',base:'second',route:'twoBag'});
 assert.ok(Math.abs(s.state.runners[0].runProfile!.delay-.15)<1e-9);assert.equal(runnerProgressAt(s.state.runners[0],.25),0);
});

test('起减速：复盘ETA与自动封杀使用相同的真实跑垒时间',()=>{
 const session=startScenario(makeSetup({runningDynamics:true,automaticOuts:true}),{id:'pace-force'}),b=session.state.runners[0];
 const arrival=compareArrival(session.state,'batter','first');assert.ok(Math.abs(arrival.runnerEta!-runnerEndTime(b))<1e-7);
 const first=baseCoordinates(session.state.field).first;
 const state={...session.state,time:5,ballOwner:'1B',fielders:session.state.fielders.map(f=>f.id==='1B'?{...f,startPosition:first,target:first,startTime:5}:f)};
 assert.equal(findRuleOut(state,5)?.reason,'force');assert.ok(runnerProgressAt(b,5)<b.limitProgress);
 const old=startScenario(makeSetup(),{id:'old-force-clock'}).state.runners[0];assert.equal(runnerProgressAt(old,5),old.limitProgress);
});

test('位置传速：P100、内野与C75、外野60，单独修改不会污染其他位置',()=>{
 const config=createSimConfig({throw:trainingThrowConfig(DEFAULT_SIM_CONFIG.throw)});
 for(const pos of THROW_POSITIONS)assert.ok(Math.abs(positionThrowSpeed(config.throw,pos)*3.6-(pos==='P'?100:['LF','CF','RF'].includes(pos)?60:75))<1e-8);
 const changed=createSimConfig({throw:{...config.throw,positionSpeeds:{...config.throw.positionSpeeds,SS:90/3.6}}});assert.equal(positionThrowSpeed(changed.throw,'SS'),25);assert.equal(positionThrowSpeed(changed.throw,'2B'),75/3.6);
 assert.equal(positionThrowSpeed(DEFAULT_SIM_CONFIG.throw,'SS'),60/3.6);
 assert.throws(()=>createSimConfig({throw:{positionSpeeds:{SS:999}}}));assert.throws(()=>createSimConfig({throw:{positionSpeeds:{bogus:20} as any}}));
});
test('提前接应：允许球飞行时接球者仍移动，球到前保留准备余量',()=>{
 const input={throwerPosition:{x:0,y:0},receiverPosition:{x:30,y:10},receivePoint:{x:30,y:0},startTime:0,throwerSpeed:5,receiverSpeed:5,throwSpeed:20,hasReceived:true};
 const old=planThrow(input),now=planThrow({...input,anticipateReceiver:true});assert.ok(Math.abs(old.arriveTime-3.8)<1e-9);assert.ok(Math.abs(now.arriveTime-2.3)<1e-9);assert.ok(now.releaseTime<now.receiverMoveTime);assert.ok(now.arriveTime>=now.receiverMoveTime+.15);
 const far=planThrow({...input,receiverPosition:{x:30,y:30},anticipateReceiver:true});assert.ok(Math.abs(far.arriveTime-6.15)<1e-9);assert.ok(far.releaseTime>=.8);
 const decay=planThrow({...input,anticipateReceiver:true,decayRate:.04});assert.ok(decay.arriveTime>=decay.receiverMoveTime+.15);assert.throws(()=>planThrow({...input,receiverReadyMargin:-1}));
});
test('左右投牵制：仅一垒转身减半，二垒相同，速度和跑者反应不变',()=>{
 const make=(hand:'left'|'right',base:'first'|'second')=>pauseSession(startScenario(makeSetup({mode:'pickoff',pitcherHand:hand,config:createSimConfig({throw:trainingThrowConfig(DEFAULT_SIM_CONFIG.throw)}),pickoffReaction:'return',pickoffDiveSpeed:8,runners:[{originBase:base,leadOff:4,route:'direct',targetBase:base==='first'?'second':'third'}]}),{id:'hand-'+hand+base}));
 const l=make('left','first'),r=make('right','first');assert.ok(Math.abs(r.state.throw!.plan.prepTime-l.state.throw!.plan.prepTime-.15)<1e-9);assert.ok(l.state.throw!.plan.arriveTime<r.state.throw!.plan.arriveTime);assert.equal(l.state.throw!.plan.throwSpeed,r.state.throw!.plan.throwSpeed);assert.equal(l.state.runners[0].speed,r.state.runners[0].speed);assert.equal(l.state.runners[0].startTime,r.state.runners[0].startTime);for(const t of [0,.2,.4,.8])assert.deepEqual(runnerPositionAt(l.state.runners[0],t),runnerPositionAt(r.state.runners[0],t));assert.equal(roundtrip(l).setup?.pitcherHand,'left');
 assert.equal(make('left','second').state.throw!.plan.arriveTime,make('right','second').state.throw!.plan.arriveTime);
 assert.throws(()=>startScenario(makeSetup({pitcherHand:'bad' as any}),{id:'bad-hand'}));
});
test('逐位置传速产品流程：实际1B传2B采用独立球速且读档一致',()=>{
 const config=createSimConfig({throw:trainingThrowConfig(DEFAULT_SIM_CONFIG.throw)});let s=pauseSession(startScenario(makeSetup({mode:'pickoff',config,pickoffReaction:'advance',runners:[{originBase:'first',leadOff:4,route:'direct',targetBase:'second'}]}),{id:'position-flow'}));s=nextSessionEvent(s).session;
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:baseCoordinates(s.state.field).second});assert.equal(s.state.throw!.plan.throwSpeed,75/3.6);assert.equal(roundtrip(s).state.throw!.plan.throwSpeed,75/3.6);
 const plan=s.state.throw!.plan,r=s.state.fielders.find(f=>f.id==='2B')!;assert.ok(distance(fielderPositionAt(r,plan.arriveTime),plan.receivePoint)<1e-7);
});
test('顺向接力：接球点原地顺传减半转身，回传不减，不能省掉接稳和出手',()=>{
 let s=nextSessionEvent(pick('hold')).session;const config=trainingThrowConfig(s.state.throwConfig);const owner=s.state.fielders.find(f=>f.id===s.state.ballOwner)!;const point=fielderPositionAt(owner,s.state.time),prior=s.state.ball!.throwPlan!;
 const d={x:point.x-prior.releasePosition.x,y:point.y-prior.releasePosition.y};const len=Math.hypot(d.x,d.y);const forward={x:point.x+d.x/len*10,y:point.y+d.y/len*10};const backward=prior.releasePosition;
 const state={...s.state,throwConfig:config};const a=issueThrowCommand(state,{receiverId:'2B',receivePoint:forward});const b=issueThrowCommand(state,{receiverId:'2B',receivePoint:backward});assert.ok(Math.abs(a.throw!.plan.prepTime-.35)<1e-9);assert.ok(Math.abs(b.throw!.plan.prepTime-.5)<1e-9);assert.ok(a.throw!.plan.releaseTime-state.time>=.65-1e-9);
});

test('内野滚地：仅内野自动球员也能追球拦截，目标不是只等球停下',()=>{
 const ball=createGroundBall({id:'ball',commandId:'ball#0',startTime:0,roll:buildGroundRoll({start:{x:0,y:12},direction:{x:0,y:1},initialSpeed:8,decels:[2]})});
 const p=createFielderBody({id:'P',position:'P',targetKind:'auto',startPosition:{x:5,y:20},target:{x:5,y:20},speed:5});
 const state=createAdvanceState({ball,fielders:[p]});const handling=predictedHandlingPoint(state)!;assert.ok(handling.ballTime<4);const planned=planFielders(state);assert.equal(planned.fielders[0].assignment,'primary');assert.ok(distance(planned.fielders[0].target,p.target)>1);
 const caught=advanceToNextEvent(planned);assert.equal(caught.reason,'catchChoice');assert.ok(caught.state.pendingCatch?.candidates.includes('P'));assert.equal(caught.state.pendingCatch?.ballHasTouchedGround,true);
});
test('内野高飞：落地前守备主动靠近并触发空中接球选择',()=>{
 let s=pauseSession(startScenario(makeSetup({hit:{...makeSetup().hit,speed:18,launchAngle:55*Math.PI/180,dragK:0}}),{id:'infield-fly'}));
 const planned=planFielders(s.state);const primary=planned.fielders.find(f=>f.assignment==='primary');assert.ok(primary);assert.ok(['P','C','1B','2B','3B','SS'].includes(primary.position!));assert.ok(distance(primary.startPosition,primary.target)>1);
 const initial=primary.startPosition;s=nextSessionEvent(s).session;assert.equal(s.state.pauseReason,'catchChoice','内野自动追球到位仅登记，不连续打断等球');
 assert.ok(s.state.pendingCatch);assert.equal(s.state.pendingCatch.ballHasTouchedGround,false);assert.ok(s.state.pendingCatch.candidates.some(id=>['P','C','1B','2B','3B','SS'].includes(id)));assert.ok(distance(fielderPositionAt(s.state.fielders.find(f=>f.id===primary.id)!,s.state.time),initial)>1);
 const catchId=s.state.pendingCatch.candidates[0];s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:catchId,result:'catch'});const owner=s.state.fielders.find(f=>f.id===catchId)!;assert.ok(distance(owner.target,fielderPositionAt(owner,s.state.time))<1e-7);roundtrip(s);
});
test('一三垒准备站位允许自动追球；手工目标与漏接排除仍优先',()=>{
 const s=prepareScenario(makeSetup(),{id:'inner-ready'});assert.equal(s.state.fielders.find(f=>f.id==='1B')!.targetKind,'auto');assert.equal(s.state.fielders.find(f=>f.id==='3B')!.targetKind,'auto');
 const ball=createGroundBall({id:'ball',commandId:'ball#0',startTime:0,roll:buildGroundRoll({start:{x:10,y:20},direction:{x:0,y:1},initialSpeed:0,decels:[2]})});
 const fielders=[createFielderBody({id:'1B',position:'1B',targetKind:'auto',startPosition:{x:12,y:20},target:{x:12,y:20},speed:5}),createFielderBody({id:'2B',position:'2B',targetKind:'auto',startPosition:{x:18,y:25},target:{x:18,y:25},speed:5})];
 const planned=planFielders(createAdvanceState({ball,fielders}));assert.equal(planned.fielders.find(f=>f.assignment==='primary')!.id,'1B');const missed=planFielders({...planned,excludedCatch:['1B']});assert.equal(missed.fielders.find(f=>f.assignment==='primary')!.id,'2B');assert.equal(missed.fielders.find(f=>f.id==='1B')!.reason,'cover:first');assert.deepEqual(missed.fielders.find(f=>f.id==='1B')!.target,baseCoordinates(missed.field).first);assert.ok(missed.excludedCatch.includes('1B')); 
 const manual={...fielders[0],targetKind:'manual' as const,target:{x:20,y:10}};const held=planFielders(createAdvanceState({ball,fielders:[manual,fielders[1]]}));assert.deepEqual(held.fielders.find(f=>f.id==='1B'),manual);
});
test('内野高飞追球：连续/分段/中途暂停接球时刻、候选和位置一致',()=>{
 const setup=makeSetup({hit:{...makeSetup().hit,speed:18,launchAngle:55*Math.PI/180,dragK:0}});const initial=pauseSession(startScenario(setup,{id:'infield-split'}));
 let whole=initial;for(let i=0;i<40&&!whole.state.pendingCatch;i++)whole=nextSessionEvent(whole).session;
 let parts=initial;for(let i=0;i<200&&!parts.state.pendingCatch;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
 assert.ok(parts.state.pendingCatch);assert.ok(Math.abs(whole.state.time-parts.state.time)<1e-6);assert.deepEqual(parts.state.pendingCatch.candidates,whole.state.pendingCatch!.candidates);
 for(const f of whole.state.fielders)assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(parts.state.fielders.find(p=>p.id===f.id)!,parts.state.time))<1e-6);
});

test('守备接管：确认指令仅替换一人，自动重分工，恢复后位置连续且存档保留',()=>{
 let s=pauseSession(startScenario(makeSetup({hit:{...makeSetup().hit,speed:18,launchAngle:55*Math.PI/180,dragK:0}}),{id:'manual-control'}));
 const planned=planFielders(s.state);s={...s,state:planned};const primary=planned.fielders.find(f=>f.assignment==='primary')!;const point=fielderPositionAt(primary,s.state.time),target={x:point.x+10,y:point.y-5};
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:primary.id,target});const controlled=s.state.fielders.find(f=>f.id===primary.id)!;assert.equal(controlled.targetKind,'manual');assert.deepEqual(controlled.target,target);assert.deepEqual(fielderPositionAt(controlled,s.state.time),point);assert.ok(s.state.fielders.filter(f=>f.id!==primary.id).every(f=>f.targetKind==='auto'));
 assert.deepEqual(planFielders(s.state).fielders.find(f=>f.id===primary.id)!.target,target);assert.equal(roundtrip(s).state.fielders.find(f=>f.id===primary.id)!.targetKind,'manual');
 s=applyScenarioCommand(s,{kind:'fielderAuto',fielderId:primary.id});const restored=s.state.fielders.find(f=>f.id===primary.id)!;assert.equal(restored.targetKind,'auto');assert.deepEqual(fielderPositionAt(restored,s.state.time),point);assert.equal(s.actions.at(-1)!.kind,'fielderAuto');assert.equal(roundtrip(s).actions.at(-1)!.kind,'fielderAuto');assert.ok(s.state.paused);
});
test('守备接管：传球双方不可改或恢复，非参与者可手动接管',()=>{
 let s=pick('hold');s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'LF',target:{x:-25,y:65}});assert.equal(s.state.fielders.find(f=>f.id==='LF')!.targetKind,'manual');
 for(const id of ['P','1B']){assert.throws(()=>applyScenarioCommand(s,{kind:'fielderTarget',fielderId:id,target:{x:0,y:0}}),/锁定/);assert.throws(()=>applyScenarioCommand(s,{kind:'fielderAuto',fielderId:id}),/锁定/);}
 assert.equal(applyScenarioCommand(s,{kind:'fielderAuto',fielderId:'LF'}).state.fielders.find(f=>f.id==='LF')!.targetKind,'auto');
});
test('准备默认自动：击球、盗垒、牵制九个位置均自动，准备挪站位不锁定跑位',()=>{
 for(const mode of ['hit','steal','pickoff'] as const){const setup=makeSetup({mode,...(mode!=='hit'?{runners:[{originBase:'first' as const,leadOff:3,route:'direct' as const,targetBase:'second' as const}]}:{})});const s=prepareScenario(setup,{id:'default-auto-'+mode});assert.ok(s.state.fielders.every(f=>f.targetKind==='auto'));}
});

test('手动接管不泄漏到下一打席：下一打者恢复全部自动分工',()=>{
 let s=pauseSession(startScenario(makeSetup(),{id:'manual-next'}));s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'LF',target:{x:-10,y:30}});s=recordRunnerOut(s,'batter','force');const next=startNextBatter(s,[]);assert.ok(next.session.state.fielders.every(f=>f.targetKind==='auto'));assert.equal(s.state.fielders.find(f=>f.id==='LF')!.targetKind,'manual');
});


function secondFly(runners: ReturnType<typeof makeSetup>['runners'] = []) {
 const setup=makeSetup({runners,hit:{...makeSetup().hit,speed:20,launchAngle:55*Math.PI/180,horizontalAngle:0,dragK:0}});
 return pauseSession(startScenario({...setup,fielders:setup.fielders.map(f=>f.position==='2B'?{...f,x:4,y:35}:f)},{id:'second-team'}));
}
test('二垒高飞全队：起飞即分工，CF后方保护、SS守垒、P近保护、C/RF分层防漏传',()=>{
 const s=secondFly(),state=planFielders(s.state),get=(id:string)=>state.fielders.find(f=>f.id===id)!;
 assert.equal(get('2B').assignment,'primary');assert.equal(get('SS').reason,'cover:second');
 assert.deepEqual(get('SS').target,baseCoordinates(state.field).second);
 assert.equal(get('CF').reason,'protect:fly');assert.ok(get('CF').target.y>get('2B').target.y+10);
 assert.equal(get('P').reason,'protect:near');assert.equal(get('C').reason,'backup:first');
 assert.equal(get('1B').reason,'cover:first');assert.equal(get('3B').reason,'cover:third');
 assert.equal(get('LF').reason,'backup:third');assert.equal(get('RF').reason,'backup:first');
 assert.ok(distance(get('C').target,get('RF').target)>7);
 for(const f of state.fielders) assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(s.state.fielders.find(x=>x.id===f.id)!,0));
 assert.ok(distance(fielderPositionAt(get('CF'),.5),get('CF').startPosition)>1);
});
test('二垒高飞跑者局面：一垒跑者仍有SS守二垒，二三垒跑者时捕手守本垒',()=>{
 for(const base of ['first','second','third'] as const){
  const s=secondFly([{originBase:base,leadOff:2,route:'direct',targetBase:base==='first'?'second':base==='second'?'third':'home'}]);
  const state=planFielders(s.state);assert.equal(state.fielders.find(f=>f.id==='SS')!.reason,'cover:second');
  assert.equal(state.fielders.find(f=>f.id==='C')!.reason,base==='first'?'backup:first':'cover:home');
  if(base!=='first')assert.deepEqual(state.fielders.find(f=>f.id==='C')!.target,baseCoordinates(state.field).home);
 }
});
test('二垒高飞接住：保护跑位真实提前发生，持球后停止旧追球与近侧保护，存档保留',()=>{
 let s=secondFly();const initial=s.state;
 for(let i=0;i<60&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
 assert.ok(s.state.pendingCatch);assert.equal(s.state.pendingCatch.ballHasTouchedGround,false);
 assert.ok(distance(fielderPositionAt(s.state.fielders.find(f=>f.id==='CF')!,s.state.time),fielderPositionAt(initial.fielders.find(f=>f.id==='CF')!,0))>2);
 const id=s.state.pendingCatch.candidates[0];s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:id,result:'catch'});
 for(const id of ['CF','P']){const f=s.state.fielders.find(f=>f.id===id)!;assert.ok(distance(f.target,fielderPositionAt(f,s.state.time))<1e-6);}
 assert.equal(roundtrip(s).state.ballOwner,id);
});
test('二垒高飞漏接：失败者退出主接，其余人从实际位置重分工，最终有第二次接球机会',()=>{
 let s=secondFly();for(let i=0;i<60&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
 assert.ok(s.state.pendingCatch?.candidates.includes('2B'));
 s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch!.id,fielderId:'2B',result:'drop'});
 const before=s.state;const planned=planFielders(before);assert.notEqual(planned.fielders.find(f=>f.assignment==='primary')?.id,'2B');
 for(const f of planned.fielders)assert.ok(distance(fielderPositionAt(f,planned.time),fielderPositionAt(before.fielders.find(x=>x.id===f.id)!,before.time))<1e-8);
 for(let i=0;i<100&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
 assert.ok(s.state.pendingCatch);assert.ok(!s.state.pendingCatch.candidates.includes('2B'));
 const id=s.state.pendingCatch.candidates[0];s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:id,result:'catch'});assert.equal(s.state.ballOwner,id);
});
test('二垒高飞手动优先：手动CF不被改派，1B离垒则P补一垒',()=>{
 let s=secondFly();s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'CF',target:{x:20,y:70}});
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'1B',target:{x:28,y:30}});
 const state=planFielders(s.state);assert.deepEqual(state.fielders.find(f=>f.id==='CF')!.target,{x:20,y:70});
 assert.equal(state.fielders.find(f=>f.id==='P')!.reason,'cover:first');assert.deepEqual(state.fielders.find(f=>f.id==='P')!.target,baseCoordinates(state.field).first);
});
test('二垒高飞全队分段一致：长推进与0.1秒推进接球时刻、九人位置和移动版本一致',()=>{
 let whole=secondFly(),parts=secondFly();for(let i=0;i<60&&!whole.state.pendingCatch;i++)whole=nextSessionEvent(whole).session;
 for(let i=0;i<250&&!parts.state.pendingCatch;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
 assert.ok(parts.state.pendingCatch);assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);
 assert.deepEqual(parts.state.pendingCatch.candidates,whole.state.pendingCatch!.candidates);
 for(const f of whole.state.fielders){const other=parts.state.fielders.find(p=>p.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
});

test('二垒高飞镜像：SS主接时2B接替守二垒，不挤进同一接球点',()=>{
 const s=secondFly();const swapped={...s.state,fielders:s.state.fielders.map(f=>f.id==='SS'?{...f,startPosition:{x:-2,y:36},target:{x:-2,y:36}}:f.id==='2B'?{...f,startPosition:{x:18,y:28},target:{x:18,y:28},assignment:'none' as const}:f)};
 const state=planFielders(swapped);assert.equal(state.fielders.find(f=>f.id==='SS')!.assignment,'primary');assert.equal(state.fielders.find(f=>f.id==='2B')!.reason,'cover:second');
});
test('二垒高飞漏接后分段/存档恢复：下一接球时刻及九人位置一致',()=>{
 let initial=secondFly();for(let i=0;i<60&&!initial.state.pendingCatch;i++)initial=nextSessionEvent(initial).session;
 initial=applyScenarioCommand(initial,{kind:'catch',opportunityId:initial.state.pendingCatch!.id,fielderId:'2B',result:'drop'});
 let whole=initial,parts=roundtrip(initial);for(let i=0;i<100&&!whole.state.pendingCatch;i++)whole=nextSessionEvent(whole).session;
 for(let i=0;i<300&&!parts.state.pendingCatch;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
 assert.ok(whole.state.pendingCatch);assert.ok(parts.state.pendingCatch);assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);assert.deepEqual(parts.state.pendingCatch.candidates,whole.state.pendingCatch.candidates);
 for(const f of whole.state.fielders){const other=parts.state.fielders.find(p=>p.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
});


function cornerGround(side: -1|1, runners: ReturnType<typeof makeSetup>['runners']=[]) {
 const source=startScenario(makeSetup({runners}),{id:'corner-ground'}).state;
 const ball=createGroundBall({id:'ball',commandId:'ball#0',startTime:0,roll:buildGroundRoll({start:{x:side*17,y:20},direction:{x:side*.2,y:1},initialSpeed:5,decels:[2]})});
 return {...source,ball,fielders:source.fielders.map(f=>f.position===(side===1?'1B':'3B')?{...f,startPosition:{x:side*19,y:20},target:{x:side*19,y:20}}:f)};
}
test('左右内野滚地：边角主接离垒有人接替，近侧外野提前保护且二垒有人守',()=>{
 for(const side of [-1,1] as const){const initial=cornerGround(side),s=planFielders(initial),get=(id:string)=>s.fielders.find(f=>f.id===id)!;
  assert.equal(get(side===1?'1B':'3B').assignment,'primary');
  assert.equal(get(side===1?'P':'SS').reason,side===1?'cover:first':'cover:third');
  assert.equal(get(side===1?'SS':'2B').reason,'cover:second');
  const protector=get(side===1?'RF':'LF');assert.equal(protector.reason,'protect:fly');assert.ok(Math.hypot(protector.target.x,protector.target.y)>Math.hypot(get(side===1?'1B':'3B').target.x,get(side===1?'1B':'3B').target.y)+10);
  assert.equal(get('CF').reason,'backup:second');assert.equal(get('C').reason,'backup:first');
  for(const f of s.fielders)assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(initial.fielders.find(x=>x.id===f.id)!,0));
 }
});
test('左右内野有得分威胁：捕手留本垒，守一/二/三垒任务互不覆盖',()=>{
 for(const side of [-1,1] as const)for(const originBase of ['second','third'] as const){const s=planFielders(cornerGround(side,[{originBase,leadOff:2,route:'direct',targetBase:originBase==='second'?'third':'home'}]));
  assert.equal(s.fielders.find(f=>f.id==='C')!.reason,'cover:home');
  for(const base of ['first','second','third'])assert.equal(s.fielders.filter(f=>f.reason==='cover:'+base).length,1);
 }
});
test('边角补位手动优先：P手动离开一垒时2B接替，手动LF不会自动追球',()=>{
 const initial=cornerGround(1);const manual={...initial,fielders:initial.fielders.map(f=>f.id==='P'?{...f,targetKind:'manual' as const,target:{x:0,y:0}}:f.id==='LF'?{...f,targetKind:'manual' as const,target:{x:-25,y:70}}:f)};
 const s=planFielders(manual);assert.equal(s.fielders.find(f=>f.id==='2B')!.reason,'cover:first');assert.equal(s.fielders.find(f=>f.id==='SS')!.reason,'cover:second');
 for(const id of ['P','LF'])assert.deepEqual(s.fielders.find(f=>f.id===id),manual.fielders.find(f=>f.id===id));
});
function cornerHit(side:-1|1, ground=false){return pauseSession(startScenario(makeSetup({hit:{...makeSetup().hit,speed:ground?22:20,launchAngle:(ground?0:55)*Math.PI/180,horizontalAngle:side*35*Math.PI/180,dragK:0}}),{id:'corner-'+side+ground}));}
test('左右高飞/滚地真实流程：提前保护→接球暂停→传一垒，持球后无旧追球且可读档',()=>{
 for(const side of [-1,1] as const)for(const ground of [false,true]){
  let s=cornerHit(side,ground);for(let i=0;i<100&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
  assert.ok(s.state.pendingCatch);assert.equal(s.state.pendingCatch.ballHasTouchedGround,ground);
  const p=s.state.fielders.find(f=>f.id===(side===1?'RF':'LF'))!;assert.equal(p.reason,'protect:fly');assert.ok(distance(fielderPositionAt(p,s.state.time),p.startPosition)>0 || p.startTime>0);
  const id=s.state.pendingCatch.candidates[0];s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:id,result:'catch'});
  assert.equal(s.state.ballOwner,id);const after=s.state.fielders.find(f=>f.id===p.id)!;assert.ok(distance(after.target,fielderPositionAt(after,s.state.time))<1e-6);
  const receiver=s.state.fielders.find(f=>f.reason==='cover:first'&&f.id!==id);assert.ok(receiver);
  s=applyScenarioCommand(s,{kind:'throw',receiverId:receiver.id,receivePoint:baseCoordinates(s.state.field).first});for(let i=0;i<100&&s.state.throw;i++)s=nextSessionEvent(s).session;
  assert.equal(s.state.ballOwner,receiver.id);assert.equal(roundtrip(s).state.ballOwner,receiver.id);
 }
});
test('左右内野漏接后分段与长推进一致：另一队员接球，位置和移动版本相同',()=>{
 for(const side of [-1,1] as const){let initial=cornerHit(side);for(let i=0;i<100&&!initial.state.pendingCatch;i++)initial=nextSessionEvent(initial).session;
  assert.ok(initial.state.pendingCatch);const miss=initial.state.pendingCatch.candidates[0];initial=applyScenarioCommand(initial,{kind:'catch',opportunityId:initial.state.pendingCatch.id,fielderId:miss,result:'drop'});
  let whole=initial,parts=roundtrip(initial);for(let i=0;i<100&&!whole.state.pendingCatch;i++)whole=nextSessionEvent(whole).session;
  for(let i=0;i<300&&!parts.state.pendingCatch;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
  assert.ok(parts.state.pendingCatch);assert.ok(whole.state.pendingCatch);assert.ok(!parts.state.pendingCatch.candidates.includes(miss));assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);
  assert.deepEqual(parts.state.pendingCatch.candidates,whole.state.pendingCatch.candidates);
  for(const f of whole.state.fielders){const other=parts.state.fielders.find(p=>p.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
 }
});


function outfieldPossession(runners:ReturnType<typeof makeSetup>['runners']=[]){
 let s=pauseSession(startScenario(makeSetup({runners,hit:{...makeSetup().hit,speed:30,launchAngle:35*Math.PI/180,horizontalAngle:0,dragK:0}}),{id:'return-team'}));
 for(let i=0;i<150&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
 assert.ok(s.state.pendingCatch?.candidates.includes('CF'));
 return applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch!.id,fielderId:'CF',result:'catch'});
}
function finishTeamThrow(s:ReturnType<typeof outfieldPossession>){for(let i=0;i<100&&s.state.throw;i++)s=nextSessionEvent(s).session;assert.equal(s.state.pauseReason,'throwComplete');return s;}
test('外野接球准备：守一三本垒、P二垒后方保护，接球后接应继续且自由球保护停止',()=>{
 const s=outfieldPossession();for(const [id,reason]of [['1B','cover:first'],['3B','cover:third'],['C','cover:home'],['P','backup:second'],['SS','cover:second'],['2B','relay:second']])assert.equal(s.state.fielders.find(f=>f.id===id)!.reason,reason);
 const owner=s.state.fielders.find(f=>f.id==='CF')!;assert.deepEqual(owner.target,fielderPositionAt(owner,s.state.time));
 assert.ok(!s.state.fielders.some(f=>f.reason==='protect:fly'));
});
test('外野CF→2B接应→SS二垒→1B：每段重分工、实际移动、传球双方锁定、接稳暂停',()=>{
 let s=outfieldPossession();const relay=s.state.fielders.find(f=>f.id==='2B')!.target;
 for(const [receiverId,receivePoint]of [['2B',relay],['SS',baseCoordinates(s.state.field).second],['1B',baseCoordinates(s.state.field).first]] as const){
  const before=s.state;s=applyScenarioCommand(s,{kind:'throw',receiverId,receivePoint});const plan=s.state.throw!;
  for(const f of s.state.fielders)assert.ok(distance(fielderPositionAt(f,s.state.time),fielderPositionAt(before.fielders.find(x=>x.id===f.id)!,before.time))<1e-8);
  assert.equal(s.state.fielders.find(f=>f.id===receiverId)!.reason,'throw:receive');
  const backup=s.state.fielders.find(f=>f.reason==='throw:backup');assert.ok(backup);assert.ok(distance(backup.target,receivePoint)>9.9);
  for(const id of [receiverId,plan.throwerId])assert.throws(()=>applyScenarioCommand(s,{kind:'fielderTarget',fielderId:id,target:{x:0,y:0}}),/锁定/);
  if(receiverId==='SS')assert.equal(backup.id,'P');if(receiverId==='1B')assert.equal(backup.id,'C');
  s=finishTeamThrow(s);assert.equal(s.state.ballOwner,receiverId);assert.ok(distance(fielderPositionAt(s.state.fielders.find(f=>f.id===receiverId)!,s.state.time),receivePoint)<1e-7);assert.equal(roundtrip(s).state.ballOwner,receiverId);
 }
});
test('回传保护本垒与手动优先：二垒跑者在场，传一垒时C留守，manual LF不被覆盖',()=>{
 let s=outfieldPossession([{originBase:'second',leadOff:0,route:'direct',targetBase:'third'}]);
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'LF',target:{x:-32,y:70}});const manual=s.state.fielders.find(f=>f.id==='LF')!;
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'1B',receivePoint:baseCoordinates(s.state.field).first});
 assert.equal(s.state.fielders.find(f=>f.id==='C')!.reason,'cover:home');assert.notEqual(s.state.fielders.find(f=>f.reason==='throw:backup')!.id,'C');assert.deepEqual(s.state.fielders.find(f=>f.id==='LF'),manual);
});
test('回传改目标：第二段从二垒改本垒时旧防漏传线路被替换，时钟位置连续',()=>{
 let s=outfieldPossession();s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:s.state.fielders.find(f=>f.id==='2B')!.target}));
 const before=s.state;s=applyScenarioCommand(s,{kind:'throw',receiverId:'C',receivePoint:baseCoordinates(s.state.field).home});
 assert.equal(s.state.fielders.find(f=>f.id==='P')!.reason,'throw:backup');assert.ok(s.state.fielders.find(f=>f.id==='P')!.target.y<0);
 for(const f of s.state.fielders)assert.ok(distance(fielderPositionAt(f,s.state.time),fielderPositionAt(before.fielders.find(x=>x.id===f.id)!,before.time))<1e-8);
 assert.equal(finishTeamThrow(s).state.ballOwner,'C');
});
test('回传分段一致：两段接力长推进/0.1秒推进/中途读档，球权时刻及全队位置版本一致',()=>{
 let initial=outfieldPossession();initial=applyScenarioCommand(initial,{kind:'throw',receiverId:'2B',receivePoint:initial.state.fielders.find(f=>f.id==='2B')!.target});
 let whole=initial,parts=roundtrip(initial);
 for(let leg=0;leg<2;leg++){
  whole=finishTeamThrow(whole);for(let i=0;i<300&&parts.state.throw;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);if(i===2)parts=roundtrip(parts);}
  assert.equal(parts.state.ballOwner,whole.state.ballOwner);assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-7);
  for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-7);}
  if(leg===0){const command={kind:'throw' as const,receiverId:'SS',receivePoint:baseCoordinates(whole.state.field).second};whole=applyScenarioCommand(whole,command);parts=applyScenarioCommand(parts,command);}
 }
});

test('接力暂停后手动安排持球者：下一段仍按receivedThrow转换，不能依赖旧角色文字',()=>{
 let s=outfieldPossession();s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:s.state.fielders.find(f=>f.id==='2B')!.target}));
 const current=fielderPositionAt(s.state.fielders.find(f=>f.id==='2B')!,s.state.time);
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'2B',target:{x:current.x+2,y:current.y}});
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'C',receivePoint:baseCoordinates(s.state.field).home});
 assert.equal(s.state.fielders.find(f=>f.id==='C')!.reason,'throw:receive');assert.ok(s.state.fielders.find(f=>f.id==='P')!.target.y<0);
});

function buntSession(outs=0,occupied:('first'|'second'|'third')[]=[],direction=0){
 const setup=applyDefensePreset(makeSetup({outs,runners:occupied.map(originBase=>({originBase,leadOff:0,route:'direct',targetBase:originBase==='first'?'second':originBase==='second'?'third':'home'})),hit:{...makeSetup().hit,speed:10,launchAngle:0,horizontalAngle:direction*Math.PI/180}}),'bunt');
 return pauseSession(startScenario(setup,{id:'bunt-team'}));
}
test('阵前预设：显式替换坐标、保留独立速度和出球，二出局/占垒建议分流',()=>{
 const initial=makeSetup({fielders:makeSetup().fielders.map(f=>({...f,speed:4}))});
 for(const preset of DEFENSE_PRESETS){const next=applyDefensePreset(initial,preset);assert.equal(next.defensePreset,preset);assert.deepEqual(next.hit,initial.hit);assert.ok(next.fielders.every(f=>f.speed===4));assert.equal(next.fielders.length,9);}
 assert.match(defenseAdvice(makeSetup({outs:2})),/两出局/);assert.match(defenseAdvice(makeSetup({runners:[{originBase:'third',leadOff:0,route:'direct',targetBase:'home'}]})),/本垒/);
 const early=buntSession(0,['second']).setup!,late=buntSession(2,['second']).setup!;assert.ok(early.fielders.find(f=>f.position==='3B')!.y>late.fielders.find(f=>f.position==='3B')!.y);
 const normal=makeSetup();assert.equal(prepareScenario(normal,{id:'old-normal'}).state.buntDefense,undefined);
});
test('触击24局面：0/1/2出局×八种占垒，一垒接替、主接和本垒保护职责完整',()=>{
 for(const outs of [0,1,2])for(let mask=0;mask<8;mask++){
  const occupied=(['first','second','third'] as const).filter((_,i)=>mask&(1<<i));const s=buntSession(outs,[...occupied]);const state=planFielders(s.state);
  assert.equal(state.fielders.filter(f=>f.assignment==='primary').length,1);assert.ok(['P','C','1B','3B'].includes(state.fielders.find(f=>f.assignment==='primary')!.id));
  assert.equal(state.fielders.find(f=>f.id==='2B')!.reason,'cover:first');assert.ok(state.fielders.some(f=>f.reason==='cover:second'));assert.ok(state.fielders.some(f=>f.reason==='cover:third'));assert.ok(state.fielders.some(f=>f.reason==='cover:home'));
  for(const f of state.fielders)assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(s.state.fielders.find(v=>v.id===f.id)!,0));
 }
});
test('触击左右真实流程：冲球→接住→传给一垒接替者，角色不等于瞬移到位',()=>{
 for(const direction of [-35,0,35]){let s=buntSession(0,['first'],direction);for(let i=0;i<100&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
  assert.ok(s.state.pendingCatch);const id=s.state.pendingCatch.candidates[0];s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:id,result:'catch'});
  assert.equal(s.state.fielders.find(f=>f.id==='2B')!.reason,'cover:first');s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:baseCoordinates(s.state.field).first}));assert.equal(s.state.ballOwner,'2B');assert.deepEqual(roundtrip(s).state.buntDefense,s.state.buntDefense);
 }
});
test('触击手动覆盖与高球回退：手动2B目标保留，非触击高飞不限制主接',()=>{
 let s=buntSession();s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'2B',target:{x:10,y:30}});assert.deepEqual(planFielders(s.state).fielders.find(f=>f.id==='2B')!.target,{x:10,y:30});
 const normal=secondFly().setup!;const fly=pauseSession(startScenario({...normal,defensePreset:'bunt'},{id:'bunt-fly'}));assert.equal(planFielders(fly.state).fielders.find(f=>f.assignment==='primary')!.id,'2B');
});
test('触击存档重演及非法配置：占垒/出局持久化，坏配置拒绝，分段运动一致',()=>{
 const initial=buntSession(1,['first','second'],-35);assert.deepEqual(roundtrip(initial).state.buntDefense,initial.state.buntDefense);assert.equal(replaySession(roundtrip(initial)).session.setup!.defensePreset,'bunt');
 let whole=initial,parts=roundtrip(initial);for(let i=0;i<100&&!whole.state.pendingCatch;i++)whole=nextSessionEvent(whole).session;
 for(let i=0;i<300&&!parts.state.pendingCatch;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
 assert.ok(parts.state.pendingCatch);assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);for(const f of whole.state.fielders)assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(parts.state.fielders.find(x=>x.id===f.id)!,parts.state.time))<1e-6);
 const data=JSON.parse(encodeSessionJson(encodeSession(initial)));data.scenario.statePool[0].buntDefense.outs=8;assert.throws(()=>decodeSessionJson(JSON.stringify(data)),/触击/);
 assert.throws(()=>prepareScenario(makeSetup({defensePreset:'bad' as any}),{id:'bad-preset'}),/预设/);
 assert.throws(()=>createAdvanceState({buntDefense:{outs:0,occupied:['second','second']}}),/触击/);
});


function wheelSession(outs=0,occupied:('first'|'second'|'third')[]=['first','second']){
 const setup=applyDefensePreset(buntSession(outs,occupied,-25).setup!,'wheel');return pauseSession(startScenario(setup,{id:'wheel'}));
}
test('轮转抢三垒：SS三垒、2B一垒、CF二垒，3B不被普通触击守垒优先级压住',()=>{
 for(const occupied of [['second'],['first','second']] as ('first'|'second')[][])for(const outs of [0,1]){
  const initial=wheelSession(outs,occupied),state=planFielders(initial.state);
  for(const[id,reason]of [['SS','cover:third'],['2B','cover:first'],['CF','cover:second']])assert.equal(state.fielders.find(f=>f.id===id)!.reason,reason);
  assert.notEqual(state.fielders.find(f=>f.id==='3B')!.reason,'cover:third');
  for(const f of state.fielders)assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(initial.state.fielders.find(x=>x.id===f.id)!,0));
  assert.ok(distance(fielderPositionAt(state.fielders.find(f=>f.id==='SS')!,.5),baseCoordinates(state.field).third)>1);
 }
});
test('轮转条件保护：两出局、无二垒跑者或三垒占垒回普通触击',()=>{
 for(const [outs,bases]of [[2,['second']],[0,['first']],[0,['second','third']]] as [number,('first'|'second'|'third')[]][]){const state=planFielders(wheelSession(outs,bases).state);assert.notEqual(state.fielders.find(f=>f.id==='CF')!.reason,'cover:second');assert.match(defenseAdvice(wheelSession(outs,bases).setup!),/未满足/);}
});
test('轮转真实接球→传SS三垒→回传一垒：不保证封杀，球权和接替位置真实',()=>{
 let s=wheelSession();for(let i=0;i<100&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;assert.ok(s.state.pendingCatch);
 s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:s.state.pendingCatch.candidates[0],result:'catch'});
 s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'SS',receivePoint:baseCoordinates(s.state.field).third}));assert.equal(s.state.ballOwner,'SS');
 s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'2B',receivePoint:baseCoordinates(s.state.field).first}));assert.equal(s.state.ballOwner,'2B');assert.equal(roundtrip(s).state.buntDefense!.play,'wheel');
});
function fakeTake(base:'first'|'second'='second'){
 const setup=applyDefensePreset(makeSetup({fakeReadDelay:0,runners:[{originBase:base,leadOff:3,route:'direct',targetBase:base==='first'?'second':'third'}]}),'fakeTake');return pauseSession(startScenario(setup,{id:'fake-take'}));
}
test('假触击不击球：投球中撤销冲球、守住被偷垒，P/C锁定，捕手接球暂停',()=>{
 for(const base of ['first','second'] as const){let s=fakeTake(base);const before=s.state;const planned=planFielders(before);assert.equal(planned.fielders.find(f=>f.id==='SS')!.reason,base==='first'?'cover:second':'cover:third');
  for(const id of ['P','C'])assert.deepEqual(planned.fielders.find(f=>f.id===id),before.fielders.find(f=>f.id===id));
  s=nextSessionEvent(s).session;assert.equal(s.state.pauseReason,'pitchCaught');assert.equal(s.state.ballOwner,'C');assert.ok(!s.state.runners.some(r=>r.id==='batter'));assert.ok(runnerProgressAt(s.state.runners[0],s.state.time)>before.runners[0].startProgress);
  const target=base==='first'?baseCoordinates(s.state.field).second:baseCoordinates(s.state.field).third;
  s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'SS',receivePoint:target}));assert.equal(s.state.ballOwner,'SS');assert.equal(roundtrip(s).state.buntDefense!.play,'fakeTake');
 }
});
test('假触击收棒击球：保留出球参数，按普通高飞追球而非轮转，手动目标保留',()=>{
 const setup=applyDefensePreset({...secondFly().setup!,fakeReadDelay:0},'fakeHit');assert.deepEqual(setup.hit,secondFly().setup!.hit);let s=pauseSession(startScenario(setup,{id:'fake-hit'}));
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'LF',target:{x:-30,y:70}});const state=planFielders(s.state);assert.ok(['2B','SS'].includes(state.fielders.find(f=>f.assignment==='primary')!.id));assert.notEqual(state.fielders.find(f=>f.id==='CF')!.reason,'cover:second');assert.deepEqual(state.fielders.find(f=>f.id==='LF')!.target,{x:-30,y:70});
});
test('轮转/假触击分段读档：同一暂停时刻、九人位置版本一致，非法play拒绝',()=>{
 for(const initial of [wheelSession(),fakeTake()]){let whole=initial,parts=roundtrip(initial);const done=(s:typeof initial)=>Boolean(s.state.pendingCatch||s.state.pauseReason==='pitchCaught');
  for(let i=0;i<100&&!done(whole);i++)whole=nextSessionEvent(whole).session;
  for(let i=0;i<300&&!done(parts);i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
  assert.ok(done(parts));assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
  const data=JSON.parse(encodeSessionJson(encodeSession(initial)));data.scenario.statePool[0].buntDefense.play='bogus';assert.throws(()=>decodeSessionJson(JSON.stringify(data)),/触击/);
 }
});

function readSession(play:'fakeTake'|'fakeHit',delay:number|undefined){
 const setup=applyDefensePreset(makeSetup({fakeReadDelay:delay,runners:[{originBase:'second',leadOff:3,route:'direct',targetBase:'third'}]}),play);
 return pauseSession(startScenario({...setup,fakeReadDelay:delay},{id:'read-'+play}));
}
function readGo(s:ReturnType<typeof readSession>,time:number){for(let i=0;i<100&&s.state.time<time-1e-9;i++){s=advanceSession(resumeSession(s),time);if(s.status==='running')s=pauseSession(s);if(s.state.pendingCatch)break;}return s;}
test('识别延迟：先误判冲球，识别后从实际位置回守，不跳跃或倒计时穿过暂停',()=>{
 let s=readSession('fakeTake',1);s=readGo(s,.25);const f=s.state.fielders.find(f=>f.id==='3B')!;assert.equal(f.reason,'read:charge');assert.ok(distance(fielderPositionAt(f,.25),f.startPosition)>0);
 const frozen=advanceToNextEvent(s.state);assert.equal(frozen.reason,'paused');assert.deepEqual(frozen.state,s.state);
 s=readGo(s,.75);assert.equal(s.state.fielders.find(f=>f.id==='3B')!.reason,'read:charge');
 const atOne=fielderPositionAt(s.state.fielders.find(f=>f.id==='3B')!,1);const version=s.state.fielders.find(f=>f.id==='3B')!.movementRevision;
 s=readGo(s,1.01);const changed=s.state.fielders.find(f=>f.id==='3B')!;assert.equal(changed.reason,'backup:third');assert.ok(distance(changed.startPosition,atOne)<1e-7);assert.equal(changed.startTime,1);assert.ok(changed.movementRevision>version);assert.equal(s.state.fielders.find(f=>f.id==='SS')!.reason,'cover:third');
});
test('识别延迟跨捕手暂停：0.5接球、1秒识别，接球不提前清除误判',()=>{
 let s=readSession('fakeTake',1);s=nextSessionEvent(s).session;assert.equal(s.state.pauseReason,'pitchCaught');assert.equal(s.state.time,.5);assert.equal(s.state.fielders.find(f=>f.id==='1B')!.reason,'read:charge');
 assert.deepEqual(roundtrip(s).state.buntDefense,s.state.buntDefense);s=readGo(roundtrip(s),1.01);assert.equal(s.state.fielders.find(f=>f.id==='1B')!.reason,'cover:first');
});
test('延迟0和旧档立即识别，非法/非网格/非有限延迟拒绝',()=>{
 for(const delay of [0,undefined]){const s=readSession('fakeTake',delay);assert.equal(planFielders(s.state).fielders.find(f=>f.id==='SS')!.reason,'cover:third');}
 for(const delay of [-1,2.25,.1,NaN])assert.throws(()=>readSession('fakeHit',delay),/识别延迟/);
 const s=readSession('fakeHit',1),data=JSON.parse(encodeSessionJson(encodeSession(s)));data.scenario.statePool[0].buntDefense.readDelay=.1;assert.throws(()=>decodeSessionJson(JSON.stringify(data)),/识别延迟/);
});
test('误判中手动接管优先，提前安排传球锁定优先于未完成识别',()=>{
 let s=readGo(readSession('fakeTake',1),.25);s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'3B',target:{x:-15,y:30}});const manual=s.state.fielders.find(f=>f.id==='3B')!;s=readGo(s,1.01);assert.deepEqual(s.state.fielders.find(f=>f.id==='3B'),manual);
 let early=nextSessionEvent(readSession('fakeTake',2)).session;early=applyScenarioCommand(early,{kind:'throw',receiverId:'SS',receivePoint:baseCoordinates(early.state.field).third});const planned=early.state.fielders.find(f=>f.id==='SS')!.target;early=finishTeamThrow(early);assert.deepEqual(early.state.fielders.find(f=>f.id==='SS')!.target,planned);assert.equal(early.state.ballOwner,'SS');
});
test('两类假触击识别：长推进/0.1秒/识别前读档一致，识别后接球/回传可完成',()=>{
 for(const play of ['fakeTake','fakeHit'] as const){const initial=readSession(play,1);let whole=readGo(initial,1.25),parts=initial;
  for(let i=1;i<=12;i++){parts=readGo(parts,i*.1);if(i===4)parts=roundtrip(parts);}parts=readGo(parts,1.25);assert.equal(parts.state.time,whole.state.time);
  for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
  assert.ok(!whole.state.fielders.some(f=>f.reason==='read:charge'));
  if(play==='fakeHit'){for(let i=0;i<100&&!whole.state.pendingCatch;i++)whole=nextSessionEvent(whole).session;assert.ok(whole.state.pendingCatch);whole=applyScenarioCommand(whole,{kind:'catch',opportunityId:whole.state.pendingCatch.id,fielderId:whole.state.pendingCatch.candidates[0],result:'catch'});assert.ok(whole.state.ballOwner);}
  else whole=finishTeamThrow(applyScenarioCommand(whole,{kind:'throw',receiverId:'SS',receivePoint:baseCoordinates(whole.state.field).third}));
  assert.equal(roundtrip(whole).state.buntDefense!.readDelay,1);
 }
});


function threatSession(target:'second'|'third'|'home',angle=0,outs=0){
 const config=createSimConfig({movement:{...DEFAULT_SIM_CONFIG.movement,runnerSpeed:3}});
 const runners:ReturnType<typeof makeSetup>['runners']=target==='second'?[]:target==='third'?
 [{originBase:'first',leadOff:0,route:'twoBag',targetBase:'third'}]:[{originBase:'second',leadOff:0,route:'twoBag',targetBase:'home'}];
 return pauseSession(startScenario(makeSetup({config,runners,outs,hit:{...makeSetup().hit,speed:30,launchAngle:35*Math.PI/180,horizontalAngle:angle*Math.PI/180,dragK:0}}),{id:'threat-'+target}));
}
test('外野三种回传预案：左右中三方向×三出局数，主接保护和四垒覆盖各有职责',()=>{
 for(const base of ['second','third','home'] as const)for(const angle of [-25,0,25])for(const outs of [0,1,2]){
  const initial=threatSession(base,angle,outs),s=planFielders(initial.state),bases=baseCoordinates(s.field);
  assert.equal(outfieldReturnBase(s),base);assert.equal(s.fielders.filter(f=>f.assignment==='primary').length,1);
  assert.equal(s.fielders.filter(f=>f.reason==='protect:fly').length,1);
  for(const bag of ['first','second','third','home'] as const)assert.equal(s.fielders.filter(f=>f.reason==='cover:'+bag).length,1);
  const relay=s.fielders.find(f=>f.reason==='relay:'+base)!;assert.ok(relay);
  assert.equal(relay.id,base==='third'||angle<0?'SS':'2B');
  const handling=predictedHandlingPoint(s)!.point,point=bases[base];
  assert.ok(Math.abs((relay.target.x-point.x)*(handling.y-point.y)-(relay.target.y-point.y)*(handling.x-point.x))<1e-6);
  const pitcher=s.fielders.find(f=>f.id==='P')!;assert.equal(pitcher.reason,'backup:'+base);assert.ok(Math.abs(distance(pitcher.target,point)-10)<1e-6);
  assert.ok((pitcher.target.x-point.x)*(handling.x-point.x)+(pitcher.target.y-point.y)*(handling.y-point.y)<0);
  for(const f of s.fielders)assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(initial.state.fielders.find(x=>x.id===f.id)!,0));
 }
});
test('外野威胁转换：停跑/返回/已到垒不虚构进垒，最高本垒威胁优先',()=>{
 const s=threatSession('home').state,r=s.runners.find(r=>r.id==='runner1')!;
 for(const changed of [{...r,command:'hold' as const},{...r,returning:true},{...r,startProgress:r.limitProgress}])assert.equal(outfieldReturnBase({...s,runners:[changed]}),'second');
 assert.equal(outfieldReturnBase({...s,runners:[...threatSession('third').state.runners,...s.runners]}),'home');
});
test('外野手动优先：接应不可用不重用守垒者；手动守二垒后空闲中线手接替接应',()=>{
 let s=threatSession('third');s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'SS',target:{x:-10,y:30}});const manual=s.state.fielders.find(f=>f.id==='SS')!;
 let planned=planFielders(s.state);assert.deepEqual(planned.fielders.find(f=>f.id==='SS'),manual);assert.equal(planned.fielders.find(f=>f.id==='2B')!.reason,'cover:second');assert.ok(!planned.fielders.some(f=>f.reason==='relay:third'));
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'SS',target:baseCoordinates(s.state.field).second});planned=planFielders(s.state);assert.equal(planned.fielders.find(f=>f.id==='2B')!.reason,'relay:third');
});
test('外野接球→提前接应→三垒/本垒：传球锁定、接稳暂停、读档保留职责',()=>{
 for(const base of ['third','home'] as const){let s=threatSession(base);for(let i=0;i<150&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;assert.ok(s.state.pendingCatch);
  s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:s.state.pendingCatch.candidates[0],result:'catch'});
  const relay=s.state.fielders.find(f=>f.reason==='relay:'+base)!;assert.ok(relay);assert.deepEqual(roundtrip(s).state.fielders,s.state.fielders);
  s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:relay.id,receivePoint:relay.target}));assert.equal(s.state.ballOwner,relay.id);
  const receiver=base==='home'?'C':'3B';s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:receiver,receivePoint:baseCoordinates(s.state.field)[base]}));assert.equal(s.state.ballOwner,receiver);assert.equal(s.state.fielders.find(f=>f.id==='P')!.reason,'throw:backup');
 }
});
test('外野威胁分工连续/0.1秒/读档一致：暂停冻结，位置和移动版本一致',()=>{
 for(const base of ['third','home'] as const){const initial=threatSession(base);let whole=readGo(initial,1.25),parts=initial;
  for(let i=1;i<=12;i++){parts=readGo(parts,i*.1);if(i===5)parts=roundtrip(parts);}parts=readGo(parts,1.25);
  assert.equal(parts.state.time,whole.state.time);assert.deepEqual(advanceToNextEvent(parts.state).state,parts.state);
  for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.reason,f.reason);assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
 }
});


function deepSession(target:'second'|'third'|'home'='home',angle=0){
 const setup=threatSession(target,angle).setup!;
 return pauseSession(startScenario({...setup,hit:{...setup.hit,speed:32}}, {id:'deep-'+target+'-'+String(angle).replace('.','_')}));
}
function deepCatch(target:'second'|'third'|'home'='home',angle=0){
 let s=deepSession(target,angle);for(let i=0;i<150&&!s.state.pendingCatch;i++)s=nextSessionEvent(s).session;
 assert.ok(s.state.pendingCatch);return applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:s.state.pendingCatch.candidates[0],result:'catch'});
}
test('长打双层：左中右×二三本垒，前后8m共线，远侧OF接替二垒且主接保护不被抢走',()=>{
 for(const base of ['second','third','home'] as const)for(const angle of [-20,0,20]){
  const initial=deepSession(base,angle),s=planFielders(initial.state),bag=baseCoordinates(s.field)[base];
  const lead=s.fielders.find(f=>f.reason==='relay:lead:'+base)!,trail=s.fielders.find(f=>f.reason==='relay:trail:'+base)!;
  assert.ok(lead&&trail);assert.equal(lead.id,angle<0?'SS':'2B');assert.equal(trail.id,angle<0?'2B':'SS');
  assert.ok(Math.abs(distance(lead.target,trail.target)-8)<1e-6);assert.ok(distance(trail.target,bag)<distance(lead.target,bag));
  assert.ok(Math.abs((lead.target.x-bag.x)*(trail.target.y-bag.y)-(lead.target.y-bag.y)*(trail.target.x-bag.x))<1e-6);
  assert.equal(s.fielders.filter(f=>f.assignment==='primary').length,1);assert.equal(s.fielders.filter(f=>f.reason==='protect:fly').length,1);
  const second=s.fielders.filter(f=>f.reason==='cover:second');assert.equal(second.length,1);assert.ok(['LF','CF','RF'].includes(second[0].id));
  for(const b of ['first','third','home'])assert.equal(s.fielders.filter(f=>f.reason==='cover:'+b).length,1);
  assert.equal(s.fielders.find(f=>f.id==='P')!.reason,'backup:'+base);
  for(const f of s.fielders)assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(initial.state.fielders.find(x=>x.id===f.id)!,0));
 }
});
test('双层边界与降级：浅球/越墙/短回传不触发，manual中线或二垒承诺保留',()=>{
 const initial=deepSession(),s=initial.state;
 for(const p of [{x:0,y:87.9},{x:0,y:111}])assert.equal(doubleRelayTasks(s,p,'CF','LF').size,0);
 const wall=doubleRelayTasks(s,{x:0,y:110},'CF',null);assert.equal(wall.get('2B')!.reason,'relay:lead:home');assert.equal([...wall.values()].filter(t=>t.reason==='protect:wall').length,1);assert.ok([...wall.values()].filter(t=>t.reason==='protect:wall').every(t=>Math.hypot(t.target.x,t.target.y)<110));
 const small={...s,field:{...s.field,outfieldRadius:55}};assert.equal(doubleRelayTasks({...small,runners:[]},{x:0,y:45},'CF','LF').size,0);
 for(const id of ['SS','RF']){const manual=applyScenarioCommand(initial,{kind:'fielderTarget',fielderId:id,target:baseCoordinates(s.field).second});const plan=planFielders(manual.state);assert.ok(!plan.fielders.some(f=>f.reason?.startsWith('relay:lead:')));assert.deepEqual(plan.fielders.find(f=>f.id===id),manual.state.fielders.find(f=>f.id===id));}
 assert.ok(!planFielders(threatSession('home').state).fielders.some(f=>f.reason?.startsWith('relay:lead:')));
});
test('双层真实三段：外野→前层→后层→本垒，等待移动、每段暂停且后层不被通用补位覆盖',()=>{
 let s=deepCatch();const lead=doubleRelayOption(s.state)!;assert.ok(lead,JSON.stringify({time:s.state.time,owner:s.state.ballOwner,roles:s.state.fielders.map(f=>[f.id,f.reason,f.target])}));assert.equal(lead.reason,'relay:lead:home');const trail=s.state.fielders.find(f=>f.reason==='relay:trail:home')!,target=trail.target;
 s=applyScenarioCommand(s,{kind:'throw',receiverId:lead.id,receivePoint:lead.target});assert.deepEqual(s.state.fielders.find(f=>f.id===trail.id)!.target,target);assert.equal(doubleRelayOption(s.state),undefined);
 s=finishTeamThrow(s);assert.equal(s.state.ballOwner,lead.id);assert.equal(doubleRelayOption(s.state)!.id,trail.id);assert.deepEqual(roundtrip(s).state.fielders,s.state.fielders);
 s=finishTeamThrow(applyScenarioCommand(roundtrip(s),{kind:'throw',receiverId:trail.id,receivePoint:target}));assert.equal(s.state.ballOwner,trail.id);assert.equal(doubleRelayOption(s.state),undefined);
 s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'C',receivePoint:baseCoordinates(s.state.field).home}));assert.equal(s.state.ballOwner,'C');assert.equal(s.state.fielders.find(f=>f.id==='P')!.reason,'throw:backup');assert.equal(doubleRelayOption(s.state),undefined);
});
test('双层可跳过后层或改点：明确传向目标垒/自定义点后释放旧双层任务，manual不被覆盖',()=>{
 let s=deepCatch('third',-20),lead=doubleRelayOption(s.state)!;s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:lead.id,receivePoint:lead.target}));
 const direct=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:'3B',receivePoint:baseCoordinates(s.state.field).third}));assert.equal(direct.state.ballOwner,'3B');assert.ok(!direct.state.fielders.some(f=>f.reason?.startsWith('relay:')));
 let changed=deepCatch();lead=doubleRelayOption(changed.state)!;changed=applyScenarioCommand(changed,{kind:'throw',receiverId:lead.id,receivePoint:{x:15,y:30}});assert.ok(!changed.state.fielders.some(f=>f.reason?.startsWith('relay:trail:')));
});
test('双层分段/读档一致：追球到接球与前层传球共享时钟，暂停状态完整不变',()=>{
 const initial=deepSession();let whole=readGo(initial,1.25),parts=initial;
 for(let i=1;i<=12;i++){parts=readGo(parts,i*.1);if(i===5)parts=roundtrip(parts);}parts=readGo(parts,1.25);
 for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.reason,f.reason);assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
 let start=deepCatch();const lead=doubleRelayOption(start.state)!;start=applyScenarioCommand(start,{kind:'throw',receiverId:lead.id,receivePoint:lead.target});whole=finishTeamThrow(start);parts=roundtrip(start);
 for(let i=0;i<500&&parts.state.throw;i++){parts=advanceSession(resumeSession(parts),parts.state.time+.1);if(parts.status==='running')parts=pauseSession(parts);}
 assert.equal(parts.state.ballOwner,whole.state.ballOwner);assert.ok(Math.abs(parts.state.time-whole.state.time)<1e-6);assert.deepEqual(advanceToNextEvent(parts.state).state,parts.state);
 for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
});


test('左右边线长打：三目标×三出局数各有九人任务，右回本垒1B后层、SS守二',()=>{
 for(const angle of [-40,40])for(const base of ['second','third','home'] as const)for(const outs of [0,1,2]){
  const initial=deepSession(base,angle),s=planFielders({...initial.state,buntDefense:{outs,occupied:[]}}),side=angle<0?'left':'right';
  const lead=s.fielders.find(f=>f.reason===`relay:lead:${side}:${base}`)!,trail=s.fielders.find(f=>f.reason===`relay:trail:${side}:${base}`)!;
  assert.ok(lead&&trail);assert.equal(lead.id,angle<0?'SS':'2B');assert.equal(trail.id,angle>0&&base==='home'?'1B':angle<0?'2B':'SS');
  const second=s.fielders.find(f=>f.reason==='cover:second')!,first=s.fielders.find(f=>f.reason==='cover:first')!;
  assert.equal(second.id,base==='home'?(angle>0?'SS':'RF'):'1B');assert.equal(first.id,base==='home'&&angle<0?'1B':angle<0?'RF':'LF');
  assert.equal(s.fielders.filter(f=>f.assignment==='primary').length,1);assert.equal(s.fielders.filter(f=>f.reason?.startsWith('protect:')).length,1);
  for(const b of ['first','second','third','home'])assert.equal(s.fielders.filter(f=>f.reason==='cover:'+b).length,1);
  assert.ok(Math.abs(distance(lead.target,trail.target)-8)<1e-6);assert.equal(s.fielders.find(f=>f.id==='P')!.reason,'backup:'+base);
  for(const f of s.fielders)assert.deepEqual(fielderPositionAt(f,0),fielderPositionAt(initial.state.fielders.find(x=>x.id===f.id)!,0));
 }
});
test('边线范围/界内保护：35度切换专项，45度前后层在界内，界外不生成双层',()=>{
 for(const angle of [-45,-35,35,45]){const s=planFielders(deepSession('home',angle).state),side=angle<0?'left':'right';assert.ok(s.fielders.some(f=>f.reason===`relay:lead:${side}:home`));for(const f of s.fielders.filter(f=>f.reason?.startsWith('relay:')))assert.ok(f.target.y-Math.abs(f.target.x)>.4);}
 for(const angle of [-34.9,34.9])assert.ok(!planFielders(deepSession('home',angle).state).fielders.some(f=>/relay:.*:(left|right):/.test(f.reason??'')));
 const s=deepSession().state;assert.equal(doubleRelayTasks(s,{x:90,y:60},'RF','CF').size,0);
});
test('边线manual降级：后层或接替者被接管不强迫轮转，不更改manual目标',()=>{
 for(const [angle,id] of [[40,'1B'],[40,'LF'],[-40,'2B'],[-40,'RF']] as const){let s=deepSession('home',angle);s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:id,target:{x:5,y:20}});const f=s.state.fielders.find(f=>f.id===id),planned=planFielders(s.state);assert.deepEqual(planned.fielders.find(f=>f.id===id),f);assert.ok(!planned.fielders.some(f=>f.reason?.startsWith('relay:lead:')));}
});
test('左右边线真实回传：前层/后层/目标垒，每段角色保留，投手不被挪去补一垒',()=>{
 for(const angle of [-40,40])for(const base of ['third','home'] as const){let s=deepCatch(base,angle);const lead=doubleRelayOption(s.state)!,trail=s.state.fielders.find(f=>f.reason?.startsWith('relay:trail:'))!;assert.ok(lead&&trail);
  s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:lead.id,receivePoint:lead.target}));assert.equal(doubleRelayOption(s.state)!.id,trail.id);assert.deepEqual(roundtrip(s).state.fielders,s.state.fielders);
  s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:trail.id,receivePoint:trail.target}));const coverFirst=s.state.fielders.find(f=>f.reason==='cover:first')!.id,coverSecond=s.state.fielders.find(f=>f.reason==='cover:second')!.id;
  const receiver=base==='home'?'C':'3B';s=finishTeamThrow(applyScenarioCommand(s,{kind:'throw',receiverId:receiver,receivePoint:baseCoordinates(s.state.field)[base]}));assert.equal(s.state.ballOwner,receiver);assert.equal(s.state.fielders.find(f=>f.id==='P')!.reason,'throw:backup');assert.equal(s.state.fielders.find(f=>f.reason==='cover:first')!.id,coverFirst);assert.equal(s.state.fielders.find(f=>f.reason==='cover:second')!.id,coverSecond);
 }
});
test('边线分段和手动暂停/读档：九人位置版本一致，自定义点退出专项',()=>{
 for(const angle of [-40,40]){const initial=deepSession('home',angle);let whole=readGo(initial,1.25),parts=initial;for(let i=1;i<=12;i++){parts=readGo(parts,i*.1);if(i===5)parts=roundtrip(parts);}parts=readGo(parts,1.25);assert.deepEqual(advanceToNextEvent(parts.state).state,parts.state);
  for(const f of whole.state.fielders){const other=parts.state.fielders.find(x=>x.id===f.id)!;assert.equal(other.reason,f.reason);assert.equal(other.movementRevision,f.movementRevision);assert.ok(distance(fielderPositionAt(f,whole.state.time),fielderPositionAt(other,parts.state.time))<1e-6);}
  let caught=deepCatch('home',angle);const lead=doubleRelayOption(caught.state)!;caught=applyScenarioCommand(caught,{kind:'throw',receiverId:lead.id,receivePoint:{x:10,y:30}});assert.ok(!caught.state.fielders.some(f=>f.reason?.startsWith('relay:')));
 }
});


test('截图回归：二垒附近高飞与触击，LF/RF不被虚构传球线拉向本垒界外',()=>{
 for(const session of [secondFly(),buntSession()]){const state=planFielders(session.state);for(const id of ['LF','RF']){const f=state.fielders.find(f=>f.id===id)!;if(f.assignment==='primary'||f.reason?.startsWith('protect:'))continue;assert.ok(f.target.y>baseCoordinates(state.field).second.y);assert.ok(Math.abs(f.target.x)<f.target.y);assert.ok(Math.hypot(f.target.x,f.target.y)>state.field.infieldRadius);}}
});
test('截图回归：传一垒只保护实际接收点，LF不向三垒界外冲、RF不重复捕手防漏传',()=>{
 let s=outfieldPossession();const before=s.state;
 s=applyScenarioCommand(s,{kind:'throw',receiverId:'1B',receivePoint:baseCoordinates(s.state.field).first});
 assert.equal(s.state.fielders.find(f=>f.id==='C')!.reason,'throw:backup');
 for(const id of ['LF','RF']){const f=s.state.fielders.find(f=>f.id===id)!;assert.equal(f.reason,'post:depth');assert.deepEqual(f.target,fielderPositionAt(before.fielders.find(f=>f.id===id)!,before.time));}
 s=finishTeamThrow(s);for(const id of ['LF','RF'])assert.ok(fielderPositionAt(s.state.fielders.find(f=>f.id===id)!,s.state.time).y>baseCoordinates(s.state.field).first.y);
});
test('非接球侧外野支援：本垒威胁也不把空闲外野手拉到本垒后方，手动位置保留',()=>{
 let s=threatSession('home');const planned=planFielders(s.state);for(const f of planned.fielders.filter(f=>f.reason==='support:outfield'))assert.ok(f.target.y>baseCoordinates(planned.field).second.y);
 s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:'LF',target:{x:-30,y:70}});assert.deepEqual(planFielders(s.state).fielders.find(f=>f.id==='LF'),s.state.fielders.find(f=>f.id==='LF'));
});


test('外野35m减速：阈值前匀速，65m解析4.98秒，内野接力不继承外野限制',()=>{
 const config=trainingThrowConfig(DEFAULT_SIM_CONFIG.throw);assert.equal(config.outfieldDecayStart,35);
 const state=createAdvanceState({throwConfig:config,ball:createGroundBall({id:'ball',commandId:'ball#0',startTime:0,roll:buildGroundRoll({start:{x:0,y:0},direction:{x:0,y:1},initialSpeed:0,decels:[1]})}),ballOwner:'LF',fielders:[createFielderBody({id:'LF',position:'LF',startPosition:{x:0,y:0},target:{x:0,y:0},speed:5,startTime:0}),createFielderBody({id:'2B',position:'2B',startPosition:{x:0,y:65},target:{x:0,y:65},speed:5,startTime:0})]});
 const plan=issueThrowCommand(state,{receiverId:'2B',receivePoint:{x:0,y:65}}).throw!.plan;
 assert.ok(Math.abs(plan.flightDuration-4.98)<1e-9);assert.ok(Math.abs(throwDistanceAt(plan,plan.releaseTime+2.1)-35)<1e-8);assert.ok(Math.abs(throwSpeedAt(plan,plan.releaseTime+2.1)-60/3.6)<1e-8);assert.ok(throwSpeedAt(plan,plan.releaseTime+3)<60/3.6);
 const inner={...state,fielders:state.fielders.map(f=>f.id==='LF'?{...f,position:'SS' as const}:f)};assert.equal(issueThrowCommand(inner,{receiverId:'2B',receivePoint:{x:0,y:65}}).throw!.plan.decayRate,undefined);
 for(const value of [-1,101,NaN])assert.throws(()=>createSimConfig({throw:{outfieldDecayStart:value}}));
 const saved=startScenario(makeSetup({config:createSimConfig({throw:config})}),{id:'decay-save'});assert.equal(roundtrip(saved).state.throwConfig.outfieldDecayStart,35);
});
test('前位垒包：不随持球者站位翻转，返回时仍按进垒顺序；打者和三垒跑者也适用',()=>{
 for(const base of ['first','second'] as const){let s=pick('hold',base);s=nextSessionEvent(s).session;const expected=base==='first'?'second':'third';assert.equal(frontBaseForRunner(s.state,'runner1'),expected);const holder=s.state.ballOwner!;const moved={...s.state,fielders:s.state.fielders.map(f=>f.id===holder?{...f,startPosition:baseCoordinates(s.state.field)[expected],target:baseCoordinates(s.state.field)[expected]}:f)};assert.equal(frontThrowTarget(moved,'runner1').base,expected);}
 const batter=makeSetup();assert.equal(frontBaseForRunner(startScenario(batter,{id:'front-batter'}).state,'batter'),'first');
 const third=startScenario(makeSetup({runners:[{originBase:'third',leadOff:2,route:'direct',targetBase:'home'}]}),{id:'front-third'});assert.equal(frontBaseForRunner(third.state,'runner1'),'home');
});
function automaticSession(){return pauseSession(startScenario(makeSetup({autoRunning:true,automaticOuts:true,hit:{...makeSetup().hit,speed:15,launchAngle:0}}),{id:'auto-runners'}));}
function automaticAtFirst(owner='LF'){
 const s=automaticSession().state,b=baseCoordinates(s.field);
 return {...s,paused:false,ballOwner:owner,ball:{...s.ball!,flight:null},rules:{...s.rules!,completedForces:['batter']},autoRun:{manualIds:[],reasons:{},lastBases:{batter:'first' as const}},runners:[createRunnerBody({id:'batter',path:linePath(b.first,b.second),startTime:0,speed:6,command:'hold'})],fielders:s.fielders.map(f=>f.id==='LF'?{...f,startPosition:{x:-60,y:90},target:{x:-60,y:90}}:f.id==='2B'?{...f,startPosition:b.second,target:b.second}:f)};
}
test('自动跑垒决策：远处持球可多进一垒，球已守二则留垒，前位垒有人不盲冲',()=>{
 let s=automaticAtFirst();s={...s,throwConfig:trainingThrowConfig(s.throwConfig)};const run=planAutomaticRunners(s);assert.equal(run.runners[0].command,'run');assert.match(run.autoRun!.reasons.batter,/自动进垒/);assert.deepEqual(runnerPositionAt(run.runners[0],0),runnerPositionAt(s.runners[0],0));
 const hold=planAutomaticRunners(automaticAtFirst('2B'));assert.equal(hold.runners[0].command,'hold');assert.match(hold.autoRun!.reasons.batter,/留垒/);
 const b=baseCoordinates(s.field),occupied={...s,runners:[...s.runners,createRunnerBody({id:'runner1',path:linePath(b.second,b.third),startTime:0,speed:6,command:'hold'})],autoRun:{...s.autoRun,manualIds:['runner1']}};assert.match(planAutomaticRunners(occupied).autoRun!.reasons.batter,/有人/);
});

test('自动到一垒不打断时钟，下一网格评估二垒；手动到垒仍暂停',()=>{
 const initial=automaticAtFirst(),bases=baseCoordinates(initial.field);
 const path=linePath(bases.home,bases.first);
 const batter=createRunnerBody({id:'batter',path,startProgress:path.length-.6,speed:6});
 const state={...initial,runners:[batter],throwConfig:trainingThrowConfig(initial.throwConfig)};
 const whole=advanceTo(state,.51);
 assert.equal(whole.pause,null);
 assert.ok(whole.registered.some(e=>e.kind==='runnerArrived'&&e.entityId==='batter'));
 assert.ok(distance(runnerPositionAt(whole.state.runners[0],.51),bases.first)>0.01);
 assert.match(whole.state.autoRun!.reasons.batter,/自动进垒|继续|连续/);
 let parts=state;for(const t of [.1,.2,.3,.4,.51])parts=advanceTo(parts,t).state;
 // Paths contain newly constructed sampling functions; compare data and sampled geometry.
 assert.deepEqual(JSON.parse(JSON.stringify(parts)),JSON.parse(JSON.stringify(whole.state)));
 for(const t of [.25,.4,.51,1,2])assert.deepEqual(runnerPositionAt(parts.runners[0],t),runnerPositionAt(whole.state.runners[0],t));
 const manual=advanceTo({...state,autoRun:{...state.autoRun,manualIds:['batter']}},.51);
 assert.equal(manual.pause?.reason,'runnerArrived');
});
test('自动跑垒手动接管/恢复：暂停不评估，用户停下不会被网格覆盖，恢复自动可继续',()=>{
 let s=automaticSession();s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});assert.ok(s.state.autoRun!.manualIds.includes('batter'));const manual=s.state.runners[0];s=readGo(s,.75);assert.deepEqual(s.state.runners[0],manual);assert.deepEqual(planAutomaticRunners(s.state),s.state);
 s=applyScenarioCommand(s,{kind:'runnerAuto',runnerId:'batter'});s=readGo(s,1.01);assert.equal(s.state.runners[0].command,'run');assert.equal(s.state.autoRun!.manualIds.length,0);assert.match(s.state.autoRun!.reasons.batter,/强迫/);assert.equal(roundtrip(s).state.autoRun!.manualIds.length,0);
});
test('自动跑垒接杀/两出局：接杀先返垒，既有两出局前进策略不被观察覆盖',()=>{
 let caught=fly();const auto={...caught.state,paused:false,autoRun:{manualIds:[],reasons:{},lastBases:{runner1:'first' as const}}};const planned=planAutomaticRunners(auto);assert.equal(planned.runners[0].returning,true);assert.match(planned.autoRun!.reasons.runner1,/返垒/);
 const setup=makeSetup({autoRunning:true,automaticOuts:true,outs:2,runners:[{originBase:'first',leadOff:2,route:'direct',targetBase:'second',flyPlan:'observe'}]});const s=startScenario(setup,{id:'auto-two-outs'});assert.equal(s.state.runners.find(r=>r.id==='runner1')!.limitProgress,s.state.runners.find(r=>r.id==='runner1')!.path.length);
});
test('自动跑垒连续/分段/读档一致与坏档拒绝：不引入暂停时间运动',()=>{
 const initial=automaticSession();let whole=readGo(initial,.75),parts=initial;for(let i=1;i<=7;i++){parts=readGo(parts,i*.1);if(i===3)parts=roundtrip(parts);}parts=readGo(parts,.75);assert.equal(parts.state.time,whole.state.time);assert.deepEqual(parts.state.autoRun,whole.state.autoRun);for(const r of whole.state.runners)assert.ok(distance(runnerPositionAt(r,whole.state.time),runnerPositionAt(parts.state.runners.find(x=>x.id===r.id)!,parts.state.time))<1e-7);
 const data=JSON.parse(encodeSessionJson(encodeSession(initial)));data.scenario.statePool[0].autoRun.manualIds=['batter','batter'];assert.throws(()=>decodeSessionJson(JSON.stringify(data)),/自动跑垒/);assert.throws(()=>makeSetup({autoRunning:true,automaticOuts:false})&&prepareScenario(makeSetup({autoRunning:true,automaticOuts:false}),{id:'bad-auto'}),/自动跑垒/);
});

test('自动跑垒真实推进：滚地/外野高飞与接住/漏接，连续事件及读档保持有效',()=>{
 for(const angle of [0,35])for(const result of ['catch','drop'] as const){
  let s=pauseSession(startScenario(makeSetup({autoRunning:true,automaticOuts:true,hit:{...makeSetup().hit,speed:28,launchAngle:angle*Math.PI/180},runners:[{originBase:'first',leadOff:2,route:'twoBag',targetBase:'third',flyPlan:'observe'}]}),{id:'auto-flow-'+angle+'-'+result}));
  for(let i=0;i<24&&s.status!=='ended';i++){
   if(s.state.pendingCatch)s=applyScenarioCommand(s,{kind:'catch',opportunityId:s.state.pendingCatch.id,fielderId:s.state.pendingCatch.candidates[0],result});
   else s=nextSessionEvent(s).session;
   assert.ok(Number.isFinite(s.state.time));
   if(i%4===0)s=roundtrip(s);
   if(s.state.pauseReason==='noAction')break;
  }
  assert.ok(s.state.time>0);assert.deepEqual(roundtrip(s).state.autoRun,s.state.autoRun);
 }
});

test('上线R1：外野离手前冻结，离手后最多6米；接力不累加，manual与专项接替保留',()=>{
 for(const angle of [-20,0,20]){
  let s=deepCatch('home',angle);const owner=s.state.ballOwner!,before=s.state.fielders.find(f=>f.id===owner)!;
  const point=fielderPositionAt(before,s.state.time),lead=doubleRelayOption(s.state)!;
  s=applyScenarioCommand(s,{kind:'throw',receiverId:lead.id,receivePoint:lead.target});
  const f=s.state.fielders.find(f=>f.id===owner)!,plan=s.state.throw!.plan;
  assert.equal(f.reason,'post:follow');assert.deepEqual(fielderPositionAt(f,plan.releaseTime),point);assert.ok(distance(f.target,point)<=6.000001);assert.ok(distance(fielderPositionAt(f,plan.releaseTime+.5),point)>0);assert.ok(Math.hypot(f.target.x,f.target.y)>=s.state.field.infieldRadius+5);
  s=finishTeamThrow(s);const prior=s.state.fielders.find(f=>f.id===owner)!;const trail=doubleRelayOption(s.state)!;
  s=applyScenarioCommand(s,{kind:'throw',receiverId:trail.id,receivePoint:trail.target});assert.deepEqual(s.state.fielders.find(f=>f.id===owner),prior);
  assert.deepEqual(roundtrip(s).state.fielders,s.state.fielders);
 }
 let s=deepCatch();const owner=s.state.ballOwner!,target={x:20,y:90};s=applyScenarioCommand(s,{kind:'fielderTarget',fielderId:owner,target});const lead=doubleRelayOption(s.state)!;
 s=applyScenarioCommand(s,{kind:'throw',receiverId:lead.id,receivePoint:lead.target});assert.notEqual(s.state.fielders.find(f=>f.id===owner)!.reason,'post:follow');
});

test('上线R2：快后位跑者预留一网格间隔，前位离开后继续，手动计划不覆盖',()=>{
 const initial=automaticAtFirst(),b=baseCoordinates(initial.field),path=linePath(b.first,b.second);
 const follower=createRunnerBody({id:'batter',path,startTime:0,speed:10,startProgress:10}),leader=createRunnerBody({id:'runner1',path,startTime:0,speed:3,startProgress:13,command:'hold'});
 const state={...initial,rules:{...initial.rules!,origins:{batter:'home' as const,runner1:'first' as const}},runners:[follower,leader],autoRun:{...initial.autoRun,manualIds:['runner1']}};
 const held=planAutomaticRunners(state);assert.equal(held.runners[0].command,'hold');assert.match(held.autoRun!.reasons.batter,/间隔/);assert.deepEqual(held.runners[1],leader);assert.deepEqual(runnerPositionAt(held.runners[0],0),runnerPositionAt(follower,0));
 const clear={...held,runners:[held.runners[0],{...leader,startProgress:25}]};assert.equal(planAutomaticRunners(clear).runners[0].command,'run');
});
test('上线R2：短传不奖励接力，超远直传衰减后合理接力可节省总耗时',()=>{
 const time=(distance:number,speed:number,k=0,d0=35)=>planThrow({throwerPosition:{x:0,y:0},receiverPosition:{x:0,y:distance},receivePoint:{x:0,y:distance},startTime:0,throwerSpeed:5,receiverSpeed:5,throwSpeed:speed/3.6,hasReceived:true,timing:{turnTime:.3,releaseTime:.3,receiveTime:.2},decayStart:d0,decayRate:k}).arriveTime;
 assert.ok(time(30,60,.04)<time(15,60,.04)+time(15,75));
 assert.ok(time(100,60,.04)>time(45,60,.04)+time(55,75));
});

test('上线R3：20轮重演/回退/切分支/读档后仍可继续，旧分支不丢失',()=>{
 let s=automaticSession();
 for(let i=0;i<20;i++){
  s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});s=readGo(s,.3);
  const old=s.currentBranch,original=s.branches[old],snap=original.snapshotIds[0];
  s=revertToSnapshot(s,snap,'对照'+i);s=applyScenarioCommand(s,{kind:'hold',runnerId:'batter'});
  s=switchBranch(s,old);assert.deepEqual(s.branches[old],original);s=roundtrip(s);
  s=replaySession(s).session;s=startReplayBranch(s,s.setup!).session;s=pauseSession(s);s=roundtrip(s);
 }
 assert.ok(Object.keys(s.branches).length>=60);assert.ok(encodeSessionJson(encodeSession(s)).length<10*1024*1024);
});
test('上线R3：三个连续打席保留历史、三出局停止，下一半局可独立新建',()=>{
 let s=automaticSession();
 for(let out=1;out<=3;out++){
  s=recordRunnerOut(s,'batter','force');assert.equal(s.situation.outs,out);s=roundtrip(s);
  if(out<3){s=startNextBatter(s,[]).session;assert.equal(s.status,'setup');s=pauseSession(startReplayBranch(s,s.setup!).session);}
 }
 assert.equal(s.status,'ended');assert.throws(()=>startNextBatter(s,[]));
 const next=startScenario(makeSetup({...s.setup!,outs:0,strikes:0,runners:[]}),{id:'next-half'});assert.equal(next.situation.outs,0);assert.equal(s.situation.outs,3);
});

test('上线R4：六个案例可准备/开始/推进/存档，问题包可导入且含完整操作记录',()=>{
 assert.equal(TRAINING_CASES.length,6);
 for(const c of TRAINING_CASES){let s=pauseSession(startScenario(caseSetup(c.id),{id:'case-'+c.id}));s=nextSessionEvent(s).session;const before=encodeSessionJson(encodeSession(s));const packet=problemBundle(s,{version:'test',date:'2026-12-02',browser:'test',viewport:'1440x900',description:'操作→预期→实际'});const decoded=decodeSessionJson(packet);assert.deepEqual(JSON.parse(encodeSessionJson(encodeSession(decoded))),JSON.parse(before));assert.equal(JSON.parse(packet).diagnostics.description,'操作→预期→实际');assert.deepEqual(decoded.actions,s.actions);}
 assert.throws(()=>caseSetup('unknown'));
});

test('上线R2：外野持球未出手时跟随跑垒目标更新接应，传球一旦开始保持固定',()=>{
 let session=deepCatch('third',-20);const raw=session.state,state={...raw,autoRun:{manualIds:['runner1'],reasons:{},lastBases:{runner1:'second' as const}},runners:[]};
 const before=state.fielders.map(f=>fielderPositionAt(f,state.time)),updated=planFielders(state);
 assert.ok(updated.fielders.some(f=>f.reason?.startsWith('relay:')&&f.reason.endsWith(':second')));
 updated.fielders.forEach((f,i)=>assert.deepEqual(fielderPositionAt(f,state.time),before[i]));
 const lead=updated.fielders.find(f=>f.reason?.startsWith('relay:lead:'))!;
 const thrown=issueThrowCommand({...updated,paused:true},{receiverId:lead.id,receivePoint:lead.target});assert.deepEqual(planFielders(thrown),thrown);
});

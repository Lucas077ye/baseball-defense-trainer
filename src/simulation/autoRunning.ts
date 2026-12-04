import {runnerAheadBlocks} from './runnerSpacing';
import {baseCoordinates,distance,type Vec2} from '../domain/geometry';
import {positionThrowSpeed,throwDecay} from '../domain/config';
import {activeReturn,fielderPositionAt,runnerPositionAt,runnerProgressAt,runnerEndTime,runnerTimeAtProgress,type AdvanceState,type RunnerBody} from './advance';
import {basesOnPath,type RunnerBaseName} from './pathBases';
import {forceTarget,settleRules} from './rules';
import {holdAtPause,retargetToBase,stopAtNextBase} from './runnerControl';
import {returnToBaseAtPause} from './returnCommand';
import {ballTouchdownTime} from './ball';
import {predictedHandlingPoint} from './tactics';
import {planThrow} from './throw';
import {adoptPath,commit,nextCommandId,recordTraveledSegment,rollbackAt} from './advance';
import {linePath} from './path';
import {applyRundownTurn,consumeRundownTravel,ensureRundownState} from './rundown';
import {rundownConfigOf} from '../domain/config';
const order:RunnerBaseName[]=['home','first','second','third'];
const visits=new WeakMap<object,ReturnType<typeof basesOnPath>>();
const SAFETY=.75; // Training margin, not a calibrated probability.
function hits(r:RunnerBody,s:AdvanceState){let found=visits.get(r.path);if(!found){found=basesOnPath(r.path,s.field);visits.set(r.path,found);}return found;}
/** Estimate earliest useful return, including the currently scheduled throw and receive/move time. */
function defenseEta(s:AdvanceState,base:RunnerBaseName):number {
 const bag=baseCoordinates(s.field)[base];let handler=s.fielders.find(f=>f.id===s.ballOwner),point:Vec2|undefined,time=s.time;
 if(s.throw){handler=s.fielders.find(f=>f.id===s.throw!.receiverId);point=s.throw.plan.receivePoint;time=s.throw.plan.arriveTime;if(distance(point,bag)<.5)return time;}
 else if(handler){point=fielderPositionAt(handler,s.time);if(distance(point,bag)<.5)return time;}
 else{const h=predictedHandlingPoint(s);if(!h)return Infinity;point=h.point;const eligible=s.fielders.filter(f=>!s.excludedCatch.includes(f.id));handler=eligible.sort((a,b)=>Math.max(distance(fielderPositionAt(a,s.time),h.point)/a.speed,h.ballTime-s.time)-Math.max(distance(fielderPositionAt(b,s.time),h.point)/b.speed,h.ballTime-s.time))[0];if(!handler)return Infinity;time=s.time+Math.max(distance(fielderPositionAt(handler,s.time),point)/handler.speed,h.ballTime-s.time,s.recovery?Math.max(0,s.recovery.startedAt+s.recovery.minDelay-s.time):0);}
 if(!handler||!point)return Infinity;
 const receiver=s.fielders.filter(f=>f.id!==handler!.id).sort((a,b)=>distance(fielderPositionAt(a,time),bag)/a.speed-distance(fielderPositionAt(b,time),bag)/b.speed)[0];if(!receiver)return Infinity;
 return planThrow({throwerPosition:point,receiverPosition:fielderPositionAt(receiver,time),receivePoint:bag,startTime:time,throwerSpeed:handler.speed,receiverSpeed:receiver.speed,throwSpeed:positionThrowSpeed(s.throwConfig,handler.position),hasReceived:true,timing:s.throwConfig,...throwDecay(s.throwConfig,handler.position)}).arriveTime;
}
/** Called only on the fixed shared clock grid; pauses and explicit commands never get silently overwritten. */
export function planAutomaticRunners(input:AdvanceState):AdvanceState {
 if(!input.autoRun||!input.rules?.enabled||input.paused||input.pendingCatch||input.pitch)return input;
 let s=settleRules(input);const meta={manualIds:[...s.autoRun!.manualIds],reasons:{...s.autoRun!.reasons},lastBases:{...s.autoRun!.lastBases}};
 const bases=baseCoordinates(s.field),occupied=(base:RunnerBaseName,id:string)=>s.runners.some(r=>r.id!==id&&distance(runnerPositionAt(r,s.time),bases[base])<.5);
 const apply=(next:AdvanceState)=>{s={...next,paused:false,pauseReason:input.pauseReason};};
 for(const id of input.runners.map(r=>r.id)){
  if(meta.manualIds.includes(id))continue;
  const r=s.runners.find(r=>r.id===id)!;const reason=(v:string)=>{meta.reasons[id]=v;};
  if(s.rules?.chaseRunnerId===id && (s.receivedThrow||s.rules.rundownRotations||s.rules.rundownStarted)){
   const origin=s.rules.origins[id],back=origin==='second'?'second':'first',front=back==='first'?'second':'third';
   const config=rundownConfigOf(s.rundownConfig);
   s=ensureRundownState(consumeRundownTravel(s,id,s.time),id);
   const runner=s.runners.find(item=>item.id===id)!;
   const p=runnerPositionAt(runner,s.time),owner=s.fielders.find(f=>f.id===(s.throw?.receiverId??s.ballOwner));
   const reactAt=s.throw?s.throw.plan.releaseTime+.2:(s.ball?.throwPlan?.arriveTime??0)+.2;
   if(!owner||s.time<reactAt||runner.command==='hold'||(s.throw&&runnerEndTime(runner)+.3<s.throw.plan.arriveTime)){reason('夹杀：观察交球，维持当前方向');continue;}
   if(distance(p,bases[back])<.15||distance(p,bases[front])<.15){reason('已到垒，停止夹杀反应');continue;}
   const q=s.throw?.plan.receivePoint??fielderPositionAt(owner,s.time),dx=bases[front].x-bases[back].x,dy=bases[front].y-bases[back].y;
   const ahead=((q.x-p.x)*dx+(q.y-p.y)*dy)/s.field.baseDistance;
   const previous=s.rules?.rundownTurn?.[id];
   const canTurn=!previous||s.time-previous.at>=config.minTurnInterval-1e-9;
   const returning=activeReturn(runner,s.time);
   // 只在明确被持球端封住且已过最短驻留时间时转身，避免阈值附近无限振荡。
   if(ahead>1.1&&!returning&&canTurn){
    apply(applyRundownTurn(returnToBaseAtPause({...s,paused:true},id,back),id,-1,s.time));reason('前端持球封住去路，转身返垒');
   }else if(ahead<-1.1&&returning&&canTurn){
    const recorded=recordTraveledSegment(runner,s.time),rollback=rollbackAt(runner,s.time),issued=nextCommandId(s,id);
    const changed=adoptPath(recorded,s.time,linePath(p,bases[front]),{commandId:issued.commandId});
    const forward=commit(issued.state,{...changed,rollback,runProfile:changed.runProfile?{...changed.runProfile,initialSpeed:0}:undefined});
    apply(applyRundownTurn(forward,id,1,s.time));reason('返垒端持球封住去路，再次转向前位垒');
   }else reason('夹杀：保持远离持球者的方向');
   continue;
  }
  if(s.rules?.mode==='pickoff'){reason('牵制：沿用准备阶段的返垒/前进反应');continue;}
  const position=runnerPositionAt(r,s.time),progress=runnerProgressAt(r,s.time);
  const at=order.find(b=>distance(position,bases[b])<1e-6);
  if(!r.returning){const passed=hits(r,s).filter(h=>h.progress<=progress+1e-8);if(passed.length)meta.lastBases[id]=passed[passed.length-1].base;}
  if(at)meta.lastBases[id]=at;
  if(activeReturn(r,s.time)){reason('先完成返垒');continue;}
  const retouch=s.rules?.retouch[id];if(retouch&&at!==retouch){apply(returnToBaseAtPause({...s,paused:true},id,retouch));reason('接杀后先回原垒');continue;}
  if(at==='home'&&(s.rules?.origins[id]!=='home'||s.rules.completedForces.includes(id))){reason('已到本垒，停止跑垒');if(r.command!=='hold')apply(holdAtPause({...s,paused:true},id));continue;}
  if(!r.returning&&runnerAheadBlocks(s,r)){if(r.command!=='hold')apply(holdAtPause({...s,paused:true},id));reason('前方跑者尚未让开，保持间隔');continue;}
  const airborne=s.ball?.flight&&!s.ballOwner&&!s.throw&&s.time<ballTouchdownTime(s.ball)-1e-9;
  if(airborne){reason('高飞球：沿用观察/守垒/两出局前进策略');continue;}
  const forced=forceTarget(s,id);
  if(forced){const hit=hits(r,s).find(h=>h.base===forced&&h.progress>=progress-1e-8);if(r.command==='hold'||!hit||r.limitProgress<hit.progress-1e-8)apply(retargetToBase({...s,paused:true},id,forced,'direct'));reason('强迫进垒，继续到前位垒');continue;}
  if(at){
   const next=order[(order.indexOf(at)+1)%4];
   if(occupied(next,id)){reason('前位垒有人，留垒等待');if(r.command!=='hold')apply(holdAtPause({...s,paused:true},id));continue;}
   let candidate=retargetToBase({...s,paused:true},id,next,'direct'),candidateRunner=candidate.runners.find(r=>r.id===id)!;
   if(runnerEndTime(candidateRunner)+SAFETY+.5<defenseEta(s,next)){
    // A continuous two-base curve is allowed only when both bases have a safe timing margin.
    if(at==='first'||at==='second'){
     const final=order[(order.indexOf(next)+1)%4];
     if(!occupied(final,id)){const two=retargetToBase({...s,paused:true},id,final,'twoBag'),twoRunner=two.runners.find(r=>r.id===id)!,middle=hits(twoRunner,two).find(h=>h.base===next)!;
      if(runnerTimeAtProgress(twoRunner,middle.progress)+SAFETY<defenseEta(s,next)&&runnerEndTime(twoRunner)+SAFETY<defenseEta(s,final))candidate=two;
     }
    }
    apply(candidate);reason('预计到垒有余量，自动进垒');
   }else{reason('回传更快，留垒等待');if(r.command!=='hold')apply(holdAtPause({...s,paused:true},id));}
   continue;
  }
  const next=hits(r,s).find(h=>h.progress>progress+1e-8);if(!next){reason('维持当前路线');continue;}
  const estimate=(r.command==='hold'||r.limitProgress<next.progress-1e-8)?retargetToBase({...s,paused:true},id,next.base,'direct').runners.find(item=>item.id===id)!:r;
  const estimateHit=hits(estimate,s).find(h=>h.base===next.base)!;
  const eta=runnerTimeAtProgress(estimate,estimateHit.progress),back=meta.lastBases[id]??s.rules!.origins[id];
  if((occupied(next.base,id)||eta+SAFETY>=defenseEta(s,next.base))&&back&&back!=='home'&&!occupied(back,id)){
   const returning=returnToBaseAtPause({...s,paused:true},id,back),backRunner=returning.runners.find(r=>r.id===id)!;
   if(runnerEndTime(backRunner)+SAFETY<defenseEta(s,back)){apply(returning);reason('前位垒风险较高，沿原路返垒');continue;}
  }
  if(r.command==='hold'||r.limitProgress<next.progress-1e-8){apply(retargetToBase({...s,paused:true},id,next.base,'direct'));reason('落地后继续前进');}
  else if(r.limitProgress>next.progress+1e-8){const final=hits(r,s).find(h=>Math.abs(h.progress-r.limitProgress)<1e-7);if(final&&(occupied(final.base,id)||runnerEndTime(r)+SAFETY>=defenseEta(s,final.base))){apply(stopAtNextBase({...s,paused:true},id));reason('先到下一垒停下，再评估');}else reason('保持连续两垒路线');}
  else reason('继续当前跑垒路线');
 }
 return {...s,autoRun:meta};
}

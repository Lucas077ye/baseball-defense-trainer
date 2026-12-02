import {basesOnPath} from './pathBases';
import {baseCoordinates,distance,type Vec2} from '../domain/geometry';
import {fielderPositionAt,runnerPositionAt,rollbackAt,type AdvanceState} from './advance';
import {throwOwnerAt} from './throw';
export type RuleBase='home'|'first'|'second'|'third';
export interface RulesState {
  enabled:boolean;
  mode:'hit'|'steal'|'pickoff';
  origins:Record<string,RuleBase>;
  flyPlans:Record<string,'observe'|'tag'|'advance'>;
  forces:Record<string,RuleBase>;
  completedForces:string[];
  retouch:Record<string,RuleBase>;
  caughtAir:boolean;
  chaseRunnerId:string|null;
  rundownRotations?: Record<string,{base:RuleBase;exit:Vec2;phase:'exit'|'cover';releaseTime:number}>;
  pendingOut:{runnerId:string;reason:'force'|'tag';fielderId:string}|null;
}
export const TAG_REACH=.35;
export const BASE_CONTACT=.15;
const order:RuleBase[]=['home','first','second','third'];
const visitCache=new WeakMap<object,ReturnType<typeof basesOnPath>>();
function reached(state:AdvanceState,id:string,base:RuleBase,time=state.time):boolean{
 const runner=state.runners.find(r=>r.id===id);if(!runner)return false;
 return rollbackAt(runner,time).some(segment=>{let visits=visitCache.get(segment.path);if(!visits){visits=basesOnPath(segment.path,state.field);visitCache.set(segment.path,visits);}return visits.some(v=>v.base===base&&v.progress>=Math.min(segment.fromProgress,segment.toProgress)-1e-7&&v.progress<=Math.max(segment.fromProgress,segment.toProgress)+1e-7);});
}
export function forceTarget(state:AdvanceState,id:string):RuleBase|null {
 const rules=state.rules;if(!rules?.enabled||rules.caughtAir||rules.completedForces.includes(id))return null;
 const target=rules.forces[id];if(!target||reached(state,id,target))return null;
 const origin=order.indexOf(rules.origins[id]);
 const alive=new Set(state.runners.map(r=>r.id));
 for(let i=0;i<origin;i++){const trailing=Object.keys(rules.origins).find(key=>rules.origins[key]===order[i]);if(!trailing||!alive.has(trailing))return null;}
 return target;
}
export function settleRules(state:AdvanceState):AdvanceState {
 const rules=state.rules;if(!rules?.enabled)return state;const bases=baseCoordinates(state.field);
 const completed=new Set(rules.completedForces);const retouch={...rules.retouch};
 for(const runner of state.runners){const p=runnerPositionAt(runner,state.time),target=rules.forces[runner.id];if(target&&reached(state,runner.id,target))completed.add(runner.id);if(retouch[runner.id]&&distance(p,bases[retouch[runner.id]])<=1e-6)delete retouch[runner.id];}
 const chased=state.runners.find(r=>r.id===rules.chaseRunnerId);
 const safe=chased && order.filter(base=>base!=='home').some(base=>distance(runnerPositionAt(chased,state.time),bases[base])<=1e-6 && (!forceTarget(state,chased.id)||forceTarget(state,chased.id)===base));
 const stopped=Boolean(rules.chaseRunnerId && (!chased||safe));
 const fielders=stopped?state.fielders.map(f=>{
  if(state.throw&&(f.id===state.throw.throwerId||f.id===state.throw.receiverId))return f;
  const shouldStop=f.id===state.ballOwner||(f.targetKind==='auto'&&(f.reason?.startsWith('夹杀')||f.reason==='持球追击'));
  return shouldStop?{...f,startPosition:fielderPositionAt(f,state.time),startTime:state.time,target:fielderPositionAt(f,state.time),movementRevision:f.movementRevision+1}:f;
 }):state.fielders;
 return {...state,fielders,rules:{...rules,chaseRunnerId:stopped?null:rules.chaseRunnerId,completedForces:[...completed],retouch}};
}
// Continuous contact search using a Lipschitz bound; subdivision does not depend on render frames.
function firstContact(fn:(t:number)=>number,a:number,b:number,L:number):number|null {
 const ga=fn(a);if(ga<=1e-9)return a;
 if(ga-L*(b-a)>1e-9)return null;
 if(b-a<1e-7)return fn(b)<=1e-7?b:null;
 const mid=(a+b)/2;return firstContact(fn,a,mid,L)??firstContact(fn,mid,b,L);
}
export function findRuleOut(state:AdvanceState,end:number):{time:number;runnerId:string;reason:'force'|'tag';fielderId:string}|null {
 const rules=state.rules;if(!rules?.enabled||rules.pendingOut||state.pendingCatch||state.recovery)return null;
 const owner=state.throw?throwOwnerAt(state,state.time):state.ballOwner;if(!owner)return null;
 const fielder=state.fielders.find(f=>f.id===owner);if(!fielder)return null;
 const limit=state.throw?Math.min(end,state.throw.plan.releaseTime-1e-8):end;if(limit<state.time)return null;
 const bases=baseCoordinates(state.field);let best:ReturnType<typeof findRuleOut>=null;
 for(const runner of state.runners){
  const forced=forceTarget(state,runner.id);
  const safe=(p:Vec2)=>Math.min(...order.filter(base=>base!=='home'&&(!forced||base===forced)).map(base=>distance(p,bases[base])));
  const tag=(t:number)=>{const p=runnerPositionAt(runner,t);if((rules.origins[runner.id]!=='home'||rules.completedForces.includes(runner.id))&&distance(p,bases.home)<=BASE_CONTACT)return 1;return Math.max(distance(p,fielderPositionAt(fielder,t))-TAG_REACH,BASE_CONTACT-safe(p));};
  const tagTime=firstContact(tag,state.time,limit,Math.max(1,runner.speed+fielder.speed));
  if(tagTime!==null&&(!best||tagTime<best.time))best={time:tagTime,runnerId:runner.id,reason:'tag',fielderId:owner};
  if(forced){const target=bases[forced];const force=(t:number)=>reached(state,runner.id,forced,t)?1:Math.max(distance(fielderPositionAt(fielder,t),target)-BASE_CONTACT,BASE_CONTACT-distance(runnerPositionAt(runner,t),target));const time=firstContact(force,state.time,limit,Math.max(1,runner.speed+fielder.speed));if(time!==null&&distance(runnerPositionAt(runner,time),target)>BASE_CONTACT+1e-7&&(!best||time<=best.time))best={time,runnerId:runner.id,reason:'force',fielderId:owner};}
 }
 return best;
}
export function planRundown(state:AdvanceState,time:number):AdvanceState {
 const rules=state.rules;if(!rules?.enabled||!rules.chaseRunnerId)return state;
 const runner=state.runners.find(r=>r.id===rules.chaseRunnerId);if(!runner||(!state.ballOwner&&!state.throw))return state;
 const bases=baseCoordinates(state.field);const origin=rules.origins[runner.id];
 const back=origin==='second'?'second':'first',front=back==='first'?'second':'third';
 const endpoints:Record<string,Vec2>=back==='first'?{'1B':bases.first,'2B':bases.second,P:bases.first,SS:bases.second,RF:bases.first,CF:bases.second}:{SS:bases.second,'3B':bases.third,'2B':bases.second,P:bases.third,CF:bases.second,LF:bases.third};
 const rotations={...rules.rundownRotations};
 const dx=(bases[front].x-bases[back].x)/state.field.baseDistance,dy=(bases[front].y-bases[back].y)/state.field.baseDistance;
 const side={x:-dy,y:dx}; // 一二/二三垒均采用内场一侧的独立接替通道。
 for(const [id,rotation] of Object.entries(rotations))endpoints[id]=bases[rotation.base];
 const ready=new Set<string>();
 if(rules.rundownRotations)for(const base of [back,front] as const){
  const candidates=state.fielders.filter(f=>f.targetKind!=='manual'&&f.id!==state.ballOwner&&f.id!==state.throw?.throwerId&& !['LF','CF','RF'].includes(f.position??'')&&endpoints[f.id]===bases[base]&&(!rotations[f.id]||rotations[f.id].phase==='cover'));
  candidates.sort((a,b)=>distance(fielderPositionAt(a,time),bases[base])-distance(fielderPositionAt(b,time),bases[base]));
  if(candidates[0])ready.add(candidates[0].id);
 }
 const runnerPoint=runnerPositionAt(runner,time);
 const fielders=state.fielders.map(f=>{
  // 接球队员保持已承诺的接球路线；出手者必须完成转身和出手后才可补位。
  if(state.throw && (f.id===state.throw.receiverId || (f.id===state.throw.throwerId && time < state.throw.plan.releaseTime)))return f;
  if(f.targetKind==='manual' && f.id!==state.ballOwner)return f;
  const current=fielderPositionAt(f,time);let target=endpoints[f.id];let reason='夹杀接替';
  if(!state.throw && f.id===state.ballOwner){target=runnerPoint;reason='持球追击';}
  else if(rotations[f.id] && time>=rotations[f.id].releaseTime){
   let rotation=rotations[f.id];
   if(rotation.phase==='exit'&&distance(current,rotation.exit)<.05)rotations[f.id]=rotation={...rotation,phase:'cover'};
   const bag=bases[rotation.base];
   const sign=(rotation.exit.x-bases[back].x)*side.x+(rotation.exit.y-bases[back].y)*side.y<0?-1:1;
   target=rotation.phase==='exit'?rotation.exit:{x:bag.x+side.x*2*sign,y:bag.y+side.y*2*sign};
   reason=rotation.phase==='exit'?'夹杀退出通道':'夹杀轮转接替';
  }
  else if(target){const backup=!ready.has(f.id)&&(['P','RF','CF','LF'].includes(f.id)||(back==='first'?f.id==='SS':f.id==='2B'));if(backup){const other=distance(target,bases[back])<1?bases[front]:bases[back];const d=distance(target,other);const offset=['RF','CF','LF'].includes(f.id)?24:8;target={x:target.x+offset*(target.x-other.x)/d,y:target.y+offset*(target.y-other.y)/d};reason='夹杀后方保护';}}
  if(!target||distance(f.target,target)<.01)return f;
  return {...f,startPosition:current,startTime:time,target,targetKind:'auto' as const,assignment:'backup' as const,reason,movementRevision:f.movementRevision+1};
 });return {...state,fielders,rules:{...rules,...(rules.rundownRotations?{rundownRotations:rotations}:{})}};
}

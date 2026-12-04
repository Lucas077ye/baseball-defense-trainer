import {basesOnPath} from './pathBases';
import {baseCoordinates,distance,type Vec2} from '../domain/geometry';
import {fielderPositionAt,runnerPositionAt,rollbackAt,type AdvanceState} from './advance';
import {throwOwnerAt} from './throw';
import {
  clearRundown,
  consumeRundownTravel,
  ensureRundownState,
  rundownEnds,
  rundownReadyPoint,
} from './rundown';
export type RuleBase='home'|'first'|'second'|'third';
/** 夹杀端点职责：base 稳定到本次夹杀结束，接替者沿用同一端。 */
export interface RundownRole {
  readonly base: RuleBase;
  readonly slot: 'ready' | 'reserve';
  readonly order: number;
}
export interface RundownTurnState {
  /** +1 朝前位垒，-1 朝后位垒。 */
  readonly direction: 1 | -1;
  readonly at: number;
  /** 本次/累计转身等待的绝对结束时刻；hold/resume 也保留未完成等待。 */
  readonly waitUntil?: number;
}
export interface RundownTrace {
  readonly x: number;
  readonly y: number;
  readonly time: number;
}
/** 自动夹杀每次真正下达的传球记录；有界，供复盘/读档，不在渲染帧写。 */
export interface AutoRundownLogEntry {
  readonly time: number;
  readonly kind: 'throw';
  readonly throwerId: string;
  readonly receiverId: string;
  readonly endpoint: RuleBase;
  readonly reason: string;
}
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
  /** 明确区分初始 P 牵制传球与真正开始的夹杀；旧档可缺省。 */
  rundownStarted?: boolean;
  /** 新局面默认自动夹杀防守；旧档缺省表示人工传球语义。 */
  autoRundown?: boolean;
  /** 用户主动接管后本次夹杀不再自动抢改；恢复自动时清除。 */
  rundownManual?: boolean;
  /** 自动传球记录（每次真实下达一条，最多保留 50 条）。 */
  autoRundownLog?: readonly AutoRundownLogEntry[];
  /** 端点职责（按 position/接替角色初始化，整次夹杀稳定）。旧档可缺省。 */
  rundownRoles?: Record<string,RundownRole>;
  /** 跑者上一次真实方向与时刻，用于只在反转时扣体力/加延迟。 */
  rundownTurn?: Record<string,RundownTurnState>;
  /** 上一次共享网格上的实际位置，按真实弧长消耗体力（与渲染帧无关）。 */
  rundownTrace?: Record<string,RundownTrace>;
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
 const settled={...state,rules:{...rules,completedForces:[...completed],retouch}};
 // 安全回/进垒后必须同时清理两端轮转与旧追击目标，不能留下上一段的接替路线。
 if(stopped)return clearRundown(settled,chased?.id);
 return settled;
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
 const chaseId=state.rules?.chaseRunnerId??null;
 const ensured=ensureRundownState({...state,time},chaseId??undefined);
 // 手动跑者（未启用自动跑垒）也按实际位移消耗；同一网格重复调用不会重复扣。
 const initial=chaseId?consumeRundownTravel(ensured,chaseId,time):ensured;
 const rules=initial.rules;if(!rules?.enabled||!rules.chaseRunnerId)return state;
 const runner=initial.runners.find(r=>r.id===rules.chaseRunnerId);if(!runner||(!initial.ballOwner&&!initial.throw))return initial;
 const bases=baseCoordinates(initial.field);
 const ends=rundownEnds(initial,runner.id);
 const roles={...(rules.rundownRoles??{})};
 const rotations={...(rules.rundownRotations??{})};
 const runnerPoint=runnerPositionAt(runner,time);
 const throwerId=initial.throw?.throwerId??null;
 const receiverId=initial.throw?.receiverId??null;
 // 每端按“接球者/实际已准备者优先，否则最近可接替者”确定 ready；另一人排后方且不重叠。
 const ready=new Set<string>();
 const slots=new Map<string,number>();
 for(const base of [ends.back,ends.front] as const){
  const point=rundownReadyPoint(initial,base,0);
  const roleFielders=initial.fielders.filter(f=>f.targetKind!=='manual'&&roles[f.id]?.base===base&&!['LF','CF','RF'].includes(f.position??''));
  // 当前传球的接球者保留本端 ready；他未到时也先占住 slot 0，其他人排后方。
  const receiver=initial.throw?roleFielders.find(f=>f.id===receiverId):undefined;
  // 轮转返回者尚未完成退出/回位，不能占 ready；否则不同分段会在 P/1B 之间翻转。
  const candidates=roleFielders.filter(f=>f.id!==initial.ballOwner&&f.id!==receiverId&&
    rotations[f.id]===undefined&&!(f.id===throwerId&&time<initial.throw!.plan.releaseTime));
  candidates.sort((a,b)=>{
    const delta=distance(fielderPositionAt(a,time),point)-distance(fielderPositionAt(b,time),point);
    return Math.abs(delta)>1e-6?delta:(a.id<b.id?-1:1);
  });
  const chosen=receiver
    ??candidates.find(f=>distance(fielderPositionAt(f,time),point)<=2.5)
    ??candidates.find(f=>roles[f.id].slot==='ready'&&rotations[f.id]===undefined&&distance(fielderPositionAt(f,time),point)<=12)
    ??candidates[0];
  let reserve=0;
  for(const f of roleFielders){
   if(f.id===chosen?.id){ready.add(f.id);slots.set(f.id,0);roles[f.id]={...roles[f.id],slot:'ready'};continue;}
   reserve+=1;slots.set(f.id,reserve);roles[f.id]={...roles[f.id],slot:'reserve'};
  }
 }
 const fielders=initial.fielders.map(f=>{
  // 接球队员保持已承诺的接球路线；出手者必须完成转身和出手后才可补位。
  if(initial.throw && (f.id===receiverId || (f.id===throwerId && time<initial.throw.plan.releaseTime)))return f;
  if(f.targetKind==='manual' && f.id!==initial.ballOwner)return f;
  const current=fielderPositionAt(f,time);
  const role=roles[f.id];
  let target:Vec2|null=null;
  let reason='夹杀接替';
  if(!initial.throw && f.id===initial.ballOwner){
   target=runnerPoint;reason='持球追击';
  }else if(rotations[f.id] && time>=rotations[f.id].releaseTime){
   let rotation=rotations[f.id];
   if(rotation.phase==='exit'&&distance(current,rotation.exit)<.05)rotation={...rotation,phase:'cover'};
   const slot=slots.get(f.id)??(roles[f.id]?.slot==='ready'?0:1);
   target=rotation.phase==='exit'?rotation.exit:rundownReadyPoint(initial,rotation.base,slot);
   reason=rotation.phase==='exit'?'夹杀退出通道':'夹杀轮转接替';
   if(rotation.phase==='cover'&&distance(current,target)<.06)delete rotations[f.id];
   else rotations[f.id]=rotation;
  }else if(role){
   const slot=slots.get(f.id)??(ready.has(f.id)?0:1);
   target=rundownReadyPoint(initial,role.base,slot);
   reason=ready.has(f.id)?'夹杀接替':'夹杀后方保护';
  }else if(['LF','CF','RF'].includes(f.position??'')){
   // 外野只保持纵深，不加入内场端点轮转。
   target=current;reason='夹杀纵深保护';
  }else if(f.position==='3B'){
   target=bases.third;reason='守三垒';
  }else if(f.position==='1B'){
   target=bases.first;reason='守一垒';
  }else if(f.position==='C'){
   target=bases.home;reason='守本垒';
  }else{
   target=current;reason='夹杀后方保护';
  }
  if(!target||distance(f.target,target)<.01)return f;
  return {...f,startPosition:current,startTime:time,target,targetKind:'auto' as const,assignment:'backup' as const,reason,movementRevision:f.movementRevision+1};
 });
 return {...initial,fielders,rules:{...rules,rundownRoles:roles,rundownRotations:Object.keys(rotations).length?rotations:undefined}};
}

import {distance,type Vec2} from '../domain/geometry';
import {fielderPositionAt,type AdvanceState,type FielderBody} from './advance';
import {outfieldSupportPoint} from './outfieldSupport';
import type {ThrowPlan} from './throw';
/** One bounded adjustment per free-ball phase. Future startTime keeps the thrower still until release. */
export function postThrowFielders(state:AdvanceState,fielders:readonly FielderBody[],throwerId:string,receiverId:string,plan:ThrowPlan):readonly FielderBody[]{
 if((!state.lastCatch&&!state.receivedThrow)||state.rules?.mode==='pickoff'||state.rules?.mode==='steal'||fielders.length<9)return fielders;
 const move=(from:Vec2,to:Vec2,limit:number)=>{const d=distance(from,to),k=d?Math.min(1,limit/d):0;return {x:from.x+(to.x-from.x)*k,y:from.y+(to.y-from.y)*k};};
 return fielders.map(f=>{
  if(f.targetKind!=='auto'||!['LF','CF','RF'].includes(f.position??'')||f.id===receiverId)return f;
  const prior=state.fielders.find(x=>x.id===f.id)!;
  if(prior.reason?.startsWith('post:')&&f.id!==throwerId&&f.reason==='hold:throw')return prior;
  if(f.id===throwerId){
   const position=fielderPositionAt(prior,state.time);
   // Explicit move-before-throw and replacement bag defenders retain their existing contract.
   if(distance(position,plan.releasePosition)>.001||prior.reason?.startsWith('cover:')||prior.reason?.startsWith('post:'))return f;
   const target=move(position,plan.receivePoint,6),floor=state.field.infieldRadius+5;
   if(Math.hypot(target.x,target.y)<floor||target.y<Math.abs(target.x))return f;
   return {...f,startPosition:position,startTime:plan.releaseTime,target,assignment:'backup' as const,reason:'post:follow',movementRevision:f.movementRevision+1};
  }
  if(f.reason!=='hold:throw')return f;
  const position=fielderPositionAt(prior,state.time),near=prior.reason?.startsWith('protect:');
  const target=near?move(position,outfieldSupportPoint(state.field,f.position as 'LF'|'CF'|'RF'),5):position;
  return {...f,startPosition:position,startTime:state.time,target,assignment:'backup' as const,reason:near?'post:near':'post:depth',movementRevision:f.movementRevision+1};
 });
}

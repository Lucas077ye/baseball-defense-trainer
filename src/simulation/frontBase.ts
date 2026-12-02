import {baseCoordinates,distance} from '../domain/geometry';
import {runnerPositionAt,runnerProgressAt,rollbackAt,type AdvanceState} from './advance';
import {basesOnPath,type RunnerBaseName} from './pathBases';
import {findVisitedBases} from './visitedBases';
const order:RunnerBaseName[]=['home','first','second','third'];
/** Forward in base order, independent of where the ball holder stands. */
export function frontBaseForRunner(state:AdvanceState,id:string):RunnerBaseName {
 const r=state.runners.find(r=>r.id===id);if(!r)throw new RangeError('跑者不存在');
 const point=runnerPositionAt(r,state.time),bases=baseCoordinates(state.field);
 const at=order.find(b=>distance(point,bases[b])<1e-6);
 if(at){if(at==='home'&&state.time>r.startTime)throw new RangeError('跑者已到本垒');return order[(order.indexOf(at)+1)%4];}
 if(!r.returning&&r.direction===1){const hit=basesOnPath(r.path,state.field).find(h=>h.progress>runnerProgressAt(r,state.time)+1e-8);if(hit)return hit.base;}
 const visits=findVisitedBases(rollbackAt(r,state.time),state.field).visits;
 const back=visits[visits.length-1]?.base??state.rules?.origins[id];
 if(!back)throw new RangeError('无法确定跑者前位垒包');
 return order[(order.indexOf(back)+1)%4];
}
export function frontThrowTarget(state:AdvanceState,id:string){
 if(!state.ballOwner)throw new RangeError('请先暂停持球');
 const base=frontBaseForRunner(state,id),point=baseCoordinates(state.field)[base];
 const preferences=base==='first'?['1B','P','2B']:base==='second'?['2B','SS','P']:base==='third'?['3B','SS','P']:['C','P','1B'];
 const receiver=state.fielders.filter(f=>f.id!==state.ballOwner).sort((a,b)=>{
  const covered=(f:typeof a)=>f.reason==='cover:'+base||distance(f.target,point)<.5;
  return Number(covered(b))-Number(covered(a))||(preferences.includes(a.position??'')?preferences.indexOf(a.position!):99)-(preferences.includes(b.position??'')?preferences.indexOf(b.position!):99)||a.id.localeCompare(b.id);
 })[0];
 if(!receiver)throw new RangeError('没有前位垒包接球队员');
 return {base,receiverId:receiver.id,receivePoint:point};
}

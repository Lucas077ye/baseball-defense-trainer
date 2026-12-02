import {baseCoordinates,distance} from '../domain/geometry';
import {runnerPositionAt,type AdvanceState,type RunnerBody} from './advance';
const order=['home','first','second','third'] as const;
/** Geometric progress around the diamond, used only as a conservative traffic guard. */
export function diamondProgress(state:AdvanceState,r:RunnerBody,time:number):number{
 const b=baseCoordinates(state.field),p=runnerPositionAt(r,time);
 if(distance(p,b.home)<.1&&(state.rules?.origins[r.id]!=='home'||state.rules?.completedForces.includes(r.id)))return 4;
 let best=Infinity,result=0;
 for(let i=0;i<4;i++){const a=b[order[i]],z=b[order[(i+1)%4]],dx=z.x-a.x,dy=z.y-a.y,k=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy))),d=Math.hypot(p.x-a.x-k*dx,p.y-a.y-k*dy);if(d<best){best=d;result=i+k;}}
 return result;
}
export function runnerAheadBlocks(state:AdvanceState,r:RunnerBody):boolean{
 const rank=order.indexOf(state.rules?.origins[r.id]??'home'),now=diamondProgress(state,r,state.time),future=diamondProgress(state,r,state.time+.25);
 const margin=1.5/distance(baseCoordinates(state.field).home,baseCoordinates(state.field).first);
 return state.runners.some(other=>{
  if(other.id===r.id||order.indexOf(state.rules?.origins[other.id]??'home')<=rank)return false;
  const ahead=diamondProgress(state,other,state.time),aheadNext=diamondProgress(state,other,state.time+.25);
  if(ahead>=4-1e-6)return false;
  return Math.min(ahead,aheadNext)-Math.max(now,future)<margin;
 });
}

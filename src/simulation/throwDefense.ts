import {baseCoordinates,distance,type Vec2} from '../domain/geometry';
import {fielderPositionAt,runnerPositionAt,type AdvanceState,type FielderBody} from './advance';
import type {PositionId} from '../types';

/** Reassign once per explicit throw, never per animation frame. Participants and manual plans are locked. */
export function planThrowDefense(state:AdvanceState, fielders:readonly FielderBody[], throwerId:string, receiverId:string, release:Vec2, receive:Vec2):readonly FielderBody[]{
 const bases=baseCoordinates(state.field);
 // Team transitions apply to a complete hit-defense lineup after a fielded ball.
 // Preserve isolated physics fixtures and pickoff/steal timing contracts.
 if((!state.lastCatch && !state.receivedThrow) || new Set(fielders.map(f=>f.position).filter(Boolean)).size<9 || (state.rules?.mode==='pickoff'||state.rules?.mode==='steal')){
  const thrower=fielders.find(f=>f.id===throwerId);
  const fromSecond=thrower?.position==='2B'||thrower?.position==='SS'||distance(release,bases.second)<3;
  return fielders.map(f=>{
   if(f.id===throwerId||f.id===receiverId||f.targetKind!=='auto')return f;
   const backup=(distance(receive,bases.second)<2&&f.position==='P')||(distance(receive,bases.first)<2&&fromSecond&&f.position==='C');
   const d=distance(release,receive);if(!backup||d<=1e-6)return f;
   return {...f,startPosition:fielderPositionAt(f,state.time),startTime:state.time,target:{x:receive.x+10*(receive.x-release.x)/d,y:receive.y+10*(receive.y-release.y)/d},assignment:'backup' as const,reason:'throw:backup',movementRevision:f.movementRevision+1};
  });
 }
 // While explicitly passing to a prearranged double-cut point, retain the safety layer and bag coverage.
 const plannedReceiver=state.fielders.find(f=>f.id===receiverId);
 const doubleLeg=plannedReceiver?.targetKind==='auto' && /^relay:(lead|trail):(?:(?:left|right):)?(second|third|home)$/.test(plannedReceiver.reason??'') && distance(plannedReceiver.target,receive)<.01;
 if(doubleLeg){
  return fielders.map(f=>{
   if(f.id===throwerId||f.id===receiverId)return {...f,assignment:'none' as const,reason:f.id===receiverId?'throw:receive':'throw:release'};
   if(f.targetKind!=='auto'||f.reason?.startsWith('relay:trail:')||f.reason?.startsWith('cover:')||f.reason?.startsWith('backup:'))return f;
   const target=fielderPositionAt(f,state.time),changed=distance(f.target,target)>1e-3;
   return {...f,target,assignment:'none' as const,reason:'hold:throw',...(changed?{startPosition:target,startTime:state.time,movementRevision:f.movementRevision+1}:{})};
  });
 }
 const used=new Set([throwerId,receiverId]);
 const tasks=new Map<string,{target:Vec2;reason:string}>();
 const assign=(positions:PositionId[],target:Vec2,reason:string)=>{
  for(const position of positions){const f=fielders.find(f=>f.position===position);
   if(f&&f.targetKind==='auto'&&!used.has(f.id)){used.add(f.id);tasks.set(f.id,{target,reason});return;}}
 };
 const receivingBase=(Object.keys(bases) as (keyof typeof bases)[]).find(b=>distance(receive,bases[b])<2);
 const cover=(base:keyof typeof bases,positions:PositionId[])=>{
  if(receivingBase===base)return;
  const manual=fielders.find(f=>f.targetKind==='manual'&&!used.has(f.id)&&distance(f.target,bases[base])<.5);
  if(manual){used.add(manual.id);return;}
  // Retain the long-hit rotation's replacement at first/second rather than stealing the pitcher from backup.
  const replacement=fielders.find(f=>f.targetKind==='auto'&&!used.has(f.id)&&f.reason===`cover:${base}`&&distance(f.target,bases[base])<.5&&(['LF','CF','RF'].includes(f.position??'')||(base==='second'&&f.position==='1B')));
  if(replacement){used.add(replacement.id);tasks.set(replacement.id,{target:bases[base],reason:`cover:${base}`});return;}
  assign(positions,bases[base],`cover:${base}`);
 };
 const homeThreat=state.runners.some(r=>{const origin=(r.traveledSegments[0]?.path??r.path).pointAt(0);return distance(origin,bases.second)<.2||distance(origin,bases.third)<.2||runnerPositionAt(r,state.time).x < -1;});
 if(homeThreat)cover('home',['C','P','1B']);
 cover('first',['1B','P','2B']);cover('third',['3B','SS','P']);cover('second',['SS','2B','P']);
 const behind=(point:Vec2,gap:number)=>{const dx=point.x-release.x,dy=point.y-release.y,d=Math.hypot(dx,dy);return d>1e-6?{x:point.x+gap*dx/d,y:point.y+gap*dy/d}:null;};
 const backup=behind(receive,10);
 if(backup)assign(receivingBase==='first'?['C','P','RF']:receivingBase==='home'?['P','SS','CF']:receivingBase==='third'?['P','LF']:['P','CF'],backup,'throw:backup');
 if(!homeThreat)cover('home',['C']);
 // Only the actual receiving point needs a throw-line backup. Other outfielders stop stale routes.

 return fielders.map(f=>{
  if(f.id===throwerId||f.id===receiverId)return {...f,assignment:'none' as const,reason:f.id===receiverId?'throw:receive':'throw:release'};
  if(f.targetKind!=='auto')return f;
  const task=tasks.get(f.id);
  // Spare defenders stop stale chasing/relay routes; no invented onward throw.
  const target=task?.target??fielderPositionAt(f,state.time),reason=task?.reason??'hold:throw';
  const changed=distance(f.target,target)>1e-3,assignment=task?'backup' as const:'none' as const;
  if(!changed&&f.reason===reason&&f.assignment===assignment)return f;
  return {...f,target,reason,assignment,...(changed?{startPosition:fielderPositionAt(f,state.time),startTime:state.time,movementRevision:f.movementRevision+1}:{})};
 });
}

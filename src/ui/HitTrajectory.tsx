import {useState} from 'react';
import type {HitPreview} from './FieldBoard';
import type {AdvanceState} from '../simulation/advance';

/** Read-only side elevation of the hit; never substitutes for the simulation clock. */
export default function HitTrajectory({preview,state}:{preview:HitPreview;state?:AdvanceState}){
 const [collapsed,setCollapsed]=useState(false);
 const samples=preview.flight?.samples;if(!samples||samples.length<2)return null;
 const duration=preview.flight!.duration;
 const time=Math.min(duration,Math.max(0,state?(state.lastCatch?.time??state.time):0));
 const end=samples[samples.length-1];
 const range=Math.max(1,...samples.map(s=>Math.hypot(s.position.x,s.position.y)));
 const peak=Math.max(1,...samples.map(s=>s.position.z));
 const point=(p:{x:number;y:number;z:number})=>({x:25+Math.hypot(p.x,p.y)/range*178,y:78-Math.max(0,p.z)/peak*56});
 const right=samples.findIndex(s=>s.time>=time);const hi=right<0?end:samples[right],lo=samples[Math.max(0,right-1)];
 const ratio=hi.time===lo.time?0:Math.max(0,Math.min(1,(time-lo.time)/(hi.time-lo.time)));
 const current={x:lo.position.x+(hi.position.x-lo.position.x)*ratio,y:lo.position.y+(hi.position.y-lo.position.y)*ratio,z:lo.position.z+(hi.position.z-lo.position.z)*ratio};
 const xy=point(current),landing=point(end.position);
 const points=(items:typeof samples)=>items.map(s=>{const p=point(s.position);return `${p.x},${p.y}`;}).join(' ');
 const completed=[...samples.filter(s=>s.time<time),{time,position:current}];
 return <aside className={'tt-hit-trajectory'+(collapsed?' is-collapsed':'')} aria-label="击球侧视曲线图">
  <div className="tt-trajectory-heading"><strong>击球曲线</strong><button type="button" aria-label={collapsed?'展开击球曲线':'收起击球曲线'} aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}>{collapsed?'＋':'－'}</button></div>
  {!collapsed?<><svg viewBox="0 0 220 103" role="img" aria-label={`击球高度随距离变化，预计落点距离${Math.hypot(end.position.x,end.position.y).toFixed(1)}米，高度纵轴上限${peak.toFixed(1)}米`}>
   <path d="M25 16 V78 H205" className="tt-trajectory-axis"/>
   <line x1="25" y1="22" x2="203" y2="22" className="tt-trajectory-grid"/>
   <polyline points={points(samples)} className="tt-trajectory-planned"/>
   {state?<polyline points={points(completed)} className="tt-trajectory-completed"/>:null}
   <circle cx={landing.x} cy={landing.y} r="3" className="tt-trajectory-landing"/>
   {state?<circle data-testid="trajectory-ball" cx={xy.x} cy={xy.y} r="4" className="tt-trajectory-ball"/>:null}
   <text x="3" y="13">高 {peak.toFixed(1)}m</text><text x="20" y="94">0</text><text x="205" y="94" textAnchor="end">距离 {range.toFixed(1)}m</text>
  </svg></>:null}
 </aside>;
}

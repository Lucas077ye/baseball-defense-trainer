import {defaultFielders,type SetupState} from './setup';
export const DEFENSE_PRESETS=['normal','doublePlay','infieldIn','protect','bunt','wheel','fakeHit','fakeTake'] as const;
export type DefensePreset=typeof DEFENSE_PRESETS[number];
export const DEFENSE_LABELS:Record<DefensePreset,string>={normal:'正常守备',doublePlay:'双杀站位',infieldIn:'内野趋前',protect:'防长打',bunt:'防触击',wheel:'轮转抢三垒',fakeHit:'假触击·收棒击球',fakeTake:'假触击·收棒不击球'};
export function defenseAdvice(setup:SetupState):string{
 const has=(base:string)=>setup.runners.some(r=>r.originBase===base);
 if(setup.defensePreset==='wheel')return setup.outs<2&&has('second')&&!has('third')?'轮转：3B冲球，SS抢三垒，2B补一垒，CF向二垒接替；有空档风险，不保证抢杀成功。':'轮转条件未满足（少于两出局、二垒有人且三垒无人）：按普通防触击分工。';
 if(setup.defensePreset==='fakeHit')return '假触击收棒击球：从趋前站位出发，按实际击球重新追球/守垒；不继续强制轮转。';
 if(setup.defensePreset==='fakeTake')return '收棒不击球：切换盗垒投球流程，一/二垒跑者默认起跑；角落内野回守，捕手接球暂停后再选择传球。';
 if(setup.outs===2)return '两出局：优先取得一个出局；不以双杀或牺牲触击为默认目标，传球仍由你选择。';
 if(has('third'))return '三垒有跑者：保留本垒防守，注意抢分触击；趋前会扩大身后空档。';
 if(has('second'))return '二垒有跑者：防触击时三垒手优先守三垒，除非球必须由他处理。';
 if(has('first'))return '一垒有跑者：可选双杀站位；防触击时2B接替一垒、SS守二垒。';
 return '无人上垒：正常站位为基线；防触击仍需有人接替一垒，不全员冲球。';
}
export function applyDefensePreset(setup:SetupState,preset:DefensePreset):SetupState{
 if(preset==='fakeHit'||preset==='fakeTake')setup={...setup,fakeReadDelay:setup.fakeReadDelay??.5};
 if(!DEFENSE_PRESETS.includes(preset))throw new RangeError('守备预设非法');
 if(setup.mode==='pickoff')throw new RangeError('牵制模式不应用阵前预设');
 const scale=setup.config.field.baseDistance/27.4;
 const fielders=defaultFielders(setup.config.field).map(f=>{
  let x=f.x,y=f.y;
  if(preset==='doublePlay'&&['SS','2B'].includes(f.position)){x*=.7;y+=2*scale;}
  if(preset==='infieldIn'&&['1B','2B','3B','SS'].includes(f.position)){x*=.8;y*=.72;}
  if(preset==='protect'&&['LF','CF','RF'].includes(f.position)){const d=Math.hypot(x,y),depth=Math.min(setup.config.field.outfieldRadius-2,d+10*scale);x*=depth/d;y*=depth/d;}
  if(['bunt','wheel','fakeHit','fakeTake'].includes(preset)){
   if(f.position==='1B'){x*=.72;y*=.72;}
   if(f.position==='3B'&&((preset==='wheel'&&setup.outs<2&&setup.runners.some(r=>r.originBase==='second')&&!setup.runners.some(r=>r.originBase==='third'))||preset==='fakeHit'||preset==='fakeTake'||!(setup.outs<2&&setup.runners.some(r=>r.originBase==='second')))){x*=.72;y*=.72;}
  }
  const old=setup.fielders.find(v=>v.position===f.position);
  return {...f,x,y,...(old?.speed===undefined?{}:{speed:old.speed})};
 });
 if(preset==='fakeTake'){const runners=setup.runners.length?setup.runners:[{originBase:'first' as const,leadOff:3,route:'direct' as const,targetBase:'second' as const}];return {...setup,mode:'steal',defensePreset:preset,fielders,runners,stealingRunnerIds:runners.flatMap((r,i)=>r.originBase==='third'?[]:['runner'+(i+1)])};}
 return {...setup,mode:'hit',defensePreset:preset,fielders};
}

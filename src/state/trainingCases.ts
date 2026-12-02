import {makeSetup,type SetupState} from './setup';
import {createSimConfig,DEFAULT_SIM_CONFIG,trainingThrowConfig} from '../domain/config';
export const TRAINING_CASES=[
 {id:'ground',name:'内野滚地封杀',goal:'先稳定处理，再判断前位垒包',watch:['谁主接，谁守一垒？','传球前跑者离一垒还有多远？'],review:'更早出手与更稳接球，哪个环节影响最大？',speed:22,angle:0,bearing:-20,origin:null},
 {id:'pop',name:'二垒附近高飞',goal:'区分主接、漏接保护与守垒职责',watch:['2B、SS、CF是否各有任务？','接杀后原一垒跑者是否先返垒？'],review:'分别选择接住与漏接，比较全队职责变化。',speed:20,angle:55,bearing:0,origin:'first'},
 {id:'single',name:'外野安打回传',goal:'比较直传和一次接应',watch:['主接者拿到球时跑者在哪里？','外野传球后是否保持纵深？'],review:'重演相同局面，比较两种回传到二垒的耗时。',speed:28,angle:15,bearing:-20,origin:'first'},
 {id:'line',name:'边线长打接应',goal:'理解双层接应与守垒接替',watch:['前后层是否站在有效线路上？','谁接替一、二垒，谁防漏传？'],review:'尝试跳过后层，比较接稳时间与守垒空档。',speed:32,angle:35,bearing:40,origin:'second'},
 {id:'pickoff',name:'一垒牵制',goal:'观察传球、扑回与夹杀的时间关系',watch:['投手出手时跑者能否及时回垒？','接稳后谁接替前后垒包？'],review:'对比左右手投手与不同提前离垒距离。',speed:20,angle:0,bearing:0,origin:'first'},
] as const;
export type TrainingCase=typeof TRAINING_CASES[number];
export function caseSetup(id:string):SetupState{
 const item=TRAINING_CASES.find(c=>c.id===id);if(!item)throw new RangeError('训练案例不存在');
 const config=createSimConfig({throw:trainingThrowConfig(DEFAULT_SIM_CONFIG.throw)}),base=makeSetup({config});
 return makeSetup({name:'案例：'+item.name,config,mode:id==='pickoff'?'pickoff':'hit',automaticOuts:true,autoRunning:true,runningDynamics:true,pitcherHand:'right',pickoffReaction:'return',pickoffDiveSpeed:8,outs:0,
  hit:{...base.hit,speed:item.speed,launchAngle:item.angle*Math.PI/180,horizontalAngle:item.bearing*Math.PI/180,dragK:id==='line'?0:base.hit.dragK},
  runners:item.origin?[{originBase:item.origin,leadOff:id==='pickoff'?4:2,route:id==='line'?'twoBag':'direct',targetBase:id==='line'?'home':item.origin==='first'?'second':'third',flyPlan:'observe'}]:[]});
}

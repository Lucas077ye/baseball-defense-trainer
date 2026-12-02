import type {AdvanceState} from './advance';
export function validateFakeReadDelay(value:unknown):void{
 if(value!==undefined&&(typeof value!=='number'||!Number.isFinite(value)||value<0||value>2||Math.abs(value*4-Math.round(value*4))>1e-8))throw new RangeError('识别延迟须为0–2秒且以0.25秒递增');
}

export function fakeReadLabel(state:AdvanceState):string{
 if(state.throw||state.ball?.throwPlan||(state.buntDefense?.play==='fakeHit'&&state.ballOwner))return '误判追球已结束 · 执行持球/传球任务';
 if(state.time<(state.ball?.startTime??0)+(state.buntDefense?.readDelay??0)-1e-9)return '误判为触击 · 尚未识别收棒';
 if(state.fielders.some(f=>f.reason==='read:charge'))return '识别计时已到 · 继续后调整跑位';
 return '已识别收棒 · 按实际局面调整';
}

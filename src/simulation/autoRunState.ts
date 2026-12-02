export interface AutoRunState { manualIds:string[]; reasons:Record<string,string>; lastBases:Record<string,'home'|'first'|'second'|'third'>; }
export function validateAutoRun(value:unknown):void {
 if(value===undefined)return;
 if(!value||typeof value!=='object'||Array.isArray(value))throw new RangeError('自动跑垒配置非法');
 const a=value as AutoRunState;
 if(!Array.isArray(a.manualIds)||a.manualIds.length>32||new Set(a.manualIds).size!==a.manualIds.length||a.manualIds.some(x=>typeof x!=='string'||x.length>80))throw new RangeError('自动跑垒手动名单非法');
 for(const name of ['reasons','lastBases'] as const){const map=a[name];if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>32)throw new RangeError('自动跑垒记录非法');for(const [key,v]of Object.entries(map)){if(key.length>80||typeof v!=='string'||v.length>160||(name==='lastBases'&&!['home','first','second','third'].includes(v)))throw new RangeError('自动跑垒记录非法');}}
}

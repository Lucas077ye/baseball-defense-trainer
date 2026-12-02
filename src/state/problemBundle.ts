import {encodeSession,decodeSessionJson} from './sessionCodec';
import type {ScenarioSession} from './scenario';
export interface ProblemContext {version:string;date:string;browser:string;viewport:string;description:string;notice?:string;pending?:unknown;}
/** A normal importable session with additional local-only diagnostic metadata. */
export function problemBundle(session:ScenarioSession,context:ProblemContext):string{
 const bundle=encodeSession(session);
 const json=JSON.stringify({...bundle,diagnostics:{...context,description:context.description.slice(0,6000),format:'baseball-problem-v1',privacy:'仅本地下载，不自动上传；含当前情景名称、参数和操作记录。'}});
 decodeSessionJson(json); // Never label an unreplayable packet as a valid session.
 return json;
}

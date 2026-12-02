import { DEFAULT_FIELD, baseCoordinates } from '../src/domain/geometry';
import { createAdvanceState, createFielderBody, createRunnerBody, runnerProgressAt } from '../src/simulation/advance';
import { linePath } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { startPitchAtPause } from '../src/simulation/pitch';
const b=baseCoordinates(DEFAULT_FIELD);
const path=linePath(b.home,b.second);
const s=createAdvanceState({field:DEFAULT_FIELD,time:0,paused:true,ballOwner:'P',fielders:[
 createFielderBody({id:'P',startPosition:b.home,target:b.home,speed:5,position:'P'}),
 createFielderBody({id:'C',startPosition:b.home,target:b.home,speed:5,position:'C'})],
 runners:[createRunnerBody({id:'r1',path,speed:6,startTime:0,startProgress:0,limitProgress:path.length})],
 pitchConfig:{runDelay:0.2,pitchDuration:0.5}});
const st=startPitchAtPause(s,{stealingRunnerIds:['r1']});
console.log('after start', st.runners[0].startTime, st.runners[0].startProgress, st.pitchConfig, st.pitch);
const r=advanceTo(st,2);
console.log('pause', r.pause?.reason, r.pause?.time, 'runner', runnerProgressAt(r.state.runners[0], r.state.time), r.state.runners[0].startTime, r.state.runners[0].limitProgress);
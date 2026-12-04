import {outfieldSupportPoint} from './outfieldSupport';
import type { PositionId } from '../types';
import { baseCoordinates, distance, vec2, type Vec2 } from '../domain/geometry';
import { fielderPositionAt, runnerPositionAt, type AdvanceState, type FielderBody, type RunnerBody } from './advance';
import { ballStateAt, ballTouchdownTime } from './ball';

type Task = Pick<FielderBody, 'target' | 'assignment' | 'reason'>;

/** 换线后 path.pointAt(0) 是换线点，不再是起跑垒；优先取已走过的第一段。 */
function runnerOrigin(runner: RunnerBody): Vec2 {
  const chain = runner.traveledSegments.length > 0 ? runner.traveledSegments : runner.rollback;
  return chain[0]?.path.pointAt(0) ?? runner.path.pointAt(0);
}

/** 当前活球的真实处理位置：自由球取当前点，持球时取持球者位置；未触地不算安打。 */
function liveBallPoint(state: AdvanceState): Vec2 | null {
  const ball = state.ball;
  if (!ball || ball.throwPlan) return null;
  if (state.time + 1e-9 < ballTouchdownTime(ball)) return null;
  if (state.ballOwner) {
    const owner = state.fielders.find((fielder) => fielder.id === state.ballOwner);
    return owner ? fielderPositionAt(owner, state.time) : null;
  }
  const sample = ballStateAt(ball, state.time);
  return sample.phase === 'stopped' ? sample.position : sample.position;
}

/**
 * 一垒跑者在落地安打后默认威胁三垒：即使当前跑垒目标写的是二垒，
 * 回传预案也不能机械地只补二垒。参考 runner-at-first / single-to-left：
 * P 补三垒后方、SS 为 cutoff、2B 守二垒；本工具只做默认训练分工，不强制传球。
 * 判定基于本垒半径内的实际处理点与活球阶段，而不是首次落点或起跑垒附近的小圆。
 */
function singleAdvanceToThird(state: AdvanceState, runner: RunnerBody): boolean {
  const bases = baseCoordinates(state.field);
  const point = liveBallPoint(state);
  if (!point) return false;
  if (Math.hypot(point.x, point.y) <= state.field.infieldRadius) return false;
  if (distance(runnerOrigin(runner), bases.first) > 1) return false;
  const current = runnerPositionAt(runner, state.time);
  if (distance(current, bases.first) < 3) return false;
  // 已回到一垒/二垒的返垒不再是三垒威胁；守在三垒或继续向前的跑者仍保留三垒职责。
  if (runner.direction === -1) {
    const target = runner.path.pointAt(runner.limitProgress);
    if (distance(target, bases.first) < 0.5 || distance(target, bases.second) < 0.5) return false;
  }
  return true;
}

/** Training intent, not an automatic throw decision. Only active forward routes count. */
export function outfieldReturnBase(state: AdvanceState): 'second' | 'third' | 'home' {
  const bases = baseCoordinates(state.field);
  let result: 'second' | 'third' | 'home' = 'second';
  let firstToThird = false;
  // 先判断一垒起跑的三垒威胁：跑者停在二垒后职责仍稳定，不能又改补二垒。
  for (const runner of state.runners) {
    if (singleAdvanceToThird(state, runner)) {
      firstToThird = true;
      break;
    }
  }
  for (const runner of state.runners) {
    if (runner.command !== 'run' || runner.returning || runner.direction !== 1) continue;
    const target = runner.path.pointAt(runner.limitProgress);
    const current = runnerPositionAt(runner, state.time);
    if (distance(current, target) < .2) continue;
    if (distance(target, bases.home) < .2) return 'home';
    if (distance(target, bases.third) < .2) result = 'third';
  }
  if (result === 'second' && firstToThird) result = 'third';
  return result;
}

/** Keep the outfield handler/protector; rotate the remaining team toward the lead threat. */
export function outfieldThreatTasks(state: AdvanceState, point: Vec2, primaryId: string | null, protectorId: string | null) {
  const tasks = new Map<string, Task>();
  const base = outfieldReturnBase(state);
  const double = doubleRelayTasks(state, point, primaryId, protectorId);
  if (double.size) return double;
  if (base === 'second' || state.recovery || state.ballOwner || state.throw ||
      Math.hypot(point.x, point.y) <= state.field.infieldRadius) return tasks;
  const bases = baseCoordinates(state.field);
  const used = new Set([primaryId, protectorId]);
  const assign = (positions: PositionId[], target: Vec2, reason: string) => {
    for (const position of positions) {
      const f = state.fielders.find(item => item.position === position);
      if (!f || f.targetKind !== 'auto' || used.has(f.id) || state.excludedCatch.includes(f.id)) continue;
      used.add(f.id); tasks.set(f.id, {target, reason, assignment: 'backup'}); return;
    }
  };
  const cover = (name: keyof typeof bases, positions: PositionId[]) => {
    const manual = state.fielders.find(f => f.targetKind === 'manual' && !used.has(f.id) && distance(f.target, bases[name]) < .5);
    if (manual) { used.add(manual.id); return; }
    assign(positions, bases[name], `cover:${name}`);
  };
  // Reserve all four bags before a relay; manual control never causes a duplicate assignment.
  cover('home', ['C']); cover('third', ['3B']); cover('first', ['1B']);
  const relay: PositionId = base === 'third' || point.x < 0 ? 'SS' : '2B';
  cover('second', relay === 'SS' ? ['2B', 'SS'] : ['SS', '2B']);
  const target = bases[base];
  assign(relay === 'SS' ? ['SS', '2B'] : ['2B', 'SS'],
    vec2((target.x + point.x) / 2, (target.y + point.y) / 2), `relay:${base}`);
  const behind = (bag: Vec2, gap: number) => {
    const dx = bag.x - point.x, dy = bag.y - point.y, length = Math.hypot(dx, dy);
    return length > 1e-6 ? vec2(bag.x + dx / length * gap, bag.y + dy / length * gap) : bag;
  };
  assign(['P'], behind(target, 10), `backup:${base}`);
  // Spare outfielders retain depth; only the designated pitcher protects the predicted receiving line.
  for (const position of ['LF','CF','RF'] as const) assign([position],outfieldSupportPoint(state.field,position),'support:outfield');
  // Do not let the old generic second-base planner reclaim an unfilled specialist task.
  for (const f of state.fielders) {
    if (f.targetKind === 'auto' && !used.has(f.id)) {
      tasks.set(f.id, {target: fielderPositionAt(f, state.time), reason: 'hold:team', assignment: 'none'});
    }
  }
  return tasks;
}


/** Deep-ball training preset: lead relay plus an 8m trailing safety, not a mandatory extra throw. */
export function doubleRelayTasks(state: AdvanceState, point: Vec2, primaryId: string | null, protectorId: string | null) {
  const tasks = new Map<string, Task>();
  const bases = baseCoordinates(state.field), base = outfieldReturnBase(state), bag = bases[base];
  const depth = Math.hypot(point.x, point.y), length = distance(point, bag);
  if (state.recovery || state.ballOwner || state.throw || !primaryId ||
      Math.abs(Math.atan2(point.x,point.y)) > Math.PI/4 + 1e-9 || depth < state.field.outfieldRadius * .8 || depth > state.field.outfieldRadius + 1e-6 || length < 45) return tasks;
  if (Math.abs(Math.atan2(point.x,point.y)) >= 35*Math.PI/180 - 1e-9) return lineRelayTasks(state,point,primaryId,protectorId);
  const available = (position: PositionId) => state.fielders.find(f => f.position === position && f.targetKind === 'auto' && !state.excludedCatch.includes(f.id));
  const lead = available(point.x < 0 ? 'SS' : '2B'), trail = available(point.x < 0 ? '2B' : 'SS');
  const freeOutfielders = state.fielders.filter(f => ['LF','CF','RF'].includes(f.position ?? '') && f.targetKind === 'auto' && f.id !== primaryId && f.id !== protectorId && !state.excludedCatch.includes(f.id)).sort((a,b)=>distance(fielderPositionAt(b,state.time),point)-distance(fielderPositionAt(a,state.time),point)||a.id.localeCompare(b.id));
  const spare = freeOutfielders[0];
  // Do not empty second for a double cut when a participating player is manually controlled/unavailable.
  if (!lead || !trail || !spare || state.fielders.some(f => f.targetKind === 'manual' && distance(f.target,bases.second)<.5)) return tasks;
  const set = (f: FielderBody | undefined, target: Vec2, reason: string) => {
    if (f) tasks.set(f.id, {target, reason, assignment: 'backup'});
  };
  const dx=(point.x-bag.x)/length, dy=(point.y-bag.y)/length;
  set(lead, vec2(bag.x+dx*length/2, bag.y+dy*length/2), `relay:lead:${base}`);
  set(trail, vec2(bag.x+dx*(length/2-8), bag.y+dy*(length/2-8)), `relay:trail:${base}`);
  set(spare, bases.second, 'cover:second');
  // At the wall there is no legal point behind the ball. Keep the other OF on the inside as protection.
  if (!protectorId) set(freeOutfielders[1], vec2(point.x*(depth-8)/depth,point.y*(depth-8)/depth), 'protect:wall');
  set(available('1B'), bases.first, 'cover:first');
  set(available('3B'), bases.third, 'cover:third');
  set(available('C'), bases.home, 'cover:home');
  set(available('P'), vec2(bag.x-dx*10, bag.y-dy*10), `backup:${base}`);
  return tasks;
}

/** Foul-line training variants. Failure returns no double cut, allowing the single-cut fallback. */
function lineRelayTasks(state: AdvanceState, point: Vec2, primaryId: string, protectorId: string | null) {
  const tasks = new Map<string, Task>(), bases = baseCoordinates(state.field);
  const base=outfieldReturnBase(state), bag=bases[base], right=point.x>=0, side=right?'right':'left';
  const available=(position:PositionId)=>state.fielders.find(f=>f.position===position&&f.targetKind==='auto'&&!state.excludedCatch.includes(f.id)&&f.id!==primaryId&&f.id!==protectorId);
  const lead=available(right?'2B':'SS');
  const trail=available(right&&base==='home'?'1B':right?'SS':'2B');
  const far=available(right?'LF':'RF');
  const second=available(right&&base==='home'?'SS':base==='home'?'RF':'1B');
  const first=available(base==='home'&&!right?'1B':right?'LF':'RF');
  // Every vacated bag has a distinct committed replacement; do not silently repurpose manual players.
  if(!lead||!trail||!far||!second||!first||new Set([lead.id,trail.id,second.id,first.id]).size!==4||
    state.fielders.some(f=>f.targetKind==='manual'&&(distance(f.target,bases.first)<.5||distance(f.target,bases.second)<.5))) return tasks;
  const set=(f:FielderBody|undefined,target:Vec2,reason:string)=>{if(f)tasks.set(f.id,{target,reason,assignment:'backup'});};
  // Place the relay line slightly inside fair territory at the exact foul line.
  const fairPoint=vec2(Math.sign(point.x)*Math.min(Math.abs(point.x),Math.max(0,point.y-2)),point.y);
  const length=distance(fairPoint,bag),dx=(fairPoint.x-bag.x)/length,dy=(fairPoint.y-bag.y)/length;
  set(lead,vec2((fairPoint.x+bag.x)/2,(fairPoint.y+bag.y)/2),`relay:lead:${side}:${base}`);
  set(trail,vec2(bag.x+dx*(length/2-8),bag.y+dy*(length/2-8)),`relay:trail:${side}:${base}`);
  set(second,bases.second,'cover:second');set(first,bases.first,'cover:first');
  set(available('3B'),bases.third,'cover:third');set(available('C'),bases.home,'cover:home');
  set(available('P'),vec2(bag.x-dx*10,bag.y-dy*10),`backup:${base}`);
  // Protect the ball from inside the field at the wall; otherwise preserve the existing CF protection.
  const protection=state.fielders.find(f=>f.id===protectorId&&f.targetKind==='auto'&&!state.excludedCatch.includes(f.id))??available('CF');
  if(protection&&!tasks.has(protection.id)&&protection.id!==primaryId){
    const radius=Math.hypot(point.x,point.y);
    if(radius+8>=state.field.outfieldRadius||Math.abs(Math.atan2(point.x,point.y))>43*Math.PI/180){
      set(protection,vec2(fairPoint.x*(radius-8)/radius,fairPoint.y*(radius-8)/radius),'protect:wall');
    }
  }
  return tasks;
}

/** A queued safety option is derived from saved roles, so loading a catch pause preserves it. */
export function doubleRelayOption(state: AdvanceState): FielderBody | undefined {
  if (!state.ballOwner || state.throw || state.recovery || state.pendingCatch) return undefined;
  const roles = state.fielders.filter(f => f.targetKind === 'auto' && f.id !== state.ballOwner);
  return roles.find(f => f.reason?.startsWith('relay:lead:')) ?? roles.find(f => f.reason?.startsWith('relay:trail:'));
}

/** Reconsider an uncommitted outfield return after runner intentions change. Never redirect an in-flight throw. */
export function refreshHeldOutfieldDefense(state:AdvanceState):AdvanceState {
 if(!state.autoRun||!state.ballOwner||state.throw||state.receivedThrow||state.recovery)return state;
 const owner=state.fielders.find(f=>f.id===state.ballOwner);if(!owner||!['LF','CF','RF'].includes(owner.position??''))return state;
 const base=outfieldReturnBase(state),existing=state.fielders.filter(f=>f.reason?.startsWith('relay:'));
 if(existing.length===0||existing.every(f=>f.reason?.endsWith(':'+base)))return state;
 const point=fielderPositionAt(owner,state.time),protector=state.fielders.find(f=>f.reason?.startsWith('protect:'))?.id??null;
 const tasks=outfieldThreatTasks({...state,ballOwner:null},point,owner.id,protector);
 if(!tasks.size&&base==='second'){
  const b=baseCoordinates(state.field),relay=state.fielders.find(f=>f.position===(point.x<0?'SS':'2B')),cover=state.fielders.find(f=>f.position===(point.x<0?'2B':'SS'));
  if(!relay||!cover||relay.targetKind!=='auto'||cover.targetKind!=='auto')return state;
  tasks.set(relay.id,{target:{x:(point.x+b.second.x)/2,y:(point.y+b.second.y)/2},assignment:'backup',reason:'relay:second'});
  tasks.set(cover.id,{target:b.second,assignment:'backup',reason:'cover:second'});
  const pitcher=state.fielders.find(f=>f.position==='P'),d=distance(point,b.second);
  if(pitcher&&d>0)tasks.set(pitcher.id,{target:{x:b.second.x+(b.second.x-point.x)*10/d,y:b.second.y+(b.second.y-point.y)*10/d},assignment:'backup',reason:'backup:second'});
 }
 const fielders=state.fielders.map(f=>{const task=tasks.get(f.id);if(!task||f.targetKind!=='auto'||f.id===owner.id)return f;const changed=distance(f.target,task.target)>.001;return {...f,...task,...(changed?{startPosition:fielderPositionAt(f,state.time),startTime:state.time,movementRevision:f.movementRevision+1}:{})};});
 return {...state,fielders};
}

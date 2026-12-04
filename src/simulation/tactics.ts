import {refreshHeldOutfieldDefense} from './outfieldDefense';
import {outfieldSupportPoint} from './outfieldSupport';
import { outfieldThreatTasks } from './outfieldDefense';
// 内外野自动追球、责任分工与补位（docs/SIMULATION.md §6）
//
// 责任区（角度，从 +y 朝 +x 为正）：LF [-45°, 0°]、CF [-30°, 30°]、RF [0°, 45°]，互相重叠。
// 自动分配：只在责任区候选里按"预计可处理时间"选主接（= max(守备到位时间, 球到位时间)），
// 同时间用稳定 id；用户指定（primaryOverride）优先。
// 补位目标：处理点朝该位置支援的垒包方向偏移 BACKUP_OFFSET_M（具名训练预设），
// 不落在球路上；所有移动都从实际位置、实际时刻开始，不瞬移。
// 自动规划更新不写指令日志：保持实体 id 与 commandId 不变，只换 startPosition/startTime/target。

import type { PositionId } from '../types';
import { ballStateAt, ballStopTime, ballTouchdownTime, clampRollToField } from './ball';
import {
  commit,
  createFielderBody,
  fielderPositionAt,
  runnerPositionAt,
  nextCommandId,
  type AdvanceState,
  type FielderBody,
} from './advance';
import { baseCoordinates, distance, vec2, type FieldGeometry, type Vec2 } from '../domain/geometry';

export type OutfieldPosition = 'LF' | 'CF' | 'RF';

/** 外野责任区（弧度，闭区间，允许重叠）。 */
export const OUTFIELD_ZONES: Record<OutfieldPosition, readonly [number, number]> = {
  LF: [-Math.PI / 4, 0],
  CF: [-Math.PI / 6, Math.PI / 6],
  RF: [0, Math.PI / 4],
};

/** 补位距离（具名训练预设，规范未固定，可按球队样例校准）。 */
export const BACKUP_OFFSET_M = 12;

/** 每个外野位置支援的垒包（坐标来自 baseCoordinates(state.field)）。 */
const SUPPORT_BASE_NAME: Record<OutfieldPosition, 'third' | 'second' | 'first'> = {
  LF: 'third',
  CF: 'second',
  RF: 'first',
};

const TARGET_EPSILON = 1e-3;
const INTERCEPT_STEP = 0.02;

export function isOutfieldPosition(position: PositionId | undefined): position is OutfieldPosition {
  return position === 'LF' || position === 'CF' || position === 'RF';
}

function isInfielder(f:FielderBody){return f.position!==undefined&&['P','C','1B','2B','3B','SS'].includes(f.position);}
function eligibleAuto(state:AdvanceState){return state.fielders.filter(f=>f.targetKind==='auto'&&!state.excludedCatch.includes(f.id));}

export interface HandlingPoint {
  readonly point: Vec2;
  /** 球到达该点（或可处理）的绝对时刻。 */
  readonly ballTime: number;
  readonly kind: 'fly' | 'ground';
}

/** 预计处理点：内野高飞优先取可达的低空接球点，外野高飞取落点；滚地球取自动守备可拦截点，拦不到则取停止点。 */
export function predictedHandlingPoint(state: AdvanceState): HandlingPoint | null {
  const ball = state.ball;
  if (!ball || state.ballOwner) return null;

  // 漏接恢复：处理者直接追这记球的实际停止点（仍按速度移动、按真实接触取球），
  // 不用“任何守备最早可达点”冒充当前处理者的拦截点。
  if (state.recovery) {
    const stopTime = ballStopTime(ball);
    return { point: ballStateAt(ball, stopTime).position, ballTime: stopTime, kind: 'ground' };
  }

  const touchdown = ballTouchdownTime(ball);
  if (ball.flight && state.time < touchdown) {
    const landing = ball.flight.landing;
    if (!landing) return null;
    // For shallow flies, target a reachable point below catch height before touchdown.
    if(Math.hypot(landing.position.x,landing.position.y)<=state.field.infieldRadius){
      const inner=eligibleAuto(state).filter(isInfielder);
      for(let t=state.time+INTERCEPT_STEP;t<touchdown-1e-6;t+=INTERCEPT_STEP){
        const sample=ballStateAt(ball,t),p=sample.position;
        if(sample.height<=state.catchConfig.maxHeight&&inner.some(f=>travelTime(f,p,state.time)<=t-state.time+1e-9))return {point:vec2(p.x,p.y),ballTime:t,kind:'fly'};
      }
    }
    return { point: vec2(landing.position.x, landing.position.y), ballTime: touchdown, kind: 'fly' };
  }

  const groundBall = ball.roll ? { ...ball, roll: clampRollToField(ball.roll, state.field) } : ball;
  const stopTime = ballStopTime(groundBall);
  const now = state.time;
  if (now >= stopTime) {
    return { point: ballStateAt(groundBall, stopTime).position, ballTime: stopTime, kind: 'ground' };
  }

  const fielders = eligibleAuto(state);
  for (let time = now + INTERCEPT_STEP; time <= stopTime; time += INTERCEPT_STEP) {
    const sample = ballStateAt(groundBall, time);
    // 弹跳高于可接高度时不是可拦截点；等它落到可接高度再比较。
    if (sample.height > state.catchConfig.maxHeight + 1e-9) continue;
    const point = sample.position;
    const reachable = fielders.some(
      (fielder) => travelTime(fielder, point, now) <= time - now + 1e-9,
    );
    if (reachable) return { point, ballTime: time, kind: sample.height > 1e-6 ? 'fly' : 'ground' };
  }
  return { point: ballStateAt(groundBall, stopTime).position, ballTime: stopTime, kind: 'ground' };
}

/**
 * 预计可处理时间：以"守备到位所需时间"为主，赶不上球则为不可行（加大惩罚）。
 * 不用当前位置距离直接比较，也不用 max(到位, 球到) 抹平差异。
 */
export function handleTime(fielder: FielderBody, handling: HandlingPoint, now: number): number {
  const travel = travelTime(fielder, handling.point, now);
  const slack = Math.max(0, handling.ballTime - now);
  return travel <= slack + 1e-9 ? travel : 1e6 + travel;
}

/**
 * 自动规划：内野浅区优选可处理的自动内野手；外野维持责任区主接/补位。
 * 不修改 manual 目标；不改 commandId；只在目标或角色变化时更新。
 */
export function planFielders(state: AdvanceState, atTime = state.time): AdvanceState {
  // 传球期间不做击球阶段的追球规划：非参与守备保留既定移动，不隐式产生传球补位。
  if (state.throw) return state;
  const fake=state.buntDefense?.play==='fakeHit'||state.buntDefense?.play==='fakeTake';
  const freeFakeHit=state.buntDefense?.play==='fakeHit'&&!state.ballOwner;
  const taking=state.buntDefense?.play==='fakeTake'&&!state.ball?.throwPlan;
  if(fake&&(freeFakeHit||taking)&&atTime < (state.ball?.startTime??0)+(state.buntDefense?.readDelay??0)-1e-9)return planFakeMisread({...state,time:atTime});
  if(taking)return planFakeTake({...state,time:atTime});
  if(state.pitch)return state;
  if(state.ballOwner)return refreshHeldOutfieldDefense({...state,time:atTime});
  const handling = predictedHandlingPoint({ ...state, time: atTime });
  if (!handling) return state;

  const candidates = state.fielders.filter(
    (item) => isOutfieldPosition(item.position) && item.targetKind === 'auto' && !state.excludedCatch.includes(item.id),
  );
  // 无自动候选时，恢复阶段仍需给手工目标的处理者标注状态
  const infieldAuto = state.fielders.filter((item) =>
    isInfielder(item) && item.targetKind === 'auto',
  ).length;
  if (candidates.length === 0 && infieldAuto === 0 && !state.recovery) return state;

  const bearing = Math.atan2(handling.point.x, handling.point.y);
  const zoneCandidates = candidates.filter((item) => inZone(item.position as OutfieldPosition, bearing));

  const scored = zoneCandidates
    .map((fielder) => ({ fielder, time: handleTime(fielder, handling, atTime) }))
    .sort((left, right) =>
      left.time !== right.time
        ? left.time - right.time
        : left.fielder.id < right.fielder.id
          ? -1
          : 1,
    );

  const previousPrimary = state.fielders.find(
    (item) => isOutfieldPosition(item.position) && item.targetKind === 'auto' && item.assignment === 'primary',
  )?.id ?? null;
  // 阶段优先级：恢复处理者 > 用户主接指定 > 保持上一主接（防保护者接近导致互换）> 自动按时长
  let primary = scored.length > 0 ? scored[0].fielder : null;
  if (state.recovery) {
    const handler = state.fielders.find((item) => item.id === state.recovery!.handlerId);
    if (handler && isOutfieldPosition(handler.position) && handler.targetKind === 'auto') {
      primary = handler;
    }
  } else if (state.primaryOverride) {
    const forced = candidates.find((item) => item.id === state.primaryOverride);
    if (forced) primary = forced;
  } else if (previousPrimary && zoneCandidates.some((item) => item.id === previousPrimary)) {
    primary = candidates.find((item) => item.id === previousPrimary) ?? primary;
  }

  const shallow = Math.hypot(handling.point.x, handling.point.y) <= state.field.infieldRadius;
  const infieldCanHandle = state.fielders.some(f => !isOutfieldPosition(f.position) && !state.excludedCatch.includes(f.id) && distance(fielderPositionAt(f, atTime), handling.point) <= state.catchConfig.radius);
  // 地滚球：内野手在途中可先于外野手接触时，内野手主接；不要求先跑到最终停止点。
  // 比较的是到“可拦截点”的实际到达时刻（handleTime），不是各自终点距离。
  const innerRanked = eligibleAuto(state)
    .filter(isInfielder)
    .filter((fielder) => !buntActive(state) || ['P', 'C', '1B', '3B'].includes(fielder.position!))
    .map((f) => ({ f, time: handleTime(f, handling, atTime) }))
    .sort((a, b) => (a.time !== b.time ? a.time - b.time : a.f.id.localeCompare(b.f.id)));
  const bestInner = innerRanked.filter((item) => item.time < 1e6)[0] ?? null;
  const bestOuter = scored[0] ?? null;
  const bouncedOrGround =
    handling.kind === 'ground' ||
    (state.ball !== null && atTime >= ballTouchdownTime(state.ball) - 1e-9);
  const groundIntercept =
    bouncedOrGround &&
    !buntActive(state) &&
    !state.recovery &&
    !state.primaryOverride &&
    bestInner !== null &&
    (bestOuter === null || bestInner.time <= bestOuter.time + 1e-9);
  if ((shallow || groundIntercept) && infieldCanHandle && !state.recovery) primary = null;
  let innerPrimary:FielderBody|null=null;
  if ((shallow || groundIntercept) && !state.recovery && !state.primaryOverride){
    if (groundIntercept && bestInner) {
      innerPrimary = bestInner.f;
      primary = null;
    } else {
      const ranked=innerRanked.filter(item=>!buntActive(state)||['P','C','1B','3B'].includes(item.f.position!));
      const previous=ranked.find(item=>item.f.assignment==='primary');
      const protectThird=buntActive(state)&&!wheelActive(state)&&state.buntDefense!.outs<2&&state.buntDefense!.occupied.includes('second');
      const pitcher=ranked.find(item=>item.f.position==='P');
      const best=protectThird&&ranked[0]?.f.position==='3B'&&pitcher?pitcher:previous??ranked[0];
      if(best&&(!primary||best.time<=handleTime(primary,handling,atTime))){innerPrimary=best.f;primary=null;}
    }
  }
  let protectorId: string | null = null;
  if (primary && !state.recovery) {
    if (primary.position === 'LF' || primary.position === 'RF') {
      const cf = candidates.find((item) => item.position === 'CF');
      if (cf) protectorId = cf.id;
    } else if (primary.position === 'CF') {
      const protectPoint = protectionPoint(handling.point, state.field);
      if (protectPoint) {
        const wings = candidates.filter((item) => item.position === 'LF' || item.position === 'RF');
        const scoredWings = wings
          .map((item) => ({ item, time: travelTime(item, protectPoint, atTime) }))
          .sort((a, b) => a.time !== b.time ? a.time - b.time : a.item.id < b.item.id ? -1 : 1);
        protectorId = scoredWings[0]?.item.id ?? null;
      }
    }
  }

  const teamState = {...state,time:atTime};
  let teamPlan = buntDefenseTasks(teamState,handling,innerPrimary);
  if(!teamPlan.size)teamPlan = secondBaseFlyDefense(teamState, handling, innerPrimary ?? primary);
  if (!teamPlan.size) teamPlan = infieldTeamDefense(teamState, handling, innerPrimary);
  // 内野手已主接地滚球时，不再套用外野回传预案（那会把 2B 拉回二垒、让 RF 接）。
  if (!shallow && !state.recovery && !innerPrimary) teamPlan = outfieldThreatTasks(teamState, handling.point, primary?.id ?? null, protectorId);
  let updates = 0;
  const bases = baseCoordinates(state.field);
  const fielders = state.fielders.map((fielder) => {
    // 已实际接触/控球：拾球者锁定在原位完成收稳，网格重规划不得再让他追球。
    if (state.recovery?.contactAt !== undefined && fielder.id === state.recovery.handlerId) {
      return fielder;
    }
    // 传球参与者的既定动作由指令锁定，自动规划不得覆盖
    if (state.throw && (fielder.id === state.throw.throwerId || fielder.id === state.throw.receiverId)) {
      return fielder;
    }
    const task = teamPlan.get(fielder.id);
    if (task && fielder.targetKind === 'auto') {
      const changed = distance(fielder.target, task.target) > TARGET_EPSILON;
      if (!changed && fielder.reason === task.reason && fielder.assignment === task.assignment) return fielder;
      updates++;
      return {...fielder, ...task, ...(changed ? {
        startPosition: fielderPositionAt(fielder, atTime), startTime: atTime,
        movementRevision: fielder.movementRevision + 1,
      } : {})};
    }
    // Outfield free ball: retain the relay pair and protect the remaining bases in advance.
    if(!shallow && !state.recovery && fielder.targetKind==='auto' && ['1B','3B','C','P'].includes(fielder.position??'')){
      const dx=bases.second.x-handling.point.x,dy=bases.second.y-handling.point.y,d=Math.hypot(dx,dy);
      const target=fielder.position==='1B'?bases.first:fielder.position==='3B'?bases.third:fielder.position==='C'?bases.home:
        d>1e-6?vec2(bases.second.x+dx/d*10,bases.second.y+dy/d*10):fielderPositionAt(fielder,atTime);
      const reason=fielder.position==='1B'?'cover:first':fielder.position==='3B'?'cover:third':fielder.position==='C'?'cover:home':'backup:second';
      const changed=distance(fielder.target,target)>TARGET_EPSILON;
      if(!changed&&fielder.reason===reason&&fielder.assignment==='backup')return fielder;
      updates++;return {...fielder,target,reason,assignment:'backup' as const,...(changed?{startPosition:fielderPositionAt(fielder,atTime),startTime:atTime,movementRevision:fielder.movementRevision+1}:{})};
    }
    if(isInfielder(fielder)&&fielder.targetKind==='auto'&&!state.recovery&&shallow){
      const chosen=fielder.id===innerPrimary?.id;
      const stale=fielder.assignment==='primary'||fielder.reason?.startsWith('relay:')||fielder.reason==='cover:second';
      if(!chosen&&!stale)return fielder;
      const point=fielderPositionAt(fielder,atTime),target=chosen?handling.point:point;
      const reason=chosen?`primary:${handling.kind}`:'hold:infield';
      const assignment=chosen?'primary' as const:'none' as const;
      const changed=distance(fielder.target,target)>TARGET_EPSILON;
      if(!changed&&fielder.reason===reason&&fielder.assignment===assignment)return fielder;
      updates++;
      return {...fielder,assignment,reason,...(changed?{startPosition:point,startTime:atTime,target,movementRevision:fielder.movementRevision+1}:{})};
    }
    // A former shallow-ball chaser must not retain a stale pursuit target after the ball passes through.
    if(isInfielder(fielder)&&fielder.targetKind==='auto'&&!state.recovery&&!shallow&&fielder.id!==innerPrimary?.id&&(fielder.assignment==='primary'||fielder.reason==='protect:near')&&!['2B','SS'].includes(fielder.position!)){
      const point=fielderPositionAt(fielder,atTime);updates++;return {...fielder,startPosition:point,startTime:atTime,target:point,assignment:'none' as const,reason:'hold:infield',movementRevision:fielder.movementRevision+1};
    }
    if (
      (fielder.position === '2B' || fielder.position === 'SS') &&
      fielder.targetKind === 'auto' &&
      !state.recovery
    ) {
      // 自由击球、预计处理点在外野：2B/SS 提前守二垒/接应（训练预设，非唯一战术）。
      const pointRadius = Math.hypot(handling.point.x, handling.point.y);
      if (pointRadius <= state.field.infieldRadius + 1e-9) return fielder;
      const coverPosition = handling.point.x < 0 ? '2B' : 'SS';
      const isCover = fielder.position === coverPosition;
      const target = isCover
        ? bases.second
        : relayPoint(bases.second, handling.point);
      const reason = isCover ? 'cover:second' : 'relay:second';
      const targetChanged = distance(fielder.target, target) > TARGET_EPSILON;
      const roleChanged = fielder.assignment !== 'backup' || fielder.reason !== reason;
      if (!targetChanged && !roleChanged) return fielder;
      updates += 1;
      if (!targetChanged) {
        return { ...fielder, assignment: 'backup' as const, reason };
      }
      return {
        ...fielder,
        startPosition: fielderPositionAt(fielder, atTime),
        startTime: atTime,
        target,
        assignment: 'backup' as const,
        reason,
        movementRevision: fielder.movementRevision + 1,
      };
    }
    if (!isOutfieldPosition(fielder.position) || fielder.targetKind !== 'auto') {
      // 恢复处理者若是手工目标：明确标注，不悄悄改派补位
      if (state.recovery && fielder.id === state.recovery.handlerId && fielder.targetKind === 'manual') {
        if (fielder.assignment === 'none' && fielder.reason === 'recovery:manual-target') {
          return fielder;
        }
        updates += 1;
        return { ...fielder, assignment: 'none' as const, reason: 'recovery:manual-target' };
      }
      return fielder;
    }

    const isPrimary = primary !== null && fielder.id === primary.id;
    let assignment: 'primary' | 'backup' | 'none' = isPrimary ? 'primary' : 'backup';
    let target: Vec2;
    let reason: string;
    if (isPrimary) {
      target = handling.point;
      reason = `primary:${handling.kind}`;
    } else if (fielder.id === protectorId) {
      const protect = deepProtectionPoint(handling.point, state.field, fielderPositionAt(fielder, atTime));
      if (!protect) {
        const position = fielderPositionAt(fielder, atTime);
        if (fielder.reason === 'hold:outfield' && distance(fielder.target, position) <= 1e-6) return fielder;
        return {
          ...fielder,
          startPosition: position,
          startTime: atTime,
          target: position,
          assignment: 'none' as const,
          reason: 'hold:outfield',
          movementRevision: fielder.movementRevision + 1,
        };
      }
      target = protect;
      assignment = 'backup';
      reason = 'protect:fly';
    } else {
      const position = fielderPositionAt(fielder, atTime);
      if (fielder.reason === 'hold:outfield' && distance(fielder.target, position) <= 1e-6) return fielder;
      target = position;
      assignment = 'none';
      reason = 'hold:outfield';
    }

    const targetChanged = distance(fielder.target, target) > TARGET_EPSILON;
    const roleChanged = fielder.assignment !== assignment || fielder.reason !== reason;

    if (!targetChanged && !roleChanged) {
      return fielder;
    }

    updates += 1;
    if (!targetChanged) {
      // 只改角色说明：不重启运动、不增加移动版本
      return { ...fielder, assignment, reason };
    }

    return {
      ...fielder,
      startPosition: fielderPositionAt(fielder, atTime),
      startTime: atTime,
      target,
      assignment,
      reason,
      movementRevision: fielder.movementRevision + 1,
    };
  });

  if (updates === 0) return state;
  return { ...state, fielders, planUpdates: state.planUpdates + updates };
}

/** Second-base pop-up training preset, including its subsequent loose-ball phase.
 * Assign responsibility before the miss. Manual assignments always win.
 * Distances are coaching presets, not calibrated measurements or league rules.
 */
export function isSecondBaseFly(state: AdvanceState): boolean {
  const flight = state.ball?.flight;
  if (!flight?.landing || state.ball?.throwPlan) return false;
  const p = flight.landing.position;
  return Math.hypot(p.x,p.y) <= state.field.infieldRadius &&
    distance(p,baseCoordinates(state.field).second) <= 14 &&
    flight.samples.some(sample => sample.position.z >= 6);
}

function secondBaseFlyDefense(state: AdvanceState, handling: HandlingPoint, primary: FielderBody | null) {
  type Task = Pick<FielderBody, 'target' | 'assignment' | 'reason'>;
  const tasks = new Map<string, Task>();
  const bases = baseCoordinates(state.field);
  if (!isSecondBaseFly(state) || !primary || state.recovery ||
      Math.hypot(handling.point.x,handling.point.y)>state.field.infieldRadius) return tasks;
  const byPosition = (position: PositionId) => state.fielders.find(f => f.position === position);
  const assign = (position: PositionId, target: Vec2, reason: string) => {
    const f = byPosition(position);
    if (f && f.id !== primary.id && f.targetKind === 'auto') tasks.set(f.id, {target, reason, assignment:'backup'});
  };
  // Behind a receiving base on the incoming throw line (separate from covering the bag).
  const behind = (base: Vec2, gap: number) => {
    const dx=base.x-handling.point.x, dy=base.y-handling.point.y, d=Math.hypot(dx,dy);
    return d>1e-6 ? vec2(base.x+dx/d*gap,base.y+dy/d*gap) : vec2(base.x,base.y+gap);
  };
  // With automatic outs disabled the real path/history still supplies the runner's origin.
  const homeThreat = state.runners.some(r => {
    const path = r.traveledSegments[0]?.path ?? r.path;
    const origin = path.pointAt(0), current = runnerPositionAt(r,state.time);
    return distance(origin,bases.second)<.2 || distance(origin,bases.third)<.2 || current.x < -1;
  });
  assign('1B', bases.first, 'cover:first');
  assign('3B', bases.third, 'cover:third');
  // The other middle infielder covers second; the pitcher provides close protection.
  const middle = primary.position === 'SS' ? '2B' : 'SS';
  assign(middle, bases.second, 'cover:second');
  const otherMiddle = middle === 'SS' ? '2B' : 'SS';
  const depth = Math.max(1,Math.hypot(handling.point.x,handling.point.y));
  const near = vec2(handling.point.x-6*handling.point.x/depth,handling.point.y-6*handling.point.y/depth);
  assign(otherMiddle, vec2(handling.point.x+6,handling.point.y), 'protect:near');
  const first = byPosition('1B');
  const firstUnavailable = first?.id === primary.id || !first ||
    (first.targetKind === 'manual' && distance(first.target,bases.first)>.5);
  assign('P', firstUnavailable ? bases.first : near, firstUnavailable ? 'cover:first' : 'protect:near');
  assign('C', homeThreat ? bases.home : behind(bases.first,6), homeThreat ? 'cover:home' : 'backup:first');
  const cf = byPosition('CF');
  if(cf) assign('CF', deepProtectionPoint(handling.point,state.field,fielderPositionAt(cf,state.time)) ?? cf.target, 'protect:fly');
  assign('LF',outfieldSupportPoint(state.field,'LF'),'backup:third');
  assign('RF',outfieldSupportPoint(state.field,'RF'),'backup:first');
  tasks.set(primary.id,{target:handling.point,assignment:'primary',reason:`primary:${handling.kind}`});
  return tasks;
}

/** General infield preset: cover vacated bases before assigning spare protection.
 * Each automatic player receives at most one task. Manual targets are not overridden.
 */
function infieldTeamDefense(state: AdvanceState, handling: HandlingPoint, primary: FielderBody | null) {
  type Task = Pick<FielderBody, 'target' | 'assignment' | 'reason'>;
  const tasks = new Map<string, Task>();
  if (!primary || state.recovery || (!isInfielder(primary) && Math.hypot(handling.point.x,handling.point.y)>state.field.infieldRadius)) return tasks;
  const bases = baseCoordinates(state.field);
  const used = new Set([primary.id]);
  const get = (position: PositionId) => state.fielders.find(f=>f.position===position);
  const assign = (position: PositionId, target: Vec2, reason: string) => {
    const f=get(position);
    if(!f || f.targetKind!=='auto' || used.has(f.id)) return false;
    used.add(f.id);tasks.set(f.id,{target,reason,assignment:'backup'});return true;
  };
  const cover = (base: 'home'|'first'|'second'|'third', choices: PositionId[]) => {
    // A manual commitment to this bag already supplies coverage, without taking it over.
    const manual=state.fielders.find(f=>f.targetKind==='manual'&&!used.has(f.id)&&distance(f.target,bases[base])<.5);
    if(manual){used.add(manual.id);return;}
    for(const position of choices)if(assign(position,bases[base],`cover:${base}`))return;
  };
  const behind = (base: Vec2, gap: number) => {
    const dx=base.x-handling.point.x,dy=base.y-handling.point.y,d=Math.hypot(dx,dy);
    return d>1e-6?vec2(base.x+dx/d*gap,base.y+dy/d*gap):vec2(base.x,base.y+gap);
  };
  const homeThreat=state.runners.some(r=>{
    const origin=(r.traveledSegments[0]?.path??r.path).pointAt(0);
    return distance(origin,bases.second)<.2||distance(origin,bases.third)<.2||runnerPositionAt(r,state.time).x < -1;
  });
  if(homeThreat || primary.position==='C')cover('home',['C','P','1B','3B']);
  cover('first',['1B','P','2B','SS']);
  cover('third',['3B','SS','P','2B']);
  cover('second',handling.point.x<0?['2B','SS','P']:['SS','2B','P']);
  const radius=Math.max(1,Math.hypot(handling.point.x,handling.point.y));
  const near=vec2(handling.point.x-6*handling.point.x/radius,handling.point.y-6*handling.point.y/radius);
  assign('P',near,'protect:near');
  assign('C',behind(bases.first,6),'backup:first');
  // Any spare middle infielder protects laterally instead of joining the primary's exact point.
  assign('SS',vec2(handling.point.x-6,handling.point.y),'protect:near');
  assign('2B',vec2(handling.point.x+6,handling.point.y),'protect:near');
  const angle=Math.atan2(handling.point.x,handling.point.y);
  const protector: OutfieldPosition=angle < -Math.PI/12?'LF':angle>Math.PI/12?'RF':'CF';
  const f=get(protector);
  if(f){const target=deepProtectionPoint(handling.point,state.field,fielderPositionAt(f,state.time));if(target)assign(protector,target,'protect:fly');}
  assign('CF',outfieldSupportPoint(state.field,'CF'),'backup:second');
  assign('LF',outfieldSupportPoint(state.field,'LF'),'backup:third');
  assign('RF',outfieldSupportPoint(state.field,'RF'),'backup:first');
  tasks.set(primary.id,{target:handling.point,assignment:'primary',reason:`primary:${handling.kind}`});
  return tasks;
}

/** Automatic support arrivals should not interrupt an active infield fielding play. */
export function hasInfieldTeamPlan(state: AdvanceState): boolean {
  return !state.ballOwner && state.fielders.some(f=>isInfielder(f)&&f.targetKind==='auto'&&f.assignment==='primary') &&
    state.fielders.some(f=>f.targetKind==='auto' && (f.reason?.startsWith('cover:') || f.reason==='protect:near'));
}

function wheelActive(state:AdvanceState):boolean{return state.buntDefense?.play==='wheel'&&state.buntDefense.outs<2&&state.buntDefense.occupied.includes('second')&&!state.buntDefense.occupied.includes('third');}
function buntActive(state:AdvanceState):boolean{
 return Boolean(state.buntDefense && !['fakeHit','fakeTake'].includes(state.buntDefense.play??'') && state.ball && !state.ball.throwPlan &&
   (state.ball.flight ? Math.hypot(state.ball.flight.samples[0].velocity.x,state.ball.flight.samples[0].velocity.y)<=15 && state.ball.flight.samples.every(s=>s.position.z<=4) : state.ball.roll.initialSpeed<=15));
}
function buntDefenseTasks(state:AdvanceState,handling:HandlingPoint,primary:FielderBody|null){
 const tasks=new Map<string,Pick<FielderBody,'target'|'assignment'|'reason'>>();
 if(!buntActive(state)||!primary||state.recovery||Math.hypot(handling.point.x,handling.point.y)>state.field.infieldRadius)return tasks;
 const bases=baseCoordinates(state.field),used=new Set([primary.id]);
 const assign=(positions:PositionId[],target:Vec2,reason:string)=>{for(const pos of positions){const f=state.fielders.find(f=>f.position===pos);if(f&&f.targetKind==='auto'&&!used.has(f.id)){used.add(f.id);tasks.set(f.id,{target,reason,assignment:'backup'});return;}}};
 const cover=(base:'first'|'second'|'third'|'home',positions:PositionId[])=>{
  const manual=state.fielders.find(f=>f.targetKind==='manual'&&!used.has(f.id)&&distance(f.target,bases[base])<.5);
  if(manual){used.add(manual.id);return;}assign(positions,bases[base],`cover:${base}`);
 };
 const homeThreat=state.buntDefense!.occupied.includes('third');
 if(homeThreat||primary.position==='C')cover('home',['C','P','1B']);
 cover('first',['2B','1B','P']);
 // Preserve the lead base with <2 outs. With two outs keep the standard second-base coverage first.
 if(wheelActive(state)){cover('third',['SS','P']);cover('second',['CF']);assign(['3B'],vec2(handling.point.x-3,handling.point.y+2),'protect:near');}
 else if(state.buntDefense!.outs<2&&state.buntDefense!.occupied.includes('second')){
  cover('third',['3B','SS','P']);cover('second',['SS','P']);
 }else{cover('second',['SS','P']);cover('third',['3B','P']);}
 assign(['1B'],vec2(handling.point.x+3,handling.point.y+2),'protect:near');
 assign(['P'],vec2(handling.point.x-3,handling.point.y+2),'protect:near');
 if(!homeThreat)cover('home',['C']);
 const protector:OutfieldPosition=handling.point.x < -3?'LF':handling.point.x>3?'RF':'CF';
 const f=state.fielders.find(f=>f.position===protector);if(f){const point=deepProtectionPoint(handling.point,state.field,fielderPositionAt(f,state.time));if(point)assign([protector],point,'protect:fly');}
 for(const [pos,base] of [['LF','third'],['CF','second'],['RF','first']] as const){const p=bases[base],d=distance(p,handling.point);if(d>1e-6)assign([pos],outfieldSupportPoint(state.field,pos),`backup:${base}`);}
 tasks.set(primary.id,{target:handling.point,assignment:'primary',reason:`primary:${handling.kind}`});return tasks;
}

/** Deterministic misread: corners charge a presumed short bunt; no omniscient flight target. */
function planFakeMisread(state:AdvanceState):AdvanceState{
 const bases=baseCoordinates(state.field),scale=state.field.baseDistance/27.432;
 const tasks:Partial<Record<PositionId,{target:Vec2;reason:string}>>={
  '1B':{target:vec2(5*scale,7*scale),reason:'read:charge'},
  '3B':{target:vec2(-5*scale,7*scale),reason:'read:charge'},
  '2B':{target:bases.first,reason:'cover:first'},
  'SS':{target:bases.second,reason:'cover:second'},
 };
 if(!state.pitch&&!state.ballOwner)tasks.P={target:vec2(0,8*scale),reason:'read:charge'};
 let updates=0;const fielders=state.fielders.map(f=>{
  const task=f.position?tasks[f.position]:undefined;if(!task||f.targetKind!=='auto')return f;
  const changed=distance(f.target,task.target)>TARGET_EPSILON;
  if(!changed&&f.reason===task.reason&&f.assignment==='backup')return f;
  updates++;return {...f,...task,assignment:'backup' as const,...(changed?{startPosition:fielderPositionAt(f,state.time),startTime:state.time,movementRevision:f.movementRevision+1}:{})};
 });return updates?{...state,fielders,planUpdates:state.planUpdates+updates}:state;
}

/** A shown bunt with no contact uses the pitch clock; P/C remain locked by the pitch. */
function planFakeTake(state:AdvanceState):AdvanceState{
 const bases=baseCoordinates(state.field);
 const toThird=state.runners.some(r=>r.command==='run'&&distance(r.path.pointAt(r.limitProgress),bases.third)<.5);
 const tasks:Partial<Record<PositionId,{target:Vec2;reason:string}>>={
  '1B':{target:bases.first,reason:'cover:first'},
  '3B':{target:bases.third,reason:'cover:third'},
  'SS':{target:bases.second,reason:'cover:second'},
  '2B':{target:vec2(bases.first.x+6,bases.first.y+6),reason:'backup:first'},
  'LF':{target:vec2(bases.third.x-10,bases.third.y+10),reason:'backup:third'},
  'CF':{target:vec2(0,bases.second.y+14),reason:'backup:second'},
  'RF':{target:vec2(bases.first.x+10,bases.first.y+10),reason:'backup:first'},
 };
 if(toThird){tasks.SS={target:bases.third,reason:'cover:third'};tasks['3B']={target:vec2(bases.third.x-6,bases.third.y+6),reason:'backup:third'};tasks['2B']={target:bases.second,reason:'cover:second'};}
 let updates=0;const fielders=state.fielders.map(f=>{
  const task=f.position?tasks[f.position]:undefined;if(!task||f.targetKind!=='auto')return f;
  const changed=distance(f.target,task.target)>TARGET_EPSILON;
  if(!changed&&f.reason===task.reason&&f.assignment==='backup')return f;
  updates++;return {...f,...task,assignment:'backup' as const,...(changed?{startPosition:fielderPositionAt(f,state.time),startTime:state.time,movementRevision:f.movementRevision+1}:{})};
 });return updates?{...state,fielders,planUpdates:state.planUpdates+updates}:state;
}

/** 用户指定主接者（null 取消）。 */
export function setPrimaryOverride(state: AdvanceState, fielderId: string | null): AdvanceState {
  if (fielderId !== null) {
    const fielder = state.fielders.find((item) => item.id === fielderId);
    if (!fielder) throw new RangeError(`找不到守备：${fielderId}`);
    if (!isOutfieldPosition(fielder.position)) {
      throw new RangeError(`主接者必须是外野手：${fielderId}`);
    }
  }
  return { ...state, primaryOverride: fielderId };
}

/** 恢复期间更换处理者：不重置已累计的延迟。 */
export function setRecoveryHandler(state: AdvanceState, fielderId: string): AdvanceState {
  if (!state.recovery) throw new RangeError('当前没有外野恢复状态');
  if (state.recovery.contactAt !== undefined) {
    throw new RangeError('已实际接触/控球，拾球者锁定到拾球完成；不能再切换处理者');
  }
  const fielder = state.fielders.find((item) => item.id === fielderId);
  if (!fielder) throw new RangeError(`找不到守备：${fielderId}`);
  return { ...state, recovery: { ...state.recovery, handlerId: fielderId } };
}

/** 恢复已累计的模拟时间（暂停时不增加）。 */
export function recoveryElapsed(state: AdvanceState): number {
  if (!state.recovery) return 0;
  return Math.max(0, state.time - state.recovery.startedAt);
}

/** 二垒 → 预计处理点连线上的接应点：距二垒 min(18 m, 距离/2)，训练预设。 */
export function relayPoint(second: Vec2, handling: Vec2): Vec2 {
  const dx = handling.x - second.x;
  const dy = handling.y - second.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 1e-9)) return second;
  const distanceFromSecond = length / 2;
  return vec2(second.x + (dx / length) * distanceFromSecond, second.y + (dy / length) * distanceFromSecond);
}
/** 外野主接身后的保护点：沿本垒→处理点方向再外推 8 m，夹在界内且不与主接重合。 */
export function protectionPoint(handling: Vec2, field: FieldGeometry): Vec2 | null {
  const length = Math.hypot(handling.x, handling.y);
  if (!(length > 1e-9)) return null;
  if (length > field.outfieldRadius + 10) return null;
  const raw = { x: handling.x + (handling.x / length) * 8, y: handling.y + (handling.y / length) * 8 };
  let angle = Math.atan2(raw.x, raw.y);
  angle = Math.max(-Math.PI / 4 + 1e-3, Math.min(Math.PI / 4 - 1e-3, angle));
  const maxRadius = Math.max(0, field.outfieldRadius - 0.5);
  const radius = Math.min(maxRadius, Math.hypot(raw.x, raw.y));
  const point = vec2(Math.sin(angle) * radius, Math.cos(angle) * radius);
  if (distance(point, handling) < 2) return null;
  if (Math.hypot(point.x, point.y) < length + 2) return null;
  return point;
}

/** Maintain a deeper backstop instead of following the primary inward. Training preset 12–28m. */
export function deepProtectionPoint(handling: Vec2, field: FieldGeometry, current: Vec2): Vec2 | null {
  const radius = Math.hypot(handling.x, handling.y);
  if (radius < 1e-9) return null;
  const depth = Math.max(radius + 12, Math.min(Math.hypot(current.x, current.y), radius + 28));
  const targetRadius = Math.min(depth, field.outfieldRadius - .5);
  if (targetRadius < radius + 2) return null;
  return protectionPoint(vec2(handling.x / radius * (targetRadius - 8), handling.y / radius * (targetRadius - 8)), field);
}

export function backupPoint(
  position: OutfieldPosition,
  point: Vec2,
  bases: Record<string, Vec2>,
): Vec2 {
  const base = bases[SUPPORT_BASE_NAME[position]];
  if (!base) throw new RangeError(`缺少支援垒包坐标：${SUPPORT_BASE_NAME[position]}`);
  const dx = base.x - point.x;
  const dy = base.y - point.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 1e-9)) return vec2(point.x, point.y + BACKUP_OFFSET_M);
  return vec2(
    point.x + (dx / length) * BACKUP_OFFSET_M,
    point.y + (dy / length) * BACKUP_OFFSET_M,
  );
}

function inZone(position: OutfieldPosition, bearing: number): boolean {
  const [min, max] = OUTFIELD_ZONES[position];
  return bearing >= min - 1e-9 && bearing <= max + 1e-9;
}

function travelTime(fielder: FielderBody, point: Vec2, now: number): number {
  const current = fielderPositionAt(fielder, now);
  return distance(current, point) / fielder.speed;
}
/** 用户手工安排守备目标（新指令、从实际位置起步，不被自动规划覆盖）。 */
export function issueFielderTarget(
  state: AdvanceState,
  fielderId: string,
  target: Vec2,
  reason = 'manual',
): AdvanceState {
  const fielder = state.fielders.find((item) => item.id === fielderId);
  if (!fielder) throw new RangeError(`找不到守备：${fielderId}`);
  const issued = nextCommandId(state, fielderId);
  return commit(
    issued.state,
    createFielderBody({
      id: fielder.id,
      commandId: issued.commandId,
      startPosition: fielderPositionAt(fielder, state.time),
      startTime: state.time,
      target,
      speed: fielder.speed,
      position: fielder.position,
      targetKind: 'manual',
      assignment: 'none',
      reason,
    }),
  );
}
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BaseId, PositionId } from '../src/types';
import {
  ENGINE_VERSION,
  SNAPSHOT_VERSION,
  clearWrongAnswers,
  isWrongAnswer,
  loadHistory,
  loadReports,
  loadWrongAnswers,
  memoryStorage,
  migrateLegacy,
  readWrongAnswers,
  saveDecisions,
  saveHistory,
  saveReports,
  saveWrongAnswers,
  setStorage,
  saveAttempts,
  loadAttempts,
  validateSnapshot,
} from '../src/game/storage';
import { advanceRunnersOnHit, validateRunners } from '../src/game/advance';
import { throwSuccessProb } from '../src/game/config';
import {
  advance,
  chooseOption,
  initGame,
  referenceCall,
  setupInPlay,
  throwPitch,
  timeoutDecision,
} from '../src/game/engine';
import { QUESTIONS, questionToSetup } from '../src/game/questions';
import { createQuestionAttempt, submitQuestionAnswer } from '../src/game/questionAttempt';
import { buildScenario } from '../src/game/scenario';
import { saveAttempt, buildReplayPending, type PendingAttempt } from '../src/game/attemptSave';
import { buildQuestionSnapshot } from '../src/game/snapshot';
import { createAnswerSession } from '../src/game/answerSession';
import { executeQuestionAnswer } from '../src/game/questionExecution';
import { randAt } from '../src/game/rng';
import {
  buntFoulStrike,
  droppedThirdStrikeBatterRuns,
  forcedTarget,
  foulStrike,
  isInfieldFlySituation,
  runCountsOnThirdOut,
  walkAdvance,
} from '../src/game/rules';
import type { GameState, HitData } from '../src/game/types';

const HI = 'HI-test';
const choose = (s: GameState, id: string) => chooseOption(s, s.decisionId!, id);

// ---------- 规则纯函数 ----------
test('界外球：两好球后不再增加好球数', () => {
  assert.equal(foulStrike(0), 1);
  assert.equal(foulStrike(1), 2);
  assert.equal(foulStrike(2), 2);
});

test('封杀关系：一垒空时二三垒跑者不被强迫', () => {
  assert.equal(forcedTarget('second', new Set<BaseId>()), null);
  assert.equal(forcedTarget('third', new Set<BaseId>()), null);
  assert.equal(forcedTarget('second', new Set<BaseId>(['first'])), 'third');
  assert.equal(forcedTarget('third', new Set<BaseId>(['first', 'second'])), 'home');
});

test('四坏球：只推被迫跑者，满垒挤回一分', () => {
  assert.deepEqual(walkAdvance(['first']), { advanced: ['second'], scoredRun: false });
  assert.deepEqual(walkAdvance(['second']), { advanced: ['second'], scoredRun: false });
  const full = walkAdvance(['first', 'second', 'third']);
  assert.equal(full.scoredRun, true);
  assert.deepEqual([...full.advanced].sort(), ['second', 'third']);
});

test('第三出局计分：封杀/打者到一垒前不计分，触杀看先后', () => {
  assert.equal(runCountsOnThirdOut('force', true), false);
  assert.equal(runCountsOnThirdOut('batter-before-first', true), false);
  assert.equal(runCountsOnThirdOut('tag', true), true);
  assert.equal(runCountsOnThirdOut('tag', false), false);
});

test('内野高飞球条件', () => {
  assert.equal(isInfieldFlySituation(0, new Set<BaseId>(['first', 'second'])), true);
  assert.equal(isInfieldFlySituation(2, new Set<BaseId>(['first', 'second'])), false);
});

test('传球成功率：距离增加不升高，且有上下限', () => {
  assert.equal(throwSuccessProb(10), 0.9);
  assert.equal(throwSuccessProb(100000), 0.3);
  const d = [20, 60, 120, 200, 400];
  for (let i = 0; i < d.length - 1; i++) assert.ok(throwSuccessProb(d[i]) >= throwSuccessProb(d[i + 1]));
});

test('跑者推进：满垒三垒跑者处于 third→home 途中（未得分）', () => {
  const mk = (id: number, base: BaseId) => ({ id, base, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false });
  const adv = advanceRunnersOnHit([mk(1, 'first'), mk(2, 'second'), mk(3, 'third')], { type: 'grounder', fielder: 'SS', depth: 'shallow', reachable: true });
  assert.equal(adv.find((r) => r.id === 3)!.to, 'home');
  assert.equal(adv.find((r) => r.id === 3)!.scored, false);
  assert.deepEqual(validateRunners(adv, new Set([1, 2, 3])), []);
});

test('随机数：同种子同序号可复现', () => {
  assert.equal(randAt(1234, 7), randAt(1234, 7));
  assert.notEqual(randAt(1234, 7), randAt(1234, 8));
});

// ---------- 完整半局 ----------
function playHalfInning(pos: PositionId, seed: number, chooseFirst: boolean): GameState {
  let s = initGame(HI, pos, seed);
  let guard = 0;
  while (s.phase !== 'settlement' && guard < 4000) {
    guard += 1;
    if (s.phase === 'prepitch') s = throwPitch(s);
    else if (s.phase === 'decision') s = choose(s, chooseFirst ? s.decision!.options[0].id : s.decision!.options[s.decision!.options.length - 1].id);
    else if (s.phase === 'pitch-result' || s.phase === 'feedback') s = advance(s);
  }
  return s;
}

test('完整半局：三出局正常结束，九个位置均可推进', () => {
  for (const p of ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as PositionId[]) {
    const s = playHalfInning(p, 20241127, true);
    assert.equal(s.phase, 'settlement', `${p} 应结算`);
    assert.equal(s.outs, 3, `${p} 应三出局`);
  }
});

test('可复现：同种子同选择结果一致', () => {
  const a = playHalfInning('CF', 999, true);
  const b = playHalfInning('CF', 999, true);
  assert.equal(a.settlement!.runs, b.settlement!.runs);
  assert.equal(a.settlement!.pitchCount, b.settlement!.pitchCount);
});

// ---------- 固定情境（真实引擎入口） ----------
const GR = (fielder: PositionId): HitData => ({ type: 'grounder', fielder, depth: 'shallow', reachable: true });

test('满垒回本：找到冲本跑者并完成本垒封杀', () => {
  let found = false;
  for (let seed = 0; seed < 200 && !found; seed++) {
    const s = setupInPlay({ halfInningId: HI, playerPosition: 'SS', outs: 0, bases: ['first', 'second', 'third'], hit: GR('SS'), seed });
    const res = choose(s, 'throw-home');
    if (res.outs === 1 && !res.runners.some((r) => r.to === 'home' && !r.out)) found = true;
  }
  assert.equal(found, true, '应存在本垒封杀成功的分支');
});

test('双杀：球权交给接应者、由接应者转传、结算含最后决策', () => {
  const s = setupInPlay({ halfInningId: HI, playerPosition: 'SS', outs: 1, bases: ['first'], hit: GR('SS'), seed: 2 });
  const r1 = choose(s, 'throw-second');
  assert.equal(r1.outs, 2);
  // 球权交给二垒接应者，不再由游击持球
  assert.equal(r1.ball.kind, 'held');
  if (r1.ball.kind === 'held') assert.equal(r1.ball.by, '2B');
  assert.ok(r1.playTime > 0, '第一段传球应累计时间');
  assert.equal(r1.phase, 'feedback', '应先反馈首传，由队友继续');
  assert.equal(r1.decision, null);
  const r2 = advance(r1);
  assert.equal(r2.outs, 3);
  assert.equal(r2.phase, 'settlement');
  assert.equal(r2.stats.decisions, 1);
  assert.equal(r2.settlement!.decisions, 1, '结算应包含最后一次决策');
});

test('首传及时、转传来不及：只能取得一个出局', () => {
  // 三垒手传二垒（远），再转一垒（时间不够），打者安全
  let found = false;
  for (let seed = 0; seed < 200 && !found; seed++) {
    const s = setupInPlay({ halfInningId: HI, playerPosition: '3B', outs: 0, bases: ['first'], hit: GR('3B'), seed });
    const res = choose(s, 'throw-second');
    if (res.outs === 1 && res.phase === 'feedback') found = true;
  }
  assert.equal(found, true, '应存在转传来不及、只得一个出局的分支');
});

test('补位继续本球：不是纯 task 改变', () => {
  const hit: HitData = { type: 'line', fielder: 'CF', depth: 'medium', reachable: true };
  const s = setupInPlay({ halfInningId: HI, playerPosition: 'LF', outs: 0, bases: ['first'], hit, seed: 3 });
  const backup = choose(s, 'backup');
  const stay = choose(s, 'stay');
  assert.equal(backup.fielders.LF.task, '身后补位');
  assert.equal(stay.fielders.LF.task, '守备');
  // 补位/原地后比赛继续（队友处理），不应跳成无跑者无出局的新打席
  assert.ok(backup.phase === 'feedback' || backup.phase === 'decision');
});

test('高飞球沟通决策可达，接球抽签发生在选择之后', () => {
  const hit: HitData = { type: 'fly', fielder: 'CF', depth: 'medium', reachable: true };
  const s = setupInPlay({ halfInningId: HI, playerPosition: 'CF', outs: 0, bases: [], hit, seed: 4 });
  assert.equal(s.phase, 'decision');
  assert.equal(s.decision!.kind, 'communication');
  const before = s.drawIndex;
  const res = choose(s, 'mine');
  assert.ok(res.drawIndex > before, '选择后应发生接球抽签');
});

test('捕手口令：二三垒有人不喊双杀，一垒有人才喊', () => {
  const mk = (id: number, base: BaseId) => ({ id, base, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false });
  assert.ok(!referenceCall({ ...initGame(HI, 'C', 1), outs: 1, runners: [mk(1, 'second'), mk(2, 'third')] }).includes('双杀'));
  assert.ok(referenceCall({ ...initGame(HI, 'C', 1), outs: 1, runners: [mk(1, 'first')] }).includes('双杀'));
});

test('重复提交：同一 decisionId 不重复生效', () => {
  const s = setupInPlay({ halfInningId: HI, playerPosition: 'SS', outs: 1, bases: ['first'], hit: GR('SS'), seed: 5 });
  const once = choose(s, 'throw-second');
  const again = chooseOption(s, s.decisionId!, 'throw-second'); // 用原始 decisionId 再提交
  assert.equal(again.stats.decisions, once.stats.decisions);
});

test('深度冻结后执行引擎动作不报错', () => {
  const s = setupInPlay({ halfInningId: HI, playerPosition: 'SS', outs: 0, bases: ['first'], hit: GR('SS'), seed: 6 });
  const frozen = JSON.parse(JSON.stringify(s));
  Object.freeze(frozen.log);
  Object.freeze(frozen.stats);
  Object.freeze(frozen.runners);
  Object.freeze(frozen);
  assert.doesNotThrow(() => chooseOption(frozen, frozen.decisionId!, 'throw-second'));
});

test('第三出局为封杀时取消得分', () => {
  const s = setupInPlay({ halfInningId: HI, playerPosition: 'SS', outs: 2, bases: ['first', 'second', 'third'], hit: GR('SS'), seed: 9 });
  const res = choose(s, 'throw-home');
  assert.equal(res.outs, 3);
  assert.equal(res.runs, 0);
});

// ---------- 正常入口回归（不手改状态） ----------
function findFlyDecision(): GameState | null {
  for (let seed = 0; seed < 2000; seed++) {
    let s = initGame(HI, 'CF', seed);
    s = throwPitch({...s,stats:{...s.stats,decisions:2}});
    if (s.phase === 'decision' && s.decision?.kind === 'communication') return s;
  }
  return null;
}

test('正常入口：高飞球认领/补位后结算球（不跳过本球）', () => {
  const s = findFlyDecision();
  assert.ok(s, '应能找到高飞球沟通决策');
  const rec = s!.decision!.options.find((o) => o.rating === 'recommended')!;
  const res = choose(s!, rec.id);
  // 打者要么接杀出局，要么成为跑者；不得出现无出局、无跑者却进入新打席
  assert.ok(res.outs >= 1 || res.runners.some((r) => !r.out), '选择后应实际结算球');
});

test('正常入口：可达高飞球漏接后打者成为跑者', () => {
  // 找漏接（打者成为跑者）的分支
  let found = false;
  for (let seed = 0; seed < 2000 && !found; seed++) {
    let s = initGame(HI, 'CF', seed);
    s = throwPitch({...s,stats:{...s.stats,decisions:2}});
    if (s.phase === 'decision' && s.decision?.kind === 'communication') {
      const res = choose(s, 'mine');
      if (res.runners.some((r) => r.forced && r.to === 'first')) found = true;
    }
  }
  assert.equal(found, true, '应存在漏接后打者成为跑者的分支');
});

test('正常高飞球超时仍结算打者，不跳过打席', () => {
  const s = findFlyDecision();
  assert.ok(s, '应能找到高飞球沟通决策');
  const r = timeoutDecision(s!, s!.decisionId!);
  assert.ok(r.outs > 0 || r.runners.length > 0);
  assert.equal(r.stats.timeout, 1);
});
test('接杀后冲本：拿住球确实得分，回本可以触杀', () => {
  const s = setupInPlay({ halfInningId: 'tag', playerPosition: 'CF', outs: 1, bases: ['third'], hit: {type:'fly',fielder:'CF',depth:'medium',reachable:true}, seed: 0 });
  const caught = choose(s, 'mine');
  assert.equal(caught.outs, 2);
  assert.equal(caught.runners[0].to, 'home');
  assert.equal(caught.runners[0].base, null);
  const held = choose(caught, 'hold');
  assert.ok(held.runners[0].scored || held.runners[0].to === 'home', '控球后跑者按时间推进');
  assert.equal(held.battersFaced, caught.battersFaced, '控球不应换打者');
  const thrown = choose(caught, 'home');
  assert.equal(thrown.outs, 3);
  assert.equal(thrown.runs, 0);
});
test('偏传仍为同一活球，追球前不进入下一打席', () => {
  const s = setupInPlay({ halfInningId:'loose',playerPosition:'SS',outs:0,bases:[],hit:GR('SS'),seed:4 });
  // 确定偏传分支，种子 4 首次抽样大于此距离的成功率。
  const r = choose(s,'throw-first');
  assert.equal(r.ball.kind,'loose');
  assert.equal(r.playId,s.playId);
  assert.equal(r.feedback!.playContinues,true);
  assert.ok(r.playTime > s.playTime);
  const recovered = advance(r);
  assert.equal(recovered.playId,s.playId);
  assert.ok(recovered.playTime > r.playTime);
});
test('当前站位影响追球耗时，补位不是只改文字', () => {
  const s = setupInPlay({halfInningId:'backup',playerPosition:'LF',outs:0,bases:[],hit:GR('CF'),seed:0});
  const loose = { ...s, phase:'feedback' as const, decision:null, decisionId:null, ball:{kind:'loose' as const,near:'LF' as const,pos:[90,140] as [number,number]}, feedback:{choice:'',rating:'reasonable' as const,resultText:'漏接',changes:[],reason:'',route:[],playContinues:true} };
  const close = {...loose,fielders:{...loose.fielders,LF:{pos:[88,139] as [number,number],task:'身后补位'}}};
  const a = advance(loose), b = advance(close);
  const ra = choose(a,'chase'), rb = choose(b,'chase');
  assert.ok(rb.playTime < ra.playTime);
  assert.equal(ra.playId,loose.playId);
  assert.equal(rb.ball.kind,'held');
});
test('旧 decisionId 不能作用于更新后的状态', () => {
  const s=setupInPlay({halfInningId:'stale',playerPosition:'SS',outs:1,bases:['first'],hit:GR('SS'),seed:2});
  const next=choose(s,'throw-second');
  assert.equal(chooseOption(next,s.decisionId!,'throw-second'),next);
});


test('九个位置每半局至少两次战术机会，包括超时策略', () => {
  const positions: PositionId[] = ['P','C','1B','2B','3B','SS','LF','CF','RF'];
  for (const position of positions) for (let seed=0; seed<40; seed++) {
    for (const timeout of [false,true]) {
      let s=initGame('participation',position,seed);
      let steps=0;
      while(s.phase !== 'settlement' && steps++ < 1000) {
        if(s.phase === 'prepitch') s=throwPitch(s);
        else if(s.phase === 'decision') s=timeout
          ? timeoutDecision(s,s.decisionId!)
          : chooseOption(s,s.decisionId!,s.decision!.options[0].id);
        else s=advance(s);
      }
      assert.equal(s.phase,'settlement',`${position}/${seed} must finish`);
      assert.equal(s.outs,3);
      assert.ok(s.stats.decisions>=2,`${position}/${seed} needs two opportunities`);
    }
  }
});

test('捕手的保底参与为地滚球一垒补位，而非接高飞球',()=>{
 const s=throwPitch(initGame('catcher','C',1));
 assert.equal(s.hit!.type,'grounder');
 assert.equal(s.decision!.kind,'off-ball');
 assert.ok(s.decision!.options.some(o=>o.id==='backup-first'));
});

test('投手遇一垒手离垒接球：补一垒，不是补二垒或让投手踩垒',()=>{
 const s=throwPitch(initGame('pitcher-role','P',2));
 assert.ok(s.decision!.prompt.includes('一垒目前无人'));
 assert.ok(s.decision!.options.some(o=>o.id==='cover-first'));
 const wrong=choose(s,'stay');
 assert.equal(wrong.stats.participations,0);
 assert.ok(wrong.feedback!.reason.includes('跑到一垒补位'));
 const right=choose(s,'cover-first');
 assert.equal(right.stats.participations,1);
 assert.equal(right.fielders.P.task,'守一垒');
});
test('超时不算有效参与',()=>{
 const s=throwPitch(initGame('timeout-role','P',2));
 assert.equal(timeoutDecision(s,s.decisionId!).stats.participations,0);
});


// ---------- 新事件（盗垒 / 触击 / 不死三振） ----------
test('不死三振规则：能否成为跑者', () => {
  assert.equal(droppedThirdStrikeBatterRuns(0, false), true);
  assert.equal(droppedThirdStrikeBatterRuns(1, false), true);
  assert.equal(droppedThirdStrikeBatterRuns(0, true), false);
  assert.equal(droppedThirdStrikeBatterRuns(1, true), false);
  assert.equal(droppedThirdStrikeBatterRuns(2, true), true);
  assert.equal(droppedThirdStrikeBatterRuns(2, false), true);
});

test('触击界外：两好球后=三振', () => {
  assert.equal(buntFoulStrike(0), 1);
  assert.equal(buntFoulStrike(1), 2);
  assert.equal(buntFoulStrike(2), 3);
});

function findEvent(predicate: (s: GameState) => boolean, position: PositionId = 'C'): GameState | null {
  for (let seed = 0; seed < 8000; seed++) {
    let s = initGame(HI, position, seed);
    let steps = 0;
    while (s.phase !== 'settlement' && steps++ < 120) {
      if (predicate(s)) return s;
      if (s.phase === 'prepitch') s = throwPitch(s);
      else if (s.phase === 'decision') s = choose(s, s.decision!.options[0].id);
      else s = advance(s);
    }
  }
  return null;
}

test('盗垒为触杀局面（跑者非被迫）', () => {
  const s = findEvent((st) => st.pendingSteal !== null && st.phase === 'decision');
  assert.ok(s, '应找到盗垒场景');
  const runner = s!.runners.find((r) => r.id === s!.pendingSteal!.runnerId)!;
  assert.equal(runner.forced, false, '盗垒跑者非被迫进垒，需触杀');
  assert.equal(runner.to, s!.pendingSteal!.to);
});

test('不死三振：第三好球漏接进入处理', () => {
  const s = findEvent((st) => st.pendingDropThird && st.phase === 'decision');
  assert.ok(s, '应找到不死三振场景');
  assert.ok(s!.batter!.status === 'running' || s!.batter!.status === 'out');
});

test('高飞球已认领时安静补位被认可，原地不动不计有效参与', () => {
  let found = false;
  for (let seed = 0; seed < 8000 && !found; seed++) {
    let s = initGame(HI, 'LF', seed);
    s = throwPitch({ ...s, stats: { ...s.stats, decisions: 2 } });
    if (s.phase === 'decision' && s.decision?.kind === 'communication' && s.playerPosition !== s.hit!.fielder) {
      const backup = s.decision.options.find((o) => o.id === 'backup');
      const stay = s.decision.options.find((o) => o.id === 'stay');
      if (backup && stay) {
        assert.equal(backup.rating, 'recommended');
        const rb = choose(s, 'backup');
        const rs = choose(s, 'stay');
        assert.equal(rb.stats.participations, 1, '安静补位计有效参与');
        assert.equal(rs.stats.participations, 0, '原地不动不计有效参与');
        found = true;
      }
    }
  }
  assert.equal(found, true, '应找到队友已认领高飞球的场景');
});


test('盗垒处理后不重置球数、不换打者', () => {
  const s = findEvent((st) => st.pendingSteal !== null && st.phase === 'decision');
  assert.ok(s, '应找到盗垒场景');
  const before = { balls: s!.balls, strikes: s!.strikes, battersFaced: s!.battersFaced };
  const res = choose(s!, s!.decision!.options[0].id);
  assert.equal(res.balls, before.balls, '盗垒不应重置坏球数');
  assert.equal(res.strikes, before.strikes, '盗垒不应重置好球数');
  assert.equal(res.battersFaced, before.battersFaced, '盗垒不应换打者');
});

test('投手补位随回传目标变化：回本垒补本垒后方', () => {
  // 三垒有跑者时，外野回传本垒，投手应补本垒后方（而非三垒后方）
  let found = false;
  for (let seed = 0; seed < 8000 && !found; seed++) {
    let s = initGame(HI, 'P', seed);
    let steps = 0;
    while (s.phase !== 'settlement' && steps++ < 120) {
      if (s.phase === 'prepitch') s = throwPitch(s);
      else if (s.phase === 'decision') {
        if (s.decision?.options.some((o) => o.id === 'backup-other') && s.decision.prompt.includes('本垒')) {
          const backup = s.decision.options.find((o) => o.id === 'backup')!;
          const other = s.decision.options.find((o) => o.id === 'backup-other')!;
          assert.equal(backup.rating, 'recommended');
          assert.equal(other.rating, 'wrong');
          found = true;
        }
        s = choose(s, s.decision!.options[0].id);
      } else s = advance(s);
    }
  }
  assert.equal(found, true, '应找到投手补本垒后方的场景');
});


test('不死三振：打者已出局时不给「处理打者」选项', () => {
  const s = findEvent((st) => st.pendingDropThird && st.phase === 'decision' && st.batter!.status === 'out');
  assert.ok(s, '应找到打者已出局（一垒有人、少于两出局）的不死三振场景');
  const ids = s!.decision!.options.map((o) => o.id);
  assert.ok(!ids.includes('tag') && !ids.includes('throw'), '打者已出局时不应再触杀或传一垒处理打者');
});


test('盗垒持球后跑者真正到达目标垒，且球数一致', () => {
  const s = findEvent((st) => st.pendingSteal !== null && st.phase === 'decision' && st.decision!.options.some((o) => o.id === 'hold'));
  assert.ok(s, '应找到可持球的盗垒场景');
  const steal = s!.pendingSteal!;
  const res = choose(s!, 'hold');
  const runner = res.runners.find((r) => r.id === steal.runnerId)!;
  assert.equal(runner.base, steal.to, '持球结束后跑者应到达目标垒，而非停在途中');
  assert.equal(runner.to, null);
  assert.equal(runner.progress, 1);
  assert.equal(res.balls, s!.balls, '持球不应再改球数');
  assert.equal(res.strikes, s!.strikes);
  assert.ok(s!.pitch!.kind === 'ball' && res.balls >= 1, '盗垒伴随的坏球应计入球数');
});


test('盗垒伴随第四坏球触发保送', () => {
  let found = false;
  for (let seed = 0; seed < 8000 && !found; seed++) {
    let s = initGame(HI, 'C', seed);
    let steps = 0;
    while (s.phase !== 'settlement' && steps++ < 150) {
      if (s.phase === 'prepitch') {
        s = throwPitch(s);
        if (s.feedback && s.feedback.resultText.includes('保送') && s.feedback.reason.includes('盗垒')) {
          found = true;
          assert.equal(s.balls, 0, '保送后球数应重置');
          assert.ok(s.runners.some((r) => r.base === 'first'), '打者应保送上一垒');
          break;
        }
      } else if (s.phase === 'decision') s = choose(s, s.decision!.options[0].id);
      else s = advance(s);
    }
  }
  assert.ok(found, '应能找到盗垒伴随第四坏球的场景');
});

test('一三垒盗垒：观察后交还第二次选择，不产生 C→home 自我传球', () => {
  const s = findEvent((st) => st.pendingSteal !== null && st.phase === 'decision' && st.decision!.options.some((o) => o.id === 'observe-third'));
  assert.ok(s, '应找到一三垒盗垒场景');
  const res = choose(s!, 'observe-third');
  assert.equal(res.phase, 'decision', '观察后应交还第二次选择');
  assert.notEqual(res.decisionId, s!.decisionId, '新决策 ID 应不同');
  assert.ok(res.playTime > s!.playTime, '观察应消耗时间');
  assert.ok(!(res.feedback?.route ?? []).some((r) => r.from === 'C' && r.to === 'home' && r.kind === 'throw'), '观察阶段不应出现 C→home 传球');
});

test('一三垒盗垒：观察结果有留垒与冲本两类', () => {
  let stay = 0;
  let go = 0;
  for (let seed = 0; seed < 400 && (stay === 0 || go === 0); seed++) {
    let s = initGame(HI, 'C', seed);
    let steps = 0;
    let found: GameState | null = null;
    while (s.phase !== 'settlement' && steps++ < 120) {
      if (s.pendingSteal !== null && s.phase === 'decision' && s.decision!.options.some((o) => o.id === 'observe-third')) { found = s; break; }
      if (s.phase === 'prepitch') s = throwPitch(s);
      else if (s.phase === 'decision') s = choose(s, s.decision!.options[0].id);
      else s = advance(s);
    }
    if (!found) continue;
    const res = choose(found, 'observe-third');
    if (res.decision!.prompt.includes('仍留垒')) stay++;
    else if (res.decision!.prompt.includes('已启动冲本')) go++;
  }
  assert.ok(stay > 0, '应存在观察后三垒跑者留垒的分支');
  assert.ok(go > 0, '应存在观察后三垒跑者冲本的分支');
});

test('接力手是玩家：第一段完成后停在玩家手里，不追加第二次计分', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-relay-ss')!;
  let held: any = null;
  for (let i = 0; i < 60 && !held; i++) {
    const a = createQuestionAttempt(q, `relay-stop-${i}`);
    const st = { ...a.state, drawIndex: i };
    const res = submitQuestionAnswer({ ...a, state: st }, 'relay');
    const adv = advance(res);
    if (adv.ball.kind === 'held') held = adv;
  }
  assert.ok(held, '应能找到第一段成功的场景');
  assert.equal(held.ball.by, 'SS', '球停在接力手（玩家）手里');
  assert.equal(held.phase, 'feedback', '不生成新的 decision');
  assert.equal(held.decision, null);
  assert.equal((held.feedback?.route ?? []).length, 1, '只执行第一段');
});


test('固定场景 seed7：观察后第二次选择改变比赛状态', () => {
  const mk = (base: string, id: number) => ({ id, base, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false });
  const base = initGame('fixed7', 'C', 7);
  const s0: any = { ...base, outs: 0, balls: 1, strikes: 1, runners: [mk('first', 1), mk('third', 2)], stats: { ...base.stats, decisions: 2 } };
  const s = throwPitch(s0);
  assert.ok(s.pendingSteal, '种子 7 应触发盗垒');
  assert.ok(s.decision!.options.some((o) => o.id === 'observe-third'), '应提供「先观察三垒跑者」选项');
  const thirdId = s.runners.find((r) => r.base === 'third')!.id;
  const observed = choose(s, 'observe-third');
  assert.equal(observed.phase, 'decision', '观察后应进入第二次决策');
  assert.notEqual(observed.decisionId, s.decisionId, '新决策 ID 应不同');
  const thirdGone = observed.decision!.prompt.includes('已启动冲本');
  const second = choose(observed, thirdGone ? 'tag-home' : 'hold');
  const after = second.runners.find((r) => r.id === thirdId)!;
  assert.equal(second.balls, 2, '本次坏球应计入且不被清零');
  assert.equal(second.strikes, 1, '好球数应保留');
  assert.equal(second.battersFaced, s.battersFaced, '盗垒触杀不足三出局时不应换打者');
  assert.ok(!(second.feedback?.route ?? []).some((r) => r.from === 'C' && r.to === 'home' && r.kind === 'throw'), '不应出现 C→home 自我传球');
  if (thirdGone) {
    assert.equal(after.progress, 1, '判触杀时跑者应已到达本垒附近，而非 progress 0');
    assert.ok(second.playTime >= 3.5, '触杀接触时间应推进到跑者接近本垒，而非 0.6 秒');
  } else {
    assert.equal(after.base, 'third', '未冲本的三垒跑者应留在三垒');
  }
});


test('固定场景 seed23：两出局传二垒形成第三出局，冲本不计分', () => {
  const mk = (b: string, id: number) => ({ id, base: b, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false });
  const base = initGame('fixed23', 'C', 23);
  const s0: any = { ...base, outs: 2, balls: 1, strikes: 1, runners: [mk('first', 1), mk('third', 2)], stats: { ...base.stats, decisions: 2 } };
  const s = throwPitch(s0);
  assert.ok(s.pendingSteal, '种子 23 应触发盗垒');
  assert.equal(s.pendingSteal!.thirdStrategy, 'go-on-throw', '种子 23 应为趁传冲本策略');
  const res = choose(s, 'throw');
  assert.equal(res.outs, 3, '二垒触杀应形成第三出局');
  assert.equal(res.runs, 0, '冲本跑者晚于第三出局到本垒，不计分');
  assert.equal(res.pendingRuns, 0, '不应残留待计分');
  assert.notEqual(res.phase, 'decision', '第三出局后不应再生成决策');
  if (res.settlement) assert.equal(res.settlement.runs, 0, '半局摘要得分应与状态一致');
});


test('固定场景 seed23：不足三出局时二垒触杀后活球继续到最终收尾', () => {
  const mk = (b: string, id: number) => ({ id, base: b, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false });
  for (const outs of [0, 1]) {
    const base = initGame('f23', 'C', 23);
    const s0: any = { ...base, outs, balls: 1, strikes: 1, runners: [mk('first', 1), mk('third', 2)], stats: { ...base.stats, decisions: 2 } };
    const s = throwPitch(s0);
    const res = choose(s, 'throw');
    assert.equal(res.outs, outs + 1, `二垒触杀应形成第 ${outs + 1} 个出局`);
    assert.ok(res.feedback!.playContinues, '仍有跑者冲本时活球应继续');
    assert.notEqual(res.phase, 'prepitch', '不应立即回到投球');
    // 一路推进到 prepitch / settlement
    let cur = res;
    for (let i = 0; i < 8 && cur.phase !== 'prepitch' && cur.phase !== 'settlement'; i++) cur = advance(cur);
    assert.equal(cur.phase, 'prepitch', '活球结束应回到投球');
    assert.equal(cur.outs, outs + 1, '最终出局数保持在二垒触杀后的数量');
    assert.equal(cur.runs, 1, '冲本跑者得一分且只计一次');
    assert.equal(cur.pendingRuns, 0, '不应残留待计分');
    assert.equal(cur.battersFaced, 1, '活球结束后不应无故更换打者');
    assert.equal(cur.balls, 2, '球数应保留本次投球结算后的结果');
    assert.equal(cur.strikes, 1);
    assert.ok(!cur.runners.some((r) => !r.out && !r.scored && r.to), '不应遗留未处理的垒间跑者');
  }
});

test('固定场景 seed23：两出局第三出局后不再处理跑者、不计分', () => {
  const mk = (b: string, id: number) => ({ id, base: b, from: null, to: null, progress: 1, arrivalTime: 0, forced: false, out: false, scored: false });
  const base = initGame('f23', 'C', 23);
  const s0: any = { ...base, outs: 2, balls: 1, strikes: 1, runners: [mk('first', 1), mk('third', 2)], stats: { ...base.stats, decisions: 2 } };
  const s = throwPitch(s0);
  const res = choose(s, 'throw');
  assert.equal(res.outs, 3);
  assert.equal(res.runs, 0, '晚于第三出局的冲本不计分');
  assert.equal(res.pendingRuns, 0);
  assert.notEqual(res.phase, 'decision', '第三出局后不再生成决策');
});


test('错题收录规则：错误/冒险/超时收录，合理决策不收录', () => {
  const base = { halfInningId: 'h', playId: 'p', decisionId: 'd', choice: 'x', resultText: 'y', at: 0 };
  assert.equal(isWrongAnswer({ ...base, rating: 'wrong' }), true);
  assert.equal(isWrongAnswer({ ...base, rating: 'risky' }), true);
  assert.equal(isWrongAnswer({ ...base, rating: 'timeout' }), true);
  assert.equal(isWrongAnswer({ ...base, rating: 'recommended' }), false);
  assert.equal(isWrongAnswer({ ...base, rating: 'reasonable' }), false);
});


// ---------- 存储层（可注入内存替身） ----------
function mkSnap(id: string): any {
  return { version: SNAPSHOT_VERSION, engineVersion: ENGINE_VERSION, halfInningId: 'h', playId: 'p', decisionId: id, scenario: 's', playerPosition: 'C', outs: 0, balls: 0, strikes: 0, runners: [], ball: { kind: 'pitcher' }, prompt: 'q', kind: 'k', options: [], seed: 1, drawIndex: 0, gameState: { halfInningId: 'h' } };
}

test('存储：清空错题不删除半局历史和问题报告', () => {
  setStorage(memoryStorage());
  saveHistory([{ halfInningId: 'h', seed: 1 } as any]);
  saveWrongAnswers([{ id: 'h:d', halfInningId: 'h', decisionId: 'd', scenario: 's', rating: 'wrong', at: 1, snapshot: mkSnap('d'), practice: [] }]);
  saveReports([{ id: 'r1', scenario: 's', halfInningId: 'h', decisionId: 'd', position: 'C', category: 'other', note: '', status: 'pending', at: 1, count: 1, snapshot: null }]);
  clearWrongAnswers();
  assert.equal(loadWrongAnswers().length, 0);
  assert.equal(loadHistory().length, 1);
  assert.equal(loadReports().length, 1);
});

test('存储：决策日志轮换不影响错题', () => {
  setStorage(memoryStorage());
  saveWrongAnswers([{ id: 'h:d', halfInningId: 'h', decisionId: 'd', scenario: 's', rating: 'wrong', at: 1, snapshot: mkSnap('d'), practice: [] }]);
  const decs = Array.from({ length: 150 }, (_, i) => ({ halfInningId: 'h', playId: 'p', decisionId: 'd' + i, rating: 'reasonable', choice: 'x', resultText: 'y', at: i }));
  saveDecisions(decs as any);
  assert.equal(loadWrongAnswers().length, 1);
});

test('存储：损坏记录被跳过且不导致整体失败', () => {
  const mem = memoryStorage();
  setStorage(mem);
  mem.set('bbt.wrong.v1', JSON.stringify([{ id: 'ok', rating: 'wrong', decisionId: 'd', snapshot: { decisionId: 'd', options: [], version: 3 } }, 'bad', 3]));
  const r = readWrongAnswers();
  assert.equal(r.items.length, 1);
  assert.equal(r.partial, 2);
});

test('存储：写入失败返回 ok=false', () => {
  setStorage({ get: () => null, set: () => false, remove: () => {} });
  assert.equal(saveWrongAnswers([{ id: 'h:d', halfInningId: 'h', decisionId: 'd', scenario: 's', rating: 'wrong', at: 1, snapshot: mkSnap('d'), practice: [] }]).ok, false);
});


test('迁移：旧错题迁移成功且重复迁移不重复生成', () => {
  const mem = memoryStorage(); setStorage(mem);
  mem.set('bbt.game.decisions.v2', JSON.stringify([
    { halfInningId: 'h', playId: 'p', decisionId: 'd1', rating: 'wrong', choice: 'A', resultText: 'r', at: 1 },
    { halfInningId: 'h', playId: 'p', decisionId: 'd2', rating: 'risky', choice: 'B', resultText: 'r', at: 2 },
    { halfInningId: 'h', playId: 'p', decisionId: 'd3', rating: 'reasonable', choice: 'C', resultText: 'r', at: 3 },
  ]));
  const r1 = migrateLegacy();
  assert.equal(r1.status, 'ok');
  assert.equal(r1.moved, 2);
  assert.equal(loadWrongAnswers().length, 2);
  const r2 = migrateLegacy();
  assert.equal(r2.status, 'skipped');
  assert.equal(loadWrongAnswers().length, 2);
});

test('迁移：删除错题后不被迁移恢复', () => {
  const mem = memoryStorage(); setStorage(mem);
  mem.set('bbt.game.decisions.v2', JSON.stringify([{ halfInningId: 'h', playId: 'p', decisionId: 'd1', rating: 'wrong', choice: 'A', resultText: 'r', at: 1 }]));
  migrateLegacy();
  assert.equal(loadWrongAnswers().length, 1);
  clearWrongAnswers();
  assert.equal(loadWrongAnswers().length, 0);
  const r = migrateLegacy();
  assert.equal(r.status, 'skipped');
  assert.equal(loadWrongAnswers().length, 0);
});

test('迁移：错题保存成功但迁移标记失败返回失败且可重试', () => {
  const mem = memoryStorage();
  let failMarker = true;
  const flaky = {
    get: (k: string) => mem.get(k),
    set: (k: string, v: string) => (k === 'bbt.wrong.migrated' && failMarker ? false : mem.set(k, v)),
    remove: (k: string) => mem.remove(k),
  };
  setStorage(flaky);
  mem.set('bbt.game.decisions.v2', JSON.stringify([{ halfInningId: 'h', playId: 'p', decisionId: 'd1', rating: 'wrong', choice: 'A', resultText: 'r', at: 1 }]));
  const r = migrateLegacy();
  assert.equal(r.status, 'failed');
  assert.equal(r.moved, 1);
  assert.equal(loadWrongAnswers().length, 1);
  failMarker = false;
  const r2 = migrateLegacy();
  assert.equal(r2.status, 'ok');
  assert.equal(loadWrongAnswers().length, 1);
});

test('存储：容量满时拒绝写入且保留已有数据', () => {
  setStorage(memoryStorage());
  const mk = (i: number) => ({ id: 'h:' + i, halfInningId: 'h', decisionId: 'd' + i, scenario: 's', rating: 'wrong', at: i, snapshot: mkSnap('d' + i), practice: [], firstPickId: null, firstPickText: null, firstRating: 'wrong', firstReason: '', firstResultText: '' });
  const full = Array.from({ length: 200 }, (_, i) => mk(i));
  assert.equal(saveWrongAnswers(full as any).ok, true);
  const over = [...full, mk(200)];
  const r = saveWrongAnswers(over as any);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'full');
  assert.equal(loadWrongAnswers().length, 200);
});


// ---------- 单题模式（结构化题库） ----------
test('单题：每道题都能通过统一入口提交全部选项', () => {
  for (const q of QUESTIONS) {
    const attempt = createQuestionAttempt(q, 'test');
    assert.ok(attempt.state.decision, `${q.id} 应有决策`);
    for (const opt of q.options) {
      const res = submitQuestionAnswer(attempt, opt.id);
      assert.notEqual(res, attempt.state, `${q.id}/${opt.id} 应被执行（不能原样返回）`);
    }
  }
});

test('单题：展示选项与状态决策选项完全一致（ID/文字/评级/动作）', () => {
  for (const q of QUESTIONS) {
    const attempt = createQuestionAttempt(q, 'test');
    const dec = attempt.state.decision!;
    assert.equal(dec.options.length, q.options.length, `${q.id} 选项数量应一致`);
    for (const o of q.options) {
      const d = dec.options.find((x) => x.id === o.id);
      assert.ok(d, `${q.id} 缺少选项 ${o.id}`);
      assert.equal(d!.text, o.text, `${q.id}/${o.id} 文字应一致`);
      assert.equal(d!.rating, o.rating, `${q.id}/${o.id} 评级应一致`);
      assert.deepEqual(d!.action, o.action, `${q.id}/${o.id} 动作应一致`);
    }
  }
});

test('单题：正式作答与重练同一选项结果一致（同一原始状态）', () => {
  const q = QUESTIONS[0];
  const attempt = createQuestionAttempt(q, 'same');
  const formal = submitQuestionAnswer(attempt, q.options[0].id);
  const restored = JSON.parse(JSON.stringify(attempt.state));
  const practice = chooseOption(restored, restored.decisionId, q.options[0].id);
  assert.equal(practice.feedback?.resultText, formal.feedback?.resultText);
  assert.equal(practice.feedback?.rating, formal.feedback?.rating);
});

test('单题：重复提交同一 attempt 结果不变（只生效一次）', () => {
  const q = QUESTIONS[0];
  const attempt = createQuestionAttempt(q, 'dup');
  const a = submitQuestionAnswer(attempt, q.options[0].id);
  const b = submitQuestionAnswer(attempt, q.options[0].id);
  assert.deepEqual(a.feedback, b.feedback);
});

test('单题：连续构建两道题不继承状态', () => {
  const a = createQuestionAttempt(QUESTIONS[0], 'a');
  const b = createQuestionAttempt(QUESTIONS[1], 'b');
  assert.notEqual(a.state.playId, b.state.playId);
  assert.notEqual(a.state.decisionId, b.state.decisionId);
});

test('单题：一垒手守垒接应可以评为最佳（不因不移动扣分）', () => {
  const q = QUESTIONS.find((x) => x.id === '1b-hold-base')!;
  assert.equal(q.options.find((o) => o.id === 'cover-first')?.rating, 'recommended');
});

test('单题：每题都有至少一个最佳选项', () => {
  for (const q of QUESTIONS) {
    assert.ok(q.options.some((o) => o.rating === 'recommended'), `${q.id} 需有最佳选项`);
  }
});


test('单题：九个位置都有可进入的独立题', () => {
  const positions = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'];
  for (const p of positions) {
    assert.ok(QUESTIONS.some((q) => q.position === p && q.enabled), `${p} 需要至少 1 道启用题`);
  }
});

test('单题：每题前提与初始化状态一致（出局数、跑者数量）', () => {
  for (const q of QUESTIONS) {
    const st = setupInPlay(questionToSetup(q) as any);
    assert.equal(st.outs, q.outs, `${q.id} 出局数应一致`);
    // 击球后跑者可能在推进中，用「未出局跑者数」校验（含打者）
    const live = st.runners.filter((r) => !r.out && !r.scored).length;
    assert.ok(live >= q.bases.length, `${q.id} 跑者数量不应少于题目设定`);
  }
});

test('单题：选项文字与绑定动作一致（传一垒不能绑定传二垒）', () => {
  for (const q of QUESTIONS) {
    for (const o of q.options) {
      if (/传一垒|传一垒封杀/.test(o.text)) assert.equal((o.action as any).to, 'first', `${q.id}/${o.id} 传一垒动作应绑定 first`);
      if (/传二垒/.test(o.text)) assert.equal((o.action as any).to, 'second', `${q.id}/${o.id} 传二垒动作应绑定 second`);
    }
  }
});



test('单题：题干里的持球/飞行状态与实际状态一致', () => {
  for (const q of QUESTIONS) {
    const attempt = createQuestionAttempt(q, 'test');
    const st = attempt.state;
    const text = q.reads.join(' ');
    if (/控制住球|已经控制|已控制/.test(text)) {
      assert.equal(st.ball.kind, 'held', `${q.id} 题干说已控制球，实际应持球`);
    }
    if (/还在空中|球在空中/.test(text)) {
      assert.ok(st.pendingFly, `${q.id} 题干说球在空中，应保留待接杀状态`);
    }
  }
});


test('单题：题目 kind 与引擎决策 kind 一致', () => {
  for (const q of QUESTIONS) {
    const attempt = createQuestionAttempt(q, 'k');
    assert.equal(attempt.state.decision!.kind, q.kind, `${q.id} 决策类型应一致`);
    assert.ok(['ball-handling', 'off-ball', 'communication'].includes(q.kind), `${q.id} kind 应为稳定枚举`);
  }
});

test('单题：快照校验能拒绝「选项与决策不一致」的旧记录', () => {
  const q = QUESTIONS[0];
  const attempt = createQuestionAttempt(q, 'v');
  const snap: any = {
    version: SNAPSHOT_VERSION,
    engineVersion: ENGINE_VERSION,
    decisionId: attempt.decisionId,
    options: q.options.map((o) => ({ id: o.id, text: o.text, rating: o.rating, action: o.action, explanation: o.explanation })),
    gameState: attempt.state,
  };
  assert.equal(validateSnapshot(snap).ok, true, '正常快照应通过校验');
  // 故意改掉一个动作：文字仍是「传一垒」，动作变成传三垒
  snap.options[0].action = { type: 'throw', to: 'third' };
  const bad = validateSnapshot(snap);
  assert.equal(bad.ok, false, '动作不一致应被拒绝');
});

test('单题：缺少决策定义的旧快照被拒绝', () => {
  const snap: any = { version: SNAPSHOT_VERSION, engineVersion: ENGINE_VERSION, decisionId: 'x', options: [], gameState: {} };
  assert.equal(validateSnapshot(snap).ok, false);
});

test('单题：选项解释（决策理由）在题目定义中可序列化保存', () => {
  for (const q of QUESTIONS) {
    for (const o of q.options) {
      assert.ok(typeof o.explanation === 'string' && o.explanation.length > 0, `${q.id}/${o.id} 应有决策理由`);
    }
  }
});


test('超时与选错可区分：引擎评级为 wrong，但 stats.timeout 单独计数（展示层按 submissionKind 显示「超时」）', () => {
  const q = QUESTIONS[0];
  const attempt = createQuestionAttempt(q, 'to');
  const res = timeoutDecision(attempt.state, attempt.decisionId);
  assert.equal(res.feedback?.rating, 'wrong');
  assert.equal(res.stats.timeout, 1);
  assert.equal(res.stats.wrong, 0);
});



test('新题：双杀后续题球权在二垒、一出局、打者跑向一垒', () => {
  const q = QUESTIONS.find((x) => x.id === 'dp-follow-up-2b')!;
  const a = createQuestionAttempt(q, 'dp');
  assert.equal(a.state.outs, 1);
  assert.equal(a.state.ball.kind, 'held');
  assert.equal((a.state.ball as any).by, '2B');
  assert.ok(a.state.runners.some((r) => r.to === 'first' && !r.out), '打者应在跑向一垒');
});

test('新题：外野接力题球权在左外野、玩家是游击手', () => {
  const q = QUESTIONS.find((x) => x.id === 'outfield-relay-ss')!;
  const a = createQuestionAttempt(q, 'r');
  assert.equal((a.state.ball as any).by, 'LF');
  assert.equal(a.state.playerPosition, 'SS');
  assert.ok(a.state.runners.some((r) => !r.out && !r.scored), '打者应在垒间');
});

test('新题：高飞球已认领题保留待接杀状态', () => {
  const q = QUESTIONS.find((x) => x.id === 'fly-quiet-backup')!;
  const a = createQuestionAttempt(q, 'f');
  assert.ok(a.state.pendingFly, '应在待接杀状态');
});



// ---------- 场景构造器与对照题 ----------
test('场景构造器：拒绝矛盾的球权/跑者/出局状态', () => {
  assert.throws(() => buildScenario({ id: 'x', playerPosition: 'SS', outs: 0, playTime: 0, ball: { kind: 'held', by: 'SS' }, runners: [{ id: 1, base: 'first', from: null, to: null, progress: 1, arrivalTime: 0 }, { id: 2, base: 'first', from: null, to: null, progress: 1, arrivalTime: 0 }], seed: 1 }), /重复占据/);
  assert.throws(() => buildScenario({ id: 'x', playerPosition: 'SS', outs: 0, playTime: 0, ball: { kind: 'held', by: 'SS' }, runners: [{ id: 1, base: 'first', from: 'first', to: 'second', progress: 0.5, arrivalTime: 3 }], seed: 1 }), /同时占垒与推进/);
  assert.throws(() => buildScenario({ id: 'x', playerPosition: 'SS', outs: 0, playTime: 2, ball: { kind: 'held', by: 'SS' }, runners: [{ id: 1, base: null, from: 'first', to: 'second', progress: 0.5, arrivalTime: 1 }], seed: 1 }), /早于当前时间/);
});

test('场景构造器：合法场景可构造且字段一致', () => {
  const st = buildScenario({ id: 'ok', playerPosition: 'SS', outs: 1, playTime: 2.0, ball: { kind: 'held', by: '2B' }, runners: [{ id: 1, base: null, from: 'home', to: 'first', progress: 0.55, arrivalTime: 3.6, forced: true }], batter: { status: 'running', to: 'first', arrivalTime: 3.6 }, forceBases: [], hit: { type: 'grounder', fielder: 'SS', depth: 'shallow', reachable: true }, seed: 11 });
  assert.equal(st.outs, 1);
  assert.equal(st.playTime, 2.0);
  assert.equal((st.ball as any).by, '2B');
  assert.equal(st.runners[0].arrivalTime, 3.6);
});

test('对照题：两出满垒两题的最佳依据不同', () => {
  const a = QUESTIONS.find((q) => q.id === 'A-twoout-loaded-first')!;
  const b = QUESTIONS.find((q) => q.id === 'A-twoout-loaded-third')!;
  assert.equal(a.options.find((o) => o.rating === 'recommended')?.id, 'throw-first');
  assert.equal(b.options.find((o) => o.rating === 'recommended')?.id, 'step-third');
  const sa = createQuestionAttempt(a, 'a').state;
  const sb = createQuestionAttempt(b, 'b').state;
  assert.notEqual(sa.playTime, sb.playTime, '两题的实际时间应不同');
});

test('对照题：双杀继续与控球的打者进度不同', () => {
  const cont = QUESTIONS.find((q) => q.id === 'dp-follow-up-2b')!;
  const hold = QUESTIONS.find((q) => q.id === 'B-dp-hold')!;
  const sc = createQuestionAttempt(cont, 'c').state;
  const sh = createQuestionAttempt(hold, 'h').state;
  assert.ok(sbProgress(sh) > sbProgress(sc), 'B-dp-hold 的打者应更接近一垒');
});

function sbProgress(st: any): number {
  const r = st.runners.find((x: any) => x.to === 'first');
  return r ? r.progress : 0;
}


test('满垒题：封杀关系包含全部被迫跑者的目标垒', () => {
  const a = QUESTIONS.find((q) => q.id === 'A-twoout-loaded-first')!;
  const st = createQuestionAttempt(a, 'a').state;
  assert.deepEqual([...st.forceBases].sort(), ['first', 'home', 'second', 'third'].sort());
});

test('持球移动：球权不变、位置改变、时间增加', () => {
  const q = QUESTIONS.find((x) => x.id === 'C-outfield-control')!;
  const a = createQuestionAttempt(q, 'm');
  const before = JSON.parse(JSON.stringify(a.state));
  const res = submitQuestionAnswer(a, 'hold');
  const holder = (before.ball as any).by;
  assert.equal((res.ball as any).by, holder, '持球人应保持不变');
  assert.notDeepEqual((res.fielders as any)[holder].pos, (before.fielders as any)[holder].pos, '守备员位置应改变');
  assert.ok(res.playTime > before.playTime, '经过时间应增加');
  assert.ok(!res.feedback?.resultText.includes('投手手中') || res.feedback?.resultText.includes('仍由'), '不能宣称球已交给投手');
});




// ---------- 防守计划 / 控球 / 完整记录 ----------
test('防守计划：D 题的接应任务与结构化职责一致', () => {
  const d = QUESTIONS.find((q) => q.id === 'D-cover-2b')!;
  const st = createQuestionAttempt(d, 'd').state;
  assert.equal(st.fielders['2B'].role, 'cover');
  assert.equal(st.fielders['2B'].roleTarget, 'second');
  assert.equal(st.fielders['2B'].task, '守二垒');
  assert.equal(st.fielders['SS'].role, 'relay');
  assert.equal(st.fielders['LF'].role, 'hold');
});

test('普通控球：球权不变、不换打者、跑者仍在途', () => {
  const q = QUESTIONS.find((x) => x.id === 'B-dp-hold')!;
  const a = createQuestionAttempt(q, 'h');
  const before = JSON.parse(JSON.stringify(a.state));
  const res = submitQuestionAnswer(a, 'hold');
  assert.equal((res.ball as any).by, '2B', '球权应仍在二垒手');
  assert.equal(res.battersFaced, before.battersFaced, '不应换打者');
  assert.ok(res.runners.some((r) => r.to === 'first' && !r.out), '打者应仍在跑垒');
});

test('完整作答记录：最佳也能保存', () => {
  setStorage(memoryStorage());
  const rec: any = { attemptId: 't1', questionId: 'q', questionVersion: 1, engineVersion: ENGINE_VERSION, position: '1B', tag: 'x', mode: 'formal', optionOrder: ['a'], picked: 'a', submissionKind: 'choice', rating: 'recommended', resultText: 'r', elapsedMs: 1000, usedHint: false, at: 1, snapshot: null };
  assert.equal(saveAttempts([rec]).ok, true);
  assert.equal(loadAttempts().length, 1);
});


test('防守计划：自动处理按计划传向二垒，不被最近跑者覆盖', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-relay-ss')!;
  const a = createQuestionAttempt(q, 'plan');
  assert.equal(a.state.planTarget, 'second', '场景应保存计划目标');
  const res = submitQuestionAnswer(a, 'relay');
  const adv = advance(res);
  const throws = (adv.feedback?.route ?? []).filter((r: any) => r.kind === 'throw');
  // 第一段可能因随机失败而偏出，但绝不能改成「传一垒」
  assert.ok(!throws.some((r: any) => r.to === 'first'), '不应被最近跑者（一垒）覆盖');
  assert.ok(throws.every((r: any) => r.to === 'second' || r.to === 'SS'), '回传目标应为计划中的二垒或接力手');
});




// ---------- 统一保存服务 ----------
function mkPending(attemptId: string, over: Partial<PendingAttempt> = {}): PendingAttempt {
  return {
    attemptId, mode: 'formal', questionId: 'q1', questionVersion: 1, engineVersion: ENGINE_VERSION,
    position: '1B', tag: '无球补位', optionOrder: ['a', 'b'], picked: 'a', submissionKind: 'choice',
    rating: 'recommended', resultText: 'r', elapsedMs: 1000, usedHint: false, at: 1,
    snapshot: mkSnap('q1'), needWrong: false, wrongRecord: null, ...over,
  };
}
function mkWrong(id: string): any {
  return { id, halfInningId: 'h', decisionId: 'd', scenario: 'question:q1', rating: 'wrong', at: 1, snapshot: mkSnap('d'), practice: [], firstPickId: 'a', firstPickText: 'A', firstRating: 'wrong', firstReason: 'r', firstResultText: 'r', submissionKind: 'choice' };
}
function flakyStorage(failKeys: Set<string>): any {
  const mem = memoryStorage();
  return { get: (k: string) => mem.get(k), set: (k: string, v: string) => (failKeys.has(k) ? false : mem.set(k, v)), remove: (k: string) => mem.remove(k) };
}

test('保存：最佳作答只存完整记录，不进错题', () => {
  setStorage(memoryStorage());
  assert.equal(saveAttempt(mkPending('a1')).ok, true);
  assert.equal(loadAttempts().length, 1);
  assert.equal(loadWrongAnswers().length, 0);
});

test('保存：非最佳同时存完整记录与错题', () => {
  setStorage(memoryStorage());
  const r = saveAttempt(mkPending('a2', { rating: 'wrong', needWrong: true, wrongRecord: mkWrong('w2') }));
  assert.equal(r.ok, true);
  assert.equal(loadAttempts().length, 1);
  assert.equal(loadWrongAnswers().length, 1);
});

test('保存：同一 attemptId 重复提交只保留一条', () => {
  setStorage(memoryStorage());
  assert.equal(saveAttempt(mkPending('a3')).ok, true);
  assert.equal(saveAttempt(mkPending('a3')).ok, true);
  assert.equal(loadAttempts().length, 1);
});

test('保存：完整记录首次失败，重试后成功', () => {
  const fail = new Set(['bbt.attempts.v1']);
  setStorage(flakyStorage(fail));
  const r1 = saveAttempt(mkPending('a4'));
  assert.equal(r1.ok, false);
  assert.equal(loadAttempts().length, 0);
  fail.clear();
  const r2 = saveAttempt(mkPending('a4'));
  assert.equal(r2.ok, true);
  assert.equal(loadAttempts().length, 1);
});

test('保存：完整记录成功但错题失败，重试后各一条', () => {
  const fail = new Set(['bbt.wrong.v1']);
  setStorage(flakyStorage(fail));
  const p = mkPending('a5', { rating: 'wrong', needWrong: true, wrongRecord: mkWrong('w5') });
  const r1 = saveAttempt(p);
  assert.equal(r1.ok, false);
  assert.equal((r1 as any).reason, 'wrong');
  assert.equal(loadAttempts().length, 1);
  assert.equal(loadWrongAnswers().length, 0);
  fail.clear();
  const r2 = saveAttempt(p);
  assert.equal(r2.ok, true);
  assert.equal(loadAttempts().length, 1);
  assert.equal(loadWrongAnswers().length, 1);
});

test('保存：容量满时新增失败，旧数据不变', () => {
  const mem = memoryStorage(); setStorage(mem);
  saveAttempt(mkPending('x0'));
  const more = Array.from({ length: 499 }, (_, i) => ({ attemptId: 'y' + i, questionId: 'q' }));
  saveAttempts([...loadAttempts(), ...more] as any);
  assert.equal(loadAttempts().length, 500);
  const r = saveAttempt(mkPending('new'));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'full');
  assert.equal(loadAttempts().length, 500);
  // 已存在且内容一致的 attemptId 即使容量满也允许幂等重试
  const okExisting = saveAttempt(mkPending('x0'));
  assert.equal(okExisting.ok, true);
  assert.equal(loadAttempts().length, 500);
});

test('保存：重练以 replay 记录并关联原错题，重试不重复追加练习历史', () => {
  setStorage(memoryStorage());
  saveWrongAnswers([{ ...mkWrong('w7'), practice: [] }] as any);
  const pr = { attemptId: 'p1', at: 2, picked: 'a', rating: 'wrong', reason: 'r', resultText: 'r', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 1000 };
  const pending = mkPending('p1', { rating: 'wrong', at: 2, mode: 'replay', needWrong: false, sourceWrongId: 'w7', practiceRec: pr });
  assert.equal(saveAttempt(pending).ok, true);
  assert.equal(saveAttempt(pending).ok, true);
  assert.equal(loadAttempts().length, 1);
  const w = loadWrongAnswers().find((x) => x.id === 'w7')!;
  assert.equal(w.practice.length, 1);
  assert.equal(loadAttempts()[0].mode, 'replay');
});



// ---------- 保存：读取状态、重练元数据、幂等/冲突 ----------
function throwingStorage(): any {
  return { get: () => { throw new Error('boom'); }, set: () => true, remove: () => {} };
}

test('保存：完整记录 JSON 损坏时拒绝写入且原始内容不变', () => {
  const mem = memoryStorage(); setStorage(mem);
  mem.set('bbt.attempts.v1', '{bad-json');
  const r = saveAttempt(mkPending('c1'));
  assert.equal(r.ok, false);
  assert.equal((r as any).reason, 'attempt');
  assert.equal((r as any).detail, 'corrupt');
  assert.equal(mem.get('bbt.attempts.v1'), '{bad-json');
});

test('保存：错题数据损坏时拒绝覆盖', () => {
  const mem = memoryStorage(); setStorage(mem);
  mem.set('bbt.wrong.v1', '{bad-json');
  const r = saveAttempt(mkPending('c2', { rating: 'wrong', needWrong: true, wrongRecord: mkWrong('w2') }));
  assert.equal(r.ok, false);
  assert.equal((r as any).reason, 'wrong');
  assert.equal((r as any).detail, 'corrupt');
  assert.equal(mem.get('bbt.wrong.v1'), '{bad-json');
});

test('保存：存在部分无效条目时拒绝覆盖', () => {
  const mem = memoryStorage(); setStorage(mem);
  const good = { attemptId: 'a1', questionId: 'q' };
  mem.set('bbt.attempts.v1', JSON.stringify([good, { nope: true }]));
  const r = saveAttempt(mkPending('c3'));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'partial');
  assert.ok(mem.get('bbt.attempts.v1')!.includes('nope'));
});

test('保存：读取抛异常返回 unavailable，且不写入', () => {
  setStorage(throwingStorage());
  const r = saveAttempt(mkPending('c4'));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'unavailable');
});

test('保存：完整记录成功、错题读取失败后恢复重试，各只有一条', () => {
  const mem = memoryStorage(); setStorage(mem);
  mem.set('bbt.wrong.v1', '{bad-json');
  const p = mkPending('c5', { rating: 'wrong', needWrong: true, wrongRecord: mkWrong('w5') });
  const r1 = saveAttempt(p);
  assert.equal(r1.ok, false);
  assert.equal((r1 as any).reason, 'wrong');
  assert.equal(JSON.parse(mem.get('bbt.attempts.v1')!).length, 1);
  mem.remove('bbt.wrong.v1');
  const r2 = saveAttempt(p);
  assert.equal(r2.ok, true);
  assert.equal(JSON.parse(mem.get('bbt.attempts.v1')!).length, 1);
  assert.equal(JSON.parse(mem.get('bbt.wrong.v1')!).length, 1);
});

test('保存：原错题不存在时返回 source-missing', () => {
  setStorage(memoryStorage());
  const pr = { attemptId: 'p9', at: 1, picked: 'a', rating: 'wrong', reason: 'r', resultText: 'r', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 1000 };
  const r = saveAttempt(mkPending('p9', { rating: 'wrong', mode: 'replay', sourceWrongId: 'nope', practiceRec: pr }));
  assert.equal(r.ok, false);
  assert.equal((r as any).reason, 'practice');
  assert.equal((r as any).detail, 'source-missing');
});

test('保存：重练保存真实题目版本，未知版本记为 null', () => {
  setStorage(memoryStorage());
  saveWrongAnswers([{ ...mkWrong('w7'), practice: [] }] as any);
  const pr = { attemptId: 'p7', at: 1, picked: 'a', rating: 'wrong', reason: 'r', resultText: 'r', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 1000 };
  saveAttempt(mkPending('p7', { rating: 'wrong', mode: 'replay', questionVersion: 3, sourceWrongId: 'w7', practiceRec: pr }));
  assert.equal(loadAttempts()[0].questionVersion, 3);
  saveAttempt(mkPending('p8', { rating: 'wrong', mode: 'replay', questionVersion: null, sourceWrongId: 'w7', practiceRec: { ...pr, attemptId: 'p8' } }));
  assert.equal(loadAttempts()[1].questionVersion, null);
});

test('保存：重试不改变耗时、时间戳或 attemptId', () => {
  setStorage(memoryStorage());
  const p = mkPending('c6', { elapsedMs: 1234, at: 777 });
  saveAttempt(p);
  saveAttempt(p);
  const a = loadAttempts();
  assert.equal(a.length, 1);
  assert.equal(a[0].attemptId, 'c6');
  assert.equal(a[0].elapsedMs, 1234);
  assert.equal(a[0].at, 777);
});

test('保存：重复提交旧首次作答不清除已有练习历史', () => {
  setStorage(memoryStorage());
  const first = mkWrong('w10');
  saveWrongAnswers([{ ...first, practice: [{ attemptId: 'old', at: 1, picked: 'a', rating: 'wrong', reason: '', resultText: '', engineVersion: ENGINE_VERSION, submissionKind: 'choice' }] }] as any);
  const r = saveAttempt(mkPending('c7', { rating: 'wrong', needWrong: true, wrongRecord: first }));
  assert.equal(r.ok, true);
  const w = loadWrongAnswers()[0];
  assert.equal(w.practice.length, 1, '练习历史应保留');
});

test('保存：同 ID 不同首次作答内容返回 conflict 且原数据不变', () => {
  setStorage(memoryStorage());
  const first = mkWrong('w11');
  saveWrongAnswers([first] as any);
  const changed = { ...first, firstPickId: 'different' };
  const r = saveAttempt(mkPending('c8', { rating: 'wrong', picked: 'different', needWrong: true, wrongRecord: changed }));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'conflict');
  assert.equal(loadWrongAnswers()[0].firstPickId, first.firstPickId);
});




test('作答计时：阅读阶段不计入，开始后才计时（已由 answerSession 统一实现）', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 'read', now: () => t });
  t = 8000; // 阅读 8 秒
  assert.equal(s.remainingMs(), 5000, '未开始仍是完整窗口');
  s.start();
  assert.equal(s.remainingMs(), 5000);
  t = 9500;
  assert.equal(s.remainingMs(), 3500, '只消耗开始后的 1.5 秒');
});




// ---------- 第 2 轮：真实快照贯通 / 冲突 / 校验 / 读取异常 ----------
test('贯通：真实题目 version=3 进入快照、错题与重练记录', () => {
  setStorage(memoryStorage());
  const q3 = { ...QUESTIONS[0], version: 3 };
  const attempt = createQuestionAttempt(q3, 'chain');
  const snap = buildQuestionSnapshot(attempt, attempt.state, 'choice');
  assert.equal(snap.questionId, q3.id);
  assert.equal(snap.questionVersion, 3);
  const picked = q3.options.find((o) => o.rating !== 'recommended')!;
  const wrongRec: any = {
    id: `${q3.id}:v3:chain:${picked.id}`, halfInningId: `Q-${q3.id}`, decisionId: attempt.decisionId,
    scenario: `question:${q3.id}`, rating: picked.rating, at: 1, snapshot: snap, practice: [],
    firstPickId: picked.id, firstPickText: picked.text, firstRating: picked.rating,
    firstReason: '', firstResultText: '', submissionKind: 'choice',
  };
  const formal: PendingAttempt = {
    attemptId: 'chain', mode: 'formal', questionId: q3.id, questionVersion: q3.version,
    engineVersion: ENGINE_VERSION, position: q3.position, tag: q3.tag,
    optionOrder: q3.options.map((o) => o.id), picked: picked.id, submissionKind: 'choice',
    rating: picked.rating, resultText: '', elapsedMs: 500, usedHint: false, at: 1,
    snapshot: snap, needWrong: true, wrongRecord: wrongRec,
  };
  assert.equal(saveAttempt(formal).ok, true);
  const wrong = loadWrongAnswers().find((w) => w.id === wrongRec.id)!;
  assert.equal(wrong.snapshot!.questionId, q3.id);
  assert.equal(wrong.snapshot!.questionVersion, 3);
  const pr = { attemptId: 'chain-r', at: 2, picked: picked.id, rating: picked.rating, reason: '', resultText: '', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 800 };
  const replay = buildReplayPending(wrong, pr, ENGINE_VERSION);
  assert.equal(replay.questionId, q3.id);
  assert.equal(replay.questionVersion, 3);
  assert.equal(saveAttempt(replay).ok, true);
  const ra = loadAttempts().find((a) => a.attemptId === 'chain-r')!;
  assert.equal(ra.questionId, q3.id);
  assert.equal(ra.questionVersion, 3);
});

test('保存：同 attemptId 改变 questionId 返回 conflict', () => {
  setStorage(memoryStorage());
  assert.equal(saveAttempt(mkPending('d1')).ok, true);
  const r = saveAttempt(mkPending('d1', { questionId: 'other' }));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'conflict');
});

test('保存：同 attemptId 改变版本返回 conflict', () => {
  setStorage(memoryStorage());
  assert.equal(saveAttempt(mkPending('d2')).ok, true);
  assert.equal((saveAttempt(mkPending('d2', { questionVersion: 2 })) as any).detail, 'conflict');
});

test('保存：同一快照仅属性顺序不同，幂等成功', () => {
  setStorage(memoryStorage());
  const p = mkPending('d3');
  assert.equal(saveAttempt(p).ok, true);
  const src: any = p.snapshot as any;
  const reordered: any = {};
  Object.keys(src).reverse().forEach((k) => { reordered[k] = src[k]; });
  assert.equal(saveAttempt({ ...p, snapshot: reordered }).ok, true);
  assert.equal(loadAttempts().length, 1);
});

test('保存：缺少必要关联信息时拒绝且存储不变', () => {
  setStorage(memoryStorage());
  const r1 = saveAttempt(mkPending('d4', { needWrong: true, wrongRecord: null }));
  assert.equal(r1.ok, false);
  assert.equal((r1 as any).detail, 'invalid-pending');
  const r2 = saveAttempt(mkPending('d5', { mode: 'replay', sourceWrongId: undefined, practiceRec: null }));
  assert.equal(r2.ok, false);
  assert.equal((r2 as any).detail, 'invalid-pending');
  assert.equal(loadAttempts().length, 0);
});

test('保存：同一重练 attemptId、不同内容返回 conflict', () => {
  setStorage(memoryStorage());
  saveWrongAnswers([{ ...mkWrong('w12'), practice: [] }] as any);
  const base = { attemptId: 'r1', at: 5, picked: 'a', rating: 'wrong', reason: 'r', resultText: 'r', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 1000 };
  assert.equal(saveAttempt(mkPending('r1', { rating: 'wrong', at: 5, mode: 'replay', sourceWrongId: 'w12', practiceRec: base })).ok, true);
  const changed = { ...base, elapsedMs: 999 };
  const r = saveAttempt(mkPending('r1', { rating: 'wrong', at: 5, elapsedMs: 999, mode: 'replay', sourceWrongId: 'w12', practiceRec: changed }));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'conflict');
});

test('迁移：读取标记抛异常时失败且不写标记', () => {
  let markerWritten = false;
  const mem = memoryStorage();
  setStorage({
    get: (k: string) => { if (k === 'bbt.wrong.migrated') throw new Error('boom'); return mem.get(k); },
    set: (k: string, v: string) => { if (k === 'bbt.wrong.migrated') markerWritten = true; return mem.set(k, v); },
    remove: (k: string) => mem.remove(k),
  });
  const r = migrateLegacy();
  assert.equal(r.status, 'failed');
  assert.equal(markerWritten, false);
});

test('清空：确认读取失败时不误报成功', () => {
  const mem = memoryStorage();
  setStorage({ get: () => { throw new Error('boom'); }, set: (k: string, v: string) => mem.set(k, v), remove: (k: string) => mem.remove(k) });
  assert.equal(clearWrongAnswers(), false);
});


test('保存：快照中 undefined 字段经 JSON 序列化后仍幂等', () => {
  setStorage(memoryStorage());
  const p = mkPending('u1');
  const withUndef: any = { ...p, snapshot: { ...(p.snapshot as any), extra: undefined } };
  assert.equal(saveAttempt(withUndef).ok, true);
  const roundTripped: any = { ...withUndef, snapshot: JSON.parse(JSON.stringify(withUndef.snapshot)) };
  assert.equal(saveAttempt(roundTripped).ok, true);
  assert.equal(loadAttempts().length, 1);
});





// ---------- 第 3 轮：统一作答会话与提交冻结 ----------
test('会话：阅读 8 秒后开始，答题 1.5 秒记 1500', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 's1', now: () => t, dateNow: () => 1000 });
  t = 8000;
  s.start();
  t = 9500;
  const f = s.submit('a')!;
  assert.equal(f.submissionKind, 'choice');
  assert.equal(f.elapsedMs, 1500);
  assert.equal(f.at, 1000);
});

test('会话：4999ms 接受，5000ms 与 5001ms 判超时', () => {
  const mk = () => { let t = 0; const s = createAnswerSession({ attemptId: 's', now: () => t }); s.start(); return { s, set: (v: number) => { t = v; } }; };
  const a = mk(); a.set(4999); assert.equal(a.s.submit('x')!.submissionKind, 'choice');
  const b = mk(); b.set(5000); assert.equal(b.s.submit('x')!.submissionKind, 'timeout');
  const c = mk(); c.set(5001); assert.equal(c.s.submit('x')!.submissionKind, 'timeout');
});

test('会话：后台延迟 20 秒才处理，超时且 elapsedMs=5000', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 's3', now: () => t });
  s.start();
  t = 20000;
  const f = s.submit('a')!;
  assert.equal(f.submissionKind, 'timeout');
  assert.equal(f.elapsedMs, 5000);
  assert.equal(f.picked, null);
  assert.ok((f.lateByMs ?? 0) >= 15000);
});

test('会话：重复 start 不延长截止时间', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 's4', now: () => t });
  s.start();
  t = 4000;
  s.start();
  t = 5000;
  assert.equal(s.isExpired(), true);
  assert.equal(s.submit('a')!.submissionKind, 'timeout');
});

test('会话：首次提交后锁定，后续调用返回 null', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 's5', now: () => t });
  s.start();
  t = 1000;
  assert.ok(s.submit('a'));
  assert.equal(s.submit('b'), null);
  t = 6000;
  assert.equal(s.submit('c'), null);
});

test('会话：冻结后时钟继续走不改变结果（引擎耗时不计入）', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 's6', now: () => t });
  s.start();
  t = 1200;
  const f = s.submit('a')!;
  t = 9000;
  assert.equal(f.elapsedMs, 1200);
  assert.equal(f.picked, 'a');
});

test('会话：新一题创建新会话，不受旧锁影响', () => {
  let t = 0;
  const s1 = createAnswerSession({ attemptId: 'a', now: () => t });
  s1.start(); s1.submit('x');
  const s2 = createAnswerSession({ attemptId: 'b', now: () => t });
  assert.equal(s2.locked(), false);
  s2.start();
  t = 100;
  assert.equal(s2.submit('y')!.attemptId, 'b');
});

test('校验：practiceRec 与待保存记录的耗时不一致时拒绝且存储不变', () => {
  setStorage(memoryStorage());
  saveWrongAnswers([{ ...mkWrong('w20'), practice: [] }] as any);
  const pr = { attemptId: 'v1', at: 1, picked: 'a', rating: 'wrong', reason: 'r', resultText: 'r', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 1000 };
  const r = saveAttempt(mkPending('v1', { rating: 'wrong', at: 1, elapsedMs: 2000, mode: 'replay', sourceWrongId: 'w20', practiceRec: pr }));
  assert.equal(r.ok, false);
  assert.equal((r as any).detail, 'invalid-pending');
  assert.equal(loadAttempts().length, 0);
});

test('冲突：同一练习 ID 改变 reason 返回 conflict', () => {
  setStorage(memoryStorage());
  saveWrongAnswers([{ ...mkWrong('w21'), practice: [] }] as any);
  const pr = { attemptId: 'v2', at: 1, picked: 'a', rating: 'wrong', reason: 'r', resultText: 'r', engineVersion: ENGINE_VERSION, submissionKind: 'choice' as const, elapsedMs: 1000 };
  assert.equal(saveAttempt(mkPending('v2', { rating: 'wrong', at: 1, mode: 'replay', sourceWrongId: 'w21', practiceRec: pr })).ok, true);
  const changed = { ...pr, reason: 'other' };
  assert.equal((saveAttempt(mkPending('v2', { rating: 'wrong', at: 1, mode: 'replay', sourceWrongId: 'w21', practiceRec: changed })) as any).detail, 'conflict');
});

test('冲突：同一作答 ID 改变 usedHint 或分类字段返回 conflict', () => {
  setStorage(memoryStorage());
  assert.equal(saveAttempt(mkPending('v3')).ok, true);
  assert.equal((saveAttempt(mkPending('v3', { usedHint: true })) as any).detail, 'conflict');
  assert.equal((saveAttempt(mkPending('v3', { tag: 'other' })) as any).detail, 'conflict');
  assert.equal((saveAttempt(mkPending('v3', { contrastGroup: 'A' })) as any).detail, 'conflict');
});



// ---------- 第 4 轮：计划驱动的真实接力 ----------
test('接力：二垒玩家守垒时，队友游击仍执行接力，最终球到二垒', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  let ok = false;
  for (let i = 0; i < 80 && !ok; i++) {
    const a = createQuestionAttempt(q, `relay2-${i}`);
    const st = { ...a.state, drawIndex: i };
    const res = submitQuestionAnswer({ ...a, state: st }, 'cover');
    const adv = advance(res);
    const route = adv.feedback?.route ?? [];
    const hasLFSS = route.some((r: any) => r.from === 'LF' && r.to === 'SS');
    const hasSS2B = route.some((r: any) => r.from === 'SS' && r.to === 'second');
    if (hasLFSS && hasSS2B) {
      ok = true;
      assert.equal(route.length, 2, '应有两段传球');
      assert.equal(adv.ball.kind, 'held');
      assert.equal(adv.ball.by, '2B', '最终球权在二垒接应者');
      assert.equal(adv.plan, null, '完成后清除计划');
    }
  }
  assert.ok(ok, '应能找到两段都成功的场景');
});

test('接力：第一段失败或无人接应时只发生一段（不变量）', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  const a = createQuestionAttempt(q, 'relay-fail-0');
  const st = { ...a.state, drawIndex: 0 };
  const res = submitQuestionAnswer({ ...a, state: st }, 'cover');
  const adv = advance(res);
  const route = adv.feedback?.route ?? [];
  if (adv.ball.kind === 'loose') {
    assert.ok(!route.some((r: any) => r.from === 'SS' && r.to === 'second'), '球未控制时不得有第二段');
  }
});

test('接力：完成后再次推进不循环重复路线', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  let ok = false;
  for (let i = 0; i < 80 && !ok; i++) {
    const a = createQuestionAttempt(q, `relay-loop-${i}`);
    const st = { ...a.state, drawIndex: i };
    const res = submitQuestionAnswer({ ...a, state: st }, 'cover');
    const adv = advance(res);
    if (adv.ball.kind === 'held' && adv.ball.by === '2B') {
      ok = true;
      const again = advance(adv);
      assert.equal(again.plan, null, '完成后不应保留计划');
      if (again.phase === 'feedback') {
        const route2 = again.feedback?.route ?? [];
        assert.ok(!route2.some((r: any) => r.from === 'SS' && r.to === 'second'), '不应重复接力');
      }
    }
  }
  assert.ok(ok, '应能找到接力完成场景');
});

test('计划：玩家偏离计划时不偷偷执行原接力', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-relay-ss')!;
  for (let i = 0; i < 12; i++) {
    const a = createQuestionAttempt(q, `dev-${i}`);
    const res = submitQuestionAnswer(a, 'cover');
    const adv = advance(res);
    const route = adv.feedback?.route ?? [];
    assert.ok(!route.some((r: any) => r.from === 'LF' && r.to === 'SS'), '不应把球偷偷传给没接力的游击');
  }
});

test('接力：新球不继承旧计划', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  let ok = false;
  for (let i = 0; i < 80 && !ok; i++) {
    const a = createQuestionAttempt(q, `plan-clear-${i}`);
    const st = { ...a.state, drawIndex: i };
    const res = submitQuestionAnswer({ ...a, state: st }, 'cover');
    const adv = advance(res);
    if (adv.plan == null) {
      ok = true;
      const next = advance(adv);
      assert.ok(next.plan == null, '新球不应继承 plan');
      assert.ok(next.planTarget == null, '新球不应继承 planTarget');
    }
  }
  assert.ok(ok, '应能找到接力完成场景');
});

test('会话：截止前 submit(null) 不提交、不锁定', () => {
  let t = 0;
  const s = createAnswerSession({ attemptId: 'n1', now: () => t });
  s.start();
  t = 1000;
  assert.equal(s.submit(null), null, '截止前无选项不应提交');
  assert.equal(s.locked(), false, '不应锁定');
  t = 2000;
  const f = s.submit('a')!;
  assert.equal(f.submissionKind, 'choice');
  assert.equal(f.picked, 'a');
});



// ---------- 第 5 轮：统一执行入口 ----------
test('统一执行：正式与重练在同快照/同选择下结果一致', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  const a = createQuestionAttempt(q, 'uni');
  const formal = executeQuestionAnswer(a.state, a.decisionId, 'cover');
  // 模拟重练：快照经 JSON 往返后再执行
  const restored = JSON.parse(JSON.stringify(a.state));
  const replay = executeQuestionAnswer(restored, restored.decisionId, 'cover');
  assert.equal(formal.playerRating, replay.playerRating);
  assert.equal(formal.resultText, replay.resultText);
  assert.deepEqual(formal.route, replay.route);
  assert.equal(formal.finalState.playTime, replay.finalState.playTime);
  assert.equal(formal.finalState.outs, replay.finalState.outs);
  assert.equal(formal.finalState.runs, replay.finalState.runs);
  assert.deepEqual(formal.finalState.runners, replay.finalState.runners);
  assert.deepEqual(formal.finalState.ball, replay.finalState.ball);
});

test('统一执行：超时不执行任何动作', () => {
  const q = QUESTIONS[0];
  const a = createQuestionAttempt(q, 'uni-timeout');
  const exec = executeQuestionAnswer(a.state, a.decisionId, null);
  assert.equal(exec.playerRating, 'timeout');
  assert.equal(exec.finalState.outs, a.state.outs);
  assert.equal(exec.finalState.runs, a.state.runs);
  assert.deepEqual(exec.route, []);
});


// ---------- 第 6 轮：接应到位时间 ----------
test('接应到位：二垒手离二垒太远时，球到时未到位（无人接应）', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  const a = createQuestionAttempt(q, 'far-2b');
  const st = { ...a.state, fielders: { ...a.state.fielders, '2B': { ...a.state.fielders['2B'], pos: [420, 60] as [number, number] } } };
  const exec = executeQuestionAnswer(st, a.decisionId, 'cover');
  // 太远时球不应被二垒手接住，而是「无人接应」的活球
  assert.equal(exec.finalState.ball.kind, 'loose', `太远应无人接应，实际球权：${JSON.stringify(exec.finalState.ball)}`);
  assert.ok(/未到位/.test(exec.resultText), `应说明未到位，实际：${exec.resultText}`);
  assert.notEqual(exec.finalState.ball.kind === 'held' ? exec.finalState.ball.by : null, '2B', '太远不应由二垒手接住');
});

test('接应到位：近处二垒手能接住回传（固定 drawIndex=0）', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  const a = createQuestionAttempt(q, 'near-2b');
  const st = { ...a.state, drawIndex: 0 };
  const exec = executeQuestionAnswer(st, a.decisionId, 'cover');
  assert.equal(exec.finalState.ball.kind, 'held', `近处应接住，实际：${exec.resultText}`);
  assert.equal(exec.finalState.ball.by, '2B');
});

test('执行停止原因：接力完成或到达下一次判断', () => {
  const q = QUESTIONS.find((x) => x.id === 'D-cover-2b')!;
  const a = createQuestionAttempt(q, 'stop-reason');
  const exec = executeQuestionAnswer({ ...a.state, drawIndex: 0 }, a.decisionId, 'cover');
  assert.ok(['plan-complete', 'next-player-decision', 'loose-ball', 'play-ended'].includes(exec.stopReason), `停止原因应明确：${exec.stopReason}`);
  assert.equal(exec.questionEnded, true);
  assert.notEqual(exec.stopReason, 'invalid-state');
});


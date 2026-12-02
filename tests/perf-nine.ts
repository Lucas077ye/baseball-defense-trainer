// 九人性能重测（正式 advanceTo 入口）
// 运行：node node_modules\esbuild\bin\esbuild tests/perf-nine.ts --bundle --format=cjs --platform=node --outfile=tests/.perf-nine.cjs && node tests/.perf-nine.cjs
//
// 结束条件：内野/飞球 = catch；恢复 = recoveryComplete。
// 超时、耗尽、异常、重复或跨方式不一致 → 非零退出码。

import { performance } from 'node:perf_hooks';
import { vec2 } from '../src/domain/geometry';
import { degToRad } from '../src/domain/units';
import {
  ballStateAt,
  createAdvanceState,
  createBallBody,
  createFielderBody,
  createFlyingBall,
  createRunnerBody,
  fielderPositionAt,
  resumeSimulation,
  runnerPositionAt,
  type AdvanceState,
} from '../src/simulation/advance';
import { buildGroundRoll } from '../src/simulation/motion';
import { linePath } from '../src/simulation/path';
import { advanceTo } from '../src/simulation/drive';
import { decideCatch } from '../src/simulation/catch';

const GROUND = {
  field: { baseDistance: 27.432, infieldRadius: 50, outfieldRadius: 110 },
  speedRetention: 0.6,
  infieldDecel: 2,
  outfieldDecel: 1.5,
};

const COORDS: Record<string, { x: number; y: number }> = {
  p: { x: 0, y: 18 },
  c: { x: 0, y: -3 },
  '1b': { x: 19, y: 19 },
  '2b': { x: 8, y: 34 },
  '3b': { x: -19, y: 19 },
  ss: { x: -8, y: 34 },
  lf: { x: -30, y: 55 },
  cf: { x: 0, y: 62 },
  rf: { x: 30, y: 55 },
};

const OUTFIELD = new Set(['lf', 'cf', 'rf']);
const TIME_TOL = 1e-6;

function nineFielders() {
  return Object.entries(COORDS).map(([id, at]) =>
    createFielderBody({
      id,
      position: id.toUpperCase() as 'P',
      startPosition: vec2(at.x, at.y),
      target: vec2(at.x, at.y),
      speed: 5.5,
      targetKind: OUTFIELD.has(id) ? 'auto' : 'manual',
    }),
  );
}

function runner() {
  return createRunnerBody({
    id: 'batter',
    path: linePath(vec2(0, 0), vec2(27.4, 0)),
    speed: 7,
  });
}

type Scenario = 'infield' | 'fly' | 'recovery';

const EXPECTED_END: Record<Scenario, 'catch' | 'recoveryComplete'> = {
  infield: 'catch',
  fly: 'catch',
  recovery: 'recoveryComplete',
};

function build(scenario: Scenario) {
  if (scenario === 'infield') {
    // 球沿 x=8 滚向二垒手站位，首次候选应为 2b
    const ball = createBallBody({
      id: 'ball',
      roll: buildGroundRoll({ start: vec2(8, 20), direction: vec2(0, 1), initialSpeed: 8, decels: [0.5] }),
      startTime: 0,
    });
    return createAdvanceState({ ball, fielders: nineFielders(), runners: [runner()] });
  }
  if (scenario === 'fly') {
    const ball = createFlyingBall({
      id: 'ball',
      commandId: 'ball#0',
      startTime: 0,
      launch: {
        speed: 45,
        launchAngle: degToRad(32),
        horizontalAngle: degToRad(-12),
        contactHeight: 1,
        dragK: 0.006,
      },
      ground: GROUND,
    });
    return createAdvanceState({ ball, fielders: nineFielders(), runners: [runner()] });
  }
  const ball = createBallBody({
    id: 'ball',
    roll: buildGroundRoll({ start: vec2(0, 20), direction: vec2(0, 1), initialSpeed: 10, decels: [0.8] }),
    startTime: 0,
  });
  return createAdvanceState({ ball, fielders: nineFielders(), runners: [runner()] });
}

interface DecisionRecord {
  time: number;
  candidates: string[];
  pick: string;
  result: 'drop' | 'catch';
}

interface EventRecord {
  time: number;
  reason: string;
}

interface RunOutcome {
  calls: number;
  durations: number[];
  totalMs: number;
  state: AdvanceState;
  events: EventRecord[];
  decisions: DecisionRecord[];
  endReason: 'catch' | 'recoveryComplete' | 'timeLimit' | 'exhausted' | 'error';
  firstSuccessfulCatch: string | null;
  dropper: string | null;
  owner: string | null;
  errors: string[];
  recoveryAfterDrop: boolean | null;
  everInRecovery: boolean;
  snapshot: string;
}

const round6 = (value: number) => Number(value.toFixed(6));

function snapshotOf(state: AdvanceState): string {
  const ballPos = state.ball ? ballStateAt(state.ball, state.time).position : { x: 0, y: 0 };
  return JSON.stringify({
    owner: state.ballOwner,
    t: round6(state.time),
    ball: [Number(ballPos.x.toFixed(4)), Number(ballPos.y.toFixed(4))],
    fielders: state.fielders.map((f) => {
      const p = fielderPositionAt(f, state.time);
      return [f.id, Number(p.x.toFixed(4)), Number(p.y.toFixed(4)), f.movementRevision];
    }),
    runner: Number(runnerPositionAt(state.runners[0], state.time).x.toFixed(4)),
    reported: [...state.reportedEvents].sort(),
  });
}

function runScenario(scenario: Scenario, mode: 'continuous' | 'small', until = 20): RunOutcome {
  const durations: number[] = [];
  const errors: string[] = [];
  const events: EventRecord[] = [];
  const decisions: DecisionRecord[] = [];
  let calls = 0;
  let state = build(scenario);
  let endReason: RunOutcome['endReason'] = 'timeLimit';
  let recoveryAfterDrop: boolean | null = null;
  let everInRecovery = false;
  const startAll = performance.now();

  for (let guard = 0; guard < 4000; guard += 1) {
    if (state.paused) state = resumeSimulation(state);
    if (state.recovery) everInRecovery = true;
    const target = mode === 'small' ? Math.min(state.time + 0.1, until) : until;
    const t0 = performance.now();
    let result;
    try {
      result = advanceTo(state, target);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      endReason = 'error';
      break;
    }
    durations.push(performance.now() - t0);
    calls += 1;

    if (result.pause && result.pause.reason !== 'paused') {
      const pause = result.pause;
      const pending = pause.state.pendingCatch;
      events.push({ time: round6(pause.time), reason: pause.reason });

      if (pause.reason === 'catchChoice' && pending) {
        const first = decisions.length === 0;
        const pick = pending.candidates[0];
        const resultKind: 'drop' | 'catch' =
          scenario === 'recovery' ? (first ? 'drop' : 'catch') : first && scenario === 'infield' ? 'drop' : 'catch';
        decisions.push({ time: round6(pause.time), candidates: [...pending.candidates].sort(), pick, result: resultKind });
        const decided = decideCatch(pause.state, {
          opportunityId: pending.id,
          fielderId: pick,
          result: resultKind,
        });
        if (resultKind === 'drop' && recoveryAfterDrop === null) {
          recoveryAfterDrop = decided.recovery !== null;
        }
        state = decided;
        if (state.recovery) everInRecovery = true;
        if (resultKind === 'catch') {
          endReason = 'catch';
          break;
        }
        continue;
      }

      state = pause.state;
      if (pause.reason === 'recoveryComplete') {
        endReason = 'recoveryComplete';
        break;
      }
      continue;
    }

    state = result.state;
    if (state.time >= until - 1e-9) {
      endReason = 'timeLimit';
      break;
    }
  }

  if (endReason === 'timeLimit' && state.time < until - 1e-9) endReason = 'exhausted';

  const totalMs = performance.now() - startAll;
  const firstSuccessfulCatch = decisions.find((d) => d.result === 'catch')?.pick ?? null;
  const dropper = decisions.find((d) => d.result === 'drop')?.pick ?? null;

  return {
    calls,
    durations,
    totalMs,
    state,
    events,
    decisions,
    endReason,
    firstSuccessfulCatch,
    dropper,
    owner: state.ballOwner,
    errors,
    recoveryAfterDrop,
    everInRecovery,
    snapshot: snapshotOf(state),
  };
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  return { median: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] };
}

function sameEvents(a: EventRecord[], b: EventRecord[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => item.reason === b[index].reason && Math.abs(item.time - b[index].time) <= TIME_TOL);
}

function sameDecisions(a: DecisionRecord[], b: DecisionRecord[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) =>
      Math.abs(item.time - b[index].time) <= TIME_TOL &&
      item.pick === b[index].pick &&
      item.result === b[index].result &&
      item.candidates.join(',') === b[index].candidates.join(','),
  );
}

/** 跨方式/重复比较：结束原因、结束状态位置、事件序列、决策序列。 */
function sameOutcome(a: RunOutcome, b: RunOutcome): boolean {
  return a.endReason === b.endReason && a.snapshot === b.snapshot && sameEvents(a.events, b.events) && sameDecisions(a.decisions, b.decisions);
}

function validate(run: RunOutcome, scenario: Scenario): string[] {
  const problems: string[] = [];
  if (run.endReason !== EXPECTED_END[scenario]) {
    problems.push(`${scenario}: 结束原因 ${run.endReason}，期望 ${EXPECTED_END[scenario]}`);
  }
  if (run.errors.length > 0) problems.push(`${scenario}: 异常 ${run.errors.join('|')}`);
  if (scenario === 'infield') {
    const first = run.decisions[0];
    if (!first || !first.candidates.includes('2b') || first.pick !== '2b' || first.result !== 'drop') {
      problems.push('infield: 首次决策不是 2b 漏接');
    }
    if (run.recoveryAfterDrop !== false) problems.push('infield: 首次漏接后出现了恢复状态');
    if (run.everInRecovery) problems.push('infield: 流程中出现了恢复阶段');
    if (!run.owner || !OUTFIELD.has(run.owner)) problems.push('infield: 最终持球者不是外野手');
    if (!run.firstSuccessfulCatch || !OUTFIELD.has(run.firstSuccessfulCatch)) {
      problems.push('infield: 首次成功接球者不是外野手');
    }
  }
  if (scenario === 'recovery' && !run.dropper) problems.push('recovery: 未记录漏接者');
  return problems;
}

const REPEATS = 30;
const WARMUP = 3;
const failures: string[] = [];

console.log('=== 九人性能重测（advanceTo 产品入口）===');
console.log(`Node ${process.version} / ${process.platform} / repeats=${REPEATS} warmup=${WARMUP}`);

for (const scenario of ['infield', 'fly', 'recovery'] as const) {
  const baseline = runScenario(scenario, 'continuous');
  failures.push(...validate(baseline, scenario));
  const smallBase = runScenario(scenario, 'small');
  failures.push(...validate(smallBase, scenario));
  const crossConsistent = sameOutcome(baseline, smallBase);
  if (!crossConsistent) failures.push(`${scenario}: 连续与 0.1 s 推进不一致（事件/决策/结束/位置）`);

  for (const mode of ['continuous', 'small'] as const) {
    for (let i = 0; i < WARMUP; i += 1) {
      failures.push(...validate(runScenario(scenario, mode), scenario));
    }
    const runs: RunOutcome[] = [];
    const allDurations: number[] = [];
    for (let i = 0; i < REPEATS; i += 1) {
      const run = runScenario(scenario, mode);
      runs.push(run);
      allDurations.push(...run.durations);
      failures.push(...validate(run, scenario));
    }
    const totals = runs.map((r) => r.totalMs);
    const callStats = stats(allDurations);
    const totalStats = stats(totals);
    const repeatConsistent = runs.every((r) => sameOutcome(r, runs[0]));
    if (!repeatConsistent) failures.push(`${scenario}/${mode}: 重复运行不一致（事件/决策/结束/位置）`);

    const first = runs[0];
    console.log(
      `${scenario}/${mode}: 结束=${first.endReason} t=${round6(first.state.time)}s calls=${first.calls} ` +
        `首次成功接球者=${first.firstSuccessfulCatch ?? '无'} 漏接者=${first.dropper ?? '无'} 最终持球者=${first.owner ?? '无'} ` +
        `规划更新=${first.state.planUpdates} 日志=${first.state.commandLog.length} 事件=${first.state.reportedEvents.length}`,
    );
    console.log(
      `  单次调用 ms: median=${callStats.median.toFixed(4)} p95=${callStats.p95.toFixed(4)} max=${callStats.max.toFixed(4)}`,
    );
    console.log(
      `  单次运行 ms: median=${totalStats.median.toFixed(3)} p95=${totalStats.p95.toFixed(3)} max=${totalStats.max.toFixed(3)}`,
    );
    console.log(`  重复运行一致=${repeatConsistent} 跨推进方式一致=${crossConsistent}`);
  }
}

if (failures.length > 0) {
  console.error('失败项：');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exitCode = 1;
} else {
  console.log('三场景：结束原因正确、无异常、重复与跨方式一致（事件/决策/位置）。');
}

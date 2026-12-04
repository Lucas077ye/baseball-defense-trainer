import {TRAINING_CASES,caseSetup} from '../state/trainingCases';
import {problemBundle} from '../state/problemBundle';
import { doubleRelayOption } from '../simulation/outfieldDefense';
import {fakeReadLabel} from '../simulation/fakeRead';
import {createSimConfig,trainingThrowConfig,trainingGroundConfig,DEFAULT_SIM_CONFIG} from '../domain/config';
// 棒球战术推演板：控制/临场战术（球场、准备、参数、预览、传球与复盘）。
import { confirmHomeRun, isHomeRunCandidate } from '../state/homeRun';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { baseCoordinates, distance, type Vec2 } from '../domain/geometry';
import { fielderPositionAt } from '../simulation/advance';
import { compareArrival } from '../simulation/arrival';
import {
  beginChase,
  appealRetouch,
  stopChase,
  throwToRundownEnd,
  advanceSession,
  applyScenarioCommand,
  endScenario,
  pauseSession,
  recordRunnerOut,
  resumeSession,
  revertToSnapshot,
  switchBranch,
  previousPauseSession,
  compareSameScene,
  runnerMoveOptions,
  type ScenarioCommand,
  type ScenarioSession,
} from '../state/scenario';
import {
  makeSetup,
  prepareScenario,
  previewHit,
  replaySession,
  startNextBatter,
  startReplayBranch,
  startScenario,
  updateReplaySetup,
  validateSetup,
  type SetupState,
} from '../state/setup';
import {
  encodeSession,
  encodeSessionJson,
  inspectSession,
} from '../state/sessionCodec';
import { IndexedDbSessionRepository, type MigrationReport } from '../storage/idbRepository';
import FieldBoard, { type HitPreview } from './FieldBoard';
import ParameterPanel from './ParameterPanel';
import { FooterControls, TabBar, type InspectorTab } from './Workbench';
import PwaStatus from './PwaStatus';
import MatchStatus from './MatchStatus';
import BetaGuide,{BETA_VERSION} from './BetaGuide';
import SetupPanel from './SetupPanel';
import { scheduleThrowAtPause } from '../simulation/tacticalCommands';
import { explainPause, runnerTargetText } from '../state/pauseExplain';
import { describePlayStatus } from '../state/playStatus';
import { createRelayDraft, isRelayDraftForSession, matchRelayCompletion, relayTargetBaseAt, resolveRelaySecond, retargetRelayDraft, type RelayDraft } from './throwRelay';
import {rundownEnds, rundownStamina, rundownThrowOption} from '../simulation/rundown';
import { formatClock } from './fieldTransform';
import './tactics.css';

const BASES = ['home', 'first', 'second', 'third'] as const;
type BaseName = (typeof BASES)[number];
const BASE_LABEL: Record<BaseName, string> = { home: '本垒', first: '一垒', second: '二垒', third: '三垒' };
const runnerLabel = (id: string): string => {
  if (id === 'batter') return '打者跑者';
  const match = /^runner([0-9]+)$/.exec(id);
  return match ? `跑者${match[1]}` : id;
};
const PAUSE_LABEL: Record<string, string> = {
  runnerArrived: '跑者到垒',
  runnerPassedBase: '跑者经过垒包',
  fielderArrived: '守备到位',
  ballStopped: '球停止',
  autoOut: '自动判定出局',
  boundary: '到达球场边界',
  catchChoice: '接球机会',
  catchComplete: '接球完成',
  catchDropped: '漏接',
  recoveryComplete: '恢复完成',
  throwComplete: '传球完成',
  pitchCaught: '捕手接球',
  manual: '手动暂停',
  noAction: '无事件',
  paused: '暂停',
};
const ARRIVAL_LABEL: Record<string, string> = {
  ok: '可比较',
  'no-throw': '无传球计划',
  'already-at-base': '已在垒上',
  'hold-not-at-base': '停下且未在垒',
  'limit-before-base': '计划停在垒前',
  'route-misses-base': '路线不经过该垒',
  'receive-point-mismatch': '接应点不在该垒',
  'unknown-runner': '未知跑者',
  'invalid-base': '非法垒',
};

const fingerprintDraft = (setup: SetupState, name: string) => JSON.stringify({ setup, saveName: name });
const fingerprintSession = (session: ScenarioSession, name: string) => encodeSessionJson(encodeSession({ ...session, name }));

let idCounter = 0;
const newId = () => `s-${Date.now().toString(36)}-${(idCounter += 1)}`;
const repo = new IndexedDbSessionRepository({
  idFactory: newId,
  timeFactory: () => new Date().toISOString(),
  localStorage: typeof window === 'undefined' ? null : window.localStorage,
  indexedDB: typeof window === 'undefined' ? null : window.indexedDB,
});

interface PendingFielderEdit {
  readonly fielderId: string;
  readonly point: Vec2;
  readonly distance: number;
  readonly duration: number;
}

export default function TacticsApp() {
  const [setup, setSetup] = useState<SetupState>(() => makeSetup({autoRunning:true,automaticOuts:true,runningDynamics:true,pitcherHand:'right',config:createSimConfig({ground:trainingGroundConfig(DEFAULT_SIM_CONFIG.ground),throw:trainingThrowConfig(DEFAULT_SIM_CONFIG.throw)})}));
  const [session, setSession] = useState<ScenarioSession | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [notice, setNotice] = useState('');
  const [modelError, setModelError] = useState<string | null>(null);
  const [selectedFielder, setSelectedFielder] = useState<string | null>(null);
  const [saveName, setSaveName] = useState('我的情景');
  const [saves, setSaves] = useState<{ id: string; name: string }[]>([]);
  const [selectedBase, setSelectedBase] = useState<BaseName>('first');
  const [previewOn, setPreviewOn] = useState(true);
  const [catchCandidate, setCatchCandidate] = useState<string | null>(null);
  const [pendingEdit, setPendingEdit] = useState<PendingFielderEdit | null>(null);
  const [pickMode, setPickMode] = useState<'throw' | 'receiver' | 'relay' | null>(null);
  const [receivePoint, setReceivePoint] = useState<Vec2 | null>(null);
  const [receiverId, setReceiverId] = useState('SS');
  const [throwPlanError, setThrowPlanError] = useState<string | null>(null);
  const [savedFingerprint, setSavedFingerprint] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<{ label: string; run: () => void | Promise<void> } | null>(null);
  const [readonlyInfo, setReadonlyInfo] = useState<{ name: string; mode: string; branches: readonly string[]; raw: string } | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const saveInflightRef = useRef(false);
  const [storageBusy, setStorageBusy] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [migration, setMigration] = useState<MigrationReport | null>(null);
  const [persistence, setPersistence] = useState<string>('检查中…');
  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [tab, setTab] = useState<InspectorTab>('setup');
  const [replayBusy, setReplayBusy] = useState(false);
  const [reviewView, setReviewView] = useState<'moments' | 'compare' | 'storage'>('moments');
  const [reviewBase, setReviewBase] = useState<'first' | 'second' | 'third' | 'home'>('second');
  const [nextBatterOpen, setNextBatterOpen] = useState(false);
  const [nextAssignments, setNextAssignments] = useState<Record<string, string>>({});
  const [nextBatterBusy, setNextBatterBusy] = useState(false);
  const [nextError, setNextError] = useState<string | null>(null);
  const [throwEditor, setThrowEditor] = useState<'target' | 'player' | 'relay' | null>('target');
  const [throwMode, setThrowMode] = useState<'direct' | 'relay'>('direct');
  const [relayFielderId, setRelayFielderId] = useState('');
  const [relayPoint, setRelayPoint] = useState<Vec2 | null>(null);
  const [relayDraft, setRelayDraft] = useState<RelayDraft | null>(null);
  const syncedRelayRef = useRef<string | null>(null);
  const nextBatterBusyRef = useRef(false);
  const nextModalRef = useRef<HTMLElement | null>(null);
  const nextEntryRef = useRef<HTMLButtonElement | null>(null);
  const replayBusyRef = useRef(false);
  const [selectedRunnerId, setSelectedRunnerId] = useState<string | null>(null);
  const lastCatchRef = useRef<string | null>(null);
  const lastCatchScrollRef = useRef<string | null>(null);
  const tacticsScrollRef = useRef<HTMLDivElement>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const sessionRef = useRef<ScenarioSession | null>(null);
  sessionRef.current = session;
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef(0);

  const isPreparation = !session || session.status === 'setup';
  const field = session?.state.field ?? setup.config.field;
  const bases = useMemo(() => baseCoordinates(field), [field]);
  const relayFielder = session?.state.fielders.find((fielder) => fielder.id === relayFielderId) ?? null;
  const relayUsesPlan = relayFielder?.targetKind === 'auto' && relayFielder.reason?.startsWith('relay:');
  const relayPointResolved = relayPoint ?? (relayFielder && session ? (relayUsesPlan ? relayFielder.target : fielderPositionAt(relayFielder, session.state.time)) : null);
  const relayMatch = relayDraft && session ? matchRelayCompletion(relayDraft, session) : 'notReady';
  const relayAwaiting = relayMatch === 'awaitingSecond' && relayDraft !== null;
  // 统一“最终目标”来源：接应计划存在时默认用锁定的点/人；首段完成后用户在界面改选则用新选择。
  const finalTargetPoint: Vec2 | null = relayDraft
    ? (relayAwaiting && receivePoint ? receivePoint : relayDraft.finalPoint)
    : (receivePoint ?? bases[selectedBase]);
  const finalTargetReceiver = relayDraft
    ? (relayAwaiting && session?.state.fielders.some((fielder) => fielder.id === receiverId) ? receiverId : relayDraft.targetFielderId)
    : receiverId;
  const finalTargetBase = relayDraft
    ? relayTargetBaseAt(finalTargetPoint, bases, relayDraft.targetBase)
    : selectedBase;
  const finalTargetIsCustom = Boolean(finalTargetPoint && !BASES.some((base) => distance(bases[base], finalTargetPoint) < 0.01));

  const throwPreview = useMemo(() => {
    const previewPoint = relayDraft ? relayDraft.finalPoint : throwMode === 'relay' ? relayPointResolved : receivePoint;
    const previewReceiver = relayDraft ? relayDraft.targetFielderId : throwMode === 'relay' ? relayFielderId : receiverId;
    if (!session || !session.state.paused || !session.state.ballOwner || !previewPoint || !previewReceiver) return null;
    if (session.state.pendingCatch || session.state.recovery || session.state.throw) return null;
    if (pendingEdit !== null || pickMode !== null) return null;
    try {
      const planned = scheduleThrowAtPause(session.state, { receiverId: previewReceiver, receivePoint: previewPoint });
      const throwState = planned.throw;
      if (!throwState) return null;
      return {
        release: throwState.plan.releasePosition,
        receive: throwState.plan.receivePoint,
        total: throwState.plan.arriveTime - throwState.plan.startTime,
      };
    } catch {
      return null;
    }
  }, [session, receivePoint, receiverId, pendingEdit, pickMode, throwMode, relayPointResolved, relayFielderId, relayDraft, selectedBase]);

  const throwCandidates = useMemo(() => {
    if (!session || !session.state.paused || !receivePoint || !session.state.ballOwner) return [];
    const owner = session.state.ballOwner;
    const targetBase = BASES.find((base) => distance(bases[base], receivePoint) < 0.01);
    return session.state.fielders
      .filter((fielder) => fielder.id !== owner)
      .map((fielder) => {
        const holds = targetBase ? distance(fielder.target, bases[targetBase]) < 0.6 : false;
        const eta = distance(fielderPositionAt(fielder, session.state.time), receivePoint) / fielder.speed;
        return { id: fielder.position ?? fielder.id, eta, holds };
      })
      .sort((a, b) => Number(b.holds) - Number(a.holds) || a.eta - b.eta)
      .slice(0, 3);
  }, [session, receivePoint, bases, receiverId]);

  const pauseExplanation = useMemo(
    () => (session ? explainPause(session, session.events) : null),
    [session],
  );
  const playStatus = useMemo(
    () => (session && session.mode === 'hit' && session.status !== 'setup' ? describePlayStatus(session) : null),
    [session],
  );

  const preview: HitPreview | null = useMemo(() => {
    if (!previewOn || setup.mode !== 'hit' || (session && session.status !== 'setup')) return null;
    try {
      return previewHit(setup);
    } catch {
      return null;
    }
  }, [previewOn, setup, session]);

  const trajectory = useMemo(()=>{
    const source=session?.setup??setup;
    if((session?.mode??setup.mode)!=='hit')return null;
    try{return previewHit(source);}catch{return null;}
  },[setup,session?.setup,session?.mode]);

  const fingerprint = useMemo(
    () =>
      session
        ? fingerprintSession(session, saveName.trim() || session.name)
        : fingerprintDraft(setup, saveName),
    [session, setup, saveName],
  );
  const dirty = savedFingerprint !== null && savedFingerprint !== fingerprint;
  useEffect(()=>{
    if(!dirty)return;
    const prevent=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',prevent);
    return ()=>window.removeEventListener('beforeunload',prevent);
  },[dirty]);


  useEffect(() => {
    if (savedFingerprint === null) setSavedFingerprint(fingerprint);
  }, [savedFingerprint, fingerprint]);

  const closeModal = (restore = true) => {
    setPendingAction(null);
    if (restore) lastFocusRef.current?.focus();
  };

  const requestReplace = (label: string, run: () => void, force = false) => {
    if (blocked) {
      setNotice('请先确认或取消未完成的战术编辑。');
      return;
    }
    if (!dirty && !force && !label.startsWith('导入')) {
      run();
      return;
    }
    setModalError(null);
    setPlaying(false);
    lastFocusRef.current = document.activeElement as HTMLElement | null;
    setPendingAction({ label, run });
  };
  useEffect(() => {
    if (!pendingAction) return;
    modalRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeModal();
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = Array.from(modalRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
      if (buttons.length === 0) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingAction]);
  useEffect(() => {
    if (!session) return;
    const legal = session.state.fielders.filter((fielder) => fielder.id !== session.state.ballOwner);
    if (!legal.some((fielder) => fielder.id === receiverId)) {
      setReceiverId(legal[0]?.id ?? '');
    }
  }, [session, receiverId]);
  useEffect(() => {
    const id = session?.state.pendingCatch?.id ?? null;
    if (id && id !== lastCatchRef.current) {
      lastCatchRef.current = id;
      if (pendingEdit === null && !pickMode) {
        setTab('tactics');
        setNotice('接球机会：请选择候选并确认接住或漏接。');
      } else {
        setNotice('接球机会待处理：请先确认或取消未完成的战术编辑。');
      }
    }
    if (!id) lastCatchRef.current = null;
  }, [session?.state.pendingCatch?.id, pendingEdit, pickMode]);
  useEffect(() => {
    const id = session?.state.pendingCatch?.id ?? null;
    if (!id) {
      lastCatchScrollRef.current = null;
      return;
    }
    if (id === lastCatchScrollRef.current) return;
    if (pendingEdit !== null || pickMode || tab !== 'tactics') return;
    const node = tacticsScrollRef.current;
    if (!node) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    node.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    // 只有实际滚动后才记录；切换 tab/解除草稿后仍会补一次。
    lastCatchScrollRef.current = id;
  }, [session?.state.pendingCatch?.id, pendingEdit, pickMode, tab]);
  useEffect(() => {
    if (!pickMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPickMode(null);
        setNotice('已退出接应点/接球队员选择。');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickMode]);

  useEffect(() => {
    if (!nextBatterOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const modal = nextModalRef.current;
    const focusables = () => Array.from(
      modal?.querySelectorAll<HTMLElement>('select:not([disabled]), button:not([disabled])') ?? [],
    );
    (focusables()[0] ?? modal)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !nextBatterBusyRef.current) {
        setNextBatterOpen(false);
        setNextAssignments({});
        setNextError(null);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        modal?.focus();
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      const index = active ? items.indexOf(active) : -1;
      if (event.shiftKey) {
        if (index <= 0) {
          event.preventDefault();
          items[items.length - 1].focus();
        }
      } else if (index === -1 || index === items.length - 1) {
        event.preventDefault();
        items[0].focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.setTimeout(() => previous?.focus?.(), 0);
    };
  }, [nextBatterOpen]);

  useEffect(() => {
    if (!relayDraft) {
      syncedRelayRef.current = null;
      return;
    }
    if (!session || !isRelayDraftForSession(relayDraft, session)) {
      setRelayDraft(null);
      setRelayPoint(null);
      setThrowMode('direct');
      syncedRelayRef.current = null;
      return;
    }
    if (!session.actions.some((action) => action.id === relayDraft.firstThrowCommandId)) {
      setRelayDraft(null);
      setRelayPoint(null);
      setThrowMode('direct');
      syncedRelayRef.current = null;
      return;
    }
    // 首段接稳后，把锁定的最终目标显示出来；此后用户的改选才是有意修改。
    if (relayAwaiting && syncedRelayRef.current !== relayDraft.firstThrowCommandId) {
      syncedRelayRef.current = relayDraft.firstThrowCommandId;
      setReceiverId(relayDraft.targetFielderId);
      setReceivePoint(relayDraft.finalPoint);
      setSelectedBase(relayDraft.targetBase);
      setThrowEditor(null);
      setPickMode(null);
    }
  }, [session, relayDraft, relayAwaiting]);

  const initStorage = useCallback(async () => {
    setStorageBusy(true);
    setStorageError(null);
    repo.onClosed = (reason) => { setStorageReady(false); setStorageError(reason); setNotice(reason); };
    try {
      const report = await repo.init();
      setMigration(report);
      setSaves(await repo.list());
      setStorageReady(true);
      { const status = await IndexedDbSessionRepository.persistenceStatus(); setPersistence(status === 'persisted' ? '已持久' : status === 'unsupported' ? '不支持' : '未申请'); }
    } catch (error) {
      setStorageReady(false);
      setStorageError((error as Error).message);
      setNotice(`本地存档初始化失败：${(error as Error).message}`);
    } finally {
      setStorageBusy(false);
    }
  }, []);

  useEffect(() => { void initStorage(); }, [initStorage]);

  useEffect(() => {
    if (!playing) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    const step = (now: number) => {
      const current = sessionRef.current;
      if (!current || current.status !== 'running') {
        setPlaying(false);
        return;
      }
      const delta = lastTimeRef.current === 0 ? 0 : Math.min(0.1, (now - lastTimeRef.current) / 1000);
      lastTimeRef.current = now;
      if (delta > 0) {
        try {
          const next = advanceSession(current, current.state.time + delta * speed);
          // 运行中指令必须看到当前真实时刻，而不是上一帧 React 快照。
          sessionRef.current = next;
          setSession(next);
          if (next.status !== 'running') {
            setPlaying(false);
            return;
          }
        } catch (error) {
          setNotice((error as Error).message);
          setPlaying(false);
          return;
        }
      }
      rafRef.current = requestAnimationFrame(step);
    };
    lastTimeRef.current = 0;
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [playing, speed]);

  const blocked = pendingEdit !== null || pickMode !== null;
  const applySetupChange = (next: SetupState) => {
    if (session?.status === 'setup' && next.mode !== session.mode) {
      requestReplace('切换模式将新建训练情景，旧情景请先保存', () => {
        setPlaying(false);setSession(null);sessionRef.current=null;setSetup(next);setRelayDraft(null);setReceivePoint(null);setPickMode(null);setPendingEdit(null);setModelError(null);setTab('setup');
      });
      return;
    }
    if (session?.status === 'setup') {
      try {
        const updated = updateReplaySetup(session, next);
        setSession(updated.session);
        setSetup(next);
        setModelError(null);
      } catch (error) {
        setModelError((error as Error).message);
      }
      return;
    }
    setSetup(next);
    setModelError(null);
  };
  const start = () => {
    if (storageBusy) { setNotice('存档操作进行中，请稍候再开始。'); return; }
    try {
      validateSetup(setup);
      setModelError(null);
      if (session?.status === 'setup') {
        const started = startReplayBranch(session, setup);
        setSession(started.session);
        setRelayDraft(null);
        setRelayPoint(null);
        setSetup(started.session.setup ?? setup);
        setPendingEdit(null);
        setPickMode(null);
        setReceivePoint(null);
        setSelectedFielder(null);
        setCatchCandidate(null);
        setSelectedRunnerId(null);
        setPlaying(true);
        setTab('tactics');
        setNotice('已开始重演分支；上遍历史分支保留在复盘。');
        return;
      }
      setSession(startScenario(setup, { id: `sess-${Date.now().toString(36)}` }));
      setPlaying(true);
      setTab('tactics');
      setNotice('比赛已开始，正在播放；可随时暂停。');
    } catch (error) {
      setModelError((error as Error).message);
    }
  };

  const pause = () => {
    if (!session) return;
    setPlaying(false);
    try {
      setSession(pauseSession(session));
      setNotice('已暂停；可继续播放或安排战术。');
    } catch (error) {
      setNotice((error as Error).message);
    }
  };

  const restoreSnapshot = (snapshotId: string) => {
    if (!session) return;
    if (blocked) {
      setNotice('请先确认或取消未完成的战术编辑。');
      return;
    }
    setPlaying(false);
    try {
      const from = session.status === 'running' && !session.state.paused ? pauseSession(session) : session;
      const snapshot = from.snapshots[snapshotId];
      const label = snapshot ? `${formatClock(snapshot.state.time)} · ${pauseLabel(snapshot.state.pauseReason)}` : snapshotId;
      const next = revertToSnapshot(from, snapshotId, `回退 ${label}`);
      setSession(next);
      setRelayDraft(null);
      setRelayPoint(null);
      if (next.setup) setSetup(next.setup);
    } catch (error) {
      setNotice((error as Error).message);
    }
  };

  const goPreviousPause = () => {
    if (!session) return;
    if (blocked) {
      setNotice('请先确认或取消未完成的战术编辑。');
      return;
    }
    setPlaying(false);
    try {
      const { session: from, snapshotId } = previousPauseSession(session);
      if (!snapshotId) {
        setSession(from);
        setNotice('没有更早的暂停点。');
        return;
      }
      const snapshot = from.snapshots[snapshotId];
      const label = snapshot ? `${formatClock(snapshot.state.time)} · ${pauseLabel(snapshot.state.pauseReason)}` : snapshotId;
      const next = revertToSnapshot(from, snapshotId, `回退 ${label}`);
      setSession(next);
      setRelayDraft(null);
      setRelayPoint(null);
      if (next.setup) setSetup(next.setup);
    } catch (error) {
      setNotice((error as Error).message);
    }
  };
  const command = (cmd: ScenarioCommand) => {
    if (!session) return;
    try {
      setSession(applyScenarioCommand(session, cmd));
      setThrowPlanError(null);
      setNotice('');
    } catch (error) {
      const message = (error as Error).message;
      if (cmd.kind === 'throw') setThrowPlanError(message);
      else setNotice(message);
    }
  };

  const onPlaceFielder = (id: string, point: Vec2, live: boolean) => {
    if (!session || session.status === 'setup') {
      applySetupChange({
        ...setup,
        fielders: setup.fielders.map((fielder) =>
          fielder.position === id ? { ...fielder, x: point.x, y: point.y } : fielder,
        ),
      });
      return;
    }
    if (live) return;
    if(session.status==='ended'){setNotice('本局面已结束，请进入下一打者或重演后再调整。');return;}
    if (!session.state.paused) {
      setNotice('运行中不能改守备目标，请先暂停。');
      return;
    }
    if((session.state.throw&&(id===session.state.throw.throwerId||id===session.state.throw.receiverId))||(session.state.pitch&&(id===session.state.pitch.pitcherId||id===session.state.pitch.catcherId))){setNotice('该球员正在参与传球或投球，请等本段完成再修改跑位。');return;}
    const fielder = session.state.fielders.find((item) => item.id === id);
    if (!fielder) return;
    const current = fielderPositionAt(fielder, session.state.time);
    const travel = distance(current, point);
    setPendingEdit({ fielderId: id, point, distance: travel, duration: travel / fielder.speed });
    setNotice(`待确认：${id} 移动 ${travel.toFixed(1)} m，约 ${(travel / fielder.speed).toFixed(2)} s。`);
  };

  const confirmPendingEdit = () => {
    if (!session || !pendingEdit) return;
    try {
      setSession(applyScenarioCommand(session, { kind: 'fielderTarget', fielderId: pendingEdit.fielderId, target: pendingEdit.point }));
      setPendingEdit(null);
      setNotice('已确认接管该球员；其他守备继续自动分工，实际位置未改变。');
    } catch (error) {
      setNotice((error as Error).message);
    }
  };

  const cancelPendingEdit = () => {
    setPendingEdit(null);
    setNotice('已取消守备目标修改，状态未改变。');
  };

  const confirmNextBatter = async () => {
    if (!session || nextBatterBusyRef.current || nextBatterBusy || blocked || pendingEdit !== null || pickMode !== null || storageBusy || replayBusy || !storageReady) return;
    nextBatterBusyRef.current = true;
    setPlaying(false);
    setNextError(null);
    const assignments = session.state.runners
      .map((runner) => ({ runnerId: runner.id, base: nextAssignments[runner.id] as 'first' | 'second' | 'third' | 'score' | undefined }));
    if (assignments.some((item) => !item.base)) {
      setNextError('请为每位存活跑者选择落垒或已得分。');
      nextBatterBusyRef.current = false;
      return;
    }
    const bases = assignments.map((item) => item.base).filter((base) => base !== 'score');
    if (new Set(bases).size !== bases.length) {
      setNextError('两名跑者不能落在同一个垒。');
      nextBatterBusyRef.current = false;
      return;
    }
    setNextBatterBusy(true);
    try {
      const next = startNextBatter(session, assignments as { runnerId: string; base: 'first' | 'second' | 'third' | 'score' }[]);
      const named = { ...next.session, name: saveName.trim() || session.name };
      await repo.save(named);
      setSaves(await repo.list());
      setSavedFingerprint(fingerprintSession(named, named.name));
      setSession(named);
      sessionRef.current = named;
      setRelayDraft(null);
      setRelayPoint(null);
      setSetup(named.setup ?? setup);
      setSelectedFielder(null);
      setSelectedRunnerId(null);
      setCatchCandidate(null);
      setThrowPlanError(null);
      setNextBatterOpen(false);
      setNextAssignments({});
      setPendingEdit(null);
      setPickMode(null);
      setReceivePoint(null);
      setTab('setup');
      setNotice('下一打席准备分支已保存；确认参数后从底栏开始。旧打席历史保留。');
    } catch (error) {
      setNextError(`进入下一打席失败，原局面保留：${(error as Error).message}`);
    } finally {
      nextBatterBusyRef.current = false;
      setNextBatterBusy(false);
    }
  };

  const confirmRunnerOut = (runnerId: string, reason: 'force' | 'tag') => {
    if (!session) return;
    try {
      const next = recordRunnerOut(session, runnerId, reason);
      setSession(next);
      setPlaying(false);
      setNotice(next.status === 'ended' ? '第三出局，情景结束。' : `已确认 ${runnerLabel(runnerId)} 出局。`);
    } catch (error) {
      setNotice((error as Error).message);
    }
  };

  const replayCurrent = async () => {
    if (!session || replayBusyRef.current || storageBusy) return;
    if (!storageReady) {
      setNotice('本地存档尚未就绪，不能重演；请稍后重试。');
      return;
    }
    if (session.state.pendingCatch || pendingEdit || pickMode) {
      setNotice('请先处理接球机会/确认或取消未完成编辑，再重演。');
      return;
    }
    if (!session.setup) {
      setNotice('当前存档缺少初始准备 Setup，无法重演。');
      return;
    }
    replayBusyRef.current = true;
    setReplayBusy(true);
    setPlaying(false);
    let base = session;
    if (base.status === 'running' || !base.state.paused) {
      base = pauseSession(base);
      sessionRef.current = base;
      setSession(base);
    }
    try {
      const replayed = replaySession(base);
      const desiredName = saveName.trim() || base.name;
      const result = await repo.saveReplay(base, { ...replayed.session, name: desiredName });
      const named = result.session;
      setSaves(await repo.list());
      setSavedFingerprint(fingerprintSession(named, desiredName));
      setSaveName(desiredName);
      sessionRef.current = named;
      setSession(named);
      setRelayDraft(null);
      setRelayPoint(null);
      setSetup(named.setup ?? setup);
      setPendingEdit(null);
      setPickMode(null);
      setReceivePoint(null);
      setSelectedFielder(null);
      setCatchCandidate(null);
      setSelectedRunnerId(null);
      setTab('setup');
      setDraftId(null);
      setNotice(result.recovered ? '已恢复重演准备态：旧版历史游标异常，原会话完整副本已保存在本机，可在复盘导出恢复副本。' : '重演准备分支已保存；修改参数后从底栏开始。');
    } catch (error) {
      setNotice(`重演失败，已停在暂停局面：${(error as Error).message}`);
    } finally {
      replayBusyRef.current = false;
      setReplayBusy(false);
    }
  };

  const saveCurrent = async (): Promise<boolean> => {
    if (!storageReady || storageBusy || saveInflightRef.current) {
      setNotice('本地存档尚未就绪或正在保存，请稍候。');
      return false;
    }
    if (blocked) {
      setNotice('有未完成的守备/接应点编辑，不能保存为已确认状态。');
      return false;
    }
    saveInflightRef.current = true;
    setStorageBusy(true);
    try {
      if (session) {
        // 先正式暂停并同步 sessionRef，阻止 RAF 在 await 期间继续推进。
        setPlaying(false);
        const from = session.status === 'running' && !session.state.paused ? pauseSession(session) : session;
        sessionRef.current = from;
        setSession(from);
        const named = { ...from, name: saveName.trim() || from.name };
        const submitted = fingerprintSession(named, saveName.trim() || named.name);
        await repo.save(named);
        setSavedFingerprint(submitted);
        setSaves(await repo.list());
        if (sessionRef.current === named || fingerprintSession(sessionRef.current ?? named, saveName) === submitted) {
          setNotice(`已保存到本地数据库：${named.name}`);
        } else {
          setNotice('提交版本已保存；当前又有新修改，仍显示未保存。');
        }
      } else {
        const captured = setup;
        const draft = prepareScenario(captured, { id: draftId ?? `draft-${Date.now().toString(36)}`, name: saveName.trim() || captured.name });
        const submitted = fingerprintDraft(captured, saveName);
        await repo.save(draft);
        setDraftId(draft.id);
        setSavedFingerprint(submitted);
        setSaves(await repo.list());
        if (fingerprintDraft(setup, saveName) === submitted) {
          setNotice(`准备局面已保存到本地数据库：${saveName || captured.name}`);
        } else {
          setNotice('提交版本已保存；当前参数又有修改，仍显示未保存。');
        }
      }
      setModalError(null);
      return true;
    } catch (error) {
      const message = `保存失败（内存保留，可导出 JSON）：${(error as Error).message}`;
      setNotice(message);
      setModalError(message);
      return false;
    } finally {
      saveInflightRef.current = false;
      setStorageBusy(false);
    }
  };
  const openSave = async (id: string) => {
    if (storageBusy || !storageReady) {
      setNotice('本地存档正忙，请稍候。');
      return;
    }
    setStorageBusy(true);
    let loaded: ScenarioSession;
    try {
      loaded = await repo.open(id);
    } catch (error) {
      setNotice(`打开失败：${(error as Error).message}`);
      setStorageBusy(false);
      return;
    }
    setStorageBusy(false);
    const prepared =
      loaded.status === 'paused' &&
      loaded.actions.length === 0 &&
      loaded.events.length === 0 &&
      Object.keys(loaded.branches).length === 1 &&
      loaded.currentBranch === 'main' &&
      Math.abs(loaded.state.time) < 1e-9;
    requestReplace('打开存档会覆盖当前编辑', async () => {
      setPlaying(false);
      setSelectedFielder(null);
      setPendingEdit(null);
      setPickMode(null);
      setReceivePoint(null);
      setCatchCandidate(null);
      setDraftId(null);
      setSaveName(loaded.name);
      if (prepared && loaded.setup) {
        setSetup(loaded.setup);
        setSession(null);
        setSavedFingerprint(fingerprintDraft(loaded.setup, loaded.name));
        setNotice(`已打开准备局面：${loaded.name}`);
        return;
      }
      const paused = loaded.status === 'running' ? pauseSession(loaded) : loaded;
      if (selectedFielder) setSelectedFielder(null);
      setSession(paused);
      setRelayDraft(null);
      setRelayPoint(null);
      if (loaded.setup) setSetup(loaded.setup);
      if (loaded.status === 'setup') {
        setTab('setup');
        setPendingEdit(null);
        setPickMode(null);
        setReceivePoint(null);
        setSelectedFielder(null);
        setCatchCandidate(null);
        setSelectedRunnerId(null);
      }
      setSavedFingerprint(encodeSessionJson(encodeSession(loaded)));
      setNotice(`已打开：${loaded.name}${loaded.status === 'running' ? '（已暂停并记录加载快照）' : ''}`);
    });
  };

  const exportProblem = (description:string):string => {
    const current=sessionRef.current??session??prepareScenario(setup,{id:'problem-'+Date.now().toString(36)});
    let json:string;
    try{json=problemBundle(current,{version:BETA_VERSION,date:new Date().toISOString(),browser:navigator.userAgent,viewport:innerWidth+'×'+innerHeight,description,notice,pending:{pendingEdit,pickMode,relayDraft,modelError}});}
    catch(error){
      // Even a malformed history can be retained for diagnosis; do not discard the user's data.
      json=JSON.stringify({format:'baseball-problem-raw-v1',version:BETA_VERSION,error:String(error),description,setup,rawSession:current});
      const url=URL.createObjectURL(new Blob([json],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='棒球故障原始记录.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      return '完整存档校验未通过，已保留原始诊断记录（不能直接导入）；请连同说明交给维护者。';
    }
    const url=URL.createObjectURL(new Blob([json],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='棒球问题包-'+BETA_VERSION+'-'+Date.now()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    return '问题包已下载，含局面与操作记录，可导入复现；未自动上传。';
  };
  const loadCase=(id:string)=>requestReplace('切换训练案例，当前局面请先保存',()=>{
    const next=caseSetup(id);setPlaying(false);setSession(null);sessionRef.current=null;setSetup(next);setSaveName(next.name);setDraftId(null);setRelayDraft(null);setReceivePoint(null);setPickMode(null);setPendingEdit(null);setModelError(null);setTab('setup');setNotice('已加载'+next.name+'，先阅读目标，再点击开始。');
  });
  const training=TRAINING_CASES.find(c=>'案例：'+c.name===setup.name);
  const exportJson = () => {
    if (blocked) {
      setNotice('请先确认或取消未完成的战术编辑，再导出。');
      return;
    }
    try {
      const json = session
        ? encodeSessionJson(encodeSession(session))
        : encodeSessionJson(encodeSession(prepareScenario(setup, { id: `export-${Date.now().toString(36)}`, name: saveName || setup.name })));
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${session?.name ?? saveName ?? 'tactics'}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice('已导出 JSON（内存内容，不依赖本地数据库）。');
    } catch (error) {
      setNotice(`导出失败：${(error as Error).message}`);
    }
  };

  const importJson = async (file: File) => {
    if (storageBusy || !storageReady) {
      setNotice('存档操作进行中，请稍候。');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setNotice('导入失败：文件超过 10 MB，局面未改变。');
      return;
    }
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      setNotice('导入失败：不是合法 JSON，局面未改变。');
      return;
    }
    try {
      const meta = inspectSession(parsed);
      if (!meta.compatible) {
        setReadonlyInfo({ name: meta.name, mode: meta.mode, branches: meta.branches, raw: text });
        setNotice(`该存档来自其他引擎版本，只能只读查看：${meta.name}`);
        return;
      }
    } catch (error) {
      setNotice(`导入失败：${(error as Error).message}`);
      return;
    }
    requestReplace('导入会覆盖当前编辑', async () => {
      setStorageBusy(true);
      try {
        const importedId = await repo.importNew(text);
        const loaded = await repo.open(importedId);
        setPlaying(false);
        setSelectedFielder(null);
        setPendingEdit(null);
        setPickMode(null);
        setReceivePoint(null);
        setCatchCandidate(null);
        setSaveName(loaded.name);
        setDraftId(null);
        const prepared =
          loaded.status === 'paused' &&
          loaded.actions.length === 0 &&
          loaded.events.length === 0 &&
          Object.keys(loaded.branches).length === 1 &&
          loaded.currentBranch === 'main' &&
          Math.abs(loaded.state.time) < 1e-9;
        if (prepared && loaded.setup) {
          setSetup(loaded.setup);
          setSession(null);
          setSavedFingerprint(fingerprintDraft(loaded.setup, loaded.name));
          setNotice(`已导入为准备局面：${loaded.name}（新 ID）`);
        } else {
          const paused = loaded.status === 'running' ? pauseSession(loaded) : loaded;
          setSession(paused);
          setRelayDraft(null);
          setRelayPoint(null);
          if (loaded.setup) setSetup(loaded.setup);
          if (loaded.status === 'setup') {
        setTab('setup');
        setPendingEdit(null);
        setPickMode(null);
        setReceivePoint(null);
        setSelectedFielder(null);
        setCatchCandidate(null);
        setSelectedRunnerId(null);
      }
          setSavedFingerprint(encodeSessionJson(encodeSession(loaded)));
          setNotice(`已导入：${loaded.name}（新 ID）${loaded.status === 'running' ? '（已暂停）' : ''}`);
        }
        setSaves(await repo.list());
        if (repo.lastImportRecovered) setNotice('已恢复旧版重演故障包的准备局面；原始完整历史已另存本机，可导出重演恢复副本。');
      } catch (error) {
        setNotice(`导入失败（局面未改变）：${(error as Error).message}`);
      } finally {
        setStorageBusy(false);
      }
    });
  };
  const [ownerFocus, setOwnerFocus] = useState<{ point: Vec2 } | null>(null);
  const pendingCatch = session?.state.pendingCatch ?? null;
  const isPaused = session ? session.state.paused : false;
  const candidate = catchCandidate && pendingCatch?.candidates.includes(catchCandidate) ? catchCandidate : pendingCatch?.candidates[0] ?? null;
  const pauseLabel = (reason: string | null) => (reason ? PAUSE_LABEL[reason] ?? reason : '暂停');

  /**
   * 运行中的夹杀指令：以 sessionRef 当前真实模拟时刻原子暂停 → 下达 → 恢复。
   * 不等待旧追球目标；球在飞行中/接球待办/已结束时明确拒绝。
   */
  const runLiveRundownCommand = (
    label: string,
    run: (paused: ScenarioSession) => ScenarioSession,
    options: {allowThrow?: boolean; resumeAfter?: boolean} = {},
  ) => {
    const current = sessionRef.current;
    if (!current) return;
    if (current.status === 'ended') { setNotice('情景已结束，不能再下达夹杀指令。'); return; }
    if (current.state.pendingCatch) { setNotice('有未完成的接球决策，不能下达夹杀指令。'); return; }
    if (current.state.throw && !options.allowThrow) { setNotice('球正在飞行中，等接稳暂停后再传球或追击。'); return; }
    if (current.state.recovery) { setNotice('正在追球恢复，不能下达夹杀指令。'); return; }
    const wasRunning = current.status === 'running' && !current.state.paused;
    const shouldResume = wasRunning || options.resumeAfter === true;
    let base = current;
    try {
      if (wasRunning) base = pauseSession(current);
      const next = run(base);
      const settled = shouldResume ? resumeSession(next) : next;
      sessionRef.current = settled;
      setSession(settled);
      setRelayDraft(null);
      setRelayPoint(null);
      setThrowEditor(null);
      setPickMode(null);
      setPlaying(shouldResume);
      setNotice(label);
    } catch (error) {
      setPlaying(false);
      setNotice((error as Error).message);
    }
  };

  /** 运行中/暂停都可点击的随时传球；重复点击由 sessionRef 上的 throw 状态拦住。 */
  const liveRundownThrow = (kind: 'next' | 'back') => {
    const current = sessionRef.current;
    if (!current) return;
    if (current.status === 'ended') { setNotice('情景已结束，不能传球。'); return; }
    if (current.state.pendingCatch) { setNotice('有未完成的接球决策，不能传球。'); return; }
    if (current.state.throw) { setNotice('球正在飞行中，等接稳暂停后再传。'); return; }
    const option = rundownThrowOption(current.state, kind);
    if (!option) { setNotice('当前没有可用的夹杀接球队员。'); return; }
    const label = `传向${kind === 'next' ? '二垒端' : '一垒端'} → ${option.receiverId}（接稳后暂停）`;
    // 已暂停时也直接出手并播放到接稳暂停，与“开始传球”一致。
    runLiveRundownCommand(label, (paused) => throwToRundownEnd(paused, kind).session, {resumeAfter: true});
  };

  const liveBeginChase = (runnerId: string) => {
    runLiveRundownCommand('继续由当前持球者追击；两端按实际准备接替。', (paused) => beginChase(paused, runnerId));
  };

  const liveStopChase = () => {
    runLiveRundownCommand('已停止追击并清理本次两端轮转。', (paused) => stopChase(paused));
  };

  const liveRundownRunnerCommand = (command: ScenarioCommand, label: string) => {
    // 跑者反向不等球落地/接稳；传球飞行中仍允许改跑者方向。
    runLiveRundownCommand(label, (paused) => applyScenarioCommand(paused, command), {allowThrow: true});
  };

  const runnerPanel = (current: ScenarioSession) => {
    const active = current.state.runners.find((runner) => runner.id === selectedRunnerId) ?? current.state.runners[0];
    const outRunners = current.state.outRunners ?? [];
    return (
      <section className="tt-card">
        <h3>跑者</h3>
        <div className="tt-row" role="group" aria-label="选择跑者">
          {current.state.runners.length > 1 ? (
            <select aria-label="当前跑者" value={active?.id ?? ''} onChange={(event) => setSelectedRunnerId(event.target.value)}>
              {current.state.runners.map((runner) => <option key={runner.id} value={runner.id}>{runnerLabel(runner.id)}</option>)}
            </select>
          ) : null}
          {outRunners.map((record) => (
            <span key={record.runnerId} className="tt-chip tt-chip-out" aria-label={`${runnerLabel(record.runnerId)} 已出局`}>
              {runnerLabel(record.runnerId)} · 已出局
            </span>
          ))}
        </div>
        {!active ? <p className="tt-hint">当前没有活跃跑者；出局者保留灰色位置。</p> : null}
        {active ? (
          <div className="tt-runner-block">
            <strong>{runnerLabel(active.id)}</strong>
            {current.state.autoRun ? <p className="tt-hint" aria-label="跑者控制状态">{current.state.autoRun.manualIds.includes(active.id)?'手动跑垒':'自动跑垒'} · {current.state.autoRun.reasons[active.id]??'按局面评估'} <button type="button" disabled={!isPaused||session?.status==='ended'} onClick={()=>command({kind:'runnerAuto',runnerId:active.id})}>恢复自动</button></p> : null}
            <p className="tt-hint">当前状态：{runnerTargetText(active, current.state)}</p>
            <div className="tt-row">
              <button type="button" disabled={!isPaused || session?.status === 'ended'} onClick={() => command({ kind: 'hold', runnerId: active.id })}>原地停</button>
              <button type="button" disabled={!isPaused || session?.status === 'ended'} onClick={() => command({ kind: 'continue', runnerId: active.id })}>继续跑</button>
              <button type="button" disabled={!isPaused || session?.status === 'ended'} onClick={() => command({ kind: 'stopAtNextBase', runnerId: active.id })}>下一垒停</button>
            </div>
            <details className="tt-more">
              <summary>路线与返回</summary>
              <div className="tt-row">
                <label>改下一目标
                  <select
                    defaultValue=""
                    disabled={!isPaused || session?.status === 'ended'}
                    onChange={(event) => {
                      const [route, target] = event.target.value.split(':');
                      if (!target) return;
                      command({ kind: 'retarget', runnerId: active.id, route: route as 'direct' | 'twoBag', base: target as BaseName });
                      event.target.value = '';
                    }}
                  >
                    <option value="">选择直线/连续两垒与目标</option>
                    {runnerMoveOptions(current.state, active.id).direct.map((base) => (
                      <option key={`direct-${base}`} value={`direct:${base}`}>直线 → {BASE_LABEL[base]}</option>
                    ))}
                    {runnerMoveOptions(current.state, active.id).twoBag.map((base) => (
                      <option key={`two-${base}`} value={`twoBag:${base}`}>连续两垒 → {BASE_LABEL[base]}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="tt-row">
                <label>返回
                  <select
                    defaultValue=""
                    disabled={!isPaused || session?.status === 'ended'}
                    onChange={(event) => {
                      if (!event.target.value) return;
                      command({ kind: 'return', runnerId: active.id, base: event.target.value as BaseName });
                      event.target.value = '';
                    }}
                  >
                    <option value="">返回已访垒</option>
                    {runnerMoveOptions(current.state, active.id).returns.map((base) => <option key={base} value={base}>{BASE_LABEL[base]}</option>)}
                  </select>
                </label>
              </div>
            </details>
            <details className="tt-more"><summary>判定出局</summary>
            <div className="tt-row">
              <button type="button" disabled={!isPaused || session?.status === 'ended'} onClick={() => confirmRunnerOut(active.id, 'force')}>确认封杀</button>
              <button type="button" disabled={!isPaused || session?.status === 'ended'} onClick={() => confirmRunnerOut(active.id, 'tag')}>确认触杀</button>
            </div>
            </details>
            <p className="tt-hint">
              到 {BASE_LABEL[selectedBase]}：{compareArrival(current.state, active.id, selectedBase).status === 'ok'
                ? `跑者 ${compareArrival(current.state, active.id, selectedBase).runnerEta!.toFixed(2)} s / 球 ${compareArrival(current.state, active.id, selectedBase).ballEta!.toFixed(2)} s / 差 ${compareArrival(current.state, active.id, selectedBase).delta!.toFixed(2)} s`
                : ARRIVAL_LABEL[compareArrival(current.state, active.id, selectedBase).status] ?? compareArrival(current.state, active.id, selectedBase).status}
            </p>
          </div>
        ) : null}
      </section>
    );
  };
  const rundownPanel = (current: ScenarioSession) => {
    const state = current.state;
    if (!state.rules?.enabled || current.status === 'ended' || state.runners.length === 0) return null;
    const chaseId = state.rules.chaseRunnerId;
    const throwBusy = Boolean(state.throw);
    const passBlocked =
      current.state.pendingCatch ? '先处理接球机会'
        : throwBusy ? '球在飞行中'
          : !state.ballOwner ? '暂时无人持球'
            : blocked ? '先确认未完成编辑'
              : null;
    const canChase = Boolean(state.ballOwner) && !throwBusy && !state.pendingCatch && !blocked;
    const canStop = Boolean(chaseId) && !throwBusy && !state.pendingCatch && !blocked;
    const canRunner = !state.pendingCatch && !blocked;
    return <section className="tt-card tt-rule-card tt-rundown-card" aria-label="夹杀两端接替">
      <h3>{current.mode === 'pickoff' ? '牵制 / 夹杀 · 两端接替' : '跑者攻防 · 夹杀两端接替'}</h3>
      <p className="tt-hint">追击中可随时传向任一端；系统在当前真实时刻暂停、下达并恢复。每段接稳仍暂停，传球者先退出跑垒线再回原端后方。</p>
      <div className="tt-row tt-rundown-auto" role="status" aria-label="自动夹杀状态">
        <strong>{!chaseId
          ? (state.rules.autoRundown === true ? '自动夹杀 · 待指定追击对象' : '手动夹杀')
          : (state.rules.autoRundown === true && state.rules.rundownManual !== true ? '自动夹杀' : '手动夹杀')}</strong>
        {state.rules.autoRundownLog?.length ? (() => {
          const latest = state.rules.autoRundownLog![state.rules.autoRundownLog!.length - 1]!;
          return <span className="tt-hint">最近自动 {formatClock(latest.time)} · {latest.throwerId}→{latest.receiverId}（{BASE_LABEL[latest.endpoint]}端）</span>;
        })() : null}
        {!chaseId ? <span className="tt-hint">先点“持球追击”指定本次对象；恢复自动策略不会替你选人。</span> : null}
        {chaseId && (state.rules.autoRundown !== true || state.rules.rundownManual === true) ? (
          <button type="button" disabled={!isPaused || blocked} onClick={() => command({kind: 'rundownAuto', enabled: true})}>恢复自动</button>
        ) : null}
      </div>
      {state.runners.map((runner) => {
        const isChased = chaseId === runner.id;
        const ends = rundownEnds(state, runner.id);
        const origin = state.rules!.origins[runner.id];
        const returnBase = state.rules!.retouch[runner.id];
        const next = runnerMoveOptions(state, runner.id).direct[0];
        const backOption = isChased ? rundownThrowOption(state, 'back') : null;
        const nextOption = isChased ? rundownThrowOption(state, 'next') : null;
        const canPass = isChased && passBlocked === null;
        return <div className="tt-rule-runner" key={runner.id}>
          <strong>{runnerLabel(runner.id)}{isChased ? ' · 夹杀中' : ''}{returnBase ? ` · 必须回${BASE_LABEL[returnBase]}` : ''}</strong>
          <p className="tt-hint tt-rundown-status">
            跑者方向：{runner.returning ? `向${BASE_LABEL[ends.back]}` : `向${BASE_LABEL[ends.front]}`}
            {' · '}体力 <strong>{Math.round(rundownStamina(runner) * 100)}%</strong>
            {runner.stamina !== undefined ? ' · 折返训练预设（未校准）' : ''}
          </p>
          {isChased ? <>
            <div className="tt-rundown-group" role="group" aria-label="夹杀防守传球">
              <span className="tt-rundown-label">防守传球（运行中可直接点）</span>
              <div className="tt-row">
                <button type="button" disabled={!canPass || !backOption} title={passBlocked ?? undefined} onClick={() => liveRundownThrow('back')}>传向{BASE_LABEL[ends.back]}端 → {backOption?.receiverId ?? '准备中'}</button>
                <button type="button" disabled={!canPass || !nextOption} title={passBlocked ?? undefined} onClick={() => liveRundownThrow('next')}>传向{BASE_LABEL[ends.front]}端 → {nextOption?.receiverId ?? '准备中'}</button>
              </div>
              {backOption || nextOption ? <p className="tt-hint">预计接球：{backOption ? `${backOption.receiverId} 到${BASE_LABEL[ends.back]}端 ${backOption.eta.toFixed(2)}s` : '—'}；{nextOption ? `${nextOption.receiverId} 到${BASE_LABEL[ends.front]}端 ${nextOption.eta.toFixed(2)}s` : '—'}。未到位仍可传，接球等待计入传球计划。</p> : null}
            </div>
            <div className="tt-rundown-group" role="group" aria-label="夹杀跑者指令">
              <span className="tt-rundown-label">跑者手动指令（优先于自动跑垒）</span>
              <div className="tt-row">
                <button type="button" disabled={!canRunner || runner.returning} onClick={() => liveRundownRunnerCommand({kind: 'return', runnerId: runner.id, base: ends.back}, `跑者回${BASE_LABEL[ends.back]}；跑者指令优先。`)}>跑者回{BASE_LABEL[ends.back]}</button>
                <button type="button" disabled={!canRunner} onClick={() => liveRundownRunnerCommand({kind: 'retarget', runnerId: runner.id, base: ends.front, route: 'direct'}, `跑者冲${BASE_LABEL[ends.front]}；跑者指令优先。`)}>跑者冲{BASE_LABEL[ends.front]}</button>
              </div>
            </div>
            <div className="tt-rundown-group" role="group" aria-label="夹杀追击控制">
              <span className="tt-rundown-label">追击控制</span>
              <div className="tt-row">
                <button type="button" disabled={!canChase} onClick={() => liveBeginChase(runner.id)}>继续追击</button>
                <button type="button" disabled={!canStop} onClick={liveStopChase}>停止追击</button>
              </div>
            </div>
          </> : <div className="tt-row">
            <button type="button" disabled={!canChase} onClick={() => liveBeginChase(runner.id)}>持球追击</button>
          </div>}
          {passBlocked && isChased ? <p className="tt-hint">传球按钮已禁用：{passBlocked}。</p> : null}
          {origin && origin !== 'home' ? <div className="tt-row tt-rundown-secondary">
            <button type="button" disabled={!canRunner || Boolean(returnBase) || !next} onClick={() => liveRundownRunnerCommand({kind: 'retarget', runnerId: runner.id, base: next!, route: 'direct'}, '跑者冲下一垒。')}>跑者冲下一垒</button>
            {returnBase ? <button type="button" disabled={!canRunner} onClick={() => { try { const latest = sessionRef.current; if (!latest) return; const base = latest.status === 'running' && !latest.state.paused ? pauseSession(latest) : latest; setSession(appealRetouch(base, runner.id)); setPlaying(false); } catch (error) { setNotice((error as Error).message); } }}>申诉未返垒</button> : null}
          </div> : null}
        </div>;
      })}
      <p className="tt-hint">真实触杀才出局；安全到垒即停止并清理轮转。详细规则与未校准参数见参数页。</p>
    </section>;
  };

  const sessionPanels = () => {
    if (!session) return null;
    const legalReceivers = session.state.fielders.filter((fielder) => fielder.id !== session.state.ballOwner);
    const receiverValid = legalReceivers.some((fielder) => fielder.id === receiverId);
    const receiverFielder = session.state.fielders.find((fielder) => fielder.id === receiverId) ?? null;
    const throwBlockReason =
      session.status === 'ended'
        ? '情景已结束，不能发球。'
        : pendingCatch
          ? '请先处理接球机会。'
          : session.state.recovery
            ? '请先完成漏接恢复。'
            : !isPaused
              ? '请先暂停并持球。'
              : !session.state.ballOwner
                ? '暂无持球队员。'
                : session.state.throw
                  ? '已有传球进行中。'
                  : blocked
                    ? '请先确认或取消未完成的守备目标。'
                    : !receiverValid
                      ? '请选择合法接球队员。'
                      : !receivePoint
                        ? '请选择接应点。'
                        : null;
    const canConfirmThrow = throwBlockReason === null;
    const submitThrow = (play: boolean) => {
      if (!receivePoint) return;
      try {
        const next = applyScenarioCommand(session, { kind: 'throw', receiverId, receivePoint });
        setReceivePoint(null);
        setPickMode(null);
        setThrowPlanError(null);
        if (play) {
          setSession(resumeSession(next));
          setPlaying(true);
          setNotice('传球已安排并继续。');
        } else {
          setSession(next);
          setNotice('已安排传球并保持暂停；点击底栏继续才会出手。');
        }
      } catch (error) {
        setThrowPlanError((error as Error).message);
      }
    };

    const submitRelayFirst = (play: boolean) => {
      if (!relayPointResolved || !receiverValid || !relayFielderId) return;
      try {
        const next = applyScenarioCommand(session, { kind: 'throw', receiverId: relayFielderId, receivePoint: relayPointResolved });
        const actionId = next.actions[next.actions.length - 1]?.id;
        if (!actionId) throw new RangeError('第一段缺少传球动作');
        const draft = createRelayDraft({ session: next, relayFielderId, targetFielderId: receiverId, targetBase: selectedBase, relayPoint: relayPointResolved, finalPoint: receivePoint ?? bases[selectedBase], firstThrowCommandId: actionId, firstIssuedTime: next.state.time });
        setRelayDraft(draft);
        setThrowEditor(null);
        setRelayPoint(null);
        if (play) {
          setSession(resumeSession(next));
          setPlaying(true);
          setNotice(`第一段传向接应 ${relayFielderId}；完成后可继续第二段。`);
        } else {
          setSession(next);
          setNotice('已安排第一段至接应；点击底栏继续才会出手。');
        }
      } catch (error) {
        setThrowPlanError((error as Error).message);
      }
    };

    const resetRelayPlan = () => {
      setRelayDraft(null);
      setRelayPoint(null);
      setRelayFielderId('');
      setThrowMode('direct');
      setReceivePoint(null);
      setThrowEditor(null);
      setPickMode(null);
      syncedRelayRef.current = null;
    };

    const submitRelaySecond = (play: boolean) => {
      if (!relayDraft) return;
      try {
        // 默认执行首段锁定的目标；只有用户在首段完成后显式改选时才覆盖。
        const overridePoint = relayAwaiting && receivePoint ? receivePoint : relayDraft.finalPoint;
        const overrideReceiver = relayAwaiting && receiverValid ? receiverId : relayDraft.targetFielderId;
        const target = resolveRelaySecond(relayDraft, session, {
          receiverId: overrideReceiver,
          receivePoint: overridePoint,
          targetBase: relayTargetBaseAt(overridePoint, bases, relayDraft.targetBase),
        });
        const next = applyScenarioCommand(session, { kind: 'throw', receiverId: target.receiverId, receivePoint: target.receivePoint });
        resetRelayPlan();
        setThrowPlanError(null);
        if (play) {
          setSession(resumeSession(next));
          setPlaying(true);
          setNotice(`第二段：${target.receiverId}（${BASE_LABEL[target.targetBase]}），接稳后暂停。`);
        } else {
          setSession(next);
          setNotice('已安排第二段并保持暂停；点击底栏继续才会出手。');
        }
      } catch (error) {
        const message = (error as Error).message;
        setThrowPlanError(message);
        if (message.includes('失效')) resetRelayPlan();
      }
    };

    const doubleOption = doubleRelayOption(session.state);
    const submitDoubleOption = () => {
      if (!doubleOption) return;
      try {
        const next = applyScenarioCommand(session, {kind:'throw',receiverId:doubleOption.id,receivePoint:doubleOption.target});
        setRelayDraft(null); setRelayPoint(null); setThrowMode('direct'); setPickMode(null);
        const finalBase = BASES.find(base => doubleOption.reason?.endsWith(':'+base));
        if (finalBase) {
          setSelectedBase(finalBase); setReceivePoint(bases[finalBase]);
          const finalReceiver = session.state.fielders.find(f => f.reason === 'cover:'+finalBase && f.id !== doubleOption.id);
          if (finalReceiver) setReceiverId(finalReceiver.id);
        }
        setSession(resumeSession(next)); setPlaying(true); setThrowPlanError(null);
        setNotice(`传向 ${doubleOption.id}；本段接稳后暂停，可选择直传或继续接应。`);
      } catch (error) { setThrowPlanError((error as Error).message); }
    };

    const explanation = pauseExplanation ?? { title: '暂停', points: [], next: '继续推进。' };

    return (
      <>
        {['fakeHit','fakeTake'].includes(session.state.buntDefense?.play??'')?<section className="tt-card" aria-label="假触击识别状态"><strong>{fakeReadLabel(session.state)}</strong><p className="tt-hint">识别延迟 {session.state.buntDefense?.readDelay??0} s · 按模拟时钟计时，手动接管优先。</p></section>:null}

        <div className="tt-phase">
          <strong>{explanation.title}</strong>
          <span>{explanation.next}</span>
          {explanation.points.length > 0 ? (
            <details className="tt-pause-detail">
              <summary>详情</summary>
              <ul className="tt-metrics">{explanation.points.map((point) => <li key={point}>{point}</li>)}</ul>
            </details>
          ) : null}
        </div>

        {(pickMode || selectedFielder) ? <div className="tt-selection-bar" role="status">
          <span>{pickMode ? '球场点选中' : `已选守备 ${selectedFielder}`}</span>
          {selectedFielder&&!pickMode? <><span>{session.state.fielders.find(f=>f.id===selectedFielder)?.targetKind==='manual'?'手动接管':'自动跑位'}</span><button type="button" disabled={!isPaused||blocked||session.status==='ended'||session.state.fielders.find(f=>f.id===selectedFielder)?.targetKind!=='manual'||Boolean(session.state.throw&&(selectedFielder===session.state.throw.throwerId||selectedFielder===session.state.throw.receiverId))||Boolean(session.state.pitch&&(selectedFielder===session.state.pitch.pitcherId||selectedFielder===session.state.pitch.catcherId))} onClick={()=>{try{const next=applyScenarioCommand(session,{kind:'fielderAuto',fielderId:selectedFielder});setSession(next);sessionRef.current=next;setNotice('已恢复自动跑位，将从当前实际位置重新分工。');}catch(error){setNotice((error as Error).message);}}}>恢复自动跑位</button></>:null}
          <button type="button" onClick={() => { setPickMode(null); setSelectedFielder(null); setPendingEdit(null); setNotice('已取消选择，实际位置不变。'); }}>取消选择</button>
        </div> : null}
        {pendingEdit ? (
          <section className="tt-card tt-pending-edit" aria-label="待确认守备草稿">
            <h3>确认替换跑位计划</h3><p>将替换 {pendingEdit.fielderId} 当前的{session.state.fielders.find(f=>f.id===pendingEdit.fielderId)?.targetKind==='auto'?'自动':'手动'}计划。确认后仅接管该球员；其他守备继续自动分工。</p>
            <p>待确认：{pendingEdit.fielderId} 移动 {pendingEdit.distance.toFixed(1)} m，约 {pendingEdit.duration.toFixed(2)} s。</p>
            <div className="tt-row">
              <button type="button" className="tt-primary" onClick={confirmPendingEdit}>确认更改</button>
              <button type="button" onClick={cancelPendingEdit}>取消</button>
            </div>
          </section>
        ) : null}

        {pendingCatch ? (
          <section className="tt-card tt-catch" aria-label="接球机会">
            <h3>接球机会 · {pendingCatch.ballHasTouchedGround ? '球已落地' : '空中球'}</h3>
            <div className="tt-row" role="group" aria-label="接球候选">
              {pendingCatch.candidates.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={candidate === id ? 'tt-chip tt-chip-active' : 'tt-chip'}
                  onClick={() => setCatchCandidate(id)}
                >
                  {id}
                </button>
              ))}
            </div>
            <div className="tt-row">
              <button
                type="button"
                className="tt-primary tt-catch-primary"
                disabled={!candidate}
                onClick={() => candidate && command({ kind: 'catch', opportunityId: pendingCatch.id, fielderId: candidate, result: 'catch' })}
              >
                接住
              </button>
              <button
                type="button"
                disabled={!candidate}
                onClick={() => candidate && command({ kind: 'catch', opportunityId: pendingCatch.id, fielderId: candidate, result: 'drop' })}
              >
                漏接
              </button>
            </div>
          </section>
        ) : null}

        {session.state.recovery ? (
          <section className="tt-card">
            <h3>漏接恢复</h3>
            <p>
              已过 {(session.state.time - session.state.recovery.startedAt).toFixed(2)} s；最低 {session.state.recovery.minDelay.toFixed(1)} s；
              处理者 {session.state.recovery.handlerId}。
            </p>
          </section>
        ) : null}

        {rundownPanel(session)}
        <section className="tt-card">
          <h3>传球{session.state.ballOwner ? ` · 持球者 ${session.state.ballOwner}` : ''}</h3>
          {session.state.throw ? (() => {
            const plan = session.state.throw!.plan;
            return (
              <>
                <p>传球：{session.state.throw!.throwerId} → {session.state.throw!.receiverId} · 当前段 {((plan.arriveTime - plan.startTime)).toFixed(2)} s</p>
                {relayDraft ? (
                  <p className="tt-hint">
                    接应计划：{relayDraft.relayFielderId}（接应）→ {relayDraft.targetFielderId}（{BASE_LABEL[relayDraft.targetBase]}）；第一段完成后可继续或改计划。
                  </p>
                ) : null}
              </>
            );
          })() : session.state.ballOwner ? (
            <>
              {doubleOption ? <section className="tt-rule-card" aria-label="双层接应建议">
                <strong>{doubleOption.reason?.includes(':left:') ? '左边线长打 · 双层接应' : doubleOption.reason?.includes(':right:') ? '右边线长打 · 双层接应' : '长打 · 双层接应'}</strong><p className="tt-hint">预案回传：{BASE_LABEL[BASES.find(base => doubleOption.reason?.endsWith(':'+base)) ?? 'second']}</p>
                <p className="tt-hint">{doubleOption.reason?.startsWith('relay:lead:') ? '前层接球，后层在其后方保护。' : '前层已接稳；可直传目标垒，或交给后层接应。'}每段仍需实际到位并接稳。</p>
                <button type="button" disabled={!isPaused || blocked || session.status==='ended'} onClick={submitDoubleOption}>{doubleOption.reason?.startsWith('relay:lead:') ? '传给前层接应' : '传给后层接应'} {doubleOption.id}</button>
              </section> : null}
              <div className="tt-checklist" aria-label="传球战术清单">
                <button type="button" className={throwEditor === 'target' ? 'tt-plan-row is-editing' : 'tt-plan-row'} onClick={() => { setThrowEditor(throwEditor === 'target' ? null : 'target'); setPickMode(null); }} aria-expanded={throwEditor === 'target'}>
                  <span>01　最终目标位置</span><strong>{finalTargetIsCustom ? '自定义位置' : BASE_LABEL[finalTargetBase]}{relayDraft ? ' · 已锁定' : !receivePoint ? ' · 默认' : ''}</strong><small>修改</small>
                </button>
                {throwEditor === 'target' ? <div className="tt-plan-editor">
                  <div className="tt-row tt-base-quick" role="group" aria-label="最终目标垒包">
                    {BASES.map(base => <button key={base} type="button" aria-label={`最终目标${BASE_LABEL[base]}`} onClick={() => { setSelectedBase(base); setReceivePoint(bases[base]); setPickMode(null); setThrowEditor('player'); if (relayAwaiting && relayDraft && session) { try { setRelayDraft(retargetRelayDraft(relayDraft, session, { receiverId: finalTargetReceiver, receivePoint: bases[base], targetBase: base })); } catch (error) { setThrowPlanError((error as Error).message); } } }}>{BASE_LABEL[base]}</button>)}
                  </div>
                  <button type="button" onClick={() => setPickMode('throw')}>在球场选位置</button>
                  {relayAwaiting ? <p className="tt-hint">首段已完成；改选会更新锁定的最终目标，下一段只执行一次。</p> : null}
                </div> : null}
                <button type="button" className={throwEditor === 'player' ? 'tt-plan-row is-editing' : 'tt-plan-row'} onClick={() => { setThrowEditor(throwEditor === 'player' ? null : 'player'); setPickMode(null); }} aria-expanded={throwEditor === 'player'}>
                  <span>02　目标队员</span><strong>{legalReceivers.some((fielder) => fielder.id === finalTargetReceiver) ? finalTargetReceiver : '请选择'}</strong><small>修改</small>
                </button>
                {throwEditor === 'player' ? <div className="tt-plan-editor">
                  <label>目标队员<select aria-label="目标队员" value={legalReceivers.some((fielder) => fielder.id === finalTargetReceiver) ? finalTargetReceiver : ''} onChange={event => { setReceiverId(event.target.value); if(event.target.value === relayFielderId) { setRelayFielderId(''); setRelayPoint(null); } if (relayAwaiting && relayDraft && session) { try { setRelayDraft(retargetRelayDraft(relayDraft, session, { receiverId: event.target.value, receivePoint: finalTargetPoint ?? relayDraft.finalPoint, targetBase: finalTargetBase })); } catch (error) { setThrowPlanError((error as Error).message); } } }}>
                    {!legalReceivers.some((fielder) => fielder.id === finalTargetReceiver) ? <option value="">请选择</option> : null}
                    {legalReceivers.map(fielder => <option key={fielder.id} value={fielder.id}>{fielder.id}</option>)}
                  </select></label>
                  <button type="button" onClick={() => setPickMode('receiver')}>在球场选队员</button>
                </div> : null}
                <button type="button" className={throwEditor === 'relay' ? 'tt-plan-row is-editing' : 'tt-plan-row'} onClick={() => { setThrowEditor(throwEditor === 'relay' ? null : 'relay'); setPickMode(null); }} aria-expanded={throwEditor === 'relay'}>
                  <span>03　接应</span><strong>{relayDraft ? (relayAwaiting ? '首段已完成 · 最终目标已锁定' : '首段进行中') : throwMode === 'relay' ? relayFielderId || '待选择' : '不经接应 · 直传'}</strong><small>修改</small>
                </button>
                {throwEditor === 'relay' ? <div className="tt-plan-editor">
                  {relayDraft ? <p className="tt-hint">接应计划：{relayDraft.relayFielderId}（接应）→ {relayDraft.targetFielderId}（{BASE_LABEL[relayDraft.targetBase]}）。首段接稳后只执行这一段；失效或取消后恢复直传。</p> : <>
                  <div className="tt-segment" role="group" aria-label="传球方式">
                    <button type="button" aria-pressed={throwMode === 'direct'} onClick={() => { setThrowMode('direct'); setRelayDraft(null); setRelayFielderId(''); setRelayPoint(null); setPickMode(null); }}>直传</button>
                    <button type="button" aria-pressed={throwMode === 'relay'} onClick={() => { if(throwMode === 'relay') { setThrowMode('direct'); setRelayDraft(null); setRelayPoint(null); setRelayFielderId(''); setPickMode(null); } else setThrowMode('relay'); }}>经接应</button>
                  </div>
                  {throwMode === 'relay' ? <>
                    <label>接应队员<select aria-label="接应队员" value={relayFielderId} onChange={event => {setRelayFielderId(event.target.value);setRelayPoint(null);}}>
                      <option value="">请选择</option>{legalReceivers.filter(f=>f.id!==receiverId).map(f=><option key={f.id} value={f.id}>{f.id}</option>)}
                    </select></label>
                    <p className="tt-hint">接应位置：{relayPoint ? '自定义地图位置' : relayUsesPlan ? '提前接应目标（需实际跑到）' : '队员当前位置'} · 再点经接应可取消</p>
                    <button type="button" disabled={!relayFielderId} onClick={()=>setPickMode('relay')}>自定义接应位置</button>
                  </> : null}
                  </>}
                </div> : null}
              </div>
              <p className="tt-hint tt-plan-note">蓝色为当前编辑项；点击球场可填写当前选择。执行前不会改变球员位置。</p>
              <p className="tt-hint">
                路线：{relayAwaiting ? `${session.state.ballOwner}（接应已完成）` : `${session.state.ballOwner}${throwMode === 'relay' ? ` → ${relayFielderId || '接应'}（接应）` : ''}`} → {legalReceivers.some((fielder) => fielder.id === finalTargetReceiver) ? finalTargetReceiver : '目标队员'}（{finalTargetIsCustom ? '自定义位置' : BASE_LABEL[finalTargetBase]}）
              </p>
              <p className="tt-hint">当前段预计：{throwPreview ? `${throwPreview.total.toFixed(2)} s` : '选择目标/接应后显示'}</p>
              {relayDraft ? (
                relayAwaiting ? (
                <>
                  <p className="tt-hint">接应已完成；下一段真实目标为 {legalReceivers.some((fielder) => fielder.id === finalTargetReceiver) ? finalTargetReceiver : relayDraft.targetFielderId}（{BASE_LABEL[finalTargetBase]}）。改选目标后再点继续即可。</p>
                  <div className="tt-row">
                    <button type="button" className="tt-primary" disabled={!legalReceivers.some((fielder) => fielder.id === finalTargetReceiver) || !isPaused || blocked} onClick={() => submitRelaySecond(true)}>继续传向{BASE_LABEL[finalTargetBase]}</button>
                    <button type="button" onClick={() => { resetRelayPlan(); setNotice('已取消接应计划并恢复直传；局面不变。'); }}>取消接应计划</button>
                  </div>
                </>
                ) : (
                  <div className="tt-rule-card" aria-label="接应计划失效">
                    <strong>接应计划已失效</strong>
                    <p className="tt-hint">首段球权已改变或已安排其他传球，不能重复执行接应。请取消后重新安排一次。</p>
                    <button type="button" onClick={() => { resetRelayPlan(); setNotice('已清除失效的接应计划并恢复直传。'); }}>清除接应计划</button>
                  </div>
                )
              ) : (
                <div className="tt-row">
                  <button type="button" className="tt-primary" disabled={throwMode === 'relay' ? !(isPaused && !blocked && session.status !== 'ended' && relayFielderId && relayFielderId !== receiverId && receiverValid && relayPointResolved) : !canConfirmThrow} onClick={() => { if (throwMode === 'direct') submitThrow(true); else submitRelayFirst(true); }}>{throwMode === 'relay' ? '传给接应（最终目标已锁定）' : '开始传球'}</button>
                </div>
              )}
              <details className="tt-more">
                <summary>更多传球选项</summary>
                <div className="tt-row">
                  <button type="button" disabled={!receiverFielder || session.status === 'ended'} onClick={() => { if (receiverFielder) { setReceivePoint(fielderPositionAt(receiverFielder, session.state.time)); setPickMode(null); setThrowPlanError(null); } }}>目标队员当前位置</button>
                  <button type="button" disabled={!receiverFielder || session.status === 'ended'} onClick={() => { if (receiverFielder) { setReceivePoint(receiverFielder.target); setPickMode(null); setThrowPlanError(null); } }}>目标队员计划目标</button>
                </div>
                <div className="tt-row">
                  <button type="button" disabled={!isPaused || blocked || session.status === 'ended'} onClick={() => { setPickMode('throw'); setThrowPlanError(null); setNotice('在球场点击任意合法接应点。'); }}>点选最终目标位置</button>
                  <button type="button" disabled={!isPaused || blocked || session.status === 'ended'} onClick={() => { setPickMode('receiver'); setThrowPlanError(null); setNotice('点击球场守备选择目标队员；Esc 取消。'); }}>选择目标队员（球场）</button>
                </div>
                {throwCandidates.length > 0 ? (
                  <div className="tt-row" role="group" aria-label="建议目标队员">
                    {throwCandidates.map((candidate) => (
                      <button key={candidate.id} type="button" className={receiverId === candidate.id ? 'tt-chip tt-chip-active' : 'tt-chip'} onClick={() => setReceiverId(candidate.id)}>{candidate.id}{candidate.holds ? ' · 已守垒' : ` · ${candidate.eta.toFixed(2)}s`}</button>
                    ))}
                  </div>
                ) : null}
                <button type="button" disabled={throwMode === 'relay' ? (relayDraft ? !relayAwaiting || !(isPaused && !blocked && legalReceivers.some((fielder) => fielder.id === finalTargetReceiver)) : !(isPaused && !blocked && session.status !== 'ended' && relayFielderId && relayFielderId !== receiverId && receiverValid && relayPointResolved)) : !canConfirmThrow} onClick={() => { if (throwMode === 'relay') { if (relayDraft) submitRelaySecond(false); else submitRelayFirst(false); } else submitThrow(false); }}>仅安排（保持暂停）</button>
              </details>

              <button type="button" className="tt-clear-plan" onClick={() => { resetRelayPlan(); setSelectedFielder(null); setThrowPlanError(null); setNotice('未执行方案已清空，局面不变。'); }}>清空方案</button>
              {throwBlockReason ? <p className="tt-hint">{throwBlockReason}</p> : null}
            </>
          ) : (
            <p className="tt-hint">接球后可安排传球。</p>
          )}
          {throwPlanError ? <p className="tt-error" role="alert">{throwPlanError}（计划保留，可调整后重试）</p> : null}
        </section>

        {runnerPanel(session)}


        <details className="tt-card tt-management">
          <summary>情景管理</summary>
          <div className="tt-row">
            <button type="button" onClick={() => requestReplace('新建情景', () => { if (storageBusy) { setNotice('存档操作进行中，请稍候。'); return; } setSession(null); setPlaying(false); setNotice('已重置到准备阶段。'); })}>新建情景</button>
            <button type="button" disabled={!isPaused || session.status === 'ended'} onClick={() => { try { setSession(endScenario(session)); setPlaying(false); setNotice('情景已结束，可复盘或切换分支。'); } catch (error) { setNotice((error as Error).message); } }}>结束情景</button>
          </div>
        </details>
      </>
    );
  };
  return (
    <div className="tt-app">
      <header className="tt-header" aria-busy={replayBusy || nextBatterOpen} {...(replayBusy || nextBatterOpen ? { inert: '' } : {})}>
        <h1>棒球战术推演板 <BetaGuide onProblem={exportProblem} context={`${setup.mode} / ${session?.status ?? 'setup'} / t=${session?.state.time ?? 0}s / outs=${session?.situation.outs ?? setup.outs} / ballOwner=${session?.state.ballOwner ?? 'none'}`} /></h1>
        <MatchStatus mode={setup.mode}
          outs={session?.situation.outs ?? setup.outs} strikes={session?.situation.strikes ?? setup.strikes}
          time={session?.state.time ?? 0}
          phase={isPreparation ? '准备中' : session?.status === 'ended' ? '已结束' : session?.state.paused ? '已暂停' : '进行中'}
          owner={isPreparation ? null : session?.state.ballOwner ?? null}
          ballLabel={isPreparation ? '—' : session?.state.ballOwner ?? (session?.state.throw ? '传球中' : session?.state.pitch ? '投球中' : '自由球')}
          dirty={dirty} busy={replayBusy}
          onLocateOwner={() => {
            const holder = session?.state.fielders.find(f => f.id === session.state.ballOwner);
            if (!holder || !session) return;
            setSelectedFielder(holder.id);
            setOwnerFocus({ point: fielderPositionAt(holder, session.state.time) });
          }} />
        <PwaStatus canUpdate={!dirty && !blocked && !replayBusy && !nextBatterOpen && !nextBatterBusy && storageReady && !storageBusy && (session ? session.state.paused || session.status === 'ended' : true)} />
      </header>

      {replayBusy ? <div className="tt-replay-busy" role="status">正在保存重演分支，请稍候…</div> : null}

      <main className="tt-main" aria-busy={replayBusy || nextBatterOpen} {...(replayBusy || nextBatterOpen ? { inert: '' } : {})}>
        <div className="tt-field-area">
          <FieldBoard
            field={field}
            setupFielders={setup.fielders}
            session={!isPreparation && session ? { state: session.state } : null}
            selectedFielder={selectedFielder}
            ownerFocus={ownerFocus}
            onSelectFielder={(id) => {
              if(session&&session.status!=='setup'&&session.status!=='ended'&&!session.state.paused){
                const paused=pauseSession(sessionRef.current??session);sessionRef.current=paused;setSession(paused);setPlaying(false);setSelectedFielder(id);setTab('tactics');setNotice('已暂停。请选择目标位置，预览后确认更改；取消则保留原跑位计划。');return;
              }
              if (session?.state.ballOwner && session.state.paused && throwEditor === 'player' && id && id !== session.state.ballOwner) {
                setReceiverId(id); setThrowEditor('relay'); setPickMode(null);
              } else setSelectedFielder(selectedFielder === id ? null : id);
            }}
            onPlaceFielder={onPlaceFielder}
            batterMarker={isPreparation && setup.mode === 'hit'}
            receiverPickMode={pickMode === 'receiver'}
            onPickReceiver={(id) => { if (id === session?.state.ballOwner) { setNotice('持球者不能作为接球队员。'); return; } setReceiverId(id); setPickMode(null); setNotice(`接球队员：${id}`); }}
            throwPreview={throwPreview}
            setupRunners={isPreparation ? setup.runners : []}
            curveBandwidth={setup.config.movement.curveBandwidth}
            stealingIds={setup.stealingRunnerIds}
            preview={preview}
            trajectory={trajectory}
            hit={setup.hit}
            pickMode={pickMode}
            onPickPoint={(point) => { if (pickMode === 'relay') { setRelayPoint(point); setNotice('已选择自定义接应位置。'); setThrowEditor(null); } else { setReceivePoint(point); setNotice('目标位置已选择。'); setThrowEditor('player'); if (relayAwaiting && relayDraft && session) { try { setRelayDraft(retargetRelayDraft(relayDraft, session, { receiverId: finalTargetReceiver, receivePoint: point, targetBase: relayTargetBaseAt(point, bases, relayDraft.targetBase) })); } catch (error) { setThrowPlanError((error as Error).message); } } } setPickMode(null); }}
            pendingPoint={throwMode === 'relay' && !relayAwaiting ? relayPointResolved : receivePoint}
            pendingTarget={pendingEdit ? { id: pendingEdit.fielderId, point: pendingEdit.point } : null}
          />
          {notice ? <p className="tt-notice" role="status">{notice}</p> : null}
        </div>

        <aside className="tt-panel">
          <TabBar tab={tab} onChange={setTab} />
          <div className="tt-tab-panel" data-active={tab === 'setup'}>
            <details className="tt-card tt-training-library"><summary>训练案例 · 六个入门局面</summary><p className="tt-hint">固定训练预设；载入后可自行调整。开始前阅读观察点。</p>{TRAINING_CASES.map(c=><button key={c.id} type="button" onClick={()=>loadCase(c.id)}>{c.name}</button>)}</details>
            {training?<section className="tt-card tt-training-brief" aria-label="案例训练目标"><h3>{training.name}</h3><p>{training.goal}</p><ul>{training.watch.map(t=><li key={t}>{t}</li>)}</ul><p className="tt-hint">复盘：{training.review}</p></section>:null}
            {!session || session.status === 'setup' ? (
              <SetupPanel
                setup={setup}
                onChange={applySetupChange}
                onSelectFielder={setSelectedFielder}
                selectedFielder={selectedFielder}
                error={modelError}
                onPreview={() => setPreviewOn((value) => !value)}
                previewing={previewOn}
                showParameters={false}
                lockMode={false}
                onOpenParameters={() => setTab('params')}
              />
            ) : (
              <div><p className="tt-hint">当前局面已开始；切换模式需要新建训练情景。</p><button type="button" onClick={()=>requestReplace('新建牵制训练，当前局面请先保存',()=>{setPlaying(false);setSession(null);sessionRef.current=null;setSetup(makeSetup({mode:'pickoff',config:setup.config,automaticOuts:true,pickoffDiveSpeed:8,runners:[{originBase:'first',leadOff:4,route:'direct',targetBase:'second'}]}));setRelayDraft(null);setPickMode(null);setPendingEdit(null);setReceivePoint(null);setTab('setup');})}>新建牵制训练</button><button type="button" onClick={() => requestReplace('新建盗垒训练，当前局面请先保存',()=>{setPlaying(false);setSession(null);sessionRef.current=null;setSetup({...setup,mode:'steal'});setRelayDraft(null);setPickMode(null);setReceivePoint(null);setPendingEdit(null);setTab('setup');})}>新建盗垒训练</button></div>
            )}
          </div>
          <div ref={tacticsScrollRef} className="tt-tab-panel" data-active={tab === 'tactics'}>
            {session ? sessionPanels() : <p className="tt-hint">开始比赛后可在此临场指挥。</p>}
          </div>
          <div className="tt-tab-panel" data-active={tab === 'params'}>
            <ParameterPanel
              setup={setup}
              onChange={(next) => applySetupChange(next)}
              locked={session !== null && session.status !== 'setup'}
            />
          </div>
          <div className="tt-tab-panel tt-review" data-active={tab === 'review'}>
            {training?<section className="tt-card tt-training-brief"><h3>本次训练复盘</h3><p>{training.review}</p><p className="tt-hint">先保留本次方案，再重演改变一个选择；参数不同的方案不直接比较。</p></section>:null}<section className="tt-review-heading"><span>球队训练 · 复盘</span><h2>回看决策，尝试另一种选择</h2>{session ? <><p>{session.branches[session.currentBranch].name}</p><div className="tt-review-stats"><div><strong>{formatClock(session.state.time)}</strong><small>模拟时间</small></div><div><strong>{session.branches[session.currentBranch].snapshotIds.length}</strong><small>暂停时刻</small></div><div><strong>{Object.keys(session.branches).length}</strong><small>保留方案</small></div></div></> : <p>围绕接球、传球与跑垒，找到下一次训练的重点。</p>}</section>
            <div className="tt-review-nav" role="group" aria-label="复盘内容">{([['moments','关键时刻'],['compare','方案对比'],['storage','存档管理']] as const).map(([id,label])=><button type="button" key={id} aria-pressed={reviewView===id} onClick={()=>setReviewView(id)}>{label}</button>)}</div>
            <section className="tt-card tt-review-content" hidden={reviewView!=='moments'}>
            {session ? (
              <div className="tt-history">
                <h3>关键时刻</h3><p className="tt-hint">展开查看当时的局面。只有点击“从此刻尝试另一方案”才会回退，并保留原方案。</p>
                <div className="tt-review-timeline">
                  {session.branches[session.currentBranch].snapshotIds.map((snapshotId) => {
                    const snapshot = session.snapshots[snapshotId];
                    const label = snapshot ? `${formatClock(snapshot.state.time)} · ${pauseLabel(snapshot.state.pauseReason)}` : snapshotId;
                    const branch = session.branches[session.currentBranch];
                    const explanation = snapshot
                      ? explainPause(snapshot, branch.events.slice(0, snapshot.eventCursor))
                      : null;
                    return (
                      <details key={snapshotId} className="tt-snapshot-item">
                        <summary><time>{formatClock(snapshot.state.time)}</time><span>{explanation?.title ?? label}</span></summary>
                        {explanation ? (
                          <>
                            <p>{explanation.title}</p>
                            <ul className="tt-metrics">{explanation.points.map((point) => <li key={point}>{point}</li>)}</ul>
                            <p className="tt-hint">{explanation.next}</p>
                          </>
                        ) : null}
                        <button type="button" disabled={blocked || storageBusy || replayBusy || snapshot.status === 'ended'} onClick={() => restoreSnapshot(snapshotId)}>从此刻尝试另一方案</button>
                      </details>
                    );
                  })}
                </div>
                <label className="tt-review-label">查看方案<select aria-label="复盘查看方案" value={session.currentBranch} disabled={blocked || storageBusy || (!isPaused && session.status !== 'ended')} onChange={event=>{try{const next=switchBranch(session,event.target.value);setSession(next);sessionRef.current=next;setRelayDraft(null);setRelayPoint(null);if(next.setup)setSetup(next.setup);}catch(error){setNotice((error as Error).message);}}}>{Object.entries(session.branches).map(([id,branch])=><option key={id} value={id}>{branch.name}</option>)}</select></label>
                <details className="tt-review-decisions"><summary>本方案的指令记录 · {session.actions.length} 条</summary>{session.actions.length ? <ol>{session.actions.map(action=><li key={action.id}><time>{formatClock(action.time)}</time><span>{{runnerAuto:'恢复自动跑垒',fielderAuto:'恢复自动跑位',fielderTarget:'手动接管跑位',chase:'持球追击',stopChase:'停止追击',throw:'安排传球',catch:'确认接住',drop:'确认漏接',hold:'跑者停下',continue:'继续跑垒',retarget:'更改跑垒目标',return:'返回垒包',runnerOut:'确认跑者出局',homeRun:'确认全垒打',plateAppearanceEnd:'结束打席',stopAtNextBase:'下一垒停',rundownAuto:'恢复自动夹杀'}[action.kind] ?? action.kind}{typeof action.payload.receiverId === 'string' ? ` → ${action.payload.receiverId}` : ''}{typeof action.payload.runnerId === 'string' ? ` · ${runnerLabel(action.payload.runnerId)}` : ''}{action.kind==='runnerOut'?` · ${{force:'封杀',tag:'触杀',catch:'接杀',appeal:'返垒申诉'}[String(action.payload.reason)]??'出局'}`:''}</span></li>)}</ol> : <p className="tt-hint">尚未下达临场指令。</p>}</details>

                {session.state.rules?.autoRundownLog?.length ? (
                  <details className="tt-review-decisions">
                    <summary>自动夹杀记录 · {session.state.rules.autoRundownLog.length} 条</summary>
                    <ol>
                      {session.state.rules.autoRundownLog.map((entry, index) => (
                        <li key={`${entry.time}-${index}`}>
                          <time>{formatClock(entry.time)}</time>
                          <span>自动：{entry.throwerId} → {entry.receiverId}（{BASE_LABEL[entry.endpoint]}端） · {entry.reason}</span>
                        </li>
                      ))}
                    </ol>
                    <p className="tt-hint">自动传球只记录实际下达的一次；每次接稳后重新判断，不按渲染帧堆积。</p>
                  </details>
                ) : null}
              </div>
            ) : <p className="tt-review-empty">开始一轮推演后，这里会记录关键暂停点。也可以到“存档管理”打开已有局面。</p>}

              <details className="tt-review-prompts"><summary>球队讨论 · 三个问题</summary><ol><li>接球前，接应与保护队员是否已经移动？</li><li>这次传球是阻止进垒，还是争取出局？队员理解是否一致？</li><li>从同一暂停点换一种选择，时间与跑者位置有什么变化？</li></ol></details>
            </section>
            <section className="tt-card tt-review-content" hidden={reviewView!=='compare'}>{session ? <>
                {Object.keys(session.branches).length >= 2 ? (
                  <div className="tt-compare">
                    <h3>两种方案，哪里不同？</h3>
                    <p className="tt-hint">比较同一起始局面。耗时更短不等于战术一定更好；结合补位与跑者目标讨论。</p>
                    <label className="tt-review-label">比较跑者到哪个垒<select aria-label="复盘目标垒" value={reviewBase} onChange={event=>setReviewBase(event.target.value as typeof reviewBase)}>{(['first','second','third','home'] as const).map(base=><option key={base} value={base}>{BASE_LABEL[base]}</option>)}</select></label>
                    {(() => {
                      const ids = Object.keys(session.branches);
                      const leftId = compareLeft && ids.includes(compareLeft) ? compareLeft : ids[0];
                      const rightId = compareRight && ids.includes(compareRight) ? compareRight : ids[1];
                      const compActive = isPaused || session.status === 'ended';
                      const fmt = (value: number | null | undefined, unit = 's') => (value === null || value === undefined ? '无数据' : `${value.toFixed(2)} ${unit}`);
                      return (
                        <>
                          <div className="tt-row">
                            <select value={leftId} onChange={(event) => setCompareLeft(event.target.value)} aria-label="左侧分支">
                              {ids.map((id) => <option key={id} value={id} disabled={id === rightId}>{session.branches[id].name}</option>)}
                            </select>
                            <select value={rightId} onChange={(event) => setCompareRight(event.target.value)} aria-label="右侧分支">
                              {ids.map((id) => <option key={id} value={id} disabled={id === leftId}>{session.branches[id].name}</option>)}
                            </select>
                          </div>
                          {!compActive ? (
                            <p className="tt-hint">暂停后可比较分支。</p>
                          ) : leftId === rightId ? (
                            <p className="tt-hint">请选择两个不同的分支。</p>
                          ) : (() => {
                            const left = switchBranch(session, leftId);
                            const right = switchBranch(session, rightId);
                            const result = compareSameScene(left, right, reviewBase);
                            if (!result.comparable) return <p className="tt-hint">{result.reason ?? '不可比较'}</p>;
                            return (
                              <ul className="tt-metrics">
                                <li>首次取得球权：左 {fmt(result.possessionTime.left)} / 右 {fmt(result.possessionTime.right)} / 差 {fmt(result.possessionTime.delta)}</li>
                                {result.throwDurations.map((entry, index) => (
                                  <li key={`throw-${index}`}>
                                    传球 {index + 1} 总耗时：左 {fmt(entry.left)}（{entry.leftStatus === 'completed' ? '已完成' : '计划中'}）/ 右 {fmt(entry.right)}（{entry.rightStatus === 'completed' ? '已完成' : '计划中'}）
                                    {entry.delta !== null ? ` / 差 ${fmt(entry.delta)}` : ` / ${entry.reason ?? '无数据'}`}
                                  </li>
                                ))}
                                {result.runners.map((runner) => (
                                  <li key={`runner-${runner.runnerId}`}>
                                    {runner.runnerId} 实际跑程：左 {fmt(runner.left, 'm')} / 右 {fmt(runner.right, 'm')}{runner.delta !== null ? ` / 差 ${fmt(runner.delta, 'm')}` : ` / ${runner.reason ?? '无数据'}`}
                                  </li>
                                ))}
                                {result.arrival.map((entry) => (
                                  <li key={`arrival-${entry.runnerId}`}>
                                    {entry.runnerId} 到 {BASE_LABEL[reviewBase]}：{entry.left?.status === 'ok' && entry.right?.status === 'ok'
                                      ? `跑者 ${fmt(entry.left.runnerEta)} / 球 ${fmt(entry.left.ballEta)} / 差 ${fmt(entry.left.delta)}；右跑者 ${fmt(entry.right.runnerEta)} / 球 ${fmt(entry.right.ballEta)} / 差 ${fmt(entry.right.delta)}`
                                      : `左 ${entry.left ? ARRIVAL_LABEL[entry.left.status] : '无数据'} / 右 ${entry.right ? ARRIVAL_LABEL[entry.right.status] : '无数据'}`}
                                  </li>
                                ))}
                              </ul>
                            );
                          })()}
                        </>
                      );
                    })()}
                  </div>
                ) : <p className="tt-review-empty">还没有第二种方案。先从关键暂停点回退尝试另一种传球或跑垒选择，再回来对比。</p>}
</> : <p className="tt-review-empty">先完成一轮推演，再尝试第二种方案。</p>}</section>
            <section className="tt-card tt-review-content" hidden={reviewView!=='storage'}>
            <h3>存档管理</h3>
            <div className="tt-row">
              <input value={saveName} onChange={(event) => setSaveName(event.target.value)} aria-label="存档名称" />
              <button type="button" onClick={() => { void saveCurrent(); }} disabled={blocked || storageBusy || !storageReady}>命名保存</button>
              <button type="button" onClick={exportJson} disabled={blocked}>导出 JSON</button><button type="button" onClick={()=>{try{setNotice(exportProblem('从复盘导出，请补充操作步骤和预期结果。'));}catch(error){setNotice(String(error));}}}>导出问题包</button>
              <button type="button" disabled={!storageReady || storageBusy} onClick={async () => { try { const raw=await repo.exportReplayRecoveries(); if (!raw) {setNotice('没有需要恢复的重演历史副本。');return;} const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='棒球重演恢复副本.json';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);setNotice('原始故障历史副本已导出，未删除本机副本。'); } catch(error) {setNotice((error as Error).message);} }}>导出重演恢复副本</button>
              <label className="tt-file">
                导入
                <input type="file" accept="application/json" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importJson(file); event.target.value = ''; }} />
              </label>
            </div>
            <ul className="tt-saves">
              {saves.map((save) => (
                <li key={save.id}>
                  <span>{save.name}</span>
                  <button type="button" disabled={storageBusy} onClick={() => { void openSave(save.id); }}>打开</button>
                  <button type="button" disabled={storageBusy} onClick={async () => { if (storageBusy) return; setStorageBusy(true); try { await repo.copy(save.id); setSaves(await repo.list()); setNotice('已复制存档（新 ID）。'); } catch (error) { setNotice((error as Error).message); } finally { setStorageBusy(false); } }}>复制</button>
                  <button type="button" disabled={storageBusy} onClick={async () => { const name = window.prompt('重命名存档', save.name); if (!name || storageBusy) return; setStorageBusy(true); try { await repo.rename(save.id, name); setSaves(await repo.list()); } catch (error) { setNotice((error as Error).message); } finally { setStorageBusy(false); } }}>重命名</button>
                  <button type="button" disabled={storageBusy} onClick={async () => { if (!window.confirm('删除该存档？')) return; if (storageBusy) return; setStorageBusy(true); try { await repo.remove(save.id); setSaves(await repo.list()); } catch (error) { setNotice((error as Error).message); } finally { setStorageBusy(false); } }}>删除</button>
                </li>
              ))}
            </ul>
            <div className="tt-storage-status" aria-live="polite">
              <p>
                本地数据库：{storageBusy ? '操作中…' : storageError ? `失败：${storageError}` : storageReady ? '已就绪' : '正在打开…'}
                {migration ? ` · 迁移 ${migration.migrated} 条，跳过重复 ${migration.skippedExisting} 条` : ''}
              </p>
              {migration && !migration.completed ? (
                <p className="tt-error" role="alert">上次迁移未完成（有坏记录或写入失败），源 localStorage 保留，可重试。</p>
              ) : null}
              {migration?.issues.length ? (
                <ul className="tt-migration-issues">
                  {migration.issues.map((issue) => (
                    <li key={issue.key}>
                      无法迁移 {issue.id ?? issue.key}：{issue.reason}
                      {issue.raw ? (
                        <button type="button" onClick={() => { const blob = new Blob([issue.raw!], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${issue.id ?? 'legacy'}.json`; a.click(); URL.revokeObjectURL(url); }}>导出原记录</button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="tt-row">
                <button type="button" onClick={() => { void initStorage(); }} disabled={storageBusy}>重试打开/迁移</button>
                <button
                  type="button"
                  disabled={storageBusy}
                  onClick={async () => {
                    const status = await IndexedDbSessionRepository.requestPersistence();
                    setPersistence(status === 'persisted' ? '已持久' : status === 'granted' ? '已批准（不承诺永久）' : status === 'denied' ? '未批准' : '不支持');
                  }}
                >
                  保护本地存档
                </button>
                <span className="tt-hint">持久化状态：{persistence}（不承诺永久）</span>
              </div>
              <p className="tt-hint">JSON 导出/导入始终可用；换域名或浏览器不会自动迁移存档。</p>
            </div>
            <p className="tt-hint">仅保存在本浏览器；跨设备请导出/导入 JSON。</p>
            {readonlyInfo ? (
              <div className="tt-readonly">
                <p>只读存档：{readonlyInfo.name}（模式 {readonlyInfo.mode}，分支 {readonlyInfo.branches.length}）</p>
                <button type="button" onClick={() => { const blob = new Blob([readonlyInfo.raw], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'readonly.json'; a.click(); URL.revokeObjectURL(url); }}>导出原记录</button>
                <button type="button" onClick={() => setReadonlyInfo(null)}>关闭</button>
              </div>
            ) : null}
            </section>
          </div>
        </aside>
      </main>
      {nextBatterOpen && session ? (
        <div className="tt-modal-backdrop" role="presentation">
          <section ref={nextModalRef} className="tt-modal" role="dialog" aria-modal="true" aria-label="确认下一打席跑者" tabIndex={-1}>
            <h3>确认下一打席跑者</h3>
            {nextError ? <p className="tt-error" role="alert">{nextError}</p> : null}
            {playStatus && !playStatus.natural ? <p className="tt-end-warning" role="note">这是提前结束：{playStatus.detail} 请逐位确认真实落位，不会自动吸附或把跑者送回起跑垒。</p> : null}
            <p className="tt-hint">逐位确认落垒或已得分；不会自动吸附，也不会把跑者送回起跑垒。已得分仅移除跑者，不做比分统计。</p>
            {session.state.runners.length === 0 ? <p>没有存活跑者。</p> : (
              <ul className="tt-next-list">
                {session.state.runners.map((runner) => (
                  <li key={runner.id}>
                    <strong>{runnerLabel(runner.id)}</strong>
                    <select
                      aria-label={`${runnerLabel(runner.id)} 落点`}
                      disabled={nextBatterBusy}
                      value={nextAssignments[runner.id] ?? ''}
                      onChange={(event) => setNextAssignments((prev) => ({ ...prev, [runner.id]: event.target.value }))}
                    >
                      <option value="">请选择</option>
                      <option value="first">一垒</option>
                      <option value="second">二垒</option>
                      <option value="third">三垒</option>
                      <option value="score">已得分（移除）</option>
                    </select>
                  </li>
                ))}
              </ul>
            )}
            <div className="tt-row">
              <button type="button" disabled={nextBatterBusy} onClick={() => { setNextBatterOpen(false); setNextAssignments({}); setNextError(null); }}>取消</button>
              <button type="button" disabled={nextBatterBusy || storageBusy || replayBusy || !storageReady} onClick={() => { void confirmNextBatter(); }}>{nextBatterBusy ? '保存中…' : '确认并保存下一打席'}</button>
            </div>
          </section>
        </div>
      ) : null}

      <footer className="tt-workbench-footer" aria-busy={replayBusy || nextBatterOpen} {...(replayBusy || nextBatterOpen ? { inert: '' } : {})}>
        <FooterControls
          playing={playing}
          hasSession={session !== null}
          setupMode={session?.status === 'setup'}
          replayBusy={replayBusy}
          ended={session?.status === 'ended'}
          running={session?.status === 'running' && !session.state.paused}
          paused={session?.state.paused === true}
          blocked={blocked}
          pendingCatch={pendingCatch !== null}
          speed={speed}
          status={playStatus ? (
            playStatus.flow === 'settled' ? `已自然完成${playStatus.batterOut ? ' · 打者出局' : ''}`
              : playStatus.flow === 'thirdOut' ? '三出局 · 半局结束'
                : playStatus.flow === 'pending' ? `待处理 · ${playStatus.pending[0] ?? '请先处理'}`
                  : `进行中 · ${playStatus.live[0] ?? '球/跑者仍在运动'}`
          ) : null}
          endControl={session && playStatus ? (
            isHomeRunCandidate(session) ? (
              <button type="button" className="tt-end-button" disabled={blocked || storageBusy || replayBusy || nextBatterBusy} onClick={() => { try { const next = confirmHomeRun(session); setSession(next); sessionRef.current = next; setPlaying(false); setRelayDraft(null); setPickMode(null); setPendingEdit(null); setNotice('全垒打已确认并记录得分；可进入下一打者。'); } catch (error) { setNotice((error as Error).message); } }}>确认全垒打</button>
            ) : playStatus.flow === 'thirdOut' ? (
              <button type="button" className="tt-end-button" onClick={() => requestReplace('准备新半局，当前记录请先保存', () => { setPlaying(false); setSession(null); sessionRef.current = null; setSetup({ ...setup, name: '新半局训练', outs: 0, strikes: 0, runners: [] }); setRelayDraft(null); setPickMode(null); setPendingEdit(null); setReceivePoint(null); setTab('setup'); })}>准备新半局</button>
            ) : (
              <button
                type="button"
                ref={nextEntryRef}
                className="tt-end-button"
                aria-label={playStatus.natural ? '确认跑者落位并进入下一打者' : '提前结束本次攻防并确认跑者落位'}
                title={playStatus.detail}
                disabled={!playStatus.canOpenNextBatter || nextBatterBusy || blocked || pendingEdit !== null || pickMode !== null || storageBusy || replayBusy}
                onClick={() => {
                  setNextError(null);
                  setNextAssignments({});
                  if (session && (session.status === 'running' || !session.state.paused)) {
                    const paused = pauseSession(sessionRef.current ?? session);
                    sessionRef.current = paused;
                    setSession(paused);
                    setPlaying(false);
                  }
                  setNextBatterOpen(true);
                }}
              >
                {playStatus.natural ? '确认落位' : '提前结束'}
              </button>
            )
          ) : undefined}
          onStart={start}
          onPlay={() => { setPlaying(true); if (session?.state.paused) setSession(resumeSession(session)); setNotice('继续播放；出现接球/传球等关键事件会自动暂停。'); }}
          onPause={pause}
          onPrevious={goPreviousPause}
          onReplay={replayCurrent}
          replayAvailable={Boolean(session?.setup)}
          onSpeed={setSpeed}
        />
      </footer>

      {pendingAction ? (
        <div className="tt-modal-backdrop" role="presentation">
          <div className="tt-modal" role="dialog" aria-modal="true" aria-label={pendingAction.label} ref={modalRef} tabIndex={-1}>
            <h3>有未保存的更改</h3>
            <p>{pendingAction.label}。请选择：</p>
            {modalError ? <p className="tt-error" role="alert">{modalError}</p> : null}
            <div className="tt-row">
              <button type="button" className="tt-primary" onClick={async () => { if (await saveCurrent()) { await pendingAction.run(); closeModal(false); } }}>保存后继续</button>
              <button type="button" onClick={() => { pendingAction.run(); closeModal(false); }}>放弃并继续</button>
              <button type="button" onClick={() => closeModal()}>取消</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

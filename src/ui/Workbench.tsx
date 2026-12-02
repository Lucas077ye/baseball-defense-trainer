// 工作台外壳：固定顶栏/底栏、右侧 Inspector Tab。
import type { ReactNode } from 'react';

export type InspectorTab = 'setup' | 'tactics' | 'params' | 'review';

const TABS: { readonly id: InspectorTab; readonly label: string }[] = [
  { id: 'setup', label: '准备' },
  { id: 'tactics', label: '临场' },
  { id: 'params', label: '参数' },
  { id: 'review', label: '复盘' },
];

export function TabBar({ tab, onChange }: { readonly tab: InspectorTab; readonly onChange: (tab: InspectorTab) => void }) {
  return (
    <nav className="tt-tabs" role="tablist" aria-label="工作台面板">
      {TABS.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={tab === item.id}
          className={tab === item.id ? 'tt-tab tt-tab-active' : 'tt-tab'}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </nav>
  );
}

export function FooterControls(props: {
  readonly playing: boolean;
  readonly hasSession: boolean;
  readonly setupMode: boolean;
  readonly replayBusy: boolean;
  readonly ended: boolean;
  readonly running: boolean;
  readonly paused: boolean;
  readonly blocked: boolean;
  readonly pendingCatch: boolean;
  readonly speed: number;
  readonly onStart: () => void;
  readonly onPlay: () => void;
  readonly onPause: () => void;
  readonly onNext: () => void;
  readonly onPrevious: () => void;
  readonly onReplay: () => void;
  readonly replayAvailable: boolean;
  readonly onSpeed: (speed: number) => void;
}) {
  const {
    playing,
    hasSession,
    setupMode,
    replayBusy,
    ended,
    running,
    paused,
    blocked,
    pendingCatch,
    speed,
    onStart,
    onPlay,
    onPause,
    onNext,
    onPrevious,
    onReplay,
    replayAvailable,
    onSpeed,
  } = props;
  return (
    <div className="tt-footer-inner">
      {!hasSession || setupMode ? (
        <button type="button" className="tt-primary tt-control-main" onClick={onStart} aria-label="开始比赛">开始</button>
      ) : (
        <>
          <button
            type="button"
            className="tt-primary tt-control-main"
            onClick={onPlay}
            disabled={playing || ended || blocked || pendingCatch}
            aria-label="播放或继续"
          >
            继续
          </button>
          <button type="button" onClick={onPause} disabled={!running || paused || ended} aria-label="暂停">暂停</button>
          <button type="button" onClick={onNext} disabled={ended || pendingCatch || blocked} aria-label="下一事件"><span className="tt-next-long">下一事件</span><span className="tt-next-short">下一步</span></button>
          <button type="button" onClick={onPrevious} aria-label="上一暂停点">回退</button>
        </>
      )}
      <button
        type="button"
        onClick={onReplay}
        disabled={!replayAvailable || replayBusy}
        aria-label="重演本局"
        className="tt-replay"
      >
        <span className="tt-replay-long">重演本局</span><span className="tt-replay-short">重演</span>
      </button>
      {hasSession ? (
        <label className="tt-speed">
          倍率
          <select value={speed} onChange={(event) => onSpeed(Number(event.target.value))} aria-label="播放倍率">
            {[0.5, 1, 2, 4].map((value) => <option key={value} value={value}>{value}×</option>)}
          </select>
        </label>
      ) : null}
    </div>
  );
}

export function WorkbenchShell(props: {
  readonly header: ReactNode;
  readonly field: ReactNode;
  readonly inspector: ReactNode;
  readonly footer: ReactNode;
}) {
  return (
    <div className="tt-workbench">
      {props.header}
      <main className="tt-workbench-main">
        <section className="tt-workbench-field" aria-label="球场">{props.field}</section>
        <aside className="tt-workbench-inspector">{props.inspector}</aside>
      </main>
      {props.footer}
    </div>
  );
}

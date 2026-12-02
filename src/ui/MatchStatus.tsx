import { useEffect, useRef, useState } from 'react';
import { formatClock } from './fieldTransform';

function useChangeHighlight(value: string | number) {
  const previous = useRef(value);
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    setActive(true);
    const timeout = window.setTimeout(() => setActive(false), 850);
    return () => window.clearTimeout(timeout);
  }, [value]);
  return active ? ' tt-status-changed' : '';
}

interface Props {
  mode: 'hit' | 'steal' | 'pickoff'; outs: number; strikes: number; time: number;
  phase: '准备中' | '进行中' | '已暂停' | '已结束';
  owner: string | null; ballLabel: string; dirty: boolean; busy: boolean;
  onLocateOwner: () => void;
}

export default function MatchStatus({ mode, outs, strikes, time, phase, owner, ballLabel, dirty, busy, onLocateOwner }: Props) {
  const outHighlight = useChangeHighlight(outs);
  const phaseHighlight = useChangeHighlight(phase);
  const ownerHighlight = useChangeHighlight(ballLabel);
  return (
    <div className="tt-status tt-match-status" aria-label="比赛状态">
      <span className="tt-mode-badge">{mode === 'hit' ? '击球' : mode === 'steal' ? '盗垒' : '牵制'}</span>
      <div className={`tt-match-outs${outHighlight}`} aria-live="polite" aria-label={`${outs}出局，${strikes}好球`}>
        <span><strong>{outs}</strong> 出局</span>
        <span className="tt-out-dots" aria-hidden="true">{[0, 1, 2].map(i => <i key={i} data-active={i < outs} />)}</span>
        <span className="tt-strikes">{strikes} 好球</span>
      </div>
      <div className={`tt-match-clock${phaseHighlight}`}>
        <span className="tt-clock-value" aria-label={`时钟 ${formatClock(time)}`}>{formatClock(time)}</span>
        <span className="tt-phase-badge" data-phase={phase} aria-live="polite">{phase}</span>
      </div>
      <button type="button" className={`tt-match-owner${ownerHighlight}`} disabled={!owner || busy}
        aria-label={owner ? `球权：${owner}，定位持球者` : `球权：${ballLabel}`}
        title={owner ? '点击高亮并定位持球者' : '当前没有持球者'} onClick={onLocateOwner}>
        <span>球权：<strong>{ballLabel}</strong></span>{owner ? <span aria-hidden="true">⌖</span> : null}
      </button>
      <span className="tt-save-state" data-dirty={dirty}>{dirty ? '● 未保存' : '✓ 已保存'}</span>
    </div>
  );
}

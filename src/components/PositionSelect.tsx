import type { PositionId } from '../types';
import { POSITIONS } from '../constants';

interface Props {
  onSelect: (pos: PositionId) => void;
  onBack: () => void;
}

export default function PositionSelect({ onSelect, onBack }: Props) {
  return (
    <div className="screen">
      <header className="screen-header">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>← 返回</button>
        <h1>选择你的守备位置</h1>
      </header>
      <p className="hint">从零出局、无人上垒开始，连续防守一个半局，三出局后结算。</p>
      <div className="position-grid">
        {POSITIONS.map((p) => (
          <button key={p.id} className="position-card" onClick={() => onSelect(p.id)}>
            <span className="pos-name">{p.name}</span>
            <span className="pos-desc">{p.desc}</span>
            <span className="pos-meta">开始半局</span>
          </button>
        ))}
      </div>
    </div>
  );
}

import type { Settlement } from '../game/types';

interface Props {
  settlement: Settlement;
  onRestart: () => void;
  onExit: () => void;
  onViewWrong?: () => void;
}

export default function SettlementScreen({ settlement, onRestart, onExit, onViewWrong }: Props) {
  return (
    <div className="screen">
      <header className="screen-header">
        <h1>半局结算</h1>
      </header>

      <div className="score-card">
        <div className="score-main">
          <span className="score-num">{settlement.runs}</span>
          <span className="score-total">失分</span>
        </div>
        <div className="stats-grid">
          <div className="stat"><b>{settlement.battersFaced}</b><span>面对打者</span></div>
          <div className="stat"><b>{settlement.pitchCount}</b><span>投球数</span></div>
          <div className="stat"><b>{settlement.decisions}</b><span>决策次数</span></div>
          <div className="stat"><b>{settlement.fieldFailures}</b><span>执行失败</span></div>
        </div>
        <div className="stats-grid">
          <div className="stat ok"><b>{settlement.recommended}</b><span>推荐</span></div>
          <div className="stat"><b>{settlement.reasonable}</b><span>合理</span></div>
          <div className="stat warn"><b>{settlement.risky}</b><span>高风险</span></div>
          <div className="stat bad"><b>{settlement.wrong + settlement.timeout}</b><span>错误/超时</span></div>
        </div>
      </div>

      <section className="card review-list">
        <h2>关键事件时间线</h2>
        {settlement.timeline.length === 0 && <p className="hint">本半局暂无关键事件。</p>}
        {settlement.timeline.map((t, i) => (
          <div key={i} className="review-item">
            <span className="review-icon">{i + 1}</span>
            <p className="review-q">{t}</p>
          </div>
        ))}
      </section>

      <div className="results-actions">
        <button className="btn btn-primary btn-big" onClick={onRestart}>重新开始</button>
        <button className="btn btn-ghost btn-big" onClick={onExit}>返回选位</button>
        {onViewWrong && <button className="btn btn-ghost btn-big" onClick={onViewWrong}>查看本局错题</button>}
      </div>
    </div>
  );
}

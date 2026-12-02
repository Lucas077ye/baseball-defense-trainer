import { useCallback, useEffect, useState } from 'react';
import type { PositionId } from './types';
import HalfInningScreen from './components/HalfInningScreen';
import InstructionsScreen from './components/InstructionsScreen';
import PositionSelect from './components/PositionSelect';
import QuestionScreen from './components/QuestionScreen';
import WrongAnswersScreen from './components/WrongAnswersScreen';
import { QUESTIONS } from './game/questions';
import { loadWrongAnswers, migrateLegacy } from './game/storage';

type Screen = 'home' | 'positionSelect' | 'instructions' | 'halfInning' | 'wrongAnswers' | 'questionPosition' | 'question';

export default function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [position, setPosition] = useState<PositionId>('P');
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 0xffffffff));
  const [halfInningId, setHalfInningId] = useState(() => `HI-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(36)}`);
  const [roundNonce, setRoundNonce] = useState(0);
  const [qPosition, setQPosition] = useState<PositionId | null>(null);
  const [qIndex, setQIndex] = useState(0);
  const [qNonce, setQNonce] = useState(0);
  const [wrongCount, setWrongCount] = useState(() => { migrateLegacy(); return loadWrongAnswers().length; });
  const [migrationNotice, setMigrationNotice] = useState<string | null>(null);
  useEffect(() => {
    const r = migrateLegacy();
    if (r.status === 'failed') setMigrationNotice(`旧错题迁移未完成：${r.reason ?? '未知原因'}（可重试）`);
    setWrongCount(loadWrongAnswers().length);
  }, [screen]);

  const newHalfInning = useCallback(() => {
    setSeed(Math.floor(Math.random() * 0xffffffff));
    setHalfInningId(`HI-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(36)}`);
    setRoundNonce((n) => n + 1);
  }, []);

  const startHalfInning = useCallback((pos: PositionId) => {
    setPosition(pos);
    newHalfInning();
    setScreen('halfInning');
  }, [newHalfInning]);

  const startQuestions = (pos: PositionId) => {
    setQPosition(pos);
    setQIndex(0);
    setQNonce((n) => n + 1);
    setScreen('question');
  };

  const pool = QUESTIONS.filter((q) => q.enabled && (!qPosition || q.position === qPosition));

  return (
    <div className="app">
      {screen === 'home' && (
        <div className="screen home-screen">
          <header className="hero">
            <div className="hero-ball" aria-hidden="true">⚾</div>
            <h1>棒球防守战术单题</h1>
            <p className="hero-sub">选位置 · 独立场景 · 阅读局面 · 五秒判断 · 逐题反馈</p>
          </header>
          {migrationNotice && (
            <div className="card explain-card" style={{ borderColor: '#f59e0b' }}>{migrationNotice}</div>
          )}
          <div className="menu">
            <button className="btn btn-primary btn-big" onClick={() => setScreen('questionPosition')}>
              <span className="btn-title">开始战术单题</span>
              <span className="btn-desc">选择守备位置，逐题练习</span>
            </button>
            <button className="btn btn-ghost btn-big" onClick={() => setScreen('wrongAnswers')}>
              <span className="btn-title">错题集{wrongCount > 0 ? `（${wrongCount}）` : ''}</span>
              <span className="btn-desc">查看非最佳决策，可重新练习</span>
            </button>
            <button className="btn btn-ghost btn-big" onClick={() => setScreen('instructions')}>
              <span className="btn-title">训练说明</span>
              <span className="btn-desc">规则、概率与时间参数</span>
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setScreen('positionSelect')} style={{ marginTop: 8 }}>
              历史：半局模式（开发保留）
            </button>
          </div>
        </div>
      )}

      {screen === 'questionPosition' && (
        <PositionSelect onSelect={startQuestions} onBack={() => setScreen('home')} />
      )}
      {screen === 'question' && pool.length === 0 && (
        <div className="screen">
          <h1>该位置暂无题目</h1>
          <p className="muted">当前题库还没有该守备位置的题，返回选择其他位置。</p>
          <button className="btn btn-ghost" onClick={() => setScreen('questionPosition')}>返回选位</button>
        </div>
      )}
      {screen === 'question' && pool.length > 0 && pool[qIndex % pool.length] && (
        <QuestionScreen
          key={`${pool[qIndex % pool.length].id}-v${pool[qIndex % pool.length].version}-${qNonce}`}
          q={pool[qIndex % pool.length]}
          onNext={() => { setQIndex((i) => (i + 1) % pool.length); setQNonce((n) => n + 1); }}
          onExit={() => setScreen('questionPosition')}
        />
      )}
      {screen === 'positionSelect' && (
        <PositionSelect onSelect={startHalfInning} onBack={() => setScreen('home')} />
      )}
      {screen === 'instructions' && <InstructionsScreen onBack={() => setScreen('home')} />}
      {screen === 'wrongAnswers' && <WrongAnswersScreen onBack={() => setScreen('home')} />}
      {screen === 'halfInning' && (
        <HalfInningScreen
          key={roundNonce}
          halfInningId={halfInningId}
          position={position}
          seed={seed}
          onExit={() => setScreen('positionSelect')}
          onRestart={newHalfInning}
        />
      )}
    </div>
  );
}

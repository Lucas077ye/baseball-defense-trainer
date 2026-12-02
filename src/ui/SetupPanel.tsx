import {applyDefensePreset,DEFENSE_PRESETS,DEFENSE_LABELS,defenseAdvice,type DefensePreset} from '../state/defensePresets';
// 准备面板：模式/局面、击球参数、跑者与守备列表、训练预设、开始。
import { useMemo, useState } from 'react';
import { baseCoordinates, type Vec2 } from '../domain/geometry';
import { makeSetup, type RunnerSetup, type SetupState } from '../state/setup';
import ParameterPanel from './ParameterPanel';
import HitSliders from './HitSliders';

const BASES = ['home', 'first', 'second', 'third'] as const;
type BaseName = (typeof BASES)[number];
const BASE_LABEL: Record<BaseName, string> = { home: '本垒', first: '一垒', second: '二垒', third: '三垒' };
const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const;

function nextBase(base: BaseName): BaseName {
  const index = BASES.indexOf(base);
  return BASES[(index + 1) % 4];
}

function legalTarget(origin: Exclude<BaseName, 'home'>, route: RunnerSetup['route']): BaseName | null {
  if (route === 'direct') return nextBase(origin);
  // 三垒连续两垒会越过本垒再回一垒，不符合训练语义：禁用。
  if (origin === 'third') return null;
  return nextBase(nextBase(origin));
}

interface SetupPanelProps {
  readonly setup: SetupState;
  readonly onChange: (next: SetupState) => void;
  readonly onSelectFielder: (id: string) => void;
  readonly selectedFielder: string | null;
  readonly error: string | null;
  readonly onPreview: () => void;
  readonly previewing: boolean;
  readonly showParameters?: boolean;
  readonly lockMode?: boolean;
}

export default function SetupPanel({
  setup,
  onChange,
  onSelectFielder,
  selectedFielder,
  error,
  onPreview,
  previewing,
  showParameters = true,
  lockMode = false,
}: SetupPanelProps) {
  const [preset,setPreset]=useState<DefensePreset>('normal');
  const bases = useMemo(() => baseCoordinates(setup.config.field), [setup.config.field]);

  const setRunner = (index: number, patch: Partial<RunnerSetup>) => {
    const runners = setup.runners.map((runner, current) => {
      if (current !== index) return runner;
      const next = { ...runner, ...patch };
      const target = legalTarget(next.originBase, next.route);
      if (target !== null) next.targetBase = target;
      return next;
    });
    onChange({ ...setup, runners });
  };

  const addRunner = () => {
    const used = new Set(setup.runners.map((runner) => runner.originBase));
    const origin = (['first', 'second', 'third'] as const).find((base) => !used.has(base));
    if (!origin) return;
    onChange({
      ...setup,
      runners: [...setup.runners, { originBase: origin, leadOff: 0, route: 'direct', targetBase: legalTarget(origin, 'direct') ?? 'second',flyPlan:setup.automaticOuts?'observe':'advance' }],
    });
  };

  const removeRunner = (index: number) => {
    const removedId = `runner${index + 1}`;
    const runners = setup.runners.filter((_, current) => current !== index);
    const stealing = setup.stealingRunnerIds
      .filter((id) => id !== removedId)
      .map((id) => {
        const number = Number(id.replace('runner', ''));
        return number > index + 1 ? `runner${number - 1}` : id;
      });
    onChange({ ...setup, runners, stealingRunnerIds: stealing });
  };

  const toggleSteal = (index: number, checked: boolean) => {
    const id = `runner${index + 1}`;
    onChange({
      ...setup,
      stealingRunnerIds: checked
        ? [...setup.stealingRunnerIds, id]
        : setup.stealingRunnerIds.filter((current) => current !== id),
    });
  };

  return (
    <section className="tt-card">
      <h3>准备</h3>
      <div className="tt-row tt-setup-top">
        <label>模式
          <select
            value={setup.mode}
            disabled={lockMode}
            onChange={(event) => {const mode=event.target.value as SetupState['mode'];onChange({...setup,mode,...(mode==='pickoff'?{automaticOuts:true,pickoffDiveSpeed:setup.pickoffDiveSpeed??8,runners:setup.runners.length===1&&setup.runners[0].originBase!=='third'?setup.runners:[{originBase:'first' as const,leadOff:4,route:'direct' as const,targetBase:'second' as const}]}:{})});}}
            aria-label="模式"
          >
            <option value="hit">击球</option>
            <option value="steal">盗垒</option>
            <option value="pickoff">牵制</option>
          </select>
        </label>
        <label>出局
          <input type="number" min={0} max={2} value={setup.outs} aria-label="出局数" onChange={(event) => onChange({ ...setup, outs: Math.max(0, Math.min(2, Math.round(Number(event.target.value) || 0))) })} />
        </label>
        <label>好球
          <input type="number" min={0} max={2} value={setup.strikes} aria-label="好球数" onChange={(event) => onChange({ ...setup, strikes: Math.max(0, Math.min(2, Math.round(Number(event.target.value) || 0))) })} />
        </label>
      </div>

      {setup.mode!=='pickoff'?<details className="tt-rule-card"><summary>阵前站位与触击防守 · {DEFENSE_LABELS[setup.defensePreset??'normal']}</summary>
        <label>守备预设<select aria-label="守备预设" value={preset} onChange={e=>setPreset(e.target.value as DefensePreset)}>{DEFENSE_PRESETS.map(p=><option key={p} value={p}>{DEFENSE_LABELS[p]}</option>)}</select></label>
        <button type="button" onClick={()=>onChange(applyDefensePreset(setup,preset))}>应用预设并替换九人站位</button>
        {['fakeHit','fakeTake'].includes(setup.defensePreset??'')?<label>识别收棒延迟（秒）<input aria-label="识别收棒延迟" type="range" min={0} max={2} step={.25} value={setup.fakeReadDelay??0} onChange={e=>onChange({...setup,fakeReadDelay:Number(e.target.value)})}/><strong>{setup.fakeReadDelay??0} s</strong><span className="tt-hint">训练预设：0为立即识别；计时只随模拟推进，暂停不消耗延迟。</span></label>:null}
        <p className="tt-hint">{defenseAdvice(setup)}</p><p className="tt-hint">假触击不击球会切换盗垒模式，默认勾选一/二垒跑者起跑；无人时添加一垒跑者（离垒3m）。其他预设切回击球。训练预设，非实测最优站位；修改出局/跑者后可重新应用，开始前仍可拖动微调。双杀、趋前和防长打调整站位，不自动传球。</p>
        <button type="button" onClick={()=>onChange({...setup,hit:{...setup.hit,speed:10,launchAngle:0,horizontalAngle:0}})}>载入触击出球示例</button><p className="tt-hint">示例仅修改出球速度36km/h、仰角0°、方向0°，防触击预设需单独应用。</p>
      </details>:null}
      {setup.mode==='hit'?<><label className="tt-rule-toggle"><input type="checkbox" aria-label="跑垒起减速" checked={Boolean(setup.runningDynamics)} onChange={e=>onChange({...setup,runningDynamics:e.target.checked})}/>跑垒起步与到垒减速</label><p className="tt-hint">训练预设：打者挥棒后缓起步；垒上跑者起步更快。直冲一垒不提前减速，冲二垒在到垒前减速。</p></>:null}
      <label className="tt-rule-toggle"><input type="checkbox" aria-label="自动跑垒" checked={Boolean(setup.autoRunning)} onChange={e=>onChange({...setup,autoRunning:e.target.checked,...(e.target.checked?{automaticOuts:true}:{})})}/>无人操作时自动判断跑垒</label><p className="tt-hint">自动跑垒开启规则辅助判定；手动操作某名跑者后保持手动，可恢复自动。牵制沿用预定反应；训练时间估计不保证安全。</p>
      <label className="tt-rule-toggle"><input type="checkbox" aria-label="自动出局判定" checked={setup.mode==='pickoff'||Boolean(setup.automaticOuts)} disabled={setup.mode==='pickoff'} onChange={event=>onChange({...setup,automaticOuts:event.target.checked,...(!event.target.checked?{autoRunning:false}:{})})}/>自动接杀、封杀与触杀判定</label>
      <p className="tt-hint">触杀接触范围 0.35m 为训练简化；牵制按合法动作模拟，不判断投手违例。可回退纠正。</p>
      {setup.mode==='pickoff'?<div className="tt-rule-card"><h4>牵制与夹杀</h4><label>投手投球手<select aria-label="投手投球手" value={setup.pitcherHand??'right'} onChange={e=>onChange({...setup,pitcherHand:e.target.value as 'left'|'right'})}><option value="right">右手投手</option><option value="left">左手投手</option></select></label><p className="tt-hint">左投牵制一垒的转身时间减半；二垒不加同样优势。训练预设，仍需实际传球和触杀，不自动保证出局。</p><p>一名跑者位于一垒或二垒。开始后投手传向原垒，传球完成暂停；继续后持球队员追击，其他队员接替保护。</p><label>跑者反应<select aria-label="牵制跑者反应" value={setup.pickoffReaction??'return'} onChange={e=>onChange({...setup,pickoffReaction:e.target.value as SetupState['pickoffReaction']})}><option value="return">扑回原垒</option><option value="advance">冲向下一垒</option><option value="hold">停在离垒位置</option></select></label><label>扑垒速度（米/秒）<input aria-label="扑垒速度" type="range" min={2} max={12} step={.5} value={setup.pickoffDiveSpeed??setup.config.movement.runnerSpeed} onChange={e=>onChange({...setup,pickoffDiveSpeed:Number(e.target.value)})}/><strong>{setup.pickoffDiveSpeed??setup.config.movement.runnerSpeed} m/s</strong></label><p className="tt-hint">短距离扑回的等效速度（训练预设），仅用于牵制返垒；重新进垒恢复正常跑速。反应延迟仍计时，不保证安全。</p><label>反应延迟（秒）<input aria-label="牵制反应延迟" type="number" min={0} max={2} step={.1} value={setup.reactionDelay??.2} onChange={e=>onChange({...setup,reactionDelay:Math.min(2,Math.max(0,Number(e.target.value)||0))})}/></label></div>:null}
      {setup.mode === 'hit' ? (
        <>
          <label>打者跑垒计划
            <select
              value={setup.batterRoute ?? 'direct'}
              onChange={(event) => onChange({ ...setup, batterRoute: event.target.value as 'direct' | 'twoBag' })}
              aria-label="打者跑垒计划"
            >
              <option value="direct">一垒停</option>
              <option value="twoBag">连续二垒</option>
            </select>
          </label>
          {lockMode ? <p className="tt-hint">重演保持原模式；切换模式请新建情景。</p> : null}
          <h4>击球</h4>
          <HitSliders hit={setup.hit} onChange={(hit) => onChange({ ...setup, hit })} />
          <div className="tt-row">
            <button type="button" onClick={onPreview} aria-pressed={previewing}>{previewing ? '关闭预览' : '显示击球预览'}</button>

          </div>
        </>
      ) : (
        <p className="tt-hint">{setup.mode==='steal'?'盗垒模式：不生成打者与击球预览，由投手持球开始投球。':'牵制模式：每次传球后暂停，可改返垒或进垒计划。'}</p>
      )}


      <h4>守备（点选后在球场点击或拖动）</h4>
      <p className="tt-hint">默认外野为训练站位；外野球由 2B/SS 提前守二垒/接应，暂停后可手动改目标。</p>
      <p className="tt-hint">准备完成后用底栏“开始”进入比赛。</p>
      <div className="tt-fielder-list" role="listbox" aria-label="选择守备">
        {POSITIONS.map((position) => (
          <button
            key={position}
            type="button"
            role="option"
            aria-selected={selectedFielder === position}
            className={selectedFielder === position ? 'tt-chip tt-chip-active' : 'tt-chip'}
            onClick={() => onSelectFielder(position)}
          >
            {position}
          </button>
        ))}
      </div>
      <p className="tt-hint">
        {selectedFielder ? `已选 ${selectedFielder}：点击或拖动球场改变准备位置。` : '先选择一名守备。'}
        {setup.fielders.length !== 9 ? ' 守备应为 9 人。' : ''}
      </p>

      <h4>跑者</h4>
      {setup.runners.length === 0 ? <p className="tt-hint">暂无垒上跑者。</p> : null}
      {setup.runners.map((runner, index) => {
        const target = legalTarget(runner.originBase, runner.route);
        const start = bases[runner.originBase] as Vec2;
        const end = target ? bases[target] : null;
        return (
          <div className="tt-runner-row" key={index}>
            {setup.mode==='hit' && setup.automaticOuts ? <label>高飞球策略<select aria-label={`跑者 ${index+1} 高飞策略`} value={runner.flyPlan??'advance'} onChange={e=>setRunner(index,{flyPlan:e.target.value as RunnerSetup['flyPlan'],...(e.target.value==='tag'?{leadOff:0}:{})})}><option value="advance">积极推进</option><option value="observe">半程观察，接杀后返回</option><option value="tag">守垒准备接杀后进垒</option></select></label>:null}
            <div className="tt-row">
              <label>起跑垒
                <select
                  value={runner.originBase}
                  onChange={(event) => setRunner(index, { originBase: event.target.value as RunnerSetup['originBase'] })}
                  aria-label={`跑者 ${index + 1} 起跑垒`}
                >
                  {(['first', 'second', 'third'] as const).map((base) => (
                    <option key={base} value={base} disabled={(setup.mode==='pickoff' && base==='third') || setup.runners.some((other, current) => current !== index && other.originBase === base)}>{BASE_LABEL[base]}</option>
                  ))}
                </select>
              </label>
              <label>离垒（m）
                <input type="number" min={0} step={0.5} value={runner.leadOff} aria-label={`跑者 ${index + 1} 离垒`} disabled={setup.mode==='hit'&&setup.automaticOuts&&runner.flyPlan==='tag'} onChange={(event) => setRunner(index, { leadOff: Math.max(0, Number(event.target.value) || 0) })} />
              </label>
              <label>路线
                <select
                  value={runner.route}
                  onChange={(event) => setRunner(index, { route: event.target.value as RunnerSetup['route'] })}
                  aria-label={`跑者 ${index + 1} 路线`}
                >
                  <option value="direct">直冲下一垒</option>
                  <option value="twoBag" disabled={runner.originBase === 'third'}>连续两垒</option>
                </select>
              </label>
              <label>目标
                <select value={runner.targetBase} onChange={(event) => setRunner(index, { targetBase: event.target.value as BaseName })} aria-label={`跑者 ${index + 1} 目标`}>
                  {(target ? [target] : []).map((base) => <option key={base} value={base}>{BASE_LABEL[base]}</option>)}
                  {!target ? <option value={runner.targetBase}>{BASE_LABEL[runner.targetBase]}（非法）</option> : null}
                </select>
              </label>
              <label className="tt-inline">
                <input
                  type="checkbox"
                  checked={setup.stealingRunnerIds.includes(`runner${index + 1}`)}
                  onChange={(event) => toggleSteal(index, event.target.checked)}
                  aria-label={`跑者 ${index + 1} 盗垒`}
                />
                盗垒
              </label>
              <button type="button" onClick={() => removeRunner(index)}>移除</button>
            </div>
            <p className="tt-hint">
              从 {BASE_LABEL[runner.originBase]} 到 {target ? BASE_LABEL[target] : '非法目标'}；
              直线约 {end ? Math.hypot(end.x - start.x, end.y - start.y).toFixed(1) : '—'} m。
              {runner.originBase === 'third' && runner.route === 'twoBag' ? ' 三垒连续两垒会穿过本垒，已禁用。' : ''}
            </p>
          </div>
        );
      })}
      <div className="tt-row">
        <button type="button" onClick={addRunner} disabled={setup.runners.length >= (setup.mode==='pickoff'?1:3)}>添加跑者</button>
        <button type="button" onClick={() => onChange({...setup,fielders:makeSetup({config:setup.config}).fielders})}>恢复默认站位</button>
      </div>

      {showParameters ? <ParameterPanel setup={setup} onChange={onChange} locked={false} /> : null}


      {error ? <p className="tt-error" role="alert">{error}</p> : null}
    </section>
  );
}

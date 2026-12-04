import {THROW_POSITIONS,positionThrowSpeed,trainingThrowConfig} from '../domain/config';
// 参数面板：击球常用参数 + 全部 SimConfig（滑条形式）、训练预设、就地错误提示。
// 说明统一用点按展开（details），移动端不依赖 hover；重置只重置参数，不删除存档。
import { useState } from 'react';
import { DEFAULT_SIM_CONFIG, rundownConfigOf, trainingGroundConfig, validateSimConfig, type SimConfig } from '../domain/config';
import { makeSetup, type SetupState } from '../state/setup';
import ParameterSlider from './ParameterSlider';
import HitSliders from './HitSliders';

interface ParameterPanelProps {
  readonly setup: SetupState;
  readonly onChange: (next: SetupState) => void;
  readonly locked?: boolean;
}

interface FieldSpec {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  /** 显示单位与 SI 的换算系数：km/h 为 3.6，其余为 1。 */
  readonly factor: number;
  readonly decimals: number;
  readonly get: (config: SimConfig) => number;
  readonly set: (config: SimConfig, si: number) => SimConfig;
}

const specs = (): readonly FieldSpec[] => [
  {key:'outfieldDecayStart',label:'外野传球减速起点',unit:'m',factor:1,decimals:0,get:c=>c.throw.outfieldDecayStart??35,set:(c,v)=>({...c,throw:{...c.throw,outfieldDecayStart:v,outfieldDecayRate:c.throw.outfieldDecayRate??.04}})},
  {key:'outfieldDecayRate',label:'外野传球减速强度',unit:'1/m',factor:1,decimals:3,get:c=>c.throw.outfieldDecayRate??.04,set:(c,v)=>({...c,throw:{...c.throw,outfieldDecayStart:c.throw.outfieldDecayStart??35,outfieldDecayRate:v}})},
  {key:'decayStart',label:'传球衰减起始距离',unit:'m',factor:1,decimals:0,get:c=>c.throw.decayStart??25,set:(c,v)=>({...c,throw:{...c.throw,decayStart:v}})},
  {key:'decayRate',label:'传球距离衰减',unit:'1/m',factor:1,decimals:3,get:c=>c.throw.decayRate??0,set:(c,v)=>({...c,throw:{...c.throw,decayRate:v}})},
  { key: 'baseDistance', label: '垒间距', unit: 'm', factor: 1, decimals: 1, get: (c) => c.field.baseDistance, set: (c, v) => ({ ...c, field: { ...c.field, baseDistance: v } }) },
  { key: 'infieldRadius', label: '内野半径', unit: 'm', factor: 1, decimals: 1, get: (c) => c.field.infieldRadius, set: (c, v) => ({ ...c, field: { ...c.field, infieldRadius: v } }) },
  { key: 'outfieldRadius', label: '外野半径', unit: 'm', factor: 1, decimals: 1, get: (c) => c.field.outfieldRadius, set: (c, v) => ({ ...c, field: { ...c.field, outfieldRadius: v } }) },
  { key: 'runnerSpeed', label: '跑者最高速度', unit: 'm/s', factor: 1, decimals: 1, get: (c) => c.movement.runnerSpeed, set: (c, v) => ({ ...c, movement: { ...c.movement, runnerSpeed: v } }) },
  { key: 'fielderSpeed', label: '守备速度', unit: 'm/s', factor: 1, decimals: 1, get: (c) => c.movement.fielderSpeed, set: (c, v) => ({ ...c, movement: { ...c.movement, fielderSpeed: v } }) },
  { key: 'curveBandwidth', label: '曲线幅度', unit: 'm', factor: 1, decimals: 1, get: (c) => c.movement.curveBandwidth, set: (c, v) => ({ ...c, movement: { ...c.movement, curveBandwidth: v } }) },
  { key: 'catchRadius', label: '接球半径', unit: 'm', factor: 1, decimals: 1, get: (c) => c.catch.radius, set: (c, v) => ({ ...c, catch: { ...c.catch, radius: v } }) },
  { key: 'catchHeight', label: '可接高度', unit: 'm', factor: 1, decimals: 1, get: (c) => c.catch.maxHeight, set: (c, v) => ({ ...c, catch: { ...c.catch, maxHeight: v } }) },
  { key: 'dragK', label: '空气阻力 k', unit: '1/m', factor: 1, decimals: 3, get: (c) => c.flight.dragK, set: (c, v) => ({ ...c, flight: { ...c.flight, dragK: v } }) },
  { key: 'retention', label: '触地速度保留', unit: '', factor: 1, decimals: 2, get: (c) => c.ground.speedRetention, set: (c, v) => ({ ...c, ground: { ...c.ground, speedRetention: v } }) },
  { key: 'infieldDecel', label: '内野减速', unit: 'm/s²', factor: 1, decimals: 1, get: (c) => c.ground.infieldDecel, set: (c, v) => ({ ...c, ground: { ...c.ground, infieldDecel: v } }) },
  { key: 'outfieldDecel', label: '外野减速', unit: 'm/s²', factor: 1, decimals: 1, get: (c) => c.ground.outfieldDecel, set: (c, v) => ({ ...c, ground: { ...c.ground, outfieldDecel: v } }) },
  { key: 'maxBounces', label: '最大连续弹跳', unit: '次', factor: 1, decimals: 0, get: (c) => c.ground.maxBounces ?? 0, set: (c, v) => ({ ...c, ground: { ...c.ground, maxBounces: Math.round(v) } }) },
  { key: 'infieldBounceRestitution', label: '内野反弹系数', unit: '', factor: 1, decimals: 2, get: (c) => c.ground.infieldBounceRestitution ?? 0.42, set: (c, v) => ({ ...c, ground: { ...c.ground, infieldBounceRestitution: v } }) },
  { key: 'outfieldBounceRestitution', label: '外野反弹系数', unit: '', factor: 1, decimals: 2, get: (c) => c.ground.outfieldBounceRestitution ?? 0.34, set: (c, v) => ({ ...c, ground: { ...c.ground, outfieldBounceRestitution: v } }) },
  { key: 'infieldBounceRetention', label: '内野触地水平保留', unit: '', factor: 1, decimals: 2, get: (c) => c.ground.infieldBounceRetention ?? 0.78, set: (c, v) => ({ ...c, ground: { ...c.ground, infieldBounceRetention: v } }) },
  { key: 'outfieldBounceRetention', label: '外野触地水平保留', unit: '', factor: 1, decimals: 2, get: (c) => c.ground.outfieldBounceRetention ?? 0.72, set: (c, v) => ({ ...c, ground: { ...c.ground, outfieldBounceRetention: v } }) },
  { key: 'minBounceVerticalSpeed', label: '转入滚动竖直速度', unit: 'm/s', factor: 1, decimals: 1, get: (c) => c.ground.minBounceVerticalSpeed ?? 1.6, set: (c, v) => ({ ...c, ground: { ...c.ground, minBounceVerticalSpeed: v } }) },
  ...THROW_POSITIONS.map(position=>({key:'positionSpeed'+position,label:position+' 传球速度',unit:'km/h',factor:3.6,decimals:0,get:(c:SimConfig)=>positionThrowSpeed(c.throw,position),set:(c:SimConfig,v:number)=>({...c,throw:{...c.throw,positionSpeeds:{...c.throw.positionSpeeds,[position]:v}}})})),
  { key: 'turnTime', label: '转身', unit: 's', factor: 1, decimals: 2, get: (c) => c.throw.turnTime, set: (c, v) => ({ ...c, throw: { ...c.throw, turnTime: v } }) },
  { key: 'releaseTime', label: '出手', unit: 's', factor: 1, decimals: 2, get: (c) => c.throw.releaseTime, set: (c, v) => ({ ...c, throw: { ...c.throw, releaseTime: v } }) },
  { key: 'receiveTime', label: '接稳换手', unit: 's', factor: 1, decimals: 2, get: (c) => c.throw.receiveTime, set: (c, v) => ({ ...c, throw: { ...c.throw, receiveTime: v } }) },
  { key: 'pitchDuration', label: '投球耗时', unit: 's', factor: 1, decimals: 2, get: (c) => c.steal.pitchDuration, set: (c, v) => ({ ...c, steal: { ...c.steal, pitchDuration: v } }) },
  { key: 'runDelay', label: '起跑延迟', unit: 's', factor: 1, decimals: 2, get: (c) => c.steal.runDelay, set: (c, v) => ({ ...c, steal: { ...c.steal, runDelay: v } }) },
  { key: 'recoveryPickupTime', label: '拾球 / 收稳时间', unit: 's', factor: 1, decimals: 1, get: (c) => c.recovery.pickupTime ?? 0.35, set: (c, v) => ({ ...c, recovery: { ...c.recovery, pickupTime: v } }) },
  { key: 'rundownTurnDelay', label: '夹杀转身额外等待', unit: 's', factor: 1, decimals: 2, get: c => rundownConfigOf(c).turnDelay, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), turnDelay: v}}) },
  { key: 'rundownTurnStaminaCost', label: '夹杀反向体力消耗', unit: '', factor: 1, decimals: 2, get: c => rundownConfigOf(c).turnStaminaCost, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), turnStaminaCost: v}}) },
  { key: 'rundownMoveStaminaCost', label: '夹杀每米体力消耗', unit: '/m', factor: 1, decimals: 3, get: c => rundownConfigOf(c).moveStaminaCost, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), moveStaminaCost: v}}) },
  { key: 'rundownMinSpeedFactor', label: '夹杀最低速度比例', unit: '', factor: 1, decimals: 2, get: c => rundownConfigOf(c).minSpeedFactor, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), minSpeedFactor: v}}) },
  { key: 'rundownMinTurnInterval', label: '自动跑者最短反向间隔', unit: 's', factor: 1, decimals: 2, get: c => rundownConfigOf(c).minTurnInterval, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), minTurnInterval: v}}) },
  { key: 'rundownAutoThrowMargin', label: '自动传球提前余量', unit: 's', factor: 1, decimals: 2, get: c => rundownConfigOf(c).autoThrowMargin, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), autoThrowMargin: v}}) },
  { key: 'rundownAutoMinThrowDistance', label: '自动短传最小距离', unit: 'm', factor: 1, decimals: 1, get: c => rundownConfigOf(c).autoMinThrowDistance, set: (c, v) => ({...c, rundown: {...rundownConfigOf(c), autoMinThrowDistance: v}}) },
];

function ranges(L: number): Record<string, { min: number; max: number }> {
  return {
    ...Object.fromEntries(THROW_POSITIONS.map(p=>['positionSpeed'+p,{min:10,max:180}])),
    outfieldDecayStart:{min:0,max:100},outfieldDecayRate:{min:0,max:.1},
    decayStart:{min:0,max:100},
    decayRate:{min:0,max:.1},
    baseDistance: { min: 20, max: 40 },
    infieldRadius: { min: 30, max: 60 },
    outfieldRadius: { min: 80, max: 130 },
    runnerSpeed: { min: 0.5, max: 12 },
    fielderSpeed: { min: 0.5, max: 12 },
    curveBandwidth: { min: 0.1 * L, max: 0.5 * L },
    catchRadius: { min: 0.2, max: 3 },
    catchHeight: { min: 0.5, max: 3 },
    dragK: { min: 0, max: 0.03 },
    retention: { min: 0.1, max: 1 },
    infieldDecel: { min: 0.5, max: 10 },
    outfieldDecel: { min: 0.5, max: 10 },
    maxBounces: { min: 0, max: 8 },
    infieldBounceRestitution: { min: 0, max: 0.95 },
    outfieldBounceRestitution: { min: 0, max: 0.95 },
    infieldBounceRetention: { min: 0, max: 1 },
    outfieldBounceRetention: { min: 0, max: 1 },
    minBounceVerticalSpeed: { min: 0, max: 5 },
    pitcherSpeed: { min: 10, max: 180 },
    otherSpeed: { min: 10, max: 180 },
    turnTime: { min: 0, max: 3 },
    releaseTime: { min: 0, max: 3 },
    receiveTime: { min: 0, max: 3 },
    pitchDuration: { min: 0.2, max: 3 },
    runDelay: { min: 0, max: 5 },
    recoveryPickupTime: { min: 0, max: 10 },
    rundownTurnDelay: { min: 0, max: 3 },
    rundownTurnStaminaCost: { min: 0, max: 0.8 },
    rundownMoveStaminaCost: { min: 0, max: 0.05 },
    rundownMinSpeedFactor: { min: 0.2, max: 1 },
    rundownMinTurnInterval: { min: 0.1, max: 3 },
    rundownAutoThrowMargin: { min: 0, max: 2 },
    rundownAutoMinThrowDistance: { min: 0, max: 20 },
  };
}

const MOVE_KEYS = ['baseDistance', 'infieldRadius', 'outfieldRadius', 'runnerSpeed', 'fielderSpeed', 'curveBandwidth', 'catchRadius', 'catchHeight'] as const;
const GROUND_KEYS = ['retention', 'infieldDecel', 'outfieldDecel', 'maxBounces', 'infieldBounceRestitution', 'outfieldBounceRestitution', 'infieldBounceRetention', 'outfieldBounceRetention', 'minBounceVerticalSpeed'] as const;
const THROW_KEYS = ['outfieldDecayStart', 'outfieldDecayRate', 'decayStart', 'decayRate', 'turnTime', 'releaseTime', 'receiveTime'] as const;
const PACE_KEYS = ['pitchDuration', 'runDelay', 'recoveryPickupTime'] as const;
const RUNDOWN_KEYS = ['rundownTurnDelay', 'rundownTurnStaminaCost', 'rundownMoveStaminaCost', 'rundownMinSpeedFactor', 'rundownMinTurnInterval', 'rundownAutoThrowMargin', 'rundownAutoMinThrowDistance'] as const;

export default function ParameterPanel({ setup, onChange, locked = false }: ParameterPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const list = specs();
  const bounds = ranges(setup.config.field.baseDistance);

  const applyPreset = (preset: 'standard' | 'slow') => {
    const base = JSON.parse(JSON.stringify(DEFAULT_SIM_CONFIG)) as SimConfig;
    const modern={...base,ground:trainingGroundConfig(base.ground),throw:trainingThrowConfig(base.throw)};
    const config =
      preset === 'standard'
        ? modern
        : {
            ...modern,
            movement: { ...base.movement, runnerSpeed: 4, fielderSpeed: 4, curveBandwidth: 0.25 * base.field.baseDistance },
            steal: { ...base.steal, runDelay: 0.3 },
          };
    try {
      validateSimConfig(config);
      setError(null);
      onChange({ ...setup, config, hit: { ...setup.hit, speed: config.flight.speed } });
    } catch (cause) {
      setError((cause as Error).message);
    }
  };

  /** 只重置准备参数；已保存局面/存档不受影响。 */
  const resetParameters = () => {
    const base = makeSetup({ config: { ...DEFAULT_SIM_CONFIG, ground: trainingGroundConfig(DEFAULT_SIM_CONFIG.ground), throw: trainingThrowConfig(DEFAULT_SIM_CONFIG.throw) } });
    setError(null);
    onChange({ ...setup, config: base.config, hit: base.hit });
  };

  const setRule = (patch: Partial<SetupState>) => {
    onChange({ ...setup, ...patch });
  };

  const update = (spec: FieldSpec, displayValue: number) => {
    const range = bounds[spec.key] ?? { min: -Infinity, max: Infinity };
    const clamped = Math.min(range.max, Math.max(range.min, displayValue));
    const siValue = spec.factor === 1 ? clamped : clamped / spec.factor;
    const config = spec.set(setup.config, siValue);
    const hit = spec.key === 'dragK' ? { ...setup.hit, dragK: siValue } : setup.hit;
    try {
      validateSimConfig(config);
      setError(
        Math.abs(clamped - displayValue) > 1e-9
          ? `${spec.label}范围 ${range.min.toFixed(1)}–${range.max.toFixed(1)} ${spec.unit}，已取边界`
          : null,
      );
    } catch (cause) {
      setError((cause as Error).message);
    }
    onChange({ ...setup, config, hit });
  };

  const specByKey = (key: string) => list.find((spec) => spec.key === key);
  const renderSpec = (key: string) => {
    const spec = specByKey(key);
    if (!spec) return null;
    const range = bounds[spec.key] ?? { min: 0, max: 0 };
    return (
      <ParameterSlider
        key={spec.key}
        label={spec.label}
        unit={spec.unit}
        value={spec.get(setup.config) * spec.factor}
        min={range.min}
        max={range.max}
        step={1 / 10 ** spec.decimals}
        decimals={spec.decimals}
        disabled={locked}
        onChange={(value) => update(spec, value)}
      />
    );
  };

  return (
    <section className="tt-card tt-params" aria-label="参数设置">
      <h3>参数设置</h3>
      <p className="tt-hint">
        {locked
          ? '已开始：基础参数冻结，需新建/重置情景后才能修改；已保存的存档不会被重置。'
          : '准备阶段可修改。开始后基础参数冻结；重置参数只影响当前准备局面，不删除任何存档。'}
      </p>
      <details className="tt-param-help">
        <summary>使用说明 · 单位 / 生效时机 / 预设 / 重置</summary>
        <ul>
          <li>单位：速度用 km/h，角度用 °，距离用 m，时间用 s；滑条与右侧输入框使用同一范围。</li>
          <li>生效时机：准备阶段修改立即用于预览与开始；开始后冻结，避免中途改物理参数破坏重演。</li>
          <li>训练预设：标准、新手慢速、低水平联赛传球、分位置传球。数值是训练预设，不是实测校准。</li>
          <li>重置：只把当前参数恢复默认，不清除跑者/站位，也不删除已保存局面与 JSON 存档。</li>
          <li>移动端：点按每个“说明”展开；不依赖鼠标悬停。</li>
        </ul>
      </details>
      <div className="tt-row">
        <button type="button" disabled={locked} onClick={() => applyPreset('standard')}>标准预设</button>
        <button type="button" disabled={locked} onClick={() => applyPreset('slow')}>新手慢速预设</button>
      </div>
      <div className="tt-row">
        <button type="button" disabled={locked} onClick={resetParameters}>重置参数为默认</button>
        <span className="tt-hint">只重置参数，不删除存档。</span>
      </div>
      <details className="tt-param-help">
        <summary>训练预设说明</summary>
        <ul>
          <li>标准：现代分位置传球速度与提前接应；适合第一次完整推演。</li>
          <li>新手慢速：降低跑速/守速并缩短曲线幅度，方便看清传球与补位。</li>
          <li>低水平联赛传球：25 m 后逐渐减速；设为 0 恢复匀速。</li>
          <li>分位置传球：P 100、C/1B/2B/3B/SS 75、LF/CF/RF 60 km/h。</li>
        </ul>
      </details>

      <h4>规则辅助</h4>
      <div className="tt-param-group">
        <label className="tt-rule-toggle"><input type="checkbox" aria-label="自动跑垒" disabled={locked} checked={Boolean(setup.autoRunning)} onChange={(event) => setRule({ autoRunning: event.target.checked, ...(event.target.checked ? { automaticOuts: true } : {}) })} />无人操作时自动判断跑垒</label>
        <details className="tt-param-help"><summary>自动跑垒何时生效</summary><p className="tt-hint">开始后，未被手动接管的跑者按局面评估继续/停垒；手动操作某名跑者后保持手动，可恢复自动。牵制沿用预定反应；时间估计不保证安全。关闭后所有跑者等待手动安排。</p></details>
        <label className="tt-rule-toggle"><input type="checkbox" aria-label="自动夹杀防守" disabled={locked} checked={setup.autoRundown === true} onChange={(event) => setRule({ autoRundown: event.target.checked })} />自动夹杀防守（与自动跑垒独立）</label>
        <details className="tt-param-help"><summary>自动夹杀何时传球 / 手动优先</summary><p className="tt-hint">夹杀开始后，未被手动接管的持球者默认追击；按跑者当前真实方向和到垒剩余时间，提前传给该端已准备或能赶到的队员。能先触杀时不白传。用户主动安排传球、持球追击、停止追击或改持球者目标后，本次夹杀转手动，自动不抢改；暂停时可点“恢复自动”。旧档缺省按人工传球。数值是训练预设，不保证出局。</p></details>
        <label className="tt-rule-toggle"><input type="checkbox" aria-label="自动出局判定" disabled={locked || setup.mode === 'pickoff'} checked={setup.mode === 'pickoff' || Boolean(setup.automaticOuts)} onChange={(event) => setRule({ automaticOuts: event.target.checked, ...(!event.target.checked ? { autoRunning: false } : {}) })} />自动接杀、封杀与触杀判定</label>
        <details className="tt-param-help"><summary>自动判定范围</summary><p className="tt-hint">只在规则辅助状态启用时判定接杀、封杀与触杀；触杀接触范围 0.35 m 为训练简化。牵制模式固定开启。不自动判断投手违例，可回退纠正。</p></details>
        {setup.mode === 'hit' ? <>
          <label className="tt-rule-toggle"><input type="checkbox" aria-label="跑垒起减速" disabled={locked} checked={Boolean(setup.runningDynamics)} onChange={(event) => setRule({ runningDynamics: event.target.checked })} />跑垒起步与到垒减速</label>
          <details className="tt-param-help"><summary>跑垒动力学影响</summary><p className="tt-hint">训练预设：打者挥棒后缓起步；垒上跑者起步更快。直冲一垒不提前减速，冲二垒在到垒前减速。关闭后按匀速直线跑垒。</p></details>
        </> : null}
      </div>

      <h4>击球与飞行</h4>
      <details className="tt-param-help">
        <summary>击球参数说明</summary>
        <ul>
          <li>出球速度：km/h；内部按 m/s 计算。允许负仰角，球会先触地再弹跳/滚动，不会从地下出发。</li>
          <li>水平方向：相对本垒中线，负值偏左外野；范围 ±45°。</li>
          <li>仰角：-30°–85°；击球点高：0.1–2 m，必须在地面以上。</li>
          <li>空气阻力 k：0 退化为标准抛体；越大射程越短。</li>
        </ul>
      </details>
      <HitSliders hit={setup.hit} disabled={locked} onChange={(hit) => onChange({ ...setup, hit })} />
      {renderSpec('dragK')}

      <h4>移动、场地与接球</h4>
      <details className="tt-param-help">
        <summary>移动与接球说明</summary>
        <ul>
          <li>垒间距、内野/外野半径改变场地几何；外野半径必须大于内野半径。</li>
          <li>跑者/守备速度为训练预设；曲线幅度只影响连续两垒路线。</li>
          <li>接球半径与可接高度决定途中接球机会；接住与否由你确认。确认接住后，是否自动判接杀出局取决于“自动判定”开关；开关关闭时只记录持球，不自动加出局。</li>
        </ul>
      </details>
      {MOVE_KEYS.map(renderSpec)}

      <h4>地面、弹跳与停止</h4>
      <details className="tt-param-help">
        <summary>地面参数说明</summary>
        <ul>
          <li>触地速度保留：首次触地时水平速度的保留比例（0–1）。</li>
          <li>内野/外野减速：m/s²；球在对应区域滚动时减速，越大停得越快。</li>
          <li>弹跳参数见下方“第五项”分组；内野与外野可使用不同训练预设。</li>
        </ul>
      </details>
      {GROUND_KEYS.map(renderSpec)}

      <h4>传球、接应与节奏</h4>
      <details className="tt-param-help">
        <summary>传球与接应说明</summary>
        <ul>
          <li>距离衰减：超过起始距离后按强度减速；0 恢复匀速。接应需要换手，不保证比直传快。</li>
          <li>转身/出手/接稳换手：秒；接球者会预留 0.15 s 到位余量。</li>
          <li>分位置传球速度可逐位置修改；手工改球速不会改跑速。</li>
        </ul>
      </details>
      <button type="button" disabled={locked} onClick={() => onChange({ ...setup, config: { ...setup.config, throw: { ...setup.config.throw, decayStart: 25, decayRate: .04 } } })}>低水平联赛传球预设</button>
      <details className="tt-param-help"><summary>传球节奏与各位置速度</summary><p className="tt-hint">训练默认：P 100；C、1B、2B、3B、SS 75；LF、CF、RF 60 km/h。展开后可逐位置修改，旧档保留原值。</p><button type="button" disabled={locked} onClick={() => onChange({ ...setup, config: { ...setup.config, throw: trainingThrowConfig(setup.config.throw) } })}>应用分位置传球预设</button><label className="tt-rule-toggle"><input type="checkbox" aria-label="提前传向接应点" disabled={locked} checked={Boolean(setup.config.throw.anticipateReceiver)} onChange={e => onChange({ ...setup, config: { ...setup.config, throw: { ...setup.config.throw, anticipateReceiver: e.target.checked } } })} />允许提前出手，接球者在球到前到位</label><label className="tt-rule-toggle"><input type="checkbox" aria-label="接力提前准备" disabled={locked} checked={Boolean(setup.config.throw.preparedRelay)} onChange={e => onChange({ ...setup, config: { ...setup.config, throw: { ...setup.config.throw, preparedRelay: e.target.checked } } })} />顺向接力提前准备，缩短转身</label><p className="tt-hint">接球者预留0.15秒到位余量；顺向60°内的原地接力转身时间减半。</p>{list.filter(spec => spec.key.startsWith('positionSpeed')).map(spec => <ParameterSlider key={spec.key} label={spec.label} unit={spec.unit} value={spec.get(setup.config) * spec.factor} min={10} max={180} step={1} decimals={0} disabled={locked} onChange={value => update(spec, value)} />)}</details>
      <p className="tt-hint">外野传球：{setup.config.throw.outfieldDecayStart === undefined ? '旧档未启用；调整外野参数或应用分位置预设启用。' : `超过${setup.config.throw.outfieldDecayStart}m后沿直线减速；强度为0则不减速。`}内野接力按内野参数重新计算。数值为训练预设。</p>
      {THROW_KEYS.map(renderSpec)}

      <h4>比赛节奏与漏接恢复</h4>
      <details className="tt-param-help"><summary>节奏参数说明</summary><ul><li>投球耗时：0.2–3 s；盗垒起跑延迟：0–5 s。</li><li>拾球 / 收稳时间：0–10 s，从处理者实际接触/拦截球的那一刻开始计；之前是真实追球时间，不再固定等待 3 秒。旧存档里的旧恢复记录仍按旧的最低等待语义回放。</li></ul></details>
      {PACE_KEYS.map(renderSpec)}

      <h4>夹杀折返（训练预设）</h4>
      <details className="tt-param-help">
        <summary>夹杀转身与体力说明（未校准）</summary>
        <ul>
          <li>只在一二垒/二三垒夹杀实际追击时生效；普通跑垒不扣这份体力。</li>
          <li>只有方向真正反转才收转身等待与较大体力；同方向继续、按钮重复、hold 后 resume 不重复扣。未完成的转身等待不会被 hold/resume 取消。</li>
          <li>普通移动按共享模拟时钟上的实际弧长小幅消耗，不按渲染帧。速度从本轮开始前的原始基准重算，有下限且不会永久缩水。</li>
          <li>自动跑者的最短反向间隔只用于避免阈值振荡；手动快速反转每次都要付出代价，不能借最短间隔免费反转。</li>
          <li>这里的默认值都是未校准训练预设，不代表唯一棒球战术或实测体能模型。</li>
        </ul>
      </details>
      <label className="tt-rule-toggle"><input type="checkbox" aria-label="启用夹杀折返体力" disabled={locked} checked={rundownConfigOf(setup.config).fatigueEnabled} onChange={e => onChange({...setup, config: {...setup.config, rundown: {...rundownConfigOf(setup.config), fatigueEnabled: e.target.checked}}})}/>启用夹杀转身延迟与体力（训练预设）</label>
      {RUNDOWN_KEYS.map(renderSpec)}

      {error ? <p className="tt-error" role="alert">{error}</p> : null}
    </section>
  );
}

import {THROW_POSITIONS,positionThrowSpeed,trainingThrowConfig} from '../domain/config';
// 参数面板：击球常用参数 + 全部 SimConfig（滑条形式）、训练预设、就地错误提示。
import { useState } from 'react';
import { DEFAULT_SIM_CONFIG, validateSimConfig, type SimConfig } from '../domain/config';
import type { SetupState } from '../state/setup';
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
  ...THROW_POSITIONS.map(position=>({key:'positionSpeed'+position,label:position+' 传球速度',unit:'km/h',factor:3.6,decimals:0,get:(c:SimConfig)=>positionThrowSpeed(c.throw,position),set:(c:SimConfig,v:number)=>({...c,throw:{...c.throw,positionSpeeds:{...c.throw.positionSpeeds,[position]:v}}})})),
  { key: 'turnTime', label: '转身', unit: 's', factor: 1, decimals: 2, get: (c) => c.throw.turnTime, set: (c, v) => ({ ...c, throw: { ...c.throw, turnTime: v } }) },
  { key: 'releaseTime', label: '出手', unit: 's', factor: 1, decimals: 2, get: (c) => c.throw.releaseTime, set: (c, v) => ({ ...c, throw: { ...c.throw, releaseTime: v } }) },
  { key: 'receiveTime', label: '接稳换手', unit: 's', factor: 1, decimals: 2, get: (c) => c.throw.receiveTime, set: (c, v) => ({ ...c, throw: { ...c.throw, receiveTime: v } }) },
  { key: 'pitchDuration', label: '投球耗时', unit: 's', factor: 1, decimals: 2, get: (c) => c.steal.pitchDuration, set: (c, v) => ({ ...c, steal: { ...c.steal, pitchDuration: v } }) },
  { key: 'runDelay', label: '起跑延迟', unit: 's', factor: 1, decimals: 2, get: (c) => c.steal.runDelay, set: (c, v) => ({ ...c, steal: { ...c.steal, runDelay: v } }) },
  { key: 'recoveryMinDelay', label: '漏接最短处理', unit: 's', factor: 1, decimals: 1, get: (c) => c.recovery.minDelay, set: (c, v) => ({ ...c, recovery: { ...c.recovery, minDelay: v } }) },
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
    pitcherSpeed: { min: 10, max: 180 },
    otherSpeed: { min: 10, max: 180 },
    turnTime: { min: 0, max: 3 },
    releaseTime: { min: 0, max: 3 },
    receiveTime: { min: 0, max: 3 },
    pitchDuration: { min: 0.2, max: 3 },
    runDelay: { min: 0, max: 5 },
    recoveryMinDelay: { min: 0, max: 10 },
  };
}

export default function ParameterPanel({ setup, onChange, locked = false }: ParameterPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const list = specs();
  const bounds = ranges(setup.config.field.baseDistance);

  const applyPreset = (preset: 'standard' | 'slow') => {
    const base = JSON.parse(JSON.stringify(DEFAULT_SIM_CONFIG)) as SimConfig;
    const modern={...base,throw:trainingThrowConfig(base.throw)};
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

  return (
    <section className="tt-card tt-params" aria-label="参数设置">
      <h3>参数设置</h3>
      {locked ? <p className="tt-hint">开始后基础参数已冻结；重置后可修改。</p> : null}
      <div className="tt-row">
        <button type="button" disabled={locked} onClick={() => applyPreset('standard')}>标准预设</button>
        <button type="button" disabled={locked} onClick={() => applyPreset('slow')}>新手慢速预设</button>
      </div>

      <button type="button" disabled={locked} onClick={() => onChange({...setup,config:{...setup.config,throw:{...setup.config.throw,decayStart:25,decayRate:.04}}})}>低水平联赛传球预设</button>
      <p className="tt-hint">距离衰减为训练预设：25m后逐渐减速，强度0.040；设为0恢复匀速。接应仍需换手，不保证比直传快。</p>
      <details><summary>传球节奏与各位置速度</summary><p className="tt-hint">训练默认：P 100；C、1B、2B、3B、SS 75；LF、CF、RF 60 km/h。展开后可逐位置修改，旧档保留原值。</p><button type="button" disabled={locked} onClick={()=>onChange({...setup,config:{...setup.config,throw:trainingThrowConfig(setup.config.throw)}})}>应用分位置传球预设</button><label className="tt-rule-toggle"><input type="checkbox" aria-label="提前传向接应点" disabled={locked} checked={Boolean(setup.config.throw.anticipateReceiver)} onChange={e=>onChange({...setup,config:{...setup.config,throw:{...setup.config.throw,anticipateReceiver:e.target.checked}}})}/>允许提前出手，接球者在球到前到位</label><label className="tt-rule-toggle"><input type="checkbox" aria-label="接力提前准备" disabled={locked} checked={Boolean(setup.config.throw.preparedRelay)} onChange={e=>onChange({...setup,config:{...setup.config,throw:{...setup.config.throw,preparedRelay:e.target.checked}}})}/>顺向接力提前准备，缩短转身</label><p className="tt-hint">接球者预留0.15秒到位余量；顺向60°内的原地接力转身时间减半。手工更改球速不会修改跑速。</p>{list.filter(spec=>spec.key.startsWith('positionSpeed')).map(spec=><ParameterSlider key={spec.key} label={spec.label} unit={spec.unit} value={spec.get(setup.config)*spec.factor} min={10} max={180} step={1} decimals={0} disabled={locked} onChange={value=>update(spec,value)}/>)}</details>
      <p className="tt-hint">外野传球：{setup.config.throw.outfieldDecayStart===undefined?'旧档未启用；调整外野参数或应用分位置预设启用。':`超过${setup.config.throw.outfieldDecayStart}m后沿直线减速；强度为0则不减速。`}内野接力按内野参数重新计算。数值为训练预设。</p>
      <h4>击球</h4>
      <HitSliders hit={setup.hit} disabled={locked} onChange={(hit) => onChange({ ...setup, hit })} />      <h4>移动与场地</h4>
      {list.filter(spec=>!spec.key.startsWith('positionSpeed')).map((spec) => {
        const range = bounds[spec.key] ?? { min: 0, max: 0 };
        const displayValue = spec.get(setup.config) * spec.factor;
        return (
          <ParameterSlider
            key={spec.key}
            label={spec.label}
            unit={spec.unit}
            value={displayValue}
            min={range.min}
            max={range.max}
            step={1 / 10 ** spec.decimals}
            decimals={spec.decimals}
            disabled={locked}
            onChange={(value) => update(spec, value)}
          />
        );
      })}
      {error ? <p className="tt-error" role="alert">{error}</p> : null}
    </section>
  );
}

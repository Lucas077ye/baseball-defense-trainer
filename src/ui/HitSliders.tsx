// 击球参数滑条组：SetupPanel 与 ParameterPanel 共用同一范围/步长，避免两套边界。
import type { HitSetup } from '../state/setup';
import ParameterSlider from './ParameterSlider';

export const HIT_RANGES = {
  speed: { min: 1, max: 180, step: 1, decimals: 0 },
  horizontalAngle: { min: -45, max: 45, step: 1, decimals: 0 },
  launchAngle: { min: -30, max: 85, step: 1, decimals: 0 },
  contactHeight: { min: 0.1, max: 2, step: 0.1, decimals: 1 },
} as const;

const DEG = Math.PI / 180;

export default function HitSliders({
  hit,
  disabled = false,
  onChange,
}: {
  readonly hit: HitSetup;
  readonly disabled?: boolean;
  readonly onChange: (hit: HitSetup) => void;
}) {
  const set = (patch: Partial<HitSetup>) => onChange({ ...hit, ...patch });
  return (
    <>
      <ParameterSlider
        label="出球速度"
        unit="km/h"
        value={hit.speed * 3.6}
        min={HIT_RANGES.speed.min}
        max={HIT_RANGES.speed.max}
        step={HIT_RANGES.speed.step}
        decimals={HIT_RANGES.speed.decimals}
        disabled={disabled}
        onChange={(value) => set({ speed: value / 3.6 })}
      />
      <ParameterSlider
        label="水平方向"
        unit="°"
        value={hit.horizontalAngle / DEG}
        min={HIT_RANGES.horizontalAngle.min}
        max={HIT_RANGES.horizontalAngle.max}
        step={HIT_RANGES.horizontalAngle.step}
        decimals={HIT_RANGES.horizontalAngle.decimals}
        disabled={disabled}
        onChange={(value) => set({ horizontalAngle: value * DEG })}
      />
      <ParameterSlider
        label="仰角"
        unit="°"
        value={hit.launchAngle / DEG}
        min={HIT_RANGES.launchAngle.min}
        max={HIT_RANGES.launchAngle.max}
        step={HIT_RANGES.launchAngle.step}
        decimals={HIT_RANGES.launchAngle.decimals}
        disabled={disabled}
        onChange={(value) => set({ launchAngle: value * DEG })}
      />
      <ParameterSlider
        label="击球点高"
        unit="m"
        value={hit.contactHeight}
        min={HIT_RANGES.contactHeight.min}
        max={HIT_RANGES.contactHeight.max}
        step={HIT_RANGES.contactHeight.step}
        decimals={HIT_RANGES.contactHeight.decimals}
        disabled={disabled}
        onChange={(value) => set({ contactHeight: value })}
      />
    </>
  );
}

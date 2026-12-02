// 连续参数滑条：名称左、数值+单位右、下方横向 range；输入在失焦/Enter 提交，Esc 取消。
import { useEffect, useRef, useState } from 'react';

export interface ParameterSliderProps {
  readonly label: string;
  readonly unit: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
  readonly disabled?: boolean;
  readonly onChange: (value: number) => void;
}

const format = (value: number, decimals: number) => {
  const fixed = value.toFixed(decimals);
  return fixed.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
};

export default function ParameterSlider({
  label,
  unit,
  value,
  min,
  max,
  step,
  decimals,
  disabled = false,
  onChange,
}: ParameterSliderProps) {
  const [draft, setDraft] = useState(format(value, decimals));
  const [message, setMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    setDraft(format(value, decimals));
    setMessage(null);
  }, [value, decimals]);

  const commit = () => {
    if (cancelRef.current) {
      cancelRef.current = false;
      setDraft(format(value, decimals));
      setMessage(null);
      return;
    }
    const parsed = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(parsed)) {
      setDraft(format(value, decimals));
      setMessage(null);
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setDraft(format(clamped, decimals));
    setMessage(clamped !== parsed ? `超出 ${format(min, decimals)}–${format(max, decimals)} ${unit}，已取 ${format(clamped, decimals)}` : null);
    if (clamped !== value) onChange(clamped);
  };

  const cancel = () => {
    cancelRef.current = true;
    setDraft(format(value, decimals));
    setMessage(null);
    inputRef.current?.blur();
  };

  return (
    <div className={`tt-slider${disabled ? ' tt-slider-disabled' : ''}`}>
      <div className="tt-slider-head">
        <span className="tt-slider-label">{label}</span>
        <span className="tt-slider-value">
          <input
            ref={inputRef}
            type="text"
            inputMode="decimal"
            value={draft}
            disabled={disabled}
            aria-label={`${label} ${unit}`}
            onFocus={() => { cancelRef.current = false; }}
            onChange={(event) => {
              cancelRef.current = false;
              setDraft(event.target.value);
              setMessage(null);
            }}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); commit(); }
              if (event.key === 'Escape') { event.preventDefault(); cancel(); }
            }}
          />
          <span className="tt-slider-unit">{unit}</span>
        </span>
      </div>
      <input
        className="tt-slider-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        disabled={disabled}
        aria-label={`${label}滑条 ${unit}`}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (!Number.isFinite(next)) return;
          setDraft(format(next, decimals));
          setMessage(null);
          onChange(next);
        }}
      />
      <div className="tt-slider-scale">
        <span>{format(min, decimals)}</span>
        <span>{format(max, decimals)}</span>
      </div>
      {message ? <p className="tt-slider-hint" role="status">{message}</p> : null}
    </div>
  );
}

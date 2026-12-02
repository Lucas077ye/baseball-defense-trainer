import { useId } from 'react';
import type { BaseId, DiagramArrow, DiagramState, FieldNode, FieldRunner, PositionId } from '../types';
import { BASE_COORDS, BASE_LABELS, POSITION_COORDS, POSITIONS } from '../constants';

interface Props {
  state: DiagramState;
  compact?: boolean;
  showLegend?: boolean;
}

type PositionsMap = Partial<Record<PositionId, [number, number]>>;

const BASE_SET: ReadonlySet<BaseId> = new Set(['home', 'first', 'second', 'third']);

const SHORT: Record<PositionId, string> = {
  P: '投',
  C: '捕',
  '1B': '一',
  '2B': '二',
  '3B': '三',
  SS: '游',
  LF: '左',
  CF: '中',
  RF: '右',
};

function isBase(node: FieldNode): node is BaseId {
  return BASE_SET.has(node as BaseId);
}

function nodeCoords(node: FieldNode, positions?: PositionsMap): [number, number] {
  if (isBase(node)) return BASE_COORDS[node];
  return positions?.[node] ?? POSITION_COORDS[node];
}

function lerp(a: [number, number], b: [number, number], t: number): [number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function runnerCoords(r: FieldRunner): [number, number] | null {
  if (r.out || r.scored) return null;
  if (r.base) return BASE_COORDS[r.base];
  if (r.from && r.to) return lerp(BASE_COORDS[r.from], BASE_COORDS[r.to], r.progress ?? 0.4);
  return null;
}

function shorten(from: [number, number], to: [number, number], px: number): [number, number] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return to;
  const k = Math.max(0, (len - px) / len);
  return [from[0] + dx * k, from[1] + dy * k];
}

function Arrow({ arrow, prefix, positions }: { arrow: DiagramArrow; prefix: string; positions?: PositionsMap }) {
  const from = nodeCoords(arrow.from, positions);
  const to = nodeCoords(arrow.to, positions);
  const end = shorten(from, to, 18);
  const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  const isThrow = arrow.kind === 'throw';
  return (
    <g>
      <line
        x1={from[0]}
        y1={from[1]}
        x2={end[0]}
        y2={end[1]}
        stroke={isThrow ? '#0f3d2c' : '#c2680f'}
        strokeWidth={isThrow ? 2.4 : 2.2}
        strokeDasharray={isThrow ? undefined : '6 5'}
        markerEnd={`url(#${prefix}-${isThrow ? 'throw' : 'run'})`}
        strokeLinecap="round"
      />
      {arrow.label && (
        <text x={mid[0] + 4} y={mid[1] - 6} fontSize="10" fill={isThrow ? '#0f3d2c' : '#9c510b'} textAnchor="middle">
          {arrow.label}
        </text>
      )}
    </g>
  );
}

export default function BaseballField({ state, compact = false, showLegend = false }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const { runners, ballAt, arrows, highlight, positions, label } = state;
  const ball = ballAt ? nodeCoords(ballAt, positions) : null;

  return (
    <figure className={`field-wrap ${compact ? 'field-compact' : ''}`}>
      <svg viewBox="0 0 400 470" className="field-svg" role="img" aria-label="棒球场示意图">
        <defs>
          <marker id={`${uid}-throw`} markerWidth="10" markerHeight="10" refX="7.5" refY="3" orient="auto" markerUnits="strokeWidth">
            <path d="M0,0 L0,6 L9,3 z" fill="#0f3d2c" />
          </marker>
          <marker id={`${uid}-run`} markerWidth="10" markerHeight="10" refX="7.5" refY="3" orient="auto" markerUnits="strokeWidth">
            <path d="M0,0 L0,6 L9,3 z" fill="#c2680f" />
          </marker>
        </defs>

        <rect x="0" y="0" width="400" height="470" fill="#d9e7d2" />
        <path d="M200,415 L0,150 L400,150 Z" fill="#e3edda" />
        <line x1="200" y1="415" x2="0" y2="120" stroke="#f3efe2" strokeWidth="2" />
        <line x1="200" y1="415" x2="400" y2="120" stroke="#f3efe2" strokeWidth="2" />
        <path d="M200,415 L330,280 L200,150 L70,280 Z" fill="#e7d4ad" stroke="#c9b283" strokeWidth="1.5" />
        <path d="M40,150 A 185 185 0 0 1 360,150" fill="none" stroke="#c9b283" strokeWidth="1.5" strokeDasharray="2 4" />

        {(['home', 'first', 'second', 'third'] as BaseId[]).map((b) => {
          const [x, y] = BASE_COORDS[b];
          const size = b === 'home' ? 11 : 10;
          return (
            <g key={b}>
              <rect x={x - size / 2} y={y - size / 2} width={size} height={size} fill="#fdfdfa" stroke="#7a6a48" strokeWidth="1.4" transform={`rotate(45 ${x} ${y})`} />
              <text x={x} y={b === 'home' ? y + 18 : y - 14} fontSize="11" fontWeight="600" fill="#5a4a2e" textAnchor="middle">
                {BASE_LABELS[b]}垒
              </text>
            </g>
          );
        })}

        {runners.map((r, i) => {
          const c = runnerCoords(r);
          if (!c) return null;
          return <circle key={i} cx={c[0]} cy={c[1]} r="7" fill="#d64545" stroke="#7a1f1f" strokeWidth="1.4" />;
        })}

        {POSITIONS.map((p) => {
          const [x, y] = positions?.[p.id] ?? POSITION_COORDS[p.id];
          const hl = highlight === p.id;
          return (
            <g key={p.id}>
              {hl && <circle cx={x} cy={y} r="11" fill="none" stroke="#f0b429" strokeWidth="3" />}
              <circle cx={x} cy={y} r="6.5" fill="#1f6fb2" stroke="#ffffff" strokeWidth="1.5" />
              <text x={x} y={y + 3} fontSize="8" fill="#ffffff" textAnchor="middle" fontWeight="600">
                {SHORT[p.id]}
              </text>
            </g>
          );
        })}

        {arrows.map((a, i) => (
          <Arrow key={i} arrow={a} prefix={uid} positions={positions} />
        ))}

        {ball && <circle cx={ball[0]} cy={ball[1]} r="5" fill="#f2c94c" stroke="#3a2c12" strokeWidth="1.6" />}
        {label && (
          <text x="200" y="20" fontSize="12" fill="#0b3d2e" textAnchor="middle" fontWeight="700">
            {label}
          </text>
        )}
      </svg>

      {showLegend && (
        <figcaption className="field-legend">
          <span><i className="dot fielder" />守备员</span>
          <span><i className="dot runner" />跑者</span>
          <span><i className="dot ball" />球</span>
          <span><i className="line throw" />传球</span>
          <span><i className="line run" />跑位</span>
        </figcaption>
      )}
    </figure>
  );
}

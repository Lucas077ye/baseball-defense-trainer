import HitTrajectory from './HitTrajectory';
// 球场绘制：世界坐标唯一变换、缩放/平移、守备拖动、击球预览与球高。
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { baseCoordinates, distance, type FieldGeometry, type Vec2 } from '../domain/geometry';
import { linePath, twoBagPath, type ArcPath } from '../simulation/path';
import { ballWorldPositionAt, fielderPositionAt, runnerPositionAt, runnerProgressAt, type AdvanceState } from '../simulation/advance';
import type { FielderSetup, HitSetup, RunnerSetup } from '../state/setup';
import {
  DEFAULT_VIEWPORT,
  adjustViewportForResize,
  boundsToViewport,
  fieldBounds,
  formatClock,
  infieldBounds,
  clampViewport,
  screenToWorld,
  worldToScreen,
  zoomAround,
  type Viewport,
  type WorldBounds,
} from './fieldTransform';

const BASES = ['home', 'first', 'second', 'third'] as const;
const BASE_LABEL: Record<(typeof BASES)[number], string> = { home: '本垒', first: '一垒', second: '二垒', third: '三垒' };
const runnerLabel = (id: string): string => {
  if (id === 'batter') return '打者跑者';
  const match = /^runner([0-9]+)$/.exec(id);
  return match ? `跑者${match[1]}` : id;
};

export interface HitPreview {
  readonly flight: { readonly samples: readonly { time: number; position: Vec2 & { z: number } }[]; duration: number } | null;
  readonly landing: Vec2 | null;
  readonly roll: { start: Vec2; rest: Vec2; distance: number; duration: number } | null;
  /** 完整轨迹采样（含弹跳与滚动停止），供侧视/球场预览共用。 */
  readonly trajectory?: readonly { readonly time: number; readonly position: Vec2 & { z: number } }[];
  readonly stop?: Vec2 | null;
  readonly boundary?: boolean;
}

interface FieldBoardProps {
  readonly field: FieldGeometry;
  readonly setupFielders: readonly FielderSetup[];
  readonly session: { readonly state: AdvanceState } | null;
  readonly selectedFielder: string | null;
  readonly ownerFocus?: { readonly point: Vec2 } | null;
  readonly onSelectFielder: (id: string) => void;
  readonly onPlaceFielder: (id: string, point: Vec2, live: boolean) => void;
  readonly setupRunners?: readonly RunnerSetup[];
  readonly stealingIds?: readonly string[];
  readonly preview?: HitPreview | null;
  readonly trajectory?: HitPreview | null;
  readonly hit?: HitSetup;
  readonly curveBandwidth?: number;
  readonly pickMode?: 'throw' | 'receiver' | 'relay' | null;
  readonly onPickPoint?: (point: Vec2) => void;
  readonly batterMarker?: boolean;
  readonly receiverPickMode?: boolean;
  readonly onPickReceiver?: (id: string) => void;
  readonly throwPreview?: { readonly release: Vec2; readonly receive: Vec2; readonly total: number } | null;
  readonly pendingPoint?: Vec2 | null;
  readonly pendingTarget?: { readonly id: string; readonly point: Vec2 } | null;
}

export default function FieldBoard({
  field,
  setupFielders,
  session,
  selectedFielder,
  ownerFocus,
  onSelectFielder,
  onPlaceFielder,
  setupRunners = [],
  stealingIds = [],
  preview = null,
  trajectory = null,
  hit,
  curveBandwidth = 0.3 * field.baseDistance,
  pickMode = null,
  onPickPoint,
  batterMarker = false,
  receiverPickMode = false,
  onPickReceiver,
  throwPreview = null,
  pendingPoint = null,
  pendingTarget = null,
}: FieldBoardProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 760, height: 560 });
  const grassClipId = useId().replace(/[^A-Za-z0-9_-]/g, '') || 'tt-grass-clip';
  const [viewport, setViewport] = useState<Viewport>(DEFAULT_VIEWPORT);
  const [dragPreview, setDragPreview] = useState<{ id: string; point: Vec2 } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{
    mode: 'pending' | 'pan' | 'fielder' | 'pinch';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    fielderId: string | null;
    pointerId: number;
  } | null>(null);
  const pinchRef = useRef<{ distance: number; midX: number; midY: number } | null>(null);
  const movedRef = useRef(false);
  const canEdit = !session || session.state.paused;

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const next = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
      setSize((prev) => {
        if (prev.width > 1 && prev.height > 1) {
          setViewport((current) => adjustViewportForResize(field, current, prev, next));
        }
        return next;
      });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const bases = useMemo(() => baseCoordinates(field), [field]);
  const toScreen = (point: Vec2) => worldToScreen(field, point, size, viewport);

  const zoomBy = (factor: number) => {
    setViewport((prev) =>
      zoomAround(prev, factor, { x: size.width / 2, y: size.height / 2 }, size),
    );
  };

  useEffect(() => {
    if (!ownerFocus) return;
    const { x, y } = ownerFocus.point;
    const margin = field.baseDistance;
    setViewport(boundsToViewport(field, { minX: x - margin, maxX: x + margin, minY: y - margin, maxY: y + margin }, size));
  }, [ownerFocus]);

  const resetView = () => setViewport(DEFAULT_VIEWPORT);

  const fitField = () => setViewport(boundsToViewport(field, fieldBounds(field), size));
  const fitInfield = () => setViewport(boundsToViewport(field, infieldBounds(field), size));
  const fitAction = () => {
    const points: Vec2[] = [];
    if (session) {
      const st = session.state;
      if (st.ball) points.push(ballWorldPositionAt(st, st.time));
      if (st.ballOwner) {
        const owner = st.fielders.find((item) => item.id === st.ballOwner);
        if (owner) points.push(fielderPositionAt(owner, st.time));
      }
      if (st.throw) {
        points.push(st.throw.plan.releasePosition, st.throw.plan.receivePoint);
      }
      if (st.pendingCatch) {
        for (const id of st.pendingCatch.candidates) {
          const fielder = st.fielders.find((item) => item.id === id);
          if (fielder) points.push(fielderPositionAt(fielder, st.time));
        }
      }
      for (const runner of st.runners) points.push(runnerPositionAt(runner, st.time));
    } else if (selectedFielder) {
      const fielder = setupFielders.find((item) => item.position === selectedFielder);
      if (fielder) points.push({ x: fielder.x, y: fielder.y });
    }
    if (points.length === 0) {
      fitField();
      return;
    }
    const margin = Math.max(6, field.baseDistance * 0.45);
    const bounds: WorldBounds = {
      minX: Math.min(...points.map((point) => point.x)) - margin,
      maxX: Math.max(...points.map((point) => point.x)) + margin,
      minY: Math.min(...points.map((point) => point.y)) - margin,
      maxY: Math.max(...points.map((point) => point.y)) + margin,
    };
    setViewport(boundsToViewport(field, bounds, size));
  };

  const localPoint = (event: { clientX: number; clientY: number }): Vec2 => {
    const rect = svgRef.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const worldFromClient = (event: { clientX: number; clientY: number }): Vec2 =>
    screenToWorld(field, localPoint(event), size, viewport);

  const cancelGesture = () => {
    pointersRef.current.clear();
    gestureRef.current = null;
    pinchRef.current = null;
    movedRef.current = false;
    setDragPreview(null);
  };

  useEffect(() => {
    const node = svgRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setViewport((prev) => zoomAround(prev, event.deltaY < 0 ? 1.12 : 0.89, anchor, size));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [size]);

  const fielders = session
    ? session.state.fielders.map((fielder) => ({
        id: fielder.position ?? fielder.id,
        current: fielderPositionAt(fielder, session.state.time),
        target: fielder.target,
        actual: true,
      }))
    : setupFielders.map((fielder) => ({
        id: fielder.position,
        current: { x: fielder.x, y: fielder.y },
        target: { x: fielder.x, y: fielder.y },
        actual: false,
      }));

  const wallPoints: string[] = [];
  for (let index = 0; index <= 45; index += 1) {
    const angle = -45 + index * 2;
    const point = {
      x: Math.sin((angle * Math.PI) / 180) * field.outfieldRadius,
      y: Math.cos((angle * Math.PI) / 180) * field.outfieldRadius,
    };
    const screen = toScreen(point);
    wallPoints.push(`${screen.x.toFixed(1)},${screen.y.toFixed(1)}`);
  }
  const foulL = toScreen({ x: -Math.SQRT1_2 * field.outfieldRadius, y: Math.SQRT1_2 * field.outfieldRadius });
  const foulR = toScreen({ x: Math.SQRT1_2 * field.outfieldRadius, y: Math.SQRT1_2 * field.outfieldRadius });
  const home = toScreen(bases.home);

  const sectorPoints = `${home.x},${home.y} ${wallPoints.join(' ')}`;
  const grassBounds = fieldBounds(field);
  const stripeStep = (grassBounds.maxX - grassBounds.minX) / 16;
  const stripePolygons: string[] = [];
  for (let index = 0; index < 16; index += 1) {
    const x0 = grassBounds.minX + stripeStep * index;
    const x1 = x0 + stripeStep;
    const points = [
      toScreen({ x: x0, y: grassBounds.minY }),
      toScreen({ x: x1, y: grassBounds.minY }),
      toScreen({ x: x1, y: grassBounds.maxY }),
      toScreen({ x: x0, y: grassBounds.maxY }),
    ];
    stripePolygons.push(points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' '));
  }
  const warningPoints: string[] = [];
  for (let index = 0; index <= 45; index += 1) {
    const angle = -45 + index * 2;
    const radius = Math.max(0, field.outfieldRadius - 3);
    const point = toScreen({
      x: Math.sin((angle * Math.PI) / 180) * radius,
      y: Math.cos((angle * Math.PI) / 180) * radius,
    });
    warningPoints.push(`${point.x.toFixed(1)},${point.y.toFixed(1)}`);
  }
  const baseScreen = BASES.map((name) => toScreen(bases[name]));
  const infieldCenter = {
    x: baseScreen.reduce((sum, point) => sum + point.x, 0) / baseScreen.length,
    y: baseScreen.reduce((sum, point) => sum + point.y, 0) / baseScreen.length,
  };
  const innerGrassPoints = baseScreen
    .map((point) => `${(point.x + (infieldCenter.x - point.x) * 0.42).toFixed(1)},${(point.y + (infieldCenter.y - point.y) * 0.42).toFixed(1)}`)
    .join(' ');
  const homeWorld = bases.home;
  const secondWorld = bases.second;
  const toSecondLength = Math.max(1e-9, Math.hypot(secondWorld.x - homeWorld.x, secondWorld.y - homeWorld.y));
  const pitcherDistance = Math.min(18.44, 0.67 * field.baseDistance);
  const moundWorld = {
    x: homeWorld.x + ((secondWorld.x - homeWorld.x) / toSecondLength) * pitcherDistance,
    y: homeWorld.y + ((secondWorld.y - homeWorld.y) / toSecondLength) * pitcherDistance,
  };
  const mound = toScreen(moundWorld);
  const meterPx = Math.abs(toScreen({ x: 1, y: 0 }).x - toScreen({ x: 0, y: 0 }).x);
  const moundRadius = Math.max(5, 2.74 * meterPx);
  const plateWidth = Math.max(4, 0.61 * meterPx);
  const ballHeight = (() => {
    if (!session?.state.ball?.flight) return 0;
    const samples = session.state.ball.flight.samples;
    if (samples.length === 0) return 0;
    const t = session.state.time - session.state.ball.startTime;
    for (let index = 1; index < samples.length; index += 1) {
      if (samples[index].time >= t) {
        const a = samples[index - 1];
        const b = samples[index];
        const span = b.time - a.time;
        const ratio = span <= 1e-9 ? 1 : Math.min(1, Math.max(0, (t - a.time) / span));
        return a.position.z + (b.position.z - a.position.z) * ratio;
      }
    }
    return samples[samples.length - 1].position.z;
  })();

  const runnerPaths: { id: string; path: ArcPath; startProgress: number }[] = [];
  if (!session) {
    for (let index = 0; index < setupRunners.length; index += 1) {
      const runner = setupRunners[index];
      const start = bases[runner.originBase];
      const target = bases[runner.targetBase];
      let path: ArcPath;
      if (runner.route === 'direct') {
        path = linePath(start, target);
      } else {
        const order = ['home', 'first', 'second', 'third'] as const;
        const originIndex = order.indexOf(runner.originBase);
        const middle = order[(originIndex + 1) % 4];
        path = twoBagPath(start, bases[middle], target, {
          bandwidth: curveBandwidth,
        });
      }
      runnerPaths.push({ id: `runner${index + 1}`, path, startProgress: runner.leadOff });
    }
  }

  const pathSamples = preview?.trajectory ?? preview?.flight?.samples.map((sample) => ({ time: sample.time, position: sample.position })) ?? [];
  const flightScreen = pathSamples.length > 1
    ? pathSamples.map((sample) => toScreen({ x: sample.position.x, y: sample.position.y }))
    : null;
  const rollStart = preview?.roll ? toScreen(preview.roll.start) : null;
  const rollEnd = preview?.stop ? toScreen(preview.stop) : preview?.roll ? toScreen(preview.roll.rest) : null;

  return (
    <div className="tt-field-wrap">
      <div className="tt-canvas" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="tt-svg"
        tabIndex={0}
        role="application"
        aria-label="球场视图：滚轮或双指缩放，拖动空白平移，方向键移动视图"
        viewBox={`0 0 ${size.width} ${size.height}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          event.preventDefault();
          svgRef.current?.setPointerCapture(event.pointerId);
          pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          movedRef.current = false;
          setDragPreview(null);
          if (pointersRef.current.size >= 2) {
            const [a, b] = [...pointersRef.current.values()];
            pinchRef.current = {
              distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
              midX: (a.x + b.x) / 2,
              midY: (a.y + b.y) / 2,
            };
            gestureRef.current = null;
            return;
          }
          gestureRef.current = {
            mode: 'pending',
            startX: event.clientX,
            startY: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
            fielderId: null,
            pointerId: event.pointerId,
          };
        }}
        onPointerMove={(event) => {
          if (!pointersRef.current.has(event.pointerId)) return;
          pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (pointersRef.current.size >= 2) {
            const [a, b] = [...pointersRef.current.values()];
            const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
            const midX = (a.x + b.x) / 2;
            const midY = (a.y + b.y) / 2;
            const previous = pinchRef.current ?? { distance, midX, midY };
            const anchor = localPoint({ clientX: midX, clientY: midY });
            setViewport((prev) => {
              const zoomed = zoomAround(prev, distance / previous.distance, anchor, size);
              return clampViewport({
                zoom: zoomed.zoom,
                panX: zoomed.panX + (midX - previous.midX),
                panY: zoomed.panY + (midY - previous.midY),
              });
            });
            pinchRef.current = { distance, midX, midY };
            if (gestureRef.current?.mode === 'fielder') {
              gestureRef.current = null;
              setDragPreview(null);
            }
            movedRef.current = true;
            return;
          }
          const gesture = gestureRef.current;
          if (!gesture) return;
          const dx = event.clientX - gesture.startX;
          const dy = event.clientY - gesture.startY;
          if (gesture.mode === 'pending' && Math.hypot(dx, dy) > 5) {
            gesture.mode = 'pan';
            movedRef.current = true;
          }
          if (gesture.mode === 'pan') {
            const stepX = event.clientX - gesture.lastX;
            const stepY = event.clientY - gesture.lastY;
            setViewport((prev) => clampViewport({ ...prev, panX: prev.panX + stepX, panY: prev.panY + stepY }));
            gesture.lastX = event.clientX;
            gesture.lastY = event.clientY;
            return;
          }
          if (gesture.mode === 'fielder' && gesture.fielderId) {
            if (Math.hypot(dx, dy) > 5) {
              movedRef.current = true;
              setDragPreview({ id: gesture.fielderId, point: worldFromClient(event) });
            }
          }
        }}
        onPointerUp={(event) => {
          pointersRef.current.delete(event.pointerId);
          const gesture = gestureRef.current;
          if (pointersRef.current.size >= 1) {
            const [remaining] = [...pointersRef.current.values()];
            const remainingId = [...pointersRef.current.keys()][0];
            pinchRef.current = null;
            gestureRef.current = {
              mode: 'pending',
              startX: remaining.x,
              startY: remaining.y,
              lastX: remaining.x,
              lastY: remaining.y,
              fielderId: null,
              pointerId: remainingId,
            };
            return;
          }
          if (gesture?.mode === 'fielder' && dragPreview && movedRef.current) {
            onPlaceFielder(dragPreview.id, dragPreview.point, false);
            cancelGesture();
            return;
          }
          if (gesture?.mode === 'pending' && !movedRef.current) {
            const point = worldFromClient(event);
            if (pickMode === 'throw' || pickMode === 'relay') onPickPoint?.(point);
            else if (selectedFielder && canEdit) onPlaceFielder(selectedFielder, point, false);
          }
          cancelGesture();
        }}
        onPointerCancel={() => cancelGesture()}
        onLostPointerCapture={() => cancelGesture()}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 120 : 40;
          if (event.key === 'ArrowLeft') { event.preventDefault(); setViewport((prev) => clampViewport({ ...prev, panX: prev.panX - step })); }
          else if (event.key === 'ArrowRight') { event.preventDefault(); setViewport((prev) => clampViewport({ ...prev, panX: prev.panX + step })); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setViewport((prev) => clampViewport({ ...prev, panY: prev.panY - step })); }
          else if (event.key === 'ArrowDown') { event.preventDefault(); setViewport((prev) => clampViewport({ ...prev, panY: prev.panY + step })); }
          else if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.15); }
          else if (event.key === '-') { event.preventDefault(); zoomBy(0.87); }
          else if (event.key === 'Home') { event.preventDefault(); resetView(); }
        }}
      >
        <defs>
          <clipPath id={grassClipId}>
            <polygon points={sectorPoints} />
          </clipPath>
        </defs>
        <rect x={0} y={0} width={size.width} height={size.height} fill="#0c1110" />
        {/* 界内草皮：90° 扇区 */}
        <g pointerEvents="none">
          <polygon className="tt-grass" points={sectorPoints} />
          <g clipPath={`url(#${grassClipId})`}>
            {stripePolygons.map((points, index) => (
              <polygon key={index} className={index % 2 === 0 ? 'tt-grass-stripe-a' : 'tt-grass-stripe-b'} points={points} />
            ))}
          </g>
          <polyline className="tt-wall" points={wallPoints.join(' ')} />
          <polyline className="tt-wall-warning" points={warningPoints.join(' ')} />
        </g>
        {/* 内野土：四垒菱形 */}
        <g pointerEvents="none">
          <polygon
            className="tt-dirt"
            points={BASES.map((name) => {
              const point = toScreen(bases[name]);
              return `${point.x.toFixed(1)},${point.y.toFixed(1)}`;
            }).join(' ')}
          />
          <polygon
            className="tt-base-path"
            points={BASES.map((name) => {
              const point = toScreen(bases[name]);
              return `${point.x.toFixed(1)},${point.y.toFixed(1)}`;
            }).join(' ')}
          />
          <polygon className="tt-infield-grass" points={innerGrassPoints} />
          <circle cx={mound.x} cy={mound.y} r={moundRadius} className="tt-mound" />
          <rect x={mound.x - plateWidth / 2} y={mound.y - 2} width={plateWidth} height={4} rx={1} className="tt-pitcher-plate" />
        </g>
        {/* 界线与垒 */}
        <line className="tt-foul" x1={home.x} y1={home.y} x2={foulL.x} y2={foulL.y} />
        <line className="tt-foul" x1={home.x} y1={home.y} x2={foulR.x} y2={foulR.y} />
        {BASES.map((name) => {
          const point = toScreen(bases[name]);
          return (
            <g key={name}>
              <rect x={point.x - 7} y={point.y - 7} width={14} height={14} transform={`rotate(45 ${point.x} ${point.y})`} className="tt-base" />
              <text x={point.x + 10} y={point.y - 9} className="tt-label">{BASE_LABEL[name]}</text>
            </g>
          );
        })}

        {batterMarker && !session ? (() => {
          const point = toScreen({ x: bases.home.x + 1.6, y: bases.home.y - 1.4 });
          return (
            <g pointerEvents="none">
              <circle cx={point.x} cy={point.y} r={12} className="tt-batter-marker" />
              <text x={point.x + 14} y={point.y + 4} className="tt-label">打者</text>
            </g>
          );
        })() : null}

        {/* 准备阶段跑者预设路径 */}
        {runnerPaths.map((entry) => {
          const points: string[] = [];
          for (let index = 0; index <= 24; index += 1) {
            const progress = entry.startProgress + ((entry.path.length - entry.startProgress) * index) / 24;
            const screen = toScreen(entry.path.pointAt(progress));
            points.push(`${screen.x.toFixed(1)},${screen.y.toFixed(1)}`);
          }
          const start = toScreen(entry.path.pointAt(entry.startProgress));
          const end = toScreen(entry.path.pointAt(entry.path.length));
          return (
            <g key={entry.id}>
              <polyline className="tt-runner-path" points={points.join(' ')} />
              <rect x={start.x - 7} y={start.y - 7} width={14} height={14} transform={`rotate(45 ${start.x} ${start.y})`} className="tt-runner" />
              <text x={start.x + 11} y={start.y - 9} className="tt-label">
                {runnerLabel(entry.id)}{stealingIds.includes(entry.id) ? '（盗）' : ''}
              </text>
              <circle cx={end.x} cy={end.y} r={4} className="tt-path-end" />
            </g>
          );
        })}

        {/* 击球预览 */}
        {flightScreen && flightScreen.length > 1 ? (
          <g>
            <polyline
              className="tt-preview-flight"
              points={flightScreen.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')}
            />
            {preview?.landing ? (() => {
              const landing = toScreen(preview.landing);
              return (
                <g>
                  <circle cx={landing.x} cy={landing.y} r={10} className="tt-landing" />
                  <line x1={landing.x - 14} y1={landing.y} x2={landing.x + 14} y2={landing.y} className="tt-landing" />
                  <line x1={landing.x} y1={landing.y - 14} x2={landing.x} y2={landing.y + 14} className="tt-landing" />
                  <text x={landing.x + 14} y={landing.y - 10} className="tt-label">落点</text>
                </g>
              );
            })() : null}
            {rollStart && rollEnd ? (
              <g>
                <line x1={rollStart.x} y1={rollStart.y} x2={rollEnd.x} y2={rollEnd.y} className="tt-preview-roll" />
                <circle cx={rollEnd.x} cy={rollEnd.y} r={5} className="tt-preview-roll-end" />
                <text x={rollEnd.x + 8} y={rollEnd.y + 14} className="tt-label">{preview?.boundary ? '越界' : '预计停止'}</text>
              </g>
            ) : null}
          </g>
        ) : null}

        {/* 守备 */}
        {fielders.map((fielder) => {
          const current = toScreen(fielder.current);
          const target = toScreen(fielder.target);
          const moved = distance(fielder.current, fielder.target) > 0.05;
          return (
            <g key={fielder.id}>
              {session && (() => {
                const body = session.state.fielders.find(item => item.id === fielder.id);
                const label = body?.reason==='post:follow' ? '传后跟进' : body?.reason==='post:near' ? '近侧支援' : body?.reason==='post:depth' ? '保持纵深' : (body?.reason === 'support:outfield' || (['LF','CF','RF'].includes(body?.position??'') && body?.reason?.startsWith('backup:'))) ? '外野支援' : body?.reason?.startsWith('relay:lead:') ? '前层接应' : body?.reason?.startsWith('relay:trail:') ? '后层接应保护' : body?.reason === 'read:charge' ? '误判冲球' : body?.assignment === 'primary' ? '主接' : body?.reason === 'protect:near' ? '近侧保护' : body?.reason?.startsWith('protect:') ? '后方保护' : body?.reason === 'relay:home' ? '接应回本垒' : body?.reason === 'relay:third' ? '接应回三垒' : body?.reason === 'backup:home' ? '本垒防漏传' : body?.reason === 'relay:second' ? '提前接应' : body?.reason === 'cover:first' ? '守一垒' : body?.reason === 'cover:third' ? '守三垒' : body?.reason === 'cover:home' ? '守本垒' : body?.reason === 'backup:second' ? '二垒防漏传' : body?.reason === 'backup:first' ? '一垒防漏传' : body?.reason === 'backup:third' ? '三垒防漏传' : body?.reason === 'cover:second' ? '守二垒' : body?.reason === 'throw:receive' ? '接球就位' : body?.reason === 'throw:release' ? '出手位置' : body?.reason === 'throw:backup' ? '防漏传' : body?.reason === '夹杀后方保护' ? '保护' : body?.reason === '夹杀接替' ? '接替' : body?.reason === '持球追击' ? '追击' : null;
                if (!label) return null;
                const showLabel = body?.assignment === 'primary' || body?.reason === 'protect:fly' || selectedFielder === fielder.id;
                return <g pointerEvents="none"><title>{fielder.id} · {label}</title><line x1={current.x} y1={current.y} x2={target.x} y2={target.y} className="tt-auto-route" />{showLabel ? <text x={target.x + 10} y={target.y - 12} className="tt-auto-role">{fielder.id} · {label}</text> : null}</g>;
              })()}
              {moved ? (
                <>
                  <circle cx={target.x} cy={target.y} r={8} className="tt-target" />
                  <line x1={current.x} y1={current.y} x2={target.x} y2={target.y} className="tt-move-line" />
                </>
              ) : null}
              <circle
                cx={current.x}
                cy={current.y}
                r={22}
                className="tt-fielder-hit"
                onPointerDown={(event) => {
                  event.stopPropagation();
                  if (receiverPickMode) {
                    event.preventDefault();
                    onPickReceiver?.(fielder.id);
                    return;
                  }
                  onSelectFielder(fielder.id);
                  if (!canEdit) return;
                  event.preventDefault();
                  svgRef.current?.setPointerCapture(event.pointerId);
                  pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                  gestureRef.current = {
                    mode: 'fielder',
                    startX: event.clientX,
                    startY: event.clientY,
                    lastX: event.clientX,
                    lastY: event.clientY,
                    fielderId: fielder.id,
                    pointerId: event.pointerId,
                  };
                  movedRef.current = false;
                  setDragPreview(null);
                }}
                onClick={(event) => event.stopPropagation()}
                role="button"
                tabIndex={0}
                aria-label={`守备 ${fielder.id}`}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    if (receiverPickMode) onPickReceiver?.(fielder.id);
                    else onSelectFielder(fielder.id);
                  }
                }}
              />
              {session?.state.ballOwner === fielder.id ? (
                <circle cx={current.x} cy={current.y} r={18} className="tt-owner-ring" pointerEvents="none" />
              ) : null}
              {selectedFielder === fielder.id ? (
                <circle cx={current.x} cy={current.y} r={17} className="tt-selected-ring" pointerEvents="none" />
              ) : null}
              <circle
                cx={current.x}
                cy={current.y}
                r={13}
                className={`tt-fielder ${selectedFielder === fielder.id ? 'tt-selected' : ''}`}
                pointerEvents="none"
              />
              <text x={current.x} y={current.y + 4} className="tt-fielder-label">{fielder.id}</text>
            </g>
          );
        })}

        {pendingTarget ? (() => {
          const fielder = fielders.find((item) => item.id === pendingTarget.id);
          if (!fielder) return null;
          const from = toScreen(fielder.current);
          const to = toScreen(pendingTarget.point);
          return (
            <g>
              <circle cx={to.x} cy={to.y} r={9} className="tt-pending-target" />
              <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="tt-pending-line" />
              <text x={to.x + 10} y={to.y - 8} className="tt-label">待确认目标</text>
            </g>
          );
        })() : null}
        {dragPreview ? (() => {
          const to = toScreen(dragPreview.point);
          const from = fielders.find((item) => item.id === dragPreview.id);
          const start = from ? toScreen(from.current) : to;
          return (
            <g>
              <line x1={start.x} y1={start.y} x2={to.x} y2={to.y} className="tt-pending-line" />
              <circle cx={to.x} cy={to.y} r={9} className="tt-pending-target" />
              <text x={to.x + 10} y={to.y - 8} className="tt-label">拖动预览</text>
            </g>
          );
        })() : null}
        {pendingPoint ? (() => {
          const to = toScreen(pendingPoint);
          return (
            <g>
              <line x1={to.x - 12} y1={to.y} x2={to.x + 12} y2={to.y} className="tt-landing" />
              <line x1={to.x} y1={to.y - 12} x2={to.x} y2={to.y + 12} className="tt-landing" />
              <text x={to.x + 12} y={to.y - 10} className="tt-label">目标位置</text>
            </g>
          );
        })() : null}
        {throwPreview ? (() => {
          const release = toScreen(throwPreview.release);
          const receive = toScreen(throwPreview.receive);
          return (
            <g pointerEvents="none">
              <line x1={release.x} y1={release.y} x2={receive.x} y2={receive.y} className="tt-throw-preview" />
              <circle cx={receive.x} cy={receive.y} r={9} className="tt-throw-preview-receive" />
              <text x={(release.x + receive.x) / 2} y={(release.y + receive.y) / 2 - 6} className="tt-label">预览 · {throwPreview.total.toFixed(2)} s</text>
            </g>
          );
        })() : null}
        {session?.state.throw ? (() => {
          const plan = session.state.throw!.plan;
          const release = toScreen(plan.releasePosition);
          const receive = toScreen(plan.receivePoint);
          return (
            <g>
              <line x1={release.x} y1={release.y} x2={receive.x} y2={receive.y} className="tt-throw-plan" />
              <circle cx={receive.x} cy={receive.y} r={9} className="tt-throw-receive" />
              <text x={release.x + 8} y={release.y - 8} className="tt-label">出手 {session.state.throw!.throwerId}</text>
              <text x={receive.x + 10} y={receive.y - 8} className="tt-label">接应 {session.state.throw!.receiverId}</text>
            </g>
          );
        })() : null}
        {/* 仿真球/球高 */}
        {session && session.state.ball ? (() => {
          const ball = ballWorldPositionAt(session.state, session.state.time);
          const screen = toScreen(ball);
          return (
            <g>
              <circle cx={screen.x} cy={screen.y} r={10} className="tt-ball-shadow" />
              <circle cx={screen.x} cy={screen.y} r={5} className="tt-ball" />
              <text x={screen.x + 8} y={screen.y - 8} className="tt-label">
                {session.state.throw
                  ? `传球中（${session.state.throw.throwerId} → ${session.state.throw.receiverId}）`
                  : session.state.ballOwner
                    ? `持球（${session.state.ballOwner}）`
                    : session.state.pitch
                      ? '投球中（平面模型）'
                      : `球 · ${ballHeight.toFixed(1)} m`}
              </text>
            </g>
          );
        })() : null}

        {/* 仿真跑者 */}
        {session
          ? session.state.runners.map((runner) => {
              const screen = toScreen(runnerPositionAt(runner, session.state.time));
              const progress = runnerProgressAt(runner, session.state.time);
              const from = Math.min(progress, runner.limitProgress);
              const to = Math.max(progress, runner.limitProgress);
              const pathPoints: string[] = [];
              if (to - from > 0.05) {
                for (let index = 0; index <= 24; index += 1) {
                  const value = from + ((to - from) * index) / 24;
                  const point = toScreen(runner.path.pointAt(value));
                  pathPoints.push(`${point.x.toFixed(1)},${point.y.toFixed(1)}`);
                }
              }
              return (
                <g key={runner.id}>
                  {pathPoints.length > 1 ? <polyline className="tt-runner-remaining" points={pathPoints.join(' ')} /> : null}
                  <rect x={screen.x - 7} y={screen.y - 7} width={14} height={14} transform={`rotate(45 ${screen.x} ${screen.y})`} className="tt-runner" />
                  <text x={screen.x + 11} y={screen.y - 9} className="tt-label">{runnerLabel(runner.id)}</text>
                </g>
              );
            })
          : null}
        {session?.state.outRunners?.map((record) => {
          const point = toScreen(record.position);
          return (
            <g key={`out-${record.runnerId}`} pointerEvents="none">
              <rect x={point.x - 7} y={point.y - 7} width={14} height={14} transform={`rotate(45 ${point.x} ${point.y})`} className="tt-runner-out" />
              <text x={point.x + 11} y={point.y - 9} className="tt-label">{runnerLabel(record.runnerId)} · 已出局</text>
            </g>
          );
        })}
      </svg>
      </div>

      <div className="tt-view-toolbar">
      <div className="tt-zoom" role="group" aria-label="视图控制">
        <button type="button" onClick={() => zoomBy(1.2)} aria-label="放大">＋</button>
        <button type="button" onClick={() => zoomBy(0.8)} aria-label="缩小">－</button>
        <button type="button" onClick={fitField} aria-label="全场视图">全场</button>
        <details className="tt-view-more">
          <summary aria-label="更多视图">更多</summary>
          <div className="tt-view-more-menu">
            <button type="button" onClick={fitInfield} aria-label="内野视图">内野</button>
            <button type="button" onClick={fitAction} aria-label="当前行动视图">当前行动</button>
            <button type="button" onClick={resetView} aria-label="恢复视图">恢复</button>
          </div>
        </details>
        <span className="tt-zoom-value">{Math.round(viewport.zoom * 100)}%</span>
      </div>
      <div className="tt-view-tools">
        <select
          className="tt-fielder-select"
          value={selectedFielder ?? ''}
          onChange={(event) => { if (event.target.value) onSelectFielder(event.target.value); }}
          aria-label="选择守备队员"
        >
          <option value="">选择守备…</option>
          {fielders.map((fielder) => <option key={fielder.id} value={fielder.id}>{fielder.id}</option>)}
        </select>
        <span className="tt-view-hint">
          {pickMode === 'receiver'
            ? '点击守备选择接球队员；Esc 取消'
            : pickMode === 'throw' || pickMode === 'relay'
            ? '点击球场选择接球位置'
            : selectedFielder
              ? canEdit
                ? `已选 ${selectedFielder}：点击空白放置 · 拖动空白平移`
                : '运行中可平移/缩放；暂停后才能改守备'
              : '拖动空白平移 · 滚轮/双指缩放'}
        </span>
      </div>
      </div>

      <div className="tt-field-extras">
      {trajectory?<HitTrajectory preview={trajectory} state={session?.state}/>:null}
      <details className="tt-legend"><summary className="tt-legend-title">图例</summary>
        <span><i className="tt-dot tt-dot-fielder" />守备</span>
        <span><i className="tt-dot tt-dot-runner" />跑者</span>
        <span><i className="tt-dot tt-dot-ball" />球</span>
        <span><i className="tt-line tt-line-move" />移动/预览</span>
        <span><i className="tt-line tt-line-throw" />传球</span>
      </details>


      </div>

      {hit && preview?.flight ? (
        <div className="tt-preview-stats" aria-live="polite">
          飞行 {preview.flight.duration.toFixed(2)} s · 落点距本垒{' '}
          {preview.landing ? distance(preview.landing, bases.home).toFixed(1) : '—'} m · 速度{' '}
          {(hit.speed * 3.6).toFixed(0)} km/h · 仰角 {((hit.launchAngle * 180) / Math.PI).toFixed(0)}°
        </div>
      ) : null}
      <span className="tt-sr-only">{session ? `模拟时钟 ${formatClock(session.state.time)}` : '准备阶段'}</span>
    </div>
  );
}


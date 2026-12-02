// 球场坐标与 SVG 视口变换（纯函数，可单测）。
import type { FieldGeometry, Vec2 } from '../domain/geometry';

export interface SvgSize {
  readonly width: number;
  readonly height: number;
}

export interface Viewport {
  /** 缩放倍率，1 表示球场适配视图。 */
  readonly zoom: number;
  /** 平移（SVG 像素）。 */
  readonly panX: number;
  readonly panY: number;
}

export const DEFAULT_VIEWPORT: Viewport = { zoom: 1, panX: 0, panY: 0 };
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;

/** 球场外接范围（世界坐标）：home 在原点，外野向 +y。 */
export function fieldBounds(field: FieldGeometry): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const reach = field.outfieldRadius;
  const side = reach / Math.SQRT2;
  const margin = Math.max(4, field.baseDistance * 0.15);
  return {
    minX: -side - margin,
    maxX: side + margin,
    minY: -2 - margin,
    maxY: reach + margin,
  };
}

/** 世界坐标 → 未缩放 SVG 坐标（y 轴翻转，使 +y 朝上）。 */
export function worldToBaseSvg(field: FieldGeometry, point: Vec2, size: SvgSize): Vec2 {
  const bounds = fieldBounds(field);
  const worldWidth = bounds.maxX - bounds.minX;
  const worldHeight = bounds.maxY - bounds.minY;
  const scale = Math.min(size.width / worldWidth, size.height / worldHeight);
  const offsetX = (size.width - worldWidth * scale) / 2;
  const offsetY = (size.height - worldHeight * scale) / 2;
  return {
    x: offsetX + (point.x - bounds.minX) * scale,
    y: size.height - (offsetY + (point.y - bounds.minY) * scale),
  };
}

/** 世界 → 屏幕（含缩放与平移）。 */
export function worldToScreen(
  field: FieldGeometry,
  point: Vec2,
  size: SvgSize,
  viewport: Viewport,
): Vec2 {
  const base = worldToBaseSvg(field, point, size);
  const center = { x: size.width / 2, y: size.height / 2 };
  return {
    x: center.x + (base.x - center.x) * viewport.zoom + viewport.panX,
    y: center.y + (base.y - center.y) * viewport.zoom + viewport.panY,
  };
}

/** 屏幕 → 世界（拖拽落点换算）。 */
export function screenToWorld(
  field: FieldGeometry,
  point: Vec2,
  size: SvgSize,
  viewport: Viewport,
): Vec2 {
  const center = { x: size.width / 2, y: size.height / 2 };
  const base = {
    x: (point.x - viewport.panX - center.x) / viewport.zoom + center.x,
    y: (point.y - viewport.panY - center.y) / viewport.zoom + center.y,
  };
  const bounds = fieldBounds(field);
  const worldWidth = bounds.maxX - bounds.minX;
  const worldHeight = bounds.maxY - bounds.minY;
  const scale = Math.min(size.width / worldWidth, size.height / worldHeight);
  const offsetX = (size.width - worldWidth * scale) / 2;
  const offsetY = (size.height - worldHeight * scale) / 2;
  return {
    x: (base.x - offsetX) / scale + bounds.minX,
    y: (size.height - base.y - offsetY) / scale + bounds.minY,
  };
}

export function clampViewport(viewport: Viewport): Viewport {
  return {
    zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, viewport.zoom)),
    panX: Math.max(-2000, Math.min(2000, viewport.panX)),
    panY: Math.max(-2000, Math.min(2000, viewport.panY)),
  };
}

/** 缩放围绕指定屏幕点（滚轮/双指）。 */
export function zoomAround(
  viewport: Viewport,
  factor: number,
  anchor: Vec2,
  size: SvgSize,
): Viewport {
  const next = clampViewport({ ...viewport, zoom: viewport.zoom * factor });
  const center = { x: size.width / 2, y: size.height / 2 };
  return clampViewport({
    zoom: next.zoom,
    panX: anchor.x - center.x - ((anchor.x - viewport.panX - center.x) / viewport.zoom) * next.zoom,
    panY: anchor.y - center.y - ((anchor.y - viewport.panY - center.y) / viewport.zoom) * next.zoom,
  });
}

export function formatClock(time: number): string {
  const total = Math.max(0, time);
  const minutes = Math.floor(total / 60);
  const seconds = total - minutes * 60;
  return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`;
}
export interface WorldBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** 内野范围：四垒外扩，供“内野”视图使用。 */
export function infieldBounds(field: FieldGeometry): WorldBounds {
  const bases = [
    { x: 0, y: 0 },
    { x: field.baseDistance / Math.SQRT2, y: field.baseDistance / Math.SQRT2 },
    { x: 0, y: field.baseDistance * Math.SQRT2 },
    { x: -field.baseDistance / Math.SQRT2, y: field.baseDistance / Math.SQRT2 },
  ];
  const margin = Math.max(2, field.baseDistance * 0.18);
  return {
    minX: Math.min(...bases.map((p) => p.x)) - margin,
    maxX: Math.max(...bases.map((p) => p.x)) + margin,
    minY: Math.min(...bases.map((p) => p.y)) - margin,
    maxY: Math.max(...bases.map((p) => p.y)) + margin,
  };
}

/** 将世界矩形适配进屏幕（zoom 受限，中心对齐）。 */
export function boundsToViewport(field: FieldGeometry, bounds: WorldBounds, size: SvgSize): Viewport {
  const a = worldToBaseSvg(field, { x: bounds.minX, y: bounds.minY }, size);
  const b = worldToBaseSvg(field, { x: bounds.maxX, y: bounds.maxY }, size);
  const rect = {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.max(1, Math.abs(b.x - a.x)),
    h: Math.max(1, Math.abs(b.y - a.y)),
  };
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(size.width / rect.w, size.height / rect.h) * 0.92));
  const center = { x: size.width / 2, y: size.height / 2 };
  const rectCenter = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  return clampViewport({
    zoom,
    panX: -(rectCenter.x - center.x) * zoom,
    panY: -(rectCenter.y - center.y) * zoom,
  });
}

/** 窗口尺寸变化时保持屏幕中心对应的世界点，不突然重置缩放。 */
export function adjustViewportForResize(
  field: FieldGeometry,
  viewport: Viewport,
  oldSize: SvgSize,
  newSize: SvgSize,
): Viewport {
  if (oldSize.width <= 1 || oldSize.height <= 1) return viewport;
  const centerWorld = screenToWorld(field, { x: oldSize.width / 2, y: oldSize.height / 2 }, oldSize, viewport);
  const base = worldToBaseSvg(field, centerWorld, newSize);
  return clampViewport({
    zoom: viewport.zoom,
    panX: (newSize.width / 2 - base.x) * viewport.zoom,
    panY: (newSize.height / 2 - base.y) * viewport.zoom,
  });
}
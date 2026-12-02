// UI 纯变换测试（由 simulation.test.ts 引入）
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_FIELD, baseCoordinates } from '../src/domain/geometry';
import {
  DEFAULT_VIEWPORT,
  adjustViewportForResize,
  boundsToViewport,
  clampViewport,
  fieldBounds,
  formatClock,
  infieldBounds,
  screenToWorld,
  worldToScreen,
  zoomAround,
} from '../src/ui/fieldTransform';

const SIZE = { width: 800, height: 600 };

test('UI 变换：世界→屏幕→世界往返一致', () => {
  for (const viewport of [
    DEFAULT_VIEWPORT,
    { zoom: 2, panX: 40, panY: -30 },
    { zoom: 0.6, panX: -120, panY: 80 },
  ]) {
    for (const point of [
      { x: 0, y: 0 },
      { x: 19.4, y: 19.4 },
      { x: -30, y: 70 },
    ]) {
      const screen = worldToScreen(DEFAULT_FIELD, point, SIZE, viewport);
      const back = screenToWorld(DEFAULT_FIELD, screen, SIZE, viewport);
      assert.ok(Math.abs(back.x - point.x) < 1e-6, `x ${back.x} vs ${point.x}`);
      assert.ok(Math.abs(back.y - point.y) < 1e-6, `y ${back.y} vs ${point.y}`);
    }
  }
});

test('UI 变换：缩放围绕锚点，锚点世界坐标不漂移', () => {
  const anchorScreen = { x: 300, y: 200 };
  const worldBefore = screenToWorld(DEFAULT_FIELD, anchorScreen, SIZE, DEFAULT_VIEWPORT);
  const zoomed = zoomAround(DEFAULT_VIEWPORT, 1.8, anchorScreen, SIZE);
  const worldAfter = screenToWorld(DEFAULT_FIELD, anchorScreen, SIZE, zoomed);
  assert.ok(Math.abs(worldBefore.x - worldAfter.x) < 1e-6);
  assert.ok(Math.abs(worldBefore.y - worldAfter.y) < 1e-6);
});

test('UI 变换：视口限制与时钟格式', () => {
  const clamped = clampViewport({ zoom: 99, panX: 99999, panY: -99999 });
  assert.ok(clamped.zoom <= 4);
  assert.ok(clamped.panX <= 2000);
  assert.ok(clamped.panY >= -2000);

  const bounds = fieldBounds(DEFAULT_FIELD);
  assert.ok(bounds.minX < 0 && bounds.maxX > 0);
  assert.ok(Math.abs(bounds.minX + bounds.maxX) < 1e-9, '左右对称');
  assert.equal(formatClock(0), '0:00.0');
  assert.equal(formatClock(65.25), '1:05.3');
});
test('UI 变换：缩放上下限与锚定', () => {
  const atMax = zoomAround(DEFAULT_VIEWPORT, 100, { x: 100, y: 100 }, SIZE);
  assert.equal(atMax.zoom, 4);
  const atMin = zoomAround(DEFAULT_VIEWPORT, 0.001, { x: 100, y: 100 }, SIZE);
  assert.equal(atMin.zoom, 0.5);
});

test('UI 变换：内野视图包含四垒', () => {
  const bases = baseCoordinates(DEFAULT_FIELD);
  const bounds = infieldBounds(DEFAULT_FIELD);
  for (const point of Object.values(bases)) {
    assert.ok(point.x >= bounds.minX && point.x <= bounds.maxX, 'x in infield bounds');
    assert.ok(point.y >= bounds.minY && point.y <= bounds.maxY, 'y in infield bounds');
  }
  const viewport = boundsToViewport(DEFAULT_FIELD, bounds, SIZE);
  for (const point of Object.values(bases)) {
    const screen = worldToScreen(DEFAULT_FIELD, point, SIZE, viewport);
    assert.ok(screen.x >= -1 && screen.x <= SIZE.width + 1, `screen x ${screen.x}`);
    assert.ok(screen.y >= -1 && screen.y <= SIZE.height + 1, `screen y ${screen.y}`);
  }
});

test('UI 变换：尺寸变化保持世界中心', () => {
  const viewport = { zoom: 2.2, panX: 60, panY: -40 };
  const oldCenter = screenToWorld(DEFAULT_FIELD, { x: SIZE.width / 2, y: SIZE.height / 2 }, SIZE, viewport);
  const next = { width: 520, height: 900 };
  const adjusted = adjustViewportForResize(DEFAULT_FIELD, viewport, SIZE, next);
  const newCenter = screenToWorld(DEFAULT_FIELD, { x: next.width / 2, y: next.height / 2 }, next, adjusted);
  assert.ok(Math.abs(oldCenter.x - newCenter.x) < 1e-6, `x ${oldCenter.x} vs ${newCenter.x}`);
  assert.ok(Math.abs(oldCenter.y - newCenter.y) < 1e-6, `y ${oldCenter.y} vs ${newCenter.y}`);
  assert.equal(adjusted.zoom, viewport.zoom);
});
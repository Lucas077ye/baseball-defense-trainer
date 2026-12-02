// 路径上的垒包命中（叶子模块，供 advance / timeline / runnerControl 共用）
import { baseCoordinates, distance, type FieldGeometry, type Vec2 } from '../domain/geometry';
import type { ArcPath } from './path';

export type RunnerBaseName = 'home' | 'first' | 'second' | 'third';

export interface BaseHit {
  readonly base: RunnerBaseName;
  readonly progress: number;
}

const HIT_TOLERANCE = 1e-6;
const PROGRESS_TOLERANCE = 1e-9;
const SAMPLES = 1024;

/** 路径上经过的垒包（按弧长升序）。用于"下一垒"与合法换线判断。 */
export function basesOnPath(path: ArcPath, field: FieldGeometry): BaseHit[] {
  const bases = baseCoordinates(field);
  const hits: BaseHit[] = [];
  for (const [base, point] of Object.entries(bases) as [RunnerBaseName, Vec2][]) {
    const hit = closestProgress(path, point);
    if (hit.distance <= HIT_TOLERANCE) hits.push({ base, progress: hit.progress });
  }
  hits.sort((left, right) => left.progress - right.progress);
  return hits.filter(
    (hit, index) =>
      index === 0 || Math.abs(hit.progress - hits[index - 1].progress) > PROGRESS_TOLERANCE,
  );
}

export function closestProgress(path: ArcPath, point: Vec2): { progress: number; distance: number } {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  const step = path.length / SAMPLES;
  for (let index = 0; index <= SAMPLES; index += 1) {
    const progress = step * index;
    const current = distance(path.pointAt(progress), point);
    if (current < bestDistance) {
      bestDistance = current;
      best = progress;
    }
  }
  let left = Math.max(0, best - step);
  let right = Math.min(path.length, best + step);
  for (let iteration = 0; iteration < 80; iteration += 1) {
    const m1 = left + (right - left) / 3;
    const m2 = right - (right - left) / 3;
    if (distance(path.pointAt(m1), point) < distance(path.pointAt(m2), point)) right = m2;
    else left = m1;
  }
  const progress = (left + right) / 2;
  return { progress, distance: distance(path.pointAt(progress), point) };
}

import { BASE_COORDS, POSITION_COORDS, POSITIONS } from '../constants';
import type { BaseId, FieldNode, PositionId } from '../types';
import { FEET_PER_UNIT } from './config';

export function nodeCoords(node: FieldNode): [number, number] {
  if (node === 'home' || node === 'first' || node === 'second' || node === 'third') {
    return BASE_COORDS[node as BaseId];
  }
  return POSITION_COORDS[node as PositionId];
}

export function distUnits(a: FieldNode, b: FieldNode): number {
  const [ax, ay] = nodeCoords(a);
  const [bx, by] = nodeCoords(b);
  return Math.hypot(ax - bx, ay - by);
}

export function distFeet(a: FieldNode, b: FieldNode): number {
  return distUnits(a, b) * FEET_PER_UNIT;
}

export function nearestFielder(node: FieldNode, exclude?: PositionId): PositionId {
  let best: PositionId = 'P';
  let bestD = Infinity;
  for (const p of POSITIONS) {
    if (p.id === exclude) continue;
    const d = distUnits(node, p.id);
    if (d < bestD) {
      bestD = d;
      best = p.id;
    }
  }
  return best;
}

// 完整状态序列化（M4-B）：显式 encode/decode，ArcPath 用描述重建。
//
// 约束：
//   · 只保存可序列化字段；ArcPath 不直接 JSON.parse，必须经 pathFromDescriptor 重建；
//   · 先全量校验再返回；未知 schema / 不兼容 engine / 缺字段 / 重复 id / 非有限数一律拒绝；
//   · 拒绝 __proto__ / constructor / prototype 等原型污染字段；
//   · 上限：10 MB、嵌套 64 层、数组 5000、字符串 1 MB。

import {
  hermitePath,
  linePath,
  polylinePath,
  type ArcPath,
  type PathDescriptor,
} from '../simulation/path';
import type { AdvanceState, RunnerBody, TraveledSegment } from '../simulation/advance';
import { validateState } from './validateState';

export const SCHEMA_VERSION = 2;
export const ENGINE_VERSION = '0.1.0-b';

export interface StateBundle {
  readonly schemaVersion: number;
  readonly engineVersion: string;
  readonly state: unknown;
}

export interface EncodeOptions {
  readonly engineVersion?: string;
}

export function encodeState(state: AdvanceState, options: EncodeOptions = {}): StateBundle {
  return {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: options.engineVersion ?? ENGINE_VERSION,
    state: encodeStateValue(state),
  };
}

export function decodeState(bundle: unknown): AdvanceState {
  validateBundle(bundle);
  const raw = (bundle as StateBundle).state as EncodedAdvanceState;
  return decodeStateValue(raw);
}

// ---------------------------------------------------------------- path

export function pathFromDescriptor(descriptor: PathDescriptor): ArcPath {
  validatePathShape(descriptor);
  switch (descriptor.kind) {
    case 'line':
      return linePath(descriptor.from, descriptor.to);
    case 'polyline':
      return polylinePath(descriptor.points);
    case 'hermite':
      if (!Number.isInteger(descriptor.samples) || descriptor.samples < 2 || descriptor.samples > 4096) {
        throw new RangeError('hermite.samples 超出 2–4096');
      }
      return hermitePath(
        descriptor.from,
        descriptor.to,
        descriptor.fromTangent,
        descriptor.toTangent,
        descriptor.samples,
      );
    case 'composite':
      return concatPaths(descriptor.parts.map(pathFromDescriptor));
    case 'reverse':
      return reversePath(
        descriptor.segments.map((segment) => ({
          path: pathFromDescriptor(segment.descriptor),
          from: segment.from,
          to: segment.to,
        })),
      );
    default:
      throw new RangeError('未知路线类型：' + String((descriptor as { kind?: string }).kind));
  }
}

function validatePathShape(descriptor: PathDescriptor): void {
  if (descriptor === null || typeof descriptor !== 'object') throw new RangeError('路线描述不是对象');
  switch (descriptor.kind) {
    case 'line':
      finitePoint(descriptor.from, 'line.from');
      finitePoint(descriptor.to, 'line.to');
      return;
    case 'polyline':
      if (!Array.isArray(descriptor.points) || descriptor.points.length < 2) {
        throw new RangeError('polyline 至少 2 个点');
      }
      for (const point of descriptor.points) finitePoint(point, 'polyline.points[]');
      return;
    case 'hermite':
      if (!Number.isInteger(descriptor.samples) || descriptor.samples < 2 || descriptor.samples > 4096) {
        throw new RangeError('hermite.samples 超出 2–4096');
      }
      finitePoint(descriptor.from, 'hermite.from');
      finitePoint(descriptor.to, 'hermite.to');
      return;
    case 'composite': {
      if (!Array.isArray(descriptor.parts) || descriptor.parts.length === 0) {
        throw new RangeError('composite 不能为空');
      }
      const parts = descriptor.parts.map(pathFromDescriptor);
      for (let index = 1; index < parts.length; index += 1) {
        const end = parts[index - 1].pointAt(parts[index - 1].length);
        const start = parts[index].pointAt(0);
        if (Math.hypot(end.x - start.x, end.y - start.y) > 1e-6) {
          throw new RangeError(`composite.parts[${index}] 与上一段端点不连续`);
        }
      }
      return;
    }
    case 'reverse': {
      if (!Array.isArray(descriptor.segments) || descriptor.segments.length === 0) {
        throw new RangeError('reverse 不能为空');
      }
      const parts = descriptor.segments.map((segment) => {
        const path = pathFromDescriptor(segment.descriptor);
        const from = Number(segment.from);
        const to = Number(segment.to);
        if (!Number.isFinite(from) || !Number.isFinite(to)) throw new RangeError('reverse 区间非有限');
        if (from < -1e-9 || to < -1e-9 || from > path.length + 1e-6 || to > path.length + 1e-6) {
          throw new RangeError('reverse 区间超出原路径');
        }
        if (Math.abs(to - from) <= 1e-12) throw new RangeError('reverse 段区间为空');
        return { path, from, to };
      });
      for (let index = 1; index < parts.length; index += 1) {
        const previous = parts[index - 1];
        const current = parts[index];
        const end = previous.path.pointAt(previous.from);
        const start = current.path.pointAt(current.to);
        if (Math.hypot(end.x - start.x, end.y - start.y) > 1e-6) {
          throw new RangeError(`reverse.segments[${index}] 拼接不连续`);
        }
      }
      return;
    }
    default:
      throw new RangeError('未知路线类型：' + String((descriptor as { kind?: string }).kind));
  }
}

function finitePoint(value: unknown, label: string): void {
  if (value === null || typeof value !== 'object') throw new RangeError(label + ' 不是点');
  const point = value as { x?: unknown; y?: unknown };
  if (typeof point.x !== 'number' || !Number.isFinite(point.x)) throw new RangeError(label + '.x 非法');
  if (typeof point.y !== 'number' || !Number.isFinite(point.y)) throw new RangeError(label + '.y 非法');
}
function concatPaths(parts: readonly ArcPath[]): ArcPath {
  if (parts.length === 0) throw new RangeError('composite 不能为空');
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const find = (progress: number): { part: ArcPath; offset: number } => {
    let remaining = Math.min(Math.max(0, progress), length);
    for (const part of parts) {
      if (remaining <= part.length + 1e-12) return { part, offset: remaining };
      remaining -= part.length;
    }
    const last = parts[parts.length - 1];
    return { part: last, offset: last.length };
  };
  return {
    length,
    descriptor: { kind: 'composite', parts: parts.map((part) => part.descriptor) },
    pointAt: (progress: number) => {
      const { part, offset } = find(progress);
      return part.pointAt(offset);
    },
    tangentAt: (progress: number) => {
      const { part, offset } = find(progress);
      return part.tangentAt(offset);
    },
  };
}

function reversePath(parts: readonly { path: ArcPath; from: number; to: number }[]): ArcPath {
  if (parts.length === 0) throw new RangeError('reverse 不能为空');
  const length = parts.reduce((sum, part) => sum + Math.abs(part.to - part.from), 0);
  const ordered = parts;
  const find = (progress: number): { part: (typeof ordered)[number]; offset: number } => {
    let remaining = Math.min(Math.max(0, progress), length);
    for (const part of ordered) {
      const partLength = Math.abs(part.to - part.from);
      if (remaining <= partLength + 1e-12) return { part, offset: remaining };
      remaining -= partLength;
    }
    const last = ordered[ordered.length - 1];
    return { part: last, offset: Math.abs(last.to - last.from) };
  };
  return {
    length,
    descriptor: {
      kind: 'reverse',
      segments: parts.map((part) => ({
        descriptor: part.path.descriptor,
        from: part.from,
        to: part.to,
      })),
    },
    pointAt: (progress: number) => {
      const { part, offset } = find(progress);
      const direction = part.to >= part.from ? 1 : -1;
      return part.path.pointAt(part.to - direction * offset);
    },
    tangentAt: (progress: number) => {
      const { part, offset } = find(progress);
      const direction = part.to >= part.from ? 1 : -1;
      const forward = part.path.tangentAt(part.to - direction * offset);
      return { x: -forward.x * direction, y: -forward.y * direction };
    },
  };
}

// ---------------------------------------------------------------- encode

interface EncodedAdvanceState extends Record<string, unknown> {
  runners: EncodedRunner[];
}

interface EncodedRunner extends Record<string, unknown> {
  path: PathDescriptor;
  traveledSegments: EncodedSegment[];
  rollback: EncodedSegment[];
  returnChain: EncodedSegment[] | null;
}

interface EncodedSegment {
  stageCommandId: string;
  path: PathDescriptor;
  fromProgress: number;
  toProgress: number;
}

function encodeStateValue(state: AdvanceState): EncodedAdvanceState {
  const runners = state.runners.map((runner) => encodeRunner(runner));
  const outRunners = (state.outRunners ?? []).map((record) => ({
    ...record,
    runner: encodeRunner(record.runner),
  }));
  const plain = JSON.parse(
    JSON.stringify(state, (_key, value: unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new RangeError('存档包含非有限数字');
      }
      return value;
    }),
  ) as Record<string, unknown>;
  return { ...plain, runners, outRunners } as EncodedAdvanceState;
}

function encodeRunner(runner: RunnerBody): EncodedRunner {
  return {
    ...JSON.parse(JSON.stringify(runner)) as Record<string, unknown>,
    path: runner.path.descriptor,
    traveledSegments: runner.traveledSegments.map(encodeSegment),
    rollback: runner.rollback.map(encodeSegment),
    returnChain: runner.returnChain ? runner.returnChain.map(encodeSegment) : null,
  } as EncodedRunner;
}

function encodeSegment(segment: TraveledSegment): EncodedSegment {
  return {
    stageCommandId: segment.stageCommandId,
    path: segment.path.descriptor,
    fromProgress: segment.fromProgress,
    toProgress: segment.toProgress,
  };
}

// ---------------------------------------------------------------- decode

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function validateBundle(bundle: unknown): void {
  if (bundle === null || typeof bundle !== 'object') throw new RangeError('存档不是对象');
  const record = bundle as Record<string, unknown>;
  if (record.schemaVersion !== SCHEMA_VERSION) {
    throw new RangeError(`未知 schemaVersion：${String(record.schemaVersion)}`);
  }
  if (typeof record.engineVersion !== 'string') throw new RangeError('engineVersion 必须是字符串');
  if (record.engineVersion !== ENGINE_VERSION) {
    throw new RangeError(`引擎版本不兼容（只读）：${record.engineVersion} ≠ ${ENGINE_VERSION}`);
  }
  if (record.state === undefined) throw new RangeError('存档缺少 state');
}

function decodeStateValue(raw: unknown): AdvanceState {
  guardValue(raw, 0, new Set());
  if (raw === null || typeof raw !== 'object') throw new RangeError('state 不是对象');
  const record = raw as Record<string, unknown>;
  for (const key of ['time', 'field', 'runners', 'fielders', 'commandLog', 'reportedEvents']) {
    if (!(key in record)) throw new RangeError(`state 缺少字段：${key}`);
  }
  const runners = asArray(record.runners, 'runners').map(decodeRunner);
  const fielders = asArray(record.fielders, 'fielders');
  const ids = new Set<string>();
  for (const item of [...runners, ...(fielders as { id?: string }[])]) {
    const id = item.id;
    if (typeof id !== 'string' || id.length === 0) throw new RangeError('实体 id 非法');
    if (ids.has(id)) throw new RangeError(`重复实体 id：${id}`);
    ids.add(id);
  }
  const positions = new Set<string>();
  for (const fielder of fielders as { position?: string; id: string }[]) {
    if (fielder.position !== undefined) {
      if (positions.has(fielder.position)) throw new RangeError(`重复守备位置：${fielder.position}`);
      positions.add(fielder.position);
    }
  }
  const outRunners = asArray(record.outRunners ?? [], 'outRunners').map((item) => {
    const out = item as Record<string, unknown>;
    return { ...out, runner: decodeRunner(out.runner) };
  });
  const state = { ...record, runners, fielders, outRunners } as unknown as AdvanceState;
  validateReferences(state);
  return validateState(state);
}

function decodeRunner(raw: unknown): RunnerBody {
  if (raw === null || typeof raw !== 'object') throw new RangeError('跑者不是对象');
  const record = raw as Record<string, unknown>;
  const path = pathFromDescriptor(asDescriptor(record.path));
  if (!('rollback' in record)) throw new RangeError('跑者缺少 rollback 字段');
  if (!('returnChain' in record)) throw new RangeError('跑者缺少 returnChain 字段');
  const traveledSegments = asArray(record.traveledSegments, 'traveledSegments').map((item) =>
    decodeSegment(item, path),
  );
  const rollback = asArray(record.rollback, 'rollback').map((item) => decodeSegment(item, path));
  const returnChain =
    record.returnChain === null
      ? null
      : asArray(record.returnChain, 'returnChain').map((item) => decodeSegment(item, path));
  return { ...record, path, traveledSegments, rollback, returnChain } as unknown as RunnerBody;
}

function decodeSegment(raw: unknown, fallback: ArcPath): TraveledSegment {
  if (raw === null || typeof raw !== 'object') throw new RangeError('已走片段不是对象');
  const record = raw as Record<string, unknown>;
  const path = record.path === undefined ? fallback : pathFromDescriptor(asDescriptor(record.path));
  const fromProgress = requireNumber(record.fromProgress, 'fromProgress');
  const toProgress = requireNumber(record.toProgress, 'toProgress');
  if (fromProgress < -1e-9 || toProgress < -1e-9) throw new RangeError('片段进度不能为负');
  if (fromProgress > path.length + 1e-6 || toProgress > path.length + 1e-6) {
    throw new RangeError('片段进度超出路线长度');
  }
  if (typeof record.stageCommandId !== 'string') throw new RangeError('片段缺少 stageCommandId');
  return { stageCommandId: record.stageCommandId, path, fromProgress, toProgress };
}

function validateReferences(state: AdvanceState): void {
  const fielderIds = new Set(state.fielders.map((fielder) => fielder.id));
  if (state.ballOwner !== null && !fielderIds.has(state.ballOwner)) {
    throw new RangeError(`持球者不存在：${state.ballOwner}`);
  }
  if (state.throw) {
    if (!fielderIds.has(state.throw.throwerId) || !fielderIds.has(state.throw.receiverId)) {
      throw new RangeError('传球参与者不存在');
    }
  }
  if (state.pitch) {
    if (!fielderIds.has(state.pitch.pitcherId) || !fielderIds.has(state.pitch.catcherId)) {
      throw new RangeError('投球参与者不存在');
    }
  }
  if (state.recovery && !fielderIds.has(state.recovery.handlerId)) {
    throw new RangeError('恢复处理者不存在');
  }
}

// ---------------------------------------------------------------- guards

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_ARRAY = 5000;
const MAX_STRING = 1024 * 1024;

function guardValue(value: unknown, depth: number, seen: Set<object>): void {
  if (depth > MAX_DEPTH) throw new RangeError('存档嵌套过深');
  if (typeof value === 'string') {
    if (value.length > MAX_STRING) throw new RangeError('存档字符串过大');
    if (JSON.stringify(value).length > MAX_BYTES) throw new RangeError('存档过大');
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError('存档包含非有限数字');
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) throw new RangeError('存档包含循环引用');
  seen.add(value);
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) throw new RangeError('存档数组过大');
    for (const item of value) guardValue(item, depth + 1, seen);
    seen.delete(value);
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new RangeError('存档包含非法字段：' + key);
    guardValue((value as Record<string, unknown>)[key], depth + 1, seen);
  }
  seen.delete(value);
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new RangeError(`${label} 必须是数组`);
  if (value.length > MAX_ARRAY) throw new RangeError(`${label} 过大`);
  return value;
}

function asDescriptor(value: unknown): PathDescriptor {
  if (value === null || typeof value !== 'object') throw new RangeError('路线描述不是对象');
  return value as PathDescriptor;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} 必须是有限数字`);
  }
  return value;
}

export function encodeBundleJson(bundle: StateBundle): string {
  const text = JSON.stringify(bundle, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new RangeError('存档包含非有限数字');
    }
    return value;
  });
  if (text.length > MAX_BYTES) throw new RangeError('存档超过 10 MB 上限');
  return text;
}

export function decodeBundleJson(text: string): AdvanceState {
  if (text.length > MAX_BYTES) throw new RangeError('存档超过 10 MB 上限');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new RangeError('存档不是合法 JSON');
  }
  return decodeState(parsed);
}

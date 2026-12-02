// 事件队列（docs/SIMULATION.md §4）
//
// 同一时刻（相差 ≤ 1e-6 s）的事件同批显示；批内先登记球场边界与触地，
// 再判断接球候选与处理完成，最后登记传球完成与跑者到垒。
// 已消费的事件不能再次触发，避免在暂停点反复弹出零时间同一个机会。

import { TIME_EPSILON_SECONDS } from './clock';
import { requireFinite } from '../domain/units';

export type SimEventType =
  | 'boundary'
  | 'touch'
  | 'catch-candidate'
  | 'handling-complete'
  | 'throw-complete'
  | 'runner-arrival';

/** 批内处理顺序：数值小的先处理。 */
export const EVENT_PRIORITY: Record<SimEventType, number> = {
  boundary: 0,
  touch: 1,
  'catch-candidate': 2,
  'handling-complete': 3,
  'throw-complete': 4,
  'runner-arrival': 5,
};

export interface SimEvent {
  readonly id: string;
  readonly type: SimEventType;
  /** 模拟时刻（s）。 */
  readonly simTime: number;
  /** 相关对象 id（球、守备、跑者、传球段等）。 */
  readonly entityIds?: readonly string[];
  readonly payload?: unknown;
  /** 产生该事件的命令 id，用于回放定位。 */
  readonly commandId?: string;
}

export interface EventQueue {
  readonly events: readonly SimEvent[];
  /** 已消费事件 id，按消费顺序记录，可直接序列化进快照。 */
  readonly consumed: readonly string[];
}

export interface SimEventBatch {
  readonly simTime: number;
  readonly events: readonly SimEvent[];
}

export function createEventQueue(
  events: readonly SimEvent[] = [],
  consumed: readonly string[] = [],
): EventQueue {
  return { events: [...events], consumed: [...consumed] };
}

export function scheduleEvent(queue: EventQueue, event: SimEvent): EventQueue {
  const simTime = requireFinite(event.simTime, '事件时刻');
  if (!(simTime >= 0)) {
    throw new RangeError(`事件时刻不能为负，收到 ${simTime}`);
  }
  if (queue.events.some((existing) => existing.id === event.id)) {
    throw new RangeError(`事件 id 重复：${event.id}`);
  }
  return { events: [...queue.events, { ...event, simTime }], consumed: [...queue.consumed] };
}

export function cancelEvent(queue: EventQueue, id: string): EventQueue {
  return {
    events: queue.events.filter((event) => event.id !== id),
    consumed: queue.consumed.filter((consumedId) => consumedId !== id),
  };
}

export function pendingEvents(queue: EventQueue): readonly SimEvent[] {
  const consumed = new Set(queue.consumed);
  return queue.events.filter((event) => !consumed.has(event.id));
}

export function hasPendingEvents(queue: EventQueue): boolean {
  return pendingEvents(queue).length > 0;
}

/**
 * 取下一批事件：最早未消费事件，以及与其相差不超过 1e-6 s 的全部事件。
 * atOrAfter 给定时只考虑该时刻及之后的事件（暂停点继续时避免重放旧事件）。
 */
export function nextEventBatch(
  queue: EventQueue,
  atOrAfter = Number.NEGATIVE_INFINITY,
): SimEventBatch | null {
  const pending = pendingEvents(queue).filter(
    (event) => event.simTime >= atOrAfter - TIME_EPSILON_SECONDS,
  );
  if (pending.length === 0) return null;

  let earliest = Number.POSITIVE_INFINITY;
  for (const event of pending) {
    if (event.simTime < earliest) earliest = event.simTime;
  }

  const batch = pending
    .filter((event) => Math.abs(event.simTime - earliest) <= TIME_EPSILON_SECONDS)
    .sort((a, b) => {
      const priority = EVENT_PRIORITY[a.type] - EVENT_PRIORITY[b.type];
      if (priority !== 0) return priority;
      if (a.simTime !== b.simTime) return a.simTime - b.simTime;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  return { simTime: earliest, events: batch };
}

export function consumeBatch(queue: EventQueue, batch: SimEventBatch): EventQueue {
  const consumed = [...queue.consumed];
  const known = new Set(consumed);
  for (const event of batch.events) {
    if (!known.has(event.id)) {
      consumed.push(event.id);
      known.add(event.id);
    }
  }
  return { events: [...queue.events], consumed };
}

export function consumeEvent(queue: EventQueue, id: string): EventQueue {
  if (queue.consumed.includes(id)) return queue;
  return { events: [...queue.events], consumed: [...queue.consumed, id] };
}

/** 消费全部当前可见事件（例如整段快进到某时刻）。 */
export function consumeUntil(queue: EventQueue, time: number): EventQueue {
  const cutoff = requireFinite(time, '截止时刻');
  const consumed = [...queue.consumed];
  const known = new Set(consumed);
  for (const event of queue.events) {
    if (event.simTime <= cutoff + TIME_EPSILON_SECONDS && !known.has(event.id)) {
      consumed.push(event.id);
      known.add(event.id);
    }
  }
  return { events: [...queue.events], consumed };
}

// 共享类型（位置、垒位、球场图示）

export type PositionId = 'P' | 'C' | '1B' | '2B' | '3B' | 'SS' | 'LF' | 'CF' | 'RF';

export type BaseId = 'home' | 'first' | 'second' | 'third';

export type OutCount = 0 | 1 | 2;

export type FieldNode = PositionId | BaseId;

export interface DiagramArrow {
  from: FieldNode;
  to: FieldNode;
  kind: 'throw' | 'run';
  label?: string;
}

/** 图示中的跑者（可静止于垒，也可在垒间推进） */
export interface FieldRunner {
  base?: BaseId;
  from?: BaseId;
  to?: BaseId;
  progress?: number;
  out?: boolean;
  scored?: boolean;
}

export interface DiagramState {
  runners: FieldRunner[];
  /** 球的位置；null 表示球在投手处/未投出 */
  ballAt: FieldNode | null;
  arrows: DiagramArrow[];
  highlight?: PositionId;
  positions?: Partial<Record<PositionId, [number, number]>>;
  label?: string;
}

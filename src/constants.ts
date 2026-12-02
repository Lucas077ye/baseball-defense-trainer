import type { BaseId, PositionId } from './types';

export interface PositionMeta {
  id: PositionId;
  name: string;
  fullName: string;
  desc: string;
}

export const POSITIONS: PositionMeta[] = [
  { id: 'P', name: '投手', fullName: '投手', desc: '投手丘' },
  { id: 'C', name: '捕手', fullName: '捕手', desc: '本垒后方' },
  { id: '1B', name: '一垒手', fullName: '一垒手', desc: '一垒' },
  { id: '2B', name: '二垒手', fullName: '二垒手', desc: '二垒右侧' },
  { id: '3B', name: '三垒手', fullName: '三垒手', desc: '三垒' },
  { id: 'SS', name: '游击手', fullName: '游击手', desc: '二垒左侧' },
  { id: 'LF', name: '左外野手', fullName: '左外野手', desc: '左外野' },
  { id: 'CF', name: '中外野手', fullName: '中外野手', desc: '中外野' },
  { id: 'RF', name: '右外野手', fullName: '右外野手', desc: '右外野' },
];

export const POSITION_NAMES: Record<PositionId, string> = POSITIONS.reduce(
  (acc, p) => {
    acc[p.id] = p.name;
    return acc;
  },
  {} as Record<PositionId, string>,
);

export const BASE_NAMES: Record<BaseId, string> = {
  home: '本垒',
  first: '一垒',
  second: '二垒',
  third: '三垒',
};

export const BASE_LABELS: Record<BaseId, string> = {
  home: '本',
  first: '一',
  second: '二',
  third: '三',
};

export const BASE_ORDER: BaseId[] = ['first', 'second', 'third', 'home'];

/** SVG 球场坐标（viewBox 0 0 400 470，本垒在下方） */
export const BASE_COORDS: Record<BaseId, [number, number]> = {
  home: [200, 415],
  first: [330, 280],
  second: [200, 150],
  third: [70, 280],
};

export const POSITION_COORDS: Record<PositionId, [number, number]> = {
  P: [200, 298],
  C: [200, 438],
  '1B': [344, 262],
  '2B': [230, 166],
  '3B': [60, 290],
  SS: [170, 166],
  LF: [66, 130],
  CF: [200, 86],
  RF: [334, 130],
};

export function basesLabel(bases: BaseId[]): string {
  if (bases.length === 0) return '无人上垒';
  return bases.map((b) => BASE_NAMES[b]).join('、') + '有人';
}

export function outsLabel(outs: number): string {
  return `${outs}出局`;
}

/** 规则要点（用于训练说明，区分规则与球队战术约定） */
export const RULES_NOTES: string[] = [
  '只有被迫进垒的跑者才可通过踩目标垒封杀；封杀关系可能因先发生的出局而解除。',
  '一垒空着、只有二垒或三垒跑者时，不能通过踩三垒或本垒让他们出局。',
  '满垒地滚球时，强迫关系仍在就可踩本垒封杀；先使打者在一垒出局后，本垒不再是封杀点。',
  '一出局完成二垒→一垒双杀，第三出局是打者到一垒前出局，该次进攻回本不计分。',
  '第三出局是封杀、或打者到一垒前出局时不计分；普通触杀作第三出局时，得分取决于先后顺序。',
  '高飞球被接杀后，跑者可在守场员首次触球后离垒推进，不必等接球动作结束；提前离垒涉及返垒与申诉。',
  '两出局时，无论一垒是否有人，未接住的第三好球都可能使打者成为跑者；少于两出局时一垒必须无人。',
  '内野高飞球适用于少于两出局且一二垒有人或满垒、内野手以普通努力可接住的界内高飞球（不含平飞球与短打腾空球），以裁判宣告为准，不自动死球。',
  '接力手由球的位置、传球目标和球队方案决定，不规定所有外野球都传游击。',
  '两出局不意味着任何球都必须传一垒，应选择最稳妥的合法出局点。',
  '不默认所有三垒有人局面都要内野趋前，不默认所有一垒有人局面都能双杀。',
  '需要触杀时，必须留出接球并触杀的时间，不能只比较球和跑者谁先到。',
  '不教无球防守者提前封堵跑者路线。',
];

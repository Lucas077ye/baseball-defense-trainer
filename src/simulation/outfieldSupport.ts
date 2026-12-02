import {vec2,type FieldGeometry} from '../domain/geometry';
/** Shallow-outfield support, not an invented throw through an unrelated base. */
export function outfieldSupportPoint(field:FieldGeometry, position:'LF'|'CF'|'RF') {
 const radius=Math.min(field.outfieldRadius-2,Math.max(field.infieldRadius+5,field.outfieldRadius*.55));
 const angle=(position==='LF'?-25:position==='RF'?25:0)*Math.PI/180;
 return vec2(radius*Math.sin(angle),radius*Math.cos(angle));
}

/** Uncalibrated training motion along path arc length, independent of frame size. */
export interface RunProfile { acceleration:number; deceleration:number; initialSpeed:number; delay:number; brake:boolean }
export function runPreset(batter=false,brake=true):RunProfile {
 return {acceleration:batter?3:5,deceleration:3,initialSpeed:0,delay:batter?.25:0,brake};
}
export function validateRunProfile(p:RunProfile,max:number):void {
 if(!p||![p.acceleration,p.deceleration,p.initialSpeed,p.delay].every(Number.isFinite)||p.acceleration<=0||p.acceleration>20||p.deceleration<=0||p.deceleration>20||p.initialSpeed<0||p.initialSpeed>max||p.delay<0||p.delay>2||typeof p.brake!=='boolean')throw new RangeError('跑垒起减速参数非法');
}
function phases(length:number,max:number,p:RunProfile){
 const L=Math.max(0,length),a=p.acceleration,v0=Math.min(max,p.initialSpeed);
 const d=p.brake?Math.max(p.deceleration,L>0?v0*v0/(2*L):p.deceleration):p.deceleration;
 const peak=Math.min(max,p.brake?Math.sqrt((2*L*a*d+d*v0*v0)/(a+d)):Math.sqrt(v0*v0+2*a*L));
 const da=Math.max(0,(peak*peak-v0*v0)/(2*a)),db=p.brake?peak*peak/(2*d):0,dc=Math.max(0,L-da-db);
 return {L,a,d,v0,peak,da,dc,ta:Math.max(0,(peak-v0)/a),tc:peak>0?dc/peak:0,tb:p.brake?peak/d:0};
}
export function runTimeAt(distance:number,length:number,max:number,p:RunProfile):number {
 if(distance<=0)return 0;const f=phases(length,max,p),x=Math.min(distance,f.L);
 if(x<=f.da)return p.delay+2*x/(f.v0+Math.sqrt(f.v0*f.v0+2*f.a*x));
 if(x<=f.da+f.dc)return p.delay+f.ta+(x-f.da)/f.peak;
 const dx=x-f.da-f.dc;return p.delay+f.ta+f.tc+2*dx/(f.peak+Math.sqrt(Math.max(0,f.peak*f.peak-2*f.d*dx)));
}
export function runDistanceAt(elapsed:number,length:number,max:number,p:RunProfile):number {
 const f=phases(length,max,p),t=Math.max(0,elapsed-p.delay);
 if(t<=f.ta)return Math.min(f.L,f.v0*t+.5*f.a*t*t);
 if(t<=f.ta+f.tc)return Math.min(f.L,f.da+f.peak*(t-f.ta));
 const b=Math.min(f.tb,t-f.ta-f.tc);return Math.min(f.L,f.da+f.dc+f.peak*b-.5*f.d*b*b);
}
export function runSpeedAt(elapsed:number,length:number,max:number,p:RunProfile):number {
 if(elapsed<p.delay||length<=0||elapsed>=runTimeAt(length,length,max,p)-1e-9)return 0;
 const f=phases(length,max,p),t=elapsed-p.delay;
 return t<f.ta?f.v0+f.a*t:t<f.ta+f.tc?f.peak:Math.max(0,f.peak-f.d*(t-f.ta-f.tc));
}

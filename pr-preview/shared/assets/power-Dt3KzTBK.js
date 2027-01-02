import"./app-startup-RpKyZJ01.js";function e(e){return(e?.features??[]).includes(`power`)}var t=3e4,n=1e4;function r(e){return e===`on`?1:2}function i(e,n){let r=e.durationMs??0;return r<=0?n===`on`?700:900:Math.min(t,Math.max(100,Math.round(r)))}function a(e){let t=e/1e3;return t>=10?`${Math.round(t)} s`:`${t.toFixed(1)} s`}function o(e){if(!e)return`Reading…`;switch(e.phase){case 1:return`On`;case 2:return`Turning on…`;case 3:return`Turning off…`;default:return`Off`}}function s(e){return e?.on??!1}function c(e){if(!e)return``;let t=[];return e.phase===0?t.push(`LEDs dark, effect paused. Still connected.`):e.phase===1&&e.effectId&&t.push(`Effect running.`),e.source===2&&t.push(`Last changed by a tap on the lid.`),e.toggleTrigger&&e.source!==2&&t.push(`Tap the lid to toggle.`),t.join(` `)}function l(e,t,n){if(e.style===0)return`Cut (instant)`;let r=a(i(e,t));if(e.style===2){if(!e.effectId)return`Fade · ${r} (no effect stored yet)`;let t=d(e.effectId,n);return`${e.label?`${t} (${e.label})`:t} · ${r}`}return`Fade · ${r}`}var u=`transition:`;function d(e,t){let n=t?.(e);if(n)return n;if(e.startsWith(`transition:`)){let t=_.find(t=>t.id===e);return t?t.name:e.slice(11)}return e}function f(e,t){let n=new TextEncoder;if(n.encode(e).length<=t)return e;let r=``;for(let i of e){if(n.encode(r+i).length>t)break;r+=i}return r}function p(e){let n=e.style===0||e.style===2?e.style:1,r={style:n,durationMs:Math.min(t,Math.max(100,Math.round(e.durationMs)))};return n===2&&(e.label&&(r.label=f(e.label,32)),e.uniforms&&e.uniforms.length>0&&(r.uniforms=e.uniforms.slice(0,8))),r}function m(e,t){let n=e?t===`on`?e.onTransition:e.offTransition:null;if(!n)return{style:1,durationMs:t===`on`?700:900};let r={style:n.style,durationMs:i(n,t)};return n.effectId&&(r.effectId=n.effectId),n.label&&(r.label=n.label),r}function h(e,t){let n=[];for(let r of e){let e=t.find(e=>e.name===r.uniform);if(!e)continue;let i=r.value.slice(0,Math.max(1,e.width));for(let t=0;t<i.length;t+=4)n.push({slot:e.slot+t,value:i.slice(t,t+4)})}return n.length<=8?n:null}var g=[{value:0,label:`Restore the last state`,hint:`Comes back on if it was on when it lost power.`},{value:1,label:`Always on`,hint:`Lights up whenever it gets power, e.g. from a wall switch.`},{value:2,label:`Always off`,hint:`Stays dark after power returns until you turn it on.`}],_=[{id:`${u}bloom`,name:`Bloom`,description:`Light grows out from the centre (on) and shrinks back into it (off).`,source:`uniform float power : 0.0 .. 1.0 = 1.0;
uniform vec3 tint : color = 1.0, 0.62, 0.28;
uniform float edge : 0.05 .. 0.6 = 0.25;

vec3 shade(Led led) {
  float d = length(led.uv - vec2(0.5, 0.5)) * 1.42;
  float r = power * (1.0 + edge);
  float lit = 1.0 - smoothstep(r - edge, r, d);
  return tint * lit * (0.35 + 0.65 * power);
}
`},{id:`${u}sparkle`,name:`Sparkle`,description:`LEDs twinkle on one by one (on) or drop out in sparkles (off).`,source:`uniform float power : 0.0 .. 1.0 = 1.0;
uniform vec3 tint : color = 0.85, 0.9, 1.0;
uniform float twinkle : 0.0 .. 10.0 = 4.0;
state float ph;

void update() { ph = fract(ph + dt * twinkle * 0.25); }

vec3 shade(Led led) {
  float h = hash(float(led.idx));
  float on = step(h, power);
  float tw = 0.65 + 0.35 * sin((ph + h) * 6.2832);
  return tint * on * tw;
}
`},{id:`${u}wipe`,name:`Wipe up`,description:`Light fills the lamp from the bottom up (on) and drains down (off).`,source:`uniform float power : 0.0 .. 1.0 = 1.0;
uniform vec3 tint : color = 1.0, 0.75, 0.45;
uniform float soft : 0.02 .. 0.5 = 0.12;

vec3 shade(Led led) {
  float h = power * (1.0 + soft);
  float lit = 1.0 - smoothstep(h - soft, h, led.uv.y);
  return tint * lit;
}
`}];function v(e,t,n){let r=new Set(e.filter(e=>!t.includes(e)));return n>=0&&r.add(n),[...r].sort((e,t)=>e-t)}function y(e){return e.includes(3)?3:e[0]??null}function b(e){if(!e)return`Waiting for the lamp…`;if(!e.toggleTrigger)return`No sensor toggles the lamp yet.`;let t=e.triggerCount===1?`1 tap`:`${e.triggerCount} taps`;return`"${e.toggleTrigger}" toggles the lamp · ${t} since boot`}var x=class{last=null;bumped(e){if(e==null||!Number.isFinite(e))return!1;let t=this.last!==null&&e>this.last;return this.last=e,t}},S=`TTP223 board: VCC to 3V3 (not 5V: I/O would then swing to 5 V), GND to GND, I/O to the GPIO below. Don't touch the lid for about 1 s after the lamp powers up: the board calibrates then.`,C=[{a:0,b:0,mode:`Momentary`,activeLow:!1,recommended:!0},{a:0,b:1,mode:`Toggle (self-lock)`,activeLow:!1,recommended:!1},{a:1,b:0,mode:`Momentary`,activeLow:!0,recommended:!1},{a:1,b:1,mode:`Toggle (self-lock)`,activeLow:!0,recommended:!1}],w=[`As shipped both pads are open: momentary, active-high. That's the setting to use.`,`A toggle (self-lock) board still works, but momentary is simpler: open pad B if it's bridged.`,`No magnifier? Meter I/O against GND: about 0 V idle and 3.3 V while you touch the pad = momentary, active-high.`];export{b as S,y as _,w as a,p as b,m as c,i as d,a as f,r as g,o as h,_ as i,e as l,c as m,x as n,C as o,h as p,n as r,S as s,g as t,d as u,s as v,l as x,v as y};
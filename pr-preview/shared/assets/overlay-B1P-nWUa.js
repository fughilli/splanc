var e=!1;function t(){if(e||typeof document>`u`)return;e=!0;let t=document.createElement(`style`);t.textContent=o,document.head.appendChild(t)}var n=12,r=6,i=class{scrim;highlight;bubble;view=null;onResize=()=>this.reposition();constructor(){t(),this.scrim=document.createElement(`div`),this.scrim.className=`tour-scrim`,this.scrim.addEventListener(`click`,e=>{e.target===this.scrim&&this.view?.onNext()}),this.highlight=document.createElement(`div`),this.highlight.className=`tour-highlight`,this.bubble=document.createElement(`div`),this.bubble.className=`tour-bubble`,this.bubble.setAttribute(`role`,`dialog`),this.bubble.setAttribute(`aria-live`,`polite`),document.body.append(this.scrim,this.highlight,this.bubble),window.addEventListener(`resize`,this.onResize,{passive:!0}),window.addEventListener(`scroll`,this.onResize,{passive:!0,capture:!0}),document.addEventListener(`keydown`,this.onKey)}onKey=e=>{this.view&&(e.key===`Escape`?this.view.onSkip():e.key===`ArrowRight`||e.key===`Enter`?this.view.onNext():e.key===`ArrowLeft`&&this.view.onBack())};render(e){this.view=e,this.bubble.replaceChildren(...this.buildBubble(e)),this.reposition()}buildBubble(e){let t=document.createElement(`div`);t.className=`tour-bubble-head`;let n=document.createElement(`h2`);n.className=`tour-bubble-title`,n.textContent=e.title;let r=document.createElement(`span`);r.className=`tour-bubble-count`,r.textContent=`${e.index} / ${e.total}`,t.append(n,r);let i=document.createElement(`p`);i.className=`tour-bubble-body`,i.textContent=e.body;let o=document.createElement(`div`);o.className=`tour-bubble-actions`;let s=a(e.isLast?`Close`:`Skip`,`tour-btn-quiet`,e.onSkip),c=document.createElement(`div`);c.className=`tour-spacer`;let l=a(`Back`,`tour-btn-quiet`,e.onBack);l.disabled=e.isFirst;let u=a(e.isLast?`Done`:`Next`,`tour-btn-primary`,e.onNext);return o.append(s,c,l,u),[t,i,o]}reposition(){let e=this.view;if(!e)return;let t=e.target;if(!t||!t.isConnected){this.highlight.style.display=`none`,this.centerBubble();return}let n=t.getBoundingClientRect();if(n.width===0&&n.height===0){this.highlight.style.display=`none`,this.centerBubble();return}this.highlight.style.display=``,this.highlight.style.left=`${n.left-r}px`,this.highlight.style.top=`${n.top-r}px`,this.highlight.style.width=`${n.width+r*2}px`,this.highlight.style.height=`${n.height+r*2}px`,this.placeBubbleNear(n,e.placement??`auto`)}centerBubble(){let e=this.bubble;e.style.left=`50%`,e.style.top=`50%`,e.style.transform=`translate(-50%, -50%)`}placeBubbleNear(e,t){let r=this.bubble;r.style.transform=`none`;let i=r.offsetWidth,a=r.offsetHeight,o=window.innerWidth,s=window.innerHeight,c={top:e.top,bottom:s-e.bottom,left:e.left,right:o-e.right},l=t;l===`auto`&&(l=c.bottom>=a+n?`bottom`:c.top>=a+n?`top`:`bottom`),l===`bottom`&&c.bottom<a+n&&c.top>=a+n&&(l=`top`),l===`top`&&c.top<a+n&&c.bottom>=a+n&&(l=`bottom`),l===`right`&&c.right<i+n&&c.left>=i+n&&(l=`left`),l===`left`&&c.left<i+n&&c.right>=i+n&&(l=`right`);let u,d;l===`bottom`?(d=e.bottom+n,u=e.left+e.width/2-i/2):l===`top`?(d=e.top-n-a,u=e.left+e.width/2-i/2):l===`right`?(u=e.right+n,d=e.top+e.height/2-a/2):(u=e.left-n-i,d=e.top+e.height/2-a/2),u=Math.max(8,Math.min(u,o-i-8)),d=Math.max(8,Math.min(d,s-a-8)),r.style.left=`${u}px`,r.style.top=`${d}px`}destroy(){this.view=null,window.removeEventListener(`resize`,this.onResize),window.removeEventListener(`scroll`,this.onResize,{capture:!0}),document.removeEventListener(`keydown`,this.onKey),this.scrim.remove(),this.highlight.remove(),this.bubble.remove()}};function a(e,t,n){let r=document.createElement(`button`);return r.type=`button`,r.className=`tour-btn ${t}`,r.textContent=e,r.addEventListener(`click`,n),r}var o=`
.tour-scrim {
  position: fixed;
  inset: 0;
  z-index: 400;
  background: transparent;
}
.tour-highlight {
  position: fixed;
  z-index: 401;
  border-radius: var(--r-ctrl);
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.62), 0 0 0 2px var(--accent);
  pointer-events: none;
  transition: left 0.22s ease, top 0.22s ease, width 0.22s ease, height 0.22s ease;
}
/* Centered (targetless) steps: no cutout, so dim the whole screen via the scrim. */
.tour-scrim:has(~ .tour-highlight[style*="display: none"]) { background: rgba(0, 0, 0, 0.62); }
.tour-bubble {
  position: fixed;
  z-index: 402;
  width: min(340px, calc(100vw - 32px));
  box-sizing: border-box;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  padding: var(--sp-4);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
  transition: left 0.2s ease, top 0.2s ease;
}
.tour-bubble-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--sp-3);
  margin-bottom: var(--sp-2);
}
.tour-bubble-title { font-size: var(--f-title); margin: 0; }
.tour-bubble-count { font-size: var(--f-caption); color: var(--text-dim); flex: none; }
.tour-bubble-body { margin: 0 0 var(--sp-4); color: var(--text); line-height: 1.5; }
.tour-bubble-actions { display: flex; align-items: center; gap: var(--sp-2); }
.tour-spacer { flex: 1; }
.tour-btn {
  font: inherit;
  font-weight: 600;
  border-radius: var(--r-ctrl);
  padding: var(--sp-2) var(--sp-3);
  cursor: pointer;
  border: 1px solid transparent;
}
.tour-btn:disabled { opacity: 0.4; cursor: default; }
.tour-btn-quiet { background: none; border-color: var(--border); color: var(--text-dim); }
.tour-btn-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent, #fff); }
`;export{i as t};
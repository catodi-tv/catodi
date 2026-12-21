// The tour's layout checks (roadmap W8b.7). COLLECT runs in the page (ES2019: it also runs on the C1's Chromium 79)
// and measures what a person sees; `findings` judges that snapshot and is pure, so bun test plants the bad cases.
// The TV rules (docs/reports/tv-c1-tour.md, "For the designer"): 1920×1080, safe area 96 × 54, text ≥ 22 px.

export const SAFE = { x: 96, y: 54 };
export const MIN_PX = 22;
/** The focus scale-up and ring may reach this far past the safe area: a focused card grows, the box stays put. */
export const SLACK = 8;

export type Box = { x: number; y: number; w: number; h: number };
export type Snapshot = {
  w: number;
  h: number;
  /** The focused element; null when focus is on the body. `top`: nothing covers its centre. */
  focus: { b: Box; top: boolean; label: string } | null;
  /** One entry per line of visible, uncovered text; `n` numbers the text node, so lines of one node never clash. */
  texts: { t: string; b: Box; px: number; n: number }[];
};

/**
 * Evaluated in the page; returns a Snapshot. Text is cut to its scrolling and clipping boxes (a row scrolled under
 * the header is not there). Text under something else is not seen, unless that something is
 * text itself: then the two overlap. Pointer events are switched on everywhere while it measures, so
 * `elementFromPoint` sees text a `pointer-events: none` layer would hide from it (the stage, the OSD). Boxes are in
 * the page's own 1920×1080 pixels, also when a smaller window zooms it (`fitScreen`).
 */
export const COLLECT = `(function(){
var W=innerWidth,H=innerHeight,z=Number(document.documentElement.style.zoom)||1;
var pr=document.body.appendChild(document.createElement("div"));pr.style.cssText="position:absolute;width:1000px";var k=1000/pr.getBoundingClientRect().width;document.body.removeChild(pr);
var st=document.createElement("style");st.textContent="*{pointer-events:auto!important}";document.head.appendChild(st);
function box(r){return {x:Math.round(r.left*k),y:Math.round(r.top*k),w:Math.round(r.width*k),h:Math.round(r.height*k)}}
function own(e){for(var c=e.firstChild;c;c=c.nextSibling)if(c.nodeType===3&&c.nodeValue.trim())return true;return false}
function seen(el,r,text){var x=r.left+r.width/2,y=r.top+r.height/2;if(x<0||y<0||x>=W||y>=H)return false;var hit=document.elementFromPoint(x,y);return !!hit&&(hit===el||el.contains(hit)||hit.contains(el)||(text&&own(hit)))}
function faded(el){for(var e=el;e&&e.nodeType===1;e=e.parentNode){var cs=getComputedStyle(e);if(cs.visibility==="hidden"||Number(cs.opacity)<0.1||cs.display==="none")return true}return false}
function clip(el,q){var l=q.left,t=q.top,r=q.right,b=q.bottom;for(var e=el;e;e=e.parentElement){var cs=getComputedStyle(e);if(cs.overflowX==="visible"&&cs.overflowY==="visible")continue;var c=e.getBoundingClientRect();l=Math.max(l,c.left);t=Math.max(t,c.top);r=Math.min(r,c.right);b=Math.min(b,c.bottom)}return {left:l,top:t,width:r-l,height:b-t}}
var out={w:Math.round(W/z),h:Math.round(H/z),focus:null,texts:[]};
var a=document.activeElement;
if(a&&a!==document.body&&a!==document.documentElement){var r=a.getBoundingClientRect();out.focus={b:box(r),top:r.width>0&&r.height>0&&seen(a,r),label:(a.getAttribute("data-key")||a.textContent||a.tagName).trim().slice(0,60)}}
var tw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,null,false),node,n=0;
while((node=tw.nextNode())){
var s=node.nodeValue.trim(),el=node.parentNode;
if(!s||!el||el.closest("script,style,svg")||faded(el))continue;n++;
var rg=document.createRange();rg.selectNodeContents(node);var rs=rg.getClientRects(),px=parseFloat(getComputedStyle(el).fontSize);
for(var i=0;i<rs.length;i++){var q=clip(el,rs[i]);if(q.width<1||q.height<1||!seen(el,q,true))continue;out.texts.push({t:s.slice(0,40),b:box(q),px:px,n:n})}}
st.parentNode.removeChild(st);
return out})()`;

const inter = (a: Box, b: Box) => ({
  w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
  h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
});

/**
 * What is wrong on the screen, one line each. `focus: false` for screens that hold no focus (the sign-in code, the
 * screensaver). Two lines of text clash when they share more than a third of the lower one's height over 4 px or
 * more: glyph boxes of lines set close together touch by a pixel or two, which nobody sees.
 */
export function findings(s: Snapshot, opts: { focus?: boolean } = {}): string[] {
  const out: string[] = [];
  const f = s.focus;
  if (opts.focus !== false) {
    if (!f) out.push("no focus");
    else {
      const { b } = f;
      if (b.w <= 0 || b.h <= 0 || !f.top) out.push(`focus not visible: ${f.label}`);
      const inside =
        b.x >= SAFE.x - SLACK &&
        b.y >= SAFE.y - SLACK &&
        b.x + b.w <= s.w - SAFE.x + SLACK &&
        b.y + b.h <= s.h - SAFE.y + SLACK;
      if (!inside) out.push(`focus outside the safe area: ${f.label} at ${b.x},${b.y} ${b.w}×${b.h}`);
    }
  }
  const small = new Set<string>();
  for (const t of s.texts) if (t.px < MIN_PX - 0.5) small.add(`text under ${MIN_PX} px: "${t.t}" ${t.px} px`);
  out.push(...small);
  const clash = new Set<string>();
  for (let i = 0; i < s.texts.length; i++)
    for (let j = i + 1; j < s.texts.length; j++) {
      const a = s.texts[i] as Snapshot["texts"][number];
      const b = s.texts[j] as Snapshot["texts"][number];
      if (a.n === b.n) continue;
      const o = inter(a.b, b.b);
      if (o.w > 4 && o.h > Math.min(a.b.h, b.b.h) / 3) clash.add(`text overlaps: "${a.t}" and "${b.t}"`);
    }
  out.push(...clash);
  return out;
}

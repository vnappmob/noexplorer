// What runs inside an HTML page's frame (htmlpage.ts), as text: the frame has no origin, so the app can't
// reach into it. It passes keys and clicked links out, and finds, scrolls, zooms and lays out for paper
// when told. While a page's own scripts are off this is the only script its policy lets run. With them on
// the page could speak in its name, so htmlpage.ts believes little of what it hears then.

export const bridge = (on: boolean) => `(()=>{"use strict";
const ON=${on},up=top,D=document,R=D.documentElement,send=up.postMessage.bind(up),say=m=>send({nx:1,...m},"*");
const num=v=>Number.isFinite(+v)?+v:0,room=()=>Math.max(1,R.scrollHeight-innerHeight),tell=()=>say({k:"at",at:Math.min(1,Math.max(0,scrollY/room()))});
let soon=0;
addEventListener("scroll",()=>{soon||=setTimeout(()=>{soon=0;tell()},30)},{passive:true});
const typing=t=>t instanceof Element&&t.closest("input,textarea,select,[contenteditable]");
addEventListener("keydown",e=>{
  if(ON&&e.defaultPrevented)return;
  const m=e.metaKey||e.ctrlKey,k=e.key,l=k.toLowerCase(),f=typing(e.target);
  if(f&&(!m&&k!=="Escape"&&!/^F\\d/.test(k)||m&&"acvxz".includes(l)))return;
  if(m&&(l==="c"&&String(getSelection())||l==="a"))return;
  if(!m&&!e.altKey&&/^(Arrow|Page|Home|End|Tab|Shift|Enter)/.test(k)&&k!=="Enter")return;
  if(k==="Enter"&&e.target instanceof Element&&e.target.closest("a,button,summary"))return;
  if(m&&/^Arrow(Up|Down)$/.test(k))return;
  if(ON&&!(k==="Escape"||k==="F3"||m&&"fgw+=-0".includes(l)))return;
  e.preventDefault();
  say({k:"key",key:k,code:e.code,metaKey:e.metaKey,ctrlKey:e.ctrlKey,altKey:e.altKey,shiftKey:e.shiftKey,repeat:e.repeat});
});
const link=e=>{
  const a=e.composedPath().find(n=>n instanceof Element&&/^(a|area)$/i.test(n.localName)&&(n.hasAttribute("href")||n.hasAttribute("xlink:href")));
  if(!a||e.defaultPrevented||e.button===2)return;
  const h=(a.getAttribute("href")??a.getAttribute("xlink:href")).trim();
  if(/^javascript:/i.test(h))return;
  e.preventDefault();
  if(h[0]==="#"){
    let n=h.slice(1);try{n=decodeURIComponent(n)}catch{}
    const t=n&&(D.getElementById(n)||D.getElementsByName(n)[0]);
    if(t)t.scrollIntoView();else if(!n||n==="top")scrollTo(0,0);
    return;
  }
  let to=h;try{to=new URL(h,D.baseURI).href}catch{}
  say({k:"link",to,text:(a.textContent||"").trim().replace(/\\s+/g," ").slice(0,80)});
};
addEventListener("click",link);addEventListener("auxclick",link);
addEventListener("mousedown",()=>say({k:"down"}),true);
addEventListener("contextmenu",e=>{if(!typing(e.target)){e.preventDefault();ON||say({k:"menu",x:e.clientX,y:e.clientY})}});
let chose=0;
D.addEventListener("selectionchange",()=>{clearTimeout(chose);chose=setTimeout(()=>say({k:"sel",text:String(getSelection()).slice(0,1e6)}),80)});

/* find */
let hits=[],now=-1;
const HL=globalThis.Highlight,reg=CSS.highlights;
const paint=()=>{
  if(HL&&reg){reg.delete("nx-f");reg.delete("nx-n");if(hits.length)reg.set("nx-f",new HL(...hits));if(hits[now])reg.set("nx-n",new HL(hits[now]))}
  else if(hits[now]){const s=getSelection();s.removeAllRanges();s.addRange(hits[now])}
  say({k:"hits",n:hits.length,at:now});
};
const show=()=>{const r=hits[now];if(!r)return;let b=r.getBoundingClientRect();
  if(b.top<60||b.bottom>innerHeight-20||b.left<0||b.right>innerWidth){r.startContainer.parentElement.scrollIntoView({block:"nearest",inline:"nearest"});b=r.getBoundingClientRect();if(b.top<60||b.bottom>innerHeight-20)scrollBy(0,b.top-innerHeight/2)}};
const find=(q,go)=>{
  hits=[];q=String(q).toLowerCase();
  if(q&&D.body){
    const w=D.createTreeWalker(D.body,NodeFilter.SHOW_TEXT);
    for(let n=w.nextNode();n&&hits.length<1e4;n=w.nextNode()){
      const v=n.nodeValue,t=v.toLowerCase();let i=t.indexOf(q);
      if(i<0||/^(SCRIPT|STYLE|TEXTAREA|TITLE)$/i.test(n.parentElement.tagName)||!n.parentElement.getClientRects().length)continue;
      for(;i>=0&&hits.length<1e4&&i+q.length<=v.length;i=t.indexOf(q,i+q.length)){const r=D.createRange();r.setStart(n,i);r.setEnd(n,i+q.length);hits.push(r)}
    }
  }
  now=hits.length?Math.min(Math.max(now,0),hits.length-1):-1;
  if(go&&hits.length){now=Math.max(0,hits.slice(0,2000).findIndex(r=>r.getBoundingClientRect().bottom>=0));show()}
  paint();
};

/* the page follows what's typed: only what changed is touched, so nothing jumps or loads again */
const same=(a,b)=>a.isEqualNode(b);
const attrs=(a,b)=>{for(const x of[...a.attributes])if(!b.hasAttribute(x.name))a.removeAttribute(x.name);for(const x of b.attributes)if(a.getAttribute(x.name)!==x.value)try{a.setAttribute(x.name,x.value)}catch{}};
const kids=(p,to,from)=>{
  let a=[...p.childNodes].slice(from),b=[...to.childNodes].slice(from);
  while(a.length&&b.length&&same(a[0],b[0])){a.shift();b.shift()}
  let tail=0;while(a.length&&b.length&&same(a.at(-1),b.at(-1))){a.pop();b.pop();tail++}
  const end=p.childNodes[p.childNodes.length-tail]??null;
  for(let i=0;i<Math.max(a.length,b.length);i++){
    const x=a[i],y=b[i];
    if(!y)x.remove();else if(!x)p.insertBefore(D.importNode(y,true),end);
    else if(x.nodeType===1&&y.nodeType===1&&x.localName===y.localName&&x.localName!=="style"){attrs(x,y);kids(x,y,0)}
    else p.replaceChild(D.importNode(y,true),x);
  }
};
const own=()=>D.head.querySelectorAll("[data-nx]").length;

/* paper: one page of it is this frame's height; what would be cut by an edge starts on the next page */
const paper=(h,i)=>{
  R.style.zoom="";R.style.overflow="hidden";
  const s=D.createElement("style");s.textContent="*{print-color-adjust:exact!important;-webkit-print-color-adjust:exact!important;animation:none!important;transition:none!important}html,body{height:auto!important}";D.head.append(s);
  const top=e=>e.getBoundingClientRect().top+scrollY;
  const whole=e=>{const c=getComputedStyle(e);return !/^(block|list-item|table|table-row-group|table-header-group|table-footer-group|flow-root|contents)$/.test(c.display)||![...e.children].some(x=>!/^(inline|none|contents)/.test(getComputedStyle(x).display))};
  let budget=20000;
  const walk=e=>{
    if(budget--<0||!e.getClientRects().length)return;
    const b=e.getBoundingClientRect(),t=b.top+scrollY,edge=(Math.floor((t+.5)/h)+1)*h;
    if(t+b.height<=edge+.5||/^(fixed|absolute)$/.test(getComputedStyle(e).position))return;
    if(b.height<h-8&&whole(e)){
      const g=D.createElement(e.localName==="tr"?"tr":"div");g.style.cssText="display:"+(e.localName==="tr"?"table-row":"block")+";height:"+(edge-t)+"px;border:0;margin:0;padding:0;background:none";
      e.before(g);const off=edge-top(e);if(off>.5)g.style.height=edge-t+off+"px";return;
    }
    for(const c of[...e.children])walk(c);
  };
  if(D.body)walk(D.body);
  const n=Math.max(1,Math.ceil((R.scrollHeight-2)/h));
  if(i){D.body.style.minHeight=n*h+"px";scrollTo(0,i*h)}
  say({k:"paper",n});
};

addEventListener("message",e=>{
  if(e.source!==up||!e.data)return;
  const m=e.data;e.stopImmediatePropagation();
  if(m.do==="zoom"){const at=scrollY/room();R.style.zoom=m.z===1?"":num(m.z);scrollTo(0,at*room())}
  else if(m.do==="by")scrollBy(num(m.x),num(m.y));
  else if(m.do==="to")scrollTo(0,num(m.at)*room());
  else if(m.do==="find")find(m.q,m.go);
  else if(m.do==="step"){if(hits.length){now=(now+num(m.d)+hits.length)%hits.length;show();paint()}}
  else if(m.do==="all")getSelection().selectAllChildren(D.body);
  else if(m.do==="put"){const d=new DOMParser().parseFromString(m.html,"text/html");attrs(R,d.documentElement);if(m.z!==1)R.style.zoom=num(m.z);kids(D.head,d.head,own());attrs(D.body,d.body);kids(D.body,d.body,0);say({k:"put"})}
  else if(m.do==="paper")paper(num(m.h)||1000,num(m.i));
});
D.addEventListener("DOMContentLoaded",()=>say({k:"ready"}));
addEventListener("load",()=>{
  say({k:"load"});
  // Nothing to see: the page draws itself with its scripts.
  const seen=()=>D.body&&(D.body.innerText.trim()||[...D.querySelectorAll("img,svg,video,canvas,input,button,object,hr")].some(x=>{const b=x.getBoundingClientRect();return b.width>2&&b.height>2})||getComputedStyle(D.body).backgroundImage!=="none");
  if(!ON&&!seen())say({k:"blank"});
});
})()`;

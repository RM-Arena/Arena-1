// The WebGL buffer contains the field. The score strip, camera overlays and the
// ceremonies are DOM siblings of it. Mirror just that subtree, never a screen,
// a window, the whole document or a user's other browser tabs.
type LayoutCanvas=HTMLCanvasElement&{layoutSubtree?:boolean};
type LayoutContext=CanvasRenderingContext2D&{drawElementImage?:(el:Element,x:number,y:number,w:number,h:number)=>void};
const skip=[
  'canvas','input','select','textarea','script','iframe','video','object','embed','style','link',
  'button:not(.bc-card)','[role=dialog]','.fullscreen-controls','.viewport-bottom','.runtime-notice',
  '.res-actions','.pilot-grab','.pilot-backdrop','.pilot-panel','.pilot-pick-actions','.pilot-pick-hint',
  '.half-seat','.scene-loading','.oa-warning','.oa-retake','.hl-notice','[data-no-record]'
].join(',');
const cleanStyles=`
  :root{background:none!important;color-scheme:normal!important}
  .viewport.export-view{position:relative!important;inset:auto!important;width:100%!important;height:100%!important;
    margin:0!important;min-height:0!important;max-height:none!important;max-width:none!important;aspect-ratio:auto!important;
    background:transparent!important;overflow:hidden!important;border:0!important;border-radius:0!important;
    box-shadow:none!important;outline:none!important;pointer-events:none!important}
  .viewport.export-view *{cursor:none!important;pointer-events:none!important}
`;
// Chromium 148 can cull a non-animating, transformed subtree when painting
// into a clipped canvas. Keep the static HUD on its own paint layer just like
// the animated ceremony. Apply this only to the private mirror.
const nativeStyles='.viewport.export-view > * {will-change:transform}';

// Capture the game's own CSS once. Never chase cross-origin styles, fonts or
// links: only inline images and local SVG references are needed by the HUD.
function layerStyles(){
  const out:{text:string;classes:string[]|null}[]=[];
  const walk=(rules:CSSRuleList)=>{
    for(const rule of rules){
      if(rule instanceof CSSMediaRule){
        if(matchMedia(rule.conditionText).matches)walk(rule.cssRules);
      }else if(rule instanceof CSSStyleRule){
        // Retain the browser's cascade order. Classes appear progressively
        // as the replay changes phase; no list of ceremony or pilot CSS names
        // needs to stay in sync with React.
        if(/url\(\s*["']?(?:https?:|\/|blob:)/i.test(rule.cssText))continue;
        const classes=Array.from(rule.selectorText.matchAll(/\.([a-zA-Z_][\w-]*)/g),m=>m[1]);
        out.push({text:rule.cssText.replaceAll(':fullscreen','.page-fullscreen'),classes});
      }else if(rule instanceof CSSKeyframesRule)out.push({text:rule.cssText,classes:null});
    }
  };
  for(const sheet of document.styleSheets){
    try{walk(sheet.cssRules);}catch{/* Cross-origin CSS rules cannot be read. */}
  }
  return out;
}

// An SVG image is a document of its own and cannot see the page's web fonts, so the two weights of
// the plate face (under 4 KB together) travel inside it. Native element capture needs none of this.
let faces:Promise<string>|null=null;
const plateFaces=()=>faces??=Promise.all([['700','600 900'],['400','300 500']].map(async([file,weight])=>{
  const response=await fetch(`/assets/fonts/arena-plate-${file}.woff2`);
  if(!response.ok)throw new Error(String(response.status));
  const bytes=new Uint8Array(await response.arrayBuffer());
  return `@font-face{font-family:"Arena Plate";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${btoa(String.fromCharCode(...bytes))}) format("woff2")}\n`;
})).then(list=>list.join(''),()=>'');

const allowedImage=/^data:image\/(?:png|jpeg|webp);base64,/i;

export class RecordingLayers{
  private readonly monitor:MutationObserver;
  private readonly copies=new WeakMap<Node,Node>();
  private readonly view=document.createElement('div');
  private readonly host=document.createElement('div');
  private styles=layerStyles();
  private sheet?:HTMLStyleElement;
  private readonly lifetime=new AbortController();
  private native=false;
  private painted=false;
  private disposed=false;
  private dirty=true;
  private width=0;
  private height=0;
  private next=0;
  private started=0;
  private lastAnimation='';
  private pending=false;
  private revision=0;
  private surface:HTMLCanvasElement|null=null;
  private images=new Map<string,string>();
  private serializer=new XMLSerializer();
  private css='';
  private faces:string|null=null;
  private classes=new Set<string>();
  private keys=new WeakMap<KeyframeEffect,string[]>();
  get mode(){return this.native?'native':this.surface?'svg':this.next===Infinity?'legacy':'loading';}

  constructor(private root:HTMLElement,private canvas:LayoutCanvas){
    this.native='layoutSubtree' in canvas&&typeof (canvas.getContext('2d') as LayoutContext)?.drawElementImage==='function';
    this.copies.set(root,this.view);
    this.syncRoot();
    this.syncChildren(root,this.view);
    this.monitor=new MutationObserver(records=>this.changes(records));
    this.monitor.observe(root,{subtree:true,attributes:true,childList:true,characterData:true});
    // A private shadow tree avoids duplicate SVG IDs, accessible controls and
    // layout selectors accidentally observing the recorder. No IPC is involved.
    if(this.native){
      try{
        const shadow=this.host.attachShadow({mode:'closed'});
        this.host.inert=true;
        this.host.setAttribute('aria-hidden','true');
        this.host.style.cssText='position:fixed;inset:0 auto auto 0;pointer-events:none;clip-path:inset(100%);z-index:-1';
        const sheet=this.sheet=document.createElement('style');
        sheet.textContent=this.nativeCSS();
        canvas.layoutSubtree=true;
        canvas.append(this.view);
        canvas.addEventListener('paint',this.onPaint);
        shadow.append(sheet,canvas);
        document.body.append(this.host);
      }catch{this.detach();}
    }
    this.started=performance.now();
    window.addEventListener('resize',this.refreshCSS,{signal:this.lifetime.signal});
  }

  private nativeCSS(){
    return this.styles.map(r=>r.text).join('\n')+cleanStyles+nativeStyles;
  }
  // The capture may enter or leave fullscreen and cross a CSS breakpoint.
  private refreshCSS=()=>{
    this.styles=layerStyles();
    this.css='';this.dirty=true;this.next=0;
    if(this.sheet){
      const next=this.nativeCSS();
      if(this.sheet.textContent!==next)this.sheet.textContent=next;
    }
  };
  private onPaint=()=>{this.painted=true;};
  private detach(){
    this.canvas.removeEventListener('paint',this.onPaint);
    this.view.remove();this.canvas.remove();this.host.remove();
    this.canvas.removeAttribute('layoutsubtree');
    this.canvas.style.cssText='';
    this.native=false;
    this.sheet=undefined;
    this.include(this.view);
    for(const el of this.view.querySelectorAll('[class]'))this.include(el);
  }

  private syncRoot(){
    this.view.className=this.root.className+' export-view'+(document.fullscreenElement===this.root?' page-fullscreen':'');
    this.view.style.cssText=this.root.style.cssText;
    this.include(this.view);
  }

  private include(el:Element){
    if(this.native)return;
    for(const name of el.classList){
      if(this.classes.has(name))continue;
      this.classes.add(name);
      this.css='';
    }
  }

  // The thumbnail renderer supplies inline PNGs. On the portable SVG path
  // cache a card-size copy rather than decoding ten full-resolution GLBs'
  // portraits for every score change.
  private image(source:HTMLImageElement){
    const src=source.getAttribute('src')||'';
    if(!allowedImage.test(src))return '';
    if(this.native)return src;
    const cached=this.images.get(src);
    if(cached)return cached;
    if(!source.complete||!source.naturalWidth){
      source.addEventListener('load',()=>{
        if(this.disposed)return;
        const copy=this.copies.get(source);
        if(copy instanceof HTMLImageElement){
          copy.src=this.image(source);this.dirty=true;
        }
      },{once:true,signal:this.lifetime.signal});
      return src;
    }
    const copy=document.createElement('canvas');
    const w=source.naturalWidth>512?540:106;
    copy.width=w;copy.height=Math.round(w*source.naturalHeight/source.naturalWidth);
    copy.getContext('2d')!.drawImage(source,0,0,copy.width,copy.height);
    const result=copy.toDataURL('image/webp',.85);
    this.images.set(src,result);return result;
  }

  private copy(node:Node):Node|null{
    const known=this.copies.get(node);
    if(known)return known;
    let copy:Node;
    if(node instanceof Element){
      if(node.matches(skip))return null;
      const child=node instanceof HTMLImageElement?new Image():node.cloneNode(false) as Element;
      if(node instanceof HTMLImageElement){
        const src=this.image(node);
        if(!src)return null;
        for(const key of ['class','style','width','height','alt']){
          const value=node.getAttribute(key);
          if(value!==null)child.setAttribute(key,value);
        }
        child.setAttribute('src',src);
      }
      this.include(child);
      this.syncChildren(node,child);
      copy=child;
    }else if(node.nodeType===Node.TEXT_NODE)copy=node.cloneNode(false);
    else return null;
    this.copies.set(node,copy);
    return copy;
  }

  private syncChildren(source:Node,target:Node){
    let next=target.firstChild;
    for(const child of source.childNodes){
      const copy=this.copy(child);if(!copy)continue;
      if(next===copy)next=next.nextSibling;
      else target.insertBefore(copy,next);
    }
    while(next){const remove=next;next=next.nextSibling;target.removeChild(remove);}
  }

  private changes(records:MutationRecord[]){
    if(this.disposed)return;
    for(const m of records){
      const source=m.target,target=this.copies.get(source);
      if(!target)continue;
      if(m.type==='childList')this.syncChildren(source,target);
      else if(m.type==='characterData')target.nodeValue=source.nodeValue;
      else if(source===this.root)this.syncRoot();
      else if(m.attributeName&&source instanceof Element&&target instanceof Element){
        const key=m.attributeName;
        if(key==='srcset'||key.startsWith('on'))continue;
        const value=key==='src'&&source instanceof HTMLImageElement?this.image(source):source.getAttribute(key);
        if(value==null)target.removeAttribute(key);else target.setAttribute(key,value);
        if(key==='class')this.include(target);
      }
      this.dirty=true;
    }
  }

  // Browsers without native element painting use an origin-clean, transparent
  // SVG. Copy only the properties being animated at this instant; CSS layout,
  // gradients, clip paths, typography, SVG badges and minimap are shared.
  private sampleAnimations(){
    const animations=this.root.getAnimations({subtree:true});
    let overrides='';
    for(let i=0;i<animations.length;i++){
      const effect=animations[i].effect;
      if(!(effect instanceof KeyframeEffect)||!effect.target)continue;
      const copy=this.copies.get(effect.target);
      if(!(copy instanceof Element))continue;
      const pseudo=effect.pseudoElement??'';
      let keys=this.keys.get(effect);
      if(!keys){
        const names=new Set(effect.getKeyframes().flatMap(frame=>Object.keys(frame)));
        keys=Array.from(names).filter(k=>!['offset','computedOffset','easing','composite'].includes(k))
          .map(key=>key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()));
        this.keys.set(effect,keys);
      }
      const style=getComputedStyle(effect.target,pseudo||null);
      // A CSS rule, rather than changing the mirror's inline state, means a
      // completed animation can never leave a stale transform on a reused node.
      let token=copy.getAttribute('data-frame-key');
      if(!token){token=String(++this.serial);copy.setAttribute('data-frame-key',token);}
      overrides+='[data-frame-key="'+token+'"]'+pseudo+'{';
      for(const name of keys)overrides+=name+':'+style.getPropertyValue(name)+'!important;';
      overrides+='}';
    }
    return overrides;
  }
  private serial=0;
  private snapshot(now:number){
    if(this.pending||now<this.next)return;
    const overrides=this.sampleAnimations();
    this.next=now+(overrides?50:88);
    if(!this.dirty&&overrides===this.lastAnimation&&this.surface)return;
    this.lastAnimation=overrides;
    this.dirty=false;
    const start=performance.now(),rev=this.revision;
    const w=this.width,h=this.height;
    if(this.faces===null){
      this.faces='';
      void plateFaces().then(css=>{if(this.disposed||!css)return;this.faces=css;this.css='';this.dirty=true;});
    }
    if(!this.css){
      this.css=this.faces+this.styles.filter(r=>r.classes&&(!r.classes.length||r.classes.some(k=>this.classes.has(k))))
        .map(r=>r.text).join('\n')+cleanStyles+
        '\n*,:before,:after{animation:none!important;transition:none!important}';
    }
    const image=new Image();
    const markup=this.serializer.serializeToString(this.view);
    const scale=Math.min(this.canvas.width/w,this.canvas.height/h);
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w*scale)}" height="${Math.round(h*scale)}" viewBox="0 0 ${w} ${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%"><style><![CDATA[${this.css}${overrides}]]></style>${markup}</div></foreignObject></svg>`;
    this.pending=true;
    image.onerror=()=>{this.pending=false;this.dirty=true;this.next=performance.now()+250;};
    image.onload=()=>{
      this.pending=false;
      if(this.disposed||this.revision!==rev)return;
      const first=!this.surface;
      const c=this.surface??document.createElement('canvas');
      try{
        if(c.width!==image.naturalWidth||c.height!==image.naturalHeight){
          c.width=image.naturalWidth;c.height=image.naturalHeight;
        }
        const ctx=c.getContext('2d')!;
        ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(image,0,0);
        // Never allow an unsupported SVG implementation to taint captureStream.
        if(first)ctx.getImageData(0,0,1,1);
        this.surface=c;
        this.next=Math.max(this.next,start+Math.min(190,(performance.now()-start)*2));
      }catch{this.surface=null;this.next=Infinity;}
    };
    image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
  }

  draw(source:HTMLCanvasElement,c:LayoutContext,now:number){
    if(this.disposed||source.closest('#viewport')!==this.root)return false;
    const vw=this.root.clientWidth,vh=this.root.clientHeight;
    if(!vw||!vh)return false;
    if(this.width!==vw||this.height!==vh){
      this.width=vw;this.height=vh;this.revision++;this.dirty=true;
      this.surface=null;this.next=0;this.syncRoot();
      if(this.native){this.canvas.style.width=vw+'px';this.canvas.style.height=vh+'px';}
    }
    const scale=Math.min(this.canvas.width/vw,this.canvas.height/vh);
    const w=vw*scale,h=vh*scale,x=(this.canvas.width-w)/2,y=(this.canvas.height-h)/2;
    if(this.native&&!this.painted&&now-this.started>500)this.detach();
    if(!this.native)this.snapshot(now);
    if(!this.native&&!this.surface&&now-this.started>300)return false;
    c.fillStyle='#08090b';c.fillRect(0,0,this.canvas.width,this.canvas.height);
    c.drawImage(source,x,y,w,h);
    if(this.native){
      if(this.painted){
        try{c.drawElementImage!(this.view,x,y,w,h);}
        catch{this.detach();}
      }
    }else if(this.surface)c.drawImage(this.surface,x,y,w,h);
    return true;
  }
  dispose(){
    this.disposed=true;this.monitor.disconnect();this.lifetime.abort();
    if(this.native)this.detach();
    this.images.clear();
    if(this.surface)this.surface.width=this.surface.height=0;
    this.surface=null;
  }
}

'use strict';
(()=>{
  const el=id=>document.getElementById(id);
  const board=el('boardViewport'),toggle=el('garageCatEnabled'),range=el('garageCatSize');
  const api=window.desktop;
  if (!board||!toggle||!range||!api) return;
  const url=new URL('./worker.mjs',document.currentScript.src);
  const key='board.garage-cat-v1',notice=el('garageCatNotice');
  const reset=el('garageCatReset'),value=el('garageCatSizeValue');
  const limit=n=>Math.max(0,Math.min(1,n));
  const now=()=>performance.now()/1000;
  const motion=el('estimateMotion'),signal=el('estimateSignal'),quotes=el('liveBoard');
  const motionKey='board.estimate-motion-v1',feedback=window.EstimateFeedback.createFeedback();
  let activeRoom='',syncVersion=0,expire=0,gesture,painted=null;
  try{motion.checked=localStorage.getItem(motionKey)==='1';}catch{}
  function paintSignal(){
    const t=now(),current=motion.checked?feedback.at(t):null;
    if(current===painted)return;
    painted=current;
    clearTimeout(expire);
    // The signal is independent of the 3D layer, including on non-WebGL machines.
    if(current?.label){
      quotes.dataset.estimate=current.action;
      el('estimateStage').textContent=current.label;
      el('estimateSeries').textContent=current.series;
      signal.hidden=false;
    }else{
      delete quotes.dataset.estimate;
      signal.hidden=true;
    }
    if(current&&Number.isFinite(current.end))expire=setTimeout(paintSignal,Math.ceil(1000*(current.end-t))+1);
  }
  function resumeLookup(){
    if(motion.checked&&activeRoom)quotes.dispatchEvent(new Event('board-lookup-request'));
  }
  function syncStatus(status){
    const next=window.LiveVoices.livePlaybackRoom(status,activeRoom);
    if(next===activeRoom)return;
    activeRoom=next;feedback.session(next);
    if(motion.checked){performer?.reset();resumeLookup();paintSignal();}
  }
  function syncMotion(){
    controls();
    feedback.reset();
    performer?.reset();
    resumeLookup();
    paintSignal();
    const version=++syncVersion;
    if(motion.checked)api.getLiveStatus?.().then(status=>{
      if(version===syncVersion)syncStatus(status);
    }).catch(()=>{});
  }
  api.onLiveStatus?.(status=>{syncVersion++;syncStatus(status);});
  quotes.addEventListener('board-quote-phase',event=>{
    if(!motion.checked)return;
    feedback.update(event.detail,now());paintSignal();
  });
  motion.addEventListener('change',()=>{
    syncMotion();
    try{localStorage.setItem(motionKey,motion.checked?'1':'0');}
    catch{message('估价互动设置未保存到本机。');}
  });
  const aspect=1.08; // 01 橘宝 · chest-up framing, including the raised paw
  let saved;
  try {saved=JSON.parse(localStorage.getItem(key));} catch {}
  toggle.checked=saved?.enabled!==false;
  let autoSize=!Number.isInteger(saved?.size);
  if (!autoSize) range.value=String(saved.size);
  let position=Number.isFinite(saved?.x)&&Number.isFinite(saved?.y)
    ? {x:limit(saved.x),y:limit(saved.y)} : null;
  let layer,canvas,worker,resize,media,drag,performer,layout,stopPhoto,frame=0,revision=0;
  function message(text) {
    notice.textContent=text;
    notice.hidden=!text;
  }
  function save() {
    try {
      localStorage.setItem(key,JSON.stringify({enabled:toggle.checked,size:autoSize?null:Number(range.value),...position}));
    } catch {message('位置和大小未能保存到本机。');}
  }

  // Use the unused header, not the price card. Allow for an uploaded image
  // using object-fit:contain, the avatar arrow and its animated caption.
  function headerSlot(rect) {
    const title=el('valuationBanner'),box=title.getBoundingClientRect();
    const img=title.querySelector('img');
    if (!img?.naturalHeight) return {middle:box.left+box.width/2,height:Math.min(box.height,box.width/aspect)};
    const width=Math.min(box.width,box.height*img.naturalWidth/img.naturalHeight);
    const left=box.left+(box.width-width)/2;
    const guide=el('hostGuide'),arrow=guide.querySelector('.host-guide-pointer').getBoundingClientRect();
    const start=guide.hidden?rect.left:arrow.right;
    const free=guide.hidden?box.height:arrow.bottom-rect.top;
    const spaces=[
      {middle:(start+left)/2,height:Math.min(free,(left-start)/aspect)},
      {middle:(box.left+left)/2,height:Math.min(box.height,(left-box.left)/aspect)},
      {middle:(left+width+rect.right)/2,height:Math.min(box.height,(rect.right-left-width)/aspect)}
    ];
    return spaces.sort((a,b)=>b.height-a.height)[0];
  }
  // Positions use the remaining travel, not pixels. This also handles the
  // existing CSS zoom, a moved panel divider, and a smaller screen next time.
  function place() {
    if (!layer||!canvas) return;
    const rect=layer.getBoundingClientRect();
    if (!rect.width||!rect.height) return;
    const slot=position?null:headerSlot(rect);
    if (autoSize&&slot) {
      range.value=String(Math.floor(100*slot.height/rect.width));
      controls();
    }
    const h=Math.min(rect.width*Number(range.value)/100,rect.height);
    const w=h*aspect,dx=rect.width-w,dy=rect.height-h;
    const x=position?.x??limit((slot.middle-rect.left-w/2)/Math.max(dx,1));
    const y=position?.y??0;
    layout={x,y,dx,dy,height:Math.min(540,Math.max(128,Math.round(h*Math.max(devicePixelRatio,1.5))))};
    canvas.style.width=w/rect.width*100+'%';
    canvas.style.height=h/rect.height*100+'%';
    canvas.style.left=dx*x/rect.width*100+'%';
    canvas.style.top=dy*y/rect.height*100+'%';
  }
  function move(point,x,y) {
    if (!layout) return;
    autoSize=false;
    position={
      x:layout.dx?limit(point.x+x/layout.dx):point.x,
      y:layout.dy?limit(point.y+y/layout.dy):point.y
    };
    place();
  }
  // The canvas never participates in hit testing. Only sample a pixel on
  // press, not on hover or in the animation loop. Blank corners pass through.
  function hitsCat(x,y) {
    const r=canvas.getBoundingClientRect();
    if (x<r.left||y<r.top||x>=r.right||y>=r.bottom) return false;
    try {
      const pixel=document.createElement('canvas');
      pixel.width=pixel.height=1;
      const ctx=pixel.getContext('2d',{willReadFrequently:true});
      const sx=Math.floor((x-r.left)*canvas.width/r.width);
      const sy=Math.floor((y-r.top)*canvas.height/r.height);
      ctx.drawImage(canvas,sx,sy,1,1,0,0,1,1);
      return ctx.getImageData(0,0,1,1).data[3]!==0;
    } catch {return false;}
  }
  function beginDrag(event) {
    if (!layout||drag||event.button!==0||!event.isPrimary||event.defaultPrevented) return;
    const control=event.target.closest('button,a[href],input,select,textarea,summary,label,[role="button"],[tabindex]');
    if (event.target.isContentEditable||(control&&board.contains(control))) return;
    const {pointerId:id,clientX:left,clientY:top}=event;
    if (!hitsCat(left,top)) return;
    const origin=layout;
    drag=new AbortController();
    const {signal}=drag;
    let moving=false;
    // Keep ordinary clicks, wheel events and control focus on the actual
    // page. Capture only once the pointer really starts moving the cat.
    function finish(e) {
      if (e.pointerId!=null&&e.pointerId!==id) return;
      drag.abort();drag=null;
      if (!moving) return;
      delete canvas.dataset.moving;
      save();
    }
    window.addEventListener('pointermove',e=>{
      if (e.pointerId!==id) return;
      const dx=e.clientX-left,dy=e.clientY-top;
      if (!moving) {
        if (Math.hypot(dx,dy)<3) return;
        canvas.setPointerCapture(id);
        canvas.focus({preventScroll:true});
        canvas.dataset.moving='';
        moving=true;
      }
      move(origin,dx,dy);
    },{signal});
    for (const name of ['pointerup','pointercancel','blur']) window.addEventListener(name,finish,{signal});
    // Before capture, a pointer can leave the window and release elsewhere.
    window.addEventListener('pointerout',e=>{
      if (!moving&&!e.relatedTarget) finish(e);
    },{signal});
    canvas.addEventListener('lostpointercapture',finish,{signal});
    board.addEventListener('dragstart',e=>e.preventDefault(),{signal});
    board.addEventListener('selectstart',e=>e.preventDefault(),{signal});
  }
  function nudge(event) {
    const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (!dir||!layout) return;
    event.preventDefault();event.stopPropagation();
    const step=event.shiftKey?10:2;
    move(layout,dir[0]*step,dir[1]*step);save();
  }
  function stop() {
    revision++;
    cancelAnimationFrame(frame);
    drag?.abort();
    board.removeEventListener('pointerdown',beginDrag);
    stopPhoto?.();stopPhoto=null;
    resize?.disconnect();media?.disconnect();layer?.remove();
    if (worker) {
      // Release the composited frame before disposing its GPU mailbox.
      const retired=worker;
      retired.onmessage=retired.onerror=null;
      setTimeout(()=>retired.terminate(),100);
    }
    layer=worker=resize=media=canvas=performer=drag=layout=null;
  }
  function failed(id) {
    if (id!==revision) return;
    stop();
    message('修车猫渲染未启动。请重新勾选，或检查显卡加速。');
  }
  function controls() {
    // Keep the rest of the settings stationary when toggling visibility.
    el('estimateHint').textContent=!motion.checked?'可单独显示进度':toggle.checked?'橘宝只做动作，不跟读':'仅显示进度';
    range.disabled=reset.disabled=!toggle.checked;
    value.value=!toggle.checked&&autoSize?'自动':range.value+'%';
  }
  async function start() {
    stop();controls();message('');
    if (!toggle.checked) return;
    const id=revision;
    try {
      const behavior=await import('./respond.mjs');
      if (id!==revision) return;
      gesture=behavior.gesture;
      performer=behavior.createPerformer();
      layer=document.createElement('div');layer.className='garage-cat-layer';
      canvas=document.createElement('canvas');canvas.id='garageCat';canvas.tabIndex=0;
      canvas.setAttribute('aria-label','修车猫橘宝，可以拖动或按方向键移动');
      layer.append(canvas);board.append(layer);
      board.addEventListener('pointerdown',beginDrag);
      canvas.addEventListener('keydown',nudge);
      resize=new ResizeObserver(place);resize.observe(layer);
      media=new MutationObserver(place);media.observe(el('valuationBanner'),{childList:true});
      resize.observe(el('hostGuide'));
      resize.observe(el('valuationBanner'));resize.observe(document.querySelector('.board-masthead'));
      place();
      worker=new Worker(url,{type:'module',name:'2Cat-Mechanic'});
      const offscreen=canvas.transferControlToOffscreen();
      let last=-1,wait=0;
      // Never enqueue renders faster than the GPU can finish them.
      function draw() {
        if (id!==revision) return;
        const t=now();
        if (!layout||t-last<wait) {frame=requestAnimationFrame(draw);return;}
        last=t;
        const state=motion.checked
          ? performer.assist(t,feedback.at(t))
          : performer.frame(t,window.VoicePlayer?.broadcasts?.()||[]);
        const busy=state.action==='calculate'&&state.elapsed>2;
        wait=(busy?1/18:state.action||state.speaking?1/30:1/12)-.002;
        worker.postMessage({...state,width:Math.round(aspect*layout.height),height:layout.height});
      }
      worker.onmessage=({data})=>{
        if (id!==revision) return;
        if (data==='lost') return failed(id);
        if (data==='drawn'&&!canvas.dataset.ready) canvas.dataset.ready='true';
        frame=requestAnimationFrame(draw);
      };
      worker.onerror=()=>failed(id);
      worker.postMessage({canvas:offscreen},[offscreen]);
      // A failed optional photo import must not take lip sync down with it.
      const photos=await import('./held-photo.mjs').catch(()=>null);
      if(id===revision)stopPhoto=photos?.followFeaturedCar(worker);
    } catch {failed(id);}
  }

  // Comments arrive through both channels. Read them once, after classification.
  // The interaction channel already rejects stale rooms and duplicate event IDs.
  function interact(item){
    if(!motion.checked)return performer?.react(item,now());
    feedback.react(item,now(),gesture?.(item));paintSignal();
  }
  api.onLiveComment?.(interact);
  api.onLiveInteraction?.(item=>{
    if (item?.type==='join'||item?.type==='follow') interact(item);
  });
  el('valuationBanner').addEventListener('load',place,true);
  range.addEventListener('input',()=>{autoSize=false;controls();place();save();});
  reset.addEventListener('click',()=>{
    position=null;autoSize=true;place();save();
  });
  toggle.addEventListener('change',()=>{save();void start();});
  window.addEventListener('pagehide',()=>{syncVersion++;clearTimeout(expire);stop();},{once:true});
  syncMotion();
  void start();
})();

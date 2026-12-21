'use strict';
(()=>{
  const api=window.desktop,board=document.getElementById('boardContent');
  if(!board||!api?.onLiveInteraction)return;
  const layer=document.createElement('div');layer.className='board-danmaku';layer.id='boardDanmaku';
  layer.setAttribute('aria-hidden','true');board.append(layer);
  let room='',events=0,queue=[],active=new Set(),disposed=false;
  const slider=document.getElementById('danmakuScale'),value=document.getElementById('danmakuScaleValue');
  const error=document.getElementById('danmakuScaleError'),key='board.danmaku-scale-v1';
  function place(node,used,preferred){
    const height=node.offsetHeight,step=height+8;
    const lanes=Math.max(1,Math.floor((layer.clientHeight+8)/step)),choices=[];
    for(let i=0;i<lanes;i++)if(!used.has(i))choices.push(i);
    const lane=choices.includes(preferred)?preferred:choices[Math.floor(Math.random()*choices.length)]??0;
    node.style.top=lane*step+'px';
    used.add(lane);
    return lane;
  }
  function reflow(){
    const used=new Set();
    for(const item of active)item.lane=place(item.node,used,item.lane);
  }
  if(slider&&value&&error){
    let saved=100;
    try{
      const n=Number(window.localStorage.getItem(key));
      if(Number.isInteger(n)&&n>=Number(slider.min)&&n<=Number(slider.max)&&n%Number(slider.step)===0)saved=n;
    }catch{}
    function paint(n){
      slider.value=String(n);value.textContent=n+'%';slider.setAttribute('aria-valuetext',value.textContent);
      layer.style.setProperty('--danmaku-scale',String(n/100));
      reflow();
    }
    paint(saved);
    slider.addEventListener('input',()=>{
      const n=Number(slider.value);
      try{window.localStorage.setItem(key,String(n));saved=n;error.hidden=true}
      catch{error.textContent='字号保存失败，请重试';error.hidden=false}
      paint(saved);
    });
  }
  function clear(){queue=[];for(const item of active){item.animation.cancel();item.node.remove()}active.clear()}
  function sync(state){
    const capture=state?.process?.capture;
    const next=state?.connected&&capture?.phase==='listening'&&capture.room===state.room?state.room:'';
    if(room!==next){room=next;clear()}
  }
  function drain(){
    if(disposed||!room||!layer.clientWidth||!layer.clientHeight)return;
    while(queue.length&&active.size<3){
      const item=queue.shift(),node=document.createElement('span'),name=document.createElement('span');
      node.className='board-danmaku-line';name.className='board-danmaku-name';name.textContent=item.name;
      if(item.origin==='idle-cache')node.classList.add('board-danmaku-idle');
      node.append(name,document.createTextNode(item.type==='join'?' 进入了直播间':item.type==='follow'?' 关注了主播':'：'+item.text));
      layer.append(node);
      const lane=place(node,new Set([...active].map(x=>x.lane)));
      // A percentage endpoint follows the new width without restarting a moving line.
      const animation=node.animate([{transform:`translateX(${layer.clientWidth}px)`},{transform:'translateX(-100%)'}],
        {duration:8500+Math.random()*1500,easing:'linear',fill:'both'});
      const entry={node,animation,lane,origin:item.origin};active.add(entry);
      animation.finished.then(()=>{active.delete(entry);node.remove();drain()},()=>{});
    }
  }
  api.onLiveInteraction(item=>{
    if(!room||item?.room!==room||!['comment','join','follow'].includes(item.type))return;
    if(item.type==='comment'&&item.origin!=='idle-cache'){
      queue=queue.filter(x=>x.origin!=='idle-cache');
      for(const entry of active)if(entry.origin==='idle-cache'){
        entry.animation.cancel();entry.node.remove();active.delete(entry);
      }
    }
    // Bound visual backlog, not the quote queue. A burst should not keep old messages floating for minutes.
    queue.push(item);if(queue.length>100)queue.shift();drain();
  });
  api.onLiveStatus(state=>{events++;sync(state)});
  api.getLiveStatus().then(state=>{if(!events)sync(state)}).catch(()=>{});
  const resize=new ResizeObserver(()=>{reflow();drain()});resize.observe(layer);
  window.addEventListener('pagehide',()=>{disposed=true;clear();resize.disconnect()},{once:true});
})();
